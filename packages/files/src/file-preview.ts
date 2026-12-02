/**
 * A file's preview: the picture its Reader drew of it, for a file the
 * browser cannot show by itself (docs/files.md, "Preview").
 *
 * Nothing is stored for it. A drawing's Reader gives one render of the file
 * with its database (DWG, DXF and DGN: the model space; DWF: a picture a
 * sheet), and the extract keeps each as an image file, a part of the
 * drawing (`data.sourceFileId`, provenance `sidecar_render`). The preview
 * names that image file, read live:
 *
 *  - only a render of the file (`sidecar_render`), never "the first picture
 *    of the file": picture 1 of a document can be a logo;
 *  - only a render of the file's bytes now ({@link pictureOfCurrentBytesSql},
 *    the picture pass's own rule), so new bytes show no older picture;
 *  - read in the caller's scope, the one check: the image file is an item of
 *    its own after it is made, so a caller who does not read it gets no
 *    preview. Its bytes and its thumbnail are the image file's own
 *    (GET /api/files/files/:id `?raw=1`, `?thumb=1`), under its own gate.
 *
 * A read only: it starts no job and asks no model.
 */
import { sql, type SQL } from 'drizzle-orm';
import { db, nodes } from '@mantle/db';
import { extOf, isDrawingExt } from './slug';

/** The image file that shows a file: FileRow.preview. */
export type FilePreview = { fileId: string };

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

/**
 * The preview of each row that has one, by file id: ONE read for the whole
 * list, in the caller's scope, on the index of `data.sourceFileId`
 * (migration 0141). Only a drawing is asked for (isDrawingExt): the one kind
 * of file whose Reader gives a render today. Of several renders (a DWF's
 * sheets) the first sheet's; of two of one sheet, the newest.
 */
export async function filePreviewsOf(
  rows: readonly { id: string; filename: string }[],
): Promise<Map<string, FilePreview>> {
  const ids = rows.filter((r) => isDrawingExt(extOf(r.filename))).map((r) => r.id);
  if (ids.length === 0) return new Map();
  const current = pictureOfCurrentBytesSql(
    { data: sql`p.data`, createdAt: sql`p.created_at` },
    {
      sha256: sql`coalesce(f.data->>'sha256', '')`,
      replacedAt: sql`(f.data->>'replaced_at')::timestamptz`,
    },
  );
  const got = (await db.execute(sql`
    select distinct on (f.id) f.id::text as file_id, p.id::text as picture_id
      from ${nodes} f
      join ${nodes} p
        on p.owner_id = f.owner_id and p.type = 'file'
       and p.data->>'sourceFileId' = f.id::text
     where f.id = any (${`{${ids.join(',')}}`}::uuid[])
       and f.type = 'file'
       and p.data->>'provenance' = 'sidecar_render'
       and ${current}
     order by f.id, p.data->'sourceOrdinal', p.updated_at desc, p.id`)) as unknown as {
    file_id: string;
    picture_id: string;
  }[];
  return new Map(got.map((r) => [r.file_id, { fileId: r.picture_id }]));
}
