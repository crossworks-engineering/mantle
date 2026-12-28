/**
 * Recall: the four serving tools over the memory-map system (docs/recall.md).
 *
 * The rows below are the SOURCE, not a compiled artifact, and a map is an
 * item in the Recall tree. Filters hide what an owner has not published.
 *
 *   recall_index()             → the catalog: which maps exist, enter when
 *   recall_open(map)           → a map's index node: content + options
 *   recall_go(map, target)     → any node by slug: content + its options
 *   recall_match(need)         → top prompts by meaning; open the winner
 *
 * Every read is one indexed row off the serving tables (recall_maps /
 * recall_nodes), written directly by the native path
 * (packages/content/src/recall-native.ts). A map row without its tree item
 * (a leftover page-built v1 map) is never served (the filter on `node_id`
 * below). No ProseMirror parsing, no LLM; recall_match is one
 * ANN probe over the partial prompt index plus one (cached) embed of the
 * query line. Bodies are budget-capped at write time, so responses are small
 * by construction.
 *
 * Owner surfaces only (web, Telegram, owner paths such as MCP). The grant
 * already keeps these away from team and client agents; the check here is the
 * second lock, so an owner who widens `recall-read` by mistake does not open
 * every prompt to a team agent before team sharing exists.
 *
 * `intent` on every tool is the flight-recorder line (why the caller came).
 * Accepted for schema stability and deliberately dropped: never stored,
 * never echoed.
 *
 * A map another box shares, once an Admin user here accepted it, is listed by
 * recall_index and read by the same two tools (shared-recall.ts).
 *
 * Options are affordances ("use when …"), never commands: the tools present
 * the map's signposts, the caller decides. All four are read-only.
 */

import { and, arrayContains, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { db, nodes, recallMaps, recallNodes } from '@mantle/db';
import { embedPendingRecallPrompts, recallFolderCrumbs } from '@mantle/content';
import { embed } from '@mantle/embeddings';
import type { BuiltinToolDef, ToolHandlerContext, ToolHandlerResult } from './types';
import { str } from './coerce';
import { publicProviderErrorMessage } from '@mantle/std';
import { OWNER_ONLY_ERROR, isOwnerSurface } from './surface';
import { isSharedMapRef, sharedMapCard, sharedMapRows } from './shared-recall';

const MATCH_LIMIT = 3;

/**
 * The floor `recall_match`'s own description has always promised ("no hits
 * above the floor means no prompt covers this"). It had none: the query was
 * an ordered ANN probe with a limit and no threshold, so three unrelated
 * prompts came back looking like answers and the caller was told to judge a
 * gate that did not exist.
 *
 * Cosine similarity on the one embedder config. 0.35 is deliberately low: a
 * prompt the owner wrote for a task is usually well above it, and the cost of
 * a false negative (an agent works without a prompt that existed) is higher
 * than a weak hit the caller can still reject by reading `use_when`.
 */
const MATCH_FLOOR = 0.35;

/** Shared arg (see the header): accepted, never stored. */
const INTENT_PROP = {
  intent: {
    type: 'string',
    description:
      "One line on why you came ('starting the fleet-app work'). Recorded for the owner's recall log; optional but appreciated.",
  },
} as const;

type MapRow = typeof recallMaps.$inferSelect;

/** The refusal for anyone who is not the owner (see the header). */
function notOwner(ctx: Pick<ToolHandlerContext, 'surface'>): ToolHandlerResult | null {
  return isOwnerSurface(ctx.surface) ? null : { ok: false, error: OWNER_ONLY_ERROR };
}

/**
 * Resolve a map reference the way an agent might hold one: its slug, a slug it
 * answered to before a rename (`former_slugs`), or its id.
 *
 * Unpublished maps never resolve here. A map an agent created waits for the
 * owner to publish it, and until then it must be invisible to every serving
 * tool rather than merely absent from the catalog.
 *
 * Nor does a map row with no tree item: that is a leftover page-built (v1)
 * map, which migration 0209 deletes and nothing writes any more.
 */
async function mapBySlugOrId(ownerId: string, ref: string): Promise<MapRow | null> {
  const mine = and(
    eq(recallMaps.ownerId, ownerId),
    eq(recallMaps.published, true),
    isNotNull(recallMaps.nodeId),
  );
  const [bySlug] = await db
    .select()
    .from(recallMaps)
    .where(and(mine, eq(recallMaps.slug, ref)))
    .limit(1);
  if (bySlug) return bySlug;
  // A remembered slug still lands: renames are cheap for the owner and
  // expensive for every agent and skill that hard-coded the old one.
  const [byFormer] = await db
    .select()
    .from(recallMaps)
    .where(and(mine, arrayContains(recallMaps.formerSlugs, [ref])))
    .limit(1);
  if (byFormer) return byFormer;
  if (!/^[0-9a-f-]{36}$/i.test(ref)) return null;
  const [byId] = await db
    .select()
    .from(recallMaps)
    .where(and(mine, eq(recallMaps.id, ref)))
    .limit(1);
  return byId ?? null;
}

type WithOptions = Pick<typeof recallNodes.$inferSelect, 'options'>;

/** The options of `rows` as the caller may follow them: one to another map
 *  only while that map is published and in the caller's scope. */
async function liveOptions(ownerId: string, rows: readonly WithOptions[]) {
  const crossMaps = [
    ...new Set(
      rows.flatMap((r) => (r.options ?? []).flatMap((o) => (o.targetMap ? [o.targetMap] : []))),
    ),
  ];
  const live = new Set(
    crossMaps.length === 0
      ? []
      : (
          await db
            .select({ slug: recallMaps.slug })
            .from(recallMaps)
            .where(
              and(
                eq(recallMaps.ownerId, ownerId),
                eq(recallMaps.published, true),
                isNotNull(recallMaps.nodeId),
                inArray(recallMaps.slug, crossMaps),
              ),
            )
        ).map((r) => r.slug),
  );
  return (row: WithOptions) =>
    (row.options ?? [])
      .filter((o) => !o.targetMap || live.has(o.targetMap))
      .map((o) => ({
        label: o.label,
        use_when: o.useWhen,
        target: o.targetSlug,
        // Cross-map option: the target is another map's entry card. Additive:
        // an older caller ignores the extra key and `recall_go(map, target)`
        // still lands, because `target` resolves across maps too (see below).
        ...(o.targetMap ? { map: o.targetMap } : {}),
      }));
}

/**
 * One card as agents read it.
 *
 * `use_when` rides on every card that has one, not only on prompts: an agent
 * edits by read-modify-write, and a line it was never shown is a line its
 * write would not carry. `version` is the map's, for the same reason: a write
 * tool that is sent it refuses a card that changed since this read.
 *
 * A cross-map option to a map that is no longer published (or no longer
 * exists) is left out: an agent cannot follow it, and it cannot tell a dead
 * option from a live one. The owner sees it as a warning in the editor.
 */
async function nodePayload(ownerId: string, map: MapRow, row: typeof recallNodes.$inferSelect) {
  const optionsOf = await liveOptions(ownerId, [row]);
  return {
    map: map.slug,
    node: row.slug,
    kind: row.kind,
    title: row.title,
    body_md: row.bodyMd,
    ...(row.useWhen ? { use_when: row.useWhen } : {}),
    options: optionsOf(row),
    version: map.version,
    updated_at: row.updatedAt.toISOString(),
  };
}

/** What `cards: true` adds to a map's entry: the catalog line and every card
 *  in the owner's order, no bodies. */
async function wholeMap(ownerId: string, map: MapRow) {
  const rows = await db
    .select({
      slug: recallNodes.slug,
      kind: recallNodes.kind,
      title: recallNodes.title,
      useWhen: recallNodes.useWhen,
      options: recallNodes.options,
      updatedAt: recallNodes.updatedAt,
    })
    .from(recallNodes)
    .where(eq(recallNodes.mapId, map.id))
    .orderBy(asc(recallNodes.rank), asc(recallNodes.slug));
  const optionsOf = await liveOptions(ownerId, rows);
  return {
    about: { id: map.id, title: map.title, enter_when: map.enterWhen },
    cards: rows.map((n) => ({
      node: n.slug,
      kind: n.kind,
      title: n.title,
      use_when: n.useWhen,
      options: optionsOf(n),
      updated_at: n.updatedAt.toISOString(),
    })),
  };
}

// ─── recall_index ───────────────────────────────────────────────────────────

const recall_index: BuiltinToolDef = {
  slug: 'recall_index',
  usageTier: 2,
  policy: { effect: 'read', spends: 'none', scope: 'any' },
  name: 'List the Recall maps',
  description:
    "The catalog of this memory core's Recall maps — owner-authored memory maps for agents. Each entry says WHEN to enter it ('enter_when'). Call this before working in a domain a map covers, then recall_open the relevant map and follow its options. A map with `shared` is another linked box's, accepted by an Admin user here: open it the same way. For prompts (reusable procedures/styles), recall_match finds them by meaning instead.",
  inputSchema: { type: 'object', properties: { ...INTENT_PROP } },
  handler: async (_input, ctx) => {
    const refused = notOwner(ctx);
    if (refused) return refused;
    const rows = await db
      .select({
        id: recallMaps.id,
        slug: recallMaps.slug,
        title: recallMaps.title,
        enterWhen: recallMaps.enterWhen,
        nodeCount: recallMaps.nodeCount,
        updatedAt: recallMaps.updatedAt,
        path: nodes.path,
      })
      .from(recallMaps)
      // The map's item, for its folder. An inner join, so a leftover
      // page-built (v1) row, which has no item, is never listed.
      .innerJoin(nodes, eq(nodes.id, recallMaps.nodeId))
      .where(
        and(
          eq(recallMaps.ownerId, ctx.ownerId),
          eq(recallMaps.published, true),
          sql`${recallMaps.nodeCount} > 0`,
        ),
      )
      .orderBy(asc(recallMaps.title));
    const crumbs = await recallFolderCrumbs(
      ctx.ownerId,
      rows.map((r) => ({ id: r.id, path: r.path === null ? null : String(r.path) })),
    );
    // Folder first, then title: the catalog reads as the tree looks. Unsorted
    // maps (no folder) come last — they are the ones the owner has not filed.
    const maps = [...rows].sort((a, b) => {
      const fa = crumbs.get(a.id) ?? null;
      const fb = crumbs.get(b.id) ?? null;
      if (fa !== fb) {
        if (fa === null) return 1;
        if (fb === null) return -1;
        return fa.localeCompare(fb);
      }
      return a.title.localeCompare(b.title);
    });
    const shared = await sharedMapRows(ctx);
    if (maps.length === 0 && shared.length === 0) {
      return {
        ok: true,
        output: {
          maps: [],
          note: 'No Recall maps yet. The owner starts one in the Recall screen (see docs/recall.md).',
        },
      };
    }
    return {
      ok: true,
      // Another box wrote the shared rows' lines.
      ...(shared.length > 0 ? { untrusted: true as const } : {}),
      output: {
        maps: [
          ...maps.map((m) => ({
            map: m.slug,
            title: m.title,
            enter_when: m.enterWhen,
            nodes: m.nodeCount,
            // Where the owner filed it ("Mantle", "Mantle / Fleet"); null when
            // unsorted. The catalog IS the index in v2 — there is no authored
            // "start here" map — so the grouping has to travel with it.
            folder: crumbs.get(m.id) ?? null,
            updated_at: m.updatedAt.toISOString(),
          })),
          ...shared,
        ],
        note: 'Enter a map with recall_open(map) and walk it via each node’s options with recall_go(map, target).',
      },
    };
  },
};

// ─── recall_open ────────────────────────────────────────────────────────────

const recall_open: BuiltinToolDef = {
  slug: 'recall_open',
  policy: { effect: 'read', spends: 'none', scope: 'any', outside: { via: 'peer' } },
  name: 'Open a Recall map',
  description:
    "Enter a Recall map at its index node: the map's own content plus its options — each option says where it leads and when to follow it ('use when …'). Follow an option with recall_go(map, target). Maps come from recall_index.",
  inputSchema: {
    type: 'object',
    properties: {
      map: { type: 'string', description: "The map's slug from recall_index (its id also works)." },
      cards: {
        type: 'boolean',
        description:
          "Also the whole map: its title and 'enter when' line, and every card without its body. For a screen; a walk needs only the options.",
      },
      ...INTENT_PROP,
    },
    required: ['map'],
  },
  handler: async (input, ctx) => {
    const refused = notOwner(ctx);
    if (refused) return refused;
    const ref = str(input.map).trim();
    if (!ref) return { ok: false, error: 'map is required' };
    if (isSharedMapRef(ref)) return sharedMapCard(ctx, ref);
    const map = await mapBySlugOrId(ctx.ownerId, ref);
    if (!map) return { ok: false, error: `No Recall map '${ref}' — recall_index lists them.` };
    // The entry card is the one of kind 'index'. A card's id is its own, never
    // the map's, so `kind` is the only honest key.
    const [row] = await db
      .select()
      .from(recallNodes)
      .where(and(eq(recallNodes.mapId, map.id), eq(recallNodes.kind, 'index')))
      .limit(1);
    if (!row) {
      return {
        ok: false,
        error: `Map '${map.slug}' has no entry card. The owner can add one in the Recall editor.`,
      };
    }
    const entry = await nodePayload(ctx.ownerId, map, row);
    if (input.cards !== true) return { ok: true, output: entry };
    return { ok: true, output: { ...entry, ...(await wholeMap(ctx.ownerId, map)) } };
  },
};

// ─── recall_go ──────────────────────────────────────────────────────────────

const recall_go: BuiltinToolDef = {
  slug: 'recall_go',
  policy: { effect: 'read', spends: 'none', scope: 'any', outside: { via: 'peer' } },
  name: 'Go to a Recall node',
  description:
    "Read one node of a Recall map by its slug — the 'target' of an option from recall_open/recall_go, or the winner from recall_match. Returns the node's content and its own options.",
  inputSchema: {
    type: 'object',
    properties: {
      map: { type: 'string', description: "The map's slug." },
      target: { type: 'string', description: "The node's slug (an option's 'target')." },
      ...INTENT_PROP,
    },
    required: ['map', 'target'],
  },
  handler: async (input, ctx) => {
    const refused = notOwner(ctx);
    if (refused) return refused;
    const ref = str(input.map).trim();
    const target = str(input.target).trim();
    if (!ref || !target) return { ok: false, error: 'map and target are required' };
    if (isSharedMapRef(ref)) return sharedMapCard(ctx, ref, target);
    const map = await mapBySlugOrId(ctx.ownerId, ref);
    if (!map) return { ok: false, error: `No Recall map '${ref}' — recall_index lists them.` };
    // Resolution order: a card in this map, a slug a card in this map used to
    // answer to, then a map by that slug (serving ITS entry card, with the
    // payload's `map` naming that one). A cross-map option is served as
    // { target: X, map: X }, so the natural follow is recall_go(map: X,
    // target: X): the target names the map itself, and lands on its entry.
    // recall_go(this map, X) lands the same way, for a caller that only knows
    // the old two arguments.
    let [row] = await db
      .select()
      .from(recallNodes)
      .where(and(eq(recallNodes.mapId, map.id), eq(recallNodes.slug, target)))
      .limit(1);
    if (!row) {
      [row] = await db
        .select()
        .from(recallNodes)
        .where(and(eq(recallNodes.mapId, map.id), arrayContains(recallNodes.formerSlugs, [target])))
        .limit(1);
    }
    if (!row) {
      const other = await mapBySlugOrId(ctx.ownerId, target);
      if (other) {
        const [entry] = await db
          .select()
          .from(recallNodes)
          .where(and(eq(recallNodes.mapId, other.id), eq(recallNodes.kind, 'index')))
          .limit(1);
        if (entry) return { ok: true, output: await nodePayload(ctx.ownerId, other, entry) };
      }
    }
    if (!row) {
      // A map is small by construction, so the miss can afford to be helpful.
      const siblings = await db
        .select({ slug: recallNodes.slug })
        .from(recallNodes)
        .where(eq(recallNodes.mapId, map.id))
        .orderBy(recallNodes.slug);
      const shown = siblings.slice(0, 40);
      const more = siblings.length > shown.length ? `, … (${siblings.length} total)` : '';
      return {
        ok: false,
        error: `No node '${target}' in map '${map.slug}'. Its nodes: ${shown.map((s) => s.slug).join(', ')}${more}.`,
      };
    }
    return { ok: true, output: await nodePayload(ctx.ownerId, map, row) };
  },
};

// ─── recall_match ───────────────────────────────────────────────────────────

const recall_match: BuiltinToolDef = {
  slug: 'recall_match',
  usageTier: 5,
  policy: { effect: 'read', spends: 'none', scope: 'any' },
  name: 'Match a Recall prompt',
  description:
    "Find the owner's Recall PROMPTS (reusable procedures, styles, checklists) that fit a task, by meaning. Call at the start of a distinct task with one line describing it; read each hit's 'use_when' to judge fit, then open the winner with recall_go(map, target) and apply it. Returns pointers only — at most 3, best first. No hits above the floor means no prompt covers this; just proceed.",
  inputSchema: {
    type: 'object',
    properties: {
      need: {
        type: 'string',
        description: "One line describing the task, e.g. 'upload a document to the brain'.",
      },
      ...INTENT_PROP,
    },
    required: ['need'],
  },
  handler: async (input, ctx) => {
    const refused = notOwner(ctx);
    if (refused) return refused;
    const need = str(input.need).trim();
    if (!need) return { ok: false, error: 'need is required' };

    // Self-healing: a prompt whose embed failed at write time (the embedder
    // was down, the process restarted) has a NULL vector and never matches.
    // One cheap indexed probe here refills it in the background, so the next
    // match finds it without a sweep job.
    const [missing] = await db
      .select({ id: recallNodes.id })
      .from(recallNodes)
      .where(
        and(
          eq(recallNodes.ownerId, ctx.ownerId),
          eq(recallNodes.kind, 'prompt'),
          isNull(recallNodes.embedding),
          sql`exists (select 1 from recall_maps m where m.id = ${recallNodes.mapId} and m.node_id is not null)`,
        ),
      )
      .limit(1);
    if (missing) {
      void embedPendingRecallPrompts(ctx.ownerId).catch((err) => {
        console.error('[recall] prompt embed refill failed (non-fatal):', err);
      });
    }

    let vec: string;
    try {
      vec = JSON.stringify(await embed(ctx.ownerId, need));
    } catch (err) {
      return {
        ok: false,
        error: `embed failed: ${publicProviderErrorMessage(err, 'recall_match', ctx.step)}`,
      };
    }

    // Every filter belongs INSIDE this query, never on its result: the probe
    // is ordered-by-distance with a limit, so dropping rows afterwards would
    // silently lose a prompt that ranked just outside the limit and report it
    // as "no prompt covers this". The same holds for the reader filter when
    // team sharing lands: it joins here, it does not post-filter.
    const rows = (await db.execute(sql`
      select ${recallNodes.slug}, ${recallNodes.title}, ${recallNodes.useWhen},
             ${recallMaps.slug} as map_slug,
             1 - (${recallNodes.embedding} <=> ${vec}::vector) as score
        from ${recallNodes}
        inner join ${recallMaps} on ${recallMaps.id} = ${recallNodes.mapId}
       where ${and(
         eq(recallNodes.ownerId, ctx.ownerId),
         eq(recallNodes.kind, 'prompt'),
         isNotNull(recallNodes.embedding),
         // A prompt an agent asked for and the owner has not confirmed.
         eq(recallNodes.promptPending, false),
         // A map an agent created and the owner has not published.
         eq(recallMaps.published, true),
         // A leftover page-built (v1) map: never served.
         isNotNull(recallMaps.nodeId),
       )}
         and 1 - (${recallNodes.embedding} <=> ${vec}::vector) >= ${MATCH_FLOOR}
       order by ${recallNodes.embedding} <=> ${vec}::vector
       limit ${MATCH_LIMIT}
    `)) as unknown as
      | { slug: string; title: string; use_when: string; map_slug: string; score: number }[]
      | {
          rows?: {
            slug: string;
            title: string;
            use_when: string;
            map_slug: string;
            score: number;
          }[];
        };
    const hits = Array.isArray(rows) ? rows : (rows.rows ?? []);

    if (hits.length === 0) {
      return {
        ok: true,
        output: {
          prompts: [],
          note: 'No prompt fits this closely enough to be worth reading, or none is embedded yet. Proceed without one.',
        },
      };
    }
    return {
      ok: true,
      output: {
        prompts: hits.map((h) => ({
          map: h.map_slug,
          target: h.slug,
          title: h.title,
          use_when: h.use_when,
          score: Math.round(Number(h.score) * 1000) / 1000,
        })),
        note: 'Judge fit by use_when, then recall_go(map, target) for the full prompt. A weak score means no prompt covers this — proceed without one.',
      },
    };
  },
};

export const RECALL_TOOLS: readonly BuiltinToolDef[] = [
  recall_index,
  recall_open,
  recall_go,
  recall_match,
];
