/**
 * The numbered rows of an item's history (node_snapshots, migration 0219):
 * versions written by publish and snapshots written by app-snapshots.ts.
 * Kept apart from both so publish (apps.ts) can append its version without
 * importing the server-only snapshot code.
 */
import { createHash } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { envNum } from '@mantle/config';
import {
  advisoryXactLock,
  currentActor,
  currentCaller,
  currentWorkspaceScope,
  db,
  type NewNodeSnapshot,
  type NodeSnapshot,
  nodeSnapshots,
} from '@mantle/db';

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** sha256 of a code payload as JSON: a cheap "did the code change" check. */
export function codeHash(code: unknown): string {
  return createHash('sha256').update(JSON.stringify(code)).digest('hex');
}

/**
 * The login the current work acts for: the workspace scope's, else the
 * call's (an MCP connection, a turn), else the bound login actor's (the
 * owner's own request runs in no workspace scope); null for work no login
 * does (a script, a worker, a workspace assistant with no user). As file
 * history's actorNow (packages/files/src/file-history.ts). Written as an
 * app's draft writer (apps.draft_updated_by), read as the publisher, and
 * kept on each app history row as its "who".
 */
export function appLoginNow(): string | null {
  const scope = currentWorkspaceScope();
  const caller = currentCaller();
  const bound = currentActor();
  const id = scope?.loginId ?? caller?.loginId ?? (bound?.kind === 'login' ? bound.loginId : null);
  return id ? id.toLowerCase() : null;
}

/**
 * Append one row with the node's next `seq`, inside the caller's transaction.
 * A per-node advisory lock (held to the end of that transaction) makes the
 * max-plus-one safe when a publish and a snapshot land together.
 */
export async function insertNodeSnapshot(
  tx: DbTx,
  row: Omit<NewNodeSnapshot, 'seq' | 'createdAt'>,
): Promise<NodeSnapshot> {
  await advisoryXactLock(tx, `node-seq:${row.nodeId}`, 'hashtextextended');
  const [top] = await tx
    .select({ next: sql<number>`coalesce(max(${nodeSnapshots.seq}), 0) + 1` })
    .from(nodeSnapshots)
    .where(eq(nodeSnapshots.nodeId, row.nodeId));
  const files = row.code?.source.files;
  const sizes = files
    ? {
        fileCount: Object.keys(files).length,
        sourceBytes: Object.values(files).reduce((n, f) => n + Buffer.byteLength(f, 'utf8'), 0),
        hasDraft: row.code?.draft != null,
      }
    : {};
  // Who: an app's row names the login whenever one acts (the app history
  // panel, brain task f06dfc45), not only a member's; MantleOS's own rows
  // (nightly, system) name none. A caller that names one keeps it.
  const actorLoginId =
    row.actorLoginId ?? (row.nodeKind === 'app' && row.actor !== 'system' ? appLoginNow() : null);
  const [inserted] = await tx
    .insert(nodeSnapshots)
    .values({ ...row, actorLoginId, ...sizes, seq: Number(top?.next ?? 1) })
    .returning();
  if (!inserted) throw new Error('could not record the snapshot row');
  return inserted;
}

/** A size setting in MB (its default in @mantle/config ENV_NUMBERS), as
 *  bytes. */
export function envMbBytes(
  name:
    | 'APP_SNAPSHOT_MAX_MB'
    | 'APP_SNAPSHOT_AUTO_MAX_MB'
    | 'APP_SNAPSHOT_MCP_MAX_MB'
    | 'APP_CODE_EDIT_MAX_MB'
    | 'TABLE_HISTORY_MAX_MB',
): number {
  return envNum(name) * 1024 * 1024;
}

/**
 * Prune one node's pruneable history rows in ONE statement: of the rows with one of `triggers`, keep
 * the newest `keep`, and of those only as many as fit in `maxBytes` (the
 * newest always stays, whatever its size). Returns the removed rows' file
 * paths: the caller removes the files after the rows.
 *
 * One statement, ranked by `seq`, so a row another process inserts
 * meanwhile is never removed: it is not in this statement's view, and its
 * seq is above every row that is (a read-then-delete removed it with its
 * file, a pre_delete snapshot included).
 */
export async function pruneHistoryRows(
  nodeId: string,
  triggers: readonly string[],
  keep: number,
  maxBytes: number,
  /** The transaction holding the node's history lock: the delete runs on
   *  it, never on a second connection. */
  q: Pick<typeof db, 'delete'> = db,
): Promise<(string | null)[]> {
  if (!triggers.length) return [];
  const list = sql.join(
    triggers.map((t) => sql`${t}`),
    sql`, `,
  );
  const rows = await q
    .delete(nodeSnapshots)
    .where(
      sql`${nodeSnapshots.id} in (
       select id from (
         select id,
                row_number() over w as rn,
                sum(coalesce(db_bytes, 0)) over w as cum
           from node_snapshots
          where node_id = ${nodeId} and trigger in (${list})
         window w as (order by seq desc rows between unbounded preceding and current row)
       ) ranked
      where rn > ${keep} or (rn > 1 and cum > ${maxBytes})
     )`,
    )
    .returning({ dbPath: nodeSnapshots.dbPath });
  return rows.map((r) => r.dbPath);
}
