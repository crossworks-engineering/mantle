import { z } from 'zod';
import { UUID_RE } from '@mantle/std';
import { SHARED_UNREACHABLE, scopeHoldsPeer, sharedSecretReveal } from '@mantle/tools/shared-read';
import { NextResponse } from '@/server/http-compat';
import { ownerLoginCaller } from '@/lib/auth';
import { apiError } from '@/lib/api-error';
import { logAudit, requestMeta } from '@/lib/audit';
import { routePolicy } from '@/lib/auth/route-declaration';
import type { RouteParams } from '@/lib/route-params';

export const routeParams = { peer: 'uuid', id: 'uuid' } as const satisfies RouteParams;

export const policy = routePolicy({
  POST: {
    class: 'content',
    item: { none: "a linked box's own item: that box decides who reads it" },
    open: 'owner',
    // Its own row (secret.reveal), not the generic api.write.
    audit: 'own',
  },
});

/** What the box answers (its POST /api/federation/secrets/:id/reveal). */
const Revealed = z.object({
  payload: z.object({
    note: z.string(),
    fields: z.array(z.object({ label: z.string(), value: z.string() })).max(1000),
  }),
});

/**
 * POST /api/shared/:peer/secrets/:id/reveal?ws=<id>: the value of a secret in
 * a workspace another box shares, for the person who pressed Reveal
 * (docs/federation.md, "Secrets of a shared workspace"). Live from its box,
 * which decides and logs it; logged here too, before it is asked. The value is
 * never stored, cached or logged, and as at POST /api/secrets/:id/reveal no
 * tool, app or API key reaches it.
 */
export async function POST(req: Request, ctx: { params: Promise<{ peer: string; id: string }> }) {
  const login = ownerLoginCaller();
  const { peer, id } = await ctx.params;
  const ws = new URL(req.url).searchParams.get('ws') ?? undefined;
  if (ws && !UUID_RE.test(ws)) return apiError('bad_input', 'ws: a workspace id.');
  if (!(await scopeHoldsPeer(peer))) return apiError('not_found');
  await logAudit({
    actorId: login.actor.id,
    actorEmail: login.actor.email,
    action: 'secret.reveal',
    method: 'POST',
    path: `/api/shared/${peer}/secrets/${id}/reveal`,
    ...(await requestMeta()),
    detail: { secretId: id, peerId: peer },
  });
  const by = login.displayName?.trim() || login.actor.email;
  const res = await sharedSecretReveal(login.brainId, peer, id, { ws, by: by.slice(0, 200) });
  if (res?.status === 403) {
    return apiError(
      'forbidden',
      'An Admin user of that box must first let this box reveal secrets.',
    );
  }
  if (res?.status === 404) return apiError('not_found');
  const answer = res?.ok ? Revealed.safeParse(await res.json().catch(() => null)) : null;
  if (!answer?.success) return apiError('upstream', SHARED_UNREACHABLE);
  // no-store, as every /api answer that names nothing else.
  return NextResponse.json(answer.data);
}
