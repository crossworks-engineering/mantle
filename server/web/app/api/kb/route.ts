import { z } from 'zod';
import { ownerCaller } from '@/lib/auth';
import { runKbTool } from '@/lib/kb-route';
import { readBody } from '@/lib/read-body';
import { routePolicy } from '@/lib/auth/route-declaration';

export const policy = routePolicy({
  GET: { class: 'content', open: 'owner' },
  PUT: {
    class: 'content',
    open: 'owner',
    item: { none: 'a workspace’s own setting: its definer asks for a Moderator (0423)' },
  },
});

/**
 * GET /api/kb: the workspaces with a knowledge base; `?workspace=<id>` one
 * front page, with `&section=<id>` one section's items, with `&q=` a search
 * in it (docs/knowledge-base.md). The MCP tool is `kb_read`.
 */
export async function GET(req: Request) {
  const user = ownerCaller();
  const asked = Object.fromEntries(new URL(req.url).searchParams);
  return runKbTool('kb_read', asked, user, 404);
}

/** PUT /api/kb: change one layout, for a Moderator of its workspace. The MCP
 *  tool is `kb_set`, and its arguments are the body. */
export async function PUT(req: Request) {
  const user = ownerCaller();
  const body = await readBody(req, z.record(z.string(), z.unknown()));
  return runKbTool('kb_set', body, user);
}
