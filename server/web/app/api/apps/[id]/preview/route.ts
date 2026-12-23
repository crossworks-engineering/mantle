/**
 * /api/apps/[id]/preview: the picture of the app itself, which the preview of
 * a shared app shows (docs/federation.md, "Adopt an app").
 *
 *   GET     the WebP, for an <img> (`?at=` for a client on another origin),
 *           as the header picture beside it.
 *   POST    take it: the published app drawn once, as this login sees it,
 *           its data too. The screen says so before the click.
 *   DELETE  remove it.
 *
 * An agent does both with `app_update` (preview_picture).
 */
import { NextResponse } from '@/server/http-compat';
import { ownerCaller, readerAssetCaller } from '@/lib/auth';
import { getApp, setAppPicture } from '@mantle/content';
import { takeAppPreview } from '@mantle/tools';
import { apiError } from '@/lib/api-error';
import { appPictureAnswer } from '@/lib/app-picture';
import type { RouteParams } from '@/lib/route-params';
import { routePolicy } from '@/lib/auth/route-declaration';

export const routeParams = { id: 'uuid' } as const satisfies RouteParams;

export const policy = routePolicy({
  GET: { class: 'content', open: 'owner', limits: { rateLimit: ['appCover'] } },
  POST: {
    class: 'content',
    open: 'owner',
    item: { param: 'id', need: 'edit' },
    limits: { rateLimit: ['appCoverMake'] },
  },
  DELETE: { class: 'content', open: 'owner', item: { param: 'id', need: 'edit' } },
});

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, ctx: Ctx) {
  const reader = readerAssetCaller();
  const { id } = await ctx.params;
  return appPictureAnswer(req, reader.user.id, id, 'preview');
}

export async function POST(_req: Request, ctx: Ctx) {
  const user = ownerCaller();
  const { id } = await ctx.params;
  if (!(await getApp(user.id, id))) return apiError('not_found');
  const taken = await takeAppPreview(
    { ownerId: user.id, surface: { kind: 'web', loginId: user.actor.id } },
    id,
  );
  if (!taken.ok) return apiError('conflict', taken.error);
  return NextResponse.json({ app: await getApp(user.id, id) });
}

export async function DELETE(_req: Request, ctx: Ctx) {
  const user = ownerCaller();
  const { id } = await ctx.params;
  if (!(await setAppPicture(user.id, id, 'preview', null))) return apiError('not_found');
  return NextResponse.json({ app: await getApp(user.id, id) });
}
