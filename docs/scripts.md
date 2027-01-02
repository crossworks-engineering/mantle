# Scripts

Every executable in the repo that isn't application code: the dev-stack
bring-up, the backup/restore pair, the installer, the maintenance and backfill
runners, the code generators, the git hooks and CI, plus the raw
`docker compose` commands those wrappers sit on ([§2](#2-docker-and-compose)).

The rule of thumb for **where a thing lives**:

| Location                  | What lives there                                                                                                      | How you run it                                                     |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `scripts/`                | Repo- and host-level operations, dev stack, worktrees, DB dump/restore, install/uninstall, version bump, fleet status | `bash scripts/<name>.sh`, mostly wrapped by a root `package.json` alias    |
| `server/web/scripts/*.ts` | Everything that talks to **the memory core's data**: seeds, backfills, evals, repairs                                 | `bun run maintain <slug>` (preferred) or `bun run --cwd server/web <alias>` |
| `packages/*/…`            | Package-scoped tooling, migrations, the theme generator, the mini-app runtime build                                   | `bun run --cwd packages/<pkg> <alias>`, some re-exported at the root     |
| `e2e/scripts/`            | The hermetic end-to-end stack                                                                                         | `bun run e2e`                                                         |
| `infra/updater/`          | Ships **inside the image**: the in-app update sidecar                                                                 | never invoked by hand                                              |
| `scripts/git-hooks/`      | `commit-msg` + `pre-push` gates                                                                                       | `git config core.hooksPath scripts/git-hooks`, once per clone      |

Two conventions hold almost everywhere:

- **Scripts carry their own docs.** Every script opens with a comment block
  stating what it does, why it exists, and its usage. That header is the source
  of truth; this page is the map.
- **Destructive scripts ask first, and read the terminal.** `reset.sh`,
  `uninstall.sh --purge` and the installer prompt via `/dev/tty` rather than
  stdin, so a piped `curl … | bash` can't silently answer its own confirmations.

---

## 1. Daily development

### `bun run start` → `scripts/up.sh`

The canonical bring-up. Idempotent, safe on a clean machine or an already-running
stack:

1. checks the Docker daemon,
2. checks `server/web/.env.local` exists (and prints the exact `cp .env.example …`
   fix if not),
3. `docker compose -f docker-compose.dev.yml up -d --wait` (postgres + rustfs +
   the PDF browser; an existing `data/minio` is copied to `data/rustfs` once, on first
   start),
4. ensures the `mantle` bucket (`bun run --cwd packages/storage objectstore:ensure`),
5. `bun run --cwd packages/db migrate`,
6. `bun run --cwd server/web pgboss:init`, creates the `pgboss` schema _before_ the
   workers race each other to create it on a fresh DB,
7. `exec bun run dev`.

It also refuses to continue if it finds the pre-2026-07 dev containers (compose
project `mantle`, container `mantle_pg` publishing `127.0.0.1:54323`), which
would hold the ports the current `mantle-dev` project needs.

```bash
bun run start
```

### `bun run dev` and the preflight

`bun run dev` runs eleven processes under `concurrently`, web, client, api, mcp,
and the email / telegram / files / docs / events / maintenance / runs workers.
Its `predev` hook is `scripts/preflight-dev.sh`, which fails fast with an
actionable message instead of a `ECONNREFUSED 127.0.0.1:54323` stack trace 30
seconds into boot. It checks, in order: Docker running → `mantle_dev_pg` up and
healthy → Postgres accepting connections → the `pgboss` schema present. Silent
on success.

Individual processes have their own aliases: `dev:web`, `dev:api`, `dev:mcp`,
`dev:client`, `dev:worker`, `dev:telegram`, `dev:files`, `dev:docs`,
`dev:events`.

### `bun run dev:fe` → the jackdaw dev server

Frontend-only development: runs `jackdaw` against a **deployed** memory core, no
Docker, no Postgres, no workers. Reads `jackdaw/.env.detached.local` for
`MANTLE_REMOTE`, migrates the pre-carve `server/web/.env.detached.local` if it
finds one, and execs `next dev` with `MANTLE_SERVER_ORIGIN` pointed at the
remote. Extra args pass through (`bun run dev:fe --port 3001`).

The remote must CORS-allowlist the dev origin (`MANTLE_API_CORS_ORIGINS`; the
wildcard is never honoured on `/api/auth`). **Mutations are live against that
memory core**, point it at a test box, not prod. Setup and troubleshooting:
db-less-dev.md in the jackdaw repo (moved with the frontend).

### `bun run reset` → `scripts/reset.sh`

"Start over." Requires typing `wipe` to confirm, then: takes a best-effort
backup via `db-dump.sh`, `docker compose down -v`, deletes the bind-mounted
`$MANTLE_DATA_DIR/{postgres,rustfs,minio}` (from inside an Alpine container, since
Postgres' files are container-uid-owned on Linux), comments out the now-stale
`ALLOWED_USER_ID` in `.env.local` so the next signup becomes owner, then execs
`up.sh`.

Keeps: `.env.local`, `MANTLE_FILES_ROOT`, production containers and data, the
source tree.

### Infra-only aliases

`bun run infra:up` / `infra:down` / `infra:logs` / `infra:psql` operate on
`docker-compose.dev.yml` directly, without the app processes. `bun run stop` /
`bun run down` bring the dev stack down.

---

## 2. Docker and compose

The aliases above are thin wrappers over `docker compose`. When something
is wedged, or you need one service rather than the stack, you drop to these.

### The four compose projects

Each compose file pins its project with a `name:` key, so the project is the
same no matter which directory you run it from:

| File                           | Project         | Containers                                                                                                           | What it is                                                                                     |
| ------------------------------ | --------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `docker-compose.dev.yml`       | `mantle-dev`    | `mantle_dev_pg`, `mantle_dev_objectstore`, `mantle_dev_browser` (the parser runs on the host under `bun run dev`)       | Local dev **infra only**: the app runs on your host under `bun run dev`                           |
| `docker-compose.yml`           | `mantle`        | `mantle_pg`, `mantle_objectstore`, `mantle_parser`, `mantle_web`, `mantle_api`, `mantle_caddy`, `mantle_worker_*`, … | The deployed backend: ~25 services, most of them the _same_ image differing only by `command:` |
| `docker-compose.client.yml`    | `mantle-client` | `mantle_client_web`, `mantle_client_caddy`                                                                           | The zero-secret owner UI (split out at v0.200)                                                 |
| `e2e/stack/docker-compose.yml` | `mantle-e2e`    | `mantle_e2e_pg`, `mantle_e2e_minio`, `mantle_e2e_browser`                                                            | Throwaway stack for the Playwright suite                                                       |

> **`-p` does not isolate a second stack.** Every service sets an explicit
> `container_name:`, so running the same file under a different project name
> collides on those names rather than creating a parallel stack. Dev and prod
> can coexist on one host only because they use _different_ container names.

### Dev stack (`docker-compose.dev.yml`)

```bash
bun run infra:up                                    # up -d --wait
bun run infra:down                                  # stop + remove
bun run infra:logs                                  # follow all services
bun run infra:psql                                  # psql inside the container
```

The equivalents, plus what has no alias:

```bash
docker compose -f docker-compose.dev.yml ps
docker compose -f docker-compose.dev.yml restart postgres
docker compose -f docker-compose.dev.yml logs -f --tail=100 objectstore
docker compose -f docker-compose.dev.yml stop                    # keep containers
docker compose -f docker-compose.dev.yml start                   # bring them back
docker compose -f docker-compose.dev.yml down -v                 # + named volumes
```

Ports (all bound to `127.0.0.1`): Postgres `54323`, RustFS `9000` (S3 API) and
`9001` (console), headless Chromium `9222`; the parser, on the host under
`bun run dev`, listens on `8095`.

`down -v` is safe for data: since v0.103 Postgres and the object store are **bind mounts**
under `MANTLE_DATA_DIR`, not named volumes, which is exactly why `reset.sh` has
to delete those directories explicitly.

### Deployed stack (`docker-compose.yml`)

Run from the stack dir (`~/mantle`), where `.env` lives:

```bash
docker compose pull                              # fetch the configured tag
docker compose up -d --wait                      # start / converge, wait for health
docker compose ps                                # state + health of every service
docker compose logs -f --tail=200 web            # follow one service
docker compose restart worker_files              # restart one service
docker compose down                              # stop the stack (data untouched)
docker compose up -d --remove-orphans            # converge after a compose change
```

Root aliases exist for the common three: `bun run prod:up`, `bun run prod:down`,
`bun run prod:logs`.

Useful specifics:

```bash
docker compose up -d --force-recreate web        # recreate one service
docker compose run --rm migrate                  # re-run migrations by hand
docker compose exec postgres psql -U postgres -d postgres
docker compose exec web sh                       # shell in the app container
docker compose config                            # the merged file, overrides applied
docker compose --profile local-embedder up -d    # one-off profile activation
```

Ports: Caddy publishes `${MANTLE_BIND_ADDR:-0.0.0.0}` on `${MANTLE_HTTP_PORT:-80}`
and `${MANTLE_HTTPS_PORT:-443}` (TCP + UDP for HTTP/3); the app itself is
reachable only on `127.0.0.1:${MANTLE_WEB_DEBUG_PORT:-3000}`
for debugging. Postgres and the object store publish **nothing**: which is why
`prod-db-tunnel.sh` resolves container IPs instead of a host port.

`migrate` (migrations + `pgboss:init` + API provisioning + creating the
object-store bucket if it is missing) and `ollama_pull` are **one-shots**: `exited (0)` is success, not a failure, which
is why `sanity.sh` treats them separately.

Two services are opt-in via `COMPOSE_PROFILES` in `.env` (set by
`scripts/install.sh --local-embedder` / `--sandboxes`, so every later
`pull`/`up` (including the updater's) keeps them):

| Profile          | Brings up                                                                           |
| ---------------- | ----------------------------------------------------------------------------------- |
| `local-embedder` | `ollama` + the `ollama_pull` one-shot (EmbeddingGemma)                              |
| `sandboxes`      | `sandboxd` and the isolated `mantle_sandbox` / `mantle_sandbox_restricted` networks |

### Client stack (`docker-compose.client.yml`)

A separate project, so it needs both flags, `--project-directory .` makes it
read the same `.env`:

```bash
docker compose -f docker-compose.client.yml --project-directory . pull
docker compose -f docker-compose.client.yml --project-directory . up -d --wait
docker compose -f docker-compose.client.yml --project-directory . logs -f
docker compose -f docker-compose.client.yml down
```

Forgetting it is a real failure mode: the backend updates, the owner UI silently
stays on the old image. `sanity.sh` folds this project in for that reason.

### Health, disk and cleanup

```bash
bash scripts/sanity.sh                           # the verdict, not the raw list
docker ps --format '{{.Names}}\t{{.Status}}\t{{.Ports}}'
docker stats --no-stream                         # live CPU / memory per container
docker inspect --format '{{json .State.Health}}' mantle_web | jq
docker system df                                 # where the disk went
docker image prune -f                            # reclaim superseded image layers
```

`autoheal` restarts any container that opts in with `autoheal=true` and goes
unhealthy, but nothing restarts autoheal itself (that would be circular), so an
unhealthy `mantle_autoheal` in `docker ps` means **you** are the actuator.

Log growth is capped at 3×10 MB per container by a shared `logging:` anchor,
Docker's default `json-file` driver is unbounded, and a crash-looping worker
filling the disk takes Postgres, and the memory core, down with it.

Safe to prune: images. **Not** something to reach for: `docker volume prune`,
it won't touch your data (it's all bind-mounted under `MANTLE_DATA_DIR`,
including Caddy's ACME certs, deliberately, so redeploys never risk a Let's
Encrypt rate limit), but the one named volume in the prod stack is a live
tailscaled IPC socket.

### Before starting anything

Never start a second instance, another session, another worktree, or a stale
watcher may already be serving:

```bash
docker ps --format '{{.Names}}\t{{.Status}}\t{{.Ports}}'; lsof -iTCP -sTCP:LISTEN -P -n | grep -E ':(3000|3100|3900|54323)'
```

On Linux the second half is `ss -ltnp | grep -E ':(3000|3100|3900|54323)'`.

---

## 3. Worktrees

Parallel sessions must not share the original checkout, see the
[repo guidance](../CLAUDE.md#worktrees-are-the-default-for-parallel-work) for
why (branch switched under another session, intermingled edits, a shared
`node_modules` breaking imports).

### `scripts/new-worktree.sh <name> [base]`

Forks a branch, adds the worktree under the **original clone's**
`.claude/worktrees/<slug>` (resolved via `git rev-parse --git-common-dir`, so it
works from inside another worktree), copies `.env.local`, and runs `bun install`
(from Bun's shared cache, seconds).

Name handling: `remote-mcp` → branch `feat/remote-mcp`; pass a `kind/slug` like
`fix/login` to set the prefix yourself. Base defaults to `main`. Refuses if the
directory or branch already exists.

```bash
scripts/new-worktree.sh remote-mcp
```

### `scripts/rm-worktree.sh <slug> [-f] [--drop-viewer-logins]`

Removes the worktree, **keeps the branch** (delete it separately once merged).
Refuses when the tree is dirty unless you pass `-f`.

`--drop-viewer-logins` also drops a throwaway memory core's per-database logins
(`bun run --cwd packages/db drop-viewer-logins <database>`): with
`MANTLE_VIEWER_ROLES_PER_DATABASE=1` those `mantle_view_<level>_<database>`
roles are cluster objects and would outlive it. Only on request, and never
for the integrator's own database: `new-worktree.sh` copies its `.env.local`,
so a worktree points at the live memory core unless you changed it. It leaves the
database itself alone. Tests: `bash scripts/test-rm-worktree.sh`.

---

## 4. Database: dump, restore, tunnel

### `bun run db:dump` → `scripts/db-dump.sh`

Backs up **all four parts** of a running stack's state into `./backups`:

| Output                      | What                                                      | Restore with                                    |
| --------------------------- | --------------------------------------------------------- | ----------------------------------------------- |
| `mantle-<ts>.dump`          | Postgres (`pg_dump -Fc --no-owner`)                       | `scripts/db-restore.sh`                         |
| `mantle-app-dbs-<ts>.tgz`   | per-app SQLite (`/apps` databases)                        | `scripts/app-dbs-restore.sh`                    |
| `mantle-table-dbs-<ts>.tgz` | file-backed table workbooks (`TABLE_DB_DIR`)              | untar into `$MANTLE_DATA_DIR/table-dbs`         |
| `mantle-spaces-<ts>.tgz`    | members' personal-space file bytes (`MANTLE_SPACES_ROOT`) | `scripts/db-restore.sh` (same step as the dump) |

The scheduled backup (`/settings/backups`) writes the same `mantle-spaces-<ts>.tgz`
next to its dump.

The SQLite halves live on a **separate volume from Postgres**, so `pg_dump`
alone would silently miss them. They're snapshotted with `VACUUM INTO` inside
the app container (consistent under concurrent writes) and tarred to the host.
Failures there are loud but non-fatal; a hiccup must not invalidate the
Postgres dump, and must never be silent.

Container autodetection: `mantle_dev_pg` on dev machines, `mantle_pg` on
deployed boxes; it **refuses to guess** when both are running. Override with
`MANTLE_PG_CONTAINER` / `MANTLE_APP_CONTAINER`.

### `bun run db:restore <dump>` → `scripts/db-restore.sh`

The standard way to move a memory core to a new machine. Order matters:

```bash
docker compose pull
docker compose up -d postgres --wait
scripts/db-restore.sh backups/mantle-<ts>.dump
docker compose up -d --wait              # migrate is now a no-op
```

The memory core id (migration 0226) comes back with the dump: a plain restore is the
SAME memory core (its own backup, a roll back, a move that replaces the old box)
and keeps it. A NEW memory core made from another memory core's dump, one that will run
beside it (dev data seeded into a new prod box, one generated dump seeded
onto several boxes), takes `--new-brain`:
`scripts/db-restore.sh --new-brain <dump>` gives it an id of its own, so a
phone holding logins on both can tell them apart
(docs/mobile-companion-backend.md, "Push routing on a device with several
logins").

The script drops the init-made `postgres` database and restores into a
pristine one, so `pg_restore` should print no error (a dump from before
migration 0212 prints one, for a trigger the script then makes itself). It
does not trust the exit code alone: it checks the logins, the role CHECK, the viewer policies
and every trigger the dump lists (exit 2 when one is missing), and exits 3
at its end when `pg_restore` reported an error it cannot explain
([`backups.md`](./backups.md)). It **refuses to restore over a populated
memory core**. It then puts the
members' personal-space files back: when `mantle-spaces-<ts>.tgz` with the
dump's timestamp sits next to the dump, it is untarred into
`$MANTLE_DATA_DIR/spaces` (read from the environment or `.env`, default
`./data`), only while that folder is empty. `MANTLE_SPACES_ARCHIVE=<tgz>` names
another archive. Don't forget the other file bytes: rsync
`$MANTLE_DATA_DIR/{files,rustfs}` across too.

### `scripts/app-dbs-restore.sh <tgz>`

Extracts per-app SQLite snapshots into the container's `APP_DB_DIR`
(`/data/app-dbs`), exactly the `<owner>/<app>.sqlite` paths the `app_databases`
registry rows point at. Restore Postgres **first** (the registry rows must
exist), then `docker compose up -d --wait`, then this, with apps idle.

### `bun run db:tunnel` / `db:tunnel:down` → `scripts/prod-db-tunnel.sh [up|down|status]`

SSH-forwards a remote Mantle's **data plane** (Postgres _and_ the object store) to local
ports, so a local dev server runs as a thin client over the deployed memory core
([remote-db-dev.md](./remote-db-dev.md)). Those containers publish no host
ports, so the script resolves their container IPs over SSH **every run** (they
change when a container is recreated). Both forwards ride one SSH connection, so
`down` drops them together.

Config via env: `PROD_SSH_HOST` (default `mantle-prod`), `MANTLE_PG_CONTAINER`,
`MANTLE_OBJECTSTORE_CONTAINER` (default `mantle_objectstore`; the old
`MANTLE_MINIO_CONTAINER` is still honoured), `PROD_DB_LOCAL_PORT` (55432),
`PROD_S3_LOCAL_PORT` (9100). Holds no secrets, DB password and S3 keys stay in `.env.local`.

### `bun run tailscale:serve` → `scripts/prod-tailscale-serve.sh [up|status|reset]`

The tunnel-free alternative: `tailscale serve --tcp` on the remote node
publishes Postgres (5432) and the object store (9000) on the tailnet by MagicDNS. Same
container-IP re-resolution problem, same solution, re-run `up` after a redeploy
if the endpoints stop answering. **This is a standing exposure** to every device
on your tailnet (scope with ACLs); `reset` removes it.

---

## 5. Install, update, uninstall

### `install.sh` (repo root): the one-liner

The public bootstrap, fetched over `curl`. It only: checks docker + the compose
plugin, downloads the deploy bundle (compose file, `.env.prod.example`,
`infra/caddy`, `infra/postgres/init`, the db + install scripts), delegates to
`scripts/install.sh`, and prints where to sign up.

```bash
curl -fsSL https://raw.githubusercontent.com/crossworks-engineering/mantle/main/install.sh | bash
```

Env options: `MANTLE_HOME` (install dir), `MANTLE_DOMAIN` (auto-HTTPS),
`MANTLE_CHANNEL` (git ref, a release tag pins compose+infra to that release),
`MANTLE_REPO_RAW` (forks/CI), `MANTLE_SKIP_START` (scaffold without launching).

> `VAR=x curl … | bash` does **not** reach the bash on the right of the pipe.
> Export first, or use `bash -c "$(curl -fsSL …)"`.

### `scripts/install.sh`: the configurator

The real installer, and the only thing that writes `.env`. Idempotent and safe
to re-run: it generates only the secrets that are **missing**, so a re-run never
rotates `MANTLE_MASTER_KEY` and orphans your sealed secrets. It asks how the
memory core should be reached and settles every consequence (listen address, origins,
what to open at the end) in one place; for a domain it proves DNS points _here_
before enabling TLS, so a typo costs nothing instead of burning Let's Encrypt's
issuance limit. It checks disk, memory and ports before the ~2 GB pull, and ends
on the sanity check's verdict, exiting non-zero when it fails rather than
printing "complete" over a broken install.

Key flags (`--help` for the full list):

| Flag                                         | Effect                                                                                                |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `--domain <host>`                            | HTTPS via Caddy/Let's Encrypt                                                                         |
| `--localhost`                                | loopback only, HTTP on `127.0.0.1:80`                                                                 |
| `--lan` (`--no-domain`)                      | HTTP on `:80`, reachable on the network                                                               |
| `--behind-proxy`                             | Caddy on `127.0.0.1:8080`; your nginx/apache terminates TLS. Needs `--domain`                         |
| `--data-dir` / `--stack-dir` / `--image-tag` | `MANTLE_DATA_DIR`, `MANTLE_STACK_DIR`, `MANTLE_IMAGE_TAG`                                             |
| `--local-embedder` / `--no-local-embedder`   | bundled Ollama + EmbeddingGemma (persists via `COMPOSE_PROFILES`; needs a large box)                  |
| `--sandboxes` / `--no-sandboxes`             | CLI sandboxes for the coder agent ([sandboxes.md](./sandboxes.md)); on by default for a fresh install |
| `-y`, `--skip-up`, `--sanity`/`--check`      | scripted run, write-`.env`-only, health-check-only                                                    |
| `--no-client`                                | headless: API + MCP + share pages, no owner UI; onboard with the desktop app or `scripts/onboard.sh`  |
| `--setup-code`                               | print the first-run setup code again (signup asks for it until the first account exists)              |

### `scripts/sanity.sh`: "is it actually serving?"

Inspects every container in the compose project, reports health, treats the
known one-shots (`migrate`, `ollama_pull`) as OK when they
exited cleanly, flags services that were never _created_ (a stack missing its
web container otherwise reads as "all good"), folds in the separate
`mantle-client` project (a healthy backend with no usable interface must not
pass), then confirms the app answers over HTTP. Exit 0 = all good.

Runs standalone or via `install.sh --check`. Env: `MANTLE_COMPOSE_PROJECT`
(default `mantle`, falls back to `mantle-dev`), `MANTLE_CLIENT_PROJECT`,
`MANTLE_STACK_DIR`, `MANTLE_ENV_FILE`.

### `scripts/uninstall.sh`

Two deliberately separated operations:

- **default**: removes containers, networks and named volumes. Your data dir
  and `.env` are untouched, so `scripts/install.sh` brings the same memory core
  straight back (all real state is bind-mounted; the only named volumes are a
  tailscale socket and Caddy's cert cache).
- **`--purge`**: also deletes the data directory and `.env`. That's the memory core
  **plus `MANTLE_MASTER_KEY`**, which decrypts every stored API key and mailbox
  password. No undo.

Also `--images` (frees ~4 GB), `--stack-dir`, `--data-dir`, `--dry-run`, `-y`.
Never touches the `mantle-dev` project.

### `scripts/onboard.sh`

Creates the owner and finishes first-run setup from the terminal, for a memory core
installed with `--no-client`. Runs `server/web/scripts/onboard.ts` in the web
container (`docker compose exec web ...`, from the stack dir), the wizard's own
steps in its order, resumable. Every prompt has a default. `--yes` takes them
all; `--password-file` / `--key-file` pipe the owner password and the
OpenRouter key on stdin (never argv). Other flags pass through (`--email`,
`--purpose`, `--persona`, ... see `--help`). In a checkout:
`bun run --cwd server/web onboard`. Details: [`onboarding.md`](./onboarding.md)
section 8.

### `scripts/peer-link.sh`

Links this box to another from the shell, with no password and no UI: the
fleet monitor's status link. Runs `server/web/scripts/peer-link.ts` in the
web container. `create --name <n> --url <https://...>` with `--status-only`
(the token reaches this box's status only), `--outbound-only` (the box takes
no calls from that peer) and `--watch` (`peer_status` polls it) prints
`peer_id=...` and, unless outbound-only, the token once as `token=...`;
`accept --peer <id|name>` takes the other box's create output (or its
token line) on stdin, best piped straight over ssh, or from `--token-file`
(never argv); `list` and `revoke --peer` too. In a checkout:
`bun run --cwd server/web peer-link`. Details: [`federation.md`](./federation.md),
"Status links".

### `scripts/compose-adopt.sh [--apply]`

One-time adoption of the release-owned compose contract on boxes installed
before v0.142, which have no `docker-compose.yml.release` baseline and so are
skipped by the updater ("no-baseline" in `/settings/updates`). Run from the
stack dir: it extracts the canonical compose embedded in the image the box is
configured for, diffs it, and with `--apply` saves the current file as
`docker-compose.yml.pre-adopt.<ts>` and installs the canonical as both the live
file and the baseline. Move any box-local customization into
`docker-compose.override.yml` **before** applying. Converge with
`docker compose up -d --remove-orphans`.

### `infra/updater/updater.sh`: never run by hand

The execution half of in-app updates, shipped inside the image. The web app
_detects_ a release and _requests_ the update by writing `/signal/request.json`
to a private volume; this sidecar polls for it and performs exactly one fixed
operation, `docker compose pull && up -d` for every service **except itself**
(recreating its own container mid-command would SIGKILL the rollout). It holds
the Docker socket, so the mitigations are deliberate: listens on nothing, runs
one hardcoded command, validates only the image tag, and is the official docker
CLI image. It self-refreshes into the canonical copy from the target image after
each update. Status surfaces at `/signal/{status.json,stack.json,update.log}`.

**Don't "improve" it into a general remote executor.**

### `bun run prod:build-push` → `scripts/docker-build-push.sh`

Builds and pushes the single Mantle image (every runtime service is the same
image; they differ only in the compose `command:`). Requires
`MANTLE_IMAGE_NAMESPACE`; `MANTLE_IMAGE_TAG` defaults to `latest`. Resolves the
git SHA and build time and bakes them in (shown next to the wordmark and at
`/api/version`), since `.git` isn't in the build context.

In normal operation you don't run this, a version tag push triggers
`.github/workflows/release.yml`, which builds both images multi-arch. This is
the manual path (and how you'd push from a VPS).

### `scripts/sync-test-box.sh [box]`

Rsyncs the working tree to a box running the source-run override
(`~/mantle-src` + `docker-compose.dev-src.yml`), where the dev servers
hot-reload on sync, no image build. Box-local dirs (`node_modules`, `.next`,
`.env*`, `data`) are excluded from `--delete`, so a sync never
clobbers the box's install or env. Handles root-owned regenerated files either
via passwordless sudo or a docker `chown` helper.

---

## 6. Diagnostics

### `bun run status` → `scripts/status.mjs`

Derived truth about where the repo and fleet stand, the antidote to stale
coordination notes. Prints worktrees, branches not merged into main (local and
every remote), local ahead/behind, and probes fleet boxes over HTTP and peer dev
machines over SSH.

```bash
bun run status              # human-readable
bun run status --json       # machine-readable
bun run status --no-fleet   # skip HTTP probes
bun run status --no-peers   # skip the ssh probe
bun run status --local      # pure git, no network
```

**Fleet hosts are not in the file and must never be**: this repo is public.
Point it at your own fleet with `MANTLE_FLEET="dev=https://a.example,…"` or an
untracked `.mantle-fleet.json` (see `.mantle-fleet.example.json`). Without
either, the fleet section is skipped.

What the script deliberately does _not_ carry: intent, decisions, what's
waiting on a human, why something was parked. That belongs on the dev memory core.

### `scripts/trace-node.sh [node-uuid]`

Traces one node through every layer of the memory core: the `content_store` row and
any specialised table, the `content_index` fields (summary / embedding /
entities / tsv), profile facts, graph edges, and the extractor trace trail.
Read-only. With no id it lists the 10 newest nodes. Companion doc:
[data-flow-tracing.md](./data-flow-tracing.md).

---

## 7. Memory core data: maintenance, seeds, backfills, evals

All of these live in `server/web/scripts/*.ts` and run on Bun with
`--env-file=./.env.local` (Bun ignores the flag when the file is not there).

### `bun run maintain`: the front door

One entrypoint over the maintenance task registry
(`server/web/lib/maintenance/registry.ts`), replacing a sprawl of per-script
aliases:

```bash
bun run maintain                      # list live tasks, grouped by kind
bun run maintain list --all           # include retired backfills
bun run maintain info <slug>          # flags, env, cost, notes
bun run maintain <slug> [flags…]      # run it
bun run maintain <slug> --apply       # generic --apply → the task's own live flag
```

Safety rails: live runs of model-spending tasks need `--yes`, retired backfills
need `--force-retired`, and missing `requiresEnv` vars fail before the script
spawns. Full detail (including the nightly cron and the `/settings` UI tab) in
[maintenance-runner.md](./maintenance-runner.md).

Registry kinds: **recurring hygiene** (`entities-dedupe`, `backup-app-dbs`,
`backup-table-dbs`, `traces-reap`, `turns-reap`,
`device-tokens-reap`, `app-access-log-reap`, `app-trash-purge`,
`files-staged-reap`, `actor-misses-reap`, `ui-calls-reap`, `app-export-catch-up`, and the hand-run `workspaces-check`) · **remedies** (`dedupe-edges`) · **ops**
(`re-embed`, `extract-backfill`, `rotate-master-key`, `sync-now`,
`imap-folders`, `pgboss-init`) · **retired backfills** (the rest).

### Operational scripts

| Script / alias                              | What it does                                                                                                                    |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `pgboss:init`                               | Materialises the `pgboss` schema once, before any worker starts, otherwise four queues race to create it on a fresh DB and lose |
| `re-embed`                                  | Re-embeds every stored vector after an embedding-model change (the text didn't change; the vectors are now in the wrong space)  |
| `rotate:master-key`                         | Re-seals every encrypted-at-rest column under a new key (set `MANTLE_MASTER_KEY_NEXT`, run, then promote)                       |
| `sync-now`                                  | One-shot synchronous IMAP sync of every enabled account, bypassing pg-boss                                                      |
| `imap-folders`                              | Prints every folder on every account and marks which are in scope                                                               |
| `extract:backfill`                          | Re-fires `node_ingested` for nodes with no summary/embedding                                                                    |
| `traces:reap`                               | Reaps abandoned traces for every owner (the cron-schedulable twin of the owner-scoped UI sweep)                                 |
| `actor-misses:reap`                         | Deletes actor check miss rows older than 14 days (the CLI twin of the nightly `actor-misses-reap`); dry run unless `--apply`    |
| `ui-calls:reap`                             | Deletes agent UI call rows older than 24 hours (the CLI twin of the nightly `ui-calls-reap`); dry run unless `--apply`          |
| `workspaces:check`                          | Read-only counts of what the workspace grants should never hold (grant drift, orphan grants, items without a home, and more)    |
| `system:add`                                | The System workspace's recovery: `--email <address>` adds that login to Admin (when needed) and to System; numbers only         |
| `entities:dedupe`                           | Near-duplicate entity consolidation, free, pure DB, **dry-run by default**                                                      |
| `dedupe:edges`                              | Collapses duplicate `mentioned_in` edges from before the extractor became idempotent                                            |
| `apps:push`                                 | Pushes a local directory of mini-app source in, builds it, optionally publishes, the headless twin of `/api/apps/import`        |
| `backup-app-dbs.ts` / `backup-table-dbs.ts` | `VACUUM INTO` snapshots; run **inside** the container by `db-dump.sh`, not by hand                                              |

**`rotate:master-key` and the image checks.** The answers `circuit_verify` keeps
on a drawing's file row (`data.drawingChecks`) are sealed (an HMAC) under a key
derived from the master key, and the rotation does not re-seal them. While a new
key is staged in `MANTLE_MASTER_KEY_NEXT`, new answers are sealed under it and a
seal under either key is accepted, so answers checked during the rotation survive
the promotion. Answers sealed only under the old key stop applying once it is
dropped: `circuit_trace` shows those guesses as GUESS again and says the answers
carry no seal of the current or staged key, and the next `circuit_verify` asks
them again (spending the vision key). A rotated-out key is never kept to vouch
for them.

### Seeds

`seed:*` aliases seed agents, skills and tool groups onto an **existing** memory core.
Fresh installs get all of this from the system manifest via onboarding; these
are the backfill path for boxes that predate a feature. The manifest is the
single source of truth; most seed scripts are thin `applyManifest` wrappers
([system-integrity.md](./system-integrity.md)).

Agents: `seed:remy` (recall), `seed:researcher` (web search), `seed:reader`
(URL reading), `seed:docs` (indexed documentation), `seed:pages`, `seed:tables`,
`seed:toolsmith` (API integrations), `seed:appsmith` (mini-apps), `seed:coder`
(terminal access).
Skills/config: `seed:tables-skill`, `seed:rich-writing`, `seed:tool-groups`,
`seed:location`, `seed:telegram`, `seed:heartbeat-demo`. (`seed:brain-health`
was retired in v0.232.26 — the `brain_health` heartbeat now ships in the system
manifest and installs via reconcile, so there is nothing to run by hand.)

### Backfills and one-off repairs

Historical, mostly retired, reachable through `bun run maintain … --force-retired`,
which is the point: they're recorded rather than deleted, so the "why did this
row look like that" question has an answer. Includes `relations-backfill`,
`regenerate-digests`, `backfill:digest-embeddings`, `backfill:block-ids`,
`backfill:conversation`, `backfill:email-salience`, `classify:backfill`,
`widen:content-hits`, `purge:noncontact`, `merge-part-tables`,
`retire-table-blobs`, and `bun run backfill:rfc-msg-id` (in `packages/email`).

### Evals

| Alias                            | Question it answers                                                                                                                                                 |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run --cwd server/web eval:recall` | "Is the librarian any good?", a gold set of (query → expected node) run through the real retrieval code, scored recall@k + MRR ([recall-eval.md](./recall-eval.md)) |
| `bun run --cwd server/web eval:runs`   | "Is the judge any good?", the runner-queue audit step, the quality gate of the whole runner                                                                         |

Case files live in `server/web/scripts/eval/`.

---

## 8. Code generation

These write files that are committed or built; you rarely invoke them directly
because they're wired into `predev` / `prebuild` / `pretypecheck`.

| Script                                        | Emits                                                                                                                                                                       | Wired into                                                                                            |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `server/web/scripts/gen-route-manifest.ts`    | `server/web/server/route-manifest.gen.ts` from the `app/**/route.ts` tree, the bridge from Next's file-per-route convention to Hono                                         | `predev`, `build`, `pretypecheck`, the tests' setup (`scripts/test-global-setup.ts`)                    |
| `server/web/scripts/build-share-runtime.ts`   | `public/share-runtime/`, CSS + JS for the server-rendered `/s` share pages and `/print`                                                                                     | `predev`, `build`                                                                                     |
| `packages/app-build/scripts/build-runtime.ts` | the shared mini-app runtime into each app's `public/app-runtime/`                                                                                                           | `predev`/`prebuild` in both `server/web` and `jackdaw`                                                |
| `packages/share-ui/themes/generate.mjs`       | `styles/themes.css` + the picker registry from `seeds.mjs`                                                                                                                  | `bun run themes:build`; `--check` fails on drift (CI), `--report` prints per-token ΔE against a baseline |
| `scripts/generate-notices.mjs`                | `THIRD-PARTY-NOTICES.md` from the production dependency tree, with verbatim license texts                                                                                   | `bun run licenses:notices`, re-run after any dependency change                                           |
| `scripts/readme-stats.mjs`                    | the **By the numbers** block in `README.md` (between the `<!-- stats:start -->` markers), LOC, test cases, migrations, manifest counts, commit cadence, the LOC-by-area pie | `bun run readme:stats`; auto-run by `version:bump`, so every `release:` commit carries fresh numbers     |

**Never hand-edit theme colours**: `themes.css` is generated. See
[themes.md](./themes.md).

---

## 9. Release

### `bun run version:bump <patch|minor|major|x.y.z>` → `scripts/bump-version.mjs`

The root `package.json` `version` is the single source of truth;
`server/web` and `jackdaw` are kept in lockstep so they never drift.
`patch`/`minor`/`major` operate on the numeric core and **drop** any
pre-release tag, pass it back explicitly (`0.20.0-alpha`) to keep it.

```bash
bun run version:bump patch
git commit -am "release: v<new>" && git tag v<new>
```

Bump before every merge to main so the version climbs. See
[versioning.md](./versioning.md).

It also regenerates the README's counted stats block
(`scripts/readme-stats.mjs`, §8), `merge-branch.sh` stages `README.md` with the
version files, so the numbers ride along in the same `release:` commit. A stats
failure warns and never blocks the bump; run `bun run readme:stats` by hand if it
does, and `bun run readme:stats --check` to see whether the block is stale.

### `scripts/merge-branch.sh <branch> [patch|minor|major|x.y.z]`

Lands a finished branch from any worktree, in the integrator clone: the
migration check, an ff-only merge, then the version bump as its own
`release:` commit on main ([versioning.md](./versioning.md)). The check
prints the next free migration number and refuses a branch whose new
migration's number or journal `when` is at or below main's last; nothing is
merged on a refusal. Tests: `bash scripts/test-merge-branch.sh` (a throwaway
integrator repo, a stub bump).

### `scripts/tag-release.sh [--no-push] [--no-verify]`

Run in the integrator after `scripts/merge-branch.sh`. It asserts main's tip is
the `release: vX.Y.Z` commit (and not behind origin), runs `bun run verify` on that
tree, tags only if it passed, then pushes main and the tag in one
`git push --atomic --no-verify` and asks origin with `git ls-remote` whether
both landed at HEAD. If either is missing it exits non-zero and names it.

HEAD is read once, before the checks, and every later step names that SHA: the
tag is made at it and the push sends `<sha>:refs/heads/main`, never `main` by
name. If another session lands a commit on main while the verify runs, HEAD no
longer matches and the script refuses (NOT tagged, NOT pushed), so a commit
that skipped the verify can never ride the release push.

The push skips the pre-push hook on purpose: the hook would rerun the same
verify inside `git push`, holding the connection to GitHub idle for minutes;
GitHub closes it, and git dies of SIGPIPE (exit 141) with one ssh line as its
only output. That is how v0.300.50 and v0.300.58 were tagged and never pushed. A rerun after a push
that did not land resumes it (a tag already at HEAD is pushed again; a tag
anywhere else is refused). A resume trusts any tag already at HEAD, even one
made by hand without a verify; if you did not make it with this script,
`git tag -d` it and rerun. `--no-verify` skips the verify when the gates
already ran on this exact commit; CI still runs on the tag.

Origin's tag is compared with the local tag's own object id, so a hand-made
annotated tag is judged right. When `git ls-remote` itself fails the script says the state is
unknown and shows its error rather than calling the refs missing; when origin's
main has moved on (the atomic push refused as non-fast-forward) it says to
`git tag -d vX.Y.Z` before integrating and rerunning. The jackdaw repo has the
same script and harness; change both together. Tests:
`bash scripts/test-tag-release.sh` (a local bare repo as origin, no GitHub).

### `bun run verify` and the git hooks

`bun run verify` = `typecheck` (all packages) + `lint` + `format:check` + `docs:check` + `arch:check` +
`boot:smoke` + the test lanes (`scripts/test.ts`, on `bun test`; the lanes are in
`scripts/test-lanes.ts`).
It's what CI runs and what the pre-push hook runs.

```bash
git config core.hooksPath scripts/git-hooks   # once per clone/worktree
```

That one setting enables both hooks in `scripts/git-hooks/`:

- **`commit-msg`**: strips `Co-Authored-By: Claude …` and
  `🤖 Generated with [Claude Code]` trailers. The repo is public and these
  commits are Jason's work; GitHub renders those trailers as a real co-author on
  the commit and in the contributors graph. Anchored fixed-string matches, so a
  commit body that legitimately discusses Claude is untouched. Write messages
  without the trailers anyway; the hook is the backstop, not the rule.
- **`pre-push`**: runs `bun run verify` before a push. Bypass with `--no-verify`.

They live under `scripts/` rather than `.git/hooks/` so they're versioned and
survive fresh worktrees.

### `bun run pins:update`

A new tool or a new route moves 16 or more record files: the tools lists, the
MCP calls, the route rows, the guard sweep and the others that
`scripts/pins-update.ts` names. Each had its own step. This command runs them
in order, in about 30 seconds:

1. the route manifest (`bun run --cwd server/web route-manifest`);
2. the record tests with `-u` (the list `RECORDS` in the script);
3. `bun run arch:check`.

Then it lists the records that differ from the last commit. Read each diff
before you commit: the diff is the review. A new tool or route adds lines. A
line that changed or went is a changed answer.

It only adds. It writes no record that holds a decision:

- A baseline recorded on main before a move (a test's own `*_RECORD` switch)
  is never recorded again: that would drop the proof. The body sweep, the
  rate sweep and the risk classes get the lines they do not hold yet, and
  keep every line they hold (`MANTLE_PINS_UPDATE=1`, which the command sets).
  The two sweeps put the new cells under one dated line: say there what
  added them.
- A record test that still fails holds a row to an older answer, or a row is
  gone. Name that change in the test, as before.
- `scripts/arch-scoreboard.pins.json` is not written. Lower a pin that went
  down, and raise one with its reason in `_notes`, by hand.
- `server/web/lib/auth/route-mcp-ledger.json` is written by hand: the tool of
  each new route, or the reason it has none.

`packages/db/src/access-snapshot.db.test.ts` needs a database. Without
`MANTLE_TEST_DATABASE_URL` it skips, and the run says so.

The command exits 1 when a record test or the scoreboard check failed. Then
run `bun run verify`.

### CI

| Workflow                            | Trigger                                    | What                                                                                                                                                                                                                                                 |
| ----------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.github/workflows/build-check.yml` | push to `feat/**` or `main`, PRs to `main` | typecheck + lint + format + tests + the **production build** (the webpack/edge-runtime gate the type check and the tests miss). No object store; a throwaway Postgres for the database tests only. Does not build images.                                       |
| `.github/workflows/nightly-test.yml` | each day at 18:17 UTC on `main` (GitHub can start it hours late), by hand, PRs that change the file | the whole runtime-role lane (`bun run test:runtime-role`): every database suite with the app's pools on the runtime role, as a box runs. On GitHub's machines. A night that is not green opens one issue; the first green night closes it. |
| `.github/workflows/release.yml`     | push of a `v*` tag                         | builds `mantle-server` + `mantle-client` for amd64 and arm64 on native runners in parallel, merges digests into multi-arch manifests on Docker Hub, and cuts a GitHub Release carrying the deploy bundle so compose and image are versioned together |

Release needs the `DOCKERHUB_USERNAME` / `DOCKERHUB_TOKEN` repo secrets.

**Where build-check runs.** Pull requests always run on GitHub's machines.
Our own pushes can run on a workstation instead, which has more cores, so the
tests finish sooner. The repo variable `CI_SELF_HOSTED` switches it: `on`
sends every push to main or `feat/**` to the workstation runner, `off` sends
it back. GitHub does not fall back by itself, so switch it off while the
workstation is down. Set-up and the runner loop: `infra/ci-runner/README.md`.

**The release guard reuses a green build-check.** `release.yml` first looks
for a build-check run of the tagged commit from a push. A pass skips its own
gate steps (about 30 minutes). A failure stops the release before anything is
built. A run still going is waited for, up to 100 minutes. With no finished
run, or one cancelled, the guard runs the gate itself, so a release never
passes without a test run. The check that the tag matches the version always
runs.

**Database tests on CI.** Every `*.db.test.ts` skips without its database
URL (`MANTLE_TEST_DATABASE_URL`, `RUNS_TEST_DATABASE_URL`). On CI (`CI`
set) the tests' global setup (`scripts/test-global-setup.ts`, via
`packages/db/src/test-env-guard.ts`) fails the whole run when one is
missing, so a job cannot report green with them skipped. A local run
without them still skips them.

**Public routes that read a session.** The role sweeps
(`server/web/server/role-sweep.test.ts`, `member-sweep.test.ts`) drive every
manifest route with a signed session, but a public route has no gate in
front of it. Each public route that reads the caller's session itself
(under `/api/auth`, `/api/oauth`, the print pages) is listed with an answer
per role in `server/web/server/public-session-routes.ts`, and the sweeps
drive each one. A completeness test reads the source of every other public
route and fails when one calls a session reader: add any new one to that
list, with its answers.

---

## 10. End-to-end tests

### `bun run e2e` → `e2e/scripts/run-local.sh`

Boots a hermetic stack, runs Playwright, tears down. Throwaway pg/minio/browser
on non-default ports, the web app on `:3900` and the client on `:3901`, and a
**fresh owner created through real signup + onboarding** by the suite's
global-setup. Env is set explicitly so `server/web/.env.local`, which `next dev`
always loads, and which may point at a real memory core, can't leak in.

```bash
bun run e2e          # full cycle: up → migrate → web → test → down
e2e/scripts/run-local.sh up     # infra + migrations + web, for iterating
e2e/scripts/run-local.sh test   # run the suite against an up'd stack
e2e/scripts/run-local.sh down   # stop web + wipe the stack
```

`bun run e2e:same` / `bun run e2e:split` run the same-origin and split-origin
Playwright projects against an already-running stack.

---

## 11. Adding a script

- **Put it where its blast radius is.** Host/repo operations go in `scripts/`;
  anything that reads or writes memory core data goes in `server/web/scripts/` and
  gets a registry entry so `bun run maintain` can find it.
- **Register it, don't alias it.** New data scripts belong in
  `lib/maintenance/registry.ts` (with `kind`, cost, `requiresEnv`, and a dry-run
  or apply flag) rather than as another `package.json` line.
- **Write the header block.** What it does, _why it exists_, usage, and the trap
  that bit you. Every script here does; it's the reason this page can be a map
  instead of a manual.
- **Default to safe.** Dry-run by default for anything that mutates in bulk;
  confirm destructive actions from `/dev/tty`; make re-runs idempotent.
- **Autodetect the container, refuse to guess.** The `mantle_pg` /
  `mantle_dev_pg` pick-or-refuse helper in `db-dump.sh` is the pattern.
- **No hostnames, IPs or client names.** The repo is public, take them from env
  or an untracked config, the way `status.mjs` does.
