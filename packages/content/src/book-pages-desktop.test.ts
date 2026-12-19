/**
 * The scan pages of a drawing file that go to the office Agent (pdf-page-read)
 * when it waits for a desktop agent (./book-pages.ts drawingScanPagesOfRows):
 * the pages the core's sketch read takes when it does not wait. Pure: made-up
 * rows of a tab Pages.
 *
 * - A drawing file: a page with no text layer (Class of the sketch read) is
 *   taken; a page with a text layer is not.
 * - A page the office Agent reads already (an office-lane scan page) is not
 *   named twice.
 * - A book gives none: its reader marks its own scanned pages.
 */
import { describe, expect, it } from 'vitest';
import { drawingScanPagesOfRows } from './book-pages';

const sheet = (page: number, cls: string, more: Record<string, unknown> = {}) => ({
  Page: page,
  Class: cls,
  ...more,
});

describe('drawingScanPagesOfRows', () => {
  it('takes the pages the sketch read takes, in order', () => {
    expect(
      drawingScanPagesOfRows([
        sheet(3, 'vector_no_text'),
        sheet(1, 'scan'),
        sheet(2, 'vector'),
        sheet(4, 'raster_with_text'),
        sheet(5, 'scan_hidden_text'),
      ]),
    ).toEqual([1, 3, 4, 5]);
  });

  it('leaves out a page the office Agent reads already', () => {
    const office = { Kind: 'document', 'Kind from': 'decider', 'Decider confidence': 0.9 };
    expect(drawingScanPagesOfRows([sheet(1, 'scan', office), sheet(2, 'scan')])).toEqual([2]);
  });

  it('gives none for a book, a page with no number, or no rows', () => {
    expect(drawingScanPagesOfRows([{ Page: 1, Method: 'vision', Why: 'scan' }])).toEqual([]);
    expect(drawingScanPagesOfRows([sheet(0, 'scan'), { Page: 'x', Class: 'scan' }])).toEqual([]);
    expect(drawingScanPagesOfRows([])).toEqual([]);
  });
});
