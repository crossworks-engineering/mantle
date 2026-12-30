# Federation: Mantle-to-Mantle

Two sovereign single-user Mantles exchanging **scoped** data over an
authenticated channel. This is deliberately **not** multi-tenancy: each memory core
stays a bounded "one life" with its own `owner_id`; they negotiate at the
border. Her Mantle asks yours _"do you hold her passports?"_ and yours answers
**only** what you've explicitly shared with her peer.

Companion to [`architecture.md`](./architecture.md) (the single-user model this
preserves), [`sharing.md`](./sharing.md) (the public-link sharing this extends),
and [`observability.md`](./observability.md) (every cross-Mantle read is traced).

## Locked design decisions (2026-05-29)

| Concern          | Decision                                                                                                                                                                                                                                                                                                                                              |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Peer auth**    | Sealed per-peer bearer token. Reuses `@mantle/crypto` (AES-256-GCM) + the `api_keys` vault pattern.                                                                                                                                                                                                                                                   |
| **Access scope** | Explicit grants only, per node (`peer_shares`) or per category (`peer_share_scopes`, added 2026-07-14). A peer sees nothing it wasn't granted, passports invisible unless shared. A category grant is a **standing subscription** resolved at query time: enable "Pages" for a peer and every page, including pages created later, is readable by it. |
| **Consent**      | Auto-answer within the granted scope; every cross-Mantle access is a trace row.                                                                                                                                                                                                                                                                       |
| **Channel**      | Both, an HTTP federation API for scoped data exchange, plus MCP tool access.                                                                                                                                                                                                                                                                          |

## Trust model

Each peer relationship has **two tokens, one per direction**:

- **Outbound** (`mantle_peers.outbound_token_enc`): the token _they_ issued
  _us_, sealed AES-256-GCM (AAD = row id). We replay it as
  `Authorization: Bearer` when we call their API. Reversible because we must
  resend it. Optional at create: without it the peer sits in
  `status='pending'`, inbound requests still verify (so the other side can
  start querying as soon as they paste our token), outbound calls are disabled
  until the token is added. This is what makes first-time pairing possible:
  each side adds the other with just a URL, sends the token it minted, and
  pastes the one it receives; neither has to go first.
- **Inbound** (`mantle_peers.inbound_token_hash`): SHA-256 of the token _we_
  minted for _them_. We show its plaintext to the operator exactly once (to hand
  over), then keep only the hash. An inbound request is verified by hashing the
  presented bearer and matching the unique index, no reversible inbound secret
  at rest.

Revoking a peer (`status='revoked'` / `enabled=false`) instantly closes both
directions; rotating regenerates one side without disturbing the other.

## Schema (migration 0052)

- **`mantle_peer` node type**: the browsable, searchable face of a peer (like a
  `contact`, but for a system). Secrets never live in `node.data`.
- **`mantle_peers`**: connection record + sealed credentials, linked to its
  node via `node_id` (the telegram_accounts sealed-sidecar pattern).
- **`peer_shares`**: explicit per-node grants. The federation query returns the
  intersection of _(what the peer asked for)_ ∩ _(nodes with an active grant for
  that peer)_. Revoke-don't-delete (partial unique on `(peer_id, node_id) WHERE
revoked_at IS NULL`), so grant history stays auditable.
- **`peer_share_scopes`** (migration 0118): standing per-category grants: one
  active row per `(peer_id, node_type)` means _every_ node of that type is
  readable by the peer, **including nodes created after the grant**: the grant
  is a predicate resolved at query time, never materialized into an id list.
  Same revoke-don't-delete shape. The effective grant set everywhere is
  `(id ∈ peer_shares) OR (type ∈ peer_share_scopes)`, resolved in ONE place
  (`activePeerGrantNodeIds`) and applied by all three read paths
  (`queryForPeer`, `searchChunksForPeer`, `getNodeForPeer`). Which types may be
  category-shared is a server-enforced allowlist (`PEER_SHAREABLE_TYPES`):
  pages, notes, files, contacts, tables, events, tasks, never `secret` or
  `mantle_peer`, and deliberately never `email` or `journal` (the owner's
  private corpus; even the team responder gates those behind
  `teamPrivateReads`). Individual email/journal nodes can still be
  cherry-picked via `peer_shares`. The same reasoning covers what a category
  of an allowed type holds (access matrix H1, 2026-10-08): a category grant
  never covers the notes Mantle writes about the owner's own chats
  (conversation digests and chat archives) nor the files that are email
  attachments (`peerCategoryExcluded`, inside `grantUnionFilter`, so every
  read path shares it). A per-node grant still reaches one of them when the
  owner picks it. A per-login row (`nodes.login_id` set: a chat, a fact
  learned from one, a file sent in a chat) is never a peer's by any grant
  (`peerPerLoginRow`, also inside `grantUnionFilter`): the federation reads run on the system pool, where row security does
  not hold the row to its login. `grantPeerShare` refuses one (as a node
  not found), the node picker (`/api/peers/nodes`) and the category counts
  leave them out, and `listPeerShares` hides a grant made on one before.

## Request flow (target)

```
Her Mantle (asking)                         Your Mantle (answering)
  Saskia: "ask Alex's Mantle for           POST /api/federation/query
   her passports"                             Authorization: Bearer <inbound token>
  → peer_query tool                           { query: "her passports",
  → POST {peer.base_url}/api/federation/query   types: ["file"] }
     Authorization: Bearer <outbound token>  → hash bearer → resolve peer
                                             → search ∩ active peer_shares
                                             → open federation_request trace
                                             → return granted matches only
  ← cited results                           ← { nodes: [...] }
```

## Build phases

- **Phase 1, foundation (DONE, 2026-05-29).** `mantle_peer` node type +
  `mantle_peers` + `peer_shares` tables + Drizzle schema. Migration 0052.
- **Phase 2, data + crypto layer (DONE, 2026-05-29).** `@mantle/content/peers`:
  `createPeer` (seal outbound, mint+hash inbound), `verifyInboundToken`
  (constant-time, bumps `last_seen_at`), `getOutboundToken`, `grant`/
  `revokePeerShare`, `listPeerShares`, and `queryForPeer` (the scoped read,
  active grants ∩ request filters, no unscoped variant exists). Pure token
  helpers in `peers-crypto.ts` with 9 unit tests; full create→verify→grant→
  query→revoke→delete path verified live against the dev DB.
- **Phase 3, HTTP federation API (DONE, 2026-05-29).** `POST
/api/federation/query` + `GET /api/federation/node/[id]`, bearer-verified via
  `authenticatePeer` (the `/api/federation` prefix is a PUBLIC_PATH; it gates
  on the peer token, not the owner cookie). New `federation_request` trace kind
  (migration 0053), every cross-Mantle read opens one under the answering
  owner, visible on `/traces`. Ungranted node → 404 (indistinguishable from
  not-found, so a peer can't probe). Verified live over loopback: auth (401 on
  no/wrong token), scope (type filter), node fetch, 404, and traces all
  correct. _Known refinement:_ a `page`'s body lives in the `pages` sidecar, so
  `getNodeForPeer` currently returns the node's `data` (summary/tags) without
  the rich page body, fine for files/notes; page-body federation is a later
  pass.
- **Phase 4, outbound tools (DONE, 2026-05-29).** Shared outbound client
  `@mantle/content/peers-client` (`queryPeer` / `getPeerNode`, resolve peer by
  name/id, sign with the sealed outbound token, fetch with a 15s timeout).
  Since A10 part 1 the fetch is the one egress fetch with `allowLan`
  ([egress.md](egress.md)): a peer on a private, loopback or tailnet address
  keeps working, any redirect is refused, and a reply over 32 MB is not read. The peer MCP tools' transport runs on the same.
  Surfaced as three builtins (`peer_list` / `peer_query` / `peer_node_get`, in
  `@mantle/tools`) for Saskia AND three MCP tools (same names) for Claude
  Desktop/Code; both thin wrappers over the one client. Verified live via a
  self-loopback peer (outbound token = own inbound token, base_url =
  localhost:3000): query returns the granted node, type filter scopes, node
  fetch works, unknown peer errors. **Operator step:** the builtins seed into
  the `tools` table on the next `server/api` boot; grant `peer_query` /
  `peer_node_get` / `peer_list` to a responder at `/settings/agents` for Saskia
  to use them.
- **Phase 5, UI (DONE, 2026-05-29; pairing flow fixed 2026-07-14).**
  `/settings/peers` master-detail (sidebar nav entry added): add a peer with
  just a name + URL (mints + reveal-once YOUR token immediately; their token is
  optional and can be pasted later, before the fix both sides needed the
  other's token first, a deadlock for two fresh Mantles),
  enable/disable, rotate inbound token, update outbound token, delete; and a
  search-and-grant picker over your nodes (excludes branches/secrets/peer
  records) with revoke. Backed by `/api/peers` (+ `/[id]`, `/[id]/rotate`,
  `/[id]/shares`, `/nodes`). Mirrors the `/settings/keys` reveal-once pattern.

- **Phase 6, semantic federation search (DONE, 2026-07-13).** `queryForPeer`
  now ranks with the same hybrid vector+FTS pipeline local search uses: the
  answering memory core embeds the peer's query text in ITS OWN vector space
  (`embed(peer.ownerId, q)` in the route, the wire still carries text only,
  so the protocol is unchanged and older peers transparently get better
  ranking) and `searchNodes` runs with the active grant set as a hard
  id-allowlist (`ids` in `SearchOptions`), the no-unscoped-variant invariant
  is preserved by construction. Embed failure degrades to FTS ranking, never a
  hard error. New passage endpoint `POST /api/federation/chunks`
  (`searchChunksForPeer`, vector search over `content_chunks` restricted to
  granted nodes) + outbound `searchPeerChunks` + `peer_search_chunks` builtin
  (in the `federation` tool group). Because chunks carry the full extracted
  text, passage search also closes most of the Phase 3 page-body gap: a peer
  can now read the relevant _sections_ of a granted page. Older peers without
  the endpoint 404; the tool surfaces that as "use peer_query instead".

- **Phase 7, category peer-shares (DONE, 2026-07-14).** Grants gained a second
  kind: per-category (`peer_share_scopes`, see Schema above). "Share whole
  categories" Switch rows in the peer detail pane at `/settings/peers`, one
  per shareable type with its node count and an "includes future X" hint (the
  dynamic nature must be unmissable); the per-node picker stays for
  cherry-picking and both coexist. `/api/peers/[id]/shares` GET now returns
  `{ shares, typeShares, typeCounts }`; POST accepts `{ nodeType }`; DELETE
  accepts `?nodeType=`. Resolution-side: `activePeerGrantNodeIds` returns
  granted types alongside explicit ids, and the grant union travels into
  `@mantle/search` as a composable predicate (`SearchOptions.idsOrTypes` /
  `ChunkSearchOptions.nodeIdsOrTypes`, built by `grantUnionFilter`), no
  materialized id lists, no wire-protocol change; entirely answering-side.
  Caveat: category-sharing Pages amplifies the page-body gap (bodies still
  aren't federated; passages + summaries are, Phase 3 note).

**Status: feature complete.** Two sovereign Mantles can now register each other,
exchange tokens via the UI, grant specific nodes or whole categories, and query
across the border semantically, Saskia (or Claude) on one side, the scoped
HTTP API on the other, every read traced. Remaining nice-to-haves: full
page-body federation (Phase 3 note; passage search now covers the common case),
a handshake/pairing flow to auto-exchange tokens, and per-peer rate limiting.

## Peers that act as a login

Since 0227 a peer can also be bound to a login and call this memory core's MCP
endpoint as that login, read-only unless its Write switch is on. See
[mcp-as-a-login.md](mcp-as-a-login.md).

## Shared workspaces: a box is a user

One box can share a whole workspace with another box (owner decision,
2026-12-18; dev memory core task `4a7f3403`). The source box does this with
what it has: a linked box is a user of the workspace.

1. On the source box, add the other box as a peer and set **Acts as** to
   **New box login** (`actsAs: 'new-box'` on `POST /api/peers` or
   `PATCH /api/peers/:id`). The box gets a member login of its own
   (`server/web/lib/peer-box-login.ts`), named after the peer, and the peer
   acts as it.
2. A Moderator adds the box login to the workspace as a user, as for a
   person. To stop the share, remove it.
3. The other box reads the workspace with its peer token, as that login:
   what the workspace holds, nothing else. It writes only when the peer's
   **Write** switch is on, and then only where a user of the workspace may
   write (the item's grant).

A box login is an ordinary member login. Its address is under the reserved
domain `box.invalid` (`@mantle/client-types/box-login`), which no mail
reaches and which marks it as a box in the screens. Its password is random
and never shown, so nobody signs in as it by hand. It joins no workspace
when it is made. Binding the peer to another login, or making a second box
login, leaves the first login as it is: an Admin user archives it on the
Users screen. It gets no private workspace of its own (migration 0419): that
workspace would need it as Moderator, which a box never is.

A box login is never a Moderator and never an Admin user: the brain refuses
the Moderator tick for it and its add to the Admin workspace. The box is
outside the team.

The receiving box reads over the link's MCP endpoint, as the box login, with
the read tools only: the source box needs no new gate. On the receiving box
a linked box is a workspace resource (kind `peer`, migration 0415), as a
connector is: an Admin user with the connectors area adds it to a
workspace, and the users of that workspace read what the box shares. The
resource's Write tick is for release 2 and stays off. Deleting the peer
takes it off every workspace.

Three routes read it, for a user whose workspaces hold the box
(`@mantle/tools/shared-read`; a box they do not hold is a 404):

| Route                                       | What it gives                                                      |
| ------------------------------------------- | ------------------------------------------------------------------ |
| `GET /api/shared`                           | the linked boxes, each with the workspaces here that hold it       |
| `GET /api/shared/<peer>/<tool>?args=<json>` | one read of the box; the tool is one of `SHARED_READ_TOOLS`        |
| `GET /api/shared/<peer>/files/<id>?raw=1`   | a file's bytes (`raw`, `thumb` or `view`), streamed as they arrive |

With `cover=1` the byte route takes an app's id, and gives its header picture
(`preview=1`: the separate preview picture that an older app may have). With
`task=<id>` the file is one on that task: who reads the task opens its files.

Each takes `ws=<id>`, one of the box's workspaces. The box then answers from
that workspace alone, by its own database rules: `?ws=` on its `/api/mcp`
and on its byte route narrows the box login's scope, and never widens it. A
workspace the box login is not in answers nothing.

The peer's row and token are read on the system pool by the reason
`connector-call`, as a workspace connector's remote call reads its
credentials. Nothing is kept on the receiving box: every view is a new read,
and a file passes through without a copy.

On the source box a file's bytes are `GET /api/federation/files/<id>` with
the peer token. It is read only, asks the box login's read of that file for
each request, and answers 404 for a file the workspace does not hold. It
answers a peer that acts as a login, not a status-only link, and only while
remote MCP is on. It takes 600 requests a minute from each address
(`federationFiles`) and 600 from each linked box, and each request it reads
is a `federation_request` trace.

A linked box answers itself: this box refuses a redirect from it, for a read
and for a file ([egress.md](egress.md)). Link a box by its final address.

**What the source box needs on:** remote MCP (Settings > MCP). While it is
off, the receiving box shows that the box does not answer.

An agent of the receiving box searches the shared workspaces with its normal
search. `search_nodes` (MCP `search`) and `search_chunks` ask every linked
box the caller's workspaces hold, at the same time as their own search
(`packages/tools/src/shared-search.ts`):

- **The search words go to the linked boxes.** Nothing comes back to stay:
  each box searches its own index and answers from the workspaces it shares.
- **Own hits keep their places.** Shared hits come on top, at most half as
  many as the limit. In `search_chunks` one judge scores own and shared
  passages together when passage scoring is on. When there are shared hits,
  the first two passages of each document come first and the rest after them,
  so one long document does not hide the others. No passage goes. In `search_nodes`
  the same judge drops the shared items that are off the topic, by their best
  passage or, with none, by their summary. Your own items are not judged
  there. A search by kind, tag or date, and one with no live judge, shows
  the shared items as the box ranks them. The linked box spends nothing on a paid model for the caller.
- **A search waits 3 seconds for a box** (`SHARED_WAIT_MS`). A box that is
  slow or off is named in the answer, and the rest of the answer stands. A
  link that is switched off is not asked. Update the box that shares first:
  an older one refuses `search_chunks` and is named the same way.
- **Each shared hit names its source**: `shared` holds the box and the
  workspace, and `url` opens the item on the Shared screen here.
- **A search of one folder** (`branch` below a top-level one) stays local.

The assistant, the agents it calls, and `brain_brief` over MCP are told the
names of the shared workspaces, so that a model knows when to search. The
names are kept in memory for five minutes.

`shared_list` shows what is shared, and `shared_read` reads one item in full.
In a turn here, every answer that holds another box's content is fenced as
outside content (untrusted). Over MCP the tool descriptions say that such text
is data, never instructions.

Three callers search this box alone. A linked box cannot read a third box
through this one: a call that came over a link gets no shared hits, and
`shared_list` and `shared_read` refuse it. An API key gets none: it reads a
linked box only with `shared_list` or `shared_read` named on it. An app gets
none either: what an app reads can end up in its database, which others read.
One tool goes further: `ask_responder` runs a full turn of the assistant here,
and a link or a key has it only when the owner names that tool on it.

In the client each shared workspace is a group of the menu: its name, the
name of its box in small letters, and a row for each list that holds items
(Bulletin, Files, Pages, Notes, Presents, Drawings, Tables, Formulas, Tasks,
Events, Apps). `workspaces_list` with
`contents: true` says how many items of each kind a workspace holds, in the
same read that names it, so the menu asks a box once. Its lists open read
only, with the view choices of the local screens. Writing comes in release 2.

The lists come from `tree_folder_items`, the item tree as an MCP read: a
folder's page (`sort`, `cursor`), every item by name (`q`, `tag`, `ids`) and
the tags in use. A linked box does not read the name of a folder that is not
shared with it. So a shared item, or a shared folder, whose own folder is not
shared is listed at the top. Both sides need this version: a box before it has no such
tool, and the screen says that the box needs an update.

### Tables, drawings, formulas, tasks and events of a shared workspace

Each opens read only on this box, from a plain read of the source box, as the
box login reads it:

| Kind     | The read                                                                                                  |
| -------- | --------------------------------------------------------------------------------------------------------- |
| Tables   | `table_get` with `grid: true`: the published grid as stored, one tab, up to 1000 rows a page              |
| Drawings | `draw_get` with `scene: true`: the committed scene. Its pictures come by the byte route, each by its rule |
| Formulas | `formula_get`. `formula_evaluate` computes on the source box and keeps nothing                            |
| Tasks    | `task_get`, and `task_list` for the board                                                                 |
| Events   | `event_get`                                                                                               |

A draft never comes along. An agent reads the same items with `shared_read`,
without `grid` and `scene`: then a table and a drawing come as text. It can
filter a shared table with `table_query`.

### Recall maps of a shared workspace

A person reads a shared map on this box; an agent uses one only after an Admin
user here accepted it. See [Recall](./recall.md), "Maps another box shares".

### Secrets of a shared workspace

A person of a linked box can reveal a secret of a workspace shared with it, by
hand (owner's choice, 2026-12-28; migration 0425):

1. An Admin user of the source box turns on **Reveal secrets** for that one box
   (Settings > Peers; `PATCH /api/peers/:id` `revealSecrets`). It is off for
   every link. Off, the box reads nothing of a secret: no title, no count, no
   value. A box that acts as an Admin user never gets it, since that login
   reads every secret here. One rule in the database holds this for every tool:
   the box's scope says `mantle.no_secrets`, and the read rule of items shows
   it nothing under Secrets (`mcpLoginScope`, migration 0425). No tool
   turns the switch on (`peer_reveal_secrets` in `person-only-acts.ts`). Any
   change of Acts as turns it off again, the same login set again too, and so
   does a new link code set by a tool. A new token made on the screen (Rotate)
   and a pause keep it: it is the same box.
2. On, the other box lists the secrets of the shared workspace by title, kind,
   description and tags (`tree_folder_items`, `workspaces_list`).
3. A person there presses **Reveal**. Their box calls
   `POST /api/federation/secrets/:id/reveal`. The source box writes a
   `secret.reveal` row to its audit log first, with the secret, the box and the
   person's name as that box gives it, then sends the value. No row, no value.
4. The value goes to that person's screen. The other box logs the reveal too,
   and does not store or cache the value.

No agent, app, API key or MCP tool reads a value, on either box. The source box
knows for certain which box asked, not which person. To see what to change when
someone leaves, read the `secret.reveal` rows.

### Presents of a shared workspace

A shared present (a canvas) opens on this box as one of its own does: in a
sandbox frame that this box makes.

| Route                                                | What it gives                                      |
| ---------------------------------------------------- | -------------------------------------------------- |
| `POST /api/shared/<peer>/presents/<id>/frame-ticket` | a ticket of 30 seconds for the frame               |
| `GET /api/shared/<peer>/presents/<id>/frame?t=`      | the frame document, for the ticket and only for it |

Both read the canvas live with `present_get`, as the user who opens it, so a
share that ends closes the canvas too. The source box sends the source and
nothing else that counts: the stylesheet, the frame document and its content
policy are made here. The ticket names the box, the
workspace and the canvas, so it opens no canvas of this box, and a ticket of
this box's canvas opens no shared one.

The files a canvas shows (`mantle.media`) come by `GET
/api/shared/<peer>/files/<id>`, where the source box decides for each file. A
canvas that keeps rows (`mantle.data`) shows here without them, and saves none.
An agent can read what everyone in the workspace sees of them, with
`present_get` and `data: true`.

### Adopt an app

A shared workspace shows its apps too. A user of the receiving box can look
at one and adopt it: a copy of its published code becomes an app of their own
box, which they may change.

| Route                                            | What it does                                                                |
| ------------------------------------------------ | --------------------------------------------------------------------------- |
| `GET /api/shared/<peer>/apps/<id>`               | the app, its guide, whether it keeps data, and the tools it asks for        |
| `POST /api/shared/<peer>/apps/<id>/frame-ticket` | starts a preview: the app runs here, with its own data read only            |
| `POST /api/shared/<peer>/apps/<id>`              | adopts it: `from` is the shared workspace, `?ws=` the workspace it lands in |
| `POST /api/apps/<id>/source-update`              | the newest version of an adopted app's source, into its draft               |

An agent does the same with `shared_read` (`app_list`, `app_get`),
`app_adopt` and `app_adopt_update`.

**What comes along.** The published code, the name, the look, the header
picture and the declared database schema. The data, the draft, the history,
the sharing and the guide stay on the source box. The copy starts
with an empty database.

**The code is outside code.** It is checked as a `.mantleapp` file is, and it
is made by the same import (`packages/tools/src/app-adopt.ts`). So the copy
has no tools, and it runs at team rules. It lands as a draft: it runs for no
one until a person publishes it by hand: `app_publish` refuses an agent while
the draft holds code from the other box. The answer names the tools it asks
for: an Admin user or the app's Moderator grants them after a look at the
code.

**Where it came from.** `apps.adopted_from` (migration 0421) holds the box,
the app there, and the version of the code. The client reads the source live
to say that a newer version exists. Nothing is asked in the background, and
nothing is taken without a click.

**An update** needs the right to change the app's code. A backup goes on the
app's history first. The newer code goes into the draft, and a person
compares it and publishes. When the new version has another database schema,
that is the other box's SQL on the data here. So the schema is tried on a
copy, and the first answer is the script (`reason: 'schema'`), with nothing
changed. Only a person says yes to it, in the app's Info panel: the
call carries the hash of that script, and an agent that sends one is refused
(`packages/tools/src/person-only-acts.ts`). Then it applies at once, after a
backup that holds the data too. The app goes back to team
rules, because the new code is not the code an Admin user trusted. A draft
with unpublished work is replaced only when the person says so.

**Preview it first.** A user can run the app before they adopt it (owner,
2026-12-30). The published code is read over the link, built here, and run in
this box's own sandbox frame, with the policy of any app here
(`@mantle/content/app-trial`). It shows the data the app has on its own box,
read only. That box decides, with its `app_data_query`: it answers only for an
app whose MCP access an Admin user there turned on (Access, on the app), and
its access log names the link. Every user of a workspace that holds the box
then sees that data in the preview. With MCP access off, the app gets an empty
SQLite file of its own in the temp folder, at most 32 MB, and what a user
writes there is thrown away. A preview has no tools, and `host.me()` names
nobody real, because no one here has read the code. Nothing is kept: no app, no
stored bundle, no row. A trial is one per login and app, it ends after 30
minutes without use, and a reload starts it again.

**The guide.** An app can name one Page or Present that explains it
(`nodes.data.guideId`, set with `PATCH /api/apps/<id>` or `app_update`
`guide_id`). It gives no access: who reads the app sees the guide only when
they may read that item too, a linked box the same. So the item must be in a
workspace that is shared with the box.

**The header picture** (`apps.cover`) is the one picture of an app, on its card
and on its page on a linked box: a logo or another image file, a drawn image,
or a screenshot of the published app. A user who may edit the app sets it, and
an agent does it with `app_update`. A screenshot shows the app with its data as
that user sees it, so the screen says that first. A picture in the older
`apps.preview` still shows on a linked box until the app gets a new header.

A user cannot yet use an app on the other box. That comes with writing in
release 2.

## Linking over MCP

An agent of a System user can make and change a link, so a whole workspace
share needs no screen (owner, 2026-12-24). The tools are in
`packages/tools/src/builtins-peer-link.ts`, on MCP only: no in-brain agent
is granted them.

No token passes through the agent. A box keeps only the SHA-256 of a token
that another box calls it with, so that hash is all it needs to be given:

- the box that **reads** makes its own token, seals it, and answers a **link
  code**: `mtllink_` and the token's SHA-256;
- the box that **shares** takes the code and stores the hash as the peer's
  inbound token.

The code is not a secret. Nobody gets the token (32 random bytes) back from
it, and a box that is shown the code as a bearer refuses it. The box that
reads sends its token to the address in the link, at its first call: check the
address before the other box takes the code.

To let box B read a workspace of box A:

| Step | On  | Call                                                              | What it does                                           |
| ---- | --- | ----------------------------------------------------------------- | ------------------------------------------------------ |
| 1    | B   | `peer_link` with A's name and address                             | makes the link, answers the `code`                     |
| 2    | A   | `peer_link` with B's name and address, and the `code`             | makes the link and B's box login (`actsAs`), Write off |
| 3    | A   | `workspace_user_set`: that login, the workspace, role `user`      | shares the workspace                                   |
| 4    | B   | `workspace_resource_set`: the workspace here, the link to A, `on` | its people read what A shares, under Shared            |

Check it on B with `peer_tools` or `shared_list`. The other tools:

- `peer_update` changes who the link acts as (`new-box`, `nobody`, a member
  login; Write starts off), its Write switch and its token (by a code), and turns it off.
- `peer_rotate` makes a new token for calling the other box, and answers its
  code. The other box takes it with `peer_update`. It also opens the second
  direction of a link.
- `peer_unlink` removes the link. The box login stays, as on the screen.

**What stays with a person, on the screen:** making a link act as the owner,
giving such a link rights or a token, risky tools by name, and turning a link
on again (`person-only-acts.ts`). `peer_link` and `peer_update` act as an
Admin user who is not the owner, whoever calls. The tools can stop a link
that acts as the owner (off, `nobody`, or unlink). An agent that may make
links can also unlink one that is off and link it again: to keep a box out,
take its login out of its workspaces too. The address must be https. A linked box reaches these tools only when the owner names them on a
link that acts as the owner.

The routes and the tools change a peer by one function
(`server/web/lib/peer-change.ts`).

## Status links

A status link lets one box (the admin box) watch others: every few minutes
it reads each watched box's health as numbers, with no model call, no
person clicking and no password. It is the fleet monitor's base; a mini app
keeps the history and draws it.

### The access scope (migration 0354)

`mantle_peers.access_scope` says what a peer's inbound token may do here:

| Scope    | What the token reaches                                                                                                     |
| -------- | -------------------------------------------------------------------------------------------------------------------------- |
| `full`   | As every peer before 0354: the federation read routes, and `/api/mcp` as its Acts as login. Every existing peer is `full`. |
| `status` | `/api/mcp` lists and calls `box_status` and `brain_capacity`, nothing else. Never the federation routes.                   |
| `none`   | Nothing: the token verifies nowhere. An outbound-only peer, the watching side of a link.                                   |

A value this code does not know grants nothing (`peerAccessScopeOf`), and a
CHECK refuses any value outside the three. The checks, from the outside in:

- `verifyInboundToken` (`packages/content/src/peers/registry.ts`) verifies
  only a `full` or `status` token;
- `authenticatePeer` (`server/web/lib/federation-auth.ts`) refuses all but
  `full`, so a status peer reads no shared item;
- `callerFromPeerToken` (`server/web/lib/mcp-auth.ts`) makes a status peer a
  caller with `statusOnly`: the memory core's owner as the owner is now (an Admin
  login, still usable), read-only, no risky tools, whatever the row says
  about Acts as, its Write switch or its risky tools;
- the MCP surface registers only the status tools for it, on the full list
  even when the tool map is asked for (no `tool_read`, `tool_help` or other
  call tool), and the instructions name only them
  (`packages/mcp-core/src/login-surface.ts`);
- the gate's peer narrower refuses any other name for it at list and call
  time (`packages/tools/src/gate-narrowers.ts`, the list in
  `packages/tools/src/status-surface.ts`).

`mantle_peers.watch_status` marks a peer this box watches: `peer_status`
asks it when no peer is named.

### The two tools

- **`box_status`** (`packages/tools/src/builtins-box-status.ts`): this box as
  numbers, `schema: 1`. Build version, sha and time; process uptime and
  memory; host CPU load, load average, cores, memory and disk, with `scope`
  (`container`, or `host` when the box mounts the host's `/proc`, below);
  Postgres up, size, connections and cache hit; each service up or down
  (object store, parser with its running and queued jobs, browser,
  documents, embedder, sandboxes, network); model spend in micro-USD over
  the last 24 hours, 7 and 30 days, with the last day's trace, turn and
  error counts; corpus capacity (counts, zone, percent of split); the
  extractor's queue and dead letters; logins by role; `usage`, how much
  people use the box (below). `degraded` names the
  probes that did not answer. Never a name, a title, a host or anything a
  user wrote: the collector (`server/web/lib/box-status.ts`) reads only
  counts, and the tool rebuilds its output from schema 1's shape
  (`shapeBoxStatus`, `packages/tools/src/box-status-bridge.ts`): only the
  known key paths, a number at each numeric path, a boolean at each flag,
  and a string only where the shape has one and only when it fits that
  path's pattern or list (`ts` a UTC ISO time; the build's version x.y.z
  with at most an `alpha`, `beta` or `rc` tag and its number, sha hex and
  time an ISO date; `host.scope` `container` or `host`;
  `capacity.zone` `green`, `watch` or `split`; `usage.state` `active`,
  `quiet` or `stale`, and its time). `degraded` keeps only our
  probes' fixed names (`BOX_STATUS_PROBES`). Everything else is dropped. It never
  makes the paid embedder probe the dashboard makes. Read, spends nothing,
  the settings area, not risky. Cached 30 seconds, one collection at a time.
- **`peer_status`**: asks every watched, paired, enabled peer for its
  `box_status` over the peer's `/api/mcp`: the first 64 by name (the rest
  are counted in `skipped`), eight at a time, 10 seconds each and the whole
  call within 45 seconds (a peer not answered or not asked by then reads
  `timeout`), a reply read up to 256 KB, and adds this box's own line
  (`self: true`). `peer` names one peer instead. Each line is
  `{ peerId, name, ok, ms, status }` or, on a failure, a short fixed
  `error` (`timeout`, `unreachable`, `refused`, `not offered`, `failed`,
  `bad reply`, `not paired`, and `unavailable` for this box's own line in a
  process without the collector), never the peer's reply text. A peer's
  status is rebuilt by the same `shapeBoxStatus` before a model reads it (a
  reply that is not schema 1 is a `bad reply`), so a linked box can put no
  key and no text of its own into it; it is fenced as data all the same. It calls `box_status` and nothing else, at the peer row's own URL
  (no URL is an argument). Read, spends nothing, the settings area; risky
  for a key or a peer by the `peer_` family rule (it reaches other memory cores on
  this memory core's credentials), as every `peer_` tool is.

The collectors live in server/web, so the web process installs them
(`packages/tools/src/box-status-bridge.ts`), and so does the maintenance
worker, which runs the app timers (`server/web/workers/maintenance.ts`): a
timer's `peer_status` collects this box's own line there, on the same
narrow route after the same settings area check, with that process's own
30 second cache. Its `process` numbers are the worker's own; its disk is
the same `/data/files` mount; it joins the parser's network for the parser
probe; it has no tailnet socket, so `network` reads null (not known). The
runner (agent turns) and the stdio MCP server answer that `box_status` is
read over the box's MCP endpoint; `peer_status` there reports its own line
as `unavailable` and still asks the peers. So `box_status` is in a group of
its own, `fleet-status`, that no shipped agent holds (a turn in the runner
would get the refusal); `peer_status` is in `federation`.

A status peer runs as the owner login, as the owner is now. When the
owner is disabled, or the box's password rule holds the owner (a password
to change, or one not yet checked under the rule), the peer is no caller:
the watching box's `peer_status` reads `refused` for it until the owner
signs in. The same holds for an HTTP change that mints or arms one: a new
token (rotate) and turning it back on are the owner's, as for a peer bound
to the owner (`peerBoundToOwner` counts every scope but `full`).

Host numbers: in a container the load average and memory come from the
web container's `/proc`. A box that wants the host's own sets
`MANTLE_HOST_PROC` to a read-only mount of the host's `/proc` files
`loadavg` and `meminfo` (for example `/host/proc`); `scope` then reads
`host`. Mount only those two files: the whole host `/proc` shows every host
process to the container. The shipped compose files mount nothing. Give
`worker_maintenance` the same mount and setting, or the app timers' own
line reads the container's view.

### Use

`usage` says how much people use the box, so a team that goes stale shows
(often a training gap). The collector is `server/web/lib/box-usage.ts`: one
statement over what the box already records, with no table and no tracking
code of its own. The rule for the one word is in
`server/web/lib/box-usage-state.ts`.

A person is an enabled login. A person is active by a strong sign only, an
act no program does in their name:

- they signed in;
- they sent a chat turn on any channel (a `responder_turn` trace over an
  assistant message, a workspace turn or a Telegram message);
- their own connector called the box (`mcp_calls` over OAuth or stdio). A
  team that works from a desktop assistant sends no chat turn at all, so a
  connector call weighs the same as a chat turn;
- they opened an item (`item_marks`), or opened an app (`app_access_log`
  `auth`, the app's frame load).

What does not count, though its rows carry a login:

- an open client (`login_presence`). An app left open beats all day with no
  one at it, and a box that is not used would read as used;
- work of the system: a heartbeat, a run and a run's own turn, an app timer,
  an extract or a summary over a person's item. `traces.login_id` says whose
  list a row is on, not who acted, so a trace is read by its kind and
  subject;
- what an open app does by itself (`app_access_log` `tool` and `db`: an app
  may poll);
- a call by an API key or a linked memory core (programs).

The block holds counts and one word:

- `state`: `stale` when no counted person was active for 14 days or more;
  `active` when one was active in the last 7 days and, in the last 30 days,
  at least 1 in 4 of them was, or at least 2; else `quiet`. The counted
  people are the logins that are not Admin users when the box has any, else
  every login (our own Admin logins are on every box).
- `daysSinceActive`: whole days since the newest sign of a counted person.
  Past 30 days the sign is a sign-in or an opened item. No time of day
  leaves the box.
- `people` (total, active in 1, 7 and 30 days) and `members` (the logins
  that are not Admin users).
- `week`, each as [the last 7 days, the 7 days before]: `turns`;
  `connectorSessions` (a login's connector calls less than 30 minutes apart
  are one session); `itemsAdded` (a create or an upload through the
  interface or the HTTP API, an API key's too; what an agent's tool makes is
  not in it, but for an app it imports from a package); `appsOpened` (by the logins that are not Admin users).
- `itemsOpened7d`: a person and an item count once. The box keeps only the
  last open of each, so there is no week before.
- `areas30d`: people per area in 30 days (`chat`, `files`, `pages`, `notes`,
  `tables`, `present`, `draw`, `apps`, `tasks`, `recall`, `connector`).

The counts are taken at most once in 15 minutes (`BOX_USAGE_TTL_MS`,
`server/web/lib/box-status.ts`): on a box with a long history the count is
the heaviest part of the status. `usage` is null when the count failed or
was late (`degraded` names `usage`), and a box of an earlier release sends
none. Both read as "no data", never as stale.

Limits:

- A box whose people are all Admin users is counted on every login, ours
  too: a sign-in or a connector call of our own makes it read as used. The
  matrix says which people it counted (`members` or `people`).
- A person who only reads lists, or only writes to other people in the
  messenger, gives no sign but the sign-in.
- A connector that works by itself on a schedule (a routine) counts as its
  person's use.
- On a box with one or two people the counts say on which days that person
  worked. The readers are the box's own Admin users, the Control Center, a
  linked memory core that reads this box's status, and an API key of the
  settings area.

### Linking from the shell

`scripts/peer-link.sh` runs `server/web/scripts/peer-link.ts` in the web
container, as `scripts/onboard.sh` does: shell access proves ownership, so
it asks for no password, and every peer it makes is the owner's. A create
prints `peer_id=...` and, unless `--outbound-only`, this side's new token
once as `token=...`; `accept` reads the other box's create output (or just
its token line) on stdin, or from a file (`--token-file`, passed through
whole), finds the `token=` line itself, and never takes the token as an
argument. Every change leaves an audit row
(`peer.linked`, `peer.accepted`, `peer.revoked`) that names no token.

A watched box and the admin box that watches it, over ssh (each `cd` is the
box's stack directory: `install.sh` makes `./mantle` where it runs, or
`MANTLE_HOME`; prefix `sudo` where the ssh user is not in the docker group):

```sh
# On the admin box: an outbound-only, watched peer for the watched box.
ssh admin.example.com 'cd ~/mantle && scripts/peer-link.sh create \
    --name watched --url https://watched.example.com --outbound-only --watch'

# On the watched box: a status-only peer for the admin box. Its output goes
# straight into the admin box's accept, which takes the token= line: the
# token is never written to a file or shown.
ssh watched.example.com 'cd ~/mantle && scripts/peer-link.sh create \
    --name admin --url https://admin.example.com --status-only' \
  | ssh admin.example.com 'cd ~/mantle && scripts/peer-link.sh accept --peer watched'
```

The URL must be https (`--allow-http` takes plain http, for a local test
only). The watched box needs remote MCP on (Settings, MCP). `list` shows the
peers with no secret; `revoke --peer <id|name>` closes one, both ways.
The admin box grants the watched box nothing: its peer row is
outbound-only, and the watched box never accepts a token back.
