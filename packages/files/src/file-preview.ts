/**
 * A file's preview: the picture its Reader drew of it, for a file the
 * browser cannot show by itself (docs/files.md, "Preview").
 *
 * Nothing is stored for it. A drawing's Reader gives one render of the file
 * with its database (DWG, DXF and DGN: the model space; DWF: a picture a
 * sheet; a 1-bit TIF, an SMF and a .000 plot: the whole sheet, the picture
 * its write calls `render`), and the extract keeps each as an image file, a part of the
 * drawing (`data.sourceFileId`, provenance `sidecar_render`). The preview
 * names that image file, read live:
 *
 *  - only a render of the file (`sidecar_render`), never "the first picture
 *    of the file": picture 1 of a document can be a logo;
 *  - only a render of the file's bytes now ({@link pictureOfCurrentBytesSql},
 *    the picture pass's own rule), so new bytes show no older picture;
 *  - only one the caller's scope reads, the one check: the image file is an
 *    item of its own after it is made, so a caller who does not read it gets
 *    no preview. Its bytes and its thumbnail are the image file's own
 *    (GET /api/files/files/:id `?raw=1`, `?thumb=1`), under its own gate.
 *
 * Two reads, as a keyword search finds its candidates (docs/actors.md,
 * "Exits"). The renders are found by `data->>'sourceFileId'`, and under a
 * row rule Postgres uses an index only for a leakproof condition, which a
 * jsonb read is not: in the caller's scope that read walks every row the
 * scope reads, once for each drawing. So the ids of the renders are found
 * by the named system step `file-preview`, for the drawings the caller
 * reads, and only the ids the caller's scope reads too are named back.
 *
 * Measured on a brain of 60,000 pictures, the whole call in a login's
 * scope: the first build (all in the scope) 24 ms for one drawing and 4.5 s
 * for a folder of 200; this one about 5 ms and about 40 ms (the read check,
 * the system read and the re-read together).
 *
 * A read only: it asks no model and reads no drawing.
 */
import { sql, type SQL } from 'drizzle-orm';
import { db, nodes, systemStep } from '@mantle/db';
import { errorMessage } from '@mantle/std';
import { log } from '@mantle/tracing';
import { extOf, hasRenderExt } from './slug';

/** The image file that shows a file: FileRow.preview. */
export type FilePreview = { fileId: string };

/** The most drawings one call asks the previews of: one page of a folder's
 *  list (FOLDER_FILES_PAGE_MAX, ./ops/queries.ts; a test holds them equal).
 *  A list that is not paged can hold more: its drawings past this many have
 *  no preview in that answer, and show their type icon. */
export const FILE_PREVIEWS_MAX = 1000;

/** The ids one call asks the previews of: the drawings among `rows`
 *  (hasRenderExt: the types whose Reader gives a render today),
 *  in the list's order, FILE_PREVIEWS_MAX at most. */
export function previewIdsAsked(rows: readonly { id: string; filename: string }[]): string[] {
  const ids: string[] = [];
  for (const r of rows) {
    if (ids.length >= FILE_PREVIEWS_MAX) break;
    if (hasRenderExt(extOf(r.filename))) ids.push(r.id);
  }
  return ids;
}

/**
 * Whether a picture made from a file is of the file's bytes now: made from
 * this sha256, or (a picture from before that stamp) made after the last
 * replace. One rule, for the picture pass (the extract's dedupe and its
 * `olderVersion` mark) and for the preview.
 */
export function pictureOfCurrentBytesSql(
  picture: { data: SQL; createdAt: SQL },
  file: { sha256: SQL; replacedAt: SQL },
): SQL {
  return sql`coalesce(${picture.data}->>'sourceSha256' = ${file.sha256}
    or (${picture.data}->>'sourceSha256' is null
        and (${file.replacedAt} is null or ${picture.createdAt} >= ${file.replacedAt})),
    false)`;
}

/** The one render of each of these drawings: of its bytes now, the first (a
 *  DWF's first sheet; of two of one sheet, the newest), on the index of
 *  `data.sourceFileId` (migration 0141), which only a read outside a row
 *  rule can use. Ids only, one row a drawing at most, so a list of plot
 *  sets with hundreds of sheets each gives no more rows than it has files.
 *
 *  A lateral read, one index probe a drawing (its `limit 1` also keeps the
 *  planner from folding it into the join): as a plain join the planner
 *  walked the whole table for a list of 50 drawings or more (a hash join
 *  on a sequential scan, 16 ms on 60,000 rows for that statement alone,
 *  growing with the brain), where the probes took 1 ms. */
async function rendersOf(
  fileIds: readonly string[],
): Promise<{ file_id: string; picture_id: string }[]> {
  if (fileIds.length === 0) return [];
  const current = pictureOfCurrentBytesSql(
    { data: sql`r.data`, createdAt: sql`r.created_at` },
    {
      sha256: sql`coalesce(f.data->>'sha256', '')`,
      replacedAt: sql`(f.data->>'replaced_at')::timestamptz`,
    },
  );
  return (await db.execute(sql`
    select f.id::text as file_id, p.id::text as picture_id
      from ${nodes} f
      cross join lateral (
        select r.id
          from ${nodes} r
         where r.owner_id = f.owner_id and r.type = 'file'
           and r.data->>'sourceFileId' = f.id::text
           and r.data->>'provenance' = 'sidecar_render'
           and ${current}
         order by r.data->'sourceOrdinal', r.updated_at desc, r.id
         limit 1) p
     where f.id = any (${`{${fileIds.join(',')}}`}::uuid[])
       and f.type = 'file'`)) as unknown as {
    file_id: string;
    picture_id: string;
  }[];
}

/**
 * The preview of each row that has one, by file id, for a whole list. Only
 * a drawing is asked for ({@link previewIdsAsked}), so a list with no
 * drawing costs no read. A drawing's preview is its one render (`rendersOf`:
 * a DWF's first sheet), when the caller's scope reads it.
 *
 * The rule of the step's use here (the owner's word, 2026-12-02):
 *  - `rows` are rows the caller's scope read in this same request (the
 *    file opened, or one list), never an id a client sent. The step asks
 *    the read again for each (`need: 'read'`, `only: 'allowed'`), so an id
 *    the scope does not read is not asked for at all;
 *  - the step gives back ids only (`rendersOf`): no name, no path, no count;
 *  - the second read, in the caller's scope, by id, is what decides: a
 *    render the scope does not read gives no preview, as a drawing with no
 *    render gives none. Nothing else tells the two apart to the caller;
 *  - one call is one list: one read check, one system read and one re-read
 *    for the whole of it, never one a file, for FILE_PREVIEWS_MAX drawings
 *    at most, and one render id a drawing at most.
 */
export async function filePreviewsOf(
  rows: readonly { id: string; filename: string }[],
): Promise<Map<string, FilePreview>> {
  const ids = previewIdsAsked(rows);
  if (ids.length === 0) return new Map();
  const found = await systemStep(
    'file-preview',
    { items: ids, need: 'read', only: 'allowed' },
    rendersOf,
  );
  if (found.length === 0) return new Map();
  // One array, not a parameter an id.
  const pictures = `{${found.map((r) => r.picture_id).join(',')}}`;
  const read = new Set(
    (
      await db
        .select({ id: nodes.id })
        .from(nodes)
        .where(sql`${nodes.id} = any (${pictures}::uuid[])`)
    ).map((r) => r.id),
  );
  const out = new Map<string, FilePreview>();
  for (const r of found) {
    if (read.has(r.picture_id)) out.set(r.file_id, { fileId: r.picture_id });
  }
  return out;
}

/**
 * {@link filePreviewsOf} for a list of files: a preview that cannot be read
 * never breaks the list (a row then has none), as the queue's read does not
 * (file-db-list.ts jobsOrNone). The step refuses inside a scope's open
 * transaction, before any statement, so nothing is left half done.
 */
export async function filePreviewsOrNone(
  rows: readonly { id: string; filename: string }[],
): Promise<Map<string, FilePreview>> {
  try {
    return await filePreviewsOf(rows);
  } catch (err) {
    log('files').warn(`file previews not read: ${errorMessage(err)}`);
    return new Map();
  }
}
