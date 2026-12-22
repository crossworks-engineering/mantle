/**
 * The box half of the Control Center, through the real app (createApp: the
 * gate, the route policy, the rate limit) on a real migrated Postgres
 * (docs/control-center.md). Base holds the box half only (owner,
 * 2026-12-16): the Control Center's own half is an edition's, with its own
 * tests of the whole path. Here the test is the caller: it signs each call
 * with its own key, as a Control Center does.
 *
 *  - no .env lines: the route answers 404;
 *  - a bad signature, another origin, 61 seconds off, a body over 64 KB, a
 *    bad call: refused with a reason code, before any write;
 *  - logins: ids, emails and flags only;
 *  - disable ends every way in, and leaves the marker; the box owner is
 *    never disabled and is reported;
 *  - enable lifts only what the Control Center disabled: never a login a
 *    box Admin disabled by hand;
 *  - archive: disabled, archived, the marker gone, so an enable does not
 *    bring it back;
 *  - every write leaves an audit row naming the Control Center.
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test server/web/lib/control/box.db.test.ts
 */
import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  type KeyObject,
} from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createMigratedScratchDatabase,
  ensureTestAnchor,
  runWorkspacesSwitch,
  superuserClient,
} from '@mantle/db/test-support';
import { publicKeyLine, signCall } from './sign';

const URL_ = process.env.MANTLE_TEST_DATABASE_URL;
type Row = Record<string, unknown>;
const BOX = 'https://brain.example.invalid';

describe.skipIf(!URL_)('the box half of the Control Center, through the app', () => {
  let scratch: Awaited<ReturnType<typeof createMigratedScratchDatabase>> | undefined;
  let m: typeof import('@mantle/db');
  let sql: Parameters<typeof m.ensureViewerRoles>[0];
  let app: import('hono').Hono;
  let key: KeyObject;
  let anchor = '';
  const tag = `box-${randomUUID().slice(0, 8)}`;
  const pat = randomUUID(); // disabled by the Control Center, then enabled
  const hal = randomUUID(); // disabled by hand by a box Admin
  const arc = randomUUID(); // archived
  const emailOf = (id: string) => `${tag}-${id.slice(0, 8)}@example.com`;
  let ip = 0;

  const row = async (id: string) =>
    (
      await sql<Row[]>`select u.disabled_at, u.archived_at, u.email, d.disabled_at as marker
        from auth.users u left join control_disables d on d.login_id = u.id where u.id = ${id}`
    )[0]!;
  const post = (body: Buffer, headers: Record<string, string>) =>
    Promise.resolve(
      app.request('/api/control/call', {
        method: 'POST',
        body: new Uint8Array(body),
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': `198.51.100.${(ip += 1) % 250}`,
          'x-forwarded-proto': 'https',
          ...headers,
        },
      }),
    );
  const signed = (obj: unknown, opts: { origin?: string; at?: number; k?: KeyObject } = {}) => {
    const body = Buffer.from(JSON.stringify(obj));
    return post(body, signCall(opts.k ?? key, opts.origin ?? BOX, body, opts.at));
  };
  const reason = async (res: Response) => [res.status, ((await res.json()) as Row).reason];
  const giveCredentials = async (id: string) => {
    const client = randomUUID();
    await sql`insert into mobile_tokens (id, user_id, label, expires_at)
              values (${randomUUID()}, ${id}, ${tag}, now() + interval '1 day')`;
    const keyHash = createHash('sha256').update(`key-${id}`).digest('hex');
    await sql`insert into access_keys (name, login_id, key_prefix, key_hash, access)
              values (${tag}, ${id}, ${keyHash.slice(0, 8)}, ${keyHash}, 'read')`;
    await sql`insert into oauth_clients (id, client_name, redirect_uris)
              values (${client}, ${tag}, '{https://client.example/cb}')`;
    await sql`insert into oauth_access_tokens (token_hash, owner_id, actor_id, client_id, expires_at)
              values (${`t-${id}`}, ${anchor}, ${id}, ${client}, now() + interval '1 hour')`;
  };
  const liveCredentials = async (id: string) =>
    (
      await sql<Row[]>`select
        (select count(*)::int from mobile_tokens where user_id = ${id} and revoked_at is null) as devices,
        (select count(*)::int from access_keys where login_id = ${id} and revoked_at is null) as keys,
        (select count(*)::int from oauth_access_tokens where actor_id = ${id} and revoked_at is null) as grants`
    )[0];

  beforeAll(async () => {
    scratch = await createMigratedScratchDatabase(URL_!);
    process.env.DATABASE_URL = scratch.url;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    process.env.SESSION_SECRET = 'control-box-test-secret-at-least-32-chars';
    process.env.MANTLE_PUBLIC_URL = `${BOX}/`;
    delete process.env.MANTLE_CONTROL_CENTER;
    delete process.env.MANTLE_CONTROL_CENTER_KEY;
    m = await import('@mantle/db');
    sql = superuserClient(scratch.url) as unknown as typeof sql;
    anchor = await ensureTestAnchor(sql);
    await sql`insert into auth.users (id, email, password_hash, role) values
      (${pat}, ${emailOf(pat)}, '', 'member'),
      (${hal}, ${emailOf(hal)}, '', 'member'),
      (${arc}, ${emailOf(arc)}, '', 'member')`;
    await runWorkspacesSwitch(scratch.url);
    await giveCredentials(pat);
    key = generateKeyPairSync('ed25519').privateKey;
    const { createApp } = await import('../../server/app');
    app = await createApp();
  }, 120_000);

  afterAll(async () => {
    delete process.env.MANTLE_CONTROL_CENTER;
    delete process.env.MANTLE_CONTROL_CENTER_KEY;
    delete process.env.MANTLE_PUBLIC_URL;
    await (sql as unknown as { end?: () => Promise<void> } | undefined)?.end?.();
    await m?.closeDb();
    await scratch?.drop();
  });

  it('no .env lines: the route answers 404 and nothing is read', async () => {
    expect((await signed({ op: 'hello' })).status).toBe(404);
  });

  it('check 1: refused with a reason code before the JSON is read', async () => {
    process.env.MANTLE_CONTROL_CENTER = 'https://cc.example.invalid';
    process.env.MANTLE_CONTROL_CENTER_KEY = publicKeyLine(createPublicKey(key));
    expect(
      await reason(await signed({ op: 'hello' }, { origin: 'https://other.example.invalid' })),
    ).toEqual([401, 'sig']);
    const stranger = generateKeyPairSync('ed25519').privateKey;
    expect(await reason(await signed({ op: 'hello' }, { k: stranger }))).toEqual([401, 'sig']);
    expect(await reason(await signed({ op: 'hello' }, { at: Date.now() - 61_000 }))).toEqual([
      401,
      'time',
    ]);
    expect(await reason(await signed({ op: 'hello' }, { at: Date.now() + 61_000 }))).toEqual([
      401,
      'time',
    ]);
    expect(await reason(await post(Buffer.from('{"op":"hello"}'), {}))).toEqual([401, 'time']);
    const big = Buffer.alloc(65 * 1024, 32);
    expect((await post(big, signCall(key, BOX, big))).status).toBe(413);
    // Signed, but not a call of the switch.
    const junk = Buffer.from('not json');
    expect(await reason(await post(junk, signCall(key, BOX, junk)))).toEqual([400, 'bad-call']);
    expect(await reason(await signed({ op: 'user_update', args: {} }))).toEqual([400, 'bad-call']);
    expect(
      await reason(await signed({ op: 'disable', args: { loginIds: [pat], role: 'admin' } })),
    ).toEqual([400, 'bad-call']);
    expect((await row(pat)).disabled_at).toBeNull();
    const ok = await signed({ op: 'hello' });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true });
  });

  it('logins: ids, lowercase emails and flags only', async () => {
    const { logins } = (await (await signed({ op: 'logins' })).json()) as { logins: Row[] };
    const mine = logins.find((l) => l.id === pat)!;
    expect(Object.keys(mine).sort()).toEqual([
      'archived',
      'disabled',
      'email',
      'id',
      'links',
      'marked',
      'owner',
    ]);
    expect(logins.find((l) => l.id === anchor)!.owner).toBe(true);
  });

  it('disable: every way in ends, the marker is kept, the owner stays and is reported', async () => {
    await sql`update auth.users set disabled_at = now() where id = ${hal}`; // a box Admin's
    const res = await signed({ op: 'disable', args: { loginIds: [pat, hal, anchor] } });
    expect(await res.json()).toMatchObject({ disabled: 1, owner: [anchor] });
    const p = await row(pat);
    expect(p.disabled_at).not.toBeNull();
    expect(p.marker).not.toBeNull();
    expect(await liveCredentials(pat)).toEqual({ devices: 0, keys: 0, grants: 0 });
    expect((await row(anchor)).disabled_at).toBeNull();
    // Hal was disabled by hand: the Control Center did not disable Hal, so no marker.
    expect((await row(hal)).marker).toBeNull();
  });

  it('enable: only what the Control Center disabled', async () => {
    await signed({ op: 'enable', args: { loginIds: [pat, hal] } });
    expect((await row(pat)).disabled_at).toBeNull();
    expect((await row(pat)).marker).toBeNull();
    expect((await row(hal)).disabled_at).not.toBeNull();
  });

  it('archive: disabled, archived, the marker gone; an enable does not bring it back', async () => {
    const res = await signed({ op: 'archive', args: { loginIds: [arc, anchor] } });
    expect(await res.json()).toMatchObject({ archived: 1, owner: [anchor] });
    const a = await row(arc);
    expect(a.disabled_at).not.toBeNull();
    expect(a.archived_at).not.toBeNull();
    expect(a.marker).toBeNull();
    expect(a.email).toBe(emailOf(arc));
    await signed({ op: 'enable', args: { loginIds: [arc] } });
    expect((await row(arc)).disabled_at).not.toBeNull();
    expect((await row(anchor)).disabled_at).toBeNull();
  });

  it('every write leaves an audit row naming the Control Center', async () => {
    let rows: Row[] = [];
    for (let i = 0; i < 60; i++) {
      rows = await sql<Row[]>`select actor_email, detail from audit_log
        where actor_email = 'control-center' and detail->>'via' = 'control'`;
      if (rows.length >= 3) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(rows.length).toBeGreaterThanOrEqual(3);
  });
});
