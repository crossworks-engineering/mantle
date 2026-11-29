# Models: live provider model-catalog explorer

> **Status: BUILT.** A read-only Review-group page (`/models`) that, for a chosen
> provider, hits that provider's public "list models" API and shows pricing,
> context window, type, and modality per model, plus the **verbatim raw JSON**
> the API returned. "As much information as the API returns."

Pick a provider from the dropdown; the page fetches its catalog server-side
(using your stored API key, resolved via `@mantle/api-keys`) and renders a
master-detail list. Search/sort/type-filter happen client-side over the fetched
list. OpenRouter needs no key (its catalog is public) and is the richest source.

## Why this exists

The app already fetched OpenRouter's `/api/v1/models` for context windows +
vision ([`packages/tracing/src/model-context.ts`](../packages/tracing/src/model-context.ts)),
but that only kept two fields. This surfaces the full picture for **every**
supported provider so you can compare pricing/context/capabilities in one place.

## Layers

| Concern                                                  | Where                                                                                           |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Per-provider fetch + parse + cache                       | [`server/web/lib/model-explorer.ts`](../server/web/lib/model-explorer.ts)                       |
| API route (`GET /api/models?provider=&keyId=&refresh=1`) | [`server/web/app/api/models/route.ts`](../server/web/app/api/models/route.ts)                   |
| Server page (`?provider=` → SSR fetch)                   | [`jackdaw/app/(app)/models/page.tsx`](<../jackdaw/app/(app)/models/page.tsx>)                   |
| Master-detail UI + raw-JSON pane                         | [`jackdaw/app/(app)/models/models-client.tsx`](<../jackdaw/app/(app)/models/models-client.tsx>) |
| Nav entry (Review group)                                 | [`jackdaw/components/layout/sidebar-nav.tsx`](../jackdaw/components/layout/sidebar-nav.tsx)     |
| Provider catalog (ids = `api_keys.service`)              | [`packages/voice/src/providers.ts`](../packages/voice/src/providers.ts)                         |

## Per-provider coverage

Provider ids are the canonical `@mantle/voice` `SUPPORTED_PROVIDERS` ids, which
double as the `api_keys.service` strings, so the key lookup is a 1:1 match.
Each provider exposes a different amount through its list API; the normalised
columns are best-effort and the raw pane always shows everything.

| Provider                           | Endpoint                               | Key? | Rich fields returned                                                                                                        |
| ---------------------------------- | -------------------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------- |
| OpenRouter                         | `/api/v1/models?output_modalities=all` | none | id, name, description, context, prompt/completion + extra pricing, modality, created; `kind` comes from `output_modalities` |
| Google (Gemini)                    | `/v1beta/models`                       | key  | displayName, description, input/output token limits, methods → type                                                         |
| Mistral                            | `/v1/models`                           | key  | id, description, max_context_length, vision capability                                                                      |
| Cohere                             | `/v1/models`                           | key  | name, context_length, endpoints → type                                                                                      |
| xAI                                | `/v1/language-models`                  | key  | id, modalities, per-token prices (surfaced verbatim)                                                                        |
| Anthropic                          | `/v1/models`                           | key  | id, display_name, created_at                                                                                                |
| OpenAI                             | `/v1/models`                           | key  | id, created (sparse, no pricing/context via API)                                                                            |
| DeepSeek                           | `/models`                              | key  | id (sparse)                                                                                                                 |
| Hugging Face                       | router `/v1/models`                    | key  | id (sparse)                                                                                                                 |
| Deepgram / ElevenLabs / AssemblyAI | ,                                      | ,    | voice/transcription only → reported "no catalog"                                                                            |

## Notes

- **Which key:** `keyId` (the agent form's picked key) lists with that key;
  it must be one of the owner's keys and this provider's, else 404 (another
  owner's key reads as missing) or 400. Without it, the provider's own key on
  file (`findProviderKeyId`: the `default` label, else the oldest key of that
  service, ties by id; a stable order, so reading a key never moves the
  pick). A key saved on /settings/keys under any other label
  used to answer `needsKey`, so the agent form listed no models for it.
- **Errors:** a provider's refusal is a fixed sentence from
  `publicProviderErrorMessage` (a 401 reads "The provider refused the API
  key. (anthropic, HTTP 401)"), never the provider's body.
- **Caching:** successful fetches are cached per provider AND key for 5
  minutes (process-global); a keyless catalog (OpenRouter) keeps one entry.
  The header **Refresh** button busts it (`?refresh=1`).
- **Pricing units:** OpenRouter prices are USD/token → shown as USD per 1M
  (input/output); other priced dimensions (image, web_search, cache) surface
  verbatim under "Other pricing". xAI's integer prices are shown as-is to avoid
  a wrong unit conversion.
- **The type filter is catalog data, not a name guess.** For OpenRouter, `kind`
  is read from `architecture.output_modalities` (`speech` → tts,
  `transcription` → stt, `embeddings`, `rerank`, `video`, `image`, else chat).
  The slug-substring heuristic remains only for the providers whose list API
  returns bare ids (OpenAI, DeepSeek, Hugging Face). `output_modalities=all`
  is what makes the non-chat buckets appear at all — the bare call returns the
  text-out slice, and it also made the separate `/v1/embeddings/models` fetch
  (and its hardcoded kind override) unnecessary: `all` is a superset.
- **Security:** the route is owner-scoped (the gate answers its owner caller,
  `ownerCaller()`); stored API keys are
  resolved server-side and never reach the client.
- Adding a provider with a list API is one entry in `FETCHERS` + a pure parser
  (unit-tested in [`server/web/lib/model-explorer.test.ts`](../server/web/lib/model-explorer.test.ts)).

## The model check: does a box run the default models?

The shipped default of every AI worker and every shipped agent is in the
system manifest (`server/web/lib/system-manifest/manifest.ts`). A fresh box
is seeded with them. On an existing box a worker's or an agent's model is
the operator's choice, and an upgrade never overwrites it. So a box can run
other models than the defaults, by choice or because it was set up before a
default changed. The model check says where. It only reports; it changes
nothing.

Per row (each worker kind, then each shipped agent by slug): the status, the
box's provider and model, and the default's.

| Status    | Means                                                                                                |
| --------- | ---------------------------------------------------------------------------------------------------- |
| `ok`      | The box runs the default. A worker on its declared alt route (the xAI voice route) is ok too.        |
| `drift`   | Another provider or model. A worker's params that name a model (a key ending in `_model`) count too. |
| `missing` | No agent row, or no enabled worker of the kind (`required` marks a worker every memory core needs).  |
| `off`     | The agent is switched off.                                                                           |

The worker row is the one the runtime runs (`getDefaultWorker`). An agent's
default provider is OpenRouter. A specialist seeded with a `<SLUG>_MODEL` env
override shows as `drift`: the report compares with the shipped default.

Four ways to read it, one report (`lib/system-manifest/model-check.ts`):

- **Over MCP** (an Admin user's own client): `config_models_check`;
  `only_not_ok: true` returns only the rows not `ok`. The settings area.
- **HTTP:** `GET /api/config/models` (the settings area).
- **On the box:** `pnpm -C server/web models:check` (add `--json`), or in the
  image `docker exec mantle_web bun server/web/scripts/model-check.ts`.
- **The whole fleet** (from a dev machine):
  `node scripts/fleet-model-check.mjs [label ...] [--json] [--all] [--fleet=<file>]`. It reads
  the boxes from `.mantle-fleet.json` and runs each box's own check over ssh,
  so each box is judged against the defaults of the release it runs. A box
  on a release before the check says to roll it first.

Config values only (kind, slug, provider, model id): never a prompt, a key, a
base URL or anything a user wrote, so a client box's report may leave the box.
