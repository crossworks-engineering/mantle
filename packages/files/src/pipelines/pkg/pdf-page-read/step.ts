/**
 * The Agent `pdf-page-read` (docs/pipelines.md, "The book reader"): vision
 * for the pages of a PDF book that the book reader `pdf-pages` could not
 * read well (its tab Pages says Method `vision`: OCR's mean confidence under
 * the floor, too few characters, or a figure). One ask a page, keyed
 * `page-<N>` with N the page of the original file, and one field, `Text`:
 * the core puts that text over the Reader's for the page's passage (P3,
 * `produces.pages`), and it is the description of the page's picture (G1).
 *
 * The pages to read come from the core as `state.visionPages` (the Reader's
 * tab Pages, read by bookVisionPagesOf in packages/content/src/
 * book-pages.ts), so a page the Reader read well is never asked. Since M4
 * (plan page c607711a) they are the office-lane pages, in a book or in a
 * PDF drawing (its office pages with no text layer, for the Scan reader),
 * and a page whose type is unsure, whose picture is kept. The step
 * reads them in the page window the core gives (`pageFrom`, `pageTo`) and
 * asks only the first `pages` of the file's marked pages (the option), but
 * those in `state.donePages`: a page whose picture and text are saved
 * already (G1, packages/content/src/book-page-pictures.ts), never drawn or
 * asked again.
 *
 * Its one step draws the pictures with no model, in the parser's pdfjs
 * child (`job.pdfPictures`), before any paid call. A marked page that
 * cannot be drawn ends the run `failed`: nothing is asked or written, so
 * the paid rows of a run before stay (the rule "fewer asks replace rows",
 * docs/pipelines.md, "Agents"). No state, no second step.
 *
 * A scanned page (`state.scanPages`, the Reader's Why `scan`) is also cut as
 * a one-page PDF (`job.pdfPageCut`, qpdf) and named in its ask (`pdf`): the
 * mark of a scanned page. The core reads such a page with the Scan reader
 * alone, from the ask's picture (docs/ai-workers.md, "The Scan reader");
 * the PDF is not sent. Vision only for a page the reader finds mostly a
 * figure. The PDFs take what the pictures leave of the answer's budget; a
 * page whose PDF does not fit, or cannot be cut, is not asked (no vision
 * backup): it stays unread, with a warning, and a run again tries it. So
 * does a page whose cut is not started in the job's time (`job.deadline`:
 * the cut of a large sheet takes seconds, and a window of such sheets can
 * use all of it).
 *
 * A scanned page whose cut holds an image past the cap of the draw
 * (PDF_WINDOW_MAX_IMAGE_PIXELS: a large sheet scanned as one picture) is
 * drawn without that image, so its picture is the one of its cut, which
 * the parser drew again under the cap (`job.pdfPageCut`). When that cannot
 * be done the page stays unread, the same way: it is never read from a
 * picture without its scan.
 *
 * A page put in sideways (`state.pageTurns`) is drawn upright, for the read
 * and for the person who opens its picture.
 *
 * Since 2026-12-12 nobody reads the cut PDF. A later change that takes the
 * cut out must NOT raise this pipeline's version: the hash of an ask holds
 * the version (askHashOf, @mantle/content pipeline-agent.ts), so a new
 * version makes every stored page row a miss and a run again pays for every
 * page of every book.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { withPdf } from '../../../pdf-open';
import type { RenderFn } from '../../../pdf-drawing';
import {
  PAGE_ASK_KEY_PREFIX,
  PAGE_TEXT_COLUMN,
  PIPELINE_ASK_PAGE_MAX,
  PIPELINE_ASK_PICTURE_MAX_BYTES,
  PIPELINE_PAGE_NUMBER_MAX,
  PIPELINE_PICTURES_MAX_BYTES,
  VISION_WORKER,
  pageTurnOf,
  type PipelineAskField,
  type PipelineCall,
  type PipelineStep,
} from '../../contract';

/** The kind of the PDF router this Agent reads first: a book. */
export const KIND = 'book';

/** Every kind it reads (M4): a book, and a PDF drawing of any kind, whose
 *  office-lane pages the core names by the page types. Not a `document`
 *  (no database). */
export const KINDS: readonly string[] = [
  KIND,
  'pid',
  'pfd',
  'isometric',
  'equipment_drawing',
  'datasheet',
  'table',
  'scan',
  'other_drawing',
  'unsure',
];

/** The one field of every ask: the text of the page. */
export const FIELDS: readonly PipelineAskField[] = [
  {
    name: PAGE_TEXT_COLUMN,
    hint: 'all the text of the page as it is written, line by line; a table one row a line, its cells split by " | "; a figure: its labels and a one-line description',
  },
];

/** A page picture: 200 dots an inch, its longest side 4000 pixels at most;
 *  a PNG, or a JPEG when the PNG is past PICTURE_MAX_BYTES. */
export const PAGE_DPI = 200;
export const MAX_SIDE = 4000;
export const PICTURE_MAX_BYTES = 4 * 1024 * 1024;
/** The default of the option `pages` (the manifest's). */
export const PAGES_DEFAULT = PIPELINE_ASK_PAGE_MAX;

const isPng = (b: Buffer) => b.length >= 4 && b[0] === 0x89 && b[1] === 0x50;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The pages the core marked for vision (`state.visionPages`), each a
 *  whole number from 1 to PIPELINE_PAGE_NUMBER_MAX, once each, in order. */
export function visionPagesOf(state: unknown): number[] {
  const raw = isObject(state) && Array.isArray(state.visionPages) ? state.visionPages : [];
  const pages = raw.filter(
    (n): n is number => Number.isInteger(n) && n >= 1 && n <= PIPELINE_PAGE_NUMBER_MAX,
  );
  return [...new Set(pages)].sort((a, b) => a - b);
}

/** The marked pages the Scan reader reads first (`state.scanPages`). */
export function scanPagesOf(state: unknown): Set<number> {
  const raw = isObject(state) && Array.isArray(state.scanPages) ? state.scanPages : [];
  return new Set(
    raw.filter((n): n is number => Number.isInteger(n) && n >= 1 && n <= PIPELINE_PAGE_NUMBER_MAX),
  );
}

/** The pages done already (`state.donePages`): a set, any number. */
export function donePagesOf(state: unknown): Set<number> {
  const raw = isObject(state) && Array.isArray(state.donePages) ? state.donePages : [];
  return new Set(raw.filter((n): n is number => Number.isInteger(n) && n >= 1));
}

/** The option `pages`: the most marked pages of a file to read. */
export function pagesOf(options: Readonly<Record<string, unknown>>): number {
  const n = options.pages;
  return typeof n === 'number' && Number.isInteger(n)
    ? Math.min(PIPELINE_ASK_PAGE_MAX, Math.max(1, n))
    : PAGES_DEFAULT;
}

type Picture = NonNullable<Awaited<ReturnType<RenderFn>>[number]>;

export const step: PipelineStep = async (req, job) => {
  const ext = (req.file?.ext ?? '').toLowerCase();
  if (ext !== 'pdf' || req.kind === undefined || !KINDS.includes(req.kind)) {
    return { status: 'not_mine' };
  }
  const failed = (why: string) => ({ status: 'failed' as const, warnings: [why] });
  // The file's first marked pages, up to the option, but those done; of
  // them, this window's. The option counts every marked page of the file,
  // done or not, so a run again never reaches past it.
  const all = visionPagesOf(req.state);
  const cap = pagesOf(req.options);
  const done = donePagesOf(req.state);
  const marked = all.slice(0, cap).filter((n) => !done.has(n));
  const from = req.pageFrom ?? 1;
  let to = req.pageTo;
  if (to === undefined) {
    const count = await withPdf(await job.bytes(), {}, async ({ doc }) => doc.numPages).catch(
      () => null,
    );
    if (count === null) return failed('The file could not be opened.');
    to = from + count - 1;
  }
  const here = marked.filter((n) => n >= from && n <= to);
  // The marked pages of this window past the option are said, never cut in
  // silence.
  const past = all.slice(cap).filter((n) => n >= from && n <= to);
  const capWarning =
    past.length > 0
      ? [
          `${past.length} marked pages of this window are past the option pages (${cap}), and are not read.`,
        ]
      : [];
  if (here.length === 0) {
    return { status: 'ok', calls: [], ...(capWarning.length > 0 ? { warnings: capWarning } : {}) };
  }

  /** The picture of page `n` of the file, drawn from its place in a PDF. */
  const windowOf = (n: number, pageNumber: number) => ({
    pageNumber,
    turn: pageTurnOf(req.state, n),
    scale: PAGE_DPI / 72,
    maxSide: MAX_SIDE,
    maxBytes: PICTURE_MAX_BYTES,
    largeImages: true,
  });
  const drawn = await job.pdfPictures(
    here.map((n) => windowOf(n, n - from + 1)),
    job.deadline,
  );
  const lost = here.findIndex((_, i) => !drawn[i]);
  if (lost >= 0) return failed(`Page ${here[lost]} could not be drawn.`);

  // The Scan reader's pages, each cut as a one-page PDF: its bytes, or null
  // for a page with no cut. A cut that held an image past the cap of the
  // draw comes with a picture of its own: the picture above is without that
  // image, so the cut's stands for it. With no such picture there is no
  // cut: the page is not read without its scan.
  const scan = scanPagesOf(req.state);
  const cuts = new Map<number, number | null>();
  for (const [i, n] of here.entries()) {
    if (!scan.has(n)) continue;
    // Past the job's time no cut is started: the draw of a large sheet is
    // inside its cut and takes seconds, and the time that is left is the
    // answer's. The page has no cut: it is unread, said so, and the next
    // run reads it.
    if (Date.now() >= job.deadline) {
      cuts.set(n, null);
      continue;
    }
    const cut = await job.pdfPageCut(
      n - from + 1,
      `${PAGE_ASK_KEY_PREFIX}${n}.pdf`,
      windowOf(n, 1),
    );
    if (cut?.picture) drawn[i] = cut.picture;
    cuts.set(n, cut?.bytes ?? null);
  }

  const warnings: string[] = [...capWarning];
  const calls: PipelineCall[] = [];
  // No vision backup for a scanned page (owner decision 2026-11-19): a page
  // that cannot go to the Scan reader is not asked. It stays unread, said
  // so; a run again tries it again.
  const unsent: number[] = [];
  /** The bytes of pictures the run may still send (the parser's budget). */
  let left = PIPELINE_PICTURES_MAX_BYTES;
  for (const [i, n] of here.entries()) {
    // A scanned page with no cut is not asked: its picture may be without
    // its scan, and is not written.
    if (cuts.get(n) === null) {
      unsent.push(n);
      continue;
    }
    const p = drawn[i] as Picture;
    const key = `${PAGE_ASK_KEY_PREFIX}${n}`;
    // A white picture is never read: the model would answer for a white
    // page.
    if (p.blank) {
      warnings.push(`Page ${n} is blank, and is not read.`);
      continue;
    }
    // Past the budget of one answer: the window fails, so no marked page is
    // left out of a run that says it is done (the window of 15 pages keeps
    // under it: the manifest).
    if (p.png.length > left) return failed(`Page ${n} is past the picture budget of the window.`);
    left -= p.png.length;
    const file = `${key}.${isPng(p.png) ? 'png' : 'jpg'}`;
    await fs.writeFile(path.join(job.dir, file), p.png);
    calls.push({
      call: 'worker',
      worker: VISION_WORKER,
      key,
      input: { picture: file, fields: FIELDS, page: n },
    });
  }
  // The cuts of the Scan reader's pages, in what the pictures left of the
  // budget (the parser sends every picture before any PDF, so a PDF never
  // takes a picture's place). The PDF only marks the ask as a scanned page:
  // the read is from the picture. Taking this cut out later must not raise
  // the pipeline's version (see the note at the top): the ask hash holds
  // it, and a new version pays again for every book page.
  for (const c of calls) {
    if (c.call !== 'worker') continue;
    const input = c.input as { page: number };
    const size = cuts.get(input.page);
    if (size === undefined || size === null) continue;
    const file = `${c.key}.pdf`;
    if (size > left || size > PIPELINE_ASK_PICTURE_MAX_BYTES) {
      await fs.rm(path.join(job.dir, file), { force: true });
      unsent.push(input.page);
      continue;
    }
    left -= size;
    (c as { input: Record<string, unknown> }).input = { ...input, pdf: file };
  }
  if (unsent.length > 0) {
    unsent.sort((x, y) => x - y);
    warnings.push(
      `Pages ${unsent.join(', ')} could not be cut for the Scan reader (or the run's time ended before their cut, or they are past the window's answer budget), and are not read; read the file again for a page the time left out.`,
    );
  }
  const asked = calls.filter(
    (c) => c.call !== 'worker' || !unsent.includes((c.input as { page: number }).page),
  );
  return { status: 'ok', calls: asked, ...(warnings.length > 0 ? { warnings } : {}) };
};
