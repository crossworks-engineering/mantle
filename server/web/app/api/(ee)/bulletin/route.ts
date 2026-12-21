import { ownerCaller } from '@/lib/auth';
import { editionOff } from '@/lib/edition-off';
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
  const off = editionOff('bulletin');
  if (off) return off;
  const { runBulletinTool } = await import('@/lib/ee/bulletin-route');
  return runBulletinTool('bulletin_read', {}, user);
}
