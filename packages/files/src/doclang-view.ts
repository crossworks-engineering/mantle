/**
 * A DocLang file as a person reads it (docs/pipelines.md, "The DocLang
 * viewer"): its pages in reading order, each a list of blocks the client
 * draws as they are (GET /api/files/files/:id/doclang). Pure, no I/O. It
 * reads with the one DocLang parser (./doclang.ts), so the viewer, the
 * Reader `doclang` and the writer's tests read a file the same way.
 *
 * - A heading, a line of text, a list item: its text and level. Any other
 *   element with text (a code, a formula, a footnote) is a text block with
 *   its kind. A block of the furniture layer (a running head, a page
 *   number) says so: the viewer dims it.
 * - A table: its column names from the head rows (the cells of the first
 *   rows that are all heads), its rows past them, a merged cell (`lcel`,
 *   `ucel`, `xcel`) shown once (it is empty), its caption above it. A table
 *   that runs on over pages (the same `<thread>`, as wide) is one table on
 *   its first page; each later page has a note that points to it.
 * - A picture: its caption, its description and its kind; its `<src>` only
 *   when it is a web address. Never drawn.
 * - The form fields of a `<field_region>`: label, value, kind, section.
 * - Our `<custom>` data (DoclangCustom): the tags and the title block.
 *
 * Bounds: the columns of a table (DOCLANG_VIEW_COLUMNS_MAX, the cut
 * counted). The bytes are cut by the caller (doclangViewOfBytes).
 */
import {
  doclangCustomOf,
  doclangPages,
  doclangReadNodes,
  doclangText,
  type DoclangItem,
  type DoclangNode,
} from './doclang';
import { dclgHead, dclgUtf8 } from './pipelines/pkg/doclang/dclg';

/** The most bytes the viewer reads (about 1,500 pages of our writer's). A
 *  larger file is read to the last page break before it; the pages left
 *  are counted, and the file is there to download. */
export const DOCLANG_VIEW_MAX_BYTES = 8 * 1024 * 1024;
/** The most columns of a table the viewer shows; the rest are counted. */
export const DOCLANG_VIEW_COLUMNS_MAX = 256;

export type DoclangViewField = {
  section: string | null;
  label: string;
  value: string;
  kind: string | null;
};

export type DoclangViewBlock =
  | { el: 'heading'; level: number; text: string; furniture?: true }
  | { el: 'text'; kind: string; text: string; furniture?: true }
  | { el: 'item'; level: number; text: string; furniture?: true }
  | {
      el: 'table';
      /** Unique in the file: `p<page>t<n>`. */
      id: string;
      caption: string;
      columns: string[];
      rows: string[][];
      /** The pages it is on: more than one for a table that runs on. */
      pages: number[];
      /** Columns past DOCLANG_VIEW_COLUMNS_MAX, not shown. */
      cut?: number;
      furniture?: true;
    }
  /** A part of a table that runs on: shown whole on page `from`. */
  | { el: 'table-on'; id: string; caption: string; from: number }
  | { el: 'picture'; kind: string | null; caption: string; text: string; src: string | null }
  | { el: 'fields'; fields: DoclangViewField[] }
  | { el: 'tags'; tags: { value: string; type: string | null; region: string | null }[] }
  | { el: 'title'; fields: { name: string; value: string | null }[] };

export type DoclangViewPage = { page: number; blocks: DoclangViewBlock[] };

export type DoclangView = {
  /** The root's `version`, or null. */
  version: string | null;
  pages: DoclangViewPage[];
  /** Pages past DOCLANG_VIEW_MAX_BYTES, not read (0: none). */
  pagesLeft: number;
};

/** The answer of GET /api/files/files/:id/doclang: the PDF's `.dclg` (its
 *  id, to download it on the file's own byte route) and, with `?read=1`,
 *  its pages as the viewer draws them. */
export type DoclangAnswer =
  | { kind: 'none' }
  | {
      kind: 'doclang';
      file: { id: string; filename: string; sizeBytes: number };
      /** Made from the PDF's bytes now. */
      current: boolean;
      view?: DoclangView;
    };

/** The OTSL tokens of a column head (and the merges inside one): the
 *  Reader's rule (dclg.ts). */
const HEAD_TOKENS: ReadonlySet<string> = new Set(['ched', 'corn', 'ecel', 'lcel', 'ucel', 'xcel']);
/** The tokens of a merged cell: its text is the cell it merges with. */
const MERGED: ReadonlySet<string> = new Set(['lcel', 'ucel', 'xcel']);
const TABLE_KINDS: ReadonlySet<string> = new Set(['table', 'tabular']);

const furn = (i: DoclangItem) => (i.layer === 'furniture' ? { furniture: true as const } : {});
const isNode = (c: DoclangNode | string): c is DoclangNode => typeof c !== 'string';

/** A web address, or null: a link the viewer may show. */
function webSrc(uri: string | undefined): string | null {
  const u = uri?.trim() ?? '';
  return /^https?:\/\/[^\s]+$/i.test(u) ? u : null;
}

/** One table's columns and rows from its cell items. */
function gridOf(cells: readonly DoclangItem[]): {
  columns: string[];
  rows: string[][];
  cut: number;
} {
  let width = 0;
  const byRow = new Map<number, { texts: string[]; tokens: string[] }>();
  for (const c of cells) {
    if (!c.row || !c.col) continue;
    width = Math.max(width, c.col);
    if (c.col > DOCLANG_VIEW_COLUMNS_MAX) continue;
    let r = byRow.get(c.row);
    if (!r) byRow.set(c.row, (r = { texts: [], tokens: [] }));
    const token = c.class ?? '';
    r.tokens[c.col - 1] = token;
    // A merged cell is shown once: in the cell it merges with.
    r.texts[c.col - 1] = MERGED.has(token) ? '' : c.text;
  }
  const shown = Math.min(width, DOCLANG_VIEW_COLUMNS_MAX);
  const order = [...byRow.keys()].sort((a, b) => a - b);
  const rows = order.map((n) =>
    Array.from({ length: shown }, (_, k) => byRow.get(n)!.texts[k] ?? ''),
  );
  const tokens = order.map((n) => byRow.get(n)!.tokens);
  let heads = 0;
  while (
    heads < rows.length &&
    tokens[heads]!.every((k) => k === undefined || k === '' || HEAD_TOKENS.has(k)) &&
    tokens[heads]!.some((k) => k === 'ched' || k === 'corn')
  )
    heads += 1;
  const columns = Array.from(
    { length: shown },
    (_, k) =>
      [
        ...new Set(
          rows
            .slice(0, heads)
            .map((r) => r[k]!)
            .filter((t) => t !== ''),
        ),
      ].join(' / ') || `Column ${k + 1}`,
  );
  return {
    columns,
    rows: rows.slice(heads).filter((r) => r.some((t) => t !== '')),
    cut: width - shown,
  };
}

/** The `<src uri>` of each picture of these nodes, in document order (the
 *  order of the parser's picture items). */
function pictureSrcs(nodes: readonly (DoclangNode | string)[], out: (string | null)[] = []) {
  for (const n of nodes) {
    if (!isNode(n) || n.tag === 'head') continue;
    if (n.tag === 'picture') {
      const src = n.children.find((c): c is DoclangNode => isNode(c) && c.tag === 'src');
      out.push(webSrc(src?.attrs.uri));
    }
    pictureSrcs(n.children, out);
  }
  return out;
}

/** Our `<custom>` entries in these nodes, `<head>` left out. */
function customsOf(nodes: readonly (DoclangNode | string)[], out: DoclangViewBlock[] = []) {
  for (const n of nodes) {
    if (!isNode(n) || n.tag === 'head') continue;
    if (n.tag === 'custom') {
      const entries = doclangCustomOf(n);
      const tags = entries.flatMap((e) =>
        e.el === 'tag' ? [{ value: e.value, type: e.type ?? null, region: e.region ?? null }] : [],
      );
      const title = entries.flatMap((e) =>
        e.el === 'title' ? [{ name: e.name, value: e.value ?? null }] : [],
      );
      if (tags.length > 0) out.push({ el: 'tags', tags });
      if (title.length > 0) out.push({ el: 'title', fields: title });
      continue;
    }
    customsOf(n.children, out);
  }
  return out;
}

/** The fields of a `<field_region>` (the Reader's walk, dclg.ts). */
function fieldsOf(region: DoclangNode): DoclangViewField[] {
  const out: DoclangViewField[] = [];
  let section: string | null = null;
  const visit = (n: DoclangNode) => {
    if (n.tag === 'field_heading') {
      section = doclangText(n) || null;
      return;
    }
    if (n.tag !== 'field_item') {
      for (const c of n.children) if (isNode(c)) visit(c);
      return;
    }
    const kids = n.children.filter(isNode);
    const of = (tag: string) =>
      kids
        .filter((c) => c.tag === tag)
        .map(doclangText)
        .filter((s) => s !== '')
        .join(' ');
    const box = kids.find((c) => c.tag === 'checkbox');
    const form = kids
      .filter((c) => c.tag === 'custom')
      .flatMap(doclangCustomOf)
      .find((e) => e.el === 'form');
    out.push({
      section,
      label: of('key'),
      value: of('value') || (box?.attrs.class ?? ''),
      kind: form?.el === 'form' ? (form.kind ?? null) : null,
    });
  };
  for (const c of region.children) if (isNode(c)) visit(c);
  return out;
}

/** The blocks of a run of elements that holds no field region and no
 *  custom data at its top: the parser's items, read in order. */
function blocksOfItems(
  items: readonly DoclangItem[],
  srcs: (string | null)[],
  page: number,
  tables: { next: number },
  threads: Map<number, Extract<DoclangViewBlock, { el: 'table' }>>,
): DoclangViewBlock[] {
  const out: DoclangViewBlock[] = [];
  let picture: Extract<DoclangViewBlock, { el: 'picture' }> | null = null;
  const byTable = new Map<number, DoclangItem[]>();
  for (const i of items) {
    if (i.table === null) continue;
    const own = byTable.get(i.table);
    if (own) own.push(i);
    else byTable.set(i.table, [i]);
  }
  for (const i of items) {
    // A picture's captions follow it: they are its own.
    if (picture && i.kind === 'caption' && i.table === null) {
      picture.caption = [picture.caption, i.text].filter(Boolean).join(' ');
      continue;
    }
    picture = null;
    if (TABLE_KINDS.has(i.kind) && i.table !== null) {
      const own = byTable.get(i.table) ?? [];
      const caption = own
        .filter((c) => c.kind === 'caption')
        .map((c) => c.text)
        .join(' ');
      const { columns, rows, cut } = gridOf(own.filter((c) => c.kind === 'cell'));
      const first = i.thread === undefined ? undefined : threads.get(i.thread);
      if (first && first.columns.length === columns.length) {
        first.rows.push(...rows);
        if (!first.pages.includes(page)) first.pages.push(page);
        out.push({ el: 'table-on', id: first.id, caption: first.caption, from: first.pages[0]! });
      } else if (rows.length > 0 || columns.some((c, k) => c !== `Column ${k + 1}`)) {
        tables.next += 1;
        const block: Extract<DoclangViewBlock, { el: 'table' }> = {
          el: 'table',
          id: `p${page}t${tables.next}`,
          caption,
          columns,
          rows,
          pages: [page],
          ...(cut > 0 ? { cut } : {}),
          ...furn(i),
        };
        out.push(block);
        if (i.thread !== undefined) threads.set(i.thread, block);
      }
      // The table's other head elements (not its caption) read after it.
      for (const h of own) {
        if (h.kind === 'cell' || h.kind === 'caption' || TABLE_KINDS.has(h.kind)) continue;
        if (h.text) out.push({ el: 'text', kind: h.kind, text: h.text, ...furn(h) });
      }
      continue;
    }
    if (i.table !== null) continue;
    if (i.kind === 'picture') {
      picture = {
        el: 'picture',
        kind: i.class,
        caption: '',
        text: i.text,
        src: srcs.shift() ?? null,
      };
      out.push(picture);
      continue;
    }
    if (i.kind === 'heading') {
      if (i.text) out.push({ el: 'heading', level: i.level ?? 1, text: i.text, ...furn(i) });
      continue;
    }
    if (i.kind === 'list_item') {
      if (i.text) out.push({ el: 'item', level: i.level ?? 1, text: i.text, ...furn(i) });
      continue;
    }
    const text = i.text || (i.kind === 'checkbox' ? (i.class ?? '') : '');
    if (text) out.push({ el: 'text', kind: i.kind, text, ...furn(i) });
  }
  return out;
}

/** A whole DocLang file (its text, already cut) as the viewer's pages. */
export function doclangView(src: string, pagesLeft = 0): DoclangView {
  const file = doclangPages(src);
  const threads = new Map<number, Extract<DoclangViewBlock, { el: 'table' }>>();
  const pages = file.pages.map(({ page, nodes }) => {
    const blocks: DoclangViewBlock[] = [];
    const tables = { next: 0 };
    // The elements before a field region or our custom data are read
    // together, so a list or a picture keeps its items.
    let run: (DoclangNode | string)[] = [];
    const flush = () => {
      if (run.length === 0) return;
      const items = doclangReadNodes(run).items;
      blocks.push(...blocksOfItems(items, pictureSrcs(run), page, tables, threads));
      blocks.push(...customsOf(run));
      run = [];
    };
    for (const n of nodes) {
      if (isNode(n) && n.tag === 'field_region') {
        flush();
        const fields = fieldsOf(n);
        if (fields.length > 0) blocks.push({ el: 'fields', fields });
        blocks.push(...customsOf(n.children));
      } else run.push(n);
    }
    flush();
    return { page, blocks };
  });
  return { version: file.version, pages, pagesLeft };
}

/** A `.dclg`'s bytes as the viewer's pages: UTF-16 and a byte-order mark
 *  read as the Reader reads them, cut at the last page break before
 *  DOCLANG_VIEW_MAX_BYTES. */
export function doclangViewOfBytes(bytes: Buffer, max = DOCLANG_VIEW_MAX_BYTES): DoclangView {
  const { src, pagesLeft } = dclgHead(dclgUtf8(bytes), max);
  return doclangView(src, pagesLeft);
}
