/**
 * DELETE /api/member/mcp/clients/:id: a login disconnects one of ITS OWN
 * MCP clients. Every login, as the screen's GET (../../route.ts). Only this
 * login's grants on that client end (lib/mcp-clients.ts
 * disconnectLoginClient, under the login's OAuth lock); the client
 * registration and every other login's grants stay. A client this login
 * holds no live grant on is a plain 404.
 */
import { NextResponse } from '@/server/http-compat';
import { isUuid } from '@mantle/std';
import { anyLoginCaller } from '@/lib/auth';
import type { Login } from '@/lib/auth/login';
import { inRuleInQuery } from '@/lib/auth/rule-in-query';
import { disconnectLoginClient } from '@/lib/mcp-clients';
import { routePolicy } from '@/lib/auth/route-declaration';

export const policy = routePolicy({
  DELETE: {
    class: 'self',
    scope: null,
    open: 'any',
    item: { none: "one of the login's own MCP clients, found by the login" },
  },
});

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const login = anyLoginCaller();
  const { id } = await ctx.params;
  return inRuleInQuery(() => handleDELETE(login, id));
}

async function handleDELETE(login: Login, id: string) {
  if (!isUuid(id)) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const removed = await disconnectLoginClient(login.brainId, login.loginId, id.toLowerCase());
  if (!removed) return NextResponse.json({ error: 'not found' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
