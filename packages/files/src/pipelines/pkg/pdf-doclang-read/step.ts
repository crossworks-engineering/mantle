/**
 * The Agent `pdf-doclang-read` (docs/pipelines.md, "The DocLang Agent"): it
 * reads the pages of a PDF into DocLang with the DocLang reader (IBM Granite
 * Docling), one row a page in the tab `DocLang` and one row an item in the
 * tab `DocLang items` (the core writes both: pipeline-agent.ts
 * agentDoclangRows). It starts on demand only, never at upload: a person
 * runs it on a file.
 *
 * The pages: page 1 on, up to the option `pages` (40 at most and by
 * default). A page past the option is not read, and a warning names them,
 * so the core shows the run as not complete (runAgentOnFile).
 *
 * A mixed PDF (DocLang phase 2, docs/pipelines.md "The DocLang writer"):
 * the core reads it in page windows and names every page that is not
 * blank (`state.doclangPages`). The step then reads the named pages of its
 * window (`pageFrom` to `pageTo`; the body is the window's PDF, its pages
 * from 1), keyed by their page in the file. The option `pages` does not
 * count there: every named page is read.
 *
 * Its one step draws each page whole at 144 dots an inch (the model card's
 * size; a Letter page is 1224 x 1584) in the parser's pdfjs child, and asks
 * the DocLang reader one ask a page, keyed `page-<N>`. The picture budget
 * is pdf-form-read's: a PNG, or a colour JPEG (quality 90) past its share of
 * the run's budget; a picture still past it, or a blank one, is not asked,
 * with a warning. A DocLang ask names no field: the core asks for the whole
 * page with the fixed prompt `<doclang>`. The step writes nothing but its
 * pictures, keeps no state and has no second step.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { withPdf } from '../../../pdf-open';
import {
  DOCLANG_WORKER,
  PAGE_ASK_KEY_PREFIX,
  PIPELINE_PAGE_NUMBER_MAX,
  PIPELINE_DOCLANG_PAGES_MAX,
  PIPELINE_PICTURES_MAX_BYTES,
  type PipelineCall,
  type PipelineStep,
} from '../../contract';

/** The kinds of the PDF router whose PDF has a database: a book, and a PDF
 *  drawing of any kind (pdf-form-read's). Not a `document` (no database). */
export const KINDS: readonly string[] = [
  'book',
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

/** The page cap of the option `pages`, and the most asks of a file. */
export const PAGES_MAX = PIPELINE_DOCLANG_PAGES_MAX;

/** The picture of a page: 144 dots an inch, its longest side 2400 pixels
 *  at most, a colour JPEG of quality 90 when its PNG is past its share of
 *  the run's budget (pdf-form-read's rule). */
export const PAGE_DPI = 144;
export const MAX_SIDE = 2400;
export const PICTURE_MAX_BYTES = 4 * 1024 * 1024;
export const PAGE_SHARE_BYTES = Math.floor(PIPELINE_PICTURES_MAX_BYTES / PAGES_MAX);

const isPng = (b: Buffer) => b.length >= 4 && b[0] === 0x89 && b[1] === 0x50;

/** The pages the step reads: the option `pages`, 1 to PAGES_MAX. */
export function pagesOf(options: Readonly<Record<string, unknown>>): number {
  const n = options.pages;
  return typeof n === 'number' && Number.isInteger(n)
    ? Math.min(PAGES_MAX, Math.max(1, n))
    : PAGES_MAX;
}

/** The pages the core names in a mixed run (`state.doclangPages`), each a
 *  whole number from 1, once each, in order; null when none are named. */
export function doclangPagesOf(state: unknown): number[] | null {
  const raw = (state as { doclangPages?: unknown } | null)?.doclangPages;
  if (!Array.isArray(raw)) return null;
  const pages = raw.filter(
    (n): n is number => Number.isInteger(n) && n >= 1 && n <= PIPELINE_PAGE_NUMBER_MAX,
  );
  return [...new Set(pages)].sort((a, b) => a - b);
}

export const step: PipelineStep = async (req, job) => {
  const ext = (req.file?.ext ?? '').toLowerCase();
  if (ext !== 'pdf' || req.kind === undefined || !KINDS.includes(req.kind)) {
    return { status: 'not_mine' };
  }
  const named = doclangPagesOf(req.state);
  if (named && req.pageFrom !== undefined) return windowStep(req, job, named);
  const count = await withPdf(await job.bytes(), {}, async ({ doc }) => doc.numPages).catch(
    () => null,
  );
  // A run that cannot draw a page ends `failed`: nothing is asked or
  // written, so the paid rows of a run before stay as they are.
  const failed = (why: string) => ({ status: 'failed' as const, warnings: [why] });
  if (count === null) return failed('The file could not be opened.');
  if (count < 1) return { status: 'not_mine' };
  const last = Math.min(count, pagesOf(req.options));
  const pages = Array.from({ length: last }, (_, i) => i + 1);
  const drawn = await job.pdfPictures(
    pages.map((pageNumber) => ({
      pageNumber,
      scale: PAGE_DPI / 72,
      maxSide: MAX_SIDE,
      maxBytes: PAGE_SHARE_BYTES,
      // A scanned page is one large image: it is drawn, not white.
      largeImages: true,
    })),
    job.deadline,
  );
  const lost = pages.findIndex((_, i) => !drawn[i]);
  if (lost >= 0) return failed(`Page ${pages[lost]} could not be drawn.`);

  const warnings: string[] = [];
  // The pages past the option: not read, never in silence.
  if (count > last) {
    warnings.push(
      `Pages ${last + 1} to ${count} are past the pages option (${last}): this run does not read them.`,
    );
  }
  return asksOf(job, pages, drawn, warnings);
};

/** A window of a mixed run: the named pages in it, drawn from the window's
 *  PDF (its page 1 is `pageFrom`), keyed by their page in the file. */
const windowStep = async (
  req: Parameters<PipelineStep>[0],
  job: Parameters<PipelineStep>[1],
  named: readonly number[],
): ReturnType<PipelineStep> => {
  const from = req.pageFrom!;
  const to = req.pageTo ?? from;
  const pages = named.filter((n) => n >= from && n <= to);
  if (pages.length === 0) return { status: 'ok', calls: [] };
  const drawn = await job.pdfPictures(
    pages.map((n) => ({
      pageNumber: n - from + 1,
      scale: PAGE_DPI / 72,
      maxSide: MAX_SIDE,
      maxBytes: PAGE_SHARE_BYTES,
      largeImages: true,
    })),
    job.deadline,
  );
  const lost = pages.findIndex((_, i) => !drawn[i]);
  if (lost >= 0) return { status: 'failed', warnings: [`Page ${pages[lost]} could not be drawn.`] };
  return asksOf(job, pages, drawn, []);
};

/** The asks of drawn pages: one a page, keyed `page-<N>`; a blank picture
 *  or one past the budget is not asked, with a warning. */
async function asksOf(
  job: Parameters<PipelineStep>[1],
  pages: readonly number[],
  drawn: Awaited<ReturnType<Parameters<PipelineStep>[1]['pdfPictures']>>,
  warnings: string[],
): ReturnType<PipelineStep> {
  const calls: PipelineCall[] = [];
  /** The bytes of pictures the run may still send (the parser's budget). */
  let left = PIPELINE_PICTURES_MAX_BYTES;
  for (const [i, n] of pages.entries()) {
    const p = drawn[i]!;
    const key = `${PAGE_ASK_KEY_PREFIX}${n}`;
    if (p.blank) {
      warnings.push(`The picture of page ${n} is blank, and is not read.`);
      continue;
    }
    if (p.png.length > Math.min(PICTURE_MAX_BYTES, left)) {
      warnings.push(
        `The picture of page ${n} is over 4 MB or past the budget of the run, and is not read.`,
      );
      continue;
    }
    left -= p.png.length;
    const file = `${key}.${isPng(p.png) ? 'png' : 'jpg'}`;
    await fs.writeFile(path.join(job.dir, file), p.png);
    calls.push({
      call: 'worker',
      worker: DOCLANG_WORKER,
      key,
      input: { picture: file, fields: [], page: n },
    });
  }
  return { status: 'ok', calls, ...(warnings.length > 0 ? { warnings } : {}) };
}
