/**
 * Folder builtins for every kind whose folders are rows only (the item tree,
 * docs/folder-tree.md): notes, draw, tables, formulas, tasks, events, contacts
 * and secrets. One set for all of them, told apart by `kind`; Files keeps its
 * own folder_* tools, whose folders are real directories. Apps use this set
 * too.
 *
 * The same rules as the screens: TREE_MAX_DEPTH folder levels at most, names unique
 * per folder, a rename or move carries everything inside, deleting a folder
 * moves what it held up to its parent. System folders (Auto-filed) keep their
 * names and places.
 *
 * Owner only: a member's or client's turn is refused. The brain is the trust
 * boundary, so they sit in each kind's tool group rather than being split per
 * kind.
 */
import {
  FOLDER_SHARE_GONE,
  TreeError,
  createTreeFolder,
  deleteTreeFolder,
  listTreeFolders,
  listTreeTags,
  loadTreeFolder,
  moveTreeItems,
  notifyTreeChanged,
  placeTreeItem,
  searchTree,
  updateTreeFolder,
  type TreeFolderPatch,
} from '@mantle/content/tree';
import {
  TREE_KIND_SPECS,
  TREE_MAX_DEPTH,
  TREE_PAGE_MAX,
  TREE_PAGE_SIZE,
  TREE_SEARCH_MAX,
  TREE_SORTS,
  TREE_TAG_MAX,
  isTreeSort,
  type TreeKind,
} from '@mantle/client-types/tree';
import { UUID_RE } from '@mantle/std';
import { treeKindsBy, type ItemKind } from '@mantle/client-types/kinds';
import { APP_TINTS, isAppTint, type AppTint } from '@mantle/client-types/app-nav';
import { projectAppIcon } from '@mantle/content-core/app-nav';
import type { BuiltinToolDef, ToolHandlerContext, ToolHandlerResult } from './types';
import { str, strArr } from './coerce';

import { isOwnerSurface, listsSecrets, OWNER_ONLY_ERROR } from './surface';
import { CONFIRM_INPUT, visibilityRefusal } from './visibility-refusal';
import { movedAppToolWarnings } from './app-tool-level';
import { CS } from './client-sourced-rule';
import { toolError } from './errors';

/** The kinds these tools serve: every tree kind the brain serves (the kind
 *  registry's `tree.liveOrder`, as TREE_LIVE_KINDS) but Files, which use the
 *  folder_* tools. Recall maps are rows too (a map is a `recall` node filed
 *  by path): no other tool makes a Recall folder, and recall_map_create
 *  files into one. */
export const TREE_TOOL_KINDS = treeKindsBy('liveOrder').filter(
  (k): k is Exclude<TreeKind, 'files'> => k !== 'files',
) as unknown as readonly [Exclude<TreeKind, 'files'>, ...Exclude<TreeKind, 'files'>[]];
type TreeToolKind = (typeof TREE_TOOL_KINDS)[number];

const KIND_PROP = {
  type: 'string',
  enum: TREE_TOOL_KINDS,
  description:
    "Which kind's folders: notes, pages, draw, tables, formulas, tasks, events, contacts, secrets, apps, recall (Recall maps) or present (Present canvases). Files use the folder_* tools.",
} as const;

const FOLDER_ID_PROP = {
  type: 'string',
  format: 'uuid',
  description: "The folder's id, from `tree_folders`.",
} as const;

function kindOf(input: Record<string, unknown>): TreeToolKind | null {
  const k = str(input.kind);
  return (TREE_TOOL_KINDS as readonly string[]).includes(k ?? '') ? (k as TreeToolKind) : null;
}

/** `null`, a missing field or '' mean the top level; anything else is an id. */
function parentOf(v: unknown): string | null {
  const s = typeof v === 'string' ? v.trim() : '';
  return s ? s : null;
}

/** The look fields of a folder call: an emoji or `lucide:<name>`, and a
 *  tint in APP_TINTS. Left out = untouched (undefined); null or an empty
 *  string = clear (null). A wrong value is the error to answer with. */
function lookOf(
  input: Record<string, unknown>,
): { icon?: string | null; color?: AppTint | null } | { error: string } {
  const out: { icon?: string | null; color?: AppTint | null } = {};
  if ('icon' in input) {
    const icon = str(input.icon).trim();
    if (input.icon === null || !icon) out.icon = null;
    else if (projectAppIcon(icon) === undefined) {
      return { error: 'icon must be an emoji or lucide:<name>' };
    } else out.icon = icon;
  }
  if ('color' in input) {
    const color = str(input.color).trim();
    if (input.color === null || !color) out.color = null;
    else if (!isAppTint(color)) {
      return { error: `color must be one of ${APP_TINTS.join(', ')}` };
    } else out.color = color;
  }
  return out;
}

const NO_SECRETS_ERROR = 'No tool lists secrets. A person sees them on the Secrets screen.';

/** The checks every call shares, then the work. */
async function run(
  input: Record<string, unknown>,
  ctx: ToolHandlerContext,
  work: (kind: TreeToolKind) => Promise<ToolHandlerResult>,
): Promise<ToolHandlerResult> {
  if (!isOwnerSurface(ctx.surface)) return { ok: false, error: OWNER_ONLY_ERROR };
  const kind = kindOf(input);
  if (!kind) return { ok: false, error: `kind must be one of ${TREE_TOOL_KINDS.join(', ')}` };
  try {
    return await work(kind);
  } catch (err) {
    if (err instanceof TreeError) return { ok: false, error: err.message };
    const refusal = visibilityRefusal(err);
    if (refusal) return { ok: false, error: refusal };
    return toolError(err, 'tree');
  }
}

export const tree_folders: BuiltinToolDef = {
  slug: 'tree_folders',
  policy: { effect: 'read', spends: 'none', scope: 'any' },
  ownerOnly: true,
  name: 'List folders of a kind',
  description:
    `Every folder of one kind (notes, tasks, ...), in tree order: id, name, path, parent_id, depth (1 to ${TREE_MAX_DEPTH}), how many items and subfolders it holds, and whether it is a system folder (made by Mantle; its name and place are fixed). ` +
    'Items not in any folder sit at the top level, unsorted. To file items use `tree_item_move`; to make, rename or move folders use `tree_folder_create` and `tree_folder_update`.',
  inputSchema: {
    type: 'object',
    properties: { kind: KIND_PROP },
    required: ['kind'],
  },
  handler: (input, ctx) =>
    run(input, ctx, async (kind) => {
      const folders = await listTreeFolders(ctx.ownerId, kind);
      ctx.step?.setOutput({ kind, count: folders.length });
      return {
        ok: true,
        output: folders.map((f) => ({
          id: f.id,
          name: f.name,
          path: f.path,
          parent_id: f.parentId,
          depth: f.depth,
          items: f.itemCount,
          subfolders: f.folderCount,
          ...(f.system ? { system: true } : {}),
        })),
      };
    }),
};

/** The kinds `tree_folder_items` lists, Files too. Secrets are listed for a
 *  linked box that may reveal them (`listsSecrets`) and no other caller. */
const TREE_ITEM_KINDS = treeKindsBy('liveOrder') as TreeKind[];

/**
 * The item tree as the screens read it (GET /api/tree/:kind, /search and
 * /tags), for a caller with no screen of ours: a linked box draws a shared
 * workspace's lists with it (docs/federation.md). Such a caller reads no name
 * of a folder it does not read, so what sits in one is listed at the top
 * (loadTreeFolder `lift`).
 */
export const tree_folder_items: BuiltinToolDef = {
  slug: 'tree_folder_items',
  policy: {
    matrix: { action: 'read', param: 'folder_id', kinds: ['branch'] },
    effect: 'read',
    spends: 'none',
    scope: 'any',
  },
  mcpOnly: true,
  ownerOnly: true,
  preconditions: [
    { kind: 'node_exists', param: 'folder_id', nodeType: 'branch', lookup: 'tree_folders' },
  ],
  name: 'List the items of a folder',
  description:
    'The items of one kind as its screen lists them, a page at a time (pass the nextCursor of a reply as `cursor`). `view`: `folder` (default) gives one folder: its subfolders and its items, by `sort`; no `folder_id` is the top level. `names` gives every item by name, with the folders it sits in: narrow it with `q` (part of the name), `tag` or `ids`. `tags` gives the tags in use, most used first. An item whose folder you do not read is at the top level. To find items by what they say use `search`.',
  inputSchema: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: TREE_ITEM_KINDS, description: 'Which kind of items.' },
      view: {
        type: 'string',
        enum: ['folder', 'names', 'tags'],
        description: 'One folder, every item by name, or the tags in use.',
      },
      folder_id: { type: 'string', format: 'uuid', description: 'The folder to open.' },
      sort: { type: 'string', enum: TREE_SORTS, description: "The folder's order." },
      q: { type: 'string', maxLength: TREE_SEARCH_MAX, description: 'Part of the name.' },
      tag: { type: 'string', maxLength: TREE_TAG_MAX, description: 'Only items with this tag.' },
      ids: {
        type: 'array',
        items: { type: 'string', format: 'uuid' },
        maxItems: TREE_PAGE_MAX,
        description: 'Only these items.',
      },
      cursor: { type: 'string', maxLength: 500, description: 'Where the next page starts.' },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: TREE_PAGE_MAX,
        description: `Items a page (default ${TREE_PAGE_SIZE}).`,
      },
    },
    required: ['kind'],
  },
  handler: async (input, ctx) => {
    if (!isOwnerSurface(ctx.surface)) return { ok: false, error: OWNER_ONLY_ERROR };
    const kind = TREE_ITEM_KINDS.find((k) => k === input.kind);
    if (!kind) return { ok: false, error: `kind must be one of ${TREE_ITEM_KINDS.join(', ')}` };
    if (kind === 'secrets' && !listsSecrets(ctx.surface)) {
      return { ok: false, error: NO_SECRETS_ERROR };
    }
    const page = {
      cursor: str(input.cursor) || null,
      limit: typeof input.limit === 'number' ? input.limit : undefined,
    };
    try {
      if (input.view === 'tags') {
        return { ok: true, output: await listTreeTags(ctx.ownerId, kind) };
      }
      if (input.view === 'names') {
        const ids = Array.isArray(input.ids) ? strArr(input.ids) : undefined;
        if (ids?.some((id) => !UUID_RE.test(id))) return { ok: false, error: 'ids: item ids' };
        const found = await searchTree(ctx.ownerId, kind, str(input.q), {
          ...page,
          tag: str(input.tag) || undefined,
          ids,
        });
        return { ok: true, output: found };
      }
      const found = await loadTreeFolder(ctx.ownerId, kind, {
        ...page,
        folderId: str(input.folder_id) || null,
        sort: isTreeSort(input.sort) ? input.sort : undefined,
        lift: true,
      });
      if (!found) return { ok: false, error: 'folder not found' };
      return { ok: true, output: found };
    } catch (err) {
      return toolError(err, 'tree_folder_items');
    }
  },
};

export const tree_folder_create: BuiltinToolDef = {
  slug: 'tree_folder_create',
  usageTier: 2,
  policy: {
    matrix: { action: 'create', param: 'parent_id', kinds: ['branch'] },
    // Audit only: the row names it (the queue asks nothing of it).
    itemArgs: [{ param: 'parent_id', least: 'none' }],
    effect: 'write',
    spends: 'none',
    scope: 'any',
    creates: 'branch',
    clientSourced: CS.creates('parent_id'),
  },
  ownerOnly: true,
  preconditions: [
    { kind: 'node_exists', param: 'parent_id', nodeType: 'branch', lookup: 'tree_folders' },
  ],
  name: 'Create a folder',
  description: `Create a folder for one kind (notes, tasks, ...), at the top level or inside \`parent_id\`, with an icon and a colour when asked for. Folders nest at most ${TREE_MAX_DEPTH} deep, and a name must be unique in its folder (case and punctuation do not count). Returns the folder.`,
  inputSchema: {
    type: 'object',
    properties: {
      kind: KIND_PROP,
      name: { type: 'string', minLength: 1, maxLength: 120, description: 'the name people see' },
      parent_id: {
        type: ['string', 'null'],
        description:
          'the folder to create it in, from `tree_folders`; omit or null for the top level',
      },
      icon: {
        type: 'string',
        description: 'an emoji, or `lucide:<name>` (kebab-case); omit for the default folder glyph',
      },
      color: {
        type: 'string',
        enum: [...APP_TINTS],
        description: 'the tile colour; omit for none',
      },
    },
    required: ['kind', 'name'],
  },
  handler: (input, ctx) =>
    run(input, ctx, async (kind) => {
      const name = str(input.name);
      if (!name) return { ok: false, error: 'name required' };
      const look = lookOf(input);
      if ('error' in look) return { ok: false, error: look.error };
      const folder = await createTreeFolder(ctx.ownerId, kind, {
        parentId: parentOf(input.parent_id),
        name,
        ...(look.icon ? { icon: look.icon } : {}),
        ...(look.color ? { color: look.color } : {}),
      });
      await notifyTreeChanged(ctx.ownerId, kind);
      ctx.step?.setOutput({ kind, folderId: folder.id, path: folder.path });
      return { ok: true, output: folder };
    }),
};

export const tree_folder_update: BuiltinToolDef = {
  slug: 'tree_folder_update',
  policy: {
    matrix: { action: 'edit', param: 'folder_id', kinds: ['branch'] },
    effect: 'write',
    spends: 'none',
    scope: 'any',
    itemArgs: [
      // An `after` alone asks the folder's read only (the order right is of
      // the folder that holds it): the queue asks no more, and the run's own
      // checks refuse a rename, a look or a move without edit or manage.
      { param: 'folder_id', least: 'read' },
      { param: 'parent_id', least: 'none' },
      { param: 'after', least: 'read' },
    ],
    clientSourced: CS.onNodes('folder_id', 'parent_id'),
  },
  ownerOnly: true,
  name: 'Rename, move, restyle or reorder a folder',
  description:
    'Rename a folder (`name`), move it under another folder (`parent_id`; null for the top level), change its icon or colour (`icon`, `color`; null clears), put it in order among its sibling folders (`after`: the folder it follows; null for first), or any of these together. The order is one for everyone: it needs Write on the folder that holds it (an Admin at the top level). Everything inside comes along on a move. Refused for a system folder, a move into itself, a move that would nest deeper than ' +
    `${TREE_MAX_DEPTH} levels, and a name already taken where it lands.`,
  preconditions: [
    { kind: 'node_exists', param: 'folder_id', nodeType: 'branch', lookup: 'tree_folders' },
    { kind: 'node_exists', param: 'parent_id', nodeType: 'branch', lookup: 'tree_folders' },
  ],
  inputSchema: {
    type: 'object',
    properties: {
      kind: KIND_PROP,
      folder_id: FOLDER_ID_PROP,
      name: { type: 'string', minLength: 1, maxLength: 120, description: 'the new name' },
      parent_id: {
        type: ['string', 'null'],
        description:
          'move it into this folder; null for the top level; omit to leave it where it is',
      },
      icon: {
        type: ['string', 'null'],
        description: 'an emoji, or `lucide:<name>` (kebab-case); null for the default glyph',
      },
      color: {
        type: ['string', 'null'],
        enum: [...APP_TINTS, null],
        description: 'the tile colour; null for none',
      },
      after: {
        type: ['string', 'null'],
        description:
          'the sibling folder to place it right after (an id from `tree_folders`); null to place it first; omit to leave its place',
      },
      confirm: CONFIRM_INPUT,
    },
    required: ['kind', 'folder_id'],
  },
  handler: (input, ctx) =>
    run(input, ctx, async (kind) => {
      const folderId = str(input.folder_id);
      if (!folderId) return { ok: false, error: 'folder_id required' };
      // A folder is shared by a grant, never by this tool.
      if ('share' in input) return { ok: false, error: FOLDER_SHARE_GONE };
      const patch: TreeFolderPatch = {};
      const name = str(input.name);
      if (name) patch.name = name;
      if ('parent_id' in input) patch.parentId = parentOf(input.parent_id);
      const look = lookOf(input);
      if ('error' in look) return { ok: false, error: look.error };
      if (look.icon !== undefined) patch.icon = look.icon;
      if (look.color !== undefined) patch.color = look.color;
      if ('after' in input) patch.after = parentOf(input.after);
      if (Object.keys(patch).length === 0) {
        return {
          ok: false,
          error: 'pass `name`, `parent_id`, `icon`, `color` or `after` (any of them)',
        };
      }
      const folder = await updateTreeFolder(ctx.ownerId, kind, folderId, patch, {
        confirm: input.confirm === true,
      });
      await notifyTreeChanged(ctx.ownerId, kind);
      ctx.step?.setOutput({ kind, folderId, path: folder.path });
      return { ok: true, output: folder };
    }),
};

export const tree_item_move: BuiltinToolDef = {
  slug: 'tree_item_move',
  usageTier: 2,
  policy: {
    // The guide's move (H to T): the destination folder's home is T. The
    // kinds a tree files (a folder is moved with tree_folder_update).
    matrix: {
      action: 'move',
      param: 'item_ids',
      kinds: Object.values(TREE_KIND_SPECS).map((t) => t.nodeType as ItemKind),
    },
    effect: 'write',
    spends: 'none',
    scope: 'any',
    itemArgs: [{ param: 'item_ids' }, { param: 'folder_id', least: 'none' }],
    clientSourced: CS.onNodes('item_ids', 'folder_id'),
  },
  ownerOnly: true,
  preconditions: [
    { kind: 'node_exists', param: 'folder_id', nodeType: 'branch', lookup: 'tree_folders' },
  ],
  name: 'File items into a folder',
  description:
    'Move items of one kind (note, task, table, ... ids) into a folder (`folder_id` from `tree_folders`), or to the top level with null. Only where the item sits changes: its content, level and last-changed date stay. Each item moves on its own; the result lists any that could not.',
  inputSchema: {
    type: 'object',
    properties: {
      kind: KIND_PROP,
      item_ids: {
        type: 'array',
        items: { type: 'string', format: 'uuid' },
        minItems: 1,
        maxItems: 200,
        description: 'the items to move, all of this kind',
      },
      folder_id: {
        type: ['string', 'null'],
        description: 'the destination folder; null for the top level',
      },
      confirm: CONFIRM_INPUT,
    },
    required: ['kind', 'item_ids', 'folder_id'],
  },
  handler: (input, ctx) =>
    run(input, ctx, async (kind) => {
      const ids = strArr(input.item_ids);
      if (!ids.length) return { ok: false, error: 'item_ids required' };
      const result = await moveTreeItems(ctx.ownerId, kind, ids, parentOf(input.folder_id), {
        confirm: input.confirm === true,
      });
      if (result.moved) await notifyTreeChanged(ctx.ownerId, kind);
      ctx.step?.setOutput({ kind, moved: result.moved, failed: result.failed.length });
      if (!result.moved && result.failed.length) {
        const noun = TREE_KIND_SPECS[kind].nodeType;
        return {
          ok: false,
          error: `nothing moved: ${result.failed[0]!.error} (each id must be a ${noun} of this memory core)`,
        };
      }
      // An app's folder can set the level it is used at (a client-shared
      // folder): say which declared tools its runs now refuse.
      if (kind === 'apps' && result.moved) {
        const failed = new Set(result.failed.map((f) => f.id));
        const warnings = await movedAppToolWarnings(
          ctx.ownerId,
          [...new Set(ids)].filter((id) => !failed.has(id)),
        );
        if (warnings.length) return { ok: true, output: { ...result, warnings } };
      }
      return { ok: true, output: result };
    }),
};

export const tree_folder_delete: BuiltinToolDef = {
  slug: 'tree_folder_delete',
  policy: {
    matrix: { action: 'delete', param: 'folder_id', kinds: ['branch'] },
    deletesItem: true,
    effect: 'write',
    spends: 'none',
    scope: 'any',
    itemArgs: [{ param: 'folder_id' }],
    clientSourced: CS.onNodes('folder_id'),
  },
  mcpOnly: true,
  ownerOnly: true,
  name: 'Delete a folder',
  description:
    'Delete a folder of one kind. What it holds (items and subfolders) moves up to its parent first; nothing inside is deleted. A subfolder whose name is already taken there merges into that folder (which keeps its name, look and share); items keep their titles. Refused for system folders.',
  preconditions: [
    { kind: 'node_exists', param: 'folder_id', nodeType: 'branch', lookup: 'tree_folders' },
  ],
  inputSchema: {
    type: 'object',
    properties: {
      kind: KIND_PROP,
      folder_id: FOLDER_ID_PROP,
      confirm: CONFIRM_INPUT,
    },
    required: ['kind', 'folder_id'],
  },
  handler: (input, ctx) =>
    run(input, ctx, async (kind) => {
      const folderId = str(input.folder_id);
      if (!folderId) return { ok: false, error: 'folder_id required' };
      await deleteTreeFolder(ctx.ownerId, kind, folderId, { confirm: input.confirm === true });
      await notifyTreeChanged(ctx.ownerId, kind);
      ctx.step?.setOutput({ kind, folderId });
      return {
        ok: true,
        output:
          'deleted; what it held moved up to its parent, merging into any folder of the same name there',
      };
    }),
};

export const tree_item_place: BuiltinToolDef = {
  slug: 'tree_item_place',
  policy: {
    matrix: {
      none: 'orders a folder: the right is Write on the folder that holds the item (an Admin scope at the top level), not a right of the item; placeTreeItem asks it',
    },
    effect: 'write',
    spends: 'none',
    scope: 'any',
    itemArgs: [
      { param: 'item_id', least: 'read' },
      { param: 'after', least: 'read' },
    ],
    clientSourced: CS.onNodes('item_id'),
  },
  ownerOnly: true,
  name: 'Put an item in order in its folder',
  description:
    "Put an item (a note, an app, a task, ... id) in its folder's custom order, right after another item of the same folder (`after`; null for first). The order is one for everyone and shows in the tree's Custom order: use it for stages, steps or any sequence the folder's items are worked in. Needs Write on the folder (an Admin at the top level). Only the item's place in the order changes: not its folder, content or last-changed date. To file it into another folder use `tree_item_move` first; to order folders use `tree_folder_update` with `after`.",
  inputSchema: {
    type: 'object',
    properties: {
      kind: KIND_PROP,
      item_id: { type: 'string', format: 'uuid', description: 'the item to place' },
      after: {
        type: ['string', 'null'],
        description: 'the item of the same folder it follows; null to place it first',
      },
    },
    required: ['kind', 'item_id', 'after'],
  },
  handler: (input, ctx) =>
    run(input, ctx, async (kind) => {
      const itemId = str(input.item_id);
      if (!itemId) return { ok: false, error: 'item_id required' };
      const after = parentOf(input.after);
      await placeTreeItem(ctx.ownerId, kind, itemId, after);
      await notifyTreeChanged(ctx.ownerId, kind);
      ctx.step?.setOutput({ kind, itemId, after });
      return { ok: true, output: after ? `placed after ${after}` : 'placed first' };
    }),
};

/** Offered to agents through each kind's tool group. */
export const TREE_TOOLS: BuiltinToolDef[] = [
  tree_folders,
  tree_folder_create,
  tree_folder_update,
  tree_item_move,
  tree_item_place,
];

/** Operator surface (MCP only), like Files' folder_delete. */
export const TREE_OPERATOR_TOOLS: BuiltinToolDef[] = [tree_folder_items, tree_folder_delete];
