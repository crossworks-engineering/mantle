/**
 * The pictures of a job's PDF that are past the pixel cap of its readers,
 * made smaller in place before any reader opens it (cad/pdf_shrink.py says
 * how; docs/parser.md, "A picture past the pixel cap").
 *
 * pdfjs leaves such a picture out with no error: a large sheet scanned as
 * one picture then counts as a blank page, gets the wrong kind, and is never
 * read. With the picture under the cap in the body itself, every reader of
 * the job (the page facts, the eye, the pictures child) reads the page as
 * any other scan, with no rule of its own.
 *
 * Only a file that declares such a picture pays for it: the test is a scan
 * of the raw bytes (`declaresOversizeImage`).
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  PDF_MAX_BYTES,
  PDF_MAX_IMAGE_PIXELS,
  declaresOversizeImage,
} from '@mantle/files/readers/rasterize';
import { CAD_DIR, pythonOf } from './cad';
import { childEnv, runChild } from './proc';

/** The time the new pictures of one job may take (1 to 2 seconds a sheet).
 *  The rest of the job's time is the read's. */
const SHRINK_MAX_MS = 60_000;
/** The time kept for the write of the file after the last picture. */
const SHRINK_WRITE_MS = 30_000;

/**
 * Make each picture of the PDF at `input` that declares more than `maxPixels`
 * smaller, in the file itself. Never throws: a file that could not be
 * changed (no qpdf or Python, a damaged file, no time) stays as it is, and
 * its read says "Large image not read", as before. `pages` (from 1): only
 * the pictures on these pages.
 */
export async function shrinkLargeImages(
  input: string,
  dir: string,
  end: number,
  maxPixels: number = PDF_MAX_IMAGE_PIXELS,
  pages?: readonly number[],
): Promise<void> {
  const out = path.join(dir, 'shrunk.pdf');
  try {
    // Past the size pdfjs opens, no reader here reads the file.
    if ((await fs.stat(input)).size > PDF_MAX_BYTES) return;
    if (!declaresOversizeImage(await fs.readFile(input), maxPixels)) return;
    const drawMs = Math.min(SHRINK_MAX_MS, end - Date.now() - SHRINK_WRITE_MS);
    if (drawMs <= 0) return;
    const ended = await runChild(
      pythonOf(),
      [
        path.join(CAD_DIR, 'pdf_shrink.py'),
        input,
        out,
        String(maxPixels),
        String(drawMs / 1000),
        ...(pages ? [pages.join(',')] : []),
      ],
      {
        timeoutMs: drawMs + SHRINK_WRITE_MS,
        cwd: dir,
        env: childEnv(dir, { PYTHONDONTWRITEBYTECODE: '1' }),
      },
    );
    // No file when no picture could be made smaller.
    if (ended.code === 0) await fs.rename(out, input);
  } catch {
    // As it was.
  } finally {
    await fs.rm(out, { force: true }).catch(() => {});
  }
}
