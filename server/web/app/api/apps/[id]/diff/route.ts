/**
 * GET /api/apps/[id]/diff?from=v3&to=v5[&path=App.tsx]: two states of the
 * app's code compared, as unified diffs, for the Info panel's History. A
 * state is `draft`, `live` or a history entry by its seq; no `from` is live,
 * no `to` is the draft. The code_diff tool gives an agent the same answer.
 */
import { NextResponse } from '@/server/http-compat';
import { ownerCaller } from '@/lib/auth';
import { compareAppCode } from '@mantle/tools';
import type { RouteParams } from '@/lib/route-params';
import { routePolicy } from '@/lib/auth/route-declaration';

export const routeParams = { id: 'uuid' } as const satisfies RouteParams;

export const policy = routePolicy({
  GET: { class: 'content' },
});

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const { id } = await ctx.params;
  const query = new URL(req.url).searchParams;
  const done = await compareAppCode(user.id, id, {
    from: query.get('from'),
    to: query.get('to'),
    path: query.get('path'),
  });
  if (done.ok) return NextResponse.json(done.output);
  return 'code' in done && done.code === 'not_found'
    ? NextResponse.json({ error: 'app not found' }, { status: 404 })
    : NextResponse.json({ error: done.error }, { status: 400 });
}
