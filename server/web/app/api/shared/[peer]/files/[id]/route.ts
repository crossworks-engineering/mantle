import { safeDownloadHeaders } from '@mantle/client-types/lib/safe-download';
import { SHARED_FILE_PARTS, sharedFile } from '@mantle/tools/shared-read';
import { readerAssetCaller } from '@/lib/auth';
import { apiError } from '@/lib/api-error';
import { routePolicy } from '@/lib/auth/route-declaration';
import type { RouteParams } from '@/lib/route-params';

export const routeParams = { peer: 'uuid', id: 'uuid' } as const satisfies RouteParams;

/**
 * GET /api/shared/:peer/files/:id?raw=1|thumb=1|view=1&ws=<id>&name=<name>:
 * a shared file's bytes, streamed from the linked box and never kept here; with
 * `cover=1` or `preview=1` the id is a shared app's, and its picture comes;
 * with `task=<id>` the file is on that shared task
 * (docs/federation.md, "Shared workspaces"). The asset reader, as the Files
 * bytes route: an <img> or a download link carries `?at=`. The check is the
 * reader's (the scope holds the box); the box itself decides the file. The
 * headers are made here from the type alone, by the rule of our own files:
 * another box's bytes never run as a page of this one.
 */
export const policy = routePolicy({
  GET: { class: 'content', open: 'owner', limits: { rateLimit: ['memberBytes', 'memberThumbs'] } },
});

export async function GET(
  req: Request,
  ctx: { params: Promise<{ peer: string; id: string }> },
): Promise<Response> {
  const { user } = readerAssetCaller();
  const { peer, id } = await ctx.params;
  const q = new URL(req.url).searchParams;
  const part = SHARED_FILE_PARTS.find((p) => q.get(p) === '1');
  if (!part)
    return apiError(
      'bad_input',
      `Ask for one of ${SHARED_FILE_PARTS.map((p) => `${p}=1`).join(', ')}.`,
    );
  const res = await sharedFile(user.id, peer, id, part, {
    ws: q.get('ws') ?? undefined,
    task: q.get('task') ?? undefined,
    signal: req.signal,
    // A HEAD asks the box for no bytes either.
    method: req.method === 'HEAD' ? 'HEAD' : 'GET',
  });
  if (!res?.ok) {
    await res?.body?.cancel();
    return apiError('not_found');
  }
  const size = res.headers.get('content-length');
  return new Response(res.body, {
    status: 200,
    headers: {
      ...safeDownloadHeaders(
        res.headers.get('content-type'),
        q.get('name')?.slice(0, 255).toWellFormed(),
      ),
      ...(size && !res.headers.get('content-encoding') ? { 'content-length': size } : {}),
    },
  });
}
