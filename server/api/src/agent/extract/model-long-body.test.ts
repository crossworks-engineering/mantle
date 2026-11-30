/**
 * The extractor's model reads all of a long body (the memory audit of
 * 2026-11-28). Step 1: a second cut in the prompt builder, at 8,000
 * characters, threw away most of a long document with no record; it went,
 * and the one bound's cut was recorded (`read_cut.model_text`). Step 2: the
 * body is read in windows of BODY_MAX_CHARS (./text.ts textWindows), up to
 * the stored text's bound, so nothing in the middle is left out. Only past
 * that bound is a cut recorded.
 */
import { describe, expect, it } from 'vitest';
import {
  cutMakesPartial,
  hasPartialReadCut,
  hasReadCut,
  MODEL_READ_CUT_REASONS,
  readCutHint,
} from '@mantle/files/read-cut';
import { backgroundFence } from '@mantle/std';
import { buildExtractorInput } from './model';
import {
  BODY_MAX_CHARS,
  MODEL_TEXT_MAX_CHARS,
  TEXT_STORE_MAX_CHARS,
  modelBodyOf,
  modelTextCut,
  textWindows,
} from './text';

/** The cut of a read of `read` characters of `total`, at the model's bound. */
const cutAt = (read: number, total: number) => modelTextCut(read, total, MODEL_TEXT_MAX_CHARS);

const FENCE = backgroundFence('0123456789abcdef');
const NODE = { title: 'made-up procedure.pdf', type: 'file' };

/** A body of `n` characters with a marker word at each named offset. */
function bodyWith(n: number, marks: Record<string, number>): string {
  const chars = 'word '
    .repeat(Math.ceil(n / 5))
    .slice(0, n)
    .split('');
  for (const [mark, at] of Object.entries(marks)) chars.splice(at, mark.length, ...mark);
  return chars.join('');
}

describe("the model's read of a long body", () => {
  it('a body of one window goes to the model whole, as one call, with no part line', () => {
    const body = bodyWith(20_000, { MARKATTENK: 10_000, MARKATEND: 19_980 });
    expect(textWindows(body)).toEqual([body]);
    const input = buildExtractorInput(null, NODE, body, FENCE);
    expect(input.user).toContain('MARKATTENK');
    expect(input.user).toContain('MARKATEND');
    expect(input.user).not.toContain('read in');
    expect(cutAt(modelBodyOf(body, false).length, body.length)).toBeNull();
  });

  it('a long body is read in windows that hold all of it, in order, each at most one call', () => {
    const body = bodyWith(100_000, { MARKHEAD: 5_000, MARKMIDDLE: 50_000, MARKTAIL: 99_000 });
    const windows = textWindows(body);
    expect(windows.join('')).toBe(body);
    expect(windows.length).toBeGreaterThanOrEqual(5);
    for (const w of windows) expect(w.length).toBeLessThanOrEqual(BODY_MAX_CHARS);
    // Each marker is in exactly one window, the middle one included.
    for (const mark of ['MARKHEAD', 'MARKMIDDLE', 'MARKTAIL']) {
      expect(windows.filter((w) => w.includes(mark))).toHaveLength(1);
    }
    // No cut: the model reads all of it.
    expect(cutAt(modelBodyOf(body, false).length, body.length)).toBeNull();
  });

  it('a window ends at a paragraph break, else a line break, else a space', () => {
    const para = `${'a'.repeat(20_000)}\n\n${'b'.repeat(10_000)}`;
    expect(textWindows(para)[0]).toBe(`${'a'.repeat(20_000)}\n\n`);
    const line = `${'a'.repeat(20_000)}\n${'b'.repeat(10_000)}`;
    expect(textWindows(line)[0]).toBe(`${'a'.repeat(20_000)}\n`);
    const space = `${'a'.repeat(20_000)} ${'b'.repeat(10_000)}`;
    expect(textWindows(space)[0]).toBe(`${'a'.repeat(20_000)} `);
    // No break in the last fifth: the window is BODY_MAX_CHARS long.
    const none = 'x'.repeat(30_000);
    expect(textWindows(none).map((w) => w.length)).toEqual([BODY_MAX_CHARS, 6_000]);
    // A character of two code units is never split.
    const emoji = `${'x'.repeat(BODY_MAX_CHARS - 1)}\u{1F600}${'y'.repeat(100)}`;
    const ws = textWindows(emoji);
    expect(ws.join('')).toBe(emoji);
    expect(ws[0]).toHaveLength(BODY_MAX_CHARS - 1);
  });

  it('a window gets a part line outside the fence; its body stays inside', () => {
    const input = buildExtractorInput(null, NODE, 'Part body.', FENCE, null, {
      index: 2,
      count: 5,
    });
    const [outside, inside] = input.user.split(FENCE.open);
    expect(outside).toContain('This is part 2 of 5.');
    expect(inside).toContain('Part body.');
    expect(inside).not.toContain('This is part');
  });

  it('past the stored text bound the model reads the first part, and the cut is recorded', () => {
    expect(MODEL_TEXT_MAX_CHARS).toBe(TEXT_STORE_MAX_CHARS);
    const body = 'word '.repeat(240_000); // 1,200,000 characters
    const windows = textWindows(body);
    expect(windows.join('')).toBe(body.slice(0, MODEL_TEXT_MAX_CHARS));
    expect(windows.length).toBeLessThanOrEqual(
      Math.ceil(MODEL_TEXT_MAX_CHARS / (BODY_MAX_CHARS * 0.8)),
    );
    expect(cutAt(modelBodyOf(body, false).length, body.length)).toEqual({
      what: 'characters',
      read: MODEL_TEXT_MAX_CHARS,
      total: body.length,
      limit: MODEL_TEXT_MAX_CHARS,
    });
  });

  it('the recorded cut is a detail with its sentence: alone it does not make a file partial', () => {
    // All of the text is in search, and a read again changes nothing:
    // `partial` would send a false push and list the file to read again.
    const cut = cutAt(MODEL_TEXT_MAX_CHARS, 1_200_000)!;
    expect(cutMakesPartial('model_text')).toBe(false);
    expect(hasPartialReadCut({ model_text: cut })).toBe(false);
    expect(hasReadCut({ model_text: cut })).toBe(true);
    const hint = readCutHint('model_text', cut);
    expect(hint).toContain('1,000,000 of 1,200,000 characters');
    expect(hint).toContain('The rest is not in them');
    expect(hint).toContain('read_section');
    // A record made before the windows says its own numbers.
    const old = readCutHint('model_text', {
      what: 'characters',
      read: 22_800,
      total: 90_000,
      limit: 24_000,
    });
    expect(old).toContain('22,800 of 90,000 characters');
    expect(old).toContain('24,000 characters');
    expect(old).not.toContain('a read again asks');
    expect(hint).not.toContain('could not be read');
    // A `model_text` record of a read of none, written before
    // `model_unread`, says that read's sentence and stays a detail.
    const older = readCutHint('model_text', cutAt(0, 20_000)!);
    expect(older).toBe(readCutHint('model_unread', cutAt(0, 20_000)!));
  });

  it('a read of none (an answer did not parse) makes a file partial, with its sentence', () => {
    // The owner, 2026-11-29: the summary and the facts did not come from
    // the read, so the gap shows and the file is on the list to read again.
    const none = cutAt(0, 20_000)!;
    expect(none.read).toBe(0);
    expect(cutMakesPartial('model_unread')).toBe(true);
    expect(hasPartialReadCut({ model_unread: none })).toBe(true);
    expect(hasPartialReadCut({ model_text: cutAt(MODEL_TEXT_MAX_CHARS, 1_200_000)! })).toBe(false);
    const hint = readCutHint('model_unread', none);
    expect(hint).toContain('An answer of the model for its 20,000 characters could not be read');
    expect(hint).toContain('the relations between its entities stay as its read before left them');
    expect(hint).toContain('Read it again to ask the model again.');
    expect(hint).toContain('read_section');
    // Both are the model's own read, never a cut of the stored text.
    expect(MODEL_READ_CUT_REASONS).toEqual(['model_text', 'model_unread']);
  });

  it('an item read for its summary only reads its first window, and the rest is recorded', () => {
    const body = bodyWith(100_000, { MARKMIDDLE: 50_000 });
    const first = modelBodyOf(body, true);
    expect(first).toBe(textWindows(body)[0]);
    expect(first.length).toBeLessThanOrEqual(BODY_MAX_CHARS);
    expect(first).not.toContain('MARKMIDDLE');
    expect(modelTextCut(first.length, body.length, BODY_MAX_CHARS)).toEqual({
      what: 'characters',
      read: first.length,
      total: 100_000,
      limit: BODY_MAX_CHARS,
    });
    // A short one is read whole: no cut.
    expect(modelBodyOf('A short doc.', true)).toBe('A short doc.');
  });

  it('a body at the bound is no cut', () => {
    expect(cutAt(MODEL_TEXT_MAX_CHARS, MODEL_TEXT_MAX_CHARS)).toBeNull();
    expect(cutAt(MODEL_TEXT_MAX_CHARS, MODEL_TEXT_MAX_CHARS + 1)?.total).toBe(
      MODEL_TEXT_MAX_CHARS + 1,
    );
    expect(textWindows('x'.repeat(BODY_MAX_CHARS))).toHaveLength(1);
    expect(textWindows('')).toEqual(['']);
  });
});
