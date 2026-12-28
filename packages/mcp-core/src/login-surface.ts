/**
 * MCP as a login: one surface for every login.
 *
 * `/api/mcp` serves any LOGIN the same owner surface (build-server.ts), each
 * tool listed and called through the one gate (gated-tools.ts) as the
 * connection's caller (gate-policy.ts mcpGateCaller): each
 * call in that login's own scope (mcp-scope.ts: the union of its
 * workspaces, Moderator where it is one):
 *
 *  - LISTED by the scope: an adminOnly (or an ownerOnly one whose policy
 *    is adminOnly) tool only where the scope holds the Admin
 *    workspace, an Admin-area tool only where that area is on (the gate's
 *    Admin step);
 *  - an API key or a peer is narrowed further by its write switch and the
 *    risky-tool rule (the gate's narrowers, from the policy), a key by its areas too (a key or a
 *    peer acts as its login and only narrows it). The login's own OAuth
 *    consent is not;
 *  - a create takes an optional `workspace` and names where it landed
 *    (create-home.ts; the gate's step 6 names the home).
 *
 * There are no member or client tool sets, no per-login MCP switch, no
 * my_app_* tools, no client login and no static login tokens: a login
 * carries no permission of its own.
 *
 * `McpCaller` is the one context every MCP auth path resolves to, so a tool
 * that must act for the calling login reads it from the surface the call
 * runs on, never from model arguments.
 */
import type { McpServer } from '@modelcontextprotocol/server';
import {
  SCOPE_AREAS,
  asSystem,
  auditLog,
  db,
  createHomeIntent,
  gateLists,
  loginActor,
  runAsActor,
  withTurnScope,
  type PolicyRef,
  type Tool,
  type WorkspaceScope,
  markCallAudited,
} from '@mantle/db';
import {
  connectorMarkRefusal,
  connectorToolPolicy,
  listLoginConnectorTools,
  loginConnectorRefused,
  mcpBuiltinToolRef,
  scopeAdminView,
  type AdminGateView,
  type LoginMcpChannel,
  type ToolSurface,
} from '@mantle/tools';
import { NO_SCOPE_ERROR } from '@mantle/std';
import { MANTLE_MCP_INSTRUCTIONS, registerMantleTools } from './build-server';
import { MCP_MAP_INSTRUCTIONS, McpToolMap } from './map-surface';
import { keyAreasReachEmail } from './key-scope';
import { keyEmailGuard } from './key-email-guard';
import { keyAreasAllowTool } from './mcp-policy';
import { mcpDefinition } from './mcp-defs';
import { mcpGateCaller } from './gate-policy';
import { mcpLoginScope } from './mcp-scope';
import { registerGatedTool, type McpGate } from './gated-tools';
import type { LoginRole } from '@mantle/client-types/role-names';

export type McpLoginRole = LoginRole;

/** Who is on the other end of an /api/mcp request, resolved once from its
 *  bearer by the route (server/web/lib/mcp-auth.ts). */
export type McpCaller = {
  role: McpLoginRole;
  /** The brain (anchor) every content query is keyed to. */
  anchorId: string;
  /** The login acting: the consenting login, the token's login, or the
   *  login a peer is bound to. */
  loginId: string;
  displayName?: string | null;
  /** How the bearer was issued. */
  via: 'oauth' | 'peer' | 'key';
  /** Whether write tools are offered (admin OAuth: always). */
  write: boolean;
  /** A peer or an API key bound to the owner: the risky tools the owner
   *  allowed by name. */
  riskyAllowed?: readonly string[];
  /** The peer whose token this is (its own rate budget). */
  peerId?: string;
  /** A peer's connection to one shared workspace (`/api/mcp?ws=<id>`,
   *  docs/federation.md "Shared workspaces"): its calls read that workspace
   *  of its login and no other. Only a peer sets it. */
  ws?: string;
  /** A peer that may list and reveal the secrets of a workspace shared with
   *  it (docs/federation.md, "Secrets of a shared workspace"). */
  secrets?: true;
  /** A peer bound to the owner that the owner registered itself: only
   *  then is its app_delete the owner's (purged after
   *  30 days). Any other peer's waits in the trash for the owner. */
  peerByOwner?: boolean;
  /** The inbound API key this is (migration 0232): its own rate budget. */
  keyId?: string;
  /** The OAuth client of an OAuth grant: the app data audit names it. */
  oauthClientId?: string;
  /** An API key's areas (`@mantle/mcp-core/key-scope`); null or absent =
   *  every area. Only a key sets it. */
  areas?: readonly string[] | null;
  /** A status-only peer (its access scope `status`, docs/federation.md
   *  "Status links"): the connection lists and calls the status tools
   *  (STATUS_PEER_TOOL_SLUGS) and nothing else. It runs as the brain's
   *  owner for its scope, read-only; the list is the whole of what it may
   *  do. Only a peer sets it. */
  statusOnly?: true;
};

/** Whether a caller's areas (an API key's; null or absent = all) allow
 *  this tool. */
export function callerAreasAllow(slug: string, caller: Pick<McpCaller, 'areas'>): boolean {
  return keyAreasAllowTool(slug, caller.areas ?? null);
}

// ── The owner surface for a peer or a key ────────────────────────────────────

/*
 * Owner tools a PEER or an API key bound to the owner never gets unless the
 * owner named them on it: anything that sends outside the box or spends,
 * runs a shell or a container, publishes, or hands out privilege, every
 * tool that starts paid model work, waits for the
 * owner's confirm in the app (deletes, restores: the owner surface does not
 * hold that gate) or changes a mini app's code or grants (a published app
 * runs the change at once). The owner's own OAuth connector is not filtered
 * by this. Each such tool's policy says `peerRisky` (the builtins' and the
 * hand-written MCP tools'), and the gate's peer narrower reads it
 * (@mantle/tools gate-narrowers.ts). A name no policy table holds (a
 * connector's tool) is judged by its row's own policy at the gate.
 */

/** Prefixes of whole risky families: Telegram, the CLI sandboxes, the web,
 *  and other peers (egress to a third brain on this brain's credentials).
 *  Every tool of these families declares `peerRisky` on its policy. Kept
 *  for the family sweep (tool-policy-sweep.test.ts), which holds every
 *  declared tool of a family to `peerRisky`. */
export const PEER_RISKY_TOOL_PREFIXES: readonly string[] = [
  'telegram_',
  'sandbox_',
  'web_',
  'peer_',
];

// ── One surface for every login ──────────────────────────────────────────────

/** The connection as the builtins see it: how it connected and its Write
 *  switch (app_data_*), what the audit names it by, and whether it is
 *  outside an Admin scope (no spending on the owner's keys, M-a). */
function mcpChannel(caller: McpCaller, keysOff: boolean): LoginMcpChannel {
  return {
    via: caller.via,
    write: caller.write,
    role: caller.role,
    ...(keysOff ? { ownerKeysOff: true } : {}),
    ...(caller.keyId ? { keyId: caller.keyId } : {}),
    ...(caller.peerId ? { peerId: caller.peerId } : {}),
    ...(caller.secrets ? { secrets: true as const } : {}),
    ...(caller.oauthClientId ? { oauthClientId: caller.oauthClientId } : {}),
  };
}

/**
 * What the route prepares before the server registers (the MCP adapter
 * registers synchronously): the one surface with what its scope may LIST,
 * the login's private workspace (the create rule's fallback) and the
 * connector tools of its workspaces.
 */
export type PreparedCallerTools = {
  kind: 'owner';
  caller: McpCaller;
  /** What the scope may list. */
  view: AdminGateView;
  /** The login's private workspace when its scope does not hold Admin. */
  privateWs: string | null;
  /** The connector tools of the login's workspaces, listed as the gate lists them (gateLists, like any tool). */
  connectors: Tool[];
  /** The login's scope: a login in no workspace lists no tools at all.
   *  Absent: not read (a test's prepared
   *  connection; each call still enters the scope it reads). */
  scope?: WorkspaceScope;
};

/** What `scope` may list: whether it holds Admin, and its
 *  Admin areas. Read in the scope, once per connection. */
async function gateViewFor(scope: WorkspaceScope): Promise<AdminGateView> {
  if (scope.ws.length === 0) return { holdsAdmin: false, areas: new Set() };
  return withTurnScope(scope, () => scopeAdminView(SCOPE_AREAS));
}

export async function prepareCallerTools(caller: McpCaller): Promise<PreparedCallerTools> {
  const scope = await mcpLoginScope(caller);
  const view = await gateViewFor(scope);
  // A status-only peer: its owner's scope, no create home and no
  // connector tools (it registers the status tools only).
  if (caller.statusOnly) {
    return { kind: 'owner', caller, view, privateWs: null, connectors: [], scope };
  }
  let privateWs: string | null = null;
  // The create rule's fallback for a user outside Admin (the route rule):
  // made with the login, so only once it is in a workspace.
  // A connection narrowed to one workspace (`?ws=`) has no home outside it.
  if (!view.holdsAdmin && scope.ws.length > 0 && caller.ws === undefined) {
    // THE create-home intent's fallback (@mantle/db createHomeIntent), once
    // per connection: it makes the private workspace when there is none,
    // and the login write gateway knows the pair from it. Each create then asks the same function with it.
    // As the connection's login (createHomeFallback makes only the bound
    // login's own private workspace).
    const home = await runAsActor(loginActor(caller.loginId, caller.write ? 'rw' : 'ro'), () =>
      createHomeIntent(caller.loginId, null, { ownWork: true, makePrivate: true }),
    );
    privateWs = 'refused' in home ? null : home.privateWs;
  }
  // Connector tools: the connector a resource of
  // one of the login's workspaces (the call's scope checks it again, and a
  // write tool's Write tick and Moderator there, in dispatch). Listed as
  // the gate lists them (registerPreparedTools): a tool with the
  // admin's read-only mark reads, one without writes and needs the
  // connection's write; a connector tool is in no key area, so only an
  // all-areas key reaches it.
  const connectors = (await listLoginConnectorTools(caller.anchorId, caller.loginId)).map(
    (c) => c.tool,
  );
  return { kind: 'owner', caller, view, privateWs, connectors, scope };
}

/*
 * The tools that spend on the brain owner's provider keys: every tool whose
 * policy spends `ownerKey` (the gate's spending narrower reads the policy):
 * the spending builtins (all but search_chunks), a crawl (Firecrawl
 * credits), a re-run of the extractor (model work per node), a turn of
 * another agent or of a responder, and a route map (the owner's Mapbox
 * key). Outside an Admin scope such a tool is not listed on MCP, so a
 * direct MCP, key or peer call of a user who is not a user of the Admin
 * workspace cannot reach it. A workspace assistant's turn keeps its own
 * rules (the member turn ledger limits), untouched here.
 *
 * Spending builtins that stay listed for every login spend `model`, not
 * `ownerKey`: search_chunks' query embedding is the one search_nodes makes
 * too, and its one paid step (the passage_scoring decider, up to 8
 * requests per search) is skipped on a connection outside an Admin scope
 * (`ownerKeysOff`): such a login gets the plain
 * ranking.
 */

/** Whether the prepared surface is outside an Admin scope: nothing on it
 *  spends on the brain owner's keys (no such tool is listed, and a listed
 *  tool skips its paid step). */
export function preparedKeysOff(prepared: PreparedCallerTools): boolean {
  return !prepared.view.holdsAdmin;
}

/** The ref a prepared connection lists `name` by: one of its connector
 *  rows, a hand-written MCP tool, else a builtin. */
function listedRef(prepared: PreparedCallerTools, name: string): PolicyRef {
  const row = prepared.connectors.find((c) => c.slug === name);
  if (row) return { kind: 'runtime-tool', name, row };
  if (mcpDefinition(name)) return { kind: 'mcp-tool', name };
  return mcpBuiltinToolRef(name, name);
}

/** Whether the prepared connection lists the tool `name` (the one gate's
 *  listing, gateLists, by the ref the surface registers it under): what
 *  the route's audit of a key's write calls reads (`the tools this caller
 *  was given`). Registration opt-ins (the terminal, the Toolsmith writes)
 *  are not read here. */
export function preparedLists(prepared: PreparedCallerTools, name: string): boolean {
  return gateLists(mcpGateCaller(prepared), listedRef(prepared, name));
}

/** One audit row per connector call a login makes over its own MCP: the
 *  login, the tool and its connector, read or write,
 *  the connection, and for a write its input (capped; it can hold what
 *  the login typed, and the audit log is admins only). Best effort. */
function logConnectorCall(
  caller: McpCaller,
  row: Tool,
  args: Record<string, unknown>,
  write: boolean,
): void {
  let input: string | undefined;
  if (write) {
    try {
      input = JSON.stringify(args ?? {}).slice(0, CONNECTOR_LOG_INPUT_MAX);
    } catch {
      input = '[input not serialisable]';
    }
  }
  const handler = row.handler as { kind: 'mcp'; group: string; toolName: string };
  // This row is the call's audit row: the gate writes no `api.write` for it
  // (one row per write).
  markCallAudited();
  try {
    // As the system: the audit log is an admin table, and the caller runs
    // in its scope.
    void asSystem(
      () =>
        db.insert(auditLog).values({
          actorId: caller.loginId,
          actorEmail: `${caller.role} (mcp)`,
          action: write ? 'mcp.connector.write' : 'mcp.connector.read',
          method: 'MCP',
          path: '/api/mcp',
          detail: {
            tool: row.slug,
            group: handler.group,
            role: caller.role,
            connection: caller.via,
            ...(caller.keyId ? { keyId: caller.keyId } : {}),
            ...(caller.peerId ? { peerId: caller.peerId } : {}),
            ...(caller.oauthClientId ? { oauthClientId: caller.oauthClientId } : {}),
            ...(input !== undefined ? { input } : {}),
          },
        }),
      'audit-log',
    ).catch(() => {
      /* best effort: never fail the call over its log */
    });
  } catch {
    /* best effort */
  }
}

/** The longest input a connector write's audit row keeps. */
const CONNECTOR_LOG_INPUT_MAX = 2048;

/**
 * A connector row's own check, in its call's pre-run slot: the connector
 * as a workspace resource, checked here too: it must be one of the login's workspaces' resources, and a write
 * needs that resource's Write tick in a workspace the login moderates
 * (dispatch checks the call's scope again). Then the call's audit row.
 * Whether the connection may write at all is the gate's read-only
 * narrower: a connector tool that writes is not listed for a read-only
 * connection.
 */
export function connectorCheck(caller: McpCaller) {
  return async (row: Tool, args: Record<string, unknown>): Promise<string | null> => {
    // The connector tool's policy (runtime-policy.ts): a stale
    // (voided) mark counts as a write here; dispatch refuses it below the
    // owner anyway.
    const policy = connectorToolPolicy(row);
    const write = policy.effect === 'write';
    // A connection that only reads (a read-only key, peer or login) calls a
    // tool an Admin marked read-only with only the inputs it was marked
    // with, in any scope: dispatch applies the
    // mark below the owner and in a workspace scope, not to an owner
    // surface outside one, which a read-only admin key or peer can be.
    if (!caller.write) {
      const marked = connectorMarkRefusal(policy.fields.mark, row, args);
      if (marked !== null) return marked;
    }
    const refused = await loginConnectorRefused(
      caller.anchorId,
      caller.loginId,
      (row.handler as { group: string }).group,
      write,
    );
    if (refused) return refused;
    logConnectorCall(caller, row, args, write);
    return null;
  };
}

/**
 * Whether the connection names no login to the builtins: a peer bound to a
 * login with role admin that the owner did not register for the anchor. An
 * app its app_delete sends to Recently deleted then waits there for the
 * owner, who alone deletes it for good.
 *
 * The caller's role is its bound login's Admin membership (peer-access.ts
 * asks loginIsAdmin; the role column follows the same membership).
 * A named login is what app_delete, app_create, the share, Telegram,
 * replay, runs, pending and delegation builtins act for; the anchor never
 * leaves Admin (the removal definer keeps it), so its peer's app_delete
 * still waits for the owner (the cells in login-surface-peer.test.ts).
 */
export function peerNamesNoLogin(caller: Pick<McpCaller, 'via' | 'role' | 'peerByOwner'>): boolean {
  return caller.via === 'peer' && caller.role === 'admin' && !caller.peerByOwner;
}

/**
 * Register the one surface for this caller: the owner tools and the
 * connector tools of its workspaces, each listed when the one gate lists
 * it for the connection and called through it (gated-tools.ts; the
 * caller: gate-policy.ts mcpGateCaller). A login in no workspace lists
 * nothing (the server instructions say why).
 */
export function registerPreparedTools(
  server: McpServer,
  prepared: PreparedCallerTools,
  opts: {
    transport?: 'stdio' | 'http';
    /** List the tool map (map-surface.ts) instead of every tool. */
    toolMap?: boolean;
  } = {},
): void {
  const gateCaller = mcpGateCaller(prepared);
  const { caller } = prepared;
  // Outside an Admin scope: nothing spends on the owner's keys (M-a).
  const keysOff = preparedKeysOff(prepared);
  // A status-only peer: the status tools and nothing else, on a full list
  // (no tool map: its call tools would name others), through the same gate,
  // whose peer narrower refuses any other tool for it as well.
  const statusOnly = caller.statusOnly === true;
  const gate: McpGate = Object.freeze({
    lists: gateCaller,
    // One request: each call runs as the listing read it.
    callerFor: async () => gateCaller,
    // A key without Search does not reach email through Files (M4).
    ...(caller.via === 'key' && !keyAreasReachEmail(caller.areas ?? null)
      ? { guard: keyEmailGuard(caller.anchorId) }
      : {}),
    connector: connectorCheck(caller),
  });
  const channel = mcpChannel(caller, keysOff);
  const via = caller.via === 'key' ? 'api' : caller.via === 'peer' ? 'federation' : 'mcp';
  // The map, or the full list: the connectors below go to it too, so
  // tools/list orders them with the rest (map-surface.ts LIST_ORDER).
  const map =
    opts.toolMap && !statusOnly
      ? new McpToolMap(mcpInstructionsFor(caller, prepared, { toolMap: true }))
      : McpToolMap.fullList();
  registerMantleTools(server, caller.anchorId, {
    transport: opts.transport ?? 'http',
    ...(peerNamesNoLogin(caller) ? {} : { loginId: caller.loginId }),
    mcp: channel,
    ...(via !== 'mcp' ? { via } : {}),
    gate,
    map,
    ...(statusOnly ? { statusOnly: true as const } : {}),
  });
  // The connectors, on the same server as every other tool: in the
  // login's scope and gate, and under its create home.
  const surface: ToolSurface = { kind: 'owner', via, loginId: caller.loginId, mcp: channel };
  for (const row of prepared.connectors) {
    registerGatedTool(server, gate, caller.anchorId, { kind: 'connector', row, surface }, map);
  }
  // Last: a tool registered after the map's list is never listed.
  map.register(server);
}

/** Whether a prepared connection is a login's in no workspace on a brain
 *  on workspaces: it lists no tools. */
function inNoWorkspace(prepared: PreparedCallerTools | undefined): boolean {
  return prepared?.kind === 'owner' && !!prepared.scope && prepared.scope.ws.length === 0;
}

/** The server instructions: Recall's hook, plus where creates land, plus
 *  the tool map on a connection that lists it (map-surface.ts); for a
 *  login in no workspace, why it has no tools. */
export function mcpInstructionsFor(
  caller: McpCaller,
  prepared?: PreparedCallerTools,
  opts: { toolMap?: boolean } = {},
): string {
  if (inNoWorkspace(prepared)) return MCP_NO_WORKSPACE_INSTRUCTIONS;
  if (caller.statusOnly) return MCP_STATUS_ONLY_INSTRUCTIONS;
  const base = `${MANTLE_MCP_INSTRUCTIONS} ${MCP_WORKSPACE_INSTRUCTIONS}`;
  return opts.toolMap ? `${base} ${MCP_MAP_INSTRUCTIONS}` : base;
}

/** What every login is told about its workspaces. */
export const MCP_WORKSPACE_INSTRUCTIONS =
  'You act as the signed-in user and read what their workspaces hold: workspaces_list shows them and where you are a Moderator. A create takes an optional workspace (one you moderate); without it the item lands in its folder’s workspace, else the user’s own private one (Admin for an Admin workspace user). Every create reply names where it landed (landedIn).';

/** What a status-only linked brain is told: what it may call, and nothing
 *  about the rest of the brain. */
export const MCP_STATUS_ONLY_INSTRUCTIONS =
  "This connection reads this box's status only: box_status (its health as numbers) and brain_capacity.";

/** What a login in no workspace is told: it lists no tools, and why: the gate's no-scope words, then what follows. */
export const MCP_NO_WORKSPACE_INSTRUCTIONS = `${NO_SCOPE_ERROR} Until then this connection lists no tools.`;
