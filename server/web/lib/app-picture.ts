/**
 * One of an app's two pictures as an answer (its card's header, or the
 * preview: @mantle/content getAppPicture). Read in the scope the caller's
 * route entered: an app it does not read, or one with no such picture, is
 * the one 404. For /api/apps/:id/cover and /preview, and for a linked box's
 * read of a shared app (/api/federation/files/:id).
 */
import { getAppPicture, type AppPicture } from '@mantle/content';
import { apiError } from '@/lib/api-error';
import { CACHE_CONTROL } from '@/lib/cache-control';

export async function appPictureAnswer(
  req: Request,
  ownerId: string,
  appId: string,
  which: AppPicture,
): Promise<Response> {
  const picture = await getAppPicture(ownerId, appId, which);
  if (!picture) return apiError('not_found');
  const etag = `"${appId}.${which}.${picture.at}"`;
  const headers = {
    'content-type': 'image/webp',
    'x-content-type-options': 'nosniff',
    etag,
    'Cache-Control': CACHE_CONTROL.privateRevalidate,
  };
  if (req.headers.get('if-none-match') === etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(new Uint8Array(picture.webp), {
    status: 200,
    headers: { ...headers, 'content-length': String(picture.webp.length) },
  });
}
