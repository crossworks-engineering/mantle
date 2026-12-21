/**
 * The users area's audit trail: one read of who did what, behind both
 * surfaces (GET /api/audit and Settings > Audit; the `audit_list` MCP tool).
 * Every Admin user reads it (the users area; owner's word, 2026-12-18): who
 * did what is a question about people, and it is a trail, not a secret.
 *
 * Two sources:
 *  - `audit` (the default): `audit_log`, the sign-ins, the user and key
 *    changes, and every write (a web write's `api.write`, a tool write's,
 *    on every surface, MCP included).
 *  - `mcp`: `mcp_calls`, every MCP call, reads too: who (the login and its
 *    email), when, how it came in (`via`), the tool, whether it worked, the
 *    items it named and its workspace. Never the arguments or the error
 *    text: they can carry what the person read or typed (owner's word,
 *    2026-12-21: an Admin sees who called which tool on which item and
 *    when, not the arguments). The login's own full rows stay its own
 *    (GET /api/mcp-calls, the row rule of 0345).
 *
 * `item` narrows either source to one item: an audit row whose targets name
 * it or whose path holds it (a web write's route), an MCP call whose item
 * ids name it.
 *
 * Runs on `db` in its caller's place: both callers are on the system pool
 * after the users-area check (the route's area class, the tool's
 * areaSystem). The workspace role reads neither table here (audit_log has
 * no grant to it; mcp_calls only its own rows).
 */
import { and, desc, eq, gte, lt, sql, type SQL } from 'drizzle-orm';
import { UUID_RE } from '@mantle/std';
import { db } from './gateway/handles';
import { auditLog } from './schema/audit-log';
import { mcpCalls } from './schema/mcp-calls';
import { authUsers } from './schema/auth-users';

export const AUDIT_PAGE_SIZE = 50;

export type AuditTrailSource = 'audit' | 'mcp';

export type AuditQueryParams = {
  /** `audit` (default) or `mcp`. */
  source?: AuditTrailSource;
  /** An actor's email (exact, as the actor list gives it). */
  actor?: string;
  /** An audit action (`auth.login`, `api.write`, …); for `mcp`, a tool. */
  action?: string;
  /** One item's id: the rows that name it. */
  item?: string;
  /** yyyy-mm-dd (from <input type="date">). */
  from?: string;
  /** yyyy-mm-dd, inclusive — bounded at the start of the NEXT day. */
  to?: string;
  page?: number;
  /** Rows on a page, 1 to AUDIT_PAGE_SIZE (default AUDIT_PAGE_SIZE). */
  pageSize?: number;
};

export type AuditRowDto = {
  id: string;
  actorEmail: string;
  action: string;
  method: string | null;
  path: string | null;
  ip: string | null;
  detail: Record<string, unknown> | null;
  createdAt: string;
};

/** One MCP call as the trail shows it: never its arguments or error. */
export type McpTrailRowDto = {
  id: string;
  /** The login's email (now, or as the row kept it once the login is
   *  gone); `stdio` or `unknown` when the row names no login. */
  actorEmail: string;
  loginId: string | null;
  /** How it came in: oauth, key, peer, stdio. */
  via: string;
  tool: string;
  ok: boolean;
  itemIds: string[];
  workspaceId: string | null;
  sessionId: string;
  durationMs: number;
  createdAt: string;
};

export type AuditQueryResult<R = AuditRowDto> = {
  source: AuditTrailSource;
  rows: R[];
  total: number;
  page: number;
  pageSize: number;
  actorOptions: string[];
  /** The audit actions, or for `mcp` the tools. */
  actionOptions: string[];
};

/** The day bounds of a filter: the start of `from`, the start of the day
 *  after `to`. A value not yyyy-mm-dd is no bound. */
function dayBounds(params: Pick<AuditQueryParams, 'from' | 'to'>): {
  from: Date | null;
  toExclusive: Date | null;
} {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const from = params.from && day.test(params.from) ? new Date(`${params.from}T00:00:00`) : null;
  const toExclusive =
    params.to && day.test(params.to)
      ? new Date(new Date(`${params.to}T00:00:00`).getTime() + 24 * 60 * 60 * 1000)
      : null;
  return { from, toExclusive };
}

/** The item filter's id, or '' (none). A value that is no UUID is
 *  refused by the callers; here it is no filter at all only when empty. */
function itemOf(params: AuditQueryParams): string {
  const item = params.item?.trim() ?? '';
  return item && UUID_RE.test(item) ? item.toLowerCase() : '';
}

function pageOf(params: AuditQueryParams): { page: number; size: number } {
  const page = Math.max(1, Math.floor(params.page || 1));
  const size = Math.min(
    AUDIT_PAGE_SIZE,
    Math.max(1, Math.floor(params.pageSize || AUDIT_PAGE_SIZE)),
  );
  return { page, size };
}

/** The audit trail of `params.source` (default `audit`), newest first. */
export async function queryAuditTrail(
  params: AuditQueryParams & { source: 'mcp' },
): Promise<AuditQueryResult<McpTrailRowDto>>;
export async function queryAuditTrail(
  params?: AuditQueryParams,
): Promise<AuditQueryResult<AuditRowDto> | AuditQueryResult<McpTrailRowDto>>;
export async function queryAuditTrail(
  params: AuditQueryParams = {},
): Promise<AuditQueryResult<AuditRowDto> | AuditQueryResult<McpTrailRowDto>> {
  return params.source === 'mcp' ? queryMcpTrail(params) : queryAuditLog(params);
}

/** The `audit_log` source. */
export async function queryAuditLog(
  params: AuditQueryParams,
): Promise<AuditQueryResult<AuditRowDto>> {
  const { page, size } = pageOf(params);
  const actor = params.actor?.trim() || '';
  const action = params.action?.trim() || '';
  const item = itemOf(params);
  const { from, toExclusive } = dayBounds(params);

  const filters = and(
    actor ? eq(auditLog.actorEmail, actor) : undefined,
    action ? eq(auditLog.action, action) : undefined,
    // The item: named in the row's targets (a tool write), or in its path
    // (a web write's route). The id is a checked UUID, so a LIKE on it
    // matches no wildcard.
    item
      ? sql`((${auditLog.detail} -> 'targets') @> jsonb_build_array(${item}::text) or lower(${auditLog.path}) like ${`%${item}%`})`
      : undefined,
    from ? gte(auditLog.createdAt, from) : undefined,
    toExclusive ? lt(auditLog.createdAt, toExclusive) : undefined,
  );

  const [rows, countRows, actorRows, actionRows] = await Promise.all([
    db
      .select()
      .from(auditLog)
      .where(filters)
      .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
      .limit(size)
      .offset((page - 1) * size),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(auditLog)
      .where(filters),
    db.selectDistinct({ email: auditLog.actorEmail }).from(auditLog).orderBy(auditLog.actorEmail),
    db.selectDistinct({ action: auditLog.action }).from(auditLog).orderBy(auditLog.action),
  ]);

  return {
    source: 'audit',
    rows: rows.map((r) => ({
      id: r.id,
      actorEmail: r.actorEmail,
      action: r.action,
      method: r.method,
      path: r.path,
      ip: r.ip,
      detail: (r.detail ?? null) as Record<string, unknown> | null,
      createdAt: r.createdAt.toISOString(),
    })),
    total: countRows[0]?.count ?? 0,
    page,
    pageSize: size,
    actorOptions: actorRows.map((r) => r.email),
    actionOptions: actionRows.map((r) => r.action),
  };
}

/** The `mcp_calls` source: who, when, how, the tool, ok, the items; never
 *  the arguments or the error. */
export async function queryMcpTrail(
  params: AuditQueryParams,
): Promise<AuditQueryResult<McpTrailRowDto>> {
  const { page, size } = pageOf(params);
  const actor = params.actor?.trim() || '';
  const tool = params.action?.trim() || '';
  const item = itemOf(params);
  const { from, toExclusive } = dayBounds(params);

  // The email: the login's as it is now, else the one the row kept.
  const email = sql<string | null>`coalesce(${authUsers.email}, ${mcpCalls.loginEmail})`;
  const filters: SQL | undefined = and(
    actor ? sql`${email} = ${actor}` : undefined,
    tool ? eq(mcpCalls.tool, tool) : undefined,
    item ? sql`${mcpCalls.itemIds} @> array[${item}::uuid]` : undefined,
    from ? gte(mcpCalls.createdAt, from) : undefined,
    toExclusive ? lt(mcpCalls.createdAt, toExclusive) : undefined,
  );

  const [rows, countRows, actorRows, toolRows] = await Promise.all([
    db
      .select({
        id: mcpCalls.id,
        email,
        loginId: mcpCalls.loginId,
        via: mcpCalls.via,
        tool: mcpCalls.tool,
        ok: mcpCalls.ok,
        itemIds: mcpCalls.itemIds,
        workspaceId: mcpCalls.workspaceId,
        sessionId: mcpCalls.sessionId,
        durationMs: mcpCalls.durationMs,
        createdAt: mcpCalls.createdAt,
      })
      .from(mcpCalls)
      .leftJoin(authUsers, eq(authUsers.id, mcpCalls.loginId))
      .where(filters)
      .orderBy(desc(mcpCalls.createdAt), desc(mcpCalls.id))
      .limit(size)
      .offset((page - 1) * size),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(mcpCalls)
      .leftJoin(authUsers, eq(authUsers.id, mcpCalls.loginId))
      .where(filters),
    db
      .selectDistinct({ email })
      .from(mcpCalls)
      .leftJoin(authUsers, eq(authUsers.id, mcpCalls.loginId))
      .orderBy(email),
    db.selectDistinct({ tool: mcpCalls.tool }).from(mcpCalls).orderBy(mcpCalls.tool),
  ]);

  return {
    source: 'mcp',
    rows: rows.map((r) => ({
      id: r.id,
      actorEmail: r.email ?? (r.via === 'stdio' ? 'stdio' : 'unknown'),
      loginId: r.loginId,
      via: r.via,
      tool: r.tool,
      ok: r.ok,
      itemIds: r.itemIds,
      workspaceId: r.workspaceId,
      sessionId: r.sessionId,
      durationMs: r.durationMs,
      createdAt: r.createdAt.toISOString(),
    })),
    total: countRows[0]?.count ?? 0,
    page,
    pageSize: size,
    actorOptions: actorRows.map((r) => r.email).filter((e): e is string => Boolean(e)),
    actionOptions: toolRows.map((r) => r.tool),
  };
}
