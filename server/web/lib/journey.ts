import { and, desc, eq, gte, inArray, isNull, ne, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  agents,
  db,
  entities,
  entityEdges,
  facts,
  isWriteRefused,
  nodes,
  traces,
  runReadPathWrite,
} from '@mantle/db';
import { getTrace, nodeOpenTo, readerLogin, traceListedFor, type TraceReader } from './traces';
import { activityQueue } from './extraction-queue';
import { deriveAction, type ActionCategory } from '@mantle/client-types/journey-format';
import type {
  LandedLayers,
  ActivityItem,
  JourneyDetail,
  LiveActivity,
} from '@mantle/client-types/journey-format';
import { envNum } from '@mantle/config';
import { closeStaleTraces } from '@mantle/tracing';
import {
  BOOK_TIME_BUDGET_MAX,
  EXTRACTION_TIME_BUDGET_MAX,
} from '@mantle/embeddings/extraction-concurrency';

export type { LandedLayers, ActivityItem, JourneyDetail, LiveActivity };

/**
 * Journey view data layer (server-only). Reads the observability tables and
 * presents them as "actions and their reactions": each trace becomes a
 * human-readable activity row, and a single trace expands into its step
 * timeline + the brain layers it actually wrote (L5 index, L4 facts, graph).
 *
 * Owner-scoped throughout — pass the user's id. Read-only; never mutates.
 */

/** Normalise db.execute / select result shapes. */
function strOf(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

/** Shared row → ActivityItem mapping (presentation + outcome counts). */
function mapActivityRow(r: {
  id: string;
  kind: string;
  status: string;
  startedAt: Date;
  durationMs: number | null;
  costMicroUsd: number | null;
  stepCount: number | null;
  subjectKind: string | null;
  subjectId: string | null;
  data: unknown;
  nodeType: string | null;
  nodeTitle: string | null;
  nodeData: unknown;
  factCount: number | null;
  mentionCount: number | null;
  relationCount: number | null;
  agentId: string | null;
  agentName: string | null;
  agentSlug: string | null;
  agentAvatar: unknown;
}): ActivityItem {
  const traceData = (r.data ?? {}) as Record<string, unknown>;
  const nodeData = (r.nodeData ?? {}) as Record<string, unknown>;
  const source = strOf(traceData.source);
  const mime = strOf(nodeData.mimeType) ?? strOf(nodeData.mime);
  const pres = deriveAction({ kind: r.kind, nodeType: r.nodeType, mime, source });
  const title = r.nodeTitle ?? strOf(traceData.filename) ?? strOf(traceData.title);
  const avatarSeed = strOf((r.agentAvatar as Record<string, unknown> | null)?.seed) ?? r.agentSlug;
  return {
    ...pres,
    traceId: r.id,
    kind: r.kind,
    status: r.status,
    startedAt: r.startedAt.toISOString(),
    durationMs: r.durationMs,
    costMicroUsd: r.costMicroUsd ?? 0,
    stepCount: r.stepCount ?? 0,
    title,
    subjectKind: r.subjectKind,
    subjectId: r.subjectId,
    factCount: r.factCount ?? 0,
    mentionCount: r.mentionCount ?? 0,
    relationCount: r.relationCount ?? 0,
    agentId: r.agentId,
    agentName: r.agentName,
    agentSlug: r.agentSlug,
    avatarSeed,
    workerSlug: strOf(traceData.worker_slug),
    parentTraceId: strOf(traceData.parent_trace_id),
  };
}

/** Core query shared by the feed + the live snapshot. The newest traces are
 *  picked first (`page`, by traces_owner_started_idx, or traces_running_idx
 *  for the running ones), so the joins and the two counts, correlated
 *  subqueries on the indexed source_node_id / target_id columns, run for the
 *  rows shown and not for every trace. The relation counts are not here:
 *  relationCounts reads them for all rows at once. */
async function activityRows(
  userId: string,
  reader: TraceReader,
  extraConds: ReturnType<typeof eq>[],
  limit: number,
) {
  const page = db
    .select({
      id: traces.id,
      kind: traces.kind,
      status: traces.status,
      startedAt: traces.startedAt,
      durationMs: traces.durationMs,
      costMicroUsd: traces.costMicroUsd,
      stepCount: traces.stepCount,
      subjectKind: traces.subjectKind,
      subjectId: traces.subjectId,
      data: traces.data,
      agentId: traces.agentId,
    })
    .from(traces)
    .where(and(eq(traces.ownerId, userId), ...extraConds))
    .orderBy(desc(traces.startedAt))
    .limit(limit)
    .as('page');
  return await db
    .select({
      id: page.id,
      kind: page.kind,
      status: page.status,
      startedAt: page.startedAt,
      durationMs: page.durationMs,
      costMicroUsd: page.costMicroUsd,
      stepCount: page.stepCount,
      subjectKind: page.subjectKind,
      subjectId: page.subjectId,
      data: page.data,
      nodeType: nodes.type,
      nodeTitle: nodes.title,
      nodeData: nodes.data,
      factCount: sql<number>`(select count(*)::int from ${facts} where ${facts.sourceNodeId} = ${page.subjectId} and ${facts.validTo} is null)`,
      mentionCount: sql<number>`(select count(*)::int from ${entityEdges} where ${entityEdges.targetId} = ${page.subjectId} and ${entityEdges.targetKind} = 'node' and ${entityEdges.relation} = 'mentioned_in')`,
      agentId: page.agentId,
      agentName: agents.name,
      agentSlug: agents.slug,
      agentAvatar: agents.avatar,
    })
    .from(page)
    .leftJoin(
      nodes,
      and(
        eq(page.subjectId, nodes.id),
        eq(page.subjectKind, sql`'node'`),
        eq(nodes.ownerId, userId),
        // Never another login's own node, whatever trace names it.
        nodeOpenTo(nodes.id, readerLogin(userId, reader)),
      ),
    )
    // Owner condition is defense-in-depth: every trace writer stamps agent_id
    // from an agent resolved under the same owner, but a future writer bug
    // must not leak another owner's agent name/seed into this feed.
    .leftJoin(agents, and(eq(page.agentId, agents.id), eq(agents.ownerId, userId)))
    .orderBy(desc(page.startedAt));
}
type ActivityRow = Awaited<ReturnType<typeof activityRows>>[number];

/**
 * How many entity-to-entity relations each of `subjectIds` drew, in ONE read
 * of entity_edges. The source is named inside `data`, and no index serves
 * that under the row rules (`->>` is not leakproof, so the planner may not
 * test it before the policy). Asked once per row, it read the whole table 40
 * times for one Activity poll.
 */
async function relationCounts(
  subjectIds: ReadonlyArray<string | null>,
): Promise<ReadonlyMap<string, number>> {
  const ids = [...new Set(subjectIds.filter((id): id is string => !!id))];
  if (ids.length === 0) return new Map();
  const source = sql<string>`${entityEdges.data}->>'source_node_id'`;
  const rows = await db
    .select({ source, n: sql<number>`count(*)::int` })
    .from(entityEdges)
    .where(inArray(source, ids))
    // By position: the repeated expression is the same one.
    .groupBy(sql`1`);
  return new Map(rows.map((r) => [r.source, r.n]));
}

const toItems = (rows: ActivityRow[], relations: ReadonlyMap<string, number>): ActivityItem[] =>
  rows.map((r) =>
    mapActivityRow({ ...r, relationCount: relations.get(r.subjectId ?? '') ?? 0 } as Parameters<
      typeof mapActivityRow
    >[0]),
  );

export async function listActivity(
  userId: string,
  /** Who reads: only the traces it may read are listed (traceListedFor). */
  reader: TraceReader,
  opts: {
    sinceHours?: number;
    limit?: number;
    category?: ActionCategory;
    /** Hide no-op skips (body_too_short, already_extracted, no_new_activity, …)
     *  — show only traces that actually did work. */
    processedOnly?: boolean;
  } = {},
): Promise<ActivityItem[]> {
  const limit = Math.min(opts.limit ?? 80, 300);
  const extra: ReturnType<typeof eq>[] = [traceListedFor(userId, reader) as never];
  if (opts.sinceHours && opts.sinceHours > 0) {
    extra.push(gte(traces.startedAt, new Date(Date.now() - opts.sinceHours * 3600_000)) as never);
  }
  if (opts.processedOnly) {
    extra.push(ne(traces.status, 'skipped') as never);
  }
  // Over-fetch when filtering by category, which depends on the derived
  // presentation (computed in JS, not the DB).
  const rows = await activityRows(userId, reader, extra, opts.category ? limit * 3 : limit);
  const items = toItems(rows, await relationCounts(rows.map((r) => r.subjectId)));
  const filtered = opts.category ? items.filter((i) => i.category === opts.category) : items;
  return filtered.slice(0, limit);
}

/** Real traces finish in seconds, but a bulky-document extraction on a slow CPU
 *  embedder can legitimately run for many minutes. Keep this ABOVE the extract
 *  queue's job-expiry plus a buffer, so a long-but-live run isn't false-flagged
 *  as abandoned in the activity view — only a genuinely orphaned trace (process
 *  crashed before writing a terminal status) gets reaped. The expiry is the
 *  saved base budget (up to EXTRACTION_TIME_BUDGET_MAX, 12 hours) or
 *  `MANTLE_EXTRACT_EXPIRE_MIN` (default 60), so the longer of the two. */
const ABANDON_AFTER_MIN =
  Math.max(envNum('MANTLE_EXTRACT_EXPIRE_MIN'), EXTRACTION_TIME_BUDGET_MAX) + 15;
/** A book read's traces (`data.lane` 'book': the one the extract queue opens
 *  for the book lane, and every trace opened inside it) run as long as the
 *  book: the book lane's longest budget plus the same buffer. A book's budget
 *  is at most BOOK_TIME_BUDGET_MAX (8 hours) or the base budget when that is
 *  longer (extract-lanes.ts bookExpireMinutes), and a saved base budget may
 *  be up to EXTRACTION_TIME_BUDGET_MAX (12 hours), so the longer of the two
 *  caps. */
const BOOK_ABANDON_AFTER_MIN = Math.max(
  Math.max(BOOK_TIME_BUDGET_MAX, EXTRACTION_TIME_BUDGET_MAX) + 15,
  ABANDON_AFTER_MIN,
);

/** The one rule of an abandoned trace, for every reaper (the owner-scoped
 *  self-heal, the all-owner sweep, `bun run traces:reap`): still `running`
 *  past its lane's budget plus the buffer, by the database clock. The write
 *  is @mantle/tracing closeStaleTraces, shared with the restart close (the
 *  api closes its own kinds' rows at boot: leftByRestartSql). */
export function abandonedTraceSql() {
  return sql`${traces.status} = 'running' and ${traces.startedAt} < now() - make_interval(mins =>
    case when ${traces.data}->>'lane' = 'book' then ${BOOK_ABANDON_AFTER_MIN}::int
         else ${ABANDON_AFTER_MIN}::int end)`;
}

/** The error an abandoned trace is closed with. */
const ABANDONED_ERROR =
  'abandoned: no completion within its time budget (the process likely restarted or crashed mid-run)';

/**
 * Reconcile orphaned traces: mark long-`running` rows as `error: abandoned`
 * with a finish time. Without this they'd sit in `running` forever — showing
 * as "active" in the live view and skewing every "running" count. Owner-scoped
 * and idempotent (a no-op once nothing is stale), so it's safe to call on every
 * poll as a self-heal. Returns how many it reaped.
 */
export async function reapAbandonedTraces(userId: string): Promise<number> {
  try {
    return await reapUnguarded(userId);
  } catch (err) {
    // This is a SELF-HEAL on a read path: getLiveActivity reconciles orphaned
    // rows before listing them, so GET /api/activity performs an UPDATE. On a
    // database that will not accept writes — a read-only replica, a revoked
    // grant, the public demo's reader role — that turned the always-on Activity
    // surface into a 500 on every poll, from every screen.
    //
    // Nothing is lost by skipping it. The reconcile is idempotent and runs on
    // the next poll against a writable database; the read below still returns
    // the truth, minus the tidy-up. Note that pre-clearing the stale rows does
    // NOT avoid this: Postgres checks the table ACL at executor start, before
    // matching a single row, so the UPDATE is refused even when it would touch
    // nothing.
    if (!isWriteRefused(err)) throw err;
    return 0;
  }
}

async function reapUnguarded(userId: string): Promise<number> {
  try {
    return await runReadPathWrite('repair:abandoned-traces', () => reapOnce(userId));
  } catch (err) {
    // A self-heal is a convenience; the read it precedes is the point. Against a
    // read-only replica, a revoked grant, or a reader role, this UPDATE is
    // refused and used to take GET /api/activity down with it — the Activity
    // surface 500'd for a reason unrelated to what it was asked for.
    //
    // Narrow on purpose: only "the database refused to write". Anything else is
    // a real failure and must still surface.
    if (!isWriteRefused(err)) throw err;
    return 0;
  }
}

/**
 * The same reconcile across EVERY owner, for the nightly maintenance sweep.
 *
 * The owner-scoped reaper above only fires when someone opens the live-activity
 * view, so on a box nobody browses an orphaned trace sits in `running` for days
 * (a client box 2026-07-18: two reaped ~41 h late). Unguarded on purpose, unlike the
 * self-heal: this is the sweep's whole job, not a tidy-up before a read, so a
 * database that refuses the write must surface as a failed run rather than
 * silently report zero. Returns how many it reaped.
 */
export async function reapAbandonedTracesAllOwners(): Promise<number> {
  return await closeStaleTraces(abandonedTraceSql(), ABANDONED_ERROR);
}

/** The traces the reapers would close, oldest first: id, kind and start
 *  (`bun run traces:reap`'s dry run). */
export async function listAbandonedTraces(): Promise<
  Array<{ id: string; kind: string; startedAt: Date }>
> {
  return await db
    .select({ id: traces.id, kind: sql<string>`${traces.kind}::text`, startedAt: traces.startedAt })
    .from(traces)
    .where(abandonedTraceSql())
    .orderBy(traces.startedAt);
}

async function reapOnce(userId: string): Promise<number> {
  // closeStaleTraces leaves the duration null: the process died at some
  // unrecorded moment, and "now - startedAt" read a trace reaped 41 h late as
  // a 41-hour run (a client box 2026-07-18).
  return await closeStaleTraces(
    and(eq(traces.ownerId, userId), abandonedTraceSql())!,
    ABANDONED_ERROR,
  );
}

/** The always-on live snapshot: in-flight runs, recent successes (what entered
 *  the brain), and recent failures. Reconciles orphaned runs first so the
 *  "active" list reflects reality. Only the traces `reader` may read are
 *  listed (traceListedFor, as listActivity).
 *
 *  `queue`: the extract queue of the whole box as counts (activityQueue,
 *  the one read of extraction-queue.ts, shared for ten seconds). The lists
 *  have a cap, so they cannot say how many items wait; the counts can.
 *  Every caller of the route gets them, with no check of its own: five
 *  numbers of the box, no name and no id. The gate answers this route to an
 *  Admin user only (a member's login and every key are refused before the
 *  handler), a caller it already gives item titles. */
export async function getLiveActivity(userId: string, reader: TraceReader): Promise<LiveActivity> {
  await reapAbandonedTraces(userId);
  const listed = traceListedFor(userId, reader) as never;
  const [active, recent, failures, queue] = await Promise.all([
    activityRows(userId, reader, [listed, eq(traces.status, 'running') as never], 12),
    activityRows(userId, reader, [listed, eq(traces.status, 'success') as never], 30),
    activityRows(
      userId,
      reader,
      [
        listed,
        eq(traces.status, 'error') as never,
        gte(traces.startedAt, new Date(Date.now() - 24 * 3600_000)) as never,
      ],
      12,
    ),
    activityQueue(),
  ]);
  const relations = await relationCounts(
    [...active, ...recent, ...failures].map((r) => r.subjectId),
  );
  return {
    active: toItems(active, relations),
    recent: toItems(recent, relations),
    failures: toItems(failures, relations),
    queue,
  };
}

/** A single action + the brain layers it produced, when `reader` may read
 *  its trace (getTrace). */
export async function getJourney(
  userId: string,
  traceId: string,
  reader: TraceReader,
): Promise<JourneyDetail | null> {
  const detail = await getTrace(userId, traceId, reader);
  if (!detail) return null;
  let landed: LandedLayers | null = null;
  if (detail.subjectKind === 'node' && detail.subjectId) {
    landed = await loadLanded(userId, detail.subjectId, readerLogin(userId, reader));
  }
  return { ...detail, landed };
}

async function loadLanded(
  userId: string,
  nodeId: string,
  login: string,
): Promise<LandedLayers | null> {
  const [node] = await db
    .select({
      id: nodes.id,
      type: nodes.type,
      title: nodes.title,
      data: nodes.data,
      tags: nodes.tags,
      hasEmbedding: sql<boolean>`${nodes.embedding} is not null`,
    })
    .from(nodes)
    .where(and(eq(nodes.id, nodeId), eq(nodes.ownerId, userId), nodeOpenTo(nodes.id, login)))
    .limit(1);

  if (!node) return null;

  const nodeData = (node.data ?? {}) as Record<string, unknown>;

  const factRows = await db
    .select({
      content: facts.content,
      kind: facts.kind,
      entityName: entities.name,
    })
    .from(facts)
    .leftJoin(entities, eq(facts.entityId, entities.id))
    .where(and(eq(facts.ownerId, userId), eq(facts.sourceNodeId, nodeId), isNull(facts.validTo)))
    .limit(50);

  const mentionRows = await db
    .select({ name: entities.name, kind: entities.kind })
    .from(entityEdges)
    .innerJoin(entities, eq(entityEdges.sourceId, entities.id))
    .where(
      and(
        eq(entityEdges.ownerId, userId),
        eq(entityEdges.targetId, nodeId),
        eq(entityEdges.targetKind, 'node'),
        eq(entityEdges.relation, 'mentioned_in'),
      ),
    )
    .limit(50);

  // Graph relations this node drew between entities (entity↔entity, stamped
  // with source_node_id). Join both endpoints for a readable subject→object.
  const subjEnt = alias(entities, 'subj_ent');
  const objEnt = alias(entities, 'obj_ent');
  const relationRows = await db
    .select({ subject: subjEnt.name, relation: entityEdges.relation, object: objEnt.name })
    .from(entityEdges)
    .innerJoin(subjEnt, eq(entityEdges.sourceId, subjEnt.id))
    .innerJoin(objEnt, eq(entityEdges.targetId, objEnt.id))
    .where(
      and(eq(entityEdges.ownerId, userId), sql`${entityEdges.data}->>'source_node_id' = ${nodeId}`),
    )
    .limit(50);

  return {
    node: { id: node.id, type: node.type as string, title: node.title },
    index: {
      summary: strOf(nodeData.summary),
      hasEmbedding: !!node.hasEmbedding,
      hasText: typeof nodeData.text === 'string' && (nodeData.text as string).trim().length > 0,
      tags: node.tags ?? [],
    },
    facts: factRows.map((f) => ({
      content: f.content,
      kind: f.kind as string,
      entityName: f.entityName,
    })),
    mentions: mentionRows.map((m) => ({ name: m.name, kind: m.kind as string })),
    relations: relationRows.map((r) => ({
      subject: r.subject,
      relation: r.relation,
      object: r.object,
    })),
  };
}
