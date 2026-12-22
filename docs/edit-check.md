# The edit check: the database checks writes

Workspaces arch plan v2, phase A3a (sections 5.1 to 5.3, 12, 19 and 20.3).
Migrations 0280 and 0281. The actors a write runs as are in
[actors.md](./actors.md); the model is [workspaces.md](./workspaces.md).

Every refusal A3a adds goes through one switch, `mantle.edit_check`, with
three steps: `off`, `warn`, `on`. A new database starts `off`, and migrate
raises every box to `on` (the floor, 0301: below on only with an operator's
recorded reason). `off` is the behaviour before A3a exactly: the edit
check's triggers are disabled, so a write calls none of them.

## The switch

- `select mantle_set_edit_check('warn')` (or `off`, `on`; a second
  argument sets the tries, 50 by default) is the one way to change it, as
  the superuser that runs migrations (docs/update-prod.md). It sets the
  database setting and enables or disables every edit check trigger in one
  transaction. Both setters are `mantle_set_check(setting, mode, tries)`,
  through one trigger switch, `mantle_switch_triggers` (all locks first,
  `NOWAIT`, the tries 200 ms apart, then 55P03 with nothing changed).
- `mantle_edit_check_mode()` is the box setting, raised by a session's own
  value, never lowered (`mantle_check_mode`, the rule of
  `mantle.heads_check`). The mode is read only on a refusing path, so an
  allowed write pays nothing for it.
- `warn` runs the write and raises a NOTICE
  `mantle actor miss: edit: <what> (refused when the edit check is on)`. The
  app logs it as an actor miss: `actor_check_misses`, check name
  `edit: ...`. `on` refuses: SQLSTATE 42501 with a detail the mapper reads
  (plan 5.2): `no_read`, `no_edit`, `read_only` (an Informational app's
  data) or `ro_actor`. `editRefusalDetail` (`packages/std/src/access-error.ts`,
  re-exported by `@mantle/db`) reads it, the one mapper (`mapAccessError`,
  same file, arch A3c) turns it into each surface's answer, and the HTTP
  layer (`server/web/server/scope-refusal.ts`) puts it on the wire as
  `code`: `no_read` is a 404 (`not_found`);
  `read_only` and `ro_actor` a 403 with reason `read-only`; `no_edit` and
  the checks before A3a the 403 with reason `item-workspace`, as before.
- The edit check bites only where the actor check is `warn` or `on`: its
  per-table checks fire for the write role (`mantle_write_user`), which
  takes a write only then, and the read-only refusal reads
  `mantle.write_mode`, which the app sets only then. Turn the actor check
  on first.
- A pooled connection keeps the setting the database had when it opened:
  restart the app processes after a change.
- A bare `alter database ... set mantle.edit_check` (or a restore) leaves the
  triggers apart from the mode: the integrity row `edit_check_drift` and one
  warning at a pool's start (`EDIT_CHECK_DRIFT_SQL`) show it; the app never
  fixes it.
- **The floor (migration 0301).** With no TypeScript item pre-check of a
  tool's write (docs/actors.md, "Tools"), a box runs both checks `on`.
  Lowering one needs a reason as a fourth argument
  (`mantle_set_check(setting, mode, tries, reason)`, and the two setters
  likewise): without it the setter refuses (42501) and changes nothing;
  with it the lowering is a WARNING in the server log and a record,
  `mantle_check_lowered()` (the database setting `mantle.check_lowered`:
  when, which check, from, to, the session user, the reason), cleared once
  both checks are on again. Every app process logs a `[db] SECURITY:` line
  while a check is below on (`packages/db/src/check-floor.ts`, at a pool's
  start and on its minute timer, said again only when it changes), the
  integrity row `check_floor` shows it, and migrate raises a box below on
  with no record (a new database, a restore, a bare ALTER DATABASE) to on.
  Raising never needs a reason. A session can still only raise its own
  mode (`mantle_check_mode`), as before.

## The rule, written once

- `mantle_may_edit_in(ws, mod_ws, home, write_ws, read_ws, kind)` and
  `mantle_may_manage_in(ws, mod_ws, home, read_ws)` are the array forms,
  pure, for a preview that asks about any set of workspaces (plan 5.1).
  `mantle_may_edit` and `mantle_may_manage` call them with the scope.
- Shared items (0383): a Moderator of a workspace that holds an item (its
  `read_ws`) edits it, Write on or off, an app excepted (the rule takes the
  item's kind). Adding to a folder (a create in it,
  a move into it) is `mantle_may_add(home, write_ws, read_ws)`: the edit
  rule counting only the folder's home's Write, so a user of a shared
  Write grant edits the folder and does not add to it. A move is manage of
  the item's home, or `mantle_mod_holds(item read_ws, folder read_ws)`: a
  workspace the caller moderates holds both (the move check and
  `mantle_subtree_rewrite`; TypeScript asks it first, `itemMoveVerdicts`).
- `mantle_check_row(home, write_ws, read_ws, need, kind, informational)` and
  `mantle_check_item(node, need)` answer for every table. The needs: `read`,
  `edit` (a Moderator of the home, a grant with Write on, or a Moderator of
  a workspace that holds it), `manage` (a
  Moderator of the home; an Admin scope for an item with no home), `admin`
  (the scope holds the Admin workspace: an Admin user), `appdata` (edit, and
  while the app is Informational an Admin user too: D6), `link` (edit; an
  app or a Present canvas: manage, mantle_link_needs_manage since 0352, the
  twin of the registry's `publicLink: 'moderator'`) and `link_close` (`link`, or an Admin user with the users
  area).
- A grant change (`mantle_grant_change`) asks `mantle_grant_rule` (0404,
  pure): remove or exclude needs manage of the item
  or a Moderator of that workspace; Write on the home row manage; Write off
  either; add, Write on, restore and change here both. The grants panel's
  `grantRuleAllows` is its one TypeScript copy, and
  `packages/content/src/one-rule.db.test.ts` holds the two equal (and
  `linkNeedsModerator` equal to `mantle_link_needs_manage`).
- The write check of the write role (0278, 0279) asks through
  `mantle_check_row` too. Same answers.
- The row rule of an item-shaped table (a row read when its item, its
  Recall map or its app is, or only in an Admin scope) is made by migrate
  from its access matrix line (`read`, `syncReadRules`), with the text its
  migration wrote; a table with a rule of its own shape keeps its
  migration's. The statement guards come from the line too (`guard`).
- Two row checks on purpose (T14, owner's word 2026-11-30): the write
  check (`writeCheck`, `mantle_write_check`) and the edit checks
  (`editCheck`, `mantle_edit_check_*`) both come from the table's one
  matrix line and ask the one rule; they stay apart because each follows
  its own switch (the write check `mantle.actor_check`, the edit checks
  `mantle.edit_check`), and a column check needs its own `WHEN`. Folding
  them into one trigger would change the trigger set every switch, drift
  check and restore relies on, to save one trigger call.

## The checks per table and operation (plan 5.2)

Declared once, on the table's row of `ACCESS_MATRIX`
(`packages/db/src/access-matrix.ts`, `editCheck`). Migrate makes the
triggers (`editCheckTriggers`, in `syncWriteRoleRules`): each named
`mantle_edit_check_<suffix>`, each calling the one function
`mantle_edit_check_trg(need, item, via, mode)`, each firing for the write
role only and only for the operations and columns that need more than the
write check already asks. A trigger's note (its hash) makes a migrate that
changes nothing change no trigger; a new one follows the box mode.

| Table                                        | INSERT                                                                           | UPDATE                                                                                                                     | DELETE                   |
| -------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| nodes                                        | the create rules (0266, 0278), unchanged                                         | edit (0278); every column but the edit columns is the memory core's; an embedding only cleared; a derived key only cleared | manage (0266), unchanged |
| pages, draws, tables                         | edit (0278)                                                                      | edit (0278)                                                                                                                | manage                   |
| apps                                         | manage (D4); a switch above its safe value: admin                                | the code: manage (D4); the switches and the author: admin (D5); the tool level lowered to team: nothing more               | manage                   |
| app_databases                                | appdata (D6)                                                                     | appdata (D6)                                                                                                               | manage                   |
| recall_maps                                  | edit                                                                             | edit                                                                                                                       | manage                   |
| recall_nodes, recall_revisions               | edit of the map                                                                  | edit of the map                                                                                                            | edit of the map          |
| shares                                       | link                                                                             | link; closing it (revoked_at): link_close                                                                                  | link_close               |
| node_snapshots                               | edit of the item                                                                 | edit of the item                                                                                                           | edit of the item         |
| content_chunks, content_chunk_windows, facts | the write check (0278), unchanged                                                |                                                                                                                            |                          |
| item_grants                                  | the write check and the grant definers (0279)                                    |                                                                                                                            |                          |
| node_embeds, peer_shares, node_comments      | the write role holds no right on them: system work only, refused by construction |                                                                                                                            |                          |

- **nodes, what only the memory core sets.** A new node (INSERT) that carries a
  derived key or an embedding: in `on` they are dropped
  (`mantle_edit_check_ins_keys`; the extractor writes them again from the
  item, so a member's copy keeps working), in `warn` reported; a forged
  summary or vector never reaches retrieval.
- **nodes, deny by default.** The edit columns (`NODE_EDIT_COLUMNS`) are
  the ones a login's edit changes; the derived ones among them (`home_ws`,
  `read_ws`, `write_ws`, `login_id`) keep their guards. Every other column
  (read from the catalog at migrate, so a column a later migration adds is
  in it) is the memory core's: a change is refused. An embedding may be cleared
  (every content edit clears it), never set.
- **apps.** The code (`APP_CODE_COLUMNS`) needs a Moderator of the app's
  home (owner decision D4). The switches and the author
  (`APP_SWITCH_COLUMNS`: trust its tools, MCP access, data read only, who
  made it) need an Admin user (D5). Lowering the tool level to team, as the
  author ceiling does, is always allowed. A new app's row is code: manage.
- **App data** (D6): edit of the app; while Informational is on, an Admin
  user only. A member's app-data writes run as named system
  work (`asSystem(..., 'app-data')`) after the app's own
  check. The app database's own broker (A3b) runs its checked statement
  before the file: [store-brokers.md](./store-brokers.md).
- **Links** follow the guide's table: open, change or close a link needs
  edit (an app: a Moderator of its home); an Admin user with the users area
  closes any.
- A row whose item is gone passes: its foreign key or its row rule decides.
  A cascade's inner rows are not checked (`pg_trigger_depth`; a foreign
  key's cascade runs as the table's owner): every cascade starts at a
  checked statement.
- **A deleted app's history rows** are the memory core's: the trash flows run as
  `system(app-trash)` and the route asks manage of the stored home
  (`code.meta.homeWs`), or the owner for an app another login deleted
  (`server/web/lib/auth/session.ts`). On the write role their row rule
  follows the node, so a deleted item's rows match nothing there. A6 moves
  the trash reads into the scope.

## The read-only refusal

`mantle_edit_check_ro`, a statement trigger on every item table but
`node_acl_head` (a heads lock is not a change), `WHEN mantle.write_mode =
'ro'`, on every session: a read key, an assistant with no user, a public
link and a peer write nothing (plan 4.1). Migrate makes it, and the actor
check's `mantle_actor_check`, from the table's access matrix line
(`guard`, `syncStatementGuards`): a new item table needs that line only. It covers the system pool too: `systemUnder` keeps such a caller's
system work read only. A named read-path write (`READ_PATH_WRITES`,
`packages/db/src/actor.ts`) runs as `system(<name>)`, read-write, for any
caller. A3a named two more: a public link's view counter
(`backfill:link-views`) and the Recall prompt embeddings a reader's
`recall_match` heals (`backfill:recall-prompt-embeddings`). `profiles`
carries it since plan v3 S3 made it an
item table: a read-only session changes no profile row, its own included.

## A contact share writes its app's data only (removed, 0378)

Migration 0294 added `mantle_edit_check_contact`, a statement trigger that
kept a contact share with Can write (`contact:rw`) to its app's data.
Contact shares are gone (migration 0378): the trigger, its function
`mantle_edit_contact_stmt()` and the `contact` actor went with them, and
`mantle_set_actor` refuses `contact:rw` and `contact:ro`. The one loop,
`mantle_edit_check_item_triggers()`, now makes the read-only refusal only,
on every item table, by `CREATE OR REPLACE TRIGGER` (a SHARE ROW EXCLUSIVE
lock, so reads go on while it runs on a live box), then applies the box
mode. A migration that adds an item table calls it, or, holding a lock on
its table already, makes the refusal on that table alone (0302, profiles).
Migrate's sync of the matrix-made triggers leaves the migration-made one
alone (`EDIT_CHECK_MIGRATION_TRIGGERS`, `packages/db/src/access-matrix.ts`).

## The heads locks filter by the scope

`mantle_lock_heads` and `mantle_lock_heads_more` (and so
`mantle_lock_heads_nested` and `mantle_lock_subtree_heads`, which call
them) drop, for a write-role caller (`mantle_caller_is_write_role`: the
session, or the `role` setting of the per-database login and the checked
rerun), the ids whose `read_ws && mantle_scope_ws()` is false. Through the
gate: `warn` reports and locks them all, `on` drops them.

Two definers lock what their own check allowed with the unfiltered core,
`mantle_lock_heads_more_core`, because they rewrite rows the caller cannot
read: a folder rename (`mantle_subtree_rewrite`, 0282 and 0305) and a
folder's grant change (`mantle_apply_folder_change`, since 0357: it
re-derives every item below the folder, so it takes every head below it).

## The derived keys and the presentation keys

- `mantle_node_derived_keys()` lists the keys of `nodes.data` only the memory core
  sets: the extractor's, the refold's, and markers of system work. The same
  list, with each key's writers, is `DERIVED_KEY_WRITERS`
  (`packages/db/src/edit-check.ts`); `packages/db/src/edit-check.test.ts`
  holds each writer to its key and reads the extractor's writes against the
  list. A non-system write may clear a derived key (an edit invalidates
  what the memory core derived from the old content), never set or change one; a
  new node's are dropped (above).
- `mantle_node_presentation_keys()` is `rank` (a task's board order, a
  folder's place among its siblings) and `tree_rank` (an item's place in
  its folder's custom order, 0337): a change of these alone needs edit of
  the item or of its folder (the write check's exemption, plan 20.3).
- `mantle_node_extractor_keys()` names the 13 keys the extractor writes
  about a file's bytes: the read-only snapshot copy trigger (0267) now reads
  it (the same 13, so the same answers), and the derived keys start with
  it.

## Folders

A folder's rename or move rewrites the path of everything below it. On the
write role a plain UPDATE reaches only the rows the scope reads and would
leave the rest orphaned under the old path (for a Files folder: a file's
row no longer where its bytes are). So every folder rename and move, node
folders (`packages/content/src/tree/node-ops.ts`) and Files folders
(`packages/files/src/ops/folders.ts`, `packages/files/src/move-copy.ts`),
goes through one definer, `mantle_subtree_rewrite(owner, old_path,
new_path)` (0282). For a write-role caller it asks manage of the folder's
home first (the move check asks the same in every mode), then:

- a RENAME (the same depth and the same path above it) moves every row
  below the folder, the ones the caller cannot read too, and takes their
  heads;
- a MOVE (a new parent) of a folder that holds rows the caller cannot read
  is refused (the owner's rule, 2026-10-13): 409, "This folder holds items
  you cannot move.", nothing moved. A Files folder is asked before its
  directory moves; a directory that cannot be moved back is logged.

Every folder delete (node folders, Files folders by the tree and by the
plain Files route and `folder_delete`) that would leave such rows behind is
refused the same way. The one rule is `mantle_subtree_refuse_hidden`
(42501, detail `hidden_rows`), always called inside a write transaction:
it follows the login write gateway, so it refuses only a caller on the
write role. Where it applies: a box whose actor check is `warn` or `on`,
for a login's (member, Admin user) scoped write; never the system pool
(workers, scripts), so a box whose
actor check is off answers exactly as before. It is not staged by
`mantle.edit_check`: it fixes orphans the write role made. A Files delete
names no file it refuses for (a count only).

The tools say the same words (`databaseErrorPublic`, the tool text of the
one mapper `mapAccessError` in `@mantle/std`, on every tool exit: a thrown
error and a tool's own error reply alike).

In `warn`, a rename over rows the caller cannot read logs one actor miss
whose check name starts `edit: heads lock:` (the heads `on` would drop at
the first lock; the rewrite then takes them itself). It is the rename's,
not drift: count it apart (`check_name like 'edit: heads lock:%'`).

A folder MOVE also holds every app inside it to the placement rule (a
workspace the destination adds needs a Moderator of it), as the move check
holds an app moved itself; a workspace the app, or a folder between it and
the moved folder, has "Removed here" is not added and does not count; a
rename asks nothing. That one is new and staged: `off` does not even
compute it, `warn` reports, `on` refuses.

## The write-role gaps

A3a moved `node_snapshots`, the Recall tables and `shares` to the write role
with the checks above. A secret's sealed value goes through
`mantle_secret_put(node, sealed, key_version)` and a renamed Recall map's
cross-map options through `mantle_recall_retarget(map, old_slug,
new_slug)`: definers that check only while a scope is set, through the edit
check's gate, so the role still holds no right on `secrets` and never
writes another map's cards itself. The two tables A3a left as gaps are
write-role tables since plan v3 S3 (docs/actors.md, "The three routes to Postgres"):
`profiles` writes the login's own row, or the memory core's with the Settings
area (owner decision 2026-10-17), and `app_table_exports` is read and
written by a manager of the app. The rerun mechanism is gone.

On a box whose actor check is `warn` or `on`, the moved tables' row rules
apply at once, with the roll, whatever the edit check: they ride the actor
check's switch. A write to a history row, a Recall map or a link that the
scope does not read matches no row. So the Admin MCP and the Admin
assistant (an Admin turn, on the write role) answer "not found" for a
Recall owner action (prompt confirm, map publish, revision restore, card
reorder) on a map not granted to Admin, and so does an Admin user's own
HTTP request: it runs in the login's scope too (session.ts,
enterLoginWrite).

## The tests

- `packages/db/src/matrix/write-grid.db.test.ts`, the exit: every
  workspace kind, placement and write, as each login and each actor kind,
  at SQL level with both checks on, against the oracle
  (`packages/db/src/matrix/oracle.ts`, `expectedWrite`, written from the
  guide). It needs no switch in production code.
- `packages/db/src/edit-check.db.test.ts`: the switch, `off` / `warn` /
  `on`, the read-only refusal, the heads filter, the keys and columns, the
  app switches, the definers, migrate's sync, coverage.
- `bun run test:edit-on`: the write-path cells with both checks on
  (`MANTLE_TEST_EDIT_CHECK` switches each scratch database, as an operator
  switches a box).

## The routes the database alone checks

These write routes make their edit in one statement, with no check of
their own before it: the edit check is the only one that refuses a login
that reads the item and may not edit it. In `warn` such an edit is made
and logged as an actor miss (the A8 route cells pin it, `warnMade` in
`server/web/server/test-support/a8-route-cells.ts`); in `on` it is the
403 `item-workspace`. A delete, an item the login does not read and every
other route's own check refuse in both modes.

- PATCH `/api/notes/:id`, `/api/tasks/:id`, `/api/v1/tasks/:id`,
  `/api/events/:id`, `/api/formulas/:id`, `/api/presents/:id`,
  `/api/draws/:id`, `/api/pages/:id`, `/api/tables/:id`
- a Recall map's edit and its cards' writes: PATCH `/api/recall/maps/:id`,
  POST `/api/recall/maps/:id/cards`, PUT and DELETE
  `/api/recall/maps/:id/cards/:card` (the map is locked in the login's
  scope first, and the edit check on `recall_maps` and `recall_nodes`
  decides)

A box below `on` is an emergency: the check floor of migration 0301
(`0301_check_mode_floor`) keeps every fleet box on.

## Cost

- `off`: every edit check trigger is disabled; no statement and no round
  trip is added (`server/web/server/a2a-round-trips.db.test.ts`, also with
  `MANTLE_RT_BASELINE=1`).
- `warn` and `on`: the checks run inside triggers, so no statement and no
  round trip is added either. A page, drawing or table save fires nothing
  new (only a delete has a check); a node update fires the derived keys'
  trigger only when `data` changes.
- p95 per write, the edit check off against on (2026-10-13, a restored
  Bible memory core copy: 3,762 items, 122,277 chunks; the write role, a Write
  grant member, the actor check on; 400 transactions per path, in
  alternating blocks; a 62 KB page):

  | Write            | off p50 / p95 (ms) | on p50 / p95 (ms) | p95 on less off |
  | ---------------- | ------------------ | ----------------- | --------------- |
  | page save        | 8.99 / 10.29       | 9.09 / 10.65      | +0.36           |
  | draft save       | 5.78 / 6.82        | 6.02 / 6.64       | -0.18           |
  | title edit       | 1.89 / 2.23        | 1.85 / 2.04       | -0.19           |
  | rank drag        | 1.92 / 2.26        | 1.94 / 2.28       | +0.02           |
  | create in folder | 4.10 / 4.52        | 4.11 / 4.65       | +0.13           |

  Within the run's noise: no path pays a measurable cost.

## Known limits

- **The system pool is not checked by the per-table checks.** The workers
  and the scripts run there (no login's write does: session.ts,
  enterLoginWrite); the TypeScript checks stay for them (and everywhere:
  none is removed before its database check is on on every box, plan 7
  step 4).
- **The tools** (MCP, the assistant's tool loop) answer `not found` for a
  `no_read` refusal (D2) and "This folder holds items you cannot move."
  for a folder's 409 (`databaseErrorPublic`, the tool text of
  `mapAccessError` in `packages/std/src/access-error.ts`, on every exit); every other database error stays the one public
  message.
- **The settings are not a credential.** Any role can set
  `mantle.write_mode`: on the write role a session that sets `rw` skips
  only the read-only refusal; the per-table checks and the row rules still
  hold. No caller-shaped SQL reaches Postgres today.
- **D4 changes what a Write grant may do** with an app's code once the edit
  check is on: the app's own gate still asks edit, so such a save is a 403
  from the database. Watch the `edit:` misses in `warn` before `on`.
