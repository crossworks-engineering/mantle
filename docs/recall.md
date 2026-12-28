# Recall — navigable memory maps and prompts for agents

> Naming settled by Jason 2026-08-23: **Recall** is this system — the
> memory maps. The conversation-replay agent Remy, which used to carry the
> name, is now **[Replay](./replay.md)** (`replay_window`, groups `replay` /
> `replay-search`; migration 0154).

A map is one `recall` item in the tree, and its cards are rows written
directly (`recall_maps` / `recall_nodes`, `packages/db/src/schema/recall.ts`).
Plan: "PLAN: Recall v2, its own content type" on the dev memory core (roadmap task
`5d6ce06a`). The flight recorder, internal auto-match and team sharing (R6)
are still to come.

**Page-built maps are gone (R5, 2026-09-30).** Recall v1 compiled a map from
a page tree whose root carried the `recall` tag, and a page tagged `prompt`
became a prompt. Its checks ran **after** the commit: a page that broke its
map published anyway, the map kept serving its last good revision, and the
only sign was a note on every agent read (the dev memory core's registry served a
revision from 2026-09-15 that way for a fortnight). The dev maps were
re-authored by hand as native maps (R4), and R5 removed the compiler, the
page hooks, the editor lint badge, `GET /api/recall/pages/:id`, the compile
report fields, and the v1 screen. Migration 0209 deletes any leftover v1 row
(`node_id` NULL); nothing serves one. `recall` and `prompt` are ordinary page
tags again. Now the checks run inside the write and a failing write is
refused, so nothing is ever served that failed one.

**A shipped map.** Every memory core gets one published map from the product,
"Read data from files", with one confirmed prompt: read a file's data from
its file database with `file_sql` before any vision call. It is seeded once
per memory core from the system manifest (`MANIFEST_RECALL_MAPS`,
`seedManifestRecallMaps`), written as owner `system`, and held by Admin like
any map at the Recall root. An owner may edit or delete it; it is not seeded
again.

## How a map works

- **A map is a `recall` node** under the `recall` tree root, filed in folders
  (at most five deep). Cards are rows, not nodes, so they never appear in the
  tree and a card has no access level of its own — a walk can never break
  halfway on an unreadable card.
- **No compile step, no lint lag.** `recall_maps` / `recall_nodes` are the
  source, so there is no stale revision to explain.
- **Refusals teach.** A body over `RECALL_BODY_CHAR_BUDGET` says to split the
  card; an option pointing nowhere lists the map's cards and suggests the near
  miss; a stale `version` says to re-read and resend.
- **Slugs are stored, not re-derived.** A retitle keeps the slug, because
  agents and skills remember slugs (`mantle-recall` hard-codes one). Changing
  a slug is explicit and the old one keeps resolving via `former_slugs`.
- **Agents may write cards; two things stay a person's.** Publishing a map and
  making a card a prompt. An MCP client may delete a map (`recall_map_delete`):
  its `confirm` is no gate, and a delete follows the login's rights. Publish
  controls when a map first
  appears; after that, an agent's edit serves at once and the revision log
  records it. An agent's `prompt: true` records
  a request (`prompt_pending`) and the card never matches until confirmed. (v1
  had the same rule: an agent could edit pages inside a tagged tree but never
  add the `recall` or `prompt` tag.) What an agent may change is what the
  memory core knows, not what the memory core tells other agents to do.
- **An agent that changes a confirmed prompt's words sends it back.** When
  an agent's write changes the title, `use_when` or body of a confirmed
  prompt, the card goes back to pending: no vector, no `recall_match` hits,
  until the owner confirms it again. The write result says so
  (`prompt_needs_confirm`) and the revision reads "prompt edited by agent,
  awaits confirm"; restoring it puts back the old words and the confirmed
  state. An agent edit that leaves the words alone (options only) keeps it a
  prompt, and the owner's own edits always do (Jason, 2026-09-30). An agent
  may still delete a prompt card; that is open.
- **Every write is logged** in `recall_revisions` (the last 50 per map), with
  the actor's kind and name (agent slug, `mcp`, or the admin's display name),
  which backs undo and the audit of agent edits. The latter matters
  precisely because an agent's card edit serves immediately.
- **Versions are real.** Every write locks the map row and compares the
  caller's `version`, so two writes from the same version cannot both land:
  the second is refused `version_stale` (409). Agents read the version from
  `recall_open` / `recall_go` and must send it to replace or delete a card.
- **Card writes are field-sticky.** `title` and `body` replace; `use_when`,
  `options` and `prompt` keep the card's value when left out. So a typo fix
  never demotes a prompt or drops an agent's pending request, and a caller
  that did not send `options` does not wipe the card's edges. An agent can
  never turn a confirmed prompt back into knowledge.
- **Restore puts back what that write replaced**: a card's content; a deleted
  card under its old slug, at its old place, with the options other cards had
  to it; the old order for a reorder; the map fields that write changed (the
  slug included). "map created" has nothing to restore. Undoing "card added"
  deletes the card. A person restores, in the Recall editor: a restore changes
  live text, and it can publish a map or confirm a prompt again.
- **Slugs are remembered.** A map's or card's former slugs keep resolving,
  and no other map or card may take them. A card slug changes only by an
  explicit owner write (`slug` on the card PUT); options in the map follow.
- **Sizes are capped** besides the body budget: titles 200 characters,
  `use_when` and `enter_when` lines 500, option labels 200, and 30 options
  per card. Every option needs a `use_when` line. A card cannot take the slug
  `reorder` (the reorder route owns it).
- **Following a cross-map option**: an option to another map is served as
  `{ target: X, map: X }`, and `recall_go(map: X, target: X)` lands on that
  map's entry card.
- **Client-marked turns**: every Recall write waits for the owner in a turn
  that read client text, because cards are the owner's guidance to agents and
  keep no client mark of their own.
- **Dead cross-map options are hidden.** An option to a map that is no longer
  published is left out of what agents read, and the owner gets a
  `cross_map_target_gone` warning on the next write.

Surfaces:

| Surface                   | What                                                                                                                                                                                                                                                                       |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `recall-write` tool group | `recall_map_create`, `recall_card_put`, `recall_card_delete`, `recall_map_update`. In no default grant inside the app. ALWAYS on the MCP surface (decided 2026-09-30), where they still run as an agent, for the login the connection acts for.                            |
| Owner HTTP                | `POST /api/recall/maps`, `PATCH`/`DELETE /api/recall/maps/:id`, `POST /api/recall/maps/:id/cards`, `GET`/`PUT`/`DELETE /api/recall/maps/:id/cards/:card`, `POST …/cards/reorder`, `POST …/cards/:card/prompt`, `GET …/revisions`, `POST /api/recall/revisions/:id/restore` |
| Owner HTTP reads          | `GET /api/recall/maps` (the catalog, drafts and empty maps included), `GET /api/recall/maps/:id` (cards without bodies, in rank order)                                                                                                                                     |
| Client contract           | `@mantle/client-types` `types/recall.ts` (R5 removed `lastCompileOk`, the map `report`, `RecallLintIssueDTO` and `RecallPageStateDTO`; `nodeId` is never null)                                                                                                             |
| Capability flag           | `features.recallV2` in `GET /api/shell`. Absent on a memory core older than v2, so a client tests `features?.recallV2`. It stays true: a client without it would fall back to the retired v1 screen.                                                                       |

### Over MCP

Every Recall act but three has an MCP tool. An MCP client is the person's
agent, not the person, and an agent may tighten a gate, never loosen one
(`packages/tools/src/person-only-acts.ts`), so a person confirms a prompt,
publishes or unpublishes a map and restores a revision in the Recall editor. One
MCP surface serves every login since
workspaces W7b, and each connection acts for its own login. The reader and
agent tools run for any login there, in its scope: it reads and edits only
the maps its workspaces hold. The owner tools are `ownerOnly`, so only an
Admin user's connection runs them (`isAdminOnlyTool` in
`packages/tools/src/admin-gate.ts`).

| Tool                                                                              | What                                          | Actor                                        |
| --------------------------------------------------------------------------------- | --------------------------------------------- | -------------------------------------------- |
| `recall_index`, `recall_open`, `recall_go`, `recall_match`                        | read published maps                           | reader                                       |
| `recall_map_create`, `recall_card_put`, `recall_card_delete`, `recall_map_update` | draft maps, edit cards, retitle               | agent (also the in-app `recall-write` group) |
| `recall_pending`                                                                  | what waits: unpublished maps, prompt requests | Admin user (MCP only)                        |
| `recall_map_get`                                                                  | one map whole, published or not               | Admin user (MCP only)                        |
| `recall_map_delete`                                                               | delete a map (needs `confirm: true`)          | Admin user (MCP only)                        |
| `recall_cards_reorder`                                                            | order a map's cards                           | Admin user (MCP only)                        |
| `recall_revisions`                                                                | the log                                       | Admin user (MCP only)                        |
| `recall_map_set_slug`, `recall_card_set_slug`                                     | explicit slug changes                         | Admin user (MCP only)                        |

The owner tools are `mcpOnly`: never in a tool group, so no in-app agent can
hold them. Their descriptions tell the model to call them only when the user
asked for that act in the conversation, and the reorder and slug tools take the
map `version` the user was shown. Their revisions read "owner (mcp)".

The owner UI (jackdaw, behind `features.recallV2`) is the editor. Read
tools and write tools run on owner surfaces only (the web chat, Telegram, a
login's MCP connection), never in the turn of an assistant of a workspace
other than Admin (a team surface).

A Recall map is a workspace kind (`mantle_kind_class`, migration 0241), so
a grant can give it to a workspace other than Admin. Migration 0265 gives
logins outside Admin their read rules: a login reads a map its scope reads
as an item, and the map's cards and revisions follow it. Since workspaces
arch A1 (owner decision D1) the HTTP routes under `/api/recall` follow the
same read rule for every login, and a login writes a map's cards where it
may edit the map. The owner's acts on a map (publish it, confirm or drop a
prompt, restore a revision, change a slug, reorder or delete it) stay with
the Admin users, as on MCP, where those tools are owner-only. Any other
login writes as an editor: a map it makes starts as a draft, its edit of a
confirmed prompt waits for an Admin user to confirm it again, and the
revision log names that login. The tree offers no Grant Access panel on a Recall folder yet
(`shareable: false` in the kind registry, `ITEM_KINDS` in
`packages/client-types/src/kinds.ts`): that waits for a workspace's
assistant to read maps (R6).

**Moving a remembered slug onto a map.** A map's slug and former slugs are
taken for every other map. To give a native map a slug another map answers
to, retire or re-slug that map first, then set the slug with
`recall_map_set_slug` or `PATCH /api/recall/maps/:id { slug }`; the native
map's old slug keeps resolving as a former slug. On dev the four v1 maps
(`mantle-registry-start-here`, `mantle-status-workflow`,
`jackdaw-ui-standards` and the test map) are retired before the R5 release
is rolled: untag the root while the v1 code still runs, THEN set the slug,
then check `recall_open(<old slug>)` (docs/update-prod.md).

## The serving tools (S2)

Four read-only builtins (`packages/tools/src/builtins-recall.ts`), granted
via the `recall-read` tool group (held by the persona; grantable to any
agent) and registered on the MCP surface for external callers:

- `recall_index()` — the catalog: each map's slug, title, `enter_when`.
- `recall_open(map)` — the map's index node: content + options.
- `recall_go(map, target)` — any node by slug: content + its options.
- `recall_match(need)` — top ≤3 PROMPTS by meaning: pointers only
  (`map`, `target`, `use_when`, score); open the winner with `recall_go`.

All four accept an optional `intent` line — the flight-recorder field,
recorded from S3. Unpublished maps, pending prompts and leftover v1 rows
(`node_id` NULL) are filtered inside the queries, never after them.

**The tier-1 hook**: `MANTLE_MCP_INSTRUCTIONS` (packages/mcp-core) rides
both MCP entry points (stdio + `/api/mcp`) — the ONE surface a client
auto-loads besides the tool list. It tells every connecting agent that
Recall exists, to `recall_match` before a distinct task, and to pass
`intent`. Static by design: the live catalog is one `recall_index` call
away, so a static string can never go stale against it.

**The spec in one sentence: maps you walk, prompts you match, recalls you
watch — inside and outside, from one store.**

## Maps another box shares

A map in a workspace another box shares ([federation](./federation.md),
"Shared workspaces: a box is a user") is guidance for agents, written on that
other box. So an agent here uses one only after an Admin user here accepted it
(owner's rule, 2026-12-17).

- **A person reads any of them** on the shared Recall screen: the whole map by
  `recall_open` with `cards: true`, then each card by `recall_go`. Read only.
- **An Admin user accepts one** there (`PATCH /api/peers/:id` with
  `recallMap: { id, ws, accept }`), and takes it back in the same place. It is a
  person's act: no tool does it (`shared_map_accept`,
  `packages/tools/src/person-only-acts.ts`).
- **What is kept here**: the map's id and its catalog line as that Admin user
  read it, on the link's own row (`mantle_peers.accepted_maps`, migration
  0424). No card.
- **An agent** then sees the map in `recall_index` as `shared:<map id>`, when a
  workspace of its user holds that box, and walks it with `recall_open` and
  `recall_go`. Each card is read live and arrives fenced as another box's
  text. So a later edit on the other box reaches the agents here at once, as an
  agent's edit of a map here does.
- **One map is one accept.** An option to another map is left out, and a target
  that lands on another map is refused.
- `shared_read` takes no Recall read, `recall_match` does not match shared
  prompts (that needs a copy here), and a linked box, an API key and an app are
  never shown an accepted map.

Code: `packages/tools/src/shared-recall.ts`.

## Speed contract

Everything expensive happens on the write. A serving read (`recall_open` /
`recall_go`) is one indexed row — no ProseMirror parsing, no joins, no LLM.
`recall_match` is one ANN probe on a partial HNSW index that only contains
prompt rows — plus one embed of the query line, which is the real latency
variable (a provider call on cache miss; the DB side is sub-millisecond).
A new or changed prompt lands with a NULL vector — servable by slug at once,
matchable seconds later once `embedPendingRecallPrompts` (fire-and-forget
after the write, and refilled from `recall_match`) fills it in.

The caps are shared constants in `@mantle/content-core/recall-compile`
(the name is historical): `RECALL_BODY_CHAR_BUDGET` (6,000 characters per
card body, character-based on purpose) and `RECALL_MAX_MAP_NODES` (100 cards
per map). The editor's counter and the memory core's write check read the same
constant.
