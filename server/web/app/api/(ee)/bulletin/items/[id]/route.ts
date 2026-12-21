import { ownerCaller } from '@/lib/auth';
import { runBulletinTool } from '@/lib/ee/bulletin-route';
import { routePolicy } from '@/lib/auth/route-declaration';

export const policy = routePolicy({
  GET: { class: 'content', open: 'owner' },
});

/**
 * GET /api/bulletin/items/<id>: one card of the Bulletin board. A page comes
 * with its cleaned HTML and outline (`kind: 'page'`), for the app's page
 * reader; a present or a link comes as its card, to open in a new tab. A card
 * the board does not hold answers 404. The MCP tool is `bulletin_read`.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const { id } = await ctx.params;
  return runBulletinTool('bulletin_read', { id, page: true }, user, 404);
}
