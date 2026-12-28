/**
 * Who is calling /api/mcp (MCP as a login, docs/mcp-as-a-login.md).
 *
 * Three bearers resolve to one `McpCaller` (@mantle/mcp-core):
 *
 *  1. An OAuth access token (`mtlmcp_at_`): the login that consented. An
 *     admin's grant is the owner's connector, unchanged. A member's grant
 *     dies with the login's session epoch (actorMayConnect).
 *  2. A peer token (`mtlpeer_`) whose peer is bound to a login: the peer
 *     acts as that login, as the login is now, in its workspaces, with the
 *     peer's own write switch. The login must still be usable. A
 *     status-only peer (access scope `status`, 0354) reaches the status
 *     tools and nothing else, as the brain's owner, read-only; any other
 *     scope is no caller.
 *  3. An inbound API key (`mtlk_`): `callerFromAccessKey` below.
 *
 * A static login token (`mtlmcpk_`, revoked by 0268, its table dropped by
 * 0272) is no credential at all.
 *
 * Every login gets the one MCP surface in its own scope (@mantle/mcp-core
 * login-surface.ts), and a login carries nothing: no client role, no role
 * kept on a key or a peer. A key's or a
 * peer's write switch and the risky-tool rule only narrow.
 *
 * Every rule is read from the rows on every request, never from the token.
 */
import { eq } from 'drizzle-orm';
import { log } from '@mantle/tracing';
import { authUsers, db, resolveSingleOwnerId } from '@mantle/db';
import { PEER_TOKEN_PREFIX, peerAccessScopeOf, verifyInboundToken } from '@mantle/content';
import { mcpToolPolicyOf, type McpCaller } from '@mantle/mcp-core';
import { RISK_CALL_SLUGS } from '@mantle/tools';
import { isLoginRole } from '@mantle/client-types/role-names';
import { bearerFrom } from './auth/request';
import { loadLoginRow } from './auth/login-row';
import { grantPasswordHold } from './auth/password-hold';
import { loginIsAdmin } from './auth/admin-seat';
import { adminLogin, memberLogin } from './auth/session';
import {
  auditKeyRefusal,
  countFailedKey,
  failedKeyBudget,
  isAccessKey,
  touchAccessKey,
  verifyAccessKey,
} from './access-keys';
import { auditFireAndForget, requestMetaFrom } from './audit';
import { BodyTooLargeError, OWNER_DOCUMENT_CEILING_BYTES, readBodyCapped } from './body-limit';
import { accessTokenRefusal, actorMayConnect, grantFromAccessToken } from './mcp-oauth';
import { clientIp, clientIpKey } from './rate-limit';

type LoginRow = {
  id: string;
  /** A user of the live Admin workspace now, the login enabled
   *  (loginIsAdmin, read with the row): adminLogin's answer. */
  adminMember: boolean;
  email: string | null;
  displayName: string | null;
  disabledAt: Date | null;
  sessionEpoch: number;
};

async function loadLogin(loginId: string): Promise<LoginRow | null> {
  const [row] = await db
    .select({
      id: authUsers.id,
      adminMember: loginIsAdmin(loginId),
      email: authUsers.email,
      displayName: authUsers.displayName,
      disabledAt: authUsers.disabledAt,
      sessionEpoch: authUsers.sessionEpoch,
    })
    .from(authUsers)
    .where(eq(authUsers.id, loginId))
    .limit(1);
  return row ? { ...row, adminMember: row.adminMember === true } : null;
}

/** A member's caller from its login row (memberLogin), or null. Its writes
 *  are whatever its scope may write (there is no per-login switch). */
function memberMcpCaller(
  row: LoginRow,
  anchorId: string,
  via: 'oauth' | 'key',
  oauthClientId?: string,
  /** The grant was narrowed to read-only (0268, MCP_READ_ONLY_SCOPE). */
  readOnly = false,
): McpCaller | null {
  if (!memberLogin(row)) return null;
  return {
    role: 'member',
    anchorId,
    loginId: row.id,
    displayName: row.displayName,
    via,
    write: !readOnly,
    ...(oauthClientId ? { oauthClientId } : {}),
  };
}

/** Resolve the caller from the request's bearer, or null (answer 401). A
 *  login the box password policy holds (password-hold.ts: a password to
 *  change, or one not yet checked under the rule) is no caller until the
 *  person signs in or changes it in the app. Every MCP credential is a
 *  grant a session made (grantPasswordHold): a linked login's is not held
 *  to a recheck its SSO session could not clear. */
export async function resolveMcpCaller(req: Request): Promise<McpCaller | null> {
  const caller = await findMcpCaller(req);
  if (caller && (await grantPasswordHold(caller.loginId)) !== null) {
    trackRefusal(auditMcpRefusal(req, 'password-hold', caller.loginId));
    return null;
  }
  // Fire and forget: the 401 never waits for its row.
  if (!caller) trackRefusal(noteRefusedBearer(req));
  return caller;
}

/** The linked box that calls with its peer token, as the login its MCP reads
 *  run as, or null (answer 401). Any other bearer is not looked at, and a
 *  status-only peer reads no content. */
export async function resolvePeerCaller(req: Request): Promise<McpCaller | null> {
  if (!bearerFrom(req)?.startsWith(PEER_TOKEN_PREFIX)) return null;
  const caller = await resolveMcpCaller(req);
  return caller?.statusOnly ? null : caller;
}

/** At most one `auth.mcp_refused` row a minute per address, and at most
 *  MCP_REFUSAL_AUDIT_PER_MINUTE rows a minute in all (many addresses). */
const MCP_REFUSAL_AUDIT_EVERY_MS = 60_000;
const MCP_REFUSAL_AUDIT_PER_MINUTE = 60;
const lastMcpRefusal = new Map<string, number>();
const refusalMinute = { start: 0, rows: 0 };
/** The refusal notes in flight (mcpRefusalsSettled, tests). */
const refusalNotes = new Set<Promise<void>>();

function trackRefusal(note: Promise<void>): void {
  refusalNotes.add(note);
  void note.finally(() => refusalNotes.delete(note));
}

/** Tests: resolves once every refusal note started has settled. */
export async function mcpRefusalsSettled(): Promise<void> {
  while (refusalNotes.size > 0) await Promise.allSettled([...refusalNotes]);
}

/** Whether a refusal from this address may still be written this minute. */
function refusalRowDue(ipKey: string, now: number): boolean {
  if (now - refusalMinute.start >= 60_000) {
    refusalMinute.start = now;
    refusalMinute.rows = 0;
  }
  if (refusalMinute.rows >= MCP_REFUSAL_AUDIT_PER_MINUTE) return false;
  return now - (lastMcpRefusal.get(ipKey) ?? 0) >= MCP_REFUSAL_AUDIT_EVERY_MS;
}

/**
 * A bearer the MCP route refused, on the trail (`auth.mcp_refused`): an
 * OAuth token revoked or unknown, a login that may no longer connect, a
 * peer token refused, a login held to a password change. Not an expired
 * OAuth token (the client's routine refresh), not a request with no bearer
 * (a client's first probe), not an API key (its own `key.refused`). At most
 * one row a minute per address, so a flood leaves a trace and not a flood.
 * Who, when known; never the token.
 */
async function noteRefusedBearer(req: Request): Promise<void> {
  const token: string | null = bearerFrom(req) ?? null;
  if (!token) return;
  // An API key leaves its own row (key.refused). (Asked of a copy: the
  // predicate would narrow `token` to never below.)
  if (isAccessKey(String(token))) return;
  // Before the token's lookup: past the caps no query runs.
  if (!refusalRowDue(clientIpKey(req), Date.now())) return;
  if (token.startsWith(PEER_TOKEN_PREFIX)) {
    await auditMcpRefusal(req, 'peer', null);
    return;
  }
  try {
    const why = await accessTokenRefusal(token);
    if (why.reason === 'expired') return;
    await auditMcpRefusal(req, why.reason, why.actorId);
  } catch (err) {
    log('mcp-auth').error('refusal not audited', err);
  }
}

function auditMcpRefusal(req: Request, reason: string, actorId: string | null): Promise<void> {
  const ipKey = clientIpKey(req);
  const now = Date.now();
  if (!refusalRowDue(ipKey, now)) return Promise.resolve();
  if (lastMcpRefusal.size >= 10_000) lastMcpRefusal.clear();
  lastMcpRefusal.set(ipKey, now);
  refusalMinute.rows += 1;
  return (async () => {
    let email = 'mcp';
    if (actorId) {
      const [row] = await db
        .select({ email: authUsers.email })
        .from(authUsers)
        .where(eq(authUsers.id, actorId))
        .limit(1);
      if (row?.email) email = row.email;
    }
    auditFireAndForget({
      actorId,
      actorEmail: email,
      action: 'auth.mcp_refused',
      method: req.method,
      path: new URL(req.url).pathname,
      ...requestMetaFrom(req),
      detail: { reason },
    });
  })().catch((err) => log('mcp-auth').error('refusal not audited', err));
}

async function findMcpCaller(req: Request): Promise<McpCaller | null> {
  const token = bearerFrom(req);
  if (!token) return null;

  if (token.startsWith(PEER_TOKEN_PREFIX)) return callerFromPeerToken(req, token);
  if (isAccessKey(token)) return callerFromAccessKey(req, token);

  const grant = await grantFromAccessToken(token);
  if (!grant) return null;
  if (!(await actorMayConnect(grant.actorId, grant.sessionEpoch))) return null;
  if (grant.sessionEpoch === null) {
    // An admin's grant: the owner's connector, as before 0227. Its OAuth
    // client too: a messenger message names the credential it came through,
    // and messenger_wait skips the caller's own (Messenger V1, plan 20.3).
    return {
      role: 'admin',
      anchorId: grant.ownerId,
      loginId: grant.actorId,
      via: 'oauth',
      write: !grant.readOnly,
      oauthClientId: grant.clientId,
    };
  }
  const row = await loadLogin(grant.actorId);
  return row ? memberMcpCaller(row, grant.ownerId, 'oauth', grant.clientId, grant.readOnly) : null;
}

/**
 * An inbound API key (`mtlk_`, migration 0232): it acts as its login (that
 * login's workspaces, workspaces plan 7.5) and only narrows it: the one MCP
 * surface in the login's scope, held to the key's write switch, its risky
 * tools and its areas (a member key as an admin key). An `api_only`
 * key (0268) is refused here and works on /api/v1 only.
 * A refused key is a 401 like any bad bearer; the failed try counts
 * against the caller's address, as on /api/v1.
 */
async function callerFromAccessKey(req: Request, token: string): Promise<McpCaller | null> {
  const ip = clientIp(req);
  const ipKey = clientIpKey(req);
  if (!failedKeyBudget(ipKey, token).ok) return null;
  const check = await verifyAccessKey(token);
  if (!check.ok) {
    countFailedKey(ipKey, token);
    if (check.keyId) {
      auditKeyRefusal({
        keyId: check.keyId,
        reason: check.reason,
        method: req.method,
        path: '/api/mcp',
        ...requestMetaFrom(req),
      });
    }
    return null;
  }
  const key = check.grant;
  // A key made for /api/v1 by a login that never had MCP (0268): it keeps
  // working there and never reaches MCP. Refused like a
  // bad bearer, but not counted as a failed try (the key is real).
  if (key.apiOnly) {
    auditKeyRefusal({
      keyId: key.id,
      reason: 'api_only',
      method: req.method,
      path: '/api/mcp',
      ...requestMetaFrom(req),
    });
    return null;
  }
  const anchorId = await resolveSingleOwnerId();
  if (!anchorId) return null;
  const keyWrite = key.access === 'read_write';
  let caller: McpCaller | null;
  // The key acts as its login as the login is now (no role is kept on the
  // key; verifyAccessKey read the row). An Admin login is a user of Admin
  // (adminLogin, read with the row); any other login takes the member path, which serves a member only.
  if (adminLogin(key.login)) {
    caller = {
      role: 'admin',
      anchorId,
      loginId: key.loginId,
      displayName: key.login.displayName,
      via: 'key',
      write: keyWrite,
      riskyAllowed: key.riskyTools,
    };
  } else {
    const row = await loadLogin(key.loginId);
    const login = row ? memberMcpCaller(row, anchorId, 'key') : null;
    caller = login
      ? { ...login, via: 'key', write: keyWrite, riskyAllowed: key.riskyTools ?? [] }
      : null;
  }
  if (!caller) return null;
  touchAccessKey(key.id, ip);
  const out: McpCaller = { ...caller, keyId: key.id, areas: key.areas };
  keyCallers.set(out, { email: key.login.email, createdBy: key.createdBy });
  return out;
}

/** The tool map's call tools (@mantle/tools risk-map.ts): a call through
 *  one names the tool it runs in its arguments. */
const CALL_TOOLS: ReadonlySet<string> = new Set(Object.values(RISK_CALL_SLUGS));

/** Who a key caller is, for its audit rows (the caller type stays lean). */
const keyCallers = new WeakMap<McpCaller, { email: string; createdBy: string | null }>();

/**
 * One `api.write` row per write tool call an API key makes on /api/mcp, as
 * /api/v1 writes leave one: the tool, the key and its maker. Read-only
 * tools leave none, and so does a call the key may not make (`allows`: the
 * tools this caller was given), which the MCP
 * server refuses as an unknown tool. Reads a clone of the whole JSON-RPC
 * body (a single message or a batch; the route's body limit bounds it), so
 * padding cannot hide the tool name. A body that is not JSON is the
 * transport's to refuse. Never blocks the call. On the tool map
 * (`toolMap`) a call through a call tool (tool_write, ...) is the call of
 * the tool it names, audited as that tool. The map may still refuse it
 * (the wrong call tool): such a call leaves a row too, as erring toward a
 * row is the safe side. A mapped tool called by its own name runs, and is
 * audited, as on the full list.
 */
export async function auditMcpKeyCall(
  req: Request,
  caller: McpCaller,
  allows: (slug: string) => boolean,
  opts: { toolMap?: boolean } = {},
): Promise<void> {
  const who = keyCallers.get(caller);
  if (!caller.keyId || !who || req.method !== 'POST') return;
  const meta = { ...requestMetaFrom(req), method: 'MCP', path: '/api/mcp' };
  // A capped read: a chunked body carries no length, so the
  // route's ceiling bounds what is buffered here. Over it, the call is
  // refused anyway (413 from the route), so there is nothing to audit.
  let body: unknown;
  try {
    // The route's own rule: a body may be an owner document (a file upload,
    // the one surface).
    body = JSON.parse(await readBodyCapped(req.clone(), OWNER_DOCUMENT_CEILING_BYTES));
  } catch (err) {
    if (err instanceof BodyTooLargeError) throw err;
    return;
  }
  const messages = Array.isArray(body) ? body : [body];
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue;
    const msg = m as {
      method?: unknown;
      params?: { name?: unknown; arguments?: { name?: unknown } };
    };
    const called = typeof msg.params?.name === 'string' ? msg.params.name : null;
    const viaMap = opts.toolMap && called !== null && CALL_TOOLS.has(called);
    const named = msg.params?.arguments?.name;
    const tool = viaMap ? (typeof named === 'string' ? named : null) : called;
    // A read (its policy's effect) leaves no write audit; a name
    // with no policy (a connector's tool) is audited as a write.
    if (msg.method !== 'tools/call' || !tool || mcpToolPolicyOf(tool)?.effect === 'read') continue;
    if (!allows(tool)) continue;
    auditFireAndForget({
      actorId: caller.loginId,
      actorEmail: who.email,
      action: 'api.write',
      ...meta,
      detail: { keyId: caller.keyId, keyCreatedBy: who.createdBy, tool: tool.slice(0, 100) },
    });
  }
}

async function callerFromPeerToken(req: Request, token: string): Promise<McpCaller | null> {
  const peer = await verifyInboundToken(token);
  if (!peer) return null;
  const scope = peerAccessScopeOf(peer.accessScope);
  if (scope === 'status') return statusPeerCaller(peer);
  // Fail closed: only a `full` peer acts as its login (an unknown scope, or
  // `none`, which verifyInboundToken refuses already, is no caller).
  if (scope !== 'full' || !peer.actsAsLoginId) return null;
  // The login row with its Admin pair (loadLoginRow: membership of Admin
  // read with the row), so what only an Admin login has asks adminLogin.
  const row = await loadLoginRow(peer.actsAsLoginId);
  if (!row || row.disabledAt || !row.email) return null;
  // A role this code does not know is no login (fail closed).
  if (!isLoginRole(row.role)) return null;
  const ws = new URL(req.url).searchParams.get('ws');
  // A linked brain acts as the login it is bound to, as that login is now
  // (no role is kept on the peer): it reads that login's workspaces, and
  // only narrows it, with its own write switch and the risky-tool rule (the
  // tools named on it, for a peer bound to an admin login; the admin gate
  // still decides each call). There is no per-login switch.
  return {
    role: row.role,
    anchorId: peer.ownerId,
    loginId: row.id,
    displayName: row.displayName,
    via: 'peer',
    peerId: peer.id,
    // One shared workspace (`?ws=`): the connection reads that one of the
    // login's workspaces, so two of them never mix (docs/federation.md).
    ...(ws !== null ? { ws } : {}),
    // Only a login that reads what is shared with it: an Admin login reads
    // every secret of this box.
    ...(peer.revealSecrets && !adminLogin(row) ? { secrets: true as const } : {}),
    // The owner's own peer: bound to the anchor login and made by it.
    peerByOwner: adminLogin(row) && row.id === peer.ownerId && peer.createdBy === peer.ownerId,
    write: peer.writeEnabled,
    // A login outside Admin may search passages: it reads the same text item
    // by item, and there the tool spends nothing (ownerKeysOff).
    riskyAllowed: adminLogin(row) ? (peer.allowedRiskyTools ?? []) : ['search_chunks'],
  };
}

/**
 * A status-only peer (docs/federation.md "Status links"): the surface lists
 * and calls the status tools only (McpCaller.statusOnly: the MCP surface
 * registers nothing else, and the gate's peer narrower refuses anything
 * else). The tools still run as a login, so it is the brain's owner (the
 * anchor the peer belongs to), as the owner is now: an Admin login, still
 * usable. Read-only, no risky tools, whatever the row says about Acts as, its
 * Write switch or its risky tools.
 */
async function statusPeerCaller(peer: { id: string; ownerId: string }): Promise<McpCaller | null> {
  const row = await loadLoginRow(peer.ownerId);
  if (!row || row.disabledAt || !row.email || !isLoginRole(row.role)) return null;
  if (!adminLogin(row)) return null;
  return {
    role: 'admin',
    anchorId: peer.ownerId,
    loginId: row.id,
    displayName: row.displayName,
    via: 'peer',
    peerId: peer.id,
    peerByOwner: false,
    write: false,
    riskyAllowed: [],
    statusOnly: true,
  };
}

// ── The OAuth consent and the token check ───────────────────────────────────

/** A member login by id (memberLogin: usable, not an Admin user), or null.
 *  The consent route asks it on its member path. */
export async function mcpTargetLogin(
  loginId: string,
): Promise<{ id: string; role: 'member'; sessionEpoch: number } | null> {
  const row = await loadLogin(loginId);
  if (!row || !memberLogin(row)) return null;
  return { id: row.id, role: 'member', sessionEpoch: row.sessionEpoch };
}
