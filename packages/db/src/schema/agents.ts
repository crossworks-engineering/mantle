import { sql } from 'drizzle-orm';
import {
  bigint,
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
import { workspaces } from './workspaces';

/**
 * `assistant`  — interactive chat surfaces (web /assistant, future voice).
 * `responder`  — async reply agents (Telegram DMs, email, …).
 * `extractor`  — structured extraction from ingested content.
 * `summarizer` — Tier-2 rollup / summary generation.
 * `reflector`  — slow background pass: appends to persona_notes from dialog signals.
 * `custom`     — anything that doesn't fit above.
 */
export const agentRole = pgEnum('agent_role', [
  'assistant',
  'responder',
  'extractor',
  'summarizer',
  'reflector',
  'custom',
  // Runner-queue worker TEMPLATE (migration 0131, docs/runs.md): each
  // `worker_invoke` run item instantiates one as a fresh agent turn.
  // Propose-don't-mutate kit; never chattable; model 'inherit' = run on the
  // responder's model/provider/key at execution time.
  'worker',
]);

/** Avatar selection for an agent. `seed` is what makes this agent's avatar its
 *  own; `style` is LEGACY and ignored on render — since the DiceBear move the
 *  style is one brain-level choice (Settings → Appearance) so every avatar in a
 *  brain is one visual family. The field stays for API compatibility and is
 *  stamped with the brain's current style on save. Rendered on the fly by
 *  @mantle/web-ui/avatar, in the browser and in the avatar route alike. Null =
 *  fall back to the derived initials/accent avatar. */
export type AgentAvatar = {
  style: string;
  seed: string;
  /** Explicit component choices layered over the seed (avatar builder):
   *  component name → pinned variant, or null to hide an optional component.
   *  Validated per-style at RENDER time, not here — a choice saved under one
   *  brain style must survive the brain switching styles (stale entries are
   *  ignored by the renderer, never an error). Absent = seed-only, the
   *  pre-builder behaviour. */
  parts?: Record<string, string | null>;
};

/** The stored values of `agents.thinking_effort` (NULL aside). Mirrors
 *  AGENT_THINKING_EFFORTS in @mantle/content-core (which this package must not
 *  import); the migration's CHECK holds the same list. */
export type AgentThinkingEffortValue = 'off' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export type AgentMemoryConfig = {
  /** Max prior turns to replay into prompt. Default 20. */
  history_limit?: number;
  /** Optional time-window cap (hours). null = count-only. */
  history_window_hours?: number | null;
  /** Responder-only: how many recent digest nodes to prepend as Tier-2 context.
   *  Default 3. */
  digest_limit?: number;
  /** Responder-only: how many top-K facts to inject. Default 10. */
  fact_limit?: number;
  /** Responder-only: how many content_index hits to inject. Default 5. */
  content_hit_limit?: number;
  /** Responder-only: how many section-level passages (content_chunks) to inject.
   *  Default 3. These carry real passage text, so they're the priciest slice. */
  chunk_limit?: number;
  /** Responder-only: how many corpus-map entries (titles of the user's pages /
   *  tables / files / notes / tasks) to inject as a cached "what exists" index.
   *  Default 300; 0 disables the map. Titles-only lines are cheap (~15-25
   *  tokens each) and the block rides its own prompt-cache breakpoint, so it
   *  re-bills only when corpus content actually changes. */
  corpus_map_limit?: number;
  /** Responder-only: character budget of the rendered corpus map. Default
   *  6,500 (about 2k tokens); the budget is shared across branches, newest
   *  items first. */
  corpus_map_chars?: number;
  /** Responder/assistant-only: inject the always-on "who you are" identity
   *  block distilled from the user's Journal (see
   *  @mantle/content buildIdentityContext) into the cached system prompt.
   *  Default true for conversational agents (the whole point of Journal);
   *  set false on a utility/persona-light agent that shouldn't carry it.
   *  Deterministic, no LLM — a no-op when the user has no journal entries. */
  inject_journal?: boolean;
  /** Responder/assistant-only: inject the per-agent "# Working notes" block —
   *  the Journal's agent lane (lessons, expectations, open gap questions; see
   *  @mantle/content buildWorkingNotesContext) into the cached system prompt.
   *  Default true for conversational agents; false on the team responder
   *  (owner-internal context) and utility agents. Deterministic, no LLM. */
  inject_working_notes?: boolean;
  /** Responder/assistant-only: how the Journal reaches the prompt (spike 10,
   *  docs/journal.md "Tiers"). `off`: the two always-on blocks only (the old
   *  layout, no per-turn lookup). `shadow` (default): the old layout, plus
   *  the per-turn tier 2/3 pick recorded in the load_context snapshot. `live`:
   *  tier 1 (purpose + identity/goal/preference, full text) in the cached
   *  notes block after the persona prompt; tier 2 (context, lessons,
   *  expectations that match the message) and tier 3 (one matching open gap)
   *  in an uncached per-turn block. `inject_journal` / `inject_working_notes`
   *  still gate each lane. */
  journal_tiers?: 'off' | 'shadow' | 'live';
  /** Tier 2/3 cosine similarity cutoff. Default 0.70; ~0.60 suits long work
   *  logs, 0.72 to 0.75 short personal entries. */
  journal_relevance_min?: number;
  /** Tier 2/3 characters per turn. Default 3000. */
  journal_relevant_chars?: number;
  /** Where this agent's learned notes live. `journal` (the default): the
   *  reflector and `update_persona` write Journal entries
   *  (general → tier 1, topic → tier 2), the agent does not read its persona
   *  notes, and its Journal tiers are live. `persona`: the old path, the
   *  `persona_notes` array in every prompt; kept only as the undo while the
   *  array still exists (move notes first with `persona-notes-to-journal`). */
  notes_target?: 'persona' | 'journal';
  /** Summarizer-only: undigested-turn count that triggers a summarization.
   *  Default 30, capped at max(history_limit, summarize_batch) so no turn
   *  can age out of the live history window while still undigested. */
  summarize_threshold?: number;
  /** Summarizer-only: how many of the oldest undigested turns to fold into
   *  one digest per run. Default 20. */
  summarize_batch?: number;
  /** Extractor-only: which node types the extractor processes. Default ['note'].
   *  Expand as we approve more types (email, file, sermon, …). */
  extract_types?: string[];
  /** Extractor-only: whether to extract facts in addition to summary+embedding.
   *  Default true. False = content_index population only. */
  extract_facts?: boolean;
  /** Extractor-only: a pace on per-run LLM spend in micro-USD (10⁻⁶ USD).
   *  Once the current trace's accumulated cost crosses this, the fact-processing
   *  loop defers the rest to a job of its own (mid-iteration). Null/undefined =
   *  no cap. The llm_extract calls (one for each window of a long text) and
   *  the summary call run before it: the cap is checked per-iteration in the
   *  classifier loop, so a read can overshoot it. */
  extract_cost_cap_micro_usd?: number | null;
  // NOTE: there is no per-agent embedding_model. The embedder is the single
  // `embedding_config` row (migration 0061); agents display it, never set it.
  /** Agent slugs this agent is allowed to invoke via the `invoke_agent`
   *  builtin. Empty/missing means no delegation permitted (fail closed).
   *  Self-references are refused at dispatch time. The depth chain is
   *  also capped — see MAX_AGENT_DEPTH in @mantle/tools. */
  delegate_to?: string[];
  /** Override the tool-loop's MAX_ITERATIONS cap. Default in
   *  `runToolLoop` is 6 — enough for conversational turns where the
   *  model reads-then-replies, but too tight for batch-edit agents that
   *  read N blocks then write N blocks (which is N+overhead iterations).
   *  Pages sets this to ~20 so a 10-block edit completes cleanly without
   *  force_final eating its update phase. Bounded by the runtime at a
   *  hard ceiling so a misconfigured value can't hang the loop. */
  max_iterations?: number;
  /** Override the tool-loop's cumulative tool-call budget per turn (default
   *  40). Batch-edit agents legitimately spend more — a large page restructure
   *  is read + N updates + M deletes. Bounded by the runtime at a hard ceiling
   *  (200); caps are enforced at batch boundaries so write batches are never
   *  severed halfway. */
  max_tool_calls?: number;
  /** Override the same-tool fixation cap per turn (default 15). Raise for
   *  agents whose real workload is many calls of ONE tool (pages block edits).
   *  Runtime hard ceiling 100. */
  max_calls_per_tool?: number;
  /** Tool-result handling override (KB units). When a tool returns more than
   *  `inline_max_kb`, the full output is spilled to the tool-result store and
   *  the model gets a handle it pages/greps/queries via `read_result` instead
   *  of a truncated dump. `embed_min_kb` is where the spill envelope starts
   *  recommending semantic `query`. Both fall back to env/global defaults
   *  (TOOL_RESULT_*). Page size is global-only. See architecture §9l. */
  result_handling?: {
    inline_max_kb?: number;
    embed_min_kb?: number;
    /** Hard ceiling on stored result size; beyond it the output is
     *  head-truncated before spilling. Falls back to env TOOL_RESULT_SPILL_MAX. */
    spill_max_kb?: number;
  };
};

export type AgentParams = {
  temperature?: number;
  max_tokens?: number;
  top_p?: number;
  /** Retries AFTER the first chat attempt on transient errors (429, 5xx,
   *  network blips, request timeout) with exponential backoff + jitter.
   *  Undefined ⇒ 2 (the chat adapter's default); 0 disables. Threaded into
   *  ChatOptions.maxRetries by the tool loop; honored by withChatRetry for
   *  direct-provider adapters (OpenRouter retries via its own SDK). */
  max_retries?: number;
  /** Voice-reply config. Used by `server/api` when an inbound message
   *  came in as a Telegram voice note: the agent's reply gets piped
   *  through OpenAI TTS and sent as `sendVoice` instead of plain text.
   *  All fields optional — sensible defaults applied at the call site
   *  (`nova` voice, `tts-1` model, 1.0× speed). Set `enabled: false`
   *  to keep text replies even when the user voice-messages. */
  voice?: {
    /** Defaults to true: voice in → voice out. */
    enabled?: boolean;
    /** OpenAI voice name. See @mantle/voice TTS_VOICES. */
    name?: 'alloy' | 'echo' | 'fable' | 'nova' | 'onyx' | 'shimmer';
    /** `tts-1` is fast/cheap; `tts-1-hd` is ~2× cost for slightly
     *  higher fidelity. */
    model?: 'tts-1' | 'tts-1-hd';
    /** Playback speed multiplier 0.25–4.0. 1.0 is natural; 0.95 sounds
     *  a touch more conversational. */
    speed?: number;
  };
  /** Propose a follow-up question after each completed turn (the suggester
   *  worker; the accept-with-Enter chip above the chat composer). One extra
   *  cheap LLM call per turn, so OFF unless explicitly true. */
  suggest_follow_up?: boolean;
  /** How the agent's granted tools reach the model (docs/tools-and-skills.md
   *  "Deferred tool loading"). 'full' (the default when absent) sends every
   *  granted tool's definition on every call. 'deferred' sends a small stable
   *  core in full and lists the rest by name for `tool_search`; every granted
   *  tool stays callable and the cached prefix stays the same. 'map' sends
   *  the same core and names every other granted tool in a compact tool map
   *  (one glossed line per area), called through `tool_call`. Absent: an
   *  assistant (role responder or assistant) runs 'map' ('deferred' on a
   *  Haiku model), every other agent 'full' (@mantle/tools
   *  selection/loading.ts). */
  tool_loading?: 'full' | 'deferred' | 'map';
};

/**
 * One persona note. Written by the reflector (passive observation) or
 * the `update_persona` tool (explicit user instruction). `style` shapes
 * voice/format, `relationship` records personal calibrations,
 * `correction` is when the user explicitly flagged a mistake.
 *
 * Notes are soft-retired, never deleted: persona has no immutable source
 * underneath it (unlike conversation digests, which sit over raw turns),
 * so a bad edit must stay recoverable. The read path filters out anything
 * with `retiredAt`; retired notes linger as an audit tail.
 */
export type PersonaNote = {
  /** Stable id, assigned at creation. Legacy notes may lack it —
   *  addressing falls back to a content hash (see noteRef). */
  id?: string;
  kind: 'style' | 'relationship' | 'correction';
  content: string;
  at: string; // ISO timestamp
  source?: { type: 'turn' | 'digest'; id: string };
  /** Set when the note is superseded or removed. Read path filters these. */
  retiredAt?: string; // ISO
  retiredReason?: 'superseded' | 'removed';
  /** For retiredReason='superseded': the id of the replacing note. */
  supersededBy?: string;
};

/**
 * One row per AI agent. The Telegram responder, the web assistant, future
 * extractors and summarizers all live here. `priority` decides who wins when
 * two enabled agents share a role.
 */
export const agents = pgTable(
  'agents',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    ownerId: uuid('owner_id').notNull(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    role: agentRole('role').default('custom').notNull(),
    /** Provider id matching `packages/voice/src/providers.ts`. Drives
     *  which chat adapter the responder / assistant / heartbeat loop
     *  resolves via getChatAdapter(provider). Defaults to 'openrouter'
     *  (migration 0048 backfilled it): a row with the default is one that
     *  explicitly carries that value. */
    provider: text('provider').notNull().default('openrouter'),
    /** Model id, interpreted relative to `provider`. For OpenRouter
     *  this is a route slug (`anthropic/claude-sonnet-4.6`); for direct
     *  providers it's the bare id (`claude-sonnet-4-6`, `gpt-5`,
     *  `gemini-2.5-pro`). */
    model: text('model').notNull(),
    /** Which entry in api_keys to use. SET NULL on key delete, not cascade. */
    apiKeyId: uuid('api_key_id').references(() => apiKeys.id, { onDelete: 'set null' }),
    /** Optional BACKUP chat route — same shape as the active (primary)
     *  provider/model/apiKeyId above. When `backupEnabled` and a route-DOWN /
     *  429 error hits the primary, the runtime fails over to this route. Unlike
     *  embeddings, a chat backup may be a DIFFERENT model (no vector-space
     *  lock) — that's what lets a local model be primary with a cloud backup.
     *  The "make backup primary" UI toggle swaps these with the primary cols,
     *  so the primary cols are always the active route. See migration 0062. */
    backupProvider: text('backup_provider'),
    backupModel: text('backup_model'),
    backupApiKeyId: uuid('backup_api_key_id').references(() => apiKeys.id, {
      onDelete: 'set null',
    }),
    backupEnabled: boolean('backup_enabled').default(false).notNull(),
    /** Per-route host + tailnet flag (migration 0063). `baseUrl` overrides the
     *  provider's default host for this route (e.g. a self-hosted OpenAI-compat
     *  chat server); blank = provider default. `viaTailnet` dispatches this
     *  route's HTTP through the bundled Tailscale proxy so a baseUrl at a
     *  MagicDNS name reaches a NAT'd box (inert unless the tailnet profile is
     *  up). Both routes get their own pair, so a local-via-tailnet primary can
     *  pair with a cloud-direct backup. */
    baseUrl: text('base_url'),
    viaTailnet: boolean('via_tailnet').default(false).notNull(),
    backupBaseUrl: text('backup_base_url'),
    backupViaTailnet: boolean('backup_via_tailnet').default(false).notNull(),
    /** The login (0270) that last paired this row's model routes' vault
     *  key with a base URL of its choosing, when that is not the brain
     *  owner. A route with a base URL resolves its key
     *  only while that login holds the keys area. Null: the brain owner's. */
    configuredBy: uuid('configured_by'),
    /** Per-agent VOICE: which `kind='tts'` ai_worker synthesises this agent's
     *  spoken replies. NULL = fall back to the owner's default TTS worker. The
     *  worker owns provider/voice/model/key; the agent just points at it. FK +
     *  ON DELETE SET NULL live in migration 0066. */
    ttsWorkerId: uuid('tts_worker_id'),
    systemPrompt: text('system_prompt').notNull(),
    /** Slugs of `skills` rows attached to this agent. Instructions are
     *  always-loaded into the system prompt (v1 activation model). */
    skillSlugs: text('skill_slugs')
      .array()
      .default(sql`'{}'::text[]`)
      .notNull(),
    /** Slugs of `tool_groups` rows granted to this agent — named tool bundles.
     *  P6: the SOLE tool-grant mechanism. The runtime effective tool set is
     *  exactly the union of these groups' tools (the `tool_slugs` column was
     *  dropped in migration 0083). See docs/tools-and-skills.md. */
    toolGroupSlugs: text('tool_group_slugs')
      .array()
      .default(sql`'{}'::text[]`)
      .notNull(),
    memoryConfig: jsonb('memory_config')
      .$type<AgentMemoryConfig>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    params: jsonb('params')
      .$type<AgentParams>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    /** Per-agent thinking effort (migration 0228). NULL = inherit the person's
     *  profile setting, the behaviour before the column existed. 'off' = never
     *  ask for reasoning; a tier = ask for that effort whatever the profile
     *  says. A CHECK pins the values; resolve with `resolveAgentThinking`
     *  (@mantle/content), never by reading the column directly. */
    thinkingEffort: text('thinking_effort').$type<AgentThinkingEffortValue | null>(),
    /** Reflector appends notes here. */
    personaNotes: jsonb('persona_notes')
      .$type<PersonaNote[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    /** Avatar {style, seed}. Null → derived initials/accent avatar. */
    avatar: jsonb('avatar').$type<AgentAvatar | null>(),
    /** The co-admin login this agent is the personal assistant for (migration
     *  0143). NULL = a shared agent, the way every agent behaved before. Set,
     *  it makes this agent that login's DEFAULT chat target, which is what
     *  keeps two people typing at once out of one interleaved thread.
     *
     *  Thread separation, not privacy: content is still keyed to the anchor and
     *  every login can open every agent from the picker. FK ON DELETE SET NULL
     *  — deleting the login must not destroy the assistant's archive (0127). */
    assignedUserId: uuid('assigned_user_id'),
    /** When the current assignment was made. The client compares it against a
     *  local watermark to override a stale `mantle_assistant_agent` cookie
     *  once — see AssistantDockProvider. */
    assignedAt: timestamp('assigned_at', { withTimezone: true }),
    /** Higher = wins. Convention: 100 default. */
    priority: integer('priority').default(100).notNull(),
    enabled: boolean('enabled').default(true).notNull(),
    // The agent's old tier level stays in the database, frozen (0268,
    // archived in archive_tool_levels); Drizzle does not name it. An
    // assistant reads its workspace (workspaceId).
    /** The one workspace (0241) this assistant answers in,
     *  written at its first attach and frozen once it has history. */
    workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'restrict' }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    usageCount: bigint('usage_count', { mode: 'number' }).default(0).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('agents_owner_slug_uq').on(t.ownerId, t.slug),
    index('agents_owner_role_priority_idx').on(t.ownerId, t.role, t.priority),
    // Partial (WHERE assigned_user_id IS NOT NULL) in migration 0143 — a login
    // has at most one assistant, but any number of agents stay unassigned.
    uniqueIndex('agents_assigned_user_uq').on(t.assignedUserId),
  ],
);

export type Agent = typeof agents.$inferSelect;
export type NewAgent = typeof agents.$inferInsert;
