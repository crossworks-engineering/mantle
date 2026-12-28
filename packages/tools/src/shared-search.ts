/**
 * One search for this memory core and the linked boxes (docs/federation.md,
 * "Shared workspaces"): what `search_nodes` and `search_chunks` ask of the
 * boxes the caller's workspaces hold, beside their own search. Each box
 * searches its own index, live, by the one shared reader and its one check
 * (shared-read.ts). Nothing is kept here but the names of the shared
 * workspaces, in memory, for a few minutes.
 *
 * Three callers search this memory core only: a call that came over a link
 * (it never reads through this box into a third one), an API key (it names
 * the tools that reach a linked box), and an app (what it reads can end up in
 * its database, which others read).
 *
 * Ranks of two boxes do not compare (each has its own embedder), so the
 * lists are taken by turns, or a judge scores them together.
 */
import { sql } from 'drizzle-orm';
import { db, nodeAliasReadBy } from '@mantle/db';
import { currentWorkspaceScope } from '@mantle/db/viewer';
import { appUrl } from '@mantle/content';
import { kindSpecOf } from '@mantle/client-types/kinds';
import { TtlCache, UUID_RE, fenceRetrieved } from '@mantle/std';
import { log } from '@mantle/tracing';
import type { ToolHandlerContext } from './types';
import { type SharedBox, isSharedReadTool, sharedBoxes, sharedRead } from './shared-read';
import { keyOrPeerVia } from './surface';

const logger = log('shared-search');

/** How long a search waits for a linked box. */
export const SHARED_WAIT_MS = 3_000;
/** The most hits one box is asked for. */
export const HITS_PER_BOX = 10;

/** Where a hit of a linked box is from; `shared_read` takes `box_id`. */
export type SharedFrom = {
  box: string;
  box_id: string;
  workspace?: string;
  workspace_id?: string;
};
/** One hit of a linked box, as that box answered it. */
export type SharedHit = { from: SharedFrom; url: string; id: string; row: Record<string, unknown> };
/** What the linked boxes answered: their hits, by turns, and a row for each
 *  box that did not. */
export type SharedAnswer = { hits: SharedHit[]; silent: { shared: SharedFrom; error: string }[] };

const asText = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** The lists' items by turns: the first of each, then the second of each. */
export function byTurns<T>(lists: readonly (readonly T[])[]): T[] {
  const out: T[] = [];
  for (let i = 0; lists.some((l) => i < l.length); i++) {
    for (const l of lists) if (i < l.length) out.push(l[i]!);
  }
  return out;
}

/** `list` in its order, with at most `limit` of this memory core's own hits
 *  and half as many shared ones: a shared hit never takes an own one's
 *  place. */
export function withinLimits<T>(
  list: readonly T[],
  isShared: (hit: T) => boolean,
  limit: number,
): T[] {
  let own = limit;
  let shared = Math.ceil(limit / 2);
  return list.filter((h) => (isShared(h) ? shared-- > 0 : own-- > 0));
}

/** The same passages, the first two of each document first, then the rest:
 *  one long document does not hide the others, and none of its text goes. */
export function twoEachFirst<T>(list: readonly T[], docOf: (hit: T) => string): T[] {
  const count = new Map<string, number>();
  const first: T[] = [];
  const rest: T[] = [];
  for (const h of list) {
    const n = (count.get(docOf(h)) ?? 0) + 1;
    count.set(docOf(h), n);
    (n <= 2 ? first : rest).push(h);
  }
  return [...first, ...rest];
}

/** The hit on the Shared screen of a client: a kind the reader opens has the
 *  tab of its tree name; any other kind opens the workspace. */
function sharedUrl(from: SharedFrom, type: string | undefined, id: string): string {
  const place = from.workspace_id ? `${from.box_id}.${from.workspace_id}` : from.box_id;
  const tab = type && isSharedReadTool(`${type}_get`) ? kindSpecOf(type)?.tree?.kind : undefined;
  return appUrl(`/shared/${place}${tab ? `?tab=${tab}&item=${id}` : ''}`);
}

/** A row of a box's answer as a hit, or null when it is not one. */
function hitOf(box: SharedBox, raw: unknown): SharedHit | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  const id = asText(row.id) ?? asText(row.nodeId);
  if (!id || !UUID_RE.test(id)) return null;
  const ws = (row.workspace ?? {}) as { id?: unknown; name?: unknown };
  const wsId = asText(ws.id);
  const from: SharedFrom = {
    box: box.name,
    box_id: box.id,
    ...(wsId && UUID_RE.test(wsId) ? { workspace: asText(ws.name), workspace_id: wsId } : {}),
  };
  return { from, id, row, url: sharedUrl(from, asText(row.type) ?? asText(row.nodeType), id) };
}

/** The linked boxes this call may ask: none for a call over a link or with
 *  an API key, and none for an app. */
export async function agentBoxes(ctx: ToolHandlerContext): Promise<SharedBox[]> {
  if (keyOrPeerVia(ctx) !== null || ctx.caller?.entry === 'app') return [];
  return sharedBoxes(ctx.ownerId, { on: true });
}

/**
 * Ask every linked box of the caller one search, side by side, for at most
 * SHARED_WAIT_MS. Never throws: a box that does not answer is a row of
 * `silent`. A search of a folder of this memory core (`branch` below a
 * top-level one) or with no text is this one's own.
 */
export async function searchShared(
  ctx: ToolHandlerContext,
  tool: 'search' | 'search_chunks',
  args: { q?: string; branch?: string; limit: number } & Record<string, unknown>,
): Promise<SharedAnswer> {
  if (!args.q?.trim() || args.branch?.includes('.')) return { hits: [], silent: [] };
  const boxes = await agentBoxes(ctx).catch((err: unknown) => {
    logger.error('could not read the linked boxes', err);
    return [];
  });
  const asked = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
  const answers = await Promise.all(
    boxes.map(async (box) => {
      const res = await sharedRead(
        ctx.ownerId,
        box.id,
        tool,
        { ...asked, limit: Math.min(args.limit, HITS_PER_BOX) },
        { waitMs: SHARED_WAIT_MS },
      ).catch(() => null);
      // Asked for few, and never more taken: a judge is paid for each.
      const rows = res?.ok && Array.isArray(res.output) ? res.output.slice(0, HITS_PER_BOX) : null;
      return { box, hits: rows && rows.flatMap((r) => hitOf(box, r) ?? []) };
    }),
  );
  return {
    hits: byTurns(answers.map((a) => a.hits ?? [])),
    silent: answers
      .filter((a) => a.hits === null)
      .map(({ box }) => ({
        shared: { box: box.name, box_id: box.id },
        error:
          'This linked box could not be searched, so its shared workspaces are missing here. Say so when they may hold the answer.',
      })),
  };
}

/** On the box that shares: which workspace of the caller reads each item (the
 *  first by name), for a linked box to name it. */
export async function workspacesOfHits(
  ids: readonly string[],
): Promise<Map<string, { id: string; name: string }>> {
  const scope = currentWorkspaceScope();
  if (!scope?.ws.length || ids.length === 0) return new Map();
  const rows = (await db.execute(sql`
    select n.id::text as node, w.id::text as id, w.name
      from workspaces w join nodes n on ${nodeAliasReadBy(sql`w.id`, 'n')}
     where w.id = any(${`{${scope.ws.join(',')}}`}::uuid[])
       and n.id = any(${`{${ids.join(',')}}`}::uuid[])
     order by w.name desc`)) as unknown as { node: string; id: string; name: string }[];
  return new Map(rows.map((r) => [r.node, { id: r.id, name: r.name }]));
}

/** How long a turn waits for them. */
const NAMES_WAIT_MS = 1_500;
type SharedName = { name: string; about: string };
/** The names of a box's shared workspaces, kept in memory. */
const names = new TtlCache<string, SharedName[]>({ ttlMs: 5 * 60_000, maxEntries: 100 });

/** The most the names of all the shared workspaces take in a prompt. */
const NAMES_MAX_CHARS = 600;

/** What one box shares: each workspace's name and description, one line of
 *  text each. Empty when it did not say. Every user of this memory core reads
 *  the same: the box answers its one login. */
async function sharedNames(ownerId: string, box: SharedBox): Promise<SharedName[]> {
  const kept = names.get(box.id);
  if (kept) return kept;
  const res = await sharedRead(ownerId, box.id, 'workspaces_list', {}, { waitMs: NAMES_WAIT_MS });
  const rows = res.ok ? (res.output as { workspaces?: unknown } | null)?.workspaces : null;
  const line = (v: unknown) => (asText(v) ?? '').replace(/\s+/g, ' ').trim();
  const list = (Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [])
    .map((w) => ({
      name: line(w?.name).slice(0, 80),
      about: line(w?.description).slice(0, 120),
    }))
    .filter((w) => w.name);
  names.set(box.id, list);
  return list;
}

/** The boxes and what they share, a line each box, inside NAMES_MAX_CHARS:
 *  the descriptions go first. */
function nameLines(boxes: { box: string; list: SharedName[] }[]): string {
  const lines = (about: boolean) =>
    boxes
      .map(({ box, list }) => {
        const said = list.map((w) => (about && w.about ? `${w.name} (${w.about})` : w.name));
        return `- ${box}${said.length ? `: ${said.join('; ')}` : ''}`;
      })
      .join('\n');
  const full = lines(true);
  return (full.length <= NAMES_MAX_CHARS ? full : lines(false)).slice(0, NAMES_MAX_CHARS);
}

/**
 * What a model is told of the shared workspaces: that its search reaches
 * them, when to search, how to read on and to name the source; then their
 * names, fenced, as another box wrote them. Empty when no workspace of the
 * caller holds a linked box, and when it could not be read.
 */
export async function sharedWorkspacesBlock(
  ctx: ToolHandlerContext,
  search = 'search_nodes',
): Promise<string> {
  try {
    const boxes = await agentBoxes(ctx);
    if (boxes.length === 0) return '';
    const shared = await Promise.all(
      boxes.map(async (b) => ({ box: b.name, list: await sharedNames(ctx.ownerId, b) })),
    );
    return (
      `Linked boxes share the workspaces below with this user. \`${search}\` and \`search_chunks\` search them too. ` +
      'Before you write an answer, a page or a presentation on a subject they may cover, search it and use what you find. ' +
      'Read more of a hit with `shared` by `shared_read`, name its workspace and link its `url`.\n' +
      fenceRetrieved(nameLines(shared))
    );
  } catch (err) {
    logger.error('could not name the shared workspaces', err);
    return '';
  }
}
