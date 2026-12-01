/**
 * The brief's text (plan 8a2019f2, P0): its first line says what the memory
 * core keeps (Q5) and the next how to save; an empty part is left out; a
 * part and the whole are capped.
 */
import { describe, expect, it } from 'vitest';
import { BRAIN_BRIEF_MAX_CHARS, KEEPS_WHAT_YOU_SAVE, renderBrainBrief } from './brain-brief';

const EMPTY = { who: '', lessons: '', procedures: '', delegates: '', skills: '', recent: '' };

describe('renderBrainBrief', () => {
  it('opens with what the memory core keeps, then how to save', () => {
    const lines = renderBrainBrief(EMPTY).split('\n');
    expect(lines[0]).toBe(KEEPS_WHAT_YOU_SAVE);
    expect(lines[1]).toMatch(/chat_record/);
    expect(lines).toHaveLength(2);
  });

  it('lists only the parts that have text, in order', () => {
    const text = renderBrainBrief({ ...EMPTY, who: '- Ops', recent: '- 2026-12-01: pumps' });
    expect(text).toContain('## Who and where\n- Ops');
    expect(text).toContain('## Recent work\n- 2026-12-01: pumps');
    expect(text).not.toContain('## Lessons');
    expect(text.indexOf('## Who and where')).toBeLessThan(text.indexOf('## Recent work'));
  });

  it('caps each part and the whole', () => {
    const big = 'x'.repeat(5000);
    const text = renderBrainBrief({
      who: big,
      lessons: big,
      procedures: big,
      delegates: big,
      skills: big,
      recent: big,
    });
    expect(text.length).toBeLessThanOrEqual(BRAIN_BRIEF_MAX_CHARS);
    expect(text.endsWith('…')).toBe(true);
    expect(text.startsWith(KEEPS_WHAT_YOU_SAVE)).toBe(true);
  });
});
