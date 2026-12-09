/**
 * The step of `doclang`: a DocLang file (`.dclg`) to its tabs and its text
 * (./dclg.ts), with the description of a DocLang database. One step, one
 * write call, no model. It runs in the parser job `pipelineRun`. The core
 * has no text route for `.dclg`, so this Reader's text is the file's text
 * (docs/pipelines.md, "The DocLang file reader"); its tab Pages gives the
 * file's passages by page (`produces.pages`).
 *
 * - A file with no item and none of our data (empty, or no DocLang): a
 *   write with no tabs and no text, so the database is the word `no-rows`
 *   and the file keeps the default text. A file of our data alone (tags,
 *   title block) writes its tabs (Pages, Tags, Title block) and no text.
 * - A long file is read in part, never refused whole: past
 *   DCLG_READ_MAX_BYTES its last pages are left out (`doclang_pages`), a
 *   table past DCLG_TABLE_COLUMNS_MAX columns keeps its first ones in its tab
 *   (`doclang_columns`), and the keeper of a file database read
 *   (fileDbRowKeeper) keeps the first rows (`database_rows`,
 *   `database_size`). Each cut is said.
 */
import { FILE_TABS_WRITE, type PipelineStep } from '../../contract';
import type { ReadCutValue } from '../../../read-cut';
import { fileDbRowKeeper, type ParsedSheet } from '../../../sheet-to-grid';
import { DCLG_READ_MAX_BYTES, DCLG_TABLE_COLUMNS_MAX, readDclg, type DclgRead } from './dclg';

export const step: PipelineStep = async (_req, job) => {
  const read = readDclg(await job.bytes());
  if (read.tabs.length === 0) {
    return { status: 'ok', calls: [{ call: 'tool', tool: FILE_TABS_WRITE, input: { tabs: [] } }] };
  }
  const keeper = fileDbRowKeeper();
  const tabs: ParsedSheet[] = read.tabs.map((t) => ({
    ...t,
    rows: t.rows.filter((r) => keeper.take(r, t.name)),
  }));
  const readCuts: Record<string, ReadCutValue> = { ...(keeper.cut() ?? {}) };
  if (read.pagesLeft > 0 || read.pageCut) {
    // A page cut in two is read in part: it counts as not read.
    readCuts.doclang_pages = {
      what: 'pages',
      read: read.pages - (read.pageCut ? 1 : 0),
      total: read.pages + read.pagesLeft,
      limit: DCLG_READ_MAX_BYTES / (1024 * 1024),
    };
  }
  if (read.columns.read < read.columns.total) {
    readCuts.doclang_columns = {
      what: 'columns',
      read: read.columns.read,
      total: read.columns.total,
      limit: DCLG_TABLE_COLUMNS_MAX,
    };
  }
  return {
    status: 'ok',
    calls: [
      {
        call: 'tool',
        tool: FILE_TABS_WRITE,
        input: {
          tabs: tabs.filter((t) => t.rows.length > 0),
          description: dclgDescription(read),
          text: read.text,
          ...(Object.keys(readCuts).length > 0 ? { readCuts } : {}),
        },
      },
    ],
  };
};

/** What a reader of a DocLang database must know before a query. */
export function dclgDescription(read: DclgRead): string {
  const c = read.counts;
  const of = (n: number, one: string, many = `${one}s`) =>
    `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
  const parts = [
    `A DocLang document of ${of(read.pages, 'page')}${read.pagesLeft > 0 || read.pageCut ? ' read' : ''}` +
      ` (version ${read.version ?? 'not given'}${read.namespaced ? '' : ', no DocLang namespace'}):` +
      ` ${of(c.items, 'item')}, ${of(c.tables, 'table')}, ${of(c.fields, 'form field')},` +
      ` ${of(c.tags, 'tag')}, ${of(c.titles, 'title block field')}.`,
    `Pages holds each page's text with no running heads or page numbers; DocLang items` +
      ` one row an element, with its box on a 512 grid (X0, Y0, X1, Y1) and its layer;` +
      ` Tables names each table tab (Table N, one row a table row, with its Page).`,
  ];
  return parts.join(' ');
}
