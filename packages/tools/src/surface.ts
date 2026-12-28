/**
 * Who is on the other end of a tool call.
 *
 * The owner check is an ALLOWLIST: only the owner's own surfaces pass, so a
 * new kind (client) or a caller that forgot its surface is never treated as
 * the owner. A missing surface is not the owner: every owner path names
 * itself (web, telegram, or `{ kind: 'owner', via }`).
 */
import type { ToolHandlerContext } from './types';

export type ToolSurface = NonNullable<ToolHandlerContext['surface']>;

/** Whether the caller is on an owner-side surface: a web or Telegram chat,
 *  or an owner path that says so. Team, client and a missing surface are
 *  not. A Telegram chat is its paired user's, in the
 *  workspace of the bot's assistant: what an owner-only or Admin-area tool
 *  may do there is the turn scope's to decide (admin-gate.ts), as for a web
 *  chat. */
export function isOwnerSurface(surface: ToolHandlerContext['surface']): boolean {
  const kind = surface?.kind;
  return kind === 'web' || kind === 'telegram' || kind === 'owner';
}

/** The login an owner surface names (its web chat's signed-in login, an MCP
 *  connection's or an API key's, a Telegram chat's paired login), or null
 *  when the path names none. Never read from
 *  model arguments. */
export function ownerSurfaceLoginId(surface: ToolHandlerContext['surface']): string | null {
  if (surface?.kind !== 'web' && surface?.kind !== 'owner' && surface?.kind !== 'telegram') {
    return null;
  }
  return typeof surface.loginId === 'string' && surface.loginId !== '' ? surface.loginId : null;
}

/** The login a workspace turn answers on the team surface (a login's web
 *  chat with a workspace assistant, its run, a delegated child of either),
 *  or null: a team surface naming no login (a workspace assistant's
 *  heartbeat) and every other surface. Set by the runtime, never from
 *  model arguments. */
export function loginTurnSurfaceId(surface: ToolHandlerContext['surface']): string | null {
  return surface?.kind === 'team' && typeof surface.loginId === 'string' && surface.loginId !== ''
    ? surface.loginId
    : null;
}

/** The daily token budget a workspace turn's user had left when the turn
 *  started (the team surface's `tokensLeft`, stamped by the runtime from
 *  the member turn ledger), or null: no budget, or another surface. */
export function teamSurfaceTokensLeft(surface: ToolHandlerContext['surface']): number | null {
  return surface?.kind === 'team' && typeof surface.tokensLeft === 'number'
    ? surface.tokensLeft
    : null;
}

/** The login a call acts for: the one an owner surface names, else a
 *  workspace turn's (loginTurnSurfaceId), else null. Where a tool records
 *  its author or deleter, it is this login, never the brain owner in its
 *  place. */
export function actingLoginId(surface: ToolHandlerContext['surface']): string | null {
  return ownerSurfaceLoginId(surface) ?? loginTurnSurfaceId(surface);
}

/** What the gate reads of a call's surface (gateCallerFor's facts): whether
 *  it is the owner's (the owner-only narrower), and the login a workspace
 *  turn's team surface names, which a `loginTurns` tool admits too when the
 *  call's turn scope answers that same login (gateCallerFor). One reading
 *  for dispatch, the turn listing and the queue-time check, so listing
 *  equals calling. */
export function surfaceGateFacts(surface: ToolHandlerContext['surface']): {
  ownerSurface: boolean;
  loginTurnId: string | null;
} {
  return {
    ownerSurface: isOwnerSurface(surface),
    loginTurnId: loginTurnSurfaceId(surface),
  };
}

/** The refusal an owner-only tool returns to anyone else. */
export const OWNER_ONLY_ERROR =
  'owner-side tool: not available here (it runs only for the memory core owner).';

/** An API key or a peer acting as the owner (access matrix T9). */
export function keyOrPeerVia(
  ctx: Pick<ToolHandlerContext, 'surface'>,
): 'api' | 'federation' | null {
  const s = ctx.surface;
  return s?.kind === 'owner' && (s.via === 'api' || s.via === 'federation') ? s.via : null;
}

/** Whether this call may list secrets: a linked box's, when an Admin user lets
 *  that box reveal them (docs/federation.md, "Secrets of a shared
 *  workspace"). No other tool call lists them, and none reads a value. */
export function listsSecrets(surface: ToolHandlerContext['surface']): boolean {
  return surface?.kind === 'owner' && surface.mcp?.via === 'peer' && surface.mcp.secrets === true;
}

/** Whether this call is a direct MCP, key or peer call of a login outside
 *  an Admin scope, or an approved call asked on one (the approval's surface
 *  keeps it): it spends nothing
 *  on the brain owner's provider keys, so a tool skips its paid step. A
 *  workspace assistant's turn carries no MCP channel and keeps its own
 *  rules. */
export function ownerKeysOff(ctx: Pick<ToolHandlerContext, 'surface'>): boolean {
  const s = ctx.surface;
  return s?.kind === 'owner' && (s.mcp?.ownerKeysOff === true || s.ownerKeysOff === true);
}
