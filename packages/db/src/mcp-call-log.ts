/**
 * The MCP call log (Journal v3 J8, migration 0345): one `mcp_calls` row per
 * MCP tools/call. The one MCP gateway (@mantle/mcp-core gated-tools.ts)
 * shapes the row (call-log.ts: the redacted, capped arguments, the ids, the
 * sizes) and hands it here; nothing else writes the table.
 *
 * Fire and forget, as the tool call audit (call-audit.ts): the row never
 * fails, slows or changes the call it describes. At most MAX_IN_FLIGHT rows
 * are in flight; a row past that is dropped and counted, never queued. A
 * failed insert is counted and said on the console at most once every ten
 * minutes, never retried. Rows are written only in a process that turned
 * the tool call audit on at boot (startCallAudit: the web server and the
 * stdio MCP server), so unit tests write none.
 *
 * The work session (`session_id`) is read in the insert itself: the session
 * of the login's last call over the same `via` when that was within
 * MCP_SESSION_GAP_MINUTES, else a new one (one indexed lookup,
 * mcp_calls_login_created_idx). By login and via, so an API key or a peer
 * bound to the owner never joins the owner's Claude Desktop session, and a
 * key that polls every few minutes keeps only its own session open. A
 * client fires calls in parallel, so one login's rows over one via are
 * written one after the other in a process (each waits for the row before
 * it): the first burst of a session lands in one session. Two processes
 * (the web server and a stdio server) writing for one login at the same
 * instant may still open two; a later reader merges by time if it cares.
 *
 * Reads (listMcpCalls) run on `db` in the caller's scope: the row rule of
 * 0345 gives a login its own rows only, an Admin user too. A reader across
 * logins (the later learner) runs on the system pool.
 */
import { and, desc, eq, lt, sql } from 'drizzle-orm';
import { UUID_RE } from '@mantle/std';
import { runAsActor, systemActor } from './actor';
import { callAuditStarted } from './call-audit';
import { db, systemDb } from './gateway/handles';
import { mcpCalls, type McpCallRow } from './schema/mcp-calls';

/** A login's calls this close together are one work session. */
export const MCP_SESSION_GAP_MINUTES = 30;
/** The notify a new work session raises (plan 8a2019f2, P2): its payload is
 *  the new session's id. The api runtime listens and digests the login's
 *  session before it, once. Raised by a person's own call, never a timer. */
export const MCP_SESSION_DUE_CHANNEL = 'mcp_session_due';
/** The vias whose sessions are digested: a login's own client and an API
 *  key. Not a peer, not the stdio server. */
export const MCP_SESSION_DIGEST_VIAS: readonly string[] = ['oauth', 'key'];
/** Rows in flight at once; past it a row is dropped and counted. */
export const MCP_CALL_LOG_MAX_IN_FLIGHT = 32;

/** One call, as the gateway shaped it (call-log.ts in @mantle/mcp-core). */
export type McpCallEntry = Readonly<{
  loginId: string | null;
  via: string;
  workspaceId: string | null;
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  error: string | null;
  durationMs: number;
  itemIds: readonly string[];
  resultBytes: number;
}>;

/** Who writes a row. */
const MCP_CALL_ACTOR = systemActor('audit:mcp-call');

const uuidOrNull = (v: string | null): string | null =>
  v && UUID_RE.test(v) ? v.toLowerCase() : null;

/** The session the row joins: the login's last call over `via` within the
 *  gap, else a new one. */
function sessionIdSql(loginId: string | null, via: string) {
  return sql`coalesce(
    (select c."session_id" from "public"."mcp_calls" c
      where c."login_id" = ${loginId}::uuid
        and c."via" = ${via}
        and c."created_at" > now() - make_interval(mins => ${MCP_SESSION_GAP_MINUTES})
      order by c."created_at" desc limit 1),
    gen_random_uuid())`;
}

/** The session each login's last row joined, over each via, as this process
 *  saw it. A row that joins another one opened a new session. */
const lastSession = new Map<string, string>();

/**
 * Whether a row that joined `sessionId` opened a new session for `key`
 * (login and via), as this process saw it. The first row a process writes
 * for a key says yes too: the reader checks the session before it and does
 * nothing when it has a digest. Pure but for the map.
 */
export function opensNewMcpSession(key: string, sessionId: string): boolean {
  if (lastSession.get(key) === sessionId) return false;
  lastSession.set(key, sessionId);
  return true;
}

/** The insert of one row (the default writer). A row that opens a new
 *  session of a login raises MCP_SESSION_DUE_CHANNEL with the session's id:
 *  a plain notify after the insert, no trigger. A lost notify loses only
 *  that one digest; the log keeps the session. */
async function insertRow(e: McpCallEntry): Promise<void> {
  const loginId = uuidOrNull(e.loginId);
  await runAsActor(MCP_CALL_ACTOR, async () => {
    const [row] = await systemDb
      .insert(mcpCalls)
      .values({
        loginId,
        // The email as it is now, so the row still names who once the
        // login is gone (0416).
        loginEmail: loginId
          ? sql`(select u."email" from "auth"."users" u where u."id" = ${loginId}::uuid)`
          : null,
        via: e.via,
        workspaceId: uuidOrNull(e.workspaceId),
        sessionId: sessionIdSql(loginId, e.via),
        tool: e.tool,
        args: e.args,
        ok: e.ok,
        error: e.error,
        durationMs: Math.max(0, Math.round(e.durationMs)),
        itemIds: e.itemIds.filter((id) => UUID_RE.test(id)),
        resultBytes: Math.max(0, Math.round(e.resultBytes)),
      })
      .returning({ sessionId: mcpCalls.sessionId });
    if (!row || !loginId || !MCP_SESSION_DIGEST_VIAS.includes(e.via)) return;
    if (!opensNewMcpSession(`${loginId} ${e.via}`, row.sessionId)) return;
    // On `db`: under this system actor it is the system route.
    await db
      .execute(sql`select pg_notify(${MCP_SESSION_DUE_CHANNEL}, ${row.sessionId})`)
      .catch(() => {});
  });
}

let write: (e: McpCallEntry) => Promise<void> = insertRow;

/** Tests: take each row instead of inserting it (null: insert again). */
export function setMcpCallWriter(fn: ((e: McpCallEntry) => Promise<void>) | null): void {
  write = fn ?? insertRow;
}

const inFlight = new Set<Promise<void>>();
/** Each login's last row in flight over each via: its next row waits for
 *  it. */
const tails = new Map<string, Promise<void>>();
const stats = { written: 0, dropped: 0, failed: 0 };
let lastWarnAt = 0;
const WARN_EVERY_MS = 10 * 60_000;

/** A row lost (dropped, or its insert failed): counted, said at most once
 *  every ten minutes. */
function lost(what: string, err?: unknown): void {
  const now = Date.now();
  if (now - lastWarnAt < WARN_EVERY_MS) return;
  lastWarnAt = now;
  console.error(
    `[mcp-call-log] ${what} (dropped ${stats.dropped}, failed ${stats.failed} so far)`,
    err ?? '',
  );
}

/** A row lost before it reached recordMcpCall (the gateway could not shape
 *  it): counted as failed, said as a failed insert is. */
export function noteMcpCallLost(err: unknown): void {
  stats.failed += 1;
  lost('a call could not be shaped for the log', err);
}

/** Record one call: fire and forget, bounded. Never throws. */
export function recordMcpCall(entry: McpCallEntry): void {
  if (!callAuditStarted()) return;
  if (inFlight.size >= MCP_CALL_LOG_MAX_IN_FLIGHT) {
    stats.dropped += 1;
    lost('a call was not logged: too many rows in flight');
    return;
  }
  // After the login's row before it over the same via, so it reads that
  // row's session.
  const key = `${entry.loginId ?? ''} ${entry.via}`;
  const prev = tails.get(key) ?? Promise.resolve();
  const p = prev.then(() => write(entry));
  const row = p.then(
    () => {
      stats.written += 1;
    },
    (err: unknown) => {
      stats.failed += 1;
      lost('a call was not logged: its insert failed', err);
    },
  );
  inFlight.add(row);
  tails.set(key, row);
  void row.finally(() => {
    inFlight.delete(row);
    if (tails.get(key) === row) tails.delete(key);
  });
}

/** The counts since the process started (tests, diagnostics). */
export function mcpCallLogStats(): Readonly<typeof stats> {
  return { ...stats };
}

/** Tests: resolves once every row started has settled. */
export async function mcpCallsSettled(): Promise<void> {
  while (inFlight.size > 0) await Promise.allSettled([...inFlight]);
}

/** What a read of the log may narrow to. */
export type McpCallFilter = Readonly<{
  loginId?: string;
  sessionId?: string;
  tool?: string;
  /** Rows older than this (the next page). */
  before?: Date;
  limit?: number;
}>;

/** The newest rows the caller's scope reads (the row rule: its own login's
 *  only), newest first. */
export async function listMcpCalls(filter: McpCallFilter = {}): Promise<McpCallRow[]> {
  const limit = Math.min(Math.max(1, Math.floor(filter.limit ?? 50)), 200);
  return db
    .select()
    .from(mcpCalls)
    .where(
      and(
        filter.loginId ? eq(mcpCalls.loginId, filter.loginId) : undefined,
        filter.sessionId ? eq(mcpCalls.sessionId, filter.sessionId) : undefined,
        filter.tool ? eq(mcpCalls.tool, filter.tool) : undefined,
        filter.before ? lt(mcpCalls.createdAt, filter.before) : undefined,
      ),
    )
    .orderBy(desc(mcpCalls.createdAt), desc(mcpCalls.id))
    .limit(limit);
}
