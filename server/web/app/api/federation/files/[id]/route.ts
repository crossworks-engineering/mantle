import { withTurnScope } from '@mantle/db';
import { mcpLoginScope } from '@mantle/mcp-core';
import { startTrace } from '@mantle/tracing';
import { apiError } from '@/lib/api-error';
import { routePolicy } from '@/lib/auth/route-declaration';
import { fileBytesAnswer } from '@/lib/file-bytes';
import { resolveMcpCaller } from '@/lib/mcp-auth';
import { isRemoteMcpEnabled } from '@/lib/mcp-oauth';
import type { RouteParams } from '@/lib/route-params';

export const routeParams = { id: 'uuid' } as const satisfies RouteParams;

export const policy = routePolicy({
  GET: { class: 'area', area: 'connectors', public: true },
});

/**
 * GET /api/federation/files/:id?raw=1|thumb=1|view=1&ws=<id>: a file's bytes
 * for a linked box (docs/federation.md, "Shared workspaces"). The one thing
 * its MCP reads do not carry. The caller is the one those reads have
 * (resolveMcpCaller: the peer token as its box login, remote MCP on), and
 * the file is read in that login's scope, narrowed to `ws`: a file of no
 * workspace shared with the box is the 404 of none. Reads only. A file's
 * own bytes are a `federation_request` trace; its small pictures are not.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isRemoteMcpEnabled())) return apiError('not_found');
  const caller = await resolveMcpCaller(req);
  if (caller?.via !== 'peer' || caller.statusOnly) return apiError('unauthorized');
  const { id } = await ctx.params;
  const scope = await mcpLoginScope(caller.loginId, caller.ws);
  if (scope.ws.length === 0) return apiError('not_found');
  const read = () => withTurnScope(scope, () => fileBytesAnswer(req, caller.anchorId, id));
  const answer =
    new URL(req.url).searchParams.get('raw') === '1'
      ? await startTrace(
          {
            kind: 'federation_request',
            ownerId: caller.anchorId,
            subjectId: caller.peerId,
            subjectKind: 'mantle_peer',
            data: { surface: 'federation', op: 'file', peer: caller.displayName, node_id: id },
          },
          read,
        )
      : await read();
  return answer ?? apiError('bad_input', 'Ask for raw=1, thumb=1 or view=1.');
}
