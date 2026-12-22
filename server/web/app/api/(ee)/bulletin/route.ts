import { z } from 'zod';
import { ownerCaller } from '@/lib/auth';
import { editionOff } from '@/lib/edition-off';
import { readBody } from '@/lib/read-body';
import { routePolicy } from '@/lib/auth/route-declaration';

export const policy = routePolicy({
  GET: { class: 'content', open: 'owner' },
  PUT: {
    class: 'content',
    open: 'owner',
    item: { none: 'a workspace’s own setting: its definer asks for a Moderator (0420)' },
  },
});

/**
 * GET /api/bulletin: the workspaces with a Bulletin; `?workspace=<id>` one
 * board (docs/bulletin.md). The MCP tool is `bulletin_read`.
 */
export async function GET(req: Request) {
  const user = ownerCaller();
  const off = editionOff('atlas');
  if (off) return off;
  const workspace = new URL(req.url).searchParams.get('workspace');
  const { runBulletinTool } = await import('@/lib/ee/bulletin-route');
  return runBulletinTool('bulletin_read', workspace ? { workspace } : {}, user, 404);
}

/** PUT /api/bulletin: change one board, for a Moderator of its workspace.
 *  The MCP tool is `bulletin_set`, and its arguments are the body. */
export async function PUT(req: Request) {
  const user = ownerCaller();
  const off = editionOff('atlas');
  if (off) return off;
  const body = await readBody(req, z.record(z.string(), z.unknown()));
  const { runBulletinTool } = await import('@/lib/ee/bulletin-route');
  return runBulletinTool('bulletin_set', body, user);
}
