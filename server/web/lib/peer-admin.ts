/**
 * The peer admin bridge's provider (packages/tools peer-admin-bridge.ts):
 * `peer_link` and `peer_update` change a linked memory core by the peers
 * route's own function (lib/peer-change.ts). The web process installs it at
 * boot (server/main.ts).
 */
import { authUsers, db, eq, isUniqueViolation } from '@mantle/db';
import { createPeer, deletePeer, getPeer, makeOutboundToken, setPeerAccess } from '@mantle/content';
import { registerPeerAdminProvider, type PeerAdminProvider } from '@mantle/tools';
import { changePeer, type PeerChanger } from '@/lib/peer-change';

const CODE_TAKEN = 'Another link already uses this code. Make a new one on the other box.';
const GONE = 'The link is gone: see `peer_list`.';

/** The acting login of a tool call. Never as the owner, whoever it is: what
 *  the owner alone may do to a link, a person does on the screen. */
async function changer(ownerId: string, loginId: string): Promise<PeerChanger | null> {
  const [row] = await db
    .select({ id: authUsers.id, email: authUsers.email })
    .from(authUsers)
    .where(eq(authUsers.id, loginId))
    .limit(1);
  return row ? { id: ownerId, actor: { ...row, isOwner: false } } : null;
}

const NO_ACTOR = { ok: false, error: 'The acting login was not found.' } as const;

export const peerAdminProvider: PeerAdminProvider = {
  async link(ownerId, { displayName, baseUrl, change }, actingLoginId) {
    const by = await changer(ownerId, actingLoginId);
    if (!by) return NO_ACTOR;
    // The token createPeer mints is dropped unread: nobody holds it, so
    // nothing opens this box until a link code replaces it.
    const { peer } = await createPeer(ownerId, { displayName, baseUrl, createdBy: by.actor.id });
    const undo = () => deletePeer(ownerId, peer.id);
    try {
      let code: string | null = null;
      if (change.inboundTokenHash === undefined) {
        code = await makeOutboundToken(ownerId, peer.id);
      } else {
        // The code first: a code in use stops here, before a box login is
        // made. Bound to nobody, the peer still reads nothing.
        const { inboundTokenHash, ...rest } = change;
        await setPeerAccess(ownerId, peer.id, { inboundTokenHash });
        const res = await changePeer(by, peer.id, rest, null);
        if (!res.ok) {
          await undo();
          return { ok: false, error: res.error ?? GONE };
        }
      }
      return { ok: true, peer: (await getPeer(ownerId, peer.id)) ?? peer, code };
    } catch (err) {
      await undo();
      if (isUniqueViolation(err)) return { ok: false, error: CODE_TAKEN };
      throw err;
    }
  },
  async update(ownerId, peerId, change, actingLoginId) {
    const by = await changer(ownerId, actingLoginId);
    if (!by) return NO_ACTOR;
    // Bound to a login over MCP, a link starts closed, also where the screen
    // gives back what it held before that login ended (setPeerAccess).
    // A new login or token also loses Reveal secrets: only a person gives
    // that (person-only-acts.ts `peer_reveal_secrets`).
    const closed = {
      ...(change.actsAs ? { writeEnabled: false, allowedRiskyTools: [] } : {}),
      ...(change.actsAs || change.inboundTokenHash ? { revealSecrets: false } : {}),
    };
    try {
      const res = await changePeer(by, peerId, { ...closed, ...change }, null);
      if (!res.ok) return { ok: false, error: res.error ?? GONE };
    } catch (err) {
      if (isUniqueViolation(err)) return { ok: false, error: CODE_TAKEN };
      throw err;
    }
    const peer = await getPeer(ownerId, peerId);
    return peer ? { ok: true, peer } : { ok: false, error: GONE };
  },
};

export function installPeerAdminProvider(): void {
  registerPeerAdminProvider(peerAdminProvider);
}
