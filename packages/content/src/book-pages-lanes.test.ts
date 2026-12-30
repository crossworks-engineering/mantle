/**
 * The pages each PDF Agent reads, by the lanes of the pages (./book-pages.ts
 * pageLanesOf; plan page c607711a, M4). Pure: made-up rows of a tab Pages.
 *
 * - With no used answer (no `decider` row) every Agent reads as before M4:
 *   the book's marked pages; a drawing file's pages from page 1 (null).
 * - A book: a drawing-lane page is not the office Agent's (no Scan reader),
 *   it is the drawing Agent's.
 * - A drawing file: an office-lane page with no text layer is the office
 *   Agent's, for the Scan reader; the drawing Agent reads every other page
 *   (an office page with a text layer too: its identifiers stay).
 * - On a live box a page under 0.75 is the office Agent's too (its picture
 *   is kept), a typed page too; never on a shadow box, whose older rows may
 *   say `rules: low confidence` too (the audit of M4).
 * - The form lane holds only what the form Agent reads (`formMax`, from
 *   formLaneMaxOf): every other form page is an office page, as before the
 *   form lane, so no form page is read by nobody (the audit of the form
 *   pipeline, its HIGH).
 */
import { describe, expect, it } from 'vitest';
import { pageLanesOf, type LaneRow } from './book-pages';

const book = (page: number, method: string, why: string | null = null, more: LaneRow = {}) => ({
  Page: page,
  Method: method,
  Why: why,
  ...more,
});
const sheet = (page: number, cls: string, more: LaneRow = {}) => ({
  Page: page,
  Class: cls,
  ...more,
});
/** The form Agent reads its 40 pages (on, and the file within its size). */
const FORM_ON = 40;
const used = (kind: string, conf = 0.9) => ({
  Kind: kind,
  'Kind from': 'decider',
  'Decider confidence': conf,
});

describe('pageLanesOf', () => {
  it('no used answer: as before M4', () => {
    expect(
      pageLanesOf([book(1, 'text'), book(2, 'vision', 'scan'), book(3, 'vision', 'figure')]),
    ).toEqual({ office: [2, 3], scan: [2], drawing: [], form: [] });
    expect(pageLanesOf([sheet(1, 'scan'), sheet(2, 'vector_text')])).toEqual({
      office: [],
      scan: [],
      drawing: null,
      form: [],
    });
  });

  it('a book: the Scan reader reads a scanned drawing page too, beside the drawing Agent', () => {
    expect(
      pageLanesOf([
        book(1, 'vision', 'scan', used('document')),
        book(2, 'vision', 'scan', used('pid')),
        book(3, 'text', null, used('isometric')),
      ]),
    ).toEqual({ office: [1, 2], scan: [1, 2], drawing: [2, 3], form: [] });
    // A figure of the drawing lane stays the drawing Agent's alone.
    expect(pageLanesOf([book(1, 'vision', 'figure', used('pid'))]).office).toEqual([]);
  });

  it("a drawing file: an office page with no text layer is the office Agent's", () => {
    expect(
      pageLanesOf([
        sheet(1, 'scan', used('table')),
        sheet(2, 'raster_with_text', used('document')),
        sheet(3, 'scan_hidden_text', used('document')),
        sheet(4, 'scan', used('isometric')),
        sheet(5, 'scan'),
      ]),
    ).toEqual({ office: [1, 2], scan: [1, 2], drawing: [3, 4, 5], form: [] });
  });

  it('a page of a live read under 0.75 keeps its picture: the office Agent reads it, a typed page too', () => {
    const rows = [
      book(1, 'text', null, used('document', 0.7)),
      book(2, 'text', null, { 'Kind from': 'rules: low confidence', 'Decider confidence': 0.5 }),
      book(3, 'text', null, { 'Kind from': 'rules: shadow', 'Decider confidence': 0.5 }),
      book(4, 'text', null, used('document', 0.75)),
    ];
    expect(pageLanesOf(rows, true).office).toEqual([1, 2]);
    expect(pageLanesOf(rows, true).scan).toEqual([]);
    // Shadow (the default): no picture is kept.
    expect(pageLanesOf(rows).office).toEqual([]);
    // In a drawing file too, a drawing page with a low answer.
    expect(pageLanesOf([sheet(1, 'vector_text', used('pfd', 0.65))], true)).toEqual({
      office: [1],
      scan: [],
      drawing: null,
      form: [],
    });
  });

  it("a used answer `form` is the form Agent's; in a book the Scan reader reads its text too", () => {
    // A book: a scanned form page is read by both; a datasheet page by the
    // Scan reader alone.
    expect(
      pageLanesOf(
        [
          book(1, 'vision', 'scan', used('form')),
          book(2, 'vision', 'scan', used('datasheet')),
          book(3, 'vision', 'scan', used('form')),
          book(4, 'text', null, used('pid')),
        ],
        false,
        FORM_ON,
      ),
    ).toEqual({ office: [1, 2, 3], scan: [1, 2, 3], drawing: [4], form: [1, 3] });
    // A drawing file: a scanned form page is no Scan reader page.
    expect(
      pageLanesOf(
        [sheet(1, 'scan', used('form')), sheet(2, 'scan', used('document'))],
        false,
        FORM_ON,
      ),
    ).toEqual({ office: [2], scan: [2], drawing: [1], form: [1] });
  });

  it('a form page past what the form Agent reads is an office page: read, as before', () => {
    const rows = [
      book(1, 'vision', 'scan', used('form')),
      book(2, 'text', null, used('form')),
      book(3, 'vision', 'scan', used('form')),
      book(4, 'vision', 'scan', used('document')),
    ];
    // The cap: the first 2 form pages are the form Agent's. The scans are
    // the Scan reader's whatever the cap. Page 2 has a text layer: the book
    // reader read it, so it is in no Agent's lane past the cap.
    expect(pageLanesOf(rows, false, 2)).toEqual({
      office: [1, 3, 4],
      scan: [1, 3, 4],
      drawing: [],
      form: [1, 2],
    });
    expect(pageLanesOf(rows, false, 1)).toEqual({
      office: [1, 3, 4],
      scan: [1, 3, 4],
      drawing: [],
      form: [1],
    });
    // The form Agent off where the file lives, or the file past its size
    // (formMax 0): every form page is an office page.
    expect(pageLanesOf(rows, false, 0)).toEqual({
      office: [1, 3, 4],
      scan: [1, 3, 4],
      drawing: [],
      form: [],
    });
    // A drawing file: a scanned form page past the cap is the Scan reader's.
    expect(
      pageLanesOf([sheet(1, 'scan', used('form')), sheet(2, 'scan', used('form'))], false, 1),
    ).toEqual({ office: [2], scan: [2], drawing: [1], form: [1] });
  });

  it('one rule: a form answer not used (shadow, low) leaves the page where it was', () => {
    const shadow = { Kind: 'form', 'Kind from': 'rules: shadow', 'Decider confidence': 0.9 };
    const low = { Kind: 'form', 'Kind from': 'rules: low confidence', 'Decider confidence': 0.5 };
    expect(
      pageLanesOf(
        [book(1, 'vision', 'scan', shadow), book(2, 'vision', 'scan', low)],
        false,
        FORM_ON,
      ),
    ).toEqual({ office: [1, 2], scan: [1, 2], drawing: [], form: [] });
  });

  it('a form page of a live read under 0.75 keeps its picture, as any page', () => {
    expect(pageLanesOf([book(1, 'vision', 'scan', used('form', 0.7))], true, FORM_ON)).toEqual({
      office: [1],
      scan: [1],
      drawing: [],
      form: [1],
    });
  });
});
