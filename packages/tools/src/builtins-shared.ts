/**
 * The shared workspaces of linked boxes, for an agent: list them, search
 * them, read one item (docs/federation.md, "Shared workspaces"). The same
 * reads as the Shared screens, by the same reader and checks
 * (shared-read.ts): a user reaches the boxes their workspaces hold, and the
 * box itself decides what it shows. Live, nothing kept, untrusted.
 *
 * A linked box never reads through this one into a third: `peerRisky` for
 * one bound to the owner, and the refusal here for any other.
 */
import type { BuiltinToolDef, ToolHandlerContext } from './types';
import { numOpt, str, strOpt } from './coerce';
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

/** One read of each box, side by side: a box that does not answer says so
 *  in its own row and does not stop the others. */
function askEach(
  ctx: ToolHandlerContext,
  boxes: SharedBox[],
  tool: string,
  args: Record<string, unknown>,
  ws?: string,
) {
  return Promise.all(
    boxes.map(async (b) => {
      const res = await sharedRead(ctx.ownerId, b.id, tool, args, { ws }).catch((err) =>
        toolError(err, tool, `${b.name}: `),
      );
      return { box: b, res };
    }),
  );
}

const shared_list: BuiltinToolDef = {
  slug: 'shared_list',
  policy: POLICY,
  name: 'List shared workspaces',
  description:
    'The workspaces other linked boxes (memory cores) share with the user, read live from each box: the box, its address and its workspaces (id, name, description). Use it when the user asks for something from another site or team, or when `search` here finds nothing. Then `shared_search` finds items in them and `shared_read` reads one.',
  inputSchema: { type: 'object', properties: {} },
  handler: async (_input, ctx) => {
    const found = await boxesFor(ctx);
    if ('error' in found) return { ok: false, error: found.error };
    const rows = await askEach(ctx, found.boxes, 'workspaces_list', {});
    return {
      ok: true,
      output: {
        boxes: rows.map(({ box, res }) => ({
          id: box.id,
          name: box.name,
          url: box.url,
          ...(res.ok
            ? { workspaces: (res.output as { workspaces?: unknown } | null)?.workspaces ?? [] }
            : { error: res.error }),
        })),
      },
      untrusted: true,
    };
  },
};

const shared_search: BuiltinToolDef = {
  slug: 'shared_search',
  policy: POLICY,
  name: 'Search shared workspaces',
  description:
    "Find items (files, pages, notes) by meaning in the workspaces other linked boxes share with the user. Each box searches its own index, live, so the hits stay in one list per box. Without `box` it asks every shared box. Returns each hit's id, title and summary: read one with `shared_read`. `search` covers this memory core only.",
  inputSchema: {
    type: 'object',
    properties: {
      q: { type: 'string', maxLength: 500, description: 'The search text.' },
      box: BOX,
      workspace: WORKSPACE,
      type: { type: 'string', description: "One kind only: 'file', 'page' or 'note'." },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: 50,
        default: 10,
        description: 'The most hits per box.',
      },
    },
    required: ['q'],
  },
  handler: async (input, ctx) => {
    const q = str(input.q).trim();
    if (!q) return { ok: false, error: 'q is required: the search text.' };
    const ws = strOpt(input.workspace);
    if (ws && !strOpt(input.box)) {
      return { ok: false, error: '`workspace` needs its `box`, both from `shared_list`.' };
    }
    const found = await boxesFor(ctx, strOpt(input.box));
    if ('error' in found) return { ok: false, error: found.error };
    const type = strOpt(input.type);
    const args = { q, limit: numOpt(input.limit) ?? 10, ...(type ? { type } : {}) };
    const rows = await askEach(ctx, found.boxes, 'search', args, ws);
    return {
      ok: true,
      output: {
        boxes: rows.map(({ box, res }) => ({
          id: box.id,
          name: box.name,
          ...(res.ok ? { hits: res.output } : { error: res.error }),
        })),
      },
      untrusted: true,
    };
  },
};

const shared_read: BuiltinToolDef = {
  slug: 'shared_read',
  policy: POLICY,
  name: 'Read a shared workspace',
  description: `Run one read on a linked box, in the workspaces it shares with the user. \`tool\` is one of: ${SHARED_READ_TOOLS.join(', ')}; \`args\` are that tool's own arguments, as here. Examples: tool 'page_get' with {"id": "…"}; 'file_read' with {"id": "…"} for a file's text; 'folder_list' with {"tree": true}. Ids are that box's own, from \`shared_search\` or a list. Read only.`,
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

export const SHARED_TOOLS: readonly BuiltinToolDef[] = [shared_list, shared_search, shared_read];
