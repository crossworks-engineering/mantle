import { z } from 'zod';
import { withTurnScope } from '@mantle/db';
import { mcpLoginScope } from '@mantle/mcp-core';
import { NextResponse } from '@/server/http-compat';
import { apiError } from '@/lib/api-error';
import { logAudit, requestMetaFrom } from '@/lib/audit';
import { loadLoginRow } from '@/lib/auth/login-row';
import { routePolicy } from '@/lib/auth/route-declaration';
import { resolvePeerCaller } from '@/lib/mcp-auth';
import { isRemoteMcpEnabled } from '@/lib/mcp-oauth';
import { peerDisplayName } from '@/lib/peer-access';
import { readBody } from '@/lib/read-body';
import type { RouteParams } from '@/lib/route-params';
import { getSecretMetadata, revealSecret } from '@/lib/secrets';

export const routeParams = { id: 'uuid' } as const satisfies RouteParams;

export const policy = routePolicy({
  POST: {
    class: 'area',
    area: 'connectors',
    public: true,
    item: {
      none: "the box login's scope reads the secret, and the route checks its box may reveal",
    },
    // Its own row (secret.reveal), not the generic api.write.
    audit: 'own',
    limits: { rateLimit: ['federationSecrets'] },
  },
});

/** The person there who pressed Reveal, as that box names them. */
const Body = z.object({ by: z.string().trim().min(1).max(200) });

/**
 * POST /api/federation/secrets/:id/reveal?ws=<id>: a secret's value for a
 * person of a linked box (docs/federation.md, "Secrets of a shared
 * workspace"). An Admin user here lets that box reveal secrets
 * (`reveal_secrets`, off by default); the secret is read in the box login's
 * scope, narrowed to `ws`, as every shared read is. The reveal is logged
 * first, as at POST /api/secrets/:id/reveal: no row, no value.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isRemoteMcpEnabled())) return apiError('not_found');
  const caller = await resolvePeerCaller(req);
  if (!caller?.peerId) return apiError('unauthorized');
  if (!caller.secrets) return apiError('forbidden', 'This box may not reveal secrets here.');
  const { id } = await ctx.params;
  const { by } = await readBody(req, Body);
  const login = await loadLoginRow(caller.loginId);
  const box = await peerDisplayName(caller.anchorId, caller.peerId);
  const scope = await mcpLoginScope(caller);
  if (!login || scope.ws.length === 0) return apiError('not_found');
  return withTurnScope(scope, async () => {
    // A secret the box does not read is not found, and logs nothing.
    if (!(await getSecretMetadata(caller.anchorId, id))) return apiError('not_found');
    await logAudit({
      actorId: caller.loginId,
      actorEmail: login.email,
      action: 'secret.reveal',
      method: 'POST',
      path: `/api/federation/secrets/${id}/reveal`,
      ...requestMetaFrom(req),
      detail: { secretId: id, peerId: caller.peerId, box, by },
    });
    const revealed = await revealSecret(caller.anchorId, id);
    if (!revealed) return apiError('not_found');
    // no-store, as every /api answer that names nothing else.
    return NextResponse.json({ payload: revealed.payload });
  });
}
