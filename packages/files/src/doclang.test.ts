/**
 * doclangRead: DocLang to items and text. The spec's own table line, and
 * made-up pages (no client data): headings, lists, tables with spans,
 * pictures with a class, formulas, code, forms, boxes, a page break, a cut
 * answer and a broken one.
 */
import { describe, expect, it } from 'vitest';
import {
  DOCLANG_MANTLE_NS,
  doclangCustomOf,
  doclangCustomXml,
  doclangPages,
  doclangRead,
  doclangTree,
  isDoclangNs,
  type DoclangCustom,
  type DoclangItem,
  type DoclangNode,
} from './doclang';

const loc = (...v: number[]) => v.map((n) => `<location value="${n}"/>`).join('');
const pick = (items: DoclangItem[], kind: string) => items.filter((i) => i.kind === kind);

describe('doclangRead: the spec examples', () => {
  it("reads the spec's table: a header row and a row of full cells", () => {
    const r = doclangRead(
      '<doclang><table><ched/>Method<ched/>Accuracy<nl/>\n<fcel/>Baseline<fcel/>0.8<nl/>\n</table></doclang>',
    );
    const [table, ...cells] = r.items;
    expect(table).toMatchObject({
      item: 1,
      kind: 'table',
      table: 1,
      text: 'Method | Accuracy\nBaseline | 0.8',
    });
    expect(cells.map((c) => [c.class, c.row, c.col, c.text])).toEqual([
      ['ched', 1, 1, 'Method'],
      ['ched', 1, 2, 'Accuracy'],
      ['fcel', 2, 1, 'Baseline'],
      ['fcel', 2, 2, '0.8'],
    ]);
    expect(cells.every((c) => c.kind === 'cell' && c.table === 1)).toBe(true);
    // The text holds a table once, as its rows, never cell by cell again.
    expect(r.text).toBe('Method | Accuracy\nBaseline | 0.8');
  });

  it('reads a heading with its level and its box on the 512 grid', () => {
    const r = doclangRead(
      `<doclang><heading level="2">${loc(48, 40, 420, 72)}\n  Made-up Summary\n</heading></doclang>`,
    );
    expect(r.items).toEqual([
      {
        item: 1,
        kind: 'heading',
        level: 2,
        text: 'Made-up Summary',
        box: [48, 40, 420, 72],
        class: null,
        table: null,
        row: null,
        col: null,
        layer: 'body',
      },
    ]);
  });
});

describe('doclangRead: made-up pages', () => {
  const PAGE = [
    '<doclang>',
    `<page_header>${loc(10, 4, 200, 14)}MADE-UP CO. REPORT</page_header>`,
    `<heading level="1">${loc(20, 30, 490, 60)}1. Pump test</heading>`,
    `<text>${loc(20, 70, 490, 110)}The pump ran for <bold>four</bold> hours &amp; held 10 &lt; 12 bar.</text>`,
    `<list class="ordered">${loc(20, 120, 490, 170)}`,
    '<ldiv><marker>1.</marker></ldiv>Open the valve.',
    `<ldiv><marker>2.</marker></ldiv><text>${loc(30, 140, 480, 150)}Start the pump.</text>`,
    '<list><ldiv><marker>-</marker></ldiv>Check the seal.<ldiv/>Check the gauge.</list>',
    '</list>',
    `<table>${loc(20, 180, 490, 260)}<caption>${loc(20, 172, 300, 179)}Table 1. Made-up readings</caption>`,
    '<ched/>Tag<ched/>Flow<lcel/><nl/>',
    '<rhed/>P-101<fcel/>12<fcel/>m3/h<nl/>',
    '<ucel/><fcel/>13<ecel/><nl/>',
    '<xcel/><xcel/><fcel/>end<nl/>',
    '</table>',
    `<picture class="chart">${loc(20, 270, 300, 400)}<label value="bar_chart"/><caption>Figure 1. Flow</caption><description>Bars of flow by hour.</description></picture>`,
    `<formula>${loc(20, 410, 200, 430)}Q = \\frac{V}{t}</formula>`,
    `<code>${loc(20, 440, 300, 470)}<label value="Python"/><content>def flow(v, t):\n    return v / t</content></code>`,
    `<page_footer>${loc(10, 500, 100, 508)}Page 7</page_footer>`,
    '</doclang>',
  ].join('\n');

  const r = doclangRead(PAGE);

  it('keeps every element, in reading order, numbered from 1', () => {
    expect(r.items.map((i) => i.item)).toEqual(r.items.map((_, n) => n + 1));
    expect(r.items.map((i) => i.kind).filter((k) => k !== 'cell')).toEqual([
      'page_header',
      'heading',
      'text',
      'list',
      'list_item',
      'list_item',
      'list',
      'list_item',
      'list_item',
      'table',
      'caption',
      'picture',
      'caption',
      'formula',
      'code',
      'page_footer',
    ]);
  });

  it('a text keeps its marks and its entities', () => {
    expect(pick(r.items, 'text')[0]!.text).toBe('The pump ran for four hours & held 10 < 12 bar.');
  });

  it('a list item has its marker, its depth and the box it has', () => {
    const items = pick(r.items, 'list_item');
    expect(items.map((i) => [i.level, i.text])).toEqual([
      [1, '1. Open the valve.'],
      [1, '2. Start the pump.'],
      [2, '- Check the seal.'],
      [2, 'Check the gauge.'],
    ]);
    expect(items[1]!.box).toEqual([30, 140, 480, 150]);
    expect(pick(r.items, 'list')[0]).toMatchObject({ level: 1, class: 'ordered' });
  });

  it('a table with spans: every token is a cell, the spans with no text', () => {
    const cells = pick(r.items, 'cell');
    expect(cells.map((c) => `${c.row}.${c.col}:${c.class}:${c.text}`)).toEqual([
      '1.1:ched:Tag',
      '1.2:ched:Flow',
      '1.3:lcel:',
      '2.1:rhed:P-101',
      '2.2:fcel:12',
      '2.3:fcel:m3/h',
      '3.1:ucel:',
      '3.2:fcel:13',
      '3.3:ecel:',
      '4.1:xcel:',
      '4.2:xcel:',
      '4.3:fcel:end',
    ]);
    const table = pick(r.items, 'table')[0]!;
    expect(table.box).toEqual([20, 180, 490, 260]);
    // The caption is the table's, with its own box.
    expect(r.items[table.item]).toMatchObject({
      kind: 'caption',
      table: 1,
      text: 'Table 1. Made-up readings',
      box: [20, 172, 300, 179],
    });
  });

  it('a picture has its class and sub-label, its description as text, its caption after it', () => {
    const pic = pick(r.items, 'picture')[0]!;
    expect(pic).toMatchObject({
      class: 'chart/bar_chart',
      text: 'Bars of flow by hour.',
      box: [20, 270, 300, 400],
    });
    expect(r.items[pic.item]).toMatchObject({ kind: 'caption', text: 'Figure 1. Flow' });
  });

  it('a formula and a code keep their text as written; a code has its language', () => {
    expect(pick(r.items, 'formula')[0]!.text).toBe('Q = \\frac{V}{t}');
    expect(pick(r.items, 'code')[0]).toMatchObject({
      class: 'Python',
      text: 'def flow(v, t):\n    return v / t',
    });
  });

  it('the text is one line an item, in reading order, no cell twice', () => {
    expect(r.text.split('\n').slice(0, 6)).toEqual([
      'MADE-UP CO. REPORT',
      '1. Pump test',
      'The pump ran for four hours & held 10 < 12 bar.',
      '1. Open the valve.',
      '2. Start the pump.',
      '- Check the seal.',
    ]);
    expect(r.text.match(/P-101/g)).toHaveLength(1);
    expect(r.text.endsWith('Page 7')).toBe(true);
  });
});

describe('doclangRead: boxes, forms, breaks', () => {
  it('an 8-value shape is the box around it; another count is no box', () => {
    const r = doclangRead(
      `<text>${loc(10, 20, 100, 15, 110, 60, 5, 70)}Tilted</text><text>${loc(1, 2, 3)}Odd</text>`,
    );
    expect(r.items.map((i) => i.box)).toEqual([[5, 15, 110, 70], null]);
  });

  it('a form: checkboxes, keys and values with their class', () => {
    const r = doclangRead(
      [
        '<field_region>',
        '<field_heading level="1">Made-up permit</field_heading>',
        '<field_item><key>Name</key><value class="fillable">A. Person</value></field_item>',
        '<list><ldiv><marker><checkbox class="selected"/></marker></ldiv>Hot work</list>',
        '</field_region>',
      ].join(''),
    );
    expect(r.items.map((i) => [i.kind, i.level, i.class, i.text])).toEqual([
      ['field_region', null, null, ''],
      ['field_heading', 1, null, 'Made-up permit'],
      ['field_item', null, null, ''],
      ['key', null, null, 'Name'],
      ['value', null, 'fillable', 'A. Person'],
      ['list', 1, null, ''],
      ['checkbox', null, 'selected', ''],
      ['list_item', 1, null, 'Hot work'],
    ]);
  });

  it('a page break is an item, and a table after it counts on', () => {
    const r = doclangRead('<table><fcel/>a<nl/></table><page_break/><table><fcel/>b<nl/></table>');
    expect(r.items.map((i) => [i.kind, i.table])).toEqual([
      ['table', 1],
      ['cell', 1],
      ['page_break', null],
      ['table', 2],
      ['cell', 2],
    ]);
  });

  it('an element it does not know is an item by its tag', () => {
    const r = doclangRead('<doclang><signature_block>J. Doe</signature_block></doclang>');
    expect(r.items).toMatchObject([{ kind: 'signature_block', text: 'J. Doe' }]);
  });
});

describe('doclangRead: a broken or cut answer', () => {
  it('a cut answer: what is open is closed at the end, and kept', () => {
    const r = doclangRead(
      `<doclang><heading level="1">${loc(1, 2, 3, 4)}Title</heading><table><ched/>A<ched/>B<nl/><fcel/>1<fcel/>2`,
    );
    expect(r.items.map((i) => i.kind)).toEqual([
      'heading',
      'table',
      'cell',
      'cell',
      'cell',
      'cell',
    ]);
    expect(pick(r.items, 'cell').map((c) => c.text)).toEqual(['A', 'B', '1', '2']);
  });

  it('a cut tag and a lone less-than sign are text; a stray close tag is left out', () => {
    const r = doclangRead('<text>a < b</text></heading><text>tail <loca');
    expect(r.items.map((i) => i.text)).toEqual(['a < b', 'tail <loca']);
  });

  it('no root, text outside an element, and special tokens', () => {
    const r = doclangRead('Loose words <text>Inside</text><|end_of_text|>');
    expect(r.items.map((i) => [i.kind, i.text])).toEqual([
      ['text', 'Loose words'],
      ['text', 'Inside'],
    ]);
  });

  it('tokens written with no slash: cells, a row end, a box, an ldiv with its text inside', () => {
    const r = doclangRead(
      '<table><ched>Method<ched>Accuracy<nl><fcel>Baseline<fcel>0.8<nl></table>' +
        '<text><location value="1"><location value="2"><location value="3"><location value="4">Boxed</text>' +
        '<list><ldiv><marker>-</marker>Item A</ldiv><ldiv>Item B</ldiv></list>',
    );
    expect(pick(r.items, 'cell').map((c) => [c.row, c.col, c.text])).toEqual([
      [1, 1, 'Method'],
      [1, 2, 'Accuracy'],
      [2, 1, 'Baseline'],
      [2, 2, '0.8'],
    ]);
    expect(pick(r.items, 'text')[0]).toMatchObject({ text: 'Boxed', box: [1, 2, 3, 4] });
    expect(pick(r.items, 'list_item').map((i) => i.text)).toEqual(['- Item A', 'Item B']);
  });

  it('a caption reads before its rows in the text', () => {
    const r = doclangRead('<table><caption>Made-up caption</caption><fcel/>a<nl/></table>');
    expect(r.text).toBe('Made-up caption\na');
  });

  it('an empty level is no level; a lone surrogate stays as written', () => {
    const r = doclangRead('<heading level="">H</heading><text>&#xD800;x</text>');
    expect(r.items.map((i) => [i.level, i.text])).toEqual([
      [null, 'H'],
      [null, '&#xD800;x'],
    ]);
  });

  it('a hostile depth never throws: past the depth cap the text stays with its element', () => {
    const n = 20_000;
    for (const tag of ['table', 'text', 'bold', 'list']) {
      const src = `<${tag}>`.repeat(n) + 'deep' + `</${tag}>`.repeat(n);
      const t0 = Date.now();
      const r = doclangRead(src);
      expect(r.text).toContain('deep');
      expect(Date.now() - t0).toBeLessThan(2000);
    }
  });

  it('a long table row reads in one pass', () => {
    const t0 = Date.now();
    const r = doclangRead(`<table>${'<fcel/>x'.repeat(100_000)}</table>`);
    expect(pick(r.items, 'cell')).toHaveLength(100_000);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('nothing to read: no items, no text, never a throw', () => {
    expect(doclangRead('')).toEqual({ items: [], text: '', body: '' });
    expect(doclangRead('<<<>>>&&&;').items.map((i) => i.text)).toEqual(['<<<>>>&&&;']);
  });

  it('a long answer reads in one pass', () => {
    const rows = Array.from({ length: 4000 }, (_, i) => `<fcel/>r${i}<fcel/>v${i}<nl/>`).join('');
    const t0 = Date.now();
    const r = doclangRead(`<doclang><table>${rows}</table></doclang>`);
    expect(r.items).toHaveLength(1 + 8000);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe('a whole DocLang file (doclangPages)', () => {
  const NS = 'xmlns="https://www.doclang.ai/ns/v0" version="0.9"';

  it('reads a file with the namespace and one without the same way, page by page', () => {
    const body = `<text>${loc(1, 2, 3, 4)}Page one.</text><page_break/><page_break/><heading level="1">Two</heading>`;
    const withNs = doclangPages(`<?xml version="1.0"?>\n<doclang ${NS}>${body}</doclang>\n`);
    const without = doclangPages(`<doclang>${body}</doclang>`);
    expect(withNs).toMatchObject({ version: '0.9', namespaced: true });
    expect(without).toMatchObject({ version: null, namespaced: false });
    for (const f of [withNs, without]) {
      expect(f.pages.map((p) => [p.page, p.read.text])).toEqual([
        [1, 'Page one.'],
        [2, ''],
        [3, 'Two'],
      ]);
    }
  });

  it('a page break closes what a cut page left open', () => {
    const f = doclangPages('<doclang><text>cut here<page_break/><text>next</text></doclang>');
    expect(f.pages.map((p) => p.read.text)).toEqual(['cut here', 'next']);
  });

  it('a prefix of the DocLang namespace is the tag; head content, comments and DOCTYPE are no text', () => {
    const f = doclangPages(
      '<!DOCTYPE doclang><dl:doclang xmlns:dl="https://www.doclang.ai/ns/v0">' +
        '<dl:head><dl:default_resolution width="512" height="512"/><x:any xmlns:x="urn:other">secret</x:any>' +
        '<mantle:stamp xmlns:mantle="urn:mantle:doclang:0" model="m"/></dl:head>' +
        '<!-- a note --><dl:text>Body <![CDATA[a < b & c]]></dl:text></dl:doclang>',
    );
    expect(f.namespaced).toBe(true);
    expect(f.pages[0]!.read.items.map((i) => [i.kind, i.text])).toEqual([
      ['text', 'Body a < b & c'],
    ]);
  });

  it('the DocLang namespace is matched as a family: v0, v1, ... and nothing else', () => {
    for (const v of ['v0', 'v1', 'v12']) {
      expect(isDoclangNs(`https://www.doclang.ai/ns/${v}`)).toBe(true);
    }
    for (const ns of [
      undefined,
      '',
      'https://www.doclang.ai/ns/',
      'https://www.doclang.ai/ns/v1/x',
      'http://www.doclang.ai/ns/v0',
      'https://www.doclang.ai/ns/vX',
    ]) {
      expect(isDoclangNs(ns)).toBe(false);
    }
    const f = doclangPages(
      '<doclang xmlns="https://www.doclang.ai/ns/v2"><p:text xmlns:p="https://www.doclang.ai/ns/v1">a</p:text></doclang>',
    );
    expect(f.namespaced).toBe(true);
    expect(f.pages[0]!.read.items.map((i) => i.kind)).toEqual(['text']);
  });

  it('an element of another namespace keeps its prefix, and is an item', () => {
    const r = doclangRead('<doclang><o:note xmlns:o="urn:o">x</o:note></doclang>');
    expect(r.items.map((i) => [i.kind, i.text])).toEqual([['o:note', 'x']]);
  });

  it('in a file, a markup that is never closed is text, read in one pass', () => {
    const textOf = (src: string) => doclangPages(src).pages.map((p) => p.read.text);
    expect(textOf('<doclang><text>a <? b <!-- c</text></doclang>')).toEqual(['a <? b <!-- c']);
    expect(textOf('<doclang><text>a <!b</text></doclang>')).toEqual(['a <!b']);
    expect(textOf('<doclang><text>a <![CDATA[b</text></doclang>')).toEqual(['a <![CDATA[b']);
    // Closed, they are markup: a <?...?> and a lower-case doctype give no text.
    expect(textOf('<!doctype doclang><doclang><code><?php echo 1; ?></code></doclang>')).toEqual([
      '',
    ]);
    // A model's answer keeps code as written; only a whole file reads markup.
    expect(doclangRead('<doclang><code><?php echo 1; ?></code></doclang>').text).toBe(
      '<?php echo 1; ?>',
    );
    for (const open of ['<?', '<!--', '<![CDATA[', '<!DOCTYPE']) {
      const t0 = Date.now();
      doclangPages(open.repeat(200_000));
      expect(Date.now() - t0).toBeLessThan(2000);
    }
  });

  it('the furniture layer is out of the body text, in the items with its layer', () => {
    const r = doclangRead(
      '<doclang><page_header>Running head</page_header><text>Body</text>' +
        '<page_footer><layer value="body"/>Kept foot</page_footer>' +
        '<text><layer value="furniture"/>Page 7<footnote>inside</footnote></text></doclang>',
    );
    expect(r.text).toBe('Running head\nBody\nKept foot\nPage 7\ninside');
    expect(r.body).toBe('Body\nKept foot');
    expect(r.items.map((i) => [i.kind, i.layer])).toEqual([
      ['page_header', 'furniture'],
      ['text', 'body'],
      ['page_footer', 'body'],
      ['text', 'furniture'],
      ['footnote', 'furniture'],
    ]);
  });
});

describe('our <custom> data: one shape, written and read', () => {
  const customOf = (xml: string) => {
    const find = (n: DoclangNode): DoclangNode | null => {
      if (n.tag === 'custom') return n;
      for (const c of n.children) if (typeof c !== 'string') return find(c) ?? null;
      return null;
    };
    return doclangCustomOf(find(doclangTree(xml))!);
  };

  it('what the writer writes, the reader reads, values escaped', () => {
    const entries: DoclangCustom[] = [
      { el: 'tag', value: 'FT-101', type: 'instrument', region: 'body' },
      { el: 'title', name: 'Drawing number', value: 'A & B <1> "2"' },
      { el: 'form', kind: 'date', sure: 'yes' },
    ];
    const xml = doclangCustomXml(entries);
    expect(xml.startsWith(`<custom xmlns:mantle="${DOCLANG_MANTLE_NS}">`)).toBe(true);
    expect(customOf(`<doclang><group>${xml}</group></doclang>`)).toEqual(entries);
    expect(doclangCustomXml([])).toBe('');
  });

  it('goes by the namespace, never the prefix; an entry with no value is none', () => {
    expect(
      customOf(
        `<custom xmlns:m="${DOCLANG_MANTLE_NS}" xmlns:mantle="urn:other">` +
          '<m:tag value="P-1"/><mantle:tag value="NO"/><m:tag type="x"/><m:other value="y"/>' +
          `<tag xmlns="${DOCLANG_MANTLE_NS}" value="P-2"/></custom>`,
      ),
    ).toEqual([
      { el: 'tag', value: 'P-1' },
      { el: 'tag', value: 'P-2' },
    ]);
  });

  it('a namespace on the root reaches a custom on a later page', () => {
    const f = doclangPages(
      `<doclang xmlns:mantle="${DOCLANG_MANTLE_NS}"><text>a</text><page_break/>` +
        '<group><custom><mantle:tag value="V-9"/></custom></group></doclang>',
    );
    const group = f.pages[1]!.nodes.find((n): n is DoclangNode => typeof n !== 'string')!;
    expect(doclangCustomOf(group.children[0] as DoclangNode)).toEqual([
      { el: 'tag', value: 'V-9' },
    ]);
    // The custom gives no text and no item of its own.
    expect(f.pages[1]!.read.text).toBe('');
  });
});
