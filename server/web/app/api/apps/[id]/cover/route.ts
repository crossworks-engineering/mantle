/**
 * /api/apps/[id]/cover: the app's header picture, of its Gallery card and of
 * its page on a linked box.
 *
 *   GET     the WebP, for an <img>: a client on another origin loads it with
 *           the short-lived `?at=` asset token, as a canvas's poster
 *           (lib/app-picture.ts).
 *   POST    Generate header: the box's image worker draws one from the app's
 *           name and description (generate_image through the one dispatcher,
 *           so its spend is recorded and the full picture is kept in Files),
 *           and a small copy becomes the header. An Admin's own click, as it
 *           spends on the box's key.
 *   PUT     the image in the body (a logo, a picture): a small copy of it.
 *           With `?from=app`, no body: a screenshot of the published app as
 *           this login sees it, its data too. The screen says so before the
 *           click.
 *   DELETE  back to the icon.
 *
 * An agent does it with `app_update` (cover_image_id, cover_screenshot).
 */
import { NextResponse } from '@/server/http-compat';
import { ownerCaller, readerAssetCaller } from '@/lib/auth';
import { getApp, setAppPicture } from '@mantle/content';
import {
  APP_COVER_SOURCE_MAX_BYTES,
  APP_COVER_UNREADABLE,
  appCoverPrompt,
  dispatchTool,
  ownerWebCaller,
  resolveTool,
  setAppCoverFromImage,
  setAppCoverFromScreenshot,
} from '@mantle/tools';
import { assertItemRight } from '@mantle/db';
import { apiError } from '@/lib/api-error';
import { readBytesCapped } from '@/lib/body-limit';
import { appPictureAnswer } from '@/lib/app-picture';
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
  PUT: {
    class: 'content',
    open: 'owner',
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
  return appPictureAnswer(req, reader.user.id, id, 'cover');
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

export async function PUT(req: Request, ctx: Ctx) {
  const user = ownerCaller();
  const { id } = await ctx.params;
  // Before a picture is read or drawn.
  await assertItemRight(id, 'edit', { changes: true });
  if (new URL(req.url).searchParams.get('from') === 'app') {
    const taken = await setAppCoverFromScreenshot(
      { ownerId: user.id, surface: { kind: 'web', loginId: user.actor.id } },
      id,
    );
    if (!taken.ok) return apiError('conflict', taken.error);
  } else {
    const done = await setAppCoverFromImage(
      user.id,
      id,
      await readBytesCapped(req, APP_COVER_SOURCE_MAX_BYTES),
    );
    if (done === 'no-app') return gone();
    if (done === 'unreadable') return apiError('bad_input', APP_COVER_UNREADABLE);
  }
  return NextResponse.json({ app: await getApp(user.id, id) });
}

export async function DELETE(_req: Request, ctx: Ctx) {
  const user = ownerCaller();
  const { id } = await ctx.params;
  if (!(await setAppPicture(user.id, id, null))) return gone();
  return NextResponse.json({ app: await getApp(user.id, id) });
}
