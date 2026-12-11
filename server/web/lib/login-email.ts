/**
 * An admin changes a login's email (PATCH /api/users/:id/email, the
 * `user_email_set` tool): the one function both call (docs/guide/05-admin/
 * 07-logins.md, "Change a login's email").
 *
 * The email is the login's sign-in name, not a credential, and nothing
 * signs in or holds a right by it: sessions, device tokens, API keys, MCP
 * grants, peers and company sign-in links are all keyed on the login's id
 * (a link on issuer plus subject, never an email: docs/oidc-sign-in.md,
 * "Links"). So the change ends no session (owner, 2026-12-11) and leaves
 * every link as it was. A cookie re-reads the row on its next request.
 *
 * The rules, two checks on the new address and the System user rule:
 *  - a valid email, stored trimmed and lower case, as a new login's is;
 *  - no other login holds it, in any case (the column's unique index is
 *    case-sensitive: the index is the race's backstop), and it is not a
 *    former client's (as at create: a former client never comes back by
 *    itself);
 *  - a System user's login is changed by a System user only (or by
 *    itself), as every /api/users/:id act. The original account and an
 *    Admin user's login may change: the users area may rename them too.
 *
 * A SCIM-managed login may change (owner, 2026-12-11): the directory keeps
 * its own userName and SCIM never writes the email back (lib/scim), so the
 * answer says `scim: true` and the screen warns before it asks.
 *
 * The audit row `user.email_change` names both addresses. The person is
 * told as for a link made on their login (noticeToLogin): an Admin user's
 * own phones, a member's thread with their assistant. Best effort.
 */
import { z } from 'zod';
import {
  and,
  authUsers,
  db,
  eq,
  isUniqueViolation,
  ne,
  onFullSystemRoute,
  scimUsers,
  sql,
} from '@mantle/db';
import { FORMER_CLIENT_EMAIL_MESSAGE, isFormerClientEmail } from '@mantle/content';
import { errorMessage } from '@mantle/std';
import { log } from '@mantle/tracing';
import { forgetRequestLogins } from '@/lib/auth';
import { loginIsAdmin } from '@/lib/auth/admin-seat';
import { loadAnchorId } from '@/lib/auth/login-row';
import { auditFireAndForget } from '@/lib/audit';
import { noticeToLogin } from '@/lib/access-keys-notify';
import { systemUserTarget } from '@/lib/system-workspace';
import type { AdminAnswer, AdminChangeBy } from '@/lib/oidc/flow';

/** The longest address taken, as at create. */
export const LOGIN_EMAIL_MAX = 320;

const EmailSchema = z.string().trim().toLowerCase().email().max(LOGIN_EMAIL_MAX);

export const EMAIL_TAKEN_MESSAGE = 'Another login already uses that email.';
export const EMAIL_INVALID_MESSAGE = 'Enter a valid email address.';
export const EMAIL_SAME_MESSAGE = 'That is already the email of this login.';

/** What the person reads. Fixed words, the two addresses only. */
export function emailChangedText(oldEmail: string, newEmail: string): string {
  return `An admin changed the email of your login from ${oldEmail} to ${newEmail}. Sign in with the new email from now on. If this was not expected, ask an admin.`;
}

export type EmailChanged = { ok: true; email: string; oldEmail: string; scim: boolean };

/** The new address, trimmed and lower case, or null when it is not one. */
export function loginEmailValue(raw: unknown): string | null {
  const parsed = EmailSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * Change `targetId`'s email to `raw` for `by.actor`. The caller checked the
 * users area (the route's gate, the tool's scope). Answers the new address,
 * the old one and whether SCIM manages the login, or a refusal with its
 * status.
 */
export async function changeLoginEmail(
  targetId: string,
  raw: unknown,
  by: AdminChangeBy,
): Promise<AdminAnswer<EmailChanged>> {
  const email = loginEmailValue(raw);
  if (!email) return { ok: false, status: 400, error: EMAIL_INVALID_MESSAGE };
  const [target] = await db
    .select({ id: authUsers.id, email: authUsers.email })
    .from(authUsers)
    .where(eq(authUsers.id, targetId))
    .limit(1);
  if (!target) return { ok: false, status: 404, error: 'User not found.' };
  const notSystem = await systemUserTarget(by.actor.id, targetId);
  if (notSystem) return { ok: false, status: 403, error: notSystem.error, code: notSystem.code };
  // The same address in another case is a change (it puts a legacy
  // mixed-case row right); the very same one is not.
  if (target.email === email) return { ok: false, status: 409, error: EMAIL_SAME_MESSAGE };
  if (await isFormerClientEmail(email)) {
    return { ok: false, status: 409, error: FORMER_CLIENT_EMAIL_MESSAGE };
  }
  const [clash] = await db
    .select({ id: authUsers.id })
    .from(authUsers)
    .where(and(sql`lower(${authUsers.email}) = ${email}`, ne(authUsers.id, targetId)))
    .limit(1);
  if (clash) return { ok: false, status: 409, error: EMAIL_TAKEN_MESSAGE };

  // auth.users email is a column the narrow login may never write
  // (access-matrix NARROW_NEVER_UPDATE): the full-route spot
  // login-credential, as a rename.
  try {
    await onFullSystemRoute('login-credential', () =>
      db.update(authUsers).set({ email }).where(eq(authUsers.id, targetId)),
    );
  } catch (err) {
    // Two changes to one address at once: the check above passed for both.
    if (isUniqueViolation(err)) return { ok: false, status: 409, error: EMAIL_TAKEN_MESSAGE };
    throw err;
  }
  // A later read in this request finds the row afresh.
  forgetRequestLogins();

  const [scim] = await db
    .select({ id: scimUsers.loginId })
    .from(scimUsers)
    .where(eq(scimUsers.loginId, targetId))
    .limit(1);
  auditFireAndForget({
    actorId: by.actor.id,
    actorEmail: by.actor.email,
    action: 'user.email_change',
    method: 'PATCH',
    path: `/api/users/${targetId}/email`,
    detail: {
      targetId,
      oldEmail: target.email,
      newEmail: email,
      ...(scim ? { scim: true } : {}),
      ...(by.via ? { via: by.via } : {}),
    },
    ...(by.meta ?? {}),
  });
  await notifyEmailChanged(targetId, target.email, email);
  return { ok: true, body: { ok: true, email, oldEmail: target.email, scim: !!scim } };
}

/** Tell the login. Never throws: the change and its audit row stand. */
async function notifyEmailChanged(
  loginId: string,
  oldEmail: string,
  newEmail: string,
): Promise<void> {
  try {
    const ownerId = await loadAnchorId();
    if (!ownerId) return;
    const [row] = await db
      .select({ admin: loginIsAdmin(loginId) })
      .from(authUsers)
      .where(eq(authUsers.id, loginId))
      .limit(1);
    if (!row) return;
    await noticeToLogin({
      ownerId,
      loginId,
      admin: row.admin === true,
      text: emailChangedText(oldEmail, newEmail),
      deepLink: '/settings/profile',
      collapseKey: 'login-email-changed',
    });
  } catch (err) {
    log('auth').warn(`users: the email-change notice failed: ${errorMessage(err)}`);
  }
}
