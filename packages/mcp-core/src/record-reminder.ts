/**
 * The record reminder (plan 8a2019f2, P0): the nearest thing MCP has to a
 * callback. An MCP server never sees the person's message or the client's
 * answer, and tool descriptions and tool replies are the only text sure to
 * reach the client's model. So after RECORD_REMINDER_CALLS calls in one work
 * session with no `chat_record`, the next tool reply gets one extra line that
 * asks the client to save what it found. Once per session.
 *
 * Two checks, both in memory (no database read):
 *  1. a call more than MCP_SESSION_GAP_MINUTES after the last one starts a
 *     new session (the call log's own session rule, @mantle/db
 *     mcp-call-log.ts), with a fresh count;
 *  2. the count reaches RECORD_REMINDER_CALLS and the session was not
 *     reminded yet: this reply gets the line.
 * A `chat_record` call starts the count again. Keyed by login and `via`, as
 * the session is. Only on a person's own client (via oauth or stdio) whose
 * gate lists `chat_record` (gated-tools.ts): never a line that names a tool
 * the client cannot call, and never on a key or a linked brain, programs that
 * may read the reply's text whole as JSON. And only in a process that counts
 * work sessions: the one where the call log is on (callAuditStarted). With more than one web process a login may get the line
 * once per process; that is fine.
 */
import { MCP_SESSION_GAP_MINUTES } from '@mantle/db';

/** The record tool's name (mcp-defs.ts registers it): a call of it starts
 *  the count again, and the line names it. */
export const CHAT_RECORD_TOOL = 'chat_record' as const;

/** Calls with no record before the line. */
export const RECORD_REMINDER_CALLS = 15;

/** The line itself. */
export const RECORD_REMINDER_LINE =
  'This memory core keeps what you save. Save what you found so far with chat_record ' +
  '(on the tool map: tool_write, name chat_record): the question, a short answer, and any fact ' +
  'worth keeping.';

const GAP_MS = MCP_SESSION_GAP_MINUTES * 60_000;
/** Sessions kept at most: past it the oldest goes (a bound, not a rule). */
const MAX_SESSIONS = 10_000;

type Session = { calls: number; last: number; reminded: boolean };
const sessions = new Map<string, Session>();

/**
 * Count one call of `tool` by `loginId` over `via` at `now`, and say whether
 * its reply gets the reminder line. A reply that failed (`ok` false) counts,
 * but never carries the line: the next one does.
 */
export function countCallForReminder(
  loginId: string | null | undefined,
  via: string,
  tool: string,
  ok: boolean,
  now: number = Date.now(),
): boolean {
  const key = `${loginId ?? ''} ${via}`;
  let s = sessions.get(key);
  if (!s || now - s.last > GAP_MS) {
    s = { calls: 0, last: now, reminded: false };
  }
  // Re-inserted, so the map's order is by last use and the bound drops the
  // longest idle first.
  sessions.delete(key);
  sessions.set(key, s);
  if (sessions.size > MAX_SESSIONS) {
    const oldest = sessions.keys().next().value;
    if (oldest !== undefined) sessions.delete(oldest);
  }
  s.last = now;
  if (tool === CHAT_RECORD_TOOL) {
    s.calls = 0;
    return false;
  }
  s.calls += 1;
  if (s.calls < RECORD_REMINDER_CALLS || s.reminded || !ok) return false;
  s.reminded = true;
  return true;
}

/** Whether `reply` is a tool reply that can carry the line: content blocks,
 *  not an error. */
export function replyTakesReminder(reply: unknown): boolean {
  const r = reply as { content?: unknown; isError?: boolean } | null;
  return Boolean(r && typeof r === 'object' && !r.isError && Array.isArray(r.content));
}

/** `reply` with the reminder line added as one more text block, when it
 *  takes one (replyTakesReminder); else `reply` as it is. */
export function withReminder(reply: unknown): unknown {
  if (!replyTakesReminder(reply)) return reply;
  const r = reply as { content: unknown[] };
  return {
    ...r,
    content: [...r.content, { type: 'text', text: RECORD_REMINDER_LINE }],
  };
}

/** Tests: forget every session. */
export function resetRecordReminders(): void {
  sessions.clear();
}
