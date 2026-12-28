/**
 * Indexes built CONCURRENTLY, after the migrations.
 *
 * A migration runs in one transaction, and CREATE INDEX CONCURRENTLY cannot.
 * A plain CREATE INDEX on a busy table blocks every write to it for the whole
 * build, so the indexes a live box must gain without that pause are listed
 * here and built by the runner after the migrations (migrate.ts), each in its
 * own statement:
 *
 *  - present and valid: nothing to do (the common case, one catalog read);
 *  - present but INVALID (a build that was interrupted): dropped
 *    CONCURRENTLY, then built again;
 *  - missing: built CONCURRENTLY.
 *
 * Idempotent and safe to run on every boot. Never inside a transaction.
 * Nothing here starts LLM work.
 */
import type { Sql } from 'postgres';
import { withLease } from './reserved';

export interface ConcurrentIndex {
  /** Index name (schema public). */
  name: string;
  /** The CREATE INDEX CONCURRENTLY IF NOT EXISTS statement. */
  create: string;
}

export const CONCURRENT_INDEXES: readonly ConcurrentIndex[] = [
  {
    // The small-scope search path: a scope's items by the
    // workspaces they are granted to. fastupdate keeps grant writes cheap.
    name: 'nodes_read_ws_gin',
    create:
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "nodes_read_ws_gin" ON "public"."nodes" ' +
      'USING gin ("read_ws") WITH (fastupdate = on)',
  },
  {
    // Facts without a source (learned in chat, or whose source is gone) are
    // read by their own read_ws: the small-scope count and the exact
    // facts arm find a scope's ones here. Facts with a source go by node id.
    name: 'facts_own_read_ws_gin',
    create:
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "facts_own_read_ws_gin" ON "public"."facts" ' +
      'USING gin ("read_ws") WHERE "source_node_id" IS NULL',
  },
  {
    // The newest traces of the box: the Activity column's recent list (polled
    // by every open screen), the journey feed and /traces. Not by status:
    // comparing an enum is not leakproof, so no index condition on it
    // is allowed under the row rules.
    name: 'traces_owner_started_idx',
    create:
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "traces_owner_started_idx" ON "public"."traces" ' +
      '("owner_id", "started_at" DESC)',
  },
  {
    // The few traces that run now: the Activity column's running list, and
    // the abandoned ones its poll closes.
    name: 'traces_running_idx',
    create:
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "traces_running_idx" ON "public"."traces" ' +
      `("owner_id", "started_at" DESC) WHERE "status" = 'running'`,
  },
];

/** What happened to each index, for the runner's log. 'failed': the build
 *  gave up (lock wait, time limit or an error); the next run tries again. */
export type ConcurrentIndexOutcome = 'present' | 'built' | 'rebuilt' | 'failed';

export interface ConcurrentIndexOptions {
  /** Longest wait for a lock (a concurrent build waits for every open
   *  transaction on the table). Default 30 s. */
  lockTimeoutMs?: number;
  /** Longest a build may run. Default 15 min. */
  statementTimeoutMs?: number;
  /** Called with the index name and the error when a build fails. Without
   *  it the error is thrown. */
  onError?: (name: string, err: unknown) => void;
}

/**
 * Build every listed index that is missing or invalid. Each statement runs on
 * one reserved connection with a lock and a statement time limit, so a build
 * can never hold the caller (the migration runner, before boot) for longer
 * than those. A build that fails leaves an INVALID index behind, which is
 * dropped (best effort) so writes do not keep paying for it.
 */
export async function ensureConcurrentIndexes(
  sql: Sql,
  list: readonly ConcurrentIndex[] = CONCURRENT_INDEXES,
  opts: ConcurrentIndexOptions = {},
): Promise<Record<string, ConcurrentIndexOutcome>> {
  const lockMs = Math.max(1, Math.floor(opts.lockTimeoutMs ?? 30_000));
  const stmtMs = Math.max(1, Math.floor(opts.statementTimeoutMs ?? 15 * 60_000));
  const out: Record<string, ConcurrentIndexOutcome> = {};
  if (opts.onError) {
    // Never fatal: the connection and its time limits too (a full pool, a
    // refused setting) are reported like a failed build.
    try {
      return await buildAll(sql, list, lockMs, stmtMs, opts);
    } catch (err) {
      for (const ix of list) {
        if (!(ix.name in out)) out[ix.name] = 'failed';
      }
      opts.onError('(setup)', err);
      return out;
    }
  }
  return buildAll(sql, list, lockMs, stmtMs, opts);
}

async function buildAll(
  sql: Sql,
  list: readonly ConcurrentIndex[],
  lockMs: number,
  stmtMs: number,
  opts: ConcurrentIndexOptions,
): Promise<Record<string, ConcurrentIndexOutcome>> {
  const out: Record<string, ConcurrentIndexOutcome> = {};
  // A connection that dies takes no more statements and is not handed back
  // (reserved.ts, hotfix after v0.300.13).
  return withLease(sql, async (lease) => {
    const conn = lease.sql;
    let goneErr: unknown;
    try {
      await lease.watch(conn`select set_config('lock_timeout', ${`${lockMs}ms`}, false),
                                set_config('statement_timeout', ${`${stmtMs}ms`}, false)`);
      for (const ix of list) {
        if (lease.gone) {
          // Its connection died on an earlier index: not tried (no statement
          // goes to a dead connection); the next run tries again.
          out[ix.name] = 'failed';
          opts.onError?.(ix.name, goneErr);
          continue;
        }
        const valid = async () =>
          (
            await lease.watch(conn<{ valid: boolean }[]>`
              select i.indisvalid as valid
                from pg_index i join pg_class c on c.oid = i.indexrelid
                join pg_namespace s on s.oid = c.relnamespace
               where s.nspname = 'public' and c.relname = ${ix.name}`)
          )[0]?.valid;
        const drop = () =>
          lease.watch(conn.unsafe(`DROP INDEX CONCURRENTLY IF EXISTS "public"."${ix.name}"`));
        // The validity check too: a connection that dies during it fails
        // this index and the rest, like one that dies during the build.
        try {
          const was = await valid();
          if (was) {
            out[ix.name] = 'present';
            continue;
          }
          if (was === false) await drop();
          await lease.watch(conn.unsafe(ix.create));
          out[ix.name] = was === false ? 'rebuilt' : 'built';
        } catch (err) {
          out[ix.name] = 'failed';
          if (!lease.gone && (await valid().catch(() => undefined)) === false) {
            await drop().catch(() => undefined);
          }
          if (lease.gone) goneErr = err;
          if (!opts.onError) throw err;
          opts.onError(ix.name, err);
        }
      }
    } finally {
      if (!lease.gone) {
        await lease.watch(conn`reset lock_timeout`).catch(() => undefined);
        await lease.watch(conn`reset statement_timeout`).catch(() => undefined);
      }
    }
    return out;
  });
}
