/**
 * What each parser job does, run inside a job process (./job.ts): one job,
 * one process, which exits when the job is done. The readers live in
 * packages/files (`@mantle/files/readers/*`); this module only maps a route
 * to a reader and writes its answer to the job's directory.
 *
 * A job writes `out.json` (the JSON routes) or `out.bin` plus `meta.json`
 * (the byte routes). A typed failure throws a {@link JobFailure}; the job
 * process turns any throw into `error.json`.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  PARSER_JOB_TIMEOUT_MS,
  PARSER_PICTURES_BUDGET_BYTES,
  type ParserJob,
} from '@mantle/files/parser-wire';
import { SKETCH_BATCH_PAGES, SKETCH_SCALE } from '@mantle/files/pdf-sketch';
import { isDocumentTooLarge } from '@mantle/files/readers/read-limit';
import { MAX_EMBEDDED_IMAGES_CEILING } from '@mantle/files/embedded-images';
import type { ReadCuts } from '@mantle/files/read-cut';
import { withReadCutSink } from '@mantle/files/read-cut-sink';
import { MPP_EXTS } from '@mantle/files/slug';
import { dwfRenderer, dwgCrop, extractAudio, pdfEye, pdfPagePieces } from './cad';
import { errorMessage } from '@mantle/std';
import { JobFailure } from './job-failure';
import { shrinkLargeImages } from './pdf-shrink';
import { PICTURES_RESERVE_MS, jobEndOf, pdfPictures } from './pictures';

export type JobPaths = {
  /** The job's own directory: inputs, outputs, scratch. */
  dir: string;
  /** The file's bytes, as the request carried them. */
  input: string;
  /** The JSON answer (JSON routes). */
  outJson: string;
  /** The byte answer (byte routes), with `meta.json` beside it. */
  outBin: string;
  meta: string;
};

export function jobPaths(dir: string): JobPaths {
  return {
    dir,
    input: path.join(dir, 'in.bin'),
    outJson: path.join(dir, 'out.json'),
    outBin: path.join(dir, 'out.bin'),
    meta: path.join(dir, 'meta.json'),
  };
}

/** The byte routes: their answer is `out.bin`, not `out.json`. */
export const BYTE_JOBS: ReadonlySet<ParserJob> = new Set([
  'extractAudio',
  'thumbnail',
  'visionImage',
  'pdfSplit',
]);

function str(v: unknown, name: string): string {
  if (typeof v !== 'string' || !v) throw new JobFailure('bad_request', `'${name}' is required`);
  return v;
}

function int(v: unknown, dflt: number, lo: number, hi: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : dflt;
  return Math.min(hi, Math.max(lo, n));
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await fs.writeFile(file, JSON.stringify(value));
}

/** The answer's `cuts`, only when a reader said any. */
function cutsField(cuts: ReadCuts): { cuts?: ReadCuts } {
  return Object.keys(cuts).length > 0 ? { cuts } : {};
}

/** Run one job. Throws on failure (see the module note). */
export async function runJob(
  job: ParserJob,
  opts: Record<string, unknown>,
  p: JobPaths,
): Promise<void> {
  const timeoutMs = PARSER_JOB_TIMEOUT_MS[job];
  switch (job) {
    case 'text': {
      const { readDocumentText } = await import('@mantle/files/readers/document');
      // What a reader left out goes back with the text (`cuts`: the parser
      // client says it again in the extract's sink; docs/files.md, "Read in
      // part").
      const ext = str(opts.ext, 'ext');
      // A Microsoft Project file is converted to the XML Project saves, then
      // read as that XML: the one plan reader (./mpp.ts).
      const mpp = MPP_EXTS.has(ext.toLowerCase());
      const body = mpp
        ? await (await import('./mpp')).mppToMspdi(p.input, p.dir, jobEndOf(timeoutMs) - Date.now())
        : await fs.readFile(p.input);
      const { value: text, cuts } = await withReadCutSink(async () =>
        readDocumentText(body, mpp ? 'xml' : ext),
      );
      return writeJson(p.outJson, { ok: true, text, ...cutsField(cuts) });
    }
    case 'images': {
      const { readEmbeddedImages } = await import('@mantle/files/readers/images');
      const { value: result, cuts } = await withReadCutSink(async () =>
        readEmbeddedImages(await fs.readFile(p.input), str(opts.ext, 'ext'), {
          maxImages: int(opts.maxImages, 30, 0, MAX_EMBEDDED_IMAGES_CEILING),
          ...(typeof opts.dpi === 'number' ? { dpi: int(opts.dpi, 300, 50, 600) } : {}),
          ...(opts.notScan === true ? { notScan: true as const } : {}),
          render: dwfRenderer(p.dir, timeoutMs),
        }),
      );
      // The answer's budget: the pictures in reading order until it is
      // spent; the rest are counted as rejected, never an error.
      const rejected: Record<string, number> = { ...result.rejected };
      const kept: typeof result.images = [];
      let total = 0;
      for (const img of result.images) {
        if (total + img.bytes.length > PARSER_PICTURES_BUDGET_BYTES) {
          rejected.answer_budget = (rejected.answer_budget ?? 0) + 1;
          continue;
        }
        total += img.bytes.length;
        kept.push(img);
      }
      return writeJson(p.outJson, {
        ok: true,
        candidates: result.candidates,
        rejected,
        ...(result.pdf ? { pdf: result.pdf } : {}),
        ...cutsField(cuts),
        images: kept.map((img) => ({
          bytes_base64: img.bytes.toString('base64'),
          ext: img.ext,
          ordinal: img.ordinal,
          width: img.width ?? null,
          height: img.height ?? null,
          location: img.location ?? null,
          altText: img.altText ?? null,
          caption: img.caption ?? null,
          heading: img.heading ?? null,
          essential: img.essential === true,
          provenance: img.provenance ?? null,
          pageCover: img.pageCover ?? null,
        })),
      });
    }
    case 'grid': {
      const ext = str(opts.ext, 'ext').toLowerCase();
      const bytes = await fs.readFile(p.input);
      const { readSpreadsheetGrid } = await import('@mantle/files/readers/grid');
      return writeJson(p.outJson, { ok: true, sheets: await readSpreadsheetGrid(bytes, ext) });
    }
    case 'pdfRasterize': {
      const { rasterizePdfToPngs } = await import('@mantle/files/readers/rasterize');
      let leftOut = 0;
      const pages = await rasterizePdfToPngs(await fs.readFile(p.input), {
        maxPages: int(opts.maxPages, 10, 1, 20),
        maxTotalBytes: PARSER_PICTURES_BUDGET_BYTES,
        onBudget: (n) => {
          leftOut = n;
        },
      });
      return writeJson(p.outJson, {
        ok: true,
        pages: pages.map((pg) => ({
          pageNumber: pg.pageNumber,
          png_base64: pg.png.toString('base64'),
          mime: pg.mime,
        })),
        pages_left_out: leftOut,
      });
    }
    case 'pdfInfo': {
      // qpdf first: it reads the page tree with no page decode, so a file
      // of any size the parser takes has a count (a book past the 256 MB
      // pdfjs opens: its extract time grows with its pages, extract-lanes.ts
      // in the brain). pdfjs where qpdf cannot read it.
      const { qpdfPageCount } = await import('./pdf-split');
      const counted = await qpdfPageCount(p.input, p.dir, 30_000).catch(() => null);
      if (counted !== null) return writeJson(p.outJson, { ok: true, pages: counted });
      const { pdfPageCount } = await import('@mantle/files/readers/pdf');
      return writeJson(p.outJson, {
        ok: true,
        pages: await pdfPageCount(await fs.readFile(p.input)),
      });
    }
    case 'pdfUnlock': {
      const { extractPdfTextWithPassword } = await import('@mantle/files/readers/pdf-password');
      const password = typeof opts.password === 'string' ? opts.password : '';
      return writeJson(
        p.outJson,
        await extractPdfTextWithPassword(await fs.readFile(p.input), password),
      );
    }
    case 'pdfDrawing': {
      // One end for the pictures and the look at each: the job's own, as
      // the server counts it, less the time the answer needs.
      const jobEnd = jobEndOf(timeoutMs);
      const { readPdfDrawing, DRAWING_BUDGETS, titleBlockOf } =
        await import('@mantle/files/readers/pdf-drawing');
      await shrinkLargeImages(p.input, p.dir, jobEnd - PICTURES_RESERVE_MS);
      // The pages get the reader's own budget, and never more than the job
      // has left before its reserve and one page's overrun.
      const left = jobEnd - PICTURES_RESERVE_MS - DRAWING_BUDGETS.maxMs - Date.now();
      const drawing = await readPdfDrawing(await fs.readFile(p.input), {
        budgets: { ...DRAWING_BUDGETS, maxFileMs: Math.min(DRAWING_BUDGETS.maxFileMs, left) },
        eye: pdfEye(p.dir, jobEnd - PICTURES_RESERVE_MS),
        // Drawn in a child this job can kill: a render cannot be stopped
        // from inside its own process.
        render: pdfPictures(p.input, p.dir, jobEnd),
        // The title block box: a side the request leaves out is the default.
        titleBlock: titleBlockOf(opts),
      });
      return writeJson(p.outJson, { ok: true, ...drawing });
    }
    case 'pdfPieces': {
      // The scan pages of a sketch read, each drawn once at 300 DPI (or
      // less under the render cap) in the child this job can kill, then cut
      // and packed by OpenCV. No model. A page that cannot be drawn or cut
      // says why; pictures past the answer's budget are left out and their
      // page says so.
      const jobEnd = jobEndOf(timeoutMs);
      const end = jobEnd - PICTURES_RESERVE_MS;
      await shrinkLargeImages(p.input, p.dir, end);
      const asked = Array.isArray(opts.pages) ? opts.pages : [];
      const pages = [
        ...new Set(asked.filter((n): n is number => Number.isInteger(n) && n >= 1)),
      ].slice(0, SKETCH_BATCH_PAGES);
      const drawn = await pdfPictures(
        p.input,
        p.dir,
        jobEnd,
      )(
        pages.map((pageNumber) => ({ pageNumber, scale: SKETCH_SCALE })),
        end,
      );
      const out: Record<string, unknown>[] = [];
      let bytes = 0;
      for (const [i, page] of pages.entries()) {
        const picture = drawn[i];
        if (!picture) {
          out.push({ page, status: 'no_picture' });
          continue;
        }
        const cut = await pdfPagePieces(picture.png, picture.widthMm, p.dir, `pieces-${i}`, end);
        if (!cut) {
          // Not cut for lack of the job's time: `no_picture`, so a read
          // again cuts it; else the cutter refused it.
          out.push({ page, status: end - Date.now() < 1_000 ? 'no_picture' : 'refused' });
          continue;
        }
        bytes += cut.pictures.reduce((n, b) => n + b.length, 0);
        if (bytes > PARSER_PICTURES_BUDGET_BYTES) {
          out.push({ page, status: 'over_budget' });
          continue;
        }
        out.push({
          page,
          status: 'ok',
          dpi: cut.dpi,
          pieces: cut.pieces,
          notSent: cut.notSent,
          pictures: cut.pictures.map((b) => b.toString('base64')),
        });
      }
      return writeJson(p.outJson, { ok: true, pages: out });
    }
    case 'dwgCrop':
      return dwgCrop(p.input, opts, p.dir, p.outJson, timeoutMs);
    case 'extractAudio': {
      const meta = await extractAudio(p.input, opts, p.dir, p.outBin, timeoutMs);
      return writeJson(p.meta, meta);
    }
    case 'thumbnail': {
      const { thumbnailImage } = await import('@mantle/files/readers/image');
      const mime = str(opts.mimeType, 'mimeType');
      // A view copy is WebP; a grid tile, or a brain that names none, JPEG.
      const format = opts.format === 'webp' ? 'webp' : 'jpeg';
      const maxDim = int(opts.maxDim, 512, 16, 4096);
      // A PDF and a TIFF are drawn to a PNG of page 1 first.
      const { thumbnailSource } = await import('./thumbnail-source');
      const out = await thumbnailImage(
        await thumbnailSource(p, mime, maxDim, timeoutMs),
        /heic|heif/i.test(mime),
        maxDim,
        format,
      );
      await fs.writeFile(p.outBin, out);
      return writeJson(p.meta, { mimeType: `image/${format}` });
    }
    case 'pipelineRun': {
      const { runPipelineJob } = await import('./pipeline-job');
      return runPipelineJob(opts, p);
    }
    case 'pdfSplit': {
      const { runPdfSplitJob } = await import('./pdf-split');
      return runPdfSplitJob(opts, p, jobEndOf(timeoutMs));
    }
    case 'visionImage': {
      const mime = str(opts.mimeType, 'mimeType');
      if (!/heic|heif/i.test(mime)) {
        throw new JobFailure('unsupported', `only HEIC/HEIF is converted for vision, not ${mime}`);
      }
      const { heicToJpeg } = await import('@mantle/files/readers/image');
      await fs.writeFile(p.outBin, await heicToJpeg(await fs.readFile(p.input)));
      return writeJson(p.meta, { mimeType: 'image/jpeg' });
    }
  }
}

/** Any throw as the wire's failure. */
export function failureOf(err: unknown): JobFailure {
  if (err instanceof JobFailure) return err;
  // A reader's fixed cap (zip parts, cells, pixels): the same bytes are
  // refused the same way every time.
  if (isDocumentTooLarge(err)) return new JobFailure('too_large', err.message, { final: true });
  // The PDF readers' size verdict (pdf-open.ts: over 256 MB, or every page
  // too large to render).
  if (err instanceof Error && err.name === 'PdfLimitError') {
    return new JobFailure('too_large', err.message, { final: true });
  }
  const e = err as { code?: unknown; name?: unknown; message?: unknown } | null;
  if (e?.code === 'unsupported' || e?.name === 'UnsupportedFormatError') {
    return new JobFailure('unsupported', String(e?.message ?? 'unsupported format'));
  }
  // The scratch space is full: the document's own output did not fit, or
  // something else filled it; not final, so it gets its one retry.
  if ((err as NodeJS.ErrnoException | null)?.code === 'ENOSPC') {
    return new JobFailure(
      'too_large',
      "the document's output does not fit in the parser's scratch space",
    );
  }
  // A JavaScript allocation the engine refused: past what the job may hold.
  if (err instanceof RangeError && /allocation|Invalid (string|array) length/i.test(err.message)) {
    return new JobFailure(
      'too_large',
      `the document needs more memory than a job may use (${err.message})`,
    );
  }
  const message = errorMessage(err);
  return new JobFailure('failed', message.slice(0, 2000) || 'the reader failed');
}
