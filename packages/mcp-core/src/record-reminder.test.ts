/**
 * The record reminder (plan 8a2019f2, P0): one line in a tool reply after
 * RECORD_REMINDER_CALLS calls in a work session with no `chat_record`, once
 * per session; a gap over the session gap starts a new session; a record
 * starts the count again; a failed reply never carries the line.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { MCP_SESSION_GAP_MINUTES } from '@mantle/db';
import {
  CHAT_RECORD_TOOL,
  RECORD_REMINDER_CALLS,
  RECORD_REMINDER_LINE,
  countCallForReminder,
  replyTakesReminder,
  resetRecordReminders,
  withReminder,
} from './record-reminder';

const GAP = MCP_SESSION_GAP_MINUTES * 60_000;

/** `n` calls of a read by `login` at `t`, one second apart; the calls whose
 *  reply got the line (1-based). */
function calls(login: string, n: number, t0: number, ok = true): number[] {
  const hit: number[] = [];
  for (let i = 1; i <= n; i++) {
    if (countCallForReminder(login, 'oauth', 'search', ok, t0 + i * 1000)) hit.push(i);
  }
  return hit;
}

beforeEach(() => resetRecordReminders());

describe('the record reminder', () => {
  it('fires on the Nth call with no record, once per session', () => {
    expect(RECORD_REMINDER_CALLS).toBe(15);
    expect(calls('a', 60, 0)).toEqual([RECORD_REMINDER_CALLS]);
  });

  it('a record starts the count again', () => {
    expect(calls('a', RECORD_REMINDER_CALLS - 1, 0)).toEqual([]);
    expect(countCallForReminder('a', 'oauth', CHAT_RECORD_TOOL, true, 20_000)).toBe(false);
    expect(calls('a', RECORD_REMINDER_CALLS - 1, 20_000)).toEqual([]);
    expect(calls('a', 1, 40_000)).toEqual([1]);
  });

  it('a gap over the session gap starts a new session, which may be reminded again', () => {
    expect(calls('a', RECORD_REMINDER_CALLS, 0)).toEqual([RECORD_REMINDER_CALLS]);
    const later = RECORD_REMINDER_CALLS * 1000 + GAP + 1;
    expect(calls('a', RECORD_REMINDER_CALLS, later)).toEqual([RECORD_REMINDER_CALLS]);
  });

  it('counts per login and per via', () => {
    expect(calls('a', RECORD_REMINDER_CALLS - 1, 0)).toEqual([]);
    expect(calls('b', RECORD_REMINDER_CALLS - 1, 0)).toEqual([]);
    expect(countCallForReminder('a', 'key', 'search', true, 30_000)).toBe(false);
    expect(countCallForReminder('a', 'oauth', 'search', true, 30_000)).toBe(true);
  });

  it('a failed reply counts but does not carry the line: the next good one does', () => {
    expect(calls('a', RECORD_REMINDER_CALLS, 0, false)).toEqual([]);
    expect(calls('a', 1, 20_000)).toEqual([1]);
  });

  it('adds the line as one more text block to a good reply only', () => {
    const good = { content: [{ type: 'text', text: '{}' }] };
    expect(withReminder(good)).toEqual({
      content: [
        { type: 'text', text: '{}' },
        { type: 'text', text: RECORD_REMINDER_LINE },
      ],
    });
    const bad = { content: [{ type: 'text', text: 'Error: x' }], isError: true };
    expect(withReminder(bad)).toBe(bad);
    expect(replyTakesReminder(null)).toBe(false);
    expect(replyTakesReminder({})).toBe(false);
    expect(RECORD_REMINDER_LINE).toContain('chat_record');
  });
});
