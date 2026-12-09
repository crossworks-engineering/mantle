/**
 * The step of the Agent `pdf-doclang-read` (docs/pipelines.md, "The DocLang
 * Agent"), on made-up Letter pages drawn by the real pdfjs in this process
 * (the parser draws them in its child): one DocLang ask a page from page 1,
 * no field, the page cap with its warning, the kinds it takes, a blank page
 * left out. No parser, no model. No client file: every PDF is built here.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { assemblePdf } from '../../../pdf-fixtures.test-helper';
import { renderPdfWindows, type PageWindow } from '../../../rasterize';
import { BUILTIN_PIPELINES, asksMaxOf } from '../../builtin';
import {
  DOCLANG_WORKER,
  PIPELINE_API,
  PIPELINE_ASK_PAGE_MAX,
  PIPELINE_PICTURES_MAX_BYTES,
  type PictureAskInput,
  type PipelineStepRequest,
} from '../../contract';
import { checkStepResult } from '../../step-check';
import { inProcessStepJob } from '../../test-job';
import { KINDS, MAX_SIDE, PAGES_MAX, PAGE_DPI, PAGE_SHARE_BYTES, pagesOf, step } from './step';

/** A US Letter page in points, and a made-up report of `n` pages. A page
 *  in `empty` has no content at all. */
const LETTER = { w: 612, h: 792 };
function reportPdf(n: number, empty: readonly number[] = []): Buffer {
  const pageObj = (p: number) => 4 + p * 2;
  const objs: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${Array.from({ length: n }, (_, p) => `${pageObj(p)} 0 R`).join(' ')}] /Count ${n} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  for (let p = 0; p < n; p++) {
    const content = empty.includes(p + 1)
      ? ' '
      : `BT /F1 14 Tf 72 720 Td (MADE-UP PUMP REPORT PAGE ${p + 1}) Tj ET ` +
        `BT /F1 10 Tf 72 680 Td (The pump ran for four hours.) Tj ET`;
    objs.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${LETTER.w} ${LETTER.h}] ` +
        `/Resources << /Font << /F1 3 0 R >> >> /Contents ${pageObj(p) + 1} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    );
  }
  return assemblePdf(objs);
}

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A job on `bytes` that draws with the real pdfjs, and keeps what it was
 *  asked to draw. */
function jobOf(bytes: Buffer) {
  const dir = mkdtempSync(path.join(tmpdir(), 'pdf-doclang-read-'));
  dirs.push(dir);
  const drawn: (readonly PageWindow[])[] = [];
  const job = inProcessStepJob(bytes, dir, {
    pdfPictures: async (windows) => {
      drawn.push(windows);
      return renderPdfWindows(bytes, windows).catch(() => windows.map(() => null));
    },
  });
  return { job, dir, drawn };
}

const request = (
  kind: string | undefined,
  options: Record<string, unknown> = {},
  ext = 'pdf',
): PipelineStepRequest => ({
  api: PIPELINE_API,
  step: 1,
  file: { name: `file.${ext}`, ext, size: 1, sha256: '0'.repeat(64) },
  options,
  asks: true,
  ...(kind !== undefined ? { kind } : {}),
});

const asks = (calls: readonly unknown[] | undefined) =>
  (calls ?? []).map((c) => {
    const call = c as { key: string; worker: string; input: PictureAskInput };
    return { key: call.key, worker: call.worker, ...call.input };
  });

describe('the step of pdf-doclang-read', () => {
  it('one DocLang ask a page from page 1, in order: no field, its page, its picture', async () => {
    const { job, dir, drawn } = jobOf(reportPdf(2));
    const result = await step(request('book'), job);
    expect(result.status).toBe('ok');
    expect(result.warnings).toBeUndefined();
    expect(asks(result.calls)).toEqual([
      { key: 'page-1', worker: DOCLANG_WORKER, picture: 'page-1.png', fields: [], page: 1 },
      { key: 'page-2', worker: DOCLANG_WORKER, picture: 'page-2.png', fields: [], page: 2 },
    ]);
    // 144 dots an inch, a scan drawn (large images), the budget share.
    expect(drawn).toHaveLength(1);
    expect(drawn[0]).toMatchObject([
      {
        pageNumber: 1,
        scale: PAGE_DPI / 72,
        maxSide: MAX_SIDE,
        maxBytes: PAGE_SHARE_BYTES,
        largeImages: true,
      },
      {
        pageNumber: 2,
        scale: PAGE_DPI / 72,
        maxSide: MAX_SIDE,
        maxBytes: PAGE_SHARE_BYTES,
        largeImages: true,
      },
    ]);
    // A Letter page at 144 dpi is 1224 x 1584, a PNG in the job folder.
    const png = readFileSync(path.join(dir, 'page-1.png'));
    expect(png.readUInt32BE(16)).toBe(1224);
    expect(png.readUInt32BE(20)).toBe(1584);
    expect(checkStepResult(JSON.parse(JSON.stringify(result))).ok).toBe(true);
  });

  it('not mine: another kind, no kind, another type', async () => {
    const bytes = reportPdf(1);
    for (const req of [request('document'), request(undefined), request('book', {}, 'tif')]) {
      const { job, drawn } = jobOf(bytes);
      expect(await step(req, job)).toEqual({ status: 'not_mine' });
      expect(drawn).toHaveLength(0);
    }
  });

  it('the option pages caps the asks from page 1; the pages past it are named in a warning', async () => {
    const { job } = jobOf(reportPdf(4));
    const result = await step(request('unsure', { pages: 2 }), job);
    expect(asks(result.calls).map((a) => a.key)).toEqual(['page-1', 'page-2']);
    expect(result.warnings).toEqual([
      'Pages 3 to 4 are past the pages option (2): this run does not read them.',
    ]);
  });

  it('a blank page is never asked: a warning says so', async () => {
    const { job } = jobOf(reportPdf(2, [2]));
    const result = await step(request('book'), job);
    expect(asks(result.calls).map((a) => a.key)).toEqual(['page-1']);
    expect(result.warnings).toEqual(['The picture of page 2 is blank, and is not read.']);
  });

  it('a page still past the budget is not asked, and a warning names it', async () => {
    const n = 24;
    const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(3 * 1024 * 1024)]);
    const dir = mkdtempSync(path.join(tmpdir(), 'pdf-doclang-read-'));
    dirs.push(dir);
    const job = inProcessStepJob(reportPdf(n), dir, {
      pdfPictures: async (windows) =>
        windows.map(() => ({
          png: big,
          widthPx: 1,
          heightPx: 1,
          scale: 2,
          widthMm: 1,
          heightMm: 1,
        })),
    });
    const result = await step(request('book'), job);
    const fit = Math.floor(PIPELINE_PICTURES_MAX_BYTES / big.length);
    expect(asks(result.calls)).toHaveLength(fit);
    expect(asks(result.calls)[0]!.picture).toBe('page-1.jpg');
    expect(result.warnings).toHaveLength(n - fit);
    expect(result.warnings![0]).toBe(
      `The picture of page ${fit + 1} is over 4 MB or past the budget of the run, and is not read.`,
    );
  });

  it('a file pdfjs cannot open fails, and nothing is asked', async () => {
    const { job } = jobOf(Buffer.from('%PDF-1.4 not a pdf'));
    expect(await step(request('book'), job)).toEqual({
      status: 'failed',
      warnings: ['The file could not be opened.'],
    });
  });

  it('a window of a mixed book: the named pages in it, keyed by their page in the file', async () => {
    // The window is pages 3 to 5 of the file: its PDF holds those 3 pages.
    const { job, drawn } = jobOf(reportPdf(3));
    const result = await step(
      { ...request('book'), pageFrom: 3, pageTo: 5, state: { doclangPages: [1, 3, 5, 9] } },
      job,
    );
    expect(result.status).toBe('ok');
    expect(asks(result.calls).map((a) => [a.key, a.page, a.picture])).toEqual([
      ['page-3', 3, 'page-3.png'],
      ['page-5', 5, 'page-5.png'],
    ]);
    expect(drawn[0]!.map((w) => w.pageNumber)).toEqual([1, 3]);
    // A window with no named page asks nothing and draws nothing.
    const none = jobOf(reportPdf(2));
    const empty = await step(
      { ...request('book'), pageFrom: 6, pageTo: 7, state: { doclangPages: [1] } },
      none.job,
    );
    expect(empty).toEqual({ status: 'ok', calls: [] });
    expect(none.drawn).toHaveLength(0);
  });

  it("its kinds and caps are the manifest's", () => {
    const agent = BUILTIN_PIPELINES.find((p) => p.id === 'pdf-doclang-read')!;
    expect(agent.match.kind).toEqual(KINDS);
    // A mixed book reads every page not blank: the page cap of an ask; the
    // option still caps a run of any other file.
    expect(asksMaxOf(agent)).toBe(PIPELINE_ASK_PAGE_MAX);
    expect(PAGES_MAX * PAGE_SHARE_BYTES).toBeLessThanOrEqual(PIPELINE_PICTURES_MAX_BYTES);
    const pages = agent.options!.pages!;
    expect(pages.type === 'number' && [pages.default, pages.max]).toEqual([PAGES_MAX, PAGES_MAX]);
    expect(pagesOf({})).toBe(PAGES_MAX);
    expect(pagesOf({ pages: 0 })).toBe(1);
    expect(pagesOf({ pages: 99 })).toBe(PAGES_MAX);
  });
});
