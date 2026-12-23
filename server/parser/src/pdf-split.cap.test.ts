/**
 * A scanned page whose picture is past the pixel cap, through the real cut
 * and the real draw: `runPdfSplitJob` with `fitMb` (qpdf, then pdfium in
 * cad/pdf_fit.py), then the rasterizer the Scan reader's picture comes from
 * (pdfjs, `rasterizePdfToPngs`). pdfjs drops an image past
 * PDF_MAX_IMAGE_PIXELS and draws the rest of the page, so a cut sent as it
 * is gave a picture with a stamp and no scan, or a white one (audit 3, N1).
 *
 * Each page here is made up by this test: a 1-bit A0 sheet at 300 dpi
 * (9933 x 14043 = 139,489,119 pixels, about 130 KB, so never fitted by its
 * bytes), white paper with a grid of dark lines, (a) alone, (b) with a
 * visible stamp, (c) with a hidden text layer. The picture of each must
 * hold the grid: its share of dark pixels, not only "it drew".
 *
 * The book path (the Agent `pdf-page-read`) draws its pictures with the
 * cap PDF_WINDOW_MAX_IMAGE_PIXELS, and reads a scanned page from its
 * picture: the same three pages through the real step and the real job
 * handle (qpdf's cut, the fit, the pictures child), and a sheet of 90 M
 * pixels, under that cap, whose picture must stay the body's (audit 4, R1).
 *
 * A drawing (not a book) takes the other way: its steps ask the job to make
 * such an image smaller in the body itself (`pdfShrinkImages`,
 * ./pdf-shrink.ts), so the router names it a scan, not a blank page, and
 * the sheet read draws it. The same pages through those real steps.
 *
 * Needs the parser image's tools (qpdf, and the CAD tier's venv with
 * pypdfium2, Pillow and numpy): run where PARSER_PYTHON is set (the image,
 * or a bench), skipped elsewhere, as ./pipeline-job-own.test.ts does. The
 * decision alone is pinned everywhere with stand-ins (./pdf-split.test.ts).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PIPELINE_API, type PictureAskInput } from '@mantle/files/pipelines/contract';
import { PIPELINE_PACKAGES, stepLoaderOf } from '@mantle/files/pipelines/pkg';
import {
  PDF_WINDOW_MAX_IMAGE_PIXELS,
  declaresOversizeImage,
  rasterizePdfToPngs,
} from '@mantle/files/readers/rasterize';
import { jobPaths } from './jobs';
import { runPdfSplitJob } from './pdf-split';
import { pdfPictures } from './pictures';
import { jobHandle } from './pipeline-job';
import type { PdfDrawing } from '@mantle/files/readers/pdf-drawing';

/** A0 at 300 dpi, and the same sheet in points. */
const A0 = [9933, 14043] as const;
const PAGE_PT = [2384, 3370] as const;

/** The sheet's 1-bit rows, deflated: white (1) with dark (0) lines 8 pixels
 *  wide, every 300 pixels down and every 450 across. About 4 percent dark. */
function sheetBits([W, H]: readonly [number, number] = A0): Buffer {
  const stride = Math.ceil(W / 8);
  const white = Buffer.alloc(stride, 0xff);
  const dark = (row: Buffer, from: number, to: number) => {
    for (let x = from; x < to; x += 1) row[x >> 3]! &= ~(0x80 >> (x & 7));
  };
  const across = Buffer.from(white);
  dark(across, 300, W - 300);
  const down = Buffer.from(white);
  for (let x = 400; x < W - 400; x += 450) dark(down, x, x + 8);
  const rows = Buffer.alloc(stride * H);
  for (let y = 0; y < H; y += 1) {
    const onLine = y >= 400 && y < H - 400 && (y - 400) % 300 < 8;
    const row = onLine ? across : y >= 300 && y < H - 300 ? down : white;
    row.copy(rows, y * stride);
  }
  return zlib.deflateSync(rows, { level: 6 });
}

/** A one-page PDF: the sheet as one image over the page, then `more`. */
function sheetPdf(bits: Buffer, more: string, [W, H]: readonly [number, number] = A0): Buffer {
  const content = Buffer.from(`q ${PAGE_PT[0]} 0 0 ${PAGE_PT[1]} 0 0 cm /Im0 Do Q\n${more}`);
  const objects: Buffer[] = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
    Buffer.from(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_PT[0]} ${PAGE_PT[1]}] ` +
        '/Resources << /XObject << /Im0 4 0 R >> /Font << /F1 5 0 R >> >> /Contents 6 0 R >>',
    ),
    Buffer.concat([
      Buffer.from(
        `<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceGray ` +
          `/BitsPerComponent 1 /Filter /FlateDecode /Length ${bits.length} >>\nstream\n`,
      ),
      bits,
      Buffer.from('\nendstream'),
    ]),
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),
    Buffer.concat([
      Buffer.from(`<< /Length ${content.length} >>\nstream\n`),
      content,
      Buffer.from('\nendstream'),
    ]),
  ];
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n')];
  const offsets: number[] = [];
  let at = parts[0]!.length;
  objects.forEach((o, i) => {
    offsets.push(at);
    const obj = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), o, Buffer.from('\nendobj\n')]);
    parts.push(obj);
    at += obj.length;
  });
  const xref =
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('') +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`;
  return Buffer.concat([...parts, Buffer.from(xref)]);
}

const PAGES: ReadonlyArray<readonly [string, string]> = [
  ['the scan alone', ''],
  ['the scan and a visible stamp', 'BT /F1 60 Tf 150 150 Td (MADE UP STAMP) Tj ET\n'],
  ['the scan and a hidden text layer', 'BT 3 Tr /F1 40 Tf 300 3000 Td (MADE UP TEXT) Tj ET\n'],
];

const python = process.env.PARSER_PYTHON;
const haveQpdf = spawnSync('qpdf', ['--version']).status === 0;

/** The share of dark pixels of a picture (grey under 128), by the venv's
 *  Pillow and numpy. */
function darkShare(png: string): number {
  const code =
    'import sys, numpy as np\nfrom PIL import Image\nImage.MAX_IMAGE_PIXELS = None\n' +
    'a = np.asarray(Image.open(sys.argv[1]).convert("L"))\nprint(float((a < 128).mean()))';
  const ran = spawnSync(python!, ['-c', code, png], { encoding: 'utf8' });
  if (ran.status !== 0) throw new Error(`the picture could not be measured: ${ran.stderr}`);
  return Number(ran.stdout.trim());
}

describe.skipIf(!python || !haveQpdf)(
  'a scanned page past the pixel cap: cut, drawn again by the parser, and drawn with its scan',
  () => {
    let dir: string;
    let bits: Buffer;
    beforeAll(() => {
      dir = mkdtempSync(path.join(os.tmpdir(), 'pdf-cap-'));
      bits = sheetBits();
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    it.each(PAGES)(
      '%s',
      async (_name, more) => {
        const files = {
          input: path.join(dir, 'body.pdf'),
          dir,
          outBin: path.join(dir, 'out.bin'),
          meta: path.join(dir, 'meta.json'),
        };
        const body = sheetPdf(bits, more);
        // The page as the test made it: few bytes, and past the pixel cap.
        expect(body.length).toBeLessThan(1024 * 1024);
        expect(declaresOversizeImage(body)).toBe(true);
        writeFileSync(files.input, body);

        await runPdfSplitJob({ from: 1, pages: 1, mb: 64, fitMb: 10 }, files, Date.now() + 120_000);

        // Drawn again in the cut's own job, under the cap.
        const meta = JSON.parse(readFileSync(files.meta, 'utf8')) as Record<string, unknown>;
        expect(meta.drawnDpi).toBeGreaterThan(72);
        const cut = readFileSync(files.outBin);
        expect(declaresOversizeImage(cut)).toBe(false);

        // The picture the Scan reader gets holds the grid (the sheet is
        // about 4 percent dark; a stamp alone is 0.1 percent, a white
        // picture none).
        const [page] = await rasterizePdfToPngs(cut, { maxPages: 1 });
        expect(page).toBeDefined();
        const png = path.join(dir, 'page.png');
        writeFileSync(png, page!.png);
        expect(darkShare(png)).toBeGreaterThan(0.02);
      },
      180_000,
    );
  },
);

describe.skipIf(!python || !haveQpdf)(
  'a scanned book page past the cap of the book draw: the step reads it from its cut, drawn again',
  () => {
    let root: string;
    beforeAll(() => {
      root = mkdtempSync(path.join(os.tmpdir(), 'pdf-cap-book-'));
    });
    afterAll(() => rmSync(root, { recursive: true, force: true }));

    /** The real step on a one-page body, with the job's real handle. */
    async function bookRun(name: string, body: Buffer) {
      const p = jobPaths(mkdtempSync(path.join(root, `${name}-`)));
      writeFileSync(p.input, body);
      const jobEnd = Date.now() + 240_000;
      const { step: bookStep } = await stepLoaderOf(PIPELINE_PACKAGES, 'pdf-page-read')!();
      const r = await bookStep(
        {
          api: PIPELINE_API,
          step: 1,
          file: { name: 'book.pdf', ext: 'pdf', size: body.length, sha256: '0'.repeat(64) },
          options: {},
          asks: true,
          kind: 'book',
          pageFrom: 1,
          pageTo: 1,
          state: { visionPages: [1], scanPages: [1] },
        },
        jobHandle(p, jobEnd),
      );
      return { r, p, jobEnd };
    }

    it.each(PAGES)(
      '%s',
      async (name, more) => {
        const body = sheetPdf(sheetBits(), more);
        expect(declaresOversizeImage(body, PDF_WINDOW_MAX_IMAGE_PIXELS)).toBe(true);
        const { r, p } = await bookRun(name.replaceAll(' ', '-'), body);
        expect(r).toMatchObject({ status: 'ok' });
        expect(r.warnings).toBeUndefined();
        // One ask, of a scanned page, whose picture holds the grid.
        expect(r.calls).toHaveLength(1);
        const input = (r.calls![0] as { input: PictureAskInput }).input;
        expect(input.pdf).toBe('page-1.pdf');
        expect(declaresOversizeImage(readFileSync(path.join(p.dir, 'page-1.pdf')))).toBe(false);
        expect(darkShare(path.join(p.dir, input.picture))).toBeGreaterThan(0.02);
      },
      240_000,
    );

    it('a sheet of 90 M pixels, which the book draws, keeps the picture of the body byte for byte', async () => {
      const size = [9000, 10000] as const;
      const body = sheetPdf(sheetBits(size), PAGES[1]![1], size);
      expect(declaresOversizeImage(body)).toBe(true);
      expect(declaresOversizeImage(body, PDF_WINDOW_MAX_IMAGE_PIXELS)).toBe(false);
      const { r, p, jobEnd } = await bookRun('under-the-cap', body);
      expect(r).toMatchObject({ status: 'ok' });
      const input = (r.calls![0] as { input: PictureAskInput }).input;
      // The cut is as qpdf cut it: not drawn again.
      expect(declaresOversizeImage(readFileSync(path.join(p.dir, 'page-1.pdf')))).toBe(true);
      // The picture is the body's, by the window the step drew with before
      // this rule (written out here), and it holds the grid.
      const [before] = await pdfPictures(
        p.input,
        p.dir,
        jobEnd,
      )(
        [
          {
            pageNumber: 1,
            scale: 200 / 72,
            maxSide: 4000,
            maxBytes: 4 * 1024 * 1024,
            largeImages: true,
          },
        ],
        jobEnd,
      );
      const picture = readFileSync(path.join(p.dir, input.picture));
      expect(before && picture.equals(before.png)).toBe(true);
      expect(darkShare(path.join(p.dir, input.picture))).toBeGreaterThan(0.02);
    }, 240_000);
  },
);

describe.skipIf(!python || !haveQpdf)(
  'a drawing scanned as one picture past the pixel cap: named a scan, and read with its scan',
  () => {
    let root: string;
    beforeAll(() => {
      root = mkdtempSync(path.join(os.tmpdir(), 'pdf-cap-drawing-'));
    });
    afterAll(() => rmSync(root, { recursive: true, force: true }));

    /** One step of a built-in on a one-page body, with the real handle. */
    async function run(id: string, body: Buffer, kind?: string) {
      const p = jobPaths(mkdtempSync(path.join(root, `${id}-`)));
      writeFileSync(p.input, body);
      const { step } = await stepLoaderOf(PIPELINE_PACKAGES, id)!();
      const r = await step(
        {
          api: PIPELINE_API,
          step: 1,
          file: { name: 'sheet.pdf', ext: 'pdf', size: body.length, sha256: '0'.repeat(64) },
          options: {},
          asks: true,
          ...(kind ? { kind } : {}),
        },
        jobHandle(p, Date.now() + 240_000),
      );
      return { r, p };
    }

    it.each(PAGES)(
      '%s',
      async (_name, more) => {
        const body = sheetPdf(sheetBits(), more);
        expect(declaresOversizeImage(body, PDF_WINDOW_MAX_IMAGE_PIXELS)).toBe(true);

        // The router: the page is covered by its picture, and nothing was
        // left out (before: class `blank`, or `text` with a stamp).
        const routed = await run('pdf-router', body);
        expect(routed.r).toMatchObject({ status: 'ok', kind: 'scan' });
        const facts = routed.r.facts as unknown as PdfDrawing;
        expect(facts.largeImageNotRead).toBe(false);
        expect(facts.pages[0]!.imageCover).toBeGreaterThan(0.9);
        expect(facts.pages[0]!.class).not.toBe('blank');

        // The sheet read: the whole page and its halves, none blank.
        const read = await run('pdf-sheet-read', body, 'scan');
        expect(read.r).toMatchObject({ status: 'ok' });
        const asks = (read.r.calls ?? []) as readonly { key: string; input: PictureAskInput }[];
        expect(asks.map((c) => c.key)).toEqual(
          expect.arrayContaining(['page-1', 'page-1-half-1', 'page-1-half-2']),
        );
        const page = asks.find((c) => c.key === 'page-1')!;
        expect(darkShare(path.join(read.p.dir, page.input.picture))).toBeGreaterThan(0.02);
      },
      240_000,
    );

    it('a body with no such picture is the same file after, byte for byte', async () => {
      const size = [3000, 4000] as const;
      const body = sheetPdf(sheetBits(size), '', size);
      const { p } = await run('pdf-router', body);
      expect(readFileSync(p.input).equals(body)).toBe(true);
    }, 240_000);
  },
);
