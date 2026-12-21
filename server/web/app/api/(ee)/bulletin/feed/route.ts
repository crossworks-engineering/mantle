import { z } from 'zod';
import { ownerCaller } from '@/lib/auth';
import { readBody } from '@/lib/read-body';
import { editionOff } from '@/lib/edition-off';
import { routePolicy } from '@/lib/auth/route-declaration';

export const policy = routePolicy({
  GET: { class: 'area', area: 'settings' },
  PUT: {
    class: 'area',
    area: 'settings',
    item: { none: 'manages the settings area: the Admin step checks it' },
  },
});

/**
 * GET/PUT /api/bulletin/feed: the Bulletin board's feed link, the public
 * share link of the bulletin feed table on the source box (docs/bulletin.md).
 * `feed: ""` clears it. The MCP tool is `bulletin_feed`.
 */
export async function GET() {
  const user = ownerCaller();
  const off = editionOff('bulletin');
  if (off) return off;
  const { runBulletinTool } = await import('@/lib/ee/bulletin-route');
  return runBulletinTool('bulletin_feed', {}, user);
}

const PutBody = z.object({ feed: z.string().max(2000) });

/** Set the link; one that is not a public share link answers 400. */
export async function PUT(req: Request) {
  const user = ownerCaller();
  const off = editionOff('bulletin');
  if (off) return off;
  const { feed } = await readBody(req, PutBody);
  const { runBulletinTool } = await import('@/lib/ee/bulletin-route');
  return runBulletinTool('bulletin_feed', { feed }, user);
}
