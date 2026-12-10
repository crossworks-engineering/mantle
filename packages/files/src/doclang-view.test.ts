/**
 * The DocLang viewer's pages (./doclang-view.ts): a made-up file (no client
 * data), written by the one writer and by hand, read back.
 */
import { describe, expect, it } from 'vitest';
import { doclangFileXml } from './doclang-write';
import { DOCLANG_VIEW_COLUMNS_MAX, doclangView, doclangViewOfBytes } from './doclang-view';

const ours = doclangFileXml(
  3,
  [
    {
      page: 1,
      blocks: [
        { el: 'heading', text: 'Pump List', level: 1 },
        { el: 'text', text: 'The pumps of area 2.' },
        {
          el: 'table',
          heads: 1,
          thread: 1,
          caption: 'Table 1: Pumps',
          rows: [
            ['Tag', 'Power'],
            ['P-101', '4 kW'],
          ],
        },
      ],
      fields: [
        { section: 'Checks', label: 'Inspector', value: 'A. Person', kind: 'text', sure: 'yes' },
        { section: 'Checks', label: 'Date', value: '2026-12-09', kind: 'date', sure: null },
      ],
    },
    {
      page: 2,
      blocks: [
        {
          el: 'table',
          heads: 1,
          thread: 1,
          rows: [
            ['Tag', 'Power'],
            ['P-102', '7 kW'],
          ],
        },
      ],
      custom: [
        { el: 'tag', value: 'P-101', type: 'equipment', region: 'body' },
        { el: 'title', name: 'Drawing number', value: 'D-001' },
      ],
    },
  ],
  { format: 1, pagesRead: 2, pagesUnread: [] },
);

describe('doclangView', () => {
  const view = doclangView(ours);

  it('reads every page in order, a blank page too', () => {
    expect(view.version).toBe('0.11');
    expect(view.pages.map((p) => p.page)).toEqual([1, 2, 3]);
    expect(view.pages[2]!.blocks).toEqual([]);
    expect(view.pagesLeft).toBe(0);
  });

  it('a heading, a line, a table with its caption, the form fields', () => {
    const [heading, line, table, fields] = view.pages[0]!.blocks;
    expect(heading).toEqual({ el: 'heading', level: 1, text: 'Pump List' });
    expect(line).toEqual({ el: 'text', kind: 'text', text: 'The pumps of area 2.' });
    expect(table).toMatchObject({
      el: 'table',
      id: 'p1t1',
      caption: 'Table 1: Pumps',
      columns: ['Tag', 'Power'],
      pages: [1, 2],
    });
    expect(fields).toEqual({
      el: 'fields',
      fields: [
        { section: 'Checks', label: 'Inspector', value: 'A. Person', kind: 'text' },
        { section: 'Checks', label: 'Date', value: '2026-12-09', kind: 'date' },
      ],
    });
  });

  it('a table that runs on over pages is one table, with a note on the later page', () => {
    const table = view.pages[0]!.blocks[2];
    expect(table).toMatchObject({
      rows: [
        ['P-101', '4 kW'],
        ['P-102', '7 kW'],
      ],
    });
    expect(view.pages[1]!.blocks[0]).toEqual({
      el: 'table-on',
      id: 'p1t1',
      caption: 'Table 1: Pumps',
      from: 1,
    });
  });

  it('our tags and title block', () => {
    expect(view.pages[1]!.blocks.slice(1)).toEqual([
      { el: 'tags', tags: [{ value: 'P-101', type: 'equipment', region: 'body' }] },
      { el: 'title', fields: [{ name: 'Drawing number', value: 'D-001' }] },
    ]);
  });

  it('a file by another tool: lists, furniture, merged cells, a picture, a code', () => {
    const got = doclangView(
      `<doclang>
        <page_header>Made-up Co. manual</page_header>
        <heading level="2">Start up</heading>
        <list><ldiv><marker>1.</marker>Open the valve.</ldiv>
          <ldiv><marker>2.</marker>Start the pump.<list><ldiv>Check the gauge.</ldiv></list></ldiv></list>
        <table><ched/>Area<ched/>Pumps<lcel/><nl/><fcel/>North<fcel/>P-1<fcel/>P-2<nl/><ucel/><fcel/>P-3<ecel/><nl/></table>
        <picture class="chart"><caption>Figure 1: Flow</caption><src uri="https://example.com/flow.png"/>A bar chart.</picture>
        <picture><caption>Figure 2</caption><src uri="javascript:alert(1)"/></picture>
        <code>let x = 1;</code>
        <page_footer>Page 1</page_footer>
      </doclang>`,
    );
    expect(got.pages[0]!.blocks).toEqual([
      { el: 'text', kind: 'page_header', text: 'Made-up Co. manual', furniture: true },
      { el: 'heading', level: 2, text: 'Start up' },
      { el: 'item', level: 1, text: '1. Open the valve.' },
      { el: 'item', level: 1, text: '2. Start the pump.' },
      { el: 'item', level: 2, text: 'Check the gauge.' },
      {
        el: 'table',
        id: 'p1t1',
        caption: '',
        // The merged head cell is shown once: its column has no name of its own.
        columns: ['Area', 'Pumps', 'Column 3'],
        rows: [
          ['North', 'P-1', 'P-2'],
          ['', 'P-3', ''],
        ],
        pages: [1],
      },
      {
        el: 'picture',
        kind: 'chart',
        caption: 'Figure 1: Flow',
        text: 'A bar chart.',
        src: 'https://example.com/flow.png',
      },
      { el: 'picture', kind: null, caption: 'Figure 2', text: '', src: null },
      { el: 'text', kind: 'code', text: 'let x = 1;' },
      { el: 'text', kind: 'page_footer', text: 'Page 1', furniture: true },
    ]);
  });

  it('a table wider than the cap keeps its first columns, the rest counted', () => {
    const wide = Array.from({ length: DOCLANG_VIEW_COLUMNS_MAX + 4 }, (_, k) => `<fcel/>v${k}`);
    const got = doclangView(`<doclang><table>${wide.join('')}<nl/></table></doclang>`);
    const table = got.pages[0]!.blocks[0];
    expect(table).toMatchObject({ el: 'table', cut: 4 });
    expect(table?.el === 'table' && table.columns.length).toBe(DOCLANG_VIEW_COLUMNS_MAX);
  });

  it('bytes past the cap: read to the last page break, the pages left counted', () => {
    const big = `<doclang><text>one</text><page_break/><text>two</text><page_break/><text>${'x'.repeat(200)}</text></doclang>`;
    const got = doclangViewOfBytes(Buffer.from(big), 80);
    expect(got.pages.length).toBeLessThan(3);
    expect(got.pagesLeft).toBeGreaterThan(0);
  });
});
