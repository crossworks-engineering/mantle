/**
 * A scan page is drawn pixel for pixel, not smoothed.
 *
 * A scan of 200 DPI is drawn at 300 DPI for the piece cutter
 * (`SKETCH_SCALE`; `cad/pdf_pieces.py` cuts the picture). pdfjs turns image
 * smoothing off for an image it draws larger than about 1.33 times, so each
 * pixel of the picture must hold the colour of one pixel of the scan.
 *
 * `@napi-rs/canvas` 1.1.0 and later do not keep to that on every page size:
 * on a page of 2201 x 1614 pixels (letter size at 200 DPI) they smooth the
 * image, and on some other sizes they take the neighbour pixel. The cutter
 * then finds other pieces on the same scan: one bench page went from 100
 * pieces to 87 (v0.901.42, 2026-12-31). So the library stays at 1.0.13
 * (docs/dependency-overrides.md).
 *
 * This test holds the smoothing on that one page size. It does not prove a
 * new version: that needs a draw and a cut of the bench scans, old against
 * new.
 */

import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { assemblePdf } from './pdf-fixtures.test-helper';
import { SKETCH_SCALE } from './pdf-sketch';
import { renderPdfWindows } from './rasterize';

const SCAN_DPI = 200;
/** Twelve greys, 20 apart: a mix of two of them is not one of them. */
const greyOf = (x: number) => 10 + 20 * (x % 12);

/** A one-page PDF that is one picture, as a scanner writes it. */
function scanPdf(width: number, height: number): Buffer {
  const row = Buffer.alloc(width * 3);
  for (let x = 0; x < width; x++) row.fill(greyOf(x), x * 3, x * 3 + 3);
  const raw = Buffer.alloc(row.length * height);
  for (let y = 0; y < height; y++) row.copy(raw, y * row.length);
  const flate = deflateSync(raw, { level: 1 });
  const wPt = (width / SCAN_DPI) * 72;
  const hPt = (height / SCAN_DPI) * 72;
  const content = `q ${wPt} 0 0 ${hPt} 0 0 cm /Im1 Do Q`;
  return assemblePdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wPt} ${hPt}] ` +
      '/Resources << /XObject << /Im1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    [
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${flate.length} >>`,
      flate,
    ],
  ]);
}

describe('a scan page drawn for the piece cutter', () => {
  it('holds only colours of the scan: the image is not smoothed', async () => {
    const [picture] = await renderPdfWindows(scanPdf(2201, 1614), [
      { pageNumber: 1, scale: SKETCH_SCALE },
    ]);
    expect(picture).not.toBeNull();
    expect([picture!.widthPx, picture!.heightPx]).toEqual([3301, 2421]);

    const { createCanvas, loadImage } = await import('@napi-rs/canvas');
    const canvas = createCanvas(picture!.widthPx, picture!.heightPx);
    const context = canvas.getContext('2d');
    context.drawImage(await loadImage(picture!.png), 0, 0);
    // Rows from the top, the middle and the bottom. The last column is left
    // out: the page is half a pixel wider than the picture.
    const mixed: number[] = [];
    for (const y of [0, 1, 1210, 2419, 2420]) {
      const row = context.getImageData(0, y, picture!.widthPx - 1, 1).data;
      for (let i = 0; i < row.length; i += 4) {
        const grey = row[i]!;
        if ((grey - 10) % 20 !== 0 || row[i + 1] !== grey || row[i + 2] !== grey) {
          mixed.push(grey);
        }
      }
    }
    expect(mixed.length).toBe(0);
  }, 60_000);
});
