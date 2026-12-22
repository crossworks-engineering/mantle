# Onboarding: from a clean memory core to a working assistant

> A fresh Mantle install boots into a working memory core with **no SQL and no env
> editing**: install (or `bun run start` the memory core and `bun run dev:fe` the UI from a
> [mantle-client](https://github.com/crossworks-engineering/mantle-client) checkout) → open
> the browser → create an account → walk a resumable wizard that adds model
> keys, provisions the assistant + specialists + AI workers, runs a sanity check, captures the memory core's **purpose**, and shapes
> the assistant's personality. Everything it sets up is editable later under
> Settings.

Shipped 2026-06. Route `/onboarding`; signup at `/login` (first-run mode). Both
screens live in the jackdaw repo (`app/onboarding`, `app/login`) since the
2026-08-13 split; this repo keeps the API side (`/api/auth/signup`, the
provisioning and the onboarding-state helpers). A memory core with no owner UI of its
own (a headless box) is onboarded from the Jackdaw desktop app or with the
terminal wizard: see section 8.

---

## 1. Why this exists

Before this, a new install was author-only: you hand-inserted a row into
`auth.users` with `psql`, filled `ALLOWED_USER_ID` in `.env`, restarted, then
hand-built every agent and AI worker at `/settings/*`. The onboarding system
removes all of that so an open-source user can go from clone to a memory core that
remembers, in minutes.

---

## 2. From-scratch bootstrap

Three pieces make a clean boot possible (`docs/architecture.md §7` for auth):

- **Signup replaces the manual SQL.** `server/web/app/api/auth/signup/route.ts`
  creates the first `auth.users` row (bcrypt cost 12) and signs you in. It is
  open **only while `auth.users` is empty**: single-user, so the door closes
  after the first account (403 thereafter). `/login` renders **Create your
  account** when `countUsers() === 0`, otherwise the normal sign-in. On a box
  the installer set up, signup also asks for the **setup code** (section 8),
  so the first stranger to reach a fresh box cannot claim it.
- **Zero-config owner resolution.** `ALLOWED_USER_ID` is now optional. The
  agent, the workers (`files-watch`, `docs-sync`), and the MCP server resolve
  the owner via `resolveSingleOwnerId()` / `waitForOwner()`
  (`packages/db/src/resolve-owner.ts`): the env var when set (validated as a
  UUID), else the sole `auth.users` row. Long-running workers **wait** for the
  first signup instead of exiting, so you can bring the stack up on an empty DB
  and they pick up the new owner with no restart.
- **Migrations run at start.** Dev `scripts/up.sh` runs `bun run db:migrate`; prod
  runs a one-shot `migrate` service before any app service. Migrations replay
  from scratch (each in its own transaction). Nothing onboarding-specific needs
  a migration; it rides existing tables + `profiles.preferences` jsonb.

**Completion** is a single flag: `profiles.preferences.onboardedAt` (ISO).
Unset ⇒ the `(app)` shell redirects to `/onboarding`; set ⇒ the app renders
normally. Helpers in `server/web/lib/onboarding.ts`
(`isOnboarded`/`markOnboarded`). The wizard lives **outside** the `(app)` group
so the gate can't loop. `preferences.onboardingStep` is a resume marker.

---

## 3. The wizard (`jackdaw/app/onboarding/`)

Resumable steps. Each persists immediately through existing primitives, so a
refresh resumes from `onboardingStep`. Server work is in
`server/web/lib/onboarding-steps.ts` (one plain function per step), which
`server/web/app/api/onboarding/route.ts` dispatches to by `action` and the
terminal wizard calls directly, so the two cannot drift; the stepper is
`onboarding-client.tsx`.

| #   | Step                    | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Welcome**             | timezone + locale (prefilled from the browser) → `updateProfilePreferences`, plus a **System status** panel that probes the infrastructure vitals, Postgres, the pg-boss schema, the object store + the bucket, the document parser, the required secrets, and Domain & HTTPS, and **blocks Continue on failure** (so a broken stack surfaces on screen one, not mid-wizard)                                                                                        |
| 2   | **Your key** (required) | the one required key, OpenRouter. **Save & test** genuinely validates the key against OpenRouter's `/api/v1/key`; with a key already saved the button reads **Test saved key**                                                                                                                                                                                                                                                                                      |
| 3   | **Models**              | curated model cards. Assistant (top-tier): **Claude Sonnet 5** (recommended, $2/$10 per M tokens, 1M ctx), Claude Opus 4.8, GPT-5.5 (Azure-capable), Grok 4.20. Worker (fast): **Gemini 3.1 Flash Lite** (recommended), GPT-5.4 Nano/Mini (Azure-capable), Claude Haiku 4.5. Route: **OpenRouter**, or **Azure OpenAI** via the `custom` provider (endpoint + key)                                                                                                  |
| 4   | **Voice**               | works by default on the OpenRouter key (grok voice ara); optionally add a dedicated **xAI** key for a smoother voice route                                                                                                                                                                                                                                                                                                                                          |
| 5   | **Memory**              | embeddings (semantic search). Default: the **online** embedder, `text-embedding-3-large` (or the budget `text-embedding-3-small`), MRL-reduced to **768 dims** to fit the `vector(768)` columns, via **OpenRouter** (default; reuses the chat key, slug `openai/text-embedding-3-large`) or OpenAI direct. **Local EmbeddingGemma** (keyless, via Ollama) is the advanced opt-in, see the callout below                                                             |
| 6   | **Set up**              | `provisionDefaults(ownerId)`, creates the assistant + AI workers + the specialist stack (Pages/Ledger/Remy/Researcher/Coder, wired into Saskia's `delegate_to`) from the keys present                                                                                                                                                                                                                                                                               |
| 7   | **Check**               | `runSanityChecks()`, green/red list of the **vitals**: OpenRouter probe, xAI probe if added, embeddings, the assistant, **assistant capabilities** (tools + can-delegate + grounding/voice skills), **memory workers** (extractor/summarizer/reflector/document), **specialists & delegation** (Pages/Ledger/Remy/Researcher seeded + wired into `delegate_to` + their skills), **editor assistants** (`resolveAssistAgentSlug` for /pages + /tables), voice/images |
| 8   | **Purpose**             | what this memory core is for: an archetype + free-text description → `savePurpose` writes `preferences.purpose`/`purposeArchetype`; injected into the always-on identity block (`buildIdentityContext`)                                                                                                                                                                                                                                                             |
| 9   | **Personality**         | preset bank × gender (voice) + name + creativity slider → `savePersonaAgent`                                                                                                                                                                                                                                                                                                                                                                                        |
| 10  | **Telegram**            | optional/skippable, BotFather instructions + token via the shared `<TelegramBotSection>` (`connectAgentTelegram`) bound to the assistant agent. **Identical to the `/settings/agents` flow** (same component), so it can be done here or any time later in Settings → Agents. Needs the assistant to exist (step 6) first                                                                                                                                           |
| 11  | **Done**                | marks `preferences.onboardedAt` and drops you into the app. Leads with the governing principle; ingestion is automatic, there is no "remember this" to issue, then a three-item orientation: add files (indexed on arrival), email needs contacts first (the gate in [`email-ingest.md`](./_archive/email-ingest.md); no contacts means an empty inbox), then just ask. Deliberately three and no more; it's the last screen before the assistant                   |

**Hybrid routing, why.** OpenRouter covers chat, memory indexing, image reading
(vision), image generation, AND voice (via the `openrouter-{tts,stt}` adapters,
default `x-ai/grok-voice-tts-1.0` voice `ara`), so a **single OpenRouter key is
all you need**. Voice is the one capability where the aggregator is thinner
(limited speech routes; STT models aren't enumerable), so onboarding offers an
**optional dedicated xAI key** as a smoother voice route (grok voices ara/rex,
the proven path the production personas use). If the user adds it, voice runs on
xAI; if they skip it, voice falls back to OpenRouter; either way voice works.
The "Test" button reuses `testApiKeyAction`. The wizard is a guided front-end
over the same surfaces the settings pages use.

---

## 4. What gets provisioned (`server/web/lib/onboarding-provision.ts`)

`provisionDefaults(ownerId)` is driven by which keys exist (idempotent, a
kind/slug that already exists is left alone):

| Capability                             | Worker kind              | Provider · model                                                                            | Gated by                          |
| -------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------- | --------------------------------- |
| Fact extraction, follow-up suggestions | `extractor`, `suggester` | OpenRouter · `openai/gpt-6-luna`                                                            | OpenRouter key                    |
| Summaries, the live status trail       | `summarizer`, `narrator` | OpenRouter · `anthropic/claude-haiku-5.5`                                                   | OpenRouter key                    |
| Reflection, document/PDF reading       | `reflector`, `document`  | OpenRouter · `google/gemini-3.8-flash`                                                      | OpenRouter key                    |
| Image and drawing reading              | `vision`                 | OpenRouter · `google/gemini-3.1-flash-lite`                                                 | OpenRouter key                    |
| Image generation                       | `image_gen`              | OpenRouter · `google/gemini-nano-banana-2.1`                                                | OpenRouter key                    |
| Spoken replies                         | `tts`                    | xAI · `grok-voice-latest` (ara/rex) **or** OpenRouter · `x-ai/grok-voice-tts-1.0` (ara/rex) | xAI key if added, else OpenRouter |
| Voice notes → text                     | `stt`                    | xAI · `grok-stt` **or** OpenRouter · `openai/gpt-4o-transcribe`                             | xAI key if added, else OpenRouter |

The models are the manifest's (`MANIFEST_WORKERS`), the ones the reference box
runs (2026-11-19), each checked against the live OpenRouter catalog. The Models
step's recommended worker card keeps each worker on its own model; any other
card puts every text-indexing worker on that one model (`isShippedWorkerDefaults`).
| Memory search | embeddings | chosen in the **Memory** step, online `text-embedding-3-large` @768 via OpenRouter/OpenAI by default; the keyless local EmbeddingGemma config is the pre-onboarding fallback | always |

The **assistant** is one `agents` row (slug `assistant`, role `responder`, serves
both web `/assistant` and Telegram). Its model, params, memory config, and tool
grant all come from `PERSONA_MANIFEST` (the system manifest), not hardcoded here:
model `DEFAULT_AGENT_MODEL` (`openai/gpt-6.1-sol`), granted `PERSONA_TOOL_GROUP_SLUGS`. It's
created with the Warm/Saskia default and refined by the personality step
(`savePersonaAgent`: rebuilds the system prompt from the chosen preset, sets the
name + temperature, points the TTS voice at the gender).

> **Vital linkage, tool GROUPS + skills (not just rows).** A provisioned agent
> with no tool grant can't act (no search, no capture, no delegation), and one
> without the shared behaviour skills answers from memory instead of the user's
> data; both look "set up" but are broken. So provisioning also:
>
> - seeds the capability **substrate**: the builtin tool rows _and_ the tool
>   **groups**: via `seedToolCapabilities(ownerId)`, then grants the persona its
>   `toolGroupSlugs: PERSONA_TOOL_GROUP_SLUGS` (P6: groups are the sole grant, so
>   the groups must exist first or the grant resolves to 0 tools). This is the
>   proven generalist set (broad memory/CRUD + media + `invoke_agent`), minus the
>   specialist/dangerous tools (raw shell, destructive deletes, the `table_*` grid
>   tools → delegate to Ledger, `web_search`/`find_window` → delegate to
>   Researcher/Remy, federation). Re-running the wizard **repairs** a toolless
>   assistant (idempotent gap-fill).
> - attaches the shared behaviour skills (`tool_grounding`, `voice_reply`,
>   `rich_writing`) to the assistant, done by `applyManifest`'s persona-skill
>   attach (the manifest persona's `skillSlugs`).
>
> Skills attach to **agents only**: `ai_workers` have no skill column; their
> behaviour is the model + an optional `system_prompt`.

### Specialist stack (seeded alongside the persona)

A lone assistant isn't enough, Saskia delegates to specialists, and the `/pages`
and `/tables` editor **Assist** panels invoke them directly. So when an OpenRouter
key is present, `provisionDefaults` runs `seedSpecialistStack(ownerId)`, which
seeds the shared skills first (`page_editing`/`tool_grounding`/`voice_reply`,
`rich_writing`, `table_authoring`) then the specialist agents:

| Agent (slug)                  | Role                       | Why                                               |
| ----------------------------- | -------------------------- | ------------------------------------------------- |
| **Pages** (`pages`)           | document authoring/editing | backs the `/pages` Assist panel; Saskia delegate  |
| **Ledger** (`tables`)         | typed-grid/data            | backs the `/tables` Assist panel; Saskia delegate |
| **Remy** (`remy`)             | memory recall              | Saskia delegate (`find_window` → `replay_window`) |
| **Researcher** (`researcher`) | web search                 | Saskia delegate (Perplexity Sonar)                |
| **Coder** (`coder`)           | code specialist            | responder; delegates to pages/tables              |

These are seeded from the **system manifest** (`server/web/lib/system-manifest/`),
the single declarative source of truth for the agent/skill/tool/worker graph, with
a CI drift-test (`manifest.test.ts`) and a standing live checker
(`checkSystemIntegrity`, surfaced at `/debug/integrity` → System config).
`seedSpecialistStack` calls `applyManifest(ownerId)`, which seeds the skills, upserts the specialist
agents, wires each delegate specialist into every enabled responder/assistant's
`memory_config.delegate_to`, and attaches the persona's behaviour skills, all
idempotent + **gap-fill** (re-running the wizard never clobbers an operator's
customised prompt/model/params). The `bun run --cwd server/web seed:*` CLIs are thin
wrappers over the same `applyManifest` (with `mode: 'overwrite'`), so the wizard,
the CLI, and the integrity checker can't drift. Successes are listed back in the
wizard's Set-up step (`ProvisionResult.seededSpecialists`).

> **Configurable Assist binding.** Which agent a surface's Assist panel invokes
> is **not** a hardcoded slug. The `/pages` and `/tables` editors each carry an
> agent picker in the Assist panel header (`components/assist-agent-picker.tsx`)
> that writes `profiles.preferences.{pagesAssistAgentSlug,tablesAssistAgentSlug}`
> via `POST /api/profile/assist-agent`. The ai-assist routes resolve the agent
> through `resolveAssistAgentSlug(ownerId, surface)` (`lib/assist-agent.ts`):
> saved preference → the default `pages`/`tables` specialist → a friendly 409 if
> neither exists (instead of a raw `invokeAgent` 500). So the operator can point
> Assist at any of their agents, and the panels degrade gracefully pre-seed.

> **Embeddings, online by default, local as the opt-in.** Memory search
> (vector recall) defaults to the **online** embedder picked in the Memory step
> (`text-embedding-3-large` @768 via OpenRouter or OpenAI). The keyless
> **local** EmbeddingGemma config remains the **pre-onboarding fallback** so a
> fresh box boots without any key, but the local embedder itself isn't
> _running_ unless you enable it, so semantic search is off until the Memory
> step (or a local setup) completes. To run local: the **prod** compose
> (`docker-compose.yml`) bundles `ollama` + a one-shot model pull behind the
> **`local-embedder` profile** (`docker compose --profile local-embedder up -d`,
> then select provider `local` in Settings → Embedding). For **local dev**,
> `docker-compose.dev.yml` does NOT bundle Ollama, run one (`ollama serve` +
> `ollama pull embeddinggemma`, or point `MANTLE_LOCAL_EMBEDDING_URL` at an
> existing instance). The onboarding **sanity check** flags this clearly if the
> embedder is unreachable. The assistant and the always-on identity block work
> without it, only semantic search degrades until the embedder is up.

---

## 5. The personality bank (`packages/content-core/src/persona-bank.ts`)

Browser-safe presets derived from Saskia's real persona, **Warm** (the
default), **Professional**, **Playful**, **Concise**: each available
female/male. `buildPersonaPrompt(preset, { assistantName, gender })` renders the
system prompt; the user's name comes from the always-on Journal identity block,
so the prompt stays name-agnostic. Voice maps to gender (female `ara`, male
`rex`, matching prod). The creativity slider is the same `temperature` control
as the agent editor.

---

## 6. The purpose step (`packages/content-core/src/onboarding-questions.ts`)

Onboarding captures **what the memory core is for**, not a personal interview. The user
picks a `PURPOSE_ARCHETYPE` (e.g. personal / analytics / research / robotics /
team / custom) and writes a free-text description; `savePurpose` stores them as
`preferences.purpose` / `preferences.purposeArchetype`. They feed
`buildIdentityContext` → the `# Purpose of this brain` section of the always-on
identity block injected into every agent turn, so every agent knows the memory core's
mission from the first message. The user's preferred name is captured separately
on the Welcome step (`preferences.displayName`).

---

## 7. Files

- **New:** `server/web/app/api/auth/signup/route.ts`, `server/web/lib/onboarding.ts`,
  `server/web/lib/onboarding-steps.ts`, `server/web/lib/auth/{setup-code,first-owner}.ts`,
  `server/web/scripts/onboard.ts`, `scripts/onboard.sh`,
  `server/web/lib/onboarding-provision.ts`, the wizard UI (jackdaw `app/onboarding/*`),
  `packages/db/src/resolve-owner.ts`, `packages/content-core/src/persona-bank.ts`,
  `packages/content-core/src/onboarding-questions.ts` (+ tests).
- **Modified:** the login screen (jackdaw `app/login/*`, first-run mode) and the
  app layout (jackdaw `app/(app)/layout.tsx`, server-side onboarding gate), the
  `server/api` agent runtime +
  `server/web/workers/{files-watch,docs-sync}.ts` + `server/mcp/src/server.ts`
  (wait-for-owner), `packages/content/src/profile-preferences.ts`
  (displayName/purpose/onboardedAt/onboardingStep), env examples.

---

## 8. Headless memory cores

A box installed with `scripts/install.sh --no-client` (or "no" to "Run the
owner web UI?") runs the API, MCP and share pages only. Signup and the wizard
are client screens, so such a box is onboarded from elsewhere. Two ways, and
either can finish what the other started (progress is
`preferences.onboardingStep`).

### The setup code

While `auth.users` is empty, signup makes its caller the owner, and a native
caller (curl) passes the cross-site guard. On a public address that would be
"first caller becomes owner", and the same race exists on a full install
between `docker compose up` and the operator opening the browser. So:

- `scripts/install.sh` generates `MANTLE_SETUP_CODE` into `.env` (4 groups of
  5 from an alphabet with no look-alikes, about 99 bits; never rotated, like
  the other secrets) and prints it at the end while the memory core has no account.
  `scripts/install.sh --setup-code` prints it again, or says the memory core is
  already claimed. Every install the installer makes gets one, not only
  headless ones.
- Compose passes it to the `web` service only.
- `POST /api/auth/signup` then requires `setupCode` while no account exists:
  normalized (trim, uppercase, dashes and spaces ignored), compared
  timing-safe, a wrong or missing code answers 403 `reason: 'setup-code'` and
  is audited as `auth.signup_failed`. The per-address rate limit (5 a minute)
  runs before the compare. Once an account exists the code changes nothing.
- `GET /api/auth/bootstrap-state` returns `{ firstRun, setupCodeRequired }`;
  the login screen shows a **Setup code** field when the second is true.
- Unset (local dev, tests, a box installed before the code existed): no code
  is asked for, the behaviour before it.

### From the Jackdaw desktop app

The desktop app embeds the whole owner UI, so connect it to the memory core's
address, sign up with the setup code, and the wizard runs as it does in a
browser. The shell drops `Origin` and `Sec-Fetch-*` on requests to the
configured memory core (`client/desktop/src/main/brain-fence.ts` in jackdaw): its
renderer runs on a loopback origin, and a `Sec-Fetch-Site: cross-site` signup
was refused by the login-CSRF guard. The guard itself is unchanged for
browsers.

### From the terminal: `scripts/onboard.sh`

For a box driven only over MCP, with no GUI anywhere. On the box, from the
stack directory:

```bash
scripts/onboard.sh                                    # interactive
scripts/onboard.sh --yes --email you@example.com \
    --password-file ./pw --key-file ./openrouter-key     # unattended
```

It runs `server/web/scripts/onboard.ts` in the web container
(`docker compose exec web ...`). If `scripts/onboard.sh` is not on the box
yet (the updater installs it when the release that ships it starts), run the
same wizard directly from the stack directory:

```bash
docker compose exec -it web pnpm -C server/web exec bun scripts/onboard.ts
```

Shell access proves ownership, so it does not
ask for the setup code. It creates the owner (`createFirstOwner`, the same
function signup uses), then walks the wizard's own steps in its order:
profile, OpenRouter key (saved and tested), models, memory search, set up,
check, purpose, personality, finish. Every prompt has a default; Voice and
Telegram are left for a client. A run stops cleanly at any point and the next
run resumes.

Secrets are typed hidden, or read from files that the wrapper pipes to the
container on stdin as `password=...` and `openrouter_key=...` lines
(`--secrets-stdin` in the script). Never as arguments: a secret-carrying flag
(`--password`, `--key`, ...) is refused by name. Under `--yes` a missing or
failing key stops the run with exit 1 instead of finishing half way. Inside a
checkout the same wizard is `bun run --cwd server/web onboard`.

The **Document parser** row asks the parser service's `/healthz`
(`server/web/lib/onboarding-steps.ts`) and shows the anydoc and ezdxf
versions it reports. The parser is core on every deploy shape, a core-only
box included, so a parser that does not answer fails the check: no uploaded
file can be read until it runs ([parser.md](parser.md)). (Tika, which a core
box used to shed, is gone, and with it the shape-dependent rule.)

Not covered: the mobile app has no wizard screens; a lost headless owner
password has no terminal reset yet.

### Release order

The installer writes the setup code on every install, and signup refuses
without it, so the owner UI a fresh install runs must have the Setup code
field. **jackdaw ships first** (its first release with the field); then the
SAME mantle release that carries the setup code bumps `client-pair.tag` to
that jackdaw release or later. `server/web/lib/client-pair-setup-code.test.ts`
enforces it: it fails (and with it `bun run verify` and the pre-push gate) until
its `FIRST_CLIENT_WITH_SETUP_CODE_FIELD` names that jackdaw tag and
`client-pair.tag` is at least that.
