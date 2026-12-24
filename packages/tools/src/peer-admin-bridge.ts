/**
 * Peer admin bridge. `peer_link` and `peer_update` (Settings > Linked memory
 * cores over MCP) may make a box login and bind a peer to a login, and the
 * code that does that lives in server/web (lib/peer-admin.ts, which the
 * routes call too), not in this package. Same shape as
 * login-admin-bridge.ts: the web process installs the provider at boot; a
 * process that never installs one gets a clear refusal instead of a crash.
 */
import type { PeerRow } from '@mantle/content';

/** Who a link's token acts as here: a new box login of its own, a member
 *  login's id, or nobody (null). Never the owner: a person links that. */
export type PeerActsAs = 'new-box' | string | null;

/** What a tool changes on a link. Only the fields given change. */
export type PeerAdminChange = {
  actsAs?: PeerActsAs;
  writeEnabled?: boolean;
  enabled?: boolean;
  /** The hash a link code carries: the other box's new token. */
  inboundTokenHash?: string;
};

export type PeerAdminAnswer = { ok: true; peer: PeerRow } | { ok: false; error: string };

export type PeerAdminProvider = {
  /** Make a peer, or none when a step fails. With a code's hash in `change`
   *  the other box may call this one; without one this box makes its own
   *  token for calling, and `code` is that token's link code. */
  link(
    ownerId: string,
    input: { displayName: string; baseUrl: string; change: PeerAdminChange },
    actingLoginId: string,
  ): Promise<{ ok: true; peer: PeerRow; code: string | null } | { ok: false; error: string }>;
  /** PATCH /api/peers/:id, as an Admin user who is not the owner. */
  update(
    ownerId: string,
    peerId: string,
    change: PeerAdminChange,
    actingLoginId: string,
  ): Promise<PeerAdminAnswer>;
};

let provider: PeerAdminProvider | null = null;

export function registerPeerAdminProvider(p: PeerAdminProvider | null): void {
  provider = p;
}

export function getPeerAdminProvider(): PeerAdminProvider | null {
  return provider;
}

/** The refusal a process without the provider gives. */
export const PEER_ADMIN_UNAVAILABLE =
  "Not here: linked memory cores are changed by this box's web process. Call this tool over the box's MCP endpoint (/api/mcp), or use Settings > Linked memory cores.";
