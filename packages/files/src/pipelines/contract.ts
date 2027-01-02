/**
 * The pipeline contract: pure types and constants, no I/O. A pipeline reads
 * a file and writes the file's database (docs/pipelines.md). In phase 1 the
 * only pipelines are the built-in readers (./builtin.ts), each one step with
 * one `file_tabs_write` call, done in process by writeRowsOrWord
 * (packages/content/src/file-database.ts). The steps, calls and answers are
 * fixed now so a later phase adds code and breaks nothing.
 */
import type { DwfRenderFn } from '../dwf-images';
import type { EyeFn, RenderFn } from '../pdf-drawing';
import type { PageWindow, RenderedWindow } from '../rasterize';
import type { SpilledTab } from '../sheet-spill';
import type { ParsedSheet } from '../sheet-to-grid';
import type { ExtractWeight } from '../slug';

/** The contract version. It changes only when the contract breaks. */
export const PIPELINE_API = 1;
/** Steps one run may have (plan 3.4). */
export const PIPELINE_STEPS_MAX = { router: 2, pipeline: 4 } as const;
/** The one write tool of the first set, by its name in a call. */
export const FILE_TABS_WRITE = 'file_tabs_write';
/** The kit version: what a package may import (./kit.ts). */
export const PIPELINE_KIT = 1;
/** The limits of one step's result (./step-check.ts): the calls, the
 *  `state` as JSON, and the length of `kind`. The request travels as the
 *  parser's options (512 KB at most), so `state` is half of that. */
export const PIPELINE_CALLS_MAX = 64;
export const PIPELINE_STATE_MAX_BYTES = 256 * 1024;
export const PIPELINE_KIND_MAX_CHARS = 64;
/** The most bytes, as JSON, of the facts a router hands the reader
 *  (`facts`, docs/pipelines.md "The router"). A router with more leaves
 *  them out, and the reader reads the file itself. Well under the answer
 *  cap, so a router's answer never passes it for the facts alone. */
export const PIPELINE_FACTS_MAX_BYTES = 32 * 1024 * 1024;
/** The longest description of a pipeline, in characters. */
export const PIPELINE_DESCRIPTION_MAX = 300;

/** Page windows (docs/pipelines.md, "Page windows"): a pipeline that says
 *  `needs.window` reads a PDF one window at a time, each window a PDF of at
 *  most `pages` pages and `mb` MB of the original, cut by the parser with
 *  qpdf. The bounds of a manifest's numbers: a window of 1 to 500 pages and
 *  1 to 64 MB (a window travels as one parser answer, 96 MB at most). */
export const PIPELINE_WINDOW_PAGES_MAX = 500;
export const PIPELINE_WINDOW_MB_MAX = 64;
/** The window of the built-in book reader, Jason's word (2026-11-18): 50
 *  pages or 50 MB, whichever comes first. */
export const PIPELINE_WINDOW_DEFAULT = { pages: 50, mb: 50 } as const;
/** The tab of a Reader that says `produces.pages`: one row a page, the
 *  page of the ORIGINAL file in `Page` and its text in `Text`. The core
 *  builds the file's passages from it, one `Page N` section a page. */
export const PAGES_TAB = 'Pages';
export const PAGE_COLUMN = 'Page';
export const PAGE_TEXT_COLUMN = 'Text';
/** The key of an Agent's ask of one page, for an Agent that says
 *  `produces.pages`: `page-<N>`, N the page of the original file. The
 *  answer's field `Text` stands over the Reader's text of that page. */
export const PAGE_ASK_KEY_PREFIX = 'page-';

/** The AI worker of an Agent's picture ask: the box's vision worker
 *  (docs/pipelines.md, "Agents"). */
export const VISION_WORKER = 'vision';
/** The AI worker of a router's page ask (the PDF router's page types,
 *  ../pdf-page-kinds.ts): the box's decider. Its picture is sent with the
 *  step's answer, as a vision ask's. */
export const DECIDER_WORKER = 'decider';
/** The workers whose ask carries a picture (`input.picture`). */
export const PICTURE_WORKERS: readonly string[] = [VISION_WORKER, DECIDER_WORKER];
/** The limits of one ask of an Agent: its key, its fields, a field's name
 *  and a field's hint, in characters. */
export const PIPELINE_ASK_KEY_MAX_CHARS = 64;
export const PIPELINE_ASK_FIELDS_MAX = 24;
export const PIPELINE_ASK_FIELD_NAME_MAX = 40;
export const PIPELINE_ASK_HINT_MAX = 300;
/** The largest picture of one ask, in bytes. */
export const PIPELINE_ASK_PICTURE_MAX_BYTES = 10 * 1024 * 1024;

/** The raw bytes of all the pictures of one step's answer: the parser's
 *  budget (`PARSER_PICTURES_BUDGET_BYTES`, ../parser-wire.ts; a test holds
 *  them equal). A picture past it is left out of the answer, and its ask is
 *  refused, so a step keeps its pictures under it. */
export const PIPELINE_PICTURES_MAX_BYTES = 64 * 1024 * 1024;

/** The list part of an ask (docs/pipelines.md, "The list part of an
 *  ask"): the classes of an item, the most items of one answer, and the
 *  longest text of one item, in characters. An item of another class is
 *  `other`. */
export const PIPELINE_ASK_LIST_CLASSES = ['tag', 'line number', 'sheet', 'other'] as const;
export type PipelineAskListClass = (typeof PIPELINE_ASK_LIST_CLASSES)[number];
export const PIPELINE_ASK_LIST_MAX = 400;
export const PIPELINE_ASK_LIST_TEXT_MAX = 120;
/** The form part of an ask (docs/pipelines.md, "The form lane"): the
 *  columns of a row the model gives, one row a field of a filled-in form;
 *  the kinds of a field; the most rows of one answer, and the longest
 *  section or label, in characters (a value is a cell). A kind the model
 *  names that is none of these is `text`; a Sure that is not `yes` is
 *  `no`. */
export const PIPELINE_ASK_FORM_COLUMNS = ['Section', 'Label', 'Value', 'Kind', 'Sure'] as const;
export const PIPELINE_ASK_FORM_KINDS = [
  'text',
  'date',
  'number',
  'check',
  'choice',
  'signature',
] as const;
export type PipelineAskFormKind = (typeof PIPELINE_ASK_FORM_KINDS)[number];
export const PIPELINE_ASK_FORM_ROWS_MAX = 400;
export const PIPELINE_ASK_FORM_TEXT_MAX = 200;
/** The most form pages of one file the form Agent reads (pdf-form-read: its
 *  option `pages` and its worker cap). The core puts only that many form
 *  pages in the form lane (formLaneMaxOf, packages/content); every other
 *  form page stays in the office lane, so no form page is read by nobody. */
export const PIPELINE_FORM_PAGES_MAX = 40;
/** One field of a form page, as the core keeps it. */
export type PipelineAskFormRow = {
  section: string | null;
  label: string | null;
  value: string | null;
  kind: PipelineAskFormKind;
  sure: 'yes' | 'no';
};
/** The most pages of one file an Agent asks for (a count; the option
 *  `pages` of pdf-page-read and its worker cap). */
export const PIPELINE_ASK_PAGE_MAX = 10_000;
/** The largest page number an ask may name (`input.page`): a bound on the
 *  number, not on the count of pages asked, so a marked page past 10,000
 *  of a longer book is asked like any. */
export const PIPELINE_PAGE_NUMBER_MAX = 10_000_000;

/** The turn an Agent's step draws page `page` with (`state.pageTurns`, from
 *  the book reader's tab Pages, Turn): degrees clockwise that make a scan put
 *  in sideways upright, as a model reads a sideways table badly (rows slip,
 *  rows are left out). Undefined: the page as it is shown. */
export function pageTurnOf(state: unknown, page: number): 90 | 270 | undefined {
  const turns = (state as { pageTurns?: Record<string, unknown> } | null | undefined)?.pageTurns;
  const turn = turns?.[String(page)];
  return turn === 90 || turn === 270 ? turn : undefined;
}

/** One field an ask wants: its name (the column of the Agent's tab) and a
 *  short hint for the model. */
export type PipelineAskField = { name: string; hint?: string };
/** The input of an Agent's picture ask: a picture the step wrote in its job
 *  folder (a file name, as a write call's picture) and the fields to read
 *  from it. The core writes the question; a step gives no free text. A
 *  form Agent's ask (`produces.form`) names no field (`fields: []`) and
 *  its page: the core asks for every field of the form page.
 *  `list: true` asks also for the list of the identifiers on the picture
 *  (the Agent's second tab); `page` is the page of the file the picture is
 *  of, for the list's rows. */
export type PictureAskInput = {
  picture: string;
  fields: readonly PipelineAskField[];
  list?: true;
  page?: number;
  /** A scanned page of a book (pdf-page-read): the page as a one-page PDF
   *  the step wrote in its job folder (`job.pdfPageCut`). It is the mark of
   *  a scanned page: the core reads the ask's picture with the Scan reader
   *  alone (docs/ai-workers.md, "The Scan reader"), vision only for a page
   *  mostly a figure. Nobody reads the PDF. Left out: vision. */
  pdf?: string;
};
/** One item of an ask's list: the text as the picture shows it, and its
 *  class. */
export type PipelineAskListItem = { text: string; class: PipelineAskListClass };
/** The answer of an ask: a text or null for each field, the list when the
 *  ask asked for one, and the model. */
export type PipelineAskOutput = {
  values: Record<string, string | null>;
  list?: readonly PipelineAskListItem[];
  /** A form ask's fields (`produces.form`): one row a field. */
  form?: readonly PipelineAskFormRow[];
  /** A form answer that is not whole: the token cap cut it, or it had more
   *  fields than PIPELINE_ASK_FORM_ROWS_MAX. Its rows are kept, never asked
   *  again, and the page shows as read in part (agentFormRows). */
  cut?: true;
  model: string;
};

export type PipelineSource = 'builtin' | 'curated' | 'own';

/** One file of an own package: text as it is, or binary bytes as base64. */
export type PipelinePackageFile = string | { base64: string };
/** An own package (docs/pipelines.md, "Own pipelines"): a tree of files,
 *  path -> file. `pipeline.json` is its manifest. */
export type PipelinePackage = { files: Readonly<Record<string, PipelinePackageFile>> };
/** The manifest of an own package, always text. */
export const PIPELINE_MANIFEST_FILE = 'pipeline.json';
/** The most files of one package. */
export const PIPELINE_PACKAGE_FILES_MAX = 200;
/** The most bytes of one package, all files as bytes on disk. The install
 *  travels as one JSON body, and the route's ceiling is 8 MB
 *  (JSON_BODY_CEILING_BYTES, server/web/lib/body-limit.ts): 5 MB of binary
 *  files is 6.7 MB of base64, with room for the JSON around it. */
export const PIPELINE_PACKAGE_MAX_BYTES = 5 * 1024 * 1024;
/** `core`: a reader that runs in this process. No built-in is one now:
 *  each is a package in the image (`bun`). */
export type PipelineRuntime = 'core' | 'python' | 'bun';
export type PipelineStart = 'upload' | 'demand';
export type PipelineInput = 'file' | 'none';
export type ShapeId = 'drawing-v1' | 'circuit-v1' | 'pdf-file-v1' | 'texts-v1' | 'pages-v1';

/** One option, as a manifest declares it. There is no pattern type, by
 *  choice: JavaScript cannot stop a slow pattern, and the built-ins run in
 *  the web and api processes. A word list steers a grammar we have. */
export type PipelineOptionSpec =
  | { type: 'number'; label: string; help?: string; default: number; min: number; max: number }
  | { type: 'bool'; label: string; help?: string; default: boolean }
  | {
      type: 'words';
      label: string;
      help?: string;
      default: readonly string[];
      maxItems: number; // at most 200
      maxChars: number; // of one word, at most 16
    };

export type PipelineManifest = {
  id: string; // lower case, a-z 0-9 and '-', for example 'drawing-cad'
  name: string;
  /** What it reads and what it writes, in one or two plain sentences, 1 to
   *  PIPELINE_DESCRIPTION_MAX characters. A router uses the same field. Not
   *  in the version pin: it says nothing about the rows. */
  description: string;
  version: string; // semver, the pipeline's own
  api: number; // PIPELINE_API
  kit?: number;
  runtime: PipelineRuntime;
  entry?: string; // not for 'core'
  start: PipelineStart;
  /** `file`: an Agent's step gets the file's bytes as its body, so it cuts
   *  its pictures before any paid call. */
  input?: PipelineInput;
  /** A router names the kind of a file and writes no tabs (docs/pipelines.md,
   *  "The router"). It is no reader: it has no database, no options, and no
   *  run of its own. */
  router?: true;
  match: {
    ext: readonly string[];
    magic?: readonly string[];
    /** The kinds a reader claims: it reads a file of its extensions only
     *  when the router of that file type names one of these. Left out: it
     *  takes its files by extension alone. */
    kind?: readonly string[];
    after?: string;
  };
  /** The options a box may set, by name (OPTION_NAME: lower case, a-z 0-9
   *  and '_', starting with a letter). */
  options?: Readonly<Record<string, PipelineOptionSpec>>;
  produces: {
    /** The kinds a router can name. `decider`: named only by the decider's
     *  answer, never by the rules. */
    kinds?: readonly PipelineKind[];
    shapes?: readonly ShapeId[];
    text?: boolean;
    pictures?: boolean;
    file?: boolean;
    answer?: boolean;
    /** `false`: the upload makes no automatic Table of this Reader's tabs
     *  (server/api/src/agent/extract/auto-table.ts). Left out: it makes one,
     *  as before. For a database of facts, such as one Drawing tab. */
    table?: false;
    /** The tabs an `after` pipeline writes, by name. It may write no other. */
    tabs?: readonly string[];
    /** Text by page (docs/pipelines.md, "Page windows"). A Reader: its tab
     *  `Pages` (PAGES_TAB) holds one row a page, `Page` (the page of the
     *  original file) and `Text`. An Agent: its asks are keyed `page-<N>`
     *  (PAGE_ASK_KEY_PREFIX) and its field `Text` is the text of page N, over
     *  the Reader's. The file's passages are built from these, one section
     *  `Page N` a page, with no length cap, so a citation names the true
     *  page of the original file. */
    pages?: true;
    /** A form Agent (docs/pipelines.md, "The form lane"): the core names it
     *  the form-lane pages of a PDF (`state.formPages`), and each of its asks
     *  is a form ask: no fields, the answer is the filled-in fields of the
     *  page, one row a field, in its one tab (the form columns,
     *  PIPELINE_ASK_FORM_COLUMNS). */
    form?: true;
  };
  needs: {
    timeMs?: number;
    memoryMb?: number;
    weight: ExtractWeight;
    /** AI worker kind -> the most asks for one file. */
    workers?: Readonly<Record<string, number>>;
    /** Brain tools it may call, by name. */
    tools?: readonly string[];
    /** Page windows (docs/pipelines.md, "Page windows"): a PDF is read one
     *  window at a time, each at most `pages` pages and `mb` MB, whatever the
     *  file's size. Each window is one parser job of the step, with the
     *  window's PDF as its body and `pageFrom`, `pageTo` and `pagesTotal` in
     *  the request. A Reader's windows are merged into one write; an Agent's
     *  rows are written after each window. */
    window?: { pages: number; mb: number };
  };
};

/** One kind a router can name. */
export type PipelineKind = { kind: string; decider?: true };

/** What a step asks the core to do before the next step. */
export type PipelineCall =
  | {
      call: 'worker';
      worker: string;
      input: unknown;
      question?: string;
      /** The name of an Agent's ask in its tab (the column `Key`): each ask
       *  of one step has its own. */
      key?: string;
    }
  | { call: 'tool'; tool: string; input: unknown };

export type PipelineCallAnswer =
  | { ok: true; output: unknown }
  | { ok: false; error: 'not_available' | 'refused' | 'failed'; reason?: string };

export type PipelineStepRequest = {
  api: number;
  step: number; // 1 is the first
  file?: { name: string; ext: string; size: number; sha256: string };
  options: Readonly<Record<string, unknown>>;
  answers?: readonly PipelineCallAnswer[]; // from step 2 on
  state?: unknown; // what the step before returned
  /** This run may ask AI workers. False or left out: a model-free run. A
   *  step then returns no worker call. */
  asks?: boolean;
  /** The kind the router named, for a pipeline that claims kinds. On a
   *  re-read it is the kind stored in the file's database. */
  kind?: string;
  /** A windowed run (`needs.window`): the body is a PDF of the pages
   *  `pageFrom` to `pageTo` (1-based, both in) of the original file of
   *  `pagesTotal` pages, renumbered from 1 inside the window. `file` is
   *  still the original file. A page a step names (a `Page` cell, an ask's
   *  `page`, a `page-<N>` key) is a page of the ORIGINAL file: page `i` of
   *  the window is page `pageFrom + i - 1`. The `state` of window 1 is the
   *  core's; of each later window, the `state` the window before returned
   *  (the open table of a table that runs over the edge). */
  pageFrom?: number;
  pageTo?: number;
  pagesTotal?: number;
  /** The core takes the rows of a long read from a file of the job's
   *  folder (PIPELINE_ROWS_FILE, the write's `spilled`): a read of a
   *  file's database only (packages/content/src/file-database.ts). Left
   *  out: every row is in the write, and a long read keeps what memory
   *  takes (the package `sheet`: MANTLE_FILE_DB_CSV_MAX_MB). */
  spill?: boolean;
};

/** The file of a write's spilled rows, in the job's folder (the write's
 *  `spilled`, ../sheet-spill.ts): its bytes follow the answer's JSON. */
export const PIPELINE_ROWS_FILE = 'out.rows';

/** Whether a step's calls hold a write that names spilled rows: the one
 *  test of the job, the answer and the client. */
export function writeSpills(
  calls: readonly { call: string; tool?: string; input?: unknown }[] | undefined,
): boolean {
  return (calls ?? []).some(
    (c) =>
      c.call === 'tool' &&
      c.tool === FILE_TABS_WRITE &&
      (c.input as { spilled?: unknown } | undefined)?.spilled !== undefined,
  );
}

/** The input of the one write call. In a windowed run (`needs.window`)
 *  each window's write is merged into one, in page order: a tab of a name
 *  an earlier window wrote gets this window's rows after its own (by column
 *  name; a column the first window's tab does not have is left out, with a
 *  warning), a new tab is added, the texts are joined by a blank line, the
 *  pictures are added, and the last window's `description` stands. */
export type FileTabsWriteInput = {
  tabs: ParsedSheet[]; // whole tabs (../sheet-to-grid.ts)
  description?: string;
  ftsSkipColumns?: readonly string[];
  sourceSha256?: string;
  /** The text for search and the pictures, for every Reader (P3-2). The
   *  core takes the text where it has no text reader for the extension and
   *  the manifest says `produces.text`, and the pictures where it reads no
   *  pictures of the extension and the manifest says `produces.pictures`
   *  (docs/pipelines.md, "Text and pictures from every Reader"). A picture
   *  is a file the step wrote in `job.dir`; the job sends its bytes. */
  text?: string;
  /** `page`: the page of the original file a picture is of (a Reader that
   *  reads in page windows names it; a book's page pictures are its Agent's,
   *  G1, never its Reader's). `render`: the picture shows the whole file
   *  (a drawing's sheet), so it is the file's preview (../file-preview.ts);
   *  one picture of a write at most, the first that says so. */
  pictures?: readonly {
    file: string;
    mime: string;
    caption?: string;
    page?: number;
    render?: boolean;
  }[];
  /** What the step's read left out (docs/files.md, "Read in part"): one
   *  entry per kind of cut, by its key (../read-cut.ts), checked again by
   *  the core. The core says them on the file where it takes the text. */
  readCuts?: Readonly<
    Record<string, { what: string; read: number; total?: number; limit?: number }>
  >;
  /** The tabs whose rows are in the rows file (PIPELINE_ROWS_FILE), not in
   *  their `rows` (which is empty), with `request.spill` only: each by its
   *  index in `tabs`, its rows in the file, and `keep`, the place of each
   *  of its columns in the raw rows of the file (../sheet-spill.ts has the
   *  file's lines; the core types each cell by its column, gridRowOfLine). */
  spilled?: readonly SpilledTab[];
};

/** One picture `job.sheetPictures` cuts: a file name in the job's folder
 *  (lower case, ending in `.png`), a part of the sheet as fractions from
 *  the top left (x0, y0, x1, y1), the longest side in pixels, and the most
 *  dots an inch (left out: no cap). */
export type SheetPictureSpec = {
  file: string;
  part: readonly [number, number, number, number];
  maxSide: number;
  dpiCap?: number;
};
/** What `job.sheetPictures` read: the format of the sheet, its size on
 *  paper, and the names of the pictures it wrote. */
export type SheetPictures = {
  format: string;
  widthMm: number;
  heightMm: number;
  pictures: string[];
};

/**
 * The job handle a packaged step gets: built by the parser job
 * `pipelineRun` (server/parser/src/pipeline-job.ts). A step that does not
 * need a helper does not touch it.
 */
export type StepJob = {
  /** The job's body: the file's bytes, or for an `after` pipeline the tabs
   *  input (./tabs-body.ts), or for a reader the router handed its facts to
   *  (the core's state says so) those facts as JSON. */
  bytes(): Promise<Buffer>;
  /** The rows of one tab of an `after` pipeline's body, read line by line,
   *  each in the order of the tab's columns. */
  tabRows(tab: string): AsyncIterable<unknown[]>;
  /** The job's folder: the only place a step may write. */
  dir: string;
  /** When the step must be done (ms since the epoch): the job's end less
   *  the reserve for its answer. */
  deadline: number;
  /** The native helpers of the parser (server/parser/src/cad.ts and
   *  pictures.ts), bound to this job's body, folder and end. */
  pdfEye: EyeFn;
  pdfPictures: RenderFn;
  pdfPagePieces(
    png: Buffer,
    widthMm: number,
    name: string,
  ): Promise<{ dpi: number; pieces: unknown[]; notSent: unknown[]; pictures: Buffer[] } | null>;
  /** Make each picture of the PDF body that declares more pixels than
   *  `maxPixels` (left out: PDF_MAX_IMAGE_PIXELS) smaller, in the body
   *  itself: pdfjs leaves such a picture out, and its page reads as blank.
   *  Call it before the draw (`pdfPictures`, or a `bytes()` you draw from),
   *  with the cap of that draw (PDF_WINDOW_MAX_IMAGE_PIXELS for
   *  `largeImages`). A body with no
   *  such picture, or one that cannot be changed, stays as it is. `pages`
   *  (from 1): only the pictures on these pages; left out, all of them. */
  pdfShrinkImages(maxPixels?: number, pages?: readonly number[]): Promise<void>;
  /** The page count of the body when it is a PDF, read by qpdf with no
   *  page decode (any size the parser takes), or null when qpdf cannot
   *  read it. For a router that must name a file past the size pdfjs opens. */
  pdfPageCount(): Promise<number | null>;
  /** Page `page` of the body (1-based) as a one-page PDF named `file` in the
   *  job's folder, cut by qpdf: its size, or null when it could not be cut.
   *  A cut past PIPELINE_ASK_PICTURE_MAX_BYTES, or one that holds an image
   *  past PDF_WINDOW_MAX_IMAGE_PIXELS, is drawn again by the parser as one
   *  grey picture with no text layer (null when such an image cannot be
   *  drawn again). The mark of a scanned page's ask; the built-in step
   *  uses `pdfPageCut`. */
  pdfPage(page: number, file: string): Promise<number | null>;
  /** `pdfPage`, for a page whose picture `pdfPictures` drew with
   *  `largeImages`: the cut's size (`bytes`). When the cut held an image
   *  past PDF_WINDOW_MAX_IMAGE_PIXELS, which that picture is without, the
   *  cut is drawn again under the cap and `picture` is `window` drawn from
   *  it (its `pageNumber` is not read): the picture with the image. Null:
   *  no cut, or such a cut or its picture could not be drawn. */
  pdfPageCut(
    page: number,
    file: string,
    window: PageWindow,
  ): Promise<{ bytes: number; picture?: RenderedWindow } | null>;
  /** The CAD tier on the body (`--dwg-render`): its JSON reply. */
  cadRender(opts: Readonly<Record<string, unknown>>): Promise<Record<string, unknown>>;
  dwfRender: DwfRenderFn;
  /** Gray PNG pictures of parts of the body, when it is a raster or plot
   *  drawing sheet: a 1-bit TIFF, an Imagenation SMF raster or an HP-GL/2
   *  plot, by the file's extension (`ext`). Each picture is written in the
   *  job's folder. Null: the body is none of the three. */
  sheetPictures(spec: {
    ext: string;
    pictures: readonly SheetPictureSpec[];
  }): Promise<SheetPictures | null>;
  /** The body as MSPDI XML, when it is a Microsoft Project file (.mpp,
   *  .mpt): converted by MPXJ in the parser (server/parser/src/mpp.ts).
   *  Throws, with the reason a person can act on, for a file it cannot
   *  convert (a read password, a damaged file, an unknown version). */
  mppToMspdi(): Promise<Buffer>;
};

/** A package's entry: `pkg/<id>/step.ts` exports `step`. */
export type PipelineStep = (req: PipelineStepRequest, job: StepJob) => Promise<PipelineStepResult>;

export type PipelineStepResult = {
  status: 'ok' | 'not_mine' | 'unsure' | 'failed';
  calls?: readonly PipelineCall[];
  state?: unknown;
  /** From a router: what it read of the file (a PDF's page facts). The core
   *  sends them as the body of the job of the reader that claims the kind,
   *  so the file is read one time (docs/pipelines.md, "The router"). */
  facts?: Record<string, unknown>;
  // From the last step:
  kind?: string;
  confidence?: number;
  answer?: string;
  warnings?: readonly string[];
  counts?: Readonly<Record<string, number>>;
};

/** The stamp of a file database: the four `_meta` keys of phase 1, and two
 *  that are written only when not ''. */
export type PipelineStamp = {
  pipeline_id: string;
  pipeline_version: string;
  pipeline_api: string; // a number as text: `_meta` values are text
  shapes: string; // ShapeId list joined by ',', '' for none
  /** The reader's options in force: 8 hex of their hash. Left out: all defaults. */
  pipeline_options?: string;
  /** The `after` pipelines that wrote tabs: `id@version#hash`, joined by ','. Left out: none. */
  pipelines_after?: string;
};
