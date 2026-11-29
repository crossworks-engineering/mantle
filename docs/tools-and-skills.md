# Tools & Skills: capability vs. teaching, as one source of truth

> **Status: COMPLETE, P0–P6 SHIPPED.** Tool groups are the **sole** tool-grant:
> an agent's capability is exactly the union of its granted groups' tools.
> `agents.tool_slugs` was dropped (migration `0083`); skills are pure teaching;
> every grant is a visible edge. The phased journey, P0 substrate → P1 skill-arm
> collapse → P2 manager/Studio → P3 god-grant break-up → P4 drop `skills.tool_slugs`
> → P5 durability/editor → **P6 groups-as-the-sole-grant + audit follow-up**: is
> recorded below.
>
> ⚠️ **Read the P0–P5 sections as history.** They describe the design mid-journey
> and still reference the direct / `tool_slugs` "escape hatch" that **P6 removed**.
> The authoritative current model is the **Phase 6** section near the end of this
> doc; where the early sections and Phase 6 disagree, Phase 6 wins. Companion to
> [docs/agent-studio.md](agent-studio.md) and
> [docs/system-integrity.md](system-integrity.md).

## The problem

Today a tool reaches an agent through **two** independent channels that the
runtime silently unions:

```
effectiveToolSlugs = agent.tool_slugs  ∪  (every attached skill's tool_slugs)
```

, [`effectiveToolSlugs`](../server/web/lib/skills.ts) (web) and its twin
[`packages/runtime/src/agent/skills.ts`](../packages/runtime/src/agent/skills.ts),
consumed by [`assistant.ts`](../server/web/lib/assistant.ts) and
[`invoke-agent.ts`](../packages/runtime/src/agent/invoke-agent.ts).

This is a **split-brain**. To answer "why can this agent edit pages?" you check
two places. It directly contradicts Studio's governing principle, _no hidden
prompts, make composition visible_. A concrete leak it produces today: the
`assistant` persona's `rich_writing` skill bundles the full `PAGE_TOOLS`
including `page_delete`, which the assistant deny-set
([`builtins.ts` `ASSISTANT_TOOL_DENY`](../packages/tools/src/builtins.ts))
explicitly tries to withhold, the skill union silently overrides the deny, and
nothing surfaces it.

## The model

Two orthogonal concerns, cleanly separated:

| Concept        | Answers                                       | Carries                                             | Granted to           |
| -------------- | --------------------------------------------- | --------------------------------------------------- | -------------------- |
| **Tool**       | _what an atomic capability is_                | a handler (`builtin`/`http`/`shell`/`recipe`/`mcp`) | , (registry atom)    |
| **Tool group** | _a named bundle of tools you grant as a unit_ | `tool_slugs[]`                                      | agents               |
| **Skill**      | _how to do something well_                    | `instructions` (prose only)                         | agents **+ workers** |

- **Tools** stay as the existing first-class [`tools`](../packages/db/src/schema/tools.ts)
  registry + [`/settings/tools`](<../jackdaw/app/(app)/settings/tools>) manager.
- **Tool groups** are NEW, named bundles (e.g. _Pages toolkit_, _Calendar_,
  _Memory core_) an owner grants to an agent in one move. They are capability-only
  in the sense that matters: they carry **no instructions of their own and no
  behaviour**. (Since API integration groups they may carry static integration
  _configuration_ and REFERENCE one skill, see
  [Integration groups](#integration-groups-a-group-that-is-an-api) below.)
- **Skills lose `tool_slugs` entirely** and become pure teaching, the prose layer
  Studio already versions. A skill never confers a capability; it only shapes how
  an agent uses the capabilities it already holds.
- **Workers are skills-only.** Workers (extractor/summarizer/reflector/document/…)
  may receive teaching skills but never tool grants; they're single-purpose LLM
  calls and carry no `tool_slugs` today.

### Governing principle (extends Studio's)

> **No hidden tool grants.** Every capability an agent holds is a visible edge:
> `agent → tool` (direct) or `agent → group → tools` (bundle). The Studio graph
> becomes a complete answer to "what can this agent do, and why."

## What changes vs. what's reused

**Reused as-is:** the `tools` table, `/settings/tools`, the manifest spine,
`checkSystemIntegrity`, the Studio graph read model. (`agent.tool_slugs` was
reused as the direct/escape-hatch grant _through P5_, then **dropped in P6**,
groups are now the sole grant.)

**New:**

- `tool_groups` table, `{ id, ownerId, slug, name, description, toolSlugs[],
enabled, createdAt, updatedAt }`. Owner-scoped, mirrors the `skills`/`tools`
  shape. (No nesting: a group is a flat list of tool slugs; groups don't contain
  groups.)
- `agents.tool_group_slugs text[]`, the bundles granted to this agent.
- Manifest: `MANIFEST_TOOL_GROUPS` (seeded defaults); skills drop `toolSlugs`;
  agents gain `toolGroupSlugs`.

**Removed (P4):** the `skills.tool_slugs` column and the skill arm of
`effectiveToolSlugs`, skills carry no tools anywhere. (Heartbeat control tools are
granted directly by the fire path, so nothing was lost.)

### Effective-tools resolution

> **Final (P6).** Groups are the sole grant:
>
> ```
> effectiveToolSlugs(agent) = expand(agent.tool_group_slugs → group.tool_slugs)
>                             (+ heartbeat_* injected per-turn when a heartbeat is active)
> ```
>
> No skill arm (removed P4) and no direct `agent.tool_slugs` arm (the column was
> dropped in P6, migration `0083`).

Through P3–P5 the formula _additionally_ unioned `agent.tool_slugs` as a migration
cushion + one-off escape hatch (Saskia kept her flat grant on day one; the persona
carried `page_delete`). **P6 removed that arm** so the source of truth is
undivided, the escape-hatch cases became dedicated groups (e.g. `page-admin`,
`replay-search`, `research`). See the **Phase 6** section below. Later
features follow the same pattern — e.g. `recall-read`, the four read-only
memory-map tools ([recall.md](./recall.md)), added 2026-08-23.

### Default groups already exist in code

The seed taxonomy is pre-drawn: the `*_TOOLS` arrays in
[`packages/tools/src`](../packages/tools/src) ARE the bundles. Each becomes a
`MANIFEST_TOOL_GROUPS` entry:

| Group slug      | Source array                                 | Notes                                                                                                                    |
| --------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `memory-core`   | the loose head of `BUILTIN_TOOLS`            | `search_nodes`, `search_chunks`, `node_read`, `tree_list`, entity/graph reads, the read primitives every responder needs |
| `files`         | `file_*` + `folder_*`                        | source-file read/list/get                                                                                                |
| `notes`         | `NOTE_TOOLS`                                 |                                                                                                                          |
| `events`        | `EVENT_TOOLS`                                | calendar CRUD                                                                                                            |
| `tasks`         | `TASK_TOOLS`                                 |                                                                                                                          |
| `pages`         | `PAGE_TOOLS`                                 | authoring subset (no `page_delete`), decision 3; delete rides the escape hatch where intended                            |
| `tables`        | `TABLE_TOOLS`                                |                                                                                                                          |
| `spreadsheets`  | `SHEET_TOOLS`                                | `sheet_build` — compose a formatted .xlsx as the deliverable, as opposed to a table the user keeps querying              |
| `contacts`      | `CONTACT_TOOLS`                              | the email gate ([contacts.md](contacts.md))                                                                              |
| `journal`       | `JOURNAL_TOOLS`                              | identity                                                                                                                 |
| `recall`        | `RECALL_TOOLS`                               | `find_window`, `replay_window`                                                                                           |
| `research`      | `RESEARCH_TOOLS`                             | `web_search`                                                                                                             |
| `email`         | `EMAIL_TOOLS`                                | send/list/get                                                                                                            |
| `persona`       | `PERSONA_TOOLS`                              | `update_persona`                                                                                                         |
| `media-workers` | `WORKER_DELEGATION_TOOLS`, `TRANSLATE_TOOLS` | TTS/vision/summarize/translate/image                                                                                     |
| `delegation`    | `invoke_agent`                               |                                                                                                                          |
| `terminal`      | `TERMINAL_TOOLS`                             | `run_terminal`, coder only                                                                                               |
| `tool-results`  | `TOOL_RESULT_TOOLS`                          | `read_result`, always offered by the loop anyway                                                                         |
| `federation`    | `PEER_TOOLS`                                 | opt-in                                                                                                                   |

`DEFAULT_ASSISTANT_TOOL_SLUGS` is then re-expressible as a set of these groups
(everything minus terminal/federation/the specialist-delegated bits), but that
re-expression is Phase 3, not day one.

## Migration: behavior-safe, phased

Each phase keeps `checkSystemIntegrity` green and the effective tool set
unchanged unless explicitly noted. The runtime already unions, which is what
makes the cutover a no-op.

### Phase 0: Introduce the substrate (additive, dormant): ✅ SHIPPED

- ✅ Migration `0080_tool_groups`: `tool_groups` table + `agents.tool_group_slugs`
  (default `{}`). Drizzle schema: `packages/db/src/schema/tool-groups.ts`.
- ✅ Manifest: `MANIFEST_TOOL_GROUPS` (19 groups mirroring the `*_TOOLS` clusters)
  - `KNOWN_TOOL_GROUP_SLUGS` + `ManifestAgent.toolGroupSlugs?`. `applyManifest`
    seeds group rows (gap-fill/overwrite, like skills) and wires the agent grant,
    every agent's grant is `[]` today, so the system is unchanged at runtime.
- ✅ Drift-test (`manifest.test.ts`): groups bundle only known tools, unique +
  non-empty; agents reference only known groups. Integrity (`integrity.ts`):
  `group-tools` (every group seeded + tools resolve) + `dangling-groups` (agent
  grants resolve). 20 tests green; no agent uses groups → all checks green.
- The runtime `effectiveToolSlugs` is **untouched** here, expanding granted
  groups into the effective set is the Phase 3 step.

### Phase 1: Collapse the skill arm (behavior-identical): ✅ SHIPPED

- ✅ Migration `0081_collapse_skill_tools`: for the three agent-capability skills
  (`page_editing`, `rich_writing`, `table_authoring`), UNION each one's tools onto
  every attached agent's `tool_slugs`, then empty those skills' `tool_slugs`.
  Scoped to those three slugs only.
- ✅ Manifest: those skills now carry `toolSlugs: []` (drift-test enforces _every_
  manifest skill is tool-free); the agents that relied on them list the tools
  directly, the `pages` agent gains the full page set, and the persona keeps
  `page_delete` via a new `extraToolSlugs` escape hatch (decision 1). Onboarding
  grants the fresh persona `page_delete` too, so new installs match.
- **`effectiveToolSlugs` is deliberately UNCHANGED.** The original plan said
  "drop the skill arm," but the same union is used by heartbeats
  ([`heartbeats/fire.ts`](../packages/runtime/src/heartbeats/fire.ts)) to confer a
  heartbeat's bound-skill tools (e.g. `profile_interview`). Ripping it out would
  break those. Instead the _agent_ skills are drained (so they add nothing to the
  union) while _heartbeat_ skills keep theirs, a separate mechanism. The
  invariant "agent/manifest skills are pure teaching" is enforced at the manifest
  (drift-test), not by deleting the union.
- **Net effect: identical effective sets**: verified on dev by diffing every
  agent's `agent.tool_slugs ∪ attached-skill tools` before vs. after (zero diff).
  Skills are now pure teaching prose.

### Phase 2: Tools manager + Studio nodes ("no hidden tool grants"): ✅ SHIPPED

- ✅ Tool-group CRUD: `lib/tool-groups.ts` + `app/api/tool-groups/[…]` + a
  dedicated **`/settings/tool-groups`** page (create bundle, pick member tools via
  the shared `ToolPicker`, enable/disable, slug immutable). Delete strips the slug
  from every granting agent. Each group shows a "granted to N agents" fan-out
  badge. (Deviation from the original sketch: a sibling page rather than folding
  into the 510-line `/settings/tools` client, cleaner + lower-risk, and groups
  are a distinct concept. A nav entry sits right under Tools.)
- ✅ Studio graph (`lib/studio/graph.ts` + `studio-view.tsx` + `studio-canvas.tsx`):
  added a `group` node kind + `agent → group` grant edges (violet), a read-only
  `GroupInspector` (members + fan-out + link to the manager), dangling-group
  issues on agent nodes, and the skill node sublabel now reads **"teaching"**
  instead of a (now-always-zero) tool count. Group nodes appear in an agent's
  subgraph only when granted, so today (no grants) the canvas is unchanged; it
  lights up in P3.
- _Scope note:_ individual per-tool nodes (`agent → tool`) were **not** added,
  68 tool nodes per agent would bury the graph. Direct grants stay summarised as
  the agent's tool count; groups are the visible unit. The agent inspector already
  lists the count.

### Phase 3: Break up the god-grant: ✅ SHIPPED

- ✅ **Runtime (P3a):** `effectiveToolSlugs` gained a third arm, granted-group
  tools, resolved via `resolveAgentToolGroups` at all four call sites (web
  assistant, agent process, heartbeats, delegation). Dormant until grants exist.
- ✅ **Re-expression (P3b):** the shared `deriveGroupGrants(full)` helper greedily
  grants every fully-covered tool group and keeps the residual as direct
  `tool_slugs`. Invariant (drift-tested): `residual ∪ ⋃(group tools) === full`, so
  the effective set is unchanged. Wired into the **seeder** (`applyManifest` seeds
  agents decomposed) and **onboarding** (fresh persona seeded decomposed), so a
  fresh install is already broken up and a `seed:*` overwrite preserves it.
- ✅ **Existing memory cores:** `seed:reexpress-tools` (idempotent) retrofits a
  pre-P3 memory core. Applied to dev, Saskia went **70 flat tools → 26 direct + 11
  groups**; every agent verified behavior-identical by diffing its full effective
  set (direct ∪ skill ∪ group tools) before vs. after (zero diff).
- _Residuals are legitimate:_ a group is granted only when the agent holds **all**
  its tools, so an incomplete cluster stays direct, alongside true one-offs
  (`page_delete`, `secret_create`, …). Operators refine further in the Studio /
  Tools-manager UIs (P2).

### Phase 4: Drop the dead column: ✅ SHIPPED

- ✅ Migration `0082_drop_skills_tool_slugs`: `ALTER TABLE skills DROP COLUMN
tool_slugs`. The gate was clear; the only remaining user was the heartbeat fire
  path, and the sole heartbeat skill (`profile_interview`) carried only
  `heartbeat_update_state` / `heartbeat_complete`, which `fire.ts` already grants
  unconditionally via `HEARTBEAT_CONTROL_TOOLS`. So the column conferred nothing.
- ✅ Cleanup: `effectiveToolSlugs` is now `(agentToolSlugs, groupToolSlugs)`, the
  skill arm is gone entirely; all four callers updated. `toolSlugs` removed from
  the skills schema, both runtime/web skill types, the CRUD lib + API + settings
  UI (no more ToolPicker on skills), the manifest + seeder, integrity (the
  `skill-tools` check is gone), the Studio skill inspector, and the heartbeat seed.
- Verified on dev: column dropped, agent effective sets unchanged (zero diff),
  skills still load. 105 tests green.

### Phase 5: Make it durable + the editor: ✅ SHIPPED

Two surfaces still spoke the pre-group language, so the decomposition didn't
_stick_ and the agent editor told the old story.

- ✅ **Group/auto-grant alignment:** the `contacts` and `journal` groups are now
  the no-delete subsets (= `CONTACT`/`JOURNAL_AUTO_GRANT_SLUGS`), matching the
  pages/tables authoring-subset pattern (decision 3). `*_delete` rides the escape
  hatch. This lets an auto-granted conversational agent qualify for the _whole_
  group instead of carrying ~9 tools flat forever.
- ✅ **Group-native self-heal:** `ensureCoreToolsOnConversationalAgents` (runs at
  agent boot) is now coverage-aware; it skips any core tool already conferred by
  a granted group, so it stops re-flattening the decomposition on every restart.
  `seed:tool-groups` now syncs group rows to the manifest (overwrite) so existing
  memory cores pick up the redefinitions.
- ✅ **Agent editor (`/settings/agents`):** a **Tool groups** picker is now the
  primary capability control; the individual-tool list is demoted to a **Direct
  tools · advanced** escape hatch; and a read-only **Effective tools** readout
  shows `direct ∪ group tools` so the operator sees the agent's true capability,
  not just the residual. The editor + API + `updateAgent` round-trip
  `tool_group_slugs`.
- Verified on dev (reexpress → group-sync ordering keeps `*_delete` as residual):
  effective sets identical (zero diff); Saskia's residual **37 → 17** (all
  legitimate). 10 drift tests green.
- ✅ **Specialist routing:** the generalist persona no longer holds page (or table)
  authoring tools, `ASSISTANT_TOOL_DENY` now excludes all `page_*`/`table_*` from
  `DEFAULT_ASSISTANT`, so document/grid work is **forced to delegate** to the Pages
  / Ledger specialists (holding the tools biased the model into doing it inline).
  The persona keeps `page_share`/`page_unshare` (via the core auto-grant), reads
  page content through the memory core, and reaches the specialists via `invoke_agent`.
  Applied to the manifest (fresh installs) + dev's generalist personas.

---

**The end state.** A tool reaches an agent exactly one way that's always visible:
`agent.tool_slugs` (direct/escape-hatch) ∪ the tools of its granted `tool_groups`.
Skills are pure teaching prose. "Why can this agent do X?" has one answer, and the
agent editor, the Tools manager, and the Studio graph all draw it the same way.

## Integrity / manifest impact (implemented through P5)

- `integrity.ts`: the old "skill bundles a tool with no enabled row" check is gone
  (skills carry no tools). Added `group-tools` (every manifest group is seeded and
  its member tools resolve) + `dangling-groups` (every agent's granted groups
  resolve to an enabled group). `dangling-tools` + `dangling-skills` stay.
- `manifest.test.ts`: validates every group's tools ∈ `KNOWN_TOOL_SLUGS` (unique,
  non-empty), every agent's groups ∈ `KNOWN_TOOL_GROUP_SLUGS`, and the
  `deriveGroupGrants` round-trip (`residual ∪ group-tools === full`) for every
  manifest agent. The persona-grant test asserts page/table authoring +
  `run_terminal` stay out while `invoke_agent` stays in.
- Studio `graph.ts`: `StudioSkillDetail` no longer carries tools; added
  `StudioToolGroupDetail` + group nodes + `agent→group` edges.

## Decision log

1. ~~`page_delete` preserved on the persona (P1).~~ **SUPERSEDED (P5):** the persona
   delegates page work to the Pages specialist and holds **no** `page_*` authoring
   tools, `ASSISTANT_TOOL_DENY` excludes all `page_*`/`table_*` from
   `DEFAULT_ASSISTANT`. Sharing (`page_share`/`page_unshare`) stays via the core
   auto-grant; page content is read through the memory core.
2. ~~`agent.tool_slugs` kept long-term as the escape hatch (P1 decision 2).~~
   **SUPERSEDED (P6, planned):** an editable direct-tool grant alongside groups
   divides the source of truth. P6 makes tool groups the SOLE grant and drops
   `agent.tool_slugs` + the editor's "Direct tools" section. See the handover.
3. **Authoring-subset groups** (confirmed + extended): `pages`/`tables`, and, in
   P6, `contacts`/`journal`, groups exclude the destructive `*_delete`; deletes
   live in deliberate `*-admin` groups, granted on purpose, never auto.

## Phase 6: groups as the sole tool-grant (✅ SHIPPED)

**Goal (met):** tool groups are the _only_ way to grant a tool. `agent.tool_slugs`
and the agent editor's "Direct tools · advanced" section are gone; skills are
teaching, groups are capability, one source of truth, end to end.

The effective set is now simply:

```
effectiveToolSlugs = expand(agent.tool_group_slugs → group.tool_slugs)
                     (+ heartbeat_* injected per-turn when a heartbeat is active)
```

Shipped in two commits (approach A, coarse groups, specialists expand):

- ✅ **P6a** (`0.19.27`): every `MANIFEST_AGENTS` entry authored as an explicit
  `toolGroupSlugs` list (`toolSlugs: []`); taxonomy completed so every grantable
  builtin lives in ≥1 group, `recall` split into `recall`/`recall-search` (both renamed 2026-08-23 to `replay`/`replay-search` when Recall came to mean the memory-map system — whose own group is `recall-read`, [recall.md](./recall.md)),
  `pages` trimmed, and `page-admin`/`page-share`/`table-admin`/`contacts-admin`/
  `journal-admin`/`secrets`/`ingest` added. Heartbeat-responder tools became a
  per-turn **affordance** (injected in `assistant.ts`/`main.ts` when
  `hasActiveHeartbeatsOnSurface`), not a stored grant. The boot self-heal
  (`ensureCoreToolsOnConversationalAgents`) grants the core floor as **groups**
  (`CORE_AUTO_GRANT_GROUP_SLUGS`). Onboarding seeds the persona from
  `PERSONA_TOOL_GROUP_SLUGS`. Dev memory core re-granted (5 specialists + both operator
  personas); the persona loses `contact_delete`/`journal_delete` (now
  deliberate-only `*-admin`).
- ✅ **P6b** (`0.19.31`): migration `0083` drops `agents.tool_slugs`;
  `effectiveToolSlugs(groupToolSlugs)` is group-only; the 4 runtime callers pass
  only resolved group tools; the editor's "Direct tools · advanced" fieldset +
  the `availableTools` prop are removed (the Tool-groups picker + read-only
  Effective-tools readout remain); the integrity checker + Studio compute the
  effective set from groups; and the dead `deriveGroupGrants` /
  `resolveManifestToolSlugs` / `DEFAULT_ASSISTANT_TOOL_SLUGS` / `ASSISTANT_TOOL_DENY`
  - the reexpress CLI are removed.

- ✅ **P6c** (audit follow-up, [docs/audit-brief-tools-skills.md](_archive/audit-brief-tools-skills.md)):
  three fixes from the independent audit.
  - **Floor sufficiency (R5).** `CORE_AUTO_GRANT_GROUP_SLUGS` gained `memory-core`
    - `delegation`. The old 7-group floor conferred neither `search_*` nor
      `invoke_agent`, so a self-healed-only persona (a _new_ operator persona, since
      operator personas aren't manifest-seeded) couldn't ground answers and failed
      the integrity persona check ("missing invoke_agent, cannot delegate"). The
      floor is now the functional minimum; the richer generalist groups stay opt-in
      / manifest-seeded so a locked-down responder isn't over-granted. The decision
      logic moved to `server/api/src/agent/core-tools.ts` (`computeFloorGroupAdditions`)
      and is unit-tested (`core-tools.test.ts`).
  - **Web heartbeat dispatch (R8).** `server/web/lib/assistant.ts` now calls
    `registerHeartbeatTools()` at module load (beside `registerAgentInvoker`). The
    web responder runs its tool loop in-process and injects the continuity tools
    when a **web-surface** heartbeat is active, but the handlers live in
    `@mantle/runtime` and only enter the registry via that call, without it,
    the model was offered seeded tool rows whose dispatch failed with "builtin
    handler '…' not registered in this process". `tools.test.ts` pins the
    register→dispatchable contract.
  - **Established-memory-core backfill (R6).** Migration `0084` re-grants the 6 manifest
    agents their group lists **by slug** when `tool_group_slugs` is still `'{}'`
    (post-`0083`, the old `tool_slugs` is gone, so the re-grant can't derive from
    it). No-op on a fresh install (no rows yet) and on dev (already granted);
    restores a memory core that ran `0080..0083` without the deleted re-expression
    script. Operator personas (non-manifest) are floored by the boot self-heal.
  - **Integrity surfacing (M1/M2).** The `group-tools` check (extracted to the
    pure, unit-tested `group-checks.ts`) now flags a **disabled manifest group**
    (the runtime + self-heal floor drop it silently, previously the check read
    the row but never its `enabled` flag, and dangling-groups only fires for a
    group an agent grants) and validates **custom (operator-created) groups'**
    member tools resolve, not just the manifest ones. A disabled _custom_ group is
    left alone (parking is operator discretion; a disabled granted group is caught
    by dangling-groups).
  - **Housekeeping (N1/N2/N3).** Migration `0085` drops the dead legacy
    `agents.tools` jsonb column (the pre-P6 free-form MCP name array; its CRUD-lib
    - API plumbing went with it). Group descriptions for `pages`/`tables` reworded
      to say block/row/column deletes ARE in the authoring set, only the
      whole-object delete is isolated to `*-admin`. The stray ungrouped `test-tool`
      row was removed from dev, so every enabled tool now lives in ≥1 group.

The original design brief is preserved at
**[docs/handover-tools-skills-p6.md](_archive/handover-tools-skills-p6.md)** (historical).

## Integration groups: a group that IS an API

A tool group can additionally carry a **service binding** (`tool_groups.integration`,
migration `0137`) that turns it from a grant bundle into a whole API integration:

```jsonc
{
  "service": "openweathermap",
  "baseUrl": "https://api.openweathermap.org/data/2.5",
  "secretRef": "openweathermap/default", // service/label — never a plaintext
  "authTemplate": { "query": { "appid": "{{secret:openweathermap/default}}" } },
  "docsNodeId": "…", // files/auto-filed/api-docs/<group-slug>.md
  "skillSlug": "api-weather-tools", // the usage skill
}
```

An API that issues OAuth2 tokens from a client id and secret carries `oauth2`
instead of `secretRef`, and its auth template places `{{oauth:<group-slug>}}`;
the token is fetched, cached in memory and refreshed at call time (see
[toolsmith.md](toolsmith.md#oauth2-client-credentials)).

Two things about this are worth stating plainly against the capability-only rule:

1. **Configuration is not behaviour.** A base URL, a vault pointer and an auth
   placement are static data the _authoring_ path reads, `api_tool_create` folds
   them into the stored handler at authoring time (see
   [toolsmith.md](toolsmith.md)). No instruction reaches a model from them, and
   the dispatcher is untouched.
2. **A group may REFERENCE one skill, and granted groups' skills enter the
   agent's context.** An integration's know-how travels with its grant:

   ```
   effectiveSkillSlugs = agent.skill_slugs
                         ∪ (granted ENABLED groups → integration.skillSlug)
   ```

   resolved in `resolveAgentSkills` (`@mantle/runtime`), agent's own first,
   deduped, capped at 32 (loudly). Grant `weather-tools` and the agent both _can_
   call the weather tools and _knows how_, no second attach step to forget.

   **The context cost is the reason these stay short.** A group skill ships in the
   system prompt of every granted agent on every turn. `api_skill_set` enforces a
   hard character cap and warns past ~320 words; the _reference_ stays in the docs
   file, which is read on demand via `api_docs_get`.

Manifest groups leave `integration` NULL, so nothing above changes a
capability-only bundle. The per-group `api-<group-slug>` skills are user-space
rows, authored per memory core by Toolsmith, never seeded, never reconciled;
`/settings/config` lists them as integration usage skills rather than unexplained
extras. `api_skill_set` can only write the skill of the integration it names, and
refuses a row it doesn't already own, so an agent cannot reach a persona or
product skill.

## MCP connector groups: a group that IS an external MCP server

The second `integration` binding: `integration.mcp` marks a group as an **MCP
connector** — a mirror of an external MCP server's tools, each an ordinary
`tools` row with `handler.kind === 'mcp'` (slug `mcp_<connector>_<tool>`,
group slug `mcp-<connector>`). Membership is owned by the connector **sync**,
not by authoring: `tool_group_ensure` refuses to bundle mcp tools elsewhere,
`api_tool_update` refuses to patch their definitions, and
`agent_grant_tool_group` can grant a connector group (parked for operator
approval like any agent-initiated grant). Every result comes back
`untrusted` and fenced; connector groups are granted to nobody by default —
give them to a no-write specialist (researcher pattern). Full detail:
[`mcp-connectors.md`](./mcp-connectors.md).

### Connector tools in shared apps and on logins' MCP (the workspaces that hold the connector)

Below admin, an app's run may call only read-only built-ins (and the
Table row writes and `table_commit`, as the running user in that user's
own workspaces, on any Table they may write by hand: member-app-tools.ts
rule 6; and `file_upload`, `file_move` and `file_rename` wherever the same
user may write those files by hand, never with `confirm: true` and never a
move that changes which workspaces read the file: rule 7),
and a link none, besides
outside tools. An MCP CONNECTOR tool follows the workspaces
it is attached to (`connectorToolVerdict` and `loginConnectorRule` in
packages/tools/src/external-access.ts): a login's own MCP and its app runs
reach a connector attached to one of the login's workspaces, and an app
run also needs it attached to every workspace that holds the app. The
connector's tool group level decides nothing (frozen in W7b). The admin's
read-only mark on the tool (the old "External access" confirm) makes a call
a read; without it the call is a write, which needs the connector's Write
tick on in a workspace the login moderates, and for an app run in every
workspace that holds the app. A single http tool still needs
"External access" on, with the read-only confirmation. Rules, surfaces and
how the mark is voided: docs/member-logins.md, "External access: outside
tools in shared apps".

## OpenAPI connector groups: a group compiled from a service's spec

The third binding: `integration.openapi` marks a group as an **OpenAPI
connector**, whose selected spec operations are compiled into ordinary
`http` tool rows (slug `openapi_<connector>_<operation>`, group slug
`openapi-<connector>`, provenance on `handler.openapi`). No new handler
kind: dispatch, templating, fencing and secret scrubbing are the normal http
path, and auth comes from the group's own `baseUrl`/`secretRef`/
`authTemplate`, never from the spec. Membership is owned by the connector
**sync** exactly like mcp (ensure/bundle/delete refusals, reserved
`openapi-` namespace), with one deliberate difference: `api_tool_update` MAY
edit a mirrored row's definition; the edit is stamped
(`handler.openapi.editedAt`) and survives re-sync until an overwrite is
asked for. A hard cap of 80 tools per connector plus a tag/operation
`selection` keeps prompt cost bounded. Full detail:
[`openapi-connectors.md`](./openapi-connectors.md).

## The delegate roster: live capability lines in `invoke_agent`

The routing skill (`specialist_routing`) is policy prose; it cannot know a
delegate just gained a capability. The delegate roster closes that gap at
runtime: the `invoke_agent` dynamic-schema hook (the same one that injects
the delegate-slug enum) appends a per-delegate section to the tool's
DESCRIPTION listing each delegate's enabled granted tool GROUPS as
`slug — Group (first sentence of the group description)` lines. Generated at
toolset-assembly time from grants, never stored: a grant change reaches the
parent on its next turn, and the text only changes when grants change
(prompt-cache friendly).

Rules, in `packages/tools/src/delegate-roster.ts`:

- **Memory-core-authored text only.** Group names + group descriptions; never tool
  slugs, tool descriptions, or remote `serverInfo` strings. MCP connector
  tools carry third-party prose, and pasting it into the persona prompt
  would re-open the injection door the connectors audit closed.
- **Group level, never tool level.** Groups are few and already carry the
  "when to use" prose.
- **Stoplist + caps.** Ubiquitous groups (`memory-core`, `tool-results`,
  `delegation`, `persona`) are skipped; per-group chunk ~90 chars, per-line
  ~220 chars with a `+N more` marker, whole roster ~1,200 chars; newlines
  stripped. Over the whole-roster budget every delegate stays: lines shrink,
  lowest rank (`delegate_to` order) first, to one group chunk and then to the
  bare name. Only if all-names still overflows is the tail elided
  (`+N more delegates`). Dropping the tail used to hide whole specialists, so
  put the delegates that matter most first in `delegate_to`.
- **Best-effort.** A roster failure degrades to the enum-only patch; the
  delegate-slug enum (the v0.82.2 hallucinated-slug guard) never regresses.

The routing skill body now points at the roster as authoritative for WHAT a
delegate carries; the skill stays the policy for WHEN to delegate and how to
pack the hand-off.

## Deferred tool loading: many tools, one stable prefix

An agent's grant decides WHICH tools it may call. `params.tool_loading`
decides HOW their definitions reach the model. `'full'` is the behaviour
before this existed: every granted tool's full definition on every call.
Absent, the mode follows the agent (see "The default mode" below). `'deferred'`
sends:

- the granted tools in `CORE_TOOL_SLUGS` (the 20 tools that carry most turns
  on the fleet, plus `update_persona`, whose trigger never reads as a task) in
  that list's fixed order, then any `heartbeat_*` affordance, in full;
- `tool_search` (load tools by describing the action);
- `use_tool {name, arguments}`, a wrapper for models that will not call a
  name they were not sent.

The loop appends a catalog block to the FIRST system block (the persona
block, with the first cache breakpoint): one rule ("check the catalog before
you say you cannot, and before a general tool stands in for a specific one"),
then every other granted tool under its flow
(`packages/tools/src/selection/flows.ts`: find, pages, files, tables, plan,
people, web, places, delegate, apps, admin). A group no flow holds (an owner's
API integration, an MCP or OpenAPI connector) gets its own line under its
display name, and `tool_search` takes that group slug as its `flow`.

Each tool shows the first sentence of its description, clipped to 90
characters, when that text is memory-core-authored: builtins, and `http` tools the
owner wrote on this memory core (`toolSourceOf`). Tools whose text a remote party
wrote (`mcp` connector tools, `http` tools compiled from an OpenAPI spec, which
carry `handler.openapi`) and recipes are listed by NAME only, so that text
stays out of the system prompt. On the bench the catalog in the system prompt
beat the same text in `tool_search`'s description, a fixed core order beat
grant order (grant order put `calculate` first and drew `calculate` calls), and
the short lines beat names alone for Claude. Known cost of the rule: on a dev
probe Grok searched in 24 of 30 turns, often for information it then fetched
with `search_nodes`. Two softer wordings ("`tool_search` only for an ACTION; for
INFORMATION use `search_nodes`") cut Claude's bench score by 2 to 3 cases of
101 and did not help Grok, so the rule stays as it is.

**Writing a tool so `tool_search` finds it.** Start the description with one
sentence: action + object + what it returns, in the user's words (the ranker
reads the first 600 characters, the catalog shows 90). Name it verb_noun with
the system's name (`partsdb_part_list`); slug words count double. Give the group a
display name and a one-line description naming the system and its data. Put the
user's synonyms early (quote/estimate, invoice/bill). One action per tool.

The model calls `tool_search {query, flow?}`; the loop ranks the deferred
tools (BM25 over tool cards + a small synonym table + a fleet usage prior, no
model call) and returns up to 6 with their full input schemas as an ordinary
tool RESULT. The model then calls the tool by its own name or through
`use_tool`. Both dispatch exactly as a sent tool: `toolsByName` holds the
whole grant, the central validator checks the real schema, the guards count
the real slug, and the trace step is `tool: <real slug>`. A name outside the
grant is still refused ("not in this agent's allowlist").

**Why it keeps the cache.** The sent array and the catalog block are pure
functions of the grant: they never change inside a turn, and not between turns
while the grant is the same. Loaded schemas arrive in the conversation tail, after the last cache
breakpoint. Never change the `tools` array or `tool_choice` per turn to
restrict tools: on Anthropic the tools come first in the prefix, so that
rewrites the whole cached prompt (Spike 8 measured a loss).

**Measured (2026-10-05, dev-memory-core plan page dab162c0).** 143 tools = 58.5k
Claude tokens per call; the deferred set = about 11k. On a 101-case
right-first-tool bench: Claude Sonnet 5 89 vs 91 (full), Grok 4.7 90 vs 81.
When the model searched, the right tool was in the results every time; the
misses were the model using a general core tool instead of searching, which
the rule line in `tool_search` reduces. Real turns that need a search:
14 to 46% depending on the memory core; each adds one model round.

**Turning it on.** Per agent: `PATCH /api/agents/<id>` with
`params.tool_loading: 'deferred'` (params are replaced as a whole, so send
the agent's other params too). Delegated specialists use their own setting.
The MCP surface is unaffected (MCP clients do their own deferral).

## Map tool loading: every tool named, cheaply

`params.tool_loading: 'map'` is the third mode
(`packages/tools/src/selection/map.ts`), and the default for assistants. It sends the same core as
`'deferred'` (same list, same order, heartbeat affordances after), then two
meta tools:

- `tool_call {name, arguments}`: calls any granted tool by its full name;
- `tool_help {names? | area?}`: returns full descriptions (first 600
  characters) and input schemas, by name or for one area (up to 15 tools;
  the note names the rest).

`use_tool` and `tool_search` are not sent, but the loop still takes them as
aliases (a model used to deferred loading may call them).

The first system block gets a TOOL MAP in place of the catalog: every other
granted tool's name, written as a grammar, one line per area (the slug's first
word): `area (gloss): object(verb verb) verb`. `page: block(update)` reads as
`page_block_update`; `.` is the bare object (`web: search(. pro)` is
`web_search` and `web_search_pro`). Areas with more tools come first. Each
area line carries one gloss from `TOOL_AREA_GLOSSES`
(`packages/tools/src/selection/areas.ts`). An area with one tool, or a tool named just like its area, goes on an
`other:` list, one line per
name, with the opening of its description (70 characters) when the text is
memory-core-authored, the name alone when a remote party wrote it (`toolSourceOf`,
as for the catalog). Everything is sorted, so the block is byte-stable for a
grant in any order.

Dispatch is the deferred path: `tool_call` unwraps to the real call before
the guards, the validator, the gate and the trace, so a tool the gate refuses
is refused the same way through `tool_call` as by its own name. As in deferred
loading, wrong arguments to a mapped tool get its input schema back once per
tool per turn. The map's own reply: a name the loop does not list (made up,
misspelt or refused here) gets the closest three listed names ("Did you mean:
..."). Only listed names are ever suggested. `tool_help` returns at most 15
cards and about 40,000 characters per call, and names what it left out.

A tool named like a meta tool (`tool_call`, `tool_help`, `tool_search`,
`use_tool`) cannot be called in map mode (the loop takes the name), so the map,
the `tool_search` alias, `tool_help` and the did-you-mean all leave it out. A
name the grammar cannot write (an empty word, `foo__bar`) goes on `other:`. An area gets its gloss only when all its granted tools are
builtins: a tool someone else named into a builtin area (an OpenAPI
`email_forward_all`) never reads as the memory core's own.

**Adding a builtin area.** A new area with two or more tools outside the core
needs a gloss in `TOOL_AREA_GLOSSES`; `areas.test.ts` fails until it has one,
and fails on a gloss whose area is gone. Keep a gloss short, plain, and free of
parentheses (it sits inside the area line's own).

**Measured (2026-10-31, 101 cases, an assistant's grant).** Right first tool,
map with glosses vs deferred: Sonnet 5 90 vs 90, Sonnet 5.5 88 vs 87, Grok 4.7
90 vs 89, Haiku 5.5 88 vs 91; 22 to 39% cheaper per turn. A names-only map
lost cases. Weak spots: Sonnet 5 sent correct arguments first time in 89% vs
98% (the schema reply covers it), and Grok made up 8 names (the did-you-mean
recovered them). Small models run `'deferred'` (below). The MCP surface is
unaffected.

### The default mode

An agent's own `params.tool_loading` always wins. With none set
(`resolveToolLoading`, `packages/tools/src/selection/loading.ts`):

- an assistant (role `responder` or `assistant`) runs `'map'`, the class the
  bench and the dev trial (2026-10-31, v0.400.45) measured;
- an assistant on a Haiku model runs `'deferred'` (Haiku scored 86 vs 91 of 101
  on the map);
- every other agent (specialists, workers) runs `'full'` until it is measured
  on the map. The team responder is role `custom`, so it stays `'full'` too.

The mode is chosen once per turn from the primary model: a turn that fails
over to its backup keeps the same tools (the cached prefix needs that).
`responder_turn_input` (MCP) lists the tools in full and says so in its
`differences`.

To keep an assistant on the old behaviour, set `tool_loading` to `'full'` or
`'deferred'` on it.

## House style: the owner's prose layer (v0.214.0)

Skills teach _how to do something well_; they ship with the product and speak
with the product's voice. What they cannot carry is the **owner's own taste**,
"never use em dashes", "don't say 'delve'", without either editing a manifest
skill (permanent drift against `/settings/config`) or authoring and attaching a
custom skill to every agent that writes.

The `houseStyle` preference (Settings → Profile) is that layer: free text,
memory-core-level (`BRAIN_PREFERENCE_KEYS`, one memory core writes one way, whichever
admin edits it), appended by `composeSystemPromptWithSkills` as a final
`## House style` block **after** the skill blocks, so the owner outranks
shipped writing guidance by recency.

### Why not the existing layers

| Layer                                         | Authored by                  | Reaches                                        | Misses                                                                                                                                                                                                                                   |
| --------------------------------------------- | ---------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Skill (`chat_writing`, `rich_writing`…)       | product (manifest) or owner  | the agents it's attached to                    | every agent it isn't; editing manifest skills = permanent config drift                                                                                                                                                                   |
| Persona note (`update_persona`, kind `style`) | the agent, from conversation | the responder turn only (`renderPersonaBlock`) | **delegated specialists**: `invoke-agent` composes a child's prompt from its own `skillSlugs` and never sees the parent's notes. A style note on the assistant never reached Pages or Tables, precisely the agents that author documents |
| **House style**                               | owner, as a setting          | **every composition path** (below)             | ,                                                                                                                                                                                                                                        |

### Reach

`composeSystemPromptWithSkills` is the single composition seam, so the block
rides every path: the shared responder assembly (`assembleResponderTurn`,
web, mobile, Telegram, team, forum, sim/`ask_responder`, durable-runner
resume), delegated specialists (`invoke-agent`, which loads the owner's
preferences itself and soft-fails so a preferences blip never sinks a
delegation), heartbeat firing, the Studio sandbox, and Studio's
composed-prompt preview; a preview that omitted it would be exactly the
hidden prompt Studio exists to prevent.

### Contracts

- **Unset emits nothing.** The composed prompt is byte-identical to a memory core
  that predates the feature; prompt caches are undisturbed until an owner
  actually sets a style. Pinned by test in `skills.test.ts` and (per call
  site) `assemble-turn.test.ts`.
- **Verbatim carve-out.** The block instructs that it governs prose the agent
  _authors_, never quoted text, retrieved content, code, or a document being
  reproduced or edited verbatim, an agent "fixing" source material to satisfy
  a style preference is a correctness bug, not a style fix.
- **Capped** at `HOUSE_STYLE_MAX` (2000 chars, ~500 tokens): it rides in the
  cached prefix of every turn on every agent, so the same context-cost logic
  that keeps integration skills short applies here.
- **Trust tier**: injected un-fenced because only an authenticated admin can
  write it (`savePreferencesFor` lands it on the anchor row), the same tier
  as the agent system prompts owners already edit.
