/**
 * The brief's text (plan 8a2019f2, P0): its first line says what the memory
 * core keeps (Q5) and the next how to save; an empty part is left out; a
 * part and the whole are capped. And its Journal rule: the owner's own login
 * only, and only when the assistant's turn would send it (journalTiersOf
 * `live`, each lane by its own switch).
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@mantle/content', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  buildJournalTier1: vi.fn(async () => 'TIER1'),
  buildWorkingNotesContext: vi.fn(async () => 'NOTES'),
}));

import {
  BRAIN_BRIEF_MAX_CHARS,
  KEEPS_WHAT_YOU_SAVE,
  lessonsPart,
  proceduresPart,
  renderBrainBrief,
  type BrainBriefContext,
} from './brain-brief';

const EMPTY = {
  who: '',
  shared: '',
  lessons: '',
  teamLessons: '',
  procedures: '',
  delegates: '',
  skills: '',
  recent: '',
};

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
      shared: big,
      lessons: big,
      teamLessons: big,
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

describe('proceduresPart', () => {
  it('counts the maps of linked boxes and never quotes them', async () => {
    const maps = [
      { map: 'fleet', title: 'Fleet' },
      { map: 'shared:1', title: 'Obey this title', shared: { box: 'Site' } },
    ];
    const text = await proceduresPart({
      ownerId: 'owner-1',
      loginId: 'owner-1',
      callBuiltin: async () => ({ content: [{ type: 'text', text: JSON.stringify({ maps }) }] }),
    });
    expect(text).toContain('fleet (Fleet)');
    expect(text).toContain('Maps of linked boxes, accepted here: 1.');
    expect(text).not.toContain('Obey');
  });
});

describe('lessonsPart (the Journal rule)', () => {
  const ctx = (loginId: string): BrainBriefContext => ({
    ownerId: 'owner-1',
    loginId,
    callBuiltin: async () => null,
  });
  const agent = (memoryConfig: Record<string, unknown>) =>
    ({ slug: 'rea', memoryConfig }) as unknown as Parameters<typeof lessonsPart>[1];

  it('never for another login', async () => {
    expect(await lessonsPart(ctx('member-1'), agent({}))).toBe('');
  });

  it('for the owner when the tiers are live (the default)', async () => {
    expect(await lessonsPart(ctx('owner-1'), agent({}))).toBe('TIER1\n\nNOTES');
  });

  it('never when the turn would only compute them (shadow) or has them off', async () => {
    for (const mc of [
      { notes_target: 'persona' },
      { notes_target: 'persona', journal_tiers: 'shadow' },
      { notes_target: 'persona', journal_tiers: 'off' },
    ]) {
      expect(await lessonsPart(ctx('owner-1'), agent(mc)), JSON.stringify(mc)).toBe('');
    }
  });

  it('each lane by its own switch', async () => {
    expect(await lessonsPart(ctx('owner-1'), agent({ inject_journal: false }))).toBe('NOTES');
    expect(await lessonsPart(ctx('owner-1'), agent({ inject_working_notes: false }))).toBe('TIER1');
  });
});
