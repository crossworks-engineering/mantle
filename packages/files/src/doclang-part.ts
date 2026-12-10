/**
 * The two tests of a PDF's `.dclg` part (./doclang-file-of.ts), with no
 * database: one on a row's data, one in SQL. Pure, so the part counter
 * (./derived-counts.ts) can use it.
 */
import { sql, type SQL } from 'drizzle-orm';

/** True for a `.dclg` our writer made from a PDF: it has no database of
 *  its own and its text is a page map, built with no model. A `.dclg` a
 *  person uploads is no part of a file and is read as any file. */
export function isDoclangOwnNode(data: unknown): boolean {
  const d = (data ?? {}) as Record<string, unknown>;
  return d.source === 'doclang' && typeof d.sourceFileId === 'string';
}

/** True on a node row that is the `.dclg` part of a PDF (isDoclangOwnNode
 *  in SQL), for the queries that read a file's parts as its pictures. */
export function doclangPartSql(data: SQL): SQL {
  return sql`coalesce(${data}->>'source' = 'doclang', false)`;
}
