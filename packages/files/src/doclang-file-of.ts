/**
 * The `.dclg` of a mixed PDF (DocLang phase 2, D7; docs/pipelines.md, "The
 * DocLang writer"): the file node beside the PDF that holds its DocLang,
 * found by its own link key `data.doclangOf` (the PDF's id; a rename makes
 * no second file), never by its name. No column, no flag: the link is the
 * node's data. It is not `data.sourceFileId`: the `.dclg` is no part made
 * from the PDF (no image, no import table). It is not deleted with the
 * PDF, it is listed in the Library, and the PDF's image pass does not
 * count it.
 *
 * It is current when it was made from the PDF's bytes now
 * (`data.sourceSha256`).
 *
 * doclangHolds is the one condition "this PDF's DocLang holds": its
 * database is a kept pre-doclang copy AND its current `.dclg` is there.
 * Then the PDF keeps only its metadata and a pointer: its database is not
 * built again (buildFileDatabase, the extract's auto-table) and its extract
 * reads the pointer, not its pages (loadExtractableBody). When the `.dclg`
 * is deleted, the condition is false: the PDF is read and built again.
 */
import { and, asc, eq, sql } from 'drizzle-orm';
import { db, nodes } from '@mantle/db';
import { fileDbOf } from './file-dbs';
import { fileRowFromNode } from './ops/shared';
import type { FileRow } from './ops/shared';

export type DoclangFileOf = {
  file: FileRow;
  /** Made from the PDF's bytes now. */
  current: boolean;
};

/** The `.dclg` of the PDF `pdfId` (the oldest, if there are two), or null.
 *  `sha256`: the PDF's bytes now, for `current`. */
export async function doclangFileOf(
  ownerId: string,
  pdfId: string,
  sha256: unknown,
): Promise<DoclangFileOf | null> {
  const [row] = await db
    .select()
    .from(nodes)
    .where(
      and(
        eq(nodes.ownerId, ownerId),
        eq(nodes.type, 'file'),
        sql`${nodes.data}->>'doclangOf' = ${pdfId}`,
        sql`${nodes.data}->>'source' = 'doclang'`,
      ),
    )
    .orderBy(asc(nodes.createdAt))
    .limit(1);
  if (!row) return null;
  const data = (row.data ?? {}) as Record<string, unknown>;
  return {
    file: fileRowFromNode(row),
    current: typeof sha256 === 'string' && data.sourceSha256 === sha256,
  };
}

/**
 * Whether the DocLang of the PDF `fileId` at these bytes holds (see the
 * file's head): its database is a kept pre-doclang copy (a look on disk
 * first, so a PDF with none asks no SQL) and its current `.dclg` is there.
 * Gives that `.dclg`, or null. The caller asks it for a PDF only.
 */
export async function doclangHolds(
  ownerId: string,
  fileId: string,
  sha256: unknown,
): Promise<FileRow | null> {
  if ((await fileDbOf(fileId, sha256))?.pre !== true) return null;
  const dclg = await doclangFileOf(ownerId, fileId, sha256);
  return dclg?.current ? dclg.file : null;
}

/** The one passage of a mixed PDF once its `.dclg` is written: where its
 *  text and rows are. */
const POINTER_HEAD = 'This PDF was read into its DocLang file ';

export function doclangPointerText(dclg: Pick<FileRow, 'id' | 'filename'>): string {
  return (
    `${POINTER_HEAD}${dclg.filename} (file id ${dclg.id}), beside it. ` +
    'Its text, tables, form fields and tags are in that file: search it, read it with file_read, ' +
    'and query its rows with file_sql.'
  );
}

/** True when a PDF's stored text is a pointer to its `.dclg`. Once the
 *  DocLang does not hold (its `.dclg` deleted), that text is not a read of
 *  the PDF: the next extract reads the PDF again, as for default text. */
export function isDoclangPointerText(text: unknown): boolean {
  return typeof text === 'string' && text.startsWith(POINTER_HEAD);
}
