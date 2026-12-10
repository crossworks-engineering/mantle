/**
 * The pages of a mixed PDF's `.dclg` from our own tabs (./doclang-own.ts):
 * a made-up book (no client data), read back by the Reader `doclang`.
 */
import { describe, expect, it } from 'vitest';
import type { ParsedSheet } from '@mantle/files/sheet-to-grid';
import { doclangPages } from '@mantle/files/doclang';
import { DOCLANG_TABS, cleanHeading, doclangOwnPagesOf } from './doclang-own';

const tab = (name: string, cols: string[], rows: (string | number | null)[][]): ParsedSheet => ({
  name,
  columns: cols.map((c) => ({ name: c, type: 'text' })),
  rows,
});

const SPEC = 'SPEC X1 REV 0 p2-3';
const TABS: Record<string, ParsedSheet> = {
  [DOCLANG_TABS.pages]: tab(
    'Pages',
    ['Page', 'Paper', 'Method', 'Why', 'Chars', 'Lines', 'Text'],
    [
      [1, 'A4', 'text', null, 20, null, 'Cover sheet\nProject Alpha'],
      [
        2,
        'A4',
        'text',
        null,
        80,
        null,
        'Intro line\nSPEC X1 REV 0:\nTag Size\nP-101 4 in\nP-102 6  in\nNotes below',
      ],
      [3, 'A4', 'text', null, 40, null, 'Tag Size\nP-103 8 in\nEnd'],
      [4, 'A4', 'vision', 'scan', 0, 12, ''],
      [5, 'A4', 'blank', null, 0, null, ''],
      [6, 'A4', 'vision', 'scan', 0, 9, ''],
      [7, 'A4', 'text', null, 10, null, 'Lone words'],
    ],
  ),
  [DOCLANG_TABS.tables]: tab(
    'Tables',
    ['Tab', 'Title', 'Pages', 'Rows', 'Columns', 'Method', 'Quality', 'Note'],
    [
      [SPEC, 'SPEC X1 REV 0', '2-3', 3, 2, 'text', 'ok', null],
      ['Table p7', null, '7', 1, 2, 'text', 'ok', null],
    ],
  ),
  [SPEC]: tab(
    SPEC,
    ['Page', 'Tag', 'Size'],
    [
      [2, 'P-101', '4 in'],
      [2, 'P-102', '6 in'],
      [3, 'P-103', '8 in'],
    ],
  ),
  // No header: its columns are Column N; its row is in no line of the page.
  ['Table p7']: tab('Table p7', ['Page', 'Column 1', 'Column 2'], [[7, 'x', 'y']]),
  [DOCLANG_TABS.pageText]: tab(
    'Page text',
    ['Key', 'Text', 'Model'],
    [['page-4', 'Scanned title\nA | B | C\n1 | 2 | 3\nAfter the table', 'scan_reader:m']],
  ),
  [DOCLANG_TABS.form]: tab(
    'Form fields',
    ['Page', 'Section', 'Label', 'Value', 'Kind', 'Sure'],
    [[4, 'Owner', 'Name', 'A & B', 'text', 'high']],
  ),
  [DOCLANG_TABS.sheetList]: tab(
    'Sheet list',
    ['Key', 'Page', 'Text', 'Class'],
    [['page-7-half-1', 7, 'P-101', 'pump']],
  ),
  [DOCLANG_TABS.titleBlock]: tab(
    'Title block',
    ['Key', 'Model', 'Input hash', 'Drawing no'],
    [['page-7-title-block', 'm', 'h', 'D-7']],
  ),
};
const GROUPS = { pages: [1, 2, 3, 4, 6, 7], last: 7 };

describe('doclangOwnPagesOf: a mixed book from its own tabs', () => {
  const { pages, xml } = doclangOwnPagesOf((n) => TABS[n] ?? null, GROUPS);

  it('a typed page: a text a line; its table where its rows were, the title line its caption', () => {
    expect(pages.find((p) => p.page === 2)!.blocks).toEqual([
      { el: 'text', text: 'Intro line' },
      {
        el: 'table',
        rows: [
          ['Tag', 'Size'],
          ['P-101', '4 in'],
          ['P-102', '6 in'],
        ],
        heads: 1,
        thread: 1,
        caption: 'SPEC X1 REV 0:',
      },
      { el: 'text', text: 'Notes below' },
    ]);
    // Page 3: the same table goes on, with the same thread.
    expect(pages.find((p) => p.page === 3)!.blocks).toEqual([
      {
        el: 'table',
        rows: [
          ['Tag', 'Size'],
          ['P-103', '8 in'],
        ],
        heads: 1,
        thread: 1,
      },
      { el: 'text', text: 'End' },
    ]);
  });

  it('a table in no line goes at the end of its page; Column N is no head', () => {
    expect(pages.find((p) => p.page === 7)!.blocks).toEqual([
      { el: 'text', text: 'Lone words' },
      { el: 'table', rows: [['x', 'y']], heads: 0 },
    ]);
  });

  it('a scanned page: the Scan reader lines; a run of cell rows is a table', () => {
    expect(pages.find((p) => p.page === 4)!.blocks).toEqual([
      { el: 'text', text: 'Scanned title' },
      {
        el: 'table',
        rows: [
          ['A', 'B', 'C'],
          ['1', '2', '3'],
        ],
        heads: 0,
      },
      { el: 'text', text: 'After the table' },
    ]);
  });

  it('the stamp: a scanned page with no text is not read; a blank page is in no group', () => {
    expect(pages.map((p) => p.page)).toEqual([1, 2, 3, 4, 7]);
    expect(xml).toContain(
      '<mantle:stamp xmlns:mantle="urn:mantle:doclang:0" format="1" pages_read="5" pages_unread="6"/>',
    );
    expect(xml.split('<page_break/>')).toHaveLength(7);
  });

  it('reads back through the one parser: the tables, their thread, each word once', () => {
    const f = doclangPages(xml);
    const tables = f.pages.flatMap((p) =>
      p.read.items.filter((i) => i.kind === 'table').map((i) => [p.page, i.thread ?? null]),
    );
    expect(tables).toEqual([
      [2, 1],
      [3, 1],
      [4, null],
      [7, null],
    ]);
    expect(xml).toContain(
      '<table><thread thread_id="1"/><caption>SPEC X1 REV 0:</caption><ched/>Tag',
    );
    const kinds = f.pages[3]!.read.items.map((i) => i.kind);
    expect(kinds).toContain('field_item');
    // Each word once: the table rows are not lines of the text too.
    expect(
      f.pages
        .map((p) => p.read.body)
        .join('\n')
        .match(/P-101/g),
    ).toHaveLength(1);
  });

  it('the same tabs give the same bytes', () => {
    expect(doclangOwnPagesOf((n) => TABS[n] ?? null, GROUPS).xml).toBe(xml);
  });

  it('cleanHeading is the book reader clean_heading', () => {
    expect(cleanHeading(' SPEC: X1 / rev  0. ')).toBe('SPEC X1 / rev 0');
    expect(cleanHeading('--Title--')).toBe('Title');
  });
});
