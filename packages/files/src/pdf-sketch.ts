/**
 * The sketch read: the text of a scanned drawing, read part by part by the
 * owner's vision model (plan page 11a16779, section 10.6a; docs/
 * file-ingestion.md, 3b). Pure: no pdfjs, no model call, no I/O. The parser
 * reads the page facts again (the kit job `/pdf/drawing`), then cuts and
 * packs the pieces (the kit job `/pdf/pieces`, server/parser/cad/pdf_pieces.py),
 * both before the first paid call; the extract sends each packed picture to
 * the vision worker
 * (server/api/src/agent/extract/pdf-sketch.ts), and this module holds what
 * both agree on: which pages are read, the prompt, how an answer is parsed,
 * and what the read gives (rows and the file's text).
 *
 * A vision model reads small text badly on a whole-page picture. So only
 * the places where text is are sent, at the page picture's own resolution,
 * each piece with its number: one call reads many pieces and answers
 * `number: text`, and each text goes back on the page with its piece's box.
 *
 * Every scan page of a file is read, up to the per-file cap below, in
 * batches of pages (one parser job a batch) inside the one extract.
 *
 * Nothing is left out in silence. A page past the page cap, a page not
 * reached in the read's time, a page with no picture, a piece that did not
 * fit and a piece the model gave no text for are each stated: in the page's
 * status, in the File tab's count of scan pages not read, or as a row of
 * the `Gaps` tab. A file with a scan page not read is read in part (the cut
 * `scan_pages`).
 */

import type { PdfDrawing, PdfDrawingPage } from './pdf-drawing';
import type { PdfKind } from './pdf-kind';
import type { Box } from './pdf-primitives';
import {
  CONFIDENCE,
  codeColumns,
  inTitleBlockCorner,
  TITLE_BLOCK_MM,
  tokenRows,
  type LineRow,
  type TagRow,
  type TitleBlockMm,
  type WordRow,
} from './pdf-rows';
import { isCutSize, tokensOf } from './pdf-tags';

/** The file kinds whose scan pages are read part by part. */
export const SKETCH_KINDS: readonly PdfKind[] = ['isometric', 'scan', 'other_drawing'];

/** Scan pages of one file the read takes, at most: a bound on what one file
 *  may spend (4 vision calls a page at most, so 2,000 calls). A page past it
 *  is stated (`past_page_cap`) and makes the file partial. Was 10 (decision
 *  P5) until 2026-11-24: never throw data away. */
export const SKETCH_MAX_PAGES = 500;
/** Scan pages one parser job cuts (`/pdf/pieces`): its time and the bytes of
 *  its answer bound it. A file's pages are cut a batch at a time, each batch
 *  asked before the next is cut, so only one batch's pictures are held. */
export const SKETCH_BATCH_PAGES = 10;
/** The share of the extract's time budget the read may ask for (the box's
 *  `extraction_time_budget_minutes`, default 60): no picture is asked after
 *  it, and the pages left are stated (`time`). The rest of the time is for
 *  the write and the extract after it, so the job never runs past its
 *  budget. */
export const SKETCH_TIME_SHARE = 0.5;
/** Packed pictures of one page, at most (decision P5). The parser's cutter
 *  holds the same number (`MAX_PICTURES` in pdf_pieces.py). */
export const SKETCH_MAX_PICTURES = 4;
/** The page picture the pieces are cut from: 300 DPI, or less on a sheet
 *  whose picture would pass the render cap. */
export const SKETCH_SCALE = 300 / 72;
/** Pieces of one page the answer is taken with, at most (the cutter packs
 *  no more: `MAX_PIECES` in pdf_pieces.py). */
export const SKETCH_MAX_PIECES = 400;

/**
 * What the vision model is asked for one packed picture. The answer is
 * parsed by {@link parsePieceAnswer}: one line a piece, `number: text`.
 */
export const SKETCH_PROMPT =
  'This picture holds numbered pieces cut from one scanned engineering drawing. ' +
  'Each piece is inside a thin grey frame, and its number is printed just left of the frame. ' +
  'Read the text in each piece exactly as it is written: keep every letter, digit, dash, slash, ' +
  'dot and inch mark, in the same order. Do not correct, translate, expand or complete anything, ' +
  'and do not describe the piece. ' +
  'Answer with one line for each piece, in the form `number: text`. ' +
  'When a piece holds text on several lines, give them on the one line with ` | ` between. ' +
  'When you cannot read a piece, or it holds no text, answer `number:` with nothing after it. ' +
  'Write nothing else.';

/** One piece of a page: where it is on the page, and where it was packed. */
export type SketchPiece = {
  /** In the page frame: fractions of the shown page, origin top left. */
  box: Box;
  /** The packed picture it is in (an index into the page's pictures). */
  picture: number;
  /** 1 when packed at its own size; less when it was made smaller to fit. */
  scale: number;
};

/**
 * Why a page has no pieces: `no_picture` (it could not be drawn, or the
 * job's time ran out), `refused` (the cutter refused the picture: white, or
 * too large), `over_budget` (the answer's picture budget was used up by the
 * pages before it).
 */
export type SketchPageStatus = 'ok' | 'no_picture' | 'refused' | 'over_budget';

/** The pieces of one page, as the parser gives them. */
export type SketchPagePieces = {
  page: number;
  status: SketchPageStatus;
  /** The resolution the pieces were cut at. */
  dpi: number;
  /** In order: piece `n` of an answer is entry `n - 1`. */
  pieces: SketchPiece[];
  /** Pieces that were cut and not packed: no room in the pictures. */
  notSent: Box[];
  pictures: Buffer[];
};

/**
 * One page's pieces with what the model answered for each of its pictures:
 * `answers[k]` is the answer text for picture `k`, or null when that call
 * did not run. Piece numbers run over the whole page, from 1, in order.
 */
export function sketchPageRead(
  page: SketchPagePieces,
  answers: readonly (string | null)[],
): SketchPageRead {
  const texts = new Map<number, string>();
  page.pictures.forEach((_, k) => {
    const answer = answers[k];
    if (answer === null || answer === undefined) return;
    const numbers = new Set<number>();
    page.pieces.forEach((piece, i) => {
      if (piece.picture === k) numbers.add(i + 1);
    });
    for (const [n, text] of parsePieceAnswer(answer, numbers)) texts.set(n, text);
  });
  const asked = (k: number) => answers[k] !== null && answers[k] !== undefined;
  return {
    page: page.page,
    status:
      page.status === 'ok' && page.pictures.some((_, k) => !asked(k)) ? 'not_read' : page.status,
    dpi: page.dpi,
    pictures: page.pictures.length,
    pieces: page.pieces.map((piece, i) => ({
      box: piece.box,
      text: texts.get(i + 1) ?? null,
      asked: asked(piece.picture),
    })),
    notSent: page.notSent,
  };
}

/** One page after the vision read. */
export type SketchPageRead = {
  page: number;
  /** The page's own status, or `not_read`: a picture of it was not read by
   *  the model (a call before it did not run, so the read stopped), or
   *  `time`: the read's time (SKETCH_TIME_SHARE) was used up before it. */
  status: SketchPageStatus | 'not_read' | 'time';
  dpi: number;
  pictures: number;
  pieces: {
    box: Box;
    /** What the model read; null when it gave no text for the piece. */
    text: string | null;
    /** True when the model answered for the picture this piece is in.
     *  False: the call for that picture did not run, so nothing is known
     *  of the piece. */
    asked: boolean;
  }[];
  notSent: Box[];
};

/** A page the read did not cut: the read stopped before it (`not_read`),
 *  its batch could not be cut (`no_picture`), or its time was used up
 *  (`time`). */
export function sketchPageNone(
  page: number,
  status: 'not_read' | 'no_picture' | 'time',
): SketchPageRead {
  return { page, status, dpi: 0, pictures: 0, pieces: [], notSent: [] };
}

/** The reasons of a scan page not read that a read again can read: the
 *  read's time ran out, a call before it did not run, or its batch could not
 *  be drawn now. Not `refused` or `over_budget` (the same bytes cut the same
 *  way), nor `past_page_cap`: stated, and the file read in part, but a read
 *  again reads them no better. */
export const SKETCH_READ_AGAIN: readonly string[] = ['time', 'not_read', 'no_picture'];

/** The scan pages of a read not read whole, by why: each page's status
 *  that is not `ok`, and `past_page_cap`. */
export function sketchPagesNotRead(read: SketchRead): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of read.pages) if (p.status !== 'ok') out[p.status] = (out[p.status] ?? 0) + 1;
  if (read.pagesPastCap.length > 0) out.past_page_cap = read.pagesPastCap.length;
  return out;
}

/** The sketch read of one file. */
export type SketchRead = {
  /** The vision model that read the pictures. */
  model: string;
  pages: SketchPageRead[];
  /** Scan pages of the file past {@link SKETCH_MAX_PAGES}: not read. */
  pagesPastCap: number[];
  /** The title block box in force for the read's words (the reader's
   *  options). Left out: {@link TITLE_BLOCK_MM}. */
  titleBlock?: TitleBlockMm;
};

/** The page classes the sketch read takes: a picture of a page, or a
 *  drawn page with no text layer. With the office Agent waiting for a
 *  desktop agent, the drawing-lane pages of these classes go to that Agent
 *  instead (@mantle/content book-pages.ts, drawingScanPagesOf). */
export const SKETCH_PAGE_CLASSES: readonly string[] = [
  'scan',
  'scan_hidden_text',
  'raster_with_text',
  'vector_no_text',
];

/** True for a page the sketch read takes: a page of SKETCH_PAGE_CLASSES
 *  that is not a typed document page. */
function isSketchPage(p: PdfDrawingPage): boolean {
  if (p.status !== 'ok' || p.kind === 'document') return false;
  return p.class !== undefined && SKETCH_PAGE_CLASSES.includes(p.class);
}

/**
 * The pages of a drawing the sketch read takes, in page order, and those
 * past the cap. Empty for a file whose kind is no sketch kind.
 */
export function sketchPagesOf(
  drawing: PdfDrawing,
  kind: PdfKind = drawing.kind,
): { pages: number[]; pastCap: number[] } {
  if (!SKETCH_KINDS.includes(kind)) return { pages: [], pastCap: [] };
  const all = drawing.pages.filter(isSketchPage).map((p) => p.page);
  return { pages: all.slice(0, SKETCH_MAX_PAGES), pastCap: all.slice(SKETCH_MAX_PAGES) };
}

/**
 * The texts of one packed picture's answer, by piece number. A line counts
 * when it starts with a number that is one of `numbers` (the pieces of THIS
 * picture: a number the picture does not hold is the model's own, and is
 * dropped), then `:`. The first line of a number wins. A piece with no line,
 * or nothing after its number, has no entry. A piece's text is kept whole:
 * the call's answer is bounded by its tokens (a few a piece), so no text is
 * cut here in silence (the product audit of 2026-11-28).
 */
export function parsePieceAnswer(
  answer: string,
  numbers: ReadonlySet<number>,
): Map<number, string> {
  const out = new Map<number, string>();
  for (const raw of answer.split(/\r?\n/)) {
    // `12: text`, also as a list item (`- 12: text`), with a word before the
    // number (`Piece 12: text`) or another mark after it (`12. text`).
    const m = /^\s*(?:[-*•]\s+)?[`*]*(?:piece\s+)?(\d{1,4})[`*]*\s*(?::|[.)]\s)(.*)$/i.exec(raw);
    if (!m) continue;
    const n = Number(m[1]);
    if (!numbers.has(n) || out.has(n)) continue;
    const text = m[2]!
      .replace(/\p{Cc}/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^`+|`+$/g, '')
      .trim();
    if (text) out.set(n, text);
  }
  return out;
}

/** A place on a scan page where text is and none was read. */
export type SketchGap = {
  box: Box;
  /** `no_text_read`: the piece was sent and the model gave no text for it.
   *  `not_read`: the call for the piece's picture did not run.
   *  `not_sent`: the piece did not fit in the page's pictures. */
  why: 'no_text_read' | 'not_read' | 'not_sent';
};

/** The rows one page's read gives. A word's `line` is its piece's number. */
export type SketchPageRows = {
  words: WordRow[];
  tags: TagRow[];
  lines: LineRow[];
  gaps: SketchGap[];
};

/**
 * The rows of one page's read: a row a word (with its piece's box: the
 * model says what a piece holds, not where in it), the tags and line
 * numbers among them by the same grammar as a text layer, and a gap for
 * each piece with no text. A piece that is a code in a column of codes (the
 * same rule as a text layer's words, on the pieces' boxes: `codeColumns`)
 * gives no tag.
 */
export function sketchPageRows(
  read: SketchPageRead,
  widthMm: number,
  heightMm: number,
  titleBlock: TitleBlockMm = TITLE_BLOCK_MM,
): SketchPageRows {
  const out: SketchPageRows = { words: [], tags: [], lines: [], gaps: [] };
  // The pieces with text, for the rule of a column of codes.
  const withText = read.pieces.flatMap((piece) =>
    piece.text === null ? [] : [{ piece, text: piece.text, box: piece.box }],
  );
  const cells = codeColumns(withText, widthMm, heightMm);
  const inTable = new Set(withText.filter((_, k) => cells[k]).map((t) => t.piece));
  read.pieces.forEach((piece, i) => {
    if (piece.text === null) {
      out.gaps.push({ box: piece.box, why: piece.asked ? 'no_text_read' : 'not_read' });
      return;
    }
    const region = inTitleBlockCorner(piece.box, widthMm, heightMm, titleBlock)
      ? 'title_block'
      : inTable.has(piece)
        ? 'table'
        : 'body';
    // A piece in the title block keeps its region, and its tags.
    const table = region === 'table';
    // `|` stands between the lines of one piece (the prompt asks for it).
    const strs: string[] = [];
    for (const str of piece.text.split(/[\s|]+/).filter(Boolean)) {
      const before = strs.at(-1);
      // A pipe size cut at its space (`1 1/2"`) is one word, as in a text layer.
      if (before && isCutSize(before, str)) strs[strs.length - 1] = `${before} ${str}`;
      else strs.push(str);
    }
    for (const str of strs) {
      const at = out.words.length;
      out.words.push({
        line: i + 1,
        text: str,
        box: piece.box,
        angle: 0,
        sizeMm: 0,
        hidden: false,
        spaced: false,
        region,
      });
      for (const token of tokensOf(str)) {
        const found = tokenRows(token, piece.box, 'ocr', at, CONFIDENCE.ocrLess, table);
        out.tags.push(...found.tags);
        out.lines.push(...found.lines);
      }
    }
  });
  for (const box of read.notSent) out.gaps.push({ box, why: 'not_sent' });
  return out;
}

/**
 * The file's text from the read: for each page read, the text of its
 * markups (typed by a person: the surest text on a scan), then the pieces
 * in reading order, then the tags and line numbers found. Markdown, so a
 * reader sees the pages. '' when nothing was read.
 */
export function sketchMarkdown(drawing: PdfDrawing, read: SketchRead): string {
  const parts: string[] = [];
  for (const page of read.pages) {
    const p = drawing.pages.find((d) => d.page === page.page);
    const texts = page.pieces.map((piece) => piece.text).filter((t): t is string => t !== null);
    const markups = (p?.rows?.markups ?? []).filter((m) => m.text.trim());
    if (texts.length === 0 && markups.length === 0) continue;
    const rows = sketchPageRows(page, p?.widthMm ?? 210, p?.heightMm ?? 297, read.titleBlock);
    const uniq = (values: string[]) => [...new Set(values)];
    const tags = uniq([...rows.tags, ...(p?.rows?.tags ?? [])].map((t) => t.tag));
    const lines = uniq([...rows.lines, ...(p?.rows?.lines ?? [])].map((l) => l.line));
    parts.push(
      [
        `## Page ${page.page}`,
        markups.length > 0
          ? `Markups:\n${markups.map((m) => `- ${m.text.replace(/\s+/g, ' ').trim()}`).join('\n')}`
          : '',
        texts.length > 0 ? `Text read from the scan:\n${texts.join('\n')}` : '',
        tags.length > 0 ? `Tags: ${tags.join(', ')}` : '',
        lines.length > 0 ? `Line numbers: ${lines.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    );
  }
  return parts.join('\n\n');
}
