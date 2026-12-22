# system-manifest: the single source of truth

This directory is the **one** declarative source for the default
agent / skill / tool-group / worker / persona graph a Mantle brain ships with.
Onboarding (fresh brains), the boot reconcile (existing brains on upgrade), the
CLI `bun run seed:*` scripts, and the `/settings/config` checker **all** derive from
[`manifest.ts`](manifest.ts). If you change what the product ships, change it
**here**: never hardcode a model, prompt, grant, or worker anywhere else.

> Onboarding = **manifest + user overlay**. The only things onboarding owns are
> the genuine overlay: which API keys exist, and the persona's name / voice /
> generated prompt (from the persona bank + personality step). Everything
> structural comes from the manifest.

## Where each thing lives

- **Definitions + links:** [`manifest.ts`](manifest.ts), `MANIFEST_SKILLS`,
  `MANIFEST_TOOL_GROUPS`, `MANIFEST_AGENTS` (incl. the `isPersona` entry),
  `MANIFEST_WORKERS`, `MANIFEST_HTTP_TOOLS`, `MANIFEST_RECALL_MAPS`.
- **The edition slot:** [`edition.ts`](edition.ts), `EDITION_MANIFEST`: empty
  in base. `manifest.ts` appends its lists after the base entries; its own
  pipelines are the one list `seed.ts` reads (docs/editions.md).
- **The settings pack:** [`pack.ts`](pack.ts), `EDITION_PACK`: a customer's
  settings read from a folder on the box at boot (docs/editions.md, "The
  settings pack"). `manifest.ts` appends its lists after the base and
  edition entries (`SHIPPED_*` are base + edition; `MANIFEST_*` add the
  pack); it loads whole or not at all.
- **Prompt + skill BODIES:** [`prompts.ts`](prompts.ts), `SKILL_INSTRUCTIONS`
  and `AGENT_PROMPTS`; the manifest references them by slug.
- **Seeder (DB writes):** [`seed.ts`](seed.ts), `applyManifest`,
  `seedToolCapabilities`, `seedManifestWorkers`.
- **Upgrade path:** [`reconcile.ts`](reconcile.ts), what reaches existing brains.
- **Drift visibility:** [`config-diff.ts`](config-diff.ts) (the `/settings/config`
  checker) + [`integrity.ts`](integrity.ts) (referential checks) +
  [`model-check.ts`](model-check.ts) (does the box run the default model on each
  worker and agent: `GET /api/config/models`, the `config_models_check` MCP
  tool, `scripts/fleet-model-check.mjs` for the fleet; docs/models.md).
- **CI guard:** [`manifest.test.ts`](manifest.test.ts) fails the build on a
  dangling/typo'd slug. Pure helpers (`worker-route.ts`, `reconcile-util.ts`,
  `group-checks.ts`, `config-diff.ts`) have co-located `*.test.ts`.

## The propagation contract: what reaches an EXISTING brain on upgrade

The boot reconcile runs once per `APP_VERSION` (production, best-effort). It is
**additive and product-owned-only**:

| Manifest change       | Reaches existing brains automatically?                                                                      | How                    |
| --------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------- |
| Tool-group membership | ✅ overwrite                                                                                                | `seedToolCapabilities` |
| Tool-group **level**  | ❌ gone from the manifest and the code (workspaces W8c): a group is system-wide or Admin only (`adminOnly`) | `seedToolCapabilities` |

| Skill **body** (`SKILL_INSTRUCTIONS`) | ✅ overwrite | `applyManifest` `skillMode` |
| **Persona** skill links (by ROLE, reaches operator personas too) | ✅ **converge**: add new + **drop a retired** manifest skill (e.g. `rich_writing`); operator skills kept | `reconcilePersonaCapabilitiesByRole` |
| Persona default tool groups (by ROLE) | ✅ union (add-only) | `reconcilePersonaCapabilitiesByRole` |
| Content-kind groups (`ASSISTANT_CONTENT_KIND_GROUPS`: `present-read`, `present`) on **every workspace's** assistant (Admin's persona too) | ✅ **once per agent**: each group reaches each assistant one time (recorded per agent id in the anchor's `contentKindGroupsGranted`), so an owner's later removal sticks; a later assistant or a group added to the list later gets it once; never an `adminOnly` group, never a manifest agent with its own entry; the persona union skips these groups | `reconcileAssistantContentKinds` |
| Workspace delegation (`delegation` + `WORKSPACE_DELEGATE_SLUGS`: `diagrammer`, `presenter`, `appsmith` in `delegate_to`) on the assistant of **every workspace other than Admin** and the Team responder | ✅ **once per agent**, after the provision (recorded per agent id in the anchor's `workspaceDelegationGranted`: `group:delegation`, `delegate:<slug>`), so an owner's later removal sticks; a later assistant, or a delegate the brain gets later, reaches it once; the delegate_to merge is one jsonb union that keeps every entry; the Team responder's manifest entry lists both (fresh installs) and the specialist union leaves its `delegation` out | `reconcileWorkspaceDelegation` |
| New **specialist** agent | ✅ create + wire delegation | `provisionMissingSpecialists` |
| Specialist tool groups | ✅ union (add-only) | `grantSpecialistCapabilities` |
| Specialist skill links | ✅ **converge**: add new + **drop a retired** manifest skill; operator skills kept | `grantSpecialistCapabilities` |
| Specialist **params / memoryConfig tuning** (max_iterations, limits; `delegate_to` and the owner switches `tool_loading` / `suggest_follow_up` / `top_p` excepted) | ✅ overwrite, switches kept | `syncSpecialistDefs` |
| Specialist **prompt still an earlier shipped default**, byte for byte, with no Studio save in its history (owner decision 2026-10-26; disabled agents too; never the persona, never an edited prompt; a revert in Studio sticks) | ✅ moved to the current default, the old text kept as a prose version (one Studio revert) | `upgradeUneditedPrompts` + `retiredPromptSha256` + `promptHistoryIsShippedOnly` |
| New **required** worker | ✅ create | `seedManifestWorkers({requiredOnly})` |
| A **decider use** the row lacks (a use shipped after the decider was made) | ✅ add, as shipped; a use the row has (on, off, live, shadow) is kept | `fillDeciderUses` |
| New shipped **Recall map** (`MANIFEST_RECALL_MAPS`, words in `RECALL_PROMPTS`) | ✅ **once per brain** by key (recorded in the anchor's `recallMapsSeeded`): published, its prompt confirmed, written as owner `system`; an owner's later edit or delete sticks; changed words reach fresh brains only | `seedManifestRecallMaps` (onboarding too) |
| An **edition's own pipeline** (`EDITION_MANIFEST.pipelines`, docs/editions.md; none in base) | ✅ installed as an Admin installs one, with every check of an install: the same version changes nothing, a higher edition version replaces it, an Admin's higher version is kept; starts no run and reads no file on the box | `installEditionPipelines` (onboarding too) |

**Deliberately NOT auto-propagated** (operator-owned / overlay):

- Persona **prompt / model / params**: operator-owned; never touched.
- **Any agent's prompt / model / provider / key** (decision 2026-07-29): the
  route and the prompt are operator-owned on specialists too, a model switch
  (Models tab) or prompt edit survives upgrades. Shipped prompt/model
  improvements reach an EDITED prompt only via the operator's own pull
  (Studio reset-to-default); fresh installs still seed the manifest defaults.
  The one exception is a specialist prompt nobody edited: it is the
  product's text, so it follows the product (`retiredPromptSha256`, above).
  "Nobody edited" is the hash AND the prose history: a prompt whose
  `prompt_versions` hold any row the upgrade did not write itself (the
  `(original)` v1 and its own `Shipped default updated on upgrade` rows,
  both with no author) is the owner's from then on. So a revert in Studio
  sticks, even a revert to an old default's exact text, and so does an
  edit later reverted to the original (`promptHistoryIsShippedOnly`,
  reconcile-util.ts).
  (Pre-v0.212.0 `syncSpecialistDefs` force-synced prompt+model.)
- An existing **worker's model/provider**: operator cost choice; never overwritten.
  The model check (`model-check.ts`) reports where a box differs; it changes nothing.
- Any agent's **thinking effort** (`agents.thinking_effort`, migration 0228):
  the manifest has no field for it, every shipped agent starts on Inherit
  (NULL = the person's profile), and nothing here writes the column. Setting
  one by default would change spend on every existing brain; see
  [docs/thinking.md](../../../../docs/thinking.md).
- New **optional** workers, fresh onboarding only.
- **Removals**: mostly additive, with ONE exception: an agent's **skill links**
  converge, so dropping a skill from an agent's manifest `skillSlugs` (e.g.
  `rich_writing` off the persona) DOES detach it on upgrade, but only for skills
  the manifest owns; operator-authored skill links are never touched. Everything
  else is still add-only: removing a tool group from an agent, removing a skill/
  group/agent **row** entirely (the row lives on, disable to opt out, delete by
  operator action), and a default group an operator deliberately dropped (it
  reappears; the content-kind groups aside, which are granted once).
- An **agent's or a tool group's level**: gone from the code since workspaces
  W8c (the columns stay in the database, frozen, until W10;
  `archive_tool_levels` keeps each as it was). An assistant reads its
  workspace; a group is system-wide or `adminOnly`. The reconcile never adds
  an `adminOnly` group to the assistant of a workspace other than Admin, nor
  to a responder on no workspace (`groupsForAgent`), so the team responder
  never gets `team-read-admin` back; the persona reconcile never reaches a
  manifest agent with its own entry or another workspace's assistant. The
  first declared exception is `ASSISTANT_CONTENT_KIND_GROUPS` (a workspace
  content kind every assistant writes where its user may: Present): those
  groups alone reach every workspace's assistant, granted once per agent
  (an owner's removal is kept, unlike the persona's default groups). Keep
  the list to content-kind groups with no delete and no spend
  (manifest.test.ts). The other is the workspace delegation grant
  (`delegation` and the workspace delegates, `reconcileWorkspaceDelegation`),
  granted once the same way; what a workspace turn may delegate to is the
  gateway's list (`WORKSPACE_DELEGATE_SLUGS`), whatever else `delegate_to`
  names.
- **Operator-authored** skills/agents (not in the manifest), never seen, never
  clobbered. (Named operator personas like `telegram-default`/Saskia are NOT
  manifest slugs.)

## How to make a change

- **Edit/fix a skill body:** change `SKILL_INSTRUCTIONS['<slug>']` in `prompts.ts`.
  It force-syncs to every brain on upgrade. Done.
- **Add a new skill:** add a `MANIFEST_SKILLS` entry (+ its `SKILL_INSTRUCTIONS`
  body), then attach it via `skillSlugs` on the persona and/or specialists in
  `MANIFEST_AGENTS`. Both the body and the agent links now propagate.
- **Detach a default skill from an agent:** remove its slug from that agent's
  `skillSlugs` in `MANIFEST_AGENTS`. The reconcile **converges** skill links, so it
  detaches on existing brains too (the `rich_writing` → `chat_writing` move is the
  reference case). Leave the `MANIFEST_SKILLS` entry if another agent still uses it
  (e.g. `rich_writing` stays for Pages). Operator-authored links are never touched.
- **Add/change a specialist:** edit its `MANIFEST_AGENTS` entry (+ `AGENT_PROMPTS`).
  Params/memoryConfig tuning syncs; groups + skills union; a brand-new specialist
  is auto-provisioned with delegation wired. A model change reaches only
  fresh installs and new provisions. A prompt rewrite reaches existing brains
  whose prompt is unedited: add the sha256 of the OLD default (the evaluated
  `AGENT_PROMPTS[slug]` string) to that agent's `retiredPromptSha256` in the
  same change (`bun run --cwd server/web prompts:retired` prints every earlier
  default's hash from git history and what the manifest lacks). An edited prompt is kept (Studio reset-to-default is the
  manual pull).
- **Tool group:** edit `MANIFEST_TOOL_GROUPS` (membership overwrite-syncs). Grant
  it by adding the slug to an agent's `toolGroupSlugs`. A group has no
  level (W8c): it is system-wide, or Admin only (`MANIFEST_ADMIN_ONLY_GROUPS`).
- **Worker:** edit `MANIFEST_WORKERS` (provider / model / params / optional xAI
  alt route). Worker models live **only** here.
- **Persona:** structural fields (model/params/`memoryConfig`/tool groups) go in
  the `isPersona` entry. **Do not** put a persona prompt in the manifest; it's
  the one overlay, generated in [`onboarding-provision.ts`](../onboarding-provision.ts).

## Always, before you finish

1. `bun run test apps/web/lib/system-manifest/` (from repo root), drift
   guard + pure-logic tests.
2. `bun run --cwd server/web typecheck`.
3. If you added a field other code reads (e.g. a new `ManifestWorker` field),
   update its consumers: `config-diff.ts`, `integrity.ts`, the seeder.
4. Eyeball `/settings/config`; it shows exactly how a live brain now differs
   from your template (and confirms nothing drifted unexpectedly).

To force a single item onto an existing brain immediately (instead of waiting for
the version-bump reconcile): `ALLOWED_USER_ID=<uuid> bun run --cwd apps/web seed:<agent|tool-groups|…>`.
