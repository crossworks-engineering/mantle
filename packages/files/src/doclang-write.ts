/**
 * The one writer of a DocLang file (`.dclg`; docs/pipelines.md, "The DocLang
 * writer"): the pages of a mixed PDF, as our own read of it gives them (the
 * book reader's typed text and tables, the Scan reader's text, the form
 * fields, the drawing tags and title block), joined into one document. No
 * model: the same data writes the same bytes. Pure: no I/O. The core builds
 * the pages from the PDF's file database (@mantle/content doclang-file.ts);
 * the Reader `doclang` reads the output back (./pipelines/pkg/doclang/dclg.ts).
 *
 * The file: `<doclang version="0.11">` in the DocLang namespace, a `<head>`
 * with the 512 grid and our stamp (DOCLANG_MANTLE_NS: the format of this
 * writer, the pages read and not read), then each page, a `<page_break/>`
 * between two pages. A page with nothing (blank, not read) is an empty part.
 *
 * A page is its blocks in reading order, then its form rows, then its tags:
 *  - a `<text>` a line, a `<heading level="N">`;
 *  - a `<table>` in OTSL cell tokens: its head rows `<ched/>`, then its rows,
 *    `<fcel/>` with text and `<ecel/>` with none, every row as wide as the
 *    widest (the spec's rectangular rule). A table that runs on over pages
 *    is one part a page, each with `<thread thread_id="N"/>` in its head
 *    (the spec's "Page break with continuation"): the same N is the same
 *    table. Its title is a `<caption>` in its head, after the thread (the
 *    spec's element head order);
 *  - the form rows: one `<field_region>` (a `<field_heading>` where the
 *    section changes, our `form` entry in the head of each `<field_item>`,
 *    as the XSD wants it);
 *  - the tags and title block: one `<group>` that holds only our `<custom>`.
 * An element has no box (`<location>`): the spec allows none, and our read
 * keeps no box of a line.
 *
 * Every text is escaped (xmlText), so the file is always well-formed XML.
 */
import {
  DOCLANG_MANTLE_NS,
  DOCLANG_NS,
  doclangCustomXml,
  xmlText,
  type DoclangCustom,
} from './doclang';

/** The DocLang version our writer names: the spec it is checked against
 *  (`doclang validate`, the XSD 0.11; doclang-write.test.ts). */
export const DOCLANG_WRITE_VERSION = '0.11';

/** One form field of a page (the tab Form fields of pdf-form-read). */
export type DoclangWriteField = {
  section: string | null;
  label: string | null;
  value: string | null;
  kind: string | null;
  sure: string | null;
};

/** One block of a page, in reading order. */
export type DoclangWriteBlock =
  | { el: 'text'; text: string }
  | { el: 'heading'; text: string; level: number }
  | {
      el: 'table';
      /** The rows, the head rows first. */
      rows: readonly (readonly string[])[];
      /** How many of the first rows are column heads. */
      heads: number;
      /** The same number on each part of a table that runs on over pages. */
      thread?: number;
      /** Its title (printed above it): the `<caption>` in its head. */
      caption?: string;
    };

/** One page as the writer takes it. */
export type DoclangWritePage = {
  page: number;
  blocks?: readonly DoclangWriteBlock[];
  fields?: readonly DoclangWriteField[];
  /** Our tags and title block of the page (pdf-sheet-read). */
  custom?: readonly DoclangCustom[];
};

/** What the head stamp says. */
export type DoclangWriteStamp = {
  /** The format of the pages the core builds (DOCLANG_OWN_FORMAT): raised
   *  when the same data would write other markup. */
  format: number;
  pagesRead: number;
  pagesUnread: readonly number[];
};

const attr = (k: string, v: string) => ` ${k}="${xmlText(v).replace(/"/g, '&quot;')}"`;
const list = (k: string, v: readonly (string | number)[]) =>
  v.length > 0 ? attr(k, v.join(',')) : '';
/** Text on one line: a cell or a line holds no line break. */
const line = (s: string) => xmlText(s.replace(/\s+/g, ' ').trim());

/** One table in OTSL cell tokens (see the file's head). */
function tableXml(t: Extract<DoclangWriteBlock, { el: 'table' }>): string {
  const width = Math.max(0, ...t.rows.map((r) => r.length));
  if (width === 0) return '';
  let out = '<table>';
  if (t.thread !== undefined) out += `<thread thread_id="${t.thread}"/>`;
  const caption = line(t.caption ?? '');
  if (caption !== '') out += `<caption>${caption}</caption>`;
  t.rows.forEach((r, i) => {
    for (let k = 0; k < width; k += 1) {
      const text = line(r[k] ?? '');
      out += i < t.heads ? `<ched/>${text}` : text === '' ? '<ecel/>' : `<fcel/>${text}`;
    }
    out += '<nl/>';
  });
  return `${out}</table>`;
}

function blockXml(b: DoclangWriteBlock): string {
  if (b.el === 'table') return tableXml(b);
  const text = line(b.text);
  if (text === '') return '';
  return b.el === 'heading'
    ? `<heading level="${Math.max(1, Math.trunc(b.level))}">${text}</heading>`
    : `<text>${text}</text>`;
}

/** The form rows of a page as one `<field_region>`. */
function fieldsXml(fields: readonly DoclangWriteField[]): string {
  let out = '';
  let section: string | null = null;
  for (const f of fields) {
    if (f.section && f.section !== section)
      out += `<field_heading>${xmlText(f.section)}</field_heading>`;
    section = f.section;
    const form =
      f.kind || f.sure
        ? doclangCustomXml([
            {
              el: 'form',
              ...(f.kind ? { kind: f.kind } : {}),
              ...(f.sure ? { sure: f.sure } : {}),
            },
          ])
        : '';
    out +=
      `<field_item>${form}` +
      (f.label ? `<key>${xmlText(f.label)}</key>` : '') +
      (f.value ? `<value>${xmlText(f.value)}</value>` : '') +
      `</field_item>`;
  }
  return out ? `<field_region>${out}</field_region>` : '';
}

/** The whole file. `pageCount`: the PDF's pages (a page past the last one
 *  given is an empty part). Never throws. */
export function doclangFileXml(
  pageCount: number,
  pages: readonly DoclangWritePage[],
  stamp: DoclangWriteStamp,
): string {
  const byPage = new Map(pages.map((p) => [p.page, p]));
  const last = Math.max(pageCount, 0, ...pages.map((p) => p.page));
  const parts: string[] = [];
  for (let n = 1; n <= last; n += 1) {
    const p = byPage.get(n);
    parts.push(
      p
        ? (p.blocks ?? []).map(blockXml).join('') +
            fieldsXml(p.fields ?? []) +
            (p.custom?.length ? `<group>${doclangCustomXml(p.custom)}</group>` : '')
        : '',
    );
  }
  const head =
    '<head><default_resolution width="512" height="512"/>' +
    `<mantle:stamp xmlns:mantle="${DOCLANG_MANTLE_NS}"` +
    attr('format', String(stamp.format)) +
    attr('pages_read', String(stamp.pagesRead)) +
    list('pages_unread', stamp.pagesUnread) +
    '/></head>';
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    `<doclang version="${DOCLANG_WRITE_VERSION}" xmlns="${DOCLANG_NS}">${head}` +
    parts.join('<page_break/>') +
    '</doclang>\n'
  );
}
