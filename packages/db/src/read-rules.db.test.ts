/**
 * The row rules migrate makes from the access matrix (T14, step M4):
 * each table whose line has `read` holds exactly one rule for the workspace
 * role, `<table>_user_read`, with the matrix's text and its note; the write
 * role's write rules copy it (syncWriteRoleRules). A rule that is gone, or
 * that a later migration rewrote by hand, is put back by the next migrate.
 * The text equals what the migrations wrote by hand: the access snapshot
 * (access-snapshot.db.test.ts) pins it, so the plans stay the same.
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test packages/db/src/read-rules.db.test.ts
 */
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ACCESS_MATRIX,
  readRuleNote,
  readRuleSql,
  syncReadRules,
  syncWriteRoleRules,
} from './access-matrix';
import { createMigratedScratchDatabase } from './test-support';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

describe.skipIf(!URL)('the row rules made from the access matrix (T14 M4)', () => {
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

  const made = ACCESS_MATRIX.flatMap((t) => {
    const using = readRuleSql(t);
    return using ? [{ table: t.table, name: `${t.table.split('.')[1]}_user_read`, using }] : [];
  });

  /** The workspace role's SELECT rules of `table`: name, roles, text, note. */
  const rulesOf = async (table: string) =>
    sql<{ name: string; roles: string[]; qual: string; note: string | null; oid: number }[]>`
      select p.policyname as name, p.roles::text[] as roles, p.qual,
             obj_description(pl.oid, 'pg_policy') as note, pl.oid::int as oid
        from pg_policies p
        join pg_policy pl on pl.polname = p.policyname
         and pl.polrelid = (quote_ident(p.schemaname) || '.' || quote_ident(p.tablename))::regclass
       where p.schemaname || '.' || p.tablename = ${table}
         and p.cmd in ('SELECT', 'ALL') and 'mantle_view_user'::name = any(p.roles)`;

  it('every made table: one rule, its name, both roles, its note, row security on', async () => {
    expect(made.length).toBe(21);
    for (const m of made) {
      const rules = await rulesOf(m.table);
      expect(
        rules.map((r) => r.name),
        m.table,
      ).toEqual([m.name]);
      expect([...rules[0]!.roles].sort(), m.table).toEqual([
        'mantle_view_user',
        'mantle_write_user',
      ]);
      expect(rules[0]!.note, m.table).toBe(readRuleNote(m.using));
      const [rls] = await sql<{ on: boolean }[]>`
        select relrowsecurity as on from pg_class where oid = ${m.table}::regclass`;
      expect(rls!.on, m.table).toBe(true);
    }
  });

  it('a rule gone, or rewritten by hand, is put back; a second run changes nothing', async () => {
    const before = await rulesOf('public.pages');
    const writes = async () =>
      sql<{ cmd: string; qual: string | null; chk: string | null }[]>`
        select cmd, qual, with_check as chk from pg_policies
         where schemaname = 'public' and tablename = 'pages'
           and 'mantle_write_user'::name = any(roles) and cmd <> 'SELECT' order by cmd`;
    const writeRules = await writes();
    await sql.unsafe('drop policy pages_user_read on public.pages');
    // A hand rewrite that reads every row: the matrix line wins.
    await sql.unsafe('drop policy recall_nodes_user_read on public.recall_nodes');
    await sql.unsafe(
      'create policy recall_nodes_user_read on public.recall_nodes for select ' +
        'to mantle_view_user, mantle_write_user using (true)',
    );
    await syncReadRules(sql);
    await syncWriteRoleRules(sql);
    const after = await rulesOf('public.pages');
    expect(after.map((r) => [r.name, r.qual, r.note])).toEqual(
      before.map((r) => [r.name, r.qual, r.note]),
    );
    const nodes = await rulesOf('public.recall_nodes');
    expect(nodes).toHaveLength(1);
    expect(nodes[0]!.qual).toContain('recall_maps m');
    // The write rules still copy the read rule's text.
    expect(await writes()).toEqual(writeRules);
    // Nothing to do: the same policy rows.
    await syncReadRules(sql);
    expect((await rulesOf('public.pages')).map((r) => r.oid)).toEqual(after.map((r) => r.oid));
  });
});
