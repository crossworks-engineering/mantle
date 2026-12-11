/**
 * Settings > Users over MCP, the login's own sign-in (admin settings are
 * never screen-only): `user_email_set` changes a login's email,
 * `user_sso_list` reads who is linked to company sign-in, `user_sso_set`
 * removes a link or sets the outside mark. The same functions as the
 * routes (PATCH /api/users/:id/email, GET /api/users/oidc,
 * DELETE and PATCH /api/users/:id/oidc), through the login admin bridge
 * (login-admin-bridge.ts), so the rules are the routes' own: the System
 * user rule, the email checks, the outside-mark checks.
 *
 * `mcpOnly`: an Admin user's own client; no in-brain agent is granted them.
 * The users area, run whole on the system pool (a login row is the box's,
 * not a workspace's). The call acts as the caller's own login: a path
 * that names none (a linked brain bound to no login) is refused, so the
 * audit row and the System user rule always name the real caller.
 */
import { isUuid } from '@mantle/std';
import type { OidcAdminSummaryDTO } from '@mantle/client-types';
import {
  getLoginAdminProvider,
  LOGIN_ADMIN_UNAVAILABLE,
  type SsoAction,
} from './login-admin-bridge';
import { ownerSurfaceLoginId } from './surface';
import type { BuiltinToolDef, ToolHandlerContext, ToolHandlerResult } from './types';
import { CS } from './client-sourced-rule';

const actingOf = (ctx: ToolHandlerContext) => ownerSurfaceLoginId(ctx.surface);

const NO_LOGIN =
  'This connection names no login, so it cannot change a login. Call it over an MCP connection or API key of an Admin login.';

const BAD_LOGIN =
  '`loginId` must be a login id: find it with `users_list` (or `user_sso_list`), then call again.';

function ssoOut(s: OidcAdminSummaryDTO) {
  if (s.mode === 'off') return { mode: 'off' as const };
  return {
    mode: s.mode,
    label: s.label,
    outside_allowed: s.outsideAllowed,
    counts: s.counts,
    logins: s.logins,
  };
}

export const user_email_set: BuiltinToolDef = {
  slug: 'user_email_set',
  mcpOnly: true,
  policy: {
    matrix: { none: 'a login row is not an item' },
    effect: 'write',
    spends: 'none',
    scope: { area: 'users', systemWhole: true },
    peerRisky: true,
    recipe: { step: 'forbidden' },
    clientSourced: CS.always("changes a login's sign-in email"),
  },
  name: "Change a login's email",
  description:
    "Change a login's email, its sign-in name (Settings > Users, Change email). The person signs in with the new email at once; the old one stops working. Sessions, device tokens, keys and company sign-in links stay (none is keyed on the email). The person is told and the audit log names both addresses. Refused: not a valid email, the same email, one another login uses (any case), a former client's, a System user's login unless you are one. `scim: true` in the answer: the company directory manages this login and still holds the old name: change it there too. Ids from `users_list`.",
  inputSchema: {
    type: 'object',
    properties: {
      loginId: { type: 'string', description: 'The login, from users_list.' },
      email: { type: 'string', description: "The new email, e.g. 'pat@example.com'." },
    },
    required: ['loginId', 'email'],
  },
  handler: async (input, ctx): Promise<ToolHandlerResult> => {
    const p = getLoginAdminProvider();
    if (!p) return { ok: false, error: LOGIN_ADMIN_UNAVAILABLE };
    if (!isUuid(input.loginId)) return { ok: false, error: BAD_LOGIN };
    if (typeof input.email !== 'string' || input.email.trim() === '') {
      return { ok: false, error: "`email` must be the new address, e.g. 'pat@example.com'." };
    }
    const acting = actingOf(ctx);
    if (!acting) return { ok: false, error: NO_LOGIN };
    const res = await p.emailSet(String(input.loginId).toLowerCase(), input.email, acting);
    if (!res.ok) return { ok: false, error: res.error };
    return { ok: true, output: res.body };
  },
};

export const user_sso_list: BuiltinToolDef = {
  slug: 'user_sso_list',
  mcpOnly: true,
  policy: {
    effect: 'read',
    spends: 'none',
    scope: { area: 'users', systemWhole: true },
    // Every active login's email and link state: a peer or a key must name it.
    peerRisky: true,
    recipe: { step: 'forbidden' },
  },
  name: 'List company sign-in links',
  description:
    "Company sign-in (SSO) for the users area: the mode (`off`, `optional`, `required`), the button label, whether outside marks are allowed, the counts, and each active login with `linked`, `linkedAt`, `lastUsedAt` and its `outside` mark. Disabled logins are not listed. Mode off answers `{ mode: 'off' }` only. Read-only. To remove a link or set the mark use `user_sso_set`; for every login with its workspaces use `users_list`.",
  inputSchema: { type: 'object', properties: {} },
  handler: async (): Promise<ToolHandlerResult> => {
    const p = getLoginAdminProvider();
    if (!p) return { ok: false, error: LOGIN_ADMIN_UNAVAILABLE };
    return { ok: true, output: ssoOut(await p.ssoList()) };
  },
};

const SSO_ACTIONS: readonly SsoAction[] = ['unlink', 'outside-on', 'outside-off'];

export const user_sso_set: BuiltinToolDef = {
  slug: 'user_sso_set',
  mcpOnly: true,
  policy: {
    matrix: { none: 'a login row is not an item' },
    effect: 'write',
    spends: 'none',
    scope: { area: 'users', systemWhole: true },
    peerRisky: true,
    recipe: { step: 'forbidden' },
    clientSourced: CS.always("removes a login's company sign-in link or sets its outside mark"),
  },
  name: "Change a login's company sign-in",
  description:
    "Change one login's company sign-in (SSO), as Settings > Users does. `unlink` removes its link and **ends all its sessions**; in required mode the person then signs in with their password and must link again (refused when the login has no password: set one first). `outside-on` marks an outside person, who keeps a password in required mode (refused for yourself, the original account, an Admin user, a linked login, or when the box turns marks off); `outside-off` clears it (in required mode their password sessions end). Refused when company sign-in is off. See the state first with `user_sso_list`.",
  inputSchema: {
    type: 'object',
    properties: {
      loginId: { type: 'string', description: 'The login, from user_sso_list or users_list.' },
      action: {
        type: 'string',
        enum: [...SSO_ACTIONS],
        description: 'unlink, outside-on or outside-off.',
      },
    },
    required: ['loginId', 'action'],
  },
  handler: async (input, ctx): Promise<ToolHandlerResult> => {
    const p = getLoginAdminProvider();
    if (!p) return { ok: false, error: LOGIN_ADMIN_UNAVAILABLE };
    if (!isUuid(input.loginId)) return { ok: false, error: BAD_LOGIN };
    const action = String(input.action ?? '') as SsoAction;
    if (!SSO_ACTIONS.includes(action)) {
      return { ok: false, error: '`action` must be unlink, outside-on or outside-off.' };
    }
    const acting = actingOf(ctx);
    if (!acting) return { ok: false, error: NO_LOGIN };
    const res = await p.ssoSet(String(input.loginId).toLowerCase(), action, acting);
    if (!res.ok) {
      return {
        ok: false,
        error:
          res.status === 404 && res.error === 'Not found.'
            ? 'Company sign-in is off on this box: there is no link to change.'
            : res.error,
      };
    }
    return { ok: true, output: res.body };
  },
};

export const LOGIN_ADMIN_TOOLS: readonly BuiltinToolDef[] = [
  user_email_set,
  user_sso_list,
  user_sso_set,
];
