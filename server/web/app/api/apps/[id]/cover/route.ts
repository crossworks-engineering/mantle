/**
 * /api/apps/[id]/cover: the header picture of the app's Gallery card.
 *
 *   GET     the WebP, for an <img>: a client on another origin loads it with
 *           the short-lived `?at=` asset token, as a canvas's poster. Read in
 *           the caller's scope: an app it does not read, or one with no
 *           picture, is the one 404.
 *   POST    Generate header: the box's image worker draws one from the app's
 *           name and description (generate_image through the one dispatcher,
 *           so its spend is recorded and the full picture is kept in Files),
 *           and a small copy becomes the header. An Admin's own click, as it
 *           spends on the box's key.
 *   DELETE  back to the icon.
 *
 * An agent does both with `app_update` (cover_image_id).
 */
import { NextResponse } from '@/server/http-compat';
import { ownerCaller, readerAssetCaller } from '@/lib/auth';
import { getApp, getAppCover, setAppCover } from '@mantle/content';
import {
  APP_COVER_UNREADABLE,
  appCoverPrompt,
  dispatchTool,
  ownerWebCaller,
  resolveTool,
  setAppCoverFromImage,
} from '@mantle/tools';
import { assertItemRight } from '@mantle/db';
import { CACHE_CONTROL } from '@/lib/cache-control';
import type { RouteParams } from '@/lib/route-params';
import { routePolicy } from '@/lib/auth/route-declaration';

export const routeParams = { id: 'uuid' } as const satisfies RouteParams;

export const policy = routePolicy({
  GET: { class: 'content', open: 'owner', limits: { rateLimit: ['appCover'] } },
  POST: {
    class: 'content',
    item: { param: 'id', need: 'edit' },
    limits: { rateLimit: ['appCoverMake'] },
  },
  DELETE: { class: 'content', open: 'owner', item: { param: 'id', need: 'edit' } },
});

type Ctx = { params: Promise<{ id: string }> };
const gone = () => NextResponse.json({ error: 'app not found' }, { status: 404 });

export async function GET(req: Request, ctx: Ctx) {
  const reader = readerAssetCaller();
  const { id } = await ctx.params;
  const cover = await getAppCover(reader.user.id, id);
  if (!cover) return new NextResponse('Not found', { status: 404 });
  const etag = `"${id}.${cover.at}"`;
  const headers = {
    'content-type': 'image/webp',
    'x-content-type-options': 'nosniff',
    etag,
    'Cache-Control': CACHE_CONTROL.privateRevalidate,
  };
  if (req.headers.get('if-none-match') === etag)
    return new Response(null, { status: 304, headers });
  return new Response(new Uint8Array(cover.webp), { status: 200, headers });
}

export async function POST(_req: Request, ctx: Ctx) {
  const user = ownerCaller();
  const { id } = await ctx.params;
  const app = await getApp(user.id, id);
  if (!app) return gone();
  // Before anything is spent.
  await assertItemRight(id, 'edit', { changes: true });
  const tool = await resolveTool(user.id, 'generate_image');
  if (!tool) {
    return NextResponse.json(
      { error: 'Image generation is switched off on this box.' },
      { status: 409 },
    );
  }
  const made = await dispatchTool(
    tool,
    { prompt: appCoverPrompt(app), aspect_ratio: '16:9' },
    {
      ownerId: user.id,
      surface: { kind: 'web', loginId: user.actor.id },
      caller: ownerWebCaller(),
    },
  );
  if (!made.ok) return NextResponse.json({ error: made.error }, { status: 409 });
  const image = made.artifacts?.find((a) => a.kind === 'image')?.base64;
  const done = image
    ? await setAppCoverFromImage(user.id, id, Buffer.from(image, 'base64'))
    : 'unreadable';
  if (done === 'no-app') return gone();
  if (done === 'unreadable') {
    return NextResponse.json({ error: APP_COVER_UNREADABLE }, { status: 502 });
  }
  return NextResponse.json({ app: await getApp(user.id, id) });
}

export async function DELETE(_req: Request, ctx: Ctx) {
  const user = ownerCaller();
  const { id } = await ctx.params;
  if (!(await setAppCover(user.id, id, null))) return gone();
  return NextResponse.json({ app: await getApp(user.id, id) });
}
