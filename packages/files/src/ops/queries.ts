/**
 * Read-only lookups over folders and files.
 *
 * Split out of ops.ts; bodies moved verbatim.
 */

import { and, eq, getTableColumns, isNull, sql } from 'drizzle-orm';
import { diskPathForLtree, filesRoot, ltreeToDash } from '../index';
import { type ExtractionState } from '../extraction-status';
import { emailAttachmentIds } from '../email-attachments';
import { keyWithoutSearch } from '../file-data';
import { withVersions } from '../file-history';
import { db, emailAttachmentSql, nodes, READ_FAILURE_SKIPS, type Node } from '@mantle/db';
import { InputError, UUID_RE } from '@mantle/std';
import {
  fileRowFromNode,
  folderCounts,
  folderRowFromNode,
  readCutMakesPartialSql,
  type FileRow,
  type FolderRow,
} from './shared';

/** The most rows `listFilesByExtraction` reads before it filters. */
export const EXTRACTION_LIST_MAX = 500;

/** The keys a file in each state holds, as SQL: a cheap first cut, which
 *  `extractionOf` (the one rule) then settles row by row. Built at the call,
 *  not at import: a test that mocks @mantle/db loads this module too. */
function extractionCut(state: ExtractionState): ReturnType<typeof sql> {
  const failedReason = sql`${nodes.data}->'extract_skipped'->>'reason' in (${sql.join(
    READ_FAILURE_SKIPS.map((r) => sql`${r}`),
    sql`, `,
  )})`;
  switch (state) {
    case 'failed':
      return sql`(${failedReason} or ${nodes.data} ? 'extract_parked')`;
    case 'skipped':
      return sql`(${nodes.data} ? 'extract_skipped' and not ${failedReason})`;
    case 'partial':
      // A scan's pages, the pictures kept, or a reader's cut that is no
      // detail only (read-cut.ts, readCutMakesPartialSql).
      return sql`(jsonb_typeof(${nodes.data}->'ocr') = 'object' or jsonb_typeof(${nodes.data}->'images') = 'object' or ${readCutMakesPartialSql()})`;
    case 'pending':
      return sql`not (${nodes.data} ?| array['extract_completed_at', 'extract_skipped', 'extract_parked']) and coalesce(${nodes.data}->>'indexing_applied', '') <> 'metadata'`;
    case 'indexed':
      return sql`${nodes.data} ? 'extract_completed_at'`;
    case 'name_only':
      return sql`${nodes.data}->>'indexing_applied' = 'metadata'`;
  }
}

/** A file row with no vector and no search vector, and its data without
 *  the long text the listing never shows (up to 1 M characters each). Every
 *  list of file rows reads this, never the whole row: a row's vector is 768
 *  numbers, and its text is the whole file. */
function listSelect() {
  const { embedding: _embedding, searchTsv: _searchTsv, ...columns } = getTableColumns(nodes);
  return {
    ...columns,
    data: sql<unknown>`${nodes.data} - 'text' - 'agent_text' - 'entities'`.as('data'),
  };
}

/** What a folder's path is: ltree labels joined by dots. A string that is
 *  not one names no folder, and the ltree cast would throw on it. */
const FOLDER_PATH = /^[A-Za-z0-9_-]{1,1000}(\.[A-Za-z0-9_-]{1,1000})*$/;

/** `path` is this folder: compared as an ltree, so the indexes on `path`
 *  serve it. A compare of `path::text` reads every row of the owner. */
function pathIs(folderPath: string) {
  return sql`${nodes.path} = ${folderPath}::ltree`;
}

/**
 * The files in one extraction state (failed, partial, ...), in the whole
 * tree or under `under` (an ltree path), newest first, read in the caller's
 * scope. Reads at most EXTRACTION_LIST_MAX candidate rows; `truncated` says
 * the cut was reached. The answer is an object, which the key email guard
 * does not filter, so an API key without the Search area loses the email
 * attachment rows here (as listDataFiles does).
 */
export async function listFilesByExtraction(args: {
  ownerId: string;
  state: ExtractionState;
  under?: string;
}): Promise<{ files: FileRow[]; truncated: boolean }> {
  const rows = await db
    .select(listSelect())
    .from(nodes)
    .where(
      and(
        eq(nodes.ownerId, args.ownerId),
        eq(nodes.type, 'file'),
        isNull(nodes.supersededBy),
        args.under ? sql`${nodes.path} <@ ${args.under}::ltree` : undefined,
        extractionCut(args.state),
      ),
    )
    .orderBy(sql`${nodes.updatedAt} desc`)
    .limit(EXTRACTION_LIST_MAX);
  let files = rows
    .map((r) => fileRowFromNode(r as unknown as Node))
    .filter((f) => f.extraction.state === args.state);
  if (keyWithoutSearch() && files.length > 0) {
    const hidden = await emailAttachmentIds(
      args.ownerId,
      files.map((f) => f.id),
    );
    files = files.filter((f) => !hidden.has(f.id));
  }
  return { files: await withVersions(files), truncated: rows.length >= EXTRACTION_LIST_MAX };
}

/**
 * The newest files across the WHOLE tree, most-recently-touched first.
 * Powers the left pane's "Recent" entry — the answer to "where did that
 * upload land", which per-folder listing can't give without a hunt. Ordered
 * by updated_at so an edit resurfaces a file the way a fresh upload does.
 */
export async function listRecentFiles(args: {
  ownerId: string;
  limit?: number;
}): Promise<FileRow[]> {
  const rows = await recentFilesQuery(args);
  return withVersions(rows.map((r) => fileRowFromNode(r as unknown as Node)));
}

/** listRecentFiles's read (its own function so a test can read its SQL). */
export function recentFilesQuery(args: { ownerId: string; limit?: number }) {
  const limit = Math.min(200, Math.max(1, args.limit ?? 50));
  return db
    .select(listSelect())
    .from(nodes)
    .where(and(eq(nodes.ownerId, args.ownerId), eq(nodes.type, 'file'), isNull(nodes.supersededBy)))
    .orderBy(sql`${nodes.updatedAt} desc`)
    .limit(limit);
}

/** The files of one folder, by name. A `parentPath` that is no folder path
 *  lists nothing. */
export async function listFiles(args: { ownerId: string; parentPath: string }): Promise<FileRow[]> {
  if (!FOLDER_PATH.test(args.parentPath)) return [];
  const rows = await folderFilesQuery(args);
  return withVersions(
    rows
      .map((r) => fileRowFromNode(r as unknown as Node))
      .sort((a, b) => a.filename.localeCompare(b.filename)),
  );
}

/** listFiles's read (its own function so a test can read its SQL). */
export function folderFilesQuery(args: { ownerId: string; parentPath: string }) {
  return db
    .select(listSelect())
    .from(nodes)
    .where(and(eq(nodes.ownerId, args.ownerId), eq(nodes.type, 'file'), pathIs(args.parentPath)));
}

/** The most files one page of a folder's list holds (listFilesPage). */
export const FOLDER_FILES_PAGE_MAX = 1000;

/** The name a page of a folder's files is ordered by, as SQL: the file's
 *  name as stored ('' for a row with none, so no row is left out). */
const pageNameSql = () => sql<string>`coalesce(${nodes.data}->>'filename', '')`;

/** A page cursor: the last row's name and id, opaque to the caller. */
function filesCursorOf(name: string, id: string): string {
  return Buffer.from(JSON.stringify([name, id])).toString('base64url');
}

/** The name and id a cursor holds, or an InputError (a 400) for a string
 *  this list did not give. */
function filesCursorFrom(cursor: string): { name: string; id: string } {
  let v: unknown;
  try {
    v = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    v = null;
  }
  if (
    !Array.isArray(v) ||
    v.length !== 2 ||
    typeof v[0] !== 'string' ||
    typeof v[1] !== 'string' ||
    !UUID_RE.test(v[1])
  ) {
    throw new InputError('cursor is not one this list gave: pass the nextCursor of the last page');
  }
  return { name: v[0], id: v[1] };
}

/**
 * One page of the files of one folder: at most `limit`
 * rows (1 to FOLDER_FILES_PAGE_MAX), in name order (the name as stored,
 * then the id), after `cursor`. `nextCursor` is null on the last page, so a
 * caller that reads every page has every file: the limit pages, it never
 * cuts. Each page reads the folder's rows in the database (path index, list
 * columns) and does the per-row work (versions, status, caps) for its own
 * rows only. A `parentPath` that is no folder path lists nothing.
 *
 * The answer is an object, which the key email guard does not filter, so an
 * API key without the Search area loses the email attachment rows here, in
 * the query itself: the cursor is made from the last row of the page, so it
 * must be a row the caller sees (a cursor holds that row's name and id).
 */
export async function listFilesPage(args: {
  ownerId: string;
  parentPath: string;
  limit: number;
  cursor?: string;
  /** Leave out the email attachment rows (and items made from one). The
   *  default is the caller's: an API key without the Search area (the MCP
   *  door). The HTTP route passes its own rule (callerMayReadEmail). */
  hideEmailAttachments?: boolean;
}): Promise<{ files: FileRow[]; nextCursor: string | null }> {
  const hideMail = args.hideEmailAttachments ?? keyWithoutSearch();
  const limit = Math.min(FOLDER_FILES_PAGE_MAX, Math.max(1, Math.floor(args.limit)));
  const after = args.cursor ? filesCursorFrom(args.cursor) : null;
  if (!FOLDER_PATH.test(args.parentPath)) return { files: [], nextCursor: null };
  const name = pageNameSql();
  const rows = await db
    .select({ ...listSelect(), pageName: name })
    .from(nodes)
    .where(
      and(
        eq(nodes.ownerId, args.ownerId),
        eq(nodes.type, 'file'),
        pathIs(args.parentPath),
        after ? sql`(${name}, ${nodes.id}) > (${after.name}, ${after.id}::uuid)` : undefined,
        // The rule can be null for a row whose mail branch this scope cannot
        // read: coalesce to false shows that row, as emailAttachmentIds does.
        hideMail ? sql`not coalesce(${emailAttachmentSql()}, false)` : undefined,
      ),
    )
    .orderBy(name, nodes.id)
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const nextCursor = rows.length > limit && last ? filesCursorOf(last.pageName, last.id) : null;
  const files = page.map(({ pageName: _n, ...r }) => fileRowFromNode(r as unknown as Node));
  return { files: await withVersions(files), nextCursor };
}

export async function folderById(args: {
  ownerId: string;
  folderId: string;
}): Promise<FolderRow | null> {
  const [row] = await db
    .select()
    .from(nodes)
    .where(and(eq(nodes.id, args.folderId), eq(nodes.ownerId, args.ownerId)))
    .limit(1);
  if (!row || row.type !== 'branch') return null;
  const counts = await folderCounts(args.ownerId, row.path);
  return folderRowFromNode(row, counts.childFolderCount, counts.fileCount);
}

export async function folderByPath(args: {
  ownerId: string;
  path: string;
}): Promise<FolderRow | null> {
  if (!FOLDER_PATH.test(args.path)) return null;
  const [row] = await db
    .select()
    .from(nodes)
    .where(and(eq(nodes.ownerId, args.ownerId), eq(nodes.type, 'branch'), pathIs(args.path)))
    .limit(1);
  if (!row) return null;
  const counts = await folderCounts(args.ownerId, row.path);
  return folderRowFromNode(row, counts.childFolderCount, counts.fileCount);
}

export async function fileById(args: { ownerId: string; fileId: string }): Promise<FileRow | null> {
  const [row] = await db
    .select()
    .from(nodes)
    .where(and(eq(nodes.id, args.fileId), eq(nodes.ownerId, args.ownerId)))
    .limit(1);
  if (!row || row.type !== 'file') return null;
  return (await withVersions([fileRowFromNode(row)]))[0]!;
}

/** The files among `ids` the caller reads (its scope's row rules decide),
 *  in no order: an id that is not a file, or one the caller cannot read, is
 *  left out. */
export async function filesByIds(args: {
  ownerId: string;
  ids: readonly string[];
}): Promise<FileRow[]> {
  if (!args.ids.length) return [];
  const rows = await db
    .select()
    .from(nodes)
    .where(
      and(
        eq(nodes.ownerId, args.ownerId),
        eq(nodes.type, 'file'),
        sql`${nodes.id} = any (${`{${args.ids.join(',')}}`}::uuid[])`,
      ),
    );
  return rows.map(fileRowFromNode);
}

// Suppress unused-import noise.
void filesRoot;
void ltreeToDash;
void isNull;
void diskPathForLtree;
