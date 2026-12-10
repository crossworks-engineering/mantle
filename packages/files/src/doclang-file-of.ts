/**
 * The `.dclg` of a mixed PDF (docs/pipelines.md, "The DocLang writer"): a
 * hidden part of the PDF (docs/workspaces.md, "Parts of a file"), written
 * from our own read of it (@mantle/content doclang-file.ts). Its data names
 * the PDF as any part does (`data.sourceFileId`), with `source: 'doclang'`:
 * the Library does not list it, the PDF's file status lists it, it is
 * deleted with the PDF, and it is found by the PDF (doclangFileOf), never
 * by its name. The PDF's picture passes leave it out (doclangPartSql,
 * ./doclang-part.ts).
 *
 * It is current when it was made from the PDF's bytes now
 * (`data.sourceSha256`). The PDF keeps its own read and its database: the
 * `.dclg` is a copy of that read in the DocLang standard, with no database
 * of its own (its text is a page map, isDoclangOwnNode).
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
