/**
 * GET /api/pages/[id]/history/[sid]: one kept doc of a page and its plain
 * text (docs/pages.md, "History"). Read where the page is read; 404 for a
 * version of a page the caller does not read, or none.
 */
import { NextResponse } from '@/server/http-compat';
import { ownerCaller } from '@/lib/auth';
import { getPageVersion } from '@mantle/content/pages';
import type { PageVersionResponse } from '@mantle/client-types';
import type { RouteParams } from '@/lib/route-params';
import { routePolicy } from '@/lib/auth/route-declaration';

/** The ids are uuids: any other names nothing, the one 404 before the
 *  handler (lib/route-params.ts). */
export const routeParams = { id: 'uuid', sid: 'uuid' } as const satisfies RouteParams;

export const policy = routePolicy({
  GET: { class: 'content', open: 'owner' },
});

export async function GET(_req: Request, ctx: { params: Promise<{ id: string; sid: string }> }) {
  const user = ownerCaller();
  const { id, sid } = await ctx.params;
  const res = await getPageVersion(user.id, id, sid);
  if (!res) return NextResponse.json({ error: 'not found' }, { status: 404 });
  return NextResponse.json(res satisfies PageVersionResponse);
}
