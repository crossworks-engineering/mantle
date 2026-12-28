import { NextResponse } from '@/server/http-compat';
import { z } from 'zod';
import { ownerCaller } from '@/lib/auth';
import { deletePeer } from '@mantle/content';
import { acceptSharedMap } from '@mantle/tools/shared-recall';
import { PeerAccessBody } from '@/lib/peer-access';
import { changePeer } from '@/lib/peer-change';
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
    // Accept a Recall map this box shares for the agents here, or take that
    // back (docs/recall.md, "Maps another box shares"). A person's act: no
    // tool sends it (person-only-acts.ts `shared_map_accept`).
    recallMap: z
      .object({ id: z.string().uuid(), ws: z.string().uuid(), accept: z.boolean() })
      .optional(),
    // Let this box reveal the secrets of a workspace shared with it
    // (docs/federation.md). A person's act too (`peer_reveal_secrets`).
    revealSecrets: z.boolean().optional(),
  })
  .extend(PeerAccessBody.shape);

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const { id } = await ctx.params;
  const { recallMap, ...input } = await readBody(req, PatchBody);
  if (recallMap) {
    const res = await acceptSharedMap(user.id, id, recallMap, user.actor.id);
    if (!res.ok) return apiError('bad_input', res.error);
    if (Object.keys(input).length === 0) return NextResponse.json({ ok: true });
  }
  const res = await changePeer(user, id, input, req);
  if (!res.ok) return apiError(res.code, res.error);
  const { inboundToken } = res;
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
