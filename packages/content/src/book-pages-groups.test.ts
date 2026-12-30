/**
 * The mixed test of DocLang phase 2 (./book-pages.ts pdfGroupsOf, D1).
 * Pure: made-up rows of a tab Pages.
 */
import { describe, expect, it } from 'vitest';
import { pdfGroupsOf, type LaneRow } from './book-pages';

const page = (n: number, method: string, why: string | null = null, more: LaneRow = {}) => ({
  Page: n,
  Method: method,
  Why: why,
  ...more,
});
const used = (kind: string) => ({ Kind: kind, 'Kind from': 'decider', 'Decider confidence': 0.9 });

describe('pdfGroupsOf: which books are mixed', () => {
  it('typed and scanned pages: mixed, the blank page in no group', () => {
    const g = pdfGroupsOf(
      [page(1, 'text'), page(2, 'blank'), page(3, 'vision', 'scan'), page(4, 'text')],
      'book',
    );
    expect(g).toEqual({
      mixed: true,
      pages: [1, 3, 4],
      last: 4,
      typed: [1, 4],
      scan: [3],
      form: [],
      drawing: [],
    });
  });

  it('typed pages and blank pages only: not mixed', () => {
    expect(pdfGroupsOf([page(1, 'text'), page(2, 'blank')], 'book').mixed).toBe(false);
  });

  it('a figure left to vision (Why not scan) is typed, not a scan', () => {
    const g = pdfGroupsOf([page(1, 'text'), page(2, 'vision', 'figure')], 'book');
    expect(g).toMatchObject({ mixed: false, typed: [1, 2] });
  });

  it('a form page by the page types makes a typed book mixed, with no cap on forms', () => {
    const rows = [page(1, 'text'), ...[2, 3].map((n) => page(n, 'text', null, used('form')))];
    expect(pdfGroupsOf(rows, 'book')).toMatchObject({ mixed: true, form: [2, 3], typed: [1] });
  });

  it('a drawing page of a book is its own group', () => {
    const rows = [page(1, 'vision', 'scan'), page(2, 'text', null, used('pid'))];
    expect(pdfGroupsOf(rows, 'book')).toMatchObject({ mixed: true, scan: [1], drawing: [2] });
  });

  it('a scanned form or drawing page is in its own group only', () => {
    const rows = [
      page(1, 'vision', 'scan'),
      page(2, 'vision', 'scan', used('form')),
      page(3, 'vision', 'scan', used('pid')),
    ];
    expect(pdfGroupsOf(rows, 'book')).toMatchObject({ scan: [1], form: [2], drawing: [3] });
  });

  it('not a book: never mixed', () => {
    const rows = [page(1, 'text'), page(2, 'vision', 'scan')];
    expect(pdfGroupsOf(rows, 'pid').mixed).toBe(false);
    expect(pdfGroupsOf(rows, undefined).mixed).toBe(false);
    expect(pdfGroupsOf([], 'book')).toMatchObject({ mixed: false, pages: [] });
  });
});
