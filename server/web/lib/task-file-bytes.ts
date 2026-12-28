/**
 * One file on a task as an answer (`?thumb=1`: an image's thumbnail), read in
 * the scope the caller's route entered: who reads the task opens its files,
 * and any other id is a 404. One place for the task's own route and the linked
 * box's (/api/federation/files/:id with `task`, docs/federation.md).
 */
import { readTaskFile } from '@mantle/content';
import { thumbnailFor } from '@mantle/files';
import { safeDownloadHeaders } from '@mantle/client-types/lib/safe-download';
import { NextResponse } from '@/server/http-compat';

export async function taskFileAnswer(
  req: Request,
  ownerId: string,
  taskId: string,
  fileId: string,
): Promise<Response> {
  const res = await readTaskFile(ownerId, taskId, fileId);
  if (!res) return NextResponse.json({ error: 'not found' }, { status: 404 });
  if (new URL(req.url).searchParams.get('thumb') === '1') {
    // A small JPEG of an image. No cache header: /api is no-store.
    const thumb = res.row.sha256
      ? await thumbnailFor({
          sha256: res.row.sha256,
          mimeType: res.row.mimeType,
          loadBytes: async () => res.bytes,
        })
      : null;
    if (!thumb) return NextResponse.json({ error: 'no thumbnail' }, { status: 404 });
    return new Response(new Uint8Array(thumb), {
      status: 200,
      headers: {
        'content-type': 'image/jpeg',
        'content-length': String(thumb.byteLength),
        'x-content-type-options': 'nosniff',
      },
    });
  }
  return new Response(new Uint8Array(res.bytes), {
    status: 200,
    headers: {
      ...safeDownloadHeaders(res.row.mimeType, res.row.filename),
      'content-length': String(res.bytes.byteLength),
    },
  });
}
