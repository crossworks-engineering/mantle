/**
 * File mutations: upload, disk sync, read, rename, delete.
 *
 * Split out of ops.ts; bodies moved verbatim.
 */

import { createReadStream, promises as fsp } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  assertFilesFolderDepth,
  diskPathForFile,
  extOf,
  isFilesPath,
  isSafeDiskBasename,
  mimeForExt,
  renameFile as renameFileOnDisk,
  sanitizeFilename,
  TEXT_EXTS,
  foldedFilePath,
  type SpooledUpload,
} from '../index';
import {
  deleteFileIfSame,
  discardSpooled,
  discardStaged,
  fileIdentity,
  keepBytesAt,
  type FileIdentity,
  overwritePlacement,
  placedBytesIntact,
  placeStaged,
  stageFile,
  stageSpooled,
  type StagedFile,
} from '../disk';
import { derivedCountsOf, derivedKindSql, type DerivedCounts } from '../derived-counts';
import { deleteThumbnailsFor } from '../thumbnail';
import {
  assertItemRight,
  assertNotSnapshotCopy,
  brokerLockTx,
  currentCreateHome,
  requestWriteScope,
  withViewer,
  contentChunks,
  db,
  afterOuterCommit,
  draws,
  emailAttachments,
  flipThenPlace,
  inFlipTransaction,
  type Node,
  nodes,
  nodeSnapshots,
  changedFields,
  markContentChanged,
  oneRow,
  pgConstraint,
  StoreRefusedError,
  withDeadlockRetry,
  withHeads,
  withNodeDeleteHeads,
  withNodeInsertHeads,
  itemHomeSql,
  mayEditSql,
  itemWriteVerdicts,
  adminOrSystemScope,
  systemStep,
  textArraySql,
  trailForCaller,
} from '@mantle/db';
import { getContent } from '@mantle/storage';
import { log } from '@mantle/tracing';
import { assertAppRunFileWrite } from '../app-run-write';
import { removeFileDbNamesAfterCommit } from '../file-dbs';
import { fileRowFromNode, rowNow, type FileRow } from './shared';
import { isSystemScope } from '@mantle/db/viewer';
import { ConflictError, defineDomainError, editCheckRefusalError, InputError } from '@mantle/std';
import {
  fileHistoryKept,
  fileVersionAbsPath,
  fileWriteActor,
  fileVersionRelPath,
  pruneFileHistory,
  recordFileVersion,
} from '../file-history';
import { FILES_ROOT_LABEL } from '../paths';

const TEXT_BYTE_CAP = 1_000_000; // 1 MB cap for content-in-DB caching.

/**
 * Everything the extractor derived from a file's bytes. New bytes make each
 * of these describe a document that no longer exists, so a content change
 * drops them all; the re-extract the change notifies writes them fresh.
 * What the bytes do NOT decide stays: the `indexing` privacy flag, a derived
 * file's provenance (`sourceFileId`, `imageContext`, …), a deliberate title.
 */
export const BYTE_DERIVED_DATA_KEYS = [
  'summary',
  'summary_model',
  'summary_at',
  'entities',
  'text',
  'vision_model',
  'ocr',
  'native_pdf',
  'schemaDigest',
  'extract_completed_at',
  'extract_incomplete',
  'extract_skipped',
  'indexing_applied',
  // The parser failure count on these bytes (keyed by their sha256, so a
  // stale one never matches; dropped with the rest all the same).
  'parser_failures',
  // The text of the tabs of the Agents (docs/pipelines.md, "Agents").
  'agent_text',
  // What read the bytes: the core reader and the Reader pipeline, each with
  // its version then (../read-stamp.ts). New bytes are not read yet.
  'read_by',
  'pipeline_read',
  // The pictures a file left out, `{ kept, found }` (G4, migration 0386).
  'images',
  // What the read of the bytes left out (../read-cut.ts).
  'read_cut',
] as const;

/** A file's read cuts once its read is dropped (a reindex, a rescan), as
 *  a `|| ...` to put after the drop of `read_cut`: the map as it was when it
 *  holds a cut the next read does not say again, else nothing. Those are an
 *  Agent's (`agent_text:<id>`, kept with that Agent's text, which neither
 *  asks again) and the picture gate's (`pictures_*`: the picture pass skips
 *  a file whose pictures it already has). Never a part of the map: these
 *  run in the caller's scope, where the edit check lets a write clear a key
 *  only the brain sets but never change it (0281), so the map stays whole
 *  or goes. A reader's cut kept this way is said again by the next read
 *  (the same key replaces it). Built at the call: a test that stubs
 *  @mantle/db loads this module. */
export const keptReadCuts = () => sql`(case when jsonb_typeof(${nodes.data}->'read_cut') = 'object'
  then (case when exists (select 1 from jsonb_object_keys(${nodes.data}->'read_cut') as k
                          where starts_with(k, 'agent_text:') or starts_with(k, 'pictures_'))
        then jsonb_build_object('read_cut', ${nodes.data}->'read_cut') else '{}'::jsonb end)
  else '{}'::jsonb end)`;

/**
 * The `data` a file node carries after a write: merged onto what it had,
 * never replacing it. On a content change the byte-derived keys are dropped,
 * and a cached body from the old bytes too (`newData` brings `content` only
 * for small text files).
 */
export function fileDataAfterWrite(
  oldData: Record<string, unknown>,
  newData: Record<string, unknown>,
  contentChanged: boolean,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...oldData, ...newData };
  if (!contentChanged) return next;
  for (const key of BYTE_DERIVED_DATA_KEYS) delete next[key];
  if (newData.content == null) delete next.content;
  return next;
}

/**
 * Column changes for a file whose bytes changed (the vector goes with the
 * old bytes through markContentChanged). A "migrated" mark (page_from_file
 * made a page the living copy) no longer holds: the file now has content the
 * page never saw, and the mark would keep search sending agents to the page.
 */
function columnsAfterContentChange(old: Node) {
  return old.supersededReason === 'migrated'
    ? { supersededBy: null, supersededReason: null, salience: 1 }
    : {};
}

/**
 * Create or replace a file under `parentPath`. Writes bytes to disk and
 * inserts/updates the `nodes` row; for text files (extension in
 * TEXT_EXTS) the content is also stashed in `data.content` so the
 * extractor / editor can skip the disk round-trip.
 *
 * For new uploads pass `overwrite=false`; for in-place edits pass true.
 */
export async function upsertFile(args: {
  ownerId: string;
  parentPath: string;
  filename: string;
  /** The file's bytes, for callers that already hold them (MCP base64, chat
   *  attachments, generated images). Exactly one of `bytes` / `spooled`. */
  bytes?: Buffer;
  /** A streamed upload already on disk (see `spoolUpload`): adopted by rename,
   *  so a 500 MB file costs no memory here. The web uploader's path. */
  spooled?: SpooledUpload;
  overwrite?: boolean;
  /** Display title, when it should differ from the filename.
   *
   *  Filenames here are mechanical by design — sanitised, lowercased,
   *  sortable — which is right for a path and wrong for something a person
   *  or an agent reads in a search result. Extracted document images are the
   *  first caller to need the split: the file is `007-apn-manual-p12.png`
   *  while the node is "APN Manual — Step 3: Add a new APN (p12)".
   *
   *  Set once on insert and PRESERVED on later upserts of unchanged content
   *  — without that, every re-ingest would quietly reset the title back to
   *  the filename and the naming work would evaporate on the second upload. */
  title?: string;
  /** Extra `data` keys to merge onto the node — provenance for derived
   *  files (which document an image came from, where in it, at what
   *  position). Merged under the storage fields, which always win. */
  data?: Record<string, unknown>;
  /** Extra tags beyond the base `file` tag. Deduped. */
  tags?: string[];
  /** An export's save (export-home.ts saveExport): it lands by the export
   *  rule, so a team app's save (a documents tool, as its runner) lands
   *  where that user's own export lands, by the create home of the call,
   *  not by a folder; every other write inside a team app's write is held
   *  to its folder (app-run-write.ts). */
  exportSave?: true;
  /** The login a new file is private to (nodes.login_id: only it reads the
   *  file, and its chunks and facts follow), for a create a channel makes on
   *  a login's behalf outside its scope: a Telegram chat's attachment. Set
   *  on insert, and on the watcher's row when this
   *  create lost the race to it; an existing file keeps its own. */
  loginId?: string | null;
  /** An upload whose name is taken by the same bytes: nothing is written
   *  and the file there comes back with `skipped` ("Already here"), with
   *  `overwrite` too (a retry that resends replace keeps no version).
   *  Without it such an upload is the 409 as before (an overwrite of the
   *  same bytes writes the row again, and keeps no version). */
  skipSameBytes?: true;
  /** A restore of a kept version (file-history-restore.ts): the bytes it
   *  replaces are kept as `pre_restore`, naming the version put back. */
  restoreOf?: { seq: number };
  /** The file this write is for (a restore): the row found at the name
   *  must be it, else the write is refused (409), never written over
   *  another file that took the name, nor made new. */
  expectId?: string;
  /** A person put these bytes there by hand (the upload with replace, the
   *  restore route): the one case a new image pass runs for new bytes
   *  (data.replaced_by 'person'; images.ts). */
  personSave?: true;
}): Promise<FileRow & { skipped?: true }> {
  if (!isFilesPath(args.parentPath)) {
    throw new InputError(`upsertFile: parent '${args.parentPath}' is outside the files root`);
  }
  const filename = sanitizeFilename(args.filename);
  if (!filename) {
    throw new InputError(`upsertFile: invalid filename '${args.filename}'`);
  }
  const ext = extOf(filename);
  const mime = mimeForExt(ext);
  const isText = TEXT_EXTS.has(ext);

  // Make sure parent branch exists in the DB. The files root is structure
  // (homed in Admin): its id is read whatever the caller's scope holds, by
  // the definer ensureFilesRootBranch asks (mantle_kind_root_id, 0293); a
  // folder below it in the caller's scope.
  const [parent] = args.parentPath.includes('.')
    ? await db
        .select({ id: nodes.id })
        .from(nodes)
        .where(
          and(
            eq(nodes.ownerId, args.ownerId),
            eq(nodes.type, 'branch'),
            sql`${nodes.path}::text = ${args.parentPath}`,
          ),
        )
        .limit(1)
    : ((await db.execute(
        sql`select r.id from (select "public"."mantle_kind_root_id"(${args.ownerId}::uuid,
                                                                  ${args.parentPath}) as id) r
             where r.id is not null`,
      )) as unknown as { id: string }[]);
  // A content edit of a file the caller may change, in a folder it does not
  // read: the folder is there (structure above what the caller reads), so the
  // write over that one file goes on. Only for a login's own session (the
  // one caller that sees such folders: never a key, a peer, a turn or an
  // OAuth or stdio client). A new file there is still refused: the caller
  // cannot write into a folder it does not read.
  if (
    !parent &&
    !(
      args.overwrite &&
      trailForCaller(args.ownerId) &&
      (await overwritesEditableFile(args.ownerId, args.parentPath, filename))
    )
  ) {
    throw new InputError(`upsertFile: parent folder '${args.parentPath}' not found`);
  }

  if (!args.bytes && !args.spooled) {
    throw new Error('upsertFile: bytes or spooled required');
  }
  // Look up any existing DB row for this (folder, filename) BEFORE touching
  // disk, so we can tell a real duplicate from an orphaned disk file. The
  // lookup is on the system pool, existence only: a caller in a workspace
  // scope (a member, an Admin user) does not see a file it may not read, and
  // would take the name for free, its write landing on that file's bytes.
  // A name taken by a file the caller cannot read, or one it may read but
  // not change, is refused before the disk.
  const taken = await fileNameTaken(args.ownerId, args.parentPath, filename);
  let existing: Node | undefined;
  if (taken) {
    if ((await callerSeesNode(taken.id)) === false) throw new FileNameTakenError(filename);
    const [seen] = await db.select().from(nodes).where(eq(nodes.id, taken.id)).limit(1);
    if (!seen) throw new FileNameTakenError(filename);
    // A folded member file's bytes are not in the tree, so the disk
    // cannot tell its name is taken: refuse here, whatever the case.
    if (taken.folded && (!taken.exact || !args.overwrite)) {
      throw new FileNameTakenError(filename);
    }
    if (taken.exact) {
      existing = seen;
      if (args.overwrite) {
        // A read-only snapshot copy is never overwritten, nor a file the
        // caller may read but not change.
        assertNotSnapshotCopy(existing);
        // A drawing check's crop is never written over, by anyone: its
        // bytes are what the image check saw (a stored answer opens them).
        if (isDrawingCheckCrop(existing)) throw new ConflictError(CROP_REPLACE_REFUSED);
        const id = existing.id;
        if ((await inCallerScope(() => mayEditNode(id))) === false) {
          throw new FileNameTakenError(filename);
        }
        // The same bytes again over the file (an upload's retry after a
        // dropped connection resends replace): nothing is written and no
        // version is kept ("Already here").
        if (args.skipSameBytes) {
          const theirs = (existing.data as Record<string, unknown> | null)?.sha256;
          const mine =
            args.spooled?.sha256 ?? createHash('sha256').update(args.bytes!).digest('hex');
          // Only while its bytes are on disk: a row whose file was lost
          // takes the write (the self-heal below).
          const at = diskPathForFile(args.parentPath, filename);
          const onDisk =
            at !== null &&
            (await fsp.access(at).then(
              () => true,
              () => false,
            ));
          if (typeof theirs === 'string' && theirs === mine && onDisk) {
            if (args.spooled) await discardSpooled(args.spooled);
            return { ...fileRowFromNode(existing), skipped: true };
          }
        }
      }
    }
  }

  if (args.expectId && existing?.id !== args.expectId) {
    if (args.spooled) await discardSpooled(args.spooled);
    throw new ConflictError(
      `upsertFile: '${filename}' is not the file this write is for (renamed, moved or replaced meanwhile)`,
    );
  }
  // A new file never lands in a folder the caller does not read: the
  // overwrite above went on for a file that was there, and one gone since
  // (deleted between the checks) leaves nothing to write over.
  if (!parent && !existing) {
    if (args.spooled) await discardSpooled(args.spooled);
    throw new InputError(`upsertFile: parent folder '${args.parentPath}' not found`);
  }

  // A team app's write: a new file only where the running user may edit
  // the folder, as by hand (app-run-write.ts). Before the disk.
  try {
    if (!args.exportSave) {
      await assertAppRunFileWrite({ folderId: parent?.id ?? null, place: !existing });
    }
  } catch (err) {
    if (args.spooled) await discardSpooled(args.spooled);
    throw err;
  }

  // The bytes are staged beside their final name, under a name the watcher
  // ignores, whatever the write. A create places them once its node insert
  // wins: two creates racing for one name that both wrote the final path
  // first could leave the loser's bytes under the winner's row. A disk file
  // with NO node is orphan residue from an interrupted upload: the placing
  // rename replaces it, so a re-upload self-heals instead of being stuck
  // forever on "already exists". Over a file a row owns (store-broker.ts
  // flipThenPlace): the row is checked and changed first, and the stage goes
  // over the file as the LAST step of that transaction, so a write the
  // database refuses never touches the file.
  if (existing && !args.overwrite) {
    const finalPath = diskPathForFile(args.parentPath, filename);
    const there =
      finalPath !== null &&
      (await fsp.access(finalPath).then(
        () => true,
        () => false,
      ));
    if (there) {
      if (args.spooled) await discardSpooled(args.spooled);
      // The caller reads this file (callerSeesNode above), so what it is may
      // be said: the same bytes are "already here"; other bytes are the
      // clash the client asks about (Override / Skip).
      const have = existing.data as Record<string, unknown> | null;
      const theirSha = typeof have?.sha256 === 'string' ? have.sha256 : null;
      const mySha = args.spooled?.sha256 ?? createHash('sha256').update(args.bytes!).digest('hex');
      if (args.skipSameBytes && theirSha === mySha) {
        return { ...fileRowFromNode(existing), skipped: true };
      }
      // A file the caller reads but may not change: the bare refusal, as the
      // overwrite branch answers it (an Override could not work).
      const holder = existing.id;
      if ((await inCallerScope(() => mayEditNode(holder))) === false) {
        throw new FileNameTakenError(filename);
      }
      throw new FileNameClashError(filename, {
        id: existing.id,
        sha256: theirSha,
        sizeBytes: Number(have?.size_bytes ?? 0),
        name: typeof have?.filename === 'string' ? have.filename : filename,
      });
    }
  }
  const staged: StagedFile = args.spooled
    ? await stageSpooled(args.parentPath, filename, args.spooled)
    : await stageFile(args.parentPath, filename, args.bytes!);
  const written = { path: staged.tempPath, sha256: staged.sha256, size: staged.size };

  // Small text files are cached in the node for the editor / responder. A
  // spooled upload is read back from disk for that: never more than 1 MB.
  let content: string | null;
  try {
    content =
      isText && written.size <= TEXT_BYTE_CAP
        ? args.bytes
          ? args.bytes.toString('utf8')
          : (await fsp.readFile(written.path)).toString('utf8')
        : null;
  } catch (err) {
    await discardStaged(staged);
    throw err;
  }

  const newData: Record<string, unknown> = {
    ...(args.data ?? {}),
    filename,
    extension: ext,
    mime_type: mime,
    size_bytes: written.size,
    sha256: written.sha256,
    ...(content != null ? { content } : {}),
  };

  // Insert first when no row owns the name. A file is unique per (owner,
  // folder, filename) (migration 0184), so the only clash left is a race:
  // another create, or the files watcher (an orphan's bytes, or a create's
  // already placed), inserted the node between our lookup and this insert.
  // A row holding the bytes this create staged IS this file: fall through
  // and update it like any existing row, so the caller's title/data/tags
  // land. A row holding other bytes is another create's file: refused as a
  // taken name, its bytes and its row left be.
  let target: Node | undefined = existing;
  // The watcher's row this create lands on (the race below): made outside
  // this create's transaction, so without the create's stamp and home.
  let raced = false;
  if (!target) {
    const toPlace = staged;
    let placed = false;
    let inserted: Node | undefined;
    try {
      // Heads first: the folder it lands in, shared.
      [inserted] = await withDeadlockRetry(() =>
        withNodeInsertHeads(args.ownerId, [{ type: 'file', path: args.parentPath }], async (tx) => {
          const rows = await tx
            .insert(nodes)
            .values({
              ownerId: args.ownerId,
              type: 'file',
              title: args.title?.trim() || filename,
              slug: filename,
              path: args.parentPath,
              data: newData,
              tags: [...new Set(['file', ...(args.tags ?? [])])],
              ...(args.loginId ? { loginId: args.loginId } : {}),
            })
            .onConflictDoNothing({
              target: [nodes.ownerId, nodes.path, nodes.slug],
              where: sql`${nodes.slug} is not null and ${nodes.type} = 'file'`,
            })
            .returning();
          // The insert won: the bytes go into place before it commits, so a
          // create racing for the name (waiting on this row) finds them there.
          if (rows[0] && !placed) {
            await placeStaged(toPlace);
            placed = true;
          } else if (rows[0] && !(await placedBytesIntact(toPlace))) {
            // A retry (a deadlock after the bytes were placed rolled the
            // insert back): another create may have put its own bytes under
            // the name in between. This insert would then name
            // bytes that are not its own: refused as a taken name, and its
            // row goes with the rollback.
            throw new FileNameTakenError(filename);
          }
          return rows;
        }),
      );
    } catch (err) {
      await discardStaged(toPlace);
      // A create racing for the name can also trip the folder's filename
      // index (0022) rather than the slug one the insert names: the same
      // lost race, refused below like the conflict.
      if (pgConstraint(err) !== 'file_filename_in_parent_uq') throw err;
    }
    // pg_notify('node_ingested') is fired by migration 0018's trigger;
    // no explicit notify needed for fresh inserts.
    if (inserted) return fileRowFromNode(inserted);
    // Lost the race: this create's bytes never reach the final name.
    await discardStaged(toPlace);
    [target] = await db
      .select()
      .from(nodes)
      .where(
        and(
          eq(nodes.ownerId, args.ownerId),
          eq(nodes.type, 'file'),
          sql`${nodes.path}::text = ${args.parentPath}`,
          eq(nodes.slug, filename),
        ),
      )
      .limit(1);
    // No row the caller reads: the create that won is not the caller's to
    // see, or it went again. Either way the name was taken.
    if (!target) throw new FileNameTakenError(filename);
    if ((target.data as Record<string, unknown> | null)?.sha256 !== written.sha256) {
      throw new FileNameTakenError(filename);
    }
    // The same bytes: this create updates the row it lost to (its title,
    // data, tags), so it must be a row the caller may change, as an
    // overwrite must: never a snapshot copy, never a file the
    // caller may read but not edit.
    assertNotSnapshotCopy(target);
    const wonId = target.id;
    if ((await inCallerScope(() => mayEditNode(wonId))) === false) {
      throw new FileNameTakenError(filename);
    }
    raced = true;
  }
  // A create that names a stamp and a home (a snapshot copy) and lost the
  // race to the watcher: its row is stamped and homed here, as its own
  // insert would have been, so a copy is never left
  // editable or homed where its create did not put it.
  const home = raced ? currentCreateHome() : null;
  const stamp = home?.stamp && Object.keys(home.stamp).length > 0 ? home.stamp : null;

  // A folded member file overwritten: its new bytes are in the tree now
  // (written above, at its folder and name), so it stops reading from its
  // old space's directory.
  const folded = foldedFilePath(target) !== null;
  // Title: an explicit one wins; otherwise keep whatever the node already
  // carries when it differs from the filename (something deliberately
  // named it), and fall back to the filename. Resetting to the filename
  // here would erase a caller's title on every re-upsert.
  const existingTitle = typeof target.title === 'string' ? target.title : '';
  const nextTitle =
    args.title?.trim() || (existingTitle && existingTitle !== filename ? existingTitle : filename);
  const row = target;
  // Over a file a row owns, the stage goes over it as the flip's last step;
  // a create that lost the race to a row holding its bytes has nothing to
  // place (its stage went above).
  // New bytes over a file keep the old ones as a version (file-history.ts):
  // the overwrite's own link of them lands in the history folder, and the
  // row is written in the flip once they are kept. Whether they are new is
  // decided in the flip, under the row's lock, from the bytes the row names
  // THEN (never from the read above: a write that landed in between is
  // what is on disk when the link is made).
  const versionId = existing && fileHistoryKept(args.parentPath) ? randomUUID() : null;
  const versionRel = versionId ? fileVersionRelPath(args.ownerId, row.id, versionId) : null;
  const versionAbs = versionRel ? fileVersionAbsPath(versionRel) : undefined;
  // Set by the flip before its place step: where the old bytes are kept.
  let keepAt: string | undefined;
  const placement = existing
    ? overwriteSteps(row.id, staged, brokerLockTx, versionAbs ? () => keepAt : undefined)
    : null;
  // What the row named when the old bytes were linked (the version's record).
  let keptAs: { sha256: string | null; filename: string } | null = null;
  let versionKept = false;
  // Heads first: the chunk delete below needs them.
  const flip = (place: (() => Promise<void>) | null) =>
    withDeadlockRetry(() =>
      withHeads([row.id], 'update', (tx) =>
        inFlipTransaction(async () => {
          // Only the watcher's own row takes a create's stamp and home: a row
          // another create made in the meantime is that create's item, never
          // turned into this one's copy, and the watcher's row holds the
          // bytes this create wrote. Checked under its heads, before
          // anything is written;
          // refused as a taken name (409).
          const watcherRow = raced && (await isWatcherInsert(tx, row.id, written.sha256));
          if (stamp && !watcherRow) {
            throw new FileNameTakenError(filename);
          }
          // The row as it is now, under its heads: what the bytes on disk
          // are (a write that landed since the read above is in both).
          const [locked] = await tx
            .select({ data: nodes.data, path: sql<string>`${nodes.path}::text` })
            .from(nodes)
            .where(eq(nodes.id, row.id))
            .limit(1);
          // Still the file at this folder and name: one moved or renamed
          // since the read above (a restore's, a replace upload's) is never
          // written under its old name.
          const lockedName = (locked?.data as Record<string, unknown> | null)?.filename;
          if (
            locked &&
            (locked.path !== args.parentPath ||
              typeof lockedName !== 'string' ||
              lockedName.toLowerCase() !== filename.toLowerCase())
          ) {
            throw new ConflictError(
              `upsertFile: '${filename}' was moved or renamed meanwhile; nothing was written`,
            );
          }
          const oldData = { ...((locked?.data ?? target.data ?? {}) as Record<string, unknown>) };
          if (folded) delete oldData.space_file;
          // Merge onto the node's data (as syncFileFromDisk does): rebuilding
          // it from the storage fields would drop the per-file `indexing:
          // 'metadata'` privacy flag on every editor save, so an excluded file
          // would go to full indexing. On new bytes the extractor's output is
          // cleared for a fresh run.
          const sameContent = oldData.sha256 === written.sha256;
          // When new bytes replaced the file, and who: a derived item (an
          // extracted image, an auto Table) made before it is from an older
          // version (file-history.ts); a new image pass is a person's only.
          const replaced =
            existing && !sameContent
              ? {
                  replaced_at: new Date().toISOString(),
                  replaced_by: args.personSave
                    ? 'person'
                    : args.exportSave
                      ? 'export'
                      : fileWriteActor(args.ownerId),
                }
              : null;
          // The same bytes as the row names now keep no version.
          keepAt = sameContent ? undefined : versionAbs;
          // The checked statement: exactly one row, else a refusal (a 404),
          // with the file untouched.
          const rows = await tx
            .update(nodes)
            .set({
              title: nextTitle,
              data: {
                ...fileDataAfterWrite(oldData, newData, !sameContent),
                ...(replaced ?? {}),
              },
              // Only when the caller brings tags: a plain re-upsert leaves them
              // be, and the race path above must still land them on the
              // watcher's row.
              ...(args.tags?.length
                ? { tags: [...new Set([...row.tags, 'file', ...args.tags])] }
                : {}),
              // The watcher's row of a create made for a login: that login's
              // too. Only the watcher's: a row another create made is that
              // create's file, never made private to this one's login.
              ...(watcherRow && args.loginId && !row.loginId ? { loginId: args.loginId } : {}),
              updatedAt: new Date(),
              ...(sameContent ? {} : columnsAfterContentChange(row)),
            })
            .where(eq(nodes.id, row.id))
            .returning();
          const flipped = oneRow('files', rows, 'file');
          // New bytes: the whole index again (the kind registry's `indexed`),
          // announced when this transaction commits; a new name alone
          // re-embeds.
          const u =
            (await markContentChanged(tx, { id: flipped.id, type: 'file' }, [
              ...(sameContent ? [] : (['content'] as const)),
              ...changedFields({ title: [row.title, nextTitle] }),
            ])) ?? flipped;
          // Old passages go now, not when the re-extract lands: until then
          // (and for good, should it never run) search would quote the old
          // bytes.
          if (!sameContent) await tx.delete(contentChunks).where(eq(contentChunks.nodeId, u.id));
          const out = stamp ? await restampRacedCreate(tx, u.id, stamp, home?.createWs ?? null) : u;
          // The bytes, last: a rename over the file (its old bytes kept
          // until the flip settles). A retried flip places once: the record
          // stays the one taken when the link was made.
          if (place) {
            if (!placement?.kept() && keepAt) {
              keptAs = {
                sha256: typeof oldData.sha256 === 'string' ? oldData.sha256 : null,
                filename: typeof oldData.filename === 'string' ? oldData.filename : filename,
              };
            }
            await place();
          }
          // The kept bytes' version row, in this transaction: a flip that
          // does not land takes it back with the bytes. Old bytes that were
          // not there (a row whose file was lost) keep no version. Its size
          // is the kept file's own.
          if (versionId && versionRel && versionAbs && keptAs && placement?.kept()) {
            await recordFileVersion(tx, {
              id: versionId,
              ownerId: args.ownerId,
              fileId: row.id,
              rel: versionRel,
              sizeBytes: (await fsp.stat(versionAbs)).size,
              sha256: keptAs.sha256,
              filename: keptAs.filename,
              trigger: args.restoreOf ? 'pre_restore' : 'replace',
              restoredFrom: args.restoreOf?.seq ?? null,
            });
            versionKept = true;
          }
          return out;
        }),
      ),
    );
  const updated = placement
    ? await flipThenPlace({ ...placement, flip: (place) => flip(place) })
    : await flip(null);
  if (!updated) throw new Error('upsertFile: update returned no row');
  // The history's keep and size limits, once the flip has committed (a
  // failure is logged, never the write's).
  if (versionKept) await afterOuterCommit(() => pruneFileHistory(row.id));

  return fileRowFromNode(updated);
}

/**
 * The steps of an overwrite's flip (store-broker.ts flipThenPlace): the
 * stage goes over the file a row owns as the flip's last step, its old
 * bytes kept until the flip settles. Putting them back (a flip that never
 * landed, an outer transaction that rolled back) happens in one short
 * transaction holding the row's lock, and only while the file still holds
 * this write's bytes and the row does not name them: a write that landed
 * meanwhile (another caller's, once this one's transaction let the row go)
 * is never undone. Otherwise the old bytes are left to the staged-leftover
 * sweep and it is logged. The residual: when
 * this write (A) skips because B's bytes are in the file and B's own flip
 * then fails too, B puts back the bytes it kept, A's never-landed ones; the
 * true old bytes are in A's kept copy until the reaper takes it.
 */
export function overwriteSteps(
  id: string,
  staged: StagedFile,
  /** The put-back's lock transaction (tests stand in for it). */
  lockTx: typeof brokerLockTx = brokerLockTx,
  /** Where the old bytes are kept as a version (file-history.ts), if
   *  they are: asked when the bytes are placed (overwritePlacement). */
  historyAt?: () => string | undefined,
) {
  const placement = overwritePlacement(staged, historyAt);
  const putBack = async (why: string) => {
    if (!(await placedBytesIntact(staged))) {
      console.error(
        `[files] ${why}: another write's bytes are in the file now; the old bytes this write kept are left for a sweep (a staging name: the staged-leftover sweep; a history entry no row names: the store sweep, an hour on)`,
      );
      return;
    }
    await placement.unplace();
  };
  return {
    place: placement.place,
    release: placement.release,
    discard: placement.discard,
    kept: placement.kept,
    settle: async () => (await rowNow(id)).sha256 === staged.sha256,
    unplace: async () => {
      // Decided inside the lock: never the bytes-only branch after that,
      // whatever the read-only transaction's COMMIT does.
      let decided = false;
      try {
        // A fresh system connection, never joined to the caller's open
        // transaction (its link would wait behind this one), and a bounded
        // lock wait.
        await lockTx(async (q) => {
          const rows = await q(
            `select data->>'sha256' as sha from nodes where id = $1 for update`,
            [id],
          );
          decided = true;
          if (rows[0]?.sha === staged.sha256) return; // it landed: keep it
          await putBack('an overwrite that never landed');
        });
      } catch (err) {
        if (decided) {
          console.error(
            '[files] an overwrite that never landed: its put-back transaction failed after deciding:',
            err instanceof Error ? err.message : err,
          );
          return;
        }
        // The row cannot be locked in time (a caller's open transaction
        // holds it) or the database is gone: the file is put back only while
        // it holds this write's own bytes.
        console.error(
          '[files] an overwrite that never landed: its row cannot be locked:',
          err instanceof Error ? err.message : err,
        );
        await putBack('an overwrite that never landed');
      }
    },
  };
}

/**
 * Whether a file row a create raced to is the files watcher's insert (see
 * upsertFile): not a snapshot copy or a folded member file; no grant on it
 * that a login made (granted_by: nobody has shared it); its home, if it
 * has one, is where the database homes a create that names no workspace
 * (its folder's home, else Admin), never a workspace a create chose; and
 * its bytes (data.sha256) are the ones this create wrote, `sha256`, as the
 * watcher read them off disk. Any other row is another create's item.
 * @heads-held by upsertFile (withHeads on the row).
 */
async function isWatcherInsert(
  tx: Parameters<Parameters<typeof withHeads>[2]>[0],
  id: string,
  sha256: string,
): Promise<boolean> {
  const [r] = (await tx.execute(sql`
    select coalesce(n.data->>'sha256' = ${sha256}, false)
           and not coalesce(n.data ? 'snapshot_of' or n.data ? 'space_file', false)
           and not exists (select 1 from item_grants g
                            where g.node_id = n.id and g.granted_by is not null)
           and (${itemHomeSql('n')} is null
                or ${itemHomeSql('n')} = (select ${itemHomeSql('f')} from nodes f
                                 where f.id = "public"."mantle_parent_folder"(n.owner_id, n.type, n.path))
                or ${itemHomeSql('n')} = (select w.id from workspaces w
                                 where w.owner_id = n.owner_id and w.is_admin limit 1)) as ok
      from nodes n
     where n.id = ${id}::uuid`)) as unknown as { ok: boolean }[];
  return r?.ok === true;
}

/**
 * The create stamp and home on a row a create found made by the watcher
 * (see upsertFile): the stamp merged into its data after the write (its
 * extract_skipped at the row's own time, as 0267's create stamp trigger
 * does), then its grants replaced by one home row in `createWs`, Write off.
 * The stamp goes on before the home: the home's definer takes only a row
 * that carries a copy's stamp. Snapshot copies' system work only.
 * @heads-held by upsertFile (withHeads on the row). Exported for its cells
 * only (restamp-write-role.db.test.ts); not part of the package.
 */
export async function restampRacedCreate(
  tx: Parameters<Parameters<typeof withHeads>[2]>[0],
  id: string,
  stamp: Readonly<Record<string, unknown>>,
  createWs: string | null,
): Promise<Node> {
  const s = JSON.stringify(stamp);
  await tx
    .update(nodes)
    .set({
      data: sql`case when (coalesce(${nodes.data}, '{}'::jsonb) || ${s}::jsonb) ? 'extract_skipped'
                     then jsonb_set(coalesce(${nodes.data}, '{}'::jsonb) || ${s}::jsonb, '{extract_skipped,at}',
                                    to_jsonb(greatest(clock_timestamp(), ${nodes.updatedAt})))
                     else coalesce(${nodes.data}, '{}'::jsonb) || ${s}::jsonb end`,
    })
    .where(eq(nodes.id, id));
  if (createWs) {
    // The row's grants replaced by one home in createWs, Write off, by its
    // definer (mantle_file_restamp_home, 0313): only the snapshot copies'
    // system work may, and only on a stamped copy, so no scope can turn
    // it into a grant change of its own
    // (packages/files/src/restamp-write-role.db.test.ts).
    await tx.execute(
      sql`select "public"."mantle_file_restamp_home"(${id}::uuid, ${createWs}::uuid)`,
    );
  }
  const [row] = await tx.select().from(nodes).where(eq(nodes.id, id)).limit(1);
  if (!row) throw new Error('upsertFile: the raced row is gone');
  return row;
}

/**
 * Bytes for a file node whose content lives in OBJECT STORAGE rather than the
 * host-mirrored tree. Today that means an email attachment: sync uploads the
 * bytes and records the key on `email_attachments`, then points the row at a
 * file node — `deleteFileById` already says it plainly, "the bytes are owned by
 * the email". Nothing is ever written to disk for these.
 *
 * Returns null when this node has no attachment row, and also when the object
 * itself is gone: a missing object is the same class of fact as a missing disk
 * file, so callers 404 cleanly rather than taking a 500 from the S3 client.
 */
async function storageBytesForNode(nodeId: string): Promise<Buffer | null> {
  // An email attachment is part of the private corpus: never readable below
  // admin: the system, or a scope that holds the Admin workspace (an Admin
  // user's request runs in its scope, where isSystemScope() alone would
  // answer null, so an attachment's copy would be a 400 and a folder copy
  // would stop partway). The caller read the
  // file node first (readFileById, openFileById: the item check); the
  // attachment row and its object are the named system step.
  if (!(await adminOrSystemScope())) return null;
  return systemStep('attachment-bytes', { items: [nodeId], need: 'read' }, async () => {
    const [attachment] = await db
      .select({ storageKey: emailAttachments.storageKey })
      .from(emailAttachments)
      .where(eq(emailAttachments.fileNodeId, nodeId))
      .limit(1);
    if (!attachment?.storageKey) return null;
    try {
      const { body } = await getContent(attachment.storageKey);
      const chunks: Buffer[] = [];
      for await (const chunk of body) chunks.push(Buffer.from(chunk));
      return Buffer.concat(chunks);
    } catch {
      return null;
    }
  });
}

/**
 * Read one file node's bytes, from wherever they actually live.
 *
 * Three sources, in order: inline `data.content` (text files), the
 * host-mirrored disk tree, then object storage. That last fallback exists
 * because an email attachment has NO disk presence at all and no
 * `data.filename` to build a path from: without it,
 * `/api/files/files/<id>?raw=1` would answer a chat link to an attachment
 * with `{"error": "not found"}`.
 *
 * `path` is null when the bytes did not come from disk: no caller reads it,
 * but returning a disk path we never touched would be a lie.
 */
export async function readFileById(args: {
  ownerId: string;
  fileId: string;
}): Promise<{ row: FileRow; bytes: Buffer; path: string | null } | null> {
  const [node] = await db
    .select()
    .from(nodes)
    .where(and(eq(nodes.id, args.fileId), eq(nodes.ownerId, args.ownerId)))
    .limit(1);
  if (!node || node.type !== 'file') return null;
  const data = (node.data ?? {}) as Record<string, unknown>;
  const filename = String(data.filename ?? '');
  // A folded member file keeps its bytes in its old space's directory.
  const filePath = foldedFilePath(node) ?? diskPathForFile(node.path, filename);

  // Prefer cached content for text files to avoid disk reads in the hot path.
  if (typeof data.content === 'string') {
    return { row: fileRowFromNode(node), bytes: Buffer.from(data.content, 'utf8'), path: filePath };
  }

  // Disk next — the normal home for an uploaded binary. A node with no usable
  // path (no `data.filename`) skips straight to storage rather than failing.
  if (filePath) {
    const { promises: fs } = await import('node:fs');
    try {
      return { row: fileRowFromNode(node), bytes: await fs.readFile(filePath), path: filePath };
    } catch (err) {
      // Bytes gone from the mirrored tree (edited out-of-band, half-completed
      // delete) — fall through to storage before giving up.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  const stored = await storageBytesForNode(node.id);
  if (!stored) return null;
  return { row: fileRowFromNode(node), bytes: stored, path: null };
}

/**
 * {@link readFileById}'s streaming twin, for serving a download: the same
 * three sources in the same order, but a file on disk is opened as a stream
 * with its size from `stat`, so a large file never sits in memory. Inline text
 * and an object-storage attachment are already bounded (the inline cap, and
 * an attachment is admin-only) and come back as a one-chunk stream.
 */
export async function openFileById(args: {
  ownerId: string;
  fileId: string;
}): Promise<{ row: FileRow; stream: Readable; size: number } | null> {
  const [node] = await db
    .select()
    .from(nodes)
    .where(and(eq(nodes.id, args.fileId), eq(nodes.ownerId, args.ownerId)))
    .limit(1);
  if (!node || node.type !== 'file') return null;
  const data = (node.data ?? {}) as Record<string, unknown>;
  const row = fileRowFromNode(node);
  const whole = (bytes: Buffer) => ({ row, stream: Readable.from([bytes]), size: bytes.length });

  if (typeof data.content === 'string') return whole(Buffer.from(data.content, 'utf8'));

  const filePath = foldedFilePath(node) ?? diskPathForFile(node.path, String(data.filename ?? ''));
  if (filePath) {
    try {
      const st = await fsp.stat(filePath);
      if (st.isFile()) return { row, stream: createReadStream(filePath), size: st.size };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  const stored = await storageBytesForNode(node.id);
  return stored ? whole(stored) : null;
}

/**
 * Count the nodes ingest derived from this file (extracted images,
 * auto-imported tables, pages/notes/tables from the *_from_file tools):
 * everything whose `data.sourceFileId` points here. One GROUP BY, served by
 * the partial index from migration 0141. Module-private:
 * deleteFileById's has_derived refusal is its one caller;
 * `@mantle/content`'s `reapDerivedFromFile` is the matching delete.
 */
async function countDerivedFromFile(args: {
  ownerId: string;
  fileId: string;
}): Promise<DerivedCounts> {
  // Every derived item, brain-wide: one the caller's scope
  // does not read is stranded by the file's delete all the same. Numbers
  // only, by the named system step, after the file's manage check (the
  // step's own).
  const rows = await systemStep('derived-items', { items: [args.fileId], need: 'manage' }, () =>
    db
      .select({
        kind: derivedKindSql(sql`${nodes.type}`, sql`${nodes.data}`),
        n: sql<number>`count(*)::int`,
      })
      .from(nodes)
      .where(
        and(eq(nodes.ownerId, args.ownerId), sql`${nodes.data}->>'sourceFileId' = ${args.fileId}`),
      )
      .groupBy(sql`1`),
  );
  return derivedCountsOf(rows);
}

/** Drawings whose `file_refs` still map some BinaryFile to this file node.
 *  jsonb_each_text because the keys are Excalidraw's ids, so the file node id
 *  is a VALUE in the map, not a key. */
async function drawsReferencingFile(
  ownerId: string,
  fileId: string,
): Promise<{ drawings: { id: string; title: string }[]; hidden: number }> {
  // Every drawing that places the image, brain-wide: one
  // the caller's scope does not read breaks all the same (and reads the
  // working draft only where the scope may edit). Found by the named
  // system step after the file's manage check (the step's own: only a
  // delete asks this); only the ones the caller's scope reads are named
  // back, the others counted.
  const all = await systemStep('derived-items', { items: [fileId], need: 'manage' }, () =>
    drawingsPlacing(ownerId, fileId),
  );
  if (all.length === 0 || isSystemScope()) return { drawings: all, hidden: 0 };
  const seen = new Set(
    (
      await db
        .select({ id: nodes.id })
        .from(nodes)
        .where(
          inArray(
            nodes.id,
            all.map((d) => d.id),
          ),
        )
    ).map((r) => r.id),
  );
  return {
    drawings: all.filter((d) => seen.has(d.id)),
    hidden: all.filter((d) => !seen.has(d.id)).length,
  };
}

/** The drawings that place file `fileId` on their canvas (drawsReferencingFile). */
async function drawingsPlacing(
  ownerId: string,
  fileId: string,
): Promise<{ id: string; title: string }[]> {
  const rows = await db
    .select({ id: nodes.id, title: nodes.title })
    .from(draws)
    .innerJoin(nodes, eq(nodes.id, draws.nodeId))
    .where(
      and(
        eq(nodes.ownerId, ownerId),
        eq(nodes.type, 'draw'),
        // The map alone is NOT enough. `file_refs` is append-only: nothing
        // prunes an entry when the image is deleted from the canvas, so a
        // map-only check would refuse the delete and tell the user to "remove
        // it from the drawing first" for an image they already removed, with
        // no way to comply. So confirm the image is genuinely placed: some
        // live (non-deleted) element in the committed scene — or in the
        // working draft, which is still the user's work — must reference the
        // BinaryFile id that maps to this file.
        sql`EXISTS (
          SELECT 1
          FROM jsonb_each_text(${draws.fileRefs}) AS ref
          CROSS JOIN LATERAL (
            SELECT ${draws.scene} AS doc
            UNION ALL
            SELECT COALESCE(${draws.draftScene}, '{}'::jsonb)
          ) AS scenes
          CROSS JOIN LATERAL jsonb_array_elements(
            CASE
              WHEN jsonb_typeof(scenes.doc -> 'elements') = 'array'
              THEN scenes.doc -> 'elements'
              ELSE '[]'::jsonb
            END
          ) AS el
          WHERE ref.value = ${fileId}
            AND el ->> 'fileId' = ref.key
            AND COALESCE((el ->> 'isDeleted')::boolean, false) = false
        )`,
      ),
    );
  return rows;
}

/** Why a file may not be deleted whatever the caller confirms, or null:
 *  an email attachment, or an image a drawing places. */
export type FileDeleteBlock =
  | { reason: 'attachment' }
  | {
      reason: 'in_drawing';
      /** The drawings placing it that the caller reads. */
      drawings: { id: string; title: string }[];
      /** How many more place it that the caller does not read, when any. */
      hiddenDrawings?: number;
    };

/**
 * The refusals of a file's delete that no confirm resolves (one place for
 * deleteFileById and the confirmed cascade, which asks it BEFORE its
 * irreversible reap). Asked after the file's manage check (the
 * drawings' step asks it again).
 */
export async function fileDeleteBlock(
  ownerId: string,
  fileId: string,
): Promise<FileDeleteBlock | null> {
  // A drawing check's crop: only a caller that may file crops deletes one
  // (thrown as the edit check's refusal, 403).
  const [own] = await db
    .select({ data: nodes.data })
    .from(nodes)
    .where(eq(nodes.id, fileId))
    .limit(1);
  if (own && isDrawingCheckCrop(own)) await assertCropDeletable(ownerId);
  // Block deletion of a file that's an email attachment: email_attachments
  // .file_node_id is ON DELETE RESTRICT, so a bare delete would raise an FK
  // violation and surface as a 500. Return a clean refusal the caller can show
  // instead: the bytes are owned by the email; delete it from there.
  const [attachment] = await db
    .select({ id: emailAttachments.id })
    .from(emailAttachments)
    .where(eq(emailAttachments.fileNodeId, fileId))
    .limit(1);
  if (attachment) return { reason: 'attachment' };
  // Block deletion of an image a drawing still places on its canvas. There is
  // no FK to lean on: `draws.file_refs` is a jsonb map (BinaryFile id → file
  // node id), so a bare delete would succeed and leave the drawing quietly
  // broken: the canvas loses the image on next open while the committed
  // snapshot keeps showing it, because exportToSvg inlines image bytes. Two
  // surfaces disagreeing forever, with no error anywhere. Refuse instead, and
  // name the drawings so the caller can say where to remove it.
  const inDrawings = await drawsReferencingFile(ownerId, fileId);
  if (inDrawings.drawings.length + inDrawings.hidden > 0) {
    return {
      reason: 'in_drawing',
      drawings: inDrawings.drawings,
      ...(inDrawings.hidden > 0 ? { hiddenDrawings: inDrawings.hidden } : {}),
    };
  }
  return null;
}

export async function deleteFileById(args: {
  ownerId: string;
  fileId: string;
  /** Skip the has_derived refusal. Callers set this AFTER reaping (or
   *  explicitly accepting) the file's derived nodes — see
   *  `reapDerivedFromFile` in `@mantle/content`. */
  deleteDerived?: boolean;
}): Promise<{
  ok: boolean;
  reason?: 'not_found' | 'attachment' | 'has_derived' | 'in_drawing';
  /** Populated on the in_drawing refusal: the drawings still using this
   *  image that the caller reads. */
  drawings?: { id: string; title: string }[];
  /** On the in_drawing refusal: how many more place it that the caller
   *  does not read, when any. */
  hiddenDrawings?: number;
  /** Populated on the has_derived refusal so the caller can show what a
   *  cascade would remove before asking again with `deleteDerived: true`. */
  derived?: DerivedCounts;
}> {
  const [node] = await db
    .select()
    .from(nodes)
    .where(and(eq(nodes.id, args.fileId), eq(nodes.ownerId, args.ownerId)))
    .limit(1);
  if (!node || node.type !== 'file') return { ok: false, reason: 'not_found' };
  // The item check first: a delete is the manage of the
  // file (its home's Moderators), asked in the caller's scope before any
  // brain-wide count below; refused as the delete statement refused it
  // (not found). System work is not checked.
  if ((await itemWriteVerdicts([node.id], 'manage')).get(node.id) !== 'ok') {
    return { ok: false, reason: 'not_found' };
  }
  const blocked = await fileDeleteBlock(args.ownerId, node.id);
  if (blocked) return { ok: false, ...blocked };
  // Refuse when ingest derived nodes from this file and the caller hasn't
  // opted in: a bare delete would strand them (data.sourceFileId is JSONB —
  // no FK cascade reaches them). The refusal carries counts so the caller can
  // confirm, reap, and retry with the flag. Count-first keeps the failure
  // mode measurable: the dangling_source_file audit check flags anything a
  // mid-reap crash leaves behind.
  if (!args.deleteDerived) {
    const derived = await countDerivedFromFile({ ownerId: args.ownerId, fileId: node.id });
    if (derived.total > 0) return { ok: false, reason: 'has_derived', derived };
  }
  const data = (node.data ?? {}) as Record<string, unknown>;
  const filename = String(data.filename ?? '');
  // Heads first: the file and its folder.
  // The checked statement: exactly one row. A delete the database's row
  // rules left at none (a caller that may read the file but not delete it)
  // is a refusal, and the bytes stay.
  // What the bytes are, read under the row's lock: the commit hook below
  // unlinks only these.
  let was: FileIdentity | null = null;
  // A deleted file keeps its bytes as a last version (file history): the
  // purge's clock starts at that delete, and nothing is lost before it.
  const keepsHistory = !!filename && !foldedFilePath(node) && fileHistoryKept(node.path);
  let kept = false;
  try {
    await withDeadlockRetry(() =>
      withNodeDeleteHeads([node.id], async (tx) => {
        // Linked under the row's lock, the row written before its file's
        // delete (the row needs the file there). A delete that does not
        // land leaves a link no row names: the store sweep's.
        const at = keepsHistory ? diskPathForFile(node.path, filename) : null;
        if (at) {
          const versionId = randomUUID();
          const rel = fileVersionRelPath(args.ownerId, node.id, versionId);
          const abs = fileVersionAbsPath(rel);
          if (await keepBytesAt(at, abs)) {
            await recordFileVersion(tx, {
              id: versionId,
              ownerId: args.ownerId,
              fileId: node.id,
              rel,
              sizeBytes: (await fsp.stat(abs)).size,
              sha256: typeof data.sha256 === 'string' ? data.sha256 : null,
              filename,
              trigger: 'pre_delete',
            });
            kept = true;
          }
        }
        const rows = await tx
          .delete(nodes)
          .where(eq(nodes.id, node.id))
          .returning({ id: nodes.id });
        oneRow('files', rows, 'file');
        if (filename && !foldedFilePath(node)) was = await fileIdentity(node.path, filename);
      }),
    );
  } catch (err) {
    if (err instanceof StoreRefusedError) return { ok: false, reason: 'not_found' };
    throw err;
  }
  // The bytes go once the row's delete has committed (a crash in between
  // leaves a file the watcher brings back, never a row without bytes).
  // A folded member file has its bytes in its old space's directory, named
  // by its id: the tree path its name builds is another file's. Its bytes
  // stay where they are.
  // Inside an outer transaction (a login's open write transaction, a
  // personal space) the delete was a savepoint: the bytes go once that one
  // commits, never before.
  // Only the bytes the delete saw: a file made again under the name in the
  // same outer transaction is another inode and stays.
  const seen = was as FileIdentity | null;
  if (seen) await afterOuterCommit(() => deleteFileIfSame(node.path, filename, seen));
  // The box's history cap holds the kept bytes too.
  if (kept) await afterOuterCommit(() => pruneFileHistory(null));
  // Reap the cached thumbnail derivatives too — keyed by content hash, so a
  // deleted photo doesn't leave its preview behind. Best-effort.
  void deleteThumbnailsFor(typeof data.sha256 === 'string' ? (data.sha256 as string) : null);
  await removeFileDbNamesAfterCommit(node.id);
  return { ok: true };
}

/** Whether a file is at this path now. */
async function isOnDisk(absPath: string): Promise<boolean> {
  return fsp.stat(absPath).then(
    (s) => s.isFile(),
    () => false,
  );
}

/**
 * Sync a file the watcher just observed on disk into the DB without
 * re-writing it. Differs from `upsertFile` in two ways:
 *
 *   1. Bytes are NOT written back to disk — they're already there.
 *      Calling `upsertFile` would trigger another change event and
 *      we'd loop forever.
 *   2. If the DB row already has the same sha256, we no-op. This
 *      catches editor-save-twice and our own UI writes (which set
 *      sha256 before chokidar even reports the change).
 *
 * Returns 'noop' | 'inserted' | 'updated' so the watcher can log, or
 * 'skipped' (logged here) for a disk file that takes a folded member file's
 * name.
 */
export async function syncFileFromDisk(args: {
  ownerId: string;
  parentPath: string;
  filename: string;
  /** The file read whole (a small file), or its sha256 and size hashed as
   *  a stream (a large one, never held in memory: the watcher). */
  bytes: Buffer | { sha256: string; size: number };
  /** Where the watcher saw the file. A new row is made only while the file
   *  is still there (looked at after the folder's heads): 'skipped' if not. */
  diskPath?: string;
}): Promise<{ status: 'noop' | 'inserted' | 'updated' | 'skipped'; nodeId: string | null }> {
  if (!isFilesPath(args.parentPath)) {
    throw new Error(`syncFileFromDisk: parent '${args.parentPath}' is outside the files root`);
  }
  // The name is PRESERVED, not sanitised, and that is the whole point of this
  // function. `sanitizeFilename` exists to invent a safe name when WE write the
  // bytes (`upsertFile`); here the file already exists and the operator named
  // it. Sanitising lowercases, so `Plan.XML` on disk was recorded as `plan.xml`
  // — and `data.filename` is what `diskPathForFile` reconstructs the path from.
  // On a case-sensitive filesystem that path does not exist, so `loadFileBytes`
  // returned null and the extractor indexed the FILENAME ALONE while reporting
  // success. `deleteFileByPath` never sanitised, so the two halves of this
  // module also disagreed about the key and an orphaned node outlived its file.
  //
  // Validate instead of transform. `ltreeForDiskPath` already resolved this
  // against the files root and rejected anything climbing out of it, so a
  // separator or dot-segment here means the caller bypassed that guard.
  const filename = args.filename.trim();
  if (!isSafeDiskBasename(filename)) {
    throw new Error(`syncFileFromDisk: unsafe filename '${args.filename}'`);
  }
  // Compute hash locally; no disk write.
  const { createHash } = await import('node:crypto');
  const whole = Buffer.isBuffer(args.bytes) ? args.bytes : null;
  const sha256 = whole
    ? createHash('sha256').update(whole).digest('hex')
    : (args.bytes as { sha256: string }).sha256;
  const size = whole ? whole.byteLength : (args.bytes as { size: number }).size;
  const ext = extOf(filename);
  const mime = mimeForExt(ext);
  const isText = TEXT_EXTS.has(ext);

  // Make sure the parent folder exists in the DB. If chokidar saw a
  // file under a directory we don't know about, lazy-create the
  // branch chain. The watcher caller is the one in charge of
  // mirroring whole subtrees consistently.
  const [parent] = await db
    .select({ id: nodes.id })
    .from(nodes)
    .where(
      and(
        eq(nodes.ownerId, args.ownerId),
        eq(nodes.type, 'branch'),
        sql`${nodes.path}::text = ${args.parentPath}`,
      ),
    )
    .limit(1);
  if (!parent) {
    // A directory made on disk deeper than the tree allows stays out of the
    // brain: the caller (the watcher) logs the refusal and moves on.
    assertFilesFolderDepth(args.parentPath, 'syncFileFromDisk');
    await ensureBranchChain(args.ownerId, args.parentPath);
  }

  const [existing] = await db
    .select()
    .from(nodes)
    .where(
      and(
        eq(nodes.ownerId, args.ownerId),
        eq(nodes.type, 'file'),
        sql`${nodes.path}::text = ${args.parentPath}`,
        sql`lower(${nodes.data}->>'filename') = lower(${filename})`,
        // A folded member file is not in the tree: its bytes are in its old
        // space's directory, and a tree file of its name is another file.
        sql`not coalesce(${nodes.data} ? 'space_file', false)`,
      ),
    )
    .limit(1);

  const content = whole && isText && size <= TEXT_BYTE_CAP ? whole.toString('utf8') : null;

  const newData: Record<string, unknown> = {
    filename,
    extension: ext,
    mime_type: mime,
    size_bytes: size,
    sha256,
    ...(content != null ? { content } : {}),
  };

  if (existing) {
    const oldData = (existing.data ?? {}) as Record<string, unknown>;
    // Same bytes? Watcher fired but nothing changed — likely an
    // atime tick or our own UI write that already populated the row.
    if (oldData.sha256 === sha256) {
      return { status: 'noop', nodeId: existing.id };
    }
    // MERGE onto the existing data — never replace it. A wholesale
    // `{...newData}` here silently destroyed everything the storage fields
    // don't cover: the per-file `indexing: 'metadata'` privacy flag (a
    // host-side re-save would revert a deliberately-excluded file to FULL
    // indexing), video_ingest provenance (sourceUrl/sourceFileId), and the
    // extractor's own summary/indexing_applied bookkeeping. The stale
    // extraction fields ARE cleared (fileDataAfterWrite), and the node's old
    // chunks with them: content changed, so all of it is recomputed by the
    // node_ingested notify below.
    // Heads first: the chunk delete needs them.
    const [updated] = await withDeadlockRetry(() =>
      withHeads([existing.id], 'update', async (tx) => {
        const rows = await tx
          .update(nodes)
          .set({
            title: filename,
            data: fileDataAfterWrite(oldData, newData, true),
            updatedAt: new Date(),
            ...columnsAfterContentChange(existing),
          })
          .where(eq(nodes.id, existing.id))
          .returning({ id: nodes.id });
        // New bytes: the whole index again, announced at commit.
        await markContentChanged(tx, { id: existing.id, type: 'file' }, ['content']);
        await tx.delete(contentChunks).where(eq(contentChunks.nodeId, existing.id));
        return rows;
      }),
    );
    if (!updated) throw new Error('syncFileFromDisk: update returned no row');
    return { status: 'updated', nodeId: updated.id };
  }
  // No tree row of this name: a folded member file of this name in
  // this folder, any case, has its bytes in its old space's directory, so
  // the disk cannot see the name is taken. A disk file of that name never
  // becomes a brain file beside it (a second file of one name, or, on an
  // exact name, the folded row's own by the conflict below): skipped and
  // logged, the disk file left as it is.
  const [folded] = await db
    .select({ id: nodes.id })
    .from(nodes)
    .where(
      and(
        eq(nodes.ownerId, args.ownerId),
        eq(nodes.type, 'file'),
        sql`${nodes.path}::text = ${args.parentPath}`,
        sql`lower(${nodes.data}->>'filename') = lower(${filename})`,
        sql`coalesce(${nodes.data} ? 'space_file', false)`,
      ),
    )
    .limit(1);
  if (folded) {
    console.warn(
      `[files] SKIPPED ${args.parentPath}/${filename}: a folded member file (${folded.id}) has this name; the disk file was left as it is, no node made`,
    );
    return { status: 'skipped', nodeId: null };
  }

  // Heads first: the folder it lands in, shared.
  const insertedRows = await withDeadlockRetry(() =>
    withNodeInsertHeads(args.ownerId, [{ type: 'file', path: args.parentPath }], async (tx) => {
      // The file is still on disk here, looked at after the heads: a move
      // or rename of it or its folder that held them has placed its disk
      // and committed, and its rows went with it. The watcher read these
      // bytes before that; a row made now would sit at a path with no
      // bytes, and its extract would index the file's name as the document
      // (an agent moved a folder, then renamed it: every file in it twice,
      // once with no bytes).
      if (args.diskPath && !(await isOnDisk(args.diskPath))) return null;
      return (
        tx
          .insert(nodes)
          .values({
            ownerId: args.ownerId,
            type: 'file',
            title: filename,
            slug: filename,
            path: args.parentPath,
            data: newData,
            tags: ['file'],
          })
          // A file is unique per (owner, folder, filename): migration 0184. The one
          // clash left is a race: an upload wrote these bytes and inserted its node
          // between our lookup and this insert. That node IS this file; no-op.
          .onConflictDoNothing({
            target: [nodes.ownerId, nodes.path, nodes.slug],
            where: sql`${nodes.slug} is not null and ${nodes.type} = 'file'`,
          })
          .returning({ id: nodes.id })
      );
    }),
  );
  if (insertedRows === null) {
    log('files').warn(
      `SKIPPED ${args.parentPath}/${filename}: gone from disk (moved or renamed) after the watcher read it; no node made at the old path`,
    );
    return { status: 'skipped', nodeId: null };
  }
  const [inserted] = insertedRows;
  if (!inserted) {
    const [winner] = await db
      .select({ id: nodes.id })
      .from(nodes)
      .where(
        and(
          eq(nodes.ownerId, args.ownerId),
          eq(nodes.type, 'file'),
          sql`${nodes.path}::text = ${args.parentPath}`,
          eq(nodes.slug, filename),
        ),
      )
      .limit(1);
    if (!winner) throw new Error('syncFileFromDisk: insert returned no row');
    return { status: 'noop', nodeId: winner.id };
  }
  return { status: 'inserted', nodeId: inserted.id };
}

/** Delete a file row by its on-disk coordinates. Used by the watcher
 *  when a file disappears from disk. */
export async function deleteFileByPath(args: {
  ownerId: string;
  parentPath: string;
  filename: string;
}): Promise<{ ok: boolean }> {
  // One statement, the path and name in its WHERE: a move that commits
  // while this waits on the row lock is re-checked against the moved row
  // (READ COMMITTED re-evaluates the WHERE), so the watcher's unlink for the
  // old path never deletes a file that just moved, as a select-then-delete
  // by id could.
  const where = and(
    eq(nodes.ownerId, args.ownerId),
    eq(nodes.type, 'file'),
    sql`${nodes.path}::text = ${args.parentPath}`,
    sql`lower(${nodes.data}->>'filename') = lower(${args.filename})`,
    // A tree file gone from disk is never a folded member file: its bytes
    // are not in the tree.
    sql`not coalesce(${nodes.data} ? 'space_file', false)`,
  );
  // Heads first: the ids are read only to know whose heads to take; the
  // delete keeps the path and name in its WHERE, and a move holds the same
  // heads, so the re-check above still holds.
  const ids = (await db.select({ id: nodes.id }).from(nodes).where(where)).map((r) => r.id);
  if (ids.length === 0) return { ok: false };
  const done = await withDeadlockRetry(() =>
    withNodeDeleteHeads(ids, async (tx) => {
      // A file with history gone from disk: a `pre_delete` marker (no
      // bytes, they are gone) starts the purge's 30 days at this delete.
      // Written before the row's delete (the row needs the file there);
      // the markers of a file the delete did not take go with it.
      const marked: { id: string; fileId: string }[] = [];
      if (fileHistoryKept(args.parentPath)) {
        const withHistory = await tx
          .selectDistinct({ id: nodeSnapshots.nodeId })
          .from(nodeSnapshots)
          .where(and(inArray(nodeSnapshots.nodeId, ids), eq(nodeSnapshots.nodeKind, 'file')));
        for (const { id } of withHistory) {
          const versionId = randomUUID();
          await recordFileVersion(tx, {
            id: versionId,
            ownerId: args.ownerId,
            fileId: id,
            rel: null,
            sizeBytes: 0,
            sha256: null,
            filename: args.filename,
            trigger: 'pre_delete',
          });
          marked.push({ id: versionId, fileId: id });
        }
      }
      const gone = await tx
        .delete(nodes)
        .where(and(where, inArray(nodes.id, ids)))
        .returning({ id: nodes.id });
      const left = marked.filter((m) => !gone.some((g) => g.id === m.fileId)).map((m) => m.id);
      if (left.length > 0) await tx.delete(nodeSnapshots).where(inArray(nodeSnapshots.id, left));
      return gone;
    }),
  );
  for (const { id } of done) await removeFileDbNamesAfterCommit(id);
  return { ok: done.length > 0 };
}

/** Lazy-mkdir for an arbitrary ltree path under `files.*`. Inserts a
 *  branch node for every missing label so the watcher can pick up files
 *  created in folders the UI hasn't seen yet. */
async function ensureBranchChain(ownerId: string, ltreePath: string): Promise<void> {
  if (!isFilesPath(ltreePath)) return;
  const segments = ltreePath.split('.');
  for (let i = 1; i <= segments.length; i++) {
    const prefix = segments.slice(0, i).join('.');
    const label = segments[i - 1]!;
    const slug = label.replace(/_/g, '-');
    // Heads first: the folder it lands in, shared.
    await withDeadlockRetry(() =>
      withNodeInsertHeads(ownerId, [{ type: 'branch', path: prefix }], async (tx) => {
        await tx
          .insert(nodes)
          .values({
            ownerId,
            type: 'branch',
            title: slug,
            slug,
            path: prefix,
            data: { description: '', slug },
          })
          .onConflictDoNothing({
            target: [nodes.ownerId, nodes.path],
            where: sql`${nodes.type} = 'branch'`,
          });
      }),
    );
  }
}

export async function renameFileById(args: {
  ownerId: string;
  fileId: string;
  /** New basename WITHOUT the extension. Extension is preserved. */
  newStem: string;
}): Promise<FileRow | null> {
  const [node] = await db
    .select()
    .from(nodes)
    .where(and(eq(nodes.id, args.fileId), eq(nodes.ownerId, args.ownerId)))
    .limit(1);
  if (!node || node.type !== 'file') return null;
  // Edit first: a caller that may not rename the file learns nothing of the folder (a name taken by a file it does
  // not read). The database's refusal stays the authority.
  await assertItemRight(node.id, 'edit');
  const data = (node.data ?? {}) as Record<string, unknown>;
  const oldFilename = String(data.filename ?? '');
  const ext = String(data.extension ?? extOf(oldFilename));
  const sanitisedStem = sanitizeFilename(`${args.newStem}.${ext}`);
  if (!sanitisedStem) return null;
  const newFilename = sanitisedStem;
  if (newFilename === oldFilename) return fileRowFromNode(node);
  // A read-only snapshot copy keeps its name.
  assertNotSnapshotCopy(node);
  // A folded member file: its bytes are named by its id, not its name, so
  // the disk does not refuse a name another file in the folder has. Its
  // name stays unique there, ignoring case; and a tree
  // file does not take a folded file's name either.
  const taken = await fileNameTaken(args.ownerId, node.path, newFilename);
  if (taken && taken.id !== node.id && (taken.folded || foldedFilePath(node))) {
    throw new ConflictError(`renameFile: '${newFilename}' already exists in this folder`);
  }
  // The row first (store-broker.ts flipThenPlace), the checked statement
  // (exactly one row, else a refusal with the disk untouched), then the
  // rename on disk as the transaction's last step; a flip that never landed
  // puts the name back, so a rename the database refuses never moves the
  // file.
  const onDisk = !foldedFilePath(node);
  const updated = await flipThenPlace({
    flip: (place) =>
      withDeadlockRetry(() =>
        withHeads([node.id], 'update', (tx) =>
          inFlipTransaction(async () => {
            const rows = await tx
              .update(nodes)
              .set({
                title: newFilename,
                slug: newFilename,
                data: { ...data, filename: newFilename },
                updatedAt: new Date(),
              })
              .where(eq(nodes.id, node.id))
              .returning();
            const written = oneRow('files', rows, 'file');
            // A new name re-embeds (the kind registry's `indexed`): the
            // vector from the name and the summary it keeps, no model call;
            // a name-only file re-runs its spine, no model either.
            const u =
              (await markContentChanged(
                tx,
                { id: node.id, type: 'file' },
                changedFields({ title: [node.title, newFilename] }),
              )) ?? written;
            if (onDisk) await place();
            return u;
          }),
        ),
      ),
    place: async () => {
      await renameFileOnDisk(node.path, oldFilename, newFilename);
    },
    unplace: async () => {
      await renameFileOnDisk(node.path, newFilename, oldFilename);
    },
    settle: async () => (await rowNow(node.id)).filename === newFilename,
  });
  return fileRowFromNode(updated);
}

export async function bulkDeleteFiles(args: { ownerId: string; fileIds: string[] }): Promise<{
  deleted: number;
  /** Files refused because ingest derived nodes from them — the caller shows
   *  the counts and retries the confirmed set via the cascade path. */
  hasDerived: Array<{ fileId: string; derived: DerivedCounts }>;
  /** Files refused for a reason the caller cannot resolve by confirming.
   *  Reported so a refusal is never a silent no-op: without this, deleting a
   *  guarded file returned `{deleted: 0}` and the UI said nothing at all,
   *  while a mixed selection reported "Deleted N" and quietly left the rest. */
  refused: BulkDeleteRefusal[];
}> {
  let deleted = 0;
  const hasDerived: Array<{ fileId: string; derived: DerivedCounts }> = [];
  const { allowed, refused } = await bulkDeleteGate(args.fileIds);
  for (const id of allowed) {
    const res = await deleteFileById({ ownerId: args.ownerId, fileId: id });
    if (res.ok) deleted++;
    else if (res.reason === 'has_derived' && res.derived) {
      hasDerived.push({ fileId: id, derived: res.derived });
    } else refused.push(bulkRefusalOf(id, res));
  }
  return { deleted, hasDerived, refused };
}

/** One file a bulk delete did not delete, and why (never a silent skip):
 *  an email attachment, placed in a drawing (the ones the caller reads
 *  named, the others counted), not found (no such file, or one the
 *  caller's scope does not read: one answer), or one it reads but may not
 *  delete (forbidden). */
export type BulkDeleteRefusal = {
  fileId: string;
  reason: 'attachment' | 'in_drawing' | 'not_found' | 'forbidden';
  drawings?: Array<{ id: string; title: string }>;
  hiddenDrawings?: number;
};

/**
 * The item check of a bulk delete: every id the body names
 * passes the manage check the single delete asks (DELETE
 * /api/files/files/:id, assertItemRight), in the caller's scope, before
 * anything is deleted: the ones that pass, and a refusal for each that does
 * not, so no id the scope does not read or manage is left out of the answer
 * silently.
 */
export async function bulkDeleteGate(
  fileIds: readonly string[],
): Promise<{ allowed: string[]; refused: BulkDeleteRefusal[] }> {
  const verdicts = await itemWriteVerdicts(fileIds, 'manage');
  const allowed: string[] = [];
  const refused: BulkDeleteRefusal[] = [];
  for (const id of new Set(fileIds)) {
    const v = verdicts.get(id);
    if (v === 'ok') allowed.push(id);
    else refused.push({ fileId: id, reason: v === 'no_edit' ? 'forbidden' : 'not_found' });
  }
  // A drawing check's crop, for a caller that may not delete one
  // (fileDeleteBlock's refusal): forbidden, before anything is deleted.
  const crops = allowed.length
    ? await db
        .select({ id: nodes.id, ownerId: nodes.ownerId, data: nodes.data })
        .from(nodes)
        .where(inArray(nodes.id, allowed))
    : [];
  const ofCrops = crops.filter((n) => isDrawingCheckCrop(n));
  const cropIds = new Set(ofCrops.map((n) => n.id));
  if (ofCrops[0] && (await callerMayEditFolder(ofCrops[0].ownerId, FILES_ROOT_LABEL)) === false) {
    return {
      allowed: allowed.filter((id) => !cropIds.has(id)),
      refused: [
        ...refused,
        ...[...cropIds].map((fileId) => ({ fileId, reason: 'forbidden' as const })),
      ],
    };
  }
  return { allowed, refused };
}

/** A refused single delete as a bulk refusal. */
export function bulkRefusalOf(
  fileId: string,
  res: {
    reason?: 'not_found' | 'attachment' | 'has_derived' | 'in_drawing';
    drawings?: Array<{ id: string; title: string }>;
    hiddenDrawings?: number;
  },
): BulkDeleteRefusal {
  if (res.reason === 'in_drawing') {
    return {
      fileId,
      reason: 'in_drawing',
      drawings: res.drawings ?? [],
      ...(res.hiddenDrawings ? { hiddenDrawings: res.hiddenDrawings } : {}),
    };
  }
  if (res.reason === 'attachment') return { fileId, reason: 'attachment' };
  return { fileId, reason: 'not_found' };
}

/** The provenance circuit_verify stamps on the crops it files under
 *  Auto-filed > Drawing checks (@mantle/tools circuit-trace/checks-store.ts):
 *  the evidence a stored answer links to. */
export const DRAWING_CHECK_PROVENANCE = 'drawing-check';

/** Whether a file is a drawing check's crop. */
export function isDrawingCheckCrop(node: Pick<Node, 'data'>): boolean {
  return (node.data as Record<string, unknown> | null)?.provenance === DRAWING_CHECK_PROVENANCE;
}

const CROP_REPLACE_REFUSED =
  "This file is a drawing check's evidence: its bytes are what the image check saw, so they are never replaced. Upload the new picture under another name, or run the check again (circuit_verify) for new crops.";
const CROP_DELETE_REFUSED =
  "This file is a drawing check's evidence: only the owner or an Admin (who may file the checks' crops) deletes it.";

/** Throws the edit check's refusal (403) unless the caller may delete a
 *  drawing check's crop: one that may change the Files root, as filing
 *  crops asks (checks-store.ts; the owner, an Admin, system work). The
 *  stored answer opens a crop by its id, so a writer of the Drawing checks
 *  folder must not swap or drop the evidence a row names. */
async function assertCropDeletable(ownerId: string): Promise<void> {
  if ((await callerMayEditFolder(ownerId, FILES_ROOT_LABEL)) === false) {
    throw Object.assign(editCheckRefusalError('no_edit'), { message: CROP_DELETE_REFUSED });
  }
}

/** A file name a caller may not write over: a file it cannot read, or one
 *  it may read but not change. A ConflictError: 409 and its message by the
 *  one domain error table. */
export class FileNameTakenError extends ConflictError {
  constructor(filename: string) {
    super(`writeFile: '${filename}' already exists in this folder`);
    this.name = 'FileNameTakenError';
  }
}

/** The file already under a name an upload brought other bytes for. */
export type FileNameClash = { id: string; sha256: string | null; sizeBytes: number; name: string };

/** A name taken in the folder by a file the caller reads, with other bytes:
 *  409 with that file (UploadClashResponse, @mantle/client-types), so the
 *  client can ask Override (the upload again with replace) or Skip. */
export class FileNameClashError extends ConflictError {
  constructor(
    filename: string,
    readonly existing: FileNameClash,
  ) {
    super(`writeFile: '${filename}' already exists in this folder`);
    this.name = 'FileNameClashError';
  }
}

defineDomainError(FileNameClashError, {
  reason: 'the name is taken by a file the caller reads, with other bytes; the body names it',
  status: 409,
  body: (e) => ({ error: e.message, reason: 'name-taken', existing: e.existing }),
});

/**
 * Whether a file in `parentPath` has `filename` (ignoring case), asked
 * whatever the caller's scope: its id, whether it is a folded member file
 * and whether its name is exactly `filename`, never its content
 * (structure). The exact match first, then a tree file before a folded one.
 * By its definer (mantle_file_name_taken, 0293).
 */
export async function fileNameTaken(
  ownerId: string,
  parentPath: string,
  filename: string,
): Promise<{ id: string; folded: boolean; exact: boolean } | null> {
  const rows = (await db.execute(
    sql`select id::text as id, folded, exact
          from "public"."mantle_file_name_taken"(${ownerId}::uuid, ${parentPath}, ${filename})`,
  )) as unknown as { id: string; folded: boolean; exact: boolean }[];
  return rows[0] ?? null;
}

/**
 * Run `fn` in the caller's workspace scope: the one it is in (a member's
 * request, a turn), else an Admin user's write request's (its writes run on
 * the system pool, checked against its scope: requestWriteScope). Undefined
 * for the system itself (no login to check).
 */
async function inCallerScope<T>(fn: () => Promise<T>): Promise<T | undefined> {
  if (!isSystemScope()) return fn();
  const loginId = requestWriteScope()?.loginId;
  return loginId ? withViewer({ login: loginId }, fn) : undefined;
}

/** Whether the caller reads item `id` (in its scope; null for the system). */
export async function callerSeesNode(id: string): Promise<boolean | null> {
  const seen = await inCallerScope(async () => {
    const rows = await db.select({ id: nodes.id }).from(nodes).where(eq(nodes.id, id)).limit(1);
    return rows.length > 0;
  });
  return seen ?? null;
}

/**
 * Whether a write over `filename` in `parentPath` lands on a file the
 * caller reads and may change, in a folder it does not read (upsertFile's
 * overwrite): the file is there (exactly that name; a folded one too, as
 * the overwrite below takes it), the caller reads it and may change it,
 * and the folder is at or above what the caller reads (mantle_folder_trail,
 * 0311: yes or no here, nothing of it is answered). Only then does a folder
 * the caller does not read let the write on; a new file there is refused.
 */
async function overwritesEditableFile(
  ownerId: string,
  parentPath: string,
  filename: string,
): Promise<boolean> {
  const taken = await fileNameTaken(ownerId, parentPath, filename);
  if (!taken || !taken.exact) return false;
  if ((await callerSeesNode(taken.id)) !== true) return false;
  if ((await inCallerScope(() => mayEditNode(taken.id))) !== true) return false;
  const rows = (await db.execute(
    sql`select 1 as hit from "public"."mantle_folder_trail"(${ownerId}::uuid, null::text,
                                                         ${textArraySql([parentPath])}, null::uuid)`,
  )) as unknown as { hit: number }[];
  return rows.length > 0;
}

/** Whether the caller may change the folder at `path` (mantle_may_edit, in
 *  its scope: false when it cannot read it; null for the system). */
export async function callerMayEditFolder(ownerId: string, path: string): Promise<boolean | null> {
  const edit = await inCallerScope(async () => {
    const rows = (await db.execute(sql`
      select ${mayEditSql('n')} as edit from nodes n
       where n.owner_id = ${ownerId} and n.type = 'branch' and n.path::text = ${path}
       limit 1`)) as unknown as { edit: boolean }[];
    return rows[0]?.edit === true;
  });
  return edit ?? null;
}

/** Whether the caller's scope may change item `id` (mantle_may_edit, not a
 *  snapshot copy). Asked in the caller's scope: false when it cannot read it. */
async function mayEditNode(id: string): Promise<boolean> {
  const rows = (await db.execute(sql`
    select ${mayEditSql('n')}
           and not coalesce(n.data ? 'snapshot_of', false) as edit
      from nodes n where n.id = ${id}`)) as unknown as { edit: boolean }[];
  return rows[0]?.edit === true;
}
