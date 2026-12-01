/**
 * The record reminder (plan 8a2019f2, P0): one line in a tool reply after
 * RECORD_REMINDER_CALLS calls in a work session with no `chat_record`, once
 * per session; a gap over the session gap starts a new session; a record
 * starts the count again; a failed reply never carries the line.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The gateway's scope entry, as call-log.test.ts stubs it: no database.
vi.mock('./mcp-scope', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  mcpScopeEntry:
    () =>
    <T>(_writes: boolean, fn: () => Promise<T>) =>
      fn(),
  mcpAdminView: async () => null,
}));
import { z } from 'zod';
import {
  MCP_SESSION_GAP_MINUTES,
  startCallAudit,
  stopCallAudit,
  type GateCaller,
  type GatePolicy,
} from '@mantle/db';
import { defaultMcpGate } from './gate-policy';
import { registerGatedTool, type McpGate } from './gated-tools';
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

describe('the one gateway adds the line (gated-tools.ts)', () => {
  const LOGIN = '00000000-0000-4000-8000-0000000000a1';
  beforeEach(() => startCallAudit({ sink: () => {} }));
  afterEach(() => stopCallAudit());

  /** A tool registered through the one gateway for `gate` (its caller
   *  as call-log.test.ts builds it: no database); its handler. */
  function reader(lists: McpGate) {
    const gate: McpGate = Object.freeze({
      ...lists,
      callerFor: async (policy: GatePolicy): Promise<GateCaller> => ({
        ...(await lists.callerFor(policy)),
        createHome: null,
        preRun: async () => null,
      }),
    });
    let cb: ((a: unknown, x: unknown) => Promise<unknown>) | undefined;
    const fake = { registerTool: (_n: string, _c: unknown, h: typeof cb) => (cb = h) };
    registerGatedTool(fake as never, gate, LOGIN, {
      kind: 'definition',
      name: 'folder_rename',
      description: 'd',
      shape: { folder_id: z.string().optional() },
      run: async () => ({ content: [{ type: 'text', text: '{}' }] }),
    });
    return cb!;
  }
  /** Which of `n` calls got the line (1-based). */
  const linesOf = async (call: (a: unknown, x: unknown) => Promise<unknown>, n: number) => {
    const hit: number[] = [];
    for (let i = 1; i <= n; i++) {
      const r = (await call({}, {})) as { content: Array<{ text: string }> };
      if (r.content.some((c) => c.text === RECORD_REMINDER_LINE)) hit.push(i);
    }
    return hit;
  };

  it("a person's own client that lists chat_record (stdio): the 15th reply, once", async () => {
    expect(await linesOf(reader(defaultMcpGate(LOGIN)), 40)).toEqual([RECORD_REMINDER_CALLS]);
  });

  it('never in a process that counts no sessions (the call log off)', async () => {
    stopCallAudit();
    expect(await linesOf(reader(defaultMcpGate(LOGIN)), 40)).toEqual([]);
  });

  it('never on a key or a linked brain', async () => {
    const base = defaultMcpGate(LOGIN);
    for (const via of ['key', 'peer'] as const) {
      resetRecordReminders();
      const gate: McpGate = Object.freeze({ ...base, lists: { ...base.lists, via } });
      expect(await linesOf(reader(gate), 40), via).toEqual([]);
    }
  });
});
