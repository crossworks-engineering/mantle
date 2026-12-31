/**
 * Shared helpers for the DB tests (`*.db.test.ts`). NOT a test file (no
 * `.test.ts`), so vitest does not collect it; imported as
 * `@mantle/db/test-support`. Nothing in the product imports it.
 *
 * Why each helper exists:
 *  - ensureTestAnchor: several test files need the brain's anchor (the one
 *    `is_owner` login, `mantle_brain_id()`). Each used to create one when none
 *    existed and delete it (and its brain space) at the end. `nodes.owner_id`
 *    cascades from spaces, so on a fresh database (CI) one file could delete
 *    another file's brain rows mid-test. Now one anchor is made once, by
 *    whichever file asks first, and no test ever deletes it.
 *  - notifyBarrier / pollUntil: tests that check what reached a LISTEN channel
 *    used to sleep a fixed 250 to 400 ms, which flakes under load. A barrier
 *    sends its own sentinel on the channel and waits (with a deadline) until
 *    it arrives: Postgres delivers notifications in commit order, so by then
 *    every notification committed before it has arrived too.
 *  - setLoginRoleUnguarded: a test that pins what the code does after a
 *    login's role changes sets the role directly. The client role guard
 *    (0200) is gone since 0272, so this is a plain UPDATE; since 0330's
 *    role guard it needs a superuser client (`asSuperuser` below).
 *  - asSuperuser: login fixtures with a role other than member (0330's
 *    role guard refuses them on the app's pools under the runtime role).
 *  - createReadOnlyRole: a read path must be served by a database that
 *    refuses writes (a read-only replica, the public demo's reader role). A
 *    test proves it by running the read as a login that can SELECT
 *    everything and write nothing.
 *  - createMigratedScratchDatabase: a test that DROPs or re-creates tables
 *    takes locks on `nodes` that deadlock with other test files deleting
 *    nodes. Such a test runs on a database of its own, migrated from scratch
 *    and dropped after, so it shares no table with anything running in
 *    parallel.
 *  - createScratchDatabaseBefore: the same, migrated up to one migration, so
 *    a test can build the world that migration meets and then run it.
 *  - createEmptyScratchDatabase: the same database before anything is put in
 *    it (no init scripts, no migration): what a dump is restored into
 *    (dump-restore.db.test.ts).
 *  - findPgTools: pg_dump and pg_restore must be at least as new as the
 *    server. CI and the workstation run Postgres in a local Docker
 *    container, so the tests that dump and restore use the tools inside
 *    that container, and a host install only when there is none.
 */
import { LOGIN_ROLES, type LoginRole } from '@mantle/client-types/role-names';
import { env, envDynamic } from '@mantle/config';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import postgres from 'postgres';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import {
  managedRolePatterns,
  POOL_ROLES,
  RETIRED_POOL_ROLES,
  ensureViewerRoles,
  withRoleRetry,
} from './viewer-roles';
import { viewerRoleName } from './viewer';
import { afterMigrations, type StepLog } from './migrator-steps';
import {
  APP_SCHEMAS,
  applyRuntimeGrants,
  ensureRuntimeRoles,
  ownTables,
  RUNTIME_ROLE,
  RUNTIME_ROLES,
} from './runtime-role';
import { errorMessage, UUID_RE } from '@mantle/std';
import { rawAdminSql } from './gateway/pools';

type Sql = postgres.Sql;

/** Email of the shared test anchor (only ever created on a test database). */
export const TEST_ANCHOR_EMAIL = 'test-anchor@example.invalid';

/**
 * The brain's anchor (`mantle_brain_id()`), created if there is none. Safe
 * when many test files ask at once: `auth.users` allows one owner and one
 * row per email, so a losing insert does nothing (whichever unique rule it
 * meets first) and every caller reads the same id. Never
 * delete the anchor or its brain space in a test.
 */
export async function ensureTestAnchor(sql: Sql): Promise<string> {
  await sql`
    insert into auth.users (id, email, password_hash, is_owner, role)
    values (${randomUUID()}, ${TEST_ANCHOR_EMAIL}, 'x', true, 'admin')
    on conflict do nothing`;
  const [row] = await sql<{ id: string | null }[]>`select mantle_brain_id() as id`;
  if (!row?.id) throw new Error('ensureTestAnchor: no anchor after the insert');
  return row.id;
}

/**
 * Make `logins` users and Moderators of the brain's live Admin workspace,
 * with the anchor (an Admin login is role admin AND a user of
 * Admin, so a test's admin login needs the row a box with no role drift
 * gives it), and users of its System workspace (made when missing), so each
 * holds every area. Makes the Admin workspace when the brain has none, as the
 * workspaces switch would. Safe when many test files ask at once. Answers
 * the Admin workspace's id.
 */
export async function ensureAdminUsers(sql: Sql, logins: readonly string[]): Promise<string> {
  const anchor = await ensureTestAnchor(sql);
  // The live Admin workspace by its definer (0279).
  const find = async () =>
    (
      await sql<{ id: string | null }[]>`select mantle_ws_admin_id(${anchor}::uuid)::text as id`
    ).filter((r): r is { id: string } => !!r.id);
  let [ws] = await find();
  if (!ws) {
    await sql`insert into workspaces (owner_id, name, is_admin)
              values (${anchor}, 'Admin', true) on conflict do nothing`;
    [ws] = await find();
  }
  if (!ws) throw new Error('ensureAdminUsers: no Admin workspace after the insert');
  for (const login of [anchor, ...logins]) {
    await sql`insert into workspace_users (workspace_id, login_id, moderator)
              values (${ws.id}, ${login}, true) on conflict do nothing`;
  }
  // And of System (0391), as every Admin user a brain had when System came:
  // the technical areas need it (mantle_area_rule). A test of an Admin user
  // outside System seats that login by hand. A database stopped before 0391
  // has no System yet.
  const [made] = await sql<{ ok: boolean }[]>`
    select to_regprocedure('public.mantle_ws_ensure_system()') is not null as ok`;
  if (!made?.ok) return ws.id;
  await sql`select mantle_ws_ensure_system()`;
  for (const login of [anchor, ...logins]) {
    await sql`insert into workspace_users (workspace_id, login_id, moderator)
              select w.id, ${login}::uuid, true from workspaces w
               where w.owner_id = ${anchor} and w.bridge_key = 'system'
              on conflict do nothing`;
  }
  return ws.id;
}

/**
 * A workspace of the brain beside Admin, with `logins` as its users (no
 * Moderator among them), and `assistantId` as its assistant when given (the
 * 0241 trigger copies the workspace to the agent). For a test or the bench
 * that needs a member who reads one workspace and not another. A fixture:
 * the app makes a workspace, its users and its assistant by the definers of
 * 0307, as a login. Answers the workspace's id.
 */
export async function ensureWorkspace(
  sql: Sql,
  name: string,
  o: { logins?: readonly string[]; assistantId?: string } = {},
): Promise<string> {
  const anchor = await ensureTestAnchor(sql);
  const find = () =>
    sql<{ id: string }[]>`select id::text as id from workspaces
                           where owner_id = ${anchor} and name = ${name}`;
  let [ws] = await find();
  if (!ws) {
    await sql`insert into workspaces (owner_id, name) values (${anchor}, ${name})`;
    [ws] = await find();
  }
  if (!ws) throw new Error(`ensureWorkspace: no workspace ${name} after the insert`);
  for (const login of o.logins ?? []) {
    await sql`insert into workspace_users (workspace_id, login_id, moderator)
              values (${ws.id}, ${login}, false) on conflict do nothing`;
  }
  if (o.assistantId) {
    await sql`insert into workspace_resources (workspace_id, type, ref_id)
              values (${ws.id}, 'assistant', ${o.assistantId}) on conflict do nothing`;
  }
  return ws.id;
}

/**
 * The SQL of a Team workspace as a brain switched before migration 0286 has
 * it, for a test that needs a shared workspace beyond Admin: the live
 * non-Admin workspace named "Team" of `owner` (one the switch kept), else a
 * new normal one, with every admin and member login of the database (not a
 * former client) a Moderator, as the switch gave them then. A new brain has
 * no Team (0286). One statement; it answers one row, `id`. Run it with the
 * client's raw text (`sql.raw`, `sql.unsafe`).
 */
export function teamWorkspaceSql(owner: string): string {
  if (!UUID_RE.test(owner)) {
    throw new Error(`teamWorkspaceSql: not a uuid: ${owner}`);
  }
  return `
    with found as (
      select w.id from public.workspaces w
       where w.owner_id = '${owner}' and not w.is_admin and w.archived_at is null
         and w.name = 'Team'
       order by w.created_at limit 1),
    made as (
      insert into public.workspaces (owner_id, name, description)
      select '${owner}', 'Team', 'Work shared with the whole team.'
       where not exists (select 1 from found)
      returning id),
    ws as (select id from found union all select id from made),
    joined as (
      insert into public.workspace_users (workspace_id, login_id, moderator)
      select m.id, u.id, true from made m, auth.users u
       where u.role in (${LOGIN_ROLES.map((r) => `'${r}'`).join(', ')})
         and not exists (select 1 from public.archive_client_logins a where a.login_id = u.id)
      on conflict do nothing)
    select id::text as id from ws`;
}

/**
 * Set a login's role. The client role guard trigger (0200) was dropped by
 * 0272 and the role CHECK admits only 'admin' and 'member', so this is a
 * plain UPDATE. The role guard (0330) lets only the membership definers'
 * owner or a superuser change the column: `sql` must be the test's
 * superuser client, and the row it leaves is drift (no Admin row moves).
 */
export async function setLoginRoleUnguarded(
  sql: Sql,
  loginId: string,
  role: LoginRole,
): Promise<void> {
  await sql`update auth.users set role = ${role} where id = ${loginId}`;
}

/** The read definers 0293 grants the demo's reader (its DO block). */
const DEMO_READER_DEFINERS_0293 = [
  'public.mantle_kind_root_id(uuid, text)',
  'public.mantle_agent_experience(uuid, uuid[])',
  'public.mantle_read_cursors(uuid, uuid)',
  'public.mantle_access_keys_seen(uuid, integer)',
  'public.mantle_pending_count(uuid)',
  'public.mantle_ws_private_for(uuid, uuid)',
  'public.mantle_connector_state(uuid, text)',
  'public.mantle_connector_rows(uuid, text, uuid[])',
  'public.mantle_connector_beyond_admin(uuid, text)',
  'public.mantle_app_holders(uuid, uuid)',
  'public.mantle_login_connector_rows(uuid, uuid)',
  'public.mantle_contact_sharing(uuid, uuid[])',
  'public.mantle_file_name_taken(uuid, text, text)',
  'public.mantle_table_app_link(uuid)',
  'public.mantle_access_log_names(uuid, uuid[])',
  'public.mantle_runs_workspaces(uuid[], uuid[])',
  'public.mantle_lexeme_df(text, text, integer, integer, float8)',
  'public.mantle_deleted_apps(uuid)',
  'public.mantle_tg_my_chats(uuid, uuid)',
  'public.mantle_tg_moderated_chats(uuid, uuid)',
  'public.mantle_tg_replay(uuid, uuid, timestamptz, timestamptz, integer)',
  'public.mantle_client_sourced_among(uuid, uuid[])',
  'public.mantle_client_sourced_any(uuid, uuid[])',
  'public.mantle_conversation_taint(uuid, text, integer)',
  'public.mantle_client_sourced_gate(uuid, uuid[], uuid[], text[], text[], text[], text[])',
  'public.mantle_turn_heartbeats(uuid, uuid)',
  'public.mantle_pending_card_route(uuid, uuid)',
];

/**
 * A LOGIN role that reads everything and writes nothing, as the public demo's
 * reader does: SELECT on every table of the app's schemas, BYPASSRLS, and no
 * INSERT, UPDATE or DELETE anywhere. Returns its name and the database URL
 * that logs in as it; `dropReadOnlyRole` removes it.
 *
 * `adminUrl` must name a superuser (BYPASSRLS is a superuser's to give);
 * the first argument is unused (it was the caller's client, which may now be
 * the runtime role). Grants touch the catalog rows other test files grant
 * on at the same time, hence the retries.
 */

export async function createReadOnlyRole(
  _sql: Sql,
  adminUrl: string,
): Promise<{ name: string; url: string }> {
  // The superuser of `adminUrl`, on a connection of its own: the caller's
  // client may be the app's pool, which logs in as the runtime role under
  // MANTLE_DB_RUNTIME_ROLE (arch A9) and may not make roles.
  const sql = postgres(adminUrl, { max: 1, onnotice: () => {} });
  const name = `mantle_test_reader_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const password = randomUUID().replace(/-/g, '');
  try {
    await sql.unsafe(
      `create role "${name}" with login bypassrls nosuperuser nocreatedb nocreaterole noinherit password '${password}'`,
    );
    const schemas = await sql<{ nspname: string }[]>`
      select nspname from pg_namespace
       where nspname !~ '^pg_' and nspname <> 'information_schema'`;
    for (const { nspname } of schemas) {
      try {
        await withRoleRetry(() => sql.unsafe(`grant usage on schema "${nspname}" to "${name}"`));
        await withRoleRetry(() =>
          sql.unsafe(`grant select on all tables in schema "${nspname}" to "${name}"`),
        );
      } catch (err) {
        // A test's own schema may go while this runs (viewer.db.test.ts drops
        // viewer_test): a schema that is gone has nothing to grant.
        const [left] = await sql`select 1 from pg_namespace where nspname = ${nspname}`;
        if (left) throw err;
      }
    }
    // What the demo's reader is granted besides SELECT (0256): the owner's
    // app sidebar asks for the Team workspace; the chips ask each workspace's
    // kind (0285); the grant reads ask whether a workspace is shared, and the
    // app sidebar whether one holds an app (0286).
    await withRoleRetry(() =>
      sql.unsafe(
        `grant execute on function "public"."mantle_brain_team_ws"(), "public"."mantle_brain_id"(), "public"."mantle_ws_kind"(uuid), "public"."mantle_ws_any_shared"(uuid[]), "public"."mantle_ws_any_holder"(uuid[]) to "${name}"`,
      ),
    );
    // And the reads A6b moved into the scope by their definers (0293): each
    // that exists here (a database migrated part way lacks the newer ones).
    for (const fn of DEMO_READER_DEFINERS_0293) {
      const [found] = await sql<{ ok: boolean }[]>`select to_regprocedure(${fn}) is not null as ok`;
      if (found?.ok) {
        await withRoleRetry(() => sql.unsafe(`grant execute on function ${fn} to "${name}"`));
      }
    }
  } finally {
    await sql.end();
  }
  readerAdminUrls.set(name, adminUrl);
  const url = new URL(adminUrl);
  url.username = name;
  url.password = password;
  return { name, url: url.toString() };
}

/** The superuser URL each reader was made on (dropReadOnlyRole). */
const readerAdminUrls = new Map<string, string>();

/** Remove a role `createReadOnlyRole` made, as the superuser that made it.
 *  Close every connection made with its URL first: a role that is logged in
 *  cannot be dropped. */
export async function dropReadOnlyRole(_sql: Sql, name: string): Promise<void> {
  if (!/^mantle_test_reader_[0-9a-f]+$/.test(name)) {
    throw new Error('dropReadOnlyRole: not a test reader role');
  }
  const adminUrl = readerAdminUrls.get(name);
  if (!adminUrl) throw new Error(`dropReadOnlyRole: ${name} was not made here`);
  const sql = postgres(adminUrl, { max: 1, onnotice: () => {} });
  try {
    await withRoleRetry(() => sql.unsafe(`drop owned by "${name}"`));
    await withRoleRetry(() => sql.unsafe(`drop role if exists "${name}"`));
  } finally {
    await sql.end();
  }
  readerAdminUrls.delete(name);
}

/**
 * Work only the migrator does (arch A9): a migration run again, a schema
 * change, a role made or dropped, the heads check's named bypass. On its
 * own connection as the superuser of `url`, in one transaction as
 * system(migration), as migrate.ts runs one; never through the app's
 * pools, which log in as the runtime role under MANTLE_DB_RUNTIME_ROLE.
 */
export async function asMigrator<T>(
  url: string,
  fn: (tx: postgres.TransactionSql) => Promise<T>,
): Promise<T> {
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    return (await sql.begin(async (tx) => {
      await tx`select set_config('mantle.actor', 'system:migration', true),
                      set_config('mantle.write_mode', 'rw', true)`;
      return fn(tx);
    })) as T;
  } finally {
    await sql.end();
  }
}

/** A client of its own as the superuser of `url` (arch A9), for a package
 *  that has no postgres dependency of its own: a migrator's step under
 *  test (CREATE INDEX CONCURRENTLY runs outside a transaction). The caller
 *  ends it. */
export function superuserClient(url: string, max = 1): Sql {
  return postgres(url, { max, onnotice: () => {} });
}

/**
 * One statement as the superuser of `url`, as system(test), in a transaction
 * of its own (arch A9): a fixture that switches a box mode, makes a table
 * or a trigger function, or sets the heads check, which the app's pool may
 * not do when it logs in as the runtime role. A drizzle `sql` query or raw
 * text.
 */
export async function superuserExec<T = Record<string, unknown>>(
  url: string,
  query: SQL | string,
): Promise<T[]> {
  const { sql: text, params } =
    typeof query === 'string' ? { sql: query, params: [] } : new PgDialect().sqlToQuery(query);
  // A grant, or a function dropped while another file runs a grant, can meet
  // "tuple concurrently updated" on a shared cluster.
  return withRoleRetry(() => superuserStatement<T>(url, query, text, params));
}

async function superuserStatement<T>(
  url: string,
  query: SQL | string,
  text: string,
  params: unknown[],
): Promise<T[]> {
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  if (typeof query !== 'string') {
    // As the app's drizzle pools send them (drizzle-orm/postgres-js): a
    // json or jsonb parameter goes as the text it is, so a fixture moved
    // off systemDb (`${JSON.stringify(v)}::jsonb`) writes the same object,
    // not a JSON string of it.
    const serializers = (sql.options as unknown as { serializers: Record<string, unknown> })
      .serializers;
    serializers['114'] = serializers['3802'] = (v: unknown) => v;
  }
  try {
    const rows = await sql.begin(async (tx) => {
      await tx`select set_config('mantle.actor', 'system:test', true),
                      set_config('mantle.write_mode', 'rw', true)`;
      return [...(await tx.unsafe(text, params as never[]))];
    });
    return rows as unknown as T[];
  } finally {
    await sql.end();
  }
}

/**
 * The workspaces switch (mantle_ws_migrate), as the migrator runs it: on a
 * connection of its own as the superuser of `url` (default DATABASE_URL,
 * the database a test points the app's pools at), as system(test). Never
 * through the app's pools: under MANTLE_DB_RUNTIME_ROLE they log in as the
 * runtime role, which may not run it (arch A9: the switch reaches DDL; the
 * app runs it as the migrator, executeAsMigrator). Returns its rows.
 */
export async function runWorkspacesSwitch<T = Record<string, unknown>>(
  url: string | undefined = env('DATABASE_URL'),
): Promise<T[]> {
  if (!url) throw new Error('runWorkspacesSwitch: no database URL (set DATABASE_URL)');
  return superuserExec<T>(url, 'select * from mantle_ws_migrate()');
}

/** A fixture statement run as the superuser: a postgres.js tag, or a
 *  drizzle `sql` query or raw text. */
export type SuperuserFixture = {
  <T = Record<string, unknown>>(strings: TemplateStringsArray, ...values: unknown[]): Promise<T[]>;
  <T = Record<string, unknown>>(query: SQL | string): Promise<T[]>;
};

/**
 * Login fixtures as the superuser (S8b): a login's role follows Admin
 * membership, and the role guard (`users_role_guard`, 0330) lets only the
 * membership definers' owner or a superuser write it. A test that inserts
 * a login with a role other than member, or sets a login's role, does it
 * here, on a connection of its own as the superuser of `url` (default
 * DATABASE_URL at call time, the database a test points the app's pools
 * at), as system(test), in a transaction of its own. Never through the
 * app's pools, which log in as the runtime role under
 * MANTLE_DB_RUNTIME_ROLE. A fixture only: no app path writes the role
 * outside the definers.
 *
 *   await asSuperuser()`insert into auth.users (...) values (...)`;
 *   await asSuperuser()(sql`insert into auth.users (...) values (...)`);
 */
export function asSuperuser(url?: string): SuperuserFixture {
  const target = (): string => {
    const u = url ?? env('DATABASE_URL');
    if (!u) throw new Error('asSuperuser: no database URL (set DATABASE_URL)');
    return u;
  };
  return (async (first: TemplateStringsArray | SQL | string, ...values: unknown[]) => {
    if (typeof first === 'string' || !Array.isArray(first)) {
      return superuserExec(target(), first as SQL | string);
    }
    const sql = postgres(target(), { max: 1, prepare: false, onnotice: () => {} });
    try {
      return await sql.begin(async (tx) => {
        await tx`select set_config('mantle.actor', 'system:test', true),
                        set_config('mantle.write_mode', 'rw', true)`;
        return [...(await tx(first as TemplateStringsArray, ...(values as never[])))];
      });
    } finally {
      await sql.end();
    }
  }) as SuperuserFixture;
}

/** One statement the system pool wrote to the wire: the postgres.js
 *  connection it went on and its text. */
export type SentStatement = { conn: number; text: string };

/**
 * Record every statement the system pool sends until `stop()`, in the order
 * each is written to the wire: postgres.js calls its `debug` option as it
 * writes a statement (its connection's id and the text), on every
 * connection of the pool, the narrow route's reserved ones too. How a test
 * sees what a caller's statements really ran in (sentReadOnly), whatever
 * client wrapper sits between.
 */
export function recordSystemPoolSends(): { sent: SentStatement[]; stop: () => void } {
  const options = (rawAdminSql() as unknown as { options: { debug?: unknown } }).options;
  const before = options.debug;
  const sent: SentStatement[] = [];
  options.debug = (conn: number, text: string) => {
    sent.push({ conn, text });
  };
  return {
    sent,
    stop: () => {
      options.debug = before;
    },
  };
}

/** A statement's text without its leading tag comments, in lower case. */
const statementHead = (text: string): string =>
  text.replace(/^(?:\s*\/\*[^*]*\*\/)*\s*/, '').toLowerCase();

/**
 * Whether `sent[i]` went inside a READ ONLY transaction: on its connection,
 * a `set transaction read only` was sent before it, with no BEGIN, COMMIT
 * or ROLLBACK between (a statement sent before the SET, or outside any
 * transaction, is not).
 */
export function sentReadOnly(sent: readonly SentStatement[], i: number): boolean {
  const conn = sent[i]!.conn;
  for (let j = i - 1; j >= 0; j -= 1) {
    if (sent[j]!.conn !== conn) continue;
    const head = statementHead(sent[j]!.text);
    if (/^set\s+transaction\s+read\s+only\b/.test(head)) return true;
    if (/^(?:begin|start\s+transaction|commit|rollback|end|abort)\b/.test(head)) return false;
  }
  return false;
}

/** Poll `check` until it holds, or fail after `timeoutMs`. */
export async function pollUntil(
  check: () => boolean | Promise<boolean>,
  opts: { timeoutMs?: number; intervalMs?: number; what?: string } = {},
): Promise<void> {
  const deadline = Date.now() + (opts.timeoutMs ?? 10_000);
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) {
      throw new Error(`pollUntil: timed out waiting for ${opts.what ?? 'the condition'}`);
    }
    await new Promise((r) => setTimeout(r, opts.intervalMs ?? 20));
  }
}

/**
 * Wait until every notification committed on `channel` before this call has
 * reached the test's listener. Sends a sentinel (a fresh uuid, wrapped by
 * `payload` for channels that carry JSON) and polls `seen` until the
 * listener has recorded it. Other listeners on the channel get one payload
 * naming an id that does not exist.
 */
export async function notifyBarrier(
  sql: Sql,
  channel: string,
  opts: {
    seen: (sentinel: string) => boolean;
    payload?: (sentinel: string) => string;
    timeoutMs?: number;
  },
): Promise<void> {
  const sentinel = randomUUID();
  const payload = opts.payload ? opts.payload(sentinel) : sentinel;
  await sql`select pg_notify(${channel}, ${payload})`;
  await pollUntil(() => opts.seen(sentinel), {
    timeoutMs: opts.timeoutMs,
    what: `the ${channel} barrier`,
  });
}

/** The migrator steps' lines, unprinted in a test. */
const QUIET: StepLog = { info: () => {}, warn: () => {} };

const here = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(here, '..', 'migrations');
const INIT_DIR = join(here, '..', '..', '..', 'infra', 'postgres', 'init');

/** The same database URL with another database name. */
function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

/** CREATE DATABASE copies template1; two at once can collide on it. */
async function createDatabase(adminUrl: string, name: string): Promise<void> {
  const sql = postgres(adminUrl, { max: 1, onnotice: () => {} });
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        await sql.unsafe(`create database "${name}"`);
        return;
      } catch (err) {
        const msg = errorMessage(err);
        if (attempt >= 10 || !/being accessed by other users/.test(msg)) throw err;
        await new Promise((r) => setTimeout(r, 200 * attempt));
      }
    }
  } finally {
    await sql.end();
  }
}

/**
 * A new, empty database on the same server as `adminUrl` (a copy of
 * template1: no init script, no migration). Returns its URL and a `drop()`
 * that removes it, open connections included.
 */
export async function createEmptyScratchDatabase(
  adminUrl: string,
): Promise<{ url: string; name: string; drop: () => Promise<void> }> {
  const name = `mantle_scratch_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  await createDatabase(adminUrl, name);
  const url = withDatabase(adminUrl, name);
  const drop = async () => {
    const sql = postgres(adminUrl, { max: 1, onnotice: () => {} });
    try {
      await settleDatabase(sql, name);
      await sql.unsafe(`drop database if exists "${name}" with (force)`);
    } finally {
      await sql.end();
    }
  };
  return { url, name, drop };
}

// A name standing alone in a string ('password') is skipped; one opening a
// string ('password=...') is not. Groups: 1 the name; after `=`: 2 the
// separator, 3 the value (conninfo quoted inside a SQL literal, E'...',
// '...', $tag$...$tag$, bare), 4 its dollar tag; with no `=`: 5 the literal,
// 6 its dollar tag.
const PASSWORD_VALUE =
  /(?!(?<=')"?password\w*"?')("?password\w*"?)(?:(\s*=\s*)(''(?=[^'\s])(?:[^'\\]|\\(?:''|[\s\S]))*(?:''|$)|E'(?:[^'\\]|''|\\[\s\S])*'?|'(?:[^'\\]|''|\\[\s\S])*'?|\$(\w*)\$[\s\S]*?(?:\$\4\$|$)|\S+)|\s*(E'(?:[^'\\]|''|\\[\s\S])*'?|'(?:[^']|'')*'?|\$(\w*)\$[\s\S]*?(?:\$\6\$|$)))/gi;

/** The start of a query as settleDatabase's warning prints it: one line,
 *  with the value after a password name masked, case-insensitively. The name
 *  is `password`, quoted or not, with any word ending (`"password"`,
 *  `password_hash`). Masked in every form a role or connection password is
 *  written: a quoted literal (doubled quotes inside it, with or without a
 *  space before it), an E'...' string (backslash escapes), a $$...$$ or
 *  $tag$...$tag$ string, and after `=`: a conninfo value, bare
 *  (`password=value`), quoted (`password='a b'`), or quoted inside a SQL
 *  literal (`password=''a b''`), or any of the quoted forms above
 *  (`"password" = '...'`). A literal the 80-character cut ends inside (no
 *  closing quote or tag) is masked to the end. The word inside a string
 *  ('password') is left alone. */
export function quotedQueryStart(query: string): string {
  return query
    .replace(PASSWORD_VALUE, (_m, name: string, eq?: string, value?: string) => {
      const n = name.toLowerCase();
      if (eq === undefined || value === undefined) return `${n} '***'`;
      if (/^''[^'\s]/.test(value)) return `${n}${eq}''***''`;
      if (/^(?:E?'|\$)/i.test(value)) return `${n}${eq}'***'`;
      return `${n}${eq}***`;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Wait (up to `ms`) until no session on database `name` is running anything,
 * so the forced drop only ends idle connections.
 *
 * Why: a request can answer while work it started is still going (a
 * Promise.all that rejected early leaves its other queries running; a
 * fire-and-forget write). If closeDb() has already run, that work's next
 * `db` access opens a NEW pool, and the new connection's first query is
 * postgres.js's array-type lookup. A forced drop that killed it there rejected
 * a promise nobody held: an unhandled CONNECTION_CLOSED that failed the run
 * though every test passed (w7e-member-scope.db.test.ts on v0.300.48). This
 * wait cannot close that race (a connection still starting up runs nothing
 * yet), so patches/postgres@3.4.12.patch now holds the lookup's promise and
 * answers a connection error on it; reserved.db.test.ts pins it. The wait
 * still keeps the drop from cutting work short, and its warning names it.
 *
 * Only `state = 'active'` counts as busy: an `idle in transaction` session
 * is waiting on its client, not running, so waiting on it would only cost
 * the full timeout. A session the caller may not see (no superuser) reports
 * no state and is not counted, so the wait never stalls on it either.
 *
 * On the first busy poll it warns with the database name, each busy pid and
 * the start of its query, so a test that leaks work past its own end stays
 * visible rather than being quietly absorbed by this wait.
 *
 * Past `ms` the drop forces anyway. The 5 s default sits inside vitest's
 * 10 s default hookTimeout, which bills this wait when the drop runs in an
 * afterAll: a longer wait, or a slower drop after it, fails the hook.
 */
export async function settleDatabase(sql: Sql, name: string, ms = 5_000): Promise<void> {
  const until = Date.now() + ms;
  let warned = false;
  for (;;) {
    const busy = await sql<{ pid: number; query: string }[]>`
      select pid, left(query, 80) as query from pg_stat_activity
       where datname = ${name} and pid <> pg_backend_pid()
         and backend_type = 'client backend'
         and state = 'active'`;
    if (busy.length === 0) return;
    if (!warned) {
      warned = true;
      console.warn(
        `settleDatabase: ${name} still has ${busy.length} running quer${busy.length === 1 ? 'y' : 'ies'} at drop time (waiting up to ${ms} ms): ` +
          busy.map((b) => `pid ${b.pid}: ${quotedQueryStart(b.query)}`).join('; '),
      );
    }
    if (Date.now() >= until) return;
    await new Promise((r) => setTimeout(r, 25));
  }
}

/**
 * A new database on the same server as `adminUrl`, prepared the way CI's
 * throwaway database is (infra/postgres/init, then every migration, each in
 * its own transaction, then the access matrix's grants, as migrate.ts runs
 * them). Returns its URL and a
 * `drop()` that removes it, open connections included.
 *
 * The viewer roles are cluster-wide and already exist wherever the shared
 * test database was migrated; a missing one is created without a login
 * (never altered: other test files hold live connections on them).
 */
export async function createMigratedScratchDatabase(
  adminUrl: string,
): Promise<{ url: string; name: string; drop: () => Promise<void> }> {
  const { url, name, drop } = await createEmptyScratchDatabase(adminUrl);
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    await prepareScratch(sql);
    await applyMigrations(sql, readMigrationFiles({ migrationsFolder: MIGRATIONS_DIR }));
    // Grants are per database: migrate applies the access matrix after the
    // migrations, so a limited role (a member's space) can work here too,
    // and the runtime role's (arch A9), as migrate.ts runs them.
    await afterMigrations(sql, 'ok', QUIET);
    await applyTestEditCheck(sql);
  } catch (err) {
    await sql.end();
    await drop();
    throw err;
  }
  await sql.end();
  return { url, name, drop };
}

/**
 * The edit check's box mode for a test's scratch database (arch A3a):
 * MANTLE_TEST_EDIT_CHECK (warn or on; a test config sets it, never a box)
 * runs mantle_set_edit_check on it, as an operator would on a box. Unset or
 * off: the database stays off, as every box starts.
 */
async function applyTestEditCheck(sql: ReturnType<typeof postgres>): Promise<void> {
  // A test config's own dial (scripts/test-lanes.ts), never a box's.
  const mode = (envDynamic('MANTLE_TEST_EDIT_CHECK') ?? '').trim().toLowerCase();
  if (mode !== 'warn' && mode !== 'on') return;
  await sql`select mantle_set_edit_check(${mode})`;
}

/**
 * The same scratch database, migrated only up to (not including) the
 * migration `tag` (`0261_workspaces_bridge_off`): a test builds the world
 * that migration meets, then `migrateRest()` applies it and every later one,
 * and the grants, as migrate.ts would on a live box.
 */
export async function createScratchDatabaseBefore(
  adminUrl: string,
  tag: string,
): Promise<{
  url: string;
  name: string;
  drop: () => Promise<void>;
  /** Applies `tag` and every later migration, or only those before
   *  `untilTag` when given (a test of one migration stops before the next
   *  one that rewrites the same rows), then the grants. */
  migrateRest: (untilTag?: string) => Promise<void>;
}> {
  const journal = JSON.parse(
    readFileSync(join(MIGRATIONS_DIR, 'meta', '_journal.json'), 'utf8'),
  ) as { entries: { tag: string }[] };
  const at = journal.entries.findIndex((e) => e.tag === tag);
  if (at < 0) throw new Error(`createScratchDatabaseBefore: no migration ${tag}`);
  const all = readMigrationFiles({ migrationsFolder: MIGRATIONS_DIR });
  const { url, name, drop } = await createEmptyScratchDatabase(adminUrl);
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    await prepareScratch(sql);
    await applyMigrations(sql, all.slice(0, at));
    // The runtime role's rights on the tables of that older schema (arch
    // A9), as a box at that migration has them: a test seeds the old world
    // through the app's pool.
    await ownTables(sql);
    await applyRuntimeGrants(sql);
    // And EXECUTE on every function of that schema: the allowlist reads
    // the viewer roles' grants of the final schema (0278 gives the write
    // role mantle_is_brain_space, say), which an older one lacks, and no
    // box ever ran an older schema under the runtime role. The rest of the
    // migrations' afterMigrations puts the allowlist back.
    await sql.unsafe(
      `GRANT EXECUTE ON ALL ROUTINES IN SCHEMA ${APP_SCHEMAS.join(', ')} TO "${RUNTIME_ROLE}"`,
    );
  } catch (err) {
    await sql.end();
    await drop();
    throw err;
  }
  await sql.end();
  const migrateRest = async (untilTag?: string) => {
    const until = untilTag ? journal.entries.findIndex((e) => e.tag === untilTag) : -1;
    if (untilTag && until < 0) throw new Error(`migrateRest: no migration ${untilTag}`);
    const rest = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
    try {
      await applyMigrations(rest, until < 0 ? all.slice(at) : all.slice(at, until));
      await afterMigrations(rest, 'ok', QUIET);
    } finally {
      await rest.end();
    }
  };
  return { url, name, drop, migrateRest };
}

/** infra/postgres/init, and the viewer roles a scratch database needs. */
async function prepareScratch(sql: Sql): Promise<void> {
  const initFiles = readdirSync(INIT_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const f of initFiles) await sql.unsafe(readFileSync(join(INIT_DIR, f), 'utf8'));
  const roles = new Set(
    (
      await sql<
        { rolname: string }[]
      >`select rolname from pg_roles where rolname like any(${managedRolePatterns()}::text[])`
    ).map((r) => r.rolname),
  );
  // The retired roles too: the old migrations still grant to them. And the
  // runtime roles (arch A9), without a login, when the global setup made
  // none (afterMigrations grants to them).
  for (const role of [
    ...[...POOL_ROLES, ...RETIRED_POOL_ROLES].map((l) => viewerRoleName(l)),
    ...RUNTIME_ROLES,
  ]) {
    if (roles.has(role)) continue;
    await sql
      .unsafe(`create role "${role}" with nologin nosuperuser nobypassrls noinherit`)
      .catch((err: Error) => {
        // Another scratch database created it first.
        if (!/already exists/.test(err.message)) throw err;
      });
  }
}

/** Each migration in its own transaction, as migrate.ts runs them. */
async function applyMigrations(
  sql: Sql,
  migrations: ReturnType<typeof readMigrationFiles>,
): Promise<void> {
  for (const migration of migrations) {
    await sql.begin(async (tx) => {
      // As migrate.ts: a migration's writes run as system(migration).
      await tx`select set_config('mantle.actor', 'system:migration', true),
                      set_config('mantle.write_mode', 'rw', true)`;
      for (const stmt of migration.sql) await tx.unsafe(stmt);
    });
  }
}

/**
 * Bring the viewer roles to their wanted state once, before any test file
 * runs (scripts/test-global-setup.ts). The roles are cluster-wide rows: dozens of
 * parallel files each creating or altering them raced ("tuple concurrently
 * updated", folder audit T2). With them in place first, no CREATE races and
 * the ALTERs each file still runs retry with jitter.
 */
export async function ensureTestViewerRoles(url: string, masterKey: string): Promise<void> {
  const sql = postgres(url, { max: 1 });
  try {
    await ensureViewerRoles(sql, masterKey);
    // And the runtime roles (arch A9), with a login: a run with
    // MANTLE_DB_RUNTIME_ROLE=1 logs its pools in as mantle_runtime, and the
    // narrow route's pool logs in as mantle_system_narrow, their passwords
    // from this key.
    await ensureRuntimeRoles(sql, masterKey, { login: true });
    // The anchor once, as the superuser: a file on the runtime role meets the
    // role guard, which refuses an owner row where another file's member row
    // landed first.
    // Not on a database the init scripts made but no migration reached:
    // auth.users is there, mantle_brain_id() is not.
    const [t] = await sql<{ t: string | null }[]>`
      select to_regprocedure('public.mantle_brain_id()')::text as t`;
    if (t?.t) await ensureTestAnchor(sql);
  } finally {
    await sql.end();
  }
}

/**
 * Run `fn` holding a cluster-wide test lock named `name`: test files that
 * measure one shared total (the brain-wide client bytes) while another file
 * changes it take the same lock, so neither sees the other mid-way (folder
 * audit T3). A session lock on its own connection, released at the end.
 */
export async function withTestLock<T>(url: string, name: string, fn: () => Promise<T>): Promise<T> {
  const release = await holdTestLock(url, name);
  try {
    return await fn();
  } finally {
    await release();
  }
}

/**
 * Take the cluster-wide test lock `name` and return its release: for a file
 * that holds it from its first fixture to the end of its cleanup (a
 * beforeAll takes it, the afterAll releases it), when a single test's
 * withTestLock would leave its other tests and its cleanup outside. A
 * session lock on its own connection; the release also closes it.
 */
export async function holdTestLock(url: string, name: string): Promise<() => Promise<void>> {
  const sql = postgres(url, { max: 1 });
  try {
    await sql`select pg_advisory_lock(hashtextextended(${`mantle-test:${name}`}, 0))`;
  } catch (err) {
    await sql.end();
    throw err;
  }
  return async () => {
    await sql`select pg_advisory_unlock_all()`.catch(() => {});
    await sql.end();
  };
}

export type PgToolRun = { status: number | null; stdout: Buffer; stderr: string };
export type PgTools = {
  /** The local Docker container the tools run in; null for a host install. */
  container: string | null;
  /** Run pg_dump or pg_restore against database `db` of the test server. */
  run(tool: 'pg_dump' | 'pg_restore', db: string, args: string[], input?: Buffer): PgToolRun;
};

/** Run a command to its end; a command that is not there gives status null. */
export function runCommand(
  cmd: string,
  args: string[],
  opts: { env?: NodeJS.ProcessEnv; input?: Buffer; cwd?: string } = {},
): PgToolRun {
  const r = spawnSync(cmd, args, { ...opts, maxBuffer: 256 * 1024 * 1024 });
  return { status: r.status, stdout: r.stdout ?? Buffer.alloc(0), stderr: String(r.stderr ?? '') };
}

/**
 * pg_dump and pg_restore for the server at `url`: the ones inside the local
 * Docker container that publishes the URL's port (`containerName` names
 * another one: the tests pass MANTLE_TEST_PG_CONTAINER), else a host install
 * (one older than the server refuses to dump, and says so), else null.
 */
export function findPgTools(url: string, containerName?: string): PgTools | null {
  const u = new URL(url);
  const user = decodeURIComponent(u.username) || 'postgres';
  const port = u.port || '5432';
  const env = { ...process.env, PGPASSWORD: decodeURIComponent(u.password) };

  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  const publishing = local
    ? runCommand('docker', ['ps', '--format', '{{.Names}}\t{{.Ports}}'], { env })
        .stdout.toString()
        .split('\n')
        .filter((l) => new RegExp(`:${port}->\\d+/tcp`).test(l))
        .map((l) => l.split('\t')[0]!)
    : [];
  const container = containerName ?? (publishing.length === 1 ? publishing[0]! : null);
  if (
    container &&
    runCommand('docker', ['exec', container, 'pg_dump', '--version'], { env }).status === 0
  ) {
    // Its own tools match its server, and the local socket needs no host or
    // port.
    return {
      container,
      run: (tool, db, args, input) =>
        runCommand(
          'docker',
          ['exec', '-i', '-e', 'PGPASSWORD', container, tool, '-U', user, '-d', db, ...args],
          { env, input },
        ),
    };
  }
  if (runCommand('pg_dump', ['--version'], { env }).status === 0) {
    return {
      container: null,
      run: (tool, db, args, input) =>
        runCommand(tool, ['-h', u.hostname, '-p', port, '-U', user, '-d', db, ...args], {
          env,
          input,
        }),
    };
  }
  return null;
}

/** The narrow denials a cell caused on purpose, drained so the run's check
 *  (test-setup.ts) does not count them. */
export { takeNarrowDenials, takeNarrowUses, takeSpotUses } from './actor';
