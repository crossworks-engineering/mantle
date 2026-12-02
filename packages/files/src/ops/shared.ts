/**
 * Shared row shapes, the files-root branch, and the node→row mappers.
 * Every other ops module builds on these; this module imports none of them.
 *
 * Split out of ops.ts; bodies moved verbatim.
 */

import { and, eq, sql, type SQL } from 'drizzle-orm';
import { ensureRoot, extOf, FILES_ROOT_LABEL, mimeForExt, TEXT_EXTS } from '../index';
import { extractionOf, type FileExtraction } from '../extraction-status';
import type { FilePreview } from '../file-preview';
import { readStampsOf, type PipelineReadStamp, type ReadByStamp } from '../read-stamp';
import { DETAIL_ONLY_CUT_REASONS } from '../read-cut';
import { recordedFileSize } from '../file-read';
import {
  db,
  isWriteRefused,
  type Node,
  nodes,
  withDeadlockRetry,
  withNodeInsertHeads,
  isSnapshotCopy,
  runReadPathWrite,
} from '@mantle/db';

export type FolderRow = {
  id: string;
  /** ltree string, e.g. 'files.work.lister-printer'. */
  path: string;
  title: string;
  slug: string;
  description: string;
  /** The folder's OWN data.indexing flag; null = inherit from ancestors.
   *  Effective resolution lives in ./indexing.ts (extract-time concern). */
  indexing: 'full' | 'metadata' | null;
  /** The folder's face in the Files tree: an emoji or a `lucide:<name>` key,
   *  and a named tint key (never a hex). Same vocabulary as an app's look
   *  (@mantle/client-types/app-nav); null = the default folder glyph. */
  icon: string | null;
  color: string | null;
  childFolderCount: number;
  fileCount: number;
  createdAt: string;
  updatedAt: string;
};

export type FileRow = {
  id: string;
  parentPath: string;
  title: string;
  filename: string;
  extension: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string | null;
  isText: boolean;
  /** Indexed/embedded by the extractor when true. */
  summary: string | null;
  /** The file's OWN data.indexing flag; null = inherit (folder chain decides). */
  indexing: 'full' | 'metadata' | null;
  /** Which mode the extractor LAST ran for this file ('metadata' spine vs full
   *  content). Null until first extraction. What a listing should badge. */
  indexingApplied: 'full' | 'metadata' | null;
  /** Whether the content was read: indexed, partial (pages n of m), failed
   *  or skipped (with the reason and a hint), pending, or name only
   *  (../extraction-status.ts). `indexingApplied` is the mode, not this. */
  extraction: FileExtraction;
  /** A read-only snapshot copy of an accepted item (data.snapshot_of):
   *  nobody edits it, moves it out of its
   *  private workspace or shares it; its author may delete it. Absent on
   *  every other item. */
  readOnly?: true;
  /** How many kept versions the file has (file history; 0 for none): the
   *  lists and the one-file read fill it, in one read per list. */
  versions?: number;
  /** When new bytes last replaced the file (ISO): an item derived from it
   *  (an extracted image, an auto Table) made before this is from an older
   *  version. Absent when its bytes were never replaced. */
  replacedAt?: string;
  /** What read the file's text (data.read_by, ../read-stamp.ts): the core
   *  reader and its version then. Absent before the stamps, or not read. */
  readBy?: ReadByStamp;
  /** The Reader pipeline that built its database (data.pipeline_read). */
  pipelineRead?: PipelineReadStamp;
  /** The image file that shows this file, for one the browser cannot show
   *  by itself: a drawing's render by its Reader (../file-preview.ts). Its
   *  bytes and thumbnail are that image file's own. The answers that carry
   *  `status` fill it (withFileStatus), and file_get; absent when there is
   *  none, or the caller does not read it. */
  preview?: FilePreview;
  createdAt: string;
  updatedAt: string;
};

// ─── Root branch bootstrap ──────────────────────────────────────────────

/**
 * The `files` root branch must exist before any folder under it can be
 * created. Lazy-creates the row + the on-disk directory on first call.
 *
 * Reads call this too (the Files lists, the tree), so it looks first and
 * writes only a missing root. Null when the root is missing and the database
 * refused to make it (a read-only replica, a role with SELECT only): the read
 * then finds no files, and a write that follows fails by itself.
 */
export async function ensureFilesRootBranch(ownerId: string): Promise<{ id: string } | null> {
  // The root is structure, not content: its id is read whatever the
  // reader's scope holds (a member's scope does not hold the Admin-homed
  // root), so a reader that does not see it never makes it again. In the
  // scope, by the definer that answers only that id (mantle_kind_root_id,
  // 0293).
  const readRoot = async (): Promise<{ id: string }[]> => {
    const rows = (await db.execute(
      sql`select "public"."mantle_kind_root_id"(${ownerId}::uuid, ${FILES_ROOT_LABEL}) as id`,
    )) as unknown as { id: string | null }[];
    const id = rows[0]?.id;
    return id ? [{ id }] : [];
  };
  const existing = await readRoot();
  if (existing[0]) {
    await ensureRoot();
    return existing[0];
  }
  // Concurrent first-uploads race this create-if-missing (two requests can
  // both see "missing" and insert) — the nodes_branch_owner_path_uq constraint
  // is the arbiter, so swallow the loser's 23505 and re-read the winner's row.
  let row: Node | undefined;
  try {
    // Heads first; a root has no folder above it.
    [row] = await withDeadlockRetry(() =>
      runReadPathWrite('repair:files-root', () =>
        withNodeInsertHeads(ownerId, [{ type: 'branch', path: FILES_ROOT_LABEL }], (tx) =>
          tx
            .insert(nodes)
            .values({
              ownerId,
              type: 'branch',
              title: 'Files',
              slug: FILES_ROOT_LABEL,
              path: FILES_ROOT_LABEL,
              data: {
                description:
                  'Host-mirrored filesystem. Folders and files here live on disk under MANTLE_FILES_ROOT.',
              },
              tags: ['files-root'],
            })
            .onConflictDoNothing()
            .returning(),
        ),
      ),
    );
  } catch (err) {
    // Narrow on purpose: only "the database refused to write". Anything else
    // is a real failure and must still surface.
    if (!isWriteRefused(err)) throw err;
    return null;
  }
  if (!row) {
    const [won] = await readRoot();
    if (!won) throw new Error('ensureFilesRootBranch: insert failed');
    await ensureRoot();
    return won;
  }
  await ensureRoot();
  return row;
}

export async function folderCounts(
  ownerId: string,
  parentPath: string,
): Promise<{ childFolderCount: number; fileCount: number }> {
  const [folderCountRow] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(nodes)
    .where(
      and(
        eq(nodes.ownerId, ownerId),
        eq(nodes.type, 'branch'),
        sql`${nodes.path} ~ ${`${parentPath}.*{1}`}::lquery`,
      ),
    );
  const [fileCountRow] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(nodes)
    .where(
      and(
        eq(nodes.ownerId, ownerId),
        eq(nodes.type, 'file'),
        sql`${nodes.path}::text = ${parentPath}`,
      ),
    );
  return {
    childFolderCount: folderCountRow?.n ?? 0,
    fileCount: fileCountRow?.n ?? 0,
  };
}

export function folderRowFromNode(
  row: Node,
  childFolderCount: number,
  fileCount: number,
): FolderRow {
  const data = (row.data ?? {}) as Record<string, unknown>;
  return {
    id: row.id,
    path: row.path,
    title: row.title,
    slug: typeof data.slug === 'string' ? (data.slug as string) : (row.slug ?? row.title),
    description: typeof data.description === 'string' ? (data.description as string) : '',
    indexing: data.indexing === 'metadata' ? 'metadata' : data.indexing === 'full' ? 'full' : null,
    icon: typeof data.icon === 'string' && data.icon ? data.icon : null,
    color: typeof data.color === 'string' && data.color ? data.color : null,
    childFolderCount,
    fileCount,
    ...(isSnapshotCopy(row) ? { readOnly: true as const } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// ─── File ops ───────────────────────────────────────────────────────────

export function fileRowFromNode(row: Node): FileRow {
  const data = (row.data ?? {}) as Record<string, unknown>;
  const filename = String(data.filename ?? row.title);
  const ext = String(data.extension ?? extOf(filename));
  return {
    id: row.id,
    parentPath: row.path,
    title: row.title,
    filename,
    extension: ext,
    mimeType: typeof data.mime_type === 'string' ? (data.mime_type as string) : mimeForExt(ext),
    // One size rule (recordedFileSize): `size_bytes` for the files tree,
    // `sizeBytes` for attachments and drive files; 0 when none is recorded.
    sizeBytes: recordedFileSize(data) ?? 0,
    sha256: typeof data.sha256 === 'string' ? (data.sha256 as string) : null,
    isText: TEXT_EXTS.has(ext),
    summary: typeof data.summary === 'string' ? (data.summary as string) : null,
    indexing: data.indexing === 'metadata' ? 'metadata' : data.indexing === 'full' ? 'full' : null,
    indexingApplied:
      data.indexing_applied === 'metadata'
        ? 'metadata'
        : data.indexing_applied === 'full'
          ? 'full'
          : null,
    extraction: extractionOf(data),
    ...(typeof data.replaced_at === 'string' ? { replacedAt: data.replaced_at } : {}),
    ...readStampsOf(data),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// ─── Lookup helpers ─────────────────────────────────────────────────────

/** An item row's path, and a file's name and bytes, as the database holds
 *  them now, read in the caller's scope: what a flip that may have
 *  committed settles by (store-broker.ts flipThenPlace).
 *  Throws when the row cannot be read (the flip's outcome is unknown). */
export async function rowNow(
  id: string,
): Promise<{ path: string; filename: string | null; sha256: string | null }> {
  const [r] = await db
    .select({
      path: sql<string>`${nodes.path}::text`,
      filename: sql<string | null>`${nodes.data}->>'filename'`,
      sha256: sql<string | null>`${nodes.data}->>'sha256'`,
    })
    .from(nodes)
    .where(eq(nodes.id, id))
    .limit(1);
  if (!r) throw new Error('the row cannot be read');
  return r;
}

/** Whether a node's `read_cut` holds a cut that makes the file `partial`:
 *  a key whose reason (the part before any `:`) is not a detail only
 *  (../read-cut.ts DETAIL_ONLY_CUT_REASONS, hasPartialReadCut, the same
 *  test). Built at the call: a test that stubs @mantle/db loads this. */
export function readCutMakesPartialSql(): SQL {
  return sql`(case when jsonb_typeof(${nodes.data}->'read_cut') = 'object'
    then exists (select 1 from jsonb_object_keys(${nodes.data}->'read_cut') as k
                  where split_part(k, ':', 1) <> all (${`{${DETAIL_ONLY_CUT_REASONS.join(',')}}`}::text[]))
    else false end)`;
}
