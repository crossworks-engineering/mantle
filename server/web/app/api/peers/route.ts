import { NextResponse } from '@/server/http-compat';
import { z } from 'zod';
import { ownerCaller } from '@/lib/auth';
import { createPeer, listPeers, setPeerAccess } from '@mantle/content';
import {
  ACTS_AS_NEW_BOX,
  PEER_OWNER_ONLY,
  PeerAccessBody,
  peerChangeNeedsOwner,
  resolvePeerActsAs,
} from '@/lib/peer-access';
import { makeBoxLogin } from '@/lib/peer-box-login';
import { readBody } from '@/lib/read-body';
import { routePolicy } from '@/lib/auth/route-declaration';
import { log } from '@mantle/tracing';

const logger = log('peers');

export const policy = routePolicy({
  GET: { class: 'area', area: 'connectors' },
  POST: {
    class: 'area',
    area: 'connectors',
    item: { none: 'manages the connectors area: the Admin step checks it' },
  },
});

export async function GET() {
  const user = ownerCaller();
  return NextResponse.json({ peers: await listPeers(user.id) });
}

const CreateBody = z
  .object({
    displayName: z.string().min(1).max(200),
    baseUrl: z.string().min(1).max(500),
    // Optional: without it the peer is created 'pending' (inbound token minted
    // + revealed so the pairing can start; outbound disabled until provided).
    outboundToken: z.string().max(8192).optional(),
    description: z.string().max(2000).optional(),
  })
  .extend(PeerAccessBody.shape);

export async function POST(req: Request) {
  const user = ownerCaller();
  const body = await readBody(req, CreateBody);
  const { actsAs, writeEnabled, allowedRiskyTools, ...input } = body;
  // A brain that acts as the owner, or one with risky owner tools, is the
  // owner's to link.
  if (!user.actor.isOwner && peerChangeNeedsOwner({ actsAs, allowedRiskyTools })) {
    return NextResponse.json({ error: PEER_OWNER_ONLY }, { status: 403 });
  }
  const newBox = actsAs === ACTS_AS_NEW_BOX;
  const bound = actsAs && !newBox ? await resolvePeerActsAs(user.id, actsAs) : null;
  if (bound && 'error' in bound) return NextResponse.json({ error: bound.error }, { status: 400 });
  // A base URL that is not http(s) (InputError) answers 400 by the one
  // table; a fault the opaque 500.
  // `inboundToken` is the plaintext to hand the peer — surfaced ONCE here.
  const created = await createPeer(user.id, { ...input, createdBy: user.actor.id });
  let peer = created.peer;
  if (newBox) {
    // The peer first, then its box login: a peer with no login is a valid
    // peer (share only) if the login cannot be made, and its token, shown
    // once, still goes back. The screen then shows it bound to nobody.
    try {
      const box = await makeBoxLogin(peer.displayName, user.actor, req);
      peer =
        (
          await setPeerAccess(user.id, peer.id, {
            actsAs: box,
            ...(writeEnabled !== undefined ? { writeEnabled } : {}),
          })
        )?.peer ?? peer;
    } catch (err) {
      logger.error('box login failed', err);
    }
  }
  if (bound) {
    peer =
      (
        await setPeerAccess(user.id, peer.id, {
          actsAs: bound,
          ...(writeEnabled !== undefined ? { writeEnabled } : {}),
          ...(allowedRiskyTools !== undefined ? { allowedRiskyTools } : {}),
        })
      )?.peer ?? peer;
  }
  return NextResponse.json({ peer, inboundToken: created.inboundToken }, { status: 201 });
}
