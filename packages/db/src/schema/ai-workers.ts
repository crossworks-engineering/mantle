/**
 * AI Workers — one-shot LLM and media transformation jobs.
 *
 * Sibling to `agents` (which holds conversational reasoners with
 * persona/memory/tool-loops). Workers do one job per invocation and
 * are triggered by system events (a node lands → extractor runs; a
 * timer fires → reflector runs; a voice message arrives → STT runs;
 * an outbound reply is voice-marked → TTS runs).
 *
 * Each kind has its own `params` shape. See the typed exports below;
 * the runtime narrows on `kind` and reads the relevant fields.
 *
 * See migration 0027_ai_workers.sql for the table + backfill.
 */

import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { apiKeys } from './api-keys';

export const aiWorkerKind = pgEnum('ai_worker_kind', [
  'reflector',
  'extractor',
  'summarizer',
  'tts',
  'stt',
  'vision',
  // Documents (PDF) sent NATIVELY to a doc-capable model (Claude/Gemini) —
  // separate from image vision so the operator can run a cheap model for photo
  // describe but a strong one for invoices/statements. See migration 0051.
  'document',
  'image_gen',
  // Embedding is genuinely cross-cutting — used by the extractor (writes),
  // the responder/assistant for semantic-memory retrieval, the recall
  // builtin, MCP search, and the tool-result spill store. Making it a
  // first-class worker gives one canonical pick point instead of a
  // misleading "override" field on the extractor only. See migration
  // 0047 and `resolveEmbeddingModel` in `@mantle/embeddings`.
  'embedding',
  // Live web search via Perplexity Sonar (through OpenRouter). Two tiers so the
  // operator runs a cheap/fast model for everyday lookups (`search`) and a
  // stronger/slower one for hard questions (`search_advanced`). The `web_search`
  // / `web_search_pro` tools resolve their model from these instead of a hidden
  // env var. See migration 0086/0087.
  'search',
  'search_advanced',
  // Narrator — rephrases the live turn "thought trail" status lines into the
  // assistant's warm first-person voice ("Searching your brain for X" → "Let me
  // dig through your notes on X…"). A cheap, fast chat model, fire-and-forget off
  // the turn's critical path. Its system_prompt is the VERBOSITY knob: tune it for
  // a terse phrase, a full sentence, or a short paragraph. Optional; when absent
  // the runtime falls back to the summarizer worker. See migration 0106.
  'narrator',
  // Suggester: proposes ONE follow-up question after a completed assistant turn,
  // rendered as an accept-with-Enter chip above the composer. A cheap, fast chat
  // model, fire-and-forget off the turn's critical path; its system_prompt is the
  // tuning knob (tone/length of the proposed question). Off by default per agent
  // (agents.params.suggest_follow_up). Optional; when absent the runtime falls
  // back to the narrator, then the summarizer. See migration 0142.
  'suggester',
  // Decider: a typed-decision model (TypeSafe Jev via OpenRouter's decisions
  // endpoint). It writes no prose: state + typed questions in, choice / score /
  // yes-no answers with probabilities out, in ~300 ms. Every call site treats
  // it as an OPTIONAL accelerator behind `decide()` in @mantle/decisions — no
  // worker, disabled, or any error → the caller runs its existing path. The
  // manifest seeds it DISABLED and each use inside it ships in `shadow` mode
  // (answer logged, behaviour unchanged) until the owner flips it. See
  // migration 0158 and docs/decisions.md.
  'decider',
  // Translator: the `translate` tool's chat model (text or an item into a
  // language; long texts in parts sized by the model's own limits). Paid work
  // only when someone calls the tool: no trigger starts it. When absent the
  // tool falls back to the summarizer's route. See migration 0389.
  'translator',
  // Scan reader: reads the text of a scanned page, as written, for about half
  // the vision worker's price (an OCR engine: OpenRouter's mistral-ocr on a
  // one-page PDF). It reads every scanned page of a PDF book; a brain with
  // none leaves those pages unread, said so. See migration 0390 and
  // docs/ai-workers.md, "The Scan reader".
  'scan_reader',
  // Reranker: orders the passages a search found by how well each answers
  // the query (a rerank model, OpenRouter's rerank endpoint), after the
  // fused search list and before the context takes its top passages. ON by
  // default (a required manifest worker); an admin disables the row to turn
  // it off. No trigger: it runs only when a search runs. See migration 0405
  // and docs/ai-workers.md, "The Reranker".
  'reranker',
  // DocLang reader: RETIRED (2026-12-10, RETIRED_AI_WORKER_KINDS). It read
  // one page picture into one DocLang document (IBM Granite Docling V2) for
  // the Agent pdf-doclang-read, which is gone: a mixed PDF's .dclg is written
  // from our own read, with no model. The value stays in the type (a
  // Postgres enum value is not dropped, and a row of it stays as it is,
  // unused); no code asks it and no new worker of it is made. See migration
  // 0407 and docs/ai-workers.md, "The DocLang reader (retired)".
  'doclang_reader',
]);

export type AiWorkerKind = (typeof aiWorkerKind.enumValues)[number];

/** The kinds no code asks any more: kept in the type for the rows that have
 *  them, never made new (the ai-workers route and ai_worker_set). */
export const RETIRED_AI_WORKER_KINDS: readonly AiWorkerKind[] = ['doclang_reader'];

/** The kinds a new worker may have: every kind but the retired ones. */
export const NEW_AI_WORKER_KINDS: readonly AiWorkerKind[] = aiWorkerKind.enumValues.filter(
  (k) => !RETIRED_AI_WORKER_KINDS.includes(k),
);

// ─── Per-kind params types ───────────────────────────────────────────
//
// One discriminated union per kind. The runtime reads `params` as the
// right shape after narrowing on `kind`. Adding a new field is a one-
// line change here + the matching UI field; no migration needed
// because `params` is jsonb.

/** Params for `kind='tts'` workers. */
export type TtsParams = {
  /** Voice id. For OpenAI this is one of the published names
   *  (alloy/ash/ballad/cedar/coral/echo/fable/marin/nova/onyx/sage/
   *  shimmer/verse). For xAI it's either a preset (eve/ara/rex/sal/
   *  leo) OR a custom-generated id from the xAI console like
   *  '69smp8rm'. For ElevenLabs it's either a premade voice id or
   *  one of the user's cloned voice ids. For Google it's a name from
   *  GOOGLE_TTS_VOICES. Stored as a free-form string so custom ids
   *  flow through end-to-end; the UI narrows the dropdown to known
   *  voices but accepts arbitrary input for providers that support
   *  it. */
  voice?: string;
  /** Legacy param — model now lives on the worker row's `model` column.
   *  Kept for backward-compat with rows created before the move. */
  model?: 'tts-1' | 'tts-1-hd' | 'gpt-4o-mini-tts';
  /** Playback speed multiplier 0.25–4.0. */
  speed?: number;
  /** Output container — 'opus' for Telegram-native voice notes. */
  format?: 'mp3' | 'opus' | 'aac' | 'flac' | 'wav' | 'pcm';
  /** Free-text style hint passed to gpt-4o-mini-tts ("speak warmly",
   *  "calm and slow"). Older models silently ignore it. */
  instructions?: string;
  /** BCP-47 language hint (e.g. 'en', 'fr', 'pt-BR') or 'auto'.
   *  Forces xAI/Google TTS to speak in that language — required when
   *  a cloned voice should keep its native accent regardless of
   *  what's in the text. OpenAI and ElevenLabs ignore this. */
  language?: string;
};

/** Params for `kind='stt'` workers (speech-to-text). */
export type SttParams = {
  /** Optional ISO-639-1 hint to disambiguate ambiguous audio.
   *  Whisper auto-detects when omitted, which is usually what we want. */
  language?: string;
  /** Hard cap on source duration in seconds. Refuses long clips
   *  before paying for transcription. Default 180 (3 min). */
  max_duration_seconds?: number;
};

/** Params for `kind='vision'` workers (image → text). */
export type VisionParams = {
  /** Prompt template passed alongside the image. Used for "extract
   *  the contents of this whiteboard as markdown" etc. */
  extraction_prompt?: string;
  /** Max output tokens. Vision-LLMs run unbounded otherwise. */
  max_tokens?: number;
};

/** Params for `kind='document'` workers (PDF → text, sent natively). Same
 *  shape as vision: a transcription prompt + an output cap (documents
 *  transcribe in one call, so this should be generous). */
export type DocumentParams = {
  extraction_prompt?: string;
  max_tokens?: number;
  /** Send PDFs to the model natively even when they HAVE a text layer, instead
   *  of trusting `pdf-parse`. Off by default (cheap text path); turn on when
   *  documents are tabular (invoices/statements) and the text layer mangles
   *  columns — the model reads the real layout. Costs one LLM call per PDF. */
  prefer_native?: boolean;
};

/** Params for `kind='scan_reader'` workers: none. The engine is fixed
 *  (OpenRouter's PDF parser `mistral-ocr`, SCAN_READER_ENGINE in
 *  @mantle/runtime), and the worker's model is the text model behind it; the
 *  page goes as a one-page PDF and its text is the parser's. */
export type ScanReaderParams = Record<string, never>;

/** Params for `kind='doclang_reader'` workers (retired: no code asks it):
 *  none. */
export type DoclangReaderParams = Record<string, never>;

/** Params for `kind='reranker'` workers (packages/search rerank.ts). */
export type RerankerParams = {
  /** How many of the search's top passages are reranked (default 30, 5 to
   *  100). The search is asked for at least this many. */
  pool?: number;
  /** Hard ceiling on the rerank call in ms (default 1500, 200 to 3000).
   *  Past it, the search's own order is kept. */
  timeout_ms?: number;
};

/** Params for `kind='image_gen'` workers. */
export type ImageGenParams = {
  /** Output size, provider-specific. '1024x1024' is a safe default. */
  size?: string;
  /** Style hint passed to the provider (e.g. DALL-E 3's 'vivid'/'natural'). */
  style?: string;
  /** Quality tier ('standard' or 'hd' for DALL-E 3). */
  quality?: string;
};

/** Params shared by the LLM-driven one-shot workers. They invoke a chat
 *  model with a system_prompt, so they have temperature + max_tokens
 *  knobs like a regular chat call. */
type ChatLlmParams = {
  temperature?: number;
  max_tokens?: number;
  top_p?: number;
  /** Hugging Face router policy suffix. Appended to the model id at
   *  call time (e.g. 'openai/gpt-oss-120b' becomes 'openai/gpt-oss-
   *  120b:fastest'). Honoured only when the worker's provider is
   *  'huggingface'; other adapters ignore it. Valid values:
   *  'fastest' (lowest latency, default), 'cheapest' (lowest cost),
   *  'preferred' (use account preference list). Leaving blank also
   *  means 'fastest'. */
  huggingface_routing?: 'fastest' | 'cheapest' | 'preferred';
};

/** Params for `kind='reflector'`. The reflector reads recent dialog
 *  and proposes new persona_notes. */
export type ReflectorParams = ChatLlmParams & {
  /** How many recent turns to review per run. Default 50. */
  window_size?: number;
  /** Max notes to append in a single run (defence against runaway). */
  max_notes_per_run?: number;
};

/** Params for `kind='extractor'`. The extractor reads one node and
 *  produces a structured summary + tags + entities. */
export type ExtractorParams = ChatLlmParams & {
  /** Node types this extractor handles. Default: all ingestable kinds. */
  target_types?: string[];
  /** Legacy alias for `target_types` — kept readable for rows backfilled
   *  from the old `agents.memory_config.extract_types`. New code writes
   *  `target_types`; the runtime falls back to this if missing. */
  extract_types?: string[];
  /** Whether to do the fact-extraction pass (in addition to summary +
   *  entity extraction). Defaults to true. */
  extract_facts?: boolean;
  // NOTE: no per-extractor embedding_model. The embedder is the single
  // `embedding_config` row (migration 0061) — the extractor embeds through it.
  /** A pace per node extraction in micro-USD. Once the running trace
   *  cost exceeds this, the remaining facts are DEFERRED to a facts job of
   *  their own with a fresh budget (never dropped: owner decision
   *  2026-11-19). Null or 0 = no pace. */
  extract_cost_cap_micro_usd?: number | null;
  /** Ceiling on embedded images kept per source document, applied AFTER the
   *  dimension/byte/duplicate gate. Blank falls back to
   *  MAX_EMBEDDED_IMAGES_PER_DOC (30), which is right for a mixed personal
   *  corpus and far too low for a screenshot-heavy manual: a 259-screenshot
   *  user guide keeps images 1-30 in reading order and drops the rest as
   *  `over_cap`, so an answer living in the back half is invisible. Raise it
   *  per brain, knowing each kept image costs one vision call. */
  max_embedded_images_per_doc?: number | null;
};

/** Params for `kind='summarizer'`. The summarizer rolls up chat
 *  history into conversation digests. */
export type SummarizerParams = ChatLlmParams & {
  /** Min undigested turns before we attempt to roll up a chat. Legacy
   *  name kept since backfilled rows use this exact key. The effective
   *  value is capped at max(agent history_limit, summarize_batch) so no
   *  turn can age out of the live history window while still undigested. */
  summarize_threshold?: number;
  /** Max turns to include in one digest's LLM call. */
  summarize_batch?: number;
  /** Convenience alias matching the new naming convention. Equivalent
   *  to `summarize_batch`. */
  window_size?: number;
  /** Target length of the resulting summary in tokens. */
  target_length_tokens?: number;
};

/** Params for `kind='narrator'`. The narrator rephrases live status lines into
 *  the assistant's voice. Plain chat knobs — there's no extra state. The verbosity
 *  (phrase vs sentence vs paragraph) is governed by the worker's `system_prompt`
 *  plus `max_tokens` (raise both to let it say more). */
export type NarratorParams = ChatLlmParams;

/** Params for `kind='suggester'`. The suggester proposes one follow-up question
 *  after a turn. Plain chat knobs; the behaviour lives in `system_prompt` plus
 *  `max_tokens` (a suggestion is one short question, so the cap stays tiny). */
export type SuggesterParams = ChatLlmParams;

/** Params for `kind='translator'` (the `translate` tool). The models are ids
 *  on the worker's own provider; each is used only as said here, never as a
 *  second pass over a part that was translated. */
export type TranslatorParams = ChatLlmParams & {
  /** The model a part goes to when the worker's own model fails it (an
   *  error, a refusal, an empty answer, or one cut at the output limit). */
  fallback_model?: string;
  /** The model a call with `quality: 'high'` runs on instead of the
   *  worker's own (terminology or style work the caller asks for). */
  high_model?: string;
  /** Smaller parts than the model's own limits allow (tokens of source
   *  text). Never larger: the model's limits cap it. */
  part_tokens?: number;
};

/** Params for `kind='embedding'`. Deliberately tiny — embedding is a pure
 *  text→vector transformation; there's no system_prompt, no temperature,
 *  no max_tokens, no streaming choice to make. Just the model (which lives
 *  on the row's `model` column) and an optional dimension override for
 *  models that support it (currently only `google/gemini-embedding-2-preview`
 *  via OpenRouter, which honours `output_dimensionality`). */
export type EmbeddingParams = {
  /** Dimension override sent to providers that accept it. Since migration
   *  0060 the DB column is `vector(768)`, so callers MUST keep this at 768 or
   *  re-embed. Setting it to anything else would mismatch the index and crash
   *  inserts. The worker form surfaces a warning to prevent that footgun. */
  output_dimensions?: number;
};

/** Params for `kind='search'` / `kind='search_advanced'` workers (live web
 *  search via Perplexity Sonar through OpenRouter). The model lives on the row's
 *  `model` column; these tune the search itself. */
export type SearchParams = {
  /** Default recency bias when the caller doesn't pass one. Omitted = no bias. */
  recency?: 'day' | 'week' | 'month' | 'year';
  /** Max output tokens for the synthesised answer. */
  max_tokens?: number;
};

/** The decision points a `decider` worker can accelerate. Each is a separate
 *  switch so the owner turns on exactly the experiments they want; a use that
 *  is missing from `uses` is OFF. Adding a use = add it here + implement it
 *  behind `decide()` in @mantle/decisions + document it in docs/decisions.md. */
export type DecisionUse =
  /** Score `search_chunks` / auto-context passages 0-3 for "does this answer
   *  the question" and prune the low ones before they enter the prompt. */
  | 'passage_scoring'
  /** Per responder turn: score every injected context item (facts, content
   *  hits, passages) for relevance to the question in ONE request and drop
   *  the weak ones before the prompt is built. Preferences are exempt. */
  | 'context_pruning'
  /** Group retrieved passages that state the same fact so code can keep the
   *  newest by date. Not implemented yet (needs its own spike first). */
  | 'version_grouping'
  /** Before a responder turn: which delegate (or none) should take this
   *  message. Live = one hint line in the volatile system context; the
   *  responder still decides and the allowlist stays code-enforced. */
  | 'delegation_hint'
  /** Fact reconcile: let a confident ADD skip the chat classifier. */
  | 'fact_add_prefilter'
  /** Per responder turn: score the exchanges older than `history_limit` (up
   *  to 50 messages back) for "does a reply to this message need it"; live =
   *  the ones at the threshold rejoin the history before the recent part. */
  | 'history_recall'
  /** Per responder turn: score the Journal's agent-lane rules (lessons,
   *  expectations) for "must a reply to this message follow it"; live = the
   *  ones at the threshold are Journal tier 2's agent lane instead of the
   *  embedding pick. */
  | 'journal_recall'
  /** When an agent learns a rule (reflector, update_persona, Journal mode):
   *  does the new rule state the same as, or change, a rule the agent
   *  already holds? Live = the older rule is superseded by the new one; the
   *  cleanup task asks the same about existing pairs. */
  | 'rule_reconcile'
  /** On ingest of a PDF the no-model rules could not name: which kind of
   *  document is it (P&ID, isometric, datasheet ...)? Live = the answer
   *  picks which no-model reader fills the file's database. One call a
   *  file: the answer is kept in that database. */
  | 'pdf_kind'
  /** Is the Scan reader's text of a scanned book page a faithful reading of
   *  the page in the picture (one `noul`, the page picture and the text in
   *  the state)? Ships live on fresh brains (owner decision 2026-11-19): a
   *  rejected read is unread. docs/decisions.md. */
  | 'scan_read_check'
  /** Per-request model routing (complexity / needs tools / sensitive). */
  | 'model_routing';

/** One use's switch. `shadow` = Jev runs and its answer lands in the trace,
 *  behaviour does not change; `live` = the answer is used. New uses ship in
 *  shadow so a week of traces shows the agreement and the cost first. */
export type DecisionUseConfig = {
  enabled?: boolean;
  mode?: 'shadow' | 'live';
  /** Use-specific cut-off, e.g. passage_scoring drops passages that score
   *  below this on the 0-3 rubric (default 1.5). */
  threshold?: number;
  /** Per-use override of the worker-level `defer_below` / `act_alone_at`. */
  min_confidence?: number;
  /** passage_scoring only: how many passages to fetch and score per search.
   *  Unset = `max(2 x limit, 16)` capped at 25 (one request). Up to 100, in
   *  parallel requests of 25: a deeper pool finds passages search ranked far
   *  down (docs/recall-eval.md), at about $0.0005 per 25 scored. */
  pool?: number;
  /** pdf_kind only: `true` lets this box ask the type of each page of a PDF,
   *  with the page's picture (the PDF router's page types, plan page
   *  c607711a). An operator sets it by hand on dev and the bench; the system
   *  manifest never ships it, and adoptWorkerParams keeps an operator's
   *  value. Missing = no page asks (Jason, Q5, 2026-11-21). */
  pages?: boolean;
};

/** Params for `kind='decider'`. The model lives on the row's `model` column
 *  (`typesafe/jev-1.13` on OpenRouter); these govern how the answers are
 *  USED, which is the experimental part. */
export type DeciderParams = {
  uses?: Partial<Record<DecisionUse, DecisionUseConfig>>;
  /** What the provider may do with the state, which can hold the owner's
   *  documents. `zdr` (default): zero-data-retention routing + no data
   *  collection. `no_training`: no data collection only, for a model with no
   *  zero-retention route. Read through `deciderPrivacy()` in
   *  @mantle/decisions, never directly. */
  privacy?: 'zdr' | 'no_training';
  /** The old spelling, still read: `true` is `zdr`, `false` is `no_training`.
   *  When both keys are set and disagree, the stricter one wins, so a writer
   *  that sets `privacy` keeps this in step (or drops it). */
  zdr?: boolean;
  /** Hard ceiling per call; a slow decision is worse than none (the caller
   *  continues on its own path). Default 1500. */
  timeout_ms?: number;
  /** Below this confidence the answer is recorded but NOT acted on — the
   *  caller's existing logic decides. Default 0.6. */
  defer_below?: number;
  /** Only at or above this confidence may an answer be acted on with no
   *  second check. Default 0.9. */
  act_alone_at?: number;
};

/** Discriminated union for type-narrowing at call sites. */
export type AiWorkerParams =
  | TtsParams
  | SttParams
  | VisionParams
  | DocumentParams
  | ScanReaderParams
  | RerankerParams
  | DoclangReaderParams
  | ImageGenParams
  | ReflectorParams
  | ExtractorParams
  | SummarizerParams
  | NarratorParams
  | SuggesterParams
  | TranslatorParams
  | EmbeddingParams
  | SearchParams
  | DeciderParams;

export const aiWorkers = pgTable(
  'ai_workers',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    ownerId: uuid('owner_id').notNull(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    kind: aiWorkerKind('kind').notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    apiKeyId: uuid('api_key_id').references(() => apiKeys.id, { onDelete: 'set null' }),
    /** Optional BACKUP chat route — same shape as the active provider/model/
     *  apiKeyId above. On a route-DOWN / 429 failure of the primary the runtime
     *  fails over here (a chat backup may be a different model). The "make
     *  backup primary" toggle swaps these with the primary cols. Migration 0062.
     *  Not used by non-chat kinds (tts/stt/vision/embedding ignore it). */
    backupProvider: text('backup_provider'),
    backupModel: text('backup_model'),
    backupApiKeyId: uuid('backup_api_key_id').references(() => apiKeys.id, {
      onDelete: 'set null',
    }),
    backupEnabled: boolean('backup_enabled').default(false).notNull(),
    /** Per-route host + tailnet flag (migration 0063). See agents.ts for the
     *  full rationale — `baseUrl` overrides the provider default host for this
     *  route, `viaTailnet` routes its HTTP through the bundled Tailscale proxy.
     *  Both primary + backup carry their own pair. */
    baseUrl: text('base_url'),
    viaTailnet: boolean('via_tailnet').default(false).notNull(),
    backupBaseUrl: text('backup_base_url'),
    backupViaTailnet: boolean('backup_via_tailnet').default(false).notNull(),
    /** The login (0270) that last paired this
     *  worker's routes' vault key with a base URL of its choosing, when that
     *  is not the brain owner. A route with a base URL resolves its key only
     *  while that login holds the keys area. Null: the brain owner's. */
    configuredBy: uuid('configured_by'),
    systemPrompt: text('system_prompt'),
    params: jsonb('params')
      .$type<AiWorkerParams>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    enabled: boolean('enabled').default(true).notNull(),
    priority: integer('priority').default(100).notNull(),
    isDefault: boolean('is_default').default(false).notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    usageCount: integer('usage_count').default(0).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('ai_workers_owner_slug_uq').on(t.ownerId, t.slug),
    // Partial unique index: only one default per (owner, kind).
    uniqueIndex('ai_workers_default_per_kind_uq')
      .on(t.ownerId, t.kind)
      .where(sql`${t.isDefault} = true`),
    index('ai_workers_owner_kind_idx').on(t.ownerId, t.kind),
    index('ai_workers_enabled_idx').on(t.enabled),
  ],
);

export type AiWorker = typeof aiWorkers.$inferSelect;
export type NewAiWorker = typeof aiWorkers.$inferInsert;
