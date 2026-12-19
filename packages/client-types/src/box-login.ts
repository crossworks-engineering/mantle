/**
 * A box login: the login a linked memory core (a peer) acts as on this box
 * (docs/federation.md, "Shared workspaces: a box is a user"). It is an
 * ordinary member login. To share a workspace with that box, a Moderator
 * adds the box login to the workspace as a user. Nothing else is special:
 * it reads what its workspaces hold, as every login does.
 *
 * What marks it is its address: one under BOX_LOGIN_DOMAIN, which no mail
 * reaches (`.invalid` is reserved, RFC 2606). Nobody knows its password
 * (a random one is hashed at create), so nobody signs in as it by hand.
 * The screens show it as a box, not as a person. Zero dependency and browser
 * safe, as every subpath of this package is.
 */

/** The address domain of every box login. */
export const BOX_LOGIN_DOMAIN = 'box.invalid';

/** Whether a login's address marks it as a box login. */
export function isBoxLogin(email: string | null | undefined): boolean {
  return typeof email === 'string' && email.toLowerCase().endsWith(`@${BOX_LOGIN_DOMAIN}`);
}

/** The address of a new box login, from its login id. */
export function boxLoginEmail(loginId: string): string {
  return `box-${loginId.toLowerCase()}@${BOX_LOGIN_DOMAIN}`;
}

/** Why a box login is refused a Moderator tick or the Admin workspace: the
 *  linked box is outside the team, so it never moderates. */
export const BOX_NOT_MODERATOR = 'A linked box is never a Moderator or an Admin user.';
