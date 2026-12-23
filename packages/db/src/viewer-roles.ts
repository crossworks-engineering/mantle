/**
 * Create the viewer LOGIN roles and (re)set their passwords. Idempotent: migrate runs it after every batch,
 * which also covers the cases where the roles would otherwise be missing or
 * stale:
 *  - a restore into a fresh cluster (roles are cluster objects and are not in
 *    a database dump),
 *  - a master-key change (the passwords are derived from it).
 *
 * The roles are shared by every database on the cluster. One brain per
 * cluster (every box) uses them as they are; a brain that shares its cluster
 * logs in as its own per-database roles instead (viewerRolePlan).
 *
 * The roles get no privileges here. Grants and row level policies live in the
 * migrations (the grant matrix), so a new table is invisible to a limited role
 * until the matrix names it: a missing grant fails loudly, never leaks.
 */
import type postgres from 'postgres';
import {
  viewerLoginRoleName,
  viewerRoleDatabase,
  viewerRoleName,
  viewerRolePassword,
  type PoolRole,
  type RetiredPoolRole,
} from './viewer';
import { errorMessage } from '@mantle/std';

/** The LOGIN roles: the workspace role, which sees what the workspaces of
 *  its transaction's scope hold, and the write role (`mantle_write_user`),
 *  which writes under
 *  the same row rules: no BYPASSRLS, so a row the scope cannot read matches
 *  no row. One code path makes both: the lock attributes, the password from
 *  the master key, the connection limit, the per-database login and the
 *  owner note. */
export const POOL_ROLES: readonly PoolRole[] = ['user', 'write'];

/** Roles that no longer log in: the personal-space role (the spaces are
 *  folded into the brain, 0267) and the three level roles (no read is
 *  decided by a level). Each brain run makes the shared role NOLOGIN with
 *  no password, and creates it so on a fresh cluster (old migrations grant
 *  to them, so a fresh install cannot migrate without them); a per-database login is never
 *  created, only retired where it exists. Their grants and policies are
 *  gone (0273, and applyViewerGrants revokes what an old migration grants
 *  them again); the roles stay because the old migrations name them. */
export const RETIRED_POOL_ROLES: readonly RetiredPoolRole[] = ['space', 'team', 'client', 'public'];

/** LIKE patterns for the roles this file manages (the shared roles, live
 *  and retired) and their per-database logins (`<role>_<database>`), for
 *  the catalog reads below. A function: computed on use, not at import. */
export function managedRolePatterns(): string[] {
  return [...POOL_ROLES, ...RETIRED_POOL_ROLES].flatMap((r) => {
    const escaped = viewerRoleName(r).replace(/_/g, '\\_');
    return [escaped, `${escaped}\\_%`];
  });
}

/** The statement that retires `role`: no login, no password. */
function retireStatement(role: string, exists = true): string {
  return `${exists ? 'ALTER' : 'CREATE'} ROLE "${role}" WITH NOLOGIN ${LOCK_ATTRS} PASSWORD NULL`;
}

/** Hard cap on connections per role, across every process of a box.
 *  The user role's is sized to every user pool a box can open at once, each
 *  at VIEWER_POOL_MAX (3, gateway/pools.ts), as the narrow role's is: the 13
 *  compose processes that took the app env (39), up to 4 stdio MCP servers
 *  (12) and 2 operator runs (6). 39 + 12 + 6 = 57. Since the old sync's
 *  three workers left (Sync M4) and the Switchboard hub came, the processes
 *  are 11 (33 + 12 + 6 = 51); the limit stays 57. The write role's is
 *  smaller: only the processes that call openLoginWritePool open its pool
 *  (web, api, the runs worker, the Telegram poller, the stdio MCP server).
 *  connection-ceiling.test.ts holds both sums under these limits, with no
 *  min(), and the box under 90% of max_connections. */
export const ROLE_CONNECTION_LIMIT: Readonly<Record<PoolRole, number>> = { user: 57, write: 20 };

/** The attributes that make a viewer role a lock (and the gap writer, which
 *  holds nothing: access-matrix.ts gapWriterRoleStatement). */
export const LOCK_ATTRS = `NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION`;

/** The statements that bring one LOGIN role to its wanted state. Pure, so a
 *  test can pin the attributes that make the lock a lock. With no master key
 *  the role still exists (so migrations can grant to it) but cannot log in: a
 *  limited pool then fails loudly instead of falling back to admin. `role` is
 *  the shared role by default, or a brain's per-database login role. */
export function viewerRoleStatements(
  level: PoolRole,
  masterKey: string | null,
  exists: boolean,
  role: string = viewerRoleName(level),
): string[] {
  let attrs: string;
  if (masterKey) {
    const password = viewerRolePassword(masterKey, level);
    if (!/^[A-Za-z0-9_-]+$/.test(password))
      throw new Error('viewer role password is not base64url');
    attrs = `LOGIN ${LOCK_ATTRS} CONNECTION LIMIT ${ROLE_CONNECTION_LIMIT[level]} PASSWORD '${password}'`;
  } else {
    attrs = `NOLOGIN ${LOCK_ATTRS} PASSWORD NULL`;
  }
  return [exists ? `ALTER ROLE "${role}" WITH ${attrs}` : `CREATE ROLE "${role}" WITH ${attrs}`];
}

/**
 * Which brain owns the shared roles' passwords: a comment on each role names
 * its database. A role comment is a cluster object, like the role, so every
 * brain on the cluster sees it. A role with no note (every box before this
 * note existed, or a fresh restore) belongs to whoever migrates next.
 */
const OWNER_NOTE_PREFIX = 'mantle: password set for database ';

export function ownerNote(database: string): string {
  return `${OWNER_NOTE_PREFIX}${JSON.stringify(database)}`;
}

export function noteOwner(note: string | null | undefined): string | null {
  if (!note?.startsWith(OWNER_NOTE_PREFIX)) return null;
  try {
    const owner: unknown = JSON.parse(note.slice(OWNER_NOTE_PREFIX.length));
    return typeof owner === 'string' ? owner : null;
  } catch {
    return null;
  }
}

/** What `viewerRolePlan` needs to know about the cluster. */
export interface ClusterRoles {
  /** current_database(): the brain migrating. */
  database: string;
  /** Every managed role on the cluster (managedRolePatterns), with its
   *  comment. */
  roles: ReadonlyMap<string, string | null>;
  /** Every database on the cluster. */
  databases: ReadonlySet<string>;
}

/**
 * The statements that bring this brain's viewer roles to their wanted state.
 * Pure, so a test can pin who may change what on a shared cluster.
 *
 * Shared names (the default, one brain per cluster): set the workspace role
 * and note this database as its owner, as before the note existed. Refused,
 * before any change, when another database that still exists owns them:
 * resetting the passwords would lock that brain's member logins out.
 *
 * Per-database (`perDatabase`, MANTLE_VIEWER_ROLES_PER_DATABASE, see viewer.ts): the
 * shared roles are never altered (only created, without a login, when
 * missing, so the migrations can grant to them). The brain's own login role
 * gets the password, a membership that may only SET the shared role (INHERIT
 * FALSE: as itself it holds no privilege, so `SET ROLE NONE` escapes to
 * nothing), and `role` set at login in its own database.
 *
 * That membership is cluster-wide, and the `role` setting is only a default:
 * a login that could connect to another brain's database could SET ROLE there
 * and read that brain's rows. So the brain also closes its database: CONNECT
 * is taken from PUBLIC (every database grants it by default) and given only to
 * its own login and to the role migrating (the app's own role, the same
 * DATABASE_URL); the database owner and superusers keep it anyway. Every
 * per-database brain does this, so no brain's login reaches another
 * per-database brain. A brain in shared mode on the same cluster stays open
 * (boxes rely on that); ensureViewerRoles warns about every such database.
 *
 * Both modes drop the per-database logins of databases that are gone (a
 * throwaway brain dropped by hand): they would wait for a database of the
 * same name and get into it.
 */
export function viewerRolePlan(
  cluster: ClusterRoles,
  masterKey: string | null,
  perDatabase: boolean,
): string[] {
  const out: string[] = [];
  if (perDatabase) {
    const database = viewerRoleDatabase(cluster.database);
    for (const level of POOL_ROLES) {
      const shared = viewerRoleName(level);
      if (!cluster.roles.has(shared)) {
        out.push(`CREATE ROLE "${shared}" WITH NOLOGIN ${LOCK_ATTRS} PASSWORD NULL`);
      }
      const login = viewerLoginRoleName(level, database);
      out.push(...viewerRoleStatements(level, masterKey, cluster.roles.has(login), login));
      out.push(`GRANT "${shared}" TO "${login}" WITH INHERIT FALSE, SET TRUE, ADMIN FALSE`);
      out.push(`ALTER ROLE "${login}" IN DATABASE "${database}" SET role = '${shared}'`);
    }
    for (const level of RETIRED_POOL_ROLES) {
      // The shared role, NOLOGIN, for the old migrations' grants (as the
      // pool roles' shared ones above); the login only retired.
      const shared = viewerRoleName(level);
      if (!cluster.roles.has(shared)) out.push(retireStatement(shared, false));
      const login = viewerLoginRoleName(level, database);
      if (cluster.roles.has(login)) out.push(retireStatement(login));
    }
    out.push(`REVOKE CONNECT ON DATABASE "${database}" FROM PUBLIC`);
    const logins = POOL_ROLES.map((level) => `"${viewerLoginRoleName(level, database)}"`);
    out.push(`GRANT CONNECT ON DATABASE "${database}" TO ${logins.join(', ')}, CURRENT_USER`);
    out.push(...orphanLoginDrops(cluster));
    return out;
  }

  const owners = new Set<string>();
  for (const level of POOL_ROLES) {
    const owner = noteOwner(cluster.roles.get(viewerRoleName(level)));
    if (owner !== null && owner !== cluster.database && cluster.databases.has(owner)) {
      owners.add(owner);
    }
  }
  if (owners.size > 0) {
    const names = [...owners].map((o) => `"${o}"`).join(', ');
    throw new Error(
      `The viewer roles (mantle_view_*, mantle_write_user) on this Postgres cluster belong to the memory core in database ${names}. ` +
        `Migrating "${cluster.database}" would reset their passwords and lock that memory core's member logins out ` +
        `("password authentication failed for user mantle_view_user"). For a second memory core on this cluster, ` +
        `set MANTLE_VIEWER_ROLES_PER_DATABASE=1 for its migrate and its server, or give it its own Postgres. ` +
        `If ${names} is no memory core any more, drop that database and migrate again.`,
    );
  }
  for (const level of POOL_ROLES) {
    const role = viewerRoleName(level);
    const note = cluster.roles.get(role);
    out.push(...viewerRoleStatements(level, masterKey, note !== undefined));
    if (noteOwner(note) !== cluster.database) {
      out.push(`COMMENT ON ROLE "${role}" IS '${ownerNote(cluster.database).replace(/'/g, "''")}'`);
    }
  }
  for (const level of RETIRED_POOL_ROLES) {
    const role = viewerRoleName(level);
    out.push(retireStatement(role, cluster.roles.has(role)));
  }
  out.push(...orphanLoginDrops(cluster));
  return out;
}

/** A per-database login role's level and database, or null for any other
 *  role (the shared ones included). */
export function parseViewerLoginRole(
  role: string,
): { level: PoolRole | RetiredPoolRole; database: string } | null {
  for (const level of [...POOL_ROLES, ...RETIRED_POOL_ROLES]) {
    const prefix = `${viewerRoleName(level)}_`;
    if (role.startsWith(prefix) && role.length > prefix.length) {
      return { level, database: role.slice(prefix.length) };
    }
  }
  return null;
}

/** DROP the per-database logins whose database no longer exists. Their
 *  database is gone, so no grant or setting holds them. */
function orphanLoginDrops(cluster: ClusterRoles): string[] {
  const out: string[] = [];
  for (const role of cluster.roles.keys()) {
    const parsed = parseViewerLoginRole(role);
    if (parsed && !cluster.databases.has(parsed.database)) {
      out.push(`DROP ROLE IF EXISTS "${role}"`);
    }
  }
  return out;
}

/**
 * The statements that remove one brain's per-database logins, for its
 * teardown (`bun run --cwd packages/db drop-viewer-logins <database>`, run by
 * `scripts/rm-worktree.sh --drop-viewer-logins`). While the database exists
 * its CONNECT grant holds each role, so that goes first. Pure; `roles` = the
 * logins that exist.
 */
export function viewerLoginDropStatements(
  database: string,
  databaseExists: boolean,
  roles: ReadonlySet<string>,
): string[] {
  const out: string[] = [];
  for (const level of [...POOL_ROLES, ...RETIRED_POOL_ROLES]) {
    const login = viewerLoginRoleName(level, viewerRoleDatabase(database));
    if (!roles.has(login)) continue;
    if (databaseExists) out.push(`REVOKE ALL ON DATABASE "${database}" FROM "${login}"`);
    out.push(`DROP ROLE IF EXISTS "${login}"`);
  }
  return out;
}

/** Remove one brain's per-database logins (viewerLoginDropStatements).
 *  Returns the roles dropped. `sql`: a CREATEROLE connection to any database
 *  on the cluster. */
export async function dropViewerLogins(
  sql: ReturnType<typeof postgres>,
  database: string,
): Promise<string[]> {
  const roles = await sql<{ rolname: string }[]>`
    select rolname from pg_roles where rolname like any(${managedRolePatterns()}::text[])`;
  const [db] = await sql<{ n: number }[]>`
    select count(*)::int as n from pg_database where datname = ${database}`;
  const plan = viewerLoginDropStatements(
    database,
    (db?.n ?? 0) > 0,
    new Set(roles.map((r) => r.rolname)),
  );
  for (const stmt of plan) await withRoleRetry(() => sql.unsafe(stmt));
  return plan.filter((s) => s.startsWith('DROP ROLE')).map((s) => s.split('"')[1]!);
}

/** Bring every viewer role to its wanted state. `sql` must be a superuser (or
 *  CREATEROLE) connection: migrate's own. `perDatabase`: see viewerRolePlan. */
export async function ensureViewerRoles(
  sql: ReturnType<typeof postgres>,
  masterKey: string | null,
  perDatabase = false,
): Promise<'ok' | 'not-permitted'> {
  // A caller that may not manage roles (the runtime role, or any
  // non-superuser without CREATEROLE) changes nothing: the migrator, as the
  // superuser, keeps them (migrator-steps.ts warns when it cannot).
  const [may] = await sql<{ ok: boolean; su: boolean }[]>`
    select rolsuper or rolcreaterole as ok, rolsuper as su from pg_roles where rolname = current_user`;
  if (!may?.ok) return 'not-permitted';
  const [current] = await sql<{ database: string }[]>`select current_database() as database`;
  const database = current!.database;
  const roles = await sql<{ rolname: string; note: string | null }[]>`
    select rolname, shobj_description(oid, 'pg_authid') as note
      from pg_roles where rolname like any(${managedRolePatterns()}::text[])`;
  const databases = await sql<{ datname: string }[]>`select datname from pg_database`;
  const plan = viewerRolePlan(
    {
      database,
      roles: new Map(roles.map((r) => [r.rolname, r.note])),
      databases: new Set(databases.map((d) => d.datname)),
    },
    masterKey,
    perDatabase,
  );
  for (const stmt of plan) await runRoleStatement(sql, stmt, may.su);

  if (perDatabase) {
    // The databases this brain's logins can still enter: every one that
    // grants CONNECT to PUBLIC. A brain in shared mode is one of them, and
    // its rows are readable there (SET ROLE works anywhere). `postgres` and
    // template1 hold no brain.
    const open = await sql<{ datname: string }[]>`
      select datname from pg_database
       where datallowconn and datname <> current_database()
         and datname not in ('postgres', 'template1')
         and has_database_privilege('public', oid, 'CONNECT')
       order by datname`;
    if (open.length > 0) {
      console.warn(
        `[viewer-roles] ${open.length} other database(s) on this cluster let every login connect: ` +
          `${open.map((d) => `"${d.datname}"`).join(', ')}. ` +
          `Any per-database memory core's member login can enter them and SET ROLE to the shared viewer roles. ` +
          `Migrate each memory core there with MANTLE_VIEWER_ROLES_PER_DATABASE=1 (it then closes its database), or drop it if it is a leftover.`,
      );
    }
  }
  return 'ok';
}

/**
 * Run one role statement, retried as withRoleRetry does. One that carries a
 * password (CREATE or ALTER ROLE ... PASSWORD '...') runs in a transaction
 * of its own that first turns off, for that transaction only, every server
 * log line that would print the statement's text: log_statement,
 * log_min_duration_statement, and log_min_error_statement (so an error, a
 * "tuple concurrently updated" retried here among them, logs no statement).
 * Those settings are a superuser's (`superuser`): a CREATEROLE caller runs
 * the statement as it is. What stays: pg_stat_activity shows the text while
 * it runs, to a superuser or pg_read_all_stats (docs/runtime-role.md).
 */
export async function runRoleStatement(
  sql: ReturnType<typeof postgres>,
  stmt: string,
  superuser: boolean,
): Promise<void> {
  if (!superuser || !/\bPASSWORD '/.test(stmt)) {
    await withRoleRetry(() => sql.unsafe(stmt));
    return;
  }
  await withRoleRetry(() =>
    sql.begin(async (tx) => {
      await tx.unsafe(`SET LOCAL log_statement = 'none'`);
      await tx.unsafe(`SET LOCAL log_min_duration_statement = -1`);
      await tx.unsafe(`SET LOCAL log_min_error_statement = 'panic'`);
      await tx.unsafe(stmt);
    }),
  );
}

/** Two processes setting the same (cluster-wide) role at once make Postgres
 *  answer "tuple concurrently updated" (XX000) to one of them: parallel DB
 *  test files do exactly that. Two that each change many catalog rows, in a
 *  different order (a REVOKE on all tables, a DROP OWNED), can instead answer
 *  "deadlock detected" (40P01) to one of them, whose statement is rolled back.
 *  One that walks every table can meet a table another process just dropped:
 *  "cache lookup failed for relation" (or "for attribute N of relation"), or
 *  "tuple concurrently deleted". The statements are idempotent, so try again.
 *  A caller with a deadlock loop of its own (a live-traffic sync on a short
 *  lock_timeout) passes `leaveDeadlocks`, or the two loops multiply. */
const ROLE_RACE =
  /tuple concurrently (?:updated|deleted)|cache lookup failed for (?:attribute \d+ of )?relation/;
const DEADLOCK = /deadlock detected/;

export async function withRoleRetry<T>(
  fn: () => Promise<T>,
  opts: { leaveDeadlocks?: boolean } = {},
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const msg = errorMessage(err);
      const race = ROLE_RACE.test(msg) || (!opts.leaveDeadlocks && DEADLOCK.test(msg));
      if (attempt >= 12 || !race) throw err;
      // Jittered: colliding callers retrying in step collide again (48
      // parallel test files hit five attempts of fixed backoff).
      await new Promise((r) => setTimeout(r, 20 + Math.random() * 60 * attempt));
    }
  }
}
