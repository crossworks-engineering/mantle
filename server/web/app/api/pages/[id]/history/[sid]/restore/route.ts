/**
 * POST /api/pages/[id]/history/[sid]/restore: put a kept doc into the
 * page's DRAFT (docs/pages.md, "History"). The author reviews it and
 * commits; that commit keeps the doc it replaces. Body:
 * { replaceDraft? }. 409 with `reason: 'draft'` when the page holds a draft
 * and `replaceDraft` is not set (nothing changes). Edit of the page; 404
 * when not there.
 */
import { NextResponse } from '@/server/http-compat';
import { z } from 'zod';
import { ownerCaller } from '@/lib/auth';
import { restorePageVersion } from '@mantle/content/pages';
import type { PageRestoreResponse } from '@mantle/client-types';
import { readBody } from '@/lib/read-body';
import type { RouteParams } from '@/lib/route-params';
import { routePolicy } from '@/lib/auth/route-declaration';

/** The ids are uuids: any other names nothing, the one 404 before the
 *  handler (lib/route-params.ts). */
export const routeParams = { id: 'uuid', sid: 'uuid' } as const satisfies RouteParams;

export const policy = routePolicy({
  POST: {
    class: 'content',
    open: 'owner',
    item: { param: 'id', need: 'edit' },
  },
});

const Body = z.object({ replaceDraft: z.boolean().optional() });

export async function POST(req: Request, ctx: { params: Promise<{ id: string; sid: string }> }) {
  const user = ownerCaller();
  const { id, sid } = await ctx.params;
  const body = await readBody(req, Body);
  const res = await restorePageVersion(user.id, id, sid, {
    replaceDraft: body.replaceDraft === true,
  });
  if (!res.ok) {
    if ('draftExists' in res) {
      return NextResponse.json(
        {
          error: 'the page has a draft: commit or discard it, or restore with replaceDraft',
          reason: 'draft',
          current_rev: res.rev,
        },
        { status: 409 },
      );
    }
    return NextResponse.json({ error: 'not found' }, { status: 404 });
  }
  return NextResponse.json({
    restored: res.restored,
    draftRev: res.draftRev,
  } satisfies PageRestoreResponse);
}
