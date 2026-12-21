/**
 * GET /api/pages/[id]/history: the docs a page kept when a commit published
 * a new one, newest first (docs/pages.md, "History"), and whether the
 * caller may restore one (edit of the page). Whoever reads the page reads
 * its history; a page it does not read is the 404 of none. See
 * packages/content/src/pages/history.ts.
 */
import { NextResponse } from '@/server/http-compat';
import { ownerCaller } from '@/lib/auth';
import { listPageVersions } from '@mantle/content/pages';
import type { PageHistoryResponse } from '@mantle/client-types';
import type { RouteParams } from '@/lib/route-params';
import { routePolicy } from '@/lib/auth/route-declaration';

/** The [id] is a uuid: any other names nothing, the one 404 before the
 *  handler (lib/route-params.ts). */
export const routeParams = { id: 'uuid' } as const satisfies RouteParams;

export const policy = routePolicy({
  GET: { class: 'content', open: 'owner' },
});

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const { id } = await ctx.params;
  const res = await listPageVersions(user.id, id);
  if (!res) return NextResponse.json({ error: 'not found' }, { status: 404 });
  return NextResponse.json(res satisfies PageHistoryResponse);
}
