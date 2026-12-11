/**
 * Login admin bridge. `user_email_set`, `user_sso_list` and `user_sso_set`
 * (Settings > Users over MCP) change a login's email and its company
 * sign-in link, and the code that does that lives in server/web
 * (lib/login-email.ts, lib/oidc/flow.ts: the same functions the routes
 * call), not in this package. Same shape as services-bridge.ts: the web
 * process installs the provider at boot; a process that never installs
 * one (the runner, the stdio MCP server, the workers) gets a clear refusal
 * instead of a crash.
 */
import type { OidcAdminSummaryDTO } from '@mantle/client-types';

/** A change's answer: the body, or a refusal with the route's status. */
export type LoginAdminAnswer<T> =
  { ok: true; body: T } | { ok: false; status: number; error: string };

/** What user_sso_set does to one login. */
export type SsoAction = 'unlink' | 'outside-on' | 'outside-off';

export type LoginAdminProvider = {
  /** PATCH /api/users/:id/email, for the acting login. */
  emailSet(
    targetId: string,
    email: string,
    actingLoginId: string,
  ): Promise<LoginAdminAnswer<{ ok: true; email: string; oldEmail: string; scim: boolean }>>;
  /** GET /api/users/oidc. */
  ssoList(): Promise<OidcAdminSummaryDTO>;
  /** DELETE /api/users/:id/oidc, or PATCH { outside }, for the acting
   *  login. */
  ssoSet(
    targetId: string,
    action: SsoAction,
    actingLoginId: string,
  ): Promise<LoginAdminAnswer<{ ok: true; unlinked?: boolean; outside?: boolean }>>;
};

let provider: LoginAdminProvider | null = null;

export function registerLoginAdminProvider(p: LoginAdminProvider | null): void {
  provider = p;
}

export function getLoginAdminProvider(): LoginAdminProvider | null {
  return provider;
}

/** The refusal a process without the provider gives. */
export const LOGIN_ADMIN_UNAVAILABLE =
  "Not here: a login's email and company sign-in link are changed by this box's web process. Call this tool over the box's MCP endpoint (/api/mcp), or use Settings > Users.";
