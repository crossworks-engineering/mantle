/**
 * The `.dclg` of a mixed PDF (DocLang phase 2, D7; docs/pipelines.md, "The
 * DocLang writer"): the file node beside the PDF that holds its DocLang,
 * found by `data.sourceFileId` (a rename makes no second file), never by
 * its name. No column, no flag: the link is the node's data.
 *
 * It is current when it was made from the PDF's bytes now
 * (`data.sourceSha256`). A PDF with a current `.dclg` keeps only its
 * metadata and a pointer: its database is not built again
 * (buildFileDatabase) and its extract reads the pointer, not its pages
 * (loadExtractableBody). Those are the two checks; the writer uses the same
 * read to find the node it writes a new version of.
 */
import { and, asc, eq, sql } from 'drizzle-orm';
import { db, nodes } from '@mantle/db';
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
        sql`${nodes.data}->>'sourceFileId' = ${pdfId}`,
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

/** The one passage of a mixed PDF once its `.dclg` is written: where its
 *  text and rows are. */
export function doclangPointerText(dclg: Pick<FileRow, 'id' | 'filename'>): string {
  return (
    `This PDF was read into its DocLang file ${dclg.filename} (file id ${dclg.id}), beside it. ` +
    'Its text, tables, form fields and tags are in that file: search it, read it with file_read, ' +
    'and query its rows with file_sql.'
  );
}
