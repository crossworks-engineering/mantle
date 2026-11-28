/**
 * Extractor: the passage that describes a file's database.
 *
 * A file with a database (a sheet, a drawing, a project, a mail or an Access
 * file) keeps its tabs and columns in a SQLite file that only file_sql
 * served. Its memory said nothing of them, so no search by meaning could
 * find which file database holds a column.
 */
import { describeWorkbook, runTableSql, schemaToText } from '@mantle/tabledb';
import { fileDbSqlitePath } from '@mantle/files';

/** The heading of the passage that describes a file's database. */
export const FILE_DATABASE_HEADING = 'file database';

/**
 * The description of a file's database as one passage (the clamp splits a
 * long one by tab): its tabs, their columns and row counts, how to query
 * them with file_sql, and the description the Reader or an Agent wrote in
 * the database (`_meta`). Derived when the passages are written, from the
 * database as it is then; an Agent's run that changes the database writes
 * the passages again (./pipeline-run.ts). Null when the file has no
 * database, it has no tab, or it cannot be read: the file's other passages
 * are written as before.
 */
export async function fileDatabasePiece(node: {
  id: string;
  type: string;
  title: string;
  data: unknown;
}): Promise<{ text: string; headingPath: string } | null> {
  if (node.type !== 'file') return null;
  try {
    const abs = await fileDbSqlitePath(
      node.id,
      (node.data as Record<string, unknown> | null)?.sha256,
    );
    if (!abs) return null;
    const tabs = describeWorkbook(abs);
    if (tabs.length === 0) return null;
    const meta = await runTableSql(abs, `SELECT v FROM _meta WHERE k = 'description'`, {
      cap: 1,
    }).catch(() => null);
    const description = meta?.rows[0]?.[0];
    return {
      text: schemaToText(tabs, {
        title: node.title,
        nodeId: node.id,
        fileDatabase: true,
        ...(typeof description === 'string' ? { description } : {}),
      }),
      headingPath: FILE_DATABASE_HEADING,
    };
  } catch {
    return null;
  }
}
