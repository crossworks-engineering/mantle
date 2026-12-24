/**
 * Linking two boxes over MCP (docs/federation.md, "Linking over MCP"):
 * `peer_link`, `peer_update`, `peer_rotate`, `peer_unlink`, and
 * `workspace_resource_set`, which puts a linked box on a workspace ("Reads
 * from boxes").
 *
 * No token passes through the agent. The box that reads makes its own
 * token, keeps it sealed, and answers its link code: the token's SHA-256.
 * The box that shares takes the code and stores the hash, which is all it
 * ever keeps of a token. So nothing here answers or takes a secret.
 *
 * `mcpOnly`: a System user's own client; no in-brain agent is granted them.
 * A link that acts as the owner, and the risky tools of one, stay a
 * person's on the screen: the calls act as an Admin user who is not the
 * owner (server/web lib/peer-admin.ts).
 */
import {
  deletePeer,
  hashOfLinkCode,
  listPeers,
  makeOutboundToken,
  type PeerRow,
} from '@mantle/content';
import { sql } from '@mantle/db';
import { isUuid } from '@mantle/std';
import { areaSystem } from './admin-gate';
import { definerCode, runWorkspaceDefiner } from './builtins-users';
import { CS } from './client-sourced-rule';
import { boolOpt, str } from './coerce';
import { toolError } from './errors';
import {
  getPeerAdminProvider,
  PEER_ADMIN_UNAVAILABLE,
  type PeerActsAs,
  type PeerAdminChange,
} from './peer-admin-bridge';
import { ownerSurfaceLoginId } from './surface';
import type { BuiltinToolDef, ToolHandlerResult } from './types';

const NO_LOGIN =
  'This connection names no login, so it cannot change a link. Call it over an MCP connection of a System user.';
const BAD_CODE =
  '`code` must be a link code of the other box (`mtllink_...`), from its `peer_link` or `peer_rotate`. Never send a token here.';
const BAD_ACTS_AS =
  "`acts_as` must be 'new-box', 'nobody' or a member login's id from `users_list`. A link that acts as the owner is made by the owner, in Settings > Linked memory cores.";
const GIVE_CODE =
  "Give `code` to the other box: its `peer_link` (a new link) or `peer_update` (a link it has). It is not a secret: it is the hash of this box's token, which stays here.";

/** A link as these tools and peer_list answer it. No secret. */
export function linkView(p: PeerRow) {
  return {
    id: p.id,
    name: p.displayName,
    baseUrl: p.baseUrl,
    status: p.status,
    enabled: p.enabled,
    /** This box holds a token to call them with. */
    canCall: p.hasOutboundToken,
    /** The login their token acts as here; null: nobody. */
    actsAs: p.actsAsLoginId,
    write: p.writeEnabled,
  };
}

/** The peer `ref` names, by id or name, in any state. */
async function findPeer(ownerId: string, ref: string): Promise<PeerRow | { error: string }> {
  const want = ref.trim().toLowerCase();
  if (!want) return { error: '`peer` is required: a name or id from `peer_list`.' };
  const all = await listPeers(ownerId);
  const hits = all.filter((p) => p.id === want || p.displayName.toLowerCase() === want);
  if (hits.length === 1) return hits[0]!;
  return {
    error: hits.length
      ? `More than one link is named '${ref}': pass its id from \`peer_list\`.`
      : `No link '${ref}': see \`peer_list\`.`,
  };
}

/** The change an input asks for, or why it is not one. */
function changeOf(input: Record<string, unknown>): PeerAdminChange | { error: string } {
  const change: PeerAdminChange = {};
  if (input.code !== undefined) {
    const hash = hashOfLinkCode(str(input.code));
    if (!hash) return { error: BAD_CODE };
    change.inboundTokenHash = hash;
  }
  if (input.acts_as !== undefined) {
    const actsAs = str(input.acts_as).trim();
    if (actsAs !== 'new-box' && actsAs !== 'nobody' && !isUuid(actsAs)) {
      return { error: BAD_ACTS_AS };
    }
    change.actsAs = (actsAs === 'nobody' ? null : actsAs.toLowerCase()) as PeerActsAs;
  }
  const write = boolOpt(input.write);
  if (write !== undefined) change.writeEnabled = write;
  const enabled = boolOpt(input.enabled);
  if (enabled !== undefined) change.enabled = enabled;
  return change;
}

/** A box address: https, with no login, query or hash in it. */
function boxUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) return null;
  return `${u.origin}${u.pathname}`.replace(/\/+$/, '');
}

/** Each link tool is the connectors area's (System), whole on the system
 *  pool: peer rows and logins, never an item. */
const LINK_POLICY = {
  matrix: { none: 'a linked box is not an item' },
  effect: 'write',
  spends: 'none',
  peerRisky: true,
  recipe: { step: 'forbidden' },
  clientSourced: CS.always('changes which other boxes reach this memory core'),
} as const;
/** The class of a call that gives an outside box standing access here. */
const OPENS = { riskClass: 'send' } as const;

const PEER = { type: 'string', description: "The link's name or id, from `peer_list`." } as const;
const CODE = {
  type: 'string',
  maxLength: 100,
  description: "The other box's link code (`mtllink_...`): lets that box call this one.",
} as const;
const ACTS_AS = {
  type: 'string',
  maxLength: 64,
  description:
    "Who the other box acts as here: 'new-box' (a login of its own, in no workspace yet), 'nobody', or a member login's id.",
} as const;

const peer_link: BuiltinToolDef = {
  slug: 'peer_link',
  mcpOnly: true,
  policy: { ...LINK_POLICY, scope: { area: 'connectors', systemWhole: true }, ...OPENS },
  name: 'Link another box',
  description:
    "Link this memory core to another box. So that box B reads a workspace of box A: (1) on B `peer_link` A: it answers a `code`; (2) on A `peer_link` B with that `code`: B gets its own login on A (`actsAs`); (3) on A `workspace_user_set` puts that login in the workspace, role `user`; (4) on B `workspace_resource_set` puts A on the workspace whose people may read it. A needs remote MCP on (Settings > MCP). Check on B with `peer_tools`. For the other direction: `peer_rotate` on A, `peer_update` with its code on B. No token is shown: a code is a token's hash. To change a link use `peer_update`.",
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', maxLength: 200, description: "The other box's name, e.g. 'Wiki'." },
      url: {
        type: 'string',
        maxLength: 500,
        description: "Its final https address, e.g. 'https://wiki.example.com'.",
      },
      code: CODE,
      acts_as: {
        ...ACTS_AS,
        description: `${ACTS_AS.description} Only with \`code\`; default 'new-box'.`,
      },
    },
    required: ['name', 'url'],
  },
  handler: async (input, ctx): Promise<ToolHandlerResult> => {
    const provider = getPeerAdminProvider();
    if (!provider) return { ok: false, error: PEER_ADMIN_UNAVAILABLE };
    const acting = ownerSurfaceLoginId(ctx.surface);
    if (!acting) return { ok: false, error: NO_LOGIN };
    const displayName = str(input.name).trim();
    if (!displayName) return { ok: false, error: '`name` is required.' };
    const baseUrl = boxUrl(str(input.url));
    if (!baseUrl) {
      return {
        ok: false,
        error: "`url` must be an https address, e.g. 'https://wiki.example.com'.",
      };
    }
    const change = changeOf({ code: input.code, acts_as: input.acts_as });
    if ('error' in change) return { ok: false, error: change.error };
    if (change.inboundTokenHash === undefined && change.actsAs !== undefined) {
      return { ok: false, error: '`acts_as` goes with `code`: without one nobody calls this box.' };
    }
    if (change.inboundTokenHash !== undefined) change.actsAs ??= 'new-box';
    try {
      const same = (await listPeers(ctx.ownerId)).find(
        (p) => p.displayName.toLowerCase() === displayName.toLowerCase(),
      );
      if (same) {
        return {
          ok: false,
          error: `A link is already named '${same.displayName}': change it with \`peer_update\`, or pick another name.`,
        };
      }
      const made = await provider.link(ctx.ownerId, { displayName, baseUrl, change }, acting);
      if (!made.ok) return made;
      const link = linkView(made.peer);
      return {
        ok: true,
        output: made.code ? { link, code: made.code, next: GIVE_CODE } : { link },
      };
    } catch (err) {
      return toolError(err, 'peer_link');
    }
  },
};

const peer_update: BuiltinToolDef = {
  slug: 'peer_update',
  mcpOnly: true,
  policy: { ...LINK_POLICY, scope: { area: 'connectors', systemWhole: true }, ...OPENS },
  name: 'Change a linked box',
  description:
    "Change what a linked box may do here (Settings > Linked memory cores). Only the fields you send change. `acts_as` binds it to a login ('new-box' makes a new one each time); a new binding starts with Write off. `write` lets it change what that login may change. `enabled: false` stops both directions; only a person turns a link on again. `code` takes the other box's new token by its link code, and its old token stops at once. A link that acts as the owner can only be stopped here (off, or 'nobody'); it and risky tools are set by the owner on that screen. See the link with `peer_list`.",
  inputSchema: {
    type: 'object',
    properties: {
      peer: PEER,
      acts_as: ACTS_AS,
      write: { type: 'boolean', description: 'May call write tools as its login.' },
      enabled: { type: 'boolean', description: 'Only false: the link is off, both ways.' },
      code: CODE,
    },
    required: ['peer'],
  },
  handler: async (input, ctx): Promise<ToolHandlerResult> => {
    const provider = getPeerAdminProvider();
    if (!provider) return { ok: false, error: PEER_ADMIN_UNAVAILABLE };
    const acting = ownerSurfaceLoginId(ctx.surface);
    if (!acting) return { ok: false, error: NO_LOGIN };
    const change = changeOf(input);
    if ('error' in change) return { ok: false, error: change.error };
    if (Object.keys(change).length === 0) {
      return {
        ok: false,
        error: 'Nothing to change: send at least one of `acts_as`, `write`, `enabled`, `code`.',
      };
    }
    try {
      const peer = await findPeer(ctx.ownerId, str(input.peer));
      if ('error' in peer) return { ok: false, error: peer.error };
      const done = await provider.update(ctx.ownerId, peer.id, change, acting);
      return done.ok ? { ok: true, output: { link: linkView(done.peer) } } : done;
    } catch (err) {
      return toolError(err, 'peer_update');
    }
  },
};

const peer_rotate: BuiltinToolDef = {
  slug: 'peer_rotate',
  mcpOnly: true,
  policy: { ...LINK_POLICY, scope: { area: 'connectors', systemWhole: true } },
  name: 'Make a new token for a linked box',
  description:
    'Make a new token for this box to call a linked box with, and answer its link `code`. The token stays here, sealed. Calls to that box are refused until it takes the code with `peer_update`. Use it to open the second direction of a link, or when a token may have leaked. To replace the token THEY call this box with, run `peer_rotate` on their box and `peer_update` here.',
  inputSchema: { type: 'object', properties: { peer: PEER }, required: ['peer'] },
  handler: async (input, ctx): Promise<ToolHandlerResult> => {
    try {
      const peer = await findPeer(ctx.ownerId, str(input.peer));
      if ('error' in peer) return { ok: false, error: peer.error };
      const code = await makeOutboundToken(ctx.ownerId, peer.id);
      if (!code) return { ok: false, error: 'The link is gone: see `peer_list`.' };
      return {
        ok: true,
        output: { peer: { id: peer.id, name: peer.displayName }, code, next: GIVE_CODE },
      };
    } catch (err) {
      return toolError(err, 'peer_rotate');
    }
  },
};

const peer_unlink: BuiltinToolDef = {
  slug: 'peer_unlink',
  mcpOnly: true,
  policy: { ...LINK_POLICY, scope: { area: 'connectors', systemWhole: true }, riskClass: 'delete' },
  name: 'Remove a linked box',
  description:
    'Remove a link: both directions stop, its shares go, and every workspace here that reads from it stops reading. It cannot be undone; link again with `peer_link`. The login it acted as stays (`actsAs` in the answer): take a box login out of its workspaces with `workspace_user_set`. The other box keeps its half until it runs `peer_unlink` too. To stop a link for now use `peer_update` with `enabled: false`.',
  inputSchema: { type: 'object', properties: { peer: PEER }, required: ['peer'] },
  handler: async (input, ctx): Promise<ToolHandlerResult> => {
    try {
      const peer = await findPeer(ctx.ownerId, str(input.peer));
      if ('error' in peer) return { ok: false, error: peer.error };
      if (!(await deletePeer(ctx.ownerId, peer.id))) {
        return { ok: false, error: 'The link is gone already: see `peer_list`.' };
      }
      return {
        ok: true,
        output: {
          unlinked: { id: peer.id, name: peer.displayName },
          actsAs: peer.actsAsLoginId,
        },
      };
    } catch (err) {
      return toolError(err, 'peer_unlink');
    }
  },
};

/** What the workspace definers refuse, in words. */
const RESOURCE_REFUSALS: Readonly<Record<string, string>> = {
  not_found: 'No such workspace here: find its id with `workspaces_list`.',
  resources_admin_only: "Only a System user can change a workspace's linked boxes.",
  archived: 'This workspace is archived.',
  no_peer: 'The link is gone: see `peer_list`.',
};

const workspace_resource_set: BuiltinToolDef = {
  slug: 'workspace_resource_set',
  mcpOnly: true,
  policy: {
    matrix: { none: 'names no item: a workspace resource, by the workspace definers' },
    effect: 'write',
    spends: 'none',
    scope: { area: 'connectors' },
    peerRisky: true,
    idempotent: true,
    recipe: { step: 'forbidden' },
    clientSourced: CS.always('changes what the people of a workspace read'),
  },
  name: 'Set which linked boxes a workspace reads',
  description:
    'Put a linked box on a workspace, or take it off (Settings > Workspaces, Reads from boxes). The people of that workspace then read what the other box shares with this one, live and read only, under Shared. `on: true` adds, `on: false` removes; the same place already is ok (`changed: false`). Everyone in the workspace gets it, so pick one whose people may all read it. Workspace ids are in `workspaces_list`, links in `peer_list`. To put a login in a workspace use `workspace_user_set`.',
  inputSchema: {
    type: 'object',
    properties: {
      workspace: { type: 'string', description: "The workspace's id, from `workspaces_list`." },
      kind: { type: 'string', enum: ['peer'], description: 'peer: a linked box.' },
      ref: PEER,
      on: { type: 'boolean', description: 'true: the workspace reads it. false: it stops.' },
    },
    required: ['workspace', 'kind', 'ref', 'on'],
  },
  handler: async (input, ctx): Promise<ToolHandlerResult> => {
    const on = boolOpt(input.on);
    if (!isUuid(input.workspace) || input.kind !== 'peer' || on === undefined) {
      return {
        ok: false,
        error:
          "`workspace` must be an id from `workspaces_list`, `kind` must be 'peer', and `on` must be true or false.",
      };
    }
    const ws = String(input.workspace).toLowerCase();
    try {
      const peer = await areaSystem('connectors', () => findPeer(ctx.ownerId, str(input.ref)));
      if ('error' in peer) return { ok: false, error: peer.error };
      const answer = (changed: boolean): ToolHandlerResult => ({
        ok: true,
        output: { workspace: ws, box: { id: peer.id, name: peer.displayName }, on, changed },
      });
      try {
        await runWorkspaceDefiner(
          ownerSurfaceLoginId(ctx.surface) ?? ctx.ownerId,
          on
            ? sql`select "public"."mantle_ws_resource_add"(${ctx.ownerId}::uuid, ${ws}::uuid, 'peer', ${peer.id}, false)`
            : sql`select "public"."mantle_ws_resource_remove"(${ctx.ownerId}::uuid, ${ws}::uuid, 'peer', ${peer.id})`,
        );
      } catch (err) {
        const code = definerCode(err);
        if (code === 'peer_exists' || code === 'connector_not_on') return answer(false);
        const said = code ? RESOURCE_REFUSALS[code] : undefined;
        if (said) return { ok: false, error: said };
        throw err;
      }
      return answer(true);
    } catch (err) {
      return toolError(err, 'workspace_resource_set');
    }
  },
};

export const PEER_LINK_TOOLS: readonly BuiltinToolDef[] = [
  peer_link,
  peer_update,
  peer_rotate,
  peer_unlink,
  workspace_resource_set,
];
