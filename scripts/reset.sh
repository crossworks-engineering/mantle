#!/usr/bin/env bash
# runs-on: mac. A dev or operator machine, the Mac included: keep it bash 3.2 and BSD-tool safe.
# Wipe the dev brain and rebuild from scratch — one command for "I want to
# start over." Asks for explicit confirmation (data deletion is irreversible),
# takes a backup first (in case you want anything back), then runs the full
# bring-up via up.sh.
#
# What it does NOT touch: server/web/.env.local (your keys), the host filesystem
# outside ${MANTLE_DATA_DIR:-./data}/{postgres,rustfs,minio}, the production stack, or
# any other docker-compose project.

set -euo pipefail
cd "$(dirname "$0")/.."

# Resolve the data dir the same way scripts/dev-compose.sh does, or this wipes
# the wrong directory: the dev stack's data belongs to the ORIGINAL clone, and
# `cd "$(dirname "$0")/.."` above lands in the WORKTREE when invoked from one.
# Shell env wins, then the clone's .env (compose reads it for ${VAR}
# substitution), then <clone>/data.
COMMON="$(git rev-parse --git-common-dir 2>/dev/null || true)"
case "$COMMON" in /*) ;; *) COMMON="$(pwd)/$COMMON" ;; esac
CLONE="$(cd "$(dirname "$COMMON")" && pwd)"
if [[ -z "${MANTLE_DATA_DIR:-}" && -f "$CLONE/.env" ]]; then
  MANTLE_DATA_DIR="$(grep -E '^MANTLE_DATA_DIR=' "$CLONE/.env" | tail -1 | cut -d= -f2- || true)"
fi
DATA_DIR="${MANTLE_DATA_DIR:-$CLONE/data}"

cat <<EOF

──────────────────────────────────────────────────────────────────────
  Mantle dev reset
──────────────────────────────────────────────────────────────────────

This will:
  • Take a backup of the current dev brain (→ backups/mantle-<ts>.dump)
  • Stop + remove the dev containers (mantle_dev_pg, mantle_dev_objectstore, mantle_dev_browser)
  • DELETE the bind-mounted data dirs $DATA_DIR/{postgres,rustfs,minio}
    (your dev brain, uploads, embeddings cache — all gone)
  • Re-run \`bun run start\` (infra → bucket → migrate → pg-boss → dev servers)

What it KEEPS:
  • server/web/.env.local (your API keys, master key)
  • MANTLE_FILES_ROOT (the /files disk mirror), if you've set one —
    delete it yourself for a truly blank slate
  • production data and containers (untouched)
  • the source tree

EOF

read -rp "Type 'wipe' to confirm: " confirm
if [[ "${confirm:-}" != "wipe" ]]; then
  echo "Aborted. Nothing changed."
  exit 1
fi

# ── 1. Best-effort backup --------------------------------------------------
echo
echo "→ Backing up current dev brain (best-effort)…"
if docker ps --filter "name=mantle_dev_pg" --filter "status=running" --format '{{.Names}}' \
   | grep -q '^mantle_dev_pg$'; then
  MANTLE_PG_CONTAINER=mantle_dev_pg bash scripts/db-dump.sh
else
  echo "  (skipped — postgres container not running)"
fi

# ── 2. Tear down + wipe data ------------------------------------------------
echo
echo "→ Tearing down dev infra…"
bash scripts/dev-compose.sh down -v

# The postgres + object-store data are BIND MOUNTS (not named volumes) since v0.103,
# so `down -v` does NOT delete them — remove the dirs explicitly. Do it from a
# container: on Linux the postgres files are owned by the container's uid and
# a plain rm would need sudo.
if [[ -d "$DATA_DIR" ]]; then
  ABS_DATA_DIR="$(cd "$DATA_DIR" && pwd)"
  echo "→ Deleting bind-mounted data ($ABS_DATA_DIR/{postgres,rustfs,minio})…"
  docker run --rm -v "$ABS_DATA_DIR:/wipe" alpine \
    rm -rf /wipe/postgres /wipe/rustfs /wipe/rustfs.partial /wipe/rustfs.copied-from-minio /wipe/minio
else
  echo "→ No data dir at $DATA_DIR — nothing to delete."
fi

# ── 3. Clear the stale owner pin in .env.local -----------------------------
# After a wipe, ALLOWED_USER_ID points at a user that no longer exists, which
# would silently pin every worker to a ghost. Comment it out so waitForOwner
# adopts the fresh signup automatically.
if grep -qE '^ALLOWED_USER_ID=' server/web/.env.local 2>/dev/null; then
  echo "→ Commenting out ALLOWED_USER_ID in server/web/.env.local…"
  # Use a tempfile (portable sed -i across BSD/GNU)
  tmp="$(mktemp)"
  sed 's/^ALLOWED_USER_ID=/# ALLOWED_USER_ID (cleared by reset, fresh signup becomes owner) =/' \
    server/web/.env.local > "$tmp" && mv "$tmp" server/web/.env.local
  echo "  (re-pin to the new uuid after onboarding if you want stable restarts)"
fi

# ── 4. Bring everything back up via the canonical path ---------------------
echo
echo "→ Bringing fresh stack up via bun run start…"
echo
exec bash scripts/up.sh
