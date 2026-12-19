import { NextResponse } from '@/server/http-compat';
import { z } from 'zod';
import { ownerCaller } from '@/lib/auth';
import { deletePeer, setOutboundToken, setPeerAccess, setPeerEnabled } from '@mantle/content';
import {
  ACTS_AS_NEW_BOX,
  PEER_OWNER_ONLY,
  PeerAccessBody,
  peerBoundToOwner,
  peerChangeNeedsOwner,
  peerDisplayName,
  resolvePeerActsAs,
} from '@/lib/peer-access';
import { makeBoxLogin } from '@/lib/peer-box-login';
import { readBody } from '@/lib/read-body';
import { routePolicy } from '@/lib/auth/route-declaration';
import { apiError } from '@/lib/api-error';

export const policy = routePolicy({
  PATCH: {
    class: 'area',
    area: 'connectors',
    item: { none: 'manages the connectors area: the Admin step checks it' },
  },
  DELETE: {
    class: 'area',
    area: 'connectors',
    item: { none: 'manages the connectors area: the Admin step checks it' },
  },
});

const PatchBody = z
  .object({
    enabled: z.boolean().optional(),
    // Trimmed before the length check: a blank token is refused here, before
    // the access write commits, not inside setOutboundToken.
    outboundToken: z.string().trim().min(1).max(8192).optional(),
  })
  .extend(PeerAccessBody.shape);

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const { id } = await ctx.params;
  const input = await readBody(req, PatchBody);
  const { actsAs, writeEnabled, allowedRiskyTools } = input;
  // Turning a peer back on is in the change: one that acts as the owner (a
  // status peer too) is the owner's to arm.
  const change = { actsAs, writeEnabled, allowedRiskyTools, enable: input.enabled === true };
  // Checked before anything changes: a brain that acts as the owner is the
  // owner's to bind, arm and keep armed.
  if (!user.actor.isOwner && peerChangeNeedsOwner(change, await peerBoundToOwner(user.id, id))) {
    return apiError('forbidden', PEER_OWNER_ONLY);
  }
  // The check above read the peer before the write: the owner may bind it
  // in between. A change the owner alone makes on a peer bound to it lands
  // only while it is still not bound, in the write itself.
  const guard = !user.actor.isOwner && peerChangeNeedsOwner(change, true);
  let touched = false;
  let inboundToken: string | null = null;
  // The guarded write goes first: a refusal, or a bad
  // login to bind, then answers before anything else in the body is written.
  if (actsAs !== undefined || writeEnabled !== undefined || allowedRiskyTools !== undefined) {
    let bound: Awaited<ReturnType<typeof resolvePeerActsAs>> | undefined;
    if (actsAs === ACTS_AS_NEW_BOX) {
      // A box login of its own (lib/peer-box-login.ts), named after the peer.
      const name = await peerDisplayName(user.id, id);
      if (name === null) return apiError('not_found');
      bound = await makeBoxLogin(name, user.actor, req);
    } else {
      bound = actsAs === undefined ? undefined : await resolvePeerActsAs(user.id, actsAs);
    }
    if (bound && 'error' in bound) {
      return apiError('bad_input', bound.error);
    }
    const res = await setPeerAccess(user.id, id, {
      ...(bound !== undefined ? { actsAs: bound } : {}),
      ...(writeEnabled !== undefined ? { writeEnabled } : {}),
      ...(allowedRiskyTools !== undefined ? { allowedRiskyTools } : {}),
      // The owner binding a peer to itself becomes its maker; one moving
      // into that binding, or one someone else made, is re-keyed in the same
      // write.
      ...(actsAs === 'owner' && user.actor.isOwner ? { adoptBy: user.actor.id } : {}),
      ...(guard ? { unlessBoundTo: user.id } : {}),
    });
    if (!res) {
      if (guard && (await peerBoundToOwner(user.id, id))) {
        return apiError('forbidden', PEER_OWNER_ONLY);
      }
      return apiError('not_found');
    }
    inboundToken = res.inboundToken;
    touched = true;
  }
  if (input.enabled !== undefined) {
    // Checked again in the write when a caller that is not the owner turns
    // it on: the owner may bind it in between.
    const enableGuard = !user.actor.isOwner && input.enabled;
    const ok = await setPeerEnabled(
      user.id,
      id,
      input.enabled,
      enableGuard ? { unlessBoundTo: user.id } : {},
    );
    if (!ok) {
      if (enableGuard && (await peerBoundToOwner(user.id, id))) {
        return apiError('forbidden', PEER_OWNER_ONLY);
      }
      return apiError('not_found');
    }
    touched = true;
  }
  if (input.outboundToken !== undefined) {
    const ok = await setOutboundToken(user.id, id, input.outboundToken);
    if (!ok) return apiError('not_found');
    touched = true;
  }
  if (!touched) return apiError('bad_input', 'nothing to update');
  // A new inbound token is shown here once: the peer must be re-issued it.
  return NextResponse.json(inboundToken ? { ok: true, inboundToken } : { ok: true });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const { id } = await ctx.params;
  const ok = await deletePeer(user.id, id);
  if (!ok) return apiError('not_found');
  return NextResponse.json({ ok: true });
}
