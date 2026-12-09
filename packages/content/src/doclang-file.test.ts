import { describe, expect, it } from 'vitest';
import type { ParsedSheet } from '@mantle/files/sheet-to-grid';
import { DOCLANG_TABS, doclangPagesOf } from './doclang-file';

const tab = (name: string, cols: string[], rows: (string | number | null)[][]): ParsedSheet => ({
  name,
  columns: cols.map((c) => ({ name: c, type: 'text' })),
  rows,
});

const TABS: Record<string, ParsedSheet> = {
  [DOCLANG_TABS.doclang]: tab(
    'DocLang',
    ['Key', 'Page', 'DocLang', 'Cut', 'Model'],
    [
      ['page-1', 1, '<doclang><text>Cover</text></doclang>', 'no', 'm-a'],
      ['page-2', 2, '<text>Form page</text>', 'yes', 'm-a'],
      ['page-4', 4, '<text>Plan</text>', 'no', 'm-b'],
    ],
  ),
  [DOCLANG_TABS.form]: tab(
    'Form fields',
    ['Page', 'Section', 'Label', 'Value', 'Kind', 'Sure'],
    [
      [2, 'Owner', 'Name', 'A & B', 'text', 'high'],
      [2, 'Owner', 'Date', '2026-01-02', null, null],
    ],
  ),
  [DOCLANG_TABS.sheetList]: tab(
    'Sheet list',
    ['Key', 'Page', 'Text', 'Class'],
    [
      ['page-4-half-1', 4, 'P-101', 'pump'],
      ['page-4-half-2', 4, '', 'valve'],
    ],
  ),
  [DOCLANG_TABS.titleBlock]: tab(
    'Title block',
    ['Key', 'Model', 'Input hash', 'Drawing no'],
    [['page-4-title-block', 'm-b', 'h1', 'D-7']],
  ),
};

describe('doclangPagesOf: the .dclg of a mixed book, from its tabs', () => {
  it('joins the answers, the form fields and the tags; the stamp says read, cut, unread and left out', () => {
    const { pages, xml } = doclangPagesOf(
      (n) => TABS[n] ?? null,
      { pages: [1, 2, 3, 4], last: 5 },
      ['pdf-sheet-read'],
    );
    expect(pages.map((p) => p.page)).toEqual([1, 2, 4]);
    expect(pages[1]!.fields).toHaveLength(2);
    expect(pages[2]!.custom).toEqual([
      { el: 'tag', value: 'P-101', type: 'pump', region: 'half-1' },
      { el: 'title', name: 'Drawing no', value: 'D-7' },
    ]);
    expect(xml).toContain('model="m-a"');
    expect(xml).toContain('pages_read="3"');
    expect(xml).toContain('pages_cut="2"');
    expect(xml).toContain('pages_unread="3"');
    expect(xml).toContain('left_out="pdf-sheet-read"');
    expect(xml).toContain('<key>Name</key><value>A &amp; B</value>');
    // 5 pages: 4 page breaks, page 3 and page 5 empty.
    expect(xml.split('<page_break/>')).toHaveLength(5);
  });

  it('no tabs: every page unread, no model', () => {
    const { pages, xml } = doclangPagesOf(() => null, { pages: [1, 2], last: 2 }, []);
    expect(pages).toEqual([]);
    expect(xml).toContain('pages_read="0"');
    expect(xml).toContain('pages_unread="1,2"');
    expect(xml).not.toContain('model=');
    expect(xml).not.toContain('left_out');
    expect(xml).not.toContain('partial');
  });

  it('a read with rows that is not complete is partial, not left out', () => {
    const { xml } = doclangPagesOf(
      (n) => TABS[n] ?? null,
      { pages: [1, 2, 3, 4], last: 5 },
      [],
      ['pdf-form-read'],
    );
    expect(xml).toContain('partial="pdf-form-read"');
    expect(xml).not.toContain('left_out');
  });
});
