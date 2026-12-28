/**
 * `workspaces_list`: the workspaces the caller
 * reads, each with whether the caller is a Moderator there. On the one MCP
 * surface every login has, it is how a client finds the `workspace` a create
 * may name (a create may name only a workspace its caller moderates).
 *
 * In a user's scope (an MCP call) the answer is the scope itself: the
 * workspaces it reads and the ones it moderates. Outside one (system work)
 * it is the login's own user rows.
 */
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import {
  db,
  liveWorkspace,
  nodeAliasReadBy,
  nodeAliasScopeReads,
  workspaces,
  workspaceUsers,
} from '@mantle/db';
import { TREE_KIND_SPECS, type TreeKind } from '@mantle/client-types/tree';
import { currentWorkspaceScope } from '@mantle/db/viewer';

import type { BuiltinToolDef } from './types';
import { listsSecrets, ownerSurfaceLoginId } from './surface';
import { toolError } from './errors';

/** One workspace as workspaces_list answers it. */
export type WorkspaceListRow = {
  id: string;
  name: string;
  description: string;
  /** The Admin workspace (the brain's settings, users and assistants). */
  admin: boolean;
  /** The caller is a Moderator here: it may create items in it and edit
   *  what it holds. */
  moderator: boolean;
  /** Asked with `contents`: how many items of each tree kind it reads; a
   *  kind with none is left out. */
  items?: Partial<Record<TreeKind, number>>;
};

/** The kinds `contents` counts: those `tree_folder_items` lists. */
const KIND_OF_TYPE = new Map(
  Object.values(TREE_KIND_SPECS).map((s) => [s.nodeType, s.kind] as const),
);

/** How many items of each tree kind each of `ids` (workspaces of the caller)
 *  reads. The row rules answer, so an item the caller does not read is not
 *  counted. */
async function contentsOf(
  ownerId: string,
  ids: readonly string[],
  secrets: boolean,
): Promise<Map<string, NonNullable<WorkspaceListRow['items']>>> {
  const out = new Map(ids.map((id) => [id, {} as NonNullable<WorkspaceListRow['items']>]));
  if (ids.length === 0) return out;
  const types = [...KIND_OF_TYPE].flatMap(([t, k]) => (secrets || k !== 'secrets' ? [t] : []));
  const rows = (await db.execute(sql`
    select w.id::text as id, n.type::text as type, count(*)::int as n
      from workspaces w join nodes n on ${nodeAliasReadBy(sql`w.id`, 'n')}
     where w.id = any(${`{${ids.join(',')}}`}::uuid[]) and n.owner_id = ${ownerId}
       and n.type::text = any(${`{${types.join(',')}}`}::text[])
       and ${nodeAliasScopeReads('n')}
     group by 1, 2`)) as unknown as { id: string; type: string; n: number }[];
  for (const r of rows) {
    const kind = KIND_OF_TYPE.get(r.type);
    if (kind) out.get(r.id)![kind] = Number(r.n);
  }
  return out;
}

export const workspaces_list: BuiltinToolDef = {
  slug: 'workspaces_list',
  policy: { effect: 'read', spends: 'none', scope: 'any' },
  mcpOnly: true,
  name: 'List my workspaces',
  description:
    "The workspaces you read, each with `moderator` (you may create in it and edit what it holds) and `admin` (the Admin workspace). Pass a workspace's id or name as `workspace` to a create tool (`note_create`, `page_create`, `table_create`, `app_create`, …) to put the new item there; it must be one you moderate. Without it a create lands by the usual rule (the folder's workspace, else your own private one) and the reply says where. `contents: true` adds how many items of each kind each one reads.",
  inputSchema: {
    type: 'object',
    properties: {
      contents: { type: 'boolean', description: 'Also count the items of each kind.' },
    },
  },
  handler: async (input, ctx) => {
    try {
      const scope = currentWorkspaceScope();
      let rows: WorkspaceListRow[];
      if (scope) {
        const mod = new Set(scope.modWs);
        const found = scope.ws.length
          ? await db
              .select({
                id: workspaces.id,
                name: workspaces.name,
                description: workspaces.description,
                admin: workspaces.isAdmin,
              })
              .from(workspaces)
              .where(and(inArray(workspaces.id, [...scope.ws]), liveWorkspace()))
              .orderBy(asc(workspaces.name))
          : [];
        rows = found.map((w) => ({ ...w, moderator: mod.has(w.id) }));
      } else {
        const loginId = ownerSurfaceLoginId(ctx.surface) ?? ctx.ownerId;
        rows = await db
          .select({
            id: workspaces.id,
            name: workspaces.name,
            description: workspaces.description,
            admin: workspaces.isAdmin,
            moderator: workspaceUsers.moderator,
          })
          .from(workspaceUsers)
          .innerJoin(workspaces, eq(workspaces.id, workspaceUsers.workspaceId))
          .where(
            and(
              eq(workspaceUsers.loginId, loginId),
              eq(workspaces.ownerId, ctx.ownerId),
              liveWorkspace(),
            ),
          )
          .orderBy(asc(workspaces.name));
      }
      if (input.contents === true) {
        const items = await contentsOf(
          ctx.ownerId,
          rows.map((w) => w.id),
          listsSecrets(ctx.surface),
        );
        rows = rows.map((w) => ({ ...w, items: items.get(w.id) ?? {} }));
      }
      return { ok: true, output: { workspaces: rows } };
    } catch (err) {
      return toolError(err, 'workspaces_list');
    }
  },
};

export const WORKSPACE_TOOLS: readonly BuiltinToolDef[] = [workspaces_list];
