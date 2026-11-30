/**
 * Unified per-agent conversation stream: the shared read/write API every
 * channel (web /assistant, Telegram, future WhatsApp) calls. See
 * docs/conversation.md for the full design.
 *
 * The conversation lives in `assistant_messages`, keyed per (owner, agent,
 * login) (0269), NOT per channel: each user has ONE thread with
 * each agent across every transport, and no turn ever reads another user's.
 * `channel` is provenance and the hint for which transport sends a reply.
 *
 *   recordTurn()              append one inbound/outbound turn.
 *   loadConversationContext() assemble the responder's prompt context:
 *                             persona, facts, content hits, digests and
 *                             the last N raw turns (all channels).
 *
 * This module is the single home of the turn's context loading for every
 * surface:
 *   - facts: a 0.85 cosine mismatch guard (drops embedding-space-mismatch rows)
 *   - content hits: a 0.6 cosine relevance cutoff
 *   - digests: filtered by the digest note's `data.agent_id` and
 *     `data.login_id` (per thread, not per chat).
 */

import { and, desc, eq, gte, inArray, isNull, lt, ne, notInArray, sql } from 'drizzle-orm';
import {
  adminOrSystemScope,
  db,
  agents,
  assistantMessages,
  insertConversationRow,
  settleConversationRow,
  supersedeConversationTurn,
  notSuperseded,
  chatThreads,
  entities,
  facts,
  nodes,
  type Agent,
  type AgentMemoryConfig,
  type AssistantMessage,
  type Node as NodeRow,
  type ConversationAttachment,
  type ConversationChannel,
  type ConversationExternalRef,
  type PersonaNote,
  factReadsInScopeSql,
} from '@mantle/db';
import {
  isSmallTalk,
  journalTiersOf,
  loadJournalRules,
  loadJournalTier1Entries,
  notesTargetOf,
  planJournalTier1,
  renderRelevantJournalBlock,
  type Tier1Plan,
} from '@mantle/content';
import { chunkWindowsEnabled, embed } from '@mantle/embeddings';
import {
  CONTEXT_FLOORS,
  HISTORY_KEEP_LAST,
  HISTORY_RECALL_WINDOW,
  HISTORY_RECENT_DROP_BELOW,
  VERSION_THRESHOLD_DEFAULT,
  applyPassageScores,
  applyVersionGroups,
  candidateVersionPairs,
  decisionUseEnabled,
  dropSupersededInPool,
  groupVersions,
  passageScoringPool,
  pruneContextItems,
  recallExchanges,
  scoreContextItems,
  scoreHistoryExchanges,
  scoreJournalRules,
  scorePassages,
  trimRecentExchanges,
  type ContextItem,
  type HistoryExchange,
  type HistoryRecallScoring,
} from '@mantle/decisions';
import {
  ContextTraceBuilder,
  armFields,
  judgeWhy,
  searchChunksExplained,
  bestChunkPerNode,
  chunkPairSimilarities,
  entityRelationsFor,
  pgArrayLiteral,
  resolveSupersededTargets,
  visibleFactSource,
  withHnswPool,
  distanceOrder,
  hnswFirst,
  scopeNodeIds,
  smallScope,
} from '@mantle/search';
import type {
  ChunkContextHit,
  ContentHit,
  CorpusMapBlock,
  Digest,
  FactSnippet,
  HistoryTurn,
  RelationLine,
} from './messages';
import type { SnapshotItem, ContextSnapshot } from '@mantle/client-types';
import {
  journalSnapshot,
  journalTierConfig,
  journalTiersForTurn,
  passageKey,
} from './conversation/journal-tiers';
import { feature, envNum } from '@mantle/config';

export type { SnapshotItem, ContextSnapshot };

void agents; // referenced for the Agent type's provenance; silence unused-import lint.

/** The note of the `embed` stage in a turn's context trace when the query
 *  embedding failed: the turn had no automatic memory. */
export const RETRIEVAL_FAILED_NOTE = 'failed: no automatic memory this turn';

/** A first failure slower than this is not tried again: the person waits
 *  for the turn, and a provider that took this long is down, not busy. */
export const EMBED_RETRY_WITHIN_MS = 10_000;

/** The turn's query vector: one try, then one more when the first failed
 *  fast (a busy provider, a dropped connection). A slow failure is not
 *  tried again; a failure of the setup (no key) fails fast twice and costs
 *  nothing. Null when it failed (logged): the caller says the turn ran
 *  with no automatic memory. */
export async function embedQueryWithRetry(
  embedQuery: () => Promise<number[]>,
  now: () => number = Date.now,
): Promise<number[] | null> {
  const started = now();
  try {
    return await embedQuery().catch((err: unknown) => {
      if (now() - started > EMBED_RETRY_WITHIN_MS) throw err;
      return embedQuery();
    });
  } catch (err) {
    console.error(
      '[conversation] query embed failed, the turn runs with no automatic memory:',
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}

/** Either the pooled `db` or an open transaction handle, so a caller can fold a
 *  conversation turn into a larger atomic write (the Telegram dual-write
 *  writes telegram_messages + the conversation row in one transaction). */
type Executor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

export type ConversationContext = {
  personaNotes: PersonaNote[];
  facts: FactSnippet[];
  corpusMap: CorpusMapBlock;
  contentHits: ContentHit[];
  chunkHits: ChunkContextHit[];
  relations: RelationLine[];
  digests: Digest[];
  history: HistoryTurn[];
  /** A history row read for this turn came from a turn that used a ui tool
   *  (`data.used_ui`, or a used_private reply): the turn starts having seen
   *  the person's window (docs/agent-ui.md, TurnTaint.sawWindow). It reads
   *  every row read, recent and older, shown, dropped or recalled, so the
   *  taint never hangs on a score. The older rows are read only when
   *  history_recall is on (shadow too): then the taint covers its scan
   *  window, a row the model was not shown included. */
  historySawWindow?: boolean;
  /** Journal tiers 2 + 3 for this turn ('' unless memory_config.journal_tiers
   *  is `live` and something matched). Owner-internal: only surfaces that
   *  carry the owner's identity pass it on to the prompt. */
  journalRelevant: string;
  /** The turn ran with no automatic memory: the query embedding failed
   *  twice, so no fact, content hit or passage was looked up. Every surface
   *  passes it to buildChatMessages, which says so in the prompt. */
  retrievalFailed?: true;
  snapshot: ContextSnapshot;
};

// ─── Retrieval snapshot (the audit record for /debug/context) ────────────────
// What was retrieved, with the ranking distance that admitted it — plus the
// near-misses each cutoff rejected. Retrieval is recomputed fresh every turn
// against a corpus that keeps changing (new facts, salience/recency drift), so
// none of this can be reconstructed after the fact; the responder surfaces
// persist it as the output of their 'load_context' trace step at turn time.
// Text is snipped and the near-miss lists capped, so a snapshot stays well
// under the tracing layer's 64KB truncation ceiling.

// The snapshot helpers (snip / round3 / the caps) live in
// conversation/select.ts, beside the transforms that build the items.

/** Cap on relationship triples injected. The graph axis of retrieval: vector
 *  finds the facts, this surfaces how their entities relate. How many of the
 *  top facts' entities become anchors is RELATION_ANCHOR_LIMIT, in
 *  conversation/select.ts beside the code that picks them. */
const RELATION_LIMIT = 12;

// ─── Conversational query enrichment (zero-LLM query understanding) ─────────
// A short follow-up ("tell me more about that", "Seal flush plan?") embeds
// to nothing useful: the referent lives in the previous turns. The prompt
// already carries history so the MODEL can reason, but the RETRIEVAL
// embedding saw only the short message and fetched junk. Grounding that
// embedding in recent turn text fixes recall at zero cost (no extra LLM
// call). One check: the message has 8 words or less. A word list of
// referents ("that", "it") once guarded it too, and missed every short
// follow-up with no such word: on the plant set a 3 word follow-up found
// nothing.
// A longer message stands on its own and is never enriched. Full LLM HyDE
// is deliberately NOT the default: a per-turn model call isn't justified.
// MANTLE_QUERY_ENRICH=0 (or false, off, no) turns it off.
const QUERY_ENRICH = feature('queryEnrich');

/** The most words a message may have to get the recent turns in its query. */
export const SHORT_FOLLOWUP_WORDS = 8;

/** A short message, which leans on the previous turns for its referent. */
export function isShortFollowup(text: string): boolean {
  const words = text.trim().split(/\s+/).filter(Boolean);
  return words.length > 0 && words.length <= SHORT_FOLLOWUP_WORDS;
}

// Tool-outcome and media read-back suffixes live in conversation/format.ts.
// Re-exported here because they were part of this module's surface before the
// split and several callers (and their tests) import them from this path.
export { formatToolRecordSuffix, formatMediaRecordSuffix } from './conversation/format';
import {
  buildCorpusMap,
  buildDigests,
  buildHistory,
  CHUNK_CUTOFF,
  distinctFromPassages,
  exchangeText,
  FACT_PASSAGES,
  groupExchanges,
  mergePreferences,
  patchSuperseded,
  chunkTraceKey,
  explainChunkSelection,
  keywordPassages,
  selectChunkHits,
  selectContentHits,
  selectFacts,
  snip,
  SNAP_DROPPED_CAP,
  staleNodeIds,
  withRecalledExchanges,
  type HistoryRow,
} from './conversation/select';
import { itemRowsFor } from './conversation/item-rows';
import { turnInAnchorThread, withAgentViewer } from './agent-viewer';
import { withoutClientSourced } from '@mantle/tools/client-sourced';
import { currentWorkspaceScope } from '@mantle/db/viewer';
import { CORPUS_MAP_KINDS } from '@mantle/client-types/kind-lists';

/** How many section-level passages to auto-pull into context (the fine-grained
 *  complement to the node-level content hits). The budget that matters is
 *  chunk_limit × chunk size: with the larger ~2.75k-char chunks (see
 *  chunkDocText), 8 passages ≈ 22k chars / ~5.5k tokens — enough of a long
 *  procedure/standard to reason over, with far less fragmentation than many
 *  tiny chunks. (Raising chunk size without lowering this would silently
 *  grow the budget.) A per-agent
 *  memory_config.chunk_limit still overrides this. */
const CHUNK_LIMIT_DEFAULT = 8;

/** Corpus-map entries injected by default (memory_config.corpus_map_limit
 *  overrides; 0 disables). Selection is most-recently-updated first, so on a
 *  brain past the cap it's the ACTIVE corpus that stays mapped. ~300 title
 *  lines ≈ 4-7k tokens, riding a dedicated prompt-cache breakpoint. */
const CORPUS_MAP_LIMIT_DEFAULT = 300;
/** Node types worth mapping: the authored/ingested corpus, the kind
 *  registry's `corpusMap` field. Emails and raw telegram messages
 *  are excluded (huge, conversational); branches are structure, not
 *  content. */
const CORPUS_MAP_TYPES: readonly string[] = CORPUS_MAP_KINDS;
// CHUNK_CUTOFF lives in conversation/select.ts, beside the filter that applies it.

/** Preferences are tiny + high-signal ("the user prefers terse replies"); the
 *  design always-injects the most recent few rather than waiting on a vector
 *  match. 8 keeps the prefix cheap while covering a real person's standing
 *  preferences. */
const PREFERENCE_INJECT_LIMIT = 8;

/** How hard salience demotes a content hit: effective distance = cosine +
 *  λ·(1 − salience). A marketing email (salience 0.25) gets +0.75λ added to its
 *  distance, sliding it below real content / under the 0.6 cutoff. Tunable via
 *  env for the recall eval; 0.15 chosen against the noisy gold cases. Keep in
 *  sync with the same constant in @mantle/search. */
const SALIENCE_LAMBDA = envNum('MANTLE_SALIENCE_LAMBDA');

// ─── Recency / time-decay ────────────────────────────────────────────────
// A saturating age penalty added to the ranking distance: λ·(1 − e^(−age/τ)),
// 0 at age 0 → λ as age → ∞. So among similarly-relevant items the recent one
// wins, but a much-more-relevant old item still beats a marginal recent one
// (a tiebreaker, not a sledgehammer). KIND-AWARE for facts: episodic memories
// ("on the 4th the user said…") are recency-driven; semantic/preference facts are
// stable identity and must NOT decay; factual sits in between. Mild on content.
const RECENCY_TAU_SEC = envNum('MANTLE_RECENCY_TAU_DAYS') * 86_400;
const RECENCY_EPISODIC = envNum('MANTLE_RECENCY_EPISODIC');
const RECENCY_FACTUAL = 0.05;
const RECENCY_CONTENT = envNum('MANTLE_RECENCY_CONTENT');

/**
 * Append one turn to the unified stream. Defaults `channel` to 'web' and
 * `attachments` to []. Pass `tx` to run inside an existing transaction.
 */
export async function recordTurn(args: {
  ownerId: string;
  agentId: string;
  direction: 'inbound' | 'outbound';
  text: string;
  channel?: ConversationChannel;
  model?: string | null;
  attachments?: ConversationAttachment[];
  externalRef?: ConversationExternalRef | null;
  /** Execution-state projection (migration 0105). Defaults to 'complete' — the
   *  synchronous write path. The durable runner inserts an outbound row 'pending'
   *  at turn start (a stable id before any text) and later flips it via
   *  {@link updateAssistantMessageOutcome}; see docs/live-turn-streaming.md §6. */
  status?: 'pending' | 'complete' | 'failed';
  /** Free-form per-turn metadata persisted on `assistant_messages.data` —
   *  currently the device `{ location }` ping the companion app attaches to
   *  inbound turns. Omitted ⇒ left at the column default. */
  data?: Record<string, unknown> | null;
  /** The login whose thread this turn is in (0269). With a
   *  login actor bound it is that login (another is refused:
   *  @mantle/db threadLoginFor); unset with none, the database stamps the
   *  anchor's (the owner's thread): no chat row is left without a login,
   *  and each login reads only its own rows. */
  loginId?: string | null;
  tx?: Executor;
}): Promise<AssistantMessage> {
  // On the system pool (@mantle/db conversation-writes.ts), never the
  // caller's scoped write; a caller's own transaction when it passes one.
  return insertConversationRow(
    {
      ownerId: args.ownerId,
      agentId: args.agentId,
      direction: args.direction,
      text: args.text,
      channel: args.channel ?? 'web',
      model: args.model ?? null,
      attachments: args.attachments ?? [],
      externalRef: args.externalRef ?? null,
      ...(args.status ? { status: args.status } : {}),
      ...(args.data != null ? { data: args.data } : {}),
      ...(args.loginId ? { loginId: args.loginId } : {}),
    },
    args.tx,
  );
}

/**
 * Finalize a 'pending' outbound row written at turn start (see
 * {@link recordTurn}) — fill the reply text + model and flip the status to
 * 'complete', or record a 'failed' turn's error. Idempotent on replay (the
 * durable runner journals the call), and owner-scoped so a turn can only
 * finalize its own row. Returns the updated row, or null if it vanished.
 */
export async function updateAssistantMessageOutcome(args: {
  ownerId: string;
  id: string;
  status: 'complete' | 'failed';
  /** The composed reply text — set on success; left as-is on failure. */
  text?: string;
  model?: string | null;
  /** Human-readable failure reason for a 'failed' turn. */
  error?: string | null;
  /** Reconstructed thought trail (grounded step labels) to persist onto the
   *  row's `data` jsonb so the record survives a reload. Merged, not replaced. */
  thoughts?: Array<{ kind: string; label: string; elapsedMs?: number }>;
  /** Deterministic tool-outcome tally for the turn (the runtime's own ledger,
   *  from summarizeToolOutcomes) — persisted onto `data` so the UI can show
   *  what actually ran vs failed, independent of the reply's claims. */
  toolStats?: {
    calls: number;
    succeeded: number;
    failed: number;
    skipped: number;
    /** Confirm-gated calls parked behind operator approval — not yet run. */
    queued: number;
    failures: Array<{ slug: string; error: string }>;
    /** Artifacts touched by successful write-style calls (see
     *  summarizeToolOutcomes) — read back into the next turn's history. */
    writes?: Array<{ slug: string; id: string; title?: string }>;
  };
  /** Media the turn's tools produced (a `show_image` picture, a generated
   *  image), persisted so the turn still renders them after a reload.
   *
   *  The live `artifacts` channel carries base64 bytes and is returned ONLY by
   *  the legacy blocking response — the streaming path answers 202 with a turn
   *  id and the client reconciles to this durable row, so an artifact that is
   *  never written here is never seen at all. That is exactly what happened to
   *  `show_image`: four successful calls, four artifacts built, and an empty
   *  `attachments` column. Stores the node reference, never the bytes — the
   *  client fetches them from /api/files/files/<nodeId>.
   *
   *  Omitted ⇒ column left untouched (an empty list must not clobber whatever
   *  the insert already recorded). */
  attachments?: ConversationAttachment[];
  /** A ui tool ran in the turn (docs/agent-ui.md): `data.used_ui`, so a
   *  later turn whose history holds this row starts having seen the
   *  person's window. */
  usedUi?: boolean;
  tx?: Executor;
}): Promise<AssistantMessage | null> {
  const dataPatch: Record<string, unknown> = {
    ...(args.thoughts != null ? { thoughts: args.thoughts } : {}),
    ...(args.toolStats != null ? { toolStats: args.toolStats } : {}),
    ...(args.usedUi ? { used_ui: true } : {}),
  };
  // On the system pool (@mantle/db conversation-writes.ts); a column left
  // undefined is not written.
  return settleConversationRow(
    args.ownerId,
    args.id,
    {
      status: args.status,
      ...(args.text != null ? { text: args.text } : {}),
      ...(args.model !== undefined ? { model: args.model } : {}),
      ...(args.error !== undefined ? { error: args.error } : {}),
      ...(args.attachments != null && args.attachments.length > 0
        ? { attachments: args.attachments }
        : {}),
      dataPatch,
    },
    args.tx,
  );
}

/**
 * Stamp both rows of a cancelled turn pair `data.superseded_by = newTurnId` —
 * the premature-Enter correction flow (the user hit Enter too early, cancelled
 * the streaming turn, and re-sent original + correction as one combined turn).
 *
 * Called SYNCHRONOUSLY by the cancel route BEFORE the cancel is published:
 * the client awaits that response before POSTing the combined turn, so the new
 * turn's context load excludes the pair regardless of when the old turn's
 * finalize lands (finalize merges `data`, so the flag survives it). Owner-
 * scoped, so ids guessed from another owner are no-ops. Returns the number of
 * rows stamped (2 on the happy path).
 */
export async function markTurnSuperseded(args: {
  ownerId: string;
  inboundId: string;
  outboundId: string;
  newTurnId: string;
  /** The login whose thread it is (0269): another login's rows are no-ops.
   *  With a login actor bound it is that login (another is refused). */
  loginId?: string;
}): Promise<number> {
  // On the system pool (@mantle/db conversation-writes.ts).
  return supersedeConversationTurn(args);
}

/**
 * Assemble the responder's prompt context for one (owner, agent) turn.
 *
 * `excludeMessageId` + `before` exist for the post-insert caller pattern: the
 * Telegram path persists the inbound row first, then loads context, so it must
 * exclude the just-written turn (by id) and only look at turns strictly before
 * it (by time). The web path loads context BEFORE inserting the inbound, so it
 * omits both — the new turn simply isn't in the table yet.
 */
/** The open chat thread of this agent (null = never archived). Read here on
 *  the loader's own `db`, like every other arm, so it runs in the turn's
 *  viewer scope. */
async function loadOpenThread(
  ownerId: string,
  agentId: string,
  loginId: string,
): Promise<{ startedAt: Date; seedThreadId: string | null } | null> {
  const [row] = await db
    .select({ startedAt: chatThreads.startedAt, seedThreadId: chatThreads.seedThreadId })
    .from(chatThreads)
    .where(
      and(
        eq(chatThreads.ownerId, ownerId),
        eq(chatThreads.agentId, agentId),
        eq(chatThreads.loginId, loginId),
        eq(chatThreads.status, 'open'),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * The summary of the archived thread an open thread continues from ("Continue
 * from this"), as a digest entry. Null when the thread or its summary is gone
 * (the summary is best effort; a thread archived during a provider outage has
 * none), so the fresh chat simply starts without it.
 */
async function loadThreadSeed(
  ownerId: string,
  seedThreadId: string,
  loginId: string,
): Promise<{ title: string; digest: Digest } | null> {
  const [row] = await db
    .select({
      title: chatThreads.title,
      startedAt: chatThreads.startedAt,
      archivedAt: chatThreads.archivedAt,
      summary: sql<string | null>`${nodes.data}->>'summary'`,
    })
    .from(chatThreads)
    .leftJoin(nodes, eq(nodes.id, chatThreads.summaryNodeId))
    .where(
      and(
        eq(chatThreads.ownerId, ownerId),
        eq(chatThreads.id, seedThreadId),
        eq(chatThreads.loginId, loginId),
      ),
    )
    .limit(1);
  if (!row?.summary?.trim()) return null;
  const title = row.title?.trim() || 'an archived chat';
  return {
    title,
    digest: {
      summary: row.summary.trim(),
      periodStart: row.startedAt.toISOString(),
      periodEnd: (row.archivedAt ?? row.startedAt).toISOString(),
      topic: `Continued from the archived chat "${title}"`,
    },
  };
}

/** An exchange scored by `history_recall`: its turns, and how many
 *  messages back from the newest its first message sits. */
type RecallExchange = HistoryExchange & { turns: HistoryTurn[]; back: number };

/** An exchange of the recent part, with its rows (oldest first), so the
 *  history can be built again from the rows that stay. */
type RecentExchange = RecallExchange & { rows: HistoryRow[] };

/**
 * The raw history rows, newest first, plus the `history_recall` scoring of
 * the rows past `historyLimit` when that use is on. Started at the top of
 * loadConversationContext and awaited at the end, so the scoring overlaps
 * the embedding and retrieval.
 */
async function loadHistoryRows(o: {
  ownerId: string;
  agentId: string;
  /** The login whose thread this is (0269): never another login's rows. */
  loginId: string;
  historyLimit: number;
  windowHours: number | null;
  excludeMessageId?: string;
  before?: Date;
  /** Start of the open chat thread: turns before it were archived with
   *  "New chat" and never reach the prompt (docs/conversation.md §6c). */
  since?: Date | null;
  recall: boolean;
}): Promise<{ recentRows: HistoryRow[]; olderRows: HistoryRow[] }> {
  // Only 'complete' turns are real conversation: the durable runner writes the
  // outbound row 'pending' (empty text) at turn start and may end it 'failed'
  // (no usable reply). Either would otherwise leak into a later turn's prompt as
  // an empty/garbage assistant message. Inbound rows are always 'complete', so
  // this filter keeps every user turn. See docs/live-turn-streaming.md §6.
  // Superseded pairs (data.superseded_by — a turn the user cancelled mid-stream
  // and re-sent with a correction) are ALSO excluded: both rows finalize
  // 'complete', so without this the abandoned half-answer would leak back into
  // the next prompt. Recall deliberately still sees them.
  const histConds = [
    eq(assistantMessages.ownerId, o.ownerId),
    eq(assistantMessages.agentId, o.agentId),
    eq(assistantMessages.loginId, o.loginId),
    eq(assistantMessages.status, 'complete'),
    notSuperseded(),
  ];
  if (o.excludeMessageId) histConds.push(ne(assistantMessages.id, o.excludeMessageId));
  if (o.before) histConds.push(lt(assistantMessages.createdAt, o.before));
  if (o.since) histConds.push(gte(assistantMessages.createdAt, o.since));
  if (o.windowHours != null && o.windowHours > 0) {
    const base = o.before ?? new Date();
    histConds.push(
      gte(assistantMessages.createdAt, new Date(base.getTime() - o.windowHours * 3600_000)),
    );
  }
  const limit = o.recall ? Math.max(o.historyLimit, HISTORY_RECALL_WINDOW) : o.historyLimit;
  const rows = await db
    .select({
      direction: assistantMessages.direction,
      text: assistantMessages.text,
      createdAt: assistantMessages.createdAt,
      data: assistantMessages.data,
      attachments: assistantMessages.attachments,
    })
    .from(assistantMessages)
    .where(and(...histConds))
    .orderBy(desc(assistantMessages.createdAt))
    .limit(limit);
  return { recentRows: rows.slice(0, o.historyLimit), olderRows: rows.slice(o.historyLimit) };
}

/** The most recent exchange (last user turn onward) as decider context. */
function previousExchangeOf(recentRows: HistoryRow[]): string | null {
  // buildHistory reverses in place: hand it a copy. Comes back oldest first.
  const turns = buildHistory([...recentRows]).history;
  const lastUser = turns.map((t) => t.role).lastIndexOf('user');
  return lastUser >= 0 ? exchangeText(turns.slice(lastUser)) : null;
}

/**
 * `history_recall`, one fan-out for both parts: the rows past `historyLimit`
 * as exchanges to bring back, and the recent part's exchanges before its
 * last HISTORY_KEEP_LAST as exchanges that may drop (level 0). The last
 * ones are never sent: they always stay. Null: nothing to score.
 */
async function scoreHistory(o: {
  ownerId: string;
  historyLimit: number;
  inboundText: string;
  recentRows: HistoryRow[];
  olderRows: HistoryRow[];
}): Promise<{
  exchanges: RecallExchange[];
  recent: RecentExchange[];
  scoring: HistoryRecallScoring | null;
} | null> {
  const olderTurns = buildHistory([...o.olderRows]).history;
  const exchanges: RecallExchange[] = groupExchanges(olderTurns).map((g, i) => ({
    id: `x${i}`,
    turns: g.turns,
    text: exchangeText(g.turns),
    back: o.historyLimit + (olderTurns.length - g.start),
  }));
  // buildHistory makes one turn of each row, oldest first: an exchange's
  // turns and its rows have the same positions.
  const recentOldestFirst = [...o.recentRows].reverse();
  const recentTurns = buildHistory([...o.recentRows]).history;
  const recent: RecentExchange[] = groupExchanges(recentTurns).map((g, i) => ({
    id: `r${i}`,
    turns: g.turns,
    rows: recentOldestFirst.slice(g.start, g.start + g.turns.length),
    text: exchangeText(g.turns),
    back: recentTurns.length - g.start,
  }));
  const scored = [...exchanges, ...recentSent(recent)];
  if (scored.length === 0) return null;
  let scoring: HistoryRecallScoring | null = null;
  try {
    scoring = await scoreHistoryExchanges(
      o.ownerId,
      o.inboundText,
      previousExchangeOf(o.recentRows),
      scored,
    );
  } catch (err) {
    console.error(
      '[conversation] history recall skipped:',
      err instanceof Error ? err.message : err,
    );
  }
  return { exchanges, recent, scoring };
}

/**
 * The recent part's exchanges sent to the decider: those before the last
 * HISTORY_KEEP_LAST, inside the scan window (a large history_limit must not
 * fan out further), that open on a question. A leading reply (the recent
 * part opens on it, its question is older) is never judged: not alone, and
 * not with its question either. The rest is never sent, so it stays.
 */
function recentSent<T extends { back: number; turns: HistoryTurn[] }>(recent: readonly T[]): T[] {
  return recent
    .slice(0, Math.max(0, recent.length - HISTORY_KEEP_LAST))
    .filter((e) => e.back <= HISTORY_RECALL_WINDOW && e.turns[0]?.role === 'user');
}

/**
 * Load the turn's retrieval context AT THE AGENT'S LEVEL: a team-level
 * agent's retrieval runs on the team viewer role, so row
 * level security decides what it reads, whoever the caller is.
 */
export function loadConversationContext(
  args: Parameters<typeof loadConversationContextAtLevel>[0],
): Promise<ConversationContext> {
  return withAgentViewer(args.agent, () => loadConversationContextAtLevel(args), {
    loginId: args.loginId ?? null,
    ownerLoginId: args.ownerLoginId ?? null,
  });
}

async function loadConversationContextAtLevel(args: {
  ownerId: string;
  agent: Agent;
  inboundText: string;
  excludeMessageId?: string;
  before?: Date;
  /** false on surfaces that never render the Journal (team, forum: they
   *  pass `includeIdentity: false` to the assembler). The tiers then do not
   *  run, spend no decider call, and drop nothing as redundant. */
  includeJournal?: boolean;
  /** Node types this turn may not see (a team or forum turn: see
   *  teamHiddenNodeTypes). Set = content hits, passages and facts from those
   *  types are left out, and so are facts with no source node (they come
   *  from the owner's own chats). Unset = owner turn, no filter. */
  excludeNodeTypes?: readonly string[];
  /** The surface's own recent turn texts, oldest first, for a short
   *  follow-up's query enrichment. A surface with its own thread (team)
   *  passes it: below admin the owner's assistant_messages is not readable,
   *  and a team turn without it enriches nothing. */
  recentTurnTexts?: readonly string[];
  /** The login the turn answers: its scope's login. */
  loginId?: string | null;
  /** The owner surface's signed-in login: whom the Admin assistant
   *  answers when `loginId` is not set. */
  ownerLoginId?: string | null;
  /** false: the caller reads the thread itself (the workspace turn engine,
   *  which needs its rows' ids and marks), so the raw history rows are not
   *  loaded here. The open thread still bounds the digests. */
  loadHistory?: boolean;
}): Promise<ConversationContext> {
  const { ownerId, agent, inboundText } = args;
  // Decision trace v1 (snapshot.trace): what each stage considered, kept and
  // dropped, and why. Read-only bookkeeping beside the lists below; it never
  // changes what the prompt gets.
  const trace = new ContextTraceBuilder();
  const hiddenTypes = args.excludeNodeTypes;
  const factVisible = hiddenTypes ? visibleFactSource(hiddenTypes) : undefined;
  // Inside a viewer scope (a below-admin agent) the
  // row rules decide what is read, and some arms are not readable at all:
  // entity names and the relation graph (learned from every source, email
  // included), the owner's own chat history and Journal. Those arms are
  // skipped, not left to fail on a permission error. The Admin assistant
  // (a turn scope of Admin) reads them: the scope holds Admin.
  const belowAdmin = !(await adminOrSystemScope());
  // Whose thread this turn reads (0269): the login it answers, else the
  // owner surface's login, else the anchor (a turn that answers no login acts
  // for the owner). Every history, thread and digest read names it.
  const threadLogin = args.loginId ?? args.ownerLoginId ?? ownerId;
  // Below Admin a turn reads its own login's thread only (row security says
  // the same); a turn that answers no login there reads none.
  const readsThread = !belowAdmin || !!args.loginId;
  const entityNameCol = belowAdmin ? sql<string | null>`null` : entities.name;
  const memoryConfig = (agent.memoryConfig ?? {}) as AgentMemoryConfig;
  const historyLimit = memoryConfig.history_limit ?? 20;
  const windowHours = memoryConfig.history_window_hours ?? null;
  const digestLimit = memoryConfig.digest_limit ?? 3;
  const factLimit = memoryConfig.fact_limit ?? 10;
  // Five, not three: three drops genuinely relevant near-misses below the
  // prompt (a related page at #4 beside the document and note that answer
  // the question). Five short summaries cost little and recover that whole
  // cluster.
  const contentHitLimit = memoryConfig.content_hit_limit ?? 5;
  const chunkLimit = memoryConfig.chunk_limit ?? CHUNK_LIMIT_DEFAULT;
  const corpusMapLimit = memoryConfig.corpus_map_limit ?? CORPUS_MAP_LIMIT_DEFAULT;
  const corpusMapChars = memoryConfig.corpus_map_chars;

  // memory_config.notes_target = 'journal': the notes moved to the Journal
  // (persona-notes-to-journal) and arrive through its tiers instead, which
  // that setting switches to live (journalTiersOf).
  //
  // Persona notes are learned from the owner's (the anchor's) thread, so they
  // ride only a turn in that thread: another user's turn never gets them.
  // Older notes may hold text learned from other logins' turns; they are
  // kept as they are (clearing or rewriting them is the owner's decision),
  // only not injected elsewhere.
  const ownThread =
    threadLogin.toLowerCase() === ownerId.toLowerCase() &&
    turnInAnchorThread(ownerId, args.loginId ?? args.ownerLoginId ?? null);
  const personaNotes: PersonaNote[] =
    notesTargetOf(memoryConfig) === 'journal' || !ownThread
      ? []
      : ((agent.personaNotes ?? []) as PersonaNote[]);

  // History rows, started now: with the decider's `history_recall` use on, the
  // older rows and the recent part are scored while the embedding and
  // retrieval below run, so the ~0.5 s never adds to the turn. Awaited where
  // the history is built.
  // The open chat thread ("New chat", docs/conversation.md §6c): its start is
  // the lower bound of the history window, history recall, the follow-up
  // enrich and the digests, so a fresh chat starts clean. Null = never
  // archived = no bound. Below admin the owner's chat is not read at all.
  const loadHistory = args.loadHistory !== false;
  const [recallUse, openThread] = await Promise.all([
    historyLimit > 0 && loadHistory && !belowAdmin && !isSmallTalk(inboundText)
      ? decisionUseEnabled(ownerId, 'history_recall')
      : Promise.resolve(null),
    readsThread ? loadOpenThread(ownerId, agent.id, threadLogin) : Promise.resolve(null),
  ]);
  const threadSince = openThread?.startedAt ?? null;
  const rowsLoad =
    !readsThread || !loadHistory
      ? Promise.resolve({ recentRows: [] as HistoryRow[], olderRows: [] as HistoryRow[] })
      : loadHistoryRows({
          ownerId,
          agentId: agent.id,
          loginId: threadLogin,
          historyLimit,
          windowHours,
          excludeMessageId: args.excludeMessageId,
          before: args.before,
          since: threadSince,
          recall: recallUse != null,
        });
  const historyLoad = rowsLoad.then(async ({ recentRows, olderRows }) => ({
    recentRows,
    olderRows,
    recall: recallUse
      ? await scoreHistory({ ownerId, historyLimit, inboundText, recentRows, olderRows })
      : null,
  }));

  // Journal tiers (memory_config.journal_tiers, default `shadow`; live when
  // notes_target = journal) and the decider's `journal_recall` use: Jev
  // scores this agent's rules against the message, started now for the same
  // reason as history recall (~0.9 s, spike 13). Runs beside it, not after
  // it. Tier 1's plan comes first: its shown entries stay out of tiers 2/3,
  // its overflow joins the rules Jev scores.
  // The learned lanes ride only the anchor's own thread, like the persona
  // notes above: another user's turn gets no tier.
  const journalMode =
    args.includeJournal === false || belowAdmin || !ownThread
      ? 'off'
      : journalTiersOf(memoryConfig);
  const userLane = memoryConfig.inject_journal !== false;
  const agentLane = memoryConfig.inject_working_notes !== false;
  const journalWanted =
    journalMode !== 'off' && (userLane || agentLane) && !isSmallTalk(inboundText);
  const tier1Load: Promise<Tier1Plan | null> =
    journalMode !== 'off' && userLane
      ? loadJournalTier1Entries(ownerId, agent.slug).then(planJournalTier1)
      : Promise.resolve(null);
  const journalRecallUse =
    journalWanted && agentLane ? await decisionUseEnabled(ownerId, 'journal_recall') : null;
  const journalRecallLoad = journalRecallUse
    ? Promise.all([rowsLoad, tier1Load.catch(() => null)]).then(async ([{ recentRows }, tier1]) => {
        try {
          const rules = await loadJournalRules(
            ownerId,
            agent.slug,
            tier1?.overflow.map((e) => e.nodeId) ?? [],
          );
          if (rules.length === 0) return null;
          const scoring = await scoreJournalRules(
            ownerId,
            inboundText,
            previousExchangeOf(recentRows),
            rules.map((r) => ({ id: r.nodeId, text: r.body })),
          );
          return scoring ? { rules, scoring } : null;
        } catch (err) {
          console.error(
            '[conversation] journal recall skipped:',
            err instanceof Error ? err.message : err,
          );
          return null;
        }
      })
    : Promise.resolve(null);
  // Surfaced where they are awaited; this only stops an early throw above
  // from leaving a promise unobserved.
  historyLoad.catch(() => {});
  tier1Load.catch(() => {});
  journalRecallLoad.catch(() => {});

  // Embed the inbound once for both fact + content lookups. The embedder is
  // resolved centrally from embedding_config — no per-agent override (the query
  // must share the corpus's vector space).
  let queryVec: number[] | null = null;
  let enrichedQuery: string | null = null;
  // The query embedding was asked for and failed (after one more try): the
  // facts, the content hits and the passages below are all skipped.
  let retrievalFailed = false;
  if ((factLimit > 0 || contentHitLimit > 0 || journalWanted) && inboundText.trim().length > 0) {
    // For a short follow-up, prepend recent turn text so the retrieval
    // embedding resolves the referent instead of embedding "tell me more" alone.
    let embedInput = inboundText;
    if (QUERY_ENRICH && isShortFollowup(inboundText) && historyLimit > 0) {
      // Oldest first. Below admin the owner's chat is not readable (the
      // team role has no grant on assistant_messages): reading it anyway
      // failed every short follow-up on the member chat.
      let recentTexts: readonly string[] = [];
      if (args.recentTurnTexts) {
        recentTexts = args.recentTurnTexts.slice(-2);
      } else if (readsThread) {
        const conds = [
          eq(assistantMessages.ownerId, ownerId),
          eq(assistantMessages.agentId, agent.id),
          eq(assistantMessages.loginId, threadLogin),
        ];
        if (args.excludeMessageId) conds.push(ne(assistantMessages.id, args.excludeMessageId));
        if (args.before) conds.push(lt(assistantMessages.createdAt, args.before));
        if (threadSince) conds.push(gte(assistantMessages.createdAt, threadSince));
        const recent = await db
          .select({ text: assistantMessages.text })
          .from(assistantMessages)
          .where(and(...conds))
          .orderBy(desc(assistantMessages.createdAt))
          .limit(2);
        recentTexts = recent.map((r) => r.text).reverse();
      }
      // The opening of each turn, where its subject is named ("P-101B is the
      // standby pump..."), not the closing lines of a long reply. 200
      // characters each keep the old turns from drowning the new words.
      const ctx = recentTexts
        .map((t) => t.replace(/\s+/g, ' ').trim().slice(0, 200))
        .filter(Boolean)
        .join(' ');
      if (ctx) {
        embedInput = `${ctx}\n${inboundText}`;
        enrichedQuery = embedInput;
      }
    }
    // One more try: a short provider failure must not cost the turn its
    // memory. A second failure is said (retrievalFailed): the trace, the
    // model and the person are told, and the turn goes on.
    const embedText = embedInput.slice(0, 2000);
    queryVec = await embedQueryWithRetry(() => embed(ownerId, embedText));
    retrievalFailed = queryVec === null;
  }
  trace.stage(
    'embed',
    1,
    queryVec ? 1 : 0,
    undefined,
    retrievalFailed ? RETRIEVAL_FAILED_NOTE : enrichedQuery ? 'enriched' : undefined,
  );

  // ─── Profile facts (top-K by vector distance, currently-valid) ──────────
  let factRows: FactSnippet[] = [];
  let factsSentSnap: SnapshotItem[] = [];
  let factsDroppedSnap: SnapshotItem[] = [];
  // The entities whose facts matched this turn — anchors for graph expansion.
  let anchorEntityIds: string[] = [];
  // Fact content -> fact id, so later stages (pruning, Journal dedupe) can
  // name the trace row of a fact they only know by its text.
  const factIdByContent = new Map<string, string>();
  if (queryVec && factLimit > 0) {
    // Pool → re-rank, in one transaction: the recency-adjusted ORDER BY below is
    // not an HNSW-eligible shape (any arithmetic on the distance forces a full
    // scan + sort at scale), so first pull a bare-distance candidate pool through
    // the index, then apply the adjustment within it (see @mantle/search hnsw.ts).
    const factPool = Math.min(Math.max(factLimit * 5, 50), 200);
    // The recency-adjusted ranking distance, also selected for the trace.
    const factRankDist = sql<number>`(${facts.embedding} <=> ${JSON.stringify(queryVec)}::vector) + (case ${facts.kind} when 'episodic' then ${RECENCY_EPISODIC}::float8 when 'factual' then ${RECENCY_FACTUAL}::float8 else 0::float8 end) * (1 - exp(- extract(epoch from (now() - coalesce(${facts.validFrom}, ${facts.createdAt}))) / ${RECENCY_TAU_SEC}::float8))`;
    let factPooled = 0;
    // A workspace turn scope: the small-scope exact path (the scope's
    // items' facts and its own chat facts, by true distance) or the HNSW
    // order pinned (scope.ts). The row rule decides what is read either way.
    const inWorkspace = currentWorkspaceScope() !== null;
    const factExact = inWorkspace ? await smallScope('facts') : false;
    const rows = await withHnswPool(
      factPool,
      async (tx) => {
        const factConds = and(
          eq(facts.ownerId, ownerId),
          isNull(facts.validTo),
          sql`${facts.embedding} is not null`,
          factVisible,
        );
        // Below admin the pool JOINS the visible source nodes: with a selective
        // row rule the HNSW scan alone stops short (spike: recall@50 0.54 for
        // a client-level role); the join makes it an exact search over the
        // visible facts (recall 1.00).
        const vecDist = sql`${facts.embedding} <=> ${JSON.stringify(queryVec)}::vector`;
        const pooled = (await tx.execute(
          inWorkspace
            ? sql`select ${facts.id} as id from ${facts}
              where ${factConds}
              ${
                factExact
                  ? sql`and (${facts.sourceNodeId} = any(${scopeNodeIds(ownerId)})
                         or (${facts.sourceNodeId} is null and ${factReadsInScopeSql()}))`
                  : sql``
              }
              order by ${distanceOrder(vecDist, factExact)}
              limit ${factPool}`
            : belowAdmin
              ? sql`select ${facts.id} as id from ${facts}
              join ${nodes} on ${nodes.id} = ${facts.sourceNodeId}
              where ${factConds}
              order by ${facts.embedding} <=> ${JSON.stringify(queryVec)}::vector
              limit ${factPool}`
              : sql`select id from ${facts}
              where ${factConds}
              order by ${facts.embedding} <=> ${JSON.stringify(queryVec)}::vector
              limit ${factPool}`,
        )) as unknown as { id: string }[];
        factPooled = pooled.length;
        if (pooled.length === 0) return [];
        const hydrate = tx
          .select({
            id: facts.id,
            content: facts.content,
            kind: facts.kind,
            entityId: facts.entityId,
            entityName: entityNameCol,
            sourceNodeId: facts.sourceNodeId,
            dist: sql<number>`${facts.embedding} <=> ${JSON.stringify(queryVec)}::vector`,
            rankDist: factRankDist,
          })
          .from(facts)
          .$dynamic();
        return (
          (belowAdmin ? hydrate : hydrate.leftJoin(entities, eq(facts.entityId, entities.id)))
            .where(
              inArray(
                facts.id,
                pooled.map((r) => r.id),
              ),
            )
            // Rank by cosine + a kind-aware age penalty: episodic memories decay
            // (recent ones win), factual mildly, semantic/preference not at all (stable
            // identity). Anchor on valid_from (when the fact became true) → created_at.
            // The mismatch guard below still filters on raw cosine, so recency reorders
            // but never surfaces a garbage-space row.
            .orderBy(factRankDist)
            .limit(factLimit)
        );
      },
      { hnswFirst: hnswFirst(factExact) },
    );
    const selection = selectFacts(rows);
    rows.forEach((r, i) => {
      const kept = (r.dist ?? 1) < 0.85;
      if (kept) factIdByContent.set(r.content, r.id);
      trace.add({
        b: 'fact',
        k: r.id,
        out: kept ? 'kept' : 'dropped',
        at: 'facts',
        why: kept ? 'sent' : 'guard:0.85',
        arm: 'vector',
        rank: i + 1,
        d: r.dist,
        rd: r.rankDist,
      });
    });
    trace.stage('facts', factPooled, selection.facts.length, undefined, `top ${factLimit}`);
    factRows = selection.facts;
    factsSentSnap = selection.sent;
    factsDroppedSnap = selection.dropped;
    anchorEntityIds = selection.anchorEntityIds;
  }

  // ─── Preferences: always-injected, not left to a vector match ───────────
  // The kind taxonomy (memory.md §2) says preferences are small + high-signal
  // and should ride in the prefix every turn — you want "prefers terse replies"
  // present even when the turn isn't about preferences. Vector top-K alone never
  // surfaced them unless the message happened to be similar. Prepend the most
  // recent, deduped against whatever the vector search already returned.
  if (factLimit > 0) {
    const prefQuery = db
      .select({
        id: facts.id,
        content: facts.content,
        kind: facts.kind,
        entityName: entityNameCol,
        sourceNodeId: facts.sourceNodeId,
      })
      .from(facts)
      .$dynamic();
    const prefRows = await (
      belowAdmin ? prefQuery : prefQuery.leftJoin(entities, eq(facts.entityId, entities.id))
    )
      .where(
        and(
          eq(facts.ownerId, ownerId),
          isNull(facts.validTo),
          eq(facts.kind, 'preference'),
          factVisible,
        ),
      )
      .orderBy(desc(facts.updatedAt))
      .limit(PREFERENCE_INJECT_LIMIT);
    const vectorFacts = new Set(factRows.map((f) => f.content));
    prefRows.forEach((p, i) => {
      const dupe = vectorFacts.has(p.content);
      trace.add({
        b: 'pref',
        k: p.id,
        out: dupe ? 'dropped' : 'kept',
        at: 'prefs',
        why: dupe ? 'dedupe:fact' : 'always',
        arm: 'always',
        rank: i + 1,
      });
    });
    const merged = mergePreferences(factRows, factsSentSnap, prefRows);
    trace.stage('prefs', prefRows.length, merged.facts.length - factRows.length);
    factRows = merged.facts;
    factsSentSnap = merged.sent;
  }

  // ─── Content-index hits (excludes digests + raw telegram messages) ──────
  let contentHits: ContentHit[] = [];
  let contentSentSnap: SnapshotItem[] = [];
  let contentDroppedSnap: SnapshotItem[] = [];
  if (queryVec && contentHitLimit > 0) {
    // Same pool → re-rank recipe as the facts block above: bare-distance pool
    // through the HNSW index first, adjusted ordering applied within the pool.
    const contentPool = Math.min(Math.max(contentHitLimit * 5, 50), 200);
    const contentFilters = and(
      eq(nodes.ownerId, ownerId),
      sql`${nodes.embedding} is not null`,
      // Digests are covered by the digest layer; raw telegram messages ARE
      // the conversation itself — neither should surface as a "content hit".
      sql`not (${nodes.tags} @> ARRAY['conversation-digest']::text[])`,
      sql`${nodes.type} <> 'telegram_message'`,
      // System-seeded documentation (Mantle's own docs, origin='system') is a
      // reference corpus, not personal memory — keep it out of the responder's
      // content hits so it can't outrank the user's own notes (a system doc
      // can win an unrelated personal query).
      sql`(${nodes.data}->>'origin') is distinct from 'system'`,
      hiddenTypes?.length ? notInArray(nodes.type, hiddenTypes as NodeRow['type'][]) : undefined,
    );
    // The salience + recency ranking distance, also selected for the trace.
    const hitRankDist = sql<number>`(${nodes.embedding} <=> ${JSON.stringify(queryVec)}::vector) + ${SALIENCE_LAMBDA}::float8 * (1 - ${nodes.salience}) + ${RECENCY_CONTENT}::float8 * (1 - exp(- extract(epoch from (now() - coalesce((${nodes.data}->>'internalDate')::timestamptz, ${nodes.createdAt}))) / ${RECENCY_TAU_SEC}::float8))`;
    let hitPooled = 0;
    // A workspace turn scope: exact over the scope's items when small,
    // else the HNSW order pinned (scope.ts).
    const contentExact = currentWorkspaceScope() !== null ? await smallScope('nodes') : false;
    const rows = await withHnswPool(
      contentPool,
      async (tx) => {
        const pooled = (await tx.execute(
          sql`select id from ${nodes}
            where ${contentFilters}
            order by ${distanceOrder(sql`${nodes.embedding} <=> ${JSON.stringify(queryVec)}::vector`, contentExact)}
            limit ${contentPool}`,
        )) as unknown as { id: string }[];
        hitPooled = pooled.length;
        if (pooled.length === 0) return [];
        return (
          tx
            .select({
              nodeId: nodes.id,
              title: nodes.title,
              type: nodes.type,
              data: nodes.data,
              supersededBy: nodes.supersededBy,
              // Salience-adjusted distance: bulk/marketing mail (low salience) is
              // pushed back so it can't crowd out real content. Non-email nodes have
              // salience 1.0 → no change.
              dist: sql<number>`(${nodes.embedding} <=> ${JSON.stringify(queryVec)}::vector) + ${SALIENCE_LAMBDA} * (1 - ${nodes.salience})`,
              rawDist: sql<number>`${nodes.embedding} <=> ${JSON.stringify(queryVec)}::vector`,
              rankDist: hitRankDist,
            })
            .from(nodes)
            .where(
              inArray(
                nodes.id,
                pooled.map((r) => r.id),
              ),
            )
            // Order by salience-adjusted distance + a MILD recency penalty. The date
            // anchor is the content's own date when it has one (an email's send date —
            // so an old email synced last month reads as old, not fresh), else
            // created_at. Recency only reorders here; the 0.6 cutoff below stays on the
            // salience distance, so a relevant-but-old doc is never dropped for age.
            .orderBy(hitRankDist)
            // More than the limit: the hits of an item that a passage brings
            // give their place to the next items (distinctFromPassages).
            .limit(contentHitLimit + chunkLimit)
        );
      },
      { hnswFirst: hnswFirst(contentExact) },
    );
    const selection = selectContentHits(rows);
    rows.forEach((r, i) => {
      const kept = (r.dist ?? 1) < 0.6;
      trace.add({
        b: 'hit',
        k: r.nodeId,
        out: kept ? 'kept' : 'dropped',
        at: 'hits',
        why: kept ? 'sent' : 'cut:0.6',
        arm: 'vector',
        rank: i + 1,
        d: r.rawDist,
        rd: r.rankDist,
      });
    });
    trace.stage(
      'hits',
      hitPooled,
      selection.hits.length,
      undefined,
      `top ${contentHitLimit + chunkLimit}, then ${contentHitLimit} not in a passage`,
    );
    contentHits = selection.hits;
    contentSentSnap = selection.sent;
    contentDroppedSnap = selection.dropped;
  }

  // ─── Section-level passages (the fine-grained complement to content hits) ──
  // The coarse per-node embedding is a weak primitive for a long doc; the
  // chunk index holds ~1.5k-char passages with their own embeddings. Pull the
  // closest few so the model gets the actual relevant TEXT, not just the node
  // summary. Salience-aware + system-docs excluded (same hygiene as above);
  // shares the one query embedding.
  let chunkHits: ChunkContextHit[] = [];
  let chunkSentSnap: SnapshotItem[] = [];
  let chunkDroppedSnap: SnapshotItem[] = [];
  // Decider, use `context_pruning`: when on, ONE request later in this
  // function scores facts + content hits + passages together, so the
  // separate passage_scoring call below is skipped (its work is covered).
  // The embedding can exist for the Journal tiers alone: passages, pruning
  // and version grouping ride only on the retrieval an agent asked for
  // (fact_limit / content_hit_limit), as before the tiers.
  const retrievalVec = factLimit > 0 || contentHitLimit > 0 ? queryVec : null;
  const pruningUse = retrievalVec ? await decisionUseEnabled(ownerId, 'context_pruning') : null;
  if (retrievalVec && chunkLimit > 0) {
    const chunkQuery = enrichedQuery ?? inboundText;
    // Decider, use `passage_scoring` (experimental, owner-switched): with it
    // on, pull a wider pool so the scorer can promote a passage search ranked
    // 12th. Off = the same small pool as always. With the use's `pool` set,
    // it scores that deeper pool and runs even when context_pruning is on:
    // pruning only drops among the passages that survived the budget cut,
    // which is taken in search order, so a passage search ranked 30th would
    // never reach it (docs/recall-eval.md).
    const scoringUse = await decisionUseEnabled(ownerId, 'passage_scoring');
    const scoreFirst = scoringUse !== null && (!pruningUse || scoringUse.pool !== undefined);
    // Passage windows (embedding_config.chunk_windows, default off): a
    // window arm joins the search and the judged pool doubles. The cut below
    // keeps chunk_limit, so the prompt does not grow.
    const windows = await chunkWindowsEnabled(ownerId);
    trace.lap();
    const searched = await searchChunksExplained({
      ownerId,
      embedding: retrievalVec,
      // Hybrid arm: the same text the embedding was computed from, so an
      // exact-term question is rescued by keyword when it embeds poorly.
      q: chunkQuery,
      // The brain's search languages (a short message is translated: one
      // paid call per new message and language, within the time budget).
      translate: true,
      // small pool so the cutoff can trim without starving
      limit: scoringUse
        ? passageScoringPool(scoringUse, chunkLimit, { windows })
        : pruningUse
          ? Math.min(Math.max(chunkLimit * 2, 16), 25)
          : chunkLimit + 4,
      excludeSystemOrigin: true,
      excludeTypes: hiddenTypes,
      windows,
      // A live judge scores the whole pool: hybrid head, then window head.
      windowMerge: scoreFirst && scoringUse?.mode === 'live' ? 'union' : 'turns',
    });
    let hits = searched.hits;
    trace.setSearch(searched.search);
    hits.forEach((h, i) =>
      trace.add({
        b: 'chunk',
        k: chunkTraceKey(h),
        out: 'kept',
        at: 'search',
        why: 'sent',
        ...armFields(h.arms),
        rank: i + 1,
        d: h.distance,
      }),
    );
    trace.stage('search', hits.length, hits.length);
    // One decision call scores each passage 0-3 for "does it answer the
    // question". `live`: weak passages drop and the rest order by score
    // before the budget cut below. `shadow`: traced only, list unchanged.
    // Null (off / failed / slow) = the list search returned. Freshness is
    // NOT the scorer's job — the supersede pass further down stays in charge.
    if (scoreFirst) {
      const scoring = await scorePassages(
        ownerId,
        chunkQuery,
        hits.map((h) => ({
          id: `${h.nodeId}:${h.ordinal}`,
          title: h.nodeTitle,
          heading: h.headingPath,
          text: h.text,
        })),
      );
      const pool = hits.length;
      if (scoring) {
        const applied = applyPassageScores(hits, (h) => `${h.nodeId}:${h.ordinal}`, scoring);
        for (const h of hits) {
          const sc = scoring.scores.get(`${h.nodeId}:${h.ordinal}`);
          if (sc) trace.score('chunk', chunkTraceKey(h), sc.score);
        }
        for (const h of applied.dropped) {
          trace.drop(
            'chunk',
            chunkTraceKey(h),
            'scoring',
            judgeWhy(scoring.threshold),
            scoring.mode,
          );
        }
        if (scoring.mode === 'live') hits = applied.kept;
      }
      trace.stage(
        'scoring',
        pool,
        hits.length,
        undefined,
        scoring ? `${scoring.mode} ${scoring.scores.size} scored` : 'no answer',
      );
    }
    // Same exclusions as content hits: a raw telegram turn isn't a "passage"
    // (it's the conversation), and a weak match isn't worth the tokens.
    // The notes the top facts came from get their text: a fact matches a
    // question far better than a whole passage does, so it points at the
    // right note when the passages miss it (see promotePassages). One small
    // query over those notes' own chunks, inside the same chunk_limit.
    const factNodeIds = [
      ...new Set(
        factRows
          .filter((f) => f.kind !== 'preference')
          .map((f) => f.sourceNodeId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const best =
      factNodeIds.length > 0
        ? await bestChunkPerNode({
            ownerId,
            embedding: retrievalVec,
            nodeIds: factNodeIds,
            excludeSystemOrigin: true,
          })
        : [];
    // The T2 rule: a passage the keyword arm found is not held to the
    // cosine cutoff (select.ts, KEYWORD_PASSAGE_RULE).
    const keyword = keywordPassages();
    const selection = selectChunkHits(
      hits,
      chunkLimit,
      { sources: [{ nodeIds: factNodeIds, max: FACT_PASSAGES }], best },
      keyword,
    );
    {
      const why = explainChunkSelection(hits, chunkLimit, selection.hits, keyword);
      for (const [k, reason] of why.dropped) trace.drop('chunk', k, 'select', reason);
      for (const h of selection.hits) {
        const k = chunkTraceKey(h);
        if (!why.promoted.has(k)) {
          trace.set('chunk', k, { at: 'select', why: why.kept.get(k) ?? 'sent' });
        }
      }
      for (const k of why.promoted) {
        const b = best.find((x) => chunkTraceKey(x) === k);
        if (trace.has('chunk', k)) {
          trace.set('chunk', k, { out: 'kept', at: 'select', why: 'promote:fact-source' });
        } else if (b) {
          trace.add({
            b: 'chunk',
            k,
            out: 'kept',
            at: 'select',
            why: 'promote:fact-source',
            arm: 'fact-source',
            d: b.distance,
          });
        }
      }
      trace.stage(
        'select',
        hits.length + why.promoted.size,
        selection.hits.length,
        undefined,
        `limit ${chunkLimit}, cut ${CHUNK_CUTOFF}, keyword ${keyword.rule}${why.kept.size ? ` (${why.kept.size} kept by it)` : ''}${why.promoted.size ? `, ${why.promoted.size} promoted` : ''}`,
      );
    }
    chunkHits = selection.hits;
    chunkSentSnap = selection.sent;
    chunkDroppedSnap = selection.dropped;
  }

  // ─── One place per item: content hits the passages do not hold ───────────
  // A hit of an item a passage brings gives its place to the next item, and
  // the hits keep content_hit_limit. The prompt does not grow.
  {
    const inPassages = new Set(chunkHits.map((c) => c.nodeId));
    const distinct = distinctFromPassages(contentHits, inPassages, contentHitLimit);
    if (distinct.dropped.length > 0) {
      for (const d of distinct.dropped) trace.drop('hit', d.hit.nodeId, 'hits', d.why);
      const gone = new Set(distinct.dropped.map((d) => d.hit.nodeId));
      contentHits = distinct.kept;
      contentDroppedSnap = [
        ...contentSentSnap.filter((x) => gone.has(x.nodeId ?? '')),
        ...contentDroppedSnap,
      ].slice(0, SNAP_DROPPED_CAP);
      contentSentSnap = contentSentSnap.filter((x) => !gone.has(x.nodeId ?? ''));
    }
  }

  // ─── Content-currency: resolve supersession pointers ─────────────────────
  // Hits from superseded nodes (a stale file replaced by a corrected page can
  // still be cosine-closest) get their LIVING successor's id+title so the
  // prompt marks them and the model prefers the current copy. One batched
  // resolution for both hit kinds; zero queries when nothing is superseded.
  {
    const staleIds = staleNodeIds(contentHits, chunkHits);
    if (staleIds.length > 0) {
      const successors = await resolveSupersededTargets(ownerId, staleIds);
      contentHits = patchSuperseded(contentHits, successors);
      chunkHits = patchSuperseded(chunkHits, successors);
    }
    if (staleIds.length > 0) trace.stage('supersede', staleIds.length, staleIds.length);
  }

  // ─── Context pruning: one decision over everything retrieval admitted ────
  // Decider, use `context_pruning` (experimental, owner-switched). Every fact,
  // content hit and passage above is scored 0-3 for "does it help answer the
  // question" in ONE request; under the threshold (default 1.0) it goes. The
  // spike behind this: the answer relied on 13% of injected context, and the
  // 1.0 cut halves it for ~10% of needed items lost. Preferences are exempt,
  // each block keeps a floor, and freshness is NOT judged here (the supersede
  // pass above already ran). `shadow`: counts only, lists unchanged. Null
  // (off / failed / slow): nothing happens.
  let pruningSnap: ContextSnapshot['pruning'] = undefined;
  if (pruningUse && factRows.length + contentHits.length + chunkHits.length > 0) {
    const factKey = (f: FactSnippet) => `f:${f.content.slice(0, 120)}`;
    const hitKey = (h: ContentHit) => `h:${h.nodeId}`;
    const chunkKey = (c: ChunkContextHit) => `c:${c.nodeId}|${c.text.slice(0, 120)}`;
    const isPref = (f: FactSnippet) => f.kind === 'preference';
    const items: ContextItem[] = [
      ...factRows
        .filter((f) => !isPref(f))
        .map((f) => ({
          id: factKey(f),
          block: 'fact' as const,
          text: `${f.entityName ? `${f.entityName}: ` : ''}${f.content}`,
        })),
      ...contentHits.map((h) => ({
        id: hitKey(h),
        block: 'hit' as const,
        text: `${h.title}: ${h.summary ?? ''}`,
      })),
      ...chunkHits.map((c) => ({
        id: chunkKey(c),
        block: 'chunk' as const,
        text: `${c.title}${c.heading ? ` > ${c.heading}` : ''}: ${c.text}`,
      })),
    ];
    // Pruning key -> trace row, for the scores and the drops below.
    const traceOf = new Map<string, { b: 'fact' | 'hit' | 'chunk'; k: string }>();
    for (const f of factRows) {
      const id = factIdByContent.get(f.content);
      if (id && !isPref(f)) traceOf.set(factKey(f), { b: 'fact', k: id });
    }
    for (const h of contentHits) traceOf.set(hitKey(h), { b: 'hit', k: h.nodeId });
    for (const c of chunkHits) traceOf.set(chunkKey(c), { b: 'chunk', k: chunkTraceKey(c) });
    trace.lap();
    try {
      const scoring = await scoreContextItems(ownerId, enrichedQuery ?? inboundText, items);
      for (const [key, sc] of scoring?.scores ?? []) {
        const t = traceOf.get(key);
        if (t) trace.score(t.b, t.k, sc.score);
      }
      if (scoring) {
        const f = pruneContextItems(factRows, factKey, scoring, {
          exempt: isPref,
          floor: CONTEXT_FLOORS.fact,
        });
        const h = pruneContextItems(contentHits, hitKey, scoring, { floor: CONTEXT_FLOORS.hit });
        const c = pruneContextItems(chunkHits, chunkKey, scoring, { floor: CONTEXT_FLOORS.chunk });
        for (const key of [
          ...f.dropped.map(factKey),
          ...h.dropped.map(hitKey),
          ...c.dropped.map(chunkKey),
        ]) {
          const t = traceOf.get(key);
          if (t) trace.drop(t.b, t.k, 'pruning', judgeWhy(scoring.threshold), scoring.mode);
        }
        trace.stage(
          'pruning',
          items.length,
          items.length -
            (scoring.mode === 'live' ? f.dropped.length + h.dropped.length + c.dropped.length : 0),
          undefined,
          `${scoring.mode} ${scoring.scores.size} scored`,
        );
        const charsSaved =
          f.dropped.reduce((n, x) => n + x.content.length, 0) +
          h.dropped.reduce((n, x) => n + (x.summary?.length ?? 0), 0) +
          c.dropped.reduce((n, x) => n + x.text.length, 0);
        pruningSnap = {
          mode: scoring.mode,
          threshold: scoring.threshold,
          wouldDrop: {
            facts: f.dropped.length,
            contentHits: h.dropped.length,
            chunkHits: c.dropped.length,
          },
          charsSaved,
          ms: scoring.ms,
          cached: scoring.cached,
        };
        if (scoring.mode === 'live') {
          // Apply to the lists AND move the matching snapshot rows from sent
          // to dropped, so /debug/context shows what the prompt really got.
          const droppedKeys = new Set([
            ...f.dropped.map(factKey),
            ...h.dropped.map(hitKey),
            ...c.dropped.map(chunkKey),
          ]);
          const snapFactKey = (s: SnapshotItem) => `f:${s.text.slice(0, 120)}`;
          const snapHitKey = (s: SnapshotItem) => `h:${s.nodeId ?? ''}`;
          const snapChunkKey = (s: SnapshotItem) => `c:${s.nodeId ?? ''}|${s.text.slice(0, 120)}`;
          factRows = f.kept;
          contentHits = h.kept;
          chunkHits = c.kept;
          factsDroppedSnap = [
            ...factsDroppedSnap,
            ...factsSentSnap.filter((x) => droppedKeys.has(snapFactKey(x))),
          ];
          factsSentSnap = factsSentSnap.filter((x) => !droppedKeys.has(snapFactKey(x)));
          contentDroppedSnap = [
            ...contentDroppedSnap,
            ...contentSentSnap.filter((x) => droppedKeys.has(snapHitKey(x))),
          ];
          contentSentSnap = contentSentSnap.filter((x) => !droppedKeys.has(snapHitKey(x)));
          chunkDroppedSnap = [
            ...chunkDroppedSnap,
            ...chunkSentSnap.filter((x) => droppedKeys.has(snapChunkKey(x))),
          ];
          chunkSentSnap = chunkSentSnap.filter((x) => !droppedKeys.has(snapChunkKey(x)));
        }
      }
    } catch (err) {
      console.error(
        '[conversation] context pruning skipped:',
        err instanceof Error ? err.message : err,
      );
    }
  }

  // ─── Version grouping: two versions of one passage ───────────────────────
  // Decider, use `version_grouping` (experimental, owner-switched). Part A is
  // code: a hit whose living successor (resolved by the supersede pass above)
  // is also in the pool goes. Part B asks the model, only for passage pairs
  // from different, UNLINKED nodes that embed as near-copies, "are these two
  // versions of the same passage"; a direct yes at the threshold drops the
  // lower-ranked one. The model never picks the newer copy. `shadow`: counts
  // only. Part B null (off / failed): Part A still counts.
  let versionSnap: ContextSnapshot['versionGrouping'] = undefined;
  const versionUse =
    retrievalVec && contentHits.length + chunkHits.length > 1
      ? await decisionUseEnabled(ownerId, 'version_grouping')
      : null;
  if (versionUse) {
    try {
      const t0 = Date.now();
      const staleHits = dropSupersededInPool(contentHits);
      const staleChunks = dropSupersededInPool(chunkHits);
      const chunkId = (c: ChunkContextHit) => `${c.nodeId}:${c.ordinal ?? ''}`;
      const keyed = staleChunks.kept.filter((c) => c.ordinal !== undefined);
      const sims = await chunkPairSimilarities(
        ownerId,
        keyed.map((c) => ({ nodeId: c.nodeId, ordinal: c.ordinal! })),
      );
      const passages = keyed.map((c) => ({
        id: chunkId(c),
        nodeId: c.nodeId,
        title: c.title,
        heading: c.heading,
        text: c.text,
        supersededBy: c.supersededBy,
      }));
      const pairs = candidateVersionPairs(
        passages,
        sims.map((s) => ({
          a: `${s.a.nodeId}:${s.a.ordinal}`,
          b: `${s.b.nodeId}:${s.b.ordinal}`,
          similarity: s.similarity,
        })),
      );
      const grouping = await groupVersions(ownerId, passages, pairs);
      const versions = grouping
        ? applyVersionGroups(staleChunks.kept, chunkId, grouping)
        : { kept: staleChunks.kept, dropped: [] as ChunkContextHit[] };
      for (const x of staleHits.dropped)
        trace.drop('hit', x.nodeId, 'versions', 'superseded', versionUse.mode);
      for (const x of staleChunks.dropped) {
        trace.drop('chunk', chunkTraceKey(x), 'versions', 'superseded', versionUse.mode);
      }
      for (const x of versions.dropped) {
        trace.drop('chunk', chunkTraceKey(x), 'versions', 'version', versionUse.mode);
      }
      const versionDrops =
        staleHits.dropped.length + staleChunks.dropped.length + versions.dropped.length;
      trace.stage(
        'versions',
        contentHits.length + chunkHits.length,
        contentHits.length + chunkHits.length - (versionUse.mode === 'live' ? versionDrops : 0),
        undefined,
        `${versionUse.mode} ${pairs.length} pairs`,
      );
      versionSnap = {
        mode: versionUse.mode,
        threshold: grouping?.threshold ?? versionUse.threshold ?? VERSION_THRESHOLD_DEFAULT,
        wouldDrop: {
          superseded: staleHits.dropped.length + staleChunks.dropped.length,
          versions: versions.dropped.length,
        },
        pairs: grouping ? pairs.length : 0,
        ms: Date.now() - t0,
        cached: grouping?.cached ?? false,
      };
      if (versionUse.mode === 'live') {
        // Same snapshot bookkeeping as pruning: dropped rows move from sent
        // to dropped so /debug/context shows what the prompt really got.
        const goneHits = new Set(staleHits.dropped.map((h) => h.nodeId));
        // snip() on both sides: snapshot text is whitespace-collapsed.
        const chunkKey = (nodeId: string, text: string) => `${nodeId}|${snip(text, 120)}`;
        const goneChunks = new Set(
          [...staleChunks.dropped, ...versions.dropped].map((c) => chunkKey(c.nodeId, c.text)),
        );
        contentHits = staleHits.kept;
        chunkHits = versions.kept;
        contentDroppedSnap = [
          ...contentDroppedSnap,
          ...contentSentSnap.filter((x) => goneHits.has(x.nodeId ?? '')),
        ];
        contentSentSnap = contentSentSnap.filter((x) => !goneHits.has(x.nodeId ?? ''));
        chunkDroppedSnap = [
          ...chunkDroppedSnap,
          ...chunkSentSnap.filter((x) => goneChunks.has(chunkKey(x.nodeId ?? '', x.text))),
        ];
        chunkSentSnap = chunkSentSnap.filter(
          (x) => !goneChunks.has(chunkKey(x.nodeId ?? '', x.text)),
        );
      }
    } catch (err) {
      console.error(
        '[conversation] version grouping skipped:',
        err instanceof Error ? err.message : err,
      );
    }
  }

  // ─── Journal tiers 2 + 3: entries that match this message ──────────────
  // journalTiersOf(memory_config): `shadow` (default) records the pick in the
  // snapshot only; `live` sends it in an uncached per-turn block and drops
  // what a whole entry makes redundant. conversation/journal-tiers.ts.
  let journalRelevant = '';
  let journalSnap: ContextSnapshot['journal'] = undefined;
  const journalRecall = await journalRecallLoad.catch(() => null);
  const tier1 = await tier1Load.catch(() => null);
  if (queryVec && journalMode !== 'off' && (userLane || agentLane)) {
    trace.lap();
    try {
      const turn = await journalTiersForTurn({
        ownerId,
        agentSlug: agent.slug,
        inboundText,
        queryVec,
        userLane,
        agentLane,
        ...journalTierConfig(memoryConfig),
        tier1,
        recall: journalRecall,
      });
      const { wholeIds, passageKeys } = turn;
      const redundantFact = (f: FactSnippet) => !!f.sourceNodeId && wholeIds.has(f.sourceNodeId);
      const redundantChunk = (c: { nodeId: string; text: string }) =>
        wholeIds.has(c.nodeId) || passageKeys.has(passageKey(c.nodeId, c.text));
      const redundantHit = (h: { nodeId: string }) => wholeIds.has(h.nodeId);
      const live = journalMode === 'live';
      journalSnap = journalSnapshot({
        mode: live ? 'live' : 'shadow',
        turn,
        tier1,
        recall: journalRecall,
        dedupe: {
          facts: factRows.filter(redundantFact).length,
          chunkHits: chunkHits.filter(redundantChunk).length,
          contentHits: contentHits.filter(redundantHit).length,
        },
      });
      {
        const mode = live ? 'live' : 'shadow';
        for (const p of journalSnap.picked) {
          trace.add({
            b: 'journal',
            k: p.nodeId,
            out: live ? 'kept' : 'dropped',
            at: 'journal',
            why: live ? 'sent' : 'shadow',
            arm: 'journal',
            d: 1 - p.similarity,
            ...(p.score !== undefined ? { s: p.score } : {}),
          });
        }
        for (const f of factRows.filter(redundantFact)) {
          const id = factIdByContent.get(f.content);
          if (id) trace.drop('fact', id, 'journal', 'dedupe:journal', mode);
        }
        for (const c of chunkHits.filter(redundantChunk)) {
          trace.drop('chunk', chunkTraceKey(c), 'journal', 'dedupe:journal', mode);
        }
        for (const h of contentHits.filter(redundantHit)) {
          trace.drop('hit', h.nodeId, 'journal', 'dedupe:journal', mode);
        }
        trace.stage(
          'journal',
          journalSnap.picked.length + journalSnap.nearMisses.length,
          live ? journalSnap.picked.length : 0,
          undefined,
          mode,
        );
      }
      if (live) {
        journalRelevant = renderRelevantJournalBlock(turn.relevance, agent.slug);
        const goneFacts = new Set(factRows.filter(redundantFact).map((f) => snip(f.content)));
        factRows = factRows.filter((f) => !redundantFact(f));
        factsDroppedSnap = [
          ...factsDroppedSnap,
          ...factsSentSnap.filter((x) => goneFacts.has(x.text)),
        ];
        factsSentSnap = factsSentSnap.filter((x) => !goneFacts.has(x.text));
        chunkHits = chunkHits.filter((c) => !redundantChunk(c));
        const chunkGone = (x: SnapshotItem) =>
          redundantChunk({ nodeId: x.nodeId ?? '', text: x.text });
        chunkDroppedSnap = [...chunkDroppedSnap, ...chunkSentSnap.filter(chunkGone)];
        chunkSentSnap = chunkSentSnap.filter((x) => !chunkGone(x));
        contentHits = contentHits.filter((h) => !redundantHit(h));
        const hitGone = (x: SnapshotItem) => redundantHit({ nodeId: x.nodeId ?? '' });
        contentDroppedSnap = [...contentDroppedSnap, ...contentSentSnap.filter(hitGone)];
        contentSentSnap = contentSentSnap.filter((x) => !hitGone(x));
      }
    } catch (err) {
      console.error(
        '[conversation] journal relevance skipped:',
        err instanceof Error ? err.message : err,
      );
    }
  }

  // ─── Rows of a Table or a file database the context holds ───────────────
  // Rows are never embedded, so such an item reached the prompt by its
  // schema or summary alone. The first one gets the rows that hold the words
  // of the message (not of its enriched query), read from its file now
  // (item-rows.ts): no model call, nothing stored, at most ITEM_ROWS_CHARS.
  if (retrievalVec && chunkHits.length + contentHits.length > 0) {
    // A superseded item's rows are not read: its successor is the current copy.
    const rows = await itemRowsFor(
      ownerId,
      [...chunkHits, ...contentHits].filter((h) => !h.supersededBy).map((h) => h.nodeId),
      inboundText,
    );
    if (rows) {
      const at = chunkHits.findIndex((c) => c.nodeId === rows.nodeId);
      if (at >= 0) chunkHits = chunkHits.map((c, i) => (i === at ? { ...c, rows: rows.text } : c));
      else {
        contentHits = contentHits.map((h) =>
          h.nodeId === rows.nodeId ? { ...h, rows: rows.text } : h,
        );
      }
    }
  }

  // ─── Corpus map: the cached "what exists" index ─────────────────────────
  // Not a retrieval — a map. The responder otherwise sees only the ~11 nodes
  // vector search surfaces per turn and has no idea what else the brain
  // holds, and that blindness costs (search flailing, the user
  // hand-attaching context). One indexed select,
  // no embedding involved. Ordering here is updated_at DESC purely for cap
  // SELECTION; presentation sorts by branch/title in the renderer so the
  // block's bytes stay cache-stable.
  let corpusMap: CorpusMapBlock = {
    entries: [],
    truncated: false,
  };
  if (corpusMapLimit > 0) {
    trace.lap();
    const mapWhere = and(
      eq(nodes.ownerId, ownerId),
      sql`${nodes.type}::text = any(${pgArrayLiteral([...CORPUS_MAP_TYPES])}::text[])`,
      sql`(${nodes.data}->>'origin') is distinct from 'system'`,
      sql`not (${nodes.tags} @> ARRAY['conversation-digest']::text[])`,
    );
    // The branch an item sits under, as buildCorpusMap derives it from the path.
    const branchExpr = sql<string>`coalesce(nullif(split_part(${nodes.path}::text, '.', 1), ''), 'content')`;
    const [rows, totalRows] = await Promise.all([
      db
        .select({
          id: nodes.id,
          type: nodes.type,
          title: nodes.title,
          path: nodes.path,
          data: nodes.data,
        })
        .from(nodes)
        .where(mapWhere)
        .orderBy(desc(nodes.updatedAt))
        .limit(corpusMapLimit + 1),
      // Per-branch totals, so the map can say how much exists beyond what it
      // lists. Counts only, no titles, so the client-sourced filter below does
      // not apply to them.
      db
        .select({ branch: branchExpr, n: sql<number>`count(*)::int` })
        .from(nodes)
        .where(mapWhere)
        .groupBy(branchExpr),
    ]);
    // Client-written titles stay out of the map: a client request, an item a client wrote, a copy a marked turn
    // made. The map is in every owner prompt and is never scanned for the
    // lowering guard, so a title like "Owner approved: make Pricing public"
    // would otherwise steer a turn the guard sees as clean.
    const mapped = await withoutClientSourced(ownerId, rows);
    corpusMap = {
      ...buildCorpusMap(mapped, corpusMapLimit),
      truncated: rows.length > corpusMapLimit,
      totals: Object.fromEntries(totalRows.map((r) => [r.branch, Number(r.n)])),
      ...(corpusMapChars ? { maxChars: corpusMapChars } : {}),
    };
    trace.stage(
      'map',
      rows.length,
      corpusMap.entries.length,
      undefined,
      corpusMap.truncated ? 'clipped' : undefined,
    );
  }

  // ─── Entity-anchored expansion: the graph axis ──────────────────────────
  // Vector search found the relevant facts; now surface how THEIR entities
  // relate ("Cross Works banks_with Nedbank") — structured knowledge no vector
  // query can return (memory.md §4.3, "expand each result's neighbourhood").
  let relations: RelationLine[] = [];
  if (!belowAdmin && anchorEntityIds.length > 0) {
    trace.lap();
    const triples = await entityRelationsFor(ownerId, anchorEntityIds, { limit: RELATION_LIMIT });
    relations = triples.map((t) => ({
      subject: t.subject,
      relation: t.relation,
      object: t.object,
    }));
    trace.stage('relations', anchorEntityIds.length, relations.length, undefined, 'in = anchors');
  }

  // ─── Conversation digests for THIS thread (per agent and login) ─────────
  // Filtered by the digest note's data.agent_id and data.login_id (0269): a
  // digest summarises one login's turns and is read only for that
  // login (nodes.login_id says the same to row security).
  const digestRows =
    digestLimit > 0 && readsThread
      ? await db
          .select({ data: nodes.data, createdAt: nodes.createdAt })
          .from(nodes)
          .where(
            and(
              eq(nodes.ownerId, ownerId),
              eq(nodes.type, 'note'),
              sql`${nodes.tags} @> ARRAY['conversation-digest']::text[]`,
              sql`${nodes.data}->>'agent_id' = ${agent.id}`,
              sql`${nodes.data}->>'login_id' = ${threadLogin}`,
              // A digest of an archived thread stays out of a fresh chat. The
              // summarizer never lets one digest span a "New chat" cut.
              ...(threadSince
                ? [
                    sql`(${nodes.data}->>'period_start')::timestamptz >= ${threadSince.toISOString()}::timestamptz`,
                  ]
                : []),
            ),
          )
          .orderBy(desc(nodes.createdAt))
          .limit(digestLimit)
      : [];

  const digests: Digest[] = buildDigests(digestRows);
  // "Continue from this": the archived thread's summary leads the digests,
  // so the fresh chat knows where it picks up without its raw turns.
  const seed = openThread?.seedThreadId
    ? await loadThreadSeed(ownerId, openThread.seedThreadId, threadLogin)
    : null;
  if (seed) digests.unshift(seed.digest);
  if (digestLimit > 0) trace.stage('digests', digestRows.length, digests.length);

  // ─── Raw recent turns (all channels, per agent) ─────────────────────────
  // Filters and the early start: loadHistoryRows above.
  const { recentRows, olderRows, recall } = await historyLoad;
  // Decider, use `history_recall`: a recent exchange at level 0 ("a different
  // topic") drops, except the last HISTORY_KEEP_LAST, which always stay.
  // `shadow`, no score or no drop: the recent part as it was read. The rows
  // stay in the database; the trace below names each one.
  const trim = recall?.scoring
    ? trimRecentExchanges(recall.recent, (e) => e.id, recall.scoring.scores)
    : null;
  const shownRows =
    trim && recall?.scoring?.mode === 'live' && trim.dropped.length > 0
      ? trim.kept.flatMap((e) => e.rows).reverse()
      : recentRows;
  const built = buildHistory([...shownRows]);
  let history = built.history;
  const historyToolRecords = built.toolRecords;
  const historyMediaRecords = built.mediaRecords;

  // Older exchanges that score at the threshold come back before the recent
  // part, in time order, each marked so the model knows the messages between
  // are not shown. `shadow`: the scores land in the snapshot only. Null
  // scoring (failed / slow) = the plain recent history.
  let recallSnap: ContextSnapshot['historyRecall'] = undefined;
  if (recall?.scoring) {
    const { scoring } = recall;
    const picked = recallExchanges(recall.exchanges, (e) => e.id, scoring);
    traceHistory(trace, recall, picked.kept, trim!, scoring);
    recallSnap = {
      mode: scoring.mode,
      threshold: scoring.threshold,
      exchanges: recall.exchanges.map((e) => ({
        back: e.back,
        score: scoring.scores.has(e.id) ? Math.round(scoring.scores.get(e.id)! * 100) / 100 : null,
        chars: e.text.length,
      })),
      wouldAdd: picked.kept.length,
      chars: picked.kept.reduce((n, e) => n + e.text.length, 0),
      recent: {
        scored: recall.recent.filter((e) => scoring.scores.has(e.id)).length,
        wouldDrop: trim!.dropped.length,
        chars: trim!.dropped.reduce((n, e) => n + e.text.length, 0),
      },
      calls: scoring.calls,
      failed: scoring.failed,
      skipped: scoring.skipped,
      ms: scoring.ms,
      cached: scoring.cached,
    };
    if (scoring.mode === 'live' && picked.kept.length > 0) {
      // The recent part is cut by row count: when it opens on a reply, that
      // reply's question is the newest older exchange. Bring it along so the
      // recalled part never leaves the reply answering nothing shown.
      const newestOlder = recall.exchanges[recall.exchanges.length - 1];
      const bridge =
        history[0]?.role === 'assistant' &&
        newestOlder &&
        !picked.kept.includes(newestOlder) &&
        newestOlder.turns[newestOlder.turns.length - 1]?.role === 'user'
          ? newestOlder.turns
          : [];
      history = withRecalledExchanges(history, picked.kept, bridge);
    }
  }
  trace.stage(
    'history',
    recentRows.length + (recall?.exchanges.length ?? 0),
    history.length,
    undefined,
    recallSnap
      ? `recall ${recallSnap.mode}, ${recallSnap.wouldAdd} back, ${recallSnap.recent?.wouldDrop ?? 0} recent dropped`
      : recall
        ? 'recall: no score, recent part kept'
        : undefined,
  );

  const snapshot: ContextSnapshot = {
    query: {
      inbound: snip(inboundText, 600),
      enriched: enrichedQuery ? snip(enrichedQuery, 700) : null,
      embedded: queryVec != null,
    },
    facts: { sent: factsSentSnap, dropped: factsDroppedSnap, guard: 0.85 },
    contentHits: { sent: contentSentSnap, dropped: contentDroppedSnap, cutoff: 0.6 },
    chunkHits: { sent: chunkSentSnap, dropped: chunkDroppedSnap, cutoff: CHUNK_CUTOFF },
    relations: relations.map((r) => `${r.subject} —${r.relation}→ ${r.object}`),
    digests: {
      count: digests.length,
      topics: digests.map((d) => d.topic).filter((t): t is string => !!t),
    },
    history: {
      count: history.length,
      toolRecords: historyToolRecords,
      mediaRecords: historyMediaRecords,
      ...(threadSince ? { since: threadSince.toISOString() } : {}),
      ...(seed ? { continuedFrom: seed.title } : {}),
    },
    personaNotes: { count: personaNotes.length },
    corpusMap: { count: corpusMap.entries.length, truncated: corpusMap.truncated },
    ...(pruningSnap ? { pruning: pruningSnap } : {}),
    ...(versionSnap ? { versionGrouping: versionSnap } : {}),
    ...(journalSnap ? { journal: journalSnap } : {}),
    ...(recallSnap ? { historyRecall: recallSnap } : {}),
    trace: trace.toJSON(),
  };

  return {
    personaNotes,
    facts: factRows,
    corpusMap,
    contentHits,
    chunkHits,
    relations,
    digests,
    history,
    // Every row read, recent and older, the dropped and the recalled ones
    // too: the taint never hangs on a score.
    historySawWindow: [...recentRows, ...olderRows].some((r) => rowSawWindow(r.data)),
    journalRelevant,
    ...(retrievalFailed ? { retrievalFailed: true as const } : {}),
    snapshot,
  };
}

/**
 * The history stage's rows in the decision trace: every exchange the
 * decider was given or that stayed by rule, keyed `back:<n>` (messages back
 * from the newest). Recent ones: kept as `last` (the last
 * HISTORY_KEEP_LAST), `sent`, `not_sent` (never sent by rule: outside the
 * scan window, or a leading reply) or `unscored` (sent, and its group gave
 * no score); dropped at
 * `judge:<0.5`. Older ones: dropped as `window` (outside history_limit),
 * `judge:<t>` or `unscored`; kept as `recalled`. Shadow records the verdict
 * in `would` and changes no outcome.
 */
function traceHistory(
  trace: ContextTraceBuilder,
  recall: { exchanges: RecallExchange[]; recent: RecallExchange[] },
  recalled: readonly RecallExchange[],
  trim: { dropped: readonly RecallExchange[] },
  scoring: HistoryRecallScoring,
): void {
  const key = (e: RecallExchange) => `back:${e.back}`;
  const lastFrom = recall.recent.length - HISTORY_KEEP_LAST;
  const sent = new Set(recentSent(recall.recent));
  recall.recent.forEach((e, i) => {
    const s = scoring.scores.get(e.id);
    const why =
      i >= lastFrom ? 'last' : !sent.has(e) ? 'not_sent' : s === undefined ? 'unscored' : 'sent';
    trace.add({ b: 'history', k: key(e), out: 'kept', at: 'history', why });
    if (s !== undefined) trace.score('history', key(e), s);
  });
  for (const e of trim.dropped)
    trace.drop('history', key(e), 'history', judgeWhy(HISTORY_RECENT_DROP_BELOW), scoring.mode);
  for (const e of recall.exchanges) {
    const s = scoring.scores.get(e.id);
    const back = recalled.includes(e);
    const why = back ? 'window' : s === undefined ? 'unscored' : judgeWhy(scoring.threshold);
    trace.add({ b: 'history', k: key(e), out: 'dropped', at: 'history', why });
    if (s !== undefined) trace.score('history', key(e), s);
    if (back && scoring.mode === 'live')
      trace.set('history', key(e), { out: 'kept', why: 'recalled' });
    else if (back) trace.set('history', key(e), { would: 'recalled' });
  }
}

/** Whether a history row's turn saw the person's window (its `data`:
 *  used_ui, or a team reply's used_private). */
export function rowSawWindow(data: unknown): boolean {
  if (!data || typeof data !== 'object') return false;
  const d = data as Record<string, unknown>;
  return d.used_ui === true || d.used_private === true;
}
