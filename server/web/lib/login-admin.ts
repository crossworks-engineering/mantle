/**
 * The login admin bridge's provider (packages/tools login-admin-bridge.ts):
 * `user_email_set`, `user_sso_list` and `user_sso_set` call the same
 * functions as the Settings > Users routes (lib/login-email.ts,
 * lib/oidc/flow.ts), for the acting login. The web process installs it at
 * boot (server/main.ts).
 */
import { authUsers, db, eq } from '@mantle/db';
import { registerLoginAdminProvider, type LoginAdminProvider } from '@mantle/tools';
import { changeLoginEmail } from '@/lib/login-email';
import { oidcAdminSummaryBody, oidcSetOutsideCore, oidcUnlinkCore } from '@/lib/oidc/flow';
import type { AdminChangeBy } from '@/lib/oidc/flow';
import { systemUserTarget } from '@/lib/system-workspace';
import { oidcSettings } from '@/lib/oidc/settings';

/** The acting login as a change's author, or null when it is gone. */
async function byLogin(loginId: string): Promise<AdminChangeBy | null> {
  const [row] = await db
    .select({ id: authUsers.id, email: authUsers.email })
    .from(authUsers)
    .where(eq(authUsers.id, loginId))
    .limit(1);
  return row ? { actor: { id: row.id, email: row.email }, via: 'mcp' } : null;
}

const NO_ACTOR = { ok: false as const, status: 403, error: 'The acting login was not found.' };

export const loginAdminProvider: LoginAdminProvider = {
  async emailSet(targetId, email, actingLoginId) {
    const by = await byLogin(actingLoginId);
    return by ? changeLoginEmail(targetId, email, by) : NO_ACTOR;
  },
  ssoList: oidcAdminSummaryBody,
  async ssoSet(targetId, action, actingLoginId) {
    const by = await byLogin(actingLoginId);
    if (!by) return NO_ACTOR;
    // As the routes ask: mode off first (the core's 404), then the System
    // user rule (a System user's sign-in is changed by a System user only,
    // or by itself).
    if (oidcSettings().mode === 'off') return { ok: false, status: 404, error: 'Not found.' };
    const notSystem = await systemUserTarget(by.actor.id, targetId);
    if (notSystem) return { ok: false, status: 403, error: notSystem.error };
    return action === 'unlink'
      ? oidcUnlinkCore(targetId, by)
      : oidcSetOutsideCore(targetId, action === 'outside-on', by);
  },
};

export function installLoginAdminProvider(): void {
  registerLoginAdminProvider(loginAdminProvider);
}
