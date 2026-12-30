import { AppSqlError } from '@mantle/content/app-broker';
import { startAppTrial } from '@mantle/content/app-trial';
import { UUID_RE } from '@mantle/std';
import { buildSharedApp } from '@mantle/tools';
import { scopeHoldsPeer } from '@mantle/tools/shared-read';
import { NextResponse } from '@/server/http-compat';
import { buildAppFrameTicket, ownerLoginCaller } from '@/lib/auth';
import { adminFacts } from '@/lib/auth/login';
import { apiError } from '@/lib/api-error';
import { routePolicy } from '@/lib/auth/route-declaration';
import type { RouteParams } from '@/lib/route-params';
import { sharedAppKey } from '@/lib/shared-app-trial';

export const routeParams = { peer: 'uuid', id: 'uuid' } as const satisfies RouteParams;

/**
 * POST /api/shared/:peer/apps/:id/frame-ticket?from=<ws>: start a trial run of
 * a linked box's app (docs/federation.md, "Preview it first"), and answer the
 * ticket its frame opens with. `data`: it shows the data on its own box, read
 * only ('source'), or starts with none ('empty'). Each call starts it anew. It
 * keeps nothing: no app, no data, no tools.
 */
export const policy = routePolicy({
  POST: {
    class: 'content',
    effect: {
      read: "a shared app's trial run: it is built and held in memory with an empty file of its own, and it stores nothing of this brain",
    },
    open: 'owner',
    limits: { rateLimit: ['memberFrameTicket'] },
  },
});

export async function POST(req: Request, ctx: { params: Promise<{ peer: string; id: string }> }) {
  const login = ownerLoginCaller();
  const { peer, id } = await ctx.params;
  const ws = new URL(req.url).searchParams.get('from') ?? undefined;
  if (ws && !UUID_RE.test(ws)) return apiError('bad_input', 'from: a workspace id.');
  if (!(await scopeHoldsPeer(peer))) return apiError('not_found');
  const made = await buildSharedApp(login.brainId, { peerId: peer, appId: id, ws });
  if (!made.ok) return apiError('upstream', made.error);
  const appKey = sharedAppKey(peer, id);
  try {
    await startAppTrial(login.loginId, appKey, made.build);
  } catch (err) {
    if (!(err instanceof AppSqlError)) throw err;
    return apiError('upstream', "This app's database does not start here, so it cannot be shown.");
  }
  const { admin } = await adminFacts(login);
  return NextResponse.json({
    data: made.build.sourceWs === null ? 'empty' : 'source',
    ticket: buildAppFrameTicket({
      ownerId: login.brainId,
      appId: appKey,
      ...(admin ? { actorId: login.loginId } : { loginId: login.loginId }),
    }),
  });
}
