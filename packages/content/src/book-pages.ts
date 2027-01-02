/**
 * The pages of a PDF its Agents read (pageLanesOf; plan page c607711a,
 * M4: by the lanes of the pages). A book: the rows of the book reader's tab
 * `Pages` whose `Method` is `vision` (a scanned page, Why `scan`, for the
 * Scan reader, whatever its type; a figure, for vision; a book read by an
 * older reader: pages OCR read badly). The Agent `pdf-page-read`
 * gets them as `state.visionPages` (agentInputOf, ./file-database.ts), so it
 * asks for no typed page. The drawing Agent `pdf-sheet-read` gets the
 * drawing-lane pages, and the form Agent `pdf-form-read` the form-lane
 * pages (plan page fd3aac43): at most `formMax` of them, the number the core
 * gives (formLaneMaxOf, ./file-database.ts); every other form page stays in
 * the office lane. Read only, with no model and no parser job:
 * the database is the record. A database with no such tab gives none.
 */
import {
  PAGE_COLUMN,
  PAGE_KIND_FROM,
  PAGES_TAB,
  PDF_PAGE_PICTURE_BELOW,
  PIPELINE_ASK_PAGE_MAX,
  SKETCH_PAGE_CLASSES,
  fileDbPaths,
  pageLaneOfKind,
} from '@mantle/files';
import { readTabColumns, runTableSql } from '@mantle/tabledb';

/** The Method of a page the book reader left to vision (pdf_pages.py). */
export const VISION_METHOD = 'vision';

/** The Why of a scanned page of a book (pdf_pages.py): the Scan reader
 *  reads it. A page of another Why (`failed`: pdfium could not draw it)
 *  keeps vision. */
export const SCAN_WHY = 'scan';

/** The classes of a page with no text layer to read (a drawing reader's
 *  Class): the Scan reader reads such an office page of a drawing file. */
const NO_TEXT_CLASSES: readonly string[] = ['scan', 'raster_with_text'];

/** A row of the tab Pages as the lanes read it (a column the tab lacks is
 *  null). */
export type LaneRow = Readonly<Record<string, unknown>>;

/** The columns the lanes read (`Page` is PAGE_COLUMN; a plain name here,
 *  so a test that mocks part of @mantle/files can load this module). */
export const LANE_COLUMNS = [
  'Page',
  'Method',
  'Why',
  'Class',
  'Kind',
  'Kind from',
  'Decider confidence',
] as const;

/** The pages the PDF Agents read, by the lanes of the pages. */
export type PageLanes = {
  /** The office Agent's (pdf-page-read): the pages it reads. */
  office: number[];
  /** Of those, the pages the Scan reader reads (cut as a one-page PDF). */
  scan: number[];
  /** The drawing Agent's (pdf-sheet-read): a book's drawing-lane pages; a
   *  drawing file's pages but the Scan reader's, or null when the Scan
   *  reader reads none of them (it reads from page 1, as before M4). */
  drawing: number[] | null;
  /** The form Agent's (pdf-form-read): the first `formMax` pages of a used
   *  `form` answer (plan page fd3aac43, the form lane), in a book and in a
   *  drawing file. */
  form: number[];
};

/**
 * The pages each PDF Agent reads, by the lanes of the pages (pure; plan page
 * c607711a, M4). The lane of a page: the route of its used answer (`Kind
 * from` is `decider`), else its file's lane (a book, whose tab Pages says
 * each page's `Method`: office; else drawing).
 * So with no used answer every Agent reads as before M4.
 *
 * - The office Agent reads, in a book, every scanned page (`Method`
 *   `vision`, `Why` `scan`: the Scan reader), a form and a drawing page too:
 *   that read is the page's text, and the file's summary, facts and
 *   passages come from the page text alone. The form Agent and the drawing
 *   Agent read their fields and tags of it beside. Of the other pages its
 *   reader marked, those of the office lane. In a drawing file, its
 *   office-lane pages with no text layer (Class `scan`,
 *   `raster_with_text`), for the Scan reader.
 * - On a live box (`live`: the box's `uses.pdf_kind.mode`, which its
 *   caller reads) it also reads a page whose picture is kept (Jason,
 *   2026-11-23): an answer under PDF_PAGE_PICTURE_BELOW (`decider`, or
 *   `rules: low confidence`), a page with a text layer too: vision reads it
 *   and its picture is saved with that text. Never in shadow: a row of an
 *   older shadow read may say `rules: low confidence` too.
 * - The drawing Agent reads, in a book, its drawing-lane pages; in a drawing
 *   file, every page but those the Scan reader reads (an office page with a
 *   text layer keeps its sheet read, so no identifier of it is lost).
 * - The form Agent reads the form-lane pages: a used answer `form` (one
 *   rule, no second detector), the first `formMax` of them. `formMax` is
 *   what the form Agent will read of this file (formLaneMaxOf, in
 *   ./file-database.ts: 0 when it is off where the file lives, or the file
 *   is past its size). In a drawing file such a page is not the office
 *   Agent's (a page of a live read under 0.75 keeps its picture and is read
 *   by both, as any such page). A form page past `formMax` is an office
 *   page, as before the form lane: no form page is read by nobody.
 */
export function pageLanesOf(rows: readonly LaneRow[], live = false, formMax = 0): PageLanes {
  // A book's tab Pages says how each page was read (`Method`, the book
  // reader's); a drawing reader's has no such column.
  const book = rows.some((r) => typeof r.Method === 'string');
  const office: number[] = [];
  const scan: number[] = [];
  const drawing: number[] = [];
  const form: number[] = [];
  /** A drawing file's pages but those the Scan reader reads. */
  const notScanned: number[] = [];
  for (const r of [...rows].sort((a, b) => Number(a[PAGE_COLUMN]) - Number(b[PAGE_COLUMN]))) {
    const page = Number(r[PAGE_COLUMN]);
    if (!Number.isInteger(page) || page < 1) continue;
    const from = r['Kind from'];
    const used = from === PAGE_KIND_FROM.decider;
    const named =
      (used ? pageLaneOfKind(typeof r.Kind === 'string' ? r.Kind : null) : null) ??
      (book ? 'office' : 'drawing');
    // A form page past what the form Agent reads is an office page.
    const lane = named === 'form' && form.length >= formMax ? 'office' : named;
    const conf = r['Decider confidence'];
    const keep =
      live &&
      (used || from === PAGE_KIND_FROM.low) &&
      typeof conf === 'number' &&
      conf < PDF_PAGE_PICTURE_BELOW;
    const marked = book
      ? r.Method === VISION_METHOD && (lane === 'office' || r.Why === SCAN_WHY)
      : lane === 'office' && typeof r.Class === 'string' && NO_TEXT_CLASSES.includes(r.Class);
    const scanned = marked && (!book || r.Why === SCAN_WHY);
    if (marked || keep) office.push(page);
    if (scanned) scan.push(page);
    if (lane === 'drawing') drawing.push(page);
    if (lane === 'form') form.push(page);
    if (!scanned) notScanned.push(page);
  }
  if (book) return { office, scan, drawing, form };
  return { office, scan, drawing: scan.length > 0 ? notScanned : null, form };
}

/** The page groups of a PDF (DocLang phase 2, D1; docs/pipelines.md, "The
 *  DocLang writer"). */
export type PdfGroups = {
  /** The pages fall in 2 or more groups: the core writes its `.dclg` from
   *  its own read (./doclang-file.ts). */
  mixed: boolean;
  /** Every page that is not blank, in order. */
  pages: number[];
  /** The last page of the tab (blank or not): the PDF's pages. */
  last: number;
  typed: number[];
  scan: number[];
  form: number[];
  drawing: number[];
};

/** The Method of a blank page of a book (pdf_pages.py): in no group. */
const BLANK_METHOD = 'blank';

/**
 * The mixed test (D1), one rule on the rows of a PDF's tab Pages after the
 * page types. Only a book (`kind`, the router's) can be mixed. A blank page
 * (`Method` blank) is in no group. The lane of a page is pageLanesOf's,
 * with no cap on the form pages (D1 counts the groups, not what the form
 * Agent reads): form, drawing, and of the other pages a scanned one (Why
 * `scan`); the rest is typed. Mixed: 2 or more groups. Pure.
 */
export function pdfGroupsOf(rows: readonly LaneRow[], kind: string | undefined): PdfGroups {
  const lanes = pageLanesOf(rows, false, Number.MAX_SAFE_INTEGER);
  const blank = new Set(
    rows.filter((r) => r.Method === BLANK_METHOD).map((r) => Number(r[PAGE_COLUMN])),
  );
  const pages = [
    ...new Set(
      rows
        .map((r) => Number(r[PAGE_COLUMN]))
        .filter((n) => Number.isInteger(n) && n >= 1 && !blank.has(n)),
    ),
  ].sort((a, b) => a - b);
  const keep = (of: readonly number[] | null) => (of ?? []).filter((n) => !blank.has(n));
  const form = keep(lanes.form);
  const drawing = keep(lanes.drawing);
  const own = new Set([...form, ...drawing]);
  const scan = keep(lanes.scan).filter((n) => !own.has(n));
  const other = new Set([...own, ...scan]);
  const typed = pages.filter((n) => !other.has(n));
  const groups = [typed, scan, form, drawing].filter((g) => g.length > 0).length;
  const last = rows.reduce((m, r) => {
    const n = Number(r[PAGE_COLUMN]);
    return Number.isInteger(n) && n > m ? n : m;
  }, 0);
  return { mixed: kind === 'book' && groups >= 2, pages, last, typed, scan, form, drawing };
}

/** The page groups of the PDF database at `sqlite` (pdfGroupsOf of its tab
 *  Pages). Read only, no model. A database with no tab Pages: not mixed. */
export function pdfGroupsAt(sqlite: string, kind: string | undefined): PdfGroups {
  try {
    const [rows] = readTabColumns(sqlite, [{ tab: PAGES_TAB, columns: LANE_COLUMNS }]);
    return pdfGroupsOf(rows ?? [], kind);
  } catch {
    return pdfGroupsOf([], kind);
  }
}

/** The lanes of the PDF database at `sqlite` (pageLanesOf of its tab
 *  Pages). Read only, with no model and no parser job: the database is the
 *  record. Throws what the read throws. */
function lanesAt(sqlite: string, live: boolean, formMax: number): PageLanes {
  const [rows] = readTabColumns(sqlite, [{ tab: PAGES_TAB, columns: LANE_COLUMNS }]);
  return pageLanesOf(rows ?? [], live, formMax);
}

/** The pages the office Agent (pdf-page-read) reads, in order, at most
 *  PIPELINE_ASK_PAGE_MAX of them (pageLanesOf; a count: a page past 10,000
 *  of a longer book is one like any); [] when the database has no `Pages`
 *  tab or it cannot be read. `formMax`: formLaneMaxOf of the file. */
export async function bookVisionPagesOf(
  sqlite: string,
  live: boolean,
  formMax: number,
): Promise<number[]> {
  try {
    return lanesAt(sqlite, live, formMax).office.slice(0, PIPELINE_ASK_PAGE_MAX);
  } catch {
    return [];
  }
}

/** How many pages the office Agent reads, all of them (a book past
 *  PIPELINE_ASK_PAGE_MAX marked pages counts those past it too: they are not
 *  read, and its count says so). 0 when the database has no such tab or it
 *  cannot be read. */
export async function bookVisionPageCountOf(
  file: {
    id: string;
    sha256: unknown;
  },
  live: boolean,
  formMax: number,
): Promise<number> {
  const paths = fileDbPaths(file.id, file.sha256);
  if (!paths) return 0;
  try {
    return lanesAt(paths.sqlite, live, formMax).office.length;
  } catch {
    return 0;
  }
}

/** The form-lane pages the form Agent (pdf-form-read) reads (pageLanesOf),
 *  in order, at most `formMax`; [] when the database has no `Pages` tab or
 *  it cannot be read. */
export async function formLanePagesOf(sqlite: string, formMax: number): Promise<number[]> {
  try {
    return lanesAt(sqlite, false, formMax).form;
  } catch {
    return [];
  }
}

/**
 * The scan pages of a drawing file that the sketch read takes (the drawing
 * lane, a page class of SKETCH_PAGE_CLASSES), in order; [] for a book. With
 * the office Agent waiting for a desktop agent the core pays for no scan
 * read of the file (scanWaitsForDesktop, ./file-database.ts), so these pages
 * go to the office Agent, for the Scan reader, beside its own (agentInputOf).
 * The drawing Agent still reads them too. Pure.
 */
export function drawingScanPagesOfRows(rows: readonly LaneRow[]): number[] {
  if (rows.some((r) => typeof r.Method === 'string')) return [];
  // The office Agent's own pages and the form Agent's are not of the
  // drawing lane: every other page of a drawing file is.
  const lanes = pageLanesOf(rows);
  const taken = new Set([...lanes.office, ...lanes.form]);
  const out: number[] = [];
  for (const r of rows) {
    const page = Number(r[PAGE_COLUMN]);
    if (!Number.isInteger(page) || page < 1 || taken.has(page)) continue;
    if (typeof r.Class === 'string' && SKETCH_PAGE_CLASSES.includes(r.Class)) out.push(page);
  }
  return [...new Set(out)].sort((a, b) => a - b).slice(0, PIPELINE_ASK_PAGE_MAX);
}

/** drawingScanPagesOfRows of the database at `sqlite`; [] when it has no
 *  `Pages` tab or it cannot be read. */
export function drawingScanPagesOf(sqlite: string): number[] {
  try {
    const [rows] = readTabColumns(sqlite, [{ tab: PAGES_TAB, columns: LANE_COLUMNS }]);
    return drawingScanPagesOfRows(rows ?? []);
  } catch {
    return [];
  }
}

/** The drawing-lane pages the drawing Agent (pdf-sheet-read) reads
 *  (pageLanesOf): null for a drawing file with no office-lane page (it
 *  reads from page 1), and for a database that cannot be read. */
export async function drawingLanePagesOf(sqlite: string): Promise<number[] | null> {
  try {
    // A form page is never of the drawing lane: formMax does not count.
    return lanesAt(sqlite, false, 0).drawing;
  } catch {
    return null;
  }
}

/**
 * The pages of a book at these bytes the office Agent reads, as a set: the
 * pages a book's page pictures are counted against (each has its page
 * picture, saved by the Agent, G1). Empty when the database has no such tab
 * or cannot be read.
 */
export async function bookVisionPageSetOf(
  file: {
    id: string;
    sha256: unknown;
  },
  live: boolean,
  formMax: number,
): Promise<Set<number>> {
  const paths = fileDbPaths(file.id, file.sha256);
  return new Set(paths ? await bookVisionPagesOf(paths.sqlite, live, formMax) : []);
}

/**
 * The pages of a book at these bytes an Agent reads from a picture of the
 * whole page: the office lane (G1: its page picture is saved with its text)
 * and the form lane (the form Agent reads its picture into the tab Form
 * fields). The core's picture pass leaves out a full-page picture of these
 * pages, so no page is pictured or read by vision twice. Empty when the
 * database has no such tab or cannot be read.
 */
export async function bookPagePictureSetOf(
  file: {
    id: string;
    sha256: unknown;
  },
  live: boolean,
  formMax: number,
): Promise<Set<number>> {
  const paths = fileDbPaths(file.id, file.sha256);
  if (!paths) return new Set();
  try {
    const lanes = lanesAt(paths.sqlite, live, formMax);
    return new Set([...lanes.office.slice(0, PIPELINE_ASK_PAGE_MAX), ...lanes.form]);
  } catch {
    return new Set();
  }
}

/** The free evidence of a scanned page, from the tab `Pages`: its text lines
 *  counted from its picture with no OCR, and its paper (a name or `W x H
 *  mm`: a drawing sheet makes no line check, isSheetPaper in
 *  @mantle/runtime) (the Scan reader's check, docs/ai-workers.md "The Scan
 *  reader"). */
export type BookScanEvidence = { lines: number | null; paper: string | null };

/**
 * The pages the Scan reader reads (pageLanesOf: in a book, the pages
 * marked `vision` with Why `scan`; in a drawing file, its office-lane
 * pages with no text layer), in order, at most PIPELINE_ASK_PAGE_MAX of
 * them. [] when the tab cannot be read (a book read by an older reader has
 * no Why: read it again to read its scans).
 */
export async function bookScanPagesOf(sqlite: string, formMax: number): Promise<number[]> {
  try {
    return lanesAt(sqlite, false, formMax).scan.slice(0, PIPELINE_ASK_PAGE_MAX);
  } catch {
    return [];
  }
}

/**
 * The pages of a book that lie sideways, with the turn in degrees clockwise
 * that makes each upright (the tab Pages' Turn, pdf_pages.py turn_of): the
 * Agents draw them turned. Empty when the tab has no Turn (a book read by
 * pdf-pages before 1.5.0) or cannot be read.
 */
export function bookPageTurnsOf(sqlite: string): Record<string, 90 | 270> {
  const out: Record<string, 90 | 270> = {};
  try {
    const [rows] = readTabColumns(sqlite, [{ tab: PAGES_TAB, columns: [PAGE_COLUMN, 'Turn'] }]);
    for (const r of rows ?? []) {
      const turn = Number(r.Turn);
      if (turn === 90 || turn === 270) out[String(r[PAGE_COLUMN])] = turn;
    }
  } catch {
    return {};
  }
  return out;
}

/** The most pages one evidence read takes: an Agent window's (15) and more. */
export const SCAN_EVIDENCE_PAGES_MAX = 100;

/**
 * The evidence of these pages (at most SCAN_EVIDENCE_PAGES_MAX, one read),
 * by page; a page that is not a Scan reader page has none. Empty when the
 * tab cannot be read.
 */
export async function bookScanEvidenceOf(
  sqlite: string,
  pages: readonly number[],
): Promise<Map<number, BookScanEvidence>> {
  const out = new Map<number, BookScanEvidence>();
  const want = [...new Set(pages.filter((n) => Number.isInteger(n) && n >= 1))].slice(
    0,
    SCAN_EVIDENCE_PAGES_MAX,
  );
  if (want.length === 0) return out;
  try {
    const r = await runTableSql(
      sqlite,
      `SELECT "${PAGE_COLUMN}", "Lines", "Paper" FROM "${PAGES_TAB}" ` +
        `WHERE "Method" = '${VISION_METHOD}' AND "Why" = '${SCAN_WHY}' ` +
        `AND "${PAGE_COLUMN}" IN (${want.join(',')})`,
      { cap: SCAN_EVIDENCE_PAGES_MAX },
    );
    for (const [page, lines, paper] of r.rows) {
      const n = Number(page);
      if (!Number.isInteger(n) || n < 1) continue;
      const l = Number(lines);
      out.set(n, {
        lines: lines !== null && lines !== undefined && Number.isInteger(l) && l >= 0 ? l : null,
        paper: typeof paper === 'string' && paper ? paper : null,
      });
    }
  } catch {
    return new Map();
  }
  return out;
}

/** How the pages of a book were read, counted (docs/ai-workers.md, "The Scan
 *  reader"): by its text layer, by local OCR (a book read by an older
 *  reader), blank, by the Scan reader, by vision (a figure), and `unread`:
 *  marked for the Agent with no text (its run has not read it, there is no
 *  Scan reader, or the Scan reader's read was judged bad). */
export type BookPageMethods = {
  text: number;
  ocr: number;
  blank: number;
  scanReader: number;
  vision: number;
  unread: number;
};

/** The Agent's tab of page text (pdf-page-read) and the prefix of the Model
 *  of a page the Scan reader read (server/api pipeline-ask.ts). */
const PAGE_TEXT_TAB = 'Page text';
const SCAN_READER_MODEL_LIKE = 'scan_reader:%';

/**
 * The read of each page of a book, counted from its database: the book
 * reader's tab `Pages` and the Agent's tab `Page text` (its row's Model says
 * which reader read a marked page). Null when the database has no `Pages`
 * tab (no book) or cannot be read. Live: read from the database each time,
 * never stored.
 */
export async function bookPageMethodsOf(sqlite: string): Promise<BookPageMethods | null> {
  // Every column has its own name: a reply row is keyed by name, so two
  // unnamed `0`s would be one.
  const counts = (joined: boolean) =>
    `SELECT sum(p."Method" = 'text') AS n_text, sum(p."Method" = 'ocr') AS n_ocr, ` +
    `sum(p."Method" = 'blank') AS n_blank, ` +
    (joined
      ? `sum(p."Method" = '${VISION_METHOD}' AND coalesce(t."Text", '') <> '' AND t."Model" LIKE '${SCAN_READER_MODEL_LIKE}') AS n_scan, ` +
        `sum(p."Method" = '${VISION_METHOD}' AND coalesce(t."Text", '') <> '' AND coalesce(t."Model", '') NOT LIKE '${SCAN_READER_MODEL_LIKE}') AS n_vision, ` +
        `sum(p."Method" = '${VISION_METHOD}' AND coalesce(t."Text", '') = '') AS n_unread ` +
        `FROM "${PAGES_TAB}" p LEFT JOIN "${PAGE_TEXT_TAB}" t ` +
        // A number column is a REAL: 5 reads as '5.0' in text, the Agent's key
        // is 'page-5'.
        `ON t."Key" = 'page-' || CAST(p."${PAGE_COLUMN}" AS INTEGER)`
      : `0 AS n_scan, 0 AS n_vision, sum(p."Method" = '${VISION_METHOD}') AS n_unread ` +
        `FROM "${PAGES_TAB}" p`);
  const read = async (joined: boolean) => {
    const r = await runTableSql(sqlite, counts(joined), { cap: 1 });
    const [text, ocr, blank, scanReader, vision, unread] = (r.rows[0] ?? []).map((v) =>
      Number.isFinite(Number(v)) ? Number(v) : 0,
    );
    return {
      text: text ?? 0,
      ocr: ocr ?? 0,
      blank: blank ?? 0,
      scanReader: scanReader ?? 0,
      vision: vision ?? 0,
      unread: unread ?? 0,
    };
  };
  try {
    return await read(true);
  } catch {
    // No tab of page text yet (the Agent never ran): every marked page is
    // unread.
    try {
      return await read(false);
    } catch {
      return null;
    }
  }
}
