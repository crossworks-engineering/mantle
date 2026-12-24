/**
 * The box login of a linked memory core (docs/federation.md, "Shared
 * workspaces: a box is a user"). A peer set to act as `'new-box'` gets a new
 * member login of its own, made here and then bound to the peer, as any
 * other Acts as login is. To share a workspace with that box, a Moderator
 * adds the box login to the workspace as a user; the box then reads what
 * that workspace holds, through its peer token, and writes there only when
 * the peer's Write switch is on and the item's grant allows it.
 *
 * The login is an ordinary member login (no new rule anywhere): its address
 * is under the reserved box domain (@mantle/client-types/box-login), which
 * marks it in the screens, and its password is random and never shown, so
 * nobody signs in as it by hand. It joins no workspace when made.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { boxLoginEmail } from '@mantle/client-types/box-login';
import { hashLoginPassword } from '@/lib/auth';
import { insertLoginWithWorkspaces } from '@/lib/login-create';
import { auditFireAndForget, requestMetaFrom } from '@/lib/audit';

/** Make the box login of a peer named `peerName`; its id. `req` is the
 *  peers route's; null over MCP (peer_link, peer_update). */
export async function makeBoxLogin(
  peerName: string,
  by: { id: string; email: string },
  req: Request | null,
): Promise<{ loginId: string }> {
  const id = randomUUID();
  const email = boxLoginEmail(id);
  // A password nobody knows: 32 random bytes, hashed and dropped.
  const passwordHash = await hashLoginPassword(randomBytes(32).toString('base64url'));
  await insertLoginWithWorkspaces({
    id,
    email,
    passwordHash,
    displayName: peerName.trim().slice(0, 120) || 'Linked box',
    isOwner: false,
    role: 'member',
    contactId: null,
  });
  auditFireAndForget({
    actorId: by.id,
    actorEmail: by.email,
    action: 'user.create',
    method: req?.method ?? 'POST',
    path: req ? new URL(req.url).pathname : '/api/peers',
    detail: {
      targetId: id,
      targetEmail: email,
      role: 'member',
      box: true,
      ...(req ? {} : { via: 'mcp' }),
    },
    ...(req ? requestMetaFrom(req) : {}),
  });
  return { loginId: id };
}
