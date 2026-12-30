import { headers } from '../server/http-compat/headers';
import { systemDb, auditLog } from '@mantle/db';
// Infrastructure writes: systemDb (the admin pool) whatever the viewer, so a
// turn under a limited role (member logins Phase 0b) still records them.
import { isDetachedDev } from './auth-constants';
import { clientIpFromHeaders } from './rate-limit';

/**
 * Human action trail (audit_log). Two producers:
 *  - the `getOwnerOr401` choke point in lib/auth.ts writes a generic `api.write`
 *    row for every mutating API call, and
 *  - auth + user-management routes write explicit, richer events
 *    (`auth.login`, `auth.login_failed`, `user.create`, …).
 *
 * Rows are attributed to the ACTOR (the logged-in login), never the anchor —
 * that attribution is the whole point of multi-admin logins. `actorEmail` is
 * denormalized so the trail survives user deletion.
 */

export type AuditEntry = {
  /** Nullable: a failed login for an unknown email has no actor id. */
  actorId?: string | null;
  actorEmail: string;
  action:
    | 'auth.login'
    | 'auth.login_failed'
    | 'auth.logout'
    | 'auth.token_refreshed'
    // A refresh that was refused (detail.reason), and a rotated token
    // presented again: a copy in other hands, which ended the login's
    // sessions.
    | 'auth.token_refresh_failed'
    | 'auth.token_reuse'
    // A member's Connect was the first on this brain: it registered the
    // brain with the push relay.
    | 'push.relay_registered'
    | 'auth.device_revoked'
    | 'auth.password_change'
    // Company sign-in (lib/oidc, docs/oidc-sign-in.md): a password sign-in
    // the required mode refused (detail.reason: sso-required or
    // link-required) or a country the box policy does not name did
    // (country, with detail.country), a login that linked or removed its company account,
    // or hid the link offer; an admin marked an outside person or removed
    // a login's link.
    | 'auth.login_refused'
    // A sign-in that the country list on trial would have refused
    // (MANTLE_POLICY_SIGNIN_COUNTRIES_WATCH, detail.country). It went on.
    | 'auth.login_country_watch'
    // A newer signed country list came in (lib/auth/country-list.ts): its
    // number and the rule for this box.
    | 'policy.country_list'
    | 'auth.oidc_link_started'
    | 'auth.oidc_linked'
    | 'auth.oidc_unlinked'
    | 'auth.oidc_offer_dismissed'
    | 'auth.oidc_sessions_ended'
    // The setup screen (docs/oidc-sign-in.md): the client secret set, a SCIM
    // token made. Who and which field, never a value. The button label set:
    // the label itself (public: the sign-in screen shows it).
    | 'auth.sso_setup_secret_set'
    | 'auth.sso_setup_label_set'
    // A Control Center person staged a box's company sign-in values
    // (POST /api/fleet/sso): the box, the fields, a hash of the tenant and
    // client id, and a new label (public), never the secret.
    | 'fleet.sso_set'
    // A Control Center person asked a box to raise its company sign-in mode
    // one step (POST /api/fleet/sso, do: 'mode'): the box and the mode asked.
    | 'fleet.sso_mode'
    // A Control Center person asked a box for a member invite
    // (POST /api/fleet/invite): the box and the email, never the code.
    | 'fleet.user_invite'
    | 'auth.sso_setup_scim_token_made'
    | 'users.oidc_outside'
    | 'users.oidc_unlinked'
    // A member's bearer became a session cookie (POST /api/auth/sso), what
    // carries it to the MCP consent page. An admin's is an api.write.
    | 'auth.sso'
    // An MCP client's OAuth grant (access matrix T11): a login pressed
    // Allow on the consent page and a code was made; a consent password
    // was wrong (or too many tries); the client exchanged its code, or
    // refreshed its grant. detail.clientId names the client.
    // A bearer the MCP route refused (lib/mcp-auth.ts noteRefusedBearer):
    // an OAuth token revoked or unknown, a login that may no longer
    // connect, a peer token, a password hold (detail.reason). Never an
    // expired token, a request with no bearer, or an API key (key.refused).
    // At most one row a minute per address.
    | 'auth.mcp_refused'
    | 'oauth.consent'
    | 'oauth.consent_failed'
    | 'oauth.code_exchanged'
    | 'oauth.token_refreshed'
    // A first-run signup refused for a wrong or missing setup code
    // (detail.reason). The signup that lands is a user.create.
    | 'auth.signup_failed'
    // A member invite redeemed, or a failed try.
    | 'auth.invite_accepted'
    | 'auth.invite_failed'
    // A client login signed in with an admin-issued link, or a failed try;
    // an admin issued or revoked a link.
    | 'auth.client_link_signin'
    | 'auth.client_link_failed'
    // The same for an emailed code; an admin chose the sign-in sender.
    | 'auth.client_code_signin'
    | 'auth.client_code_failed'
    | 'client.signin_sender_set'
    | 'client.signin_link_issued'
    | 'client.signin_link_revoked'
    // An admin removed every comment a client login wrote (C5 audit).
    | 'client.comments_deleted'
    | 'user.create'
    | 'user.update'
    | 'user.delete'
    | 'user.password_reset'
    | 'user.email_change'
    // A login's personal assistant (migration 0143): bound, renamed, or
    // released. `release` never deletes the agent — the archive outlives the
    // binding, so the trail must say which agent was orphaned.
    | 'user.agent.assign'
    | 'user.agent.rename'
    | 'user.agent.release'
    // An admin switched an optional service (sandboxes, media) on or off
    // from the dashboard; detail says which, and whether the updater took it.
    | 'service.toggle'
    // Inbound API keys (0232): an admin made or revoked a key; a known key
    // was refused (revoked, expired, its login ended, out of scope; at most
    // one row a minute per key). detail.keyId names it, never the secret.
    | 'key.created'
    | 'key.revoked'
    | 'key.refused'
    | 'api.write'
    // A person revealed a secret's value (POST /api/secrets/:id/reveal,
    // 0400): detail.secretId, never the value. Written before the value
    // leaves; the trail of who saw what, for rotating when someone leaves.
    | 'secret.reveal'
    // An admin put a member's team-shared item back to private (Shared by
    // members). detail.itemId, detail.type, detail.authorLoginId.
    | 'member_item.unshared'
    // A member moved their own app to their trash, brought it back, or
    // deleted a snapshot they took, from the app (access matrix N6; the
    // same changes over MCP are mcp.my_app_*). detail.appId, detail.snapshotId.
    | 'member_app.deleted'
    | 'member_app.undeleted'
    | 'member_app.snapshot_deleted'
    // A peer that acted as a login stopped acting as it: the login's
    // sessions ended or its MCP was switched off (access matrix L12, L13).
    // detail.peerId, detail.loginId, detail.reason.
    | 'peer.unbound'
    // A status link made from the box's shell (scripts/peer-link.sh,
    // docs/federation.md "Status links"): a peer created, its token
    // accepted, or revoked. detail.peerId, detail.accessScope,
    // detail.watchStatus; never a token.
    | 'peer.linked'
    | 'peer.accepted'
    | 'peer.revoked';
  method?: string | null;
  path?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  detail?: Record<string, unknown> | null;
};

/** A personal-space route with an item id in it: the admin's own
 *  (/api/admin/space/<id>/…) or a member's (/api/member/space/<id>/…). */
const PERSONAL_ITEM_PATH = /^(\/api\/(?:admin|member)\/space)\/[^/?#]+/;

/**
 * The path as the trail keeps it. Every admin reads the audit log, and a
 * personal item's id belongs to its owner alone: it is
 * what a same-origin request for the item would need. So the id in a
 * personal-space path is kept as `:id`; the route and the actor still say
 * who did what.
 */
export function redactAuditPath(path: string | null | undefined): string | null {
  if (!path) return null;
  return path.replace(PERSONAL_ITEM_PATH, '$1/:id');
}

export async function logAudit(entry: AuditEntry): Promise<void> {
  // Detached dev has no local Postgres — the insert would throw on every call.
  if (isDetachedDev()) return;
  await systemDb.insert(auditLog).values({
    actorId: entry.actorId ?? null,
    actorEmail: entry.actorEmail,
    action: entry.action,
    method: entry.method ?? null,
    path: redactAuditPath(entry.path),
    ip: entry.ip ?? null,
    userAgent: entry.userAgent ?? null,
    detail: entry.detail ?? null,
  });
}

/** The rows auditFireAndForget has in flight, each until it settles
 *  (recorded or logged as failed). Only auditsSettled() reads it. */
const inFlight = new Set<Promise<void>>();

/** Audit must never break the request it describes: log-and-continue. */
export function auditFireAndForget(entry: AuditEntry): void {
  const write = logAudit(entry).catch((err) => {
    console.error(`[audit] failed to record ${entry.action}:`, err);
  });
  inFlight.add(write);
  void write.finally(() => inFlight.delete(write));
}

/**
 * Tests: resolves once every audit row auditFireAndForget started has
 * settled, those started while it waits too, so a test can end its pool
 * after its detached writes land rather than after a guessed sleep. Nothing
 * in the product awaits it: a row stays fire and forget.
 */
export async function auditsSettled(): Promise<void> {
  while (inFlight.size > 0) await Promise.allSettled([...inFlight]);
}

/** Client ip + user-agent from the ambient request headers (Server Component /
 *  route-handler context). The ip is the hop our proxy appended to
 *  X-Forwarded-For (`clientIp`, as the rate limiter keys it), never the
 *  leftmost entry: the caller writes that one, so an audit row naming it
 *  could be forged. */
export async function requestMeta(): Promise<{ ip: string | null; userAgent: string | null }> {
  return metaOf(await headers());
}

/** Same, from an explicit `Request` (auth routes that already hold one). */
export function requestMetaFrom(req: Request): { ip: string | null; userAgent: string | null } {
  return metaOf(req.headers);
}

function metaOf(h: { get(name: string): string | null }): {
  ip: string | null;
  userAgent: string | null;
} {
  const ip = clientIpFromHeaders(h);
  return { ip: ip === 'unknown' ? null : ip, userAgent: h.get('user-agent') || null };
}
