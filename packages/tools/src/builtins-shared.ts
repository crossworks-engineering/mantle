/**
 * The shared workspaces of linked boxes, for an agent: list them, read one
 * item (docs/federation.md, "Shared workspaces"). `search_nodes` and
 * `search_chunks` search them (shared-search.ts). The same
 * reads as the Shared screens, by the same reader and checks
 * (shared-read.ts): a user reaches the boxes their workspaces hold, and the
 * box itself decides what it shows. Live, nothing kept, untrusted.
 *
 * A linked box never reads through this one into a third: `peerRisky` for
 * one bound to the owner, and the refusal here for any other.
 */
import type { BuiltinToolDef, ToolHandlerContext } from './types';
import { str, strOpt } from './coerce';
import { toolError } from './errors';
import {
  SHARED_READ_TOOLS,
  type SharedBox,
  isSharedReadTool,
  sharedBoxes,
  sharedRead,
} from './shared-read';
import { keyOrPeerVia } from './surface';

const POLICY = {
  effect: 'read',
  spends: 'none',
  scope: 'any',
  outside: { via: 'peer', untrusted: true },
  peerRisky: true,
  // An app could copy what it reads into its database, which others read.
  memberApp: 'refused',
} as const;

export const PEER_REFUSED =
  'shared workspaces are read by the users of this memory core, not by a box.';

const BOX = {
  type: 'string',
  description: "The box's id or name, from `shared_list`.",
} as const;
const WORKSPACE = {
  type: 'string',
  description: "The shared workspace's id, from `shared_list`: read that one only.",
} as const;

/** The boxes the caller reads, the one `ref` names, or why there is none. */
export async function boxesFor(
  ctx: ToolHandlerContext,
  ref?: string,
): Promise<{ boxes: SharedBox[] } | { error: string }> {
  if (keyOrPeerVia(ctx) === 'federation') return { error: PEER_REFUSED };
  const all = await sharedBoxes(ctx.ownerId);
  if (!ref) return { boxes: all };
  const want = ref.trim().toLowerCase();
  const boxes = all.filter((b) => b.id === want || b.name.toLowerCase() === want);
  if (boxes.length === 1) return { boxes };
  return {
    error: boxes.length
      ? `more than one box is named '${ref}': pass its id from \`shared_list\`.`
      : `shared box '${ref}' not found: see \`shared_list\`.`,
  };
}

const shared_list: BuiltinToolDef = {
  slug: 'shared_list',
  policy: POLICY,
  name: 'List shared workspaces',
  description:
    'The workspaces other linked boxes (memory cores) share with the user, read live from each box: the box, its address and its workspaces (id, name, description). The search tools search them too, beside this memory core: use this to see what is shared, then `shared_read` to list or read.',
  inputSchema: { type: 'object', properties: {} },
  handler: async (_input, ctx) => {
    const found = await boxesFor(ctx);
    if ('error' in found) return { ok: false, error: found.error };
    // Side by side: a box that does not answer says so in its own row.
    const boxes = await Promise.all(
      found.boxes.map(async ({ id, name, url }) => {
        const res = await sharedRead(ctx.ownerId, id, 'workspaces_list', {}).catch((err) =>
          toolError(err, 'shared_list', `${name}: `),
        );
        const said = res.ok
          ? { workspaces: (res.output as { workspaces?: unknown } | null)?.workspaces ?? [] }
          : { error: res.error };
        return { id, name, url, ...said };
      }),
    );
    return { ok: true, output: { boxes }, untrusted: true };
  },
};

const shared_read: BuiltinToolDef = {
  slug: 'shared_read',
  policy: POLICY,
  name: 'Read a shared workspace',
  description: `Run one read on a linked box, in the workspaces it shares with the user. \`tool\` is one of: ${SHARED_READ_TOOLS.join(', ')}; \`args\` are that tool's own arguments, as here. Examples: tool 'page_get' with {"id": "…"}; 'file_read' with {"id": "…"} for a file's text; 'folder_list' with {"tree": true}. To read on from a search hit with \`shared\`: its \`box_id\` as \`box\`, then 'read_section' with {"node_id": "…", "heading": "…"}. Ids are that box's own. Read only.`,
  inputSchema: {
    type: 'object',
    properties: {
      box: BOX,
      workspace: WORKSPACE,
      tool: { type: 'string', enum: [...SHARED_READ_TOOLS], description: 'The read to run.' },
      args: {
        type: 'object',
        additionalProperties: true,
        description: "The read's arguments.",
      },
    },
    required: ['box', 'tool'],
  },
  handler: async (input, ctx) => {
    const tool = str(input.tool).trim();
    if (!isSharedReadTool(tool)) {
      return { ok: false, error: `tool must be one of: ${SHARED_READ_TOOLS.join(', ')}.` };
    }
    const ref = strOpt(input.box);
    if (!ref) return { ok: false, error: 'box is required: an id or name from `shared_list`.' };
    const found = await boxesFor(ctx, ref);
    if ('error' in found) return { ok: false, error: found.error };
    const args =
      input.args && typeof input.args === 'object' && !Array.isArray(input.args)
        ? (input.args as Record<string, unknown>)
        : {};
    return sharedRead(ctx.ownerId, found.boxes[0]!.id, tool, args, {
      ws: strOpt(input.workspace),
    });
  },
};

export const SHARED_TOOLS: readonly BuiltinToolDef[] = [shared_list, shared_read];
