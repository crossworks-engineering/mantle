/**
 * The Bulletin board's routes run its MCP tools (@mantle/tools
 * bulletin/tools.ts) through dispatch and the one gate, as the signed-in
 * login's own web call (as the dev-tools console route does). So the screen
 * and an agent read and set the same thing by one implementation, and the
 * tool's declared scope holds on both. The route's policy has answered the
 * caller first (docs/bulletin.md). It sets no cache header: /api answers
 * no-store by default.
 *
 * The `bulletin` switch closes the routes with the tools: off, every route
 * answers 404, as on a box with no Bulletin board.
 */
import { editionFeature } from '@mantle/config';
import { NextResponse } from '@/server/http-compat';
import { dispatchTool, getBuiltin, ownerWebCaller } from '@mantle/tools';
import type { Tool } from '@mantle/db';

/** Run the builtin `slug` for the signed-in login (the route's ownerCaller:
 *  `id` the brain, `actor.id` the login); a refusal answers `failStatus`
 *  with the tool's own words. */
export async function runBulletinTool(
  slug: 'bulletin_read' | 'bulletin_feed',
  input: Record<string, unknown>,
  user: { id: string; actor: { id: string } },
  failStatus = 400,
): Promise<Response> {
  if (!editionFeature('bulletin'))
    return NextResponse.json({ error: 'not found' }, { status: 404 });
  const def = getBuiltin(slug);
  if (!def) return NextResponse.json({ error: 'internal error' }, { status: 500 });
  const row = { slug: def.slug, handler: { kind: 'builtin', ref: def.slug } } as unknown as Tool;
  const result = await dispatchTool(row, input, {
    ownerId: user.id,
    surface: { kind: 'web', loginId: user.actor.id },
    caller: ownerWebCaller(),
  });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: failStatus });
  return NextResponse.json(result.output);
}
