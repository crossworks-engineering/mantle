/**
 * An admin changes a login's email (PATCH /api/users/:id/email, and the
 * `user_email_set` tool's provider), on a real migrated Postgres, through
 * the real route in the caller's Admin area exit (the admin session, the
 * audit and the notice are stood in):
 *
 *   - the email is stored trimmed and lower case; sessions, the session
 *     epoch and a company sign-in link stay; the person is told; the audit
 *     row names both addresses;
 *   - refused: not an email, the same email, another login's (any case), a
 *     former client's; nothing changes;
 *   - your own login may change (the original account too: no rule
 *     names it; a box has one, so the route test does not make another);
 *   - a SCIM-managed login answers `scim: true`;
 *   - the tool's provider runs the same rules as the acting login.
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test 'server/web/app/api/users/[id]/email/users-email.db.test.ts'
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { asSuperuser } from '@mantle/db/test-support';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

const h = vi.hoisted(() => ({
  caller: null as unknown,
  audits: [] as { action: string; detail?: Record<string, unknown> | null }[],
  notices: [] as { loginId: string; text: string }[],
}));

vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ownerCaller: vi.fn(() => h.caller),
}));

vi.mock('@/lib/audit', () => ({
  auditFireAndForget: (e: { action: string; detail?: Record<string, unknown> | null }) => {
    h.audits.push(e);
  },
  requestMetaFrom: () => ({}),
}));

vi.mock('@/lib/access-keys-notify', () => ({
  noticeToLogin: vi.fn(async (n: { loginId: string; text: string }) => {
    h.notices.push({ loginId: n.loginId, text: n.text });
  }),
}));

type Row = Record<string, unknown>;

describe.skipIf(!URL)('an admin changes a login email', () => {
  let m: typeof import('@mantle/db');
  /** Fixtures, reads and cleanup on a superuser client of its own: in the
   *  runtime-role lane the app pool logs in as the runtime role, which the
   *  fixture writes are not for. */
  let su: ReturnType<typeof import('@mantle/db/test-support').superuserClient>;
  const tag = `email-${randomUUID().slice(0, 8)}`;
  const anchor = randomUUID(); // an Admin and System user, the caller
  const ann = randomUUID(); // member, changed below
  const bob = randomUUID(); // member, holds an address
  const scim = randomUUID(); // member, SCIM manages it
  const former = randomUUID(); // a former client login
  const logins = [anchor, ann, bob, scim, former];
  const mail = (id: string) => `${tag}-${id.slice(0, 8)}@example.invalid`;
  const ISSUER = `https://login.example.invalid/${tag}/v2.0`;

  const as = (actorId: string) => ({
    id: anchor,
    email: mail(actorId),
    actor: { id: actorId, email: mail(actorId), displayName: null, isOwner: actorId === anchor },
  });
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
  const inExit =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    (...args: A): Promise<R> =>
      m.runInRequestSlot(async () => {
        m.setRequestActor(m.loginActor((h.caller as { actor: { id: string } }).actor.id, 'rw'));
        m.noteRequestSystem('area');
        return fn(...args);
      });
  const patch = async (target: string, body: unknown) => {
    const PATCH = inExit((await import('./route')).PATCH);
    const res = await PATCH(
      new Request(`http://x/api/users/${target}/email`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      ctx(target),
    );
    return { status: res.status, json: (await res.json()) as Row };
  };
  const rowOf = async (id: string) =>
    (
      await su<Row[]>`select email, session_epoch::int as epoch, disabled_at
                      from auth.users where id = ${id}`
    )[0];

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    process.env.SESSION_SECRET ??= 'users-email-db-test-secret-at-least-32-chars';
    m = await import('@mantle/db');
    const { ensureAdminUsers, superuserClient } = await import('@mantle/db/test-support');
    su = superuserClient(URL!);
    for (const id of logins) {
      const role = id === anchor ? 'admin' : 'member';
      await asSuperuser()`insert into auth.users (id, email, password_hash, role)
               values (${id}, ${mail(id)}, 'x', ${role})`;
    }
    await ensureAdminUsers(su, [anchor]);
    await su`insert into oidc_signin_links (login_id, issuer, subject)
                values (${ann}, ${ISSUER}, ${`${tag}-subject`})`;
    await su`insert into scim_users (login_id, external_id, made_by_scim)
                values (${scim}, ${randomUUID()}, true)`;
    await su`update auth.users set disabled_at = now() where id = ${former}`;
    await su`insert into archive_client_logins (login_id, email, created_at, session_epoch)
      select id, email, created_at, session_epoch from auth.users where id = ${former}`;
    await import('./route');
  }, 60_000);

  afterAll(async () => {
    if (!su) return;
    await su`delete from oidc_signin_links where login_id in ${su(logins)}`;
    await su`delete from scim_users where login_id in ${su(logins)}`;
    await su`delete from archive_client_logins where login_id = ${former}`;
    await su`delete from spaces where login_id in ${su(logins)} or id in ${su(logins)}`;
    await su`delete from auth.users where id in ${su(logins)}`;
    await su.end();
    await m.closeDb();
  });

  beforeEach(() => {
    h.caller = as(anchor);
    h.audits = [];
    h.notices = [];
  });

  it('changes it, trimmed and lower case; sessions and the link stay; the person is told', async () => {
    const before = await rowOf(ann);
    const next = `  ${tag}-Ann.New@Example.INVALID `;
    const r = await patch(ann, { email: next });
    const want = next.trim().toLowerCase();
    expect([r.status, r.json]).toEqual([
      200,
      { ok: true, email: want, oldEmail: mail(ann), scim: false },
    ]);
    const after = await rowOf(ann);
    expect(after).toEqual({ ...before, email: want });
    const [link] = await su<Row[]>`select subject from oidc_signin_links
                                      where login_id = ${ann} and issuer = ${ISSUER}`;
    expect(link).toEqual({ subject: `${tag}-subject` });
    expect(h.audits.map((a) => [a.action, a.detail])).toEqual([
      ['user.email_change', { targetId: ann, oldEmail: mail(ann), newEmail: want }],
    ]);
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]!.loginId).toBe(ann);
    expect(h.notices[0]!.text).toContain(want);
  });

  it('refuses a bad, the same, a taken (any case) or a former client email; nothing changes', async () => {
    const before = await rowOf(bob);
    const cases: [unknown, number, string][] = [
      ['not an email', 400, 'Enter a valid email address.'],
      [undefined, 400, 'Enter a valid email address.'],
      [mail(bob), 409, 'That is already the email of this login.'],
      [mail(scim).toUpperCase(), 409, 'Another login already uses that email.'],
      [mail(former), 409, expect.stringContaining('former client') as unknown as string],
    ];
    for (const [email, status, error] of cases) {
      const r = await patch(bob, { email });
      expect([r.status, r.json.error], String(email)).toEqual([status, error]);
    }
    expect(await rowOf(bob)).toEqual(before);
    expect(h.audits).toEqual([]);
    expect(h.notices).toEqual([]);
  });

  it('answers 404 for a login that is not there', async () => {
    const r = await patch(randomUUID(), { email: `${tag}-nobody@example.invalid` });
    expect(r.status).toBe(404);
  });

  it('changes your own login (an Admin and System user)', async () => {
    const own = `${tag}-anchor-moved@example.invalid`;
    const r = await patch(anchor, { email: own });
    expect([r.status, r.json.email]).toEqual([200, own]);
    expect((await rowOf(anchor))!.email).toBe(own);
  });

  it('a SCIM-managed login answers scim: true, and the audit row says so', async () => {
    const r = await patch(scim, { email: `${tag}-scim-moved@example.invalid` });
    expect([r.status, r.json.scim]).toEqual([200, true]);
    expect(h.audits[0]!.detail).toMatchObject({ scim: true });
  });

  it('the tool provider runs the same rules as the acting login, with via mcp', async () => {
    const { loginAdminProvider } = await import('@/lib/login-admin');
    const taken = await loginAdminProvider.emailSet(bob, mail(bob), anchor);
    expect(taken).toEqual({
      ok: false,
      status: 409,
      error: 'That is already the email of this login.',
    });
    const done = await loginAdminProvider.emailSet(bob, `${tag}-bob-moved@example.invalid`, anchor);
    expect(done).toMatchObject({ ok: true, body: { email: `${tag}-bob-moved@example.invalid` } });
    expect(h.audits.at(-1)!.detail).toMatchObject({ via: 'mcp', targetId: bob });
    const ghost = await loginAdminProvider.emailSet(bob, `${tag}-x@example.invalid`, randomUUID());
    expect(ghost).toMatchObject({ ok: false, status: 403 });
  });
});
