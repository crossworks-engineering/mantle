/**
 * The extractor's model reads all of the body it is given (the memory audit of
 * 2026-11-28). A second cut in the prompt builder, at 8,000 characters,
 * threw away most of a long document and the tail the one real bound
 * (truncateForPrompt, 24,000 characters with the head and the tail) kept.
 * Nothing recorded it. The one bound's cut is now recorded on the item
 * (`read_cut.model_text`) with its sentence.
 */
import { describe, expect, it } from 'vitest';
import {
  cutMakesPartial,
  hasPartialReadCut,
  hasReadCut,
  readCutHint,
} from '@mantle/files/read-cut';
import { backgroundFence } from '@mantle/std';
import { buildExtractorInput } from './model';
import { BODY_MAX_CHARS, modelTextCut, truncateForPrompt } from './text';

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
  it('reads past 8,000 characters: a body under the bound goes to the model whole', () => {
    const body = bodyWith(20_000, { MARKATTENK: 10_000, MARKATEND: 19_980 });
    const input = buildExtractorInput(null, NODE, truncateForPrompt(body), FENCE);
    expect(input.user).toContain('MARKATTENK');
    expect(input.user).toContain('MARKATEND');
    expect(modelTextCut(body.length)).toBeNull();
  });

  it('past the bound the model reads the head and the tail, and the cut is recorded', () => {
    const body = bodyWith(100_000, { MARKHEAD: 5_000, MARKMIDDLE: 50_000, MARKTAIL: 99_000 });
    const input = buildExtractorInput(null, NODE, truncateForPrompt(body), FENCE);
    expect(input.user).toContain('MARKHEAD');
    expect(input.user).toContain('MARKTAIL');
    expect(input.user).not.toContain('MARKMIDDLE');
    // The prompt says how much it left out, and the record says the same.
    const cut = modelTextCut(body.length)!;
    expect(cut).toEqual({
      what: 'characters',
      read: 22_800,
      total: 100_000,
      limit: BODY_MAX_CHARS,
    });
    expect(input.user).toContain(`[…truncated ${cut.total - cut.read} chars…]`);
  });

  it('the recorded cut is a detail with its sentence: alone it does not make a file partial', () => {
    // All of the text is stored and in search, and a read again changes
    // nothing: `partial` would send a false push and list the file to read again.
    expect(cutMakesPartial('model_text')).toBe(false);
    expect(hasPartialReadCut({ model_text: modelTextCut(100_000) })).toBe(false);
    expect(hasReadCut({ model_text: modelTextCut(100_000) })).toBe(true);
    const hint = readCutHint('model_text', modelTextCut(100_000)!);
    expect(hint).toContain('22,800 of 100,000 characters');
    expect(hint).toContain('The middle is not in them, and a read again does not change that');
    expect(hint).toContain('read_section');
  });

  it('a body at the bound is no cut', () => {
    expect(modelTextCut(BODY_MAX_CHARS)).toBeNull();
    expect(modelTextCut(BODY_MAX_CHARS + 1)?.total).toBe(BODY_MAX_CHARS + 1);
    expect(truncateForPrompt('x'.repeat(BODY_MAX_CHARS))).toHaveLength(BODY_MAX_CHARS);
  });
});
