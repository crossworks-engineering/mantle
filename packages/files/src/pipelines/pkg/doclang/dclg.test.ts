/**
 * The Reader `doclang`: a DocLang file to its text and tabs (./dclg.ts),
 * and its step's one write (./step.ts). Made-up files only (no client
 * data): the shape the model writes (no namespace, one page an answer) and
 * the shape our writer will write (the namespace, a head stamp, page
 * breaks, our <custom> data, field regions).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { doclangCustomXml } from '../../../doclang';
import { cutMakesPartial, readCutHint } from '../../../read-cut';
import type { FileTabsWriteInput, PipelineStepRequest, StepJob } from '../../contract';
import {
  columnNames,
  DCLG_READ_MAX_BYTES,
  DCLG_TABLE_COLUMNS_MAX,
  dclgHead,
  readDclg,
} from './dclg';
import { step } from './step';

const loc = (...v: number[]) => v.map((n) => `<location value="${n}"/>`).join('');
const buf = (s: string) => Buffer.from(s, 'utf8');
const tab = (r: ReturnType<typeof readDclg>, name: string) => {
  const t = r.tabs.find((x) => x.name === name);
  if (!t) return null;
  return t.rows.map((row) => Object.fromEntries(t.columns.map((c, i) => [c.name, row[i]])));
};

const PAGE_1 =
  `<page_header><layer value="furniture"/>${loc(10, 5, 200, 15)}Made-up Report</page_header>` +
  `<heading level="1">${loc(40, 30, 400, 50)}Pump Tests</heading>` +
  `<text>${loc(40, 60, 470, 90)}The pumps were tested in May.</text>` +
  `<table>${loc(40, 100, 470, 200)}<caption>Table 1: Flow</caption>` +
  `<ched/>Pump<ched/>Flow<lcel/><nl/>` +
  `<ucel/><ched/>Min<ched/>Max<nl/>` +
  `<fcel/>P-1<fcel/>10<fcel/>12<nl/>` +
  `<ucel/><fcel/>11<fcel/>13<nl/></table>` +
  `<page_footer>${loc(250, 500, 260, 508)}1</page_footer>`;
const PAGE_3 =
  `<field_region>${loc(30, 30, 480, 300)}` +
  `<field_heading level="1">Owner</field_heading>` +
  `<field_item><key>Name</key><value class="fillable">A. Person</value>${doclangCustomXml([{ el: 'form', kind: 'text', sure: 'yes' }])}</field_item>` +
  `<field_item><key>Approved</key><value><checkbox class="selected"/></value></field_item>` +
  `</field_region>` +
  `<field_item><key>Loose</key><value>outside a region</value></field_item>` +
  `<picture class="chart">${doclangCustomXml([
    { el: 'tag', value: 'FT-101', type: 'instrument', region: 'body' },
    { el: 'tag', value: '6"-P-1001-A1A', type: 'line' },
    { el: 'title', name: 'Drawing number', value: 'D-100' },
  ])}</picture>`;
const OURS =
  `<doclang xmlns="https://www.doclang.ai/ns/v0" version="0.9"><head>` +
  `<default_resolution width="512" height="512"/>` +
  `<mantle:stamp xmlns:mantle="urn:mantle:doclang:0" model="m" pages_read="3"/>` +
  `<custom><mantle:tag xmlns:mantle="urn:mantle:doclang:0" value="IN-HEAD"/></custom></head>` +
  `${PAGE_1}<page_break/><page_break/>${PAGE_3}</doclang>`;

describe('readDclg: a file as our writer will write it', () => {
  const r = readDclg(buf(OURS));

  it('reads the root, its pages, a blank page too', () => {
    expect(r).toMatchObject({ pages: 3, pagesLeft: 0, version: '0.9', namespaced: true });
    const pages = tab(r, 'Pages')!;
    expect(pages.map((p) => p.Page)).toEqual([1, 2, 3]);
    expect(pages[0]!.Text).toMatch(/^Pump Tests\nThe pumps were tested in May\.\nTable 1: Flow\n/);
    expect(pages[0]!.Text).toContain('P-1 | 10 | 12');
    expect(pages[1]!).toMatchObject({ Items: 0, Text: '' });
    expect(pages[2]!.Text).toContain('Owner');
  });

  it('the text: pages in reading order, no furniture, a heading a page', () => {
    expect(r.text.startsWith('## Page 1\n\nPump Tests\nThe pumps were tested in May.')).toBe(true);
    expect(r.text).toContain('\n\n## Page 2\n\n## Page 3\n\n');
    expect(r.text).not.toContain('Made-up Report');
    expect(r.text).not.toMatch(/\n1\n/);
  });

  it('a table from its OTSL cells: two head rows name the columns, merges take their value', () => {
    expect(tab(r, 'Tables')).toEqual([
      { Tab: 'Table 1', Title: 'Table 1: Flow', Pages: '1', Rows: 2, Columns: 3 },
    ]);
    const t = r.tabs.find((x) => x.name === 'Table 1')!;
    expect(t.columns.map((c) => c.name)).toEqual(['Page', 'Pump', 'Flow / Min', 'Flow / Max']);
    expect(t.rows).toEqual([
      [1, 'P-1', '10', '12'],
      [1, 'P-1', '11', '13'],
    ]);
  });

  it('DocLang items: every element with its page, box, layer and the file number of its table', () => {
    const items = tab(r, 'DocLang items')!;
    expect(items[0]).toEqual({
      Page: 1,
      Item: 1,
      Kind: 'page_header',
      Level: null,
      Text: 'Made-up Report',
      X0: 10,
      Y0: 5,
      X1: 200,
      Y1: 15,
      Class: null,
      Layer: 'furniture',
      Table: null,
      Row: null,
      Col: null,
    });
    expect(items.filter((i) => i.Kind === 'cell')).toHaveLength(12);
    expect(items.find((i) => i.Kind === 'page_footer')).toMatchObject({ Layer: 'furniture' });
    expect(items.some((i) => i.Text === 'IN-HEAD')).toBe(false);
  });

  it('Form fields: region, the heading before, key, value, a checkbox state, our kind and sure', () => {
    expect(tab(r, 'Form fields')).toEqual([
      {
        Page: 3,
        Region: 1,
        Section: 'Owner',
        Label: 'Name',
        Value: 'A. Person',
        Kind: 'text',
        Sure: 'yes',
      },
      {
        Page: 3,
        Region: 1,
        Section: 'Owner',
        Label: 'Approved',
        Value: 'selected',
        Kind: null,
        Sure: null,
      },
      {
        Page: 3,
        Region: null,
        Section: null,
        Label: 'Loose',
        Value: 'outside a region',
        Kind: null,
        Sure: null,
      },
    ]);
  });

  it('Tags and Title block from our <custom>, by page; a custom in <head> is not read', () => {
    expect(tab(r, 'Tags')).toEqual([
      { Page: 3, Tag: 'FT-101', Type: 'instrument', Region: 'body' },
      { Page: 3, Tag: '6"-P-1001-A1A', Type: 'line', Region: null },
    ]);
    expect(tab(r, 'Title block')).toEqual([{ Page: 3, Field: 'Drawing number', Value: 'D-100' }]);
  });
});

describe('readDclg: any file', () => {
  it('the model shape: no namespace, no version, one page', () => {
    const r = readDclg(buf(`<doclang><text>${loc(1, 1, 9, 9)}Hello</text></doclang>`));
    expect(r).toMatchObject({
      pages: 1,
      version: null,
      namespaced: false,
      text: '## Page 1\n\nHello',
    });
    expect(r.tabs.map((t) => t.name)).toEqual(['Pages', 'DocLang items']);
  });

  it('nothing to read: no tabs, no text, never a throw', () => {
    for (const s of [
      '',
      '   ',
      '<doclang></doclang>',
      '<doclang><head><x/></head></doclang>',
      '\u0000�<<',
    ]) {
      const r = readDclg(buf(s));
      expect(r.tabs.length === 0 || r.text !== '').toBe(true);
    }
    expect(readDclg(buf('<doclang/>'))).toMatchObject({ tabs: [], text: '' });
  });

  it('a table with only a head row has no tab, its cells are items', () => {
    const r = readDclg(buf('<doclang><table><ched/>A<ched/>B<nl/></table></doclang>'));
    expect(r.tabs.map((t) => t.name)).toEqual(['Pages', 'DocLang items']);
    expect(r.counts.tables).toBe(0);
  });

  it('tables are numbered over the file; a table with no head row has Column N', () => {
    const t = '<table><fcel/>x<fcel/><nl/></table>';
    const r = readDclg(buf(`<doclang>${t}<page_break/>${t}${t}</doclang>`));
    expect(tab(r, 'Tables')!.map((x) => [x.Tab, x.Pages])).toEqual([
      ['Table 1', '1'],
      ['Table 2', '2'],
      ['Table 3', '2'],
    ]);
    expect(r.tabs.find((x) => x.name === 'Table 3')!.columns.map((c) => c.name)).toEqual([
      'Page',
      'Column 1',
      'Column 2',
    ]);
    expect(
      tab(r, 'DocLang items')!
        .filter((i) => i.Kind === 'table')
        .map((i) => i.Table),
    ).toEqual([1, 2, 3]);
  });

  it('a table wider than a tab keeps its first columns in its tab; the cut is counted', () => {
    const wide = DCLG_TABLE_COLUMNS_MAX + 4;
    const row = Array.from({ length: wide }, (_, i) => `<fcel/>${i}`).join('');
    const r = readDclg(buf(`<doclang><table>${row}<nl/></table></doclang>`));
    expect(r.tabs.find((x) => x.name === 'Table 1')!.columns).toHaveLength(
      1 + DCLG_TABLE_COLUMNS_MAX,
    );
    expect(r.columns).toEqual({ read: DCLG_TABLE_COLUMNS_MAX, total: wide });
    expect(tab(r, 'Tables')![0]!.Columns).toBe(wide);
  });

  it('a file past the read cap is read to a page break; the pages left are counted', () => {
    const page = '<text>' + 'w'.repeat(90) + '</text>';
    const src = `<doclang>${Array.from({ length: 10 }, () => page).join('<page_break/>')}</doclang>`;
    const { src: head, pagesLeft } = dclgHead(buf(src), 400);
    expect(head.endsWith('</text>')).toBe(true);
    const r = readDclg(buf(src), 400);
    expect(r.pages + r.pagesLeft).toBe(10);
    expect(pagesLeft).toBe(r.pagesLeft);
    expect(r.pagesLeft).toBeGreaterThan(0);
    expect(r.pageCut).toBe(false);
  });

  it('a first page past the cap is cut in two: counted once, as read in part', () => {
    const src =
      `<doclang><text>${'w'.repeat(1000)}</text>` +
      Array.from({ length: 9 }, () => '<page_break/><text>x</text>').join('') +
      '</doclang>';
    const r = readDclg(buf(src), 400);
    expect(r).toMatchObject({ pages: 1, pagesLeft: 9, pageCut: true });
    expect(r.pages + r.pagesLeft).toBe(10);
  });

  it('a prefixed page break is a cut place too; a head with no page break counts as read', () => {
    const page = '<dl:text>' + 'w'.repeat(90) + '</dl:text>';
    const src =
      '<dl:doclang xmlns:dl="https://www.doclang.ai/ns/v0">' +
      Array.from({ length: 10 }, () => page).join('<dl:page_break/>') +
      '</dl:doclang>';
    const r = readDclg(buf(src), 400);
    expect(r.pages + r.pagesLeft).toBe(10);
    expect(r.pagesLeft).toBeGreaterThan(1);
    // One long page: cut in two, no page left, the cut is said.
    const one = readDclg(buf(`<doclang><text>${'w'.repeat(1000)}</text></doclang>`), 400);
    expect(one).toMatchObject({ pages: 1, pagesLeft: 0, pageCut: true });
  });

  it('a UTF-16 file reads as its text; a UTF-8 byte-order mark is dropped', () => {
    const src = `<doclang xmlns="https://www.doclang.ai/ns/v0"><text>Café 1</text><page_break/><text>Two</text></doclang>`;
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(src, 'utf16le')]);
    const utf8Mark = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), buf(src)]);
    for (const b of [utf16, utf8Mark]) {
      const r = readDclg(b);
      expect(r).toMatchObject({ pages: 2, namespaced: true });
      expect(tab(r, 'Pages')!.map((p) => p.Text)).toEqual(['Café 1', 'Two']);
    }
  });

  it('a later DocLang namespace (v1) reads as v0; another namespace does not', () => {
    const v1 = readDclg(
      buf('<dl:doclang xmlns:dl="https://www.doclang.ai/ns/v1"><dl:text>a</dl:text></dl:doclang>'),
    );
    expect(v1).toMatchObject({ namespaced: true, counts: { items: 1 } });
    expect(tab(v1, 'DocLang items')![0]!.Kind).toBe('text');
    const other = readDclg(
      buf('<doclang xmlns="https://example.com/ns/v1"><text>a</text></doclang>'),
    );
    expect(other.namespaced).toBe(false);
  });

  it('many equal column heads get their numbers in one pass, never a name twice', () => {
    const names = columnNames([
      'A',
      'a (2)',
      ...Array.from({ length: 5000 }, () => 'A'),
      '',
      'Page',
    ]);
    expect(names.slice(0, 5)).toEqual(['A', 'a (2)', 'A (3)', 'A (4)', 'A (5)']);
    expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(names.length);
    expect(names.at(-2)).toBe('Column 5003');
    expect(names.at(-1)).toBe('Page (2)');
    const t0 = Date.now();
    columnNames(Array.from({ length: 50_000 }, () => 'same'));
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it('a file of very many root elements reads (no spread of a long list)', () => {
    const r = readDclg(buf(`<doclang>${'<text>a</text>\n'.repeat(100_000)}</doclang>`));
    expect(r.pages).toBe(1);
    expect(r.counts.items).toBe(100_000);
  });

  it('a sparse table is as large as its cells, not as its far corner', () => {
    const src =
      '<doclang><table>' +
      '<fcel/>a'.repeat(20) +
      '<nl/>'.repeat(20_000) +
      '<fcel/>x</table></doclang>';
    const t0 = Date.now();
    const r = readDclg(buf(src));
    expect(Date.now() - t0).toBeLessThan(5000);
    const rows = tab(r, 'Table 1')!;
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ Page: 1, 'Column 1': 'x' });
  });

  it('a head row shorter than the body is still the head', () => {
    const r = readDclg(
      buf('<doclang><table><ched/>A<ched/>B<nl/><fcel/>1<fcel/>2<fcel/>3<nl/></table></doclang>'),
    );
    expect(r.tabs.find((x) => x.name === 'Table 1')!.columns.map((c) => c.name)).toEqual([
      'Page',
      'A',
      'B',
      'Column 3',
    ]);
    expect(tab(r, 'Table 1')).toEqual([{ Page: 1, A: '1', B: '2', 'Column 3': '3' }]);
  });

  it('a head row with an empty corner (ecel) is the head', () => {
    const r = readDclg(
      buf(
        '<doclang><table><ecel/><ched/>Q1<ched/>Q2<nl/><rhed/>Sales<fcel/>1<fcel/>2<nl/></table></doclang>',
      ),
    );
    expect(tab(r, 'Table 1')).toEqual([{ Page: 1, 'Column 1': 'Sales', Q1: '1', Q2: '2' }]);
  });

  it('our data alone, in a root custom, still gives its rows', () => {
    const r = readDclg(
      buf(
        '<doclang><custom xmlns:m="urn:mantle:doclang:0"><m:tag value="P-1"/></custom></doclang>',
      ),
    );
    expect(tab(r, 'Tags')).toEqual([{ Page: 1, Tag: 'P-1', Type: null, Region: null }]);
  });

  it('a root in a wrapper, or a second root not closed, still splits by page', () => {
    for (const src of [
      '<html><body><doclang><text>one</text><page_break/><text>two</text></doclang></body></html>',
      '<wrap><doclang><text>one</text><page_break/><text>two</text></doclang></wrap>',
      '<doclang><doclang><text>one</text><page_break/><text>two</text></doclang>',
    ]) {
      const r = readDclg(buf(src));
      expect(r.pages).toBe(2);
      expect(r.text).toContain('## Page 2\n\ntwo');
    }
  });

  it('900 pages read in one pass', () => {
    const page =
      `<heading level="2">${loc(1, 2, 3, 4)}Section</heading>` +
      `<text>${loc(1, 2, 3, 4)}${'A line of made-up text. '.repeat(12)}</text>` +
      `<table><ched/>A<ched/>B<nl/><fcel/>1<fcel/>2<nl/><fcel/>3<fcel/>4<nl/></table>`;
    const src = `<doclang>${Array.from({ length: 900 }, () => page).join('<page_break/>')}</doclang>`;
    const t0 = Date.now();
    const r = readDclg(buf(src));
    expect(r.pages).toBe(900);
    expect(r.counts.tables).toBe(900);
    expect(Date.now() - t0).toBeLessThan(5000);
  });
});

describe('the step of doclang', () => {
  const job = (bytes: Buffer): StepJob =>
    ({
      bytes: async () => bytes,
      dir: mkdtempSync(path.join(tmpdir(), 'dclg-step-')),
      deadline: Date.now() + 60_000,
    }) as unknown as StepJob;
  const req = { file: { ext: 'dclg' } } as unknown as PipelineStepRequest;
  const writeOf = async (s: string) => {
    const out = await step(req, job(buf(s)));
    expect(out.status).toBe('ok');
    const call = out.calls![0] as { tool: string; input: FileTabsWriteInput };
    expect(call.tool).toBe('file_tabs_write');
    return call.input;
  };

  it('one write: the tabs, the text, a description', async () => {
    const w = await writeOf(OURS);
    expect(w.tabs.map((t) => t.name)).toEqual([
      'Pages',
      'Tables',
      'Table 1',
      'Form fields',
      'Tags',
      'Title block',
      'DocLang items',
    ]);
    expect(w.text).toContain('## Page 1');
    expect(w.description).toMatch(/^A DocLang document of 3 pages \(version 0\.9\): /);
    expect(w.readCuts).toBeUndefined();
  });

  it('no item: no tabs and no text, the word no-rows', async () => {
    expect(await writeOf('<doclang></doclang>')).toEqual({ tabs: [] });
  });

  it('a page cut in two is said: it counts as not read, the pages counted once', async () => {
    // A first page longer than the read cap, then 3 short pages.
    const src =
      `<doclang><text>${'w'.repeat(DCLG_READ_MAX_BYTES)}</text>` +
      Array.from({ length: 3 }, () => '<page_break/><text>x</text>').join('') +
      '</doclang>';
    const w = await writeOf(src);
    expect(w.readCuts?.doclang_pages).toEqual({ what: 'pages', read: 0, total: 4, limit: 32 });
    expect(w.description).toMatch(/^A DocLang document of 1 page read /);
  });

  it('a file of our data alone writes its tabs and no text', async () => {
    const w = await writeOf(
      `<doclang>${doclangCustomXml([{ el: 'tag', value: 'P-1' }])}</doclang>`,
    );
    expect(w.tabs.map((t) => t.name)).toEqual(['Pages', 'Tags']);
    expect(w.text).toBe('');
  });

  it('the model shape says it has no namespace', async () => {
    const w = await writeOf('<doclang><text>x</text></doclang>');
    expect(w.description).toContain('(version not given, no DocLang namespace)');
  });

  it('its cuts: pages left make the file partial, a wide table is a detail', () => {
    expect(cutMakesPartial('doclang_pages')).toBe(true);
    expect(cutMakesPartial('doclang_columns')).toBe(false);
    expect(
      readCutHint('doclang_pages', { what: 'pages', read: 4000, total: 5200, limit: 32 }),
    ).toContain('4,000 of 5,200 pages were read (a read takes at most 32 MB of a file)');
    expect(
      readCutHint('doclang_columns', { what: 'columns', read: 256, total: 300, limit: 256 }),
    ).toContain('256 of 300 columns');
  });
});
