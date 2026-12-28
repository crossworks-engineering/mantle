# Workspaces: who reads and changes what

This is the one guide to access in a memory core. Workspaces replace the old
tiers (admin, team, client and public levels on items, agents and tool
groups). The switch came in phases W1 to W8 (workspaces plan, dev memory core
page `4887b8e7`). The older pages that describe levels, member logins,
client logins and the team chat are history; each one now points here.

The rules live in the database (row security and the write checks in each
statement), not in each screen. So a user gets the same answer in Jackdaw,
the phone app, MCP and the HTTP API.

## The model

- A user is a login. Users are flat. A login carries no permission of its
  own: everything a user may read or do comes from the workspaces they are
  in.
- A workspace has a name, a description, an optional contact (information
  only), users, at most one assistant, and connectors.
- Each user of a workspace has a **Moderator** tick.
- A user can be in many workspaces. They keep one login, and a switcher
  changes the current workspace. You pick only a workspace you are in,
  Admin users too: an Admin user joins a workspace first (it is logged),
  then picks it.
- An item is shared by a **grant** to a workspace. Each grant has its own
  **Write** switch.
- Every item has exactly one **home** workspace.
- Users of a workspace read every item granted to it. They change an item
  when its grant has Write on, or when they are a Moderator of its home.
- A workspace has no read or write switch of its own, and no private flag.
  A workspace with one user is private.
- Permissions are set in two places only: the workspace screen
  (**Settings > Workspaces**) and each item's **Grant Access** panel.
  An agent over MCP uses the same rules through the same functions
  (`workspace_user_set`, `access_grant_add`, `access_grant_remove`).
- Nothing grants by itself ("no magic"). The one exception: an item placed
  in a folder takes the folder's grants, and the dialog says so first.

## Workspaces and users

Open **Settings > Workspaces**. One screen per workspace holds its name,
description, look and contact, its users with their Moderator ticks, its
assistant, its connectors and its landing page.

Each workspace has a **look**: a colour and an icon, picked the way a
folder's are (the same palette and the same icons). The workspace switcher
shows it, and so do the share marks on the item tree. With no colour or icon
picked, the workspace shows a neutral colour and the default icon of its
kind: Admin, a private workspace, or any other. (Team, a normal workspace
since migration 0286, kept the icon its old kind drew.)

The workspaces a memory core has:

- **Admin**: exactly one, and the only workspace with rules of its own.
  Its users manage the memory core (see "Admin areas"). It keeps its name,
  cannot be archived, and keeps at least one Moderator. An admin login is
  its user and a Moderator there, always (owner decision, F4 fix round 1):
  the tick of an Admin user on Admin is never cleared (409
  `admin_workspace`), an add to Admin is one with the tick, and removing
  the user from Admin (the role change to member) is the only way to take
  it away. Migration 0298 ticked every Admin user who was not.
- **System**: exactly one, a subset of the Admin users (owner decision
  2026-11-19, "super admins"). Its users hold the technical areas
  (settings, assistants, connectors: see "Admin areas"); an Admin
  user outside it keeps the users area and the keys area. Only an Admin user can be
  added (409 `not_admin_user`, "Make them an Admin user first."), and only
  a System user adds someone (403 `system_users_only`). Every user there is
  a Moderator: the tick is stored on and never cleared (409
  `admin_workspace`). Anyone may leave; removing another user needs a
  System user. The last System user cannot leave or be removed (409
  `last_system_user`, by any path, a login delete too), and the
  owner (the anchor) always stays. Taking a user out of Admin takes them
  out of System too (refused for the last System user), and only a System
  user may take a System user out of Admin. System keeps its name ("System"
  is reserved for every other workspace, as "Admin" is; a memory core that
  already had one so named keeps it, renamed by hand: update-prod.md,
  "Going up to the System workspace"), cannot be
  archived, and its name, description and look are its users' to change
  (an Admin user outside it is refused). Being in it opens areas; it is
  not meant for items: the memory core accepts a grant to System like any other
  (its users then read the item), the client does not offer it as a
  target. Admin users with the users area see it and its users, read only.
- **A System user's login** is changed by a System user only (owner,
  2026-11-19): resetting its password, disabling or enabling it, ending
  its sessions, changing its role or taking it out of Admin, revoking a
  device, its company sign-in link, setting or releasing its personal
  assistant and deleting it all answer 403
  `system_user_target` ("Only a System user can change a System user's
  login.") to anyone else. Your own login is never refused. One check
  (`systemUserTarget`, lib/system-workspace.ts) before each of those
  routes. SCIM and the Control Center's disable are outside callers and
  not held by it.
- **Leaving System ends sessions and keys.** A leave or a removal from
  System ends every session, API key and connector grant of the login, as
  leaving Admin does. (The keys area is every Admin user's since migration
  0413, so this no longer guards a key; the rule stays, as one rule for
  both workspaces.)
  The migration that made it added every Admin user, each a Moderator.
  Adding a user to System is a person's act on its screen: no agent, MCP
  tool or key does it (`system_user_add` on the person-only list,
  `workspace_user_set` refuses System). It is marked by its `bridge_key`
  (`system`, read by `mantle_ws_system_id`), never by its name.
- **Team**: on a memory core switched to workspaces before migration 0286, the
  shared workspace the switch made. Since 0286 (owner decision 2026-10-13)
  it is a normal workspace: renamed, archived and moderated like any
  other, with the same name, items, grants and users. Its Moderators kept
  their ticks; an Admin user reviews them on the workspace screen. A new
  memory core has no Team workspace.
- **A private workspace per user**, named after the user with "(only
  you)". The memory core makes it the first time the user needs it. Nobody else
  is in it, and it is not granted to Admin.
- **A "Former user" workspace** for the items of a login that was removed.
  It has no users. An Admin user may join it.
- Any other workspace a user makes. Any user may make one. They become its
  only user and its Moderator: the one way to become a Moderator without
  an Admin user.

Who may change a workspace:

- **A Moderator** adds users (by a search on name or email), removes
  users who are not Moderators, edits the name, description and look, and
  sets the landing page.
  The look follows the name's rule: whoever may rename a workspace sets its
  colour and icon, on every workspace. Admin keeps its name, but its look
  can change (its Moderators are Admin users). A Moderator outside Admin
  types at least 3 letters and sees at most 10 matches.
- **Only an Admin user** (with the users area) sets or clears the
  Moderator tick, on any workspace, adds a user with the tick, and removes
  a Moderator (owner decision 2026-10-13, migration 0286; removing is the
  same check, so a Moderator cannot remove another and add them back
  without the tick). A Moderator who is not an Admin user adds users
  without it; the screen shows the tick switched off, with "Only an Admin
  user can change the Moderator tick.", and another Moderator's Remove
  dimmed, with "Only an Admin user can remove a Moderator." The memory core
  answers 403 `admin_only` to anyone else.
- **An Admin user** (with the users area) sees every workspace and may add
  anyone to any workspace, themselves included. The add is logged and the
  screen shows "Added by NAME on DATE".
- **A new login** (an invite, or **Add login**) gets its private workspace
  the first time it needs one, and an admin login joins Admin as a
  Moderator. That is the only membership the memory core gives by itself (until
  0286 every new login also joined Team as a Moderator, plan Q1). Any
  other workspace needs a Moderator or an Admin user to add the user.
- **Any user** may leave a workspace, a Moderator too. Nobody removes or
  demotes the last Moderator: "An Admin user must make another user a
  Moderator first."
- **Archiving** a workspace (a Moderator of it, or an Admin user) removes
  its grants from the items granted to it. The confirm lists the counts
  first. It is refused while any item still has its home there: move those
  items first. The Admin and System workspaces cannot be archived; Team
  can, like any other, since 0286.
- **The System workspace** has the rules in its entry above: only a System
  user adds (an Admin user only) and removes another; no Moderator tick to
  set.

Every change of users, Moderator ticks, grants and resources writes a
`workspace_events` row. A workspace or a login the caller may not see
answers 404, never 403.

## The landing page

Every workspace has a landing page. It is what a user sees at the root of
the app (**Desk**) while that workspace is their current workspace. When
they switch, the landing page changes with it.

- **The built-in Desk** is the default, for every workspace, Admin
  included. It shows that workspace's data: its newest pages, how many
  items of each kind it reads, and the apps it holds that the user may run.
- **A home app** replaces the built-in Desk. A Moderator of the workspace
  sets it on the workspace screen, under **Landing page**. Only an app the
  workspace holds (share it with the workspace in Grant Access first) with
  a working published build can be picked. Picking makes no grant.
- If the workspace stops holding the app (its grant is removed, by any
  path), the memory core forgets the pick: the landing page is the built-in Desk
  again, and sharing the app again does not bring it back. Only a Moderator
  picks it again. If the app's build breaks, the pick stays and the landing
  page shows the built-in Desk until the build is green.
- The screen names the home app only to the users of the workspace. An
  Admin user outside it sees that one is set, not which.
- **All my workspaces** in the switcher shows the built-in Desk over every
  workspace of the user. It never shows a home app. A user who never picked
  a workspace lands here; the browser remembers each pick after that.
- **Who sets it.** Every Moderator of the workspace. A pick opens for every
  user of the workspace, Admin users included. The app reads with the
  rights of the user who opens it (see "Apps"): a landing page gives it
  no more. Each change is logged as a
  `workspace_events` row, `workspace.landing`.
- An Admin area does not set another workspace's landing page: only its
  Moderators do. An Admin user who should set one is made a Moderator of
  it (by an Admin user).
- The memory core health **Dashboard** is no landing page. Admin users with the
  settings area open it from the menu.
- The landing page always reads in the user's own workspaces: an Admin
  user's Desk never shows the whole memory core.

A home app reads the same data through `host.hub.get()`, kept to the
workspace: [Workspace home apps](./guide/07-api/07-member-home-apps.md).
On the wire: `GET /api/home?ws=<id>` answers the landing page (no `ws`:
all my workspaces), and `PATCH /api/workspaces/:id` with `landingAppId`
sets it (`null`: the built-in Desk).

## Search and the switcher

The switcher narrows the lists, not search (task f26a516e).

- **Search** (the search palette, and a search in the Pages, Files and
  other item lists) looks in every workspace the user reads. Hits from the
  current workspace come first. A hit from another workspace carries a
  small tag with that workspace's name; opening it switches to that
  workspace and opens the item in one step.
- **Only what the user reads.** The search runs in the user's own scope,
  so the row rules decide what it finds, as on every read: nothing of a
  workspace the user is not in is shown or counted. An Admin user searches
  the workspaces they are in, never a user's private workspace.
- **An empty list** says when the same folder holds items in another of
  the user's workspaces ("2 items in Admin"), with a link that switches
  there.
- A hit opens in the current workspace when that reads it, else in the
  item's home when the user is in it, else in the first of the user's
  workspaces that reads it, by name.

On the wire: `GET /api/search?ws=<id>` and
`GET /api/tree/:kind/search?q=&ws=<id>&across=1` (folder-tree.md); a
folder page asked with `ws` carries `elsewhere`.

## Items and grants

Open an item and use **Grant Access**. The panel lists the item's home and
every workspace it is granted to, each with a Write switch.

| To do this                       | You need                                                                  |
| -------------------------------- | ------------------------------------------------------------------------- |
| Read the item                    | to be a user of a workspace it is granted to                              |
| Edit its content                 | Moderator of its home, a grant with Write on, or Moderator of a holder    |
| Add a grant to workspace T       | Moderator of its home and Moderator of T                                  |
| Remove a grant from T            | Moderator of its home, or Moderator of T                                  |
| Switch Write on for T            | Moderator of its home and Moderator of T                                  |
| Switch Write off for T           | Moderator of its home, or Moderator of T                                  |
| Open, change or close its link   | to be able to edit it (an app or a Present canvas: Moderator of its home) |
| Close any public link            | to be an Admin user with the users area                                   |
| Delete it                        | Moderator of its home                                                     |
| Delete an entry of its history   | Moderator of its home                                                     |
| Move it to another home (H to T) | Moderator of H and Moderator of T                                         |
| Move it to another folder        | Moderator of its home, or Moderator of a holder that holds the folder too |

- **A shared item** (owner's rule, 2026-11-18): an item granted to a
  workspace W that is not its home is held by W. A Moderator of W reads
  it, writes it, makes items and folders in it (a shared folder), and
  moves it to another folder W holds, whether W's grant has Write on or
  off: the "Moderator of a holder" above. A user of W who is not a
  Moderator reads it, and writes it when the grant has Write on; nothing
  more. Deleting it and moving it to another home stay with the Moderators
  of its home. An app is the exception: its code, data, snapshots and
  timers stay with its home's Moderators (and its data with its Write
  grants), never a holder's Moderator.
- **An Admin user** (owner's word, 2026-11-18, decision A) counts as a
  Moderator of the home of any item it can read, and of nothing it does
  not read: wherever this table says "Moderator of its home" (edit,
  delete, a home move from H, grants, an app's or a canvas's link,
  history, app code), an Admin user who reads the item may too, through
  any seat. An item it does not read stays not found, with one accepted
  gap: a login's own item in a workspace (read only by that login) is
  still reached by the grant functions of an Admin user of that
  workspace (docs/agent-ui.md, "Shares and grants of per-login items").
  A home move still needs a Moderator of T.
- **Over MCP** (2026-11-24). `access_get` reads an item's grants as the
  caller's own panel shows them (no workspace, home or folder name the
  caller could not see there). `access_grant_add` adds a workspace to an
  item (read, or with `write: true`; on a workspace the item is in, it
  switches Write on). `access_grant_remove` takes a workspace away (a
  folder's row becomes "Removed here"), or with `keep_read: true` only
  switches Write off. Each calls the panel's own function
  (`@mantle/content` grants.ts, the code the `/api/grants` routes call):
  the table above, the folder confirm, the home row, the kinds of the
  Admin workspace only, an archived or unseen workspace (not found). The
  refusal starts with the panel's code and words. The same
  `workspace_events` rows are written, with the login as their actor and
  where the change came from in their subject (`via`: `mcp-oauth`,
  `mcp-key`, `mcp-peer`, `mcp-stdio`, `pending`, `turn`, `run`,
  `owner-web`, `app`; the screen's rows have none). A workspace is named
  by its id or its exact name. A grant row that follows its folder
  changes on the folder (the panel's "Change here" and "Restore" stay in
  the panel). Who may call the two writes:

  | Caller                                                                            | Add, Write on                                                           | Write off, remove                                                 |
  | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------- |
  | A login's own MCP client (OAuth, stdio)                                           | at once, with its own rights                                            | with its own rights                                               |
  | An API key or a linked memory core (as its login)                                 | only when it names the tool (risky); no folder change                   | the same                                                          |
  | An assistant's chat turn, or its delegated child, that holds the tool (below)     | waits in Pending for a person; its own workspace only; no folder change | with its login's rights; its own workspace only; no folder change |
  | A team app (any app another workspace holds)                                      | never                                                                   | never                                                             |
  | An app only Admin holds, run by an Admin user                                     | asks the runner's confirm in the app; no folder change                  | with the runner's rights; no folder change                        |
  | A recipe step, or an item of a runner queue                                       | never                                                                   | never                                                             |
  | A call with no login (the Control Center's admin channel, a heartbeat of its own) | refused                                                                 | refused                                                           |

  An assistant's turn reads the one workspace it answers in, so its grant
  changes reach only that workspace (another is "not found", approved or
  not): Write on its own row, say, never a grant to another workspace.
  A turn holds the tools only through a tool group granted to its agent.
  The shipped `access` group holds them; it is Admin only (so only a turn
  whose scope holds the Admin workspace gets it) and attached to no agent,
  so an assistant has them only when a person attaches the group. A group
  a person makes system-wide with them reaches other workspaces' turns too.

  Widening who reads an item is what an injected instruction would ask an
  assistant to do, so `access_grant_add` is confirm-gated: a local
  turn's call waits under Pending until a person approves it, and then
  runs in the scope it was asked in, as the login that asked, once. A
  person's own MCP client is that person's agent and acts at once (the
  owner's rule: what a person may do by hand, their agent may do). A
  folder's `confirm` counts only on a person's own MCP connection: a key's
  and a peer's is stripped, and a local call's (approved or not) is
  ignored, since an approval shows the call, not how many items the folder
  holds. A folder's change an assistant asks for is the person's own, in
  the panel, which shows the count.

- A Recall map is narrower than the table: deleting it, confirming a
  prompt on it and reordering its cards stay with the Admin users, whoever
  else may edit it ([recall.md](./recall.md)).
- For an Admin user, **Add Admin** is the first choice in the panel. It
  needs no switch of workspace for an item they manage.
- An item the caller may not read answers "not found", never "exists
  but no", for every login, Admin users included. An item the caller
  reads but may not change answers "forbidden".
- **Kinds.** Folders, files, notes, pages, tables, apps, formulas,
  drawings, tasks, events, Recall maps, canvases and secrets can be
  granted to any workspace.
  Telegram messages are a class of their own: they belong to the workspace
  of the assistant that holds the chat, and a grant of one to any
  workspace is set by hand, never passed on by a folder. Every other kind
  (mail, contacts, journal entries, saved places and the like) lives in
  the Admin workspace only.
- **Secrets** (0400, owner's word 2026-11-26: people share passwords,
  .env files and logins with each other, securely). A secret follows the
  table above: a user who reads it may reveal its value by hand, Write
  edits it, a Moderator of its home deletes it. Each reveal is logged
  first (`secret.reveal`, the secret's id, never the value), and the
  value leaves only when the row is written; an Admin user with the users
  area reads the trail, to know what to change when someone leaves. No
  app, agent or API key reads a value: no tool reveals one, a person of a
  linked memory core reveals one only where an Admin user turned that on for it
  ([federation](./federation.md), "Secrets of a shared workspace"),
  the secrets routes have no `/api/v1` row, and a secret never takes a
  public link or a peer grant. The write role reaches the sealed value
  through two definers only (`mantle_secret_put`, `mantle_secret_sealed`),
  each asking the scope's right on the secret. Search and the agents see
  its metadata (title, kind, description, tags) only, as before.
- **Embeds.** Granting a page does not grant what it embeds. The panel
  offers to grant the embeds too, as a step you tick.
- **Public links** stay per item. A public link serves
  its item and its served list: a new embed is not served until someone
  ticks it ([sharing.md](./sharing.md)).
- **Memory follows the item.** Passages and facts of an item are read only
  where the item is read.

## The home rule

Every item has exactly one home workspace. The home is set when the item
is made, and only a move changes it.

**Where a new item lands:**

1. In the current workspace, when you moderate it and it can hold the
   kind. This holds for everyone, Admin users too. On the web the current
   workspace is the one picked in the switcher. In a chat it is the
   assistant's workspace. A folder you make the item in then only passes
   its grants.
2. Else, when you make it in a folder you may edit: the folder's home
   (to make it there you may add to the folder: Folders, below).
3. Else your private workspace. An Admin user has no private fallback:
   the item lands in Admin.

The create dialog shows the home before you save. An MCP create says where
the item landed (`landedIn`).

- **A move** from H to T removes H's grant. The move dialog offers "Keep
  it readable in H" (a grant with Write off). Other grants stay.
- **A folder's move with its contents.** A folder passes its grants, not
  its home, so a home move of a folder alone leaves the items below it
  homed in H (read in T only through the folder). The move dialog offers
  "Also move the N items inside", ticked. Each item below the folder, at
  any depth, whose home is H moves too, on its own and by the same rules
  (Moderator of H and of T, a kind T may hold, the same "Keep it readable
  in H"). An item stays when it is homed elsewhere, of a kind T may not
  hold, "Removed here" for T (on it or on a folder it is in: the move
  would undo that), or in a folder you cannot open. The answer names
  them. On the wire it is `withContents: true` on `POST /api/grants/move`
  (one folder, `toWorkspaceId`, `confirm`, and `fromWorkspaceId` = H, the
  home the dialog saw). One call moves at most 200 of the items, the
  deepest first; while `contents.remaining` is above 0 the dialog calls
  again with the same body, and the folder itself moves in the call that
  moves the last of them, so its home still says what H was until then.
  Once the folder has another home than `fromWorkspaceId`, or an item's
  home or folder changed during the move, it stays (`changed`).
- **A copy** (duplicate, page from notes, copy to) is a new item. Its home
  is where you make it, with no other grant. Share it again by hand. A copy
  of an app starts with **MCP access** off.
- **An export** (a Word or Excel copy, a built sheet, an app file) is a
  new file at the top of Files, homed by the rule above, and holds only
  what you read. An Admin user's goes to Auto-filed / Exports. The reply
  says where it landed (`landedIn`).
- **Parts of a file.** The extract worker makes an import table and images
  from a file. Each takes the file's home and every grant it holds, Write
  switch included, once, when it is made. A file whose home is gone gets no
  part, and a part that cannot take the rows is removed again: a part never
  lands in Admin by default. After that a part is an ordinary
  item. Unsharing, sharing or moving the file does not change it: change the
  part by hand. A row its folder passes and the file does not hold is "Removed
  here", so an image in Auto-filed does not reach Admin unless the file does.
  A part of a file private to one login is private to that login too. Each
  file has its own images, in a folder named after the file's id. The
  `.dclg` the DocLang writer makes of a mixed PDF is a hidden part of it
  too, in the same folder as its images, but it takes the PDF's rows again
  at each read of the PDF (docs/pipelines.md, "The DocLang writer"). Items made
  before this stay as they are until the `part-repair` task runs. It changes
  only an item with the untouched Admin default, and leaves anything changed by
  hand, or whose file gives it nothing more than the Admin default.
- **Other items made from a source** do not do this. A copy from a file
  (`table_from_file`, `page_from_file`, `note_from_file`), a video's audio and
  transcript, and an app's table export are homed by the rule above, with no
  other grant. Mail attachments sit under their mail account.
- **Synced items with no source** (mail, Telegram, calendar, drive and disk
  sync) take their kind's default, which is Admin.

## Folders

A folder is an item with a home and grants like any other.

- **Placing an item in a folder** (by create or by move) gives the item
  the folder's grants. This is the one automatic grant. A move of an
  existing item says "This will also be visible to: ..." before you
  confirm. A new item (an upload, a new file or page, a copy) asks
  nothing: it simply takes the folder's sharing (owner's word,
  2026-11-12).
- To place an item in folder F you may add to F: Moderator of a workspace
  that holds F (its home too), or a user of F's home with Write on there. A
  grant with Write on to another workspace lets its users edit F, not add
  to it. A move needs the move right as well (the table above).
- A folder passes its grants, never its home. An item in a folder keeps
  its own home.
- When a folder's grants change, the items below it follow. A grant set by
  hand on a child stays when the folder's grant changes.
- **Remove from this workspace** on a grant a child took from its folder
  marks it "Removed here", with **Restore**.
- An item that leaves a folder loses the grants it took from that folder,
  unless a nearer folder or a hand grant keeps them.
- **A folder's counts are yours.** A folder's item count counts only the
  items in it that you read in your current scope: the workspace picked in
  the switcher, or all your workspaces. Its folder count counts the folders
  in it that you read. The picked workspace does not narrow the folders:
  the tree keeps every folder you read, so a folder can show a folder
  count and no item count.
- A folder you read still shows when nothing in it is yours to read: an
  Admin user may share empty folders to give a workspace its structure.

## Assistants and chats

- **One assistant per workspace, one workspace per assistant.** A System
  user (the assistants area) attaches it on the workspace screen.
- **It reads only its workspace's items**, also when the user who asks is
  in other workspaces. Its memory (digests, facts learned from chat) stays
  in that workspace.
- **It writes only for a user who could do it by hand**: a Moderator of the
  home, a grant with Write on, or a Moderator of a workspace that holds it.
- **Canvases (Present) are a content kind like pages and tables.** Every
  enabled workspace assistant, the team responder aside, holds the
  Present tools: list, read and look, make, change, bring back a version,
  export a copy. Deleting a canvas stays a deliberate step
  (`present-admin`, on no assistant), as deleting a page does. An upgrade
  grants the two groups (`present-read`, `present`) to each such
  assistant once, also one copied before Present; one made later gets
  them at the next upgrade. An owner who removes either from an assistant
  after that grant keeps it removed: no later upgrade adds it back (a
  removal before the assistant's first upgrade is undone once). What the assistant may do
  with a canvas is its user's right by the table in Items and grants: a
  canvas lands by the home rule, a Moderator of its home or a grant with
  Write on edits it, and a canvas in a user's private workspace is that
  user's. An export with no folder named goes where every export goes
  (Auto-filed / Exports for an Admin user, else the top of Files and the
  create home), and the reply says where.
- **Delegation from a workspace** (owner decision 2026-10-26). The
  assistant of a workspace other than Admin, the team responder included,
  hands a drawing, a canvas or an app to Draftsman (`diagrammer`),
  Presenter (`presenter`) or Appsmith (`appsmith`), and to no other agent:
  the one list is `WORKSPACE_DELEGATE_SLUGS` (packages/tools
  invoke-agent-guards.ts, re-exported by the system manifest), and a
  delegate must be in both that list and the assistant's own `delegate_to`.
  The delegation gateway (`checkDelegationAllowed`, asked by the
  `invoke_agent` handler and again by the runtime invoker) reads the turn
  from its own scope and surface: a turn whose scope does not hold Admin,
  or that is not on an owner surface, is a workspace turn, and one that
  answers no user (a heartbeat, a run planned with none) delegates
  nothing. The specialist runs in the turn's own scope and on its team
  surface: the user's rights in that one workspace, never Admin's, its
  creates landing by the home rule as the user's own would, no owner
  identity, Journal, persona notes or working notes in its prompt, the
  owner's mail and Journal tools dropped unless the private-reads switch
  is on, and its Admin-only groups dropped as in any turn outside Admin.
  It gets nothing the user's own MCP connection outside Admin would not
  (`workspaceChildDrop`): no tool that spends on the owner's provider keys
  (`spends: 'ownerKey'`, the one predicate the MCP spending narrower reads:
  web search, circuit verify, image generation, a further delegation), no
  tool that reaches outside the memory core (`outside.egress`: web fetch, mail,
  Telegram), and no item delete (an app, a file, a canvas: a delete stays
  the user's own deliberate step, as for pages). So Appsmith's hand-off to
  the Toolsmith does not exist in a workspace turn. Three bounds hold the
  cost: at most `WORKSPACE_TURN_MAX_DELEGATIONS` (2) successful delegations
  per turn, the child's loop clamped to `WORKSPACE_CHILD_MAX_ITERATIONS`
  (20) iterations, and no delegation while the user has less than
  `WORKSPACE_DELEGATION_TOKEN_FLOOR` (200,000) of the daily token budget
  left (the member turn ledger read when the turn starts, less the turn's
  own tokens so far). Its trace is the usual `child_agent` trace with
  `workspace_delegation`, `surface: team` and the user's login; its tokens
  count on the user's turn slot (the daily token budget). An upgrade
  grants the `delegation` group and the three delegates to each such
  assistant once (`workspaceDelegationGranted`); an owner's removal sticks,
  and a specialist's reset or adopt rewires the Admin assistant only. Only
  the web chat delegates: a workspace run and a workspace's Telegram chat
  do not yet, since their turns settle no ledger slot, so a child's spend
  would pass the budget unseen.
- **App tools on a workspace turn.** The app tools (`loginTurns`) run on
  a user's workspace turn, its web chat, its run and its Telegram chat
  alike, when the owner grants that assistant `apps` (or through
  Appsmith): a team surface naming the very login the turn scope answers,
  with that user's rights, as on the user's MCP connection. They spend
  nothing on the owner's keys, so no ledger settle is needed for them.
- **With no user** (a heartbeat, a scheduled run) an assistant only reads,
  except the Admin assistant, which acts for the owner.
- **Each user reads only their own chats.** Every user has their own thread
  with each assistant (one per assistant and login). No Admin user reads
  another user's chat, the owner included, and no assistant reads one.
- **An assistant of a workspace other than Admin** takes text only, gets no
  Journal and no "About the user", and is not summarised or reflected on
  when its digest limit is 0. A user who is not an Admin user is held to a
  daily turn cap and token budget (`TEAM_CHAT_DAILY_TURNS`,
  `MANTLE_MEMBER_DAILY_TOKENS`).
- **An assistant with history does not move** to another workspace. Clone
  it for the new one.
- **Helpers and workers** (specialists, summarizer, extractor and the
  others) are system wide. A helper runs in its caller's scope and never
  widens it. Only the Admin assistant reads the entity graph.
- **A helper asked for by a login that is not an Admin user refuses** (fails
  closed, `AgentWorkspaceError`), since W8c: before, the agent's old level
  decided what it read. A responder or assistant in no workspace refuses
  too when no login asks (a heartbeat, a run): it has no workspace to run
  in. Specialists and workers with no login still do system work. On a
  memory core not yet on workspaces an admin login's helper runs on the system
  pool and any other login's reads nothing.

The chat details: [conversation.md](./conversation.md) section 6d.

## MCP, API keys and linked memory cores

**MCP.** Every login gets the same MCP surface at the same connector URL
([mcp-as-a-login.md](./mcp-as-a-login.md)). Each call runs in the calling
login's workspaces: it reads what they hold and changes only what that
login may change. There is no per-login MCP switch.

- A tool that manages the memory core needs an Admin user with the matching
  area. A tool the caller may not call is not listed, and a direct call is
  refused too.
- A create tool takes an optional `workspace` (one the caller moderates).
  Without it the home rule applies. `present_create` is one of them: the
  Present tools are on the surface for every login, each call held to
  the login's rights like a page's.
- **A login that is not in the Admin workspace gets no spending tools on
  direct MCP**: web search, images, summaries, crawls, route maps,
  extraction and the tools that run another agent spend on the owner's
  provider keys, so they are not listed. `search_chunks` stays, with its
  paid scoring step off.
- The creates of Admin only kinds (a contact, a journal entry, a saved
  place) are not listed for such a login.
- Grants change with `access_grant_add` and `access_grant_remove`, by
  the Grant Access panel's rules ("Items and grants", Over MCP).

**API keys** (`mtlk_`, [08-api-keys.md](./guide/07-api/08-api-keys.md)).
A key acts as the login that made it, as that login is now. Its access
(read only, or read and write) and its areas only narrow that login.

- Every login types its password to make a key.
- A key lasts at most 90 days. A key that never expires, or lasts longer,
  and a key that names risky tools, need a login with the keys area: an
  Admin user.
- A password change, **Sign out everywhere**, an admin's End sessions and
  disabling the login end its keys.
- **On `/api/v1`** a route answers a key as the route it stands for in the
  app answers the key's login: a login outside Admin reads and changes
  there what it may in its workspaces (the item routes), and the routes
  for Admin only (contacts, the journal, table row writes) refuse it.
- **Shared content.** A key may not change the content of a page or a
  note others read: one granted to a workspace other than Admin, or with
  a public link. What it embeds would become readable
  to them, and a key cannot confirm that. Its login changes it in the
  app. A linked memory core acting as a login is held the same way.
- **API only.** A member key made before every login had MCP was made for
  `/api/v1`. The move to one MCP surface marked it `api_only`: it keeps
  working on `/api/v1`, with the same rights as any key of its login there,
  and `/api/mcp` refuses it. A key made since is never API only. Make a new
  key for MCP.

**Linked memory cores** (peers, [federation.md](./federation.md)). A peer with
**Acts as** gets the MCP surface as that login, as the login is now. Its
own **Write** switch (default off) and its list of allowed risky tools
narrow it further. Changing **Acts as** turns Write off again. Like a
key, a peer with Write on may not change the content of a page or a note
others read (one granted to a workspace other than Admin, or with a
public link): the login changes it in the app.

**Vault keys and destinations.** Pairing a vault key with a host it is
sent to needs the keys area (or the owner). This covers tools that use
`{{secret:...}}` or `{{oauth:...}}`, connectors, integration groups, the
API Console proxy, a mail account's stored password against a new host,
and model routes with a base URL. A tool, group, connector or route
records who paired it, and resolves its key only while that login still
holds the keys area. So removing a user from Admin stops what they
paired. (Before migration 0413 the keys area was System's, and leaving
System stopped it too.)

## Connectors

A connector (an MCP or OpenAPI connector) is a resource of a workspace,
with its own **Write** tick. A System user (the connectors area) attaches
it on the workspace screen.

- Every user of the workspace may use its read tools.
- A tool that changes data needs the resource's Write on, the user to be a
  Moderator of that workspace, and a connection that may write.
- Every call is logged with the login (`mcp.connector.read`,
  `mcp.connector.write`). The credential stays in the vault.
- Keep a source with secret parts in the Admin workspace only.
- An app run uses the connectors its runner may use on their own MCP.
  Which workspaces hold the app does not count.

## Telegram

A bot belongs to an assistant, so to that assistant's workspace. A paired
chat belongs to one user. Details: [telegram.md](./telegram.md).

- **Only the user pairs their own chat**, with a code. The bot sends the
  code. Signed in (web or phone), the user enters it in **Settings >
  Telegram**. The code shows a preview first; the user then confirms it
  within 10 minutes. An MCP client is the person's agent: `telegram_pair`
  shows the preview and pairs nothing, as a paired chat can tap to approve.
- The user must be a user of the workspace of every assistant the chat
  runs as.
- A Moderator of the bot's workspace, and an Admin user with the users
  area, may block or unpair a chat. Nobody pairs a chat for someone else.
- A turn runs as the chat's user, in the assistant's workspace. A user
  removed from the workspace loses the bot at once.
- The owner is special here: the Telegram inbox tools work on the owner's
  chats, and reminders go to the owner's chats.

## Apps

An app is an item: it has a home and grants like a page.

- **Code.** A Moderator of the app's home builds and edits it, by hand,
  over MCP, or through an assistant of a workspace it is in (Appsmith,
  delegated: the app tools run on a user's workspace turn with that
  user's rights, `loginTurns`).
- **Delete.** Delete an app: its home Moderator, Admin users and the
  owner. It goes to Recently deleted with a snapshot. An app someone
  other than the owner deleted waits there until the owner deletes it
  for good. It comes back with its **MCP access** switch as it was.
- **Data.** A user writes the app's data when they may edit the app: a
  Moderator of its home, or a grant with Write on. While **Informational**
  is on, nobody outside Admin writes the app's data.
- **What an app reads** (owner decision 2026-11-09: apps follow the Pages
  rights model). A run reads and writes with the rights of the user who
  runs it: what that user may read and write by hand, in all of their
  workspaces. How many workspaces hold the app does not count. Everyone who
  may open the app reads its database, as everyone who may read a page
  reads its content.
- **Which tools it runs.** An app that only Admin holds runs its tools at
  the runner's own rules. An app any other workspace holds runs the team
  tool set for every runner, an Admin user's run included: read-only
  tools, no paid model work, no confirm. An app that a user outside Admin
  built runs the team tool set too.
- **Sharing an app** works as for a page: no extra confirm. One rule stays
  stricter: placing an app in a folder that would add a workspace needs a
  Moderator of that workspace.
- **Accepted risk.** A user in two workspaces can, through an app, copy
  data from one workspace into the app's database, where users of the
  other workspace read it. They can do the same by hand (copy it into a
  shared page). See [agent-ui.md](./agent-ui.md), accepted risks.
- **MCP access** on the app opens its data to the `app_data_*` tools, for
  the users who reach the app ([mcp-as-a-login.md](./mcp-as-a-login.md)).

The rules for writing apps: [app-authoring-guide.md](./app-authoring-guide.md).

## The owner

The owner (the anchor) is the memory core's first login. The memory core is keyed to
it, so it cannot be deleted. The owner reads and changes what its
workspaces allow, like any user. It is special only where stated:

- **House style, purpose and persona (archetype)** in the profile and in
  onboarding: only the owner sets them.
- **Persona notes**: only the owner's thread with the Admin assistant uses
  them, and only the owner changes them.
- **Telegram as owner**: the inbox tools, and reminders.
- Work that answers no login (a heartbeat, a run, an owner Telegram bot)
  acts for the owner.

## Admin areas

The users of the Admin workspace manage the memory core through five areas. The
users area and the keys area are every Admin user's (keys since migration
0413; owner's word, 2026-12-18); the other three are the System
workspace's: an Admin user holds them only while they are also a user of
System (`mantle_area_rule`, the one rule every reader asks).

| Area                 | Held by        | What it opens                                                                                                                                                                                                     |
| -------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Users and workspaces | Admin          | logins and invites, every workspace's users, blocking or unpairing any Telegram chat, who opened an app, branding (Settings > Appearance), pending approvals, the Inbox (reading and sending mail), the audit log |
| Settings             | Admin + System | memory core settings, models, pools and AI workers, runs and traces, sandboxes, the terminal, MCP settings, the reminder channel                                                                                  |
| Assistants           | Admin + System | assistants, skills, tools, tool groups, Studio, heartbeats, attaching an assistant to a workspace                                                                                                                 |
| Connectors           | Admin + System | MCP and OpenAPI connectors, peers, mail and calendar accounts, Telegram bots, attaching a connector to a workspace                                                                                                |
| Keys                 | Admin          | vault keys and PDF passwords, pairing a key with a host, keys that never expire, keys with risky tools                                                                                                            |

- The Admin content screens (journal, contacts, Recall, nodes, tasks,
  events, formulas) are Admin kinds: every Admin user reads them, as before.
- Each user's row in the Admin workspace can switch an area off
  (`workspace_users.limits`); no screen sets it yet. The limits stay on the
  Admin row only: System has none.
- Being an Admin user is management, not reading. An Admin user reads what
  is granted to the workspaces they are in, like anyone. A user's private
  workspace is not granted to Admin.
- Adding a user to the Admin workspace makes the login an admin row, and
  removing them makes it a member row. The role grants nothing by itself.
- A tool that manages the memory core runs only for an Admin user with its area,
  and then only its own system tables run on the system pool
  ([mcp-as-a-login.md](./mcp-as-a-login.md)).

## What was removed

- **Levels.** Items, agents and tool groups have no level. The level
  columns are frozen and archived; nothing reads them for access. The
  access popover, folder share levels and embedded levels went with them.
- **Client logins and email-code sign-in** (W8a, migration 0272). Former
  client logins are archived, disabled and revoked, and are never enabled
  again. An invite or a new login on a former client's email is refused.
  The client portal routes answer 410. Details:
  [client-logins.md](./client-logins.md).
- **Per-login MCP switches**, the static login tokens (`mtlmcpk_`) and the
  team chat tools, W7b.
- **Admins reading other users' chats** and the member chat routes, W7c.
- **Review, submit and accept**, team drafts and client requests (W5c),
  and comment threads (2026-10-09).
- **The team portal, team codes and the forum** (earlier, member logins
  Phase 6).
- **The one member home app** for the whole memory core (Team admin >
  Settings). Since migration 0276 each workspace has its own landing page;
  the old pick became the Team workspace's home app (when Team holds the
  app). Members who never picked a workspace now land on All my
  workspaces; the Team home app shows after a switch to Team, and the
  browser then remembers it.
- **Automatic Admin grants.** Nothing adds a grant to Admin. To put an item
  in Admin, an Admin user shares it with Admin by hand.
- **The built-in Team workspace** (migration 0286, owner decision
  2026-10-13, which reverses plan Q1). Team is a normal workspace: no
  reserved name, no archive refusal, no Admin users kept as its
  Moderators, no special look rule. A new login no longer joins it, and a
  new memory core has none. Nobody becomes a Moderator by themselves: an Admin
  user ticks Moderator, and the one who makes a workspace is its
  Moderator. Where a rule asked for "the Team workspace" it now asks for
  the login's own workspaces: a member's chat with no assistant named goes
  to the assistant of its oldest workspace beyond Admin that has one, and
  the old member home route answers its oldest shared workspace.
  "Shared" means one thing everywhere: a workspace that is neither Admin,
  nor a private one, nor a Former user one (`mantle_ws_any_shared`, used
  by the grant reads and that route). A "holder" is any live workspace
  beyond Admin, private and Former user ones included
  (`mantle_ws_any_holder`): the app list's MCP reach, and whether an app
  runs the team tool set. Both stand on one class of a workspace (`mantle_ws_class`), for
  this memory core's workspaces only.
- **The login bridge no longer touches Team** (0286). A login that stops
  being an admin or a member keeps its rows in Team, and in every workspace
  other than Admin; only its Admin row follows its role. A later
  conversion of logins (a client set up again as a workspace, say) removes
  those rows itself, on the workspace screen or by hand.

Clients may come back later as ordinary workspaces, set up by hand: a
workspace with its users in it, like any other.

## Operator notes

- **A memory core not on workspaces does not start** (arch A7). This release has
  no rule for one: no level path and no rollback switch. After its boot
  switch the web process asks `mantle_ws_skip_reason()`; a memory core on
  workspaces, and a fresh install with no owner yet (it serves its signup,
  and its first owner switches it), start. Any other answer ("clients
  present", or "no workspaces yet" when the boot switch failed) is logged
  with the reason and the web process exits.
- **A memory core with former clients** (or client level items) is not switched
  to workspaces at boot. It reports "clients present", and since A7 it
  does not start until it is switched. `scripts/roll.sh` and the updater
  refuse to roll such a box to v0.239.90 or later, so this path is only
  for a box that did not come through that gate. Set its workspaces up by
  hand first, then run the switch by hand in one transaction, as the
  database superuser (EXECUTE on `mantle_ws_migrate_locked()` is revoked
  from PUBLIC), then start the box again:

  ```sql
  BEGIN;
  SET LOCAL mantle.ws_former_clients = 'reviewed';
  -- a large brain: SET LOCAL mantle.ws_switch_budget = '10 minutes';
  SELECT * FROM mantle_ws_migrate_locked();
  -- a row with section 'skip' means nothing was switched: ROLLBACK
  COMMIT;
  ```

  The setting covers former client logins only. Client level items (on
  `nodes`, an `audience`, `inherited_level` or `embedded_level` of
  `client`) still block the switch: clear them first. Before COMMIT, check
  that the result has no `skip` row; one names why the memory core was not
  switched. The switch ends in its guard (`mantle_ws_switch_guard()`): any
  read or write gained against the old levels rolls it back. The budget
  and the switch timing, and the roll notes for the switch, are in
  [update-prod.md](./update-prod.md), "Rolling to the workspaces switch".

- **Grant drift.** `bun run --cwd server/web workspaces:check` compares the
  derived read columns with the grants and reports drift. It reads only.
- **The audit trail** of who changed users, Moderator ticks, grants and
  resources is `workspace_events`.
- **Database roles and restore**: [access-levels.md](./access-levels.md),
  "Operations".
- **Locked out of System.** When no System user is left who can sign in
  (each left, was disabled, or lost the password), the operator on the box
  adds one login back: `bun run --cwd server/web system:add --email <address>`
  (in the web container: `docker exec <web container> pnpm -C server/web
system:add --email <address>`). It adds the login to Admin first when it
  is not an Admin user (its personal space settled as the Users screen's
  promotion does), then to System, through the workspace screen's own
  definer as workspace system work (`system:system-add`), each with its
  `workspace_events` row. A memory core with Admin and no System gets System made
  first (every Admin user seated, on the migrator's connection). A disabled
  or archived login is refused (enable it first). It prints numbers only.
  Exit 0 done, 1 a bad argument or a
  crash, 2 refused.
- **Security overview**: [security.md](./security.md).
