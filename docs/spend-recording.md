# Spend recording

How a provider call's usage (tokens, units, cost) gets onto the trace, the
step and the rollups that read them. One recorder, one recording point, one
usage shape (architecture plan A10 #5).

## The rule

Every provider call goes through the `@mantle/voice` adapter registry, and
every adapter the registry hands out is wrapped to record its own call. No
caller records spend by hand, and no caller adds a cost or a token count to
a total. A caller that needs a total reads it from the trace in context.

| Piece            | Where                                                                                                                                                   | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Recording point  | [`packages/voice/src/adapters/spend.ts`](../packages/voice/src/adapters/spend.ts), wired in [`registry.ts`](../packages/voice/src/adapters/registry.ts) | `getChatAdapter`, `getDecisionAdapter`, `getRerankAdapter`, `getEmbeddingAdapter`, `getVisionAdapter`, `getImageGenAdapter`, `getTtsAdapter`, `getSttAdapter` (and the `list*Adapters`) hand out the adapter wrapped: each call that returns writes its usage. Chat and stream record outside the retry wrapper, so a retried call is one recording. A call that throws records nothing. A recording that throws (a broken result or options shape, a failing recorder) is logged and dropped: the paid result is always returned. The raw adapter objects are not exported from `@mantle/voice`. |
| The one recorder | [`packages/tracing/src/spend.ts`](../packages/tracing/src/spend.ts)                                                                                     | `recordUsage(usage)`: prices the call and hands it to the attribution. `captureLlmUsage(raw, model)` reads a raw provider response for the one call outside an adapter (below) and writes through `recordUsage`.                                                                                                                                                                                                                                                                                                                                                                                  |
| Attribution      | [`packages/tracing/src/store.ts`](../packages/tracing/src/store.ts) `attributeUsage`                                                                    | Reads the trace, step and prelude from `AsyncLocalStorage`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

### The usage shape

`ProviderUsage` (`@mantle/tracing`):

- `capability`: chat, decision, embedding, vision, image_gen, tts, stt, research,
  rerank (the search reranker: its cost counts, its tokens are not completion
  tokens and stay on the step meta only);
- `provider`: the adapter's provider id;
- `model`: the id the trace shows. Chat and decisions show the id the provider
  served (as they always did); vision shows the configured id; embeddings the
  requested id; image, speech and transcription the id the adapter echoes;
- `priceAs`: the ids the price table is tried on, in order: the requested id,
  then the served one;
- `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`:
  `inputTokens` is the prompt without its cache-write tokens and with its
  cache reads (the price table prices the reads out of it). A provider that
  counts the writes inside its prompt total takes them out in its adapter:
  OpenRouter, whose `prompt_tokens_details` is a "breakdown of prompt tokens"
  ([its API reference](https://openrouter.ai/docs/api-reference/overview),
  `ResponseUsage`), in `openrouter-chat.ts` (`orPromptTokens`) and in
  `captureLlmUsage`. For an embedding, `inputTokens` is its input;
- `units`: for a call not billed by the token: `images` (1 per image),
  `characters` (speech: the text length), `audio_seconds` (transcription: the
  duration the provider reports);
- `reportedCostUsd`: the provider's quoted cost (OpenRouter `usage.cost`), on
  every capability whose adapter returns it ("Cost", below).

### Where it lands

- **The trace totals** (`traces.tokens_in`, `tokens_out`, `tokens_cache_read`,
  `tokens_embed`, `cost_micro_usd`), written when the trace closes:
  - `tokens_in`, `tokens_out`, `tokens_cache_read`: completion tokens only
    (chat, stream, decision, vision, research). Input includes the
    cache-write tokens. These, and only these, feed the **member token
    budget** (`tokens_in + tokens_out`);
  - `tokens_embed`: an embedding call's input tokens, kept apart (migration
    0289), so embedding a large result never spends a member's budget;
  - `cost_micro_usd`: every priced call, embeddings included. It feeds a run
    item's cost and so the run budget.

  The dashboards and rollups (spend by day, by agent, the traffic window)
  show `tokensEmbed` as its own number beside the completion tokens.

- **The running step's meta** (`model`, `provider`, `tokens_in`, `tokens_out`,
  `cache_read`, `cache_write`, the unit key, `cost_micro_usd`, and the counts
  `timed_out` and `unpriced` where they apply): numbers are
  summed over the step's calls, `model` and `provider` name the last one.
  Spend-by-model reads these. Only a step of the same trace takes it: a
  delegated agent's trace never writes onto its parent's tool step.
- **A prelude step** when no trace is open yet (a responder turn's context
  load and decider calls): the trace that opens next takes it.
- **A charged trace** (`chargeTo(target, fn)`): the totals only, never a
  step. A trace opened inside `fn` is its own: its work's usage lands on it
  and its steps, not on the target. For work beside a step rather than inside it (a narrated status line,
  `server/api/src/turn-narration.ts`) and work after the trace closed (the
  follow-up suggestion, `server/api/src/turn-suggestion.ts`, given the turn's
  `spendTarget()` by `packages/runtime/src/assistant/run-turn.ts`).
- **A trace that already closed**: an increment on its row, written after its
  close write so the absolute close values cannot land on top of it.
- **No trace, no prelude, no target**: nowhere. The call still runs; its
  usage is not kept (a route with no trace, a background embed outside one).
  A spending tool called there gets a trace of its own first (below, "A
  spending tool outside a trace").

### Cost

One call, one cost, from the first source that has one:

1. **The provider's reported cost** (`reportedCostUsd`). OpenRouter puts the
   billed cost in every reply (`usage.cost`; its `usage: { include: true }`
   request field is deprecated and has no effect). Every OpenRouter adapter
   reads it with the one reader (`packages/voice/src/adapters/reported-cost.ts`)
   and returns it: chat, stream, decision, embedding, vision (one image, a
   document, several images, a parsed PDF page), image generation and
   transcription. `REPORTS_COST` (`packages/voice/src/adapters/spend.ts`) is
   the list of provider and capability pairs that do this;
   `openrouter-cost.test.ts` holds each OpenRouter pair to it with a made-up
   reply. OpenRouter speech is not on the list: its reply is raw audio with no
   cost, and the cost lookup by generation id would be a network call.
2. **A free route** (`isFreeCall`): the `local` provider (a self-hosted model,
   the bundled embedder) and an id that ends `:free`. $0, and that is true.
3. **The static table** in
   [`packages/tracing/src/pricing.ts`](../packages/tracing/src/pricing.ts), tried
   on `priceAs` in order. Token prices, and unit prices for the models billed
   by the unit where no reply carries a cost (speech by the character, xAI
   transcription by the second).

Recording spend never makes a network call: no price lookup per request.

**One row per model.** The table is read by a key (`priceKey`): lowercase,
without a leading `~`, without the vendor prefix, a version's dots as dashes.
So `openai/text-embedding-3-large` (OpenRouter) and `text-embedding-3-large`
(a direct OpenAI route) are one row, and `anthropic/claude-sonnet-5.5` and
`claude-sonnet-5-5` are one row. Never add a second row for another spelling.

**An unpriced call is marked, never a silent $0.** A call with none of the
three sources is recorded at $0 with `unpriced: 1` on its step meta (a count,
summed over the step's calls like `timed_out`), and one log line per provider
and model per process names the model. It applies to a call with tokens, and to every image, speech, transcription and embedding call that returned (some providers return no token count for an embedding). Spend by model
(`server/web/lib/metrics.ts`, `GET /api/debug/spend`) gives the count per
model as `unpricedCalls`: that model's cost is too low by what those calls
cost. The fix is a row in the price table.

**Every shipped model has a source.**
`server/web/lib/system-manifest/priced-defaults.test.ts` walks the manifest
agents, the manifest workers (default route, alt route, the models in their
params) and the embedders onboarding offers. It fails when one has no reported
cost, no free route and no price row; a token-billed one must have a price row
as well, as a floor under the reported cost. A new shipped model gets its row
in the same change: the provider's public price list, with the source and the
date in a comment.

Old trace rows are not changed by the fix itself: a call recorded at $0
before this rule stays $0, with no mark, until a person runs the backfill
(below).

Why: on 2026-11-26 a box showed about 13 USD of spend where the provider had
billed about 75. The OpenRouter vision reads built their result without the
cost the reply carried, and the shipped read model had no price row, so tens
of thousands of calls were recorded with their tokens and $0. The same fault
was in the embedding, image and transcription adapters, which never read the
cost; and a bare embedding id and the direct Anthropic ids missed the table by
their spelling.

### Backfill of old $0 steps

The maintenance task `spend-backfill`
([`server/web/lib/maintenance/spend-backfill.ts`](../server/web/lib/maintenance/spend-backfill.ts),
`docs/maintenance-runner.md`) prices the steps stored before the fix. A
person starts it; nothing runs it by itself.

**What it writes is the list price, not the billed cost.** It reads a
stored step's model and token counts and prices them with the live path's own
code (`priceUsage`), by the price rules of the day it runs. The bill itself
is gone: a list price knows no discount, no cache write and no price tier,
and a step with several calls is priced on the model its meta names.
Calibration: on one box, measured on 2026-11-26, the list-price total of the
vision model's stored tokens was about 8 percent above the provider's bill
for the same calls (the dry run prints this line too). Each step it changes
is marked, so the number is never taken for a billed one:

```json
"cost_micro_usd": 1237500,
"cost_backfill": { "micro_usd": 1237500, "basis": "list_price", "at": "2026-11-27T08:00:00Z" }
```

A step is priced when it has usage (tokens, or a unit count), a recorded
cost of exactly 0, no mark, and a price. It is left at $0, and counted in
the report, when:

- its route is free (`isFreeCall`), or a call of it timed out;
- its model has no price row (still unpriced);
- its few tokens round to $0;
- it has tokens but no `cost_micro_usd` key at all. That is the shape from
  before the one recorder (`tokensIn` / `tokensOut` / `adapter` on the
  meta): its cost reached the trace total by another path, so a write here
  could count it twice.

A cost above 0 is never touched. The model is read from the step's meta
only, never guessed; the provider is the meta's, else the one the step's
input names, else the first word of the adapter's name, and it decides
nothing but the free check.

**The backfill never makes a live run pause.** A run's spent amount is what
its budget reads, and a list price must not stop work in progress. So a step
with a price is left when its trace is the trace of an item
(`run_items.trace_ref`) of a run that has not ended. Its trace total, its
run item and the run's spent amount stay as they are. The dry run counts
these steps on their own line, with the USD they would add
(`left: run still open`), and they are not in the total. A run has ended
when the engine stamped `runs.completed_at`: its finish and its cancel both
do, and nothing else does, so the rule reads that column and keeps no list of
states (a paused run has not ended). A later backfill run, after the run
has ended, prices them: nothing new is needed, a second run is always safe.

The stored copies of a cost, and what the backfill does with each:

| Store                                                            | What it is                                                  | Backfill                                                                                       |
| ---------------------------------------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `trace_steps.meta.cost_micro_usd`                                | the step's cost                                             | written, with the mark                                                                         |
| `traces.cost_micro_usd`                                          | the trace total                                             | plus the sum of its steps' amounts                                                             |
| `run_items.cost_micro_usd`                                       | a copy of the item's trace total, taken when the item ended | plus the same, by `trace_ref`, of a run that has ended only                                    |
| `runs.spent_micro_usd`                                           | the sum of the run's item costs, read by the run budget     | plus the same, of a run that has ended only. A run that has not ended is never changed (above) |
| `meta.child_cost_micro_usd` on a parent's delegation step        | a note of what the child trace cost when it returned        | left: nothing sums it, and the child trace it names holds the corrected total                  |
| a cost inside a step's output or a pending budget question       | a note of what was known at that moment                     | left                                                                                           |
| spend by day, by agent, by model, the dashboards, a run's cost   | read live from the rows above                               | nothing to do                                                                                  |
| token counts (`traces.tokens_*`, step tokens), the member budget | not costs                                                   | never changed                                                                                  |

Spend by usage that is on no step (a narrated status line, a follow-up
suggestion: charged to the trace total only) has no stored record to price,
so the backfill cannot see it.

It can run while the box works. It walks `trace_steps` once by id, a page
at a time, and writes each page in one short transaction (the steps, their
traces, the run rows). It takes only steps of a trace that closed more than
an hour ago: the live recorder writes a running trace's totals as absolute
values, and a run item copies its trace's cost just after the close. A stop
at any point loses nothing, and a second run changes nothing: a marked step
is not read again.

`--undo` takes out exactly what the marks record: each marked step's cost
goes back to 0, its mark is removed, and its amount comes out of the same
totals, only while the step's cost is still what its mark says.

## The one call outside an adapter

The research tools (`web_search`, `web_search_pro`,
[`packages/tools/src/builtins-research.ts`](../packages/tools/src/builtins-research.ts))
call OpenRouter through its SDK directly, because the request carries
Perplexity parameters the chat adapter does not model. Its raw response goes
through `captureLlmUsage`, which reads camelCase and snake_case usage, cache
reads and cache writes.

## Model keys stay on the model path

An http tool may not carry an AI provider's key (a `{{secret:<service>/...}}`
ref whose service is a provider id, `SUPPORTED_PROVIDERS` in
`packages/voice-client/src/providers.ts`). The http path sends a request and
keeps its status and length; it never reads a reply's cost, so a model call
through it reaches no trace. One rule, `providerKeyRefusal`
(`packages/tools/src/secret-ref-gate.ts`), asked when a tool is made or
changed (`createTool`, `updateTool`) and when it runs (`dispatchHttp`, before
the vault is read), so a row from before the rule or from a connector's sync
is held too. The way to a model is the built-in `model_call`, which goes
through the chat adapter like any other call.

Not covered: the API Console (`server/web/app/api/dev-tools/proxy/route.ts`),
where a person with the settings area sends a request by hand, vault refs
included. A trusted person's own test request; its cost is not traced.

Why: on 2026-11-10 a mini app's http tools sent a box's OpenRouter key
straight to OpenRouter. About $47 of model calls reached no trace, and the
cost screen showed $3.

## A spending tool outside a trace

A builtin that starts paid model work on the owner's provider key
(`startsModelWork` with spends `ownerKey`: `model_call`, `summarize_text`,
`extract_from_image`, `generate_image` and the rest; not `search_chunks`,
whose cached query embedding is the most-called MCP tool),
called where no trace is open and nothing is charged (an app's tool broker,
an MCP client, a `/api/v1` route), runs in a `tool_call` trace of its own
with one `llm_call` step (`withSpendTrace`,
`packages/tools/src/dispatch.ts`; migration 0369). Its usage lands there:
`data.tool` names the tool, the row's login the user it ran for. A call inside
a turn, a run item or any other trace is counted there, as before. A free
tool opens nothing, so an app that polls writes no rows.

## Reading a total

- A run item's cost (its row, and so the run budget) is its own `run_item`
  trace's totals, read by `server/web/lib/runs/execute-item.ts` once the tool
  returns. A worker step does the same in
  `server/api/src/workflows/runs-worker-turn.ts`.
- A delegated agent's cost is its child trace's totals
  (`packages/runtime/src/agent/invoke-agent.ts`).

## Pins

`eslint-rules/spend-recording.mjs` counts two patterns, each 0 outside its
named list (the scoreboard, `bun run arch:check`, pins the numbers; the lint
flags a file outside the list):

- `spend_handSpend`: a call of `recordUsage`, `captureLlmUsage` or
  `attributeUsage`, or a hand addition to a usage total (`costMicroUsd +=`,
  `tokens.in +=`, ...). Named: the recorder, the attribution, the recording
  point, the research tool.
- `spend_providerBypass`: an import of the unwrapped contract registry
  (`@mantle/voice-client/adapters/registry`, with or without `src/` and a
  file suffix), a `registeredChatAdapter(` call, `new OpenRouter(`, the
  OpenAI speech calls (`transcribeAudio`, `synthesizeSpeech`) outside their
  adapters, or a call on a raw built-in adapter object
  (`openrouterChatAdapter.chat(`, `openaiEmbedding.embed(`; the objects are
  not exported from `@mantle/voice`, this keeps a deep import from bringing
  one back). Named: the registry wrapper, the OpenRouter chat adapter, the
  two OpenAI speech adapters, the research tool.

`eslint-rules/spend-recording.test.ts` also checks that every lookup the
contract package exports has a recording twin in `@mantle/voice`, and that
the `@mantle/voice` barrel exports no raw adapter object.

## Named changes (A10 #5)

Recorded per call path in
[`packages/runtime/src/agent/spend-recording.test.ts`](../packages/runtime/src/agent/spend-recording.test.ts):
its first commit recorded main, the move changed only the cells below.

Paths that newly record spend (main recorded nothing on the trace):

- `summarize_text` and `extract_from_image` tools: their chat and vision
  calls (main put hand `tokens_in`/`tokens_out` on the step, no cost);
- `generate_image`, speech (`synthesize_speech`, Telegram voice replies),
  transcription (Telegram voice notes, `video_ingest`): units and `$0` on the
  step (no unit prices), nothing on the trace totals;
- embeddings inside a trace (the `embed_batch` step: query embeds of a turn's
  context load and search tools, an extractor run's chunk embeds, the chunks
  of a spilled tool result a `query_result` call embeds): input tokens on the
  trace's `tokens_embed` (never `tokens_in`), cost where the model is in the
  price table (`openai/text-embedding-3-*`), `$0` for the local embedder;
- narration (one cheap chat call per narrated status line) and the follow-up
  suggestion: on the turn's trace totals;
- the research tools called with no step handle (an MCP or `/api/v1` call
  inside a trace).

Caps and budgets that now see spend they did not see:

- **Member token budget** (`packages/content/src/member-turn-ledger.ts`, tokens
  in + out of a login's team `responder_turn` traces per day, 2,000,000 by
  default): counts completion tokens only, as main did. Embedding tokens land
  in `tokens_embed` and never count: one `query_result` over a spilled 1 MB
  result embeds about 200 chunks (about 250,000 tokens), which would have been
  about 12% of the day's budget. What it now also counts, all of it chat:
  - narration, when the team turn is streamed with narration on: one call per
    narrated tool step (thinking steps are not narrated), its input the
    built-in system prompt (764 characters, about 190 tokens) plus the
    grounded status line (about 10 tokens), its output at most `max_tokens`
    (32 by default): about 200 in + 32 out, at most about 230 tokens a
    narrated step. A turn with 5 tool steps adds about 1,150, about 0.06% of
    the default budget. A narrator worker with a longer system prompt or a
    higher `max_tokens` costs more in proportion;
  - the turn's own summaries and vision calls (`summarize_text`,
    `extract_from_image`), which are completions.
- **Run budgets** (`runs.budget_micro_usd`, `spent_micro_usd`): a run item's
  cost now includes every priced provider call its tool makes (summaries,
  vision, embeddings on a priced model), where main counted only the research
  tools' Sonar spend. A run with such items pauses for "raise or cancel?"
  sooner. Units-only calls (image generation, speech, transcription) stay
  `$0` unless the provider quoted a cost, and the local embedder is `$0`.
- The daily turn cap counts turns, not spend: unchanged. The decider's pools
  and breaker count calls, not spend: unchanged (the decider's recorded
  numbers are the same).

Rollups and views whose numbers change:

- Spend by day, by agent, the traffic window (`server/web/lib/metrics.ts`):
  cost higher by the newly recorded paths above; a new `tokensEmbed` number
  (`extractor_run` and `content_ingest` traces carry most of it); the
  completion token numbers rise only by the newly recorded completions.
- Spend by model (step meta): new rows for embedding, image, speech and
  transcription models (their calls, units, and cost where priced); every LLM
  step's meta names its `provider`; a step with several calls (a multi-page
  vision step, an embed step with several batches) shows their sum, where main
  showed the last call's.
- Fallback pricing tries the requested id, then the served one: main priced
  the tool loop and the decider on the requested id only, and the summarizer,
  reflector, archive and extractor on the served id only. A call whose served
  id is missing from the table but whose requested id is in it (a direct
  provider answering under a dated id) now prices, where it read `$0`.
- Cache writes on OpenRouter (A10 #5 fix round 1): OpenRouter's
  `prompt_tokens` already holds the cache-write tokens, so the chat adapter
  and the research reader take them out of the input once, and the recorder
  adds them back: the trace's input is the provider's prompt total. Before,
  a cache-writing OpenRouter call (an Anthropic model behind OpenRouter
  writing its prompt cache) counted its writes twice in `tokens_in` (main did
  the same in its tool loop). The step's `tokens_in` is the prompt without
  the writes, `cache_write` the writes. Research (Sonar) reports none today:
  its trace input is unchanged from main.
