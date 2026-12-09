/**
 * Shared spreadsheet reading primitives, on top of `exceljs`.
 *
 * Both spreadsheet consumers sit on this: `./xlsx.ts` (flatten a workbook to
 * text for brain recall) and `./sheet-to-grid.ts` (preserve structure for the
 * Tables feature). Neither should know how a workbook is opened or how an
 * ExcelJS cell is coerced back to a plain JS value — that lives here, once.
 *
 * ## Why exceljs, and why the non-streaming reader
 *
 * SheetJS (`xlsx`) used to do this job. It left npm — the last registry
 * release is 0.18.5, which carries a prototype-pollution and a ReDoS advisory
 * that were both reachable here, because this package parses user-uploaded
 * bytes. exceljs is maintained, was already in the tree (server/web and
 * @mantle/content use it to WRITE .xlsx), and consolidating on it means one
 * spreadsheet engine for read and write instead of two.
 *
 * exceljs ships two readers. We deliberately use the **non-streaming**
 * `workbook.xlsx.load(buffer)`:
 *
 *   - `stream.xlsx.WorkbookReader` looks like the better tool (bounded rows,
 *     constant memory) but it is **zip-entry-order dependent**: it needs
 *     `xl/workbook.xml` to arrive before the worksheet entries, and throws
 *     `Cannot read properties of undefined (reading 'sheets')` when it does
 *     not. Plenty of real producers write `xl/workbook.xml` last — including
 *     SheetJS, and including exceljs's own `WorkbookWriter`. For arbitrary
 *     user uploads that is a coin flip, so it is not usable here.
 *   - `load()` reads the whole workbook. That costs memory (see the cap
 *     below) but it is order-independent and correct for every producer.
 *
 * ## The phantom-used-range hang is gone by construction
 *
 * The old SheetJS wrapper carried a `sheetRows` read cap and a column clamp
 * because `sheet_to_csv` walked the sheet's *declared* dimension. Spreadsheets
 * routinely declare a used range out to row 1,048,576 / column XFD when the
 * real data is a handful of cells, so an unbounded parse iterated millions of
 * phantom cells — minutes of synchronous, event-loop-blocking work. Two prod
 * uploads (720 KB and 591 KB) hung past the 10-minute trace watchdog that way.
 *
 * exceljs does not have that failure mode. It builds rows from the `<row>` and
 * `<c>` elements actually present in the sheet XML and ignores `<dimension>`
 * entirely. Measured: a workbook whose dimension claims `A1:XFD1048576` but
 * holds 4 real rows loads in 6 ms and reports `rowCount: 4`. The row/column
 * caps that survive downstream are therefore **output** caps (bounding what we
 * hand the embedder and the LLM), not hang guards.
 *
 * ## What replaces the read cap: an uncompressed-size pre-flight
 *
 * `load()` has no read-time bound, so a genuinely dense workbook is a memory
 * risk rather than a wall-clock one. Measured on this codebase: 100,000 rows x
 * 10 columns is 40.8 MB of uncompressed sheet XML (6.5 MB zipped) and peaks
 * around 1 GB RSS — roughly 25x the XML size. `MAX_UPLOAD_BYTES` is 64 MB, so
 * an unguarded `load()` could ask for tens of gigabytes.
 *
 * So we pre-flight: measure the real unpacked size of the worksheet parts
 * (the zip guard, ./zip-guard.ts, which also refuses a zip bomb; the zip's
 * directory can lie), and refuse in-process parsing past a ceiling
 * ({@link SpreadsheetTooLargeError}). Past it, the text read (./xlsx.ts) and
 * a file database read (./sheet-grid.ts with a row keeper) read the
 * workbook as a stream instead ({@link streamWorkbookRows}, the ingest
 * program): in part where their caps stop, never refused whole. A by-hand import
 * still refuses it (`too_large`): a partial import would be a lie. The
 * whole-workbook reader stays under the ceiling, as it fills merged cells
 * and the stream does not (sheet-read-stream.test.ts).
 */

import { PassThrough } from 'node:stream';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { DocumentTooLargeError } from './read-limit';
import { assertZipWithinLimits, isStreamedPart } from './zip-guard';

/**
 * Ceiling on total uncompressed worksheet XML we will open in-process, in
 * bytes. 32 MB of sheet XML is ~80,000 rows x 10 columns and peaks near
 * 800 MB RSS at the ~25x blow-up measured above — already far past the
 * 5,000-row text cap and past anything a human reviews as a table. Above it,
 * the caller degrades rather than risking an extractor OOM.
 */
export const MAX_SHEET_XML_BYTES = 32 * 1024 * 1024;

/** Thrown by {@link loadWorkbook} when the pre-flight ceiling is exceeded. */
export class SpreadsheetTooLargeError extends DocumentTooLargeError {
  constructor(
    public readonly xmlBytes: number,
    public readonly limit: number,
  ) {
    super(
      `spreadsheet too large to read (${Math.round(xmlBytes / 1e6)} MB of sheet XML > ` +
        `${Math.round(limit / 1e6)} MB limit)`,
    );
  }
}

/**
 * Total unpacked bytes of the `xl/worksheets/sheetN.xml` parts, measured by
 * the zip guard (./zip-guard.ts): their real size, not the size the zip's
 * directory claims (it can lie). Throws a DocumentTooLargeError for a zip
 * bomb or a part past the guard's caps.
 *
 * Returns `null` for bytes that are not a zip (a legacy .xls reaching here
 * by mistake, or a corrupt upload): exceljs then reports them itself.
 */
export async function sheetXmlBytes(buf: Buffer): Promise<number | null> {
  try {
    await JSZip.loadAsync(buf);
  } catch {
    return null;
  }
  let total = 0;
  for (const [path, size] of await assertZipWithinLimits(buf, { sheets: true })) {
    if (isStreamedPart(path)) total += size;
  }
  return total;
}

/**
 * Open an OOXML workbook (.xlsx / .xlsm) from bytes, after the size
 * pre-flight. Throws {@link SpreadsheetTooLargeError} when the workbook is
 * past {@link MAX_SHEET_XML_BYTES}, and whatever exceljs throws when the bytes
 * are not a readable workbook (encrypted, corrupt, or a legacy .xls that
 * should have gone through `./legacy-sheet.ts` first).
 */
export async function loadWorkbook(buf: Buffer): Promise<ExcelJS.Workbook> {
  const bytes = await sheetXmlBytes(buf);
  if (bytes !== null && bytes > MAX_SHEET_XML_BYTES) {
    throw new SpreadsheetTooLargeError(bytes, MAX_SHEET_XML_BYTES);
  }
  const zip = bytes === null ? null : await JSZip.loadAsync(buf);
  const input =
    zip && (await normalizePackage(zip)) ? await zip.generateAsync({ type: 'nodebuffer' }) : buf;
  const wb = new ExcelJS.Workbook();
  // exceljs's types want an ArrayBuffer-ish; a Node Buffer works at runtime.
  await wb.xlsx.load(input as unknown as ArrayBuffer);
  return wb;
}

/** The SpreadsheetML main namespace. */
const MAIN_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';

/** The prefix a part binds the main namespace to (`x` in
 *  `xmlns:x="...main"`), or null when it binds none. */
function mainPrefixOf(xml: string): string | null {
  const head = xml.slice(0, 64 * 1024);
  for (const [, prefix, uri] of head.matchAll(/xmlns:([A-Za-z_][\w.-]*)\s*=\s*["']([^"']*)["']/g)) {
    if (uri === MAIN_NS) return prefix!;
  }
  return null;
}

/**
 * Some producers (the .NET Open XML SDK among them) bind the main namespace
 * to a prefix: `<x:workbook>`, `<x:row>`, `<x:c>`. That is valid OOXML, and
 * Excel reads it. exceljs reads tag names as plain text, so it finds no
 * `workbook` element and throws on `workbook.sheets` (both readers), and
 * finds no rows in a sheet. So when `xl/workbook.xml` is written that way,
 * every `xl/` XML part that binds the main namespace to a prefix is
 * rewritten in place in `zip` with no prefix (`<workbook>`), the same
 * document. Other prefixes (drawings, `mc:`) stay. Returns whether it did.
 */
async function unprefixMainNamespace(zip: JSZip): Promise<boolean> {
  const wb = zip.files['xl/workbook.xml'];
  if (!wb || mainPrefixOf(await wb.async('string')) === null) return false;
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir || !name.startsWith('xl/') || !name.endsWith('.xml')) continue;
    const xml = await entry.async('string');
    const prefix = mainPrefixOf(xml);
    if (prefix === null) continue;
    let out = xml.replace(new RegExp(`<(/?)${prefix.replace(/\./g, '\\.')}:`, 'g'), '<$1');
    // Bind the namespace as the default, unless the root has one already.
    const root = out.match(/<[A-Za-z_][^>]*>/)?.[0] ?? '';
    if (!/\sxmlns\s*=/.test(root)) out = out.replace(`xmlns:${prefix}=`, 'xmlns=');
    zip.file(name, out);
  }
  return true;
}

/** A link file of a part under `xl/` (`xl/_rels/workbook.xml.rels`,
 *  `xl/worksheets/_rels/sheet1.xml.rels`): its folder below `xl/` is group 1. */
const XL_RELS = /^xl\/((?:[^/]+\/)*)_rels\/[^/]+\.rels$/;
/** A link target written from the package root, into `xl/`. */
const ROOT_TARGET = /Target\s*=\s*(["'])\/xl\//;

/**
 * A link may name its part from the package root (`/xl/tables/table1.xml`),
 * as the .NET Open XML SDK writes it. That is valid OOXML, but exceljs finds
 * a part only by the short link it writes itself: a table by
 * `../tables/table1.xml` from a sheet (it throws on `table.name` when it
 * finds none), a sheet by `worksheets/sheet1.xml` in the stream reader. So
 * each such link under `xl/` is written the short way, from its own folder:
 * the same part. Returns whether it did.
 */
async function shortenPartLinks(zip: JSZip): Promise<boolean> {
  let changed = false;
  for (const [name, entry] of Object.entries(zip.files)) {
    const m = XL_RELS.exec(name);
    // A name the zip guard measures as a sheet (never held whole) is no
    // link file to read as a string.
    if (entry.dir || !m || isStreamedPart(name)) continue;
    const xml = await entry.async('string');
    if (!ROOT_TARGET.test(xml)) continue;
    const up = '../'.repeat(m[1]!.split('/').length - 1);
    // A link out of the package (TargetMode="External") is no part: kept.
    const out = xml.replace(/<Relationship\b[^>]*>/g, (tag) =>
      /TargetMode\s*=\s*["']External["']/.test(tag)
        ? tag
        : tag.replace(ROOT_TARGET, (_, q: string) => `Target=${q}${up}`),
    );
    if (out === xml) continue;
    zip.file(name, out);
    changed = true;
  }
  return changed;
}

/** The fixes exceljs needs to read a valid workbook some producers write
 *  (unprefixMainNamespace, shortenPartLinks), in place in `zip`. Returns
 *  whether any part changed. A workbook that needs none costs a look at its
 *  workbook part and its link files. */
async function normalizePackage(zip: JSZip): Promise<boolean> {
  const unprefixed = await unprefixMainNamespace(zip);
  return (await shortenPartLinks(zip)) || unprefixed;
}

/**
 * The rows of every sheet of an OOXML workbook, read as a stream (exceljs's
 * `stream.xlsx.WorkbookReader`), one row at a time: a workbook past
 * {@link MAX_SHEET_XML_BYTES} is read this way, in part where its reader
 * stops (the ingest program), never refused whole. Memory holds the shared
 * strings and the row in hand, not the sheet.
 *
 * The stream reader needs `xl/workbook.xml` before the sheets (see the
 * module note), and many producers write it last. So the zip is given to it
 * in a fixed order: the workbook, its rels, the shared strings and the
 * styles first, then the rest. JSZip writes the entries in the order of its
 * `files`, and a DEFLATE entry keeps its compressed bytes (no inflate). The
 * styles are read, so a date cell is a Date, as `load()` gives it.
 *
 * `visit` takes each row's cells (column 1 first, trailing blanks dropped),
 * its sheet's name and its sheet's number (1 first, in the zip's order);
 * it returns `false` to stop the read (the rest of the file is not
 * inflated). The answer is the workbook's sheet count. A reader stops at its
 * cut: reading on only to count the rest of a sheet of millions of rows
 * would pass the step's time limit.
 *
 * What the stream gives that the whole reader does not (the golden files,
 * sheet-read-stream.test.ts): a merged cell's value in its first cell only,
 * and no value for a formula whose cached result is an error (#DIV/0!) or
 * an empty text. So the whole reader stays under the size check.
 */
export async function streamWorkbookRows(
  buf: Buffer,
  visit: (sheet: string, cells: RawCell[], sheetNo: number) => boolean,
): Promise<{ sheets: number }> {
  const zip = await JSZip.loadAsync(buf);
  await normalizePackage(zip);
  const ordered = new JSZip();
  const files = ordered.files as Record<string, JSZip.JSZipObject>;
  for (const name of [
    'xl/workbook.xml',
    'xl/_rels/workbook.xml.rels',
    'xl/sharedStrings.xml',
    'xl/styles.xml',
  ]) {
    if (zip.files[name]) files[name] = zip.files[name]!;
    // With no shared strings the reader keeps every sheet in a temp file
    // until the end (the parser's /tmp is memory): an empty table instead.
    else if (name === 'xl/sharedStrings.xml') ordered.file(name, EMPTY_SHARED_STRINGS);
  }
  for (const [name, entry] of Object.entries(zip.files)) if (!(name in files)) files[name] = entry;
  // The sizes go in each local header (streamFiles off): the reader then
  // never looks for an entry's end in its compressed bytes. JSZip's stream
  // is not a node stream.Readable (the reader's test of its input), so it
  // goes through a PassThrough.
  const input = ordered
    .generateNodeStream({ type: 'nodebuffer', streamFiles: false, compression: 'DEFLATE' })
    .pipe(new PassThrough());
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(input, {
    sharedStrings: 'cache',
    styles: 'cache',
    hyperlinks: 'ignore',
    worksheets: 'emit',
    entries: 'ignore',
  });
  const sheetsOf = () =>
    (reader as unknown as { model?: { sheets?: unknown[] } }).model?.sheets?.length ?? 0;
  let sheetNo = 0;
  for await (const ws of reader) {
    sheetNo += 1;
    const name = (ws as unknown as { name?: string }).name ?? `Sheet${sheetNo}`;
    for await (const row of ws as unknown as AsyncIterable<ExcelJS.Row>) {
      const values = row.values as ExcelJS.CellValue[];
      const cells: RawCell[] = [];
      for (let c = 1; c < values.length; c++) {
        const v = rawCellValue(values[c] ?? null);
        // The stream reader reads a formula's cached error (#DIV/0!) as a
        // number, NaN: no value, as a blank.
        cells.push(typeof v === 'number' && Number.isNaN(v) ? null : v);
      }
      while (cells.length > 0 && cells[cells.length - 1] === null) cells.pop();
      if (cells.length === 0) continue;
      if (!visit(name, cells, sheetNo)) {
        input.destroy();
        return { sheets: Math.max(sheetsOf(), sheetNo) };
      }
    }
  }
  return { sheets: Math.max(sheetsOf(), sheetNo) };
}

/** A shared strings part with no strings. */
const EMPTY_SHARED_STRINGS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
  '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="0" uniqueCount="0"/>';

/** A cell reduced to a plain JS value — what both consumers actually want. */
export type RawCell = string | number | boolean | Date | null;

/**
 * Coerce an ExcelJS cell value to a plain JS value.
 *
 * ExcelJS models a cell as a tagged object rather than a scalar: formulas
 * carry `{ formula, result }`, styled runs carry `{ richText: [...] }`, links
 * carry `{ text, hyperlink }`, and `#REF!`-style failures carry `{ error }`.
 * Every consumer here wants the VALUE, never the formula text — the same
 * choice the SheetJS wrapper made by reading each cell's cached computed
 * value. So formulas resolve to their last-computed result, rich text
 * flattens to its concatenated runs, and hyperlinks keep their display text
 * (the URL is noise in both a recall index and a typed grid column).
 */
export function rawCellValue(value: ExcelJS.CellValue): RawCell {
  if (value === null || value === undefined) return null;
  // A date-formatted number past the date range (a typo, or a serial that
  // is not a date) arrives as an Invalid Date: an empty cell, never a throw.
  // One such cell used to fail the whole workbook's read.
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const t = typeof value;
  if (t === 'number' || t === 'boolean' || t === 'string') return value as RawCell;
  if (t !== 'object') return String(value);

  const obj = value as unknown as Record<string, unknown>;
  if (Array.isArray(obj.richText)) {
    return (obj.richText as Array<{ text?: unknown }>).map((r) => String(r?.text ?? '')).join('');
  }
  // Formula cells: `result` is the cached value Excel last computed. It can
  // itself be an error object, so recurse rather than stringifying blindly.
  if ('formula' in obj || 'sharedFormula' in obj) {
    return 'result' in obj ? rawCellValue(obj.result as ExcelJS.CellValue) : null;
  }
  if ('error' in obj) return String(obj.error);
  if ('text' in obj) return rawCellValue(obj.text as ExcelJS.CellValue);
  // A merge-continuation cell points at its master; the master already
  // supplied the value, so the continuation contributes nothing.
  if ('sharedString' in obj) return String(obj.sharedString);
  return null;
}

/** One cell as text. Dates become ISO: under SheetJS they came out as
 *  whatever Excel's display format happened to be ("1/15/26"), which is both
 *  ambiguous and locale-dependent; ISO sorts, parses, and matches a query
 *  containing a real date. A pure date (midnight UTC) drops its time half. */
export function cellText(v: RawCell): string {
  if (v === null) return '';
  if (v instanceof Date) {
    const iso = v.toISOString();
    return v.getUTCHours() === 0 && v.getUTCMinutes() === 0 && v.getUTCSeconds() === 0
      ? iso.slice(0, 10)
      : iso;
  }
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return String(v);
}

/** The most cells with a value a sheet may have to be read as a form. */
export const FORM_CELLS_MAX = 20_000;

/** One cell of a form: its address (`B7`), row, column letters (`B`), value
 *  as text (cellText), and, on the first cell of a merge, the merge's range
 *  (`B7:F7`). */
export type FormCell = {
  cell: string;
  row: number;
  column: string;
  value: string;
  merged: string | null;
};

/**
 * The cells of a sheet that is a form, or null. A form is a sheet with a
 * merged cell and at most FORM_CELLS_MAX cells with a value: a datasheet
 * laid out for a person, not a table. Its row 1 is no header, and a merge
 * fills every cell it spans in the grid. So each cell with a value is given
 * once, at its real address, a merge at its first cell with its range; the
 * other cells of a merge are not given. A larger sheet is a table: its own
 * tab holds every value. `room`: what its cells may cost in all
 * (formCellSize); past it, null, and its own tab holds every value too.
 */
export function formCellsOf(
  ws: ExcelJS.Worksheet,
  room: number = Number.POSITIVE_INFINITY,
): { cells: FormCell[]; size: number } | null {
  if (!ws.hasMerges) return null;
  // exceljs keeps a sheet's merges by the address of the first cell; it has
  // no public reader for a merge's range.
  const merges = (ws as unknown as { _merges: Record<string, { range?: string } | undefined> })
    ._merges;
  const out: FormCell[] = [];
  let size = 0;
  let over = false;
  ws.eachRow({ includeEmpty: false }, (row, r) => {
    if (over) return;
    row.eachCell({ includeEmpty: false }, (cell) => {
      if (over || cell.type === ExcelJS.ValueType.Merge) return;
      const value = cellText(rawCellValue(cell.value));
      if (value.trim() === '') return;
      size += formCellSize(ws.name, value);
      if (out.length >= FORM_CELLS_MAX || size > room) {
        over = true;
        return;
      }
      const address = cell.address;
      out.push({
        cell: address,
        row: r,
        column: address.replace(/\d+$/, ''),
        value,
        merged: merges[address]?.range ?? null,
      });
    });
  });
  return over ? null : { cells: out, size };
}

/** What one form cell costs in a read's answer, in bytes: its value and its
 *  sheet's name as JSON (a quote or a non-Latin letter costs more than one),
 *  and the rest of its row (address, numbers). */
export function formCellSize(sheet: string, value: string): number {
  return Buffer.byteLength(JSON.stringify(value)) + Buffer.byteLength(JSON.stringify(sheet)) + 32;
}

/**
 * Read a worksheet as an array of rows, each row an array of {@link RawCell}
 * aligned to column 1..width. Trailing empty rows and columns are not emitted;
 * interior blanks become `null` so column alignment is preserved.
 *
 * `maxRows` / `maxCols` bound the OUTPUT (see the module note — they are not
 * hang guards any more). `truncated` reports whether either bit.
 */
export function worksheetToRows(
  ws: ExcelJS.Worksheet,
  opts: {
    maxRows: number;
    maxCols: number;
    /** A merged cell's value once a row, in its first column: the other
     *  columns of the merge are blank (the text read). Unset, every cell of
     *  a merge has its value, as the grid has always read it. */
    mergedOnce?: boolean;
  },
): {
  rows: RawCell[][];
  truncated: boolean;
  /** Rows with a value in the sheet, the ones past `maxRows` too. */
  rowsTotal: number;
  /** Columns of the sheet (its column count), the ones past `maxCols` too. */
  colsTotal: number;
} {
  const width = Math.min(Math.max(ws.columnCount, 0), opts.maxCols);
  const truncatedCols = ws.columnCount > opts.maxCols;
  const rows: RawCell[][] = [];
  let truncatedRows = false;
  let rowsTotal = 0;

  // `eachRow` visits only rows that exist, in order, so a sparse sheet costs
  // nothing for its gaps. `includeEmpty: false` skips wholly-blank rows, which
  // is what both consumers want — but it also means row numbers are not
  // contiguous, and neither consumer depends on the original row index.
  ws.eachRow({ includeEmpty: false }, (row) => {
    rowsTotal += 1;
    if (rows.length >= opts.maxRows) {
      truncatedRows = true;
      return;
    }
    const out: RawCell[] = new Array(width).fill(null);
    for (let c = 1; c <= width; c++) {
      const cell = row.getCell(c);
      out[c - 1] =
        opts.mergedOnce &&
        cell.type === ExcelJS.ValueType.Merge &&
        cell.master.fullAddress.col !== c
          ? null
          : rawCellValue(cell.value);
    }
    rows.push(out);
  });

  return {
    rows,
    truncated: truncatedRows || truncatedCols,
    rowsTotal,
    colsTotal: Math.max(ws.columnCount, 0),
  };
}
