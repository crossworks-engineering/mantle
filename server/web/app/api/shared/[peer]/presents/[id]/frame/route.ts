import { withViewer } from '@mantle/db';
import { NextResponse } from '@/server/http-compat';
import { canvasFrameNonce, frameTicketCaller } from '@/lib/auth';
import { routePolicy } from '@/lib/auth/route-declaration';
import { renderCanvasFrame } from '@/lib/canvas-frame';
import { canvasTicketLogin } from '@/lib/canvas-ticket-login';
import type { RouteParams } from '@/lib/route-params';
import { sharedCanvasFrame, sharedCanvasOf } from '@/lib/shared-canvas';

export const routeParams = { peer: 'uuid', id: 'uuid' } as const satisfies RouteParams;

/**
 * GET /api/shared/:peer/presents/:id/frame?t=<ticket>: the sandbox frame
 * document of a linked box's canvas, as GET /api/presents/:id/frame is for a
 * canvas of this box: the same ticket rules, the same policy headers. The
 * canvas is read again in the ticket's login's scope, which must still hold
 * the box.
 */
export const policy = routePolicy({
  GET: { class: 'content', caller: 'frame', limits: { rateLimit: ['canvasFrame'] } },
});

export async function GET(req: Request, ctx: { params: Promise<{ peer: string; id: string }> }) {
  const ticket = frameTicketCaller();
  const { peer, id } = await ctx.params;
  const ref = ticket?.canvas ? sharedCanvasOf(ticket.appId, peer, id) : null;
  if (!ticket || !ref) return new NextResponse('frame ticket required', { status: 401 });
  const who = await canvasTicketLogin(ticket);
  if ('refused' in who) return new NextResponse(who.refused, { status: 401 });
  const canvas = await withViewer({ login: who.login }, () =>
    sharedCanvasFrame(ticket.ownerId, ref),
  );
  if (!canvas) return new NextResponse('not found', { status: 404 });
  const raw = new URL(req.url).searchParams.get('t') ?? '';
  return renderCanvasFrame(req, ticket.ownerId, canvas, canvasFrameNonce(raw));
}
