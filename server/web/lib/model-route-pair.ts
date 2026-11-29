/**
 * A model route's vault key and host, for a route's signed-in caller. The
 * rule and the route fields live in @mantle/tools (model-routes.ts), so a
 * route and a tool ask the same code; this module answers the caller's own
 * part from its session: may this login pair a key with a host, and which
 * login the row records (configured_by, null for the anchor).
 */
import {
  modelRoutesRepaired,
  type RouteFields,
  type RouteWriter,
} from '@mantle/tools/model-routes';
import type { SessionUser } from '@/lib/auth/session';
import { toolMakerFor, vaultPairRefusalFor } from '@/lib/tools';

export {
  AGENT_ROUTES,
  EMBEDDING_ROUTES,
  ROUTE_KEY_REFS,
  modelRoutePairing,
  modelRoutesRepaired,
  modelRoutesTouched,
  type RouteFields,
} from '@mantle/tools/model-routes';

type Row = Record<string, unknown>;

/** The signed-in login as a route's writer (the saves in @mantle/tools
 *  ask it only when a save pairs a key with a host). */
export function routeWriterFor(user: SessionUser): RouteWriter {
  return { maker: toolMakerFor(user), vaultPairRefusal: () => vaultPairRefusalFor(user) };
}

/** Why the signed-in login may not write `patch` over `before`, or null. */
export async function modelRoutesRefusal(
  user: SessionUser,
  before: Row | null,
  patch: Row,
  routes: readonly RouteFields[],
): Promise<string | null> {
  if (!modelRoutesRepaired(before, patch, routes)) return null;
  return vaultPairRefusalFor(user);
}

/** The configured_by stamp a permitted write of `patch` over `before`
 *  carries: the signed-in login (null for the anchor) when it pairs a key
 *  with a host, else nothing (the stored configurer stays). */
export function modelRoutesStamp(
  user: { id: string; actor: { id: string } },
  before: Row | null,
  patch: Row,
  routes: readonly RouteFields[],
): { configuredBy?: string | null } {
  return modelRoutesRepaired(before, patch, routes) ? { configuredBy: toolMakerFor(user) } : {};
}
