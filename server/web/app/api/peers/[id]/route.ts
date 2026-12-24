import { NextResponse } from '@/server/http-compat';
import { z } from 'zod';
import { ownerCaller } from '@/lib/auth';
import { deletePeer } from '@mantle/content';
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
  })
  .extend(PeerAccessBody.shape);

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const { id } = await ctx.params;
  const input = await readBody(req, PatchBody);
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
