import { NextResponse } from '@/server/http-compat';
import { ownerCaller } from '@/lib/auth';
import { routePolicy } from '@/lib/auth/route-declaration';
import { sharedBoxes } from '@mantle/tools/shared-read';

/**
 * GET /api/shared: the linked boxes the workspaces of the caller hold
 * (docs/federation.md, "Shared workspaces"), for the Shared menu. Asked of
 * this box only; what a box shares is its own `workspaces_list`
 * (GET /api/shared/:peer/workspaces_list).
 */
export const policy = routePolicy({
  GET: { class: 'content', open: 'owner' },
});

export async function GET() {
  const user = ownerCaller();
  const boxes = await sharedBoxes(user.id);
  // Of an accepted Recall map the screen asks only which one it is.
  return NextResponse.json({
    boxes: boxes.map((b) => ({ ...b, maps: b.maps.map(({ id }) => ({ id })) })),
  });
}
