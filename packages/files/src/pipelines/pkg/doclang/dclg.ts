/**
 * The engine of the Reader `doclang` (docs/pipelines.md, "The DocLang file
 * reader"): a DocLang file (`.dclg`) to its text and its rows, with no
 * model and no I/O. It reads with the one DocLang parser
 * (../../../doclang.ts, doclangPages): any file, with the DocLang namespace
 * or none, written by us or not.
 *
 * - The text: each page's text in reading order, with no line of the
 *   furniture layer (running heads, page numbers), `## Page N` before it.
 * - `Pages`: one row a page (Page, Items, Text), a blank page too.
 * - `Tables` and one tab a table (`Table N`, from its OTSL cells): the
 *   first rows whose cells are all column heads name the columns; a merged
 *   cell (`lcel`, `ucel`, `xcel`) takes the value of the cell it merges with.
 *   A table with no row past its heads has no tab (its text and cells are
 *   in `DocLang items`). The parts of a table that runs on over pages (the
 *   same `<thread>`, as wide as the first part) are one tab, its `Pages`
 *   the first to the last; a part of another width is a table of its own.
 *   A table's `Title` is its caption, else the heading before it on its
 *   page.
 * - `DocLang items`: one row an item (doclangRead's rules), with its box,
 *   its layer and the file's number of its table.
 * - `Form fields`: one row a `<field_item>`: its region, the heading before
 *   it in the region, its key and its value (a checkbox's state when the
 *   value has no text), and the kind and how sure from our `<custom>`.
 * - `Tags` and `Title block`: our `<custom>` entries (DoclangCustom).
 *
 * Bounds: the bytes read (DCLG_READ_MAX_BYTES, cut at a page break; the
 * pages left out are counted) and the file database's rows (the caller's
 * keeper). Nothing is cut silently.
 *
 * A file in UTF-16 LE with a byte-order mark (as Windows tools write) is
 * decoded by codeTextOf (../../../code-text.ts); a UTF-8 mark is dropped.
 */
import { codeTextOf } from '../../../code-text';
import {
  doclangCustomOf,
  doclangPages,
  doclangText,
  type DoclangItem,
  type DoclangNode,
} from '../../../doclang';
import type { ParsedSheet } from '../../../sheet-to-grid';

/** The most bytes of a file read: about 5,000 pages (a 6 MB file is about
 *  900). Its text and rows stay well in the parser's 96 MB answer. A larger
 *  file is read to the last page break before it, the rest counted. */
export const DCLG_READ_MAX_BYTES = 32 * 1024 * 1024;

/** The tabs this Reader writes, by name. */
export const DCLG_TABS = {
  pages: 'Pages',
  tables: 'Tables',
  items: 'DocLang items',
  form: 'Form fields',
  tags: 'Tags',
  title: 'Title block',
} as const;

/** The most columns of a table tab, as a workbook sheet's (xlsx.ts). A
 *  wider table's other cells are in DocLang items; the cut is counted. */
export const DCLG_TABLE_COLUMNS_MAX = 256;
/** The longest column name of a table tab, as the book reader's. */
const COLUMN_NAME_MAX = 60;
/** The OTSL tokens of a column head (and the merges inside one). */
const HEAD_TOKENS: ReadonlySet<string> = new Set(['ched', 'corn', 'ecel', 'lcel', 'ucel', 'xcel']);
/** The items of a table (the parser's: a chart's `tabular` too). */
const TABLE_KINDS: ReadonlySet<string> = new Set(['table', 'tabular']);

type Cell = string | number | null;

export type DclgRead = {
  /** The tabs, in the order the keeper keeps them (the small tabs first). */
  tabs: ParsedSheet[];
  text: string;
  pages: number;
  /** The pages left out past DCLG_READ_MAX_BYTES, none of them read (0:
   *  none). */
  pagesLeft: number;
  /** The last page read is cut in two (a head with no page break): it is
   *  read in part. */
  pageCut: boolean;
  counts: { items: number; tables: number; fields: number; tags: number; titles: number };
  /** The columns of the table tabs, read of all: a table wider than
   *  DCLG_TABLE_COLUMNS_MAX keeps its first columns. */
  columns: { read: number; total: number };
  version: string | null;
  namespaced: boolean;
};

const num = (name: string) => ({ name, type: 'number' as const });
const text = (name: string) => ({ name, type: 'text' as const });
const orNull = (s: string | null | undefined): string | null => (s ? s : null);

/** Where a page break starts at `i` (the word `page_break` there): `<` or
 *  a prefix (`<dl:page_break`) before it, the `<` its start. -1 if none. */
function breakAt(bytes: Buffer, i: number): number {
  const before = bytes[i - 1];
  if (before === 0x3c) return i - 1; // <
  if (before !== 0x3a) return -1; // :
  // The `<` of the prefix, looked for in the 64 bytes before (a linear read).
  const from = Math.max(0, i - 64);
  const at = bytes.subarray(from, i).lastIndexOf(0x3c);
  return at >= 0 && bytes[from + at + 1] !== 0x2f ? from + at : -1;
}

/** The file's bytes as UTF-8: a UTF-16 LE file (its byte-order mark FF FE)
 *  decoded by codeTextOf, a UTF-8 byte-order mark dropped, else as they are
 *  (no copy). */
export function dclgUtf8(bytes: Buffer): Buffer {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return Buffer.from(codeTextOf(bytes) ?? '', 'utf8');
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return bytes.subarray(3);
  return bytes;
}

/** The part of the bytes read: all, or the head up to the last page break
 *  before DCLG_READ_MAX_BYTES, with the pages of the rest counted. A head
 *  with no page break is one page cut in two (`pageCut`): it is in the
 *  head, and the pages left are those after it. */
export function dclgHead(
  bytes: Buffer,
  max = DCLG_READ_MAX_BYTES,
): { src: string; pagesLeft: number; pageCut: boolean } {
  if (bytes.length <= max) return { src: bytes.toString('utf8'), pagesLeft: 0, pageCut: false };
  let end = max;
  for (let i = bytes.lastIndexOf('page_break', max - 10); i > 0;) {
    const at = breakAt(bytes, i);
    if (at > 0) {
      end = at;
      break;
    }
    i = i > 1 ? bytes.lastIndexOf('page_break', i - 1) : -1;
  }
  const pageCut = end === max;
  // The pages past the cut: the page after the cut page break (none when
  // the head has no page break: its page is cut, not left), and one more a
  // page break after it.
  let left = pageCut ? 0 : 1;
  let i = bytes.indexOf('page_break', end);
  // The cut page break itself is not counted again.
  if (!pageCut && i >= 0) i = bytes.indexOf('page_break', i + 1);
  for (; i >= 0; i = bytes.indexOf('page_break', i + 1)) if (breakAt(bytes, i) >= 0) left += 1;
  return { src: bytes.subarray(0, end).toString('utf8'), pagesLeft: left, pageCut };
}

/** The column names of a table tab: Page, then its heads; an empty head is
 *  `Column N`, a second of a name gets ` (2)` (the book reader's rule).
 *  The next number of each name is kept, so many equal heads read in one
 *  pass. */
export function columnNames(heads: readonly string[]): string[] {
  const seen = new Set(['page']);
  const next = new Map<string, number>();
  return heads.map((h, i) => {
    const base = h.replace(/\s+/g, ' ').trim().slice(0, COLUMN_NAME_MAX) || `Column ${i + 1}`;
    const key = base.toLowerCase();
    let name = base;
    let k = next.get(key) ?? 2;
    for (; seen.has(name.toLowerCase()); k += 1) name = `${base} (${k})`;
    next.set(key, k);
    seen.add(name.toLowerCase());
    return name;
  });
}

/** One table's grid from its cell items: its rows that hold a cell, in
 *  order, every merged cell given the text of the cell it merges with. A
 *  row is as long as its own cells, up to DCLG_TABLE_COLUMNS_MAX, so the
 *  grid is never larger than the cells (a file of many `<nl/>` and one far
 *  cell gives one row, not a wide empty block). `width` is the widest row
 *  before the cap. */
function gridOf(cells: readonly DoclangItem[]): {
  rows: string[][];
  tokens: string[][];
  width: number;
} {
  let width = 0;
  const byRow = new Map<number, { texts: string[]; tokens: string[] }>();
  for (const c of cells) {
    if (!c.row || !c.col) continue;
    width = Math.max(width, c.col);
    if (c.col > DCLG_TABLE_COLUMNS_MAX) continue;
    let r = byRow.get(c.row);
    if (!r) byRow.set(c.row, (r = { texts: [], tokens: [] }));
    r.texts[c.col - 1] = c.text;
    r.tokens[c.col - 1] = c.class ?? '';
  }
  const order = [...byRow.keys()].sort((a, b) => a - b);
  for (const n of order) {
    const r = byRow.get(n)!;
    const above = byRow.get(n - 1);
    for (let k = 0; k < r.texts.length; k += 1) {
      const t = (r.tokens[k] ??= '');
      if (t === 'lcel' || t === 'xcel') r.texts[k] = k > 0 ? r.texts[k - 1]! : '';
      else if (t === 'ucel') r.texts[k] = above?.texts[k] ?? '';
      else r.texts[k] ??= '';
    }
  }
  return {
    rows: order.map((n) => byRow.get(n)!.texts),
    tokens: order.map((n) => byRow.get(n)!.tokens),
    width,
  };
}

/** Read a DocLang file's bytes into its text and tabs. Never throws. */
export function readDclg(bytes: Buffer, max = DCLG_READ_MAX_BYTES): DclgRead {
  const { src, pagesLeft, pageCut } = dclgHead(dclgUtf8(bytes), max);
  const file = doclangPages(src);

  const pageRows: Cell[][] = [];
  const itemRows: Cell[][] = [];
  const index: Cell[][] = [];
  const tableTabs: ParsedSheet[] = [];
  const formRows: Cell[][] = [];
  const tagRows: Cell[][] = [];
  const titleRows: Cell[][] = [];
  const texts: string[] = [];
  let tables = 0;
  /** The first part of each table that runs on over pages, by its thread. */
  const threads = new Map<number, { tab: ParsedSheet; index: Cell[]; first: number }>();
  let regions = 0;
  let columnsRead = 0;
  let columnsTotal = 0;

  for (const { page, nodes, read } of file.pages) {
    pageRows.push([page, read.items.length, read.body]);
    texts.push(read.body ? `## Page ${page}\n\n${read.body}` : `## Page ${page}`);
    // The tables of the page, by their number in the file.
    const first = tables;
    const byTable = new Map<number, DoclangItem[]>();
    // The heading before each table on the page: its title when it has no
    // caption.
    const headingOf = new Map<number, string>();
    let heading = '';
    for (const i of read.items) {
      if (i.kind === 'heading' && i.table === null) heading = i.text;
      else if (TABLE_KINDS.has(i.kind) && i.table !== null) headingOf.set(first + i.table, heading);
      const table = i.table === null ? null : first + i.table;
      if (table !== null) {
        tables = Math.max(tables, table);
        const own = byTable.get(table);
        if (own) own.push(i);
        else byTable.set(table, [i]);
      }
      itemRows.push([
        page,
        i.item,
        i.kind,
        i.level,
        i.text,
        ...(i.box ?? [null, null, null, null]),
        i.class,
        i.layer,
        table,
        i.row,
        i.col,
      ]);
    }
    for (const [t, own] of byTable) {
      const cells = own.filter((i) => i.kind === 'cell');
      if (cells.length === 0) continue;
      const { rows, tokens, width: all } = gridOf(cells);
      let heads = 0;
      // A head row may be shorter than the body: its missing cells are ''.
      while (
        heads < rows.length &&
        tokens[heads]!.every((k) => k === '' || HEAD_TOKENS.has(k)) &&
        tokens[heads]!.some((k) => k === 'ched' || k === 'corn')
      )
        heads += 1;
      const body = rows.slice(heads).filter((r) => r.some((c) => c !== ''));
      if (body.length === 0) continue;
      const width = Math.min(all, DCLG_TABLE_COLUMNS_MAX);
      columnsRead += width;
      columnsTotal += all;
      const names = columnNames(
        Array.from({ length: width }, (_, k) =>
          [
            ...new Set(
              rows
                .slice(0, heads)
                .map((r) => r[k] ?? '')
                .filter((c) => c !== ''),
            ),
          ].join(' / '),
        ),
      );
      const tabRows = body.map((r) => [page, ...r.slice(0, width).map((c) => orNull(c))]);
      // A part of a table that runs on over pages (the same thread, as
      // wide): its rows go on in the tab of the first part.
      const thread = own.find((i) => TABLE_KINDS.has(i.kind))?.thread;
      const on = thread === undefined ? undefined : threads.get(thread);
      if (on && on.tab.columns.length === width + 1) {
        on.tab.rows.push(...tabRows);
        on.index[2] = `${on.first}-${page}`;
        on.index[3] = on.tab.rows.length;
        continue;
      }
      const tab = `Table ${t}`;
      const title =
        own
          .filter((i) => i.kind === 'caption')
          .map((i) => i.text)
          .join(' ') ||
        (headingOf.get(t) ?? '');
      const sheet: ParsedSheet = {
        name: tab,
        columns: [num('Page'), ...names.map(text)],
        rows: tabRows,
      };
      const line: Cell[] = [tab, orNull(title), String(page), body.length, all];
      tableTabs.push(sheet);
      index.push(line);
      if (thread !== undefined) threads.set(thread, { tab: sheet, index: line, first: page });
    }

    // Form fields and our <custom> data: one walk of the page's elements.
    let region: number | null = null;
    let section: string | null = null;
    const visit = (n: DoclangNode) => {
      if (n.tag === 'head') return;
      if (n.tag === 'custom') {
        for (const e of doclangCustomOf(n)) {
          if (e.el === 'tag') tagRows.push([page, e.value, orNull(e.type), orNull(e.region)]);
          else if (e.el === 'title') titleRows.push([page, e.name, orNull(e.value)]);
        }
        return;
      }
      const was = { region, section };
      if (n.tag === 'field_region') {
        regions += 1;
        region = regions;
        section = null;
      } else if (n.tag === 'field_heading') {
        section = orNull(doclangText(n));
      } else if (n.tag === 'field_item') {
        const kids = n.children.filter((c): c is DoclangNode => typeof c !== 'string');
        const of = (tag: string) =>
          kids
            .filter((c) => c.tag === tag)
            .map(doclangText)
            .filter((s) => s !== '')
            .join(' ');
        let value = of('value');
        if (value === '') value = checkboxOf(n) ?? '';
        const form = kids
          .filter((c) => c.tag === 'custom')
          .flatMap(doclangCustomOf)
          .find((e) => e.el === 'form');
        formRows.push([
          page,
          region,
          section,
          orNull(of('key')),
          orNull(value),
          orNull(form?.el === 'form' ? form.kind : undefined),
          orNull(form?.el === 'form' ? form.sure : undefined),
        ]);
      }
      for (const c of n.children) if (typeof c !== 'string') visit(c);
      // A heading is the section of the fields after it in its region; a
      // region's end ends its section.
      if (n.tag === 'field_region') ({ region, section } = was);
    };
    for (const c of nodes) if (typeof c !== 'string') visit(c);
  }

  const tabs: ParsedSheet[] = [
    {
      name: DCLG_TABS.pages,
      columns: [num('Page'), num('Items'), text('Text')],
      rows: pageRows,
    },
  ];
  if (index.length > 0) {
    tabs.push({
      name: DCLG_TABS.tables,
      columns: [text('Tab'), text('Title'), text('Pages'), num('Rows'), num('Columns')],
      rows: index,
    });
    for (const t of tableTabs) tabs.push(t);
  }
  const more: [string, ReturnType<typeof text | typeof num>[], Cell[][]][] = [
    [
      DCLG_TABS.form,
      [
        num('Page'),
        num('Region'),
        text('Section'),
        text('Label'),
        text('Value'),
        text('Kind'),
        text('Sure'),
      ],
      formRows,
    ],
    [DCLG_TABS.tags, [num('Page'), text('Tag'), text('Type'), text('Region')], tagRows],
    [DCLG_TABS.title, [num('Page'), text('Field'), text('Value')], titleRows],
    [
      DCLG_TABS.items,
      [
        num('Page'),
        num('Item'),
        text('Kind'),
        num('Level'),
        text('Text'),
        num('X0'),
        num('Y0'),
        num('X1'),
        num('Y1'),
        text('Class'),
        text('Layer'),
        num('Table'),
        num('Row'),
        num('Col'),
      ],
      itemRows,
    ],
  ];
  for (const [name, columns, rows] of more) if (rows.length > 0) tabs.push({ name, columns, rows });

  return {
    // A file with no item and none of our data has no rows: its pages say
    // nothing.
    tabs: itemRows.length + tagRows.length + titleRows.length > 0 ? tabs : [],
    text: itemRows.length > 0 ? texts.join('\n\n') : '',
    pages: file.pages.length,
    pagesLeft,
    pageCut,
    counts: {
      items: itemRows.length,
      tables: index.length,
      fields: formRows.length,
      tags: tagRows.length,
      titles: titleRows.length,
    },
    columns: { read: columnsRead, total: columnsTotal },
    version: file.version,
    namespaced: file.namespaced,
  };
}

/** The state of the first checkbox in a field item, or null. */
function checkboxOf(n: DoclangNode): string | null {
  for (const c of n.children) {
    if (typeof c === 'string' || c.tag === 'custom') continue;
    if (c.tag === 'checkbox') return c.attrs.class?.trim() || 'unselected';
    const inner = checkboxOf(c);
    if (inner) return inner;
  }
  return null;
}
