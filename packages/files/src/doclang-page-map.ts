/**
 * The page map of a `.dclg` our writer made from a PDF (docs/pipelines.md,
 * "The DocLang writer"): its text and its passages, with no model. The
 * `.dclg` is a copy of the PDF's own read in the DocLang standard: the PDF
 * keeps its full text, its passages and its database, so the `.dclg` is no
 * second full ingest. Its text is one short entry a page, to find a page by:
 *
 *  - Headings: the page's headings;
 *  - Tables: each table on the page, its title and its column names;
 *  - Fields: the form field labels;
 *  - Tags: the drawing tags;
 *  - Title block: each field and its value;
 *  - Numbers: the words with a digit that name a thing (P-101, 2026-12-09,
 *    D-100), from the page's text and its cells, the first of them.
 *
 * A phrase only in the body text of a page is not in the map. It is in the
 * PDF's own text and passages, and the PDF's rows hold it (file_sql on the
 * PDF: the tabs Pages and Page text). The head of the map says so.
 *
 * Pure: the same bytes give the same map. Read with the Reader `doclang`'s
 * engine (./pipelines/pkg/doclang/dclg.ts), so the map and a person's read
 * of the file agree.
 */
import type { ParsedSheet } from './sheet-to-grid';
import { DCLG_TABS, readDclg } from './pipelines/pkg/doclang/dclg';

/** The most numbers a page's entry names. */
export const PAGE_MAP_NUMBERS_MAX = 40;
/** The longest entry line, in characters: a line past it is cut, with `...`. */
export const PAGE_MAP_LINE_MAX_CHARS = 600;

type Rec = Readonly<Record<string, unknown>>;
const recordsOf = (t: ParsedSheet | undefined): Rec[] =>
  (t?.rows ?? []).map((r) => Object.fromEntries(t!.columns.map((c, i) => [c.name, r[i] ?? null])));
const str = (v: unknown): string =>
  v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim();
const pageOf = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 ? n : null;
};
/** A word with a digit that names a thing: a letter or a mark with the
 *  digit (`P-101`, `4in`, `12.5`, `2026-12-09`), 3 to 40 characters. A bare
 *  count (`4`, `12`) is no name. */
const NUMBER_WORD = /[A-Za-z0-9][A-Za-z0-9./#-]*[A-Za-z0-9]/g;
const isNumberWord = (w: string) =>
  w.length >= 3 && w.length <= 40 && /\d/.test(w) && /[A-Za-z./#-]/.test(w);

/** One line of an entry: `Name: a; b; c`, the same item once, cut long. */
function line(name: string, items: readonly string[]): string | null {
  const seen = [...new Set(items.map(str).filter((s) => s !== ''))];
  if (seen.length === 0) return null;
  const out = `${name}: ${seen.join('; ')}`;
  return out.length > PAGE_MAP_LINE_MAX_CHARS
    ? `${out.slice(0, PAGE_MAP_LINE_MAX_CHARS - 3)}...`
    : out;
}

/** The pages a `Pages` cell names: `3`, or `2-5`. */
function pagesIn(v: unknown): number[] {
  const m = /^(\d+)(?:-(\d+))?$/.exec(str(v));
  if (!m) return [];
  const a = Number(m[1]);
  const b = m[2] ? Number(m[2]) : a;
  const out: number[] = [];
  for (let n = a; n <= b && out.length < 10_000; n += 1) out.push(n);
  return out;
}

/**
 * The page map of the `.dclg` at `bytes`, the copy of the PDF `pdfId`.
 * Never throws: a file the engine reads no page of gives the head alone.
 */
export function doclangPageMapOf(bytes: Buffer, pdfId: string): string {
  const read = readDclg(bytes);
  const tab = (name: string) => read.tabs.find((t) => t.name === name);
  const byPage = new Map<number, Map<string, string[]>>();
  const add = (page: number | null, name: string, ...items: string[]) => {
    if (page === null) return;
    let p = byPage.get(page);
    if (!p) byPage.set(page, (p = new Map()));
    p.set(name, [...(p.get(name) ?? []), ...items]);
  };
  for (const r of recordsOf(tab(DCLG_TABS.items))) {
    if (r.Kind === 'heading' || r.Kind === 'title') add(pageOf(r.Page), 'Headings', str(r.Text));
  }
  for (const r of recordsOf(tab(DCLG_TABS.tables))) {
    const t = tab(str(r.Tab));
    const cols = (t?.columns ?? [])
      .map((c) => c.name)
      .filter((c) => c !== 'Page' && !/^Column \d+$/.test(c));
    const title = str(r.Title) || str(r.Tab);
    const entry = cols.length > 0 ? `${title} (${cols.join(', ')})` : title;
    for (const n of pagesIn(r.Pages)) add(n, 'Tables', entry);
  }
  for (const r of recordsOf(tab(DCLG_TABS.form))) add(pageOf(r.Page), 'Fields', str(r.Label));
  for (const r of recordsOf(tab(DCLG_TABS.tags))) add(pageOf(r.Page), 'Tags', str(r.Tag));
  for (const r of recordsOf(tab(DCLG_TABS.title))) {
    const v = str(r.Value);
    add(pageOf(r.Page), 'Title block', v ? `${str(r.Field)} ${v}` : str(r.Field));
  }
  for (const r of recordsOf(tab(DCLG_TABS.pages))) {
    const words = (str(r.Text).match(NUMBER_WORD) ?? []).filter(isNumberWord);
    add(pageOf(r.Page), 'Numbers', ...[...new Set(words)].slice(0, PAGE_MAP_NUMBERS_MAX));
  }
  const order = ['Headings', 'Tables', 'Fields', 'Tags', 'Title block', 'Numbers'];
  const entries = [...byPage.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([n, p]) => {
      const lines = order.map((name) => line(name, p.get(name) ?? [])).filter(Boolean);
      return lines.length > 0 ? `## Page ${n}\n${lines.join('\n')}` : null;
    })
    .filter((e): e is string => e !== null);
  const head =
    `The DocLang file of the PDF with file id ${pdfId}, written from that PDF's own read: ` +
    'one short entry a page (headings, tables, form fields, tags, numbers). ' +
    `The full text of each page is in the PDF; query its rows with file_sql on file id ${pdfId} ` +
    '(the tabs Pages and Page text hold the text of each page). ' +
    'file_read reads this DocLang file whole.';
  return [head, ...entries].join('\n\n');
}
