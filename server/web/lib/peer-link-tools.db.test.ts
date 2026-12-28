/**
 * Linking two boxes over MCP (packages/tools builtins-peer-link.ts), on a
 * real, migrated Postgres, through the one dispatcher, in a login's own
 * request. One database plays both boxes: the box that reads makes a link
 * and answers a code, the box that shares takes the code, and the token the
 * first keeps sealed then opens the second as its box login. No answer
 * carries a token.
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test server/web/lib/peer-link-tools.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Tool } from '@mantle/db';
import { isBoxLogin } from '@mantle/client-types/box-login';

const URL = process.env.MANTLE_TEST_DATABASE_URL;
type Row = Record<string, unknown>;
type Link = {
  id: string;
  name: string;
  status: string;
  enabled: boolean;
  canCall: boolean;
  actsAs: string | null;
  write: boolean;
};

// The suites' one master key (the login roles' passwords, cluster-wide) is no
// sealing key, so a token is sealed by a stand-in that keeps its row's name.
vi.mock('@mantle/crypto', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  seal: (plain: string, aad: string) => ({
    ciphertext: Buffer.from(JSON.stringify({ aad, plain })),
    keyVersion: 1,
  }),
  open: (ciphertext: Buffer, aad: string) => {
    const box = JSON.parse(ciphertext.toString()) as { aad: string; plain: string };
    if (box.aad !== aad) throw new Error('sealed for another row');
    return box.plain;
  },
}));

describe.skipIf(!URL)('the link tools', () => {
  type Ts = typeof import('@mantle/db/test-support');
  let scratch: Awaited<ReturnType<Ts['createMigratedScratchDatabase']>> | undefined;
  let su: ReturnType<Ts['superuserClient']> | undefined;
  let m: typeof import('@mantle/db');
  let content: typeof import('@mantle/content');
  let tools: typeof import('@mantle/tools');
  const member = randomUUID();
  const team = randomUUID();
  const gone = randomUUID();
  let anchor = '';
  let admin = '';

  beforeAll(async () => {
    const ts = await import('@mantle/db/test-support');
    scratch = await ts.createMigratedScratchDatabase(URL!);
    process.env.DATABASE_URL = scratch.url;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key'; // shared: roles are cluster-wide
    process.env.SESSION_SECRET ??= 'peer-link-tools-db-test-secret-32-chars!';
    su = ts.superuserClient(scratch.url);
    await su`insert into auth.users (id, email, password_hash, role, display_name)
             values (${member}, 'member@example.invalid', 'x', 'member', 'Member')`;
    anchor = await ts.ensureTestAnchor(su);
    admin = await ts.ensureAdminUsers(su, [anchor]);
    await su`insert into workspaces (id, owner_id, name) values
      (${team}, ${anchor}, 'Team'), (${gone}, ${anchor}, 'Gone')`;
    await su`insert into workspace_users (workspace_id, login_id, moderator) values
      (${team}, ${anchor}, true), (${team}, ${member}, true)`;
    await su`update workspaces set archived_at = now() where id = ${gone}`;
    m = await import('@mantle/db');
    m.openLoginWritePool({ max: 2 });
    content = await import('@mantle/content');
    tools = await import('@mantle/tools');
    (await import('./peer-admin')).installPeerAdminProvider();
  }, 120_000);

  afterAll(async () => {
    tools?.registerPeerAdminProvider(null);
    await (await import('./audit')).auditsSettled();
    await m?.closeDb();
    await su?.end();
    await scratch?.drop();
  });

  /** `slug` as `login`'s own call, in its write request. */
  const call = (slug: string, input: Record<string, unknown>, login = anchor) =>
    m.runInRequestSlot(async () => {
      const scope = await m.loginScopeFor(login);
      expect(m.enterRequestScope(scope, { writes: true, drafts: false })).toBe(true);
      return tools.dispatchTool(
        { slug, handler: { kind: 'builtin', ref: slug }, inputSchema: {} } as unknown as Tool,
        input,
        {
          ownerId: anchor,
          surface: { kind: 'web', loginId: login },
          caller: tools.ownerWebCaller(),
        },
      );
    });
  const ok = async (slug: string, input: Record<string, unknown>) => {
    const r = await call(slug, input);
    expect(r.ok, r.ok ? '' : String(r.error)).toBe(true);
    const out = (r as { output: Row }).output;
    expect(JSON.stringify(out)).not.toContain('mtlpeer_');
    return out;
  };
  const refused = async (slug: string, input: Record<string, unknown>, login = anchor) => {
    const r = await call(slug, input, login);
    expect(r.ok, slug).toBe(false);
    return String((r as { error: unknown }).error);
  };
  const linkOut = async (slug: string, input: Record<string, unknown>) =>
    (await ok(slug, input)) as { link: Link; code?: string };
  const asSystem = <T>(fn: () => Promise<T>) => m.runAsSystem('test:peer-link', fn);
  const tokenOf = (peer: string) => asSystem(() => content.getOutboundToken(anchor, peer));
  const opens = (token: string) => asSystem(() => content.verifyInboundToken(token));
  const count = async (table: 'mantle_peers' | 'auth.users') => {
    const [r] = await su!<{ n: number }[]>`select count(*)::int as n from ${su!(table)}`;
    return r!.n;
  };

  let source: Link; // on the box that reads: the box that shares
  let reader: Link; // on the box that shares: the box that reads
  let code = '';

  it('the reading box makes a link: its token stays, a code comes out', async () => {
    const out = await linkOut('peer_link', { name: 'Source', url: 'https://source.example.com/' });
    source = out.link;
    code = out.code!;
    expect(source).toMatchObject({ status: 'active', canCall: true, actsAs: null, write: false });
    expect(code).toBe(content.linkCodeOf((await tokenOf(source.id))!));
    // Nothing opens yet: no box took the code.
    expect(await opens((await tokenOf(source.id))!)).toBeNull();
  });

  it('the sharing box takes the code: the token opens it as a box login of its own', async () => {
    const out = await linkOut('peer_link', {
      name: 'Reader',
      url: 'https://reader.example.com',
      code,
    });
    reader = out.link;
    expect(out.code).toBeUndefined();
    expect(reader).toMatchObject({ canCall: false, write: false });
    const peer = await opens((await tokenOf(source.id))!);
    expect(peer).toMatchObject({ id: reader.id, actsAsLoginId: reader.actsAs });
    const [login] = await su!<
      Row[]
    >`select email, role from auth.users where id = ${reader.actsAs}`;
    expect(isBoxLogin(login!.email as string)).toBe(true);
    expect(login!.role).toBe('member');
    const seats = await su!`select 1 from workspace_users where login_id = ${reader.actsAs}`;
    expect(seats).toHaveLength(0);
    // The box login takes a seat by the tool that is there for logins.
    expect(
      await ok('workspace_user_set', {
        changes: [{ loginId: reader.actsAs, workspaceId: team, role: 'user' }],
      }),
    ).toMatchObject({ results: [{ ok: true }] });
  });

  it('a workspace reads from the box, and stops; the same place writes nothing', async () => {
    const held = async (ws: string) =>
      (
        await su!`select write from workspace_resources
                   where workspace_id = ${ws} and type = 'peer' and ref_id = ${source.id}`
      ).map((r) => r.write);
    for (const ws of [admin, team]) {
      const input = { workspace: ws, kind: 'peer', ref: 'source' };
      expect(await ok('workspace_resource_set', { ...input, on: true })).toMatchObject({
        changed: true,
      });
      expect(await held(ws)).toEqual([false]);
      expect(await ok('workspace_resource_set', { ...input, on: true })).toMatchObject({
        changed: false,
      });
      expect(await ok('workspace_resource_set', { ...input, on: false })).toMatchObject({
        changed: true,
      });
      expect(await held(ws)).toEqual([]);
      expect(await ok('workspace_resource_set', { ...input, on: false })).toMatchObject({
        changed: false,
      });
    }
    const on = { kind: 'peer', ref: source.id, on: true };
    expect(await refused('workspace_resource_set', { ...on, workspace: randomUUID() })).toMatch(
      /No such workspace/,
    );
    expect(await refused('workspace_resource_set', { ...on, workspace: gone })).toMatch(/archived/);
    expect(
      await refused('workspace_resource_set', { ...on, workspace: team, kind: 'connector' }),
    ).toMatch(/must be 'peer'/);
  });

  it('peer_rotate closes the old token, and peer_update opens the new one', async () => {
    const old = (await tokenOf(source.id))!;
    const next = (await ok('peer_rotate', { peer: 'Source' })) as { code: string };
    const fresh = (await tokenOf(source.id))!;
    expect(fresh).not.toBe(old);
    expect(await opens(fresh)).toBeNull();
    const { link } = await linkOut('peer_update', { peer: 'reader', code: next.code });
    expect(link.actsAs).toBe(reader.actsAs);
    expect(await opens(old)).toBeNull();
    expect(await opens(fresh)).toMatchObject({ id: reader.id });
  });

  it('peer_update sets Write and Acts as; a new binding starts with Write off', async () => {
    expect((await linkOut('peer_update', { peer: reader.id, write: true })).link.write).toBe(true);
    expect((await linkOut('peer_update', { peer: reader.id, acts_as: member })).link).toMatchObject(
      {
        actsAs: member,
        write: false,
      },
    );
    expect((await linkOut('peer_update', { peer: reader.id, acts_as: 'nobody' })).link.actsAs).toBe(
      null,
    );
    const token = (await tokenOf(source.id))!;
    expect((await linkOut('peer_update', { peer: reader.id, enabled: false })).link.enabled).toBe(
      false,
    );
    expect(await opens(token)).toBeNull();
    await linkOut('peer_update', { peer: reader.id, enabled: true });
    expect(await opens(token)).toMatchObject({ id: reader.id });
  });

  it('a link that acts as the owner is not changed here, the owner calling too', async () => {
    await su!`update mantle_peers set acts_as_login_id = ${anchor} where id = ${reader.id}`;
    const token = (await tokenOf(source.id))!;
    const other = content.linkCodeOf('mtlpeer_other');
    for (const change of [
      { code: other },
      { write: true },
      { enabled: true },
      { acts_as: member },
    ]) {
      expect(await refused('peer_update', { peer: reader.id, ...change })).toMatch(/owner/);
    }
    expect(await opens(token)).toMatchObject({ id: reader.id });
    for (const acts_as of ['owner', anchor]) {
      expect(await refused('peer_update', { peer: source.id, acts_as })).toMatch(/owner/);
    }
    await su!`update mantle_peers set acts_as_login_id = null where id = ${reader.id}`;
  });

  it('a code in use refuses the whole change: no new rights for the old token', async () => {
    const used = content.linkCodeOf((await tokenOf(source.id))!);
    const change = { acts_as: member, write: true, code: used };
    expect(await refused('peer_update', { peer: source.id, ...change })).toMatch(/already uses/);
    const [row] = await su!`select acts_as_login_id as login, write_enabled as write
                            from mantle_peers where id = ${source.id}`;
    expect(row).toEqual({ login: null, write: false });
  });

  it('bound again to a login that ended, a link does not get back what it held', async () => {
    await su!`update mantle_peers set ended_acts_as_login_id = ${member}, write_enabled = true,
              allowed_risky_tools = '{note_delete}', reveal_secrets = true where id = ${source.id}`;
    const { link } = await linkOut('peer_update', { peer: source.id, acts_as: member });
    expect(link).toMatchObject({ actsAs: member, write: false });
    const held = () =>
      su!`select allowed_risky_tools as risky, reveal_secrets as reveal from mantle_peers
          where id = ${source.id}`;
    expect((await held())[0]).toEqual({ risky: [], reveal: false });
    // Nor does a token the agent names get the reveal a person gave the old one.
    await su!`update mantle_peers set reveal_secrets = true where id = ${source.id}`;
    await linkOut('peer_update', { peer: source.id, code: content.linkCodeOf('mtlpeer_new') });
    expect((await held())[0]).toMatchObject({ reveal: false });
    await linkOut('peer_update', { peer: source.id, acts_as: 'nobody' });
  });

  it('a refused link leaves no peer and no login behind', async () => {
    const before = [await count('mantle_peers'), await count('auth.users')];
    const used = content.linkCodeOf((await tokenOf(source.id))!);
    const url = 'https://third.example.com';
    expect(await refused('peer_link', { name: 'Third', url, code: used })).toMatch(/already uses/);
    expect(await refused('peer_link', { name: 'source', url })).toMatch(/already named/);
    expect(
      await refused('peer_link', { name: 'Third', url, code: await tokenOf(source.id) }),
    ).toMatch(/link code/);
    expect(await refused('peer_link', { name: 'Third', url, code: '' })).toMatch(/link code/);
    expect(await refused('peer_link', { name: 'Third', url, acts_as: 'new-box' })).toMatch(
      /goes with `code`/,
    );
    const free = content.linkCodeOf('mtlpeer_free');
    expect(
      await refused('peer_link', { name: 'Third', url, code: free, acts_as: randomUUID() }),
    ).toMatch(/No such login/);
    for (const bad of ['http://third.example.com', 'https://a:b@third.example.com', 'third', '']) {
      expect(await refused('peer_link', { name: 'Third', url: bad }), bad).toMatch(/https/);
    }
    expect([await count('mantle_peers'), await count('auth.users')]).toEqual(before);
  });

  it('a member without the connectors area is refused, and nothing changes', async () => {
    const before = await count('mantle_peers');
    for (const [slug, input] of [
      ['peer_link', { name: 'Third', url: 'https://third.example.com' }],
      ['peer_update', { peer: source.id, enabled: false }],
      ['peer_rotate', { peer: source.id }],
      ['peer_unlink', { peer: source.id }],
      ['workspace_resource_set', { workspace: team, kind: 'peer', ref: source.id, on: true }],
    ] as const) {
      expect(await refused(slug, input, member), slug).toMatch(/Admin workspace/);
    }
    expect(await count('mantle_peers')).toBe(before);
  });

  it('peer_list shows who a link acts as; peer_unlink takes it off its workspaces', async () => {
    await ok('workspace_resource_set', { workspace: team, kind: 'peer', ref: source.id, on: true });
    const { peers } = (await ok('peer_list', {})) as { peers: Link[] };
    expect(peers.map((p) => [p.name, p.canCall, p.actsAs]).sort()).toEqual([
      ['Reader', false, null],
      ['Source', true, null],
    ]);
    await ok('peer_unlink', { peer: 'Source' });
    expect(await su!`select 1 from workspace_resources where type = 'peer'`).toHaveLength(0);
    expect(await refused('peer_unlink', { peer: 'Source' })).toMatch(/No link/);
    await ok('peer_unlink', { peer: reader.id });
    expect(await count('mantle_peers')).toBe(0);
  });
});
