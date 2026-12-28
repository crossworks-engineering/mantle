import { NextResponse } from '@/server/http-compat';
import { ownerCaller } from '@/lib/auth';
import { routePolicy } from '@/lib/auth/route-declaration';
import { apiError } from '@/lib/api-error';
import {
  SHARED_SCREEN_CAP,
  isSharedScreenTool,
  scopeHoldsPeer,
  sharedRead,
} from '@mantle/tools/shared-read';

/**
 * GET /api/shared/:peer/:tool?args=<json>&ws=<id>: one read on a linked box, for a
 * user of a workspace that holds it (docs/federation.md, "Shared
 * workspaces"). The box answers as the login it bound us to, from the one
 * workspace `ws` names (none: every one shared with us); the result is
 * its content, live, and nothing is kept here. The checks are the reader's
 * (@mantle/tools/shared-read): the scope holds the peer, the tool is a read.
 */
export const policy = routePolicy({
  GET: { class: 'content', open: 'owner' },
});

export async function GET(req: Request, ctx: { params: Promise<{ peer: string; tool: string }> }) {
  const user = ownerCaller();
  const { peer, tool } = await ctx.params;
  if (!isSharedScreenTool(tool)) return apiError('bad_input', `${tool}: not a shared read.`);
  if (!(await scopeHoldsPeer(peer))) return apiError('not_found');
  const q = new URL(req.url).searchParams;
  const raw = q.get('args');
  let args: unknown = {};
  if (raw) {
    try {
      args = JSON.parse(raw);
    } catch {
      return apiError('bad_input', 'args: a JSON object.');
    }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return apiError('bad_input', 'args: a JSON object.');
  }
  const res = await sharedRead(user.id, peer, tool, args as Record<string, unknown>, {
    ws: q.get('ws') ?? undefined,
    cap: SHARED_SCREEN_CAP,
  });
  if (!res.ok) return apiError('upstream', res.error);
  return NextResponse.json({ result: res.output });
}
