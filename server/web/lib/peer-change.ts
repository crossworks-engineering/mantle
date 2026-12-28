/**
 * What an Admin user changes on a linked memory core, with its owner rule:
 * the one function behind PATCH /api/peers/:id and the tools `peer_link`
 * and `peer_update` (lib/peer-admin.ts).
 */
import { setOutboundToken, setPeerAccess, setPeerEnabled } from '@mantle/content';
import {
  ACTS_AS_NEW_BOX,
  PEER_OWNER_ONLY,
  peerBoundToOwner,
  peerChangeNeedsOwner,
  peerDisplayName,
  resolvePeerActsAs,
} from '@/lib/peer-access';
import { makeBoxLogin } from '@/lib/peer-box-login';

/** Who changes the peer: the brain (`id`, the anchor) and the login. */
export type PeerChanger = {
  id: string;
  actor: { id: string; email: string; isOwner: boolean };
};

export type PeerChange = {
  actsAs?: string | null;
  writeEnabled?: boolean;
  allowedRiskyTools?: string[];
  /** Whether it may reveal the secrets shared with it. The route's alone: no
   *  tool sends it (person-only-acts.ts `peer_reveal_secrets`). */
  revealSecrets?: boolean;
  enabled?: boolean;
  /** Their token, for calling them. */
  outboundToken?: string;
  /** Their new token for calling us, by its hash (a link code). */
  inboundTokenHash?: string;
};

export type PeerChangeResult =
  | { ok: true; inboundToken: string | null }
  | { ok: false; code: 'forbidden' | 'not_found' | 'bad_input'; error?: string };

const NOT_FOUND = { ok: false, code: 'not_found' } as const;
const OWNER_ONLY = { ok: false, code: 'forbidden', error: PEER_OWNER_ONLY } as const;
const refuse = (error: string) => ({ ok: false, code: 'bad_input', error }) as const;

/** Change peer `id`. `req` is the route's; null over MCP. */
export async function changePeer(
  user: PeerChanger,
  id: string,
  input: PeerChange,
  req: Request | null,
): Promise<PeerChangeResult> {
  const { actsAs, writeEnabled, allowedRiskyTools, revealSecrets, inboundTokenHash } = input;
  // Turning a peer back on is in the change, and so is a new token: one that
  // acts as the owner (a status peer too) is the owner's to arm.
  const change = {
    actsAs,
    writeEnabled,
    allowedRiskyTools,
    revealSecrets,
    enable: input.enabled === true,
    rotate: inboundTokenHash !== undefined,
  };
  // Checked before anything changes: a brain that acts as the owner is the
  // owner's to bind, arm and keep armed.
  if (!user.actor.isOwner && peerChangeNeedsOwner(change, await peerBoundToOwner(user.id, id))) {
    return OWNER_ONLY;
  }
  // The check above read the peer before the write: the owner may bind it
  // in between. A change the owner alone makes on a peer bound to it lands
  // only while it is still not bound, in the write itself.
  const guarded = !user.actor.isOwner && peerChangeNeedsOwner(change, true);
  const guard = guarded ? { unlessBoundTo: user.id } : {};
  /** A guarded write that wrote nothing: bound in between, or gone. */
  const missed = async () =>
    guarded && (await peerBoundToOwner(user.id, id)) ? OWNER_ONLY : NOT_FOUND;
  let touched = false;
  let inboundToken: string | null = null;
  // The guarded write goes first: a refusal, or a bad
  // login to bind, then answers before anything else in the body is written.
  // A link code goes in the same write: one another peer holds is refused,
  // and must not leave the old token with new rights.
  if (
    actsAs !== undefined ||
    writeEnabled !== undefined ||
    allowedRiskyTools !== undefined ||
    revealSecrets !== undefined ||
    inboundTokenHash !== undefined
  ) {
    let bound: Awaited<ReturnType<typeof resolvePeerActsAs>> | undefined;
    if (actsAs === ACTS_AS_NEW_BOX) {
      // A box login of its own (lib/peer-box-login.ts), named after the peer.
      const name = await peerDisplayName(user.id, id);
      if (name === null) return NOT_FOUND;
      bound = await makeBoxLogin(name, user.actor, req);
    } else {
      bound = actsAs === undefined ? undefined : await resolvePeerActsAs(user.id, actsAs);
    }
    if (bound && 'error' in bound) return refuse(bound.error);
    const res = await setPeerAccess(user.id, id, {
      ...(bound !== undefined ? { actsAs: bound } : {}),
      ...(writeEnabled !== undefined ? { writeEnabled } : {}),
      ...(allowedRiskyTools !== undefined ? { allowedRiskyTools } : {}),
      ...(revealSecrets !== undefined ? { revealSecrets } : {}),
      ...(inboundTokenHash !== undefined ? { inboundTokenHash } : {}),
      // The owner binding a peer to itself becomes its maker; one moving
      // into that binding, or one someone else made, is re-keyed in the same
      // write.
      ...(actsAs === 'owner' && user.actor.isOwner ? { adoptBy: user.actor.id } : {}),
      ...guard,
    });
    if (!res) return missed();
    inboundToken = res.inboundToken;
    touched = true;
  }
  if (input.enabled !== undefined) {
    // Checked again in the write when a caller that is not the owner turns
    // it on: the owner may bind it in between.
    if (!(await setPeerEnabled(user.id, id, input.enabled, input.enabled ? guard : {}))) {
      return input.enabled ? missed() : NOT_FOUND;
    }
    touched = true;
  }
  if (input.outboundToken !== undefined) {
    if (!(await setOutboundToken(user.id, id, input.outboundToken))) return NOT_FOUND;
    touched = true;
  }
  return touched ? { ok: true, inboundToken } : refuse('nothing to update');
}
