/**
 * The `usage` part from the statement's counts (lib/box-usage.ts
 * usageFromCounts): which people the state and the days since read.
 */
import { describe, expect, it } from 'vitest';
import { usageFromCounts, type UsageCounts } from './box-usage';

const NOW = new Date('2026-12-02T12:00:00.000Z');
const secondsAgo = (days: number) => NOW.getTime() / 1000 - days * 86_400;

const counts = (over: Partial<UsageCounts> = {}): UsageCounts => ({
  total: 6,
  a1: 1,
  a7: 2,
  a30: 2,
  m_total: 4,
  m7: 0,
  m30: 1,
  last_all: secondsAgo(0.5),
  last_members: secondsAgo(20.5),
  turns0: 3,
  turns1: 4,
  sessions0: 5,
  sessions1: 6,
  added0: 7,
  added1: 8,
  apps0: 9,
  apps1: 10,
  opened7: 11,
  areas: '{"chat":2,"connector":1,"other":9,"files":"x"}',
  ...over,
});

describe('usageFromCounts', () => {
  it('a box with members: they decide the state, whatever its Admin users do', () => {
    // Two Admin users worked today; no member for 20 days.
    const u = usageFromCounts(counts(), NOW);
    expect(u.state).toBe('stale');
    expect(u.daysSinceActive).toBe(20);
    expect(u.people).toEqual({ total: 6, active1d: 1, active7d: 2, active30d: 2 });
    expect(u.members).toEqual({ total: 4, active7d: 0, active30d: 1 });
  });

  it('a box with no members: every login is counted', () => {
    const u = usageFromCounts(counts({ m_total: 0, m7: 0, m30: 0, last_members: null }), NOW);
    expect(u.state).toBe('active');
    expect(u.daysSinceActive).toBe(0);
  });

  it('no sign at all: no days, and stale', () => {
    const u = usageFromCounts(counts({ last_members: null, m30: 0 }), NOW);
    expect(u.daysSinceActive).toBeNull();
    expect(u.state).toBe('stale');
  });

  it('the pairs and the areas: every area has a number, and no other key', () => {
    const u = usageFromCounts(counts(), NOW);
    expect(u.week).toEqual({
      turns: [3, 4],
      connectorSessions: [5, 6],
      itemsAdded: [7, 8],
      appsOpened: [9, 10],
    });
    expect(u.itemsOpened7d).toBe(11);
    expect(u.areas30d).toEqual({
      chat: 2,
      files: 0,
      pages: 0,
      notes: 0,
      tables: 0,
      present: 0,
      draw: 0,
      apps: 0,
      tasks: 0,
      recall: 0,
      connector: 1,
    });
  });

  it('a sign in the future (a clock that moved) is today, never a negative day', () => {
    expect(usageFromCounts(counts({ last_members: secondsAgo(-3) }), NOW).daysSinceActive).toBe(0);
  });
});
