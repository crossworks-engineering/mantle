/**
 * The `.dclg` of a mixed PDF (docs/pipelines.md, "The DocLang writer"): the
 * file node beside the PDF that holds its DocLang, written from our own read
 * of the PDF (@mantle/content doclang-file.ts). It is found by its own link
 * key `data.doclangOf` (the PDF's id; a rename makes no second file), never
 * by its name. No column, no flag: the link is the node's data. It is not
 * `data.sourceFileId`: the `.dclg` is no part made from the PDF (no image,
 * no import table). It is not deleted with the PDF, it is listed in the
 * Library, and the PDF's image pass does not count it.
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

/** True for a `.dclg` our writer made from a PDF (its link key): it has no
 *  database of its own and its text is a page map, built with no model. A
 *  `.dclg` a person uploads has no link key and is read as any file. */
export function isDoclangOwnNode(data: unknown): boolean {
  const d = (data ?? {}) as Record<string, unknown>;
  return d.source === 'doclang' && typeof d.doclangOf === 'string';
}
