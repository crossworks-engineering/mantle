import { withTurnScope } from '@mantle/db';
import { mcpLoginScope } from '@mantle/mcp-core';
import { startTrace } from '@mantle/tracing';
import { apiError } from '@/lib/api-error';
import { routePolicy } from '@/lib/auth/route-declaration';
import { fileBytesAnswer } from '@/lib/file-bytes';
import { resolvePeerCaller } from '@/lib/mcp-auth';
import { isRemoteMcpEnabled } from '@/lib/mcp-oauth';
import { rateLimit } from '@/lib/rate-limit';
import { rateLimitedResponse } from '@/lib/route-limits';
import type { RouteParams } from '@/lib/route-params';

export const routeParams = { id: 'uuid' } as const satisfies RouteParams;

export const policy = routePolicy({
  GET: {
    class: 'area',
    area: 'connectors',
    public: true,
    limits: { rateLimit: ['federationFiles'] },
  },
});

/** Per linked box, whatever address it calls from, as on /api/mcp; the
 *  per-address limit before it is the row's. */
const PEER_RATE = { max: 600, windowMs: 60_000 };

/**
 * GET /api/federation/files/:id?raw=1|thumb=1|view=1&ws=<id>: a file's bytes
 * for a linked box (docs/federation.md, "Shared workspaces"). The one thing
 * its MCP reads do not carry. The caller is the one those reads have (the
 * peer token as its box login, remote MCP on), and the file is read in that
 * login's scope, narrowed to `ws`: a file of no workspace shared with the
 * box is the 404 of none. Reads only, each a `federation_request` trace, a
 * refused workspace's too.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isRemoteMcpEnabled())) return apiError('not_found');
  const caller = await resolvePeerCaller(req);
  if (!caller) return apiError('unauthorized');
  const perPeer = rateLimit(`federation-files:${caller.peerId}`, PEER_RATE);
  if (!perPeer.ok) return rateLimitedResponse(perPeer.retryAfterSec, 'machine');
  const { id } = await ctx.params;
  const scope = await mcpLoginScope(caller.loginId, caller.ws);
  const query = new URL(req.url).searchParams;
  const part = ['raw', 'thumb', 'view'].find((p) => query.get(p) === '1');
  const answer = await startTrace(
    {
      kind: 'federation_request',
      ownerId: caller.anchorId,
      subjectId: caller.peerId,
      subjectKind: 'mantle_peer',
      data: { surface: 'federation', op: 'file', peer: caller.displayName, node_id: id, part },
    },
    async () =>
      scope.ws.length === 0
        ? apiError('not_found')
        : withTurnScope(scope, () => fileBytesAnswer(req, caller.anchorId, id)),
  );
  return answer ?? apiError('bad_input', 'Ask for raw=1, thumb=1 or view=1.');
}
