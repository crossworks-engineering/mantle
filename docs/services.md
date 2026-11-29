# Optional services: start and stop from Settings

Six parts of a box are optional, and a System user can switch each one on or
off from **Settings > Services** (`/settings/services`, the settings area,
which only System users hold), or over MCP with `service_list` and
`service_set` (a System user's own client). The System
vitals pills on the dashboard show each one's state and link there:

| service            | what it does                                                                                                                                             | download                                                                                        | memory                                                         |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| **Sandboxes**      | Isolated workspaces where the coder and app agents run code, build apps and test packages ([sandboxes.md](sandboxes.md)).                                | about 430 MB (the sandbox base image; the supervisor uses the server image the box already has) | 512 MB, plus up to 1 GB for each running sandbox (3 at a time) |
| **Local embedder** | The bundled EmbeddingGemma embedder (ollama), so indexed text never leaves the box ([embeddings.md](embeddings.md)).                                     | about 3.9 GB (the ollama image plus the model)                                                  | up to 2 GB                                                     |
| **Helpers**        | Core boxes only: the headless browser (PDF export, drawing pictures in exports).                                                                         | about 1 GB                                                                                      | up to 1.5 GB                                                   |
| **Documents**      | The documents engine (Gotenberg): Office files to PDF, page and HTML prints with headers and page numbers, the PDF tools ([documents.md](documents.md)). | about 700 MB (2.4 GB on disk)                                                                   | up to 2 GB (about 300 MB resident after the first job)         |
| **Calls**          | LiveKit, the media server for voice calls between people in Messages ([messenger.md](messenger.md), "Calls"; `infra/livekit/README.md`). Off by default. | about 45 MB                                                                                     | up to 512 MB                                                   |
| **Sync**           | Everything that syncs with an outside account: IMAP/SMTP mail, send, ICS calendar feeds, Email and Contacts. Off by default. See "Sync" below.           | about 150 MB (the rest of its image is the server image's layers)                               | up to 512 MB                                                   |

All six are compose **profiles**, and each service name is its profile
(`sandboxes`, `local-embedder`, `helpers`, `calls`, `documents`, `sync`). A switch changes the box's `.env`
and starts or stops that service's container; the rest of the memory core keeps
running.

Not a switch: **the parser service** ([parser.md](parser.md)), which reads
every uploaded file (documents, CAD drawings, images, the audio of a
video), is core on every shape. The health screen shows it up or down. The
media sidecar (a switch here) and Tika (part of Helpers) are gone: their
work is the parser's. A `media` left in `COMPOSE_PROFILES` names no service and is
ignored.

- **Local embedder** has no token. "On" is its profile alone. Switching it on
  also runs the `ollama_pull` one-shot and waits up to
  `MANTLE_SERVICE_MODEL_TIMEOUT_S` (default 600) for the model; a slow or
  failed model download is logged, never fatal, and the next roll runs the
  one-shot again. Off keeps the model volume (`data/ollama`). The confirm
  dialog warns that new content stops being searchable, but only when this
  memory core's embedding route is the local provider on the bundled address.
- **The newer two need the newer updater.** An updater from before them
  whitelists only sandboxes (and the old media sidecar), so the memory core offers
  either row only once the box's updater reports it in `services.json`: one
  roll after the memory core that knows them.
- **Documents** (the `gotenberg` service, `packages/documents`) carries a
  basic-auth password, `GOTENBERG_PASSWORD`, where sandboxes carry a token:
  `install.sh` and every roll write it in advance, so the switch starts one
  container. **On by default** since 2026-11-01: a new install starts it,
  and a roll switches it on unless it was switched off on purpose
  (`MANTLE_DOCUMENTS_OFF=1`, which an off here writes; see
  [documents.md](documents.md), "On by default"). A large page print holds
  about 0.7 GB. Off hides the documents tools from agents, MCP and apps and
  answers 503 on `/api/v1/documents/*`; page PDF export falls back to the
  browser helper where that runs. The engine stores nothing, so off loses
  nothing. The web, api and worker containers reach it by service name;
  nothing else can (no published port, and the engine itself can fetch
  nothing but the memory core's own print pages).
- **Helpers** have a profile only on the core shape
  (`docker-compose.core.yml`, profiles `["full", "helpers"]`). On the full
  shape they always run, so neither the screen nor the updater offers the
  switch there; nor on a core box with the `full` profile active, which runs
  them whatever their own profile says. This replaces
  `scripts/install.sh --helpers` for a running box.

- **Sync** (the `sync` service, `server/sync`, image `mantle-sync`): "on"
  is its profile. It is the one place for everything that syncs with an
  outside account (the standing rule: anything that syncs goes there).
  **Off by default.** Since Sync plan M2 it links IMAP/SMTP mailboxes and
  ICS calendar feeds: it reads new mail every 5 minutes, sends mail for
  `email_send` and `email_page`, pulls each feed every 30 minutes, and
  serves its own account screens (Settings > Accounts, in a sandboxed
  frame). Since M3 it also connects Microsoft 365 accounts: OneDrive and
  SharePoint files every 5 minutes, Outlook mail through the contacts gate,
  and Outlook send (`docs/microsoft-graph-ingest.md`). Google (M5) comes
  later.
  - **No disk, no database login, no master key.** Its state (each
    mailbox's settings and app password, each feed, each cursor) lives in
    the memory core's `service_state` table, sealed there with the master key
    (`/api/sidecar/state`). Mail and events go to the memory core through its one
    gate and store (`/api/sidecar/mail/*`, `/api/sidecar/events`): stored
    mail, events and contacts are memory core data, as before.
  - **One token both ways**, `SYNC_TOKEN` (install.sh and every roll write
    it, on or off). The memory core reaches the sidecar at `SYNC_URL`
    (`http://sync:8099`), the sidecar the memory core at `SYNC_BRAIN_URL`. A
    request through the front door is refused on both.
  - **Its screens** come through one memory core route,
    `/api/services/sync/ui?p=<path>&t=<ticket>`: the client asks
    `POST /api/services/sync/frame-ticket` (the connectors area), shows the
    frame with no script allowed, and the route re-checks the ticket's login
    on every request.
  - **One job at a time** (one mailbox, feed or drive in hand), so its
    memory stays flat. A drive job runs one short rclone command and ends.
  - **Admin over MCP**: the `sync_*` tools (`sync_status`,
    `sync_mailbox_set`, `sync_feed_set`, `sync_microsoft_app_set`,
    `sync_microsoft_set`, `sync_drive_browse`, `sync_drive_set`,
    `sync_remove`, `sync_run`) run the screens' actions for an admin's own
    agent (the connectors area; hidden while Sync is off). Connecting a
    Microsoft account stays a person's sign-in in the browser.

  While it is off:
  - the client hides Email, Contacts and Settings > Accounts (`/api/shell`
    `features.sync`), with their help topics (`service: sync` in the topic's
    frontmatter) and User Guide pages;
  - agents and MCP get no email, contact or `sync_*` tools
    (`registerToolService`), so nothing sends;
  - no mail, feed or drive syncs, and a new contact starts no backfill.

  Nothing is deleted: mail, contacts, events and synced files stay in the
  memory core and in search, and the linked accounts stay sealed in
  `service_state`: on again goes on where it stopped. A box that linked
  mail or feeds before Sync runs the maintenance task `sync-copy-accounts`
  once with Sync on: it copies the old accounts in (mailboxes, feeds, the
  Microsoft app, accounts, drives and each drive's file map), same ids, no
  new password or consent; the first drive run re-links the files it holds
  and downloads none again.

**Off never removes anything.** Switching sandboxes off stops the running
sandbox containers (stop, not remove) and the supervisor. Every sandbox, its
`/files` directory, its apps and services, the tokens and the images stay. On
again brings them back.

## Who can switch

Admin logins only: `POST /api/services/:name` is a row of the settings area,
like the forced update check: the gate answers its owner caller and refuses
any login without that area before the handler, which reads `ownerCaller()`. Members, clients, MCP tokens and agents have
no path to it, and there is no agent tool for it (an agent must not be able
to give itself a sandbox). Each request writes a `service.toggle` row to the
audit log with the service, the switch and whether the updater took it.

## How it works

```
Settings > Services ─POST /api/services/sandboxes {enable}─▶ web
web ─writes─▶ /signal/service-request.json            (only name + boolean)
updater sidecar ─reads, whitelists, runs─▶ docker compose on the host
updater ─writes─▶ /signal/service-status.json, service.log, services.json
every app container ─reads (mounted read-only)─▶ /signal/services.json
```

- **The one source of truth** for "is this service on" is
  `packages/config/src/services.ts` (`serviceEnabled`). On = the profile is
  active AND the URL and token are set. It reads the profile from the
  updater's live `services.json` first, then from `MANTLE_COMPOSE_PROFILES`
  (what compose gave the container), and only on a dev process outside
  compose from the token alone. A switch does not recreate the app
  containers, so their env would go stale; the live file is what they see
  change. The dashboard pills, `/api/sandboxes`, the sandbox tools and the
  agent tool list all read it.
- **Every container, for the Status screen.** `services.json` also carries
  `containers`: each long-running container of the stack by its compose
  service name (`postgres`, `objectstore`, `gotenberg`, `api`, the
  `worker_*` processes, `client_web`, `client_caddy` and the rest:
  `BOX_CONTAINERS` in `infra/updater/updater.sh` and `@mantle/config`, a
  test holds the two equal), with docker's state, health, restart count and
  start time. One `docker inspect --type container` writes them; only
  docker's own words (anything else reads `unknown`), a count and a
  timestamp leave. When docker gives no row at all it writes
  `containers: null`, never every container `absent`. docker's restart
  count misses autoheal's restarts (`docker restart`), so a recent start
  time is the signal for those. The memory core cannot see docker and a worker's
  heartbeat lives in its own `/tmp`, so this is how the owner UI learns
  that a worker went unhealthy. `GET /api/box-status` (settings area,
  read-only) serves them beside the `box_status` numbers
  ([federation.md](federation.md), "The two tools"); an updater before the
  field gives `containers: null`.
- **Tools hide when a service is off.** `effectiveToolSlugs`
  (`packages/runtime/src/agent/skills.ts`) leaves `sandbox_*` out of an
  agent's tools while the sandboxes service is off. The
  grant stays, so they come back the moment the service is on. The MCP
  surface follows the same rule for every optional service: a tool whose
  service is switched off is not listed (a session sees a switch at its next
  connect), and a call that races a switch is refused with how to switch the
  service on (`packages/tools/src/dispatch.ts`).
- **The updater verb** (`infra/updater/updater.sh`, `handle_service_request`)
  takes a service name from a fixed list and a boolean, nothing else. It
  uses a request file of its own, so an older updater that does not know the
  verb never reads it (the same body in `request.json` would mean "roll to
  latest"). The memory core offers the switch only when the updater lists
  `service` in the `verbs` of `services.json`.
- **One change at a time.** A switch is refused while an update runs, and
  an update while a switch runs.

### Switching on

1. Free-disk check: at least `MANTLE_SERVICE_MIN_FREE_MB` (default 4096) on
   the stack's filesystem, or the request is refused with nothing changed.
2. `.env` is backed up to `backups/env/.env-<time>` (newest 5 kept, owner and
   mode kept).
3. The service's token is written when missing (64 hex characters from the
   kernel). For sandboxes, `MANTLE_SANDBOXES_HOST_DIR` is set to
   `<data dir>/sandboxes`, host-absolute, when missing. For calls, the key
   name `MANTLE_LIVEKIT_API_KEY` and `MANTLE_CALLS_HOST` (the first of
   `MANTLE_SITE_ADDRESS`, a hostname only) are set when missing.
4. The profile is added to `COMPOSE_PROFILES`.
5. Only that service's image is pulled (for sandboxes, also the sandbox base
   image; a failure there is not fatal, the first new sandbox fetches it).
6. Only that container starts (`up -d --no-deps`). If step 3 just wrote a
   value the memory core reads (the token, or the calls key or host), the app
   containers are recreated once so they carry it; a normal roll writes
   all of them in advance, so this is rare. The memory core reads those values
   from its env, not from `services.json`: without the recreate, LiveKit ran
   while the memory core had no calls host and every call answered "off".
7. The updater waits up to `MANTLE_SERVICE_HEALTH_TIMEOUT_S` (default 180)
   for the container to report healthy.

Any failure in steps 3 to 7 puts `.env` back from the backup and stops the
container again. Settings > Services shows the reason and the log.

### Switching off

1. `.env` is backed up.
2. Sandboxes only: running sandbox containers (label `mantle.sandbox=true`)
   are stopped. Never removed.
3. The service container is stopped and removed (the container, not its
   data: neither service keeps data in its container).
4. The profile is dropped from `COMPOSE_PROFILES`.

If a stop fails, `.env` is left as it was and Settings > Services says so.

## Tokens are provisioned in advance

A roll writes `SANDBOXD_TOKEN` into `.env` when it is missing, whether or not
the service is on (`ensure_service_tokens`), and the parser's `PARSER_TOKEN`
on a compose that runs the parser (`ensure_parser_token`), and
`scripts/install.sh` does the same on install. A token alone is inert: the
profile decides what runs, and the memory core reads the profile. Having the token
in the app containers' env from the start is what lets a later switch start
one container instead of restarting the memory core. A token is never rotated.

The updater provisions tokens only on a compose whose app services mount
`/signal` read-only, because a memory core older than that reads "token set" as
"on". Rolling such a box back to an older release after its tokens exist
shows the off services as red ("not answering") pills; nothing else changes.

## Small boxes

On a box with 6 GB of memory or less, or the 4 GB core shape
(`docker-compose.core.yml`), the switch stays available and Settings > Services
shows a clear memory warning first. The admin decides.

## Files

| file                           | written by | what                                                                                                                          |
| ------------------------------ | ---------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `/signal/services.json`        | updater    | profiles, per-service token presence (never the value), container state and health, host memory, free disk, core shape, verbs |
| `/signal/service-request.json` | web        | the pending switch: `{service, enable, requested_at}`                                                                         |
| `/signal/service-status.json`  | updater    | `{phase, service, enable, started_at, finished_at, ok, error}`; phases `pulling`, `starting`, `stopping`, `done`, `error`     |
| `/signal/service.log`          | updater    | the last switch's output                                                                                                      |

Tests: `scripts/test-deploy-scripts.sh` (every updater input path: the
whitelist, on, off, each failure, the poll loop; also run inside the
`docker:28-cli` image), `server/web/lib/services.test.ts`,
`packages/config/src/services.test.ts`.
