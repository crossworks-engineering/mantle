/**
 * bulletin_feed and bulletin_read on a migrated scratch brain on workspaces,
 * each call in the caller's own scope as an MCP call runs: an Admin user with
 * the settings area sets the feed link, and it lands on the brain's (the
 * anchor's) row; a member reads the board of that link, and is refused a
 * change, with nothing written. The handlers are called directly, so the
 * member's refusal is the row rule's own; the gate refuses the same caller
 * before it (scope settings).
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://... bun run test packages/tools/src/ee/bulletin/tools.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const URL = process.env.MANTLE_TEST_DATABASE_URL;
const FEED = 'https://source.example/s/feedtoken1';

describe.skipIf(!URL)('the Bulletin tools, in the caller scope', () => {
  type Ts = typeof import('@mantle/db/test-support');
  let scratch: Awaited<ReturnType<Ts['createMigratedScratchDatabase']>> | undefined;
  let m: typeof import('@mantle/db');
  let tools: typeof import('./tools');
  let feed: typeof import('./feed');
  let sqlTag: typeof import('drizzle-orm').sql;
  let su: (q: ReturnType<typeof import('drizzle-orm').sql>) => Promise<unknown[]>;

  const tag = `bb${randomUUID().replace(/-/g, '').slice(0, 8)}`;
  const owner = randomUUID();
  const adminB = randomUUID();
  const memberA = randomUUID();
  const W = randomUUID();

  type Reply = { ok: boolean; output?: Record<string, unknown>; error?: string };
  /** The tool in `loginId`'s write request scope, as an MCP call with a
   *  write key runs it (api-tool-update-area.db.test.ts does the same). */
  const call = (slug: string, loginId: string, input: Record<string, unknown> = {}) =>
    m.runInRequestSlot(async () => {
      const scope = await m.loginScopeFor(loginId);
      expect(m.enterRequestScope(scope, { writes: true, drafts: false })).toBe(true);
      return tools.BULLETIN_TOOLS.find((t) => t.slug === slug)!.handler(input, {
        ownerId: owner,
        surface: {
          kind: 'owner',
          via: 'mcp',
          loginId,
          mcp: { via: 'key', write: true, keyId: 'k' },
        },
      } as never);
    }) as Promise<Reply>;
  const stored = async (id: string) =>
    (
      (await su(
        sqlTag`select preferences->>'bulletinFeed' as v from profiles where user_id = ${id}`,
      )) as { v: string | null }[]
    )[0]?.v ?? null;

  beforeAll(async () => {
    const ts: Ts = await import('@mantle/db/test-support');
    scratch = await ts.createMigratedScratchDatabase(URL!);
    process.env.DATABASE_URL = scratch.url;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    m = await import('@mantle/db');
    tools = await import('./tools');
    feed = await import('./feed');
    sqlTag = (await import('drizzle-orm')).sql;
    await ts.ensureTestViewerRoles(URL!, process.env.MANTLE_MASTER_KEY);
    su = (q) => ts.superuserExec(scratch!.url, q);

    await su(sqlTag`insert into auth.users (id, email, password_hash, role, is_owner, display_name)
      values (${owner}, ${`${tag}-o@example.invalid`}, 'x', 'admin', true, 'Olive Owner')`);
    await ts.runWorkspacesSwitch(scratch.url);
    await su(sqlTag`insert into auth.users (id, email, password_hash, role, display_name) values
      (${adminB}, ${`${tag}-b@example.invalid`}, 'x', 'admin', 'Bea Admin'),
      (${memberA}, ${`${tag}-a@example.invalid`}, 'x', 'member', 'Ann')`);
    const [adminWs] = (await su(
      sqlTag`select id::text as id from workspaces where is_admin and archived_at is null limit 1`,
    )) as { id: string }[];
    await su(sqlTag`insert into workspace_users (workspace_id, login_id) values (${adminWs!.id}, ${adminB})
      on conflict do nothing`);
    // And of System: the settings area needs it (the System workspace).
    await su(sqlTag`insert into workspace_users (workspace_id, login_id, moderator)
      values (mantle_ws_system_id(${owner}::uuid), ${adminB}, true) on conflict do nothing`);
    await su(
      sqlTag`insert into workspaces (id, owner_id, name) values (${W}, ${owner}, ${`${tag} W`})`,
    );
    await su(sqlTag`delete from workspace_users where login_id = ${memberA}`);
    await su(
      sqlTag`insert into workspace_users (workspace_id, login_id) values (${W}, ${memberA})`,
    );
    // No network: the source box answers nothing.
    feed.__setBulletinFetchForTests(async () => {
      throw new Error('connect ECONNREFUSED');
    });
  }, 180_000);

  afterAll(async () => {
    feed?.__setBulletinFetchForTests();
    await m?.closeDb();
    await scratch?.drop();
  }, 120_000);

  it('a fresh memory core has no feed, and the board says so', async () => {
    expect(await call('bulletin_feed', adminB)).toEqual({
      ok: true,
      output: { feed: null, changed: false },
    });
    expect(await call('bulletin_read', memberA)).toEqual({ ok: true, output: { state: 'unset' } });
  });

  it('a member is refused a change, and nothing is written', async () => {
    const res = await call('bulletin_feed', memberA, { feed: FEED });
    expect(res.ok).toBe(false);
    expect(await stored(owner)).toBeNull();
    expect(await stored(memberA)).toBeNull();
  });

  it('a link that is not a public share link is refused', async () => {
    const res = await call('bulletin_feed', adminB, { feed: 'https://source.example/pages/1' });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('not a public share link');
    expect(await stored(owner)).toBeNull();
  });

  it("an Admin user sets it; it lands on the brain's row, and a member's board reads it", async () => {
    const res = await call('bulletin_feed', adminB, { feed: `${FEED}/` });
    expect(res).toEqual({ ok: true, output: { feed: FEED, changed: true } });
    expect(await stored(owner)).toBe(FEED);
    expect(await stored(adminB)).toBeNull();
    // The source box is down: a notice, nothing thrown.
    expect(await call('bulletin_read', memberA)).toEqual({
      ok: true,
      output: {
        state: 'down',
        source: 'https://source.example',
        reason: 'The source box did not answer.',
      },
    });
  });

  it('"" clears it', async () => {
    expect(await call('bulletin_feed', adminB, { feed: '' })).toEqual({
      ok: true,
      output: { feed: null, changed: true },
    });
    expect(await stored(owner)).toBe('');
    expect(await call('bulletin_read', memberA)).toEqual({ ok: true, output: { state: 'unset' } });
  });
});
