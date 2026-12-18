/**
 * GET /api/member/mcp: a login's own view of Settings > MCP. What it
 * answers:
 *
 *  - `remoteEnabled`: the box-level remote MCP switch (an admin's);
 *  - `connectorUrl`: the URL to paste into an MCP client;
 *  - `access`: always on (there is no per-login MCP or Write switch: a
 *    login reaches MCP in its own workspaces, and writes where its
 *    workspaces let it);
 *  - `clients`: the MCP clients THIS member connected (their live OAuth
 *    grants), never another login's;
 *  - `connectors`: the connectors the member's own MCP really offers (access
 *    matrix N10): the connector tools of the member's
 *    workspaces, as the one MCP surface lists them for an OAuth client of
 *    this member. Each with its read and write tool counts.
 *
 * Every login (owner, 2026-12-18: MCP is for all users). An Admin user
 * with the Settings area uses the brain's side (/api/mcp-settings); an Admin
 * user without it had no screen at all, and reads this one. Each answer is
 * about the calling login only, and the rule is in each query (the login's
 * id), so the body runs on the system pool (inRuleInQuery). Nothing here is
 * writable but the login's own disconnect (./clients/[id]/route.ts).
 */
import { NextResponse } from '@/server/http-compat';
import { loadProfilePreferences } from '@mantle/content';
import { listLoginConnectorTools } from '@mantle/tools';
import type { MemberMcpConnector, MemberMcpView } from '@mantle/client-types';
import { anyLoginCaller } from '@/lib/auth';
import type { Login } from '@/lib/auth/login';
import { inRuleInQuery } from '@/lib/auth/rule-in-query';
import { connectorUrl } from '@/lib/mcp-oauth';
import { listLoginClients } from '@/lib/mcp-clients';
import { feature } from '@mantle/config';
import { CACHE_CONTROL } from '@/lib/cache-control';
import { routePolicy } from '@/lib/auth/route-declaration';

export const policy = routePolicy({
  GET: { class: 'self', scope: null, open: 'any' },
});

export async function GET() {
  const login = anyLoginCaller();
  return inRuleInQuery(() => handleGET(login));
}

async function handleGET(login: Login) {
  const member = { anchorId: login.brainId, loginId: login.loginId };
  const [prefs, clients, tools] = await Promise.all([
    loadProfilePreferences(member.anchorId),
    listLoginClients(member.anchorId, member.loginId),
    listLoginConnectorTools(member.anchorId, member.loginId),
  ]);
  // The connectors the member's MCP offers (access matrix N10): none while the box's remote MCP is off; else the connector tools
  // of the member's workspaces, as the one surface lists them.
  const open = feature('remoteMcp', { prefs });
  const offered = new Set(open ? tools.map((t) => t.tool.id) : []);
  const byGroup = new Map<string, MemberMcpConnector>();
  for (const t of tools) {
    if (!offered.has(t.tool.id)) continue;
    const c = byGroup.get(t.groupId) ?? {
      id: t.groupId,
      name: t.groupName,
      readTools: 0,
      writeTools: 0,
    };
    if (t.readOnly) c.readTools += 1;
    else c.writeTools += 1;
    byGroup.set(t.groupId, c);
  }
  const body: MemberMcpView = {
    remoteEnabled: feature('remoteMcp', { prefs }),
    connectorUrl: connectorUrl(),
    access: { enabled: true, writeEnabled: true },
    clients,
    connectors: [...byGroup.values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
  return NextResponse.json(body, { headers: { 'Cache-Control': CACHE_CONTROL.none } });
}
