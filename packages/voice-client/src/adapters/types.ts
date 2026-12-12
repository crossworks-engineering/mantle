/**
 * Adapter interfaces — the boundary between the rest of Mantle and
 * provider-specific HTTP calls.
 *
 * One interface per capability. Each provider that wants to be "wired"
 * for a capability implements the matching interface. The runtime
 * looks up the right adapter by `providerId` (which comes from the
 * worker's `provider` column) and calls through it. The dispatch
 * surface is identical regardless of provider — the adapter handles
 * all the per-provider quirks (auth header shape, response decoding,
 * voice/model naming).
 *
 * Why we own these instead of using LiteLLM:
 *   - End-to-end type safety. The adapter's input/output shapes are
 *     fixed at compile time.
 *   - No proxy service to operate on the VPS.
 *   - Adapters are ~50-150 LOC each. Total maintenance cost is small
 *     because we only adapter the providers we actually use.
 *   - LiteLLM's open-source code remains a reference we can lift from
 *     when a provider's API shape is surprising.
 *
 * Each adapter exposes its `providerId` (must match the catalogue in
 * `providers.ts`) and an `adapterName` used purely for logs/traces so
 * we can tell at a glance which adapter ran a given call.
 */

import type { ProviderId } from '../providers';
import type {
  SynthesizeOptions,
  SynthesizeResult,
  SttParam,
  TranscribeOptions,
  TranscribeResult,
  TtsParam,
} from '../types';
import type { TtsModelInfo, SttModelInfo } from '../catalog';
import type { DiscoveryResult } from '../catalog';

/**
 * What a provider call is made with: the key, plus what its key row carries
 * besides the value. THE handle a key lookup (@mantle/api-keys:
 * getApiKeyById, getApiKey, resolveProviderKey) returns and every adapter
 * call takes (ChatOptions and VisionExtractOptions extend it; every
 * `discoverModels` takes it), so a call sends exactly the row it was opened
 * from: two rows holding the same key value with different workspace ids each
 * send their own. Nothing is looked up by the key value.
 *
 * A field a provider needs on the wire is added here, filled where the row is
 * opened (openKeyRow), copied by `credentialOf` (provider-credential.ts), and
 * turned into a header by that provider's one header builder (Anthropic:
 * anthropicHeaders). An OpenAI organization or project would go the same way.
 */
export interface ProviderCredential {
  /** The key value. Never logged. */
  apiKey: string;
  /** Anthropic only: the workspace id a key not scoped to a workspace names
   *  on every call (header `anthropic-workspace-id`). Not secret. */
  anthropicWorkspaceId?: string;
}

/** Common shape every adapter exposes — used by the registry to log
 *  and surface the right one in errors. */
export interface AdapterMeta {
  /** Matches one of the ids in SUPPORTED_PROVIDERS. */
  readonly providerId: ProviderId;
  /** Human-readable for logs. Convention: '<provider>-<capability>'
   *  (e.g. 'openai-tts', 'elevenlabs-tts'). */
  readonly adapterName: string;
}

/** An inline audio tag the model interprets as a performance cue.
 *  ElevenLabs v3 calls these "audio tags"; xAI's voice models use a
 *  similar `[giggle]`/`[laugh]` convention. The shape is uniform: an
 *  exact bracket-wrapped token + a short description for the LLM's
 *  benefit so it knows when to use which.
 *
 *  Inline tags are *point-in-time* — they fire at the spot they sit.
 *  For tags that style a whole *span* of text (e.g. xAI's
 *  `<whisper>…</whisper>`), see {@link WrappingTag}. */
export type AudioTag = {
  /** Exact form including brackets, e.g. `[laughs]`, `[whispers]`. */
  tag: string;
  /** One-line hint for the LLM. The composer joins these into the
   *  system-prompt paragraph so Saskia knows what each tag does. */
  description: string;
  /** Coarse grouping so the UI hint can render them in sections. */
  category?: 'emotion' | 'reaction' | 'delivery' | 'cognitive' | 'tone' | 'accent';
};

/** A wrapping speech tag — an angle-bracket pair that styles the whole
 *  phrase it surrounds, e.g. xAI Grok's `<whisper>secret</whisper>`,
 *  `<soft>…</soft>`, `<slow>…</slow>`. Distinct from {@link AudioTag}:
 *  inline tags are point-in-time cues, wrapping tags apply a delivery
 *  style across a span.
 *
 *  The framework treats these the same way it treats inline tags:
 *  adapters advertise the set their model honours (`supportedWrappingTags`),
 *  the prompt composer tells Saskia she may use them, and the text-out
 *  path strips them (keeping the inner text) so the markers never leak
 *  into a plain-text reply. */
export type WrappingTag = {
  /** Short lower-case name without brackets, e.g. `whisper`, `soft`.
   *  The open/close forms are derived as `<name>` / `</name>`. */
  name: string;
  /** One-line hint for the LLM — what the style does and when to reach
   *  for it. Joined into the system-prompt paragraph. */
  description: string;
  /** Coarse grouping for the UI hint (volume / pitch / pacing / style). */
  category?: 'volume' | 'pitch' | 'pacing' | 'style';
};

export interface TtsDispatcher extends AdapterMeta {
  /** The subset of {@link SynthesizeOptions} this adapter actually puts on the
   *  wire, excluding `voice`/`model`/`text` which every provider takes.
   *  REQUIRED and it must be honest: the caller reports every requested option
   *  outside this set rather than letting it look like it applied. Where the
   *  gate is per-MODEL instead of per-provider, the adapter additionally
   *  returns `warnings` from the call. Same contract as
   *  {@link ImageGenDispatcher.supports}. */
  supports: readonly TtsParam[];

  /** Synthesise speech and return audio bytes. The runtime then hands
   *  these to Telegram's sendVoice (when format='opus') or to an
   *  `<audio>` element on the web. */
  synthesize(opts: SynthesizeOptions): Promise<SynthesizeResult>;

  /** Optional. Live-discover which TTS models the API key can use.
   *  For OpenAI we hit /v1/models and intersect with the catalogue;
   *  for ElevenLabs we'd hit /v1/models too but the catalogue is
   *  different. If absent, the UI falls back to whatever static
   *  catalogue the adapter consults. */
  discoverModels?(credential: ProviderCredential): Promise<DiscoveryResult<TtsModelInfo>>;

  /** Optional. Returns the voices a given model supports. For OpenAI
   *  this is a static per-model list (we hardcode 13 voices for
   *  gpt-4o-mini-tts, 9 for tts-1). For ElevenLabs this would be a
   *  live `/v1/voices` query that includes the user's cloned voices.
   *  When absent, callers fall through to whatever default they
   *  rendered the form with. */
  voicesForModel?(
    modelId: string,
    apiKey?: string,
  ): Promise<Array<{ id: string; description: string }>>;

  /** Optional. Inline audio tags the model interprets — `[laughs]`,
   *  `[whispers]`, `[sighs]`, etc. ElevenLabs v3 has the richest set;
   *  xAI's voice models support a smaller subset; OpenAI's
   *  gpt-4o-mini-tts uses the `instructions` parameter instead and
   *  returns an empty list here.
   *
   *  The runtime queries this when building the chat agent's prompt
   *  so the LLM only emits tags the active TTS will render. Adapters
   *  whose providers ignore unknown tags can safely return [] —
   *  Saskia won't try to use them. */
  supportedAudioTags?(modelId: string): readonly AudioTag[];

  /** Optional. Wrapping speech tags the model honours —
   *  `<whisper>…</whisper>`, `<soft>…</soft>`, `<slow>…</slow>`, etc.
   *  (xAI Grok voice today). Same contract as {@link supportedAudioTags}
   *  but for span-styling rather than point-in-time cues. Adapters
   *  whose providers have no angle-bracket wrapping vocabulary return
   *  [] (or omit this), and the runtime simply won't advertise any. */
  supportedWrappingTags?(modelId: string): readonly WrappingTag[];
}

/** A chat model entry. The fields are intentionally generic — provider
 *  catalogs (xAI, HF, OpenAI…) all describe their chat models in
 *  roughly this shape. Pricing is included so the UI can show a
 *  rough cost-per-1M-tokens estimate when picking a model. */
export interface ChatModelInfo {
  id: string;
  label: string;
  description: string;
  /** Context window in tokens. */
  contextTokens?: number;
  /** Capabilities beyond plain chat. */
  capabilities?: readonly ('vision' | 'reasoning' | 'function_calling' | 'json_mode')[];
  /** USD per 1M input tokens. Approximate; for UI hints only. */
  inputPricePer1M?: number;
  /** USD per 1M output tokens. */
  outputPricePer1M?: number;
}

/** Result of a chat completion. Mirrors the OpenAI shape since every
 *  adapter we're likely to write speaks that dialect.
 *
 *  Cache + cost fields are optional because not every provider reports
 *  them. The runtime treats `undefined` as "this provider doesn't tell
 *  us" and falls back to the static price table for cost; cache fields
 *  stay zero in the trace. Adapters MUST populate `tokensIn`/`tokensOut`
 *  when the provider returns them (every chat API in the catalogue does)
 *  so the trace's token + fallback-cost numbers stay accurate. */
export interface ChatResult {
  text: string;
  model: string;
  /** Tool calls the model wants to make. When non-empty, the
   *  tool-loop dispatches each one and feeds results back. Adapters
   *  normalise from their provider's native shape (Anthropic
   *  `tool_use` blocks, Google `functionCall` parts, OpenAI
   *  `tool_calls`) to this single grammar.
   *
   *  Important: when toolCalls is non-empty, `text` may be empty —
   *  the model emitted only tool calls and no narrative this turn. */
  toolCalls?: ChatToolCall[];
  tokensIn?: number;
  tokensOut?: number;
  /** Tokens served from the provider's prompt cache, billed at the
   *  reduced cache-read rate. Anthropic returns this as
   *  `cache_read_input_tokens`; OpenAI as `prompt_tokens_details.cached_tokens`;
   *  Google as `usageMetadata.cachedContentTokenCount`; OpenRouter
   *  aliases all of the above as `cache_read_input_tokens` /
   *  `cached_tokens`. The trace records this separately from
   *  `tokensIn` so the cost dashboard can show the actual cache-read
   *  savings on the responder path. */
  cacheReadTokens?: number;
  /** Tokens *written* into the provider's prompt cache, billed at the
   *  cache-write rate (Anthropic charges ~1.25× input for these). Anthropic
   *  (`cache_creation_input_tokens`) and OpenRouter (`cache_write_tokens`,
   *  taken out of `tokensIn`) surface this distinctly; every other provider
   *  folds it into `tokensIn`. */
  cacheWriteTokens?: number;
  /** Provider-reported USD cost for the call, in dollars (not micro-USD).
   *  Currently only OpenRouter populates this via `usage.cost` — and it
   *  matters because OR rolls in vendor surcharges that the static price
   *  table doesn't know about (e.g. Perplexity's per-search fee). Direct
   *  providers return `undefined` here; the trace falls back to
   *  `fallbackCostMicroUsd(model, ...)`. */
  reportedCostUsd?: number;
  /** The upstream provider that actually served the call, when a router
   *  reports it (OpenRouter: "Anthropic", "Amazon Bedrock", "Google", …).
   *  Each upstream keeps its own prompt cache, so a switch between them is a
   *  cache miss that no prompt change explains. Undefined when unknown. */
  servedBy?: string;
  /** Provider reasoning blocks from this turn (OpenRouter `reasoning_details`).
   *  When the model thought before answering, the tool-loop stores these on the
   *  assistant message it appends so the NEXT request can echo them back —
   *  required for thinking continuity across a tool round-trip (see
   *  {@link ChatAssistantMessage.reasoningDetails}). Undefined when the turn
   *  produced no reasoning. */
  reasoningDetails?: ReasoningDetail[];
  /** Why the model stopped, normalised across providers. Undefined when the
   *  adapter doesn't report one (most don't yet) — treat that as "unknown",
   *  NOT as `'stop'`.
   *
   *  This exists because a truncated answer and a policy-blocked answer are
   *  otherwise indistinguishable from a genuinely short one: every provider
   *  returns HTTP 200 with little or no text in all three cases. Without this
   *  field a caller cannot tell "the model finished" from "the model was cut
   *  off at maxTokens" or "the provider refused". Adapters map their native
   *  value onto this small grammar:
   *
   *    - 'stop'           — finished normally
   *    - 'length'         — hit the output-token ceiling, reply is TRUNCATED
   *    - 'tool_calls'     — stopped to call tools (expect `toolCalls`)
   *    - 'content_filter' — provider blocked it (safety/recitation/blocklist)
   *    - 'error'          — provider signalled a malformed generation
   *    - 'other'          — reported, but not one of the above */
  finishReason?: ChatFinishReason;
}

/** Normalised stop reason. Deliberately a small closed set: adapters collapse
 *  their provider's longer enum onto these, since callers only ever need to
 *  branch on "was this reply complete, truncated, or refused". */
export type ChatFinishReason =
  'stop' | 'length' | 'tool_calls' | 'content_filter' | 'error' | 'other';

/** A single tool the model can call. Mirrors the OpenAI function-tool
 *  shape since every adapter we're likely to talk to either accepts
 *  this natively (OpenRouter / xAI / HF) or translates from it
 *  (Anthropic `tool_use`, Google `functionDeclarations`). */
export interface ChatToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    /** JSON Schema describing the tool's arguments. Pass the same
     *  shape your `tools` table's `input_schema` carries. */
    parameters: Record<string, unknown>;
  };
}

/** One tool call returned by the model. Adapters normalise from
 *  provider-specific shapes (Anthropic `tool_use` blocks, Google
 *  `functionCall` parts) to this single shape so the tool-loop only
 *  iterates one grammar. */
export interface ChatToolCall {
  /** Provider-assigned id, used to pair the tool result back in the
   *  next request. For Anthropic this is the `tool_use.id` (toolu_*);
   *  for OpenAI-shape providers it's `tool_calls[].id` (call_*); for
   *  Google we synthesise an id since Gemini's functionCall has no
   *  natural id field. */
  id: string;
  type: 'function';
  function: {
    name: string;
    /** Stringified JSON args. Anthropic returns a parsed object as
     *  `input`; the adapter stringifies it here so the loop sees a
     *  single shape. Callers parse via @mantle/runtime/agent/tool-args
     *  defensively because not every model emits valid JSON. */
    arguments: string;
  };
}

/** A tool message in the conversation — i.e. the user-facing surface
 *  of "here's what the tool returned." Adapters translate to the
 *  provider's native tool-result shape (Anthropic emits this as a
 *  `user` message with a `tool_result` block; Google as a `function`
 *  message with `functionResponse`; OpenAI/OR/HF as a `tool` message). */
export type ChatToolMessage = {
  role: 'tool';
  toolCallId: string;
  /** The tool result, already serialised to a string. */
  content: string;
  /** The tool threw / returned an error. Cache-aware adapters (Anthropic) set
   *  the provider's `is_error` flag so the model treats it as a failure rather
   *  than inferring from the serialised body. Providers without the concept
   *  ignore it. */
  isError?: boolean;
};

/** Assistant turn — can carry text content, tool calls, or both. The
 *  tool-loop pushes this back into the conversation after each LLM
 *  round so the next request sees the model's prior tool_use + the
 *  matching tool_result pairs. */
export type ChatAssistantMessage = {
  role: 'assistant';
  /** Null when the model only emitted tool calls (no text turn). */
  content: string | null;
  toolCalls?: ChatToolCall[];
  /** Provider reasoning blocks carried over from this assistant turn, replayed
   *  on the NEXT request so thinking continuity survives a tool round-trip.
   *  Anthropic (via OpenRouter) signs each thinking block and REJECTS a turn
   *  that contains tool_use but omits the preceding signed block — so when the
   *  responder thinks AND calls a tool, these must echo back unchanged. Opaque
   *  to the runtime; only the originating adapter reads them. */
  reasoningDetails?: ReasoningDetail[];
};

/** One provider reasoning block (OpenRouter `reasoning_details` element:
 *  `reasoning.text` | `reasoning.encrypted` | `reasoning.summary`). Kept as a
 *  loose record so the runtime can carry it verbatim without depending on the
 *  provider SDK's union; the adapter that produced it is the only thing that
 *  interprets the shape. The `signature`/`data` fields are integrity-critical —
 *  echo them back exactly as received. */
export type ReasoningDetail = {
  type: string;
  index?: number;
  text?: string | null;
  data?: string | null;
  summary?: string | null;
  signature?: string | null;
  format?: string | null;
  id?: string | null;
};

/** A multi-modal user content part. Used when the responder receives
 *  an image attachment — the runtime builds `[{type:'text', text}, {type:
 *  'image_url', imageUrl: {url, detail}}]` so vision-capable models
 *  see both the text and the image. Adapters that target a
 *  vision-capable provider translate; adapters that don't either
 *  extract just the text or warn at the call boundary. */
export type ChatUserContentPart =
  | { type: 'text'; text: string }
  | {
      type: 'image_url';
      imageUrl: { url: string; detail?: 'auto' | 'low' | 'high' };
    };

/** A system-message content block. Used when the system prompt is
 *  composed of multiple cacheable segments (the responder splits its
 *  system prompt into the persona block + the conversation digest
 *  block, each with its own cache_control marker so prefix matches
 *  hit on shorter shared subsequences). */
export type ChatSystemContentPart = {
  type: 'text';
  text: string;
  cacheControl?: { type: 'ephemeral' };
};

/** The tool-loop-shaped message union. Wider than the simpler
 *  string-content shape because tool-loop calls grow assistant turns
 *  with toolCalls, tool result messages, multi-modal user turns
 *  (image + text), and multi-segment cacheable system blocks (persona
 *  + digest each marked separately on Anthropic-shape providers).
 *  The 3a chat-shaped workers structurally satisfy this union with a
 *  plain `{role, content: string}` array. */
export type ChatToolLoopMessage =
  | { role: 'system'; content: string | ChatSystemContentPart[] }
  | { role: 'user'; content: string | ChatUserContentPart[] }
  | ChatAssistantMessage
  | ChatToolMessage;

/** Prompt-cache hints for the adapter. Anthropic and (less aggressively)
 *  OpenAI bill cached input at a fraction of the fresh rate when the
 *  caller marks cache breakpoints. The runtime tells the adapter where
 *  the breakpoints should land via this struct; adapters that talk to
 *  providers without prompt caching ignore the field entirely.
 *
 *  Two breakpoint kinds matter today:
 *   - **systemPrompt** — mark the system block as cacheable. This is the
 *     dominant cost-saving on the responder path: the persona + skills
 *     block doesn't change turn-to-turn, so caching it pays back from
 *     the second call onward.
 *   - **lastUserMessage** — mark the most recent user message as a
 *     cache write point. Useful for the tool-loop pattern where the
 *     re-sent conversation history grows monotonically; marking the
 *     prior turn's last user msg makes the next call read it back as
 *     a cache hit. */
export interface ChatCacheControl {
  systemPrompt?: boolean;
  lastUserMessage?: boolean;
}

/** Reasoning-depth tiers, ascending. Provider-neutral: OpenRouter takes these
 *  verbatim as `reasoning.effort`, Anthropic as `output_config.effort`, Copilot
 *  as `reasoning_effort`.
 *
 *  Restated here rather than imported from `@mantle/content` on purpose —
 *  `@mantle/voice` is the low-level adapter layer and must not pull in content's
 *  db/files/search dependency tree for five string literals. The two lists are
 *  pinned together by a compile-time assertion in `@mantle/runtime/assistant`,
 *  which already depends on both, so they cannot drift silently.
 *
 *  No `none`: "off" is expressed by omitting the field, because models flagged
 *  `reasoning.mandatory` in GET /models reject an explicit none. */
export type ThinkingEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface ChatOptions extends ProviderCredential {
  model: string;
  /** Standard chat-completion messages. The adapter is free to
   *  transform these into the provider's native shape (e.g. Anthropic's
   *  separate `system` field), but we present a uniform interface.
   *
   *  The grammar is `ChatToolLoopMessage[]` — wide enough to carry the
   *  tool-loop path (assistant turns with `toolCalls`, `tool` result
   *  messages) AND structurally compatible with the simpler shape every
   *  chat-shaped worker (extractor / summarizer / reflector) emits: a
   *  plain `{role, content: string}[]` array is a valid
   *  ChatToolLoopMessage[] for `system`/`user` roles. */
  messages: ChatToolLoopMessage[];
  /** Tools the model is allowed to call. Adapters translate this to
   *  the provider's native function-tool shape. When omitted or empty,
   *  the adapter MUST NOT send the field — some providers reject empty
   *  tool arrays. */
  tools?: ChatToolDefinition[];
  /** Steering hint for tool selection. The runtime only uses 'auto'
   *  (default) and 'none' today; we expose the OpenAI-style union so
   *  forcing a specific tool is a non-breaking addition later. */
  toolChoice?: 'auto' | 'none';
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  /** Thinking enable + budget hint. When > 0, reasoning-capable adapters ask the
   *  provider to think before answering and stream the reasoning back as
   *  `reasoning` deltas. The number is a token-budget HINT honoured only by
   *  providers that still take one (OpenRouter `reasoning.max_tokens`); on
   *  current Claude models it acts purely as on/off — the native Anthropic
   *  adapter sends `thinking:{type:'adaptive', display:'summarized'}` (the old
   *  `budget_tokens` form 400s on Opus 4.7/4.8 + Fable) and drops sampling
   *  params (also rejected in that mode). Omitted/0 ⇒ no requested thinking (a
   *  model may still emit incidental reasoning). Intended for the responder turn
   *  only — background workers leave it unset. Adapters without a reasoning mode
   *  ignore it.
   *
   *  ⚠️ Enabling this on a multi-round tool loop additionally requires echoing
   *  prior `thinking` blocks back to the provider each iteration (Anthropic 400s
   *  otherwise) — that capture/replay is NOT yet implemented, so the runner must
   *  not set this by default until it is. */
  thinkingBudget?: number;
  /** Thinking EFFORT tier — the control providers actually honour now. Where
   *  {@link thinkingBudget} asks for N tokens of reasoning, this asks for a
   *  depth (`low`…`max`) and lets the provider size it.
   *
   *  Prefer this. Budget-based thinking has been removed upstream on current
   *  models (Sonnet 5, Claude 4.7): `reasoning.max_tokens` is accepted-but-
   *  ignored, and effort maps to Anthropic's `output_config.effort`. On the
   *  OpenRouter path the budget was never even transmitted — its `reasoning`
   *  shape has no max_tokens field, so it serialised to `{}`.
   *
   *  Adapters that have no effort concept ignore it and may still read
   *  `thinkingBudget` as an on/off signal. Both fields are set together by the
   *  runtime, so an adapter can use whichever its provider understands. */
  thinkingEffort?: ThinkingEffort;
  /** Retries AFTER the first attempt on transient errors (429/5xx/network/
   *  timeout), with exponential backoff + jitter. Undefined ⇒
   *  DEFAULT_MAX_RETRIES (2); 0 disables. Honored by withChatRetry, which the
   *  registry applies to the direct-provider adapters (OpenRouter relies on
   *  its SDK's own retries). */
  maxRetries?: number;
  /** Provider-neutral prompt-cache hints. See {@link ChatCacheControl}.
   *  Adapters that don't talk to a cache-aware provider ignore this. */
  cacheControl?: ChatCacheControl;
  /** A stable id for the conversation this call belongs to (≤256 chars).
   *  Routers use it as the cache-affinity key: OpenRouter's `session_id`
   *  (sticky routing: follow-up calls go back to the upstream holding the
   *  warm cache) and xAI's `x-grok-conv-id` (the same server). Adapters that
   *  have no such key ignore it. Never per-call: a new id per call defeats it. */
  sessionId?: string;
  /** Optional provider-specific overrides — adapter chooses what to honour.
   *  Used for things like xAI's `reasoning_effort` or HF's `:fastest`
   *  routing suffix. */
  extra?: Record<string, unknown>;
  /** Per-route base URL override for self-hosted / OpenAI-compatible chat
   *  servers. Lets a `local` chat route target a specific host (a LAN/tailnet
   *  box). The `local-chat` adapter honours it; fixed-endpoint cloud adapters
   *  ignore it. Mirrors `EmbedRequest.baseUrl`. */
  baseUrl?: string;
  /** When true, the request is dispatched through the Tailscale forward-proxy
   *  ({@link tailnetFetch}) so a `baseUrl` pointing at a tailnet host reaches a
   *  box behind NAT. Honoured by the `local-chat` adapter; inert when no proxy
   *  is configured. */
  viaTailnet?: boolean;
  /** Cancellation signal for the request — wired by the tool loop so a user can
   *  STOP an in-flight streamed turn. A streaming adapter passes it to the
   *  underlying fetch and, on abort, stops reading and returns the partial reply
   *  assembled so far (rather than throwing). Adapters that don't honour it just
   *  run to completion. */
  signal?: AbortSignal;
}

/** A user-visible delta surfaced by `chatStream` as the model produces output.
 *  Deliberately minimal: only the visible reply text and the model's reasoning
 *  stream. Tool-call argument fragments are accumulated INTERNALLY by the adapter
 *  (so the resolved `ChatResult.toolCalls` is fully assembled, identical to
 *  `chat()`) — they're machinery, not something the user reads, so they're not
 *  surfaced here. */
export type ChatStreamDelta = { type: 'text'; text: string } | { type: 'reasoning'; text: string };

/** Sink the caller passes to `chatStream` to receive deltas as they arrive. The
 *  adapter calls it synchronously per chunk and never awaits it — the caller
 *  fans it onto the ephemeral live bus and must not let it throw back into the
 *  stream loop. */
export type ChatStreamSink = (delta: ChatStreamDelta) => void;

export interface ChatDispatcher extends AdapterMeta {
  /** One-shot chat completion. */
  chat(opts: ChatOptions): Promise<ChatResult>;
  /** Streaming variant of `chat`: emits text/reasoning deltas to `onDelta` as
   *  they arrive AND resolves to the same fully-assembled `ChatResult` `chat()`
   *  would return (text, toolCalls, usage) — so it's a drop-in. The ChatResult is
   *  the durable answer; the deltas are ephemeral decoration. Optional + additive:
   *  a provider that can't stream omits it and callers fall back to `chat()`. */
  chatStream?(opts: ChatOptions, onDelta: ChatStreamSink): Promise<ChatResult>;
  /** Live-discover available chat models. Adapter does the cross-
   *  reference between provider's /v1/models response and its own
   *  static catalog. */
  discoverModels?(credential: ProviderCredential): Promise<DiscoveryResult<ChatModelInfo>>;
  /** Adapters expose their static catalog for the UI to render before
   *  discovery completes (or when discovery isn't supported). */
  staticCatalog?(): readonly ChatModelInfo[];
  /** Optional. A box-level credential from the environment, for a route with
   *  no vault key (Microsoft Foundry's MANTLE_FOUNDRY_API_KEY). `baseUrl` is
   *  the route's own host: an adapter returns null when it is set, so an
   *  environment key only ever goes to the environment's endpoint. Read by
   *  the one chat key resolver (@mantle/runtime chat-failover resolveChatKey). */
  envCredential?(baseUrl: string | null): ProviderCredential | null;
}

export interface SttDispatcher extends AdapterMeta {
  /** The request options this adapter forwards, completing the convention
   *  shared with {@link TtsDispatcher.supports} and
   *  {@link ImageGenDispatcher.supports}.
   *
   *  Thin by nature: transcription's normalized surface is a language hint and
   *  nothing else, so every wired adapter currently declares `['language']`.
   *  It is still worth declaring rather than assuming — a 2026-08 docs sweep
   *  found xAI's `format` flag silently depending on `language`, and the value
   *  of these lists is that they are checked claims rather than beliefs. What
   *  each provider REPORTS BACK varies far more than what it accepts; see
   *  `TranscribeResult`, where several adapters can only return nulls. */
  supports: readonly SttParam[];

  /** Transcribe an audio buffer. Buffer must be in one of the formats
   *  the provider accepts; the adapter handles the multipart encoding
   *  and any provider-specific MIME wrangling. */
  transcribe(audio: Buffer, opts: TranscribeOptions): Promise<TranscribeResult>;

  /** Optional. Live-discover available transcription models. */
  discoverModels?(credential: ProviderCredential): Promise<DiscoveryResult<SttModelInfo>>;
}

// ─── Vision ─────────────────────────────────────────────────────────

/** A vision-capable model entry. Same generic shape as ChatModelInfo;
 *  the form's vision-worker dropdown renders these so operators pick
 *  from a list rather than typing a model id by hand. */
export interface VisionModelInfo {
  id: string;
  label: string;
  description: string;
  /** Context window in tokens. */
  contextTokens?: number;
  /** USD per 1M input tokens. Approximate; for UI hints only. */
  inputPricePer1M?: number;
  /** USD per 1M output tokens. */
  outputPricePer1M?: number;
  /** Roughly which tier the model fits. 'fast' = use for high volume;
   *  'balanced' = default; 'quality' = harder images, lower throughput. */
  tier?: 'fast' | 'balanced' | 'quality';
}

export interface VisionExtractOptions extends ProviderCredential {
  /** MIME of the image bytes (image/jpeg, image/png, image/webp, image/gif).
   *  Each provider accepts a slightly different list — adapters error
   *  on unsupported MIMEs rather than silently sending bytes the API
   *  will reject downstream. */
  mimeType: string;
  /** User-side prompt — "transcribe this page verbatim", "summarize
   *  the diagram", "extract action items as a list". Adapters pass it
   *  through alongside the image, framed as the user turn. */
  prompt: string;
  /** Optional system-level steering (used the same way as a chat
   *  worker's system prompt). Operators set this on the worker row;
   *  callers forward it here. */
  systemPrompt?: string;
  /** Model id. Falls back to the adapter's documented default if
   *  omitted. */
  model?: string;
  /** Max output tokens. Vision-LLMs can run long without one. */
  maxTokens?: number;
  /** Ask the model to think as little as it can: a reading task, where a
   *  thinking model's hidden thinking tokens would fill `maxTokens` and cut
   *  off the answer. Sent where the adapter knows the provider's setting
   *  (OpenRouter: `reasoning.effort` `minimal`, measured 2026-11-11 to keep a
   *  model with thinking off as it is, with `exclude`: none of it is sent
   *  back); other adapters leave it out. */
  leastThinking?: boolean;
  /** The sampling temperature of a reading task (`VISION_READ_TEMPERATURE`,
   *  @mantle/std). Sent where the adapter knows the model takes it; other
   *  adapters leave it out, so a model that refuses it never gets a 400. */
  temperature?: number;
  /** How long the whole exchange of `extract` may take, in ms; the adapter
   *  aborts and throws past it. Left out: the adapter's own (one image to
   *  text). The Scan reader's read sets it (a page's whole text). */
  timeoutMs?: number;
}

export interface VisionExtractResult {
  /** Extracted text. Trimmed; empty string on no-output, not null. */
  text: string;
  /** Model that did the work. May be a more specific id than the
   *  caller passed in (e.g. dated Claude variants). */
  model: string;
  /** Token usage when the provider returns it. */
  tokensIn?: number;
  tokensOut?: number;
  /** Why the model stopped, when the provider says (`length`: cut at
   *  `maxTokens`). The Scan reader counts a cut answer as a bad read. */
  finishReason?: string;
  /** The call's cost in USD as the provider billed it, when it says
   *  (OpenRouter's `usage.cost`, which holds a PDF parser's fee too). The
   *  spend recorder takes it over the price table. */
  reportedCostUsd?: number;
}

/** Options of a PDF read by a provider's PDF parser engine (`parsePdf`). */
export interface VisionParsePdfOptions extends ProviderCredential {
  /** The parser engine, e.g. OpenRouter's `mistral-ocr`. */
  engine: string;
  /** The model the parsed text is handed to. Its answer is not used: the
   *  text is the parser's own, so a cheap text-only model with a tiny
   *  `maxTokens` is all it needs. */
  model: string;
  /** The answer cap of that model. Default 16. */
  maxTokens?: number;
  /** The PDF's file name the provider sees. Default `page.pdf`. */
  filename?: string;
}

export interface VisionDispatcher extends AdapterMeta {
  /** Extract text/structure from an image. The adapter handles the
   *  per-provider message shape, MIME validation, and image encoding
   *  (base64 vs URL). Caller hands raw bytes + a prompt; result is
   *  trimmed text. */
  extract(image: Buffer, opts: VisionExtractOptions): Promise<VisionExtractResult>;

  /** Optional. Extract text from a document (PDF) sent NATIVELY to the model —
   *  no rasterization. Providers whose API accepts a document content block
   *  (Anthropic, Google) implement this; the runtime PREFERS it over
   *  rasterize→per-page image OCR for PDFs (whole-document context, real layout
   *  and tables, one call, no PNG-conversion fidelity loss). Adapters that
   *  can't take a document natively (OpenAI, xAI) omit it, and the caller falls
   *  back to rasterizing the pages through `extract`. `opts.mimeType` is the
   *  document MIME (e.g. 'application/pdf'). */
  extractDocument?(document: Buffer, opts: VisionExtractOptions): Promise<VisionExtractResult>;

  /** Optional. Read a PDF's text with the provider's PDF parser ENGINE (OCR
   *  of each page, e.g. OpenRouter's `file-parser` plugin with `mistral-ocr`),
   *  not with a model: the result's `text` is the parser's text of the file,
   *  and `reportedCostUsd` the billed total (the parser's fee and the small
   *  model call). The Scan reader reads a one-page PDF with it. */
  parsePdf?(pdf: Buffer, opts: VisionParsePdfOptions): Promise<VisionExtractResult>;

  /** Live-discover which vision-capable models the api key can use.
   *  Implementation parity with ChatDispatcher.discoverModels — when
   *  absent, the form falls back to the adapter's static catalog. */
  discoverModels?(
    credential: ProviderCredential,
  ): Promise<import('../catalog').DiscoveryResult<VisionModelInfo>>;

  /** Static catalog the UI renders before live discovery returns or
   *  when the adapter doesn't support discovery. */
  staticCatalog?(): readonly VisionModelInfo[];
}

// ─── Image generation ───────────────────────────────────────────────

/** A generatable image model entry. Same shape conventions as
 *  ChatModelInfo/VisionModelInfo: id + label + description so the UI
 *  has rich dropdown options without each form re-parsing provider
 *  docs. */
export interface ImageGenModelInfo {
  id: string;
  label: string;
  description: string;
  /** Native resolutions the model accepts. Adapters reject sizes
   *  outside this list with a clear error. Free-form when undefined
   *  (HF models, where the underlying model decides). */
  supportedSizes?: readonly string[];
  /** Steerable styles, when the model supports them (DALL-E 3:
   *  'vivid' | 'natural'). Undefined = no style steering. */
  supportedStyles?: readonly string[];
  /** Quality tiers the model accepts. Genuinely provider-specific:
   *  DALL-E 3 takes 'standard' | 'hd', gpt-image-1 takes
   *  'low' | 'medium' | 'high' | 'auto', OpenRouter normalizes to the
   *  latter. Undefined = no quality control. */
  supportedQualities?: readonly string[];
  /** Aspect ratios the model accepts, for providers that steer by ratio
   *  rather than by pixel size. Undefined = not ratio-steerable. */
  supportedAspectRatios?: readonly string[];
  /** USD per image at default size. UI hint only. */
  pricePerImage?: number;
  /** Latency tier — useful when picking between same-provider models. */
  tier?: 'fast' | 'balanced' | 'quality';
}

/** A request option an image-gen adapter may or may not forward.
 *
 *  Declared per adapter so an option that will not survive the trip is
 *  REPORTED rather than silently discarded. Silent drop is the failure this
 *  interface exists to kill: an operator set size/style/quality on an
 *  OpenRouter worker, the UI showed them saved, and the adapter sent
 *  neither — with nothing in the trace to say so. See
 *  {@link ImageGenDispatcher.supports}. */
export type ImageGenParam =
  'size' | 'aspectRatio' | 'style' | 'quality' | 'negativePrompt' | 'seed' | 'inputImages';

/** One option the adapter chose not to send, and why.
 *
 *  `supports` is declared per PROVIDER, but the real gate is often per MODEL:
 *  the OpenAI images endpoint takes `style` on dall-e-3 and not on
 *  gpt-image-1, `quality` on those two and not on dall-e-2. A provider-level
 *  list cannot express that, so the adapter — the only layer that knows which
 *  model it is actually talking to — reports the difference here rather than
 *  dropping it. (Same role as `warnings` on the AI SDK's image result.) */
export type ImageGenWarning = {
  param: ImageGenParam;
  /** Model-specific reason, phrased for a reader deciding what to do next. */
  reason: string;
};

/** A picture handed IN to a generation: the reference for an edit or a
 *  variation. Bytes rather than a URL, because the source is a file node in
 *  the owner's own store and providers take base64 or multipart, never a link
 *  only we can reach. */
export interface ImageGenInput {
  bytes: Buffer;
  mimeType: string;
  /** Original filename, used where the provider takes multipart. */
  filename?: string;
}

export interface GenerateImageOptions {
  apiKey: string;
  /** Free-form prompt. No length cap at the interface layer; per-
   *  provider limits get enforced inside the adapter. */
  prompt: string;
  /** Reference images. Present ⇒ this is an EDIT, not a fresh generation:
   *  "make the sky orange in this one". An adapter that does not declare
   *  `inputImages` in `supports` must never be handed these — generating from
   *  scratch when an edit was asked for produces a confidently wrong picture
   *  and bills for it, so the caller refuses BEFORE spending. */
  inputImages?: readonly ImageGenInput[];
  /** Model id. Defaults to the adapter's documented default. */
  model?: string;
  /** Native resolution, e.g. '1024x1024' or '1792x1024'. Adapters
   *  validate against ImageGenModelInfo.supportedSizes. OpenRouter also
   *  accepts a tier ('1K' / '2K' / '4K'). */
  size?: string;
  /** Aspect ratio, e.g. '16:9'. The natural control for providers that
   *  steer by ratio (Imagen) or normalize across them (OpenRouter);
   *  ignored by the fixed-size APIs. */
  aspectRatio?: string;
  /** Style hint (provider-specific: DALL-E 3 = 'vivid'/'natural';
   *  others may ignore). */
  style?: string;
  /** Quality tier — DALL-E 3 uses 'standard'/'hd'; HF models may use
   *  'fast'/'balanced'/'quality'. Adapters ignore unknown values. */
  quality?: string;
  /** Negative prompt — what the image should NOT contain. Honoured
   *  by HF + Imagen; OpenAI doesn't accept it (silently ignored). */
  negativePrompt?: string;
  /** Random seed for reproducibility, when the provider exposes one. */
  seed?: number;
}

export interface GenerateImageResult {
  /** Generated image bytes. Adapters always materialize the bytes
   *  even when the provider returns a URL — callers shouldn't have
   *  to deal with URL-vs-bytes asymmetry across providers. */
  bytes: Buffer;
  /** MIME of the returned image — typically 'image/png' but Imagen
   *  may return jpeg, HF may return jpeg/png depending on model. */
  mimeType: string;
  /** Model id that did the work. Echoed back for traces. */
  model: string;
  /** What the provider billed for the call, in USD, when it says
   *  (OpenRouter's `usage.cost`). The spend recorder takes it as the cost. */
  reportedCostUsd?: number;
  /** Options the adapter deliberately did NOT send, because this MODEL has
   *  no such control. Empty/absent means everything the caller passed went on
   *  the wire. Callers must surface these rather than let a requested option
   *  look like it applied. */
  warnings?: readonly ImageGenWarning[];
  /** Provider's revised prompt, when it returns one (DALL-E 3 rewrites
   *  the user prompt for safety+quality and surfaces the revision).
   *  Caller can pass this back as `revised_prompt` metadata on the
   *  saved file node so the operator sees what the model actually
   *  rendered against. */
  revisedPrompt?: string;
}

export interface ImageGenDispatcher extends AdapterMeta {
  /** The subset of {@link GenerateImageOptions} this adapter actually puts
   *  on the wire. REQUIRED, and it must be honest: the caller reports every
   *  requested option outside this set back to the model and into the trace
   *  rather than pretending it applied. An adapter that starts forwarding a
   *  new option must add it here in the same commit. */
  supports: readonly ImageGenParam[];

  /** Generate an image from a prompt. Throws on auth/network/quota
   *  errors with the provider's verbatim message slice — same
   *  convention as the other dispatchers. */
  generate(opts: GenerateImageOptions): Promise<GenerateImageResult>;

  /** Static catalog the UI renders for the model dropdown. Most
   *  image-gen providers don't expose a programmatic models list
   *  (or they do but it returns chat models too) — so we ship a
   *  curated static list and don't implement discoverModels. */
  staticCatalog(): readonly ImageGenModelInfo[];
}

// ─── Embedding ──────────────────────────────────────────────────────

/** A text→vector model entry. Embedding pricing is input-only
 *  (the response is the vector, not a token stream — no output cost
 *  to bill). Native `dimensions` is exposed so the form can verify
 *  compatibility with the brain's `vector(768)` column before save. */
export interface EmbeddingModelInfo {
  id: string;
  label: string;
  description: string;
  /** Maximum input tokens accepted in a single call. */
  contextTokens?: number;
  /** USD per 1M input tokens. */
  inputPricePer1M?: number;
  /** Output vector dimension as the provider documents it. The form
   *  uses this to drive the dim-mismatch save block before the
   *  operator gets a 'won't insert' surprise at runtime. */
  dimensions?: number;
  /** Accepts non-text inputs (image / audio / file). Only OpenRouter's
   *  multimodal route and Google's gemini-embedding-2-preview today. */
  multimodal?: boolean;
}

/** Inputs the embedding dispatchers accept. Same shape as the
 *  pre-adapter @mantle/embeddings package — keeps the public API
 *  stable while the dispatch path swaps underneath. */
export type EmbedInput =
  | string
  | { type: 'text'; text: string }
  | { type: 'image'; url: string }
  | { type: 'audio'; url: string }
  | { type: 'file'; url: string; mimeType?: string };

export interface EmbedRequest {
  apiKey: string;
  model: string;
  /** Single-element array for single-text calls; batch is the common path
   *  (extractor + recall batch many at once for cache + API efficiency). */
  input: EmbedInput[];
  /** Truncate to this dim where supported. OpenAI's text-embedding-3-*
   *  family honours it (truncation by MRL); Google's gemini-embedding-2
   *  honours it as `output_dimensionality`. Everything else ignores. */
  dimensions?: number;
  /** Per-call base URL override for self-hosted / OpenAI-compatible routes.
   *  Lets the embedding config point primary and backup at different hosts
   *  serving the SAME model (failover). The `local` adapter honours it;
   *  fixed-endpoint cloud adapters ignore it. */
  baseUrl?: string;
  /** When true, the request is dispatched through the Tailscale forward-proxy
   *  ({@link tailnetFetch}) so a `baseUrl` pointing at a tailnet host reaches a
   *  box behind NAT. Honoured by the `local-embedding` adapter; inert when no
   *  proxy is configured. */
  viaTailnet?: boolean;
  /** Texts per HTTP request for the `local-embedding` adapter. Lets the embedding
   *  config tune throughput per-owner (small on a CPU box so a request fits the
   *  timeout, large on a GPU). Null/undefined → the adapter's own
   *  `MANTLE_LOCAL_EMBED_BATCH` env → 16. Ignored by cloud adapters. */
  localEmbedBatchSize?: number;
  /** Per-request timeout (ms) for the `local-embedding` adapter. Null/undefined
   *  → `MANTLE_LOCAL_EMBED_TIMEOUT_MS` env → 120000. Ignored by cloud adapters. */
  localEmbedTimeoutMs?: number;
}

export interface EmbedResult {
  vectors: number[][];
  /** Server-reported model id (so callers can verify their slug landed
   *  where they expected — direct providers sometimes alias). */
  model: string;
  /** Total input tokens billed. Undefined when the provider doesn't
   *  report (Cohere v2 omits, some HF routes too). */
  tokensIn?: number;
  /** What the provider billed for the call, in USD, when it says
   *  (OpenRouter's `usage.cost`). The spend recorder takes it as the cost. */
  reportedCostUsd?: number;
}

export interface EmbeddingDispatcher extends AdapterMeta {
  /** Embed a batch. Adapters that don't support multimodal input throw
   *  a clear error on non-text items rather than silently truncating —
   *  surfaces "you picked a text-only model but sent an image" at the
   *  point of failure rather than as a confused empty result. */
  embed(req: EmbedRequest): Promise<EmbedResult>;

  /** Optional: whether this adapter will accept the given input. Text-only
   *  adapters return false for non-text items so the caller can route
   *  multimodal inputs to OpenRouter (the only multimodal-capable path)
   *  instead of failing at request time. Default = true. */
  acceptsInput?(input: EmbedInput): boolean;

  /** Live-discover available embedding models. Each adapter does the
   *  cross-reference between its provider's list endpoint and its own
   *  static catalog. OpenRouter publishes `/v1/embeddings/models`
   *  separately from `/v1/models`; OpenAI returns embeddings inline
   *  in `/v1/models` (filtered by id pattern); Google requires a
   *  capability filter (`supportedGenerationMethods` includes
   *  `embedContent`). */
  discoverModels?(credential: ProviderCredential): Promise<DiscoveryResult<EmbeddingModelInfo>>;

  /** Curated fallback list. Used by the workers form when no API key
   *  is configured yet (so the dropdown isn't empty in create mode)
   *  AND as a last-resort if discovery errors. */
  staticCatalog?(): readonly EmbeddingModelInfo[];
}

// ─── Decision (typed answers, no prose) ─────────────────────────────

/** One question for a decision model. Three shapes, mirroring TypeSafe's
 *  primitives: `choice` picks one key from `criteria`; `score` places the
 *  state on an ORDERED rubric (index 0 = lowest); `noul` is a yes/no whose
 *  answer is the probability of "yes". Write `instructions` as one direct
 *  question and name the state fields it refers to in backticks — the model
 *  reads literally, so contrastive criteria ("not for …") pay off. */
export type DecisionQuestion =
  | { type: 'choice'; instructions: string; criteria: Record<string, string> }
  | { type: 'score'; instructions: string; criteria: readonly string[] }
  | { type: 'noul'; instructions: string; criteria?: { true?: string; false?: string } };

/** One answer. `confidence` (0-1) is the SHAPE of the distribution — 1 when
 *  all mass sits on one option, 0 when it is flat — and is the number the
 *  caller gates on; `probabilities` say WHICH options were likely. A `noul`
 *  has no separate confidence: its probability is the whole answer. */
export type DecisionAnswer =
  | {
      type: 'choice';
      choice: string;
      confidence: number;
      probabilities: Record<string, number>;
    }
  | {
      type: 'score';
      /** Probability-weighted mean over the rubric indexes (fractional). */
      score: number;
      confidence: number;
      probabilities: Record<string, number>;
    }
  | { type: 'noul'; probability: number };

/** The decider's privacy level. `zdr`: zero-data-retention routing and no
 *  data collection (the default). `no_training`: no data collection only, for
 *  a model with no zero-retention route. An adapter never loosens it by
 *  itself after a failure: an admin chooses `no_training`. */
export type DecisionPrivacy = 'zdr' | 'no_training';

export interface DecisionOptions {
  apiKey: string;
  model: string;
  /** The evidence: a string, a JSON object (preferred — every part has a
   *  name the questions can point at) or an array. Text, and pictures as
   *  `{type: 'image_url', image_url: {url: <PNG or JPEG data URL>}}` parts
   *  for a model whose profile says it takes them (`decide()` checks; see
   *  DECISION_PICTURE_LIMITS in @mantle/client-types). */
  state: unknown;
  questions: Record<string, DecisionQuestion>;
  /** What the provider may do with the state, which can hold the owner's
   *  documents. Unset = `zdr`. */
  privacy?: DecisionPrivacy;
  /** Hard ceiling; the adapter aborts and throws past it. */
  timeoutMs?: number;
}

export interface DecisionResult {
  answers: Record<string, DecisionAnswer>;
  /** Echo of the model the provider actually served. */
  model: string;
  tokensIn?: number;
  tokensOut?: number;
  /** Provider-reported USD cost (OpenRouter `usage.cost`). */
  reportedCostUsd?: number;
}

export interface DecisionDispatcher extends AdapterMeta {
  /** One evaluation: all questions answered in one parallel pass. */
  decide(opts: DecisionOptions): Promise<DecisionResult>;
}

// ─── Rerank (a query and passages in, their order out) ──────────────

export interface RerankOptions {
  apiKey: string;
  model: string;
  query: string;
  /** The passages, as plain text. */
  documents: readonly string[];
  /** Hard ceiling; the adapter aborts and throws past it. */
  timeoutMs?: number;
}

export interface RerankResult {
  /** The documents' indexes, best first, with the model's relevance score.
   *  An index the model left out is not here. */
  order: Array<{ index: number; score: number }>;
  /** Echo of the model the provider actually served. */
  model: string;
  /** Tokens the provider counted (OpenRouter `usage.total_tokens`). */
  tokensIn?: number;
  /** Provider-reported USD cost (OpenRouter `usage.cost`). */
  reportedCostUsd?: number;
}

export interface RerankDispatcher extends AdapterMeta {
  rerank(opts: RerankOptions): Promise<RerankResult>;
}
