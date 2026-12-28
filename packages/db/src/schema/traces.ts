import { sql } from 'drizzle-orm';
import {
  bigint,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { agents } from './agents';

export const traceKind = pgEnum('trace_kind', [
  'responder_turn',
  'extractor_run',
  'summarizer_run',
  'reflector_run',
  'photo_ingest',
  // Every data-entry moment opens one of these. The trace's
  // subject_id points at the resulting node so the node-biography
  // view can answer "where did this come from?" — see
  // recordIngest() in @mantle/tracing.
  'content_ingest',
  // One per heartbeat fire that actually ran (gate-skipped fires
  // record to heartbeat_fires only, no trace row). subject_kind
  // = 'heartbeat', subject_id = heartbeat row id.
  'heartbeat_fire',
  // One per inbound cross-Mantle read: a federated peer querying our
  // federation API. subject_kind = 'mantle_peer', subject_id = peer row id.
  // See docs/federation.md.
  'federation_request',
  // One per dispatched run-item execution (runner queues, migration 0130).
  // subject_kind = 'run_item', subject_id = the run_items row; the item's
  // trace_ref points back at this trace.
  'run_item',
  // One per spending builtin called outside any trace (an app's broker, an
  // MCP client): its provider usage lands here, so the cost screen counts it.
  // subject_kind = 'tool', data.tool = the slug (migration 0369).
  'tool_call',
  // One per run on demand of a pipeline on one file (migration 0374,
  // docs/pipelines.md "Run on demand"): not an extract. Model-free, but
  // for an Agent's run, whose paid asks are steps of this trace.
  // subject_kind = 'node', data.pipeline = the pipeline id.
  'pipeline_run',
  'manual',
]);

// 'skipped' is for pipelines that consciously decline to run (e.g.
// extractor finds the node already has a summary + embedding). The
// distinction from 'success' matters operationally: success means
// "I did the work"; skipped means "I considered the work and chose
// not to." Filtering /traces?status=skipped surfaces the silent
// no-ops we previously had no record of.
export const traceStatus = pgEnum('trace_status', ['running', 'success', 'error', 'skipped']);

/**
 * One row per meaningful unit of work running in the agent process.
 * Token + cost aggregates live here so list views and dashboards don't
 * have to sum over potentially-hundreds of trace_steps.
 */
export const traces = pgTable(
  'traces',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    ownerId: uuid('owner_id').notNull(),
    kind: traceKind('kind').notNull(),
    subjectId: uuid('subject_id'),
    /** 'telegram_message' | 'node' | 'chat' | 'agent_tick' | ... */
    subjectKind: text('subject_kind'),
    agentId: uuid('agent_id').references(() => agents.id, { onDelete: 'set null' }),
    status: traceStatus('status').default('running').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    durationMs: integer('duration_ms'),
    /** Total LLM cost in micro-USD (1e6 per USD). Integer math; safe to sum. */
    costMicroUsd: bigint('cost_micro_usd', { mode: 'number' }).default(0).notNull(),
    tokensIn: integer('tokens_in').default(0).notNull(),
    tokensOut: integer('tokens_out').default(0).notNull(),
    tokensCacheRead: integer('tokens_cache_read').default(0).notNull(),
    /** Embedding input tokens, kept apart from the completion tokens above
     *  (tokens_in/out feed the member token budget; these do not).
     *  docs/spend-recording.md. */
    tokensEmbed: integer('tokens_embed').default(0).notNull(),
    stepCount: integer('step_count').default(0).notNull(),
    error: text('error'),
    data: jsonb('data')
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    /** The workspace this row belongs to (0250), stamped at
     *  insert from its agent (NULL = the Admin workspace), and the login it
     *  was for. The foreign key lives in the migration. */
    workspaceId: uuid('workspace_id'),
    loginId: uuid('login_id'),
  },
  (t) => [
    index('traces_owner_kind_started_idx').on(t.ownerId, t.kind, t.startedAt),
    // Partial indexes (status='error' / subject_kind+subject_id) emitted by SQL migration.
    // The newest-first and running indexes are built after it (concurrent-indexes.ts).
  ],
);

export type Trace = typeof traces.$inferSelect;
export type NewTrace = typeof traces.$inferInsert;
