import { ownerCaller } from '@/lib/auth';
import { runBulletinTool } from '@/lib/ee/bulletin-route';
import { routePolicy } from '@/lib/auth/route-declaration';

export const policy = routePolicy({
  GET: { class: 'content', open: 'owner' },
});

/**
 * GET /api/bulletin: the Bulletin board's cards, for every login
 * (docs/bulletin.md). `state` is `unset` with no feed link, `down` when the
 * source box did not answer. The MCP tool is `bulletin_read`.
 */
export async function GET() {
  const user = ownerCaller();
  return runBulletinTool('bulletin_read', {}, user);
}
