/**
 * The login admin tools over a stood-in provider: what each passes on, the
 * acting login it names, and its refusals (no provider, a bad id, an
 * unknown action, company sign-in off). The rules themselves are the
 * routes' (server/web users-email.db.test.ts, oidc-routes.db.test.ts).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { user_email_set, user_sso_list, user_sso_set } from './builtins-login-admin';
import {
  LOGIN_ADMIN_UNAVAILABLE,
  registerLoginAdminProvider,
  type LoginAdminProvider,
} from './login-admin-bridge';
import type { ToolHandlerContext } from './types';

const OWNER = '11111111-1111-4111-8111-111111111111';
const LOGIN = '22222222-2222-4222-8222-222222222222';
const ctx = { ownerId: OWNER } as ToolHandlerContext;

function fake(): { calls: unknown[][]; p: LoginAdminProvider } {
  const calls: unknown[][] = [];
  return {
    calls,
    p: {
      emailSet: async (...a) => {
        calls.push(['emailSet', ...a]);
        return {
          ok: true,
          body: { ok: true, email: 'new@x.test', oldEmail: 'old@x.test', scim: false },
        };
      },
      ssoList: async () => ({ mode: 'off' }),
      ssoSet: async (...a) => {
        calls.push(['ssoSet', ...a]);
        return a[1] === 'outside-on'
          ? { ok: false, status: 404, error: 'Not found.' }
          : { ok: true, body: { ok: true, unlinked: true } };
      },
    },
  };
}

afterEach(() => registerLoginAdminProvider(null));

describe('login admin tools', () => {
  it('refuse with a clear line when no provider is installed', async () => {
    for (const [tool, input] of [
      [user_email_set, { loginId: LOGIN, email: 'a@b.test' }],
      [user_sso_list, {}],
      [user_sso_set, { loginId: LOGIN, action: 'unlink' }],
    ] as const) {
      expect(await tool.handler(input, ctx)).toEqual({ ok: false, error: LOGIN_ADMIN_UNAVAILABLE });
    }
  });

  it('user_email_set passes the login, the email and the acting login (the owner here)', async () => {
    const f = fake();
    registerLoginAdminProvider(f.p);
    const r = await user_email_set.handler(
      { loginId: LOGIN.toUpperCase(), email: 'New@X.test' },
      ctx,
    );
    expect(r).toMatchObject({ ok: true, output: { email: 'new@x.test' } });
    expect(f.calls).toEqual([['emailSet', LOGIN, 'New@X.test', OWNER]]);
    expect(await user_email_set.handler({ loginId: 'nope', email: 'a@b.test' }, ctx)).toMatchObject(
      { ok: false, error: expect.stringContaining('users_list') },
    );
    expect(await user_email_set.handler({ loginId: LOGIN, email: ' ' }, ctx)).toMatchObject({
      ok: false,
    });
  });

  it('user_sso_set checks the action and names mode off plainly', async () => {
    const f = fake();
    registerLoginAdminProvider(f.p);
    expect(await user_sso_set.handler({ loginId: LOGIN, action: 'unlink' }, ctx)).toEqual({
      ok: true,
      output: { ok: true, unlinked: true },
    });
    expect(await user_sso_set.handler({ loginId: LOGIN, action: 'delete' }, ctx)).toMatchObject({
      ok: false,
      error: expect.stringContaining('unlink, outside-on or outside-off'),
    });
    expect(await user_sso_set.handler({ loginId: LOGIN, action: 'outside-on' }, ctx)).toEqual({
      ok: false,
      error: 'Company sign-in is off on this box: there is no link to change.',
    });
    expect(f.calls).toEqual([
      ['ssoSet', LOGIN, 'unlink', OWNER],
      ['ssoSet', LOGIN, 'outside-on', OWNER],
    ]);
  });

  it('user_sso_list answers mode off alone', async () => {
    registerLoginAdminProvider(fake().p);
    expect(await user_sso_list.handler({}, ctx)).toEqual({ ok: true, output: { mode: 'off' } });
  });
});
