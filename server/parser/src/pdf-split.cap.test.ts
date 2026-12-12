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
import { declaresOversizeImage, rasterizePdfToPngs } from '@mantle/files/readers/rasterize';
import { runPdfSplitJob } from './pdf-split';

/** A0 at 300 dpi, and the same sheet in points. */
const W = 9933;
const H = 14043;
const PAGE_PT = [2384, 3370] as const;

/** The sheet's 1-bit rows, deflated: white (1) with dark (0) lines 8 pixels
 *  wide, every 300 pixels down and every 450 across. About 4 percent dark. */
function sheetBits(): Buffer {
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
function sheetPdf(bits: Buffer, more: string): Buffer {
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
