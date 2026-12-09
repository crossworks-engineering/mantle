/**
 * The one writer of a DocLang file (`.dclg`; docs/pipelines.md, "The DocLang
 * writer"): the DocLang Agent's answers of a mixed PDF, one a page, joined
 * into one document, with the form fields and the drawing tags of its pages
 * merged in. Pure: no I/O. The core calls it after the paid calls (the
 * money rule); the Reader `doclang` reads its output back
 * (./pipelines/pkg/doclang/dclg.ts).
 *
 * Each answer is written from the parser's tree (doclangPages of the answer,
 * read as an answer: a comment or `<?` in it is text), never copied as
 * written: so the file is always well-formed XML (a cut tag closed, a stray
 * `<` escaped) and reads back as the same items. The answer's own
 * `<doclang>` wrapper, any `<head>` and any `<page_break/>` in it are left
 * out, so the pages of the file are the pages of the PDF. The raw answers
 * stay in the tab DocLang and in the answer cache.
 *
 * The file: `<doclang version="0.9">` in the DocLang namespace, a `<head>`
 * with the 512 grid and our stamp (DOCLANG_MANTLE_NS: the model, the ask
 * format, the pages read, cut and not read, the reads left out), then each
 * page, a `<page_break/>` between two pages. A page with no answer (blank,
 * not read) is an empty part. The form rows of a page are one
 * `<field_region>` at its end (a `<field_heading>` where the section
 * changes, our `form` entry in the head of each `<field_item>`, as the XSD
 * wants it); its tags and title block one `<group>` that holds only our
 * `<custom>`.
 */
import {
  DOCLANG_MANTLE_NS,
  DOCLANG_NS,
  doclangCustomXml,
  doclangPages,
  doclangXml,
  xmlText,
  type DoclangCustom,
  type DoclangNode,
} from './doclang';

/** The DocLang version our writer names: what the model writes (0.9). */
export const DOCLANG_WRITE_VERSION = '0.9';

/** One form field of a page (the tab Form fields of pdf-form-read). */
export type DoclangWriteField = {
  section: string | null;
  label: string | null;
  value: string | null;
  kind: string | null;
  sure: string | null;
};

/** One page as the writer takes it. */
export type DoclangWritePage = {
  page: number;
  /** The DocLang answer as the model wrote it; null: not read. */
  raw: string | null;
  fields?: readonly DoclangWriteField[];
  /** Our tags and title block of the page (pdf-sheet-read). */
  custom?: readonly DoclangCustom[];
};

/** What the head stamp says. */
export type DoclangWriteStamp = {
  model: string | null;
  format: number;
  pagesRead: number;
  pagesCut: readonly number[];
  pagesUnread: readonly number[];
  /** The reads left out (a form or sheet read that was off or failed). */
  leftOut: readonly string[];
  /** The reads with rows that are not complete: their rows are in, in part. */
  partial?: readonly string[];
};

const attr = (k: string, v: string) => ` ${k}="${xmlText(v).replace(/"/g, '&quot;')}"`;
const list = (k: string, v: readonly (string | number)[]) =>
  v.length > 0 ? attr(k, v.join(',')) : '';

/** One answer's elements, as the file holds them (see the file's head). */
export function doclangAnswerXml(raw: string): string {
  const nodes: (DoclangNode | string)[] = [];
  for (const part of doclangPages(raw, false).pages) {
    for (const n of part.nodes) {
      if (typeof n !== 'string') {
        if (n.tag !== 'head' && n.tag !== 'page_break') nodes.push(n);
      } else if (n.trim() !== '') {
        // Text outside any element is a text item (doclangRead's rule).
        nodes.push({ tag: 'text', attrs: {}, children: [n.trim()] });
      }
    }
  }
  return doclangXml(nodes);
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

/** The whole file. `pageCount`: the PDF's pages (a page past the last
 *  answer is an empty part). Never throws. */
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
        ? (p.raw ? doclangAnswerXml(p.raw) : '') +
            fieldsXml(p.fields ?? []) +
            (p.custom?.length ? `<group>${doclangCustomXml(p.custom)}</group>` : '')
        : '',
    );
  }
  const head =
    '<head><default_resolution width="512" height="512"/>' +
    `<mantle:stamp xmlns:mantle="${DOCLANG_MANTLE_NS}"` +
    (stamp.model ? attr('model', stamp.model) : '') +
    attr('format', String(stamp.format)) +
    attr('pages_read', String(stamp.pagesRead)) +
    list('pages_cut', stamp.pagesCut) +
    list('pages_unread', stamp.pagesUnread) +
    list('left_out', stamp.leftOut) +
    list('partial', stamp.partial ?? []) +
    '/></head>';
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    `<doclang version="${DOCLANG_WRITE_VERSION}" xmlns="${DOCLANG_NS}">${head}` +
    parts.join('<page_break/>') +
    '</doclang>\n'
  );
}
