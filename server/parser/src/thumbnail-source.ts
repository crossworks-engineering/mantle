/**
 * The picture a thumbnail is made of, for a file the canvas decodes none of
 * (./jobs.ts, the `thumbnail` job): page 1 of a PDF, and page 1 of a TIFF.
 * Each becomes a PNG here, and the one resize and encode
 * (`thumbnailImage`, packages/files/src/image-read.ts) takes it from there.
 * Any other image is its own source.
 *
 *  - A PDF: the page draw of the scan read (packages/files/src/rasterize.ts),
 *    page 1 only, under its bounds (the file's size, a page's canvas, an
 *    image a page declares). A PDF shut by a password, or with no page that
 *    draws, fails: the file keeps its type icon.
 *  - A TIFF: cad/tiff_copy.py (Pillow with libtiff), since no browser and
 *    no canvas reads one. A child of this job, so the job's kill takes it.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { CAD_DIR, childFailure, pythonOf } from './cad';
import { JobFailure } from './job-failure';
import { childEnv, runChild } from './proc';

export function isPdfMime(mime: string): boolean {
  return /^application\/pdf\b/i.test(mime);
}

export function isTiffMime(mime: string): boolean {
  return /^image\/tiff?\b/i.test(mime);
}

/** The scale page 1 of a PDF is drawn at: 72 dpi for a grid tile (a page
 *  of 210 x 297 mm is 595 x 842 px, past the tile's 512), twice that for a
 *  view copy. */
export function pdfThumbScale(maxDim: number): number {
  return maxDim <= 512 ? 1 : 2;
}

/** The bytes `thumbnailImage` reads for this file: the file's own, or a PNG
 *  of its page 1 (a PDF, a TIFF). */
export async function thumbnailSource(
  job: { dir: string; input: string },
  mime: string,
  maxDim: number,
  jobTimeoutMs: number,
): Promise<Buffer> {
  if (isPdfMime(mime)) {
    const { rasterizePdfToPngs } = await import('@mantle/files/readers/rasterize');
    const pages = await rasterizePdfToPngs(await fs.readFile(job.input), {
      maxPages: 1,
      viewportScale: pdfThumbScale(maxDim),
    });
    const page = pages[0];
    if (!page) throw new JobFailure('failed', 'the PDF has no page to draw');
    return page.png;
  }
  if (isTiffMime(mime)) {
    const out = path.join(job.dir, 'tiff-copy.png');
    const ended = await runChild(
      pythonOf(),
      [path.join(CAD_DIR, 'tiff_copy.py'), job.input, out, String(maxDim)],
      {
        timeoutMs: Math.max(5_000, jobTimeoutMs - 10_000),
        cwd: job.dir,
        env: childEnv(job.dir, { PYTHONDONTWRITEBYTECODE: '1' }),
      },
    );
    if (ended.code !== 0) throw childFailure(ended, 'the TIFF copy');
    try {
      return await fs.readFile(out);
    } finally {
      await fs.rm(out, { force: true });
    }
  }
  return fs.readFile(job.input);
}
