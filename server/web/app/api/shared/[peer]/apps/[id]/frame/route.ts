import { APP_TRIAL_VIEWER, appTrial } from '@mantle/content/app-trial';
import { NextResponse } from '@/server/http-compat';
import { frameTicketCaller } from '@/lib/auth';
import { renderAppFrame } from '@/lib/app-frame';
import { routePolicy } from '@/lib/auth/route-declaration';
import { canvasTicketLogin } from '@/lib/canvas-ticket-login';
import type { RouteParams } from '@/lib/route-params';
import { sharedAppKey } from '@/lib/shared-app-trial';

export const routeParams = { peer: 'uuid', id: 'uuid' } as const satisfies RouteParams;

/**
 * GET /api/shared/:peer/apps/:id/frame?t=<ticket>: the sandbox frame document
 * of a trial run, as GET /api/apps/:id/frame is for an app of this box: the
 * same sandbox, the same policy headers. The build is the one the ticket's
 * login started. host.me() names nobody real.
 */
export const policy = routePolicy({
  GET: { class: 'content', caller: 'frame', limits: { rateLimit: ['canvasFrame'] } },
});

export async function GET(req: Request, ctx: { params: Promise<{ peer: string; id: string }> }) {
  const ticket = frameTicketCaller();
  const { peer, id } = await ctx.params;
  if (!ticket || ticket.appId !== sharedAppKey(peer, id)) {
    return new NextResponse('frame ticket required', { status: 401 });
  }
  const who = await canvasTicketLogin(ticket);
  if ('refused' in who) return new NextResponse(who.refused, { status: 401 });
  const trial = appTrial(who.login, ticket.appId);
  if (!trial) return new NextResponse('not found', { status: 404 });
  return renderAppFrame(req, trial, { resolvedViewer: APP_TRIAL_VIEWER });
}
