/**
 * Per-app SQLite broker. Each app gets ONE durable SQLite database; the host
 * opens only the file registered for the matching app, so a sandboxed app can
 * never reach another app's data (there is no path input — only the
 * authenticated app node id, resolved to a registry row here).
 *
 * Uses the built-in `node:sqlite` (DatabaseSync), no native dependency
 * (engines >=26). Dynamic-imported so
 * merely importing content elsewhere doesn't trip the experimental-module
 * warning. Server-only.
 *
 * NOT re-exported from the package index — import via '@mantle/content/app-broker'
 * so it stays out of client/edge bundles.
 */
import { copyFile, mkdir, open, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { and, eq, isNull, lt, sql } from 'drizzle-orm';
import {
  afterOuterRollback,
  db,
  flipNeverLanded,
  nodes,
  appDatabases,
  inFlipTransaction,
  isBusy,
  markedBefore,
  oneRow,
  removeSqliteFile,
  revisionFiles,
  revisionToken,
  SQLITE_SIDECARS,
  stageThenFlip,
  storeRows,
} from '@mantle/db';
import { env } from '@mantle/config';
import { defineDomainError, errorMessage, sleep } from '@mantle/std';
import { stripLiterals } from '@mantle/tabledb';
import { linkHistoryTree } from './history-files';
import {
  APP_DB_RESTORE_MARKER_TTL_MS,
  APP_SCHEMA_TIMEOUT_MS,
  APP_SQL_JOURNAL_LIMIT_BYTES,
  AppDbRestoringError,
  AppSqlBatchError,
  AppSqlBusyError,
  AppSqlError,
  appSqlMaxDbBytes,
  appSqlTimeoutMs,
  APP_TIMER_RUNS_TABLE,
  copyAppDbFile,
  runAppDataBatch,
  runAppSql,
  runAppSqlBatch,
  runAppTimerRunsBatch,
  type AppSqlBatchPlace,
  type AppSqlBatchStatement,
  type AppTimerRunsDdl,
} from './app-sql-runner';
import {
  appViewerSalt,
  bindViewerParams,
  resolveAppViewer,
  type AppViewer,
  type AppViewerSubject,
} from './app-viewer';

export {
  APP_TIMER_RUNS_TABLE,
  AppDbGuardError,
  AppDbRestoringError,
  AppSqlBatchError,
  AppSqlBusyError,
  AppSqlError,
} from './app-sql-runner';

/**
 * An app's database file is gone although the app had stored something in it
 * (a schema applied, or a write recorded). It is never recreated empty: an
 * empty file would hide the loss, and every later statement would fail with
 * "no such table" while nothing said why. The
 * file has to come back from a backup or a snapshot.
 */
export class AppDbMissingError extends Error {
  constructor(appNodeId: string) {
    super(
      `the database file of app ${appNodeId} is missing on the server. The app had data, so it is not recreated empty: restore the file from a backup (scripts/app-dbs-restore.sh)`,
    );
    this.name = 'AppDbMissingError';
  }
}

// The one error answer (@mantle/std domain-errors.ts).
defineDomainError(AppDbMissingError, {
  reason: 'the app had data and its database file is gone; the message says how to restore it',
  status: 409,
  body: (e) => ({ error: e.message, reason: 'db-missing' }),
});
export type { AppViewer, AppViewerSubject } from './app-viewer';

/** Root dir for per-app SQLite files. A dedicated volume in prod (see compose);
 *  one file per app: <root>/<owner>/<app>.sqlite. When APP_DB_DIR is unset
 *  (bare full-stack dev) anchor to a SINGLE monorepo-root `.app-dbs` so every
 *  workspace process resolves the same directory — a cwd-relative default
 *  splits web (cwd server/web) and api (cwd server/api) into two roots, the same
 *  split-brain that hit table-dbs (see packages/tabledb/src/paths.ts). */
let cachedRoot: string | undefined;
/** The root of the per-app SQLite files (APP_DB_DIR); snapshots live under
 *  its `_snapshots/` (app-snapshots.ts). */
export function appDbRoot(): string {
  if (cachedRoot) return cachedRoot;
  const configured = env('APP_DB_DIR');
  if (configured) return (cachedRoot = configured);
  let dir: string;
  try {
    dir = path.dirname(fileURLToPath(import.meta.url));
  } catch {
    dir = process.cwd();
  }
  let root = process.cwd();
  for (let cur = dir; ;) {
    if (fs.existsSync(path.join(cur, 'pnpm-workspace.yaml'))) {
      root = cur;
      break;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return (cachedRoot = path.join(root, '.app-dbs'));
}

export type AppDbSchema = { schemaSql: string; schemaVersion: number };
export type DbRows = Record<string, unknown>[];
export type DbExecResult = { changes: number; lastInsertRowid: number };
/** An app's write call: its statements, and the guard read before them. */
export type AppDbBatch = { statements: AppSqlBatchStatement[]; guard?: AppSqlBatchStatement };
export type AppDbBatchResult = { changes: number[] };
/** Who runs a broker statement: one statement at a time per key (a client
 *  login, a member login, a share link). `viewer` is
 *  the authenticated person (app identity): it fills the reserved
 *  `:host_me_*` parameters. Without it, SQL that uses one is refused. */
export type AppDbCaller = {
  callerKey?: string;
  viewer?: AppViewerSubject;
  /** A write that may change rows only, never the schema (an MCP write):
   *  the SQL child's data-only authorizer. */
  dataOnly?: boolean;
  /** Runs the provisioning a read does first (the registry row, the
   *  declared schema, the viewer salt) and nothing else: a read on a
   *  read-only actor names it a read-path write here (@mantle/tools
   *  app_data_query), never the caller's own SQL. */
  provision?: <T>(fn: () => Promise<T>) => Promise<T>;
};

/** A caller's provisioning wrapper, or a plain call. */
function provisioner(opts: { provision?: AppDbCaller['provision'] }) {
  return opts.provision ?? (<T>(fn: () => Promise<T>) => fn());
}

/** Minimal structural type for the bits of node:sqlite we use (keeps us
 *  independent of whether @types/node ships the declarations yet). */
type SqliteDb = {
  exec(sql: string): void;
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  };
  close(): void;
};
type SqliteCtor = new (p: string, opts?: { readOnly?: boolean }) => SqliteDb;

async function sqliteCtor(): Promise<SqliteCtor> {
  const mod = (await import('node:sqlite')) as unknown as { DatabaseSync: SqliteCtor };
  return mod.DatabaseSync;
}

async function openSqlite(file: string): Promise<SqliteDb> {
  const DatabaseSync = await sqliteCtor();
  // The parent dir may not exist yet for an app that never stored anything
  // (first provision). An app that DID store something and lost its file
  // never gets here: ensureAppDatabase refuses it first (AppDbMissingError).
  await mkdir(path.dirname(file), { recursive: true });
  const handle = new DatabaseSync(file);
  // Server-side PRAGMAs (not app-supplied SQL, so they bypass assertSafe by
  // design — the app can't set these itself):
  //   journal_mode=WAL — readers don't block writers and writers don't block
  //     readers (only writer-vs-writer serializes). Persistent (stored in the
  //     db header), so this both provisions new DBs and migrates existing ones
  //     to WAL on their next write-open; idempotent (a no-op once already WAL).
  //     Matters now that a single app DB has CONCURRENT users: team-mode shares
  //     (several members) and the responder's read-only queries running while
  //     the app writes. In the old rollback-journal mode those blocked each
  //     other and could hit SQLITE_BUSY; under WAL a reader just sees a
  //     consistent snapshot. Read-only opens (the SQL child's) read a WAL db
  //     fine — verified on the deployed runtime.
  //   synchronous=NORMAL — the safe+fast pairing WITH WAL: fsync at checkpoints
  //     rather than every commit. Durable across an app/process crash; only a
  //     host power/OS crash could lose the last transaction — an acceptable
  //     trade for app data, and materially faster.
  //   busy_timeout=5000 — still wait (not instantly fail) on the one lock WAL
  //     keeps: two concurrent writers to the same app DB.
  //   journal_size_limit / max_page_count: the same WAL and file caps the
  //     SQL runner sets on its writable opens (app-sql-runner.ts), so a seed
  //     cannot grow an app's file past APP_SQL_MAX_DB_MB either.
  handle.exec('PRAGMA journal_mode = WAL');
  handle.exec('PRAGMA synchronous = NORMAL');
  handle.exec('PRAGMA busy_timeout = 5000');
  handle.exec(`PRAGMA journal_size_limit = ${APP_SQL_JOURNAL_LIMIT_BYTES}`);
  const [ps] = handle.prepare('PRAGMA page_size').all() as { page_size: number }[];
  const pageSize = Number(ps?.page_size) || 4096;
  handle.exec(`PRAGMA max_page_count = ${Math.max(1, Math.floor(appSqlMaxDbBytes() / pageSize))}`);
  return handle;
}

/** Verbs an app must not use anywhere in a statement (file and engine
 *  escapes). Checked on the text with string literals and comments stripped
 *  (a leading SQL comment must not hide VACUUM INTO from a first-word
 *  check), and backed by the engine authorizer in
 *  app-sql-runner.ts, which is the real lock. */
const BLOCKED = /\b(attach|detach|vacuum|pragma)\b/i;
/**
 * The one PRAGMA family apps MAY run: read-only schema introspection
 * (`PRAGMA table_info(<table>)` / `table_xinfo`). Generated apps legitimately
 * need it for idempotent column migrations ("does this column exist yet?") —
 * and it reads the schema of the app's OWN db only: no file paths, no engine
 * settings, so none of the escapes the blanket PRAGMA ban exists for. Anchored
 * end-to-end (only an optional trailing `;`) so nothing can piggyback after
 * the closing paren.
 */
const INTROSPECTION =
  /^\s*pragma\s+table_x?info\s*\(\s*(?:"[^"]*"|'[^']*'|`[^`]*`|\[[^\]]*\]|[A-Za-z_][A-Za-z0-9_$]*)\s*\)\s*(?:;\s*)?$/i;
export function assertSafe(sql: string): void {
  if (INTROSPECTION.test(sql)) return;
  if (BLOCKED.test(stripLiterals(sql))) {
    throw new AppSqlError(
      'statement not allowed (ATTACH/DETACH/PRAGMA/VACUUM are blocked; the one exception is read-only `PRAGMA table_info(<table>)`)',
    );
  }
}

/**
 * Guard a multi-statement script (the app's declared schema DDL). `assertSafe`
 * is anchored to the FIRST verb, so on its own it would wave through a piggyback
 * like `CREATE TABLE t(x); ATTACH DATABASE '…'`. Split on `;` and check each
 * statement so a blocked verb in the script is caught. We only scan here — the
 * DDL is still executed as one `exec()` — so a `;` inside a string literal can
 * over-split, and a strange text can hide a verb from this scan: the engine
 * authorizer is the lock, as for every app statement.
 */
export function assertSafeScript(sql: string): void {
  for (const stmt of sql.split(';')) {
    if (stmt.trim()) assertSafe(stmt);
  }
}

/** Find or create the registry row + on-disk file for an app's database.
 *  Verifies the app node exists + is owned (defense in depth — the route also
 *  checks ownership before calling). */
type AppDbRegistry = { id: string; storagePath: string; schemaVersion: number; sizeBytes: number };

async function ensureRegistry(ownerId: string, appNodeId: string): Promise<AppDbRegistry> {
  const [existing] = await db
    .select({
      id: appDatabases.id,
      storagePath: appDatabases.storagePath,
      schemaVersion: appDatabases.schemaVersion,
      sizeBytes: appDatabases.sizeBytes,
    })
    .from(appDatabases)
    .where(eq(appDatabases.appNodeId, appNodeId))
    .limit(1);
  if (existing) return existing;

  const [app] = await db
    .select({ id: nodes.id })
    .from(nodes)
    .where(and(eq(nodes.id, appNodeId), eq(nodes.ownerId, ownerId), eq(nodes.type, 'app')))
    .limit(1);
  if (!app) throw new Error(`app ${appNodeId} not found`);

  const storagePath = path.join(appDbRoot(), ownerId, `${appNodeId}.sqlite`);
  await mkdir(path.dirname(storagePath), { recursive: true });
  await db
    .insert(appDatabases)
    .values({ ownerId, appNodeId, storagePath, schemaVersion: 0 })
    .onConflictDoNothing({ target: appDatabases.appNodeId });

  const [row] = await db
    .select({
      id: appDatabases.id,
      storagePath: appDatabases.storagePath,
      schemaVersion: appDatabases.schemaVersion,
      sizeBytes: appDatabases.sizeBytes,
    })
    .from(appDatabases)
    .where(eq(appDatabases.appNodeId, appNodeId))
    .limit(1);
  if (!row) throw new Error('failed to provision app database');
  return row;
}

async function fileExists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

/** Whether the registry says this app stored something: a schema applied or
 *  a write recorded. Such a file must exist. */
function heldData(reg: { schemaVersion: number; sizeBytes: number }): boolean {
  return reg.schemaVersion > 0 || reg.sizeBytes > 0;
}

/** Refuse, loudly, an app whose file is gone although it held data. */
async function assertNotLost(
  appNodeId: string,
  reg: { storagePath: string; schemaVersion: number; sizeBytes: number },
): Promise<void> {
  if (!heldData(reg) || (await fileExists(reg.storagePath))) return;
  console.error(
    `[app-broker] app ${appNodeId}: database file missing at ${reg.storagePath} (schema v${reg.schemaVersion}, ${reg.sizeBytes} bytes recorded); refusing to recreate it empty`,
  );
  throw new AppDbMissingError(appNodeId);
}

/** The marker a restore writes beside the live file while it swaps it. */
function restoreMarker(storagePath: string): string {
  return `${storagePath}.restoring`;
}

/** Whether a restore is swapping this file now. A marker past its TTL is a
 *  crashed restore's leftover: removed, and the app runs again. */
async function isRestoring(storagePath: string): Promise<boolean> {
  try {
    const { mtimeMs } = await stat(restoreMarker(storagePath));
    if (Date.now() - mtimeMs < APP_DB_RESTORE_MARKER_TTL_MS) return true;
    await rm(restoreMarker(storagePath), { force: true });
    return false;
  } catch {
    return false;
  }
}

// ── The store broker (docs/store-brokers.md) ──────────────────────────────
//
// This module is the only writer of an app's SQLite file. Every write runs
// the statement the database checks first, as the caller: the registry
// row's write revision (write_seq, 0283) bumped, exactly one row (the row
// rules and the edit check's appdata rule on the write role), so a write the
// database refuses changes nothing on disk. A restore replaces the whole
// file: staged under a new revision name, then one short transaction checks
// the row and points it there; the old file is the sweep's.
// The app's SQL (a statement, a seed, a schema script) runs in place: a copy
// per statement would cost a whole file.

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The bumped row must still name the file the write read: a restore that
 *  flipped `storage_path` after the read means the write
 *  would land in the replaced file. AppDbRestoringError, a busy error: the
 *  broker answers 429 with reason 'busy' and the caller (the app, or the
 *  agent) tries again, reading the row again. */
function assertSamePath(named: string, read: string): void {
  if (named !== read) throw new AppDbRestoringError();
}

/** The checked statement inside a write's transaction: the revision bumped
 *  as the caller (it takes the row lock), exactly one row, still naming the
 *  file `storagePath` (AppDbRestoringError when a restore moved it). */
async function bumpWriteSeq(tx: Tx, regId: string, storagePath: string): Promise<number> {
  const row = oneRow(
    'appdb',
    await tx
      .update(appDatabases)
      .set({ writeSeq: sql`${appDatabases.writeSeq} + 1` })
      .where(eq(appDatabases.id, regId))
      .returning({ seq: appDatabases.writeSeq, storagePath: appDatabases.storagePath }),
    'app database',
  );
  assertSamePath(row.storagePath, storagePath);
  return Number(row.seq);
}

/** How long one try of a single statement's check waits for the registry
 *  row lock (a seed or a schema script holds it for its run, up to
 *  APP_SCHEMA_TIMEOUT_MS). Short: a try holds a pooled connection while it
 *  waits. */
export const APP_DB_CHECK_LOCK_TIMEOUT_MS = 200;
/** The pause between tries (plus 0 to 50 ms of jitter), OUTSIDE any
 *  transaction: no connection is held while the statement waits for a
 *  seed to end. */
export const APP_DB_CHECK_RETRY_PAUSE_MS = 500;
/** How long a single statement's check keeps trying before it answers
 *  busy (nothing on the client retries a busy answer, so the server waits
 *  out a seed of up to this long itself). */
export const APP_DB_CHECK_RETRY_MS = 10_000;

/**
 * The checked statement of a single statement's write (host.db.exec, an MCP
 * write), on its own: committed before the app's SQL runs, so no transaction
 * or row lock is held across it (an app's statement may run for
 * appSqlTimeoutMs()). A refusal stops it before the file; a statement that
 * then fails leaves only the revision one higher. Behind a seed or a schema
 * script it tries again: each try waits at most APP_DB_CHECK_LOCK_TIMEOUT_MS
 * for the lock, then gives its connection back and pauses
 * APP_DB_CHECK_RETRY_PAUSE_MS outside any transaction, for up to
 * APP_DB_CHECK_RETRY_MS in all (a few waiting app writes never take the
 * write pool from the other logins' writes). Past that it answers busy
 * (AppSqlBusyError: 429 with reason 'busy', which reaches the app's code as
 * an error; nothing retries it for the app). A row a restore moved to
 * another file since the caller read it is refused (AppDbRestoringError).
 */
async function checkAppDbWrite(
  regId: string,
  storagePath: string,
  opts: { retryMs?: number } = {},
): Promise<void> {
  const deadline = Date.now() + (opts.retryMs ?? APP_DB_CHECK_RETRY_MS);
  for (;;) {
    try {
      await db.transaction(async (tx) => {
        await tx.execute(
          sql`select set_config('lock_timeout', ${`${APP_DB_CHECK_LOCK_TIMEOUT_MS}ms`}, true)`,
        );
        await bumpWriteSeq(tx, regId, storagePath);
      });
      return;
    } catch (err) {
      if (err instanceof AppSqlError || !isBusy(err)) throw err;
      const left = deadline - Date.now();
      if (left <= 0) {
        throw new AppSqlBusyError(
          "the app's database is busy with a seed or a schema change; try again in a few seconds",
        );
      }
      // A little jitter, so writes waiting on the same seed do not try in
      // step.
      await sleep(Math.min(APP_DB_CHECK_RETRY_PAUSE_MS + Math.floor(Math.random() * 51), left));
    }
  }
}

/** Every database revision of `appNodeId` in the folder `dirAbs` (absolute
 *  paths, no sidecars): what a backup keeps. */
export function appRevisionFiles(dirAbs: string, appNodeId: string): string[] {
  return revisionFiles(dirAbs, appNodeId, 'appdb');
}

/** A new revision of an app's database file, beside the current one. */
function appDbRevisionPath(storagePath: string, appNodeId: string): string {
  return path.join(path.dirname(storagePath), `${appNodeId}.r-${revisionToken()}.sqlite`);
}

/** Ensure the app's DB exists and its declared DDL has been applied (idempotent;
 *  applies only when the manifest schema version is newer than what's recorded).
 *  Refuses an app whose file is gone although it held data (AppDbMissingError),
 *  and one being restored from a snapshot right now (AppDbRestoringError, a
 *  busy error: the brokers answer 429 with reason 'busy'; the caller tries
 *  again). */
export async function ensureAppDatabase(
  ownerId: string,
  appNodeId: string,
  schema?: AppDbSchema,
): Promise<AppDbRegistry> {
  const reg = await ensureRegistry(ownerId, appNodeId);
  if (await isRestoring(reg.storagePath)) throw new AppDbRestoringError();
  await assertNotLost(appNodeId, reg);
  if (schema && schema.schemaSql.trim() && schema.schemaVersion > reg.schemaVersion) {
    // Defense in depth: the schema DDL is agent-authored, so it must clear the
    // same file-escape guard as the runtime broker, and then runs in the
    // child-process runner like every other app statement: the engine
    // authorizer refuses ATTACH, VACUUM and PRAGMA whatever the text looks
    // like, and a time limit stops an endless statement without freezing
    // this process.
    assertSafeScript(schema.schemaSql);
    await applySchema(reg, schema);
  }
  return reg;
}

/**
 * Apply one schema version, once, across processes. The web
 * and api processes can both reach a new version at the same moment; the row
 * lock makes the second wait and then see the version already applied. The
 * script stamps its version into the file in the same SQLite transaction
 * (user_version), so a crash between that commit and the registry update
 * leaves a file the next run recognises and skips, instead of a script that
 * fails on "already exists" for ever.
 *
 * Applied atomically ('script' mode wraps it in one transaction): SQLite
 * autocommits each statement, so a bare multi-statement exec failing on
 * statement 3 would leave 1-2 committed while the version stays old.
 */
async function applySchema(reg: AppDbRegistry, schema: AppDbSchema): Promise<void> {
  await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ schemaVersion: appDatabases.schemaVersion })
      .from(appDatabases)
      .where(eq(appDatabases.id, reg.id))
      .for('update');
    if (!locked) throw new Error('the app database registry row is gone');
    if (locked.schemaVersion >= schema.schemaVersion) {
      reg.schemaVersion = locked.schemaVersion;
      return;
    }
    // The store broker: the checked statement, then the script in
    // place (the app SQL exception), under the row lock a restore takes too.
    await bumpWriteSeq(tx, reg.id, reg.storagePath);
    await mkdir(path.dirname(reg.storagePath), { recursive: true });
    await runAppSql(reg.storagePath, {
      sql: schema.schemaSql,
      mode: 'script',
      readOnly: false,
      timeoutMs: APP_SCHEMA_TIMEOUT_MS,
      userVersion: schema.schemaVersion,
    });
    await tx
      .update(appDatabases)
      .set({ schemaVersion: schema.schemaVersion, updatedAt: new Date() })
      .where(
        and(eq(appDatabases.id, reg.id), lt(appDatabases.schemaVersion, schema.schemaVersion)),
      );
    reg.schemaVersion = schema.schemaVersion;
  });
}

/**
 * Try a new schema script against a COPY of the app's live database before it
 * is declared. A declared schema runs in full against the live
 * file on the app's next statement, so a script that fails there (a plain
 * CREATE TABLE over a table that exists, a syntax error) stops every read and
 * write of the app until someone fixes it. Here it fails on the copy, and the
 * author hears why while nothing changed. The copy is a VACUUM INTO in a SQL
 * child (consistent under WAL, off the event loop) and is removed after. An
 * app with no file yet is tried on an empty database.
 */
export async function checkAppSchemaScript(
  ownerId: string,
  appNodeId: string,
  schemaSql: string,
): Promise<void> {
  assertSafeScript(schemaSql);
  const reg = await lookupAppDatabase(ownerId, appNodeId);
  if (reg) await assertNotLost(appNodeId, reg);
  const dir = reg ? path.dirname(reg.storagePath) : path.join(appDbRoot(), ownerId);
  const src = reg && (await fileExists(reg.storagePath)) ? reg.storagePath : null;
  await trySchemaScript(src, dir, appNodeId, schemaSql);
}

/** The same check against a database file that is not an app's yet (an
 *  imported package's data): the schema the
 *  package declares must run over the data it brings. */
export async function checkAppSchemaScriptOnFile(file: string, schemaSql: string): Promise<void> {
  assertSafeScript(schemaSql);
  await trySchemaScript(file, path.dirname(file), 'file', schemaSql);
}

/** Run `schemaSql` on a copy of `src` (or on an empty database), in `dir`. */
async function trySchemaScript(
  src: string | null,
  dir: string,
  label: string,
  schemaSql: string,
): Promise<void> {
  await mkdir(dir, { recursive: true });
  const trial = path.join(dir, `.schema-check-${label}-${process.pid}-${Date.now()}.sqlite`);
  try {
    if (src) await copyAppDbFile(src, trial);
    await runAppSql(trial, {
      sql: schemaSql,
      mode: 'script',
      readOnly: false,
      timeoutMs: APP_SCHEMA_TIMEOUT_MS,
    });
  } catch (err) {
    if (err instanceof AppSqlError) {
      throw new AppSqlError(
        `the schema fails against the app's current database, so it was not declared: ${err.message}. The whole script runs again on every new version: write it so it can run over the existing tables (CREATE TABLE IF NOT EXISTS, CREATE INDEX IF NOT EXISTS)`,
      );
    }
    throw err;
  } finally {
    await Promise.all(appDbFiles(trial).map((f) => rm(f, { force: true })));
  }
}

/** The viewer resolver for a broker statement, or null when the caller
 *  named no person (bindViewerParams then refuses the reserved names). */
function viewerThunk(
  ownerId: string,
  appNodeId: string,
  registryId: string,
  opts: AppDbCaller,
): (() => Promise<AppViewer>) | null {
  const subject = opts.viewer;
  if (!subject) return null;
  return () => resolveAppViewer(ownerId, subject, () => appViewerSalt(registryId, appNodeId));
}

/**
 * What `host.me()` answers for this person in this app (app identity): the
 * frame routes bake it into the frame document. Provisions the app's
 * registry row (cheap, idempotent) when the id needs the app's salt.
 */
export async function appViewerFor(
  ownerId: string,
  appNodeId: string,
  subject: AppViewerSubject,
): Promise<AppViewer> {
  return resolveAppViewer(ownerId, subject, async () => {
    const reg = await ensureRegistry(ownerId, appNodeId);
    return appViewerSalt(reg.id, appNodeId);
  });
}

/** Run a read query against the app's own database. Returns row objects.
 *
 *  Opens READ-ONLY. This is load-bearing, not an optimisation: SQLite happily
 *  executes DML through `prepare(sql).all()`, and both db-broker routes map
 *  op:'query' here — including for PUBLIC share visitors, whose op:'exec' is
 *  rejected with a "shared apps are read-only" promise. A read-write open would
 *  let `{op:'query', sql:'DELETE FROM t'}` mutate the owner's app database
 *  anyway. Engine-level read-only closes that for any SQL (same rationale as
 *  the child's read-only open: no SELECT-only regex to outsmart). Writes go through
 *  appDbExec (op:'exec'), which the routes gate. */
export async function appDbQuery(
  ownerId: string,
  appNodeId: string,
  sql: string,
  params: unknown[] = [],
  schema?: AppDbSchema,
  opts: AppDbCaller = {},
): Promise<DbRows> {
  assertSafe(sql);
  const provision = provisioner(opts);
  const reg = await provision(() => ensureAppDatabase(ownerId, appNodeId, schema));
  const viewer = viewerThunk(ownerId, appNodeId, reg.id, opts);
  const bound = await bindViewerParams(sql, params, viewer && (() => provision(viewer)));
  // A read-only open never creates the file. On an app's very first query
  // (no declared DDL applied, nothing written yet) provision the empty DB
  // with a normal open first, so the read-only open has a file to attach.
  if (!(await fileExists(reg.storagePath))) (await openSqlite(reg.storagePath)).close();
  return (await runAppSql(reg.storagePath, {
    sql,
    params: bound,
    mode: 'all',
    readOnly: true,
    ...(opts.callerKey ? { callerKey: opts.callerKey } : {}),
  })) as DbRows;
}

/** Run a write statement against the app's own database. */
export async function appDbExec(
  ownerId: string,
  appNodeId: string,
  sql: string,
  params: unknown[] = [],
  schema?: AppDbSchema,
  opts: AppDbCaller = {},
): Promise<DbExecResult> {
  assertSafe(sql);
  const reg = await ensureAppDatabase(ownerId, appNodeId, schema);
  const bound = await bindViewerParams(sql, params, viewerThunk(ownerId, appNodeId, reg.id, opts));
  // The store broker: the checked statement before the file, on the
  // file this write read.
  await checkAppDbWrite(reg.id, reg.storagePath);
  await mkdir(path.dirname(reg.storagePath), { recursive: true });
  const res = (await runAppSql(reg.storagePath, {
    sql,
    params: bound,
    mode: 'run',
    readOnly: false,
    ...(opts.callerKey ? { callerKey: opts.callerKey } : {}),
    ...(opts.dataOnly ? { dataOnly: true } : {}),
  })) as DbExecResult;
  await trackAppDbSize(reg);
  return res;
}

/** Best-effort: keep the registry's size_bytes truthful after a write (a write
 *  is the only thing that grows the file). Never fail the write over this. */
async function trackAppDbSize(reg: AppDbRegistry): Promise<void> {
  try {
    const { size } = await stat(reg.storagePath);
    await db
      .update(appDatabases)
      .set({ sizeBytes: size, updatedAt: new Date() })
      .where(eq(appDatabases.id, reg.id));
  } catch {
    /* size tracking is best-effort */
  }
}

/** Every so many statements of a batch, let the server's other requests run:
 *  the text checks of thousands of statements are real work on the main thread. */
async function breathe(i: number): Promise<void> {
  if (i % 100 === 99) await new Promise((r) => setImmediate(r));
}

/**
 * Run an app's write call: all its statements or none, the guard read first
 * under the write lock (runAppDataBatch). Rows only, whoever calls. The same
 * text checks, viewer fill and checked statement as one statement's write, so
 * this needs no rights check of its own: the route's and the database's are
 * the ones a write has. Each app-text failure names its place in the batch
 * (AppSqlBatchError). The core an action job can call as well: it knows
 * nothing of HTTP.
 */
export async function appDbBatch(
  ownerId: string,
  appNodeId: string,
  batch: AppDbBatch,
  schema?: AppDbSchema,
  opts: AppDbCaller = {},
): Promise<AppDbBatchResult> {
  const total = batch.statements.length;
  const placed = async <T>(at: AppSqlBatchPlace, fn: () => T | Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof AppSqlError) throw new AppSqlBatchError(at, total, err.message);
      throw err;
    }
  };
  if (batch.guard) await placed('guard', () => assertSafe(batch.guard!.sql));
  for (const [i, st] of batch.statements.entries()) {
    await placed(i, () => assertSafe(st.sql));
    await breathe(i);
  }

  const reg = await ensureAppDatabase(ownerId, appNodeId, schema);
  // The viewer is looked up once, whatever number of statements name it.
  const thunk = viewerThunk(ownerId, appNodeId, reg.id, opts);
  let me: Promise<AppViewer> | undefined;
  const viewer = thunk && (() => (me ??= thunk()));
  const bound = async (at: AppSqlBatchPlace, st: AppSqlBatchStatement) => ({
    sql: st.sql,
    params: await placed(at, () => bindViewerParams(st.sql, st.params, viewer)),
  });
  const guard = batch.guard ? await bound('guard', batch.guard) : undefined;
  const statements: AppSqlBatchStatement[] = [];
  for (const [i, st] of batch.statements.entries()) {
    statements.push(await bound(i, st));
    await breathe(i);
  }

  // The store broker: the checked statement before the file, on the
  // file this write read.
  await checkAppDbWrite(reg.id, reg.storagePath);
  await mkdir(path.dirname(reg.storagePath), { recursive: true });
  const changes = await runAppDataBatch(reg.storagePath, statements, {
    ...(guard ? { guard } : {}),
    ...(opts.callerKey ? { callerKey: opts.callerKey } : {}),
  });
  await trackAppDbSize(reg);
  return { changes };
}

/** One app timer run, as its app's run log keeps it (docs/app-timers.md). */
export type AppTimerRunRow = {
  timerId: string;
  /** ISO time the run started (UTC): text, so it orders and compares. */
  ranAt: string;
  ok: boolean;
  ms: number;
  /** The tool's output as JSON text (null on a failure). */
  result: string | null;
  /** A fixed short text on a failure (never a caught error's). */
  error: string | null;
  /** The rules the run was judged at ('admin' or 'team'), null when it
   *  failed before it was judged. */
  level: 'admin' | 'team' | null;
};

/** The rows one prune removes at most (per timer, and of timers gone). */
export const APP_TIMER_PRUNE_BATCH = 1000;

/** The run log's shape: id, the timer, when, ok, how long, the result JSON,
 *  the fixed error text and the rules the run was judged at. Created by the
 *  first run, never by app SQL; the timer batch holds the live table to it
 *  (a table of the name that is not this one is moved aside). */
const TIMER_RUNS_INDEX_NAME = `${APP_TIMER_RUNS_TABLE}_timer_ran`;
const TIMER_RUNS_DDL: AppTimerRunsDdl = {
  table: `CREATE TABLE IF NOT EXISTS "${APP_TIMER_RUNS_TABLE}" (
  id INTEGER PRIMARY KEY,
  timer_id TEXT NOT NULL,
  ran_at TEXT NOT NULL,
  ok INTEGER NOT NULL,
  ms INTEGER NOT NULL,
  result TEXT,
  error TEXT,
  level TEXT
)`,
  index: `CREATE INDEX IF NOT EXISTS "${TIMER_RUNS_INDEX_NAME}" ON "${APP_TIMER_RUNS_TABLE}" (timer_id, ran_at)`,
  indexName: TIMER_RUNS_INDEX_NAME,
};

/**
 * Append one app timer run to the app's own database, in the reserved run
 * log (`_timer_runs`, made on the first run), and prune in the same
 * transaction: this timer's rows older than `keepDays`, and the rows of
 * timers no longer set (`liveTimerIds`), each at most APP_TIMER_PRUNE_BATCH
 * a run. Through the same store broker as an app write (the registry row,
 * the declared schema, the checked statement, the file and size caps): a
 * write past APP_SQL_MAX_DB_MB fails with SQLITE_FULL and rolls back
 * whole; `pruneOnly` then frees what it may without the new row. A run
 * at team rules removes every row of the timer kept at admin rules (the
 * app is now held beyond Admin: its members read the log). The server's
 * own batch (runAppTimerRunsBatch), which first sets the reserved objects
 * right: app SQL reads the log and never changes it. System work only (the
 * scheduler), never in a scope. Answers what the batch set right (a moved
 * table, a dropped trigger, view or index).
 */
export async function appTimerRecordRun(
  ownerId: string,
  appNodeId: string,
  run: AppTimerRunRow,
  opts: {
    keepDays: number;
    liveTimerIds: readonly string[];
    schema?: AppDbSchema;
    pruneOnly?: boolean;
    /** The app runs below admin rules now (appHeldBelowAdmin): every row
     *  of the app kept at admin rules goes, whatever timer wrote it and
     *  whatever this run came to. */
    purgeAdmin?: boolean;
  },
): Promise<string[]> {
  const reg = await ensureAppDatabase(ownerId, appNodeId, opts.schema);
  await checkAppDbWrite(reg.id, reg.storagePath);
  await mkdir(path.dirname(reg.storagePath), { recursive: true });
  const cutoff = new Date(Date.parse(run.ranAt) - opts.keepDays * 86_400_000).toISOString();
  const statements = [
    { sql: TIMER_RUNS_DDL.table, params: [] },
    { sql: TIMER_RUNS_DDL.index, params: [] },
    ...(opts.purgeAdmin
      ? [{ sql: `DELETE FROM "${APP_TIMER_RUNS_TABLE}" WHERE level = 'admin'`, params: [] }]
      : run.level === 'team'
        ? [
            {
              sql: `DELETE FROM "${APP_TIMER_RUNS_TABLE}" WHERE timer_id = ? AND level = 'admin'`,
              params: [run.timerId],
            },
          ]
        : []),
    {
      sql: `DELETE FROM "${APP_TIMER_RUNS_TABLE}" WHERE id IN (SELECT id FROM "${APP_TIMER_RUNS_TABLE}" WHERE timer_id = ? AND ran_at < ? ORDER BY id LIMIT ${APP_TIMER_PRUNE_BATCH})`,
      params: [run.timerId, cutoff],
    },
    {
      sql: `DELETE FROM "${APP_TIMER_RUNS_TABLE}" WHERE id IN (SELECT id FROM "${APP_TIMER_RUNS_TABLE}" WHERE timer_id NOT IN (SELECT value FROM json_each(?)) ORDER BY id LIMIT ${APP_TIMER_PRUNE_BATCH})`,
      params: [JSON.stringify([...new Set([run.timerId, ...opts.liveTimerIds])])],
    },
    ...(opts.pruneOnly
      ? []
      : [
          {
            sql: `INSERT INTO "${APP_TIMER_RUNS_TABLE}" (timer_id, ran_at, ok, ms, result, error, level) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            params: [
              run.timerId,
              run.ranAt,
              run.ok ? 1 : 0,
              Math.max(0, Math.round(run.ms)),
              run.result,
              run.error,
              run.level,
            ],
          },
        ]),
  ];
  // A failure is the runner's AppSqlError: the caller reads only whether
  // the file was full (isAppDbFull).
  const { setRight } = await runAppTimerRunsBatch(reg.storagePath, statements, TIMER_RUNS_DDL);
  try {
    const { size } = await stat(reg.storagePath);
    await db
      .update(appDatabases)
      .set({ sizeBytes: size, updatedAt: new Date() })
      .where(eq(appDatabases.id, reg.id));
  } catch {
    /* size tracking is best-effort */
  }
  return setRight;
}

/**
 * Remove the rows one timer kept at admin rules from its app's run log: the
 * timer was switched off or deleted (app_timer_set, app_timer_delete), so
 * no run of it will prune them again. In the caller's scope, as an app's
 * own write (appDbExec): the registry is read, never made, and an app with
 * no database file has nothing to remove. Through the same timer batch as
 * the record (the reserved objects set right first). Answers how many rows
 * went.
 */
export async function appTimerPurgeAdminRows(
  ownerId: string,
  appNodeId: string,
  timerId: string,
): Promise<number> {
  const reg = await lookupAppDatabase(ownerId, appNodeId);
  if (!reg || !(await fileExists(reg.storagePath))) return 0;
  await checkAppDbWrite(reg.id, reg.storagePath);
  const { changes } = await runAppTimerRunsBatch(
    reg.storagePath,
    [
      { sql: TIMER_RUNS_DDL.table, params: [] },
      { sql: TIMER_RUNS_DDL.index, params: [] },
      {
        sql: `DELETE FROM "${APP_TIMER_RUNS_TABLE}" WHERE timer_id = ? AND level = 'admin'`,
        params: [timerId],
      },
    ],
    TIMER_RUNS_DDL,
  );
  return changes[2] ?? 0;
}

/** Whether an error from appTimerRecordRun is the database file cap
 *  (SQLITE_FULL: "database or disk is full"). */
export function isAppDbFull(err: unknown): boolean {
  return /database or disk is full|SQLITE_FULL/i.test(errorMessage(err));
}

/**
 * Record that a CLIENT login wrote this app's database: set once, on the
 * first client write, and never cleared, so a Table
 * exported from the app stays client-sourced after the app is raised above
 * client (packages/tools/src/client-sourced.ts). The client db-broker calls
 * it after a successful exec, so the registry row exists.
 */
export async function markAppClientWritten(ownerId: string, appNodeId: string): Promise<void> {
  await db
    .update(appDatabases)
    .set({ clientWrittenAt: new Date() })
    .where(
      and(
        eq(appDatabases.appNodeId, appNodeId),
        eq(appDatabases.ownerId, ownerId),
        isNull(appDatabases.clientWrittenAt),
      ),
    );
}

// ── Bulk seeding (authoring tools) ───────────────────────────────────────────

export type AppDbSeedResult = {
  inserted: number;
  deleted: number;
  table: string;
  columns: string[];
};

/** SQLite identifier we accept for a seed target table (no quoting tricks). */
const TABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Why a seed's target table is refused: a bad name, or not in the app's
 *  database (with the tables that are). */
function seedTableError(table: string, knownTables: string[] | null): Error {
  if (knownTables === null) {
    return new Error(
      `table '${table}' is not a valid table name — use the exact name from the declared schema (app_db_schema_set)`,
    );
  }
  return new Error(
    `table '${table}' does not exist in this app's database — declare it via app_db_schema_set first` +
      (knownTables.length ? ` (existing tables: ${knownTables.join(', ')})` : ''),
  );
}

/** Whether `table` may be a seed target at all (no quoting tricks, no
 *  SQLite internals). */
export function isSeedTableName(table: string): boolean {
  return TABLE_NAME.test(table) && !table.toLowerCase().startsWith('sqlite_');
}

/**
 * The seed plan: every row checked against the LIVE `columns`, then one
 * INSERT per row (an empty `DELETE` first with `replace`). Pure, so the rules
 * are testable without a file; the statements run in one transaction in a
 * SQL child (not the main thread, where a writer holding the file's lock
 * could stall the whole process for up to busy_timeout). Values must be
 * string/number/boolean/null (booleans stored
 * as 1/0).
 */
export function planSeedStatements(
  table: string,
  columns: string[],
  rows: Record<string, unknown>[],
  opts: { replace?: boolean } = {},
): { sql: string; params: unknown[] }[] {
  if (!isSeedTableName(table)) throw seedTableError(table, null);
  const colSet = new Set(columns);
  const statements: { sql: string; params: unknown[] }[] = [];
  if (opts.replace) statements.push({ sql: `DELETE FROM "${table}"`, params: [] });
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] ?? {};
    const keys = Object.keys(row);
    if (!keys.length) throw new Error(`row ${i} is empty — every row needs at least one column`);
    const values: unknown[] = [];
    for (const k of keys) {
      if (!colSet.has(k)) {
        throw new Error(
          `row ${i} has unknown column '${k}' — this table's columns are: ${columns.join(', ')}`,
        );
      }
      const v = row[k];
      if (v === null || v === undefined) values.push(null);
      else if (typeof v === 'boolean') values.push(v ? 1 : 0);
      else if (typeof v === 'string' || typeof v === 'number') values.push(v);
      else {
        throw new Error(
          `row ${i} column '${k}' has a ${Array.isArray(v) ? 'array' : typeof v} value — seed values must be string, number, boolean, or null (JSON-encode nested data yourself if the column stores it)`,
        );
      }
    }
    const colList = keys.map((k) => `"${k}"`).join(', ');
    const placeholders = keys.map(() => '?').join(', ');
    statements.push({
      sql: `INSERT INTO "${table}" (${colList}) VALUES (${placeholders})`,
      params: values,
    });
  }
  return statements;
}

/**
 * Bulk-insert rows into ONE table of an app's own database, atomically — the
 * authoring-time counterpart of the app's runtime `host.db.exec`, so an agent
 * can load reference data without routing thousands of single-row execs through
 * the iframe bridge. Provisions the DB (applying the declared DDL) when this is
 * the first touch. All-or-nothing: any bad row rolls the whole batch back.
 */
export async function appDbSeedRows(
  ownerId: string,
  appNodeId: string,
  table: string,
  rows: Record<string, unknown>[],
  opts: { replace?: boolean } = {},
  schema?: AppDbSchema,
): Promise<AppDbSeedResult> {
  if (!isSeedTableName(table)) throw seedTableError(table, null);
  const reg = await ensureAppDatabase(ownerId, appNodeId, schema);
  // Under the registry row lock. A seed may
  // run for APP_SCHEMA_TIMEOUT_MS, far past a restore's drain: without the
  // lock it could commit into the old file's WAL, and its close could remove
  // the restored file's sidecars. A restore takes the same lock for its swap,
  // so it waits for the seed; a seed that waited on a restore sees the marker
  // and is refused as busy. The store broker: the checked statement
  // (the revision bump, which takes the lock) comes first, before the file
  // is even read.
  let columns: string[] = [];
  const changes = await db.transaction(async (tx) => {
    await bumpWriteSeq(tx, reg.id, reg.storagePath);
    if (await isRestoring(reg.storagePath)) throw new AppDbRestoringError();
    if (!(await fileExists(reg.storagePath))) (await openSqlite(reg.storagePath)).close();
    const read = (q: string) =>
      runAppSql(reg.storagePath, { sql: q, mode: 'all', readOnly: true }) as Promise<DbRows>;
    columns = (await read(`PRAGMA table_info("${table}")`)).map((c) => String(c.name));
    if (!columns.length) {
      const known = (
        await read(
          "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
      ).map((t) => String(t.name));
      throw seedTableError(table, known);
    }
    return runAppSqlBatch(reg.storagePath, planSeedStatements(table, columns, rows, opts));
  });
  // Same best-effort size tracking as appDbExec.
  try {
    const { size } = await stat(reg.storagePath);
    await db
      .update(appDatabases)
      .set({ sizeBytes: size, updatedAt: new Date() })
      .where(eq(appDatabases.id, reg.id));
  } catch {
    /* size tracking is best-effort */
  }
  return {
    inserted: rows.length,
    deleted: opts.replace ? (changes[0] ?? 0) : 0,
    table,
    columns,
  };
}

// ── Read-only access (agent tools) ──────────────────────────────────────────

export type AppDbSchemaTable = { name: string; sql: string };
export type AppDbSummary = {
  appNodeId: string;
  title: string;
  sizeBytes: number;
  updatedAt: string;
};

/** Owner-scoped registry lookup that creates NOTHING (unlike ensureRegistry).
 *  Returns null when the app has no database registered for this owner. */
async function lookupAppDatabase(
  ownerId: string,
  appNodeId: string,
  q: Pick<typeof db, 'select'> = db,
): Promise<{
  id: string;
  storagePath: string;
  schemaVersion: number;
  sizeBytes: number;
  writeSeq: number;
} | null> {
  const [row] = await q
    .select({
      id: appDatabases.id,
      storagePath: appDatabases.storagePath,
      schemaVersion: appDatabases.schemaVersion,
      sizeBytes: appDatabases.sizeBytes,
      writeSeq: sql<number>`${appDatabases.writeSeq}::float8`,
    })
    .from(appDatabases)
    .where(and(eq(appDatabases.appNodeId, appNodeId), eq(appDatabases.ownerId, ownerId)))
    .limit(1);
  return row ? { ...row, writeSeq: Number(row.writeSeq) } : null;
}

/**
 * Run a READ query against an app's own SQLite for an AGENT (not the app's own
 * runtime). Opens read-only so no statement can mutate; `assertSafe` still
 * blocks ATTACH/DETACH/PRAGMA/VACUUM INTO (a read-only ATTACH would still let
 * the query read ANOTHER file). An app with no database yet (no registry row,
 * or the file never materialized because nothing was written) returns empty —
 * NOT an error, and never creates the file. An app whose file is gone although
 * it held data throws AppDbMissingError: "no rows" would be a lie.
 */
export async function appDbReadQuery(
  ownerId: string,
  appNodeId: string,
  sql: string,
  params: unknown[] = [],
  /** A person the read is for (a picture of the app, app_render): fills
   *  the `:host_me_*` parameters as appViewerPeek answers, creating
   *  nothing. Absent: no person runs the app here, so SQL that uses one is
   *  refused. A caller-sent value for one is refused either way. */
  person?: { viewer: AppViewerSubject; callerKey?: string },
): Promise<{ rows: DbRows; empty: boolean }> {
  assertSafe(sql);
  const viewer = person ? () => appViewerPeek(ownerId, appNodeId, person.viewer) : null;
  const bound = await bindViewerParams(sql, params, viewer);
  const reg = await lookupAppDatabase(ownerId, appNodeId);
  if (!reg) return { rows: [], empty: true };
  if (await isRestoring(reg.storagePath)) throw new AppDbRestoringError();
  await assertNotLost(appNodeId, reg);
  if (!(await fileExists(reg.storagePath))) return { rows: [], empty: true };
  const rows = (await runAppSql(reg.storagePath, {
    sql,
    params: bound,
    mode: 'all',
    readOnly: true,
    ...(person?.callerKey ? { callerKey: person.callerKey } : {}),
  })) as DbRows;
  return { rows, empty: false };
}

/**
 * What `host.me()` answers for this person in this app, creating NOTHING
 * (appViewerFor creates the registry row and the salt on first use): for a
 * picture of the app (app_render), which never writes. An app with no
 * registry row or no salt yet answers its person with `id: null`; the live
 * app makes both the first time someone opens it.
 */
export async function appViewerPeek(
  ownerId: string,
  appNodeId: string,
  subject: AppViewerSubject,
): Promise<AppViewer> {
  const reg = await lookupAppDatabase(ownerId, appNodeId);
  let salt: string | null = null;
  if (reg) {
    const [row] = await db
      .select({ salt: appDatabases.viewerSalt })
      .from(appDatabases)
      .where(eq(appDatabases.id, reg.id))
      .limit(1);
    salt = row?.salt ?? null;
  }
  // The name is read either way; with no salt the id is left out, never
  // made from a stand-in.
  const viewer = await resolveAppViewer(ownerId, subject, async () => salt ?? 'none');
  return salt ? viewer : { ...viewer, id: null };
}

/** The app's live table/view schema, read from `sqlite_master` (the actual
 *  applied schema, not the declared DDL — so it can't drift). Empty when the app
 *  has no database file yet. */
export async function appDbSchema(ownerId: string, appNodeId: string): Promise<AppDbSchemaTable[]> {
  const reg = await lookupAppDatabase(ownerId, appNodeId);
  if (!reg) return [];
  await assertNotLost(appNodeId, reg);
  if (!(await fileExists(reg.storagePath))) return [];
  // In a SQL child, read-only: not on the main thread.
  const rows = (await runAppSql(reg.storagePath, {
    sql: "SELECT name, sql FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY name",
    mode: 'all',
    readOnly: true,
  })) as { name: string; sql: string }[];
  return rows.map((r) => ({ name: r.name, sql: r.sql }));
}

export type AppDbColumn = { name: string; type: string; notNull: boolean; pk: boolean };
export type AppDbTableDetail = {
  name: string;
  kind: 'table' | 'view';
  columns: AppDbColumn[];
  /** Rows in a table; null for a view, and for a table past the count
   *  budget (APP_DB_COUNT_TABLES_MAX). */
  rowCount: number | null;
};
/** Tables whose rows `appDbTableDetails` counts; past it, null. */
export const APP_DB_COUNT_TABLES_MAX = 50;

/** A SQLite identifier quoted for SQL text: the name comes from
 *  sqlite_master, never from a caller. */
function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * The tables and views of an app's database with their columns and row
 * counts, and the schema version on record (the MCP `app_data_schema`).
 * Read-only in a SQL child. With `schema` (the app's declared one), the
 * database is first provisioned and brought to it, as the app's own run
 * does (ensureAppDatabase): a caller reads the tables the app will have,
 * not an empty list before its first use. Without it, empty when the app
 * has no database yet. An app whose file is gone although it held data
 * throws AppDbMissingError.
 */
export async function appDbTableDetails(
  ownerId: string,
  appNodeId: string,
  opts: { callerKey?: string; schema?: AppDbSchema; provision?: AppDbCaller['provision'] } = {},
): Promise<{ schemaVersion: number; tables: AppDbTableDetail[] }> {
  const schema = opts.schema;
  if (schema) await provisioner(opts)(() => ensureAppDatabase(ownerId, appNodeId, schema));
  const reg = await lookupAppDatabase(ownerId, appNodeId);
  if (!reg) return { schemaVersion: 0, tables: [] };
  if (await isRestoring(reg.storagePath)) throw new AppDbRestoringError();
  await assertNotLost(appNodeId, reg);
  if (!(await fileExists(reg.storagePath))) return { schemaVersion: reg.schemaVersion, tables: [] };
  const read = async (sql: string) =>
    (await runAppSql(reg.storagePath, {
      sql,
      mode: 'all',
      readOnly: true,
      ...(opts.callerKey ? { callerKey: opts.callerKey } : {}),
    })) as Record<string, unknown>[];
  const objects = (await read(
    "SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name",
  )) as { name: string; type: string }[];
  const tables: AppDbTableDetail[] = [];
  let counted = 0;
  for (const o of objects) {
    const cols = (await read(`PRAGMA table_info(${quoteIdent(o.name)})`)) as {
      name: string;
      type: string;
      notnull: number;
      pk: number;
    }[];
    const kind = o.type === 'view' ? 'view' : 'table';
    let rowCount: number | null = null;
    if (kind === 'table' && counted < APP_DB_COUNT_TABLES_MAX) {
      counted += 1;
      const [row] = (await read(`SELECT count(*) AS n FROM ${quoteIdent(o.name)}`)) as {
        n: number;
      }[];
      rowCount = Number(row?.n ?? 0);
    }
    tables.push({
      name: o.name,
      kind,
      columns: cols.map((c) => ({
        name: c.name,
        type: c.type || '',
        notNull: Number(c.notnull) === 1,
        pk: Number(c.pk) > 0,
      })),
      rowCount,
    });
  }
  return { schemaVersion: reg.schemaVersion, tables };
}

/** Every app of this owner that has a registered database, with its title +
 *  size — the agent's discovery list for "what can I query". */
export async function listAppDatabaseSummaries(ownerId: string): Promise<AppDbSummary[]> {
  const rows = await db
    .select({
      appNodeId: appDatabases.appNodeId,
      sizeBytes: appDatabases.sizeBytes,
      updatedAt: appDatabases.updatedAt,
      title: nodes.title,
    })
    .from(appDatabases)
    .innerJoin(nodes, eq(nodes.id, appDatabases.appNodeId))
    .where(eq(appDatabases.ownerId, ownerId));
  return rows.map((r) => ({
    appNodeId: r.appNodeId,
    title: r.title,
    sizeBytes: r.sizeBytes,
    updatedAt: r.updatedAt.toISOString(),
  }));
}

// ── Backup ───────────────────────────────────────────────────────────────────

export type AppDbSnapshotEntry = { ownerId: string; appNodeId: string; bytes: number };
export type AppDbSnapshotReport = {
  snapshotted: AppDbSnapshotEntry[];
  /** Registry rows whose file is absent — already-lost data, NOT snapshotted. */
  missing: { ownerId: string; appNodeId: string; storagePath: string }[];
  /** Rows that errored on open/vacuum (e.g. lock contention past busy_timeout). */
  failed: { ownerId: string; appNodeId: string; error: string }[];
};

/** Where an app's snapshot lands under destDir — mirrors the live layout
 *  (<destDir>/<owner>/<app>.sqlite) so a restore drops straight back into
 *  APP_DB_DIR without any path rewriting. */
export function snapshotDestPath(
  destDir: string,
  ownerId: string,
  appNodeId: string,
  storagePath?: string,
): string {
  // The file's own name (a revision a restore flipped to), so the
  // restore script puts it back where storage_path points.
  return path.join(
    destDir,
    ownerId,
    storagePath ? path.basename(storagePath) : `${appNodeId}.sqlite`,
  );
}

/**
 * Consistent-snapshot EVERY registered per-app SQLite database (every revision
 * of its file on disk) into destDir via
 * `VACUUM INTO` — SQLite's online-backup primitive, so each snapshot is a
 * transactionally consistent, compacted copy even while an app writes
 * concurrently (no raw-file copy race, no sqlite3 CLI dependency). The per-app
 * files live on a separate volume from Postgres, so `pg_dump` alone misses
 * them; this is what folds them into the backup.
 *
 * Returns a report so the caller surfaces partial failures LOUDLY — a backup
 * that silently skips a database is exactly the durability gap this closes. A
 * registry row whose file is gone is reported as `missing` rather than letting
 * openSqlite's self-heal mkdir back up a phantom empty DB.
 */
export async function snapshotAllAppDatabases(
  destDir: string,
  opts: { dumpStartedAt?: number } = {},
): Promise<AppDbSnapshotReport> {
  // Bounded: with the dump's start, a revision the sweep
  // had already marked unreferenced before it is left out (no restored row
  // can name it); without it, every revision goes.
  const leaveOut =
    opts.dumpStartedAt !== undefined ? markedBefore(appDbRoot(), opts.dumpStartedAt) : () => false;
  // The file each row names, through the one spec of which columns name a
  // store's files (STORE_FILE_COLUMNS); the owner only for the folder of a
  // path outside the root's layout.
  const owners = new Map(
    (
      await db
        .select({ appNodeId: appDatabases.appNodeId, ownerId: appDatabases.ownerId })
        .from(appDatabases)
    ).map((o) => [o.appNodeId, o.ownerId]),
  );
  const rows = (await storeRows('appdb'))
    .filter((r) => r.columns?.[0])
    .map((r) => ({
      ownerId: owners.get(r.node) ?? '-',
      appNodeId: r.node,
      storagePath: r.columns![0]!,
    }));
  const report: AppDbSnapshotReport = { snapshotted: [], missing: [], failed: [] };
  // The apps' own snapshots (History tab) ride along: immutable files, so a
  // hard link is as good as a copy and costs no disk. A restored box keeps
  // every app's history.
  const snapshots = path.join(appDbRoot(), '_snapshots');
  if (await fileExists(snapshots)) {
    try {
      await linkHistoryTree(snapshots, path.join(destDir, '_snapshots'));
    } catch (err) {
      report.failed.push({ ownerId: '-', appNodeId: '_snapshots', error: errorMessage(err) });
    }
  }
  for (const r of rows) {
    if (!(await fileExists(r.storagePath))) {
      report.missing.push({
        ownerId: r.ownerId,
        appNodeId: r.appNodeId,
        storagePath: r.storagePath,
      });
    }
    // The live layout under APP_DB_DIR (<owner>/<app>.sqlite as
    // storage_path records it): an app folded in from a member's space
    // keeps its file under the space's directory while its row's owner is
    // the brain, and the restore script puts it back where storage_path says.
    const live = path.relative(appDbRoot(), r.storagePath);
    const layoutOwner =
      !live.startsWith('..') && path.dirname(live) !== '.' && !path.dirname(live).includes(path.sep)
        ? path.dirname(live)
        : r.ownerId;
    // EVERY revision of the app's database on disk, not only the one the
    // row names now: the Postgres dump ran first, and
    // a restore since then flipped the row to a new file while the dump
    // names the old one (the sweep keeps it for a grace period).
    for (const file of appRevisionFiles(path.dirname(r.storagePath), r.appNodeId)) {
      if (file !== r.storagePath && leaveOut(file)) continue;
      const destFile = snapshotDestPath(destDir, layoutOwner, r.appNodeId, file);
      try {
        await mkdir(path.dirname(destFile), { recursive: true });
        await rm(destFile, { force: true }); // VACUUM INTO refuses an existing target
        // In a SQL child: a 256 MB VACUUM INTO on the main thread would
        // freeze the process that runs the backup.
        await copyAppDbFile(file, destFile);
        const { size } = await stat(destFile);
        report.snapshotted.push({ ownerId: r.ownerId, appNodeId: r.appNodeId, bytes: size });
      } catch (err) {
        report.failed.push({
          ownerId: r.ownerId,
          appNodeId: r.appNodeId,
          error: errorMessage(err),
        });
      }
    }
  }
  return report;
}

/** Every on-disk file SQLite may create for one database: the file itself plus
 *  the rollback-journal / WAL sidecars. We clean all of them on delete. */
export function appDbFiles(storagePath: string): string[] {
  return [storagePath, ...SQLITE_SIDECARS.map((suffix) => `${storagePath}${suffix}`)];
}

// ── Snapshots (the file half; app-snapshots.ts keeps the rows) ─────────────

/**
 * Copy an app's live database to `destAbs` (which must not exist): a VACUUM
 * INTO in a SQL child, consistent while the app writes, off the event loop.
 * Null when the app has no file yet (nothing stored, nothing to keep);
 * AppDbMissingError when it had data and lost it.
 */
export async function snapshotAppDatabase(
  ownerId: string,
  appNodeId: string,
  destAbs: string,
  /** The caller's transaction (a snapshot under the app's history lock):
   *  the registry read runs on it, never on a second connection. */
  q: Pick<typeof db, 'select'> = db,
): Promise<{
  bytes: number;
  schemaVersion: number;
  storagePath: string;
  writeSeq: number;
} | null> {
  const reg = await lookupAppDatabase(ownerId, appNodeId, q);
  if (!reg) return null;
  await assertNotLost(appNodeId, reg);
  if (!(await fileExists(reg.storagePath))) return null;
  await mkdir(path.dirname(destAbs), { recursive: true });
  const tmp = `${destAbs}.tmp-${process.pid}-${Date.now()}`;
  try {
    await copyAppDbFile(reg.storagePath, tmp);
    await rename(tmp, destAbs);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
  const { size } = await stat(destAbs);
  // The file the copy was taken of: a snapshot's flip checks the row still
  // names it (a restore may have flipped it meanwhile).
  return {
    bytes: size,
    schemaVersion: reg.schemaVersion,
    storagePath: reg.storagePath,
    writeSeq: reg.writeSeq,
  };
}

/** How long a restore waits, after its marker is down, for statements that
 *  had already opened the file: the longest a statement may run
 *  (APP_SQL_TIMEOUT_MS, read at call time), plus a margin. A statement past
 *  it is killed with its process (app-sql-runner). The server's longer writes
 *  (a schema script, a seed batch) hold the registry row lock instead, which
 *  the swap takes too. */
export function appDbRestoreDrainMs(): number {
  return appSqlTimeoutMs() + 750;
}

/**
 * Put a snapshot's database back as the app's live file. The marker beside
 * the live file stops new statements in every
 * process (the brokers and the SQL child both check it) and the drain waits
 * out the ones already running; the registry row lock waits out a schema
 * applier. Then the snapshot is copied next to the live file, the live
 * file's WAL and shared-memory sidecars go (they belong to the old file and
 * SQLite would replay them into the new one), and the copy is renamed over.
 * The registry takes the snapshot's schema version, so the declared schema
 * re-applies only when the restored manifest is newer than it.
 */
export async function restoreAppDatabaseFile(
  ownerId: string,
  appNodeId: string,
  snapshotAbs: string,
  schemaVersion: number,
  opts: { drainMs?: number } = {},
): Promise<{ bytes: number }> {
  const reg = await ensureRegistry(ownerId, appNodeId);
  const marker = restoreMarker(reg.storagePath);
  await mkdir(path.dirname(reg.storagePath), { recursive: true });
  await writeFile(marker, String(Date.now()));
  let flipStarted = false;
  let flipped = false;
  try {
    await new Promise((r) => setTimeout(r, opts.drainMs ?? appDbRestoreDrainMs()));
    // The store broker: the snapshot is staged as a new
    // revision of the file (no row points at it), then one short transaction
    // checks the row as the caller (the revision bump, which takes the row
    // lock the schema applier and a seed hold) and points it at the stage.
    // The old file, and its sidecars, are the sweep's.
    const next = appDbRevisionPath(reg.storagePath, appNodeId);
    return await stageThenFlip(
      async () => {
        try {
          await copyFile(snapshotAbs, next);
          const fh = await open(next, 'r+');
          try {
            await fh.sync();
          } finally {
            await fh.close();
          }
          return next;
        } catch (err) {
          await rm(next, { force: true });
          throw err;
        }
      },
      async (staged) => {
        const { size } = await stat(staged);
        // Fresh marker for the flip itself (a slow drain must not age it out).
        const now = new Date();
        await utimes(marker, now, now);
        flipStarted = true;
        await db.transaction((tx) =>
          inFlipTransaction(async () => {
            oneRow(
              'appdb',
              await tx
                .update(appDatabases)
                .set({
                  storagePath: staged,
                  writeSeq: sql`${appDatabases.writeSeq} + 1`,
                  schemaVersion,
                  sizeBytes: size,
                  updatedAt: new Date(),
                })
                .where(eq(appDatabases.id, reg.id))
                .returning({ id: appDatabases.id }),
              'app database',
            );
          }),
        );
        flipped = true;
        return { bytes: size };
      },
      // Only a flip known not to have landed removes the stage; after one
      // that may have committed it stays,
      // so a restored app never points at a removed file.
      removeSqliteFile,
    );
  } catch (err) {
    // A lost COMMIT acknowledgement may have landed: ask the row. If it moved,
    // or it cannot be read, the marker stays and ages out, as after a flip, so
    // nothing lands in a file no row names.
    if (flipStarted && !flipNeverLanded(err)) {
      flipped = await lookupAppDatabase(ownerId, appNodeId).then(
        (now) => now?.storagePath !== reg.storagePath,
        () => true,
      );
    }
    throw err;
  } finally {
    // After a flip the marker stays on the old file, the one a statement
    // that read the row earlier and still waits for a child would open: it
    // answers busy instead of landing in a file nothing names any more. Nobody
    // reads the old path after that, and the sweep takes the marker with the
    // file. A flip known not to have landed leaves the old file live, so its
    // marker goes, and so does a flip an outer transaction rolls back.
    if (flipped) afterOuterRollback(() => rm(marker, { force: true }));
    else await rm(marker, { force: true });
  }
}

/** Where an app's database file lives, or null when it never had one. Read
 *  BEFORE the app is deleted: the registry row cascades away with the node. */
export async function appDatabasePath(ownerId: string, appNodeId: string): Promise<string | null> {
  return (await lookupAppDatabase(ownerId, appNodeId))?.storagePath ?? null;
}

/**
 * Remove an app's on-disk SQLite file(s), given the path read before the app
 * was deleted (the files go AFTER the node, so a delete that
 * fails leaves the app with its data, never an app with none). Idempotent
 * (`force` ignores a missing file).
 */
export async function removeAppDatabaseFiles(storagePath: string): Promise<void> {
  await Promise.all(appDbFiles(storagePath).map((f) => rm(f, { force: true })));
}
