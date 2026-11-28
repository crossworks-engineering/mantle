/**
 * The rows of a Table or a file database in the automatic context.
 *
 * A Table and a file with a database reach the context by their schema or
 * profile passage, or as a content hit: the model learns that the list
 * exists, not what it holds, because rows are never embedded (index-writes,
 * Tables v2). On the plant set the item reached the context in 3 of 4 rows
 * cases and 1 answer of 4 was right.
 *
 * So the first such item in the context gets the rows that hold a word of
 * the question (renderRows), read from its SQLite file when the turn is
 * built, up to ITEM_ROWS_CHARS. Nothing is stored and no model is called. The item is one
 * the passages or the hits already hold, so the asker may read it; the node
 * is read again under the turn's own viewer.
 */
import { and, inArray } from 'drizzle-orm';
import { tableSqlSurface } from '@mantle/content/table-storage';
import { db, nodes } from '@mantle/db';
import { fileDbSqlitePath } from '@mantle/files';
import { errorMessage } from '@mantle/std';
import { runReadOnlySql } from '@mantle/tabledb';
import { readableFileDb } from '@mantle/tools';
import { log } from '@mantle/tracing';

/** The most characters of rows one turn gets (about 750 tokens). */
export const ITEM_ROWS_CHARS = 3_000;

/** The most rows of a tab read to pick from. A longer tab says so. */
export const ITEM_ROWS_READ = 500;

/** The most tabs of the item read (a drawing database has many). */
export const ITEM_ROWS_TABS = 4;

/** The time one tab's read may take. */
export const ITEM_ROWS_MS = 1_000;

/** The question words that would pick rows by chance. */
const QUESTION_STOP = new Set([
  'what',
  'which',
  'when',
  'where',
  'does',
  'have',
  'with',
  'that',
  'this',
  'from',
  'there',
  'about',
  'many',
  'much',
  'they',
]);

/** The words of a question that pick rows, lower case: 4 characters or
 *  more, or any word with a digit (100, 53B), so "the" and "are" pick
 *  nothing, and not one of QUESTION_STOP ("which", "with"). A plural s is cut ("vessels" finds "vessel"). Tags and numbers
 *  keep their dashes and slashes (P-101A, 8-DS-2305-010, V-1101/A). */
export function questionWords(question: string): string[] {
  const words = question
    .toLowerCase()
    .split(/[^\p{L}\p{N}\-/.]+/u)
    .map((w) => w.replace(/^[-/.]+|[-/.]+$/g, ''))
    .filter((w) => w.length >= 4 || (w.length >= 2 && /\d/.test(w)))
    .filter((w) => !QUESTION_STOP.has(w))
    .map((w) => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w));
  return [...new Set(words)];
}

/** A cell as the model reads it. */
function cellText(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v).replace(/\s+/g, ' ').trim();
}

/**
 * One tab's rows as text, inside `maxChars`. One rule picks a row: it holds a
 * word of the question, in one of its cells or in a column name. So "which
 * lines are heat traced" picks every row (a column is named "Heat traced"),
 * "the seal of P-101A" picks the rows that name P-101A, and a question about
 * something else picks none: an empty text, no block. The rows that hold the
 * most words come first (ties keep the tab's order), cut at the budget. Pure.
 */
export function renderRows(o: {
  tab: string;
  columns: readonly string[];
  rows: readonly (readonly unknown[])[];
  /** The read stopped at its cap: the tab has more rows than `rows`. */
  truncated: boolean;
  words: readonly string[];
  maxChars: number;
}): { text: string; shown: number } {
  const header = o.columns.join(' | ');
  const headerLow = header.toLowerCase();
  const lines = o.rows.map((r) => r.map(cellText).join(' | '));
  const score = lines.map((l) => {
    const low = `${headerLow} | ${l.toLowerCase()}`;
    return o.words.reduce((n, w) => (low.includes(w) ? n + 1 : n), 0);
  });
  const order = lines
    .map((_, i) => i)
    .filter((i) => score[i]! > 0)
    .sort((a, b) => score[b]! - score[a]! || a - b);
  const out: string[] = [];
  // The head line is about 120 characters; a row too long for what is left
  // is passed over, and a shorter one after it may still fit.
  let used = header.length + 120;
  for (const i of order) {
    const line = lines[i]!;
    if (used + line.length + 1 > o.maxChars) continue;
    out.push(line);
    used += line.length + 1;
  }
  if (out.length === 0) return { text: '', shown: 0 };
  const n = o.rows.length;
  const head = o.truncated
    ? `Tab ${o.tab}: ${out.length} rows picked from the first ${n}: the rows that hold words of the question, most first.`
    : `Tab ${o.tab}: ${out.length} of ${n} rows${
        out.length < n ? ': the rows that hold words of the question, most first' : ''
      }.`;
  return { text: [head, header, ...out].join('\n'), shown: out.length };
}

/** The text of a SQL name in double quotes. */
const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** A tab to read: its name and its view. */
type TabRef = { name: string; viewName: string };

/** The first tabs of a file database, read in the reader pool (no row count:
 *  a database of millions of rows or hundreds of tabs costs nothing here).
 *  One more than ITEM_ROWS_TABS, to say that more are left. */
async function firstTabs(abs: string): Promise<TabRef[]> {
  const res = await runReadOnlySql(
    { file: abs },
    `SELECT name, view_name FROM _tabs ORDER BY position`,
    { cap: ITEM_ROWS_TABS + 1, limitMs: ITEM_ROWS_MS },
  );
  return res.rows.map((r) => ({ name: String(r[0]), viewName: String(r[1]) }));
}

/**
 * The database of the first Table or file database among `found`, through
 * the same doors as table_sql (tableSqlSurface) and file_sql
 * (readableFileDb, which holds the file-rows wall: a private file, or a mail
 * attachment below Admin, has no rows for the asker). An item with no
 * database, one refused, or one that fails to open is passed over: the first
 * item the asker may read the rows of is the item.
 */
async function firstDatabase(
  ownerId: string,
  found: readonly { id: string; type: string; data: unknown }[],
): Promise<{ id: string; abs: string; tabs: TabRef[]; tool: string } | null> {
  for (const node of found) {
    try {
      if (node.type === 'table') {
        const surface = await tableSqlSurface(ownerId, node.id);
        if (surface)
          return { id: node.id, abs: surface.abs, tabs: surface.tabs, tool: 'table_sql' };
        continue;
      }
      const sha256 = (node.data as Record<string, unknown> | null)?.sha256;
      if (!(await fileDbSqlitePath(node.id, sha256))) continue;
      const got = await readableFileDb(ownerId, node.id, false);
      if (!got.ok) continue;
      return { id: node.id, abs: got.abs, tabs: await firstTabs(got.abs), tool: 'file_sql' };
    } catch (err) {
      log('conversation').warn(`item rows: ${node.id} passed over: ${errorMessage(err)}`);
    }
  }
  return null;
}

/**
 * The rows of the first Table or file database among `nodeIds` (best first:
 * the passages, then the content hits), as one block of text for the
 * prompt, or null: no word to pick rows with, no such item, or no row that
 * holds a word. `question` is the message itself, not its enriched query:
 * the words of older turns must not pick the rows. One item, at most
 * ITEM_ROWS_TABS of its tabs; the first tab that fails or is slow ends the
 * read (logged), and the tabs read before it stay.
 */
export async function itemRowsFor(
  ownerId: string,
  nodeIds: readonly string[],
  question: string,
): Promise<{ nodeId: string; text: string } | null> {
  const ids = [...new Set(nodeIds)];
  const words = questionWords(question);
  if (ids.length === 0 || words.length === 0) return null;
  try {
    const rows = await db
      .select({ id: nodes.id, type: nodes.type, title: nodes.title, data: nodes.data })
      .from(nodes)
      .where(and(inArray(nodes.id, ids), inArray(nodes.type, ['table', 'file'])));
    const found = ids.flatMap((id) => rows.filter((n) => n.id === id));
    const item = await firstDatabase(ownerId, found);
    if (!item) return null;
    const title = found.find((n) => n.id === item.id)?.title ?? '';
    const prefix = `Rows of "${title}" (node_id ${item.id}), read now. For rows not shown, query it with ${item.tool}.`;
    const blocks: string[] = [];
    let left = ITEM_ROWS_CHARS - prefix.length;
    for (const tab of item.tabs.slice(0, ITEM_ROWS_TABS)) {
      if (left < 200) break;
      // A short limit: the person waits for the turn.
      const res = await runReadOnlySql(
        { file: item.abs },
        `SELECT * FROM ${quoted(tab.viewName)} ORDER BY _pos, _rid`,
        { cap: ITEM_ROWS_READ, limitMs: ITEM_ROWS_MS },
      ).catch((err: unknown) => {
        log('conversation').warn(`item rows: tab ${tab.name} ends the read: ${errorMessage(err)}`);
        return null;
      });
      if (!res) break;
      const keep = res.columns
        .map((c, i) => ({ c, i }))
        .filter(({ c }) => c !== '_rid' && c !== '_pos');
      const block = renderRows({
        tab: tab.name,
        columns: keep.map(({ c }) => c),
        rows: res.rows.map((r) => keep.map(({ i }) => r[i])),
        truncated: res.truncated,
        words,
        maxChars: left,
      });
      if (block.shown === 0) continue;
      blocks.push(block.text);
      left -= block.text.length + 2;
    }
    if (blocks.length === 0) return null;
    const more = item.tabs.length > ITEM_ROWS_TABS ? ' More tabs are not read.' : '';
    return { nodeId: item.id, text: `${prefix}${more}\n${blocks.join('\n\n')}` };
  } catch (err) {
    log('conversation').warn(`item rows skipped: ${errorMessage(err)}`);
    return null;
  }
}
