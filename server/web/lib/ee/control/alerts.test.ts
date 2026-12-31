/**
 * The box alert rules (./alerts.ts nextBoxAlerts), pure: when each of the
 * four rules turns red, when it clears, and that it says nothing while it
 * stays as it was.
 */
import { describe, expect, it } from 'vitest';
import { shapeBoxStatus, type BoxStatus } from '@mantle/tools/box-status';
import { NUMBER_RULES, SILENT_AFTER_MS, nextBoxAlerts, type BoxSeen } from './alerts';

const NOW = new Date('2026-12-31T10:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);

/** A schema-1 status with the three numbers the rules read. */
function status(n: { disk?: number | null; dead?: number | null; errors?: number | null }) {
  return shapeBoxStatus({
    schema: 1,
    ts: NOW.toISOString(),
    build: { version: '0.0.0' },
    host:
      n.disk === null
        ? {}
        : { disk: { usedBytes: 1, totalBytes: 100, freeBytes: 1, usedPct: n.disk ?? 10 } },
    extraction: n.dead === null ? undefined : { deadLettered: n.dead ?? 0 },
    spend: n.errors === null ? undefined : { errors24h: n.errors ?? 0 },
    degraded: [],
  }) as BoxStatus;
}
const answered = (s: BoxStatus | null): BoxSeen => ({ reason: null, okSince: NOW, status: s });

describe('box alert rules', () => {
  it('a healthy box has no rule red and no notice', () => {
    expect(nextBoxAlerts({}, answered(status({})), NOW)).toEqual({ alerts: {}, notices: [] });
  });

  it('the disk turns red above 85 percent, once, and clears at 80', () => {
    const red = nextBoxAlerts({}, answered(status({ disk: 85.6 })), NOW);
    expect(red.alerts).toEqual({ disk: NOW.toISOString() });
    expect(red.notices).toEqual([{ rule: 'disk', red: true, text: 'the disk is 86 percent full' }]);
    // 85 itself is not above the limit.
    expect(nextBoxAlerts({}, answered(status({ disk: 85 })), NOW).notices).toEqual([]);
    // It stays red, with no notice, while it is above 80.
    for (const disk of [99, 85, 80.1]) {
      const still = nextBoxAlerts(red.alerts, answered(status({ disk })), NOW);
      expect(still).toEqual({ alerts: red.alerts, notices: [] });
    }
    const clear = nextBoxAlerts(red.alerts, answered(status({ disk: 80 })), NOW);
    expect(clear.alerts).toEqual({});
    expect(clear.notices).toEqual([
      { rule: 'disk', red: false, text: 'the disk is back to 80 percent full' },
    ]);
  });

  it('a dead-lettered job turns red at the first one and clears at none', () => {
    const red = nextBoxAlerts({}, answered(status({ dead: 1 })), NOW);
    expect(red.notices).toEqual([
      { rule: 'dead-letter', red: true, text: '1 read job is dead-lettered' },
    ]);
    expect(nextBoxAlerts({}, answered(status({ dead: 3 })), NOW).notices[0]!.text).toBe(
      '3 read jobs are dead-lettered',
    );
    expect(nextBoxAlerts(red.alerts, answered(status({ dead: 4 })), NOW).notices).toEqual([]);
    const clear = nextBoxAlerts(red.alerts, answered(status({ dead: 0 })), NOW);
    expect(clear.alerts).toEqual({});
    expect(clear.notices).toEqual([
      { rule: 'dead-letter', red: false, text: 'no read job is dead-lettered now' },
    ]);
  });

  it('errors turn red above 20 in 24 hours and clear at 10', () => {
    expect(nextBoxAlerts({}, answered(status({ errors: 20 })), NOW).notices).toEqual([]);
    const red = nextBoxAlerts({}, answered(status({ errors: 21 })), NOW);
    expect(red.notices).toEqual([{ rule: 'errors', red: true, text: '21 errors in 24 hours' }]);
    expect(nextBoxAlerts(red.alerts, answered(status({ errors: 11 })), NOW).notices).toEqual([]);
    const clear = nextBoxAlerts(red.alerts, answered(status({ errors: 10 })), NOW);
    expect(clear.alerts).toEqual({});
    expect(clear.notices).toEqual([
      { rule: 'errors', red: false, text: 'errors are down to 10 in 24 hours' },
    ]);
  });

  it('a box that does not answer turns red after 15 minutes, and clears when it answers', () => {
    const down = (okSince: Date): BoxSeen => ({ reason: 'unreachable', okSince, status: null });
    expect(nextBoxAlerts({}, down(ago(SILENT_AFTER_MS - 1)), NOW)).toEqual({
      alerts: {},
      notices: [],
    });
    const red = nextBoxAlerts({}, down(ago(SILENT_AFTER_MS)), NOW);
    expect(red.alerts).toEqual({ silent: NOW.toISOString() });
    expect(red.notices).toEqual([
      { rule: 'silent', red: true, text: 'does not answer the Control Center (unreachable)' },
    ]);
    // Still down a day later: nothing more.
    expect(nextBoxAlerts(red.alerts, down(ago(24 * 3_600_000)), NOW).notices).toEqual([]);
    const clear = nextBoxAlerts(red.alerts, answered(status({})), NOW);
    expect(clear.alerts).toEqual({});
    expect(clear.notices).toEqual([
      { rule: 'silent', red: false, text: 'answers the Control Center again' },
    ]);
  });

  it('a run that read no status, or a status without a number, changes no number rule', () => {
    const was = { disk: 'x', 'dead-letter': 'x', errors: 'x' };
    // The box did not answer: its last numbers stay red, and the silent rule waits.
    expect(nextBoxAlerts(was, { reason: 'unreachable', okSince: NOW, status: null }, NOW)).toEqual({
      alerts: was,
      notices: [],
    });
    // The box answered, but the facts read failed.
    expect(nextBoxAlerts(was, answered(null), NOW)).toEqual({ alerts: was, notices: [] });
    // A status whose parts were not read (a disk of no size reads 0 percent).
    const empty = status({ disk: null, dead: null, errors: null });
    expect(empty.host.disk).toBeNull();
    expect(nextBoxAlerts(was, answered(empty), NOW)).toEqual({ alerts: was, notices: [] });
    const noSize = shapeBoxStatus({ schema: 1, host: { disk: { usedPct: 0 } } }) as BoxStatus;
    expect(nextBoxAlerts({ disk: 'x' }, answered(noSize), NOW).notices).toEqual([]);
  });

  it('two rules that change in one run give one notice each', () => {
    const r = nextBoxAlerts({ errors: 'x' }, answered(status({ disk: 90, errors: 2 })), NOW);
    expect(r.alerts).toEqual({ disk: NOW.toISOString() });
    expect(r.notices.map((n) => [n.rule, n.red])).toEqual([
      ['disk', true],
      ['errors', false],
    ]);
  });

  it('each number rule clears at or under its red limit', () => {
    for (const r of NUMBER_RULES) expect(r.clear).toBeLessThanOrEqual(r.red);
  });
});
