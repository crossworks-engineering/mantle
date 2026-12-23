import { z } from 'zod';
import type { AdoptAppResponse, SharedAppPreview } from '@mantle/client-types';
import { adoptSharedApp, previewSharedApp } from '@mantle/tools';
import { scopeHoldsPeer } from '@mantle/tools/shared-read';
import { NextResponse } from '@/server/http-compat';
import { ownerCaller, ownerLoginCaller } from '@/lib/auth';
import { adminFacts } from '@/lib/auth/login';
import { apiError } from '@/lib/api-error';
import { routePolicy } from '@/lib/auth/route-declaration';
import { readBody } from '@/lib/read-body';
import type { RouteParams } from '@/lib/route-params';

export const routeParams = { peer: 'uuid', id: 'uuid' } as const satisfies RouteParams;

/**
 * An app of a workspace another box shares (docs/federation.md, "Adopt an
 * app"), for a user of a workspace that holds the box.
 *
 *   GET   ?from=<shared workspace>: what the app is and what it needs here.
 *         Read live; nothing is kept.
 *   POST  { from?, title? }: a copy of its published code becomes an app
 *         here: no data, no tools, team rules. It lands where `?ws=` names,
 *         as every new app does.
 */
export const policy = routePolicy({
  GET: { class: 'content', open: 'owner' },
  POST: {
    class: 'content',
    open: 'owner',
    creates: true,
    item: { none: 'it makes a new app from one on a linked box; it names no item here' },
  },
});

type Ctx = { params: Promise<{ peer: string; id: string }> };

export async function GET(req: Request, ctx: Ctx) {
  const user = ownerCaller();
  const { peer, id } = await ctx.params;
  if (!(await scopeHoldsPeer(peer))) return apiError('not_found');
  const from = new URL(req.url).searchParams.get('from') ?? undefined;
  const res = await previewSharedApp(user.id, peer, id, from);
  if (!res.ok) return apiError('upstream', res.error);
  return NextResponse.json(res.preview satisfies SharedAppPreview);
}

const Body = z.object({
  from: z.string().uuid().optional(),
  title: z.string().trim().min(1).max(200).optional(),
});

export async function POST(req: Request, ctx: Ctx) {
  const login = ownerLoginCaller();
  const { peer, id } = await ctx.params;
  const body = await readBody(req, Body);
  if (!(await scopeHoldsPeer(peer))) return apiError('not_found');
  // A member's app names its author, as POST /api/apps.
  const admin = (await adminFacts(login)).admin;
  const res = await adoptSharedApp(
    login.brainId,
    { peerId: peer, appId: id, ...(body.from ? { ws: body.from } : {}) },
    {
      ...(body.title ? { title: body.title } : {}),
      ...(admin ? {} : { authorLoginId: login.actor.id }),
      actor: 'owner',
    },
  );
  if (!res.ok) return apiError('upstream', res.error);
  return NextResponse.json(res.app satisfies AdoptAppResponse, { status: 201 });
}
