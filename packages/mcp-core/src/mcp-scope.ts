/**
 * How an owner MCP call enters its login's scope (the caller's
 * `enterScope`, run by the one gate, @mantle/db gate.ts). Every login's MCP (OAuth, an API key, a peer bound to it, and
 * stdio, which runs as the anchor login) reads what that login's
 * workspaces hold, like every other user, never the whole system pool:
 *
 *  - each call enters the login's scope (loginScopeFor: the union of its
 *    live workspaces, Moderator where it is one) as a turn scope that
 *    writes as an Admin user's mutating request does (the system pool,
 *    with the scope set on its transactions for the database's move,
 *    create and delete checks);
 *  - a login in no workspace has no scope: refused (NO_SCOPE_ERROR).
 *
 * The scope is read per call (an HTTP request reads it once: loginScopeFor
 * keeps it for the request), so a login taken out of its last workspace is
 * refused at its next call. There is no system-pool path here.
 *
 * Also what an Admin step reads of the scope, for a caller read per call
 * (stdio): mcpAdminView, the reads adminToolGate made.
 */
import {
  AccessError,
  loginScopeFor,
  withTurnScope,
  type AdminView,
  type PolicyScope,
  type ScopeArea,
  type WorkspaceScope,
} from '@mantle/db';
import { NO_SCOPE_ERROR } from '@mantle/std';
import { scopeAdminView } from '@mantle/tools';

/** The refusal when the login holds no workspace at all: the gate's own
 *  no-scope refusal (@mantle/std NO_SCOPE_ERROR, one constant, in the
 *  words this surface has always said). Such a login lists no tools at
 *  all and the connection's instructions
 *  say why (login-surface.ts MCP_NO_WORKSPACE_INSTRUCTIONS). A login that
 *  loses its last workspace mid-session does not read these words on its
 *  next call: each HTTP request lists afresh, so the tool is not registered
 *  and the SDK answers "Tool X not found". */
export const NO_WORKSPACE_ERROR = NO_SCOPE_ERROR;

/**
 * Whose scope a call reads in: the fields of the caller (login-surface.ts
 * McpCaller) that decide it.
 */
type ScopeCaller = { loginId: string; via: string; ws?: string; secrets?: true };

/**
 * The scope of a login's MCP calls: the login's own, or with `ws` (a linked
 * box's connection to one shared workspace, McpCaller.ws) that one workspace
 * of it. It only narrows: a workspace the login is not in leaves no
 * workspace, and a linked box that may not reveal secrets reads nothing under
 * Secrets, by any tool (docs/federation.md, "Secrets of a shared workspace").
 */
export async function mcpLoginScope(caller: ScopeCaller): Promise<WorkspaceScope> {
  const own = await loginScopeFor(caller.loginId);
  const scope: WorkspaceScope =
    caller.via === 'peer' && !caller.secrets ? { ...own, noSecrets: true } : own;
  if (caller.ws === undefined) return scope;
  const only = caller.ws.toLowerCase();
  return {
    ...scope,
    ws: scope.ws.filter((id) => id === only),
    modWs: scope.modWs.filter((id) => id === only),
  };
}

/**
 * The scope entry of a caller's MCP calls (see the module comment), as a gate
 * caller's `enterScope`.
 */
export function mcpScopeEntry(
  caller: ScopeCaller,
): <T>(writes: boolean, fn: () => Promise<T>) => Promise<T> {
  return async <T>(_writes: boolean, fn: () => Promise<T>): Promise<T> => {
    const scope = await mcpLoginScope(caller);
    if (scope.ws.length === 0) throw new AccessError('no-scope');
    return withTurnScope(scope, fn, { writes: true });
  };
}

/**
 * What a call's Admin step reads of `loginId`'s scope now (`need`: the
 * policy's Admin step), as adminToolGate read it in the call's scope:
 * whether it holds Admin and, for an area, the area. Null: no Admin step to
 * read. A login in no workspace holds nothing (its scope entry refuses the
 * call first).
 */
export async function mcpAdminView(loginId: string, need: PolicyScope): Promise<AdminView | null> {
  if (need === 'any') return null;
  const scope = await loginScopeFor(loginId);
  const area = typeof need === 'object' ? need.area : null;
  if (scope.ws.length === 0) return { holdsAdmin: false, areas: new Set() };
  return withTurnScope(scope, () => scopeAdminView(area ? [area as ScopeArea] : []));
}
