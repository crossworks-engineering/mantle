#!/usr/bin/env bash
# runs-on: both. Linux boxes and the updater (POSIX sh), and the Mac through the deploy-scripts harness: keep it bash 3.2 and BSD-tool safe.
# Back up the running Mantle stack under ./backups — ALL FOUR parts of its state:
#   1. Postgres     → backups/mantle-<ts>.dump           (pg_dump -Fc; restore: db-restore.sh)
#   2. App SQLite   → backups/mantle-app-dbs-<ts>.tgz    (per-app /apps databases;
#      restore: app-dbs-restore.sh). These live on a SEPARATE volume from
#      Postgres, so pg_dump alone would silently miss them.
#   3. Table SQLite → backups/mantle-table-dbs-<ts>.tgz  (sqlite-native table
#      workbooks under TABLE_DB_DIR; restore: untar into ${MANTLE_DATA_DIR}/table-dbs —
#      the archive mirrors the live <owner>/<node>.sqlite layout).
#   4. Space files  → backups/mantle-spaces-<ts>.tgz     (member personal-space file
#      bytes under MANTLE_SPACES_ROOT; restore: scripts/db-restore.sh does it with the dump).
#
# Usage:   scripts/db-dump.sh
#          MANTLE_PG_CONTAINER=other  MANTLE_APP_CONTAINER=other  scripts/db-dump.sh
#          MANTLE_DUMP_DIR=/abs/dir  scripts/db-dump.sh   # write the set there, not ./backups
#          MANTLE_DUMP_STRICT=1  scripts/db-dump.sh      # exit non-zero when ANY part failed
#
# Parts 2 to 4 are loud but non-fatal by default: a hiccup there must not
# throw away a good Postgres dump. MANTLE_DUMP_STRICT=1 keeps every part it
# managed to write but exits 3 at the end when one was NOT backed up, so a
# caller that must not proceed without all four (the updater's pre-roll
# backup, scripts/roll.sh) can tell. Runs under bash or a POSIX sh (the
# updater sidecar has busybox sh only), so keep it free of bashisms.
set -euo pipefail
cd "$(dirname "$0")/.."

running() { docker ps --filter "name=$1" --format '{{.Names}}' 2>/dev/null | grep -qx "$1"; }

# Runs both on dev machines (container `mantle_dev_pg` since the dev compose
# got its own project) and on deployed boxes (prod compose keeps `mantle_pg`).
# Explicit MANTLE_PG_CONTAINER wins; otherwise use whichever is running, and
# refuse to guess when both are (a dev checkout on a box with a live stack).
pick() { # pick <prod-name> <dev-name> <label> <override>
  if [ -n "$4" ]; then echo "$4"; return; fi
  if running "$1" && running "$2"; then
    echo "✗ both $1 and $2 are running — set the $3 override to pick one." >&2
    return 1
  fi
  if running "$2"; then echo "$2"; else echo "$1"; fi
}
CONTAINER="$(pick mantle_pg mantle_dev_pg MANTLE_PG_CONTAINER "${MANTLE_PG_CONTAINER:-}")"
APP_CONTAINER="$(pick mantle_web mantle_dev_web MANTLE_APP_CONTAINER "${MANTLE_APP_CONTAINER:-}")"
DUMP_DIR="${MANTLE_DUMP_DIR:-backups}"
mkdir -p "$DUMP_DIR"
TS="$(date +%Y%m%d-%H%M%S)"
OUT="${DUMP_DIR}/mantle-${TS}.dump"
APPDB_OUT="${DUMP_DIR}/mantle-app-dbs-${TS}.tgz"
# Parts that were NOT backed up (space-separated), reported at the end.
FAILED_PARTS=""

if ! docker exec "$CONTAINER" pg_isready -U postgres -d postgres >/dev/null 2>&1; then
  echo "✗ postgres container '$CONTAINER' not reachable — is the stack up?" >&2
  exit 1
fi

# When the dump starts (ms; a second early, as `date` has no milliseconds
# everywhere): the app and table archives leave out only the revisions the
# store sweep had marked unreferenced before it (arch A3b).
DUMP_STARTED_MS="$(( $(date +%s) - 1 ))000"
echo "▶ Dumping '$CONTAINER' (postgres/postgres) → $OUT"
# --no-owner keeps the dump portable across roles. Custom format is compressed.
# A failed or empty dump is removed, never left looking like a backup.
if ! docker exec "$CONTAINER" pg_dump -U postgres -d postgres -Fc --no-owner > "$OUT" || [ ! -s "$OUT" ]; then
  rm -f "$OUT"
  echo "✗ pg_dump of '$CONTAINER' FAILED: no Postgres backup was written." >&2
  exit 1
fi
echo "✔ Wrote $(du -h "$OUT" | cut -f1) → $OUT"

# --- Per-app SQLite ---------------------------------------------------------
# Snapshot each app DB with VACUUM INTO (consistent even under concurrent
# writes) inside the app container, then tar the snapshots to the host. Loud on
# failure but NON-fatal: a hiccup here must not invalidate the Postgres dump —
# but it must never be silent (that silence is the durability gap we're closing).
# A box that has never built a mini-app has no app-db dir inside the container
# (fresh install, or a compose predating the app-dbs mount) — that's "nothing
# to back up yet", not a failure, so probe before snapshotting.
# Each run snapshots into its OWN folder (mktemp) and removes it when its shell
# ends, pass or fail. One fixed folder let two runs at the same time (a nightly
# backup and a pre-roll backup) remove each other's snapshot, and a failed run
# left its copy on the disk. A folder a killed run left is removed after a day.
if ! running "$APP_CONTAINER"; then
  echo "⚠ app container '$APP_CONTAINER' not running — per-app SQLite NOT backed up." >&2
  echo "  Set MANTLE_APP_CONTAINER if it has a different name." >&2
  FAILED_PARTS="$FAILED_PARTS app-dbs"
elif ! docker exec "$APP_CONTAINER" sh -c 'test -d "${APP_DB_DIR:-/data/app-dbs}"'; then
  echo "▷ no app databases yet in '$APP_CONTAINER' — skipping per-app SQLite."
else
  echo "▶ Snapshotting per-app SQLite via '$APP_CONTAINER' → $APPDB_OUT"
  if docker exec -e DUMP_STARTED_MS="$DUMP_STARTED_MS" "$APP_CONTAINER" sh -c '
        set -e
        find "${TMPDIR:-/tmp}" -maxdepth 1 -name "appdbsnap.*" -mmin +1440 -exec rm -rf {} + 2>/dev/null || true
        snap=$(mktemp -d "${TMPDIR:-/tmp}/appdbsnap.XXXXXX")
        trap "rm -rf \"$snap\"" EXIT
        pnpm -C server/web exec bun --no-env-file scripts/backup-app-dbs.ts "$snap" "$DUMP_STARTED_MS" 1>&2
        tar -C "$snap" -czf - .
      ' > "$APPDB_OUT"; then
    echo "✔ Wrote $(du -h "$APPDB_OUT" | cut -f1) → $APPDB_OUT"
    echo "  Restore app data with:  scripts/app-dbs-restore.sh $APPDB_OUT"
  else
    rm -f "$APPDB_OUT"
    echo "⚠ app-db snapshot FAILED — per-app SQLite NOT backed up (Postgres dump is intact)." >&2
    echo "  See the output above; re-run once the app container is healthy." >&2
    FAILED_PARTS="$FAILED_PARTS app-dbs"
  fi
fi

# --- Sqlite-native table workbooks -------------------------------------------
# Same contract as the app-dbs half: VACUUM INTO snapshots inside the app
# container (consistent under concurrent writes), tarred to the host. Loud but
# non-fatal; a box with no table-dbs dir yet (no compose refresh, or no
# file-backed tables) is "nothing to back up", not a failure.
TABLEDB_OUT="${DUMP_DIR}/mantle-table-dbs-${TS}.tgz"
if ! running "$APP_CONTAINER"; then
  echo "⚠ app container '$APP_CONTAINER' not running — table workbooks NOT backed up." >&2
  FAILED_PARTS="$FAILED_PARTS table-dbs"
elif ! docker exec "$APP_CONTAINER" sh -c 'test -d "${TABLE_DB_DIR:-/data/table-dbs}"'; then
  echo "▷ no table workbooks yet in '$APP_CONTAINER' — skipping table SQLite."
else
  echo "▶ Snapshotting table workbooks via '$APP_CONTAINER' → $TABLEDB_OUT"
  if docker exec -e DUMP_STARTED_MS="$DUMP_STARTED_MS" "$APP_CONTAINER" sh -c '
        set -e
        find "${TMPDIR:-/tmp}" -maxdepth 1 -name "tabledbsnap.*" -mmin +1440 -exec rm -rf {} + 2>/dev/null || true
        snap=$(mktemp -d "${TMPDIR:-/tmp}/tabledbsnap.XXXXXX")
        trap "rm -rf \"$snap\"" EXIT
        pnpm -C server/web exec bun --no-env-file scripts/backup-table-dbs.ts "$snap" "$DUMP_STARTED_MS" 1>&2
        tar -C "$snap" -czf - .
      ' > "$TABLEDB_OUT"; then
    echo "✔ Wrote $(du -h "$TABLEDB_OUT" | cut -f1) → $TABLEDB_OUT"
    echo "  Restore table data by untarring into \${MANTLE_DATA_DIR}/table-dbs"
  else
    rm -f "$TABLEDB_OUT"
    echo "⚠ table-db snapshot FAILED — table workbooks NOT backed up (Postgres dump is intact)." >&2
    FAILED_PARTS="$FAILED_PARTS table-dbs"
  fi
fi

# --- Personal-space file bytes (member logins) -------------------------------
# Plain files under MANTLE_SPACES_ROOT (<spaceId>/files/<nodeId>), written
# once per upload and never edited in place, so a tar is consistent enough.
# Loud but non-fatal; a box whose compose predates the spaces mount, or with
# no member uploads yet, has nothing to back up.
SPACES_OUT="${DUMP_DIR}/mantle-spaces-${TS}.tgz"
if ! running "$APP_CONTAINER"; then
  echo "⚠ app container '$APP_CONTAINER' not running — personal-space files NOT backed up." >&2
  FAILED_PARTS="$FAILED_PARTS spaces"
elif ! docker exec "$APP_CONTAINER" sh -c 'test -n "$MANTLE_SPACES_ROOT" && test -d "$MANTLE_SPACES_ROOT"'; then
  echo "▷ no personal-space files in '$APP_CONTAINER' — skipping."
else
  echo "▶ Archiving personal-space files via '$APP_CONTAINER' → $SPACES_OUT"
  if docker exec "$APP_CONTAINER" sh -c \
      'tar -C "$MANTLE_SPACES_ROOT" --exclude=./.upload-spool -czf - .' > "$SPACES_OUT"; then
    echo "✔ Wrote $(du -h "$SPACES_OUT" | cut -f1) → $SPACES_OUT"
    echo "  scripts/db-restore.sh restores personal-space files with the dump"
  else
    rm -f "$SPACES_OUT"
    echo "⚠ personal-space archive FAILED — member files NOT backed up (Postgres dump is intact)." >&2
    FAILED_PARTS="$FAILED_PARTS spaces"
  fi
fi

echo "  Restore Postgres with:  scripts/db-restore.sh $OUT"

if [ -n "$FAILED_PARTS" ]; then
  echo "⚠ INCOMPLETE backup set ${TS}: NOT backed up:${FAILED_PARTS}" >&2
  if [ "${MANTLE_DUMP_STRICT:-}" = 1 ]; then
    echo "✗ MANTLE_DUMP_STRICT=1: exiting non-zero (the parts above were kept)." >&2
    exit 3
  fi
fi
