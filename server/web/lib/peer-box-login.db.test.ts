/**
 * A peer that acts as a new box login (docs/federation.md, "Shared
 * workspaces: a box is a user"), on a real, migrated Postgres, through the
 * peer routes: PATCH with `actsAs: 'new-box'` makes one member login under
 * the box domain, in no workspace and no Admin user, binds the peer to it,
 * and keeps the peer's Write switch off. A second PATCH makes a second box
 * login (the first stays, as any unbound login does).
 *   MANTLE_TEST_DATABASE_URL=postgres://… pnpm vitest run server/web/lib/peer-box-login.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ensureTestAnchor } from '@mantle/db/test-support';
import { isBoxLogin } from '@mantle/client-types/box-login';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

const who = vi.hoisted(() => ({ anchor: '' }));
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ownerCaller: vi.fn(() => ({
    id: who.anchor,
    actor: { id: who.anchor, email: 'owner@example.invalid', isOwner: true },
  })),
}));

describe.skipIf(!URL)('a peer bound to a new box login', () => {
  let m: typeof import('@mantle/db');
  let sql: Parameters<typeof ensureTestAnchor>[0];
  const tag = `peer-box-${randomUUID().slice(0, 8)}`;
  const peer = randomUUID();
  const node = randomUUID();
  const made: string[] = [];

  const patch = async (body: unknown) => {
    const { PATCH } = await import('@/app/api/peers/[id]/route');
    return PATCH(
      new Request(`http://x/api/peers/${peer}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ id: peer }) },
    );
  };
  const boundLogin = async (): Promise<{ login: string | null; write: boolean }> => {
    const [r] = (await sql`select acts_as_login_id as login, write_enabled as write
                            from mantle_peers where id = ${peer}`) as unknown as {
      login: string | null;
      write: boolean;
    }[];
    return r!;
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    process.env.SESSION_SECRET = 'peer-box-login-db-test-secret-32-chars!';
    m = await import('@mantle/db');
    sql = postgres(URL!, { max: 2, prepare: false, onnotice: () => {} }) as unknown as typeof sql;
    who.anchor = await ensureTestAnchor(sql);
    await sql`insert into nodes (id, owner_id, type, title, path)
              values (${node}, ${who.anchor}, 'mantle_peer', ${tag}, 'peers')`;
    await sql`insert into mantle_peers
                (id, owner_id, node_id, display_name, base_url, inbound_token_hash)
              values (${peer}, ${who.anchor}, ${node}, ${`${tag} Wiki`},
                      'https://peer.example.com', ${tag})`;
  }, 120_000);

  afterAll(async () => {
    await sql`delete from nodes where id = ${node}`;
    if (made.length) await sql`delete from auth.users where id in ${sql(made)}`;
    await (sql as unknown as { end(): Promise<void> }).end();
    await m.closeDb();
  });

  it('makes a member box login in no workspace, binds it, Write stays off', async () => {
    const res = await patch({ actsAs: 'new-box' });
    expect(res.status).toBe(200);
    const { login, write } = await boundLogin();
    expect(login).toBeTruthy();
    made.push(login!);
    expect(write).toBe(false);
    const [u] = (await sql`select email, role, is_owner, display_name, disabled_at, password_hash
                            from auth.users where id = ${login}`) as unknown as Record<
      string,
      unknown
    >[];
    expect(isBoxLogin(u!.email as string)).toBe(true);
    expect(u).toMatchObject({
      role: 'member',
      is_owner: false,
      display_name: `${tag} Wiki`,
      disabled_at: null,
    });
    expect(String(u!.password_hash).length).toBeGreaterThan(20);
    const ws =
      (await sql`select workspace_id from workspace_users where login_id = ${login}`) as unknown[];
    expect(ws).toEqual([]);
  });

  it('a second new-box makes a second login; the first is kept, unbound', async () => {
    const first = (await boundLogin()).login!;
    expect((await patch({ actsAs: 'new-box', writeEnabled: true })).status).toBe(200);
    const { login, write } = await boundLogin();
    made.push(login!);
    expect(login).not.toBe(first);
    expect(write).toBe(true);
    const [kept] =
      (await sql`select count(*)::int as n from auth.users where id = ${first}`) as unknown as {
        n: number;
      }[];
    expect(kept!.n).toBe(1);
  });
});
