/**
 * GET /api/presents/[id]/frame: a canvas's sandbox frame document
 * (docs/proposals/canvas-files.md 5.2). Auth is the `?t=` canvas frame
 * ticket from POST .../frame-ticket; the gate admits this path on a valid
 * frame ticket and the caller is that ticket, verified as a CANVAS ticket
 * (an app's is refused). What it may open is checked here:
 *
 *  - the ticket names this canvas;
 *  - an Admin user's ticket: the login is still an active Admin user, and
 *    the canvas is still one it reads (read in its own scope);
 *  - a member's ticket: the login is still an active member, and the canvas
 *    is still one it reads (read again in its own scope).
 *
 * The latest save is served (latest is latest). No bridge: the document can
 * post `ready` and `error` to its parent and nothing else.
 */
import { NextResponse } from '@/server/http-compat';
import { withViewer } from '@mantle/db';
import { canvasFrameNonce, frameTicketCaller } from '@/lib/auth';
import { getPresentFrame } from '@/lib/presents';
import { renderCanvasFrame } from '@/lib/canvas-frame';
import { canvasTicketLogin } from '@/lib/canvas-ticket-login';
import { routePolicy } from '@/lib/auth/route-declaration';

export const policy = routePolicy({
  GET: { class: 'content', caller: 'frame', limits: { rateLimit: ['canvasFrame'] } },
});

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const ticket = frameTicketCaller();
  const { id } = await ctx.params;
  if (!ticket?.canvas || ticket.appId !== id.toLowerCase()) {
    return new NextResponse('frame ticket required', { status: 401 });
  }
  const who = await canvasTicketLogin(ticket);
  if ('refused' in who) return new NextResponse(who.refused, { status: 401 });
  // Read in the login's own scope, as the mint read it: a login that lost the
  // canvas's workspace loses it here too.
  const canvas = await withViewer({ login: who.login }, () => getPresentFrame(ticket.ownerId, id));
  if (!canvas) return new NextResponse('not found', { status: 404 });
  const raw = new URL(req.url).searchParams.get('t') ?? '';
  return renderCanvasFrame(req, ticket.ownerId, canvas, canvasFrameNonce(raw));
}
