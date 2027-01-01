# Deploying Mantle to production (Docker Hub → VPS)

The production stack is `docker-compose.yml` plus `docker-compose.client.yml`:
published images, a migrate gate, healthchecks, restart policies, the parser
service that reads every uploaded file ([parser.md](parser.md)), the service
gateway that is the one door to the box's own services
([gateway.md](gateway.md)) and a headless browser for PDF export, an
always-on Tailscale sidecar (idle until you
activate it from Settings → Network), and opt-in profiles for the local
embedder (Ollama) and CLI sandboxes. This runbook covers the **build → push → deploy**
loop and the **one-time data migration** from your dev memory core.

Companion: [`docker-compose.yml`](../docker-compose.yml) header comments,
[`.env.prod.example`](../.env.prod.example), and the scripts under
[`scripts/`](../scripts).

> **Just want to run Mantle from the published image?** Most installs don't
> build anything, see [`self-hosting.md`](./self-hosting.md) for the one-line
> installer (`install.sh`), updating (`docker compose pull` or the in-app
> **Settings → Updates** button), and rollback. This file is the **builder /
> operator** reference: building your own image, the CI release pipeline, and
> the one-time data migration from a dev memory core.

> **Golden rule.** Prod is your source-of-truth memory core, not a test bench.
> Develop on the local dev stack (`bun run start` + host hot-reload), validate, then
> promote a built image. The integrity **probe** belongs on dev; only the
> read-only **audit** is safe to run against prod. See the bottom of this file.

---

## 0. Topology

|           | Where       | How                                                                              |
| --------- | ----------- | -------------------------------------------------------------------------------- |
| **Dev**   | your Mac    | `docker-compose.dev.yml` (infra only) + `bun run dev` (hot reload), separate dev DB |
| **Build** | your Mac    | `scripts/docker-build-push.sh` → Docker Hub                                      |
| **Prod**  | Contabo VPS | `docker compose pull && up -d` (no build on the VPS)                             |

Persistent data is **bind-mounted** under `MANTLE_DATA_DIR` (default `./data`):
`postgres/`, `rustfs/` (the object store), `files/`, `backups/`, `app-dbs/`,
`pipelines/` (the copies of own pipeline packages, which web writes and the
parser mounts read-only; docs/pipelines.md, "Own pipelines"), `caddy/` (certificates),
`ollama/` (model cache), `tailscale/` (node state) and `update-signal/`. All of it
is in the backup set; the only named volume is the Tailscale IPC socket.

## 0a. VPS sizing: measured, not guessed

Numbers from the author's production box (Contabo, **6 vCPU / 12 GB RAM /
96 GB disk**, 2026-06-11, when the stack was 13 containers; a full install today
runs 23 of the 25 defined services plus the client container): it idled at
**~2.5 GB RAM** total and **<5% CPU**; Ollama loads the embedder on demand (idle
~40 MB, ~1 GB while embedding); the `mantle-server` image is ~1.7 GB plus the infra
images (the parser, Postgres, RustFS, the browser, Caddy; Ollama only with the
`local-embedder` profile). What actually spikes a small
box is not steady state; it's two specific events:

1. **`next build`** during a **build-on-VPS** deploy (multi-GB RSS for
   minutes). The registry-pull flow (§5) skips this entirely.
2. **CPU-only embedding** during ingest bursts (a big document re-index).
   Correct on any CPU since the sub-batched local adapter (v0.20.58), just
   slower on fewer cores. No GPU is needed at personal scale.

| Profile                                                                             | vCPU | RAM   | Disk  | Notes                                                                                                                                                                                                              |
| ----------------------------------------------------------------------------------- | ---- | ----- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Minimum** (registry-pull deploys)                                                 | 2    | 4 GB  | 40 GB | Steady state fits with room for embedding spikes; add 2 GB swap as insurance. Ingest is slower, never wrong.                                                                                                       |
| **Core-only** (`install.sh --core`, online embeddings)                              | 2    | 4 GB  | 40 GB | The small headless shape for dedicated memory cores: sheds the channel workers + the PDF browser (7 of the 25 defined services; `--helpers` re-adds the PDF browser). See docs/self-hosting.md "Core-only shape". |
| **Recommended** (build-on-VPS, only if you build your own image on the box; see §2) | 4    | 8 GB  | 80 GB | Headroom for `next build`; each build leaves ~3–6 GB of Docker build cache, run `docker builder prune` after deploy bursts (a 5×-in-a-day burst once accumulated 35 GB).                                           |
| **Reference** (author's prod)                                                       | 6    | 12 GB | 96 GB | Comfortable; ~27 GB disk in use including images, memory core data itself is tiny (~170 MB at ~700 nodes).                                                                                                         |

**Container memory caps.** Every service carries a `mem_limit`: a cap, not a
reservation, so the caps may add up to more than the box has. The two that
matter are per-box settings in the stack's `.env`:

| Variable           | Service         | Default | Raise it when                                                                                                                                                                                                                                                                                                                  |
| ------------------ | --------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `WEB_MEM_LIMIT`    | `mantle_web`    | `3g`    | the box has RAM to spare (16 GB: `6g`); every `pnpm maintain` run executes inside this container                                                                                                                                                                                                                               |
| `API_MEM_LIMIT`    | `mantle_api`    | `3g`    | large Tables workbooks next to heavy extraction (16 GB: `4g`)                                                                                                                                                                                                                                                                  |
| `PARSER_MEM_LIMIT` | `mantle_parser` | `3g`    | big drawing sets or very large documents; a document past it is killed inside the parser and recorded, never a memory core process (`PARSER_CPUS`, default 2, 1 on a 1-vCPU box, sets its CPU share, and `PARSER_CPU_SHARES`, default 512, its weight when the box is short of CPU; one job at a time, no swap past the limit; `PARSER_EXTRA_COPIES` runs more copies, each with these limits) |

Until 2026-09-24 the web cap was a fixed 1.5g: four maintenance runs at once
OOM-restarted a pilot's web tier. On a 4 GB box the higher defaults move a
runaway from a container OOM to the host's, so set them back down there
(`WEB_MEM_LIMIT=1.5g`, `API_MEM_LIMIT=1.5g`, `PARSER_MEM_LIMIT=2g`). A change takes effect when
compose recreates the container (the next roll, or `docker compose up -d`).

**Postgres connections.** Every app process opens its own pools (the system
pool, pg-boss, DBOS, LISTEN clients), so the worst case is the sum of all pool
maxes on the box: about 340 on the full shape (about 360 with the write role
of A2b2), about 175 on a core. Postgres refuses connections past
`max_connections`, so the canonical compose sets it to **450**
(`packages/db/src/connection-ceiling.test.ts` keeps the sum at or under 90%
of it, and fails when a new pool would pass that). Real use is much lower:
30 to 45 connections on the fleet at idle (2026-10-12).

- `shared_buffers` does not grow with the connection count. Do not raise it
  for more connections. Raise it for cache on a big box (next section).
- An idle connection holds a few MB of its own. The extra 250 slots cost
  nothing until a burst fills them; a full burst is about 1 to 2 GB more RAM.
- On a box with little free RAM and no swap (a 4 GB box, or 8 GB with less
  than 2 GB available), add 2 GB swap as insurance. A 12 GB box that reads many
  files gets 4 GB (the 6 CPU / 12 GB block below). If the host runs out of
  memory, Linux kills one process. When that is a Postgres backend, Postgres
  resets all its connections: a few seconds of errors, no data loss.

**Postgres memory.** Five settings in the stack's `.env` reach the postgres
service (`docker-compose.yml`). Each default is Postgres's own stock value,
so a box that sets none of them runs as before. Postgres units, and case
matters: `kB`, `MB`, `GB`. `PG_SHM_SIZE` takes Docker units (`64m`, `2g`).

| Variable                  | Postgres setting       | Default | What it does                                                         |
| ------------------------- | ---------------------- | ------- | -------------------------------------------------------------------- |
| `PG_SHARED_BUFFERS`       | `shared_buffers`       | `128MB` | Postgres's own page cache, taken as the pages are read               |
| `PG_EFFECTIVE_CACHE_SIZE` | `effective_cache_size` | `4GB`   | a planner hint (Postgres plus the OS cache); allocates nothing       |
| `PG_MAINTENANCE_WORK_MEM` | `maintenance_work_mem` | `64MB`  | memory for one index build, VACUUM or ALTER                          |
| `PG_WORK_MEM`             | `work_mem`             | `4MB`   | memory for one sort or hash in one query, before it spills to disk   |
| `PG_SHM_SIZE`             | container `/dev/shm`   | `64m`   | the shared memory a parallel query or a parallel index build may use |

Rule: keep `PG_SHM_SIZE` above `PG_MAINTENANCE_WORK_MEM`. A parallel index
build (the HNSW vector index, a GIN index) asks `/dev/shm` for a segment as
large as `maintenance_work_mem`. With the 64 MB default and a larger
`maintenance_work_mem`, that build fails with "could not resize shared memory
segment", and a migration that rebuilds an index stops the roll. This is why
migration 0388 does not raise it inside the migration.

A change to any of the five restarts Postgres once, at the next roll or
`docker compose up -d` (same data dir, a few seconds).

**8 CPU / 24 GB box** (the Pinnacle shape, 2026-12-01). Measured on four of
those boxes before the change: `shared_buffers` 128 MB, databases 0.5 to
3.4 GB, about 19 GB of RAM free. The `.env` lines:

```bash
# Postgres
PG_SHARED_BUFFERS=6GB         # a quarter of RAM; holds every database seen today
PG_EFFECTIVE_CACHE_SIZE=16GB  # shared_buffers plus the OS cache Postgres can expect
PG_MAINTENANCE_WORK_MEM=1GB   # faster index builds and VACUUM
PG_WORK_MEM=32MB              # fewer sorts spill to disk; about 50 connections in real use
PG_SHM_SIZE=2g                # above PG_MAINTENANCE_WORK_MEM (the rule above)
# Extraction
EXTRACT_CONCURRENCY=6
EXTRACT_BOOK_CONCURRENCY=2
# Container caps
API_MEM_LIMIT=6g
WEB_MEM_LIMIT=4g
PARSER_CPUS=4
PARSER_MEM_LIMIT=6g
PARSER_TMP_SIZE=2g
```

Memory budget: the caps are ceilings, not reservations. A container takes
RAM only as it uses it, and no box uses all its caps at once. The sum at full
use is about 22 GB: `shared_buffers` 6 GB, api 6 GB, web 4 GB, parser 6 GB
(its 2 GB scratch counts inside its cap). The other services idle near 1 GB.
Postgres has no cap, on purpose. `work_mem` is per sort, not per connection:
50 connections each at one full 32 MB sort is 1.6 GB, and 450 at once is a
burst the box does not see. `effective_cache_size` allocates nothing.

**6 CPU / 12 GB box** (the default for this size, 2027-01-01). Taken from a
busy box of this size with about 55,000 documents and a 10 GB database:

- With no file work it used about 7.3 GB and 9% of the CPU. This size is enough
  for normal use.
- In a week of heavy file reads it used up to 10.8 GB. It ran out of memory
  once, with 5 extractions and 2 books at once and no swap: Linux killed
  Postgres backends. So this block has lower numbers and a swap file. The lower
  numbers are not yet measured under a large upload.

```bash
# Postgres
PG_SHARED_BUFFERS=3GB         # a quarter of RAM
PG_EFFECTIVE_CACHE_SIZE=8GB   # a planner hint; allocates nothing
PG_MAINTENANCE_WORK_MEM=512MB
PG_WORK_MEM=16MB
PG_SHM_SIZE=1g                # above PG_MAINTENANCE_WORK_MEM (the rule above)
# Extraction
EXTRACT_CONCURRENCY=4
EXTRACT_BOOK_CONCURRENCY=1    # one book can take a whole parser (3 GB)
# Container caps
API_MEM_LIMIT=4g
WEB_MEM_LIMIT=3g
PARSER_CPUS=2
PARSER_MEM_LIMIT=3g
PARSER_EXTRA_COPIES=1         # two parsers in all, each with the two limits above
```

A value saved in Settings > Embedding wins over the two `EXTRACT_` lines. On a
box that has saved values, change them there or with `extraction_set`: 4
extractions at once, 1 book at once. No restart is needed.

Add a 4 GB swap file on the host, once:

```bash
sudo fallocate -l 4G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
swapon --show                 # check: 4G
```

Memory budget: the sum at full use is about 16 GB (`shared_buffers` 3 GB, api
4 GB, web 3 GB, two parsers 6 GB), more than the box has. It does not reach
that in normal use. Swap is there for a short peak: the box gets slow, and
Linux does not have to kill a process. Swap in use for hours means that the box
is too small for its work: lower the extraction numbers, or take a larger box.

Disk grows with: email/attachment volume (the object store + Postgres), the nightly
backup rotation (~40 MB × keep-count at a ~700-node memory core), and, dominantly
on build-on-VPS boxes, Docker build cache, which is reclaimable.

---

## 1. One-time: secrets + env

On **both** the build machine and the VPS, create `.env` next to `docker-compose.yml`:

```bash
cp .env.prod.example .env
# then fill in:
#   SESSION_SECRET       openssl rand -base64 48
#   MANTLE_MASTER_KEY    openssl rand -base64 32   ← when IMPORTING dev data, this
#                        MUST be the SAME key you encrypted the dev vault with, or
#                        stored API keys / secrets won't decrypt. Fresh deploy: new.
#   ALLOWED_USER_ID      IMPORT ONLY: the uuid of your existing auth.users row
#                        (same as dev). Leave BLANK for a fresh deploy — you sign
#                        up in the app and the runtime resolves the sole user.
#   POSTGRES_PASSWORD, S3_ACCESS_KEY, S3_SECRET_KEY   ← REQUIRED since
#                        v0.232.139: compose declares them `:?`, so it refuses
#                        to start rather than silently falling back to the
#                        published defaults (postgres / minio / minio12345).
#                        On a box whose data dir was ALREADY initialised with
#                        those defaults, set them to exactly those values —
#                        a new password will not authenticate against a data
#                        dir that baked the old one in at initdb.
#                        scripts/install.sh does this for you either way.
#   MANTLE_PUBLIC_URL
#   MANTLE_SERVER_ORIGIN  the origin the BROWSER reaches the API on (the owner UI
#                        serves it to the page as its API base, and its server-side
#                        render needs an absolute origin even in the same-origin
#                        shape). Same as the public URL on a domain install.
#   MANTLE_SERVER_ORIGIN_ALIASES  optional: the box's other site names, a comma
#                        list of bare origins (https://alias.example.com). The
#                        owner UI on a listed name uses that name as its API
#                        base, so sign-in works there too.
#   MANTLE_CADDY_SHAPE=same-origin   the front-door routing shape; without it a
#                        fresh box routes nothing (see below)
#   MANTLE_STACK_DIR     host-absolute path of THIS dir (MANTLE_STACK_DIR=$(pwd -P));
#                        required for the in-app updater (Settings → Updates)
#   MANTLE_IMAGE_NAMESPACE=<your docker hub user>
#   MANTLE_DATA_DIR=/opt/mantle/data   (absolute path on the VPS)
#   MANTLE_SITE_ADDRESS=mantle.example.com   (Caddy serves this with auto-HTTPS)
```

### Front door / HTTPS (Caddy)

Caddy is the public entrypoint; it terminates TLS on 80/443 and reverse-proxies
to the app internally (`web:3000`, which is **not** publicly exposed). For
automatic HTTPS, before first boot:

1. Point a DNS **A record** (and AAAA if you have IPv6) for your domain at the VPS.
2. Open ports **80 and 443** on the VPS firewall (`ufw allow 80,443/tcp`; 443/udp
   too for HTTP/3).
3. Set `MANTLE_SITE_ADDRESS=your.domain` in `.env`. On `up`, Caddy fetches a
   Let's Encrypt cert automatically and renews it. (`:80` = plain HTTP for local
   testing without a domain.)

Certs persist under `MANTLE_DATA_DIR/caddy/data` (a bind mount, not a named
volume), so they survive `docker compose down -v`; don't delete that directory,
or you risk LE rate limits.

Since **v0.202.0** the front door also routes to the _client_ app (the split
shipped two images), and since **v0.232.126** the Caddyfile is ONE
release-owned file for every box, refreshed by the updater like compose. Full
detail: [`infra/caddy/README.md`](../infra/caddy/README.md).

- **Shape by env, not by file.** `MANTLE_CADDY_SHAPE` in `.env` picks
  `infra/caddy/shapes/<shape>.caddy`, imported inside the site block:
  - **same-origin** (the default, what every fleet box runs): one domain,
    path-routed. `/api/*`, `/s/*`, `/print/*` and the runtime bundles go to
    the server app; everything else (owner UI, `/login`, `/team`, `/hub`)
    goes to the client app. No extra DNS, no CORS. `MANTLE_SITE_ADDRESS` may
    hold a comma-separated list of hostnames, all of them get routed and
    certificated.
  - **split**: `<domain>` + `app.<domain>`, the Caddyfile's second vhost.
    Needs the extra DNS record, plus `MANTLE_CLIENT_SITE_ADDRESS` and
    `MANTLE_API_CORS_ORIGINS`.
- **Box-local routes go in `infra/caddy/conf.d/*.caddy`, never in the
  Caddyfile.** The Caddyfile imports that folder inside the site block and
  compose mounts it read-only. A route a box needs beyond the release (a
  client's MCP bridge behind a public path, say) is one drop-in file there,
  and it survives every roll; `docker restart mantle_caddy` applies it. See
  [`infra/caddy/conf.d/README.md`](../infra/caddy/conf.d/README.md).
- **Refresh + drift.** On a roll the updater swaps in the release's Caddyfile
  and shapes when the box copies match their `.release` baselines, then
  recreates caddy. A hand-edited copy is left alone and reported on
  `/settings/updates` and by `bun run status`. Seed the baselines once on an
  existing box with `scripts/compose-adopt.sh --apply` from the stack dir.

Upgrading an existing box into either shape:
[`upgrading-to-v0.202.md`](./upgrading-to-v0.202.md).

> `MANTLE_MASTER_KEY` and `ALLOWED_USER_ID` **must match dev** for the imported
> data to be usable, the master key decrypts the secrets/API-key vault, and the
> user id owns every row.

---

## 2. Build & push images (build machine)

> **⚠️ Architecture must match the VPS.** A Docker image is arch-specific. An
> Apple-Silicon Mac builds **arm64**; most VPSes (incl. Contabo) are **amd64**,
> and an arm64 image won't run there (`exec format error`). Three options:
>
> - **Build natively on the VPS** (simplest for a first deploy + frequent
>   updates, no emulation, no registry pull): `rsync` the source to the VPS and
>   run `docker compose build web` there. The image is local, so no `docker login`
>   / pull needed. This is how the Contabo deploy was done, see
>   [`handoff-deploy-contabo-2026-06-01.md`](./_archive/handoff-deploy-contabo-2026-06-01.md).
> - **Cross-build for amd64 on the Mac**: `docker buildx build --platform
linux/amd64 -t <ns>/mantle:<tag> --push .` (runs amd64 under QEMU, slow).
> - **Multi-arch**: `--platform linux/amd64,linux/arm64` (slowest; one tag runs
>   anywhere). Only worth it if you pull on both arches.
>
> The `docker compose build` / push flow below assumes the build machine and the
> VPS share an arch. If they don't, use one of the above.

```bash
docker login
MANTLE_IMAGE_NAMESPACE=youruser MANTLE_IMAGE_TAG=v1 scripts/docker-build-push.sh
```

Builds + pushes the **server image**, `<youruser>/mantle-server:v1`. Every
memory core service (web, api, sandboxd, the workers, migrate) runs from that same
image, differing only in the compose `command:`. The parser service is a
second image (`<ns>/mantle-parser`, the root Dockerfile's `parser` stage; the
script builds and pushes both), and the owner
UI image (`<ns>/mantle-client`) is built by the mantle-client repo, not here. Use a real tag (`v1`, a date, or a git sha), `latest`
is fine but harder to roll back from.

> **Automated alternative (the official images).** A push of a `v*` tag runs
> [`.github/workflows/release.yml`](../.github/workflows/release.yml): it builds
> the images **multi-arch** (amd64 + arm64), pushes `titanwest/mantle-server:<tag>`
> and `:latest` (and `titanwest/mantle-parser` alongside), and cuts a GitHub Release
> with the deploy bundle. So for the
> published images you never run the script by hand; you
> `git tag vX.Y.Z && git push --tags`. Needs the `DOCKERHUB_USERNAME` /
> `DOCKERHUB_TOKEN` repo secrets. See [`self-hosting.md`](./self-hosting.md)
> § "cutting a release".

### Boot smoke

`bun run boot:smoke` ([`scripts/boot-smoke.mjs`](../scripts/boot-smoke.mjs))
starts every service compose runs on the server image (web through the image
`CMD`, api, every worker, the four migrate steps) with its own `command:`,
plus the stdio MCP server as a client starts it (`bun run --cwd server/mcp start`),
from the repo root as the image does, under `MANTLE_BOOT_SMOKE=import-only`.
That exact value is the only one honoured: a stray `MANTLE_BOOT_SMOKE=1` in a
box's `.env` is ignored, so it cannot make every container exit 0 at start
and restart forever. Each entry links its imports, loads what it would load
lazily (the web: every route module and its boot tasks), prints
`[boot-smoke] linked: <name>` and exits 0 before it opens a pool, a listener
or a queue
([`packages/config/src/boot-smoke.ts`](../packages/config/src/boot-smoke.ts)).
No database, no network; about 15 to 30 s on a Mac, 40 to 60 s on CI. It runs
in `bun run verify`, in build-check and in the release guard before any image is
built. It exists because v0.300.64 crash-looped every server process at start
(a package without `"type": "module"`, loaded by tsx as CommonJS, lost the
names its barrel re-exported) while typecheck, tests and the build were green.

What it loads: each entry's static import graph, every web route module and
the entries' own lazy imports. What it does not load: an `await import()`
that runs only when a request or a job reaches it (the document parsers,
native and other third-party modules loaded on first use). A broken one of
those fails that request, not the boot, and the smoke does not see it. For
workspace packages the guard is `eslint-rules/boot-smoke.test.ts`, which
requires `"type": "module"` in every `packages/*` and `server/*` package,
whatever imports it and however. sandboxd imports no workspace package, so
it reads the switch and prints the marker itself
(`server/sandboxd/src/main.ts`).

---

## 3. First deploy + data migration (VPS)

The migration moves three things: **the database**, the **file bytes** (`files/`),
and the **object store** (`rustfs/`).

```bash
# 3a. Pull images and prepare the data dir
docker compose pull
mkdir -p "$MANTLE_DATA_DIR"/{postgres,rustfs,files}

# 3b. Bring up ONLY postgres — its init creates the extensions + auth schema
docker compose up -d postgres --wait

# 3c. Restore the DB dump you took on dev (see §4) BEFORE the app starts.
#     The script drops the init-made database and restores into a pristine
#     one, so the init scripts do not matter to a restore. Exit code 2 means
#     the restore is not usable (no logins, no role CHECK or a missing row
#     policy): do not start the app, read the errors, fix and run it again.
#     A mantle-spaces-<ts>.tgz beside the dump (members' personal-space files)
#     is untarred into $MANTLE_DATA_DIR/spaces in the same step.
#     The dev brain keeps running beside this one? Then this is a NEW brain
#     made from dev's dump: add --new-brain, so it gets a brain id of its own
#     (phones holding a dev and a prod login tell them apart by it). Moving
#     the SAME brain to a new box (the old one retires) is a plain restore,
#     which keeps the id. See docs/scripts.md, db:restore.
scripts/db-restore.sh [--new-brain] backups/mantle-<ts>.dump

# 3d. Copy the file bytes + object store from dev (bind-mount dirs → just rsync)
rsync -a  dev-host:/path/to/dev/data/files/  "$MANTLE_DATA_DIR"/files/
rsync -a  dev-host:/path/to/dev/data/rustfs/  "$MANTLE_DATA_DIR"/rustfs/
#   (Dev still on data/minio? Copy that to minio/ instead: objectstore_init
#    copies it into rustfs/ on first start. See §5c.)
#   (On dev these live wherever MANTLE_DATA_DIR pointed; for the dev compose,
#    export the named volumes instead — see §4.)

# 3e. Bring up the rest — migrate sees the restored bookkeeping and no-ops
docker compose up -d --wait

# 3f. The owner UI is a SECOND compose project (mantle-client) off the same
#     .env. Without it there is no sign-up screen and no owner UI. Bring it up,
#     then recreate Caddy so the front door can route to it.
docker compose -f docker-compose.client.yml --project-directory . pull
docker compose -f docker-compose.client.yml --project-directory . up -d --wait
docker compose up -d --force-recreate caddy

# 3f'. (optional) remote inference over Tailscale: the tailscale sidecar is
#     already up (it is not a profile); paste an auth key under
#     Settings → Network and click Activate. See docs/tailscale.md.

```

Verify: `https://<MANTLE_PUBLIC_URL>` loads, `/debug` shows your traces, and the
**Corpus audit** (`/debug/integrity` → Corpus audit) comes back clean.

---

## 4. Taking the dev dump + files

On the **dev** machine:

```bash
# DB → custom-format archive under ./backups
scripts/db-dump.sh          # writes backups/mantle-<ts>.dump

# File bytes + object store. Since v0.103 these are plain bind-mounted dirs
# (the object store under ${MANTLE_DATA_DIR:-./data}/rustfs, the /files mirror at
# MANTLE_FILES_ROOT), so tar them straight off disk (sudo on Linux if the
# files are container-owned):
tar czf backups/files.tgz -C "$MANTLE_FILES_ROOT" .
tar czf backups/rustfs.tgz -C "${MANTLE_DATA_DIR:-./data}/rustfs" .
```

Copy `backups/mantle-<ts>.dump`, `files.tgz`, `rustfs.tgz` to the VPS; untar the
two archives into `$MANTLE_DATA_DIR/files` and `/rustfs` (step 3d alternative).
Both ends must run the same RustFS version (§5c).

> The DB is moved by **dump/restore**, never by copying `postgres/` raw, that
> only works same-PG-major + clean shutdown and is fragile. `pg_dump` is portable.

---

## 5. Promoting a change (after first deploy)

```bash
# build machine
MANTLE_IMAGE_NAMESPACE=youruser MANTLE_IMAGE_TAG=v2 scripts/docker-build-push.sh

# VPS
#   bump MANTLE_IMAGE_TAG=v2 in .env, then:
docker compose pull
docker compose up -d --wait --remove-orphans   # migrate runs first (gated); then app rolls

#   …AND the client stack. Since the v0.200 split a box runs TWO compose
#   projects off one .env: the server project (this file) and `mantle-client`
#   (docker-compose.client.yml). `docker compose up -d` only rolls the one it
#   was pointed at, so a release that changes the OWNER UI lands invisibly —
#   the API and migrations move, every container reports healthy, and the
#   screens the user actually opens stay on the old image. Roll both:
docker compose -f docker-compose.client.yml --project-directory . pull
docker compose -f docker-compose.client.yml --project-directory . up -d --wait
#   Note the client image versions on its OWN stream since the repo split: the
#   pull takes MANTLE_CLIENT_IMAGE_TAG (default `latest`, built by jackdaw),
#   NOT MANTLE_IMAGE_TAG. Pin it in .env to hold a known-good UI version.
#   Then assert BOTH tags rather than inferring the roll worked from health:
for c in mantle_web mantle_client_web; do \
  printf "%-18s %s\n" "$c" "$(docker inspect --format '{{.Config.Image}}' $c)"; done
```

> A box whose stack is NOT in `~/mantle` (the dev box lives in
> `~/stack-rehearsal`) derives a different project name from
> `--project-directory .`. Read the real one and pass it with `-p`:
> `docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' mantle_client_web`.
> Full per-box runbook, including the backup and verify steps:
> [`update-prod.md`](./update-prod.md) — it applies to ANY box, dev included,
> not just the prod one in its title.

**Always `scripts/db-dump.sh` before a deploy that includes a migration**: a
backup is cheap insurance for a memory core. Migrations are the one thing you never
test in prod first; run them against dev (or a throwaway staging project) first.
An updater roll (Settings > Updates, or `scripts/roll.sh`) takes a strict
four-part backup into `backups/pre-roll/` itself and refuses to roll without
one; a manual `compose pull && up` does not, so dump by hand there
([update-prod.md](./update-prod.md)).

### Rollback

```bash
# VPS — set MANTLE_IMAGE_TAG back to the previous tag in .env
docker compose pull && docker compose up -d --wait --remove-orphans
```

Code rolls back instantly. **Schema does not**: a migration is forward-only, so
if a deploy migrated the DB, rolling back the image may leave the schema ahead.
This is why the pre-deploy dump matters: to truly roll back a bad migration,
restore the dump into a fresh DB (§3b–c). Some releases set a floor below which
a pinned rollback breaks (for example never below v0.232.301 once migration
0178 ran); update-prod.md "Rollback floors" lists them.

## 5b. The release-owned compose contract (drift guard)

`docker-compose.yml` is **owned by the release**, not the box. Tag-only updates
used to run the new image on whatever compose the box happened to have, losing
every compose-level change a release carried (the v0.137 `table-dbs` mount 500'd
a customer box; the v0.141 hardening batch (autoheal sidecar, healthchecks, mem caps)
would silently not exist on a tag-only box). Since v0.142:

- The canonical compose for a release is **embedded in its image** at
  `/app/release/docker-compose.yml` (and shipped in the deploy bundle, as
  always).
- On every update the **updater sidecar** extracts the target release's
  canonical and, when the box's file is **pristine** (byte-identical to the
  `docker-compose.yml.release` baseline written at install/last refresh), swaps
  it in before `compose pull`/`up`, compose changes land in the SAME roll as
  the image. The outgoing file is kept as `docker-compose.yml.prev`.
- A **modified** compose is never overwritten: the update proceeds on the old
  file and the drift is reported loudly, update.log, `/signal/stack.json`, and
  a warning on `/settings/updates` ("image is release X, compose is not").
- **Box-local customization goes in `docker-compose.override.yml`** (compose
  merges it automatically; verify with `docker compose config`) **+ `.env`**,
  never in the canonical file. That's what keeps a box pristine and
  auto-refreshable.
- Existing boxes (pre-v0.142, no baseline) adopt once with
  `scripts/compose-adopt.sh` from the stack dir: it diffs the box file against
  the canonical, you port local edits to the override file, `--apply` installs
  canonical + baseline. Automatic from then on.
- Rollback: to a ≥v0.142 tag, the refresh installs THAT release's canonical
  (compose downgrades with the image). To an older tag, the target ships no
  canonical, swap `docker-compose.yml.prev` back manually.

Manual `docker compose pull` rolls skip the refresh (it lives in the updater),
`/settings/updates` will show the compose as **stale** until an updater-driven
update runs or you re-run `scripts/compose-adopt.sh`.

### The updater script refreshes itself too (v0.206+)

The sidecar runs `infra/updater/updater.sh` **bind-mounted from the box**, and
until v0.206 it was the one release-owned file nothing ever refreshed, so a box
whose `infra/` predated a script change ran that old logic forever. It failed
**silently**, which is what made it expensive: on 2026-07-26 every box in the
fleet was found carrying a pre-v0.200 script that rolled the server stack,
reported `ok: true`, and skipped the **client** stack with no error anywhere.

It now refreshes on the same trust model as compose, canonical embedded at
`/app/release/updater.sh`, extracted from the image the box is about to run,
with three differences that follow from it being the running program:

- **It swaps last, then re-execs.** A shell cannot safely rewrite the script
  it is executing, so the swap is the final act of a _successful_ update, after
  `status.json` and `stack.json` are final. The re-exec goes through the
  stack-dir mount, never `/updater.sh`: that entrypoint mount is pinned to the
  pre-swap **inode** and would silently re-enter the copy just replaced.
- **A bad script bricks the sidecar**, so the incoming file must start with a
  shebang and pass `sh -n` before it is installed. Failing either keeps the
  current copy and says so in update.log.
- **No `compose-adopt.sh` equivalent, by design.** Compose has a supported
  box-local dialect; this script takes all box-specific input from the
  environment and has none, so on a box with no baseline every difference _is_
  staleness. It adopts itself (previous copy kept as `updater.sh.prev`) and
  seeds `updater.sh.release` the first time it can prove the box copy pristine.
  From then on a hand-edited script is detected and **refused**, and shown on
  `/settings/updates` as "Updater script has local edits".

`/signal/stack.json` carries `updater_sha` / `updater_baseline_sha` /
`updater_refresh` so a box that cannot self-refresh is visible rather than
silent, the whole point being that "the update succeeded" was never, on its
own, evidence that it did everything.

### The operator scripts (v0.232.137)

`scripts/{db-dump,db-restore,install,sanity,compose-adopt,uninstall}.sh` are
release-owned too. Until v0.232.137 nothing refreshed them, so a box ran the
copies `install.sh` fetched the day it was built — forever.

That is not a tidiness point. jason-prod's `compose-adopt.sh` was the
2026-07-25 copy, three releases behind. Running `--apply` installed the current
compose, which binds `./infra/caddy/shapes` and `./infra/caddy/conf.d`, while
the script knew about neither: it created no directory and wrote no Caddyfile
baseline. The next `docker compose up -d` would have had Docker create both
paths as **root-owned** directories inside a `cwe`-owned tree, with the front
door still on the stale Caddyfile — the exact drift the adopt was run to end.
Caught by hand before the converge; every box installed before v0.232.126 has
the same stale script waiting.

The image ships them at `/app/release/scripts`, and `refresh_scripts()` swaps
them in on each roll under the usual pristine-vs-baseline rule. **One
difference from every other release-owned file: a missing baseline ADOPTS
instead of reporting.** For compose and the Caddyfile a no-baseline box is left
alone, because its copy may carry box-local routes worth more than the refresh.
That reasoning does not transfer to tooling: `conf.d/` and
`docker-compose.override.yml` exist so box-local behaviour never lives in a
release-owned file, and the pre-adoption state here is not neutral but
provably harmful. Refusing would leave the fleet stale exactly as it is,
waiting on a per-box manual step — the thing that never happens. The previous
copy is kept as `<name>.pre-adopt.<utc>`, so an operator edit is recoverable,
and the source is the image the box already runs. Once a baseline exists, a
hand-edited script is detected and **refused** like any other.

`stack.json` gains `scripts_sha` / `scripts_baseline_sha` / `scripts_refresh`
(one fingerprint over the whole set). The Dockerfile, `release.yml`'s deploy
bundle, `install.sh` and the updater must all name the same six scripts;
`server/web/lib/release-scripts.test.ts` fails CI if they drift apart.

**Availability note:** caddy is deliberately held out of the main `up` and
converged separately with `--no-deps`. It declares
`depends_on: web {service_healthy}`, right for first boot, brutal mid-update,
where it parked the public site (including the progress UI) behind web's
~2 min health-start window. On a release that changes neither the Caddyfile nor
the pinned `caddy` image that is now a true no-op and caddy never
stops serving.

---

## 5c. Object store (RustFS)

Attachment and file bytes live in an S3 object store. The bundled one is
[RustFS](https://github.com/rustfs/rustfs) (Apache-2.0), which replaced MinIO
in 2026-09 after MinIO left open source (repo archived, public images deleted;
the only image still published is the licensed AIStor build).

**What runs.** Two services in `docker-compose.yml`:

- `objectstore_init`, a one-shot that runs as root before the store starts. It
  prepares `${MANTLE_DATA_DIR}/rustfs` (see the copy below) and hands it to UID
  10001, the user RustFS runs as.
- `objectstore` (container `mantle_objectstore`), image
  `titanwest/mantle-rustfs:1.0.1`: our digest-pinned mirror of
  `rustfs/rustfs:1.0.1` (`infra/rustfs/IMAGE`, built by
  `.github/workflows/rustfs-image.yml`), so an upstream repo vanishing cannot
  break a pull. S3 on `:9000` inside the compose network only, the web console
  off, `mem_limit: 1g`. Override the tag with `RUSTFS_IMAGE_TAG`.

The bucket (`S3_BUCKET`, default `mantle`) is created by the `migrate` one-shot
(`bun run --cwd packages/storage objectstore:ensure`) on every boot; there is no
`createbuckets` service or `mc` any more. The app speaks plain S3 through
`packages/storage` and never depends on which server answers.

**The one-time copy from MinIO.** On the first update to a RustFS release,
`objectstore_init` finds MinIO's data in `data/minio`, checks there is disk for
a second copy, copies it to `data/rustfs` once, and records the time, size and
object count in `data/rustfs.copied-from-minio`. RustFS reads MinIO's
single-drive format in place. `data/minio` is never touched, so it stays as the
rollback copy; a box that never ran MinIO just gets an empty `data/rustfs`. If
the disk check fails the update stops with a clear message in the
`mantle_objectstore_init` log: free space and run the update again. Every later
boot sees `data/rustfs` already populated and does nothing.

**Verify.** Every stored object is keyed by its sha256, so the store can be
checked end to end:

```bash
docker exec mantle_web pnpm -C packages/storage objectstore:verify
```

It re-hashes every object and exits 1 if any fails. Run it after the switch,
after any restore, and before deleting `data/minio`. Once it has been green for
a couple of weeks, `data/minio` (and `data/rustfs.copied-from-minio`) can be
removed.

**Roll back.** Update to the previous release (Settings → Updates, or set
`MANTLE_IMAGE_TAG` back as in §5 "Rollback"). Its compose runs MinIO on
`data/minio`, which is exactly as it was before the switch. Objects written
after the switch exist only in `data/rustfs`; if you need them, copy them into
`data/minio` **before** rolling back (older releases do not have
`objectstore:copy-from`). From the stack dir, with the `.env` values exported:

```bash
# a temporary MinIO on the old data, on the stack's network (hyphens, not
# underscores, in the name: MinIO rejects underscores in a hostname)
docker run -d --name mantle-minio-tmp --network mantle_default \
  -e MINIO_ROOT_USER="$S3_ACCESS_KEY" -e MINIO_ROOT_PASSWORD="$S3_SECRET_KEY" \
  -v "$MANTLE_DATA_DIR/minio:/data" \
  titanwest/mantle-minio:RELEASE.2025-09-07T16-13-09Z server /data
# copy what MinIO lacks from RustFS into it (drop --apply for a dry run)
docker exec -e S3_ENDPOINT=http://mantle-minio-tmp:9000 mantle_web \
  pnpm -C packages/storage objectstore:copy-from --endpoint=http://objectstore:9000 --apply
docker rm -f mantle-minio-tmp
```

The MinIO image (`titanwest/mantle-minio`, built from source by `infra/minio`)
is kept only for this: rollback and reading an old `data/minio`.

**An external S3 instead.** Any S3-compatible service works. Set in `.env`:
`S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, and
`S3_FORCE_PATH_STYLE` (`true` for most self-hosted servers, `false` for AWS
virtual-hosted buckets). Copy the existing objects across first, while the app
still points at the bundled store:

```bash
docker exec -e S3_ENDPOINT=https://s3.example.com -e S3_REGION=<region> \
  -e S3_BUCKET=<bucket> -e S3_ACCESS_KEY=<key> -e S3_SECRET_KEY=<secret> mantle_web \
  sh -c 'pnpm -C packages/storage objectstore:ensure && \
    pnpm -C packages/storage objectstore:copy-from --endpoint=http://objectstore:9000 \
      --bucket=mantle --region=us-east-1 --path-style=true \
      --access-key=<bundled S3_ACCESS_KEY> --secret-key=<bundled S3_SECRET_KEY> --apply'
```

Then change `.env`, run `docker compose up -d --wait`, and run
`objectstore:verify`. The bundled `objectstore` keeps running (the app services
wait on its healthcheck) but is no longer read or written.

---

## 6. Staging on the VPS (for tailnet / remote-inference testing)

To test the real VPS→tailnet→model path without touching prod data, run a second
isolated project:

```bash
MANTLE_DATA_DIR=/opt/mantle/staging-data \
  docker compose -p mantle-staging up -d --wait
# then activate the tailnet from the staging app's Settings → Network
# ...test..., then:
docker compose -p mantle-staging down
```

The `-p` prefix namespaces containers + volumes; the separate `MANTLE_DATA_DIR`
gives it its own DB/files. (Override the published port or stop prod first to
avoid a `:3000` clash.)

---

## 7. Integrity tooling in prod

- **Corpus audit** (`/debug/integrity` → Corpus audit): read-only, safe, run it
  anytime / on a schedule as your standing health check.
- **Active probe**: writes synthetic fixtures; **keep it off prod.** Run it on
  dev (or against a dedicated test owner / the staging project). See
  [data-flow-tracing.md](./data-flow-tracing.md).
