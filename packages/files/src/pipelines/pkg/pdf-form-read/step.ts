/**
 * The Agent `pdf-form-read` (docs/pipelines.md, "The form lane"; plan page
 * fd3aac43): it reads the filled-in form pages of a PDF into the tab `Form
 * fields`, one row a field (Page, Section, Label, Value, Kind, Sure), so SQL
 * finds a form by its answers.
 *
 * The pages: the form-lane pages the core names (`state.formPages`): a page
 * the page decider typed `form` with a used answer (pageLanesOf in
 * packages/content/src/book-pages.ts). One rule: no other page is a form
 * page, and a file with none is `not_mine` (no picture, no call).
 *
 * Its one step draws each page whole, at the size the phase 0 bench sent
 * (144 dots an inch: a Letter page is 1224 x 1584), in the parser's pdfjs
 * child, and asks the vision worker one form ask a page, keyed `page-<N>`.
 * A page is a PNG, or a colour JPEG (quality 90) when its PNG is past its
 * share of the run's picture budget, so the 40 pages of a run fit in it.
 * A named page with no ask (blank, or still past the budget) is said in a
 * warning, and the core shows the run as not complete (runAgentOnFile).
 * A form ask names no field: the core asks for every field the page shows,
 * with its own fixed question (ASK_FORM_QUESTION, pipeline-agent.ts), and
 * checks the answer as data. The step writes nothing but its pictures,
 * keeps no state and has no second step: the core makes the paid calls and
 * writes the rows. For a desktop agent it draws only the part of its asks
 * the core names (../../ask-part.ts).
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { withPdf } from '../../../pdf-open';
import { askPartOf, drawAsks } from '../../ask-part';
import {
  PAGE_ASK_KEY_PREFIX,
  PIPELINE_FORM_PAGES_MAX,
  PIPELINE_PAGE_NUMBER_MAX,
  PIPELINE_PICTURES_MAX_BYTES,
  VISION_WORKER,
  pageTurnOf,
  type PipelineCall,
  type PipelineStep,
} from '../../contract';

/** The kinds of the PDF router whose database has a tab Pages with page
 *  types: a book, and a PDF drawing of any kind. Not a `document` (no
 *  database). */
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

/** The page cap of the option `pages`, and the most asks of a file: one a
 *  page. The core names no more form pages than this (formLaneMaxOf). */
export const PAGES_MAX = PIPELINE_FORM_PAGES_MAX;

/** The picture of a page: 144 dots an inch (the bench's, and the Scan
 *  reader's check sees the same), its longest side 2400 pixels at most. A
 *  PNG (a typed form stays sharp and small), or a colour JPEG of quality 90
 *  when the PNG is past PAGE_SHARE_BYTES, its share of the run's budget (a
 *  colour scan as a PNG is 3 to 6 MB: 64 MB held 12 to 20 of them; as a
 *  JPEG a scanned Letter page is well under 1 MB, and small handwriting
 *  stays legible at quality 90). All the pictures of a run stay in the
 *  parser's budget of an answer (PIPELINE_PICTURES_MAX_BYTES): a picture
 *  over PICTURE_MAX_BYTES or past what is left of it is not asked, with a
 *  warning, and the run is not complete. */
export const PAGE_DPI = 144;
export const MAX_SIDE = 2400;
export const PICTURE_MAX_BYTES = 4 * 1024 * 1024;
export const PAGE_SHARE_BYTES = Math.floor(PIPELINE_PICTURES_MAX_BYTES / PAGES_MAX);

const isPng = (b: Buffer) => b.length >= 4 && b[0] === 0x89 && b[1] === 0x50;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The pages the step reads: the option `pages`, 1 to PAGES_MAX. */
export function pagesOf(options: Readonly<Record<string, unknown>>): number {
  const n = options.pages;
  return typeof n === 'number' && Number.isInteger(n)
    ? Math.min(PAGES_MAX, Math.max(1, n))
    : PAGES_MAX;
}

/** The form-lane pages the core names (`state.formPages`), each a whole
 *  number from 1, once each, in order; [] when none are named. */
export function formPagesOf(state: unknown): number[] {
  if (!isObject(state) || !Array.isArray(state.formPages)) return [];
  const pages = state.formPages.filter(
    (n): n is number => Number.isInteger(n) && n >= 1 && n <= PIPELINE_PAGE_NUMBER_MAX,
  );
  return [...new Set(pages)].sort((a, b) => a - b);
}

export const step: PipelineStep = async (req, job) => {
  const startedAt = Date.now();
  const ext = (req.file?.ext ?? '').toLowerCase();
  if (ext !== 'pdf' || req.kind === undefined || !KINDS.includes(req.kind)) {
    return { status: 'not_mine' };
  }
  const named = formPagesOf(req.state);
  if (named.length === 0) return { status: 'not_mine' };
  // The named pages that are there, up to the cap. No page is drawn here.
  const pages = await withPdf(await job.bytes(), {}, async ({ doc }) =>
    named.filter((n) => n <= doc.numPages).slice(0, pagesOf(req.options)),
  ).catch(() => null);
  // A run that cannot draw a page ends `failed`: nothing is asked or
  // written, so the paid rows of a run before stay as they are.
  const failed = (why: string) => ({ status: 'failed' as const, warnings: [why] });
  if (!pages) return failed('The file could not be opened.');
  if (pages.length === 0) return { status: 'not_mine' };
  const out = await drawAsks(
    job,
    pages.map((page) => ({ key: `${PAGE_ASK_KEY_PREFIX}${page}`, page })),
    ({ page }) => ({
      pageNumber: page,
      // A form put in sideways is drawn upright.
      turn: pageTurnOf(req.state, page),
      scale: PAGE_DPI / 72,
      maxSide: MAX_SIDE,
      // Past its share of the budget: a colour JPEG (quality 90).
      maxBytes: PAGE_SHARE_BYTES,
      // A scanned form is one large image: it is drawn, not white.
      largeImages: true,
    }),
    askPartOf(req.state),
    startedAt,
  );
  if ('lost' in out) return failed(`Page ${out.lost.page} could not be drawn.`);

  const calls: PipelineCall[] = [];
  const warnings: string[] = [];
  /** The bytes of pictures the run may still send (the parser's budget). */
  let left = PIPELINE_PICTURES_MAX_BYTES;
  for (const [i, { key, page: n }] of out.asks.entries()) {
    const p = out.drawn[i]!;
    // A picture with nothing drawn on it is never read: the model would
    // answer for a white page.
    if (p.blank) {
      warnings.push(`The picture of page ${n} is blank, and is not read.`);
      continue;
    }
    // Not asked, said in a warning: the core sees the page has no ask and
    // shows the run as not complete, so it is never left out in silence.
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
      worker: VISION_WORKER,
      key,
      input: { picture: file, fields: [], page: n },
    });
  }
  return {
    status: 'ok',
    calls,
    ...(out.part ? { state: { askPart: out.part } } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
};
