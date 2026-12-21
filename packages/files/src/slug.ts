import { createHash } from 'node:crypto';
import { CAD_EXT_LIST, type CadExt } from './cad-sniff';

/**
 * Slug + filename normalisation. The user expects lowercase everywhere;
 * the filesystem layer also has to satisfy Postgres ltree (labels are
 * [A-Za-z0-9_] only), so we keep two views:
 *
 *   - **Disk slug**: lowercase + dashes, e.g. "lister-printer".
 *   - **ltree label**: lowercase + underscores, e.g. "lister_printer".
 *
 * The two are interchangeable via dashToLtree / ltreeToDash. We persist
 * the ltree form on `nodes.path`; the disk form lives in `nodes.title`
 * (display + slug) and is what gets written to the filesystem.
 */

/**
 * Lowercase, replace runs of non-[a-z0-9] with a single dash, trim dashes.
 * Empty result → null so callers can reject the input.
 */
export function slugifyFolder(raw: string): string | null {
  const s = raw
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return s.length === 0 ? null : s;
}

/**
 * The slug of a folder a PERSON names (the tree's folders, every kind): as
 * slugifyFolder, but a name with no Latin letters or digits (Cyrillic, Greek,
 * Arabic, CJK, emoji) gets a short stable slug from its text instead of
 * being refused. The display name is kept apart from the
 * slug, so people still see their own name. Null only for a blank name.
 * (Machine paths keep slugifyFolder: their slugs must not change.)
 */
export function folderSlugOf(name: string): string | null {
  const plain = slugifyFolder(name);
  if (plain) return plain;
  const text = name.trim();
  if (!text) return null;
  return `f-${createHash('sha1').update(text.normalize('NFC')).digest('hex').slice(0, 10)}`;
}

/**
 * Filenames: lowercase, allow dashes, underscores, and a single trailing
 * extension. Strip path separators and control chars. Cap at 200 chars.
 *
 * "My Doc.PDF"   → "my-doc.pdf"
 * "foo/bar.txt"  → "foobar.txt"  (separators stripped, NOT preserved)
 * "..hidden.md"  → "hidden.md"
 */
export function sanitizeFilename(raw: string): string | null {
  // Strip any path component the caller might have leaked in.
  const base = raw.replace(/^.*[\\/]/, '');
  const lower = base.toLowerCase().normalize('NFKD');
  // Allow a single dot before the extension; collapse the rest.
  const dot = lower.lastIndexOf('.');
  const stem = dot > 0 ? lower.slice(0, dot) : lower;
  const ext = dot > 0 ? lower.slice(dot + 1) : '';
  const cleanStem = stem
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 180);
  const cleanExt = ext.replace(/[^a-z0-9]+/g, '').slice(0, 16);
  if (!cleanStem) return null;
  return cleanExt ? `${cleanStem}.${cleanExt}` : cleanStem;
}

/** Disk slug (kebab) → ltree label (snake). */
export function dashToLtree(slug: string): string {
  return slug.replace(/-/g, '_');
}

/** ltree label (snake) → disk slug (kebab). */
export function ltreeToDash(label: string): string {
  return label.replace(/_/g, '-');
}

/** Return the extension (no leading dot, lowercase) or ''. */
export function extOf(filename: string): string {
  const dot = filename.lastIndexOf('.');
  if (dot <= 0) return '';
  return filename.slice(dot + 1).toLowerCase();
}

/**
 * The sets that drive ingestion + editor behaviour.
 *  - TEXT_EXTS: editable in the UI, `data.content` populated, extractor reads
 *    them in-process (UTF-8 is not parsing).
 *  - CODE_EXTS: source code, scripts, config and logs, read in-process as
 *    text (the `utf8` route) with a binary guard (./code-text.ts). Not in
 *    TEXT_EXTS: no `data.content`, not editable in the UI.
 *  - ANYDOC_EXTS: legacy Office, OpenDocument, RTF and EPUB, read by anydoc
 *    in the parser service (packages/files/src/anydoc.ts).
 *  - MARKUP_EXTS: HTML and XML, tags stripped in the parser service
 *    (packages/files/src/markup.ts).
 *  - LEGACY_SHEET_EXTS: legacy sheets, converted to `.xlsx` in the parser.
 *  - INGESTABLE_EXTS: union of all formats the extractor will try to read.
 *  - PREVIEWABLE_EXTS: rendered as Markdown / code preview in the UI.
 * Every format outside TEXT_EXTS is read by the parser service
 * (server/parser), the one process that opens untrusted documents.
 */
export const TEXT_EXTS = new Set<string>(['md', 'markdown', 'txt', 'json', 'yaml', 'yml', 'csv']);
/**
 * Source code, scripts, config and logs: plain text under its own name. Read
 * as text on the `utf8` route, like TEXT_EXTS, so its words are chunked and
 * found; before 2026-11-25 these got the default text (a name card of about
 * 200 characters). Bytes that are not text (a NUL in the head: a renamed
 * binary, an MPEG `.ts` video) are refused, never indexed as garbage
 * (./code-text.ts). Kept apart from TEXT_EXTS so the upload and the editor
 * treat them as before (no `data.content`, no edit in the UI). No Reader
 * pipeline takes any of these (builtin.ts), so the core read is the only one.
 */
export const CODE_EXTS: ReadonlySet<string> = new Set<string>([
  // JavaScript and TypeScript
  'js',
  'jsx',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'mts',
  'cts',
  'vue',
  'svelte',
  // Other languages
  'py',
  'pyw',
  'rb',
  'php',
  'pl',
  'pm',
  'lua',
  'r',
  'go',
  'rs',
  'java',
  'kt',
  'kts',
  'scala',
  'groovy',
  'gradle',
  'swift',
  'dart',
  'c',
  'h',
  'cc',
  'cpp',
  'cxx',
  'hpp',
  'hh',
  'cs',
  'fs',
  'vb',
  'vbs',
  'bas',
  'm',
  'sql',
  'graphql',
  'gql',
  'proto',
  // Styles
  'css',
  'scss',
  'sass',
  'less',
  // Shell and batch
  'sh',
  'bash',
  'zsh',
  'fish',
  'ps1',
  'psm1',
  'psd1',
  'bat',
  'cmd',
  // Config
  'ini',
  'cfg',
  'conf',
  'toml',
  'properties',
  'tf',
  'hcl',
  'reg',
  // Logs, diffs, plain-text documents and tables
  'log',
  'diff',
  'patch',
  'tex',
  'bib',
  'rst',
  'adoc',
  'tsv',
  'srt',
  'vtt',
]);
export const PREVIEWABLE_MARKDOWN_EXTS = new Set<string>(['md', 'markdown']);
/** Read by anydoc (a Rust library) in the parser service: legacy Word
 *  (.doc, and .wbk, Word's backup copy: the same Word 97 file, or a .docx
 *  when its bytes are a zip, read-document.ts), PowerPoint (.ppt), LibreOffice native (.odt/.ods/.odp), Rich Text
 *  (.rtf) and e-books (.epub). The legacy sheets (.xls/.xlsb) use anydoc
 *  too, through the legacy-sheet conversion, so they are not in this set. */
export const ANYDOC_EXTS = new Set<string>([
  'doc',
  'wbk',
  'ppt',
  'odt',
  'ods',
  'odp',
  'rtf',
  'epub',
]);
/** LibreOffice native formats: text by anydoc, pictures straight from the
 *  zip (packages/files/src/ooxml-media.ts). */
export const ODF_EXTS = new Set<string>(['odt', 'ods', 'odp']);
/** Legacy sheets exceljs cannot read: converted to `.xlsx` first, through
 *  anydoc (packages/files/src/legacy-sheet.ts). */
export const LEGACY_SHEET_EXTS = new Set<string>(['xls', 'xlsb']);
/** Mostly tags, real content inside: tags stripped by the markup reader.
 *  Read as plain text, the summary, embedding and chunks would all be
 *  dominated by element names, so retrieval would get *worse* while
 *  appearing to work (matching `<title>` rather than titles). Project's
 *  MSPDI export is recognised by content before the generic read.
 *  `.html`/`.htm` are saved web pages, the same shape. */
export const MARKUP_EXTS = new Set<string>(['html', 'htm', 'xml']);
/**
 * Microsoft Project's native files: plans (`.mpp`) and templates (`.mpt`),
 * an undocumented OLE2 binary that differs by Project version. The parser
 * converts one to MSPDI XML, the XML Project saves, with MPXJ built as a
 * native program (server/parser/src/mpp.ts), and the plan reader reads that
 * XML (the package plan-mspdi). One reader of plans, for both.
 */
export const MPP_EXTS: ReadonlySet<string> = new Set(['mpp', 'mpt']);
/** The drawings the parser's CAD tier reads: AutoCAD DWG, AutoCAD DXF (the
 *  DWG interchange twin, deliberately NOT in TEXT_EXTS even though ASCII DXF
 *  is text: raw group codes would index as garbage) and MicroStation DGN (V8,
 *  and V7 2D, read with ezdgn into the same document a DWG becomes). Each
 *  takes the one CAD read (the package drawing-cad, kept by packages/files/src/dwg.ts),
 *  whose worker sniffs the bytes. Every set, route and name pattern that
 *  treats a file as a drawing is built from the one list, in ./cad-sniff.ts
 *  beside the sniffs, so a new CAD format is one line there. */
export const CAD_EXTS: ReadonlySet<string> = new Set<string>(CAD_EXT_LIST);
export type { CadExt };
export function isCadExt(ext: string): ext is CadExt {
  return CAD_EXTS.has(ext);
}
/** A file name that ends in a CAD extension, as a regex source (lower case,
 *  no flags): for SQL `~` on a lowered name, and `new RegExp(.., 'i')`. */
export const CAD_NAME_PATTERN = `\\.(${CAD_EXT_LIST.join('|')})$`;

/** A drawing by its extension: the CAD list, and DWF (a plot set, read and
 *  drawn by the same CAD tier). */
export function isDrawingExt(ext: string): boolean {
  return CAD_EXTS.has(ext) || ext === 'dwf';
}

/** A drawing whose own read is the Enterprise Edition's (switch `cad`,
 *  LICENSE-EE.md): the CAD list, DWF and DWFX. With the switch off, the core
 *  passes give such a file no text and no pictures. */
export function isEnterpriseDrawingExt(ext: string): boolean {
  return isDrawingExt(ext) || ext === 'dwfx';
}

/** The raster and plot drawings the Reader `drawing-raster` reads: a 1-bit
 *  scan (TIF), an Imagenation SMF, an HP-GL/2 plot (.000). */
const RASTER_DRAWING_EXTS: ReadonlySet<string> = new Set(['tif', 'tiff', 'smf', '000']);

/** A type whose Reader may give a render of the file, which is its preview
 *  (./file-preview.ts): a drawing, and a raster or plot drawing. A file of
 *  the type has a preview only when its Reader drew one (a photo TIFF has
 *  none). */
export function hasRenderExt(ext: string): boolean {
  return isDrawingExt(ext) || RASTER_DRAWING_EXTS.has(ext);
}

/** How much of a box one extraction of a file takes. A `heavy` file is a
 *  drawing: the parser's CAD tier reads it for seconds to minutes on a whole
 *  core, and the brain then builds its tabs and its database. The extractor
 *  runs heavy files in their own lane, one at a time, so a batch of drawings
 *  does not take every extraction worker or two cores at once
 *  (server/api/src/agent/extract-queue.ts). A PDF is `light`: most are
 *  documents, and its kind is known only after the read. */
export type ExtractWeight = 'light' | 'heavy';
export function extractWeightOfExt(ext: string): ExtractWeight {
  // A DWFx is no drawing of the CAD tier, but its Reader is the DWF one
  // (plot-dwf), and one Reader has one weight, so it takes the DWF lane.
  return isDrawingExt(ext) || ext === 'dwfx' ? 'heavy' : 'light';
}

/**
 * A PDF of this many bytes or more is a heavy extraction (the large-PDF
 * finish, decision 5): every office PDF is a book now, read by the book
 * reader's OCR window by window, and the bytes of a PDF are what its OCR
 * costs (a scanned page is a picture: the made-up spec book is 0.55 MB a
 * page at 200 dpi, so 10 MB is about 18 scanned pages). Below it a PDF is
 * light, so many small PDFs never queue behind one book; at it or above,
 * it is a book, in the book lane (extract-lanes.ts), and neither light work
 * nor a drawing is ever held by a book.
 */
export const BOOK_HEAVY_MIN_BYTES = 10 * 1024 * 1024;

/**
 * A PDF of more than this many pages is a heavy extraction too, whatever
 * its bytes: a typed catalogue of
 * 4,000 pages is a few MB, and its book read (80 windows of text layer,
 * tables and pictures) needs the time budget that grows with its pages
 * (extract-lanes.ts bookExpireMinutes), which only the book lane sets.
 * 200 pages is four windows of 50: up to about 10 minutes of OCR on 2 CPUs,
 * well inside the base budget of the light lane.
 */
export const BOOK_HEAVY_MIN_PAGES = 200;

/** The weight of one file: its extension's, and a PDF of
 *  BOOK_HEAVY_MIN_BYTES or more, or of more than BOOK_HEAVY_MIN_PAGES pages,
 *  is heavy. `sizeBytes` or `pages` unknown: that rule does not count. */
export function extractWeightOfFile(
  ext: string,
  sizeBytes: number | null,
  pages: number | null = null,
): ExtractWeight {
  if (ext === 'pdf' && sizeBytes !== null && sizeBytes >= BOOK_HEAVY_MIN_BYTES) return 'heavy';
  if (ext === 'pdf' && pages !== null && pages > BOOK_HEAVY_MIN_PAGES) return 'heavy';
  return extractWeightOfExt(ext);
}

/**
 * The file types whose Reader takes only some files of the type: an XML
 * that is a plan, a TIFF that is a 1-bit drawing, an SMF, a `.000` that is
 * HP-GL/2 (`drawing-raster`). A file of these types has a database, or a
 * word, only when its Reader took it, so no name at its bytes is no fault:
 * Files shows no Data view, and the integrity check counts it as no
 * `missing`. builtin.test.ts holds the list to the readers' extensions.
 */
export const SOME_FILES_EXTS: ReadonlySet<string> = new Set(['xml', 'tif', 'tiff', 'smf', '000']);

/** TEXT_EXTS + every binary type the extractor can pull readable text from,
 *  all of them through the parser service. */
export const INGESTABLE_EXTS = new Set<string>([
  ...TEXT_EXTS,
  ...CODE_EXTS,
  'pdf',
  'docx',
  'xlsx',
  'xlsm',
  ...LEGACY_SHEET_EXTS,
  'pptx',
  // Visio's zip format: shape text page by page (packages/files/src/vsdx.ts).
  // The old binary `.vsd` has no reader (EXPORT_REQUIRED_EXTS below).
  'vsdx',
  // Autodesk DWF drawing sets (published plots): the container digest, read
  // in the parser (packages/files/src/pipelines/pkg/ee/plot-dwf/dwf.ts). Metadata + layer/label
  // digest, not vector geometry.
  'dwf',
  // Autodesk DWFx (the XPS form of a DWF set): sheet names and page text,
  // read in the parser (packages/files/src/pipelines/pkg/ee/plot-dwf/dwfx.ts).
  // Not a drawing for the CAD tier (isDrawingExt); a heavy file, as its
  // Reader plot-dwf is (extractWeightOfExt).
  'dwfx',
  // DWG, DXF and DGN drawings: the parser's CAD tier reads them.
  ...CAD_EXTS,
  ...ANYDOC_EXTS,
  ...MARKUP_EXTS,
  // Microsoft Project plans and templates: converted to MSPDI XML, then
  // read as a plan (MPP_EXTS).
  ...MPP_EXTS,
]);

/**
 * Audio + video containers Mantle STORES and PLAYS but does not (yet) index.
 * Deliberately NOT in INGESTABLE_EXTS: no parser can pull text from these, and
 * transcription is an explicit, paid action (the `video_ingest` tool) — never
 * something the extract sweep triggers on its own. Mirrors the media families
 * `mimeForExt` maps below. What this set drives:
 *   - the extractor records an honest `unsupported_media` terminal skip
 *     instead of indexing the filename as if it were the document;
 *   - the disk-sync watcher stores these instead of silently skipping them;
 *   - the upload-cap rejections point a recording at a smaller upload, then
 *     video_ingest with its file id (it takes uploaded files only).
 */
export const MEDIA_EXTS = new Set<string>([
  // video
  'mp4',
  'mov',
  'webm',
  'mkv',
  'avi',
  // audio
  'mp3',
  'm4a',
  'wav',
  'ogg',
  'oga',
  'opus',
  'flac',
  'aac',
]);

/**
 * Formats we can NAME but deliberately cannot read, mapped to the action that
 * fixes it.
 *
 * These are the dead ends where the answer is a user action rather than a code
 * change or a retry. Without an entry here such a file falls through the whole
 * parser ladder to an empty string and gets indexed by its filename alone —
 * which looks, from the outside, exactly like a successful ingest. The user
 * believes their plan is in the brain; it isn't, and nothing ever said so.
 *
 * Microsoft Project prompted this list. Its native `.mpp`/`.mpt` are read
 * now (MPP_EXTS above), and its words for a plan the converter cannot take
 * live on as MPP_EXPORT_HINT.
 *
 * Keep the hints in the house error style — state the recovery move, not just
 * the refusal (see packages/tools/CLAUDE.md).
 */
export const EXPORT_REQUIRED_EXTS = new Map<string, string>([
  // Old binary Visio (2003-2010). Apache Tika read its shape text; since the
  // parser service replaced Tika there is no reader for it, so the drawing is
  // findable by its name only until one is added. Saving as .vsdx is a menu
  // choice in any Visio since 2013, and .vsdx is read in full.
  [
    'vsd',
    'Old binary Visio drawings (.vsd) cannot be read. In Visio use File → Save As and choose Visio Drawing (*.vsdx), then upload that: its shape text and pictures are read in full. The .vsd stays findable by its name.',
  ],
]);

/** The way out for a Project file the converter cannot take (a version it
 *  does not know, a damaged file): Project's own XML export, read in full. */
export const MPP_EXPORT_HINT =
  'In Microsoft Project use File, Save As and choose XML (*.xml), then upload that: tasks, resources, assignments and links are read in full.';

/** The recovery hint for a format that needs exporting, or undefined when the
 *  extension isn't one of them. */
export function exportHintForExt(ext: string): string | undefined {
  return EXPORT_REQUIRED_EXTS.get(ext.toLowerCase());
}

/** Which reader handles a given file extension. Every route but `utf8` and
 *  `none` is a reader in the parser service. Used by the `parse_document`
 *  trace step's `parser` meta: pulled out as a pure helper so both call
 *  sites (extractor + live conversational attachment) read from one source
 *  and the routing is unit-testable. `none` = no reader will try this ext
 *  (the extract gives it the default text, ./default-text.ts). */
export type ParserRoute =
  | 'pdf-parse'
  | 'mammoth'
  /** PowerPoint, read by our own reader (./pptx.ts); anydoc is its fallback. */
  | 'pptx'
  | 'exceljs'
  /** Legacy .xls/.xlsb: converted to .xlsx via anydoc, then read by exceljs. */
  | 'legacy-sheet'
  /** Legacy Office, OpenDocument, RTF, EPUB: anydoc (./anydoc.ts). */
  | 'anydoc'
  /** HTML / XML: tags stripped (./markup.ts); MSPDI plans read as plans. */
  | 'markup'
  /** Visio .vsdx: shape text (./vsdx.ts). */
  | 'vsdx'
  /** Microsoft Project .mpp/.mpt: converted to MSPDI XML in the parser
   *  (server/parser/src/mpp.ts), then read as the plan it is. */
  | 'mpp'
  | 'utf8'
  /** Autodesk DWF container: sheets/layers/labels digest (./pipelines/pkg/ee/plot-dwf/dwf.ts). */
  | 'dwf'
  /** Autodesk DWFx (XPS): sheet names and page text (./pipelines/pkg/ee/plot-dwf/dwfx.ts). */
  | 'dwfx'
  /** DWG, DXF and DGN (CAD_EXTS): the CAD tier's registry digest (./dwg.ts),
   *  a route named by the extension. */
  | CadExt
  | 'none';

export function parserRouteForExt(ext: string): ParserRoute {
  if (ext === 'pdf') return 'pdf-parse';
  if (ext === 'docx') return 'mammoth';
  if (ext === 'pptx') return 'pptx';
  if (LEGACY_SHEET_EXTS.has(ext)) return 'legacy-sheet';
  if (ext === 'xlsx' || ext === 'xlsm') return 'exceljs';
  if (ext === 'dwf') return 'dwf';
  if (ext === 'dwfx') return 'dwfx';
  if (isCadExt(ext)) return ext;
  if (ext === 'vsdx') return 'vsdx';
  if (MPP_EXTS.has(ext)) return 'mpp';
  if (TEXT_EXTS.has(ext) || CODE_EXTS.has(ext)) return 'utf8';
  if (ANYDOC_EXTS.has(ext)) return 'anydoc';
  if (MARKUP_EXTS.has(ext)) return 'markup';
  return 'none';
}

/**
 * Should this attachment be handled as an IMAGE (vision worker) rather than a
 * routed document? EXT routing wins over the client-supplied MIME: uploaders
 * send `image/vnd.dwg` for a DWG (a registered alias), and letting that mime
 * steer would ship a CAD binary to the vision worker — an empty read and a
 * false terminal skip — instead of the format's real parser. No ingestable
 * extension maps to an image format, so the exclusion is exact. Files with no
 * or an unrouted extension still follow the mime (email attachments whose
 * filename lives in the title).
 */
export function isVisionImage(ext: string, mime: string): boolean {
  if (INGESTABLE_EXTS.has(ext)) return false;
  return mime.startsWith('image/') || mimeForExt(ext).startsWith('image/');
}

/** Map an extension to a sensible MIME type. Falls back to octet-stream. */
export function mimeForExt(ext: string): string {
  switch (ext) {
    case 'md':
    case 'markdown':
      return 'text/markdown; charset=utf-8';
    case 'txt':
      return 'text/plain; charset=utf-8';
    case 'json':
      return 'application/json; charset=utf-8';
    case 'yaml':
    case 'yml':
      return 'application/yaml; charset=utf-8';
    case 'pdf':
      return 'application/pdf';
    case 'png':
      return 'image/png';
    // JFIF and JPE are JPEG under other names (a browser's "Save image" on
    // Windows gives .jfif): the vision read takes them as it takes .jpg.
    case 'jpg':
    case 'jpeg':
    case 'jfif':
    case 'jpe':
      return 'image/jpeg';
    case 'gif':
      return 'image/gif';
    case 'webp':
      return 'image/webp';
    case 'heic':
      return 'image/heic';
    case 'heif':
      return 'image/heif';
    case 'svg':
      return 'image/svg+xml';
    case 'html':
    case 'htm':
      return 'text/html; charset=utf-8';
    case 'xml':
      return 'application/xml; charset=utf-8';
    case 'csv':
      return 'text/csv; charset=utf-8';
    case 'docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    case 'xlsx':
      return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    case 'xls':
      return 'application/vnd.ms-excel';
    case 'xlsm':
      return 'application/vnd.ms-excel.sheet.macroEnabled.12';
    case 'xlsb':
      return 'application/vnd.ms-excel.sheet.binary.macroEnabled.12';
    case 'doc':
    case 'wbk':
      return 'application/msword';
    case 'pptx':
      return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    case 'ppt':
      return 'application/vnd.ms-powerpoint';
    case 'odt':
      return 'application/vnd.oasis.opendocument.text';
    case 'ods':
      return 'application/vnd.oasis.opendocument.spreadsheet';
    case 'odp':
      return 'application/vnd.oasis.opendocument.presentation';
    case 'rtf':
      return 'application/rtf';
    case 'epub':
      return 'application/epub+zip';
    case 'vsdx':
      return 'application/vnd.ms-visio.drawing';
    case 'mpp':
    case 'mpt':
      return 'application/vnd.ms-project';
    case 'vsd':
      return 'application/vnd.visio';
    case 'dwf':
      return 'model/vnd.dwf';
    case 'dwfx':
      return 'model/vnd.dwfx+xps';
    case 'dwg':
      // Deliberately NOT the also-registered image/vnd.dwg: a DWG is not a
      // viewable raster, and every mime.startsWith('image/') path (hollow
      // guard, previews, vision ingest) would mishandle it.
      return 'application/acad';
    case 'dxf':
      // Same reasoning as dwg: NEVER the also-registered image/vnd.dxf —
      // every image-mime path would misroute the drawing.
      return 'application/dxf';
    case 'dgn':
      // No registered type; never an image/ one, for the same reason as dwg.
      return 'application/x-dgn';
    // ── Audio. These arrive constantly (Telegram voice notes are ogg/opus,
    // the transcriber's clips are m4a) and all fell through to octet-stream,
    // which made every media file render as a generic binary in the client.
    case 'mp3':
      return 'audio/mpeg';
    case 'm4a':
      return 'audio/mp4';
    case 'wav':
      return 'audio/wav';
    case 'ogg':
    case 'oga':
    case 'opus':
      return 'audio/ogg';
    case 'flac':
      return 'audio/flac';
    case 'aac':
      return 'audio/aac';
    // ── Video.
    case 'mp4':
      return 'video/mp4';
    case 'mov':
      return 'video/quicktime';
    case 'webm':
      return 'video/webm';
    case 'mkv':
      return 'video/x-matroska';
    case 'avi':
      return 'video/x-msvideo';
    // ── Mail (the Reader `mail`).
    case 'eml':
      return 'message/rfc822';
    case 'msg':
      return 'application/vnd.ms-outlook';
    case 'mbox':
      return 'application/mbox';
    // ── Access databases (the Reader `access`).
    case 'accdb':
    case 'mdb':
      return 'application/vnd.ms-access';
    // ── DocLang documents (the Reader `doclang`): XML text.
    case 'dclg':
      return 'application/xml; charset=utf-8';
    // ── Archives.
    case 'zip':
      return 'application/zip';
    case 'tar':
      return 'application/x-tar';
    case 'gz':
      return 'application/gzip';
    case '7z':
      return 'application/x-7z-compressed';
    case 'rar':
      return 'application/vnd.rar';
    // ── Images the map missed.
    case 'bmp':
      return 'image/bmp';
    case 'tif':
    case 'tiff':
      return 'image/tiff';
    case 'ico':
      return 'image/x-icon';
    case 'avif':
      return 'image/avif';
    default:
      return 'application/octet-stream';
  }
}
