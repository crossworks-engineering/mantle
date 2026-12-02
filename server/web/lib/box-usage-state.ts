/**
 * The one word for how much a box is used: `active`, `quiet` or `stale`
 * (BoxUsage.state, the box status's `usage` part). The rule and its three
 * numbers live here, pure, so one edit changes it for the Status screen,
 * box_status and the Control Center's matrix. The 7 and 30 day windows are
 * not numbers of the rule: they are the block's own counts (active7d,
 * active30d), which box-usage.ts takes.
 *
 * The rule reads one group of people: the logins that are not Admin users
 * when the box has any, else every login. Our own Admin logins are on every
 * box, so counting them would make every box look used.
 */
import type { BoxUsageState } from '@mantle/client-types';

/** No counted person active for this many days: the box is stale. */
export const USAGE_STALE_DAYS = 14;
/** A box is active when a counted person was active in the last 7 days,
 *  and when at least one in this many counted people was active in 30
 *  days... */
export const USAGE_ACTIVE_ONE_IN = 4;
/** ...or at least this many of them. */
export const USAGE_ACTIVE_MIN_PEOPLE = 2;

/** The counted group, as counts. */
export type UsageCounted = {
  /** How many people the group holds. */
  total: number;
  /** How many of them were active in the last 7 days. */
  active7d: number;
  /** How many of them were active in the last 30 days. */
  active30d: number;
  /** Whole days since the newest sign of one of them; null: no sign ever. */
  daysSinceActive: number | null;
};

/**
 * - `stale`: no counted person was active for USAGE_STALE_DAYS days or more
 *   (no sign at all, and a box with no people, read the same).
 * - `active`: a counted person was active in the last 7 days, and in the
 *   last 30 days at least 1 in USAGE_ACTIVE_ONE_IN of them was, or at least
 *   USAGE_ACTIVE_MIN_PEOPLE.
 * - `quiet`: all that is between.
 */
export function usageState(c: UsageCounted): BoxUsageState {
  if (c.total <= 0 || c.daysSinceActive === null || c.daysSinceActive >= USAGE_STALE_DAYS) {
    return 'stale';
  }
  const enough =
    c.active30d * USAGE_ACTIVE_ONE_IN >= c.total || c.active30d >= USAGE_ACTIVE_MIN_PEOPLE;
  return c.active7d >= 1 && enough ? 'active' : 'quiet';
}
