/**
 * POST /api/apps/[id]/source-update ({ discardDraft? }): the newest published
 * code of the app this one was adopted from, into its DRAFT and built
 * (docs/federation.md, "Adopt an app"). A backup is on the app's history
 * first; a person compares and publishes. 409 with reason 'draft' when the
 * app has unpublished work and the body does not say to replace it.
 */
import { NextResponse } from '@/server/http-compat';
import { z } from 'zod';
import { getApp } from '@mantle/content';
import { updateAdoptedApp } from '@mantle/tools';
import type { AdoptAppResponse } from '@mantle/client-types';
import { ownerCaller } from '@/lib/auth';
import { apiError } from '@/lib/api-error';
import { readBody } from '@/lib/read-body';
import type { RouteParams } from '@/lib/route-params';
import { routePolicy } from '@/lib/auth/route-declaration';

export const routeParams = { id: 'uuid' } as const satisfies RouteParams;

export const policy = routePolicy({
  POST: { class: 'content', open: 'owner', item: { param: 'id', need: 'manage' } },
});

const Body = z.object({ discardDraft: z.boolean().optional() });

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const { id } = await ctx.params;
  if (!(await getApp(user.id, id))) return apiError('not_found');
  const { discardDraft } = await readBody(req, Body);
  const res = await updateAdoptedApp(user.id, id, {
    discardDraft,
    actor: 'owner',
    actorLoginId: user.actor.id,
  });
  if (!res.ok) {
    return res.reason
      ? NextResponse.json({ error: res.error, reason: res.reason }, { status: 409 })
      : apiError('conflict', res.error);
  }
  return NextResponse.json(res.app satisfies AdoptAppResponse);
}
