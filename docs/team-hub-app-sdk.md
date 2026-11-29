# Team Hub apps: the builder's guide

> **The `/hub` host is retired (member logins Phase 6, 2026-09-28).** The
> team-code `/hub` (and `/team`, and `/api/team/hub`) went with the team
> portal; `/hub` now redirects to `/login`. The one host left is a
> **workspace's landing page** (task d78e7bde): every login's Desk runs the
> home app of its current workspace, and `hub.get` answers from
> `GET /api/home?ws=<id>` in the same `HubData` shape, kept to what that
> workspace reads (who runs an app: [workspaces.md](workspaces.md), "Apps"
> and "The landing page"). Designation moved too: a Moderator of the
> workspace sets it on the workspace screen (`PATCH /api/workspaces/:id`
> `landingAppId`); `PUT /api/team-admin/hub-app` answered 410 until arch A7, and the old
> `teamHubAppId` pick became the Team workspace's home app (migration
> 0276). Where this guide says `/hub`, the team token gate, the Forum link,
> the signed team bearer, the pref or the Team-admin picker, read it as
> history.

How to build, structure, and maintain a **team hub app**: the mini-app a memory core
designates to render as its Team Hub (served at `/hub` since the Team Workspace took over `/team`) for external team members. This is the
canonical reference for hub-app authors (human or agent). It builds on the
general mini-app reference, read
[app-authoring-guide.md](app-authoring-guide.md) first for the build loop,
allowed imports, and styling rules; this document covers what is _specific_ to
hub apps: the `host.hub` SDK, the designation lifecycle, the structure to
follow, and the content-update patterns.

---

## 1. What a hub app is

An ordinary `/apps` mini-app plus one namespace. When designated (Team admin →
"Hub app"), the `/hub` shell renders it full-bleed for authenticated team
members. The shell keeps everything that must stay core:

- the **member token gate** and cookie minting/revocation,
- the **Forum** link (the 1:1 Team Chat was removed 2026-09-26; the forum
  itself in Phase 6),
- the **in-hub briefing reader** (team-shared pages),
- per-member **access logging** and membership liveness checks.

The app is presentation + app-local state. It talks to the shell through a
deliberately **thin, enumerated, host-mediated** API, data flows down, intent
flows up, and no token or capability handle ever enters the iframe. The
sandbox is unchanged from ordinary mini-apps: opaque-origin iframe, no
network, no cookies; the only egress is the postMessage bridge.

**The built-in hub is the safety net.** If the designation chain breaks at any
link, pref unset, app deleted, build red, grant removed, bundle fails to fetch
_or_ fetches but never boots, members get the built-in hub. Designation can
never cost a team a working page.

## 2. The designation chain (how `/hub` decides what to render)

```
prefs.teamHubAppId  →  app exists under this owner
                    →  green PUBLISHED build
                    →  a workspace of the member holds the app (a grant)
```

The OTHER apps that `host.hub.get()` answers are the launcher's list: the
apps a workspace of the member holds, with a green published build, less
the home app. An open link adds no grant, so a linked app is in no member
list unless a workspace of the member holds it.

Designation (the Team-admin picker, or `PUT /api/team-admin/hub-app`) needs
an app the Team workspace already holds: else it answers 409 `not_in_team`,
and the admin shares the app with Team in its Grant Access panel first. It
then sets the pref and answers `{ appId, levelChanged: false }`. It makes
no grant and no share link (team links were retired in member logins
Phase 6 stage 6). Undesignating clears the pref only; the app keeps its
grants. Members are always served the **published** build,
drafts never leave the owner editor.

Brokered traffic (bundle, tool calls, SQLite) goes through the member app
routes (`/api/member/apps/:id/*`), so the member's login is re-checked
server-side on every call and every access is logged per member.

Since the v0.200 member carve, `/hub` rendered on the **client origin** and the
broker calls crossed to the server origin with the member's signed team
bearer. That bearer is retired (Phase 6): the `/s/<token>` brokers accept
only the share-scoped visitor cookie now, and the member home runs the app
through the member app routes instead. Nothing changes for the app
author, broker calls still happen in the parent page, never the sandboxed
iframe.

## 3. The `host.hub` SDK

```ts
import { host } from '@host';

host.me(): Promise<AppViewer>       // who runs the app, on EVERY surface
                                    // (docs/app-authoring-guide.md,
                                    // "Who is running the app")
host.hub.get(): Promise<HubData>    // REJECTS off the /team surface
host.hub.openChat(): void           // shell opens the team Forum
host.hub.openBriefing(token): void  // shell opens the in-hub reader

type HubData = {
  siteName: string | null;   // brain's site-name pref
  memberName: string | null; // signed-in member's display name
  version: string;           // platform version (footer chrome)
  sections: Array<{          // = the owner's active team-mode page shares,
    token: string;           //   share-time ordered — the briefing cards
    title: string;
    icon: string | null;
    summary: string | null;
    updatedAt: string;       // ISO
    parentToken: string | null; // nearest team-shared ANCESTOR page, or null
                                 //   for a top-level page. Nest a shared subtree
                                 //   under its parent; null = a top-level card.
  }>;
  counts: Record<string, number>; // whitelisted coarse content counts,
                                  // zeros included — you decide what to hide
};
```

Rules that bind the SDK (and any future addition to it):

- **Enumerated, host-mediated, data-down / intent-up.** New capabilities are
  new enumerated kinds in `packages/share-ui/src/app-bridge-protocol.ts`, mirrored in
  the `@host` kit string (`packages/app-build/src/kit.ts`; drift tripwire:
  `kit.test.ts`), never a generic passthrough.
- **Chat and the reader are shell views.** The app opens them; it never
  embeds, restyles, or intercepts them.
- **`openBriefing` only opens real sections.** The shell validates the token
  against the current `sections`; anything else is ignored. Deep-link by
  _finding_ a section (e.g. by title match), never by hardcoding a token.
- **`hub.get` is answered locally by the shell** from the host's payload
  (`/api/member/home` now; the retired `/api/team/hub` before Phase 6):
  extending `HubData` means extending that route, where it is gated and
  audited.
- **The member home is a second host** (member logins Phase 4b; who runs
  an app: [workspaces.md](workspaces.md), "Apps"). The same app, pinned as
  the hub and shared with the Team workspace, is the members' home page.
  There `hub.get` answers from `/api/member/home` in the same `HubData`
  shape, with these differences: `sections` are the newest pages in the
  member's Library (a section's
  `token` is the page id, and `openBriefing` opens it in the member Library),
  `counts` are Library counts per kind (`page`, `note`, `draw`, `table`,
  `file`), and `apps` are the other apps members may run (`token` is the app
  id; `openApp` opens it). `openChat` opens the member's chat. Keep `token`
  opaque and the app works on both hosts.

Call the SDK defensively (`host.hub?.get`) so the same bundle renders on a
box whose runtime predates the namespace.

## 4. Project structure

A hub app is a virtual file tree (max 50 files / 256 KB each). Follow this
shape so any agent can pick up any hub app cold:

```
App.tsx              ← entry: export default function App(). Wiring ONLY:
                       hub.get + preview fallback + section composition.
content.ts           ← THE CONTENT LAYER: what's-new tiles, hero copy,
                       stat labels. Editing this file is the common update;
                       keep it free of logic so diffs are pure content.
components/Hero.tsx      ← presentational sections, one file each
components/WhatsNew.tsx
components/Briefings.tsx
components/Stats.tsx
lib/format.ts        ← helpers (dates, numbers). No side effects.
```

Conventions:

- **Entry stays thin.** `App.tsx` fetches `HubData`, holds the
  preview-fallback state, and composes sections. All copy lives in
  `content.ts`; all markup in `components/`.
- **One component per section**, taking `(hub, content)` as props, so a
  restyle touches one file and a content edit touches none of the markup.
- **`data-app-region` on each section** (`hero`, `whats-new`, `briefings`,
  `stats`), agent annotations key off these.
- **Off-hub preview is mandatory** (SDK rule R2): `hub.get` rejects in the
  `/apps` editor, catch it and render labelled placeholder data. Never gate
  the whole render on `hub.get`.
- Theme tokens only, literal class strings, `h-full` viewport layout, the
  general rules from the authoring guide all apply.

(The first hub app was authored single-file for bootstrap speed; multi-file is
the standard from here. Split on the next substantive edit, not as a special
task.)

## 5. Content patterns: choose how the hub updates

Three tiers, from simplest to most dynamic. Most hubs should start at Tier 1
and adopt Tier 2 only for content that changes more often than the layout.

### Tier 1: content in code (update = publish)

Tiles, copy, and layout live in `content.ts`. An update is
`app_source_set → app_build → app_publish`, about a minute, no platform
release. This is deliberately correct for hub apps (the app IS the content
layer) and it's version-controlled by the app's draft/publish flow.

**Choose this when** updates are occasional (release highlights, reworded
copy) and made by the owner's agent anyway.

### Tier 2: tiles from a file (update = replace the file; no publish)

The "what's-new boxes as data" pattern. The app declares one **builtin
read tool** and renders rows. An app has no Table access, so the rows live in a
file.

1. Upload a CSV or a workbook to Files (e.g. "hub-whats-new.csv") with columns:
   `Title` · `Blurb` · `Icon` (a lucide name from a fixed
   allowlist) · `Accent` (number 1–5) · `Order` (number) · `Active`.
2. Declare the tool: `app_tools_set(id, ['file_sql'])`.
3. In the app:

```tsx
const [tiles, setTiles] = useState<Tile[] | null>(null);
useEffect(() => {
  host.tools
    .call('file_sql', { file_id: WHATS_NEW_FILE_ID, sql: 'SELECT * FROM "Sheet1"' })
    .then((r) => setTiles(parseTiles(r))) // validate + filter Active,
    .catch(() => setTiles(FALLBACK_TILES)); // sort by Order, cap at N
}, []);
```

4. Map `Icon` through a **literal allowlist**
   (`{ cloud: Cloud, shield: ShieldCheck, … }`) and `Accent` through literal
   class strings (`['bg-chart-1/15 text-chart-1', …]`), Tailwind cannot see
   computed class names, and an allowlist means a typo in the file degrades
   to a default icon instead of a broken tile.
5. Updating the boxes is now replacing the file under the same name, in the
   product UI, over MCP, or by asking the memory core. It keeps the file id. **Live
   once the new bytes are read, with no app_publish at all.**

Notes that keep this safe and honest:

- `file_sql` is a **builtin** that only reads, so it passes the team broker's
  builtin-only gate. It runs as the member, so give the members' workspace a read
  of the file, or the call is refused.
- While new bytes are being read, `file_sql` answers that there is no database
  yet, and the app shows its fallback.
- The file id is pinned in `content.ts`. That's fine: ids aren't secrets and
  the call is broker-validated.
- Always ship `FALLBACK_TILES`; a broker hiccup must degrade to sensible
  static content, not an empty section.

**Choose this when** the boxes change weekly or are curated by someone who
shouldn't need the app tools at all (they just replace a file, or ask the memory core
to).

### Tier 3: per-app SQLite for member interactivity

Read-acknowledgements, polls, per-section feedback: declare a schema with
`app_db_schema_set` (idempotent DDL, bump `schemaVersion` on change) and use
`host.db.query/exec`. Team members' writes are allowed and access-logged.

**Attribution: let the server stamp it.** The app runs in the member's
browser, so a name the app sends as an ordinary parameter (`memberName`,
or `(await host.me()).name`) is _advisory_: display it, but never build
permission or integrity logic on it. To record who did something, write the
reserved parameters `:host_me_id`, `:host_me_name` and `:host_me_kind` in
the SQL itself; the broker fills them from the signed-in login and refuses
any value the browser sends for them (app identity, 2026-10-02; see
docs/app-authoring-guide.md, "Who is running the app"). The host's
per-member access log stays the full trail of every open, read and write.

## 6. The manifest, today and next

A hub app's manifest is the ordinary app manifest:

```ts
{
  toolSlugs?: string[];   // brokered tool allowlist (Tier 2). Team surfaces
                          // additionally refuse non-builtin handlers.
  sqlite?: { schemaSql: string; schemaVersion: number };  // Tier 3
  description?: string;
}
```

There is deliberately **no** `hub` manifest block yet, designation lives in
the memory core pref + share, not in the app, so any app can be tried as a hub and
reverted with one click. When hub apps need to declare capability requirements
(e.g. "requires hub.get v2 fields"), that belongs in a future
`manifest.hub: { requires: [...] }` block that the designation picker checks,
reserved, not implemented. Propose additions there rather than overloading
`description`.

## 7. Updating a live hub: the workflows

| Change                 | Workflow                                        | Live when                 |
| ---------------------- | ----------------------------------------------- | ------------------------- |
| Copy / tiles (Tier 1)  | edit `content.ts` → `app_build` → `app_publish` | next member page load     |
| Tiles (Tier 2)         | replace the file in Files                       | next hub load, no publish |
| Layout / new section   | edit `components/` → build → publish            | next page load            |
| Briefing set / order   | grant pages to the members' workspace or remove | next hub load             |
| Revert to built-in hub | Team admin → Hub app → "Built-in hub"           | immediately               |

Members with `/hub` already open see updates on their next load; there is no
live push to an open tab. The shell keeps the app mounted across chat/reader
round-trips, so in-app state survives navigation but not a reload; anything
that must survive a reload goes in SQLite (Tier 3).

## 8. Definition of done

1. Build green, published, designated; renders on `/hub` as a real member in
   light **and** dark.
2. Off-hub preview renders in the `/apps` editor (labelled, placeholder data).
3. Chat and every briefing open via `host.hub` and "back" returns to the app.
4. Tier 2 only: tiles render from the file; a broken/empty file degrades to
   the fallback set; icon/accent typos degrade to defaults.
5. No hardcoded colours; no undeclared tool slugs; versioned SQLite schema;
   no secrets or member tokens in the app db.
6. Token revocation locks the member out mid-session (host guarantee,
   verify, don't assume).

## 9. Troubleshooting

- **Members see the built-in hub instead of the app**: the chain broke.
  Check, in order: pref set (Team-admin picker shows the app), published build
  green (`app_get`), a workspace of the member holds the app (its Grant
  Access panel). The picker labels a
  designated app whose build went red.
- **Members see "Loading…" then the built-in hub**: the bundle booted badly
  (module-level throw) or an import failed; the shell's ready-watchdog fired.
  Reproduce in the `/apps` editor, fix, republish.
- **`hub.get` rejects**: you're off the member home (editor, ordinary
  share, pre-rollout runtime). That's the R2 preview path, not an error.
- **A tool call returns 403**: the slug isn't declared via `app_tools_set`,
  or it's a non-builtin handler (team surfaces refuse those by design).
- **Tiles don't update after a replace**: the new bytes are still being read
  (the app shows its fallback), or the file was uploaded under a new name, which
  is a new file with a new id.
