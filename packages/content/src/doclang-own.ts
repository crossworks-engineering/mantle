/**
 * The pages of a mixed PDF's `.dclg`, from our own read of it (docs/pipelines.md,
 * "The DocLang writer"): the tabs of its file database, with no model. Pure:
 * the same tabs give the same pages, so the same bytes.
 *
 * Each page, in reading order:
 *  - a typed page (the tab `Pages`, the book reader's text layer): a
 *    `<text>` a line. Its tables (the tab `Tables` and one tab a table) are
 *    OTSL tables: a table stands where its first row is in the text, and the
 *    lines that are its rows are left out (one place for each word). The line
 *    that is its title (the nearest heading the book reader named it by) is
 *    its `<caption>`, not a line. A table found in no line goes at the end of
 *    its page;
 *  - a scanned page (the tab `Page text`, the Scan reader's text): a `<text>`
 *    a line; a run of two or more lines of cells split by ` | `, the same
 *    count a line, is a table (the Scan reader writes a table row so);
 *  - the form fields (`Form fields`), the tags (`Sheet list`) and the title
 *    block (`Title block`), as the writer takes them.
 * A table that runs on over pages is one part a page with one thread
 * number, so the Reader `doclang` gives it one tab again.
 */
import { PAGE_COLUMN, PAGES_TAB } from '@mantle/files';
import type { DoclangCustom } from '@mantle/files/doclang';
import {
  doclangFileXml,
  type DoclangWriteBlock,
  type DoclangWriteField,
  type DoclangWritePage,
} from '@mantle/files/doclang-write';
import type { ParsedSheet } from '@mantle/files/sheet-to-grid';
import type { PdfGroups } from './book-pages';
import {
  AGENT_CLASS_COLUMN,
  AGENT_HASH_COLUMN,
  AGENT_KEY_COLUMN,
  AGENT_MODEL_COLUMN,
  AGENT_PAGE_COLUMN,
  AGENT_TEXT_COLUMN,
} from './pipeline-agent';

/** The format of the pages this file builds, in the head stamp: raise it
 *  when the same tabs would give other markup. */
export const DOCLANG_OWN_FORMAT = 1;

/** The tabs the pages are read from, by the pipeline that writes each. */
export const DOCLANG_TABS = {
  pages: PAGES_TAB,
  tables: 'Tables',
  pageText: 'Page text',
  form: 'Form fields',
  sheetList: 'Sheet list',
  titleBlock: 'Title block',
} as const;

type Rec = Readonly<Record<string, unknown>>;
const recordsOf = (t: ParsedSheet | null): Rec[] =>
  (t?.rows ?? []).map((r) => Object.fromEntries(t!.columns.map((c, i) => [c.name, r[i] ?? null])));
const str = (v: unknown): string | null =>
  v === null || v === undefined || String(v).trim() === '' ? null : String(v);
/** The page of an ask key (`page-3`, `page-3-half-1`, `page-1-title-block`). */
const pageOfKey = (key: unknown): number | null => {
  const m = /^page-(\d+)/.exec(String(key ?? ''));
  return m ? Number(m[1]) : null;
};
const pageOf = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 ? n : null;
};
/** A line as the match reads it: one space a run, no case. */
const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
/** A heading as the book reader cleans it (pdf_pages.py clean_heading). */
export const cleanHeading = (s: string) =>
  s
    .replace(/[^A-Za-z0-9 .,&()/_+#-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[ .,-]+|[ .,-]+$/g, '');
const linesOf = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '');

/** The book reader's name of a column with no head. */
const NO_HEAD = /^Column \d+$/;
/** A Scan reader table row: its cells split by ` | `. */
const CELL_SPLIT = ' | ';

type TablePart = { rows: string[][]; heads: number; thread?: number; title: string | null };

/** The parts of the book reader's tables, by page (the tab `Tables` and
 *  one tab a table; its rows carry their page). */
function tablePartsOf(tabOf: (name: string) => ParsedSheet | null): Map<number, TablePart[]> {
  const out = new Map<number, TablePart[]>();
  recordsOf(tabOf(DOCLANG_TABS.tables)).forEach((t, i) => {
    const name = str(t.Tab);
    const sheet = name ? tabOf(name) : null;
    if (!sheet) return;
    const cols = sheet.columns.map((c) => c.name).filter((c) => c !== PAGE_COLUMN);
    const head = cols.every((c) => NO_HEAD.test(c)) ? [] : [cols];
    const byPage = new Map<number, string[][]>();
    for (const r of recordsOf(sheet)) {
      const p = pageOf(r[PAGE_COLUMN]);
      if (p === null) continue;
      const row = cols.map((c) => (r[c] === null || r[c] === undefined ? '' : String(r[c])));
      byPage.set(p, [...(byPage.get(p) ?? []), row]);
    }
    const title = str(t.Title);
    for (const [p, rows] of byPage) {
      out.set(p, [
        ...(out.get(p) ?? []),
        {
          rows: [...head, ...rows],
          heads: head.length,
          // One number a table, the same on each page it runs over.
          ...(byPage.size > 1 ? { thread: i + 1 } : {}),
          title,
        },
      ]);
    }
  });
  return out;
}

/** A typed page: its lines, with its tables where their rows are. */
function typedBlocks(text: string, tables: readonly TablePart[]): DoclangWriteBlock[] {
  const lines = linesOf(text);
  const keys = lines.map(norm);
  const used = new Set<number>();
  const at = new Map<number, DoclangWriteBlock[]>();
  const tail: DoclangWriteBlock[] = [];
  for (const t of tables) {
    let first = -1;
    for (const r of t.rows) {
      const want = norm(r.filter((c) => c.trim() !== '').join(' '));
      if (want === '') continue;
      const i = keys.findIndex((k, n) => !used.has(n) && k === want);
      if (i < 0) continue;
      used.add(i);
      if (first < 0 || i < first) first = i;
    }
    // Its title: the nearest line above it that cleans to the same heading.
    // It is the table's caption (the spec: a title above is a caption), and
    // no line of the text.
    let caption: string | undefined;
    const title = t.title ? cleanHeading(t.title) : '';
    if (title !== '') {
      for (let i = (first < 0 ? lines.length : first) - 1; i >= 0; i -= 1) {
        if (!used.has(i) && cleanHeading(lines[i]!) === title) {
          used.add(i);
          caption = lines[i]!;
          break;
        }
      }
    }
    const block: DoclangWriteBlock = {
      el: 'table',
      rows: t.rows,
      heads: t.heads,
      ...(t.thread !== undefined ? { thread: t.thread } : {}),
      ...(caption !== undefined ? { caption } : {}),
    };
    if (first < 0) tail.push(block);
    else at.set(first, [...(at.get(first) ?? []), block]);
  }
  const out: DoclangWriteBlock[] = [];
  lines.forEach((l, i) => {
    out.push(...(at.get(i) ?? []));
    if (!used.has(i)) out.push({ el: 'text', text: l });
  });
  return [...out, ...tail];
}

/** A scanned page: the Scan reader's lines; a run of table rows is a table. */
function scanBlocks(text: string): DoclangWriteBlock[] {
  const lines = linesOf(text);
  const cells = lines.map((l) => (l.includes(CELL_SPLIT) ? l.split(CELL_SPLIT) : null));
  const out: DoclangWriteBlock[] = [];
  for (let i = 0; i < lines.length;) {
    const width = cells[i]?.length ?? 0;
    let end = i;
    while (width >= 2 && end < lines.length && cells[end]?.length === width) end += 1;
    if (end - i >= 2) {
      out.push({
        el: 'table',
        rows: cells.slice(i, end).map((r) => r!.map((c) => c.trim())),
        heads: 0,
      });
      i = end;
    } else {
      out.push({ el: 'text', text: lines[i]! });
      i += 1;
    }
  }
  return out;
}

/**
 * The pages of the `.dclg` and its XML, from the tabs of the PDF's file
 * database (`tabOf`, the core's read of a tab) and its page groups. Pure.
 */
export function doclangOwnPagesOf(
  tabOf: (name: string) => ParsedSheet | null,
  groups: Pick<PdfGroups, 'pages' | 'last'>,
): { pages: DoclangWritePage[]; xml: string } {
  const byPage = new Map<number, DoclangWritePage>();
  const at = (n: number) => {
    let p = byPage.get(n);
    if (!p) byPage.set(n, (p = { page: n }));
    return p;
  };
  const scanText = new Map<number, string>();
  for (const r of recordsOf(tabOf(DOCLANG_TABS.pageText))) {
    const n = pageOfKey(r[AGENT_KEY_COLUMN]);
    const text = str(r[AGENT_TEXT_COLUMN]);
    if (n !== null && text !== null) scanText.set(n, text);
  }
  const tables = tablePartsOf(tabOf);
  for (const r of recordsOf(tabOf(DOCLANG_TABS.pages))) {
    const n = pageOf(r[PAGE_COLUMN]);
    if (n === null) continue;
    const typed = str(r.Text);
    const scan = scanText.get(n);
    const blocks = typed
      ? typedBlocks(typed, tables.get(n) ?? [])
      : scan
        ? scanBlocks(scan)
        : // No text of the page: its tables still stand.
          typedBlocks('', tables.get(n) ?? []);
    if (blocks.length > 0) at(n).blocks = blocks;
  }
  for (const r of recordsOf(tabOf(DOCLANG_TABS.form))) {
    const n = pageOf(r[AGENT_PAGE_COLUMN]);
    if (n === null) continue;
    const field: DoclangWriteField = {
      section: str(r.Section),
      label: str(r.Label),
      value: str(r.Value),
      kind: str(r.Kind),
      sure: str(r.Sure),
    };
    const p = at(n);
    p.fields = [...(p.fields ?? []), field];
  }
  const custom = (n: number, e: DoclangCustom) => {
    const p = at(n);
    p.custom = [...(p.custom ?? []), e];
  };
  for (const r of recordsOf(tabOf(DOCLANG_TABS.sheetList))) {
    const n = pageOf(r[AGENT_PAGE_COLUMN] ?? pageOfKey(r[AGENT_KEY_COLUMN]));
    const value = str(r[AGENT_TEXT_COLUMN]);
    if (n === null || !value) continue;
    const region = /-(half-\d+)$/.exec(String(r[AGENT_KEY_COLUMN] ?? ''))?.[1];
    const type = str(r[AGENT_CLASS_COLUMN]);
    custom(n, { el: 'tag', value, ...(type ? { type } : {}), ...(region ? { region } : {}) });
  }
  const fixed = new Set([AGENT_KEY_COLUMN, AGENT_MODEL_COLUMN, AGENT_HASH_COLUMN]);
  const title = tabOf(DOCLANG_TABS.titleBlock);
  for (const r of recordsOf(title)) {
    const n = pageOfKey(r[AGENT_KEY_COLUMN]);
    if (n === null) continue;
    for (const c of title!.columns) {
      const value = str(r[c.name]);
      if (fixed.has(c.name) || value === null) continue;
      custom(n, { el: 'title', name: c.name, value });
    }
  }
  const pages = [...byPage.values()].sort((a, b) => a.page - b.page);
  const read = new Set(pages.map((p) => p.page));
  const xml = doclangFileXml(groups.last, pages, {
    format: DOCLANG_OWN_FORMAT,
    pagesRead: groups.pages.filter((n) => read.has(n)).length,
    pagesUnread: groups.pages.filter((n) => !read.has(n)),
  });
  return { pages, xml };
}
