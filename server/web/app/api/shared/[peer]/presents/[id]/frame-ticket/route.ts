import { UUID_RE } from '@mantle/std';
import { scopeHoldsPeer } from '@mantle/tools/shared-read';
import { NextResponse } from '@/server/http-compat';
import { buildCanvasFrameTicket, canvasFrameNonce, ownerLoginCaller } from '@/lib/auth';
import { adminFacts } from '@/lib/auth/login';
import { apiError } from '@/lib/api-error';
import { routePolicy } from '@/lib/auth/route-declaration';
import type { RouteParams } from '@/lib/route-params';
import { readSharedCanvas, sharedCanvasKey } from '@/lib/shared-canvas';

export const routeParams = { peer: 'uuid', id: 'uuid' } as const satisfies RouteParams;

/**
 * POST /api/shared/:peer/presents/:id/frame-ticket?ws=<id>: the ticket the
 * frame of a linked box's canvas opens with, as POST
 * /api/presents/:id/frame-ticket for a canvas of this box. `assets` are the
 * files the canvas declares: each is fetched through GET
 * /api/shared/:peer/files/:id, where its own box decides.
 */
export const policy = routePolicy({
  POST: {
    class: 'content',
    effect: {
      read: "a shared canvas's frame ticket: it reads the canvas and mints a ticket, it stores nothing",
    },
    open: 'owner',
    limits: { rateLimit: ['memberCanvasFrameTicket'] },
  },
});

export async function POST(req: Request, ctx: { params: Promise<{ peer: string; id: string }> }) {
  const login = ownerLoginCaller();
  const { peer, id } = await ctx.params;
  const ws = new URL(req.url).searchParams.get('ws') ?? undefined;
  if (ws && !UUID_RE.test(ws)) return apiError('bad_input', 'ws: a workspace id.');
  if (!(await scopeHoldsPeer(peer))) return apiError('not_found');
  const canvas = await readSharedCanvas(login.brainId, { peer, ws, id });
  if ('error' in canvas) return apiError('upstream', canvas.error);
  const { admin } = await adminFacts(login);
  const ticket = buildCanvasFrameTicket({
    ownerId: login.brainId,
    presentId: sharedCanvasKey({ peer, ws, id }),
    ...(admin ? { actorId: login.actor.id } : { loginId: login.loginId }),
  });
  return NextResponse.json({
    ticket,
    nonce: canvasFrameNonce(ticket),
    rev: canvas.rev,
    assets: canvas.meta.assets ?? [],
  });
}
