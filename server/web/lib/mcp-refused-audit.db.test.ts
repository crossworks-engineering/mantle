/**
 * A refused MCP bearer on the trail (lib/mcp-auth.ts noteRefusedBearer,
 * `auth.mcp_refused`): a revoked OAuth token names its login, an unknown
 * one and a peer token name none, a live token of a disabled login says
 * `login`; an expired token, a request with no bearer and an API key leave
 * no row of this kind; and one address gets at most one row a minute.
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test server/web/lib/mcp-refused-audit.db.test.ts
 */
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  asSuperuser,
  createMigratedScratchDatabase,
  ensureTestAnchor,
} from '@mantle/db/test-support';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

type Row = Record<string, unknown>;

describe.skipIf(!URL)('a refused MCP bearer on the trail', () => {
  let scratch: Awaited<ReturnType<typeof createMigratedScratchDatabase>> | undefined;
  let m: typeof import('@mantle/db');
  let sql: Parameters<typeof m.ensureViewerRoles>[0];
  let auth: typeof import('./mcp-auth');
  let audit: typeof import('./audit');
  let anchor = '';
  const tag = `mcpref-${randomUUID().slice(0, 8)}`;
  const login = randomUUID();
  const off = randomUUID();
  const client = randomUUID();
  const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
  let ip = 0;

  /** A request to /api/mcp from a fresh address (the row is one a minute
   *  per address), with `token` as its bearer when given. */
  const request = (token: string | null, from = `198.51.100.${++ip}`) =>
    new Request('http://box.example/api/mcp', {
      method: 'POST',
      headers: {
        'x-forwarded-for': from,
        'user-agent': 'trail-test',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    });

  /** An OAuth access token for `actor`, its row as given. */
  const token = async (actor: string, opts: { revoked?: boolean; expired?: boolean } = {}) => {
    const t = `mtlmcp_at_${randomUUID()}`;
    await sql`insert into oauth_access_tokens
        (token_hash, owner_id, actor_id, client_id, expires_at, revoked_at, session_epoch)
      values (${sha(t)}, ${anchor}, ${actor}, ${client},
              ${opts.expired ? sql`now() - interval '1 minute'` : sql`now() + interval '1 hour'`},
              ${opts.revoked ? new Date().toISOString() : null}, 0)`;
    return t;
  };

  /** The auth.mcp_refused rows, oldest first, once every write landed. */
  const rows = async () => {
    await auth.mcpRefusalsSettled();
    await new Promise((r) => setTimeout(r, 50));
    await audit.auditsSettled();
    return sql<Row[]>`select actor_id, actor_email, ip, detail from audit_log
      where action = 'auth.mcp_refused' order by created_at, id`;
  };

  beforeAll(async () => {
    scratch = await createMigratedScratchDatabase(URL!);
    process.env.DATABASE_URL = scratch.url;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    process.env.SESSION_SECRET = 'mcp-refused-db-test-secret-at-least-32-chars';
    delete process.env.MANTLE_DETACHED_DEV;
    m = await import('@mantle/db');
    sql = (m.systemDb as unknown as { $client: typeof sql }).$client;
    auth = await import('./mcp-auth');
    audit = await import('./audit');
    anchor = await ensureTestAnchor(sql);
    await asSuperuser()`insert into auth.users (id, email, password_hash, role, disabled_at) values
      (${login}, ${`${tag}-a@example.com`}, 'x', 'member', null),
      (${off}, ${`${tag}-off@example.com`}, 'x', 'member', now())`;
    await sql`insert into oauth_clients (id, client_name, redirect_uris)
              values (${client}, ${`${tag} client`}, ${['https://c.example/cb']})`;
  }, 120_000);

  afterAll(async () => {
    await m?.closeDb();
    await scratch?.drop();
  }, 120_000);

  it('a revoked token names its login; an unknown one and a peer token name none', async () => {
    expect(await auth.resolveMcpCaller(request(await token(login, { revoked: true })))).toBeNull();
    expect(await auth.resolveMcpCaller(request('mtlmcp_at_nobody'))).toBeNull();
    expect(await auth.resolveMcpCaller(request('mtlpeer_nobody'))).toBeNull();
    const got = await rows();
    // Written in the background: in any order.
    const seen = got
      .map((r) => [r.actor_id, r.actor_email, (r.detail as Row).reason] as const)
      .sort((a, b) => String(a[2]).localeCompare(String(b[2])));
    expect(seen).toEqual([
      [null, 'mcp', 'peer'],
      [login, `${tag}-a@example.com`, 'revoked'],
      [null, 'mcp', 'unknown'],
    ]);
    expect(got.find((r) => (r.detail as Row).reason === 'revoked')!.ip).toBe('198.51.100.1');
    // Never the token.
    expect(JSON.stringify(got)).not.toContain('mtlmcp_at_');
  });

  it('a live token of a disabled login says login', async () => {
    expect(await auth.resolveMcpCaller(request(await token(off)))).toBeNull();
    const got = await rows();
    expect(got.at(-1)!.actor_id).toBe(off);
    expect((got.at(-1)!.detail as Row).reason).toBe('login');
  });

  it('no row for an expired token, no bearer, or an API key', async () => {
    const before = (await rows()).length;
    expect(await auth.resolveMcpCaller(request(await token(login, { expired: true })))).toBeNull();
    expect(await auth.resolveMcpCaller(request(null))).toBeNull();
    expect(await auth.resolveMcpCaller(request('mtlk_not_a_real_key'))).toBeNull();
    expect((await rows()).length).toBe(before);
  });

  it('one address: at most one row a minute', async () => {
    const before = (await rows()).length;
    for (let i = 0; i < 5; i++) {
      expect(await auth.resolveMcpCaller(request('mtlmcp_at_flood', '203.0.113.9'))).toBeNull();
    }
    expect((await rows()).length).toBe(before + 1);
  });
});
