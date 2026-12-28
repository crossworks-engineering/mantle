/**
 * One file on a task (files on tasks, plan page 74b70ac6).
 *
 *  - GET: the bytes (`?thumb=1`: an image's thumbnail). An `<img src>`, so
 *    it takes the `?at=` asset token (auth-constants isAssetPath). The one
 *    check is read of the task: who reads the task opens its files. The
 *    file must sit in the task's folder; any other id is a 404.
 *  - DELETE: take the file off the task (the file is deleted). The one
 *    check is edit of the task.
 */
import { NextResponse } from '@/server/http-compat';
import { ownerCaller, readerAssetCaller } from '@/lib/auth';
import { removeTaskFile } from '@mantle/content';
import { taskFileAnswer } from '@/lib/task-file-bytes';
import type { RouteParams } from '@/lib/route-params';
import { routePolicy } from '@/lib/auth/route-declaration';

export const routeParams = { id: 'uuid', fileId: 'uuid' } as const satisfies RouteParams;

export const policy = routePolicy({
  // No rate limit: at most 5 files of 10 MB on a task, as the task routes.
  GET: { class: 'content', open: 'owner' },
  DELETE: {
    class: 'content',
    open: 'owner',
    item: { param: 'id', need: 'edit' },
  },
});

type Ctx = { params: Promise<{ id: string; fileId: string }> };
const NOT_FOUND = () => NextResponse.json({ error: 'not found' }, { status: 404 });

export async function GET(req: Request, ctx: Ctx) {
  const { user } = readerAssetCaller();
  const { id, fileId } = await ctx.params;
  return taskFileAnswer(req, user.id, id, fileId);
}

export async function DELETE(_req: Request, ctx: Ctx) {
  const user = ownerCaller();
  const { id, fileId } = await ctx.params;
  const ok = await removeTaskFile(user.id, id, fileId);
  if (!ok) return NOT_FOUND();
  return NextResponse.json({ ok: true });
}
