/**
 * The state word of a box's use (lib/box-usage-state.ts usageState): each
 * branch of the rule and its edges.
 */
import { describe, expect, it } from 'vitest';
import {
  USAGE_ACTIVE_MIN_PEOPLE,
  USAGE_ACTIVE_ONE_IN,
  USAGE_STALE_DAYS,
  usageState,
} from './box-usage-state';

describe('usageState', () => {
  it('the rule numbers', () => {
    expect(USAGE_STALE_DAYS).toBe(14);
    expect(USAGE_ACTIVE_ONE_IN).toBe(4);
    expect(USAGE_ACTIVE_MIN_PEOPLE).toBe(2);
  });

  it('stale: no people at all', () => {
    expect(usageState({ total: 0, active7d: 0, active30d: 0, daysSinceActive: null })).toBe(
      'stale',
    );
  });

  it('stale: people, and no sign of one ever', () => {
    expect(usageState({ total: 6, active7d: 0, active30d: 0, daysSinceActive: null })).toBe(
      'stale',
    );
  });

  it('stale from 14 days with no one, quiet at 13', () => {
    expect(usageState({ total: 6, active7d: 0, active30d: 3, daysSinceActive: 14 })).toBe('stale');
    expect(usageState({ total: 6, active7d: 0, active30d: 3, daysSinceActive: 40 })).toBe('stale');
    expect(usageState({ total: 6, active7d: 0, active30d: 3, daysSinceActive: 13 })).toBe('quiet');
  });

  it('quiet: people in 30 days, none this week', () => {
    expect(usageState({ total: 4, active7d: 0, active30d: 4, daysSinceActive: 8 })).toBe('quiet');
  });

  it('active: one person this week is enough up to four people', () => {
    expect(usageState({ total: 1, active7d: 1, active30d: 1, daysSinceActive: 0 })).toBe('active');
    expect(usageState({ total: 4, active7d: 1, active30d: 1, daysSinceActive: 6 })).toBe('active');
  });

  it('quiet: one person of five is under 1 in 4 and under two', () => {
    expect(usageState({ total: 5, active7d: 1, active30d: 1, daysSinceActive: 0 })).toBe('quiet');
  });

  it('active: two people in 30 days, whatever the total', () => {
    expect(usageState({ total: 5, active7d: 1, active30d: 2, daysSinceActive: 0 })).toBe('active');
    expect(usageState({ total: 200, active7d: 1, active30d: 2, daysSinceActive: 2 })).toBe(
      'active',
    );
  });

  it('quiet, not active: two people in 30 days and none this week', () => {
    expect(usageState({ total: 40, active7d: 0, active30d: 2, daysSinceActive: 9 })).toBe('quiet');
  });
});
