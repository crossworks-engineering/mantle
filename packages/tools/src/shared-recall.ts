/**
 * Recall maps another box shares (docs/recall.md, "Maps another box shares").
 * A map is guidance for agents, so an agent reads one of another box only
 * after an Admin user here accepted it (owner's rule, 2026-12-17). The accept
 * is a person's act (person-only-acts.ts `shared_map_accept`) and is kept on
 * the link: the map's id and the catalog line that user read. No card is
 * kept: each is read live, by the one shared reader (shared-read.ts), and
 * comes fenced as another box's text.
 *
 * One check for an agent: the map is on the accepted list of a linked box its
 * scope holds. `shared_read` takes no Recall read at all.
 */
import { setPeerAccess } from '@mantle/content';
import { withViewer, type PeerAcceptedMap } from '@mantle/db';
import type { ToolHandlerContext, ToolHandlerResult } from './types';
import { SHARED_SCREEN_CAP, sharedRead } from './shared-read';
import { agentBoxes } from './shared-search';

/** A shared map as recall_open and recall_go take it. No slug holds a colon. */
const PREFIX = 'shared:';

export function isSharedMapRef(ref: string): boolean {
  return ref.startsWith(PREFIX);
}

/** The accepted maps of the linked boxes this call may read. */
async function acceptedMaps(ctx: ToolHandlerContext) {
  return (await agentBoxes(ctx)).flatMap((box) => box.maps.map((map) => ({ box, map })));
}

/** They, as rows of recall_index: the line an Admin user read and accepted,
 *  so no box is asked. */
export async function sharedMapRows(ctx: ToolHandlerContext) {
  return (await acceptedMaps(ctx)).map(({ box, map }) => ({
    map: PREFIX + map.id,
    title: map.title,
    enter_when: map.enterWhen,
    shared: { box: box.name, box_id: box.id, workspace_id: map.ws },
  }));
}

/** A card as its box serves it (nodePayload, builtins-recall.ts), or null for
 *  an answer that is none. */
function cardOf(output: unknown) {
  if (!output || typeof output !== 'object') return null;
  const { map, node, kind, title, body_md, use_when, options, updated_at } = output as Record<
    string,
    unknown
  >;
  const card = { node, kind, title, body_md, use_when, updated_at };
  return {
    // The slug of the map the card is in.
    slug: map,
    card,
    options: (Array.isArray(options) ? (options as Record<string, unknown>[]) : [])
      // One to another map, which nobody here accepted, is left out.
      .filter((o) => o && !o.map)
      .map((o) => ({ label: o.label, use_when: o.use_when, target: o.target })),
  };
}

/** The entry card of an accepted map, or its card `target`. */
export async function sharedMapCard(
  ctx: ToolHandlerContext,
  ref: string,
  target?: string,
): Promise<ToolHandlerResult> {
  const id = ref.slice(PREFIX.length).toLowerCase();
  const found = (await acceptedMaps(ctx)).find((a) => a.map.id === id);
  if (!found) return { ok: false, error: `No Recall map '${ref}': recall_index lists them.` };
  const { box, map } = found;
  const read = (tool: string, args: Record<string, unknown>) =>
    sharedRead(ctx.ownerId, box.id, tool, args, { ws: map.ws });
  const res = await (target
    ? read('recall_go', { map: id, target })
    : read('recall_open', { map: id }));
  // Never the box's own words: an error is not fenced as an answer is.
  const silent = { ok: false, error: `${box.name} did not give this card.` } as const;
  if (!res.ok) return silent;
  const got = cardOf(res.output);
  if (target && got && got.slug !== map.slug) {
    // The map has a new slug, or the target named another map and landed on
    // that one's entry card: only the first is a card of this map.
    const entry = await read('recall_open', { map: id });
    if (!entry.ok) return silent;
    if (cardOf(entry.output)?.slug !== got.slug) {
      return { ok: false, error: `No node '${target}' in map '${ref}'.` };
    }
  }
  if (!got) return silent;
  return {
    ...res,
    output: { map: ref, ...got.card, options: got.options, shared: { box: box.name } },
  };
}

const line = (v: unknown, max: number) =>
  typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '';

/** The catalog line of the map `map.id` of the shared workspace `map.ws`, as
 *  its box serves it now to the login in scope. */
async function catalogLine(
  ownerId: string,
  peerId: string,
  map: { id: string; ws: string },
): Promise<{ slug: string; title: string; enterWhen: string } | { error: string }> {
  const res = await sharedRead(
    ownerId,
    peerId,
    'recall_open',
    { map: map.id, cards: true },
    { ws: map.ws, cap: SHARED_SCREEN_CAP },
  );
  if (!res.ok) return { error: res.error };
  const { map: slug, about } = (res.output ?? {}) as {
    map?: unknown;
    about?: Record<string, unknown>;
  };
  const title = line(about?.title, 200);
  if (about?.id !== map.id || typeof slug !== 'string' || !title) {
    return { error: 'The linked box did not show this map.' };
  }
  return { slug: slug.slice(0, 200), title, enterWhen: line(about.enter_when, 500) };
}

/**
 * Accept the map `map.id` of the shared workspace `map.ws` for the agents
 * here, as the Admin user `by`, or take that back (`accept` false). The
 * caller, a route of the connectors area, checked the Admin user; the map is
 * read in that user's own scope, which must hold the box.
 */
export async function acceptSharedMap(
  ownerId: string,
  peerId: string,
  map: { id: string; ws: string; accept: boolean },
  by: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const { accept, ...at } = { ...map, id: map.id.toLowerCase() };
  let row: PeerAcceptedMap | null = null;
  if (accept) {
    const said = await withViewer({ login: by }, () => catalogLine(ownerId, peerId, at));
    if ('error' in said) return { ok: false, error: said.error };
    row = { ...at, ...said, by, at: new Date().toISOString() };
  }
  const saved = await setPeerAccess(ownerId, peerId, { recallMap: { id: at.id, row } });
  return saved ? { ok: true } : { ok: false, error: 'No such linked box.' };
}
