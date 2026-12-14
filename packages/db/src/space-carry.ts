/**
 * Members' drafts ride along with the brain's folders (folder plan phase 5).
 *
 * A member's draft and a member's own folder are rows owned by the member's
 * personal space that carry a BRAIN folder path (`notes.clients.acme`). When
 * an admin renames, moves or deletes that brain folder, the space rows under
 * it must follow in the same transaction, or they would sit at a path no
 * brain folder has. One helper for every kind: the node-row folders
 * (content tree/node-ops) and the Files folders (files ops) both call it.
 * Member file bytes are keyed by id (MANTLE_SPACES_ROOT), never by path, so
 * nothing on disk moves.
 *
 * How a space row maps: `oldPath` becomes `newPath` and the rest of its path
 * follows. Then, per space:
 *   - a member folder whose new path is a folder that space already has
 *     (outside the moved subtree) merges into it: the duplicate row goes, its
 *     contents land in the existing folder by path;
 *   - with `lift` (the brain folder is being deleted, its contents move up),
 *     the member's own folder AT `oldPath` goes too, its contents lifted;
 *   - anything that would sit deeper than TREE_MAX_DEPTH folders is clamped:
 *     folders past the limit merge into the deepest allowed one, items land
 *     there. The admin's move was checked against the brain's own subtree;
 *     a member's private folders never block it.
 * Items keep their `updated_at`: filing is not editing.
 *
 * Files: a member's files and file folders never sit under `files` (every
 * brain file helper, the disk watcher and the extractor resolve that root);
 * they mirror it under `space_files` (brain `files.docs` is the member's
 * `space_files.docs`, see spaceFilesPath). A Files folder carries both.
 *
 * A no-op when `ownerId` is not a brain (a member reorganising its own
 * folders moves only its own rows).
 */
import { sql, type SQL } from 'drizzle-orm';
import { TREE_MAX_DEPTH } from '@mantle/client-types/tree';
import { onSpaceRows } from './gateway/heads';
import { type Db } from './gateway/handles';
import { nodes } from './schema/nodes';

/** The kind's root plus the folder levels the tree allows. */
const MAX_TREE_NLEVEL = TREE_MAX_DEPTH + 1;

/** The label a carry parks rows under between its two passes (never a kind
 *  root, so no folder check applies; one carry per brain at a time, under
 *  the brain's share write lock). */
const CARRY_TMP = 'mantle_carry_tmp';

const FILES_ROOT = 'files';
export const SPACE_FILES_ROOT = 'space_files';

/** Where a member's copy of a brain Files path lives: `files.a.b` is
 *  `space_files.a.b`, the root `files` is `space_files`. Other paths are
 *  their own. */
export function spaceFilesPath(path: string): string {
  return path === FILES_ROOT || path.startsWith(`${FILES_ROOT}.`)
    ? SPACE_FILES_ROOT + path.slice(FILES_ROOT.length)
    : path;
}

/** The handle a carry writes on: the caller's transaction. */
type CarryTx = Pick<Db, 'execute' | 'update' | 'delete'>;

/** The caller's transaction as the typed handle it is. Some callers type it
 *  by `execute` alone (packages/content tree/node-ops.ts), while every one
 *  passes a drizzle transaction; anything else fails here, before a write. */
function carryTx(tx: Pick<Db, 'execute'>): CarryTx {
  const t = tx as Partial<CarryTx>;
  if (typeof t.update !== 'function' || typeof t.delete !== 'function') {
    throw new Error('carrySpaceRows: needs a drizzle transaction');
  }
  return tx as CarryTx;
}

export async function carrySpaceRows(
  tx: Pick<Db, 'execute'>,
  ownerId: string,
  oldPath: string,
  newPath: string,
  opts: { lift?: boolean } = {},
): Promise<number> {
  const [brain] = (await tx.execute(sql`
    select 1 as ok from spaces where id = ${ownerId} and kind = 'brain'`)) as unknown as {
    ok: number;
  }[];
  if (!brain || oldPath === newPath) return 0;
  const writer = carryTx(tx);
  let moved = await carry(writer, oldPath, newPath, !!opts.lift);
  const mirrorOld = spaceFilesPath(oldPath);
  if (mirrorOld !== oldPath) {
    moved += await carry(writer, mirrorOld, spaceFilesPath(newPath), !!opts.lift);
  }
  return moved;
}

async function carry(
  tx: CarryTx,
  oldPath: string,
  newPath: string,
  lift: boolean,
): Promise<number> {
  // Rows the personal spaces own, never a brain row: no heads (onSpaceRows,
  // 0244); the database still checks any brain row.
  const owners = (
    (await tx.execute(sql`
      select distinct n.owner_id as id from nodes n
       where n.owner_id in (select s.id from spaces s where s.kind = 'personal')
         and n.path <@ ${oldPath}::ltree`)) as unknown as { id: string }[]
  ).map((r) => r.id);
  return onSpaceRows(tx, owners, async (q) => {
    // `path` and `ownerId` are the row a fragment reads: the target's own
    // columns in a typed write (its table cannot take an alias), `n.` in a
    // subquery that reads nodes as n.
    const mapped = (
      path: SQL,
    ) => sql`case when ${path} = ${oldPath}::ltree then text2ltree(${newPath})
                            else (text2ltree(${newPath}) || subpath(${path}, nlevel(${oldPath}::ltree)))::ltree end`;
    const inSpaces = (
      path: SQL,
      ownerId: SQL,
    ) => sql`${ownerId} in (select s.id from spaces s where s.kind = 'personal')
                         and ${path} <@ ${oldPath}::ltree`;
    const target = { path: sql`${nodes.path}`, ownerId: sql`${nodes.ownerId}` };
    const aliased = { path: sql`n.path`, ownerId: sql`n.owner_id` };
    // Folders that merge or clamp away first, so the rewrite below never meets
    // the (owner, path) unique index. The subquery's `nodes b` hides the
    // table's name inside it, so "nodes"."<column>" there names the row the
    // delete reads.
    const targetMapped = mapped(target.path);
    await q.delete(nodes).where(
      sql`${inSpaces(target.path, target.ownerId)} and ${nodes.type} = 'branch'
         and (nlevel(${targetMapped}) > ${MAX_TREE_NLEVEL}
              or (${lift} and ${nodes.path} = ${oldPath}::ltree)
              or exists (select 1 from nodes b
                          where b.owner_id = ${nodes.ownerId} and b.type = 'branch'
                            and b.path = ${targetMapped}
                            and not (b.path <@ ${oldPath}::ltree)))`,
    );
    // A member's FILE landing where the member already has one of that name
    // (a lift, a merge, or a clamp of deeper folders) takes a "-2" name (then
    // "-3"...), as Accept does: file names are unique per owner and folder
    // (file_filename_in_parent_uq, and the slug index), and a clash here
    // would fail the admin's rename, move or delete half done.
    const aliasedMapped = mapped(aliased.path);
    const finalPath = sql`subpath(${aliasedMapped}, 0, least(nlevel(${aliasedMapped}), ${MAX_TREE_NLEVEL}))`;
    const renamed = sql`(case when r.fname ~ '^.+[.][^.]+$'
                          then regexp_replace(r.fname, '^(.*)([.][^.]+)$', '\\1-' || (r.dup + 1)::text || '\\2')
                          else r.fname || '-' || (r.dup + 1)::text end)`;
    // The ranked rows are a subquery of the update's FROM: the same snapshot
    // as a leading WITH, the same rows.
    await q
      .update(nodes)
      .set({
        data: sql`jsonb_set(${nodes.data}, '{filename}', to_jsonb(${renamed}))`,
        slug: sql`case when ${nodes.slug} is null then null else lower(${renamed}) end`,
        title: sql`case when ${nodes.title} = r.fname then ${renamed} else ${nodes.title} end`,
      })
      .from(
        sql`(with moving as (
        select n.id, n.owner_id, ${finalPath} as fp, n.data->>'filename' as fname
          from nodes n
         where ${inSpaces(aliased.path, aliased.ownerId)} and n.type = 'file' and n.data ? 'filename'
      ), ranked as (
        select m.id, m.fname,
               row_number() over (partition by m.owner_id, m.fp, lower(m.fname) order by m.id)
               + (case when exists (
                    select 1 from nodes b
                     where b.owner_id = m.owner_id and b.type = 'file'
                       and b.path = m.fp and lower(b.data->>'filename') = lower(m.fname)
                       and not (b.path <@ ${oldPath}::ltree)) then 1 else 0 end)
               - 1 as dup
          from moving m
      ) select ranked.id, ranked.fname, ranked.dup from ranked) r`,
      )
      .where(sql`${nodes.id} = r.id and r.dup > 0`);
    // Two passes through a temporary prefix: in one UPDATE a row's new path
    // can be another moving row's old one (a lift maps `a.o.o.y` onto `a.o.y`,
    // which itself moves on to `a.y`), and the unique index is checked row by
    // row, so a single pass would fail or not by physical order.
    // The prefix sits outside every kind root, so no folder check applies.
    await q
      .update(nodes)
      .set({ path: sql`text2ltree(${CARRY_TMP}) || ${nodes.path}` })
      .where(inSpaces(target.path, target.ownerId));
    const from = sql`subpath(${nodes.path}, 1)`;
    const mappedTmp = sql`case when ${from} = ${oldPath}::ltree then text2ltree(${newPath})
                               else (text2ltree(${newPath}) || subpath(${from}, nlevel(${oldPath}::ltree)))::ltree end`;
    const moved = await q
      .update(nodes)
      .set({ path: sql`subpath(${mappedTmp}, 0, least(nlevel(${mappedTmp}), ${MAX_TREE_NLEVEL}))` })
      .where(
        sql`${nodes.ownerId} in (select s.id from spaces s where s.kind = 'personal')
         and ${nodes.path} <@ (text2ltree(${CARRY_TMP}) || ${oldPath}::ltree)`,
      )
      .returning({ id: nodes.id });
    return moved.length;
  });
}
