import { NextResponse } from '@/server/http-compat';
import { z } from 'zod';
import { capped } from '@/lib/list-workspaces';
import { callerMayReadEmail } from '@/lib/api-v1';
import { ownerCaller } from '@/lib/auth';
import { allPrivateRows, listStateOf } from '@/lib/admin-private-rows';
import {
  ensureFilesRootBranch,
  FOLDER_FILES_PAGE_MAX,
  listFiles,
  listFilesPage,
  listRecentFiles,
  upsertFile,
} from '@/lib/files';
import {
  DATA_FILES_UNDER,
  listDataFiles,
  listFilesByExtraction,
  emailAttachmentIds,
  reachesEmailAttachment,
  diskPathForFile,
  discardSpooled,
  maxStreamedUploadBytes,
  sweepSpool,
  FILES_ROOT_LABEL,
  withFileStatus,
} from '@mantle/files';
import { EXTRACTION_STATES, type ExtractionState } from '@mantle/files/extraction-status';
import { recordIngest } from '@mantle/tracing';
import { fileStatusPipelines } from '@mantle/content/pipeline-registry';
import { promises as fs } from 'node:fs';
import { readMultipartUpload, type ParsedUpload } from '@/lib/upload-stream';
import { firstIssue } from '@/lib/zod-issue';
import { conflictOnUnique } from '@mantle/db';
import { JSON_BODY_CEILING_BYTES } from '@/lib/body-limit';
import { readJson } from '@/lib/read-body';
import type {
  BulkDeleteCascadeResponse,
  BulkDeleteFilesResponse,
  DataFilesResponse,
  UploadSkippedResponse,
} from '@mantle/client-types';
import { routePolicy } from '@/lib/auth/route-declaration';

export const policy = routePolicy({
  GET: { class: 'content', open: 'owner' },
  POST: {
    class: 'content',
    open: 'owner',
    creates: true,
    item: { none: 'creates an item: ?ws= names where it lands' },
  },
  DELETE: {
    class: 'content',
    item: {
      none: 'the files it deletes: the item is named in the body, not the path; the handler asks its right',
    },
  },
});

const ListQuery = z.union([
  // One folder's files. With `limit`, one page of them in name order, and
  // `nextCursor` to pass back as `cursor` (null on the last page). With no
  // limit, every file, as before.
  z
    .object({
      parent: z.string().min(1).max(500),
      limit: z.coerce.number().int().min(1).max(FOLDER_FILES_PAGE_MAX).optional(),
      cursor: z.string().min(1).max(4000).optional(),
    })
    .refine((q) => q.cursor === undefined || q.limit !== undefined, {
      message: 'cursor needs limit',
    }),
  // Cross-tree recency view — the left pane's "Recent" entry. Rows carry
  // parentPath, so the client can show where each file lives.
  z.object({ recent: z.literal('1'), limit: z.coerce.number().int().min(1).max(200).optional() }),
  // Every file with a read-only database, in every folder, with its state:
  // the "Data files" view. Its rights are file_sql's (listDataFiles).
  // `under` limits it to a folder and its sub-folders.
  z.object({ data: z.literal('1'), under: z.string().regex(DATA_FILES_UNDER).optional() }),
  // The files in one read state (failed, partial, ...), as file_list's
  // `extraction` (FileRow.extraction, task 8d40932a).
  z.object({
    extraction: z.enum(EXTRACTION_STATES as [ExtractionState, ...ExtractionState[]]),
    under: z.string().regex(DATA_FILES_UNDER).optional(),
  }),
]);

export async function GET(req: Request) {
  const user = ownerCaller();
  await ensureFilesRootBranch(user.id);
  const url = new URL(req.url);
  const parsed = ListQuery.safeParse(Object.fromEntries(url.searchParams));
  if (!parsed.success) {
    return NextResponse.json({ error: 'invalid query' }, { status: 400 });
  }
  // `?state=brain|private|all` (lib/admin-private-rows):
  // the caller's own private files join the ROOT folder (by name) and Recent
  // (by time); no other folder holds any. Default brain.
  const state = listStateOf(url.searchParams);
  // An API key without the Search area does not see email attachments
  // (access matrix M4): they are file nodes, so Files would list them.
  // Each brain row carries `dataView`: whether this kind of file has a Data
  // view (withDataView), so the client holds no list of its own; the view
  // itself gives the answer or the refusal. And `status`, the compact state
  // its icon badge draws (withFileStatus, @mantle/client-types FileStatus):
  // one read of the queue for the whole list.
  const withoutMail = async <T extends { id: string }>(rows: T[]): Promise<T[]> => {
    if (callerMayReadEmail() || rows.length === 0) return rows;
    const mail = await emailAttachmentIds(
      user.id,
      rows.map((r) => r.id),
    );
    return rows.filter((r) => !mail.has(r.id));
  };
  // The file types of the box that get a database (the registry).
  const { dbExts, installed } = await fileStatusPipelines(user.id);
  if ('data' in parsed.data) {
    // The private file and member email rules are inside (fileDataRefusals);
    // a key's email rule is this route's, as for the other lists.
    const list = await listDataFiles(user.id, {
      under: parsed.data.under,
      dbExts,
    });
    return NextResponse.json({
      ...list,
      files: await withoutMail(list.files),
    } satisfies DataFilesResponse);
  }
  if ('extraction' in parsed.data) {
    const list = await listFilesByExtraction({
      ownerId: user.id,
      state: parsed.data.extraction,
      under: parsed.data.under,
    });
    const files = await withoutMail(list.files).then((rows) =>
      withFileStatus(rows, dbExts, installed),
    );
    return NextResponse.json({ files: await capped(files), truncated: list.truncated });
  }
  if ('recent' in parsed.data) {
    const limit = parsed.data.limit;
    const [brain, own] = await Promise.all([
      state === 'private'
        ? []
        : listRecentFiles({ ownerId: user.id, limit })
            .then(withoutMail)
            .then((rows) => withFileStatus(rows, dbExts, installed)),
      state === 'brain' ? [] : allPrivateRows(user, 'file', { cap: limit ?? 50 }),
    ]);
    const files = [...brain, ...own]
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
      .slice(0, Math.min(200, Math.max(1, limit ?? 50)));
    return NextResponse.json({ files: await capped(files) });
  }
  if (parsed.data.limit !== undefined) {
    // A page: the brain's rows only. The caller's private rows join
    // no list since migration 0267 (privateRowsSource lists none), and
    // `?state=private` lists nothing, as below.
    if (state === 'private') return NextResponse.json({ files: [], nextCursor: null });
    const page = await listFilesPage({
      ownerId: user.id,
      parentPath: parsed.data.parent,
      limit: parsed.data.limit,
      cursor: parsed.data.cursor,
      // In the query, not after it: the cursor names the page's last row,
      // so that row must be one this key may see.
      hideEmailAttachments: !callerMayReadEmail(),
    });
    const files = await withFileStatus(page.files, dbExts, installed);
    return NextResponse.json({ files: await capped(files), nextCursor: page.nextCursor });
  }
  const atRoot = parsed.data.parent === FILES_ROOT_LABEL;
  const [brain, own] = await Promise.all([
    state === 'private'
      ? []
      : listFiles({ ownerId: user.id, parentPath: parsed.data.parent })
          .then(withoutMail)
          .then((rows) => withFileStatus(rows, dbExts, installed)),
    state === 'brain' || !atRoot ? [] : allPrivateRows(user, 'file', { sort: 'title' }),
  ]);
  const files = [...brain, ...own].sort((a, b) =>
    ('filename' in a ? a.filename : a.title).localeCompare('filename' in b ? b.filename : b.title),
  );
  return NextResponse.json({ files: await capped(files) });
}

/**
 * An API key without the Search area does not write into a mail's
 * attachments folder (access matrix M4, audit LOW-3): with `replace=true` it
 * would overwrite an attachment, and a 409 on a taken name would tell it
 * which attachments exist. MCP refuses the same (key-email-guard.ts).
 */
async function mailFolderRefusal(ownerId: string, parentPath: string): Promise<Response | null> {
  if (callerMayReadEmail()) return null;
  if (!(await reachesEmailAttachment(ownerId, { path: parentPath }))) return null;
  return NextResponse.json(
    { error: 'This key reaches email only with the Search area.' },
    { status: 403 },
  );
}

/**
 * Accepts either:
 *   1. multipart/form-data with fields `parentPath`, `file` (binary):
 *      STREAMED to disk, capped by MANTLE_MAX_UPLOAD_MB (default 512)
 *   2. application/json with `{ parentPath, filename, content }` for
 *      text-file creation (markdown / txt / json from the editor)
 * A new file takes its folder's sharing, like every other item in it: no
 * confirm (owner's word, 2026-11-12). A `confirm` field or JSON key from an
 * older client is accepted and ignored.
 * A name already taken in the folder: the same bytes answer 200
 * `{ skipped: true, reason: 'same-bytes', existing }` (nothing written);
 * other bytes 409 `{ error, reason: 'name-taken', existing }` (the file there,
 * when the caller reads it) unless the multipart form says `replace=true`:
 * then the new bytes replace the file in place (same node, so links hold;
 * its old bytes are kept as a version, file history; its old index is
 * dropped and rebuilt).
 */
export async function POST(req: Request) {
  const user = ownerCaller();
  await ensureFilesRootBranch(user.id);
  const contentType = req.headers.get('content-type') ?? '';
  const multipart = contentType.includes('multipart/form-data');
  // The JSON body (an inline text file): this upload path has no loader
  // ceiling (its multipart upload streams under its own cap), so the read
  // takes the JSON one. Read before the try below, whose catch
  // answers the write's errors, not the body's.
  const raw = multipart ? null : await readJson(req, { maxBytes: JSON_BODY_CEILING_BYTES });

  // A slug or name taken answers 409 with this route's own text
  // (conflictOnUnique, a ConflictError); anything else answers by the one
  // table: a domain error its status, a fault the opaque 500.
  return conflictOnUnique('a file with that name already exists in this folder', async () => {
    if (multipart) {
      // Streamed: the body spools to disk as it arrives (see lib/upload-stream),
      // so the cap here is a disk/UX number, not a memory one:
      // `req.formData()` buffers the whole file (and a copy) before it can
      // even say "too large".
      void sweepSpool();
      const maxBytes = maxStreamedUploadBytes();
      // Over the cap (UploadTooLargeError): 413 with the cap, by the one
      // table; a malformed body is an InputError (400, the
      // parser's text); a spool that failed is a fault.
      const parsed: ParsedUpload = await readMultipartUpload(req, { maxBytes });
      const parentPath = parsed.fields.parentPath ?? '';
      const upload = parsed.file;
      if (!parentPath || !upload) {
        if (upload) await discardSpooled(upload.spooled);
        return NextResponse.json({ error: 'parentPath and file required' }, { status: 400 });
      }
      if (upload.spooled.size === 0) {
        await discardSpooled(upload.spooled);
        return NextResponse.json({ error: 'empty file' }, { status: 400 });
      }
      const mail = await mailFolderRefusal(user.id, parentPath);
      if (mail) {
        await discardSpooled(upload.spooled);
        return mail;
      }
      let row;
      try {
        row = await upsertFile({
          ownerId: user.id,
          parentPath,
          filename: upload.filename,
          spooled: upload.spooled,
          overwrite: parsed.fields.replace === 'true',
          // A person's upload with replace: the one overwrite (with the
          // restore route) a new image pass runs for (images.ts).
          ...(parsed.fields.replace === 'true' ? { personSave: true as const } : {}),
          // A taken name with the same bytes: "Already here", nothing
          // written; other bytes are the 409 with the file there
          // (UploadClashResponse).
          skipSameBytes: true,
        });
      } finally {
        // No-op once adopted (the rename moved it); the safety net for every
        // failure between spool and adoption (parent missing, bad name, …).
        await discardSpooled(upload.spooled);
      }
      if (row.skipped) {
        return NextResponse.json({
          skipped: true,
          reason: 'same-bytes',
          existing: { id: row.id, sha256: row.sha256 },
        } satisfies UploadSkippedResponse);
      }
      // Record the ingest event so the node-biography view has a
      // "what came in" anchor. Truncated content snippet (first ~2KB)
      // gets attached as a step so the biography page can show what
      // was actually uploaded without re-reading the whole file.
      void recordIngest({
        source: 'file_upload',
        ownerId: user.id,
        nodeId: row.id,
        summary: `File uploaded: ${row.filename}`,
        payload: {
          parentPath,
          filename: row.filename,
          mimeType: row.mimeType,
          sizeBytes: row.sizeBytes,
          via: 'web_multipart',
        },
        snippet: await tryUtf8SnippetFromDisk(parentPath, row.filename),
      });
      return NextResponse.json({ file: row });
    }

    const TextBody = z.object({
      parentPath: z.string().min(1).max(500),
      filename: z.string().min(1).max(200),
      content: z.string().max(2_000_000), // 2 MB cap for inline text creation
      // Ignored, kept for older callers (see the doc above).
      confirm: z.boolean().optional(),
    });
    const parsed = TextBody.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json({ error: firstIssue(parsed.error) }, { status: 400 });
    }
    const mail = await mailFolderRefusal(user.id, parsed.data.parentPath);
    if (mail) return mail;
    const buf = Buffer.from(parsed.data.content, 'utf8');
    const row = await upsertFile({
      ownerId: user.id,
      parentPath: parsed.data.parentPath,
      filename: parsed.data.filename,
      bytes: buf,
    });
    void recordIngest({
      source: 'file_create',
      ownerId: user.id,
      nodeId: row.id,
      summary: `Text file created: ${row.filename}`,
      payload: {
        parentPath: parsed.data.parentPath,
        filename: row.filename,
        mimeType: row.mimeType,
        sizeBytes: row.sizeBytes,
        via: 'web_json',
      },
      // Text-file creation is always utf-8; no encoding check needed.
      snippet: parsed.data.content,
    });
    return NextResponse.json({ file: row });
  });
}

/**
 * Best-effort UTF-8 snippet of a binary buffer for the ingest trace.
 * If the buffer decodes to mostly-printable text, return the first
 * ~2KB so the biography page can show "what came in." If it looks
 * like binary garbage (>10% non-printable in the sample), return
 * undefined — a base64 dump would be useless and noisy.
 *
 * Capped at 2KB before printability check so we don't decode a 25MB
 * PDF just to throw it away.
 */
async function tryUtf8SnippetFromDisk(
  parentPath: string,
  filename: string,
): Promise<string | undefined> {
  const p = diskPathForFile(parentPath, filename);
  if (!p) return undefined;
  let fh: fs.FileHandle | undefined;
  try {
    fh = await fs.open(p, 'r');
    const { bytesRead, buffer } = await fh.read(Buffer.alloc(2048), 0, 2048, 0);
    return tryUtf8Snippet(buffer.subarray(0, bytesRead));
  } catch {
    return undefined;
  } finally {
    await fh?.close();
  }
}

function tryUtf8Snippet(buf: Buffer): string | undefined {
  const sample = buf.subarray(0, 2048);
  const text = sample.toString('utf8');
  // Quick printability heuristic: count chars that are control codes
  // outside the usual whitespace set (\t \n \r). If >10% are
  // controls, it's binary.
  let bad = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 32 && c !== 9 && c !== 10 && c !== 13) bad++;
    if (c === 0xfffd) bad++; // replacement char from invalid utf-8
  }
  if (text.length === 0 || bad / text.length > 0.1) return undefined;
  return text;
}

const BulkDeleteBody = z.object({
  ids: z.array(z.string().uuid()).min(1).max(500),
  /** Confirmed cascade: also delete the nodes ingest derived from each file
   *  (extracted images, imported tables, pages, notes). Without it, files
   *  with derived nodes are refused and reported back for a confirm dialog. */
  cascade: z.boolean().optional(),
});

export async function DELETE(req: Request) {
  const user = ownerCaller();
  // No loader ceiling on this path (the upload's): the JSON one.
  const raw = await readJson(req, { maxBytes: JSON_BODY_CEILING_BYTES });
  const parsed = BulkDeleteBody.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: firstIssue(parsed.error) }, { status: 400 });
  }
  if (parsed.data.cascade) {
    const { deleteFileWithDerived } = await import('@mantle/content');
    const { bulkDeleteGate, bulkRefusalOf } = await import('@/lib/files');
    // Every id passes the item check first, and each one not deleted is
    // reported, never left out silently.
    const { allowed, refused } = await bulkDeleteGate(parsed.data.ids);
    let deleted = 0;
    let reapedTotal = 0;
    let keptTotal = 0;
    for (const id of allowed) {
      const res = await deleteFileWithDerived(user.id, id);
      if (res.ok) deleted++;
      else refused.push(bulkRefusalOf(id, res));
      reapedTotal += res.reaped.total;
      keptTotal += res.kept;
    }
    // keptTotal counts the derived items the caller may not delete, left in
    // place: a count, never a name.
    const body: BulkDeleteCascadeResponse = {
      deleted,
      hasDerived: [],
      reapedTotal,
      keptTotal,
      refused,
    };
    return NextResponse.json(body);
  }
  const { bulkDeleteFiles } = await import('@/lib/files');
  const res: BulkDeleteFilesResponse = await bulkDeleteFiles({
    ownerId: user.id,
    fileIds: parsed.data.ids,
  });
  return NextResponse.json(res);
}
