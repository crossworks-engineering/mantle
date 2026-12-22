/**
 * The users area's audit trail on a real, migrated Postgres (audit-trail.ts,
 * 0416): an MCP call row keeps its login's email; the `mcp` source lists
 * every login's calls with who, the tool and the items, never the
 * arguments or the error; the item filter narrows both sources; a login's
 * delete keeps its MCP rows (SET NULL), still named by email; and 0416's
 * rollback puts CASCADE back and takes it off the ledger.
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test packages/db/src/audit-trail.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMigratedScratchDatabase } from './test-support';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

describe.skipIf(!URL)('the audit trail (audit-trail.ts, 0416)', () => {
  let scratch: Awaited<ReturnType<typeof createMigratedScratchDatabase>>;
  let su: ReturnType<typeof postgres>;
  let m: typeof import('./index');
  const leaver = randomUUID();
  const stayer = randomUUID();
  const item = randomUUID();
  const email = (id: string) => `trail-${id.slice(0, 8)}@example.invalid`;

  beforeAll(async () => {
    scratch = await createMigratedScratchDatabase(URL!);
    su = postgres(scratch.url, { max: 1, prepare: false, onnotice: () => {} });
    process.env.DATABASE_URL = scratch.url;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    for (const id of [leaver, stayer]) {
      await su`insert into auth.users (id, email, password_hash, role)
        values (${id}, ${email(id)}, 'x', 'member')`;
    }
    m = await import('./index');
    await m.systemDb.execute(sql`select 1`);
    m.startCallAudit({ sink: () => {} });
  }, 120_000);

  afterAll(async () => {
    m?.stopCallAudit();
    await m?.closeDb();
    await su?.end();
    await scratch?.drop();
  });

  const call = (
    loginId: string,
    tool: string,
    itemIds: string[],
  ): import('./index').McpCallEntry => ({
    loginId,
    via: 'oauth',
    workspaceId: null,
    tool,
    args: { query: 'what the person asked' },
    ok: tool !== 'failed_tool',
    error: tool === 'failed_tool' ? 'the error text' : null,
    durationMs: 5,
    itemIds,
    resultBytes: 10,
  });

  /** The trail as the users area reads it: on the system pool. */
  const trail = (p: import('./index').AuditQueryParams) =>
    m.runAsSystem('test:audit-trail', () => m.queryAuditTrail(p));
  const mcpTrail = (p: import('./index').AuditQueryParams) =>
    m.runAsSystem('test:audit-trail', () => m.queryAuditTrail({ ...p, source: 'mcp' }));

  it('an MCP call row keeps its login email', async () => {
    await m.runAsSystem('test:audit-trail', async () => {
      m.recordMcpCall(call(leaver, 'node_read', [item]));
      m.recordMcpCall(call(stayer, 'search', []));
      m.recordMcpCall(call(stayer, 'failed_tool', [item]));
    });
    await m.mcpCallsSettled();
    expect(m.mcpCallLogStats().failed).toBe(0);
    const rows = await su<{ login_email: string }[]>`
      select login_email from mcp_calls where login_id = ${leaver}`;
    expect(rows.map((r) => r.login_email)).toEqual([email(leaver)]);
  });

  it('the mcp source lists every login, never the arguments or the error', async () => {
    const res = await mcpTrail({ source: 'mcp' });
    expect(res.source).toBe('mcp');
    expect(res.total).toBe(3);
    expect(new Set(res.rows.map((r) => r.actorEmail))).toEqual(
      new Set([email(leaver), email(stayer)]),
    );
    for (const r of res.rows) {
      expect(Object.keys(r)).not.toContain('args');
      expect(Object.keys(r)).not.toContain('error');
      expect(JSON.stringify(r)).not.toContain('what the person asked');
      expect(JSON.stringify(r)).not.toContain('the error text');
    }
    expect(res.actionOptions).toEqual(['failed_tool', 'node_read', 'search']);
  });

  it('the item filter narrows the mcp source to the calls that name it', async () => {
    const res = await mcpTrail({ source: 'mcp', item });
    expect(res.rows.map((r) => r.tool).sort()).toEqual(['failed_tool', 'node_read']);
    const actor = await mcpTrail({ source: 'mcp', item, actor: email(leaver) });
    expect(actor.rows.map((r) => r.tool)).toEqual(['node_read']);
    // An id that is no UUID is no filter, never an error in the SQL.
    expect((await mcpTrail({ source: 'mcp', item: "x' or 1=1 --" })).total).toBe(3);
  });

  it('the item filter narrows the audit source by targets and by path', async () => {
    await su`insert into audit_log (actor_email, action, method, path, detail) values
      ('a@example.invalid', 'api.write', 'MCP', '/api/mcp', ${su.json({ tool: 'page_update', targets: [item] })}),
      ('b@example.invalid', 'api.write', 'PATCH', ${`/api/pages/${item}`}, null),
      ('c@example.invalid', 'api.write', 'PATCH', ${`/api/pages/${randomUUID()}`}, null)`;
    const res = await trail({ source: 'audit', item });
    expect(res.source).toBe('audit');
    expect(res.rows.map((r) => r.actorEmail).sort()).toEqual([
      'a@example.invalid',
      'b@example.invalid',
    ]);
    expect((await trail({})).total).toBe(3);
  });

  it("a login's delete keeps its MCP rows, still named by email", async () => {
    await su`delete from auth.users where id = ${leaver}`;
    const [row] = await su<{ login_id: string | null; login_email: string }[]>`
      select login_id, login_email from mcp_calls where tool = 'node_read'`;
    expect(row).toEqual({ login_id: null, login_email: email(leaver) });
    const res = await mcpTrail({ source: 'mcp', actor: email(leaver) });
    expect(res.rows.map((r) => [r.actorEmail, r.loginId, r.tool])).toEqual([
      [email(leaver), null, 'node_read'],
    ]);
  });

  it('0416: the rollback puts CASCADE back and takes it off the ledger', async () => {
    const revert = readFileSync(
      new globalThis.URL('../rollback/0416_mcp_calls_keep.revert.sql', import.meta.url),
      'utf8',
    );
    const seen: unknown[] = [];
    await su
      .begin(async (tx) => {
        await tx`create schema if not exists "drizzle"`;
        await tx`create table if not exists "drizzle"."__drizzle_migrations" (
          id serial primary key, hash text not null, created_at bigint)`;
        await tx`insert into "drizzle"."__drizzle_migrations" (hash, created_at)
          values ('0416', 1793044800000)`;
        await tx.unsafe(revert);
        seen.push(
          (
            await tx<{ n: number }[]>`select count(*)::int as n
              from "drizzle"."__drizzle_migrations" where created_at = 1793044800000`
          )[0]!.n,
        );
        seen.push(
          (
            await tx<{ t: string }[]>`select confdeltype::text as t from pg_constraint
              where conrelid = 'public.mcp_calls'::regclass and contype = 'f'`
          )[0]!.t,
        );
        seen.push(
          (
            await tx<{ n: number }[]>`select count(*)::int as n from information_schema.columns
              where table_name = 'mcp_calls' and column_name = 'login_email'`
          )[0]!.n,
        );
        throw new Error('roll back');
      })
      .catch((err: unknown) => {
        if (!(err instanceof Error) || err.message !== 'roll back') throw err;
      });
    expect(seen).toEqual([0, 'c', 0]);
  });
});
