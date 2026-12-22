/**
 * The access snapshot (T14, step M0): what each table lets each role do, as
 * the catalog has it after migrate, written to one pinned file. A change
 * of how access is made (a trigger made by migrate in place of a
 * migration's, a read rule made from the matrix) must leave this file as it
 * is, or change only the lines it names in its commit.
 *
 * It holds, per table of the public and auth schemas:
 *  - rls: row security on, and forced;
 *  - grant: each table right of a mantle_ role or of PUBLIC;
 *  - column: each column right of a mantle_ role or of PUBLIC (the
 *    columns, sorted);
 *  - policy: each row rule, its roles, its command, its USING and WITH CHECK
 *    text, and its note (COMMENT ON POLICY);
 *  - trigger: each access trigger (the actor check, the read-only refusal,
 *    the write check, the edit checks), its CREATE statement and its note;
 *  - function: each function those triggers call, its rights, whether it
 *    is a definer, and its settings (not its body: a step may change it).
 * Not the other guard triggers (the heads triggers, the frozen levels, the
 * role guards, the snapshot copies, the narrow role's): T14 does not move
 * them.
 * Not the triggers' enabled state: the box mode switches it, and each lane
 * runs in its own mode (the check tests pin the state).
 *
 * A change on purpose: run this file with `-u` on a workstation and commit
 * the new snapshot with the change, so the diff shows what moved.
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test packages/db/src/access-snapshot.db.test.ts
 */
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMigratedScratchDatabase } from './test-support';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

/** The access trigger families (T14): every other trigger is not access. */
const ACCESS_TRIGGERS = `(t.tgname in ('mantle_actor_check', 'mantle_write_check')
   or t.tgname = 'mantle_edit_check' or t.tgname like 'mantle\\_edit\\_check\\_%')`;

const SNAPSHOT_SQL = `
with rel as (
  select c.oid, n.nspname || '.' || c.relname as t, c.relrowsecurity as rls, c.relforcerowsecurity as force, c.relacl
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname in ('public', 'auth') and c.relkind in ('r', 'p', 'v', 'm')
),
lines as (
  select r.t, 0 as k, 'rls ' || r.t || case when r.force then ' forced' else '' end as line
    from rel r where r.rls
  union all
  select r.t, 1, 'grant ' || r.t || ' ' || coalesce(g.rolname, 'PUBLIC') || ' ' ||
         string_agg(a.privilege_type, ',' order by a.privilege_type collate "C")
    from rel r cross join lateral aclexplode(r.relacl) a
    left join pg_roles g on g.oid = a.grantee
   where a.grantee = 0 or g.rolname like 'mantle\\_%'
   group by r.t, g.rolname
  union all
  select x.t, 2, 'column ' || x.t || ' ' || x.rolname || ' ' || x.privilege_type || ' ' ||
         string_agg(x.attname, ',' order by x.attname collate "C")
    from (select r.t, coalesce(g.rolname, 'PUBLIC') as rolname, a.privilege_type,
                 att.attname::text as attname
            from rel r join pg_attribute att on att.attrelid = r.oid
             and att.attnum > 0 and not att.attisdropped and att.attacl is not null
            cross join lateral aclexplode(att.attacl) a
            left join pg_roles g on g.oid = a.grantee
           where a.grantee = 0 or g.rolname like 'mantle\\_%') x
   group by x.t, x.rolname, x.privilege_type
  union all
  select p.schemaname || '.' || p.tablename, 3,
         'policy ' || p.schemaname || '.' || p.tablename || ' ' || p.policyname || ' ' ||
         lower(p.permissive) || ' ' || p.cmd || ' to ' ||
         array_to_string(array(select x from unnest(p.roles) x order by x), ',') ||
         coalesce(E'\\n  using ' || p.qual, '') ||
         coalesce(E'\\n  check ' || p.with_check, '') ||
         coalesce(E'\\n  note ' || obj_description(pl.oid, 'pg_policy'), '')
    from pg_policies p
    join pg_policy pl on pl.polname = p.policyname
     and pl.polrelid = (quote_ident(p.schemaname) || '.' || quote_ident(p.tablename))::regclass
   where p.schemaname in ('public', 'auth')
  union all
  select r.t, 4, 'trigger ' || r.t || ' ' || t.tgname::text || E'\\n  ' ||
         regexp_replace(pg_get_triggerdef(t.oid), '^CREATE TRIGGER \\S+ ', '') ||
         coalesce(E'\\n  note ' || obj_description(t.oid, 'pg_trigger'), '')
    from rel r join pg_trigger t on t.tgrelid = r.oid
   where not t.tgisinternal and ${ACCESS_TRIGGERS}
  union all
  select '~', 5, 'function ' || p.oid::regprocedure::text ||
         case when p.prosecdef then ' definer' else ' invoker' end ||
         ' acl ' || coalesce(array_to_string(array(select x::text from unnest(p.proacl) x order by x::text collate "C"), ','), 'default') ||
         ' config ' || coalesce(array_to_string(p.proconfig, ','), 'none')
    from pg_proc p
   where p.oid in (select t.tgfoid from pg_trigger t where not t.tgisinternal and ${ACCESS_TRIGGERS})
)
select line from lines order by t collate "C", k, line collate "C"`;

describe.skipIf(!URL)('the access snapshot (T14 M0)', () => {
  let scratch: Awaited<ReturnType<typeof createMigratedScratchDatabase>>;
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    scratch = await createMigratedScratchDatabase(URL!);
    sql = postgres(scratch.url, { max: 1, prepare: false, onnotice: () => {} });
  }, 180_000);

  afterAll(async () => {
    await sql?.end();
    await scratch?.drop();
  });

  it('every table, as migrate leaves it, equals the pinned snapshot', async () => {
    const rows = (await sql.unsafe(SNAPSHOT_SQL)) as unknown as { line: string }[];
    // The snapshot reads real objects: the item tables are in it.
    const text = rows.map((r) => r.line).join('\n');
    expect(text).toContain('trigger public.nodes mantle_write_check');
    expect(text).toContain('policy public.nodes nodes_user_read');
    await expect(`${text}\n`).toMatchFileSnapshot('./__snapshots__/access-snapshot.txt');
  });
});
