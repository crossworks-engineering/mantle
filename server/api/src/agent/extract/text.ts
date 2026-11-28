/**
 * Extractor: Body text helpers: the model's windows and whitespace cleanup, plus the size caps.
 *
 * Split out of extractor.ts on 2026-09-02 (audit, bloat B1) with behaviour
 * unchanged; the sequencer in ../extractor.ts calls into here.
 */

/** Max characters of body text the model reads in one call: one window.
 *  A body this long or shorter is one call, as it always was. A longer
 *  body is read in windows of this size (textWindows). */
export const BODY_MAX_CHARS = 24_000;

/** Max characters of extracted text we PERSIST as `data.text` for binary
 *  file nodes (pdf/docx/xlsx) whose body isn't otherwise stored. This is
 *  the retrievable full document, independent of the model's windows
 *  above. Single-user/family scale, so the cap is generous; it only
 *  exists to bound a pathologically huge OCR'd file, not real documents. */
export const TEXT_STORE_MAX_CHARS = 1_000_000;

/** Max characters of one body the model reads, in all its windows: the
 *  same bound as the stored text, so the summary, the facts and the
 *  entities come from all that file_read gives. 42 to 53 windows (a window
 *  ends at a break in its last fifth). Past it the cut is recorded
 *  (modelTextCut). */
export const MODEL_TEXT_MAX_CHARS = TEXT_STORE_MAX_CHARS;

/**
 * The windows the model reads a body in (the memory audit of 2026-11-28):
 * the body up to MODEL_TEXT_MAX_CHARS, in order, each window at
 * most BODY_MAX_CHARS. A window ends at the last paragraph break, else line
 * break, else space, in its last fifth, so a sentence is seldom cut in two.
 * Joined again, the windows are that text exactly: no character is lost or
 * read twice. A body of BODY_MAX_CHARS or less is one window, itself.
 */
export function textWindows(body: string): string[] {
  const text = boundedText(body);
  if (text.length <= BODY_MAX_CHARS) return [text];
  const windows: string[] = [];
  let at = 0;
  while (at < text.length) {
    let end = Math.min(at + BODY_MAX_CHARS, text.length);
    if (end < text.length) {
      const from = at + Math.floor(BODY_MAX_CHARS * 0.8);
      const tail = text.slice(from, end);
      const brk = ['\n\n', '\n', ' ']
        .map((mark) => ({ at: tail.lastIndexOf(mark), len: mark.length }))
        .find((b) => b.at >= 0);
      if (brk) end = from + brk.at + brk.len;
      // Never split a character that takes two code units.
      else if (/[\uD800-\uDBFF]/.test(text[end - 1] ?? '')) end -= 1;
    }
    windows.push(text.slice(at, end));
    at = end;
  }
  return windows;
}

/**
 * The text of a body the model reads: all of it up to MODEL_TEXT_MAX_CHARS,
 * or its first window only for an item read for its summary alone (a
 * documentation item at retrieval depth: one call, as before the windows,
 * since it keeps no facts and no entities).
 */
export function modelBodyOf(body: string, summaryOnly: boolean): string {
  return summaryOnly ? textWindows(body)[0]! : boundedText(body);
}

/** The body up to MODEL_TEXT_MAX_CHARS, never ending in half of a
 *  character of two code units. */
function boundedText(body: string): string {
  const text = body.slice(0, MODEL_TEXT_MAX_CHARS);
  return text.length < body.length && /[\uD800-\uDBFF]$/.test(text) ? text.slice(0, -1) : text;
}

/**
 * The cut of the model's read, as the item's `read_cut.model_text`
 * (docs/files.md, "Read in part"): the summary, the facts and the entities
 * come from `read` of the body's `total` characters. Less than all of it:
 * past MODEL_TEXT_MAX_CHARS, a summary-only item's first window
 * (BODY_MAX_CHARS), or none (0) when a text of one window gave an answer
 * that does not parse. Null when the
 * model read all of it. The passages (search) cover the whole text either
 * way.
 */
export function modelTextCut(
  read: number,
  total: number,
  limit: number,
): { what: 'characters'; read: number; total: number; limit: number } | null {
  if (read >= total) return null;
  return { what: 'characters', read, total, limit };
}

/**
 * Strip NUL bytes from extracted text. Postgres text/jsonb cannot
 * store a NUL — a write throws `unsupported Unicode escape sequence` — and
 * OCR / PDF parsers occasionally emit them. Left unhandled, a document that
 * read perfectly is lost on the persist step (18 invoice PDFs hit exactly
 * this). NULs carry no information, so dropping them is safe.
 */
export function cleanText(s: string): string {
  // eslint-disable-next-line no-control-regex -- stripping NUL is the whole point
  return s.replace(/\x00/g, '');
}
