/**
 * The book (the large-PDF plan, page 4ff4d4e5): the router's rule `bookOf`
 * and its step's book path, and the step of the Agent `pdf-page-read` on
 * made-up PDFs drawn by the real pdfjs in this process. No parser, no
 * model. No client file: every PDF is built here.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { assemblePdf } from '../../../pdf-fixtures.test-helper';
import {
  BOOK_MIN_PAGES,
  BOOK_SAMPLE_PAGES,
  bookOf,
  bookUnsureOf,
  officePaperOf,
  pageClassOf,
} from '../../../pdf-kind';
import { PDF_MAX_BYTES } from '../../../pdf-open';
import { renderPdfWindows } from '../../../rasterize';
import { BUILTIN_PIPELINES } from '../../builtin';
import {
  PIPELINE_API,
  PIPELINE_ASK_PAGE_MAX,
  PIPELINE_PAGE_NUMBER_MAX,
  VISION_WORKER,
  type PictureAskInput,
  type PipelineStepRequest,
} from '../../contract';
import { checkStepResult } from '../../step-check';
import { inProcessStepJob } from '../../test-job';
import { step as routerStep } from '../pdf-router/step';
import {
  FIELDS,
  KIND,
  MAX_SIDE,
  PAGES_DEFAULT,
  PAGE_DPI,
  PICTURE_MAX_BYTES,
  donePagesOf,
  pagesOf,
  scanPagesOf,
  step,
  visionPagesOf,
} from './step';

/** Points of a sheet. */
const A4 = { w: 595.28, h: 841.89 };
const A1 = { w: 2383.94, h: 1683.78 };

/** A made-up PDF of `n` typed pages of `size`: a few lines of words on
 *  each. A page in `empty` has no content. */
function typedPdf(n: number, size = A4, empty: readonly number[] = []): Buffer {
  const pageObj = (p: number) => 4 + p * 2;
  const objs: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${Array.from({ length: n }, (_, p) => `${pageObj(p)} 0 R`).join(' ')}] /Count ${n} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  for (let p = 0; p < n; p++) {
    const lines = Array.from(
      { length: 6 },
      (_, l) =>
        `BT /F1 11 Tf 60 ${size.h - 80 - l * 16} Td (MADE-UP SPEC BOOK PAGE ${p + 1} LINE ${l + 1} THE PIPING SHALL BE TESTED) Tj ET`,
    ).join(' ');
    const content = empty.includes(p + 1) ? ' ' : lines;
    objs.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${size.w} ${size.h}] ` +
        `/Resources << /Font << /F1 3 0 R >> >> /Contents ${pageObj(p) + 1} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    );
  }
  return assemblePdf(objs);
}

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function jobOf(bytes: Buffer, helpers: Parameters<typeof inProcessStepJob>[2] = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'pdf-page-read-'));
  dirs.push(dir);
  const drawn: number[][] = [];
  const job = inProcessStepJob(bytes, dir, {
    pdfPictures: async (windows) => {
      drawn.push(windows.map((w) => w.pageNumber));
      return renderPdfWindows(bytes, windows).catch(() => windows.map(() => null));
    },
    ...helpers,
  });
  return { job, dir, drawn };
}

const request = (over: Partial<PipelineStepRequest> = {}): PipelineStepRequest => ({
  api: PIPELINE_API,
  step: 1,
  file: { name: 'book.pdf', ext: 'pdf', size: 1, sha256: '0'.repeat(64) },
  options: {},
  asks: true,
  ...over,
});

const inputs = (calls: readonly unknown[] | undefined) =>
  (calls ?? []).map((c) => {
    const call = c as { key: string; worker: string; input: PictureAskInput };
    return {
      key: call.key,
      worker: call.worker,
      picture: call.input.picture,
      page: call.input.page,
    };
  });

describe('bookOf: a long run of office pages, mostly scans or typed text', () => {
  const typed = { class: 'text' as const, size: 'a4' as const, kind: 'document' as const };
  const scan = { class: 'scan' as const, size: 'a4' as const, kind: 'scan' as const };
  type SamplePage = Parameters<typeof bookOf>[1][number];
  const sample = (n: number, page: SamplePage = typed) => Array.from({ length: n }, () => page);

  it('more than BOOK_MIN_PAGES pages of A4 text or scans is a book; so is a short file of typed or scanned text', () => {
    expect(BOOK_MIN_PAGES).toBe(20);
    expect(bookOf(21, sample(20))).toBe(true);
    expect(bookOf(1679, sample(20, { ...scan, kind: 'document' }))).toBe(true);
    expect(bookOf(null, sample(20))).toBe(false);
    // Every office PDF, whatever its size (rules 4): one typed page, seven.
    expect(bookOf(20, sample(20))).toBe(true);
    expect(bookOf(1, sample(1))).toBe(true);
    expect(bookOf(7, sample(7))).toBe(true);
  });

  it('a short file needs text pages but for a few: a short scanned drawing or ruled form stays a drawing', () => {
    // A scanned sketch or ruled form on A4 paper (kind `scan`): the drawing reader's.
    expect(bookOf(1, sample(1, scan))).toBe(false);
    expect(bookOf(3, sample(3, scan))).toBe(false);
    // Seven scanned pages, one of them a ruled table (kind `scan`): a book.
    const scannedText = { ...scan, kind: 'document' as const };
    expect(bookOf(7, [...sample(6, scannedText), scan])).toBe(true);
    // Two of four: not text but for a few (DOCUMENT_MIN_SHARE 0.75).
    expect(bookOf(4, [...sample(2, scannedText), ...sample(2, scan)])).toBe(false);
    // Over BOOK_MIN_PAGES, ruled scans past a fifth of the sample that the
    // eye did not read as tables: a scanned drawing set (M3), not a book.
    expect(bookOf(40, sample(20, scan))).toBe(false);
    expect(bookOf(40, [...sample(16, scannedText), ...sample(4, scan)])).toBe(true);
    expect(bookOf(40, [...sample(15, scannedText), ...sample(5, scan)])).toBe(false);
  });

  it('a long scan of A4 or A3 ruled sheets is a book only when the eye reads them as tables (M3)', () => {
    const scannedText = { ...scan, kind: 'document' as const };
    const axes = (iso: number) => ({ h: 0.95 - iso, v: 0.05, iso, other: 0, longMm: 15_911 });
    const eyed = (iso: number, textAreas: number, size: 'a4' | 'a3' = 'a4') => ({
      ...scan,
      size,
      eye: { axes: axes(iso), skewDeg: 0, ink: 0.08, textAreas },
    });
    // A spec book of scanned tables: one ruled page looked at, a table.
    expect(bookOf(300, [...sample(10, scannedText), eyed(0, 267), ...sample(9, scan)])).toBe(true);
    // A 30-sheet scanned A3 P&ID set: ruled sheets, not tables.
    expect(bookOf(30, sample(20, { ...scan, size: 'a3' }))).toBe(false);
    expect(bookOf(30, [eyed(0, 267, 'a3'), ...sample(19, { ...scan, size: 'a3' })])).toBe(false);
    // A scanned isometric package under ISO_MIN_SHARE: slanted lines, few text areas.
    expect(bookOf(60, [eyed(0.002, 60), ...sample(19, scan)])).toBe(false);
  });

  it('a short scan whose ruled pages the eye reads as tables is a book; slanted lines keep a drawing', () => {
    const scannedText = { ...scan, kind: 'document' as const };
    const axes = (iso: number) => ({ h: 0.95 - iso, v: 0.05, iso, other: 0, longMm: 15_911 });
    const eyed = (iso: number, textAreas: number, size: 'a4' | 'a3' = 'a4') => ({
      ...scan,
      size,
      eye: { axes: axes(iso), skewDeg: 0, ink: 0.08, textAreas },
    });
    // The made-up spec book scanned: pages 2 to 6 ruled tables, one looked at.
    const book = [scannedText, scan, scan, eyed(0, 267), scan, scan, scannedText];
    expect(bookOf(7, book)).toBe(true);
    // An isometric sketch form: slanted lines (0.02 and more).
    expect(bookOf(1, [eyed(0.02, 267)])).toBe(false);
    // Few text areas: a ruled drawing form, not a table.
    expect(bookOf(1, [eyed(0, 60)])).toBe(false);
    // On A3: never judged a table by its lines.
    expect(bookOf(1, [eyed(0, 267, 'a3')])).toBe(false);
    // No eye at all: not known to be a table.
    expect(bookOf(2, [scan, scan])).toBe(false);
  });

  it('large sheets past a fifth of the sample, a P&ID or an isometric make a drawing set', () => {
    const large: SamplePage = { class: 'scan', size: 'a1' };
    // One fold-out sheet in a spec book: still a book.
    expect(bookOf(40, [...sample(19), large])).toBe(true);
    expect(bookOf(40, [...sample(15), ...sample(5, large)])).toBe(false);
    expect(bookOf(40, [...sample(19), { class: 'vector_text', size: 'a3', kind: 'pid' }])).toBe(
      false,
    );
    expect(bookOf(40, [...sample(19), { ...scan, kind: 'isometric' }])).toBe(false);
  });

  it("an OCR'd A4 scan is a typed page; a drawing scan stays ruled (rules 6)", () => {
    const ocr = { class: 'scan_hidden_text' as const, size: 'a4' as const, kind: 'scan' as const };
    const drawn = { class: 'vector_text' as const, size: 'a4' as const, kind: 'unsure' as const };
    // Shaped as a real spec addendum (made-up pages, its counts): 602 OCR'd
    // scans the eye's few looks made kind `scan`, 67 drawn tables with a text
    // layer, 10 typed pages, 3 not read, all A4.
    const book2: SamplePage[] = [
      ...sample(3, {}),
      ...sample(67, drawn),
      ...sample(599, ocr),
      ...sample(3, { ...ocr, kind: 'document' }),
      ...sample(10),
    ];
    expect(book2).toHaveLength(682);
    expect(bookOf(682, book2)).toBe(true);
    // A long scanned drawing set, kept a drawing: no text layer (class
    // `scan`) on A4 paper, or a text layer of tags on A3 sheets.
    expect(bookOf(60, sample(60, scan))).toBe(false);
    expect(bookOf(60, sample(60, { ...ocr, size: 'a3' }))).toBe(false);
    // A short tag-only text layer is no usable text layer: class `scan`.
    expect(pageClassOf({ chars: 12, hiddenShare: 1, imageCover: 1, segments: 0 })).toBe('scan');
    // A P&ID or an isometric page keeps a drawing set, OCR'd or not.
    expect(bookOf(60, [...sample(59, ocr), { ...ocr, kind: 'isometric' }])).toBe(false);
  });

  it("the table check still takes the OCR'd pages the eye read (audit 1): a book under rules 5 stays one", () => {
    const ocr = { class: 'scan_hidden_text' as const, size: 'a4' as const, kind: 'scan' as const };
    const scan = { class: 'scan' as const, size: 'a4' as const, kind: 'scan' as const };
    const axes = { h: 0.95, v: 0.05, iso: 0, other: 0, longMm: 15_911 };
    const table = { ...ocr, eye: { axes, skewDeg: 0, ink: 0.08, textAreas: 267 } };
    // A long scanned spec: 3 OCR'd table pages the eye read, 30% class
    // `scan` pages (blank backs, photos), the rest OCR'd text.
    const spec: SamplePage[] = [...sample(3, table), ...sample(6, scan), ...sample(11, ocr)];
    expect(bookOf(300, spec)).toBe(true);
    // The same with the eye's pages a drawing form (slanted lines): no book.
    const form = { ...table, eye: { ...table.eye, axes: { ...axes, h: 0.93, iso: 0.02 } } };
    expect(bookOf(300, [...sample(3, form), ...sample(6, scan), ...sample(11, ocr)])).toBe(false);
  });

  it("an eye page that leans on the isometric axes ends the OCR'd page exemption of a long file (rules 6, BOOK_ISO_MAX)", () => {
    const ocr = { class: 'scan_hidden_text' as const, size: 'a4' as const, kind: 'scan' as const };
    const eyed = <P extends SamplePage>(p: P, iso: number, other: number, textAreas: number) => ({
      ...p,
      eye: {
        axes: { h: 0.9 - iso - other, v: 0.1, iso, other, longMm: 9_000 },
        skewDeg: 0,
        ink: 0.08,
        textAreas,
      },
    });
    // Only this case needs the lean test: a 24-page pack of OCR'd sketch
    // forms on A4 paper, its bench numbers (the eye's 3 pages lean 0.025 to
    // 0.036). Every page of kind `scan` is ruled, as under rules 5: no book.
    const sketches: SamplePage[] = [
      eyed(ocr, 0.036, 0.024, 412),
      ...sample(10, ocr),
      eyed(ocr, 0.036, 0.024, 412),
      ...sample(11, ocr),
      eyed(ocr, 0.025, 0.532, 244),
    ];
    expect(bookOf(24, sketches)).toBe(false);
    // The same pages with no lean: the OCR'd pages are typed pages, a book.
    const level = sketches.map((p) => (p.eye ? eyed(ocr, 0, p.eye.axes.other, 412) : p));
    expect(bookOf(24, level)).toBe(true);
    // The edge (the eye gives 3 decimals): 0.010 and 0.009 keep the
    // exemption, 0.011 ends it.
    const pack = (iso: number) => [eyed(ocr, iso, 0.03, 400), ...sample(23, ocr)];
    expect(bookOf(24, pack(0.009))).toBe(true);
    expect(bookOf(24, pack(0.01))).toBe(true);
    expect(bookOf(24, pack(0.011))).toBe(false);
    // These pass without the lean test too (rules 6 before step A): office
    // books, the eye's pages 0.000, OCR'd or not, and a scanned table spec.
    const typedScan = { class: 'scan' as const, size: 'a4' as const, kind: 'document' as const };
    for (const p of [typedScan, { ...typedScan, class: 'scan_hidden_text' as const }]) {
      expect(bookOf(24, [eyed(p, 0, 0, 27), ...sample(22, p), eyed(p, 0, 0, 2)])).toBe(true);
    }
    expect(bookOf(30, [eyed(ocr, 0, 0, 276), ...sample(28, ocr), eyed(ocr, 0, 0, 296)])).toBe(true);
  });

  it('a leaning eye page sends a file back to the rules-5 count, never further (rules 6 holds rules 5)', () => {
    const sketch = {
      ...scan,
      eye: {
        axes: { h: 0.6, v: 0.34, iso: 0.03, other: 0.03, longMm: 9_000 },
        skewDeg: 0,
        ink: 0.08,
        textAreas: 380,
      },
    };
    // A typed report of 10 pages with one scanned sketch insert: a book by
    // its typed pages (the short branch has no lean test).
    expect(bookOf(10, [...sample(9), sketch])).toBe(true);
    // A long typed report with a few scanned sketch inserts, under a fifth
    // of the pages: a book, as under rules 5.
    expect(bookOf(60, [...sample(17), ...sample(3, sketch)])).toBe(true);
    // A short scan of typed and leaning ruled pages: the decider is asked, as under rules 5.
    const typedScan = { ...scan, kind: 'document' as const };
    expect(bookUnsureOf(4, [typedScan, typedScan, sketch, sketch])).toBe(true);
  });

  it('mostly: at least 80% scans or typed text; a sample with no page read is no book', () => {
    const drawn = {
      class: 'vector_no_text' as const,
      size: 'a4' as const,
      kind: 'other_drawing' as const,
    };
    expect(bookOf(40, [...sample(16), ...sample(4, drawn)])).toBe(true);
    expect(bookOf(40, [...sample(15), ...sample(5, drawn)])).toBe(false);
    expect(bookOf(40, [{}, {}])).toBe(false);
  });
});

describe('the router names a book', () => {
  it('a 25-page typed A4 file is a book, with no ask and no facts', async () => {
    const pdf = typedPdf(BOOK_MIN_PAGES + 5);
    const { job } = jobOf(pdf);
    const r = await routerStep(request(), job);
    expect(r).toEqual({ status: 'ok', kind: 'book' });
    expect(checkStepResult(r)).toMatchObject({ ok: true });
  });

  it('a file past the size pdfjs opens is a book, with no page read', async () => {
    const { job } = jobOf(Buffer.from('not read'), {
      pdfPageCount: async () => {
        throw new Error('no page count is read');
      },
    });
    const big = request({
      file: { name: 'b.pdf', ext: 'pdf', size: PDF_MAX_BYTES + 1, sha256: '0'.repeat(64) },
    });
    expect(await routerStep(big, job)).toEqual({ status: 'ok', kind: 'book' });
  });

  it('a short typed file is a book too (rules 4); a long set of large sheets takes the page rules', async () => {
    for (const n of [1, 7, BOOK_MIN_PAGES]) {
      const short = await routerStep(request(), jobOf(typedPdf(n)).job);
      expect(short, `${n} pages`).toEqual({ status: 'ok', kind: 'book' });
    }
    const large = await routerStep(request(), jobOf(typedPdf(BOOK_MIN_PAGES + 2, A1)).job);
    expect(large.kind).not.toBe('book');
    expect(BOOK_SAMPLE_PAGES).toBe(20);
  });
});

describe('the router: an ambiguous short scan, and a table, by the decider', () => {
  const scannedText = { class: 'scan' as const, size: 'a4' as const, kind: 'document' as const };
  const ruled = { class: 'scan' as const, size: 'a4' as const, kind: 'scan' as const };
  const answer = (kind: string, used = true) => ({
    ok: true as const,
    output: { kind, confidence: 0.9, model: 'made-up', mode: 'live', used },
  });

  it("a short scan of text and ruled pages is the decider's; text only, or ruled only, is not", () => {
    expect(bookUnsureOf(4, [scannedText, scannedText, ruled, ruled])).toBe(true);
    // Text but for a few: a book by the rules, no ask.
    expect(bookUnsureOf(7, [...Array(6).fill(scannedText), ruled])).toBe(false);
    // Ruled only (a scanned sketch or form): the drawing reader's, no ask.
    expect(bookUnsureOf(3, [ruled, ruled, ruled])).toBe(false);
    // A long file of typed letters and forms past a fifth of its pages: no
    // book by the long rule, so the decider is asked too (a QA dossier).
    expect(bookUnsureOf(300, [...Array(6).fill(scannedText), ...Array(4).fill(ruled)])).toBe(true);
    // A long file the long rule names a book: no ask.
    expect(bookUnsureOf(300, [...Array(9).fill(scannedText), ruled])).toBe(false);
    // A long scanned set of large sheets with a cover page: no office pages, no ask.
    expect(
      bookUnsureOf(300, [
        { ...scannedText, size: 'a1' },
        ...Array(9).fill({ ...ruled, size: 'a1' }),
      ]),
    ).toBe(false);
  });

  it('the decider: table or document makes a mixed scan a book, a drawing kind keeps it a drawing', async () => {
    const two = (kind: string, used = true) =>
      routerStep(
        request({ step: 2, answers: [answer(kind, used)], state: { mixedScanKind: 'scan' } }),
        jobOf(typedPdf(1)).job,
      );
    expect((await two('table')).kind).toBe('book');
    expect((await two('document')).kind).toBe('book');
    expect((await two('isometric')).kind).toBe('scan');
    // A shadow answer is not used: the rules' kind stands.
    expect((await two('table', false)).kind).toBe('scan');
  });

  it('an unsure file the decider calls a table of rows is a book; a drawing kind stays', async () => {
    const two = (kind: string, state?: Record<string, unknown>) =>
      routerStep(
        request({ step: 2, answers: [answer(kind)], ...(state ? { state } : {}) }),
        jobOf(typedPdf(1)).job,
      );
    expect((await two('table')).kind).toBe('book');
    expect((await two('pfd')).kind).toBe('pfd');
    // A document on drawing sheets: it keeps its database, the drawing reader's.
    expect((await two('document')).kind).toBe('unsure');
    // A document on office paper (a typed manual whose first pages hold
    // charts): every office PDF is a book (M2).
    expect((await two('document', { officePaper: true })).kind).toBe('book');
    expect((await two('pfd', { officePaper: true })).kind).toBe('pfd');
  });

  it('office paper: BOOK_MIN_SHARE of the pages read on A4, Letter or A3', () => {
    expect(officePaperOf([{ class: 'vector_text', size: 'a4' }])).toBe(true);
    expect(officePaperOf([{ class: 'vector_text', size: 'a1' }])).toBe(false);
    expect(officePaperOf([])).toBe(false);
  });
});

describe('the step of pdf-page-read', () => {
  it('asks once a page for the marked pages of its window, keyed page-N of the original file', async () => {
    const pdf = typedPdf(5);
    const { job, dir, drawn } = jobOf(pdf);
    // The window holds pages 11 to 15 of the file; 12 and 14 are marked,
    // 3 and 30 are in other windows.
    const r = await step(
      request({
        kind: KIND,
        pageFrom: 11,
        pageTo: 15,
        pagesTotal: 40,
        state: { visionPages: [30, 14, 3, 12, 12] },
      }),
      job,
    );
    expect(r.status).toBe('ok');
    expect(drawn).toEqual([[2, 4]]);
    expect(inputs(r.calls)).toEqual([
      { key: 'page-12', worker: VISION_WORKER, picture: 'page-12.png', page: 12 },
      { key: 'page-14', worker: VISION_WORKER, picture: 'page-14.png', page: 14 },
    ]);
    for (const c of r.calls ?? []) {
      expect((c as { input: PictureAskInput }).input.fields).toEqual(FIELDS);
    }
    expect(readFileSync(path.join(dir, 'page-12.png')).subarray(1, 4).toString()).toBe('PNG');
    expect(checkStepResult(r)).toMatchObject({ ok: true });
    expect(BUILTIN_PIPELINES.find((p) => p.id === 'pdf-page-read')?.produces).toMatchObject({
      pages: true,
    });
  });

  it('a whole file (no window): its own page count; the option caps the marked pages from the first', async () => {
    const { job, drawn } = jobOf(typedPdf(4));
    const r = await step(
      request({ kind: KIND, options: { pages: 2 }, state: { visionPages: [4, 2, 3] } }),
      job,
    );
    expect(inputs(r.calls).map((c) => c.key)).toEqual(['page-2', 'page-3']);
    expect(drawn).toEqual([[2, 3]]);
    // The marked page past the option is said, not cut in silence.
    expect(r.warnings).toEqual([
      '1 marked pages of this window are past the option pages (2), and are not read.',
    ]);
  });

  it('a page put in sideways is drawn upright, the others as they are', async () => {
    const turns: unknown[] = [];
    const { job } = jobOf(typedPdf(3), {
      pdfPictures: async (windows) => {
        turns.push(...windows.map((w) => [w.pageNumber, w.turn]));
        return windows.map(() => null);
      },
    });
    const state = { visionPages: [1, 2, 3], pageTurns: { '1': 90, '2': 270, '3': 45 } };
    await step(request({ kind: KIND, state }), job);
    expect(turns).toEqual([
      [1, 90],
      [2, 270],
      [3, undefined],
    ]);
  });

  it('a page done is not drawn or asked; the option still counts it, so a run again reaches no further', async () => {
    const { job, drawn } = jobOf(typedPdf(4));
    const r = await step(
      request({
        kind: KIND,
        options: { pages: 2 },
        state: { visionPages: [4, 2, 3], donePages: [2, 'x', 0] },
      }),
      job,
    );
    expect(inputs(r.calls).map((c) => c.key)).toEqual(['page-3']);
    expect(drawn).toEqual([[3]]);
    expect([...donePagesOf({ donePages: [5, 5, -1, 2.5] })]).toEqual([5]);
  });

  it('another kind, or no marked page in the window, asks nothing', async () => {
    const { job, drawn } = jobOf(typedPdf(2));
    expect(await step(request({ kind: 'document', state: { visionPages: [1] } }), job)).toEqual({
      status: 'not_mine',
    });
    expect(
      await step(request({ kind: KIND, pageFrom: 1, pageTo: 2, state: { visionPages: [9] } }), job),
    ).toEqual({
      status: 'ok',
      calls: [],
    });
    expect(await step(request({ kind: KIND, pageFrom: 1, pageTo: 2 }), job)).toEqual({
      status: 'ok',
      calls: [],
    });
    expect(drawn).toEqual([]);
  });

  it('reads the office pages the core names in a PDF drawing too (M4)', async () => {
    const { job, drawn } = jobOf(typedPdf(2));
    const out = await step(
      request({ kind: 'scan', pageFrom: 1, pageTo: 2, state: { visionPages: [2] } }),
      job,
    );
    expect(out.status).toBe('ok');
    expect(drawn).toEqual([[2]]);
  });

  it('a blank page is not read; a page that cannot be drawn ends the run failed, asking nothing', async () => {
    const blank = await step(
      request({ kind: KIND, pageFrom: 1, pageTo: 3, state: { visionPages: [1, 2] } }),
      jobOf(typedPdf(3, A4, [2])).job,
    );
    expect(inputs(blank.calls).map((c) => c.key)).toEqual(['page-1']);
    expect(blank.warnings).toEqual(['Page 2 is blank, and is not read.']);
    const { job } = jobOf(typedPdf(2), { pdfPictures: async (w) => w.map(() => null) });
    expect(
      await step(request({ kind: KIND, pageFrom: 1, pageTo: 2, state: { visionPages: [2] } }), job),
    ).toEqual({
      status: 'failed',
      warnings: ['Page 2 could not be drawn.'],
    });
  });

  it('reads the marked pages and the option with care', () => {
    expect(
      visionPagesOf({
        visionPages: [3, 1, 3, 0, -1, 1.5, 'x', 12_000, PIPELINE_PAGE_NUMBER_MAX + 1],
      }),
      // A page past 10,000 of a longer book is a page like any (L2).
    ).toEqual([1, 3, 12_000]);
    expect(visionPagesOf(null)).toEqual([]);
    expect(pagesOf({})).toBe(PAGES_DEFAULT);
    expect(pagesOf({ pages: 0 })).toBe(1);
    expect(pagesOf({ pages: 1e9 })).toBe(PIPELINE_ASK_PAGE_MAX);
  });

  it('a page OCR read badly goes as a one-page PDF too, in what the pictures leave', async () => {
    const pdf = typedPdf(4);
    const cut: number[] = [];
    const { job, dir } = jobOf(pdf, {
      // The window's page 2 (page 12 of the file) as a one-page PDF; page 3
      // (13) cannot be cut.
      pdfPageCut: async (page, file) => {
        cut.push(page);
        if (page === 3) return null;
        const bytes = Buffer.from('%PDF-1.4 page ' + page);
        writeFileSync(path.join(dir, file), bytes);
        return { bytes: bytes.length };
      },
    });
    const r = await step(
      request({
        kind: KIND,
        pageFrom: 11,
        pageTo: 14,
        pagesTotal: 40,
        state: { visionPages: [11, 12, 13], scanPages: [12, 13, 30] },
      }),
      job,
    );
    expect(cut).toEqual([2, 3]);
    const pdfs = (r.calls ?? []).map((c) => (c as { input: PictureAskInput }).input.pdf);
    // Page 11 is not a scanned page (vision); 12 has its PDF; 13 could not
    // be cut: not asked (no vision backup), said so.
    expect(pdfs).toEqual([undefined, 'page-12.pdf']);
    expect(r.warnings).toEqual([
      "Pages 13 could not be cut for the Scan reader (or the run's time ended before their cut, or they are past the window's answer budget), and are not read; read the file again for a page the time left out.",
    ]);
    expect(readFileSync(path.join(dir, 'page-12.pdf')).toString()).toBe('%PDF-1.4 page 2');
    expect(checkStepResult(r)).toMatchObject({ ok: true });
  });

  it('a PDF past what the pictures leave of the budget is not sent; the page is not asked', async () => {
    const { job, dir } = jobOf(typedPdf(2), {
      pdfPageCut: async (_page, file) => {
        writeFileSync(path.join(dir, file), Buffer.from('%PDF-1.4'));
        return { bytes: 11 * 1024 * 1024 };
      },
    });
    const r = await step(
      request({ kind: KIND, pageFrom: 1, pageTo: 2, state: { visionPages: [1], scanPages: [1] } }),
      job,
    );
    expect(r.calls).toEqual([]);
    expect(r.warnings?.[0]).toMatch(/^Pages 1 could not be cut/);
  });

  it("past the job's time no cut is started: the pages left are unread, said so, and the window ends ok", async () => {
    const cut: number[] = [];
    const made = jobOf(typedPdf(4), {
      // The cut of a large sheet takes seconds: the job's time passes in
      // the first one.
      pdfPageCut: async (page, file) => {
        cut.push(page);
        writeFileSync(path.join(made.dir, file), '%PDF-1.4');
        (made.job as { deadline: number }).deadline = Date.now() - 1;
        return { bytes: 8 };
      },
    });
    const r = await step(
      request({
        kind: KIND,
        pageFrom: 1,
        pageTo: 4,
        // Page 4 is not a scanned page: it has no cut, and is asked.
        state: { visionPages: [1, 2, 3, 4], scanPages: [1, 2, 3] },
      }),
      made.job,
    );
    expect(cut).toEqual([1]);
    expect(r.status).toBe('ok');
    expect(inputs(r.calls).map((c) => c.key)).toEqual(['page-1', 'page-4']);
    expect((r.calls ?? []).map((c) => (c as { input: PictureAskInput }).input.pdf)).toEqual([
      'page-1.pdf',
      undefined,
    ]);
    expect(r.warnings).toEqual([
      "Pages 2, 3 could not be cut for the Scan reader (or the run's time ended before their cut, or they are past the window's answer budget), and are not read; read the file again for a page the time left out.",
    ]);
    // A page with no cut has no picture in the job's folder.
    expect(existsSync(path.join(made.dir, 'page-1.png'))).toBe(true);
    expect(existsSync(path.join(made.dir, 'page-2.png'))).toBe(false);
    expect(checkStepResult(r)).toMatchObject({ ok: true });
  });

  it('the pages not sent are said in page order, whatever the reason', async () => {
    const { job, dir } = jobOf(typedPdf(3), {
      // Page 1's cut is past what one ask may send; page 2 has no cut.
      pdfPageCut: async (page, file) => {
        if (page === 2) return null;
        writeFileSync(path.join(dir, file), '%PDF-1.4');
        return { bytes: page === 1 ? 11 * 1024 * 1024 : 8 };
      },
    });
    const r = await step(
      request({
        kind: KIND,
        pageFrom: 1,
        pageTo: 3,
        state: { visionPages: [1, 2, 3], scanPages: [1, 2, 3] },
      }),
      job,
    );
    expect(inputs(r.calls).map((c) => c.key)).toEqual(['page-3']);
    expect(r.warnings).toEqual([
      "Pages 1, 2 could not be cut for the Scan reader (or the run's time ended before their cut, or they are past the window's answer budget), and are not read; read the file again for a page the time left out.",
    ]);
    // Page 2 has no cut: its picture is not written (it may be without its
    // scan). Page 1 had a cut, so its picture was written before its PDF
    // was found too large.
    expect(existsSync(path.join(dir, 'page-2.png'))).toBe(false);
    expect(existsSync(path.join(dir, 'page-1.png'))).toBe(true);
  });

  // The job's cut of a scanned page comes with a picture of its own when
  // the cut held an image past the cap of the draw (`job.pdfPageCut`:
  // server/parser/src/pipeline-job.ts, on real pages in
  // server/parser/src/pdf-split.cap.test.ts). Here the cut and its picture
  // are stand-ins: what the step does with them.
  describe('a scanned page whose cut held an image past the cap of the draw', () => {
    /** The picture the step drew for a page before this rule: the body's
     *  page, by the window written out here, so a change of the step's
     *  window fails this test. */
    const before = async (pdf: Buffer, pageNumber: number) =>
      (
        await renderPdfWindows(pdf, [
          {
            pageNumber,
            scale: 200 / 72,
            maxSide: 4000,
            maxBytes: 4 * 1024 * 1024,
            largeImages: true,
          },
        ])
      )[0]!.png;
    /** A job whose cut of the window pages in `past` held such an image,
     *  and whose picture of that cut is `again` (null: the cut or its
     *  picture could not be drawn, so there is no cut). */
    const jobWith = (pdf: Buffer, past: readonly number[], again: Buffer | null | 'blank') => {
      const cut: number[] = [];
      const made = jobOf(pdf, {
        pdfPageCut: async (page, file, window) => {
          cut.push(page);
          expect(window).toEqual({
            pageNumber: 1,
            scale: PAGE_DPI / 72,
            maxSide: MAX_SIDE,
            maxBytes: PICTURE_MAX_BYTES,
            largeImages: true,
          });
          writeFileSync(path.join(made.dir, file), `%PDF-1.4 the cut of page ${page}`);
          if (!past.includes(page)) return { bytes: 30 };
          if (again === null) return null;
          const size = { widthPx: 10, heightPx: 10, scale: 1, widthMm: 5, heightMm: 5 };
          return again === 'blank'
            ? { bytes: 30, picture: { png: Buffer.from('white'), ...size, blank: true as const } }
            : { bytes: 30, picture: { png: again, ...size } };
        },
      });
      return { ...made, cut };
    };
    const scanned = (visionPages: number[]) =>
      request({
        kind: KIND,
        pageFrom: 1,
        pageTo: 3,
        state: { visionPages, scanPages: visionPages },
      });
    const pictureOf = (dir: string, n: number) => readFileSync(path.join(dir, `page-${n}.png`));

    it('the pipeline version and the fields, which the ask hash holds, are as they were', () => {
      expect(BUILTIN_PIPELINES.find((p) => p.id === 'pdf-page-read')?.version).toBe('1.3.0');
      expect(FIELDS).toEqual([
        {
          name: 'Text',
          hint: 'all the text of the page as it is written, line by line; a table one row a line, its cells split by " | "; a figure: its labels and a one-line description',
        },
      ]);
      expect([PAGE_DPI, MAX_SIDE, PICTURE_MAX_BYTES]).toEqual([200, 4000, 4 * 1024 * 1024]);
    });

    it('a page with no such image keeps its picture byte for byte', async () => {
      const pdf = typedPdf(3);
      const { job, dir, cut } = jobWith(pdf, [], Buffer.from('never'));
      const r = await step(scanned([1, 2]), job);
      expect(cut).toEqual([1, 2]);
      expect(inputs(r.calls).map((c) => c.picture)).toEqual(['page-1.png', 'page-2.png']);
      for (const n of [1, 2]) expect(pictureOf(dir, n).equals(await before(pdf, n))).toBe(true);
      expect(r.warnings).toBeUndefined();
    });

    it('such a page has the picture of its cut; the other pages keep their pictures', async () => {
      const pdf = typedPdf(3);
      const again = Buffer.from('\x89PNG the picture of the cut, with the scan', 'latin1');
      const { job, dir } = jobWith(pdf, [2], again);
      const r = await step(scanned([1, 2, 3]), job);
      expect(pictureOf(dir, 2).equals(again)).toBe(true);
      for (const n of [1, 3]) expect(pictureOf(dir, n).equals(await before(pdf, n))).toBe(true);
      expect((r.calls ?? []).map((c) => (c as { input: PictureAskInput }).input.pdf)).toEqual([
        'page-1.pdf',
        'page-2.pdf',
        'page-3.pdf',
      ]);
      expect(r.warnings).toBeUndefined();
      expect(checkStepResult(r)).toMatchObject({ ok: true });
    });

    it('a page that drew white without the image is read from the picture of its cut (a scan alone)', async () => {
      // Page 2 of the body has no content: its picture is white, as that
      // of a page whose only mark is an image pdfjs left out.
      const again = Buffer.from('\x89PNG the scan', 'latin1');
      const { job, dir } = jobWith(typedPdf(3, A4, [2]), [2], again);
      const r = await step(scanned([1, 2]), job);
      expect(inputs(r.calls).map((c) => c.key)).toEqual(['page-1', 'page-2']);
      expect(pictureOf(dir, 2).equals(again)).toBe(true);
      expect(r.warnings).toBeUndefined();
      // The cut drawn white too: the page is blank, and is not read.
      const white = jobWith(typedPdf(3, A4, [2]), [2], 'blank');
      const w = await step(scanned([1, 2]), white.job);
      expect(inputs(w.calls).map((c) => c.key)).toEqual(['page-1']);
      expect(w.warnings).toEqual(['Page 2 is blank, and is not read.']);
    });

    it('with no picture of such a cut the page is unread, said so, and the others are asked', async () => {
      // Page 2 has typed lines: its picture without the image is not white
      // (a stamp), and must never be the read. Page 3 is white without it.
      const { job } = jobWith(typedPdf(3, A4, [3]), [2, 3], null);
      const r = await step(scanned([1, 2, 3]), job);
      expect(r.status).toBe('ok');
      expect(inputs(r.calls).map((c) => c.key)).toEqual(['page-1']);
      expect(r.warnings).toEqual([
        "Pages 2, 3 could not be cut for the Scan reader (or the run's time ended before their cut, or they are past the window's answer budget), and are not read; read the file again for a page the time left out.",
      ]);
      expect(checkStepResult(r)).toMatchObject({ ok: true });
    });

    it('a page that is not scanned is not cut, and keeps its picture', async () => {
      const pdf = typedPdf(2);
      const { job, dir, cut } = jobWith(pdf, [1, 2], Buffer.from('never'));
      const r = await step(
        request({ kind: KIND, pageFrom: 1, pageTo: 2, state: { visionPages: [1] } }),
        job,
      );
      expect(cut).toEqual([]);
      expect(inputs(r.calls).map((c) => c.key)).toEqual(['page-1']);
      expect(pictureOf(dir, 1).equals(await before(pdf, 1))).toBe(true);
    });
  });

  it('reads the Scan reader pages with care', () => {
    expect([...scanPagesOf({ scanPages: [3, 1, 0, -2, 1.5, 'x', 3] })]).toEqual([3, 1]);
    expect(scanPagesOf(null).size).toBe(0);
  });
});
