/**
 * The preview picture of an app (brain task f06dfc45, phase 3): what the
 * preview of a shared app shows. One picture of the PUBLISHED build, drawn by
 * drawApp (app_render's) as the person who asks, so it shows the app with its data as
 * they see it. Made on their click only, and kept until they take another or
 * clear it.
 */
import { setAppPicture } from '@mantle/content';
import { assertItemRight } from '@mantle/db';
import { appCoverWebp } from './app-cover';
import { drawApp } from './app-render/tool';
import { notFound } from './errors';
import type { ToolHandlerContext } from './types';

const NOT_DRAWN = 'The app could not be drawn. Open it, check that it works, and try again.';

export async function takeAppPreview(
  ctx: ToolHandlerContext,
  id: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  // Before anything is drawn.
  await assertItemRight(id, 'edit', { changes: true });
  const drawn = await drawApp({ id, live: true, at_seconds: 2 }, ctx);
  if (!drawn.ok) return { ok: false, error: drawn.error };
  const picture = drawn.modelImages?.[0]?.base64;
  if (!picture) {
    const { render } = drawn.output as { render?: { rendered?: boolean; note?: string } };
    return { ok: false, error: (render?.rendered === false && render.note) || NOT_DRAWN };
  }
  const webp = await appCoverWebp(Buffer.from(picture, 'base64'), [{ width: 1280, quality: 75 }]);
  if (!webp) return { ok: false, error: NOT_DRAWN };
  return (await setAppPicture(ctx.ownerId, id, 'preview', webp))
    ? { ok: true }
    : notFound('app', id, 'app_list');
}
