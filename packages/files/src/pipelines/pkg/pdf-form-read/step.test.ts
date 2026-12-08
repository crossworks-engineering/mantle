/**
 * The step of the Agent `pdf-form-read` (plan page fd3aac43), on made-up
 * Letter forms drawn by the real pdfjs in this process (the parser draws
 * them in its child): one form ask a form-lane page the core names, no
 * field, the page cap, the kinds it takes, a blank page left out. No
 * parser, no model. No client file: every PDF is built here.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { assemblePdf } from '../../../pdf-fixtures.test-helper';
import { renderPdfWindows, type PageWindow } from '../../../rasterize';
import { BUILTIN_PIPELINES, asksMaxOf } from '../../builtin';
import {
  PIPELINE_API,
  VISION_WORKER,
  type PictureAskInput,
  type PipelineStepRequest,
} from '../../contract';
import { checkStepResult } from '../../step-check';
import { inProcessStepJob } from '../../test-job';
import { KINDS, MAX_SIDE, PAGES_MAX, PAGE_DPI, formPagesOf, pagesOf, step } from './step';

/** A US Letter page in points, and a made-up filled-in form of `n` pages:
 *  a section heading, a label with a typed value and a ruled box. A page in
 *  `empty` has no content at all. */
const LETTER = { w: 612, h: 792 };
function formPdf(n: number, empty: readonly number[] = []): Buffer {
  const pageObj = (p: number) => 4 + p * 2;
  const objs: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${Array.from({ length: n }, (_, p) => `${pageObj(p)} 0 R`).join(' ')}] /Count ${n} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  for (let p = 0; p < n; p++) {
    const content = empty.includes(p + 1)
      ? ' '
      : `BT /F1 14 Tf 72 720 Td (MADE-UP CHANGE REQUEST PAGE ${p + 1}) Tj ET ` +
        `BT /F1 10 Tf 72 680 Td (Requested by: A. Sample) Tj ET ` +
        `0 0 0 RG 1 w 72 640 12 12 re S`;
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
  const dir = mkdtempSync(path.join(tmpdir(), 'pdf-form-read-'));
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
  state?: unknown,
  options: Record<string, unknown> = {},
  ext = 'pdf',
): PipelineStepRequest => ({
  api: PIPELINE_API,
  step: 1,
  file: { name: `file.${ext}`, ext, size: 1, sha256: '0'.repeat(64) },
  options,
  asks: true,
  ...(kind !== undefined ? { kind } : {}),
  ...(state !== undefined ? { state } : {}),
});

const asks = (calls: readonly unknown[] | undefined) =>
  (calls ?? []).map((c) => {
    const call = c as { key: string; worker: string; input: PictureAskInput };
    return { key: call.key, worker: call.worker, ...call.input };
  });

describe('the step of pdf-form-read', () => {
  it('one form ask a named page, in page order: no field, its page, its picture', async () => {
    const { job, dir, drawn } = jobOf(formPdf(3));
    const result = await step(request('book', { formPages: [3, 1, 3] }), job);
    expect(result.status).toBe('ok');
    expect(asks(result.calls)).toEqual([
      { key: 'page-1', worker: VISION_WORKER, picture: 'page-1.png', fields: [], page: 1 },
      { key: 'page-3', worker: VISION_WORKER, picture: 'page-3.png', fields: [], page: 3 },
    ]);
    // The bench's size: 144 dots an inch, a scan drawn (large images).
    expect(drawn).toHaveLength(1);
    expect(drawn[0]).toMatchObject([
      { pageNumber: 1, scale: PAGE_DPI / 72, maxSide: MAX_SIDE, largeImages: true },
      { pageNumber: 3, scale: PAGE_DPI / 72, maxSide: MAX_SIDE, largeImages: true },
    ]);
    // A Letter page at 144 dpi is 1224 x 1584, a PNG in the job folder.
    const png = readFileSync(path.join(dir, 'page-1.png'));
    expect(png.readUInt32BE(16)).toBe(1224);
    expect(png.readUInt32BE(20)).toBe(1584);
    expect(checkStepResult(JSON.parse(JSON.stringify(result))).ok).toBe(true);
  });

  it('not mine: no named page, another kind, another type', async () => {
    const bytes = formPdf(1);
    for (const req of [
      request('book'),
      request('book', { formPages: [] }),
      request('book', { drawingPages: [1] }),
      request('document', { formPages: [1] }),
      request(undefined, { formPages: [1] }),
      request('book', { formPages: [1] }, {}, 'tif'),
      // A named page past the end of the file.
      request('book', { formPages: [5] }),
    ]) {
      const { job, drawn } = jobOf(bytes);
      expect(await step(req, job)).toEqual({ status: 'not_mine' });
      expect(drawn).toHaveLength(0);
    }
  });

  it('the option pages caps the asks, from the first form page', async () => {
    const { job } = jobOf(formPdf(4));
    const result = await step(request('unsure', { formPages: [2, 3, 4] }, { pages: 2 }), job);
    expect(asks(result.calls).map((a) => a.key)).toEqual(['page-2', 'page-3']);
  });

  it('a blank page is never asked: a warning says so', async () => {
    const { job } = jobOf(formPdf(2, [2]));
    const result = await step(request('book', { formPages: [1, 2] }), job);
    expect(asks(result.calls).map((a) => a.key)).toEqual(['page-1']);
    expect(result.warnings).toEqual(['The picture of page 2 is blank, and is not read.']);
  });

  it('a file pdfjs cannot open fails, and nothing is asked', async () => {
    const { job } = jobOf(Buffer.from('%PDF-1.4 not a pdf'));
    expect(await step(request('book', { formPages: [1] }), job)).toEqual({
      status: 'failed',
      warnings: ['The file could not be opened.'],
    });
  });

  it("its kinds and caps are the manifest's", () => {
    const agent = BUILTIN_PIPELINES.find((p) => p.id === 'pdf-form-read')!;
    expect(agent.match.kind).toEqual(KINDS);
    expect(asksMaxOf(agent)).toBe(PAGES_MAX);
    const pages = agent.options!.pages!;
    expect(pages.type === 'number' && [pages.default, pages.max]).toEqual([PAGES_MAX, PAGES_MAX]);
    expect(pagesOf({})).toBe(PAGES_MAX);
    expect(pagesOf({ pages: 0 })).toBe(1);
    expect(pagesOf({ pages: 99 })).toBe(PAGES_MAX);
    expect(formPagesOf({ formPages: [2, 'x', 0, 1.5, 2, 1] })).toEqual([1, 2]);
    expect(formPagesOf(null)).toEqual([]);
  });
});
