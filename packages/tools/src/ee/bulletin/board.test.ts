import { describe, expect, it } from 'vitest';
import { shownCards } from './board';

const NOW = new Date('2026-06-30T00:00:00Z');
const card = (id: string, at: string, more: object = {}) => ({
  id,
  label: null,
  summary: '',
  pinned: false,
  draft: false,
  at: `${at}T00:00:00.000Z`,
  ...more,
});
const board = (more: object = {}) => ({
  on: true,
  title: '',
  intro: '',
  hidden: [],
  order: 'pinned' as const,
  lead: null,
  days: 0 as const,
  cards: [
    card('old', '2026-01-01'),
    card('pin', '2026-02-01', { pinned: true }),
    card('new', '2026-06-20'),
  ],
  ...more,
});
const shown = (b: ReturnType<typeof board>) => shownCards(b, false, NOW).map((c) => c.id);

describe('the order of a board', () => {
  it('pinned first, then the newest; or the newest alone', () => {
    expect(shown(board())).toEqual(['pin', 'new', 'old']);
    expect(shown(board({ order: 'newest' }))).toEqual(['new', 'pin', 'old']);
  });

  it('an old card leaves after its days; a pinned one and the chosen lead stay', () => {
    expect(shown(board({ days: 30 }))).toEqual(['pin', 'new']);
    expect(shown(board({ days: 30, lead: 'old' }))).toEqual(['pin', 'new', 'old']);
  });
});
