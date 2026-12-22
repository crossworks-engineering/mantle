#!/usr/bin/env bash
# runs-on: mac. A dev or operator machine, the Mac included: keep it bash 3.2 and BSD-tool safe.
#
# Behavioural tests for the deploy shell: the root install.sh bootstrap and
# infra/updater/updater.sh, run against a FAKE stack with a stubbed docker.
# No daemon, no network, no box. Run by hand from anywhere in the repo:
#
#   bash scripts/test-deploy-scripts.sh
#   TEST_SH=dash bash scripts/test-deploy-scripts.sh   # closer to busybox ash
#
# Not wired into `bun run verify`: the test suite (server/web/lib/*.test.ts)
# lifts single functions out of updater.sh and pins its literals; this
# exercises whole flows and needs a shell, not node. A one-file test
# that execFileSyncs this script would wire it in.
#
# What is covered, and the finding behind each:
#   install: a bundle install seeds every .release baseline; the raw-fetch
#            path creates infra/caddy/{shapes,conf.d} before curl writes there
#   env:     .env rewrites keep the operator's owner and mode (0600 stays 0600)
#   compose: a .env that cannot satisfy the incoming `${VAR:?}` compose
#            refuses the swap, keeps the old file, and names the variables
#   caddy:   shapes are installed before the Caddyfile; a shape change forces
#            the caddy recreate even when the Caddyfile itself is modified
#   scripts: .pre-adopt backups are pruned to the newest three per script;
#            a script the release adds is installed at the updater's startup
#   pull:    install.sh retries a failed image pull with backoff, and never
#            runs `up` on a partial pull; the client step checks the server
#            network exists before joining it
#   setup:   install.sh writes the first-run setup code once, keeps it on a
#            re-run, and --setup-code prints it again (or says "claimed")
#   access:  a re-run with only a component flag keeps the access mode .env
#            already has (domain, localhost, proxy, lan); an access flag wins
#   proxy:   --behind-proxy needs a domain: -y without one stops before
#            .env is written; a re-run never keeps a host-less https://
#   onboard: onboard.sh pipes secrets from files on stdin, never in argv
#   sanity:  Caddy's own HTTP->HTTPS redirect is not reported as "not Mantle"

#   dump:    db-dump.sh strict mode exits non-zero when any of the four parts
#            failed, and writes into MANTLE_DUMP_DIR
#            and two runs at the same time keep their own snapshot folder
#   backup:  the updater's pre-roll backup (strict, retention, disk check,
#            opt-out) and a whole roll refused with nothing changed when it fails
#   floor:   a roll below v0.232.318 is refused with nothing changed while any
#            client login exists (or they cannot be counted), unless .env says so
#   prune:   after an OK roll only old mantle-server / mantle-client /
#            mantle-parser images go (the rollback set, the running set, the
#            two newest of each and other repositories stay), and the removed
#            media sidecar's images but its rollback one
#   sandbox: on a box with sandboxes on, the pinned sandbox base image is
#            pulled only with enough free disk (a failed pull not retried at
#            startup for six hours), and old <ns>/mantle-sandbox images go but
#            the pin, the pin before the roll, the recorded pins, the two
#            newest and every image a container was made from
#   roll:    scripts/roll.sh backs up first (its own exit status), requests
#            only the target, and stops loudly on a lost app, sandbox or
#            app-db file; a Control Center of before its move to an edition
#            is refused a release that no longer reads its key
#   maint:   scripts/box-maintain.sh starts a --rm sibling of mantle_web with
#            its own memory, hands the env over a pipe (never argv or disk),
#            refuses a second maintenance run on the box, and mounts the files
#            folder writable only when asked
#   sso:     scripts/sso-env.sh writes only the sign-in lines, refuses a value
#            that is not a GUID or a safe label, keeps .env's mode, backs it up
#            first, prints no value, and a dry run or a second run writes nothing

# Test code: single-quoted shell bodies are expanded by the shell they are
# handed to (SC2016), and ls over fixture dirs whose names we chose is fine
# (SC2010, SC2012). File-wide, so it sits before the first command.
# shellcheck disable=SC2010,SC2012,SC2016

set -euo pipefail
# Drop every GIT_* variable first. Run from a git hook (pre-push runs bun run
# verify, which runs this), git exports GIT_DIR and friends for the REAL repo,
# and any git command in here would then write to it, not to a temp repo.
while IFS= read -r gv; do unset "$gv"; done < <(env | sed -n 's/^\(GIT_[A-Za-z0-9_]*\)=.*/\1/p')
if env | grep -q '^GIT_'; then
  echo "refusing to run: a GIT_* variable is still set, and git here would act on the real repo" >&2
  exit 1
fi

ROOT=$(cd "$(dirname "$0")/.." && pwd)
SH=${TEST_SH:-sh}
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
PASS=0; FAIL=0

ok()   { PASS=$((PASS + 1)); printf '  ok   %s\n' "$*"; }
fail() { FAIL=$((FAIL + 1)); printf '  FAIL %s\n' "$*" >&2; }
check() { # <description> <command...>: pass when the command succeeds
  local d="$1"; shift
  if "$@" >/dev/null 2>&1; then ok "$d"; else fail "$d"; fi
}
same() { cmp -s "$1" "$2"; }
mode_of() { stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1"; }
owner_of() { stat -c '%u:%g' "$1" 2>/dev/null || stat -f '%u:%g' "$1"; }

# ── the docker stub ──────────────────────────────────────────────────────────
# A shell function the sourced updater calls instead of the CLI. `create`
# returns a fake id, `cp` copies out of $FAKE_IMG (the image's /app/release),
# and `compose ... config -q` does what compose does with `${VAR:?}`: fails
# naming the first variable the --env-file cannot supply.
DOCKER_STUB='
docker() {
  case "$1" in
    create) echo fakecid; return 0 ;;
    rm|pull) return 0 ;;
    cp)
      src=${2#*:}; src=${src#/app/release/}
      if [ -d "$FAKE_IMG/$src" ]; then cp -R "$FAKE_IMG/$src" "$3"
      elif [ -f "$FAKE_IMG/$src" ]; then cp "$FAKE_IMG/$src" "$3"
      else echo "stub: no $src in fake image" >&2; return 1; fi
      return 0 ;;
    compose)
      shift; envf=""; files=""
      while [ $# -gt 0 ]; do
        case "$1" in
          -f) files="$files $2"; shift 2 ;;
          --env-file) envf=$2; shift 2 ;;
          --project-directory) shift 2 ;;
          config)
            for f in $files; do
              for v in $(sed -n "s/.*\${\([A-Za-z_][A-Za-z0-9_]*\):?.*/\1/p" "$f"); do
                grep -q "^$v=." "$envf" 2>/dev/null \
                  || { echo "required variable $v is missing a value: set it in .env" >&2; return 1; }
              done
            done
            return 0 ;;
          *) shift ;;
        esac
      done
      return 0 ;;
  esac
  return 0
}
'

# updater_run <stack> <sig> <fake-image> <body>: source updater.sh in library
# mode under $SH with the stub in place, then run <body> in that shell.
updater_run() {
  MANTLE_STACK_DIR="$1" MANTLE_SIGNAL_DIR="$2" FAKE_IMG="$3" MANTLE_UPDATER_LIB=1 \
    "$SH" -c "$DOCKER_STUB
. '$ROOT/infra/updater/updater.sh'
$4"
}

# fake_stack <dir>: a minimal pristine stack (compose + baseline, .env, sig).
fake_stack() {
  mkdir -p "$1/stack/infra/caddy/shapes" "$1/stack/scripts" "$1/sig" "$1/img/caddy-shapes" "$1/img/scripts"
  printf 'services: {web: {image: old}}\n' > "$1/stack/docker-compose.yml"
  cp "$1/stack/docker-compose.yml" "$1/stack/docker-compose.yml.release"
  printf 'MANTLE_IMAGE_NAMESPACE=test\nMANTLE_MASTER_KEY=k\nSESSION_SECRET=s\n' > "$1/stack/.env"
  chmod 600 "$1/stack/.env"
  : > "$1/sig/update.log"
}

# ═════════════════════════════════════════════════════════════════════════════
echo "install.sh: baselines on both fetch paths"
# A fake `docker` on PATH satisfies the prerequisite checks; the bundle's
# scripts/install.sh is replaced by a stub so the bootstrap's own work (fetch,
# unpack, seed) is what gets tested, hermetically.
mkdir -p "$WORK/bin"
printf '#!/bin/sh\nexit 0\n' > "$WORK/bin/docker"; chmod +x "$WORK/bin/docker"
SCRIPTS='db-dump.sh db-restore.sh install.sh sanity.sh compose-adopt.sh uninstall.sh onboard.sh peer-link.sh'
RELEASE_FILES='docker-compose.yml docker-compose.client.yml docker-compose.core.yml infra/caddy/Caddyfile infra/caddy/shapes/same-origin.caddy infra/caddy/shapes/split.caddy'

# The tree both paths serve: the worktree's real files, one stub.
TREE="$WORK/tree/mantle-deploy"
mkdir -p "$TREE/scripts"
cp "$ROOT"/docker-compose.yml "$ROOT"/docker-compose.client.yml "$ROOT"/docker-compose.core.yml "$ROOT"/.env.prod.example "$ROOT"/install.sh "$TREE/"
cp -R "$ROOT/infra" "$TREE/infra"
for s in $SCRIPTS; do cp "$ROOT/scripts/$s" "$TREE/scripts/$s"; done
printf '#!/bin/sh\necho "stub configurator: $*"\n' > "$TREE/scripts/install.sh"

assert_seeded() { # <home> <label>
  local home="$1" label="$2" f
  for f in $RELEASE_FILES; do
    check "$label: $f.release seeded and identical" same "$home/$f" "$home/$f.release"
  done
  for f in $SCRIPTS; do
    check "$label: scripts/$f.release seeded and identical" same "$home/scripts/$f" "$home/scripts/$f.release"
  done
  check "$label: infra/caddy/conf.d exists" test -d "$home/infra/caddy/conf.d"
  check "$label: infra/caddy/shapes exists" test -d "$home/infra/caddy/shapes"
}

# bundle path: a release tarball + SHA256SUMS served over file://
TAG=v9.9.9-test
REL="$WORK/releases/download/$TAG"; mkdir -p "$REL"
tar -C "$WORK/tree" -czf "$REL/mantle-deploy-$TAG.tar.gz" mantle-deploy
if command -v sha256sum >/dev/null 2>&1; then (cd "$REL" && sha256sum "mantle-deploy-$TAG.tar.gz" > SHA256SUMS)
else (cd "$REL" && shasum -a 256 "mantle-deploy-$TAG.tar.gz" > SHA256SUMS); fi
if PATH="$WORK/bin:$PATH" MANTLE_REPO_RELEASES="file://$WORK/releases" MANTLE_CHANNEL="$TAG" \
   MANTLE_HOME="$WORK/home-bundle" MANTLE_YES=1 MANTLE_SKIP_START=1 \
   "$BASH" "$ROOT/install.sh" > "$WORK/install-bundle.log" 2>&1; then
  ok "bundle install ran to completion"
else
  fail "bundle install exited non-zero (see below)"; sed 's/^/    /' "$WORK/install-bundle.log"
fi
assert_seeded "$WORK/home-bundle" "bundle"

# raw path (MANTLE_CHANNEL=main, also the fallback when the release lookup
# fails): file-by-file fetch into a tree that must already have its dirs.
RAW="$WORK/raw/main"; mkdir -p "$RAW"
cp -R "$TREE/." "$RAW/"
if PATH="$WORK/bin:$PATH" MANTLE_REPO_RAW="file://$WORK/raw" MANTLE_CHANNEL=main \
   MANTLE_HOME="$WORK/home-raw" MANTLE_YES=1 MANTLE_SKIP_START=1 \
   "$BASH" "$ROOT/install.sh" > "$WORK/install-raw.log" 2>&1; then
  ok "raw fetch install ran to completion (shapes dir existed before curl -o)"
else
  fail "raw fetch install exited non-zero (see below)"; sed 's/^/    /' "$WORK/install-raw.log"
fi
assert_seeded "$WORK/home-raw" "raw"

# ═════════════════════════════════════════════════════════════════════════════
echo "updater.sh: .env keeps owner and mode"
T="$WORK/env"; fake_stack "$T"
printf 'MANTLE_CLIENT_IMAGE_TAG=v0\nMANTLE_IMAGE_NAMESPACE=test\n' > "$T/stack/.env"; chmod 600 "$T/stack/.env"
before_owner=$(owner_of "$T/stack/.env")
( umask 022; updater_run "$T/stack" "$T/sig" "$T/img" 'persist_env MANTLE_CLIENT_IMAGE_TAG v1' )
check "rewrite: value updated" grep -qx 'MANTLE_CLIENT_IMAGE_TAG=v1' "$T/stack/.env"
check "rewrite: other lines intact" grep -qx 'MANTLE_IMAGE_NAMESPACE=test' "$T/stack/.env"
check "rewrite: mode stays 600" test "$(mode_of "$T/stack/.env")" = 600
check "rewrite: owner unchanged" test "$(owner_of "$T/stack/.env")" = "$before_owner"
check "rewrite: no temp file left" test ! -e "$T/stack/.env.updater-tmp"
( umask 022; updater_run "$T/stack" "$T/sig" "$T/img" 'persist_env MANTLE_NEW_VAR x' )
check "append: value added" grep -qx 'MANTLE_NEW_VAR=x' "$T/stack/.env"
check "append: mode stays 600" test "$(mode_of "$T/stack/.env")" = 600
chmod 640 "$T/stack/.env"
( umask 022; updater_run "$T/stack" "$T/sig" "$T/img" 'persist_env MANTLE_CLIENT_IMAGE_TAG v2' )
check "rewrite: an operator-chosen 640 is preserved" test "$(mode_of "$T/stack/.env")" = 640
# the MANTLE_IMAGE_TAG write in the roll goes through the same path
chmod 600 "$T/stack/.env"
( umask 022; updater_run "$T/stack" "$T/sig" "$T/img" 'persist_env MANTLE_IMAGE_TAG v3' )
check "image tag: written" grep -qx 'MANTLE_IMAGE_TAG=v3' "$T/stack/.env"
check "image tag: mode stays 600" test "$(mode_of "$T/stack/.env")" = 600

# ═════════════════════════════════════════════════════════════════════════════
echo "updater.sh: the runtime role's line (plan v3.2 S4a)"
# A docker that plays a running mantle_web whose environment is FAKE_WEB_ENV
# (one NAME=value a line); FAKE_WEB=down: no running mantle_web;
# FAKE_WEB=broken: running, but its environment cannot be read.
RRL_DOCKER='
docker() {
  case "$1" in
    inspect) [ "${FAKE_WEB:-up}" = down ] || echo true; return 0 ;;
    exec) [ "${FAKE_WEB:-up}" = broken ] && return 1; printf "%b" "$FAKE_WEB_ENV"; return 0 ;;
  esac
  return 0
}'
rrl() { # <stack dir> <env lines> [FAKE_WEB]: run ensure_runtime_role_line; output in $T/rrl.out
  ( umask 022; FAKE_WEB_ENV="$2" FAKE_WEB="${3:-up}" \
    updater_run "$1" "$T/sig" "$T/img" "$RRL_DOCKER
ensure_runtime_role_line" > "$T/rrl.out" 2>&1 ) || echo "exit $?" >> "$T/rrl.out"
}
T="$WORK/rrl"; fake_stack "$T"
rrl "$T/stack" 'PATH=/bin\nMANTLE_DB_RUNTIME_ROLE=1\n'
check "no line, the container says 1: 1 appended" grep -qx 'MANTLE_DB_RUNTIME_ROLE=1' "$T/stack/.env"
check "no line, the container says 1: the other lines intact" grep -qx 'MANTLE_MASTER_KEY=k' "$T/stack/.env"
check "no line, the container says 1: the log names the source" grep -q 'wrote 1, from the running mantle_web' "$T/rrl.out"
check "append: the mode stays 600" test "$(mode_of "$T/stack/.env")" = 600
cp "$T/stack/.env" "$T/env.after"
rrl "$T/stack" 'PATH=/bin\nMANTLE_DB_RUNTIME_ROLE=0\n'
check "a rerun changes nothing (the line kept, though the container now says 0)" same "$T/stack/.env" "$T/env.after"
check "a rerun says it kept the line" grep -q 'kept as it is' "$T/rrl.out"

T="$WORK/rrl0"; fake_stack "$T"; chmod 640 "$T/stack/.env"; before_owner=$(owner_of "$T/stack/.env")
rrl "$T/stack" 'PATH=/bin\nHOME=/app\n'
check "no line, unset in the container: 0 appended" grep -qx 'MANTLE_DB_RUNTIME_ROLE=0' "$T/stack/.env"
check "append: an operator-chosen 640 is kept" test "$(mode_of "$T/stack/.env")" = 640
check "append: the owner is kept" test "$(owner_of "$T/stack/.env")" = "$before_owner"
cp "$T/stack/.env" "$T/env.after"
rrl "$T/stack" 'PATH=/bin\nMANTLE_DB_RUNTIME_ROLE=1\n'
check "0 kept (the container says 1 now)" same "$T/stack/.env" "$T/env.after"

T="$WORK/rrl-down"; fake_stack "$T"
rrl "$T/stack" '' down
check "no running mantle_web: 0 appended" grep -qx 'MANTLE_DB_RUNTIME_ROLE=0' "$T/stack/.env"
check "no running mantle_web: the log says .env" grep -q 'wrote 0, from .env' "$T/rrl.out"

T="$WORK/rrl-1"; fake_stack "$T"; printf 'MANTLE_DB_RUNTIME_ROLE=1\n' >> "$T/stack/.env"; cp "$T/stack/.env" "$T/env.before"
rrl "$T/stack" 'PATH=/bin\n'
check "1 kept (unset in the container)" same "$T/stack/.env" "$T/env.before"

T="$WORK/rrl-x"; fake_stack "$T"; printf 'export MANTLE_DB_RUNTIME_ROLE="yes"\n' >> "$T/stack/.env"; cp "$T/stack/.env" "$T/env.before"
rrl "$T/stack" 'PATH=/bin\n'
check "an export or quoted line is a line: kept" same "$T/stack/.env" "$T/env.before"

T="$WORK/rrl-crlf"; fake_stack "$T"; printf 'MANTLE_DB_RUNTIME_ROLE=1\r\n' >> "$T/stack/.env"; cp "$T/stack/.env" "$T/env.before"
rrl "$T/stack" 'PATH=/bin\n'
check "a CRLF line is a line: kept" same "$T/stack/.env" "$T/env.before"

T="$WORK/rrl-nonl"; fake_stack "$T"; printf 'MANTLE_IMAGE_NAMESPACE=test\nSESSION_SECRET=s' > "$T/stack/.env"
rrl "$T/stack" 'MANTLE_DB_RUNTIME_ROLE=1\n'
check "no trailing newline: the last line stays whole" grep -qx 'SESSION_SECRET=s' "$T/stack/.env"
check "no trailing newline: the new line is its own" grep -qx 'MANTLE_DB_RUNTIME_ROLE=1' "$T/stack/.env"

T="$WORK/rrl-comment"; fake_stack "$T"; printf '# MANTLE_DB_RUNTIME_ROLE=1\n' >> "$T/stack/.env"
rrl "$T/stack" 'PATH=/bin\n'
check "a commented line is no line: the running value (unset, 0) appended" grep -qx 'MANTLE_DB_RUNTIME_ROLE=0' "$T/stack/.env"
check "a commented line is no line: the comment kept" grep -qx '# MANTLE_DB_RUNTIME_ROLE=1' "$T/stack/.env"

T="$WORK/rrl-dup"; fake_stack "$T"; printf 'MANTLE_DB_RUNTIME_ROLE=0\nMANTLE_DB_RUNTIME_ROLE=1\n' >> "$T/stack/.env"; cp "$T/stack/.env" "$T/env.before"
rrl "$T/stack" 'MANTLE_DB_RUNTIME_ROLE=1\n'
check "duplicate lines: kept as they are" same "$T/stack/.env" "$T/env.before"

T="$WORK/rrl-noenv"; fake_stack "$T"; rm -f "$T/stack/.env"
rrl "$T/stack" 'MANTLE_DB_RUNTIME_ROLE=1\n'
check "no .env: none created" test ! -e "$T/stack/.env"
check "no .env: non-zero, said" sh -c "grep -q 'no readable .env' '$T/rrl.out' && grep -q '^exit 1' '$T/rrl.out'"

T="$WORK/rrl-on"; fake_stack "$T"
rrl "$T/stack" 'MANTLE_DB_RUNTIME_ROLE= On \n'
check "the value as the app reads it: ' On ' is 1" grep -qx 'MANTLE_DB_RUNTIME_ROLE=1' "$T/stack/.env"

T="$WORK/rrl-broken"; fake_stack "$T"; cp "$T/stack/.env" "$T/env.before"
rrl "$T/stack" '' broken
check "the running container cannot be read: nothing written" same "$T/stack/.env" "$T/env.before"
check "the running container cannot be read: non-zero, said" sh -c "grep -q 'could not read' '$T/rrl.out' && grep -q '^exit 1' '$T/rrl.out'"

T="$WORK/rrl-rw"; fake_stack "$T"; printf 'MANTLE_DB_RUNTIME_ROLE=0\n' >> "$T/stack/.env"; chmod 640 "$T/stack/.env"
before_owner=$(owner_of "$T/stack/.env")
( umask 022; updater_run "$T/stack" "$T/sig" "$T/img" 'persist_env MANTLE_DB_RUNTIME_ROLE 1' )
check "rewrite through persist_env: the value changed" grep -qx 'MANTLE_DB_RUNTIME_ROLE=1' "$T/stack/.env"
check "rewrite: one line, not two" test "$(grep -c '^MANTLE_DB_RUNTIME_ROLE=' "$T/stack/.env")" = 1
check "rewrite: the mode stays 640" test "$(mode_of "$T/stack/.env")" = 640
check "rewrite: the owner is kept" test "$(owner_of "$T/stack/.env")" = "$before_owner"

check "the roll calls it after the image tag, before compose" sh -c "
  a=\$(grep -n 'persist_env MANTLE_IMAGE_TAG \"\$TARGET\"' '$ROOT/infra/updater/updater.sh' | head -1 | cut -d: -f1)
  b=\$(grep -n '^    ensure_runtime_role_line ' '$ROOT/infra/updater/updater.sh' | head -1 | cut -d: -f1)
  c=\$(grep -n 'refresh_compose \"\$TARGET\"' '$ROOT/infra/updater/updater.sh' | head -1 | cut -d: -f1)
  [ -n \"\$a\" ] && [ -n \"\$b\" ] && [ -n \"\$c\" ] && [ \"\$a\" -lt \"\$b\" ] && [ \"\$b\" -lt \"\$c\" ]"
check "install.sh writes 1 on a fresh box only" sh -c "grep -q 'FRESH_BOX -eq 1 ]] && ! grep -qE' '$ROOT/scripts/install.sh' && grep -q 'upsert MANTLE_DB_RUNTIME_ROLE 1' '$ROOT/scripts/install.sh'"
check ".env.example shows it set" grep -qx 'MANTLE_DB_RUNTIME_ROLE=1' "$ROOT/.env.example"
# The fail-open branches throw: the box line says
# "gone", and no query counts their old miss rows.
check "box: the fail-open line reads gone, not a count" sh -c "
  grep -q ' fail_open_branches gone\$' '$ROOT/scripts/arch-scoreboard-box.sh' &&
  ! grep -q 'fail-open:%' '$ROOT/scripts/arch-scoreboard-box.sh'"
check "box: the narrow counts read all time (no window)" sh -c "
  sed -n '/^narrow=/,/^SQL\$/p' '$ROOT/scripts/arch-scoreboard-box.sh' | grep -q 'narrow-denied' &&
  ! sed -n '/^narrow=/,/^SQL\$/p' '$ROOT/scripts/arch-scoreboard-box.sh' | grep -q 'interval'"
check "box: an unreadable .env reads n/a, not 0" sh -c "
  grep -q '\[ -r \"\$env_stack/.env\" \]' '$ROOT/scripts/arch-scoreboard-box.sh' &&
  grep -q '\[ -r \"\$stack/.env\" \]' '$ROOT/scripts/arch-scoreboard-box.sh' &&
  ! grep -q '\[ -f \"\$stack/.env\" \]' '$ROOT/scripts/arch-scoreboard-box.sh'"

# ═════════════════════════════════════════════════════════════════════════════
echo "updater.sh: a .env that cannot satisfy the incoming compose refuses the swap"
T="$WORK/compose"; fake_stack "$T"
cat > "$T/img/docker-compose.yml" <<'YML'
services:
  postgres: {environment: {POSTGRES_PASSWORD: "${POSTGRES_PASSWORD:?set it in .env}"}}
  objectstore: {environment: {S3_ACCESS_KEY: "${S3_ACCESS_KEY:?set it}", S3_SECRET_KEY: "${S3_SECRET_KEY:?set it}"}}
  web: {environment: {SESSION_SECRET: "${SESSION_SECRET:?required}", MANTLE_MASTER_KEY: "${MANTLE_MASTER_KEY:?required}"}}
YML
printf 'MANTLE_IMAGE_NAMESPACE=test\nMANTLE_MASTER_KEY=k\nSESSION_SECRET=s\nS3_ACCESS_KEY=minio\n' > "$T/stack/.env"
out=$(updater_run "$T/stack" "$T/sig" "$T/img" 'refresh_compose v1 >/dev/null; echo "REFRESH=$REFRESH"')
check "outcome is incompatible-env" test "$out" = "REFRESH=incompatible-env"
check "box compose untouched" same "$T/stack/docker-compose.yml" "$T/stack/docker-compose.yml.release"
check "box compose still the old one" grep -q 'image: old' "$T/stack/docker-compose.yml"
check "no .prev written (nothing was swapped)" test ! -e "$T/stack/docker-compose.yml.prev"
check "no incoming temp left" test ! -e "$T/stack/.compose-incoming.tmp"
check "log names POSTGRES_PASSWORD as missing" grep -q 'Missing from .env:.*POSTGRES_PASSWORD' "$T/sig/update.log"
check "log names S3_SECRET_KEY as missing" grep -q 'Missing from .env:.*S3_SECRET_KEY' "$T/sig/update.log"
check "log does NOT list the S3_ACCESS_KEY the box has" sh -c "! grep -q 'Missing from .env:.*S3_ACCESS_KEY' '$T/sig/update.log'"
check "log gives the POSTGRES_PASSWORD line to add" grep -qx '    POSTGRES_PASSWORD=postgres' "$T/sig/update.log"
check "log gives the S3_SECRET_KEY line to add" grep -qx '    S3_SECRET_KEY=minio12345' "$T/sig/update.log"
check "log says to continue on the existing compose" grep -q 'Continuing on the EXISTING compose' "$T/sig/update.log"
# operator adds the lines, next request lands the swap
printf 'POSTGRES_PASSWORD=postgres\nS3_SECRET_KEY=minio12345\n' >> "$T/stack/.env"
out=$(updater_run "$T/stack" "$T/sig" "$T/img" 'refresh_compose v1 >/dev/null; echo "REFRESH=$REFRESH"')
check "after fixing .env the compose refreshes" test "$out" = "REFRESH=refreshed"
check "live compose is the canonical" same "$T/stack/docker-compose.yml" "$T/img/docker-compose.yml"
check "baseline follows" same "$T/stack/docker-compose.yml.release" "$T/img/docker-compose.yml"
check ".prev holds the old compose" grep -q 'image: old' "$T/stack/docker-compose.yml.prev"
# a hand-edited compose is still reported as modified, not as incompatible
printf '# local edit\n' >> "$T/stack/docker-compose.yml"
printf 'services: {web: {image: newer}}\n' > "$T/img/docker-compose.yml"
out=$(updater_run "$T/stack" "$T/sig" "$T/img" 'refresh_compose v2 >/dev/null; echo "REFRESH=$REFRESH"')
check "modified compose still reads modified" test "$out" = "REFRESH=modified"

# ═════════════════════════════════════════════════════════════════════════════
echo "updater.sh: caddy shapes first; recreate forced on ANY front-door change"
caddy_case() { # <name>: a fresh stack + image with pristine Caddyfile and shapes
  T="$WORK/caddy-$1"; fake_stack "$T"
  printf 'old caddyfile\n' > "$T/stack/infra/caddy/Caddyfile"; cp "$T/stack/infra/caddy/Caddyfile" "$T/stack/infra/caddy/Caddyfile.release"
  for s in same-origin split; do
    printf 'old %s\n' "$s" > "$T/stack/infra/caddy/shapes/$s.caddy"; cp "$T/stack/infra/caddy/shapes/$s.caddy" "$T/stack/infra/caddy/shapes/$s.caddy.release"
    cp "$T/stack/infra/caddy/shapes/$s.caddy" "$T/img/caddy-shapes/$s.caddy"
  done
  cp "$T/stack/infra/caddy/Caddyfile" "$T/img/Caddyfile"
}
caddy_probe='IMG=test/mantle-server:v1; refresh_caddy v1 >/dev/null; echo "CADDY_REFRESH=$CADDY_REFRESH CADDY_RECREATE=$CADDY_RECREATE"'

caddy_case current
out=$(updater_run "$T/stack" "$T/sig" "$T/img" "$caddy_probe")
check "nothing changed: current, no recreate" test "$out" = "CADDY_REFRESH=current CADDY_RECREATE="

caddy_case shape-only
printf 'new same-origin\n' > "$T/img/caddy-shapes/same-origin.caddy"
out=$(updater_run "$T/stack" "$T/sig" "$T/img" "$caddy_probe")
check "shape changed, Caddyfile current: reads refreshed, recreate forced" test "$out" = "CADDY_REFRESH=refreshed CADDY_RECREATE=1"
check "shape installed" same "$T/stack/infra/caddy/shapes/same-origin.caddy" "$T/img/caddy-shapes/same-origin.caddy"

caddy_case modified-caddyfile
printf 'hand edited\n' >> "$T/stack/infra/caddy/Caddyfile"
printf 'new same-origin\n' > "$T/img/caddy-shapes/same-origin.caddy"
out=$(updater_run "$T/stack" "$T/sig" "$T/img" "$caddy_probe")
check "shape changed under a MODIFIED Caddyfile: modified, recreate STILL forced" test "$out" = "CADDY_REFRESH=modified CADDY_RECREATE=1"
check "modified Caddyfile untouched" grep -q 'hand edited' "$T/stack/infra/caddy/Caddyfile"
check "shape still installed" same "$T/stack/infra/caddy/shapes/same-origin.caddy" "$T/img/caddy-shapes/same-origin.caddy"

caddy_case no-baseline-caddyfile
rm "$T/stack/infra/caddy/Caddyfile.release"; printf 'pre-126 caddyfile\n' > "$T/stack/infra/caddy/Caddyfile"
printf 'new split\n' > "$T/img/caddy-shapes/split.caddy"
out=$(updater_run "$T/stack" "$T/sig" "$T/img" "$caddy_probe")
check "shape changed under a no-baseline Caddyfile: recreate forced" test "$out" = "CADDY_REFRESH=no-baseline CADDY_RECREATE=1"
check "no-baseline message names sudo" grep -q 'sudo sh scripts/compose-adopt.sh --apply' "$T/sig/update.log"
check "no-baseline message names MANTLE_CADDY_SHAPE" grep -q 'MANTLE_CADDY_SHAPE' "$T/sig/update.log"
check "no-baseline message names the caddy recreate" grep -q 'up -d --no-deps --force-recreate caddy' "$T/sig/update.log"

caddy_case caddyfile-only
printf 'new caddyfile\n' > "$T/img/Caddyfile"
out=$(updater_run "$T/stack" "$T/sig" "$T/img" "$caddy_probe")
check "Caddyfile changed, shapes current: refreshed, recreate forced" test "$out" = "CADDY_REFRESH=refreshed CADDY_RECREATE=1"
check "Caddyfile installed" same "$T/stack/infra/caddy/Caddyfile" "$T/img/Caddyfile"

caddy_case ordering
# The image ships a new Caddyfile but NO shapes, and the box has none either
# (adoption impossible): the Caddyfile must NOT be installed.
rm -rf "$T/img/caddy-shapes" "$T/stack/infra/caddy/shapes"/*.caddy*
printf 'new caddyfile importing shapes\n' > "$T/img/Caddyfile"
out=$(updater_run "$T/stack" "$T/sig" "$T/img" "$caddy_probe")
check "missing shapes block the Caddyfile: shape-failed, no recreate" test "$out" = "CADDY_REFRESH=shape-failed CADDY_RECREATE="
check "old Caddyfile still in place" grep -qx 'old caddyfile' "$T/stack/infra/caddy/Caddyfile"
check "log says why" grep -q 'crash-loops caddy' "$T/sig/update.log"

caddy_case adopt-missing-shapes
# pre-126 box: no shape files at all; the image ships them: adopted, and
# the Caddyfile (pristine) refreshes AFTER them.
rm -f "$T/stack/infra/caddy/shapes"/*.caddy*
printf 'new caddyfile\n' > "$T/img/Caddyfile"
out=$(updater_run "$T/stack" "$T/sig" "$T/img" "$caddy_probe")
check "shapes adopted then Caddyfile refreshed" test "$out" = "CADDY_REFRESH=refreshed CADDY_RECREATE=1"
check "same-origin shape adopted with baseline" same "$T/stack/infra/caddy/shapes/same-origin.caddy" "$T/stack/infra/caddy/shapes/same-origin.caddy.release"
check "log order: shape before Caddyfile" sh -c "grep -n 'caddy shape same-origin adopted\|Caddyfile refreshed' '$T/sig/update.log' | head -1 | grep -q 'shape'"

# ═════════════════════════════════════════════════════════════════════════════
echo "updater.sh: .pre-adopt backups pruned to the newest three per script"
T="$WORK/scripts"; fake_stack "$T"
for s in $SCRIPTS; do printf '#!/bin/sh\necho new %s\n' "$s" > "$T/img/scripts/$s"; done
printf '#!/bin/sh\necho old install\n' > "$T/stack/scripts/install.sh"   # no baseline: adopts
for d in 20260101 20260102 20260103 20260104; do : > "$T/stack/scripts/install.sh.pre-adopt.$d-000000"; done
out=$(updater_run "$T/stack" "$T/sig" "$T/img" 'IMG=test/mantle-server:v1; refresh_scripts v1 >/dev/null; echo "SCRIPTS_REFRESH=$SCRIPTS_REFRESH"')
check "scripts refreshed" test "$out" = "SCRIPTS_REFRESH=refreshed"
check "install.sh is the canonical" same "$T/stack/scripts/install.sh" "$T/img/scripts/install.sh"
check "install.sh is executable" test -x "$T/stack/scripts/install.sh"
n=$(ls "$T/stack/scripts"/install.sh.pre-adopt.* | wc -l | tr -d ' ')
check "exactly three backups remain (had 4 + 1 new)" test "$n" = 3
check "the two oldest are gone" sh -c "test ! -e '$T/stack/scripts/install.sh.pre-adopt.20260101-000000' && test ! -e '$T/stack/scripts/install.sh.pre-adopt.20260102-000000'"
check "the newest pre-existing ones survive" sh -c "test -e '$T/stack/scripts/install.sh.pre-adopt.20260103-000000' && test -e '$T/stack/scripts/install.sh.pre-adopt.20260104-000000'"
check "the fresh backup holds the previous copy" sh -c "grep -l 'echo old install' '$T/stack/scripts'/install.sh.pre-adopt.* >/dev/null"
check "other scripts got no backup (they were absent)" sh -c "! ls '$T/stack/scripts'/sanity.sh.pre-adopt.* >/dev/null 2>&1"
# A live file equal to the release copy: its stale baseline follows. A real
# hand edit (live differs from both) keeps both files.
cp "$T/img/scripts/sanity.sh" "$T/stack/scripts/sanity.sh"; printf 'old baseline\n' > "$T/stack/scripts/sanity.sh.release"
printf 'hand edit\n' > "$T/stack/scripts/db-dump.sh"; printf 'old baseline\n' > "$T/stack/scripts/db-dump.sh.release"
updater_run "$T/stack" "$T/sig" "$T/img" 'IMG=test/mantle-server:v1; refresh_scripts v1 >/dev/null' >/dev/null
check "a live copy equal to the release: the baseline follows it" cmp -s "$T/stack/scripts/sanity.sh.release" "$T/img/scripts/sanity.sh"
check "a hand edit: kept, and its baseline too" sh -c "grep -q 'hand edit' '$T/stack/scripts/db-dump.sh' && grep -q 'old baseline' '$T/stack/scripts/db-dump.sh.release'"

# ═════════════════════════════════════════════════════════════════════════════
echo "updater.sh: a script the release adds is installed at startup, not a roll late"
# refresh_scripts runs in the OLD updater with the OLD SCRIPT_NAMES; the copy
# it swaps in re-execs and must fetch what that list missed (onboard.sh).
T="$WORK/topup"; fake_stack "$T"
for s in $SCRIPTS; do printf '#!/bin/sh\necho %s\n' "$s" > "$T/img/scripts/$s"; done
for s in $SCRIPTS; do [ "$s" = onboard.sh ] || { cp "$T/img/scripts/$s" "$T/stack/scripts/$s"; cp "$T/img/scripts/$s" "$T/stack/scripts/$s.release"; }; done
out=$(updater_run "$T/stack" "$T/sig" "$T/img" 'container_image() { echo sha256:running; }; topup_scripts >/dev/null; echo "SCRIPTS_REFRESH=$SCRIPTS_REFRESH IMG=$IMG"')
check "the missing script is installed from the running web image" sh -c "test '$out' = 'SCRIPTS_REFRESH=refreshed IMG=sha256:running' && cmp -s '$T/stack/scripts/onboard.sh' '$T/img/scripts/onboard.sh'"
check "it is executable and has its baseline" sh -c "test -x '$T/stack/scripts/onboard.sh' && test -f '$T/stack/scripts/onboard.sh.release'"
out=$(updater_run "$T/stack" "$T/sig" "$T/img" 'container_image() { echo sha256:running; }; docker() { echo "docker $*" >> "'"$T"'/dockercalls"; }; topup_scripts; echo "SCRIPTS_REFRESH=$SCRIPTS_REFRESH"')
check "nothing missing: a no-op, docker never called" sh -c "test '$out' = 'SCRIPTS_REFRESH=none' && test ! -e '$T/dockercalls'"
rm -f "$T/stack/scripts/onboard.sh" "$T/stack/scripts/onboard.sh.release"
out=$(updater_run "$T/stack" "$T/sig" "$T/img" 'container_image() { :; }; topup_scripts; echo "SCRIPTS_REFRESH=$SCRIPTS_REFRESH"')
check "web not running: nothing to read from, nothing done" sh -c "test '$out' = 'SCRIPTS_REFRESH=none' && test ! -e '$T/stack/scripts/onboard.sh'"
startup=$(grep -n '^  topup_scripts$' "$ROOT/infra/updater/updater.sh" | cut -d: -f1)
loop=$(grep -n '^while true; do$' "$ROOT/infra/updater/updater.sh" | cut -d: -f1)
check "startup calls it before the poll loop" test -n "$startup" -a -n "$loop" -a "${startup:-0}" -lt "${loop:-0}"

# ═════════════════════════════════════════════════════════════════════════════
echo "install.sh: image pull retries, and no 'up' without every image"
# A fresh install (2026-09-28) lost one layer to a reset connection; the pull
# aborted, `up` created 5 of 24 services, and the client step died on a network
# that did not exist. The functions are lifted out of install.sh and run for
# real under bash, with the compose command and `sleep` stubbed.
lift() { # <function>: print its definition from install.sh
  awk -v f="$1" 'index($0, f "() {") == 1 { p = 1 } p { print } p && /^}$/ { exit }' "$ROOT/scripts/install.sh"
}
T="$WORK/pull"; mkdir -p "$T"
PULL_LIB="$(lift pull_with_retry)"
check "pull_with_retry found in install.sh" test -n "$PULL_LIB"
pull_run() { # <failures before success>: run pull_with_retry against a flaky fake
  rm -f "$T/calls" "$T/sleeps"
  FAILS="$1" T="$T" MANTLE_PULL_ATTEMPTS=3 MANTLE_PULL_BACKOFF=10 "$BASH" -c '
warn() { echo "warn: $*"; }
sleep() { echo "$1" >> "$T/sleeps"; }
fake_compose() {
  echo "$*" >> "$T/calls"
  if [ "$(wc -l < "$T/calls")" -le "$FAILS" ]; then echo "read: connection reset by peer"; return 1; fi
  echo pulled
}
PULL_ATTEMPTS="${MANTLE_PULL_ATTEMPTS:-3}"; PULL_BACKOFF="${MANTLE_PULL_BACKOFF:-10}"
set -euo pipefail
'"$PULL_LIB"'
if pull_with_retry Image fake_compose --env-file .env; then echo rc=0; else echo "rc=$?"; fi' 2>&1 || true
}
calls() { wc -l < "$T/calls" | tr -d ' '; }
sleeps() { tr '\n' ' ' < "$T/sleeps" 2>/dev/null | sed 's/ $//'; }

out=$(pull_run 0)
check "clean pull: one attempt, no wait" sh -c "echo '$out' | grep -q 'rc=0' && test $(calls) = 1 && test ! -e '$T/sleeps'"
check "the compose args are passed through, then 'pull -q'" grep -qx -- '--env-file .env pull -q' "$T/calls"
out=$(pull_run 2)
check "a transient failure is retried until it succeeds" sh -c "echo '$out' | grep -q 'rc=0' && test $(calls) = 3"
check "backoff doubles between attempts (10s, 20s)" test "$(sleeps)" = "10 20"
check "each retry is announced" sh -c "echo '$out' | grep -q 'attempt 1 of 3' && echo '$out' | grep -q 'attempt 2 of 3'"
check "compose output is indented, not swallowed" sh -c "echo '$out' | grep -q '^    read: connection reset by peer'"
out=$(pull_run 9)
check "gives up after the last attempt with a non-zero status" sh -c "echo '$out' | grep -q 'rc=1' && test $(calls) = 3"
check "no wait after the last attempt" test "$(sleeps)" = "10 20"

# The gate itself: the server `up` must sit behind a failed-pull exit.
gate=$(grep -n 'if ! pull_with_retry "Image"' "$ROOT/scripts/install.sh" | head -1 | cut -d: -f1)
upl=$(grep -n '"\${COMPOSE\[@\]}" up -d --wait' "$ROOT/scripts/install.sh" | head -1 | cut -d: -f1)
check "the server pull is gated before 'up -d --wait'" test -n "$gate" -a -n "$upl" -a "${gate:-0}" -lt "${upl:-0}"
check "a failed pull exits with the re-run hint" sh -c "sed -n '${gate:-1},${upl:-1}p' '$ROOT/scripts/install.sh' | grep -q 'Re-run the installer, it is safe' && sed -n '${gate:-1},${upl:-1}p' '$ROOT/scripts/install.sh' | grep -q 'exit 1'"
check "the old 'continuing anyway' path is gone" sh -c "! grep -q 'Continuing so the sanity check can report' '$ROOT/scripts/install.sh'"

# ═════════════════════════════════════════════════════════════════════════════
echo "install.sh: the client step checks the server network first"
NET_LIB="$(lift client_network_ready)"
check "client_network_ready found in install.sh" test -n "$NET_LIB"
net_run() { # <stack dir> <network docker knows about>
  STACK_DIR="$1" HAVE_NET="$2" "$BASH" -c '
docker() { [ "$1 $2" = "network inspect" ] && [ "$3" = "$HAVE_NET" ]; }
'"$NET_LIB"'
if client_network_ready; then echo "ready $CLIENT_NET"; else echo "missing $CLIENT_NET"; fi'
}
check "reads the network the real client compose joins (mantle_default)" test "$(net_run "$ROOT" mantle_default)" = "ready mantle_default"
check "reports it missing when docker has no such network" test "$(net_run "$ROOT" nothing)" = "missing mantle_default"
mkdir -p "$T/net"
printf 'services:\n  client-web:\n    networks: [x]\nnetworks:\n  x:\n    external: true\n    name: "brain_default"\nvolumes:\n  v:\n    name: not_this\n' > "$T/net/docker-compose.client.yml"
check "follows a renamed network, quotes stripped" test "$(net_run "$T/net" brain_default)" = "ready brain_default"
check "falls back to mantle_default without a client compose" test "$(net_run "$T/nowhere" mantle_default)" = "ready mantle_default"

# ═════════════════════════════════════════════════════════════════════════════
echo "install.sh: the setup code is generated once, kept, and printed again"
# While auth.users is empty, signup makes its caller the owner; the setup code
# is what stops the first stranger to reach a fresh box from claiming it. A
# whole --skip-up run, with docker, curl and the port probes stubbed on PATH.
T="$WORK/setup"; mkdir -p "$T/bin" "$T/stack/scripts"
cp "$ROOT/docker-compose.yml" "$T/stack/"
cp "$ROOT/scripts/install.sh" "$T/stack/scripts/install.sh"
cat > "$T/bin/docker" <<'STUB'
#!/bin/sh
case "$1 $2" in
  "compose version") echo v2.30.0 ;;
esac
exit 0
STUB
# curl: only the bootstrap-state probe matters here; $CURL_BOOT is its body,
# unset means the brain is not reachable.
cat > "$T/bin/curl" <<'STUB'
#!/bin/sh
[ -n "${CURL_BOOT:-}" ] || exit 7
printf '%s' "$CURL_BOOT"
STUB
printf '#!/bin/sh\nexit 0\n' > "$T/bin/ss"     # nothing listening
# A small /tmp must not fail the installer's disk preflight: report 100 GB free.
printf '#!/bin/sh\necho "Filesystem 1024-blocks Used Available Capacity Mounted"\necho "fake 209715200 0 104857600 0%% /"\n' > "$T/bin/df"
printf '#!/bin/sh\nexit 1\n' > "$T/bin/lsof"
chmod +x "$T/bin/"*
install_run() { # <args...>: run the configurator in the fake stack
  PATH="$T/bin:$PATH" NO_COLOR=1 "$BASH" "$T/stack/scripts/install.sh" "$@" < /dev/null > "$T/out" 2>&1
}
code_line() { grep -E '^MANTLE_SETUP_CODE=' "$T/stack/.env" | cut -d= -f2-; }

if install_run --localhost -y --skip-up --data-dir "$T/stack/data"; then ok "a --skip-up install runs to completion"
else fail "a --skip-up install exited non-zero (see below)"; sed 's/^/    /' "$T/out"; fi
first="$(code_line)"
check "the setup code is written to .env" test -n "$first"
check "4 groups of 5 from the no-look-alikes alphabet" sh -c "echo '$first' | grep -Eqx '[2-9A-HJKMNP-Z]{5}(-[2-9A-HJKMNP-Z]{5}){3}'"
check "--skip-up says how to print it" grep -q 'install.sh --setup-code' "$T/out"
install_run --localhost -y --skip-up --data-dir "$T/stack/data" || true
check "a re-run keeps the same code" test "$(code_line)" = "$first"
check "and writes it once" test "$(grep -c '^MANTLE_SETUP_CODE=' "$T/stack/.env")" = 1
check "a re-run says it was kept" grep -q 'MANTLE_SETUP_CODE kept' "$T/out"
check "a fresh install runs the documents engine" grep -qE '^COMPOSE_PROFILES=(.*,)?documents(,.*)?$' "$T/stack/.env"
install_run --localhost -y --skip-up --data-dir "$T/stack/data" --no-documents || true
check "--no-documents: profile dropped, MANTLE_DOCUMENTS_OFF=1 written" sh -c "
  ! grep -qE '^COMPOSE_PROFILES=.*documents' '$T/stack/.env' && grep -qx 'MANTLE_DOCUMENTS_OFF=1' '$T/stack/.env'"
install_run --localhost -y --skip-up --data-dir "$T/stack/data" || true
check "a re-run with no flag keeps it off" sh -c "! grep -qE '^COMPOSE_PROFILES=.*documents' '$T/stack/.env'"
install_run --localhost -y --skip-up --data-dir "$T/stack/data" --documents || true
check "--documents: on again, the off line dropped" sh -c "
  grep -qE '^COMPOSE_PROFILES=(.*,)?documents' '$T/stack/.env' && ! grep -q '^MANTLE_DOCUMENTS_OFF=' '$T/stack/.env'"
check "two installs do not share a code" sh -c "test \"\$(env PATH='$T/bin':\"\$PATH\" '$BASH' -c \"\$(awk 'index(\$0, \"gen_setup_code() {\") == 1 { p = 1 } p { print } p && /^}\$/ { exit }' '$ROOT/scripts/install.sh'); gen_setup_code\")\" != '$first'"

CURL_BOOT='{"firstRun":true,"setupCodeRequired":true}' install_run --setup-code || true
check "--setup-code prints the code while the brain is unclaimed" grep -q "Setup code: $first" "$T/out"
CURL_BOOT='{"firstRun":false,"setupCodeRequired":false}' install_run --setup-code || true
check "--setup-code says 'already claimed' once an account exists" sh -c "grep -q 'already claimed' '$T/out' && ! grep -q '$first' '$T/out'"
install_run --setup-code || true
check "--setup-code still prints it when the brain cannot be asked" sh -c "grep -q 'Setup code: $first' '$T/out' && grep -q 'Could not ask the brain' '$T/out'"
rm -f "$T/stack/.env"
if install_run --setup-code; then fail "--setup-code without a .env should fail"; else ok "--setup-code without a .env fails and says why"; fi
check "  (it names the fix)" grep -q 'Run scripts/install.sh to create one' "$T/out"

# ═════════════════════════════════════════════════════════════════════════════
echo "install.sh: a re-run keeps the access mode already in .env"
# Re-running the configurator with only a component flag (--core, --helpers,
# --no-sandboxes) used to ask the access question again, and under -y fall
# back to plain HTTP on the network: a domain box silently lost HTTPS. Same
# stubbed --skip-up run as above, plus DNS and interface stubs, so a domain
# resolves NOWHERE: the kept mode must survive even that.
T="$WORK/access"; mkdir -p "$T/bin" "$T/stack/scripts"
cp "$ROOT/docker-compose.yml" "$ROOT/docker-compose.core.yml" "$T/stack/"
cp "$ROOT/scripts/install.sh" "$T/stack/scripts/install.sh"
cp "$WORK/setup/bin/"* "$T/bin/"
for c in getent dig host; do printf '#!/bin/sh\nexit 0\n' > "$T/bin/$c"; done
printf '#!/bin/sh\necho 10.0.0.5\n' > "$T/bin/hostname"
chmod +x "$T/bin/"*
acc_run() { # <args...>
  PATH="$T/bin:$PATH" NO_COLOR=1 "$BASH" "$T/stack/scripts/install.sh" -y --skip-up --data-dir "$T/stack/data" "$@" < /dev/null > "$T/out" 2>&1
}
acc_env() { grep -E "^$1=" "$T/stack/.env" | head -1 | cut -d= -f2-; }
acc_seed() { # <site> <bind> <origin>: a box an earlier install configured
  rm -rf "$T/stack/.env" "$T/stack/data"; mkdir -p "$T/stack/data/postgres"
  printf 'MANTLE_SITE_ADDRESS=%s\nMANTLE_BIND_ADDR=%s\nMANTLE_SERVER_ORIGIN=%s\n' "$1" "$2" "$3" > "$T/stack/.env"
}

acc_seed brain.example.com 0.0.0.0 https://brain.example.com
acc_run --core || { fail "a --core re-run on a domain box exited non-zero"; sed 's/^/    /' "$T/out"; }
check "domain: --core -y keeps the hostname as the site address" test "$(acc_env MANTLE_SITE_ADDRESS)" = brain.example.com
check "domain: the origin stays https" test "$(acc_env MANTLE_SERVER_ORIGIN)" = https://brain.example.com
check "domain: no fallback to plain HTTP, though the DNS check found nothing" sh -c "! grep -q 'Falling back to plain HTTP' '$T/out'"
check "domain: it says the mode was kept, and how to change it" grep -q 'Keeping the current access: a domain with HTTPS (brain.example.com)' "$T/out"
check "domain: --core still applied" sh -c "grep -q '^COMPOSE_FILE=.*docker-compose.core.yml' '$T/stack/.env'"

acc_seed :80 127.0.0.1 http://localhost
acc_run --helpers || true
check "localhost: --helpers -y keeps the loopback bind" test "$(acc_env MANTLE_BIND_ADDR)" = 127.0.0.1
check "localhost: the origin stays http://localhost" test "$(acc_env MANTLE_SERVER_ORIGIN)" = http://localhost

acc_seed :80 127.0.0.1 https://brain.example.com
acc_run --no-sandboxes || true
check "behind-proxy: stays on loopback" test "$(acc_env MANTLE_BIND_ADDR)" = 127.0.0.1
check "behind-proxy: stays off port 80" test "$(acc_env MANTLE_HTTP_PORT)" = 8080
check "behind-proxy: the public domain is kept" sh -c "test \"\$(grep '^MANTLE_PUBLIC_URL=' '$T/stack/.env' | cut -d= -f2-)\" = https://brain.example.com && test \"\$(grep '^MANTLE_SERVER_ORIGIN=' '$T/stack/.env' | cut -d= -f2-)\" = https://brain.example.com"

acc_seed :80 0.0.0.0 http://10.0.0.5
acc_run --core || true
check "lan: stays on the network, plain HTTP" sh -c "test \"\$(grep '^MANTLE_BIND_ADDR=' '$T/stack/.env' | cut -d= -f2-)\" = 0.0.0.0 && test \"\$(grep '^MANTLE_SERVER_ORIGIN=' '$T/stack/.env' | cut -d= -f2-)\" = http://10.0.0.5"

acc_seed brain.example.com 0.0.0.0 https://brain.example.com
acc_run --localhost || true
check "an access flag still wins over .env" sh -c "test \"\$(grep '^MANTLE_SITE_ADDRESS=' '$T/stack/.env' | cut -d= -f2-)\" = :80 && test \"\$(grep '^MANTLE_BIND_ADDR=' '$T/stack/.env' | cut -d= -f2-)\" = 127.0.0.1"
check "  (and nothing claims the old mode was kept)" sh -c "! grep -q 'Keeping the current access' '$T/out'"

rm -rf "$T/stack/.env" "$T/stack/data"
acc_run || true
check "a fresh -y install with no .env still defaults to the network (lan)" sh -c "test \"\$(grep '^MANTLE_SITE_ADDRESS=' '$T/stack/.env' | cut -d= -f2-)\" = :80 && test \"\$(grep '^MANTLE_BIND_ADDR=' '$T/stack/.env' | cut -d= -f2-)\" = 0.0.0.0"

# ═════════════════════════════════════════════════════════════════════════════
echo "install.sh: --behind-proxy needs the domain the proxy serves"
# --behind-proxy without --domain wrote MANTLE_PUBLIC_URL=https:// (no host),
# and every share and email link broke. Same stubbed run as the access tests.
pub_url() { grep -E '^MANTLE_PUBLIC_URL=' "$T/stack/.env" 2>/dev/null | head -1 | cut -d= -f2-; }

rm -rf "$T/stack/.env" "$T/stack/data"
if acc_run --behind-proxy; then fail "a fresh --behind-proxy -y without --domain should stop"
else ok "a fresh --behind-proxy -y without --domain stops"; fi
check "  (it names the fix)" grep -q -- '--behind-proxy --domain' "$T/out"
check "  (no host-less public URL is written)" sh -c "! grep -q '^MANTLE_PUBLIC_URL=' '$T/stack/.env' 2>/dev/null"

rm -rf "$T/stack/.env" "$T/stack/data"
if acc_run --behind-proxy --domain "https://"; then fail "--behind-proxy with an empty host should stop"
else ok "--behind-proxy with a host-less --domain stops too"; fi

rm -rf "$T/stack/.env" "$T/stack/data"
acc_run --behind-proxy --domain https://Brain.Example.com/ || { fail "--behind-proxy --domain exited non-zero"; sed 's/^/    /' "$T/out"; }
check "with --domain: the public URL is the bare host" test "$(pub_url)" = https://brain.example.com
check "with --domain: the origin is the same host" test "$(acc_env MANTLE_SERVER_ORIGIN)" = https://brain.example.com
check "with --domain: Caddy stays on loopback, off port 80" sh -c "test \"\$(grep '^MANTLE_BIND_ADDR=' '$T/stack/.env' | cut -d= -f2-)\" = 127.0.0.1 && test \"\$(grep '^MANTLE_HTTP_PORT=' '$T/stack/.env' | cut -d= -f2-)\" = 8080"

rm -rf "$T/stack/.env" "$T/stack/data"
acc_run --domain brain.example.com --behind-proxy || true
check "--domain before --behind-proxy works the same" sh -c "test \"\$(grep '^MANTLE_PUBLIC_URL=' '$T/stack/.env' | cut -d= -f2-)\" = https://brain.example.com && test \"\$(grep '^MANTLE_BIND_ADDR=' '$T/stack/.env' | cut -d= -f2-)\" = 127.0.0.1"

acc_seed :80 127.0.0.1 http://127.0.0.1:8080
printf 'MANTLE_PUBLIC_URL=https://\n' >> "$T/stack/.env"
if acc_run --core; then ok "a re-run of a proxy box with no domain still completes"
else fail "a re-run of a proxy box with no domain exited non-zero"; sed 's/^/    /' "$T/out"; fi
check "  (the host-less https:// is removed)" sh -c "! grep -q '^MANTLE_PUBLIC_URL=' '$T/stack/.env'"
check "  (it says how to set the domain)" grep -q -- '--behind-proxy --domain' "$T/out"
check "  (the proxy mode is kept)" test "$(acc_env MANTLE_BIND_ADDR)" = 127.0.0.1

acc_seed :80 127.0.0.1 http://127.0.0.1:8080
printf 'MANTLE_PUBLIC_URL=https://brain.example.com\n' >> "$T/stack/.env"
acc_run --core || true
check "a kept proxy box reads its domain from the public URL" test "$(pub_url)" = https://brain.example.com

# ═════════════════════════════════════════════════════════════════════════════
echo "onboard.sh: secrets reach the container on stdin, never in argv"
# The terminal wizard takes the owner password and the OpenRouter key from
# files and pipes them in; argv lands in shell history and in `ps`. docker is
# stubbed: it records every argv and whatever arrives on stdin for `exec -T`.
T="$WORK/onboard"; mkdir -p "$T/bin" "$T/stack/scripts"
cp "$ROOT/docker-compose.yml" "$T/stack/"
cp "$ROOT/scripts/onboard.sh" "$T/stack/scripts/onboard.sh"
cat > "$T/bin/docker" <<'STUB'
#!/bin/sh
echo "argv: $*" >> "$T/calls"
case "$*" in
  "compose ps --status running --services") [ -n "${WEB_DOWN:-}" ] || echo web ;;
  *"exec -T web"*) cat > "$T/stdin" ;;
esac
exit 0
STUB
chmod +x "$T/bin/docker"
printf 'pw-%s\n' "s3cret-value" > "$T/pw"; printf 'sk-or-v1-%s\n' "keyvalue" > "$T/key"
onboard_run() { rm -f "$T/calls" "$T/stdin"; T="$T" PATH="$T/bin:$PATH" "$BASH" "$T/stack/scripts/onboard.sh" "$@" < /dev/null > "$T/out" 2>&1; }
onboard_run --yes --email o@example.invalid --password-file "$T/pw" --key-file "$T/key"
check "the wizard runs in the web container with --secrets-stdin" grep -q 'exec -T web pnpm -C server/web exec bun --no-env-file scripts/onboard.ts --secrets-stdin --yes --email o@example.invalid' "$T/calls"
check "stdin carries both secrets as key=value lines" sh -c "grep -qx 'password=pw-s3cret-value' '$T/stdin' && grep -qx 'openrouter_key=sk-or-v1-keyvalue' '$T/stdin'"
check "no argv ever holds a secret" sh -c "! grep -q -e s3cret-value -e keyvalue '$T/calls'"
WEB_DOWN=1 onboard_run --yes || true
check "a stopped web service is named, and nothing is exec'd" sh -c "grep -q \"web service isn't running\" '$T/out' && ! grep -q 'exec' '$T/calls'"
onboard_run --password-file "$T/nope" || true
check "an unreadable secret file stops before docker exec" sh -c "grep -q \"Can't read the password file\" '$T/out' && ! grep -q 'exec' '$T/calls'"
onboard_run --yes || true
check "without a terminal or files it still uses exec -T (no -it)" sh -c "grep -q 'exec -T web' '$T/calls' && ! grep -q 'exec -it' '$T/calls'"
# Relative secret paths mean relative to where the operator ran it, not the
# stack dir the script cd's into; --flag=path works too.
mkdir -p "$T/elsewhere"; printf 'rel-pass\n' > "$T/elsewhere/pw"; printf 'rel-key\n' > "$T/elsewhere/key"
rm -f "$T/calls" "$T/stdin"
(cd "$T/elsewhere" && T="$T" PATH="$T/bin:$PATH" "$BASH" "$T/stack/scripts/onboard.sh" --yes --password-file=pw --key-file ./key < /dev/null > "$T/out" 2>&1) || true
check "relative paths resolve from the caller's directory, --flag=path form included" sh -c "grep -qx 'password=rel-pass' '$T/stdin' && grep -qx 'openrouter_key=rel-key' '$T/stdin'"
onboard_run --yes --key-file || true
check "a path flag given last is a clear error, and nothing is exec'd" sh -c "grep -q -- '--key-file needs a path' '$T/out' && ! grep -q 'exec' '$T/calls' 2>/dev/null"
onboard_run --password-file= || true
check "an empty --flag= is the same clear error" grep -q -- '--password-file needs a path' "$T/out"

# ═════════════════════════════════════════════════════════════════════════════
echo "sanity.sh: our own HTTP->HTTPS redirect is not 'not Mantle'"
# The first run of that same install printed "http://localhost answered HTTP
# 308, but it is not Mantle": Caddy redirecting to HTTPS for the configured
# domain. Whole script, with docker and curl stubbed on PATH.
T="$WORK/sanity"; mkdir -p "$T/bin" "$T/stack"
printf 'MANTLE_SITE_ADDRESS=brain.example.com\n' > "$T/stack/.env"
cat > "$T/bin/docker" <<'STUB'
#!/bin/sh
case "$1" in
  info) exit 0 ;;
  ps) case "$*" in *project=mantle\ *) echo mantle_web ;; esac; exit 0 ;;
  compose) case "$*" in *config\ --services*) for s in ${FAKE_SERVICES:-}; do echo "$s"; done ;; esac; exit 0 ;;
  inspect)
    case "$*" in
      *State.Status*) echo "running healthy 0" ;;
      *NetworkSettings.Networks*) echo "mantle_default " ;;
    esac; exit 0 ;;
esac
exit 0
STUB
# curl: $CURL_HTTPS / $CURL_HTTP / $CURL_DEBUG = "down" or "<code> <redirect-url|-> <body>"
cat > "$T/bin/curl" <<'STUB'
#!/bin/sh
for a in "$@"; do url=$a; done
case "$url" in
  http://127.0.0.1:*) r=$CURL_DEBUG ;;
  https://*) r=$CURL_HTTPS ;;
  *) r=$CURL_HTTP ;;
esac
[ "$r" = down ] && { printf '\n\n000'; exit 7; }
code=${r%% *}; rest=${r#* }; loc=${rest%% *}; body=${rest#* }
[ "$loc" = - ] && loc=
printf '%s\n%s\n%s' "$body" "$loc" "$code"
STUB
chmod +x "$T/bin/docker" "$T/bin/curl"
sanity_run() { # <https> <http> → output, then "rc=N"
  PATH="$T/bin:$PATH" CURL_HTTPS="$1" CURL_HTTP="$2" CURL_DEBUG=down NO_COLOR=1 \
    MANTLE_STACK_DIR="$T/stack" MANTLE_ENV_FILE="$T/stack/.env" MANTLE_COMPOSE_PROJECT=mantle \
    "$BASH" "$ROOT/scripts/sanity.sh" 2>&1; echo "rc=$?"
}
out=$(sanity_run down '308 https://brain.example.com/api/auth/bootstrap-state -')
check "the stack's container is listed and judged (the listing runs on bash 3.2)" sh -c "printf '%s' \"\$1\" | grep -q 'web (healthy)'" _ "$out"
check "308 to https on the site address: not reported as 'not Mantle'" sh -c "! printf '%s' \"\$1\" | grep -q 'not Mantle'" _ "$out"
check "308 to https on the site address: named as the HTTPS redirect" sh -c "printf '%s' \"\$1\" | grep -q 'http://localhost redirects to HTTPS (HTTP 308)'" _ "$out"
check "...and the install still fails when HTTPS never answered" sh -c "printf '%s' \"\$1\" | grep -q 'rc=1'" _ "$out"
out=$(sanity_run down '308 https://LOCALHOST/api/auth/bootstrap-state -')
check "308 to https on the probed host itself: the redirect too" sh -c "printf '%s' \"\$1\" | grep -q 'redirects to HTTPS' && ! printf '%s' \"\$1\" | grep -q 'not Mantle'" _ "$out"
out=$(sanity_run down '308 https://parked.example.net/ -')
check "a redirect to some other host is still 'not Mantle'" sh -c "printf '%s' \"\$1\" | grep -q 'http://localhost answered HTTP 308, but it is not Mantle'" _ "$out"
out=$(sanity_run down '301 http://brain.example.com/ -')
check "a redirect to plain http is still 'not Mantle'" sh -c "printf '%s' \"\$1\" | grep -q 'answered HTTP 301, but it is not Mantle'" _ "$out"
out=$(sanity_run down '200 - <html>nginx</html>')
check "a 200 from something else is still 'not Mantle'" sh -c "printf '%s' \"\$1\" | grep -q 'answered HTTP 200, but it is not Mantle'" _ "$out"
out=$(sanity_run '200 - {"firstRun":false}' down)
check "Mantle over HTTPS on the site address: verified, rc 0" sh -c "printf '%s' \"\$1\" | grep -q 'App responding at https://brain.example.com → HTTP 200 (verified Mantle)' && printf '%s' \"\$1\" | grep -q 'rc=0'" _ "$out"
# The parser's extra copies (compose parser_more, deploy.replicas
# PARSER_EXTRA_COPIES, default 0): compose lists the service, but a box that
# runs none has no container of it, and that is no failure.
touch "$T/stack/docker-compose.yml"
out=$(FAKE_SERVICES='mantle_web parser_more' sanity_run '200 - {"firstRun":false}' down)
check "no extra parser copies: parser_more is not expected, rc 0" sh -c "! printf '%s' \"\$1\" | grep -q 'parser_more' && printf '%s' \"\$1\" | grep -q 'rc=0'" _ "$out"
printf 'PARSER_EXTRA_COPIES=2\n' >> "$T/stack/.env"
out=$(FAKE_SERVICES='mantle_web parser_more' sanity_run '200 - {"firstRun":false}' down)
check "extra parser copies on and none created: reported, rc 1" sh -c "printf '%s' \"\$1\" | grep -q 'parser_more — no container at all' && printf '%s' \"\$1\" | grep -q 'rc=1'" _ "$out"
rm -f "$T/stack/docker-compose.yml"

echo "db-dump.sh: strict mode and the dump dir"
# An executable docker stub on PATH (db-dump.sh runs as its own process).
# FAKE_RUNNING lists the running containers; FAKE_FAIL names a step to fail:
# pg (pg_dump), appdb (the app-db snapshot).
mkdir -p "$WORK/dumpbin"
cat > "$WORK/dumpbin/docker" <<'STUB'
#!/bin/sh
case "$1" in
  ps) for c in $FAKE_RUNNING; do echo "$c"; done; exit 0 ;;
  exec)
    shift; shift   # exec <container>
    # FAKE_SNAP_TMP set: run the REAL snapshot shell (its folder, its cleanup),
    # with a stub pnpm (FAKE_SNAP_BIN) and TMPDIR pointed into the work dir.
    if [ -n "${FAKE_SNAP_TMP:-}" ]; then
      case "$*" in
        *backup-app-dbs*|*backup-table-dbs*)
          while [ "$#" -gt 0 ] && [ "$1" != sh ]; do shift; done
          exec env PATH="$FAKE_SNAP_BIN:$PATH" TMPDIR="$FAKE_SNAP_TMP" "$@" ;;
      esac
    fi
    case "$*" in
      *pg_isready*) exit 0 ;;
      *pg_dump*) [ "${FAKE_FAIL:-}" = pg ] && { echo "pg_dump: boom" >&2; exit 1; }; echo PGDUMP; exit 0 ;;
      *backup-app-dbs*) [ "${FAKE_FAIL:-}" = appdb ] && { echo "tsx: boom" >&2; exit 1; }; echo APPDB; exit 0 ;;
      *backup-table-dbs*) echo TABLEDB; exit 0 ;;
      *'tar -C "$MANTLE_SPACES_ROOT"'*) echo SPACES; exit 0 ;;
      *) exit 0 ;;
    esac ;;
esac
exit 0
STUB
chmod +x "$WORK/dumpbin/docker"
dump_run() { # <name> <env...>: run db-dump.sh from a copy of scripts/, into $WORK/dump-<name>
  local name="$1"; shift
  mkdir -p "$WORK/dumptree-$name/scripts"
  cp "$ROOT/scripts/db-dump.sh" "$WORK/dumptree-$name/scripts/"
  # shellcheck disable=SC2086  # DUMP_SHELL may be two words ("busybox sh")
  env PATH="$WORK/dumpbin:$PATH" MANTLE_DUMP_DIR="$WORK/dump-$name" \
    FAKE_RUNNING="mantle_pg mantle_web" "$@" \
    ${DUMP_SHELL:-bash} "$WORK/dumptree-$name/scripts/db-dump.sh" > "$WORK/dump-$name.log" 2>&1
}
count_in() { ls -1 "$1" 2>/dev/null | grep -c "$2" || true; }

dump_run ok MANTLE_DUMP_STRICT=1 && rc=0 || rc=$?
check "all four parts ok: strict exits 0" test "$rc" = 0
check "all four parts ok: the set is in MANTLE_DUMP_DIR" test "$(ls -1 "$WORK/dump-ok" | wc -l | tr -d ' ')" = 4
check "all four parts ok: nothing written to ./backups" test ! -e "$WORK/dumptree-ok/backups"

dump_run lax FAKE_FAIL=appdb && rc=0 || rc=$?
check "app-db part fails, not strict: still exits 0 (default unchanged)" test "$rc" = 0
check "app-db part fails, not strict: the report names the part" grep -q 'INCOMPLETE backup set.*app-dbs' "$WORK/dump-lax.log"

dump_run strict FAKE_FAIL=appdb MANTLE_DUMP_STRICT=1 && rc=0 || rc=$?
check "app-db part fails, strict: exits 3" test "$rc" = 3
check "app-db part fails, strict: the Postgres dump is kept" test "$(count_in "$WORK/dump-strict" '^mantle-[0-9-]*\.dump$')" = 1
check "app-db part fails, strict: no app-db archive left" test "$(count_in "$WORK/dump-strict" app-dbs)" = 0

dump_run nopg FAKE_FAIL=pg MANTLE_DUMP_STRICT=1 && rc=0 || rc=$?
check "pg_dump fails: exits non-zero" test "$rc" != 0
check "pg_dump fails: no .dump file left behind" test "$(count_in "$WORK/dump-nopg" '\.dump$')" = 0

dump_run noweb FAKE_RUNNING=mantle_pg MANTLE_DUMP_STRICT=1 && rc=0 || rc=$?
check "app container down, strict: exits 3" test "$rc" = 3
check "app container down, strict: all three file parts named" grep -q 'NOT backed up: app-dbs table-dbs spaces' "$WORK/dump-noweb.log"

# Two backups at the same time (a nightly backup and a pre-roll backup): each
# snapshot shell has its own folder and removes only that one. The stub pnpm
# writes one file named after its run, waits, and fails when its file is gone.
mkdir -p "$WORK/snapbin" "$WORK/snaptmp"
cat > "$WORK/snapbin/pnpm" <<'STUB'
#!/bin/sh
# pnpm -C server/web exec bun --no-env-file scripts/backup-<kind>-dbs.ts <dir> <ms>
dir="$7"
echo "$FAKE_RUN" > "$dir/run-$FAKE_RUN.sqlite" || exit 1
case "$6" in *table*) [ "${FAKE_FAIL:-}" = tabledb ] && { echo "bun: boom" >&2; exit 1; } ;; esac
sleep "${FAKE_SNAP_SLEEP:-0}"
test -f "$dir/run-$FAKE_RUN.sqlite"
STUB
chmod +x "$WORK/snapbin/pnpm"
snap_run() { # <name> <run id> <env...>: dump_run with the real snapshot shell
  local name="$1" id="$2"; shift; shift
  dump_run "$name" MANTLE_DUMP_STRICT=1 FAKE_SNAP_TMP="$WORK/snaptmp" FAKE_SNAP_BIN="$WORK/snapbin" FAKE_RUN="$id" "$@"
}
runs_in() { tar -tzf "$1"/mantle-"$2"-*.tgz 2>/dev/null | grep -o 'run-[A-Z]*' | tr '\n' ' '; }
snaps_left() { ls -1 "$WORK/snaptmp" | wc -l | tr -d ' '; }

snap_run snapA A FAKE_SNAP_SLEEP=2 & pidA=$!
sleep 1
snap_run snapB B && rcB=0 || rcB=$?
wait "$pidA" && rcA=0 || rcA=$?
check "two runs at the same time: both exit 0" test "$rcA $rcB" = "0 0"
check "two runs at the same time: the first run kept its own app-db snapshot" test "$(runs_in "$WORK/dump-snapA" app-dbs)" = "run-A "
check "two runs at the same time: the first run kept its own table snapshot" test "$(runs_in "$WORK/dump-snapA" table-dbs)" = "run-A "
check "two runs at the same time: the second run has only its own files" test "$(runs_in "$WORK/dump-snapB" app-dbs)$(runs_in "$WORK/dump-snapB" table-dbs)" = "run-B run-B "
check "two runs at the same time: no snapshot folder left" test "$(snaps_left)" = 0

snap_run snapfail F FAKE_FAIL=tabledb && rc=0 || rc=$?
check "table snapshot fails, strict: exits 3 and names the part" sh -c "test '$rc' = 3 && grep -q 'NOT backed up: table-dbs' '$WORK/dump-snapfail.log'"
check "table snapshot fails: its folder is removed" test "$(snaps_left)" = 0

mkdir -p "$WORK/snaptmp/tabledbsnap.stale" "$WORK/snaptmp/tabledbsnap.other"
touch -t 202001010000 "$WORK/snaptmp/tabledbsnap.stale"
snap_run snapold O && rc=0 || rc=$?
check "a folder a killed run left a day ago: removed" sh -c "test '$rc' = 0 && test ! -e '$WORK/snaptmp/tabledbsnap.stale'"
check "another run's fresh folder: kept" test -d "$WORK/snaptmp/tabledbsnap.other"
rmdir "$WORK/snaptmp/tabledbsnap.other"

if command -v dash >/dev/null 2>&1; then
  check "db-dump.sh parses as POSIX sh (the updater runs it under busybox sh)" dash -n "$ROOT/scripts/db-dump.sh"
fi
if command -v busybox >/dev/null 2>&1; then
  # The sidecar's shell: the strict contract must hold there, not just in bash.
  DUMP_SHELL="busybox sh" dump_run bb-ok MANTLE_DUMP_STRICT=1 && rc=0 || rc=$?
  check "busybox sh: all four parts, exit 0" sh -c "test '$rc' = 0 && test \"\$(ls -1 '$WORK/dump-bb-ok' | wc -l | tr -d ' ')\" = 4"
  DUMP_SHELL="busybox sh" dump_run bb-strict FAKE_FAIL=appdb MANTLE_DUMP_STRICT=1 && rc=0 || rc=$?
  check "busybox sh: a failed part, strict, exits 3" test "$rc" = 3
  DUMP_SHELL="busybox sh" dump_run bb-nopg FAKE_FAIL=pg MANTLE_DUMP_STRICT=1 && rc=0 || rc=$?
  check "busybox sh: pg_dump fails, exits non-zero, no .dump left" sh -c "test '$rc' != 0 && ! ls '$WORK/dump-bb-nopg' 2>/dev/null | grep -q dump"
fi

# ═════════════════════════════════════════════════════════════════════════════
# The roll stub: a richer docker for the backup, prune and whole-roll tests.
# Every call is logged to $CALLS. Container images live in $FAKE_STATE/<name>
# and `compose ... up` moves them to $FAKE_STATE/<name>.next, the way a roll
# swaps what a container runs. `image ls` prints $FAKE_STATE/images for ANY
# filter (the worst case: the updater must pick its repository itself), and
# `rmi` refuses whatever $FAKE_STATE/in-use lists.
ROLL_STUB='
docker() {
  echo "docker $*" >> "$CALLS"
  case "$1" in
    create) echo fakecid; return 0 ;;
    rm) return 0 ;;
    pull)
      [ -z "${FAKE_PULL_FAIL:-}" ] || return 1
      [ -z "${FAKE_PULL_SLEEP:-}" ] || command sleep "$FAKE_PULL_SLEEP"
      # FAKE_PULL_ID: the pulled image lands as the newest local one.
      if [ -n "${FAKE_PULL_ID:-}" ]; then
        { echo "$FAKE_PULL_ID $2"; cat "$FAKE_STATE/images" 2>/dev/null; } > "$FAKE_STATE/images.new"
        mv "$FAKE_STATE/images.new" "$FAKE_STATE/images"
      fi
      return 0 ;;
    cp)
      src=${2#*:}; src=${src#/app/release/}
      if [ -d "$FAKE_IMG/$src" ]; then cp -R "$FAKE_IMG/$src" "$3"
      elif [ -f "$FAKE_IMG/$src" ]; then cp "$FAKE_IMG/$src" "$3"
      else return 1; fi
      return 0 ;;
    inspect) cat "$FAKE_STATE/$4" 2>/dev/null || return 1; return 0 ;;
    exec)
      [ -z "${FAKE_EXEC_FAIL:-}" ] || return 1
      # The checks floor sends its SQL on stdin (-i): "<actor> <edit>".
      if [ "$2" = -i ]; then
        in=$(cat)
        case "$in" in
          *mantle_check_box_mode*) echo "${FAKE_FLOOR:-on on}"; return 0 ;;
          *mantle_login_role_guard*) echo "${FAKE_SEAT:-0}"; return 0 ;;
        esac
      fi
      echo "${FAKE_EXEC_OUT:-1000}"; return 0 ;;
    image)
      # image inspect -f <fmt> <ref>: the id of a local ref, or not found.
      if [ "$2" = inspect ]; then
        awk -v r="$5" '"'"'$2 == r || $1 == r { print $1; f = 1; exit } END { exit !f }'"'"' "$FAKE_STATE/images"
        return
      fi
      cat "$FAKE_STATE/images"; return 0 ;;
    ps) [ -z "${FAKE_PS_FAIL:-}" ] || return 1; cat "$FAKE_STATE/containers" 2>/dev/null; return 0 ;;
    rmi)
      grep -qxF "$2" "$FAKE_STATE/in-use" 2>/dev/null && return 1
      echo "$2" >> "$FAKE_STATE/removed"
      # gone from the local list too (a second prune pass must not see it)
      awk -v t="$2" '"'"'$1 != t && $2 != t'"'"' "$FAKE_STATE/images" > "$FAKE_STATE/images.rmi"
      mv "$FAKE_STATE/images.rmi" "$FAKE_STATE/images"
      return 0 ;;
    compose)
      case "$*" in
        *"config --services"*) printf "web\nupdater\n"; return 0 ;;
        *" up "*)
          for c in mantle_web mantle_client_web mantle_parser; do
            [ -f "$FAKE_STATE/$c.next" ] && cp "$FAKE_STATE/$c.next" "$FAKE_STATE/$c"
          done
          # compose no longer defines the media sidecar: --remove-orphans
          # removes mantle_media (unless a test keeps it).
          [ -n "${FAKE_KEEP_MEDIA:-}" ] || rm -f "$FAKE_STATE/mantle_media"
          return 0 ;;
      esac
      return 0 ;;
  esac
  return 0
}
'
roll_lib() { # <root> <body>: source the updater in library mode under the roll stub
  MANTLE_STACK_DIR="$1/stack" MANTLE_SIGNAL_DIR="$1/sig" FAKE_IMG="$1/img" FAKE_STATE="$1/state" \
    CALLS="$1/calls" MANTLE_UPDATER_LIB=1 "$SH" -c "$ROLL_STUB
. '$ROOT/infra/updater/updater.sh'
$2"
}
# fake_dump <root>: a scripts/db-dump.sh that writes a set stamped $FAKE_TS
# into MANTLE_DUMP_DIR (FAKE_DUMP=ok), writes half a set and exits 3
# (FAKE_DUMP=fail), or ignores MANTLE_DUMP_DIR like a pre-fix script
# (FAKE_DUMP=stale). It records that it ran, and the strict flag it saw.
fake_dump() {
  mkdir -p "$1/state"
  cat > "$1/stack/scripts/db-dump.sh" <<'DUMP'
#!/bin/sh
echo "strict=${MANTLE_DUMP_STRICT:-} pg=${MANTLE_PG_CONTAINER:-} app=${MANTLE_APP_CONTAINER:-}" > "$FAKE_STATE/dump-ran"
[ -z "${CALLS:-}" ] || echo "db-dump.sh" >> "$CALLS"
d=${MANTLE_DUMP_DIR:-backups}
case "${FAKE_DUMP:-ok}" in
  ok) for f in "mantle-$FAKE_TS.dump" "mantle-app-dbs-$FAKE_TS.tgz" "mantle-table-dbs-$FAKE_TS.tgz" "mantle-spaces-$FAKE_TS.tgz"; do
        echo data > "$d/$f"; done; exit 0 ;;
  fail) echo data > "$d/mantle-$FAKE_TS.dump"; echo "app-db snapshot FAILED" >&2; exit 3 ;;
  stale) mkdir -p "$(dirname "$0")/../backups"; echo data > "$(dirname "$0")/../backups/mantle-$FAKE_TS.dump"; exit 0 ;;
esac
DUMP
}
old_set() { # <dir> <stamp>: a complete earlier pre-roll set
  mkdir -p "$1"
  for f in "mantle-$2.dump" "mantle-app-dbs-$2.tgz" "mantle-table-dbs-$2.tgz" "mantle-spaces-$2.tgz"; do echo old > "$1/$f"; done
}
prb_probe='free_kb() { echo "${FAKE_FREE_KB:-99999999}"; }
if pre_roll_backup >/dev/null; then echo "rc=0"; else echo "rc=1 err=$PRB_ERR"; fi'

# ═════════════════════════════════════════════════════════════════════════════
echo "updater.sh: pre-roll backup"
T="$WORK/prb-ok"; fake_stack "$T"; fake_dump "$T"
P="$T/stack/backups/pre-roll"
for s in 20260101-000000 20260102-000000 20260103-000000 20260104-000000; do old_set "$P" "$s"; done
echo mine > "$T/stack/backups/operator-own.dump"
out=$(FAKE_TS=20260105-000000 roll_lib "$T" "$prb_probe")
check "ok: returns 0" test "$out" = "rc=0"
check "ok: db-dump ran strict, with the container names" grep -qx 'strict=1 pg=mantle_pg app=mantle_web' "$T/state/dump-ran"
check "ok: the new set is complete" test "$(ls "$P" | grep -c 20260105-000000)" = 4
check "ok: keeps the newest three sets (default)" test "$(ls "$P" | grep -c '\.dump$')" = 3
check "ok: the two oldest sets are gone, whole" sh -c "! ls '$P' | grep -q '2026010[12]'"
check "ok: the operator's own backups/ file is untouched" test -f "$T/stack/backups/operator-own.dump"
check "ok: the log lists the set" grep -q 'pre-roll backup ok: .*mantle-20260105-000000.dump' "$T/sig/update.log"
check "ok: the dump is 0600 (a whole-brain dump, not for every host user)" test "$(mode_of "$P/mantle-20260105-000000.dump")" = 600

T="$WORK/prb-keep"; fake_stack "$T"; fake_dump "$T"; P="$T/stack/backups/pre-roll"
for s in 20260101-000000 20260102-000000; do old_set "$P" "$s"; done
printf 'MANTLE_PRE_ROLL_KEEP=1\n' >> "$T/stack/.env"
out=$(FAKE_TS=20260105-000000 roll_lib "$T" "$prb_probe")
check "MANTLE_PRE_ROLL_KEEP=1 keeps only the new set" test "$(ls "$P" | tr '\n' ' ')" = "mantle-20260105-000000.dump mantle-app-dbs-20260105-000000.tgz mantle-spaces-20260105-000000.tgz mantle-table-dbs-20260105-000000.tgz "

T="$WORK/prb-fail"; fake_stack "$T"; fake_dump "$T"; P="$T/stack/backups/pre-roll"
old_set "$P" 20260101-000000
out=$(FAKE_TS=20260105-000000 FAKE_DUMP=fail roll_lib "$T" "$prb_probe")
check "dump fails: refused, with the exit code" test "$out" = "rc=1 err=db-dump.sh failed (exit 3), see update.log"
check "dump fails: its half set is removed" sh -c "! ls '$P' | grep -q 20260105"
check "dump fails: earlier sets are untouched" test "$(ls "$P" | grep -c 20260101-000000)" = 4

T="$WORK/prb-stale"; fake_stack "$T"; fake_dump "$T"
out=$(FAKE_TS=20260105-000000 FAKE_DUMP=stale roll_lib "$T" "$prb_probe")
check "a db-dump.sh that ignores MANTLE_DUMP_DIR: refused" sh -c "printf '%s' '$out' | grep -q 'wrote no Postgres dump into backups/pre-roll'"

T="$WORK/prb-disk"; fake_stack "$T"; fake_dump "$T"
out=$(FAKE_TS=20260105-000000 FAKE_FREE_KB=4000000 roll_lib "$T" "$prb_probe")
check "too little disk: refused with the numbers" sh -c "printf '%s' '$out' | grep -q 'not enough disk for the pre-roll backup: 3906 MB free, need 4097 MB'"
check "too little disk: db-dump never ran" test ! -e "$T/state/dump-ran"
old_set "$T/stack/backups/pre-roll" 20260101-000000
dd if=/dev/zero of="$T/stack/backups/pre-roll/mantle-20260101-000000.dump" bs=1024 count=2048 2>/dev/null
out=$(FAKE_TS=20260105-000000 FAKE_FREE_KB=5000000 roll_lib "$T" "$prb_probe")
check "the estimate follows the last set (2 MB x 1.5 + 4096 MB fits in 4882 MB)" test "$out" = "rc=0"

T="$WORK/prb-off"; fake_stack "$T"; fake_dump "$T"
printf 'MANTLE_PRE_ROLL_BACKUP=0\n' >> "$T/stack/.env"
out=$(FAKE_TS=20260105-000000 roll_lib "$T" "$prb_probe")
check "MANTLE_PRE_ROLL_BACKUP=0: goes ahead" test "$out" = "rc=0"
check "MANTLE_PRE_ROLL_BACKUP=0: says so loudly" grep -q 'PRE-ROLL BACKUP SKIPPED' "$T/sig/update.log"
check "MANTLE_PRE_ROLL_BACKUP=0: no dump ran" test ! -e "$T/state/dump-ran"

# ═════════════════════════════════════════════════════════════════════════════
# roll_loop <root>: run the REAL poll loop once. `sleep` is stubbed to exit,
# so one request is handled and the shell ends at the loop's first idle tick.
roll_loop() {
  MANTLE_STACK_DIR="$1/stack" MANTLE_SIGNAL_DIR="$1/sig" FAKE_IMG="$1/img" FAKE_STATE="$1/state" \
    CALLS="$1/calls" "$SH" -c "$ROLL_STUB
sleep() { exit 0; }
. '$ROOT/infra/updater/updater.sh'" > "$1/loop.out" 2>&1
}
roll_case() { # <name>: a stack with a request for v8, images and containers
  T="$WORK/roll-$1"; fake_stack "$T"; fake_dump "$T"
  # A configured box has its operator scripts, so the updater's startup
  # top-up (topup_scripts) has nothing to fetch before the roll begins.
  for s in $SCRIPTS; do [ -f "$T/stack/scripts/$s" ] || printf '#!/bin/sh\n' > "$T/stack/scripts/$s"; done
  printf 'services: {client_web: {image: c}}\n' > "$T/stack/docker-compose.client.yml"
  printf 'MANTLE_PRE_ROLL_MIN_FREE_MB=0\n' >> "$T/stack/.env"
  printf '{"target":"v8"}\n' > "$T/sig/request.json"
  echo sha256:S7 > "$T/state/mantle_web"; echo sha256:S8 > "$T/state/mantle_web.next"
  echo sha256:C2 > "$T/state/mantle_client_web"; echo sha256:C3 > "$T/state/mantle_client_web.next"
  # newest first, as `docker image ls` lists them
  cat > "$T/state/images" <<'IMGS'
sha256:S9 test/mantle-server:v9
sha256:S8 test/mantle-server:v8
sha256:S7 test/mantle-server:v7
sha256:C3 test/mantle-client:c3
sha256:C2 test/mantle-client:c2
sha256:S6 test/mantle-server:v6
sha256:S5 test/mantle-server:<none>
sha256:S4 test/mantle-server:v4
sha256:C1 test/mantle-client:c1
sha256:X1 test/mantle-sandbox:24.04-v2
sha256:X2 test/mantle-rustfs:1.0.0
sha256:X3 caddy:2-alpine
IMGS
  echo test/mantle-server:v4 > "$T/state/in-use"
}

echo "updater.sh: a failed pre-roll backup refuses the roll with nothing changed"
roll_case refused
cp "$T/stack/.env" "$T/env.before"; cp "$T/stack/docker-compose.yml" "$T/compose.before"
FAKE_TS=20260105-000000 FAKE_DUMP=fail roll_loop "$T"
check "status: error, ok false" grep -q '"phase":"error","target":"v8".*"ok":false' "$T/sig/status.json"
check "status: says the roll was refused and why" grep -q 'roll refused, nothing changed: db-dump.sh failed (exit 3)' "$T/sig/status.json"
check ".env unchanged (no MANTLE_IMAGE_TAG write)" same "$T/stack/.env" "$T/env.before"
check "compose unchanged" same "$T/stack/docker-compose.yml" "$T/compose.before"
check "no pull of any kind" sh -c "! grep -q 'pull' '$T/calls'"
check "no compose up" sh -c "! grep -q ' up ' '$T/calls'"
check "no image removed" test ! -e "$T/state/removed"
check "the request was consumed (not retried in a loop)" test ! -e "$T/sig/request.json"

echo "updater.sh: an OK roll prunes this product's old images only"
roll_case ok
FAKE_TS=20260105-000000 roll_loop "$T"
check "status: done, ok true" grep -q '"phase":"done","target":"v8".*"ok":true' "$T/sig/status.json"
check "backup ran before the first pull, .env write or image read" \
  test "$(grep -E '^db-dump.sh|pull|create' "$T/calls" | head -1)" = "db-dump.sh"
check "removed exactly the old server tag, the dangling one and the old client" \
  test "$(sort "$T/state/removed" | tr '\n' ' ')" = "sha256:S5 test/mantle-client:c1 test/mantle-server:v6 "
check "kept the rollback pair (v7, c2) and the running pair (v8, c3)" \
  sh -c "! grep -qE 'v7|v8|c2|c3' '$T/state/removed'"
check "kept the newest pre-pulled image (v9)" sh -c "! grep -q v9 '$T/state/removed'"
check "never tried another repository (sandbox, rustfs, caddy)" sh -c "! grep -qE 'rmi .*(sandbox|rustfs|caddy|X[123])' '$T/calls'"
check "never forced a removal" sh -c "! grep -qE 'rmi .*(-f|--force)' '$T/calls'"
check "an image docker refuses (in use) is kept and logged" grep -q 'image prune: kept test/mantle-server:v4' "$T/sig/update.log"
check "each removal is logged" grep -q 'image prune: removed test/mantle-server:v6' "$T/sig/update.log"
check "no parser container before the roll: parser images left alone, and says so" grep -q 'image prune: test/mantle-parser skipped' "$T/sig/update.log"

echo "updater.sh: a release with the parser on a compose without it is refused before any container changes"
PARSER_COMPOSE='services:\n  parser:\n    container_name: mantle_parser\n'
roll_case pgate
printf 'MANTLE_IMAGE_TAG=v7\n' >> "$T/stack/.env"
printf "$PARSER_COMPOSE" > "$T/img/docker-compose.yml"
printf '# a local edit\n' >> "$T/stack/docker-compose.yml"
cp "$T/stack/docker-compose.yml" "$T/compose.before"
# A pristine client compose with a newer canonical: a refused roll must not
# refresh it either.
cp "$T/stack/docker-compose.client.yml" "$T/stack/docker-compose.client.yml.release"
printf 'services: {client_web: {image: newer}}\n' > "$T/img/docker-compose.client.yml"
cp "$T/stack/docker-compose.client.yml" "$T/client.before"
FAKE_TS=20260105-000000 roll_loop "$T"
check "parser gate: status error, refused, says why" sh -c "grep -q '\"phase\":\"error\",\"target\":\"v8\".*\"ok\":false' '$T/sig/status.json' && grep -q 'roll refused, no container changed: the release reads every file through the parser service' '$T/sig/status.json'"
check "parser gate: names the refresh outcome (modified)" grep -q 'was not refreshed (modified)' "$T/sig/status.json"
check "parser gate: loud in the log" grep -q 'ROLL REFUSED, no container changed' "$T/sig/update.log"
check "parser gate: no compose pull and no compose up" sh -c "! grep -qE 'compose .*(pull|up)' '$T/calls'"
check "parser gate: the old image tag is back in .env" sh -c "grep -qx 'MANTLE_IMAGE_TAG=v7' '$T/stack/.env' && test \"\$(grep -c '^MANTLE_IMAGE_TAG=' '$T/stack/.env')\" = 1"
check "parser gate: the box compose is left as it was" same "$T/stack/docker-compose.yml" "$T/compose.before"
check "parser gate: no container moved" test "$(cat "$T/state/mantle_web")" = sha256:S7
check "parser gate: no other release-owned file read or refreshed (client compose, Caddy, scripts)" \
  sh -c "! grep 'docker cp' '$T/calls' | grep -v ':/app/release/docker-compose.yml ' | grep -q ."
check "parser gate: the client compose is left as it was" same "$T/stack/docker-compose.client.yml" "$T/client.before"
check "parser gate: the server canonical is read once, and its copy is gone" \
  sh -c "test \"\$(grep -c 'docker cp fakecid:/app/release/docker-compose.yml ' '$T/calls')\" = 1 && test ! -e '$T/stack/.compose-canonical.tmp'"

roll_case pgate-notag
printf "$PARSER_COMPOSE" > "$T/img/docker-compose.yml"
printf '# a local edit\n' >> "$T/stack/docker-compose.yml"
FAKE_TS=20260105-000000 roll_loop "$T"
check "parser gate, no tag before: refused, and no tag left in .env" sh -c "grep -q 'roll refused, no container changed' '$T/sig/status.json' && ! grep -q '^MANTLE_IMAGE_TAG=' '$T/stack/.env'"

roll_case pgate-has
printf "$PARSER_COMPOSE" > "$T/img/docker-compose.yml"
printf "$PARSER_COMPOSE" >> "$T/stack/docker-compose.yml"
FAKE_TS=20260105-000000 roll_loop "$T"
check "parser gate: a hand-edited compose that defines the parser rolls" grep -q '"phase":"done","target":"v8".*"ok":true' "$T/sig/status.json"

roll_case pgate-fresh
printf "$PARSER_COMPOSE" > "$T/img/docker-compose.yml"
FAKE_TS=20260105-000000 roll_loop "$T"
check "parser gate: a pristine compose is refreshed to one with the parser and rolls" sh -c "grep -q '\"phase\":\"done\",\"target\":\"v8\".*\"ok\":true' '$T/sig/status.json' && grep -q 'container_name: mantle_parser' '$T/stack/docker-compose.yml'"

roll_case pgate-old
printf 'services: {web: {image: older}}\n' > "$T/img/docker-compose.yml"
printf '# a local edit\n' >> "$T/stack/docker-compose.yml"
FAKE_TS=20260105-000000 roll_loop "$T"
check "parser gate: a target without the parser is not refused (a roll back to before it)" grep -q '"phase":"done","target":"v8".*"ok":true' "$T/sig/status.json"

roll_case parser
# The parser runs p7 and the roll moves it to p8. p10 and p9 are the two
# newest parser images (pre-pulled), p6 and a dangling p5 are old. Parser
# tags sit below the server ones, so "the two newest" must be counted inside
# mantle-parser, not over the whole list.
echo sha256:P7 > "$T/state/mantle_parser"; echo sha256:P8 > "$T/state/mantle_parser.next"
cat >> "$T/state/images" <<'IMGS'
sha256:P10 test/mantle-parser:v10
sha256:P9 test/mantle-parser:v9
sha256:P8 test/mantle-parser:v8
sha256:P7 test/mantle-parser:v7
sha256:P6 test/mantle-parser:v6
sha256:P5 test/mantle-parser:<none>
IMGS
FAKE_TS=20260105-000000 roll_loop "$T"
check "parser: roll ok" grep -q '"phase":"done","target":"v8".*"ok":true' "$T/sig/status.json"
check "parser: removed the old parser tag and the dangling one" \
  sh -c "grep -qx test/mantle-parser:v6 '$T/state/removed' && grep -qx sha256:P5 '$T/state/removed'"
check "parser: kept the rollback (v7), the running (v8) and the two newest (v10, v9)" \
  sh -c "! grep -qE 'mantle-parser:v(7|8|9|10)\$|^sha256:P(7|8|9|10)\$' '$T/state/removed'"
check "parser: server and client prune unchanged, other repositories untouched" \
  test "$(sort "$T/state/removed" | tr '\n' ' ')" = "sha256:P5 sha256:S5 test/mantle-client:c1 test/mantle-parser:v6 test/mantle-server:v6 "
check "parser: each removal is logged" grep -q 'image prune: removed test/mantle-parser:v6' "$T/sig/update.log"

roll_case media
# The removed media sidecar ran m7 before this roll; the roll removes its
# container (an orphan of the new compose). Its rollback image m7 is kept,
# every other media image goes, the newest included: nothing runs them.
echo sha256:M7 > "$T/state/mantle_media"
cat >> "$T/state/images" <<'IMGS'
sha256:M10 test/mantle-media:v10
sha256:M9 test/mantle-media:v9
sha256:M7 test/mantle-media:v7
sha256:M6 test/mantle-media:v6
sha256:M5 test/mantle-media:<none>
IMGS
FAKE_TS=20260105-000000 roll_loop "$T"
check "media removed: roll ok" grep -q '"phase":"done","target":"v8".*"ok":true' "$T/sig/status.json"
check "media removed: every media image but the rollback one goes" \
  test "$(grep -E 'mantle-media|^sha256:M' "$T/state/removed" | sort | tr '\n' ' ')" = "sha256:M5 test/mantle-media:v10 test/mantle-media:v6 test/mantle-media:v9 "
check "media removed: the rollback image (v7) is kept" sh -c "! grep -qE 'mantle-media:v7\$|^sha256:M7\$' '$T/state/removed'"
check "media removed: each removal is logged" grep -q 'image prune: removed test/mantle-media:v6' "$T/sig/update.log"

roll_case medianext
# The roll after: no media container before it, so the rollback image goes too.
cat >> "$T/state/images" <<'IMGS'
sha256:M7 test/mantle-media:v7
IMGS
FAKE_TS=20260105-000000 roll_loop "$T"
check "media, the roll after: the last media image goes" grep -qx test/mantle-media:v7 "$T/state/removed"

roll_case mediakept
# A box where mantle_media survived the roll: none of its images is touched.
echo sha256:M7 > "$T/state/mantle_media"
printf 'sha256:M6 test/mantle-media:v6\n' >> "$T/state/images"
FAKE_KEEP_MEDIA=1 FAKE_TS=20260105-000000 roll_loop "$T"
check "media container still there: no media image removed, and says how to remove it" sh -c "
  ! grep -q mantle-media '$T/state/removed' && grep -q 'docker rm -f mantle_media' '$T/sig/update.log'"

roll_case mediaoff
echo sha256:M7 > "$T/state/mantle_media"
printf 'sha256:M6 test/mantle-media:v6\n' >> "$T/state/images"
printf 'MANTLE_IMAGE_PRUNE=0\n' >> "$T/stack/.env"
FAKE_TS=20260105-000000 roll_loop "$T"
check "media: MANTLE_IMAGE_PRUNE=0 removes no media image either" test ! -e "$T/state/removed"

roll_case noprune
printf 'MANTLE_IMAGE_PRUNE=0\n' >> "$T/stack/.env"
FAKE_TS=20260105-000000 roll_loop "$T"
check "MANTLE_IMAGE_PRUNE=0: roll ok, nothing removed" sh -c "grep -q '\"ok\":true' '$T/sig/status.json' && test ! -e '$T/state/removed'"

roll_case noprev
rm "$T/state/mantle_web"
FAKE_TS=20260105-000000 roll_loop "$T"
check "no running server before the roll: server images left alone" sh -c "! grep -q mantle-server '$T/state/removed' 2>/dev/null"
check "no running server before the roll: says so" grep -q 'image prune: test/mantle-server skipped' "$T/sig/update.log"

# ── the sandbox base image (sandbox_image_sync) ──────────────────────────────
sbx_case() { # <name>: a sandboxes-on stack pinning test/mantle-sandbox:24.04-v4 by compose default
  T="$WORK/sbx-$1"; fake_stack "$T"; mkdir -p "$T/state"
  printf 'COMPOSE_PROFILES=sandboxes\n' >> "$T/stack/.env"
  printf 'services:\n  sandboxd:\n    environment:\n      SANDBOX_DEFAULT_IMAGE: ${SANDBOX_DEFAULT_IMAGE:-test/mantle-sandbox:24.04-v4}\n' > "$T/stack/docker-compose.yml"
  # newest first, as `docker image ls` lists them; v4 (the pin) is not local
  cat > "$T/state/images" <<'IMGS'
sha256:X3 test/mantle-sandbox:24.04-v3
sha256:X2 test/mantle-sandbox:24.04-v2
sha256:X1 test/mantle-sandbox:24.04-v1
sha256:X0 test/mantle-sandbox:<none>
sha256:O1 other/mantle-sandbox:24.04-v1
sha256:Y1 caddy:2-alpine
IMGS
  # one stopped sandbox, made from v1
  echo c1 > "$T/state/containers"; echo sha256:X1 > "$T/state/c1"
}
sbx_sync='free_kb() { echo "${FAKE_FREE_KB:-99999999}"; }
sandbox_image_sync "${PREV_PIN:-}" "${SYNC_PASS:-roll}" >> "$SIG/update.log"'

echo "updater.sh: run_bounded stops a command at its limit"
T="$WORK/rb"; fake_stack "$T"; mkdir -p "$T/state"
out=$(roll_lib "$T" 's0=$(date +%s); run_bounded 1 sleep 5; rc=$?; echo "$rc $(( $(date +%s) - s0 ))"; run_bounded 5 sh -c "exit 3"; echo "fast=$?"')
check "run_bounded: a command past its limit is stopped (non-zero, well before it would end)" \
  sh -c "set -- $(printf '%s' "$out" | head -1); [ \"\$1\" -ne 0 ] && [ \"\$2\" -lt 4 ]"
check "run_bounded: a command inside its limit keeps its own exit status" sh -c "printf '%s' '$out' | grep -qx 'fast=3'"

echo "updater.sh: the sandbox base image: pulled with enough disk, old ones pruned"
sbx_case pull
PREV_PIN=test/mantle-sandbox:24.04-v3 FAKE_PULL_ID=sha256:X4 roll_lib "$T" "$sbx_sync"
check "the new pin is pulled" grep -qx 'docker pull test/mantle-sandbox:24.04-v4' "$T/calls"
check "removed exactly v2 and the dangling one (by id)" \
  test "$(sort "$T/state/removed" | tr '\n' ' ')" = "sha256:X0 test/mantle-sandbox:24.04-v2 "
check "kept the pin (v4), the pin before the roll (v3) and the stopped sandbox's image (v1)" \
  sh -c "! grep -qE 'v4|v3|v1|X4|X3|X1' '$T/state/removed'"
check "never another repository (other namespace, caddy)" sh -c "! grep -qE 'rmi .*(other/|caddy|O1|Y1)' '$T/calls'"
check "never forced a removal" sh -c "! grep -qE 'rmi .*(-f|--force)' '$T/calls'"
check "the pull and each removal are logged" sh -c "grep -q 'pulling the sandbox base image test/mantle-sandbox:24.04-v4' '$T/sig/update.log' && grep -q 'image prune: removed test/mantle-sandbox:24.04-v2' '$T/sig/update.log'"
check "the pin is recorded" test "$(head -1 "$T/sig/sandbox-pins")" = test/mantle-sandbox:24.04-v4

sbx_case lowdisk
PREV_PIN=test/mantle-sandbox:24.04-v3 FAKE_PULL_ID=sha256:X4 FAKE_FREE_KB=4000000 roll_lib "$T" "$sbx_sync"
check "too little disk: no pull" sh -c "! grep -q 'docker pull' '$T/calls'"
check "too little disk: old images pruned first (the two newest, v3 and v2, kept)" \
  test "$(sort "$T/state/removed" | tr '\n' ' ')" = "sha256:X0 "
check "too little disk: says so with the numbers" grep -q 'sandbox base image test/mantle-sandbox:24.04-v4 NOT pulled: 3906 MB free, need 10240 MB' "$T/sig/update.log"

sbx_case keepprev
printf 'sha256:X4 test/mantle-sandbox:24.04-v4\n' | cat - "$T/state/images" > "$T/state/images.new" && mv "$T/state/images.new" "$T/state/images"
: > "$T/state/containers"
PREV_PIN=test/mantle-sandbox:24.04-v4 roll_lib "$T" "$sbx_sync"
check "pin unchanged: no pull" sh -c "! grep -q 'docker pull' '$T/calls'"
check "pin unchanged: the previous tag (v3, second newest) survives, older ones go" \
  test "$(sort "$T/state/removed" | tr '\n' ' ')" = "sha256:X0 test/mantle-sandbox:24.04-v1 test/mantle-sandbox:24.04-v2 "

sbx_case recorded
# A newer-built tag (v9, say a release candidate) is local, so v3 is not one
# of the two newest; the startup pass knows v3 only from the recorded pins.
{ printf 'sha256:X9 test/mantle-sandbox:24.04-v9\nsha256:X4 test/mantle-sandbox:24.04-v4\n'; cat "$T/state/images"; } > "$T/state/images.new" && mv "$T/state/images.new" "$T/state/images"
: > "$T/state/containers"
printf 'test/mantle-sandbox:24.04-v4\ntest/mantle-sandbox:24.04-v3\n' > "$T/sig/sandbox-pins"
SYNC_PASS=startup roll_lib "$T" "$sbx_sync"
check "startup pass: the recorded previous pin (v3) survives outside the two newest" sh -c "! grep -q 'v3' '$T/state/removed'"
check "startup pass: the rest go" \
  test "$(sort "$T/state/removed" | tr '\n' ' ')" = "sha256:X0 test/mantle-sandbox:24.04-v1 test/mantle-sandbox:24.04-v2 "

sbx_case prevonly
# The pin before the roll (v1) is third newest, no container uses it and no
# pins are recorded: only the roll's own argument keeps it.
: > "$T/state/containers"
PREV_PIN=test/mantle-sandbox:24.04-v1 FAKE_PULL_ID=sha256:X4 roll_lib "$T" "$sbx_sync"
check "the pin before the roll is kept on its own (third newest, unused, unrecorded)" \
  test "$(sort "$T/state/removed" | tr '\n' ' ')" = "sha256:X0 test/mantle-sandbox:24.04-v2 "

sbx_case firststart
FAKE_PULL_ID=sha256:X4 SYNC_PASS=startup roll_lib "$T" "$sbx_sync"
check "a startup pass with no recorded pins: pulls, records, prunes nothing" sh -c "
  grep -qx 'docker pull test/mantle-sandbox:24.04-v4' '$T/calls' && test ! -e '$T/state/removed' &&
  test \"\$(head -1 '$T/sig/sandbox-pins')\" = test/mantle-sandbox:24.04-v4 && grep -q 'skipped this once' '$T/sig/update.log'"

sbx_case pullfail
FAKE_PULL_FAIL=1 roll_lib "$T" "$sbx_sync"
check "a failed pull is recorded" grep -q '^test/mantle-sandbox:24.04-v4 [0-9]' "$T/sig/sandbox-pull-failed"
: > "$T/calls"
FAKE_PULL_FAIL=1 SYNC_PASS=startup roll_lib "$T" "$sbx_sync"
check "startup pass: a pin whose pull failed recently is not tried again" sh -c "! grep -q 'docker pull' '$T/calls' && grep -q 'last pull failed under six hours ago' '$T/sig/update.log'"
FAKE_PULL_ID=sha256:X4 roll_lib "$T" "$sbx_sync"
check "a roll tries again, and a good pull clears the record" sh -c "grep -qx 'docker pull test/mantle-sandbox:24.04-v4' '$T/calls' && test ! -e '$T/sig/sandbox-pull-failed'"

sbx_case slowpull
printf 'MANTLE_SANDBOX_PULL_TIMEOUT_S=1\n' >> "$T/stack/.env"
s0=$(date +%s)
FAKE_PULL_SLEEP=6 FAKE_PULL_ID=sha256:X4 roll_lib "$T" "$sbx_sync"
check "a pull past its time limit is stopped early and recorded as failed" sh -c "
  [ \$(( \$(date +%s) - $s0 )) -lt 6 ] && grep -q '^test/mantle-sandbox:24.04-v4 [0-9]' '$T/sig/sandbox-pull-failed' && ! grep -q X4 '$T/state/images'"

sbx_case inuse
echo test/mantle-sandbox:24.04-v2 > "$T/state/in-use"
FAKE_PULL_ID=sha256:X4 roll_lib "$T" "$sbx_sync"
check "an image docker refuses is kept and logged" grep -q 'image prune: kept test/mantle-sandbox:24.04-v2' "$T/sig/update.log"

sbx_case defaultns
sed -i.bak '/^MANTLE_IMAGE_NAMESPACE=/d' "$T/stack/.env"
sed -i.bak 's#test/mantle-sandbox#titanwest/mantle-sandbox#' "$T/stack/docker-compose.yml" "$T/state/images"
FAKE_PULL_ID=sha256:X4 roll_lib "$T" "$sbx_sync"
check "no namespace set: titanwest/mantle-sandbox is the repository" \
  test "$(sort "$T/state/removed" | tr '\n' ' ')" = "sha256:X0 titanwest/mantle-sandbox:24.04-v2 "

sbx_case off
sed -i.bak '/^COMPOSE_PROFILES=/d' "$T/stack/.env"
FAKE_PULL_ID=sha256:X4 roll_lib "$T" "$sbx_sync"
check "sandboxes off: no pull, nothing removed" sh -c "! grep -qE 'docker (pull|rmi)' '$T/calls' && test ! -e '$T/state/removed'"

sbx_case noprune
printf 'MANTLE_IMAGE_PRUNE=0\n' >> "$T/stack/.env"
FAKE_PULL_ID=sha256:X4 roll_lib "$T" "$sbx_sync"
check "MANTLE_IMAGE_PRUNE=0: pulled, nothing removed" sh -c "grep -qx 'docker pull test/mantle-sandbox:24.04-v4' '$T/calls' && test ! -e '$T/state/removed'"

sbx_case custom
printf 'SANDBOX_DEFAULT_IMAGE=custom/box:1\n' >> "$T/stack/.env"
printf 'sha256:K1 custom/box:1\n' >> "$T/state/images"
roll_lib "$T" "$sbx_sync"
check "pinned to another image: nothing removed, says so" sh -c "test ! -e '$T/state/removed' && grep -q 'image prune: test/mantle-sandbox skipped' '$T/sig/update.log'"

sbx_case psfail
FAKE_PULL_ID=sha256:X4 FAKE_PS_FAIL=1 roll_lib "$T" "$sbx_sync"
check "containers cannot be listed: nothing removed, says so" sh -c "test ! -e '$T/state/removed' && grep -q 'containers could not be listed' '$T/sig/update.log'"

roll_case sbxroll
# The box runs v3 (local); the release moves the compose default to v4.
SBX_COMPOSE='services:\n  sandboxd:\n    environment:\n      SANDBOX_DEFAULT_IMAGE: ${SANDBOX_DEFAULT_IMAGE:-test/mantle-sandbox:24.04-%s}\n'
# shellcheck disable=SC2059  # the format is the fixture
printf "$SBX_COMPOSE" v3 > "$T/stack/docker-compose.yml"; cp "$T/stack/docker-compose.yml" "$T/stack/docker-compose.yml.release"
# shellcheck disable=SC2059
printf "$SBX_COMPOSE" v4 > "$T/img/docker-compose.yml"
printf 'sha256:X3 test/mantle-sandbox:24.04-v3\n' | cat - "$T/state/images" > "$T/state/images.new" && mv "$T/state/images.new" "$T/state/images"
printf 'COMPOSE_PROFILES=sandboxes\nMANTLE_SANDBOX_PULL_MIN_FREE_MB=1\n' >> "$T/stack/.env"
FAKE_PULL_ID=sha256:X4 FAKE_TS=20260105-000000 roll_loop "$T"
check "roll moving the pin: status done" grep -q '"phase":"done","target":"v8".*"ok":true' "$T/sig/status.json"
check "roll moving the pin: the new pin is pulled once, by the roll (after done)" sh -c "
  test \"\$(grep -cx 'docker pull test/mantle-sandbox:24.04-v4' '$T/calls')\" = 1 &&
  test \"\$(grep -n 'pulling the sandbox base image test/mantle-sandbox:24.04-v4' '$T/sig/update.log' | cut -d: -f1)\" -gt \"\$(grep -n 'done → v8' '$T/sig/update.log' | head -1 | cut -d: -f1)\""
check "roll moving the pin: v2 pruned, the pin before the roll (v3) kept" sh -c "
  grep -qx 'test/mantle-sandbox:24.04-v2' '$T/state/removed' && ! grep -q 'v3' '$T/state/removed'"

roll_case tokens
# A compose whose app services read the live service state and that runs the
# parser: the roll may now provision the tokens (the refused case above
# already pins that a refused roll writes nothing to .env, these included).
printf 'services:\n  api:\n    volumes:\n      - ./data/update-signal:/signal:ro\n  parser:\n    container_name: mantle_parser\n' > "$T/stack/docker-compose.yml"
cp "$T/stack/docker-compose.yml" "$T/stack/docker-compose.yml.release"
FAKE_TS=20260105-000000 roll_loop "$T"
check "OK roll on a live-state compose: status done" grep -q '"phase":"done","target":"v8".*"ok":true' "$T/sig/status.json"
check "OK roll: the sandboxes and parser tokens provisioned" sh -c "
  grep -qE '^SANDBOXD_TOKEN=[0-9a-f]{64}\$' '$T/stack/.env' && grep -qE '^PARSER_TOKEN=[0-9a-f]{64}\$' '$T/stack/.env'"
check "OK roll: no media token any more" sh -c "! grep -q MEDIA_SIDECAR_TOKEN '$T/stack/.env'"
check "OK roll: tokens written before the pull that recreates the app containers" sh -c "
  test \"\$(grep -nE 'SANDBOXD_TOKEN provisioned' '$T/sig/update.log' | head -1 | cut -d: -f1)\" -lt \"\$(grep -n 'done → v8' '$T/sig/update.log' | head -1 | cut -d: -f1)\""
check "OK roll: services.json refreshed, no profile switched on" sh -c "
  grep -q '\"sandboxes\":{\"profile\":false,\"token\":true' '$T/sig/services.json'"

# ═════════════════════════════════════════════════════════════════════════════
echo "updater.sh: the client logins rollback floor (v0.232.318)"
tb_probe='for t in v0.232.317 0.232.317 v0.231.999 v0.9.500 v0.232.318 v0.232.319 v0.233.0 v1.0.0 latest v8 v0.232 v0.232.317.1 v0.232.x ""; do
  if tag_below "$t" "$CLIENT_FLOOR"; then printf "%s:below " "$t"; else printf "%s:ok " "$t"; fi; done'
T="$WORK/floor-lib"; fake_stack "$T"; mkdir -p "$T/state"
out=$(roll_lib "$T" "$tb_probe")
check "tag_below: only release versions under 0.232.318 are below" test "$out" = \
  "v0.232.317:below 0.232.317:below v0.231.999:below v0.9.500:below v0.232.318:ok v0.232.319:ok v0.233.0:ok v1.0.0:ok latest:ok v8:ok v0.232:ok v0.232.317.1:ok v0.232.x:ok :ok "
out=$(FAKE_EXEC_OUT=2 roll_lib "$T" 'client_logins_count')
check "client_logins_count reads the count from mantle_pg" test "$out" = 2
out=$(FAKE_EXEC_FAIL=1 roll_lib "$T" 'printf "[%s]" "$(client_logins_count)"')
check "client_logins_count is empty when Postgres cannot be read" test "$out" = "[]"
check "the count query survives a schema without the role column" \
  grep -q "to_jsonb(u)->>'role' = 'client'" "$ROOT/infra/updater/updater.sh"

floor_case() { # <name> <target>: a roll_case whose request names <target>
  roll_case "$1"
  printf '{"target":"%s"}\n' "$2" > "$T/sig/request.json"
  cp "$T/stack/.env" "$T/env.before"; cp "$T/stack/docker-compose.yml" "$T/compose.before"
}
floor_case clients v0.232.317
FAKE_TS=20260105-000000 FAKE_EXEC_OUT=1 roll_loop "$T"
check "clients exist, target below: status error, ok false" grep -q '"phase":"error","target":"v0.232.317".*"ok":false' "$T/sig/status.json"
check "clients exist, target below: says why and how many" grep -q 'roll refused, nothing changed: v0.232.317 is below v0.232.318, the floor once any client login exists (1 here)' "$T/sig/status.json"
check "clients exist, target below: .env unchanged" same "$T/stack/.env" "$T/env.before"
check "clients exist, target below: compose unchanged" same "$T/stack/docker-compose.yml" "$T/compose.before"
check "clients exist, target below: no backup, no pull, no up" sh -c "! grep -qE 'db-dump.sh|pull| up ' '$T/calls'"
check "clients exist, target below: the request was consumed" test ! -e "$T/sig/request.json"

floor_case unreadable v0.232.300
FAKE_TS=20260105-000000 FAKE_EXEC_FAIL=1 roll_loop "$T"
check "logins cannot be counted, target below: refused (fails closed)" grep -q 'roll refused, nothing changed: v0.232.300 is below v0.232.318 and the client logins could not be counted' "$T/sig/status.json"

floor_case noclients v0.232.317
FAKE_TS=20260105-000000 FAKE_EXEC_OUT=0 roll_loop "$T"
check "no client logins, target below: the roll goes ahead" grep -q '"phase":"done","target":"v0.232.317".*"ok":true' "$T/sig/status.json"

floor_case override v0.232.317
printf 'MANTLE_ALLOW_BELOW_CLIENT_FLOOR=1\n' >> "$T/stack/.env"
FAKE_TS=20260105-000000 FAKE_EXEC_OUT=3 roll_loop "$T"
check "MANTLE_ALLOW_BELOW_CLIENT_FLOOR=1: the roll goes ahead" grep -q '"phase":"done","target":"v0.232.317".*"ok":true' "$T/sig/status.json"
check "MANTLE_ALLOW_BELOW_CLIENT_FLOOR=1: says so loudly" grep -q 'ROLLING BELOW v0.232.318' "$T/sig/update.log"

floor_case atfloor v0.232.318
FAKE_TS=20260105-000000 FAKE_EXEC_OUT=3 roll_loop "$T"
check "clients exist, target at the floor: the roll goes ahead" grep -q '"phase":"done","target":"v0.232.318".*"ok":true' "$T/sig/status.json"

# ═════════════════════════════════════════════════════════════════════════════
echo "updater.sh: the workspaces switch refuses a box with clients not on workspaces"
T="$WORK/ws-lib"; fake_stack "$T"; mkdir -p "$T/state"
wsr_probe='for t in v0.239.89 v0.239.90 v0.240.0 latest; do
  if ws_switch_refusal "$t"; then printf "%s:refused " "$t"; else printf "%s:ok " "$t"; fi; done'
out=$(FAKE_EXEC_OUT="1 2 0" roll_lib "$T" "$wsr_probe")
check "ws_switch_refusal: clients and no workspaces, refused from v0.239.90 on (latest too)" \
  test "$out" = "v0.239.89:ok v0.239.90:refused v0.240.0:refused latest:refused "
out=$(FAKE_EXEC_OUT="0 2 0" roll_lib "$T" "$wsr_probe")
check "ws_switch_refusal: a box on workspaces goes ahead" \
  test "$out" = "v0.239.89:ok v0.239.90:ok v0.240.0:ok latest:ok "
out=$(FAKE_EXEC_FAIL=1 roll_lib "$T" "$wsr_probe")
check "ws_switch_refusal: an unreadable database is refused past the switch (fails closed)" \
  test "$out" = "v0.239.89:ok v0.239.90:refused v0.240.0:refused latest:refused "
sed -n "/<<'WS_SWITCH_SQL'/,/^WS_SWITCH_SQL\$/p" "$ROOT/scripts/roll.sh" > "$T/a.sql"
sed -n "/<<'WS_SWITCH_SQL'/,/^WS_SWITCH_SQL\$/p" "$ROOT/infra/updater/updater.sh" > "$T/b.sql"
check "ws_switch_refusal: the SQL is there" grep -q bridge_key "$T/a.sql"
check "ws_switch_refusal: roll.sh and the updater send the same SQL" cmp -s "$T/a.sql" "$T/b.sql"

floor_case wsclients v0.239.90
FAKE_TS=20260105-000000 FAKE_EXEC_OUT="1 3 5" roll_loop "$T"
check "clients, no workspaces, switch release: status error, ok false" \
  grep -q '"phase":"error","target":"v0.239.90".*"ok":false' "$T/sig/status.json"
check "clients, no workspaces: says why, with the counts" \
  grep -q 'roll refused, nothing changed: this box has clients and is not on workspaces yet (3 client login(s), 5 client-level item(s))' "$T/sig/status.json"
check "clients, no workspaces: .env and compose unchanged" \
  sh -c "cmp -s '$T/stack/.env' '$T/env.before' && cmp -s '$T/stack/docker-compose.yml' '$T/compose.before'"
check "clients, no workspaces: no backup, no pull, no up" sh -c "! grep -qE 'db-dump.sh|pull| up ' '$T/calls'"

# ═════════════════════════════════════════════════════════════════════════════
echo "updater.sh: the checks' floor refuses a box below on when the target ships it"
# The target image's migrations: $T/img/app/packages/db/migrations (the stub
# copies /app/... out of $FAKE_IMG). floor_img <root> yes|no|none.
floor_img() {
  rm -rf "$1/img/app"
  [ "$2" = none ] && return 0
  mkdir -p "$1/img/app/packages/db/migrations"
  echo 'select 1;' > "$1/img/app/packages/db/migrations/0001_a.sql"
  [ "$2" = no ] || echo 'select 1;' > "$1/img/app/packages/db/migrations/0301_check_mode_floor.sql"
}
ckf_probe='if check_floor_refusal v9; then printf "refused: %s" "$CKF_ERR"; else printf ok; fi'
T="$WORK/ckf-lib"; fake_stack "$T"; mkdir -p "$T/state"
floor_img "$T" yes
out=$(FAKE_FLOOR="on on" roll_lib "$T" "$ckf_probe")
check "check_floor_refusal: both on goes ahead" test "$out" = ok
check "check_floor_refusal: both on never reads the image" sh -c "! grep -qE 'pull|create' '$T/calls'"
FAKE_FLOOR="on warn" roll_lib "$T" "$ckf_probe" > "$T/ckf.out"
check "check_floor_refusal: below on, a target that ships the floor: refused, and why" \
  grep -q "^refused: this box's checks are not both on (actor on, edit warn), and v9 ships the checks' floor" "$T/ckf.out"
check "check_floor_refusal: the image read is test/mantle-server:v9" grep -q 'docker pull test/mantle-server:v9' "$T/calls"
floor_img "$T" no
out=$(FAKE_FLOOR="off off" roll_lib "$T" "$ckf_probe")
check "check_floor_refusal: below on, a target without the floor: goes ahead" test "$(printf '%s\n' "$out" | tail -n 1)" = ok
check "check_floor_refusal: below on, no floor in the target: says so" grep -q 'v9 does not ship the floor: not refused' "$T/sig/update.log"
floor_img "$T" none
FAKE_FLOOR="warn on" roll_lib "$T" "$ckf_probe" > "$T/ckf.out"
check "check_floor_refusal: below on, an image that cannot be read: refused (fails closed)" \
  grep -q '^refused: .*could not be read from its image, so it counts as shipping it' "$T/ckf.out"
floor_img "$T" yes
FAKE_EXEC_FAIL=1 roll_lib "$T" "$ckf_probe" > "$T/ckf.out"
check "check_floor_refusal: modes that cannot be read, a target with the floor: refused (fails closed)" \
  grep -q "^refused: this box's check modes could not be read" "$T/ckf.out"
printf 'MANTLE_CHECK_FLOOR=keep\nMANTLE_CHECK_FLOOR_REASON=an import\n' >> "$T/stack/.env"
out=$(FAKE_FLOOR="off warn" roll_lib "$T" "$ckf_probe")
check "check_floor_refusal: MANTLE_CHECK_FLOOR=keep goes ahead" test "$(printf '%s\n' "$out" | tail -n 1)" = ok
check "check_floor_refusal: MANTLE_CHECK_FLOOR=keep says so loudly" grep -q 'kept on purpose (MANTLE_CHECK_FLOOR=keep in .env)' "$T/sig/update.log"
sed -n "/<<'CHECK_MODES_SQL'/,/^CHECK_MODES_SQL\$/p" "$ROOT/scripts/roll.sh" > "$T/a.sql"
sed -n "/<<'CHECK_MODES_SQL'/,/^CHECK_MODES_SQL\$/p" "$ROOT/infra/updater/updater.sh" > "$T/b.sql"
check "check_floor_refusal: the SQL is there" grep -q mantle_check_box_mode "$T/a.sql"
check "check_floor_refusal: roll.sh and the updater send the same SQL" cmp -s "$T/a.sql" "$T/b.sql"

floor_case ckfbelow v9
floor_img "$T" yes
FAKE_TS=20260105-000000 FAKE_FLOOR="on warn" roll_loop "$T"
check "checks below on, a target with the floor: status error, ok false" \
  grep -q '"phase":"error","target":"v9".*"ok":false' "$T/sig/status.json"
check "checks below on: the status says the roll was refused, and why" \
  grep -q "roll refused, nothing changed: this box's checks are not both on (actor on, edit warn), and v9 ships the checks' floor" "$T/sig/status.json"
check "checks below on: .env and compose unchanged" \
  sh -c "cmp -s '$T/stack/.env' '$T/env.before' && cmp -s '$T/stack/docker-compose.yml' '$T/compose.before'"
check "checks below on: no backup, no compose pull, no up" sh -c "! grep -qE 'db-dump.sh|compose.* pull| up ' '$T/calls'"
check "checks below on: the request was consumed" test ! -e "$T/sig/request.json"

floor_case ckfnofloor v9
floor_img "$T" no
FAKE_TS=20260105-000000 FAKE_FLOOR="off off" roll_loop "$T"
check "checks below on, a target without the floor: the roll goes ahead" \
  grep -q '"phase":"done","target":"v9".*"ok":true' "$T/sig/status.json"

floor_case ckfon v9
floor_img "$T" yes
FAKE_TS=20260105-000000 roll_loop "$T"
check "checks both on, a target with the floor: the roll goes ahead" \
  grep -q '"phase":"done","target":"v9".*"ok":true' "$T/sig/status.json"

# ═════════════════════════════════════════════════════════════════════════════
echo "updater.sh: S8b refuses a target with 0330 while an Admin seat has no role admin"
# seat_img <root> yes|no|none: the target image with 0330, without it, none.
seat_img() {
  rm -rf "$1/img/app"
  [ "$2" = none ] && return 0
  mkdir -p "$1/img/app/packages/db/migrations"
  echo 'select 1;' > "$1/img/app/packages/db/migrations/0001_a.sql"
  [ "$2" = no ] || echo 'select 1;' > "$1/img/app/packages/db/migrations/0330_s8b_role_follows_membership.sql"
}
ssr_probe='if s8b_seat_refusal v9; then printf "refused: %s" "$SSR_ERR"; else printf ok; fi'
T="$WORK/ssr-lib"; fake_stack "$T"; mkdir -p "$T/state"
seat_img "$T" yes
out=$(FAKE_SEAT=0 roll_lib "$T" "$ssr_probe")
check "s8b_seat_refusal: no seat without role admin goes ahead" test "$out" = ok
check "s8b_seat_refusal: a 0 never reads the image" sh -c "! grep -qE 'pull|create' '$T/calls'"
FAKE_SEAT=2 roll_lib "$T" "$ssr_probe" > "$T/ssr.out"
check "s8b_seat_refusal: seats without role admin, a target with 0330: refused, the count and the repair" \
  grep -q "^refused: 2 login(s) on this box hold an Admin seat without role admin, and v9 ships 0330 .*leaves the site down until the old tag is pinned back. Take each out of Admin first" "$T/ssr.out"
check "s8b_seat_refusal: role admin is the second repair, said to make an Admin user" \
  grep -q "Only a login that should be an Admin user gets role admin instead (the Users screen's promotion): that makes it an Admin user" "$T/ssr.out"
check "s8b_seat_refusal: the image read is test/mantle-server:v9" grep -q 'docker pull test/mantle-server:v9' "$T/calls"
seat_img "$T" no
out=$(FAKE_SEAT=2 roll_lib "$T" "$ssr_probe")
check "s8b_seat_refusal: a target without 0330 goes ahead" test "$(printf '%s\n' "$out" | tail -n 1)" = ok
check "s8b_seat_refusal: a target without 0330 says so" grep -q 'v9 does not ship 0330: not refused' "$T/sig/update.log"
seat_img "$T" none
FAKE_SEAT=1 roll_lib "$T" "$ssr_probe" > "$T/ssr.out"
check "s8b_seat_refusal: an image that cannot be read: refused (fails closed)" \
  grep -q '^refused: 1 login(s) .*could not be read from its image, so it counts as shipping it' "$T/ssr.out"
seat_img "$T" yes
FAKE_EXEC_FAIL=1 roll_lib "$T" "$ssr_probe" > "$T/ssr.out"
check "s8b_seat_refusal: a count that cannot be read, a target with 0330: refused (fails closed)" \
  grep -q "^refused: this box's Admin seats without role admin could not be counted" "$T/ssr.out"
out=$(FAKE_SEAT=2 roll_lib "$T" 'if s8b_seat_refusal v0.300.137; then printf refused; else printf ok; fi')
check "s8b_seat_refusal: a release older than any with 0330 is not checked" test "$out" = ok
sed -n "/<<'S8B_SEAT_SQL'/,/^S8B_SEAT_SQL\$/p" "$ROOT/scripts/roll.sh" > "$T/a.sql"
sed -n "/<<'S8B_SEAT_SQL'/,/^S8B_SEAT_SQL\$/p" "$ROOT/infra/updater/updater.sh" > "$T/b.sql"
check "s8b_seat_refusal: the SQL is there" grep -q mantle_login_role_guard "$T/a.sql"
check "s8b_seat_refusal: roll.sh and the updater send the same SQL" cmp -s "$T/a.sql" "$T/b.sql"
check "s8b_seat_refusal: 0330 keeps the name the updater and step 2e look for" \
  sh -c "ls '$ROOT/packages/db/migrations' | grep -q '_s8b_role_follows_membership\.sql\$'"

floor_case ssrseat v9
seat_img "$T" yes
FAKE_TS=20260105-000000 FAKE_SEAT=3 roll_loop "$T"
check "Admin seats without role admin, a target with 0330: status error, ok false, why" \
  grep -q '"phase":"error","target":"v9".*"ok":false.*roll refused, nothing changed: 3 login(s) on this box hold an Admin seat without role admin' "$T/sig/status.json"
check "Admin seats without role admin: .env and compose unchanged" \
  sh -c "cmp -s '$T/stack/.env' '$T/env.before' && cmp -s '$T/stack/docker-compose.yml' '$T/compose.before'"
check "Admin seats without role admin: no backup, no compose pull, no up" sh -c "! grep -qE 'db-dump.sh|compose.* pull| up ' '$T/calls'"

# ═════════════════════════════════════════════════════════════════════════════
echo "roll.sh: backup first, request only the target, stop on any count drop"
# `ssh <opts> <host> <cmd>` runs <cmd> locally (stdin passes through), and a
# docker stub plays the box: counts come from files in $RS, the updater
# consumes request.json on the next status read (applying FAKE_DROP), and
# `docker run -v <dir>:/s alpine sh -c ...` runs its command against <dir>.
RB="$WORK/rollbin"; mkdir -p "$RB"
cat > "$RB/ssh" <<'STUB'
#!/bin/sh
while [ $# -gt 0 ]; do case "$1" in -o) shift 2 ;; -*) shift ;; *) break ;; esac; done
shift   # the host
echo "ssh $*" >> "$RS/calls"
exec sh -c "$*"
STUB
cat > "$RB/df" <<'STUB'
#!/bin/sh
# The box's Docker filesystem: FAKE_FREE_KB available (100 GB unless set).
echo "df $*" >> "$RS/calls"
echo "Filesystem 1024-blocks Used Available Capacity Mounted on"
echo "/dev/fake 209715200 1 ${FAKE_FREE_KB:-104857600} 50% /"
STUB
cat > "$RB/docker" <<'STUB'
#!/bin/sh
echo "docker $*" >> "$RS/calls"
case "$1" in
  info) echo /var/lib/docker; exit 0 ;;
  manifest)
    # FAKE_NO_MANIFEST: an image name part the registry does not have.
    for a in "$@"; do last=$a; done
    case "$last" in *"${FAKE_NO_MANIFEST:-no-such-image-name}"*) echo "no such manifest: $last" >&2; exit 1 ;; esac
    exit 0 ;;
  compose)
    # `config --images postgres`: the Postgres image the box would run,
    # FAKE_PG_IMAGE (a pinned one unless set).
    case "$*" in *"config --images postgres"*) echo "${FAKE_PG_IMAGE:-pgvector/pgvector:pg18@sha256:0123abcd}"; exit 0 ;; esac
    # `config -q`: refused, as compose does, when a later file names a
    # service (tika, media) the first one no longer defines (no image).
    first=""; later=""
    while [ $# -gt 0 ]; do
      if [ "$1" = -f ]; then
        if [ -z "$first" ]; then first=$2; else later="$later $2"; fi
        shift 2
      else
        shift
      fi
    done
    for f in $later; do
      for svc in tika media; do
        if grep -q "^  $svc:" "$f" && ! grep -q "^  $svc:" "$first"; then
          echo "service \"$svc\" has neither an image nor a build context specified: invalid compose project" >&2
          exit 15
        fi
      done
    done
    exit 0 ;;
  inspect)
    if [ "$2" = mantle_updater ]; then
      printf '[{"Config":{"Env":["PATH=/bin","MANTLE_STACK_DIR=%s"]},"Mounts":[{"Source":"%s","Destination":"/signal"}]}]\n' "${FAKE_STACK_ENV-$RS/stack}" "$RS/sig"
      exit 0
    fi
    for a in "$@"; do last=$a; done
    if [ "$last" = mantle_parser ]; then
      [ -z "${FAKE_NO_PARSER:-}" ] || exit 1
      echo "${FAKE_PARSER_HEALTH:-healthy}"; exit 0
    fi
    echo "${FAKE_HEALTH:-healthy}"; exit 0 ;;
  logs)
    # FAKE_LOGS: a file whose lines stand in for the whole log tail.
    if [ -n "${FAKE_LOGS:-}" ]; then cat "$FAKE_LOGS"; exit 0; fi
    echo "[server] booting"
    echo "SyntaxError: The requested module '@mantle/voice-client' does not provide an export named 'x'"
    echo "[db] connect failed: postgres://mantle:pgpass123@db:5432/mantle"
    echo "Error: [config] environment is malformed:"
    echo "  - SESSION_SECRET must be at least 32 characters"
    echo "[crypto] MANTLE_MASTER_KEY not found"
    echo "[proxy] 401 for Authorization: Bearer tok_bearer_456"
    echo "[config] MANTLE_API_TOKEN=abc123 leaked"
    echo "[llm] calling with sk-ant-api03-FakeAnt0123456789 failed"
    echo "[llm] key sk-or-v1-FakeOr0123456789 rejected"
    echo "[llm] openai said no to sk-proj-FakeProj0123456789"
    echo "[llm] legacy sk-FakeLegacy0123456789abcd refused"
    echo "[api] mtlk_FakeMtlk0123456789 revoked"
    echo "[db] PGPWD=FakePwd0123 rejected"
    echo "[api] mtlk_AbCdEfGh_FakeMtlkDash-0123_456789 revoked"
    echo "[llm] svc sk-svcacct-FakeSvc_acct-0123456789 refused"
    echo "[llm] admin sk-admin-FakeAdmin0123456789 refused"
    printf '%s\n' '[cfg] {"secret":"FakeEsc\"Tail0123","next":1}'
    echo "[smtp] pass: FakePass0123 rejected"
    echo "[smtp] SMTP_PASS=FakeSmtp0123 DB_PASS=FakeDbPass0123"
    echo '[cfg] {"pass":"FakeJsonPass0123"}'
    echo "[selftest] tests passed: 3, passing: 2"
    echo "[tg] GET https://api.telegram.org/bot123456789:AAFakeTg0123456789abcdefghijklmnop/getUpdates failed"
    echo "[crypto] seed 0123456789abcdef0123456789abcdef0123456789abcdeffa4e0123456789ab bad"
    echo "[auth] eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.FakeJwtSig0123 expired"
    echo "[auth] mantle_session=FakeSess0123 rejected"
    echo "    at loadSecrets (/app/server/web/lib/secrets.ts:44:11)"
    echo "    at file:///app/server/web/lib/token-store.js:118:7"
    echo 'ZodError: [{"code":"invalid_type","path":["apiKey"],"message":"Required"}]'
    echo "[token-refresh] request failed: connect ECONNREFUSED 10.0.0.5:443"
    echo "Node.js v26.11.1"
    printf '%s\n' "[db] input: 'postgres://mantle:FakeSl/ash0123@db/mantle'"
    echo "[db] connect failed: postgres://mantle:p@FakeAt0123@db:5432/mantle"
    echo "[redis] rediss://default:FakeRed/@is0123@cache:6380 down"
    echo "[db] no credentials: postgres://db:5432/mantle unreachable"
    echo "[web] fetch https://example.com/a/b@c failed"
    printf '%s\n' '[log] {"msg":"{\"apiKey\":\"FakeDbl0123 FakeDblTail\",\"m\":1}","level":50}'
    echo "-----BEGIN PRIV""ATE KEY-----"
    echo "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQFakePem0123"
    echo "FakePemBody0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN"
    echo "-----END PRIV""ATE KEY-----"
    echo "[cli] seed --password FakeCliPw0123 --token FakeCliTok0123 --verbose"
    echo "[gh] push with gh""p_FakeGhp0123456789abcdefghijklmnopqrs refused"
    echo "[gh] github""_pat_11FAKE0123_FakeGhPat0123456789abcdef refused"
    echo "[stripe] sk""_live_FakeLive0123456789 and sk""_test_FakeTest0123456789 refused"
    echo "[slack] xo""xb-1234-5678-FakeXoxb0123 and xo""xp-1234-5678-FakeXoxp0123 refused"
    exit 0 ;;
  run)
    src=""; cmd=""
    while [ $# -gt 0 ]; do
      case "$1" in
        -v) src=${2%%:*}; shift 2 ;;
        -c) cmd=$2; shift 2 ;;
        *) shift ;;
      esac
    done
    exec sh -c "$(printf '%s' "$cmd" | sed "s#/s/#$src/#g")" ;;
  exec)
    case "$*" in
      *"from apps"*) cat "$RS/apps" ;;
      *"from sandboxes"*) cat "$RS/sandboxes" ;;
      *APP_DB_DIR*) cat "$RS/appdbs" ;;
      *status.json*)
        # FAKE_LAG: status reads the updater takes before it picks the
        # request up (the window where status.json still shows the LAST run).
        lag=$(cat "$RS/lag" 2>/dev/null || echo "${FAKE_LAG:-0}")
        if [ -f "$RS/sig/request.json" ] && [ "$lag" -gt 0 ]; then
          echo $((lag - 1)) > "$RS/lag"
        elif [ -f "$RS/sig/request.json" ]; then
          cp "$RS/sig/request.json" "$RS/request.seen"
          t=$(sed -n 's/.*"target":"\([^"]*\)".*/\1/p' "$RS/sig/request.json")
          rm -f "$RS/sig/request.json"
          case "${FAKE_DROP:-}" in
            apps) echo $(( $(cat "$RS/apps") - 1 )) > "$RS/apps" ;;
            files) echo $(( $(cat "$RS/appdbs") - 1 )) > "$RS/appdbs" ;;
          esac
          printf '{"phase":"%s","target":"%s","started_at":"NEW","finished_at":"F","ok":%s,"error":"%s"}\n' \
            "${FAKE_PHASE:-done}" "$t" "${FAKE_OK:-true}" "${FAKE_ERR:-}" > "$RS/sig/status.json"
          if [ -n "${FAKE_NO_BACKUP_LINE:-}" ]; then
            echo "[updater] update requested" > "$RS/sig/update.log"
          else
            echo "[updater] pre-roll backup ok: mantle-x.dump" > "$RS/sig/update.log"
          fi
        fi
        cat "$RS/sig/status.json" ;;
      *update.log*)
        # Run what was asked, as the real box would: the words exactly as
        # the remote shell split them (the ssh stub joins its arguments the
        # way ssh does), with /signal/ pointed at the fake signal dir.
        shift 2; n=$#
        while [ "$n" -gt 0 ]; do
          a=$1; shift; set -- "$@" "$(printf '%s' "$a" | sed "s#^/signal/#$RS/sig/#")"; n=$((n - 1))
        done
        exec "$@" ;;
      *service.toggle*) echo "${FAKE_DOCS_AUDIT:-none}" ;;
      *api/version*) echo '{"version":"fake"}' ;;
      *healthz*) [ -z "${FAKE_PARSER_UNREACHABLE:-}" ] || exit 1 ;;
      *psql*)
        # The workspaces switch check (2a) sends its SQL on stdin, no -c:
        # it answers "<refuse> <client logins> <client-level items>". So
        # does the checks' floor (2d): "<actor> <edit>".
        case "$*" in
          *" -c "*) : ;;
          *)
            in=$(cat)
            case "$in" in
              *bridge_key*) echo "${FAKE_WS:-0 0 0}" ;;
              *mantle_check_box_mode*) echo "${FAKE_FLOOR:-on on}" ;;
              *mantle_login_role_guard*) echo "${FAKE_SEAT:-0}" ;;
              *dwfx*) echo "${FAKE_DRAWINGS:-0}" ;;
            esac ;;
        esac ;;
      *) : ;;
    esac
    exit 0 ;;
esac
exit 0
STUB
chmod +x "$RB/ssh" "$RB/docker" "$RB/df"

roll_box() { # <name>: a fake box; its db-dump.sh follows FAKE_DUMP (ok, fail, lossy)
  RS="$WORK/rollbox-$1"; mkdir -p "$RS/stack/scripts" "$RS/stack/infra/updater" "$RS/sig" "$RS/tmp"
  echo 11 > "$RS/apps"; echo 2 > "$RS/sandboxes"; echo 7 > "$RS/appdbs"
  printf '{"phase":"done","target":"v7","started_at":"OLD","finished_at":"F0","ok":true,"error":""}\n' > "$RS/sig/status.json"
  printf '#!/bin/sh\necho old updater\n' > "$RS/stack/infra/updater/updater.sh"
  : > "$RS/stack/.env"
  # A pristine compose (equal to its baseline): the roll refreshes it (2f).
  printf 'services: {web: {image: old}}\n' > "$RS/stack/docker-compose.yml"
  cp "$RS/stack/docker-compose.yml" "$RS/stack/docker-compose.yml.release"
  cat > "$RS/stack/scripts/db-dump.sh" <<'DUMP'
#!/bin/sh
echo "db-dump strict=${MANTLE_DUMP_STRICT:-}" >> "$RS/calls"
case "${FAKE_DUMP:-ok}" in
  ok) echo "✔ Wrote 1M → backups/mantle-20260105-000000.dump"; exit 0 ;;
  fail) echo "✗ pg_dump FAILED" >&2; exit 1 ;;
  lossy) echo "✔ Wrote 1M → backups/mantle-20260105-000000.dump"; echo "⚠ app-db snapshot FAILED — per-app SQLite NOT backed up" >&2; exit 0 ;;
esac
DUMP
}
roll_sh() { # <args...>: run roll.sh against $RS; exit code in $rc, output in $RS/out
  rc=0
  PATH="$RB:$PATH" RS="$RS" TMPDIR="$RS/tmp" ROLL_POLL_SECS=0 ROLL_TIMEOUT_SECS=5 ROLL_HEALTH_TIMEOUT_SECS=5 \
    "$BASH" "$ROOT/scripts/roll.sh" "$@" > "$RS/out" 2>&1 || rc=$?
}

roll_box happy
roll_sh --ssh fakebox v8
check "happy: exit 0" test "$rc" = 0
check "happy: db-dump ran strict" grep -qx 'db-dump strict=1' "$RS/calls"
check "happy: backup before the request" \
  test "$(grep -nE '^db-dump|alpine' "$RS/calls" | head -1 | cut -d: -f2 | cut -c1-7)" = "db-dump"
check "happy: request.json held only the target" test "$(cat "$RS/request.seen")" = '{"target":"v8"}'
check "happy: stack dir read from the updater" grep -q "(stack $RS/stack)" "$RS/out"
check "happy: prints /api/version" grep -q 'version: {"version":"fake"}' "$RS/out"
check "happy: counts printed before and after" sh -c "grep -q 'before: apps=11 sandboxes=2 app-db files=7' '$RS/out' && grep -q 'after:  apps=11 sandboxes=2 app-db files=7' '$RS/out'"
check "happy: the runtime role's line written before the request (S4a)" sh -c "grep -qx 'MANTLE_DB_RUNTIME_ROLE=0' '$RS/stack/.env' && grep -q 'wrote 0, from .env' '$RS/out'"
check "happy: the documents engine on by default before the request, its cost said" sh -c "
  grep -qx 'COMPOSE_PROFILES=documents' '$RS/stack/.env' && grep -q 'documents engine ON by default' '$RS/out' && grep -q 'up to 2 GB memory' '$RS/out'"
check "happy: the documents engine's health reported" grep -q 'mantle_gotenberg: healthy' "$RS/out"

roll_box docsoff
printf 'MANTLE_DOCUMENTS_OFF=1\n' > "$RS/stack/.env"
roll_sh --ssh fakebox v8
check "documents off on purpose: the roll keeps it off" sh -c "
  test '$rc' = 0 && ! grep -q '^COMPOSE_PROFILES=' '$RS/stack/.env' && grep -q 'stays off: MANTLE_DOCUMENTS_OFF=1' '$RS/out'"

roll_box dumpfail
FAKE_DUMP=fail roll_sh --ssh fakebox v8
check "dump fails: exit 1" test "$rc" = 1
check "dump fails: says so" grep -q 'BACKUP FAILED: db-dump.sh exited non-zero' "$RS/out"
check "dump fails: nothing requested" sh -c "test ! -e '$RS/request.seen' && test ! -e '$RS/sig/request.json'"

roll_box lossy
FAKE_DUMP=lossy roll_sh --ssh fakebox v8
check "old db-dump loses a part but exits 0: stopped" sh -c "test '$rc' = 1 && grep -q 'BACKUP INCOMPLETE' '$RS/out'"
check "old db-dump loses a part: nothing requested" test ! -e "$RS/sig/request.json"

roll_box dropapps
FAKE_DROP=apps roll_sh --ssh fakebox v8
check "an app lost in the roll: exit 3" test "$rc" = 3
check "an app lost in the roll: loud, with the numbers" grep -q 'COUNTS DROPPED.*apps 11→10' "$RS/out"

roll_box dropfiles
FAKE_DROP=files roll_sh --ssh fakebox v8
check "an app-db file lost in the roll: exit 3" sh -c "test '$rc' = 3 && grep -q 'app-db files 7→6' '$RS/out'"

roll_box parser-unhealthy
FAKE_PARSER_HEALTH=unhealthy roll_sh --ssh fakebox v8
check "parser never healthy: exit 1 with a loud banner, after web was healthy" sh -c "test '$rc' = 1 && grep -q 'PARSER NOT HEALTHY on fakebox' '$RS/out' && grep -q 'mantle_web: healthy' '$RS/out'"
check "parser never healthy: prints its log tail" grep -q 'docker logs --tail 20 mantle_parser' "$RS/calls"
roll_box parser-healthy
roll_sh --ssh fakebox v8
check "parser healthy: the roll goes on and says so" sh -c "test '$rc' = 0 && grep -q 'mantle_parser: healthy' '$RS/out'"
roll_box parser-none
FAKE_NO_PARSER=1 roll_sh --ssh fakebox v8
check "no parser container after a roll to a release that may ship it: exit 1, loud" sh -c "test '$rc' = 1 && grep -q 'PARSER MISSING on fakebox after the roll to v8' '$RS/out'"
check "no parser container: the counts after are never reached" sh -c "! grep -q 'after:  apps=' '$RS/out'"
roll_box parser-none-before
FAKE_NO_PARSER=1 roll_sh --ssh fakebox v0.400.13
check "no parser container, a release before it: not waited for" sh -c "test '$rc' = 0 && grep -q 'mantle_parser: none' '$RS/out' && grep -q 'v0.400.13 is older than any release with the parser' '$RS/out'"

roll_box unhealthy
FAKE_HEALTH=unhealthy roll_sh --ssh fakebox v8
check "web never healthy: exit 1 with a loud banner" sh -c "test '$rc' = 1 && grep -q 'WEB NOT HEALTHY on fakebox' '$RS/out' && grep -q 'Nothing was rolled back' '$RS/out'"
check "web never healthy: prints its log tail" grep -q "does not provide an export named" "$RS/out"
check "web never healthy: a postgres URL prints with its credentials masked" \
  sh -c "! grep -q pgpass123 '$RS/out' && grep -qF 'connect failed: postgres://[redacted]@db:5432/mantle' '$RS/out'"
check "web never healthy: env-shape errors print whole" \
  sh -c "grep -qF -- '- SESSION_SECRET must be at least 32 characters' '$RS/out' && grep -qF 'MANTLE_MASTER_KEY not found' '$RS/out' && grep -qF 'environment is malformed:' '$RS/out'"
check "web never healthy: a bearer header prints with its value masked" \
  sh -c "! grep -q tok_bearer_456 '$RS/out' && grep -qF '401 for Authorization: [redacted]' '$RS/out'"
check "web never healthy: a KEY=value line prints with its value masked" \
  sh -c "! grep -q abc123 '$RS/out' && grep -qF 'MANTLE_API_TOKEN=[redacted] leaked' '$RS/out'"
check "web never healthy: bare key literals print masked (sk-ant, sk-or, sk-proj, long sk-, mtlk_)" \
  sh -c "! grep -q 'Fake\(Ant\|Or\|Proj\|Legacy\|Mtlk\)0123' '$RS/out' && grep -qF 'calling with [redacted] failed' '$RS/out' && grep -qF 'key [redacted] rejected' '$RS/out' && grep -qF 'said no to [redacted]' '$RS/out' && grep -qF 'legacy [redacted] refused' '$RS/out' && grep -qF '[api] [redacted] revoked' '$RS/out'"
check "web never healthy: a pwd name prints with its value masked" \
  sh -c "! grep -q FakePwd0123 '$RS/out' && grep -qF 'PGPWD=[redacted] rejected' '$RS/out'"
check "web never healthy: an mtlk_ key with a dash prints masked to its end" \
  sh -c "! grep -q 'FakeMtlkDash\|0123_456789' '$RS/out' && grep -qF '[api] [redacted] revoked' '$RS/out'"
check "web never healthy: sk-svcacct- and sk-admin- keys print masked" \
  sh -c "! grep -q 'FakeSvc\|FakeAdmin' '$RS/out' && grep -qF 'svc [redacted] refused' '$RS/out' && grep -qF 'admin [redacted] refused' '$RS/out'"
check "web never healthy: a JSON value with an escaped quote prints masked to its real end" \
  sh -c "! grep -q 'FakeEsc\|Tail0123' '$RS/out' && grep -qF '{\"secret\":[redacted],\"next\":1}' '$RS/out'"
check "web never healthy: a plain pass name prints with its value masked (pass:, SMTP_PASS=, DB_PASS=, \"pass\":)" \
  sh -c "! grep -q 'FakePass0123\|FakeSmtp0123\|FakeDbPass0123\|FakeJsonPass0123' '$RS/out' && grep -qF '[smtp] pass: [redacted] rejected' '$RS/out' && grep -qF 'SMTP_PASS=[redacted] DB_PASS=[redacted]' '$RS/out' && grep -qF '{\"pass\":[redacted]}' '$RS/out'"
check "web never healthy: passed and passing print whole" \
  grep -qF '[selftest] tests passed: 3, passing: 2' "$RS/out"
check "web never healthy: a Telegram bot token in a URL prints masked" \
  sh -c "! grep -q FakeTg0123 '$RS/out' && grep -qF 'api.telegram.org/bot[redacted]/getUpdates failed' '$RS/out'"
check "web never healthy: a bare 64-hex string prints masked" \
  sh -c "! grep -q 'deffa4e0123' '$RS/out' && grep -qF '[crypto] seed [redacted] bad' '$RS/out'"
check "web never healthy: a JWT prints masked" \
  sh -c "! grep -q 'FakeJwtSig\|eyJhbGci' '$RS/out' && grep -qF '[auth] [redacted] expired' '$RS/out'"
check "web never healthy: a session cookie value prints masked" \
  sh -c "! grep -q FakeSess0123 '$RS/out' && grep -qF 'mantle_session=[redacted] rejected' '$RS/out'"
check "web never healthy: a stack frame through secrets.ts prints whole" \
  grep -qF 'at loadSecrets (/app/server/web/lib/secrets.ts:44:11)' "$RS/out"
check "web never healthy: a file:line:col through token-store.js prints whole" \
  grep -qF 'at file:///app/server/web/lib/token-store.js:118:7' "$RS/out"
check "web never healthy: a Zod Required next to a key path prints whole" \
  grep -qF '"path":["apiKey"],"message":"Required"}]' "$RS/out"
check "web never healthy: connect ECONNREFUSED after a token name prints whole" \
  grep -qF '[token-refresh] request failed: connect ECONNREFUSED 10.0.0.5:443' "$RS/out"
check "web never healthy: no rollback requested" sh -c "test \$(grep -c alpine '$RS/calls') = 1"
check "web never healthy: a database URL password holding a / or an @ prints masked whole" \
  sh -c "! grep -q 'FakeSl\\|ash0123\\|FakeAt0123\\|FakeRed\\|is0123' '$RS/out' && grep -qF \"[db] input: 'postgres://[redacted]@db/mantle'\" '$RS/out' && grep -qF 'connect failed: postgres://[redacted]@db:5432/mantle' '$RS/out' && grep -qF 'rediss://[redacted]@cache:6380 down' '$RS/out'"
check "web never healthy: URLs without credentials print whole" \
  sh -c "grep -qF 'no credentials: postgres://db:5432/mantle unreachable' '$RS/out' && grep -qF 'fetch https://example.com/a/b@c failed' '$RS/out'"
check "web never healthy: a JSON value inside a JSON string prints masked to its escaped closing quote" \
  sh -c "! grep -q 'FakeDbl' '$RS/out' && grep -qF '{\"msg\":\"{\\\"apiKey\\\":[redacted],\\\"m\\\":1}\",\"level\":50}' '$RS/out'"
check "web never healthy: a PEM private key block prints as [redacted] lines" \
  sh -c "! grep -q 'PRIVATE KEY\\|FakePem\\|MIIEvQ' '$RS/out' && test \$(grep -cx '    \\[redacted\\]' '$RS/out') = 4"
check "web never healthy: --password X and --token X print masked" \
  sh -c "! grep -q 'FakeCli' '$RS/out' && grep -qF 'seed --password [redacted] --token [redacted] --verbose' '$RS/out'"
check "web never healthy: ghp_, github_pat_, sk_live_, sk_test_, xoxb- and xoxp- literals print masked" \
  sh -c "! grep -q 'FakeGhp\\|FakeGhPat\\|FakeLive\\|FakeTest\\|FakeXox' '$RS/out' && grep -qF 'push with [redacted] refused' '$RS/out' && grep -qF '[gh] [redacted] refused' '$RS/out' && grep -qF '[stripe] [redacted] and [redacted] refused' '$RS/out' && grep -qF '[slack] [redacted] and [redacted] refused' '$RS/out'"

# A hostile line: the name rule backtracks quadratically, and on main a
# 100k-character "keykeykey..." took minutes. Each line is cut to 2000
# characters before masking; three such lines must take well under 3 s, timed
# on the masker alone (REDACT_PERL lifted from roll.sh) so a slow fake roll
# cannot hide or fake it, then run through a whole roll for the [cut] mark.
HOSTILE="$WORK/hostile.log"
perl -e 'print "key" x 33334, "\n", "passw" x 20000, "\n", "session_" x 12500, "\n"' > "$HOSTILE"
REDACT_PERL=""
eval "$(sed -n "/^REDACT_PERL='/,/^'\$/p" "$ROOT/scripts/roll.sh")"
ms_now() { perl -MTime::HiRes=time -e 'printf "%d\n", time * 1000'; }
t0=$(ms_now)
perl -pe "$REDACT_PERL" < "$HOSTILE" > "$WORK/hostile.out"
t1=$(ms_now)
echo "  (masker on three 100k-character hostile lines: $((t1 - t0)) ms)"
check "masker: three 100k-character hostile lines (key, passw, session_ repeated) finish in under 3 s" \
  test "$((t1 - t0))" -lt 3000
check "masker: each hostile line is cut to 2000 characters and marked [cut]" \
  sh -c "test \$(grep -c ' \\[cut\\]\$' '$WORK/hostile.out') = 3 && test \$(awk 'length > 2006' '$WORK/hostile.out' | wc -l) = 0"
# A BEGIN that ends its line with no END in sight: the block masks at most
# 200 key-body lines after it, so a stuck state cannot hide the whole tail.
perl -e 'print "-----BEGIN RSA PRIV", "ATE KEY-----\n", "QUJDRA==\n" x 250, "after the block\n"' > "$WORK/pemcap.log"
perl -pe "$REDACT_PERL" < "$WORK/pemcap.log" > "$WORK/pemcap.out"
check "masker: a PEM block with no END masks its BEGIN and at most 200 lines after it" \
  sh -c "test \$(grep -cx '\\[redacted\\]' '$WORK/pemcap.out') = 201 && grep -qx 'after the block' '$WORK/pemcap.out'"
roll_box hostile
FAKE_LOGS="$HOSTILE" FAKE_HEALTH=unhealthy roll_sh --ssh fakebox v8
check "web never healthy, hostile log: exit 1 and every line printed cut, its one 2000-character token dropped as a partial" \
  sh -c "test '$rc' = 1 && test \$(grep -cx '     \\[cut\\]' '$RS/out') = 3"

# A PEM BEGIN that does not end its line, a key body run with no END, a secret
# the 2000-character cut runs through, and a URL password holding a / under a
# scheme outside the database list: each once swallowed or leaked. Secret
# prefixes are split in the source so no scanner reads this file as a leak.
M2LOG="$WORK/masker2.log"
{
  echo "[boot] loading GitHub App key"
  echo "Error: GITHUB_APP_PRIVATE_KEY must start with \"-----BEGIN RSA PRIV""ATE KEY-----\""
  echo "    at loadKey (/app/server/web/lib/github.ts:12:9)"
  echo "SESSION_SECRET must be at least 32 characters"
  perl -e 'print q({"level":50,"cfg":{"privateKey":"-----BEGIN PRIV), q(ATE KEY-----), q(\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCFakeOneLine0123456789abcdefghijkl) x 50, q(\n-----END PRIV), q(ATE KEY-----\n"}}), "\n"'
  echo "[boot] after the one-line key"
  perl -e 'print "x" x 1970, " postgres://mantle:FakeStraddlePw0123456789@db:5432/mantle\n"'
  perl -e 'print "x" x 1970, " c0ffee", "0123456789abcdef" x 3, "0123456789", "\n"'
  perl -e 'print "x" x 1970, " gh", "p_FakeStraddleGhp0123456789abcdefgh refused\n"'
  echo "[db] mssql://sa:FakeMs/sql0123@natref:1433/pcms down"
  echo "[db] sqlserver://sa:FakeSq/l0123@natref:1433 down"
  echo "[web] fetch https://user:FakeHt/tps0123@host/x failed"
  echo "[web] fetch https://example.com/a/b@c failed"
  echo "[cli] seed --password \"FakeQuoted0123 FakeQuotedTail\" --verbose"
  echo "[keys] rk""_live_FakeRk0123456789 xo""xa-2-FakeXoxa0123 xa""pp-1-FakeXapp0123 whs""ec_FakeWhsec0123456789 glp""at-FakeGlpat0123456789 AK""IAFAKEAKIA01234567 refused"
  echo "-----BEGIN PGP PRIV""ATE KEY BLOCK-----"
  echo "Version: x"
  echo "lQOYBF0FakePgp0123"
  echo "=FakePgpSum"
  echo "-----END PGP PRIV""ATE KEY BLOCK-----"
  echo "[boot] done"
} > "$M2LOG"
roll_box masker2
FAKE_LOGS="$M2LOG" FAKE_HEALTH=unhealthy roll_sh --ssh fakebox v8
check "masker: a PEM BEGIN quoted mid-line masks the rest of that line only; the stack frame and the env error after it print whole" \
  sh -c "test '$rc' = 1 && grep -qxF '    Error: GITHUB_APP_PRIVATE_KEY must start with \"[redacted]' '$RS/out' && grep -qxF '        at loadKey (/app/server/web/lib/github.ts:12:9)' '$RS/out' && grep -qxF '    SESSION_SECRET must be at least 32 characters' '$RS/out'"
check "masker: a one-line JSON key cut before its END prints masked, and the line after it prints whole" \
  sh -c "! grep -q 'FakeOneLine\\|MIIEvQ' '$RS/out' && grep -qxF '    {\"level\":50,\"cfg\":{\"privateKey\" [cut]' '$RS/out' && grep -qxF '    [boot] after the one-line key' '$RS/out'"
check "masker: a postgres password, a 64-hex key and a ghp_ token the cut runs through print none of their first half" \
  sh -c "! grep -q 'FakeStraddle\\|c0ffee\\|mantle:F' '$RS/out' && test \$(grep -cxE '    x+  \\[cut\\]' '$RS/out') = 3"
check "masker: a user:password holding a / prints masked under mssql://, sqlserver:// and https://; a path with an @ prints whole" \
  sh -c "! grep -q 'FakeMs\\|FakeSq\\|FakeHt\\|sql0123\\|l0123\\|tps0123' '$RS/out' && grep -qF '[db] mssql://[redacted]@natref:1433/pcms down' '$RS/out' && grep -qF '[db] sqlserver://[redacted]@natref:1433 down' '$RS/out' && grep -qF '[web] fetch https://[redacted]@host/x failed' '$RS/out' && grep -qF '[web] fetch https://example.com/a/b@c failed' '$RS/out'"
check "masker: --password \"two words\" prints masked whole" \
  sh -c "! grep -q 'FakeQuoted' '$RS/out' && grep -qF 'seed --password [redacted] --verbose' '$RS/out'"
check "masker: rk_live_, xoxa-, xapp-, whsec_, glpat- and AKIA literals print masked" \
  sh -c "! grep -q 'FakeRk\\|FakeXox\\|FakeXapp\\|FakeWhsec\\|FakeGlpat\\|FAKEAKIA' '$RS/out' && grep -qF '[keys] [redacted] [redacted] [redacted] [redacted] [redacted] [redacted] refused' '$RS/out'"
check "masker: a PGP private key block prints as [redacted] lines, and the line after it prints whole" \
  sh -c "! grep -q 'PGP\\|FakePgp' '$RS/out' && test \$(grep -cx '    \\[redacted\\]' '$RS/out') = 5 && grep -qxF '    [boot] done' '$RS/out'"

# A key in a Node-inspected object prints over several quoted lines joined by
# +, each ending in a literal \n; once only the BEGIN line was masked and the
# body and END printed whole. A URL with a host:port before an @ in its path
# (an npm scope, a Vite path, /@me) once printed as [redacted]. Masker alone,
# REDACT_PERL as lifted above.
M3LOG="$WORK/masker3.log"
{
  printf '%s\n' "[boot] config {" \
    "  privateKey: '-----BEGIN PRIV""ATE KEY-----\\n' +" \
    "    'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCFakeNode0123456789\\n' +" \
    "    'FakeNodeTail0123==\\n' +" \
    "    '-----END PRIV""ATE KEY-----\\n'," \
    "  next: 1" \
    "GET http://localhost:3000/api/users/@me 200" \
    "GET http://web:3000/@vite/client 200" \
    "GET http://registry:4873/@crossworks%2fclient-types 200" \
    "GET https://www.npmjs.com:443/package/@crossworks/content-core 200" \
    "[web] fetch https://u:FakePa/LEAK0123@h failed" \
    "[keys] np""m_FakeNpm0123456789abcdefghijklmnopqrstu h""f_FakeHf0123456789abcdefghijklmnopqrs S""G.FakeSendGrid012345.FakeSendGridSecret0123456789abcdef refused"
} > "$M3LOG"
perl -pe "$REDACT_PERL" < "$M3LOG" > "$WORK/masker3.out"
check "masker: a Node-inspected multi-line key masks its BEGIN, body and END lines, and the line after it prints whole" \
  sh -c "! grep -q 'PRIV\\|FakeNode\\|MIIEvQ' '$WORK/masker3.out' && grep -qxF '  privateKey: [redacted]' '$WORK/masker3.out' && test \$(grep -cx '\\[redacted\\]' '$WORK/masker3.out') = 2 && grep -qxF \"[redacted]\\\\n',\" '$WORK/masker3.out' && grep -qxF '  next: 1' '$WORK/masker3.out'"
check "masker: a host:port URL with an @ in its path prints whole; a user:password holding a / still prints masked" \
  sh -c "grep -qxF 'GET http://localhost:3000/api/users/@me 200' '$WORK/masker3.out' && grep -qxF 'GET http://web:3000/@vite/client 200' '$WORK/masker3.out' && grep -qxF 'GET http://registry:4873/@crossworks%2fclient-types 200' '$WORK/masker3.out' && grep -qxF 'GET https://www.npmjs.com:443/package/@crossworks/content-core 200' '$WORK/masker3.out' && ! grep -q 'FakePa\\|LEAK0123' '$WORK/masker3.out' && grep -qxF '[web] fetch https://[redacted]@h failed' '$WORK/masker3.out'"
check "masker: npm_, hf_ and SendGrid SG. literals print masked" \
  sh -c "! grep -q 'FakeNpm\\|FakeHf\\|FakeSendGrid' '$WORK/masker3.out' && grep -qxF '[keys] [redacted] [redacted] [redacted] refused' '$WORK/masker3.out'"

# No perl on the operator's machine: the log cannot be masked, so it is not
# shown at all, and the operator is told where to read it. PATH is every
# command on this PATH (node included), linked one by one, with perl left out.
NP="$WORK/noperl-bin"; mkdir -p "$NP"
IFS=: read -r -a path_dirs <<< "$PATH"
for d in "${path_dirs[@]}"; do
  case "$d" in /*) [ -d "$d" ] || continue ;; *) continue ;; esac
  for f in "$d"/*; do
    n=${f##*/}
    case "$n" in perl*) continue ;; esac
    if [ -x "$f" ] && [ ! -e "$NP/$n" ] && [ ! -L "$NP/$n" ]; then ln -s "$f" "$NP/$n"; fi
  done
done
roll_box noperl
rc=0
PATH="$RB:$NP" RS="$RS" ROLL_POLL_SECS=0 ROLL_TIMEOUT_SECS=5 ROLL_HEALTH_TIMEOUT_SECS=5 FAKE_HEALTH=unhealthy \
  "$BASH" "$ROOT/scripts/roll.sh" --ssh fakebox v8 > "$RS/out" 2>&1 || rc=$?
check "web never healthy, no perl: exit 1, the banner, and where to read the log" \
  sh -c "test '$rc' = 1 && grep -q 'WEB NOT HEALTHY on fakebox' '$RS/out' && grep -qF '(perl not found: the log cannot be masked, so it is not shown' '$RS/out' && grep -qF 'ssh fakebox docker logs --tail 20 mantle_web' '$RS/out'"
check "web never healthy, no perl: no log line printed at all" \
  sh -c "! grep -q 'pgpass123\\|does not provide an export named\\|last lines of the mantle_web log' '$RS/out'"

roll_box notok
FAKE_OK=false FAKE_PHASE=error FAKE_ERR="compose up failed" roll_sh --ssh fakebox v8
check "updater reports ok:false: exit 1 with its error" sh -c "test '$rc' = 1 && grep -q 'ROLL NOT OK: compose up failed' '$RS/out'"
check "updater reports ok:false: the mantle_migrate log tail, masked (a refused migrate is why)" \
  sh -c "grep -q 'last lines of the mantle_migrate log (secret values masked)' '$RS/out' && grep -q 'docker logs --tail 30 mantle_migrate' '$RS/calls' && ! grep -q 'pgpass123' '$RS/out'"

roll_box updaterdumps
printf 'pre_roll_backup() {\n  :\n}\n' > "$RS/stack/infra/updater/updater.sh"
roll_sh --ssh fakebox v8
check "updater takes its own backup: roll.sh does not dump twice" sh -c "test '$rc' = 0 && ! grep -q '^db-dump' '$RS/calls'"
check "updater takes its own backup: its log line is checked (one quoted phrase)" grep -q "grep -q 'pre-roll backup ok' /signal/update.log" "$RS/calls"

roll_box updaterdumpsmissing
printf 'pre_roll_backup() {\n  :\n}\n' > "$RS/stack/infra/updater/updater.sh"
FAKE_NO_BACKUP_LINE=1 roll_sh --ssh fakebox v8
check "updater's log has no backup line: roll.sh stops" sh -c "test '$rc' = 1 && grep -q 'shows no pre-roll backup' '$RS/out'"
roll_box updateroptout
printf 'pre_roll_backup() {\n  :\n}\n' > "$RS/stack/infra/updater/updater.sh"
printf 'MANTLE_PRE_ROLL_BACKUP=0\n' > "$RS/stack/.env"
roll_sh --ssh fakebox v8
check "updater backup switched off in .env: roll.sh dumps itself" grep -qx 'db-dump strict=1' "$RS/calls"

roll_box dry
roll_sh --dry-run --ssh fakebox v8
check "dry run: exit 0, no dump, no request" \
  sh -c "test '$rc' = 0 && ! grep -q '^db-dump' '$RS/calls' && test ! -e '$RS/request.seen' && ! grep -q alpine '$RS/calls'"

roll_box busy
printf '{"phase":"rolling","target":"v7","started_at":"OLD","finished_at":"","ok":null,"error":""}\n' > "$RS/sig/status.json"
roll_sh --ssh fakebox v8
check "an update already running: refused before anything" sh -c "test '$rc' = 1 && ! grep -q '^db-dump' '$RS/calls'"

roll_box rerun
# Re-rolling the tag the box already runs: status.json names the SAME target
# as finished until the updater claims the request. Only a new started_at
# tells this run from the last one.
printf '{"phase":"done","target":"v8","started_at":"OLD","finished_at":"F0","ok":true,"error":""}\n' > "$RS/sig/status.json"
FAKE_LAG=3 roll_sh --ssh fakebox v8
check "same-tag re-roll: waits for the NEW run, not the last one's status" \
  sh -c "test '$rc' = 0 && grep -q '^status: .*\"started_at\":\"NEW\"' '$RS/out'"

roll_box badtag
roll_sh --ssh fakebox 'v8;rm'
check "a tag outside the whitelist: usage error" test "$rc" = 2

roll_box fleet
printf '{"boxes":[{"label":"box-a","url":"","ssh":"fakebox","stack":"%s"}]}\n' "$RS/stack" > "$RS/fleet.json"
FAKE_STACK_ENV="" MANTLE_FLEET_FILE="$RS/fleet.json" roll_sh box-a v8
check "box from the fleet file (label, ssh, stack)" sh -c "test '$rc' = 0 && grep -q '===== fakebox → v8' '$RS/out'"

roll_box fleetnostack
printf '{"boxes":[{"label":"box-b","url":"https://brain.example.com","ssh":"fakebox"}]}\n' > "$RS/fleet.json"
MANTLE_FLEET_FILE="$RS/fleet.json" roll_sh box-b v8
check "a fleet box with a url and no stack: the stack comes from the updater, not the url" sh -c "test '$rc' = 0 && ! grep -q 'not an absolute path' '$RS/out'"

roll_box wsclients
FAKE_WS="1 2 0" roll_sh --ssh fakebox v0.239.90
check "workspaces switch, a box with clients not on workspaces: refused before anything" \
  sh -c "test '$rc' = 1 && grep -q 'Set up workspaces by hand first (plan 21.9)' '$RS/out' && ! grep -q '^db-dump' '$RS/calls' && test ! -e '$RS/request.seen'"
check "workspaces switch refusal names the counts" grep -q '(2 client login(s), 0 client-level item(s))' "$RS/out"
check "workspaces switch check: the SQL went on stdin, not as -c" \
  grep -qE "^docker exec -i mantle_pg psql -U postgres -d postgres -v ON_ERROR_STOP=1 -At -F +$" "$RS/calls"

roll_box wslatest
FAKE_WS="1 0 4" roll_sh --ssh fakebox latest
check "workspaces switch: latest counts as past the switch (refused)" \
  sh -c "test '$rc' = 1 && grep -q '0 client login(s), 4 client-level item(s)' '$RS/out'"

roll_box wsready
FAKE_WS="0 2 0" roll_sh --ssh fakebox v0.239.90
check "workspaces switch, a box on workspaces: the roll goes ahead" \
  sh -c "test '$rc' = 0 && grep -q 'workspaces: nothing stops the switch here (client logins: 2' '$RS/out'"

roll_box wsbefore
FAKE_WS="1 2 0" roll_sh --ssh fakebox v0.239.89
check "workspaces switch: a roll to a release before it is not checked" \
  sh -c "test '$rc' = 0 && grep -q 'v0.239.89 is before the switch' '$RS/out'"

roll_box wsgarbage
FAKE_WS="oops" roll_sh --ssh fakebox v0.239.90
check "workspaces switch: an answer that is not three numbers stops the roll" \
  sh -c "test '$rc' = 1 && grep -q 'unexpected workspaces check' '$RS/out' && test ! -e '$RS/request.seen'"

# The release tree step 2d reads (ROLL_RELEASE_GIT): v0.300.85 has no
# checks' floor, v0.300.90 ships it (a migration named *_check_mode_floor.sql);
# no release number is written in roll.sh.
RG="$WORK/release-git"; mkdir -p "$RG/packages/db/migrations"
git -C "$RG" init -q
echo 'select 1;' > "$RG/packages/db/migrations/0001_a.sql"
git -C "$RG" add -A
git -C "$RG" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -qm a
git -C "$RG" tag v0.300.85
echo 'select 1;' > "$RG/packages/db/migrations/0301_check_mode_floor.sql"
git -C "$RG" add -A
git -C "$RG" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -qm b
git -C "$RG" tag v0.300.90
check "checks' floor: the floor's migration keeps the name step 2d and the updater look for" \
  sh -c "ls '$ROOT/packages/db/migrations' | grep -q '_check_mode_floor\.sql\$'"

roll_box floorlow
FAKE_FLOOR="on warn" ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.300.90
check "checks' floor, edit check warn, a target that ships the floor: refused before anything" \
  sh -c "test '$rc' = 1 && grep -q 'checks are not both on (actor on, edit warn), and v0.300.90 ships the checks' '$RS/out' && ! grep -q '^db-dump' '$RS/calls' && test ! -e '$RS/request.seen'"

roll_box floornofloor
FAKE_FLOOR="on warn" ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.300.85
check "checks' floor, edit check warn, a target past .81 without the floor: the roll goes ahead, and says so" \
  sh -c "test '$rc' = 0 && grep -q 'v0.300.85 does not ship the checks' '$RS/out' && test -e '$RS/request.seen'"

roll_box floorunknown
FAKE_FLOOR="off on" ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.300.99
check "checks' floor, a target this checkout has no tag for: counts as shipping it (refused)" \
  sh -c "test '$rc' = 1 && grep -q 'cannot tell whether v0.300.99 ships' '$RS/out' && test ! -e '$RS/request.seen'"

roll_box floorkeep
printf 'MANTLE_CHECK_FLOOR=keep\nMANTLE_CHECK_FLOOR_REASON=an import\n' > "$RS/stack/.env"
FAKE_FLOOR="off warn" ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.300.90
check "checks' floor, a box marked keep in its .env: the roll goes ahead, and says so" \
  sh -c "test '$rc' = 0 && grep -q 'kept on purpose (MANTLE_CHECK_FLOOR=keep' '$RS/out'"

roll_box floorlatest
FAKE_FLOOR="off off" ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox latest
check "checks' floor: latest cannot be told, so counts as shipping it (refused)" \
  sh -c "test '$rc' = 1 && grep -q 'actor off, edit off' '$RS/out'"

roll_box flooron
FAKE_FLOOR="on on" ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.300.90
check "checks' floor, both on: the roll goes ahead" \
  sh -c "test '$rc' = 0 && grep -q 'checks: actor on, edit on' '$RS/out'"

roll_box floorbefore
FAKE_FLOOR="off off" ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.300.81
check "checks' floor: a roll to a release older than any with the floor is not checked" \
  sh -c "test '$rc' = 0 && grep -q 'v0.300.81 is older than any release with the checks' '$RS/out'"

roll_box floorgarbage
FAKE_FLOOR="oops" ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.300.90
check "checks' floor: an answer that is not two modes stops the roll" \
  sh -c "test '$rc' = 1 && grep -q 'unexpected check modes' '$RS/out' && test ! -e '$RS/request.seen'"

# Step 2e: v0.300.140 ships 0330 (a migration named *_s8b_role_follows_membership.sql).
echo 'select 1;' > "$RG/packages/db/migrations/0330_s8b_role_follows_membership.sql"
git -C "$RG" add -A
git -C "$RG" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -qm c
git -C "$RG" tag v0.300.140

roll_box seatrefused
FAKE_SEAT=2 ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.300.140
check "Admin seats: 2 without role admin, a target that ships 0330: refused before anything, the repair named" \
  sh -c "test '$rc' = 1 && grep -q '2 login(s) on this box hold an Admin seat without role admin, and v0.300.140 ships 0330' '$RS/out' && grep -q 'Take each out of Admin first' '$RS/out' && ! grep -q '^db-dump' '$RS/calls' && test ! -e '$RS/request.seen'"

roll_box seatnot0330
FAKE_SEAT=2 ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.300.139
check "Admin seats: a target this checkout has no tag for counts as shipping 0330 (refused)" \
  sh -c "test '$rc' = 1 && grep -q 'cannot tell whether v0.300.139 ships 0330' '$RS/out' && test ! -e '$RS/request.seen'"

roll_box seatzero
FAKE_SEAT=0 ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.300.140
check "Admin seats: none without role admin, a target with 0330: the roll goes ahead" \
  sh -c "test '$rc' = 0 && grep -q 'admin seats without role admin: 0' '$RS/out' && test -e '$RS/request.seen'"

roll_box seatbefore
FAKE_SEAT=2 ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.300.137
check "Admin seats: a release older than any with 0330 is not checked" \
  sh -c "test '$rc' = 0 && grep -q 'v0.300.137 is older than any release with 0330' '$RS/out'"

roll_box seatgarbage
FAKE_SEAT="oops" ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.300.140
check "Admin seats: an answer that is not a number stops the roll" \
  sh -c "test '$rc' = 1 && grep -q 'unexpected Admin seat count' '$RS/out' && test ! -e '$RS/request.seen'"

# Step 2f: v0.400.20 has no parser service, v0.400.21 ships it (its
# docker-compose.yml defines container_name: mantle_parser).
printf 'services: {web: {image: x}}\n' > "$RG/docker-compose.yml"
git -C "$RG" add -A
git -C "$RG" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -qm d
git -C "$RG" tag v0.400.20
printf 'services:\n  parser:\n    container_name: mantle_parser\n' > "$RG/docker-compose.yml"
git -C "$RG" add -A
git -C "$RG" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -qm e
git -C "$RG" tag v0.400.21
check "parser: step 2f looks for the name the release compose gives the parser" \
  grep -q '^    container_name: mantle_parser$' "$ROOT/docker-compose.yml"

roll_box pcompose-modified
printf '# a local edit\n' >> "$RS/stack/docker-compose.yml"
ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.400.21
check "parser compose, local edits, a target that ships the parser: refused before anything" \
  sh -c "test '$rc' = 1 && grep -q 'has local edits, so the roll will not refresh it, and it does not define the parser service; v0.400.21 ships the parser service' '$RS/out' && ! grep -q '^db-dump' '$RS/calls' && test ! -e '$RS/request.seen'"
check "parser compose: the repair is named" grep -q 'compose-adopt.sh --apply' "$RS/out"

roll_box pcompose-nobaseline
rm -f "$RS/stack/docker-compose.yml.release"
ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.400.21
check "parser compose, no baseline: refused before anything" \
  sh -c "test '$rc' = 1 && grep -q 'has no baseline' '$RS/out' && test ! -e '$RS/request.seen'"

roll_box pcompose-unknown
printf '# a local edit\n' >> "$RS/stack/docker-compose.yml"
ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.400.99
check "parser compose, a target this checkout has no tag for: counts as shipping it (refused)" \
  sh -c "test '$rc' = 1 && grep -q 'cannot tell whether v0.400.99 ships the parser' '$RS/out' && test ! -e '$RS/request.seen'"

roll_box pcompose-has
printf 'services:\n  parser:\n    container_name: mantle_parser\n' > "$RS/stack/docker-compose.yml"
ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.400.21
check "parser compose, local edits that define the parser: the roll goes ahead" \
  sh -c "test '$rc' = 0 && grep -q 'docker-compose.yml defines the parser service' '$RS/out' && test -e '$RS/request.seen' && grep -q 'mantle_parser: healthy' '$RS/out'"

roll_box pcompose-pristine
ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.400.21
check "parser compose, pristine: the roll goes ahead, and says the roll refreshes it" \
  sh -c "test '$rc' = 0 && grep -q 'is the release.s (pristine)' '$RS/out'"

roll_box pcompose-noparser-release
printf '# a local edit\n' >> "$RS/stack/docker-compose.yml"
FAKE_NO_PARSER=1 ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.400.20
check "parser compose, local edits, a target without the parser: not refused, and none is waited for" \
  sh -c "test '$rc' = 0 && grep -q 'v0.400.20 does not ship the parser service' '$RS/out' && grep -q 'mantle_parser: none' '$RS/out'"

roll_box pcompose-before
printf '# a local edit\n' >> "$RS/stack/docker-compose.yml"
ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.400.13
check "parser compose: a release older than any with the parser is not checked" \
  sh -c "test '$rc' = 0 && grep -q 'v0.400.13 is older than any release with the parser' '$RS/out'"

roll_box pcompose-missing-after
FAKE_NO_PARSER=1 ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.400.21
check "parser compose, pristine, but no mantle_parser after the roll (the old updater did not refresh it): exit 1" \
  sh -c "test '$rc' = 1 && grep -q 'PARSER MISSING' '$RS/out' && test -e '$RS/request.seen'"

roll_box pcompose-commented
printf 'services:\n  parser:\n    # container_name: mantle_parser\n' > "$RS/stack/docker-compose.yml"
ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.400.21
check "parser compose: a commented-out container_name is not the parser (local edits: refused)" \
  sh -c "test '$rc' = 1 && grep -q 'has local edits' '$RS/out' && test ! -e '$RS/request.seen'"

# A release compose past a pipe buffer (64 KB), its parser line near the top:
# grep -q stops at the line, and the reader of the release's file must not die
# of it (SIGPIPE under pipefail read as "no parser"). Its own tree, so no
# later case sees the tag. 20 runs of 20 say it ships the parser.
RG2="$WORK/release-git-big"; mkdir -p "$RG2"
git -C "$RG2" init -q
{
  printf 'services:\n  parser:\n    container_name: mantle_parser\n'
  i=0
  while [ "$i" -lt 4000 ]; do
    printf '  # filler line %s of a long compose file, past any pipe buffer\n' "$i"
    i=$((i + 1))
  done
} > "$RG2/docker-compose.yml"
git -C "$RG2" add -A
git -C "$RG2" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -qm big
git -C "$RG2" tag v0.400.30
check "parser compose: the long release compose is past 64 KB" \
  test "$(wc -c < "$RG2/docker-compose.yml")" -gt 65536
big_yes=0
n=0
while [ "$n" -lt 20 ]; do
  roll_box "pcompose-big-$n"
  printf '# a local edit\n' >> "$RS/stack/docker-compose.yml"
  ROLL_RELEASE_GIT="$RG2" roll_sh --ssh fakebox v0.400.30
  if test "$rc" = 1 && grep -q 'v0.400.30 ships the parser service' "$RS/out"; then
    big_yes=$((big_yes + 1))
  fi
  n=$((n + 1))
done
check "parser compose, a release compose past 64 KB with the parser near the top: ships it, 20 of 20 ($big_yes)" \
  test "$big_yes" = 20

roll_box pdisk-low
FAKE_FREE_KB=4194304 ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.400.21
check "disk: 4 GB free on the Docker filesystem, a target that ships the parser: refused before anything" \
  sh -c "test '$rc' = 1 && grep -q 'Docker filesystem has 4 GB free, under the 8 GB a roll to v0.400.21 needs' '$RS/out' && grep -q '^df -Pk /var/lib/docker' '$RS/calls' && ! grep -q '^db-dump' '$RS/calls' && test ! -e '$RS/request.seen'"
roll_box pdisk-override
FAKE_FREE_KB=4194304 ROLL_MIN_FREE_GB=2 ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.400.21
check "disk: ROLL_MIN_FREE_GB sets another threshold" \
  sh -c "test '$rc' = 0 && grep -q 'disk: 4 GB free on the Docker filesystem (a roll to v0.400.21 needs 2)' '$RS/out'"
roll_box pdisk-before
FAKE_FREE_KB=4194304 FAKE_NO_PARSER=1 ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.400.20
check "disk: a target without the parser is not held to it" sh -c "test '$rc' = 0 && ! grep -q '^disk:' '$RS/out'"

roll_box poverride-tika
printf 'services:\n  tika:\n    mem_limit: 1g\n' > "$RS/stack/docker-compose.override.yml"
ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.400.21
check "compose check: an override naming tika is refused before anything, compose's error printed" \
  sh -c "test '$rc' = 1 && grep -q 'service \"tika\" has neither an image' '$RS/out' && grep -q 'does not load with this box' '$RS/out' && ! grep -q '^db-dump' '$RS/calls' && test ! -e '$RS/request.seen'"
check "compose check: the release's compose, the box's override and .env, from the stack dir" \
  sh -c "grep -q \"^docker compose --project-directory $RS/stack --env-file .env -f $RS/tmp/mantle-roll-compose\\.[A-Za-z0-9]*/docker-compose.yml -f docker-compose.override.yml config -q\" '$RS/calls'"
check "compose check: the temp dir on the box is removed" sh -c "test -z \"\$(ls -A '$RS/tmp')\""

roll_box poverride-ok
printf 'services:\n  parser:\n    mem_limit: 3g\n' > "$RS/stack/docker-compose.override.yml"
ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.400.21
check "compose check: an override the release's compose takes rolls" \
  sh -c "test '$rc' = 0 && grep -q 'compose: the release.s compose (from v0.400.21) loads with this box' '$RS/out' && test -z \"\$(ls -A '$RS/tmp')\""

check "postgres check: a pinned image rolls, and says so" \
  grep -q 'postgres: pinned image (pgvector/pgvector:pg18, by digest)' "$RS/out"

roll_box ppg-float
FAKE_PG_IMAGE=pgvector/pgvector:pg18 ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.400.21
check "postgres check: a floating tag (override or .env) is refused before anything" \
  sh -c "test '$rc' = 1 && grep -q 'this box would run pgvector/pgvector:pg18, a tag with no digest' '$RS/out' && ! grep -q '^db-dump' '$RS/calls' && test ! -e '$RS/request.seen' && test -z \"\$(ls -A '$RS/tmp')\""
check "postgres check: read with the same files as the compose check" \
  sh -c "grep -q \"^docker compose --project-directory $RS/stack --env-file .env -f $RS/tmp/mantle-roll-compose\\.[A-Za-z0-9]*/docker-compose.yml config --images postgres\" '$RS/calls'"

printf 'services:\n  worker_email: {profiles: [full]}\n' > "$RG/docker-compose.core.yml"
git -C "$RG" add -A
git -C "$RG" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -qm f
git -C "$RG" tag v0.400.22
roll_box pcore
printf 'COMPOSE_FILE=%s/docker-compose.yml:%s/docker-compose.core.yml\n' "$RS/stack" "$RS/stack" > "$RS/stack/.env"
printf 'services:\n  worker_email: {profiles: [old]}\n' > "$RS/stack/docker-compose.core.yml"
cp "$RS/stack/docker-compose.core.yml" "$RS/stack/docker-compose.core.yml.release"
ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.400.22
check "compose check: a core box with a pristine core file loads the release's core file too" \
  sh -c "test '$rc' = 0 && grep -q 'mantle-roll-compose\\.[A-Za-z0-9]*/docker-compose.core.yml config -q' '$RS/calls' && test -z \"\$(ls -A '$RS/tmp')\""

roll_box pcore-modified
printf 'COMPOSE_FILE=%s/docker-compose.yml:%s/docker-compose.core.yml\n' "$RS/stack" "$RS/stack" > "$RS/stack/.env"
printf 'services:\n  worker_email: {profiles: [old]}\n' > "$RS/stack/docker-compose.core.yml.release"
printf 'services:\n  tika:\n    mem_limit: 1g\n' > "$RS/stack/docker-compose.core.yml"
ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.400.22
check "compose check: a core box whose core file has local edits naming tika: its own core file is loaded, refused before anything" \
  sh -c "test '$rc' = 1 && grep -qF -- \"-f $RS/stack/docker-compose.core.yml config -q\" '$RS/calls' && grep -q 'service \"tika\" has neither an image' '$RS/out' && ! grep -q '^db-dump' '$RS/calls' && test ! -e '$RS/request.seen'"

roll_box poverride-composefile
printf 'COMPOSE_FILE=docker-compose.yml\n' > "$RS/stack/.env"
printf 'services:\n  tika:\n    mem_limit: 1g\n' > "$RS/stack/docker-compose.override.yml"
ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.400.21
check "compose check: .env sets COMPOSE_FILE, so compose ignores the override and the check leaves it out (rolls)" \
  sh -c "test '$rc' = 0 && grep -q '^docker compose .* config -q\$' '$RS/calls' && ! grep -q '^docker compose .*docker-compose.override.yml' '$RS/calls'"

roll_box pmanifest
FAKE_NO_MANIFEST=mantle-parser ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.400.21
check "images: no parser image for the tag in the registry: refused before anything" \
  sh -c "test '$rc' = 1 && grep -q 'IMAGE MISSING: titanwest/mantle-parser:v0.400.21' '$RS/out' && grep -q 'image: titanwest/mantle-server:v0.400.21' '$RS/out' && ! grep -q '^db-dump' '$RS/calls' && test ! -e '$RS/request.seen'"
roll_box pmanifest-ns
printf 'MANTLE_IMAGE_NAMESPACE="acme"\n' > "$RS/stack/.env"
FAKE_NO_MANIFEST=mantle-server ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.400.21
check "images: the namespace comes from the box's .env; no server image is refused too" \
  sh -c "test '$rc' = 1 && grep -q 'IMAGE MISSING: acme/mantle-server:v0.400.21' '$RS/out' && test ! -e '$RS/request.seen'"
roll_box pmanifest-noparser
FAKE_NO_MANIFEST=mantle-parser FAKE_NO_PARSER=1 ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.400.20
check "images: a target without the parser is not asked for a parser image" \
  sh -c "test '$rc' = 0 && ! grep -q 'mantle-parser:v0.400.20' '$RS/calls'"

roll_box punreachable
FAKE_PARSER_UNREACHABLE=1 ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.400.21
check "after the roll: a parser mantle_web cannot reach is PARSER UNREACHABLE, exit 1" \
  sh -c "test '$rc' = 1 && grep -q 'mantle_parser: healthy' '$RS/out' && grep -q 'PARSER UNREACHABLE on fakebox' '$RS/out' && ! grep -q 'after:  apps=' '$RS/out'"
roll_box preachable
ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.400.21
check "after the roll: the parser's /healthz is fetched from inside mantle_web" \
  sh -c "test '$rc' = 0 && grep -q 'mantle_parser: reachable from mantle_web' '$RS/out' && grep -q 'exec mantle_web bun --no-env-file -e .*PARSER_URL.*healthz' '$RS/calls'"

# Step 2i: v0.804.25 hands MANTLE_IS_CONTROL_CENTER to the containers (its
# docker-compose.yml has the line), v0.804.26 does not (the Control Center's
# own half left base). No release number is written in roll.sh.
printf 'services:\n  parser:\n    container_name: mantle_parser\n    environment:\n      MANTLE_IS_CONTROL_CENTER: ${MANTLE_IS_CONTROL_CENTER:-}\n' > "$RG/docker-compose.yml"
git -C "$RG" add -A
git -C "$RG" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -qm f
git -C "$RG" tag v0.804.25
printf 'services:\n  parser:\n    container_name: mantle_parser\n    # MANTLE_IS_CONTROL_CENTER: gone\n' > "$RG/docker-compose.yml"
git -C "$RG" add -A
git -C "$RG" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -qm g
git -C "$RG" tag v0.804.26
check "control center: base's compose no longer hands the old key to the containers (what step 2i reads)" \
  sh -c "! grep -qE '^[[:space:]]*MANTLE_IS_CONTROL_CENTER:' '$ROOT/docker-compose.yml'"

roll_box cc-refused
printf 'MANTLE_IS_CONTROL_CENTER=on\n' >> "$RS/stack/.env"
ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.804.26
check "control center, the old key on, a target that no longer reads it: refused before anything" \
  sh -c "test '$rc' = 1 && grep -q 'CONTROL CENTER: this box is one (MANTLE_IS_CONTROL_CENTER=on in .*), and v0.804.26 no longer reads that key' '$RS/out' && ! grep -q '^db-dump' '$RS/calls' && test ! -e '$RS/request.seen'"
check "control center: the way on is named" \
  sh -c "grep -q 'MANTLE_EDITION_FEATURES=control-center=on' '$RS/out' && grep -q 'registers control-center' '$RS/out'"

roll_box cc-refused-dry
printf 'MANTLE_IS_CONTROL_CENTER=on\n' >> "$RS/stack/.env"
ROLL_RELEASE_GIT="$RG" roll_sh --dry-run --ssh fakebox v0.804.26
check "control center: a dry run refuses it too" \
  sh -c "test '$rc' = 1 && grep -q 'v0.804.26 no longer reads that key' '$RS/out' && ! grep -q 'dry run: stopping' '$RS/out'"

roll_box cc-reads
printf 'MANTLE_IS_CONTROL_CENTER="On"\n' >> "$RS/stack/.env"
ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.804.25
check "control center, the old key on, a target that reads it: the roll goes ahead, and says so" \
  sh -c "test '$rc' = 0 && grep -q 'control center: this box is one (MANTLE_IS_CONTROL_CENTER=on in its .env), and v0.804.25 reads that key' '$RS/out' && test -e '$RS/request.seen'"

roll_box cc-unknown
printf 'MANTLE_IS_CONTROL_CENTER=1\n' >> "$RS/stack/.env"
ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.804.99
check "control center, the old key on, a target this checkout has no tag for: counts as not reading it (refused)" \
  sh -c "test '$rc' = 1 && grep -q 'cannot tell whether v0.804.99 still reads that key' '$RS/out' && ! grep -q '^db-dump' '$RS/calls' && test ! -e '$RS/request.seen'"

roll_box cc-not
ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.804.26
check "control center: a box with no such line is not asked, whatever the target" \
  sh -c "test '$rc' = 0 && grep -q 'control center: not this box' '$RS/out' && test -e '$RS/request.seen'"

roll_box cc-off
printf 'MANTLE_IS_CONTROL_CENTER=off\n' >> "$RS/stack/.env"
ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.804.26
check "control center: an off word is not a Control Center" \
  sh -c "test '$rc' = 0 && grep -q 'control center: not this box' '$RS/out' && test -e '$RS/request.seen'"

# Step 2j: v0.805.0's packages/config/src/edition.ts registers the switch
# cad (the drawing readers became Enterprise Edition code); the older tags
# here have no such file. No release number is written in roll.sh.
mkdir -p "$RG/packages/config/src"
printf 'export const EDITION_SWITCHES = {\n  cad: {\n    default: false,\n  },\n};\n' > "$RG/packages/config/src/edition.ts"
git -C "$RG" add -A
git -C "$RG" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -qm h
git -C "$RG" tag v0.805.0
check "drawings: base's edition.ts registers cad (what step 2j reads)" \
  sh -c "grep -qE '^[[:space:]]+cad: \\{' '$ROOT/packages/config/src/edition.ts'"

roll_box cad-refused
FAKE_DRAWINGS=3 ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.805.0
check "drawings, no cad=on, a target that registers cad: refused before anything, the way on named" \
  sh -c "test '$rc' = 1 && grep -q 'DRAWINGS: this box holds 3 drawing files' '$RS/out' && grep -q 'Add cad=on to MANTLE_EDITION_FEATURES' '$RS/out' && ! grep -q '^db-dump' '$RS/calls' && test ! -e '$RS/request.seen'"

roll_box cad-refused-dry
FAKE_DRAWINGS=3 ROLL_RELEASE_GIT="$RG" roll_sh --dry-run --ssh fakebox v0.805.0
check "drawings: a dry run refuses it too" \
  sh -c "test '$rc' = 1 && grep -q 'DRAWINGS: this box holds 3' '$RS/out' && ! grep -q 'dry run: stopping' '$RS/out'"

roll_box cad-on
printf 'MANTLE_EDITION_FEATURES="control-center=on,CAD=On"\n' >> "$RS/stack/.env"
FAKE_DRAWINGS=3 ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.805.0
check "drawings, cad=on in the .env: the roll goes ahead, and says so" \
  sh -c "test '$rc' = 0 && grep -q 'drawings: cad=on in this box' '$RS/out' && test -e '$RS/request.seen'"

roll_box cad-none
ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.805.0
check "drawings: a box with none may roll with cad off" \
  sh -c "test '$rc' = 0 && grep -q 'drawings: none on this box' '$RS/out' && test -e '$RS/request.seen'"

roll_box cad-older
FAKE_DRAWINGS=3 ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.804.26
check "drawings: a target that does not register cad is not asked" \
  sh -c "test '$rc' = 0 && ! grep -q 'drawings:' '$RS/out' && test -e '$RS/request.seen'"

# Step 2k: v0.806.0's packages/config/src/edition.ts registers the switch
# atlas (the Bulletin's, before that `bulletin`); the older tags here do not.
printf 'export const EDITION_SWITCHES = {\n  atlas: {\n    default: false,\n  },\n};\n' > "$RG/packages/config/src/edition.ts"
git -C "$RG" add -A
git -C "$RG" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -qm i
git -C "$RG" tag v0.806.0
check "bulletin: base's edition.ts registers atlas (what step 2k reads)" \
  sh -c "grep -qE '^[[:space:]]+atlas: \\{' '$ROOT/packages/config/src/edition.ts'"

roll_box atlas-old-env
printf 'MANTLE_EDITION_FEATURES=cad=on,bulletin=On\n' >> "$RS/stack/.env"
ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.806.0
check "bulletin=on in the .env, a target that calls it atlas: refused before anything, the way on named" \
  sh -c "test '$rc' = 1 && grep -q 'BULLETIN: .*/.env has the switch bulletin on' '$RS/out' && grep -q 'Write atlas=on in MANTLE_EDITION_FEATURES' '$RS/out' && ! grep -q '^db-dump' '$RS/calls' && test ! -e '$RS/request.seen'"

roll_box atlas-new-env
printf 'MANTLE_EDITION_FEATURES=bulletin=on,atlas=on\n' >> "$RS/stack/.env"
ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.806.0
check "bulletin: atlas said in the .env, the roll goes ahead" \
  sh -c "test '$rc' = 0 && ! grep -q 'BULLETIN:' '$RS/out' && test -e '$RS/request.seen'"

roll_box atlas-older
printf 'MANTLE_EDITION_FEATURES=bulletin=on\n' >> "$RS/stack/.env"
ROLL_RELEASE_GIT="$RG" roll_sh --ssh fakebox v0.805.0
check "bulletin: a target that does not register atlas is not asked" \
  sh -c "test '$rc' = 0 && ! grep -q 'BULLETIN:' '$RS/out' && test -e '$RS/request.seen'"

mkdir -p "$WORK/packs/mantle-acme"
git -C "$WORK/packs/mantle-acme" init -q
for f in bulletin atlas; do
  printf '{"id":"acme","features":{"%s":true}}\n' "$f" > "$WORK/packs/mantle-acme/pack.json"
  git -C "$WORK/packs/mantle-acme" add -A
  git -C "$WORK/packs/mantle-acme" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -qm "$f"
  git -C "$WORK/packs/mantle-acme" tag "$f"
done
roll_box atlas-old-pack
printf 'MANTLE_EDITION_PACK=acme@bulletin\n' >> "$RS/stack/.env"
ROLL_PACKS_DIR="$WORK/packs" ROLL_RELEASE_GIT="$RG" roll_sh --dry-run --ssh fakebox v0.806.0
check "bulletin on in the settings pack, a target that calls it atlas: refused, a dry run too" \
  sh -c "test '$rc' = 1 && grep -q 'BULLETIN: the settings pack acme@bulletin has the switch bulletin on' '$RS/out' && ! grep -q 'dry run: stopping' '$RS/out'"

roll_box atlas-new-pack
printf 'MANTLE_EDITION_PACK=acme@atlas\n' >> "$RS/stack/.env"
ROLL_PACKS_DIR="$WORK/packs" ROLL_RELEASE_GIT="$RG" roll_sh --dry-run --ssh fakebox v0.806.0
check "bulletin: a settings pack that says atlas passes" \
  sh -c "test '$rc' = 0 && ! grep -q 'BULLETIN:' '$RS/out' && grep -q 'dry run: stopping' '$RS/out'"

# ═════════════════════════════════════════════════════════════════════════════
echo "box-maintain.sh: a sibling container, the env through a pipe, one run per box"
# A docker stub plays the box: `ps` lists $BM/running, `top` prints $BM/top,
# `inspect` answers for mantle_web (its env holds a secret and $BM/webowner),
# psql answers $BM/pgowner, and `run` records its argv and the env file it
# was handed (read through the path docker got, as the real CLI does).
BB="$WORK/bmbin"; mkdir -p "$BB"
cat > "$BB/docker" <<'STUB'
#!/bin/bash
echo "docker $*" >> "$BM/calls"
case "$1" in
  ps) cat "$BM/running" 2>/dev/null ;;
  top) cat "$BM/top" 2>/dev/null ;;
  inspect)
    [ "$2" = mantle_web ] || [ "$3" = mantle_web ] || [ "$4" = mantle_web ] || exit 1
    case "$*" in
      *'{{.Image}}'*) echo sha256:0123456789abcdef0123 ;;
      *WorkingDir*) echo /app ;;
      *Config.Env*) printf 'PATH=/usr/bin\nSECRET_KEY=topsecret\nALLOWED_USER_ID=%s\nMANTLE_FILES_ROOT=/data/files\n' "$(cat "$BM/webowner" 2>/dev/null)" ;;
      *.Mounts*) cat "$BM/filesmount" 2>/dev/null ;;
    esac ;;
  exec)
    case "$*" in
      *pgboss.job*) cat "$BM/waiting" 2>/dev/null ;;
      *) cat "$BM/pgowner" 2>/dev/null ;;
    esac ;;
  run)
    printf '%s\n' "$@" > "$BM/run-argv"
    while [ $# -gt 0 ]; do
      if [ "$1" = --env-file ]; then cat "$2" > "$BM/run-env"; fi
      shift
    done ;;
  logs) echo "maintain: chunk-windows (dry-run) started" ;;
esac
exit 0
STUB
printf '#!/bin/sh\nexit 0\n' > "$BB/sleep"
# The box's load and core count, as the script reads them: a calm 2-core box
# unless a case writes $BM/uptime.
cat > "$BB/uptime" <<'STUB'
#!/bin/sh
cat "$BM/uptime" 2>/dev/null || echo " 12:00:00 up 3 days,  2 users,  load average: 0.20, 0.30, 0.25"
STUB
printf '#!/bin/sh\necho 2\n' > "$BB/getconf"
chmod +x "$BB/docker" "$BB/sleep" "$BB/uptime" "$BB/getconf"
OWNER_ID=11111111-2222-3333-4444-555555555555
bm_box() { # <name>: a fresh fake box
  BM="$WORK/bm-$1"; mkdir -p "$BM/home"; : > "$BM/calls"
}
bm_sh() { # <args...>: run box-maintain.sh on the fake box; exit code in $rc, output in $BM/out
  rc=0
  PATH="$BB:$RB:$PATH" HOME="$BM/home" BM="$BM" RS="$BM" \
    "$BASH" "$ROOT/scripts/box-maintain.sh" "$@" > "$BM/out" 2>&1 || rc=$?
}

bm_box happy
echo "$OWNER_ID" > "$BM/webowner"
bm_sh --here chunk-windows --apply --yes --parallel=16
check "happy: exit 0" test "$rc" = 0
check "happy: a --rm container named maint-<task> with its own memory, no swap" sh -c "
  grep -qx -- --rm '$BM/run-argv' && grep -qx maint-chunk-windows '$BM/run-argv' &&
  grep -A1 -x -- --memory '$BM/run-argv' | grep -qx 2g && grep -A1 -x -- --memory-swap '$BM/run-argv' | grep -qx 2g"
check "happy: mantle_web's network, image and working dir" sh -c "
  grep -qx container:mantle_web '$BM/run-argv' && grep -qx sha256:0123456789abcdef0123 '$BM/run-argv' &&
  grep -A1 -x -- --workdir '$BM/run-argv' | grep -qx /app"
check "happy: the web env reached docker through a pipe, never in argv" sh -c "
  grep -qx SECRET_KEY=topsecret '$BM/run-env' && ! grep -q topsecret '$BM/run-argv' &&
  grep -A1 -x -- --env-file '$BM/run-argv' | tail -1 | grep -q '^/dev/fd/'"
check "happy: Bun's heap target is 75% of the memory, in bytes" grep -qx -- 'BUN_JSC_forceRAMSize=1610612736' "$BM/run-argv"
check "happy: the owner comes from the web env" grep -qx "ALLOWED_USER_ID=$OWNER_ID" "$BM/run-argv"
check "happy: the task and its flags pass through unchanged" sh -c "
  tail -4 '$BM/run-argv' | tr '\n' ' ' | grep -q '^chunk-windows --apply --yes --parallel=16 \$'"
check "happy: the log dir on the box is private" test "$(stat -c %a "$BM/home/maint-logs" 2>/dev/null || stat -f %Lp "$BM/home/maint-logs")" = 700
check "happy: a low CPU weight, and no CPU cap" sh -c "
  grep -A1 -x -- --cpu-shares '$BM/run-argv' | grep -qx 256 && ! grep -qx -- --cpus '$BM/run-argv'"
check "happy: the box's load and waiting extract jobs are printed (the count unknown here: no number from Postgres)" grep -q '^box: load 0.20 on 2 core(s), unknown extract job(s) waiting$' "$BM/out"

bm_box loaded
echo "$OWNER_ID" > "$BM/webowner"; echo 3 > "$BM/waiting"
echo ' 13:28:43 up 44 days,  1 user,  load average: 4.01, 3.00, 2.00' > "$BM/uptime"
bm_sh --here dwg-reindex --symbols --apply
check "a load above twice the cores: refused with the numbers, nothing started" sh -c "
  test '$rc' = 1 && grep -q 'box: load 4.01 on 2 core(s), 3 extract job(s) waiting' '$BM/out' &&
  grep -q 'the box is busy (load 4.01 on 2 core(s))' '$BM/out' && grep -q -- '--force' '$BM/out' && test ! -e '$BM/run-argv'"
bm_sh --here --force dwg-reindex --symbols --apply
check "--force starts it anyway, and says so; the task's flags pass through unchanged" sh -c "
  test '$rc' = 0 && grep -q 'started anyway (--force)' '$BM/out' &&
  tail -3 '$BM/run-argv' | tr '\n' ' ' | grep -q '^dwg-reindex --symbols --apply \$'"

bm_box atlimit
echo "$OWNER_ID" > "$BM/webowner"; echo 50 > "$BM/waiting"
echo ' 13:00:00 up 44 days,  1 user,  load average: 4.00, 3.00, 2.00' > "$BM/uptime"
bm_sh --here chunk-windows
check "a load of exactly twice the cores and 50 waiting jobs: not busy, started" sh -c "
  test '$rc' = 0 && test -e '$BM/run-argv' && ! grep -q 'the box is busy' '$BM/out'"

bm_box queued
echo "$OWNER_ID" > "$BM/webowner"; echo 51 > "$BM/waiting"
bm_sh --here chunk-windows
check "more than 50 extract jobs waiting: refused, nothing started" sh -c "
  test '$rc' = 1 && grep -q 'the box is busy (51 extract jobs waiting)' '$BM/out' && test ! -e '$BM/run-argv'"

bm_box macload
echo "$OWNER_ID" > "$BM/webowner"
echo '19:43  up 44 days,  9:34, 6 users, load averages: 9.57 1.11 0.77' > "$BM/uptime"
bm_sh --here chunk-windows
check "the BSD form of uptime is read too" sh -c "test '$rc' = 1 && grep -q 'load 9.57 on 2 core(s)' '$BM/out'"

bm_box noload
echo "$OWNER_ID" > "$BM/webowner"; echo 'uptime: not here' > "$BM/uptime"; echo 'psql: error' > "$BM/waiting"
bm_sh --here chunk-windows
check "numbers that cannot be read decide nothing: started, and said unknown" sh -c "
  test '$rc' = 0 && grep -q 'box: load unknown on 2 core(s), unknown extract job(s) waiting' '$BM/out' && test -e '$BM/run-argv'"

bm_box busy
echo maint-re-embed > "$BM/running"; echo "$OWNER_ID" > "$BM/webowner"
bm_sh --here chunk-windows --apply --yes
check "a maint container already runs: refused, nothing started" sh -c "
  test '$rc' = 1 && grep -q 'already going: maint-re-embed' '$BM/out' && test ! -e '$BM/run-argv'"

bm_box inweb
printf 'PID ARGS\n42 bun scripts/maintain.ts chunk-windows --apply\n' > "$BM/top"; echo "$OWNER_ID" > "$BM/webowner"
bm_sh --here chunk-windows
check "a pnpm maintain inside mantle_web: refused" sh -c "
  test '$rc' = 1 && grep -q 'running inside mantle_web' '$BM/out' && test ! -e '$BM/run-argv'"

bm_box pgowner
echo "$OWNER_ID" > "$BM/pgowner"
bm_sh --here --memory=3g chunk-windows
check "no owner in the web env: read from Postgres; --memory sets the heap" sh -c "
  test '$rc' = 0 && grep -qx 'ALLOWED_USER_ID=$OWNER_ID' '$BM/run-argv' &&
  grep -qx -- 'BUN_JSC_forceRAMSize=2415919104' '$BM/run-argv'"

bm_box noowner
bm_sh --here chunk-windows
check "no owner anywhere: refused, asks for --owner" sh -c "test '$rc' = 1 && grep -q 'pass --owner' '$BM/out'"

bm_box badslug
bm_sh --here 'chunk-windows;rm'
check "a task slug outside [a-z0-9-]: refused" test "$rc" = 1

bm_box overssh
echo "$OWNER_ID" > "$BM/webowner"
bm_sh --ssh fakebox re-embed --model='a b' --yes
check "over ssh: an argument with a space arrives as one argument" sh -c "
  test '$rc' = 0 && grep -qx -- '--model=a b' '$BM/run-argv'"

bm_box rofiles
echo "$OWNER_ID" > "$BM/webowner"
bm_sh --here dwg-reindex --apply
check "by default the files folder stays read-only: no second mount" sh -c "
  test '$rc' = 0 && grep -qx -- 'mantle_web:ro' '$BM/run-argv' && ! grep -q ':/data/files:rw' '$BM/run-argv'"

bm_box rwfiles
echo "$OWNER_ID" > "$BM/webowner"; echo /srv/data/files > "$BM/filesmount"
bm_sh --here --files-writable dwg-reindex --apply --limit=5
check "--files-writable mounts that one folder, after the read-only volumes" sh -c "
  test '$rc' = 0 && grep -A99 -x -- 'mantle_web:ro' '$BM/run-argv' | grep -qx -- '/srv/data/files:/data/files:rw'"
check "--files-writable names no other writable folder but the logs" sh -c "
  test \"\$(grep -c ':rw\$' '$BM/run-argv')\" = 1"
check "--files-writable: the task's flags pass through unchanged" sh -c "
  tail -3 '$BM/run-argv' | tr '\n' ' ' | grep -q '^dwg-reindex --apply --limit=5 \$'"

bm_box rwnomount
echo "$OWNER_ID" > "$BM/webowner"
bm_sh --here --files-writable dwg-reindex --apply
check "--files-writable with no such mount: refused, nothing started" sh -c "
  test '$rc' = 1 && grep -q 'no mount at /data/files' '$BM/out' && test ! -e '$BM/run-argv'"

bm_box status
echo maint-chunk-windows > "$BM/running"
bm_sh --here --status
check "--status names the running container" sh -c "test '$rc' = 0 && grep -q 'maint-chunk-windows' '$BM/out'"

# ═════════════════════════════════════════════════════════════════════════════
echo "updater.sh: services.json, the live optional-service state"
# The brain reads it as the truth for "is sandboxes on" (@mantle/config
# services). It must be valid JSON, carry the profile (not the token) as the
# switch, the container state from docker, and never a secret value.
SV="$WORK/services"; fake_stack "$SV"
printf 'COMPOSE_PROFILES= local-embedder, sandboxes ,\nCOMPOSE_FILE=docker-compose.yml:docker-compose.core.yml\nSANDBOXD_TOKEN=sekrit-sandbox\n' >> "$SV/stack/.env"
INSPECT_STUB='docker() {
  case "$1 $4" in
    "inspect mantle_sandboxd") echo "running healthy" ;;
    "inspect mantle_browser") echo "Error: No such object: mantle_browser" >&2; return 1 ;;
    *) return 0 ;;
  esac
}'
updater_run "$SV/stack" "$SV/sig" "$SV/img" "$INSPECT_STUB
write_services_info"
SJ="$SV/sig/services.json"
check "services.json written (temp file renamed away)" sh -c "test -f '$SJ' && test ! -e '$SJ.tmp'"
check "services.json is valid JSON" node -e "JSON.parse(require('fs').readFileSync('$SJ','utf8'))"
svc_field() { node -e "const j=JSON.parse(require('fs').readFileSync('$SJ','utf8'));process.stdout.write(String($1))"; }
check "profiles: trimmed, empty items dropped" test "$(svc_field 'j.profiles')" = "local-embedder,sandboxes"
check "sandboxes: profile on, token present, running + healthy" \
  test "$(svc_field 'JSON.stringify(j.services.sandboxes)')" = '{"profile":true,"token":true,"container":"running","health":"healthy"}'
check "the removed media sidecar is not reported" test "$(svc_field 'String(j.services.media)')" = undefined
check "helpers: the PDF browser's container, absent here" \
  test "$(svc_field 'JSON.stringify(j.services.helpers)')" = '{"profile":false,"token":false,"container":"absent","health":"none"}'
check "local embedder: profile on, no token key at all, no container" \
  test "$(svc_field 'JSON.stringify(j.services["local-embedder"])')" = '{"profile":true,"token":false,"container":"absent","health":"none"}'
check "helpers: reported (profile off on this core box)" \
  test "$(svc_field 'j.services.helpers.profile')" = false
check "documents: the engine's container, absent here, no password yet" \
  test "$(svc_field 'JSON.stringify(j.services.documents)')" = '{"profile":false,"token":false,"container":"absent","health":"none"}'
check "core shape read from COMPOSE_FILE" test "$(svc_field 'j.core')" = true
check "verbs advertise the roll and the service switch" test "$(svc_field 'j.verbs.join()')" = roll,service
check "no token VALUE in the file" sh -c "! grep -q sekrit '$SJ'"
check "containers: docker gave no row (the stub has none): null, not every one absent" \
  test "$(svc_field 'JSON.stringify(j.containers)')" = null

echo "updater.sh: services.json containers, every long-running one from one docker inspect"
# The Status screen's processes and sidecars (@mantle/config BOX_CONTAINERS).
# Real rows, and hostile ones: a status outside docker's words, a restart
# count that is not a number, a health with a quote, the zero start time, a
# start time that is not one, and a container not on the list. Only the
# listed names, docker's own words (else `unknown`), a count and a held
# timestamp come out.
CS="$WORK/containers"; fake_stack "$CS"
CONTAINERS_STUB='docker() {
  case "$1 $2 $3" in
    "inspect --type container")
      printf "%s\n" \
        "/mantle_pg running healthy 0 2026-11-04T05:01:02.123456789Z" \
        "/mantle_web Running<x> healthy 2abc 2026-11-04T05:01:02.123Z" \
        "/mantle_worker_telegram running unhealthy 3 2026-11-04T06:00:00.5Z" \
        "/mantle_api running he\"al 1 2026-11-04T06:00:00Z" \
        "/mantle_updater running none 0 0001-01-01T00:00:00Z" \
        "/mantle_caddy exited none 1 yesterday" \
        "/evil running healthy 9 2026-11-04T05:01:02Z"
      return 1 ;;
  esac
  return 0
}'
updater_run "$CS/stack" "$CS/sig" "$CS/img" "$CONTAINERS_STUB
write_services_info"
SJ="$CS/sig/services.json"
check "containers: services.json is still valid JSON" node -e "JSON.parse(require('fs').readFileSync('$SJ','utf8'))"
CS_WANT=$(node -e '
const names = "postgres objectstore parser browser gotenberg ollama tailscale web caddy updater livekit sandboxd autoheal api gateway sync worker_telegram worker_files worker_docs worker_events worker_maintenance worker_runs worker_push client_web client_caddy".split(" ");
const out = {};
for (const n of names) out[n] = { container: "absent", health: "none", restarts: 0, started_at: "" };
out.postgres = { container: "running", health: "healthy", restarts: 0, started_at: "2026-11-04T05:01:02Z" };
out.web = { container: "unknown", health: "healthy", restarts: 0, started_at: "2026-11-04T05:01:02Z" };
out.worker_telegram = { container: "running", health: "unhealthy", restarts: 3, started_at: "2026-11-04T06:00:00Z" };
out.api = { container: "running", health: "unknown", restarts: 1, started_at: "2026-11-04T06:00:00Z" };
out.updater = { container: "running", health: "none", restarts: 0, started_at: "" };
out.caddy = { container: "exited", health: "none", restarts: 1, started_at: "" };
process.stdout.write(JSON.stringify(out));')
check "containers: exactly the listed names, docker words, counts and held start times" \
  test "$(svc_field 'JSON.stringify(j.containers)')" = "$CS_WANT"
check "containers: the unlisted container is not reported" sh -c "! grep -q evil '$SJ'"

echo "updater.sh: the documents engine is on by default at a roll"
# ensure_documents_default: the profile joins COMPOSE_PROFILES unless it is
# switched off on purpose (MANTLE_DOCUMENTS_OFF=1, or the newest accepted
# Settings > Services switch in the audit log was an off), with the disk and
# memory it adds in the log. Never fails.
DD_STUB='docker() {
  case "$*" in
    *service.toggle*) [ "${FAKE_DOCS_AUDIT:-none}" != fail ] || return 1; echo "${FAKE_DOCS_AUDIT:-none}" ;;
    *"--profile documents pull gotenberg"*)
      echo "pulled" >> "${DD_CALLS:-/dev/null}"
      [ -z "${FAKE_DOCS_PULL_FAIL:-}" ] || { echo "toomanyrequests: rate limit" >&2; return 1; } ;;
  esac
  return 0
}'
dd_case() { # <name> <.env lines>: a stack, then the function under the stub
  DD="$WORK/docs-default-$1"; fake_stack "$DD"
  printf '%b' "$2" >> "$DD/stack/.env"
  cp "$DD/stack/.env" "$DD/env.before"
  updater_run "$DD/stack" "$DD/sig" "$DD/img" "$DD_STUB
${DD_PRE:-}
ensure_documents_default; echo rc=\$?" > "$DD/out" 2>&1
}
DD_CALLS="$WORK/docs-default-calls"; : > "$DD_CALLS"; export DD_CALLS
dd_case none 'COMPOSE_PROFILES=sandboxes\nGOTENBERG_PASSWORD=keep\n'
check "documents default: on, appended to the profiles" grep -qx 'COMPOSE_PROFILES=sandboxes,documents' "$DD/stack/.env"
check "documents default: its image fetched alone, before the roll's own pull" grep -qx pulled "$DD_CALLS"
check "documents default: the password kept" grep -qx 'GOTENBERG_PASSWORD=keep' "$DD/stack/.env"
check "documents default: the log names the disk and memory it adds" sh -c "
  grep -q 'documents engine ON by default' '$DD/out' && grep -q '2.4 GB on disk and up to 2 GB memory' '$DD/out' && grep -q 'MB disk free' '$DD/out'"
check "documents default: returns 0" grep -qx 'rc=0' "$DD/out"
check ".env keeps mode 600" test "$(mode_of "$DD/stack/.env")" = 600
dd_case noprofiles ''
check "documents default: no profiles before, documents alone, password provisioned" sh -c "
  grep -qx 'COMPOSE_PROFILES=documents' '$DD/stack/.env' && grep -qE '^GOTENBERG_PASSWORD=[0-9a-f]{64}$' '$DD/stack/.env'"
dd_case already 'COMPOSE_PROFILES=documents,sandboxes\n'
check "documents default: already on, .env untouched, nothing said" sh -c "
  cmp -s '$DD/stack/.env' '$DD/env.before' && test \"\$(cat '$DD/out')\" = rc=0"
dd_case marker 'COMPOSE_PROFILES=sandboxes\nMANTLE_DOCUMENTS_OFF=1\n'
check "documents default: MANTLE_DOCUMENTS_OFF=1 keeps it off" sh -c "
  cmp -s '$DD/stack/.env' '$DD/env.before' && grep -q 'stays off: MANTLE_DOCUMENTS_OFF=1' '$DD/out'"
FAKE_DOCS_AUDIT=false dd_case audited 'COMPOSE_PROFILES=sandboxes\n'
check "documents default: an earlier Settings off keeps it off and writes the line" sh -c "
  grep -qx 'COMPOSE_PROFILES=sandboxes' '$DD/stack/.env' && grep -qx 'MANTLE_DOCUMENTS_OFF=1' '$DD/stack/.env' && grep -q 'switched it off in Settings' '$DD/out'"
FAKE_DOCS_AUDIT=true dd_case auditon 'COMPOSE_PROFILES=sandboxes\n'
check "documents default: an earlier Settings on (later removed by hand) turns it on" grep -qx 'COMPOSE_PROFILES=sandboxes,documents' "$DD/stack/.env"
FAKE_DOCS_AUDIT=fail dd_case auditfail 'COMPOSE_PROFILES=sandboxes\n'
check "documents default: an unreadable audit log switches nothing on, says so" sh -c "
  cmp -s '$DD/stack/.env' '$DD/env.before' && grep -q 'audit log could not be read' '$DD/out' && grep -qx 'rc=0' '$DD/out'"
FAKE_DOCS_PULL_FAIL=1 dd_case pullfail 'COMPOSE_PROFILES=sandboxes\nGOTENBERG_PASSWORD=keep\n'
check "documents default: a failed download takes the profile back out, writes no off line, says why" sh -c "
  grep -qx 'COMPOSE_PROFILES=sandboxes' '$DD/stack/.env' && ! grep -q '^MANTLE_DOCUMENTS_OFF=' '$DD/stack/.env' && grep -q 'image did not download (toomanyrequests' '$DD/out' && grep -qx 'rc=0' '$DD/out'"
FAKE_DOCS_PULL_FAIL=1 dd_case pullfailnone 'GOTENBERG_PASSWORD=keep\n'
check "documents default: a failed download with no profiles before leaves none" grep -qx 'COMPOSE_PROFILES=' "$DD/stack/.env"
dd_case disk 'COMPOSE_PROFILES=sandboxes\nMANTLE_SERVICE_MIN_FREE_MB=999999999\n'
check "documents default: too little disk switches nothing on, says so" sh -c "
  cmp -s '$DD/stack/.env' '$DD/env.before' && grep -q 'not switched on: .* MB free' '$DD/out'"
if [ -r /proc/meminfo ]; then
  DD_PRE='DOCUMENTS_MIN_MEM_MB=999999999' dd_case smallmem 'COMPOSE_PROFILES=sandboxes\nGOTENBERG_PASSWORD=keep\n'
  check "documents default: a small box (memory under the floor) switches nothing on, says so" sh -c "
    cmp -s '$DD/stack/.env' '$DD/env.before' && grep -q 'MB of memory and the engine may use up to 2 GB' '$DD/out'"
fi
check "documents default: roll.sh sends the same functions" sh -c "
  grep -q 'ensure_documents_default' '$ROOT/scripts/roll.sh' && grep -q \"/^documents_switched_off() {/,/^}/p\" '$ROOT/scripts/roll.sh'"

echo "updater.sh: optional-service and parser tokens provisioned on a roll"
TK="$WORK/tokens"; fake_stack "$TK"
printf 'SANDBOXD_TOKEN=\nPARSER_TOKEN=keepme\n' >> "$TK/stack/.env"
# A compose WITHOUT the read-only signal mount or the parser: its brain reads
# "token set" as "on", and it runs no parser, so nothing may be provisioned.
updater_run "$TK/stack" "$TK/sig" "$TK/img" 'ensure_service_tokens' > /dev/null
check "old compose: no token written" grep -qx 'SANDBOXD_TOKEN=' "$TK/stack/.env"
check "old compose: the reason is logged" grep -q 'predates the live service state' "$TK/sig/update.log"
printf 'services:\n  api:\n    volumes:\n      - ./data/update-signal:/signal:ro\n  parser:\n    container_name: mantle_parser\n' > "$TK/stack/docker-compose.yml"
updater_run "$TK/stack" "$TK/sig" "$TK/img" 'ensure_service_tokens' > /dev/null
check "an existing token is never rotated" grep -qx 'PARSER_TOKEN=keepme' "$TK/stack/.env"
check "a missing token gets 64 hex chars" grep -qE '^SANDBOXD_TOKEN=[0-9a-f]{64}$' "$TK/stack/.env"
check "the documents engine's password is provisioned the same way" grep -qE '^GOTENBERG_PASSWORD=[0-9a-f]{64}$' "$TK/stack/.env"
check "one line per token" test "$(grep -c '^SANDBOXD_TOKEN=' "$TK/stack/.env")" = 1
check ".env keeps mode 600" test "$(mode_of "$TK/stack/.env")" = 600
tok1=$(sed -n 's/^SANDBOXD_TOKEN=//p' "$TK/stack/.env")
updater_run "$TK/stack" "$TK/sig" "$TK/img" 'ensure_service_tokens' > /dev/null
check "a second roll keeps the provisioned token" grep -qx "SANDBOXD_TOKEN=$tok1" "$TK/stack/.env"
TC="$WORK/tokens-calls"; fake_stack "$TC"
printf 'services:\n  api:\n    volumes:\n      - ./data/update-signal:/signal:ro\n' > "$TC/stack/docker-compose.yml"
printf 'MANTLE_SITE_ADDRESS=https://brain.example.com:443/x\n' >> "$TC/stack/.env"
updater_run "$TC/stack" "$TC/sig" "$TC/img" 'ensure_service_tokens' > /dev/null
check "a roll writes the calls host from the site address, as install.sh does" grep -qx 'MANTLE_CALLS_HOST=brain.example.com' "$TC/stack/.env"
check "the calls key rides beside the provisioned secret" grep -qE '^MANTLE_LIVEKIT_API_KEY=mk[0-9a-f]{16}$' "$TC/stack/.env"
check "no calls profile is added" sh -c "! grep -q '^COMPOSE_PROFILES=.*calls' '$TC/stack/.env'"
sed -i.bak 's/^MANTLE_CALLS_HOST=.*/MANTLE_CALLS_HOST=set.by.owner/' "$TC/stack/.env"; rm -f "$TC/stack/.env.bak"
updater_run "$TC/stack" "$TC/sig" "$TC/img" 'ensure_service_tokens' > /dev/null
check "an existing calls host is never replaced" grep -qx 'MANTLE_CALLS_HOST=set.by.owner' "$TC/stack/.env"
TI="$WORK/tokens-calls-ip"; fake_stack "$TI"
cp "$TC/stack/docker-compose.yml" "$TI/stack/docker-compose.yml"
printf 'MANTLE_SITE_ADDRESS=:80\n' >> "$TI/stack/.env"
updater_run "$TI/stack" "$TI/sig" "$TI/img" 'ensure_service_tokens' > /dev/null
check "a box with no hostname gets no calls host, and the roll goes on" sh -c "
  ! grep -q '^MANTLE_CALLS_HOST=' '$TI/stack/.env' && grep -qE '^SANDBOXD_TOKEN=[0-9a-f]{64}$' '$TI/stack/.env'"
TP="$WORK/tokens-parser"; fake_stack "$TP"
printf 'services:\n  parser:\n    container_name: mantle_parser\n' > "$TP/stack/docker-compose.yml"
updater_run "$TP/stack" "$TP/sig" "$TP/img" 'ensure_service_tokens' > /dev/null
check "a compose that runs the parser: PARSER_TOKEN provisioned, 64 hex" grep -qE '^PARSER_TOKEN=[0-9a-f]{64}$' "$TP/stack/.env"
check "PARSER_TOKEN provisioned whatever the live-state mount (core, no profile)" grep -q 'PARSER_TOKEN provisioned' "$TP/sig/update.log"
TG="$WORK/tokens-gateway"; fake_stack "$TG"
printf 'services:\n  gateway:\n    container_name: mantle_gateway\n' > "$TG/stack/docker-compose.yml"
updater_run "$TG/stack" "$TG/sig" "$TG/img" 'ensure_service_tokens' > /dev/null
check "a compose that runs the gateway: GATEWAY_TOKEN provisioned, 64 hex" grep -qE '^GATEWAY_TOKEN=[0-9a-f]{64}$' "$TG/stack/.env"
tokg=$(sed -n 's/^GATEWAY_TOKEN=//p' "$TG/stack/.env")
updater_run "$TG/stack" "$TG/sig" "$TG/img" 'ensure_service_tokens' > /dev/null
check "a second roll keeps the gateway token" grep -qx "GATEWAY_TOKEN=$tokg" "$TG/stack/.env"
check "no gateway in the compose: no GATEWAY_TOKEN" sh -c "! grep -q '^GATEWAY_TOKEN=' '$TP/stack/.env'"

# mantle_services' range (ensure_services_subnet): a stub docker answers the
# networks the host already has ($NETS), and whether mantle_services exists.
TS="$WORK/services-subnet"; fake_stack "$TS"
printf 'networks:\n  box_services:\n    name: mantle_services\n' > "$TS/stack/docker-compose.yml"
ssn_run() { # <taken subnets, space separated> <mantle_services exists: 1|0> [more stubs]
  updater_run "$TS/stack" "$TS/sig" "$TS/img" 'NETS="'"$1"'"; HAVE='"$2"'
docker() {
  case "$1 $2" in
    "network inspect")
      if [ "$3" = mantle_services ]; then [ "$HAVE" = 1 ]; return; fi
      [ "$3" = -f ] && i=0 && for n in $NETS; do i=$((i + 1)); [ "net$i" = "$5" ] && echo "$n"; done; return 0 ;;
    "network ls") i=0; for n in $NETS; do i=$((i + 1)); echo "net$i"; done ;;
  esac
}
'"${3:-}"'
if ensure_services_subnet; then echo "rc=0"; else echo "rc=1 $SSN_ERR"; fi'
}
out=$(ssn_run "172.17.0.0/16 172.18.0.0/16" 0 | tail -1)
check "services range free: kept, .env untouched" sh -c "[ '$out' = 'rc=0' ] && ! grep -q '^MANTLE_SERVICES_SUBNET=' '$TS/stack/.env'"
out=$(ssn_run "172.31.0.0/16" 0 | tail -1)
check "services range taken: a free /24 written to .env, said in the log" sh -c "
  [ '$out' = 'rc=0' ] && grep -qx 'MANTLE_SERVICES_SUBNET=10.250.240.0/24' '$TS/stack/.env' \
  && grep -q 'mantle_services: 172.31.250.0/24 overlaps' '$TS/sig/update.log'"
sed -i.bak '/^MANTLE_SERVICES_SUBNET=/d' "$TS/stack/.env"; rm -f "$TS/stack/.env.bak"
out=$(ssn_run "172.16.0.0/12 10.0.0.0/8" 0 | tail -1)
check "no free range: refused with a reason, .env untouched" sh -c "
  case '$out' in 'rc=1 no free address range for the mantle_services network'*) ;; *) exit 1 ;; esac \
  && ! grep -q '^MANTLE_SERVICES_SUBNET=' '$TS/stack/.env'"
: > "$TS/sig/update.log"
out=$(ssn_run "172.31.0.0/16" 0 'persist_env() { return 1; }' | tail -1)
check "services range taken, .env not written: refused, the log does not say written" sh -c "
  case '$out' in 'rc=1 could not write MANTLE_SERVICES_SUBNET=10.250.240.0/24'*) ;; *) exit 1 ;; esac \
  && ! grep -q 'written to .env' '$TS/sig/update.log'"
out=$(ssn_run "172.31.0.0/16" 1 | tail -1)
check "the network already there: left as it is" sh -c "[ '$out' = 'rc=0' ] && ! grep -q '^MANTLE_SERVICES_SUBNET=' '$TS/stack/.env'"
SSN_LIB="$(lift subnet_pick)"
printf '%s\n' "$SSN_LIB" > "$TS/ssn.sh"
check "install.sh's subnet_pick picks as the updater's does" sh -c "
  [ \"\$(printf '172.31.0.0/16\\n' | bash -c '. \"$TS/ssn.sh\"; subnet_pick 172.31.250.0/24')\" = 10.250.240.0/24 ]"
check "gen_token: 64 hex, two calls differ" sh -c "
  a=\$(MANTLE_STACK_DIR='$TK/stack' MANTLE_SIGNAL_DIR='$TK/sig' MANTLE_UPDATER_LIB=1 $SH -c \". '$ROOT/infra/updater/updater.sh'; gen_token\")
  b=\$(MANTLE_STACK_DIR='$TK/stack' MANTLE_SIGNAL_DIR='$TK/sig' MANTLE_UPDATER_LIB=1 $SH -c \". '$ROOT/infra/updater/updater.sh'; gen_token\")
  printf '%s' \"\$a\" | grep -qE '^[0-9a-f]{64}\$' && test \"\$a\" != \"\$b\""

# ═════════════════════════════════════════════════════════════════════════════
echo "updater.sh: the service switch (service-request.json)"
# The one new input surface on the Docker-socket holder. Every path: the
# whitelist, on, off, and each failure, with .env and the calls checked.
SVC_STUB='
docker() {
  echo "docker $*" >> "$CALLS"
  case "$1" in
    inspect)
      case "$*" in
        *mantle_ollama_pull*) echo "${FAKE_MODEL_PULL:-exited 0}" ;;
        *) echo "${FAKE_HEALTH:-running healthy}" ;;
      esac
      return 0 ;;
    ps) for i in ${FAKE_SANDBOX_IDS:-}; do echo "$i"; done; return 0 ;;
    stop) [ -z "${FAKE_SBX_STOP_FAIL:-}" ] || return 1; return 0 ;;
    pull) [ -z "${FAKE_BASE_PULL_FAIL:-}" ] || return 1; return 0 ;;
    compose)
      case "$*" in
        *" pull "*) [ -z "${FAKE_PULL_FAIL:-}" ] || return 1 ;;
        *" up "*) [ -z "${FAKE_UP_FAIL:-}" ] || return 1 ;;
        *" stop "*) [ -z "${FAKE_STOP_FAIL:-}" ] || return 1 ;;
        *"config --services"*) printf "web\napi\ncaddy\nupdater\nworker_files\n" ;;
      esac
      return 0 ;;
  esac
  return 0
}
sleep() { :; }
'
svc_case() { # <name> <request-body>: a stack with tokens provisioned, no profiles
  T="$WORK/svc-$1"; fake_stack "$T"; mkdir -p "$T/state"; : > "$T/calls"
  printf 'COMPOSE_PROFILES=local-embedder\nSANDBOXD_TOKEN=%s\nMANTLE_DATA_DIR=./data\n' \
    aaaa >> "$T/stack/.env"
  printf '%s\n' "$2" > "$T/sig/service-request.json"
  cp "$T/stack/.env" "$T/env.before"
}
svc_run() { # [env...] — handle the queued request under the stub
  MANTLE_STACK_DIR="$T/stack" MANTLE_SIGNAL_DIR="$T/sig" CALLS="$T/calls" MANTLE_UPDATER_LIB=1 \
    "$SH" -c "$SVC_STUB
. '$ROOT/infra/updater/updater.sh'
${SVC_PRE:-}
handle_service_request" > "$T/out" 2>&1
}
st() { cat "$T/sig/service-status.json" 2>/dev/null; }

for bad in '{"service":"postgres","enable":true}' '{"service":"media; rm -rf /","enable":true}' \
           '{"service":"media","enable":true}' '{"service":"","enable":true}' 'not json at all'; do
  svc_case badsvc "$bad"; svc_run
  check "whitelist: refuses service in $bad" grep -q '"phase":"error".*"ok":false,"error":"unknown service"' "$T/sig/service-status.json"
  check "whitelist: .env untouched for $bad" same "$T/stack/.env" "$T/env.before"
  check "whitelist: no docker call for $bad" sh -c "! grep -qE 'compose|stop|pull' '$T/calls'"
done
for bad in '{"service":"sandboxes","enable":"true"}' '{"service":"sandboxes","enable":1}' '{"service":"sandboxes"}' \
           '{"service":"sandboxes","enable":yes}'; do
  svc_case badenable "$bad"; svc_run
  check "whitelist: refuses the switch value in $bad" grep -q 'the switch must be true or false' "$T/sig/service-status.json"
  check "whitelist: .env untouched for $bad" same "$T/stack/.env" "$T/env.before"
done
svc_case consumed '{"service":"sandboxes","enable":true}'; svc_run
check "the request is consumed" test ! -e "$T/sig/service-request.json"

# ── on, the normal path: tokens already provisioned by a roll ──
svc_case on '{"service":"sandboxes","enable":true}'; svc_run
check "on: status done, ok true" grep -q '"phase":"done","service":"sandboxes","enable":true.*"ok":true' "$T/sig/service-status.json"
check "on: the profile is added, the others kept" grep -qx 'COMPOSE_PROFILES=local-embedder,sandboxes' "$T/stack/.env"
check "on: the token kept as it was" grep -qx 'SANDBOXD_TOKEN=aaaa' "$T/stack/.env"
check "on: .env backed up, mode 600" sh -c "ls '$T/stack/backups/env/'.env-* >/dev/null && test \"\$(stat -c %a '$T'/stack/backups/env/.env-* 2>/dev/null || stat -f %Lp '$T'/stack/backups/env/.env-*)\" = 600"
check "on: the backup dir is private (0700) and the stack owner's" sh -c "
  test \"\$(stat -c %a '$T/stack/backups/env' 2>/dev/null || stat -f %Lp '$T/stack/backups/env')\" = 700 &&
  test \"\$(stat -c %u '$T/stack/backups/env' 2>/dev/null || stat -f %u '$T/stack/backups/env')\" = \"\$(stat -c %u '$T/stack' 2>/dev/null || stat -f %u '$T/stack')\""
check "on: the backup is the .env from before" sh -c "cmp -s '$T/env.before' '$T'/stack/backups/env/.env-*"
check "on: pulls only that service" grep -qE 'compose .*--profile sandboxes pull sandboxd$' "$T/calls"
check "on: starts only that container (--no-deps)" grep -qE 'compose .*--profile sandboxes up -d --no-deps sandboxd$' "$T/calls"
check "on: no other container recreated" sh -c "! grep -qE ' up -d [^-]' '$T/calls'"
check "on: waited on the container's health" grep -q 'inspect .*mantle_sandboxd' "$T/calls"
check "on: services.json says sandboxes is on" grep -q '"sandboxes":{"profile":true,"token":true' "$T/sig/services.json"
check "on: .env keeps mode 600" test "$(mode_of "$T/stack/.env")" = 600

svc_case onagain '{"service":"sandboxes","enable":true}'
sed -i.bak 's/^COMPOSE_PROFILES=.*/COMPOSE_PROFILES=sandboxes/' "$T/stack/.env"; rm -f "$T/stack/.env.bak"
svc_run
check "on when already on: profile not doubled" grep -qx 'COMPOSE_PROFILES=sandboxes' "$T/stack/.env"

# ── on, first time on a box whose roll did not provision the token ──
svc_case newtoken '{"service":"sandboxes","enable":true}'
sed -i.bak 's/^SANDBOXD_TOKEN=.*/SANDBOXD_TOKEN=/' "$T/stack/.env"; rm -f "$T/stack/.env.bak"
svc_run
check "new token: generated, 64 hex" grep -qE '^SANDBOXD_TOKEN=[0-9a-f]{64}$' "$T/stack/.env"
check "new token: the app containers are recreated to carry it" grep -qE 'compose .*--profile sandboxes up -d web api worker_files$' "$T/calls"
check "new token: never the updater or caddy" sh -c "! grep -E ' up -d ' '$T/calls' | grep -qE 'updater|caddy'"
check "new token: status done" grep -q '"phase":"done".*"ok":true' "$T/sig/service-status.json"

# ── on, sandboxes: host dir + base image ──
svc_case sbx '{"service":"sandboxes","enable":true}'
printf 'services:\n  sandboxd:\n    environment:\n      SANDBOX_DEFAULT_IMAGE: ${SANDBOX_DEFAULT_IMAGE:-test/mantle-sandbox:24.04-v9}\n' > "$T/stack/docker-compose.yml"
SVC_PRE='free_kb() { echo 99999999; }' svc_run
check "sandboxes on: the host dir is host-absolute under the data dir" grep -qx "MANTLE_SANDBOXES_HOST_DIR=$T/stack/data/sandboxes" "$T/stack/.env"
check "sandboxes on: pulls sandboxd" grep -qE 'compose .*--profile sandboxes pull sandboxd$' "$T/calls"
check "sandboxes on: pre-pulls the base image from the compose default" grep -qx 'docker pull test/mantle-sandbox:24.04-v9' "$T/calls"
check "sandboxes on: status done" grep -q '"phase":"done","service":"sandboxes"' "$T/sig/service-status.json"
svc_case sbxbase '{"service":"sandboxes","enable":true}'
printf 'SANDBOX_DEFAULT_IMAGE=test/pinned:1\nMANTLE_SANDBOXES_HOST_DIR=/srv/sbx\n' >> "$T/stack/.env"
FAKE_BASE_PULL_FAIL=1 SVC_PRE='free_kb() { echo 99999999; }' svc_run
check "sandboxes on: an .env image pin wins" grep -qx 'docker pull test/pinned:1' "$T/calls"
check "sandboxes on: an existing host dir is kept" grep -qx 'MANTLE_SANDBOXES_HOST_DIR=/srv/sbx' "$T/stack/.env"
check "sandboxes on: a failed base-image pull is not fatal" grep -q '"phase":"done".*"ok":true' "$T/sig/service-status.json"
svc_case sbxlow '{"service":"sandboxes","enable":true}'
printf 'SANDBOX_DEFAULT_IMAGE=test/pinned:1\nMANTLE_SANDBOXES_HOST_DIR=/srv/sbx\n' >> "$T/stack/.env"
SVC_PRE='free_kb() { echo 8000000; }' svc_run
check "sandboxes on, under the sandbox pull floor: the base image is not pulled" sh -c "! grep -q 'docker pull test/pinned:1' '$T/calls'"
check "sandboxes on, under the floor: says so, and the service still comes on" sh -c "
  grep -q 'is not downloaded now: 7812 MB free, need 10240 MB' '$T/sig/service.log' && grep -q '\"phase\":\"done\".*\"ok\":true' '$T/sig/service-status.json'"
svc_case sbxspace '{"service":"sandboxes","enable":true}'
sed -i.bak 's|^MANTLE_DATA_DIR=.*|MANTLE_DATA_DIR=/srv/my data|' "$T/stack/.env"; rm -f "$T/stack/.env.bak"
cp "$T/stack/.env" "$T/env.before"
svc_run
check "sandboxes on: a data dir with a space is refused, .env restored" sh -c "
  grep -q 'characters a bind mount cannot take' '$T/sig/service-status.json' && cmp -s '$T/stack/.env' '$T/env.before'"

# ── on, every failure puts .env back and stops the container ──
for f in PULL UP; do
  svc_case "fail$f" '{"service":"sandboxes","enable":true}'
  if [ "$f" = PULL ]; then FAKE_PULL_FAIL=1 svc_run; else FAKE_UP_FAIL=1 svc_run; fi
  check "on, $f fails: status error says it was switched off again" grep -q '"phase":"error".*switched off again and the settings were restored' "$T/sig/service-status.json"
  check "on, $f fails: .env restored byte for byte" same "$T/stack/.env" "$T/env.before"
  check "on, $f fails: the container is stopped and removed" sh -c "grep -qE 'profile sandboxes stop sandboxd$' '$T/calls' && grep -qE 'profile sandboxes rm -f sandboxd$' '$T/calls'"
done
svc_case unhealthy '{"service":"sandboxes","enable":true}'
FAKE_HEALTH='running unhealthy' svc_run
check "on, unhealthy: refused with the reason, .env restored" sh -c "
  grep -q 'it did not become healthy: it reports unhealthy' '$T/sig/service-status.json' && cmp -s '$T/stack/.env' '$T/env.before'"
svc_case exited '{"service":"sandboxes","enable":true}'
FAKE_HEALTH='exited none' svc_run
check "on, the container exits: refused, names the state" grep -q 'the container is exited none' "$T/sig/service-status.json"
svc_case slow '{"service":"sandboxes","enable":true}'
printf 'MANTLE_SERVICE_HEALTH_TIMEOUT_S=6\n' >> "$T/stack/.env"; cp "$T/stack/.env" "$T/env.before"
FAKE_HEALTH='running starting' svc_run
check "on, never healthy: times out after the .env knob, .env restored" sh -c "
  grep -q 'not healthy after 6s' '$T/sig/service-status.json' && cmp -s '$T/stack/.env' '$T/env.before'"
check "on, never healthy: polled about every 3 s (2 checks for 6 s)" test "$(grep -c 'inspect .*mantle_sandboxd' "$T/calls")" -le 4
svc_case disk '{"service":"sandboxes","enable":true}'
SVC_PRE='free_kb() { echo 1024; }' svc_run
check "on, low disk: refused, says how much, nothing changed" sh -c "
  grep -q 'not enough disk: 1 MB free, need 4096 MB' '$T/sig/service-status.json' && cmp -s '$T/stack/.env' '$T/env.before' && ! grep -qE ' (pull|up|stop|rm) ' '$T/calls' && test ! -d '$T/stack/backups/env'"

# ── off: stop, never remove; keep every piece of data ──
svc_case off '{"service":"sandboxes","enable":false}'
sed -i.bak 's/^COMPOSE_PROFILES=.*/COMPOSE_PROFILES=local-embedder,sandboxes,helpers/' "$T/stack/.env"; rm -f "$T/stack/.env.bak"
printf 'MANTLE_SANDBOXES_HOST_DIR=/srv/sbx\n' >> "$T/stack/.env"
FAKE_SANDBOX_IDS='c1 c2' svc_run
check "off: status done" grep -q '"phase":"done","service":"sandboxes","enable":false.*"ok":true' "$T/sig/service-status.json"
check "off: only that profile dropped" grep -qx 'COMPOSE_PROFILES=local-embedder,helpers' "$T/stack/.env"
check "off: token and host dir kept" sh -c "grep -qx 'SANDBOXD_TOKEN=aaaa' '$T/stack/.env' && grep -qx 'MANTLE_SANDBOXES_HOST_DIR=/srv/sbx' '$T/stack/.env'"
check "off: running sandboxes are STOPPED" grep -qx 'docker stop -t 20 c1 c2' "$T/calls"
check "off: only labelled sandbox containers are listed" grep -q 'ps -q --filter label=mantle.sandbox=true' "$T/calls"
check "off: no sandbox container is removed" sh -c "! grep -E 'docker (rm|container rm)' '$T/calls' | grep -q ."
check "off: the only rm is the sandboxd service container" sh -c "test \"\$(grep -c ' rm ' '$T/calls')\" = 1 && grep -qE 'profile sandboxes rm -f sandboxd$' '$T/calls'"
check "off: nothing is pulled or started" sh -c "! grep -qE ' pull | up ' '$T/calls'"
check "off: services.json says off" grep -q '"sandboxes":{"profile":false,"token":true' "$T/sig/services.json"
svc_case offlast '{"service":"local-embedder","enable":false}'
svc_run
check "off, the last profile: COMPOSE_PROFILES empties" grep -qx 'COMPOSE_PROFILES=' "$T/stack/.env"
check "off, the embedder: no sandbox is touched" sh -c "! grep -qF 'label=mantle.sandbox' '$T/calls'"
svc_case offfail '{"service":"local-embedder","enable":false}'
cp "$T/stack/.env" "$T/env.before"
FAKE_STOP_FAIL=1 svc_run
check "off, stop fails: status error, .env unchanged" sh -c "
  grep -q 'could not stop ollama; nothing changed in .env' '$T/sig/service-status.json' && cmp -s '$T/stack/.env' '$T/env.before'"
svc_case sbxstopfail '{"service":"sandboxes","enable":false}'
sed -i.bak 's/^COMPOSE_PROFILES=.*/COMPOSE_PROFILES=sandboxes/' "$T/stack/.env"; rm -f "$T/stack/.env.bak"
cp "$T/stack/.env" "$T/env.before"
FAKE_SANDBOX_IDS='c1' FAKE_SBX_STOP_FAIL=1 svc_run
check "off, a sandbox will not stop: sandboxd left running, .env unchanged" sh -c "
  grep -q 'could not stop the running sandboxes' '$T/sig/service-status.json' && cmp -s '$T/stack/.env' '$T/env.before' && ! grep -q 'stop sandboxd' '$T/calls'"

# ── the local embedder: no token, and the model pull after it is healthy ──
svc_case emb '{"service":"local-embedder","enable":true}'
sed -i.bak 's/^COMPOSE_PROFILES=.*/COMPOSE_PROFILES=sandboxes/' "$T/stack/.env"; rm -f "$T/stack/.env.bak"
svc_run
check "embedder on: status done" grep -q '"phase":"done","service":"local-embedder","enable":true.*"ok":true' "$T/sig/service-status.json"
check "embedder on: the profile is added" grep -qx 'COMPOSE_PROFILES=sandboxes,local-embedder' "$T/stack/.env"
check "embedder on: pulls and starts ollama only" sh -c "
  grep -qE 'compose .*--profile local-embedder pull ollama$' '$T/calls' && grep -qE 'compose .*--profile local-embedder up -d --no-deps ollama$' '$T/calls'"
check "embedder on: waits on mantle_ollama, then runs the model pull" sh -c "
  grep -q 'inspect .*mantle_ollama\$' '$T/calls' && grep -qE 'up -d --no-deps ollama_pull$' '$T/calls'"
check "embedder on: no token is written" sh -c "! grep -q 'TOKEN=' '$T/stack/.env' || test \"\$(grep -c 'TOKEN=' '$T/stack/.env')\" = 1"
check "embedder on: the model is ready" grep -q 'the embedding model is ready' "$T/sig/service.log"
check "embedder on: services.json says on" grep -q '"local-embedder":{"profile":true,"token":false' "$T/sig/services.json"
svc_case embpull '{"service":"local-embedder","enable":true}'
sed -i.bak 's/^COMPOSE_PROFILES=.*/COMPOSE_PROFILES=/' "$T/stack/.env"; rm -f "$T/stack/.env.bak"
FAKE_MODEL_PULL='exited 1' svc_run
check "embedder on, the model pull fails: still done (ollama is up), and says so" sh -c "
  grep -q '\"phase\":\"done\".*\"ok\":true' '$T/sig/service-status.json' && grep -q 'the model download failed' '$T/sig/service.log'"
svc_case embslow '{"service":"local-embedder","enable":true}'
sed -i.bak 's/^COMPOSE_PROFILES=.*/COMPOSE_PROFILES=/' "$T/stack/.env"; rm -f "$T/stack/.env.bak"
FAKE_MODEL_PULL='running 0' svc_run
check "embedder on, a slow model pull: done, the download goes on" sh -c "
  grep -q '\"phase\":\"done\"' '$T/sig/service-status.json' && grep -q 'still downloading in the background' '$T/sig/service.log'"
svc_case emboff '{"service":"local-embedder","enable":false}'
svc_run
check "embedder off: profile dropped, ollama stopped and removed, the model volume untouched" sh -c "
  grep -qx 'COMPOSE_PROFILES=' '$T/stack/.env' && grep -qE 'profile local-embedder stop ollama$' '$T/calls' && grep -qE 'profile local-embedder rm -f ollama$' '$T/calls' && ! grep -q 'volume' '$T/calls'"

# ── the helper: a core box only, the PDF browser ──
svc_case helpfull '{"service":"helpers","enable":false}'
svc_run
check "helpers on a full box: refused, nothing to switch" grep -q 'the helpers always run on this box' "$T/sig/service-status.json"
check "helpers on a full box: .env untouched, nothing pulled, started or stopped" sh -c "
  cmp -s '$T/stack/.env' '$T/env.before' && ! grep -qE ' (pull|up|stop|rm) ' '$T/calls'"
svc_case helpon '{"service":"helpers","enable":true}'
printf 'COMPOSE_FILE=docker-compose.yml:docker-compose.core.yml\n' >> "$T/stack/.env"
svc_run
check "helpers on a core box: status done" grep -q '"phase":"done","service":"helpers","enable":true.*"ok":true' "$T/sig/service-status.json"
check "helpers on: the profile is added" grep -qx 'COMPOSE_PROFILES=local-embedder,helpers' "$T/stack/.env"
check "helpers on: pulls and starts the browser alone" sh -c "
  grep -qE 'profile helpers pull browser$' '$T/calls' && grep -qE 'profile helpers up -d --no-deps browser$' '$T/calls' && ! grep -q tika '$T/calls'"
check "helpers on: waits on the browser" grep -q 'inspect .*mantle_browser$' "$T/calls"

# ── the documents engine (Gotenberg): a password where sandboxes have a token ──
svc_case docson '{"service":"documents","enable":true}'
svc_run
check "documents on: status done" grep -q '"phase":"done","service":"documents","enable":true.*"ok":true' "$T/sig/service-status.json"
check "documents on: the profile is added" grep -qx 'COMPOSE_PROFILES=local-embedder,documents' "$T/stack/.env"
check "documents on: the password is provisioned, 64 hex" grep -qE '^GOTENBERG_PASSWORD=[0-9a-f]{64}$' "$T/stack/.env"
check "documents on: pulls gotenberg alone" grep -qE 'profile documents pull gotenberg$' "$T/calls"
check "documents on: a new password recreates the app containers once" grep -qE 'profile documents up -d web api worker_files' "$T/calls"
check "documents on: waits on mantle_gotenberg" grep -q 'inspect .*mantle_gotenberg' "$T/calls"
svc_case docson2 '{"service":"documents","enable":true}'
printf 'GOTENBERG_PASSWORD=keep\n' >> "$T/stack/.env"
svc_run
check "documents on, password already there: starts only gotenberg (--no-deps), password kept" sh -c "
  grep -qE 'profile documents up -d --no-deps gotenberg$' '$T/calls' && grep -qx 'GOTENBERG_PASSWORD=keep' '$T/stack/.env'"
svc_case docsoff '{"service":"documents","enable":false}'
sed -i.bak 's/^COMPOSE_PROFILES=.*/COMPOSE_PROFILES=sandboxes,documents/' "$T/stack/.env"; rm -f "$T/stack/.env.bak"
printf 'GOTENBERG_PASSWORD=keep\n' >> "$T/stack/.env"
svc_run
check "documents off: profile dropped, gotenberg stopped and removed, the password kept" sh -c "
  grep -qx 'COMPOSE_PROFILES=sandboxes' '$T/stack/.env' && grep -qE 'profile documents stop gotenberg$' '$T/calls' && grep -qE 'profile documents rm -f gotenberg$' '$T/calls' && grep -qx 'GOTENBERG_PASSWORD=keep' '$T/stack/.env'"
check "documents off: MANTLE_DOCUMENTS_OFF=1 written, so a roll keeps it off" grep -qx 'MANTLE_DOCUMENTS_OFF=1' "$T/stack/.env"
svc_case docsonagain '{"service":"documents","enable":true}'
printf 'GOTENBERG_PASSWORD=keep\nMANTLE_DOCUMENTS_OFF=1\n' >> "$T/stack/.env"
svc_run
check "documents on again: the off-on-purpose line is dropped" sh -c "
  grep -q '\"ok\":true' '$T/sig/service-status.json' && ! grep -q '^MANTLE_DOCUMENTS_OFF=' '$T/stack/.env'"
# ── Sync (server/sync): one container; its token (SYNC_TOKEN, both ways
# with the brain) as the documents engine's password ──
svc_case syncon '{"service":"sync","enable":true}'
svc_run
check "sync on: status done" grep -q '"phase":"done","service":"sync","enable":true.*"ok":true' "$T/sig/service-status.json"
check "sync on: the profile is added" grep -qx 'COMPOSE_PROFILES=local-embedder,sync' "$T/stack/.env"
check "sync on: the token is provisioned, 64 hex" grep -qE '^SYNC_TOKEN=[0-9a-f]{64}$' "$T/stack/.env"
check "sync on: pulls sync alone" grep -qE 'profile sync pull sync$' "$T/calls"
check "sync on: a new token recreates the app containers once" grep -qE 'profile sync up -d web api worker_files' "$T/calls"
check "sync on: waits on mantle_sync" grep -q 'inspect .*mantle_sync$' "$T/calls"
svc_case syncon2 '{"service":"sync","enable":true}'
printf 'SYNC_TOKEN=keep\n' >> "$T/stack/.env"
svc_run
check "sync on, token already there: starts only sync (--no-deps), token kept" sh -c "
  grep -qE 'profile sync up -d --no-deps sync$' '$T/calls' && grep -qx 'SYNC_TOKEN=keep' '$T/stack/.env'"
svc_case syncoff '{"service":"sync","enable":false}'
sed -i.bak 's/^COMPOSE_PROFILES=.*/COMPOSE_PROFILES=sandboxes,sync/' "$T/stack/.env"; rm -f "$T/stack/.env.bak"
svc_run
check "sync off: profile dropped, the sync container stopped and removed" sh -c "
  grep -qx 'COMPOSE_PROFILES=sandboxes' '$T/stack/.env' && grep -qE 'profile sync stop sync$' '$T/calls' && grep -qE 'profile sync rm -f sync$' '$T/calls'"
svc_case helpoff '{"service":"helpers","enable":false}'
printf 'COMPOSE_FILE=docker-compose.yml:docker-compose.core.yml\n' >> "$T/stack/.env"
sed -i.bak 's/^COMPOSE_PROFILES=.*/COMPOSE_PROFILES=helpers/' "$T/stack/.env"; rm -f "$T/stack/.env.bak"
svc_run
check "helpers off: the browser stopped and removed, profile dropped" sh -c "
  grep -qE 'profile helpers stop browser$' '$T/calls' && grep -qE 'profile helpers rm -f browser$' '$T/calls' && grep -qx 'COMPOSE_PROFILES=' '$T/stack/.env'"
svc_case helpfullprof '{"service":"helpers","enable":false}'
printf 'COMPOSE_FILE=docker-compose.yml:docker-compose.core.yml\n' >> "$T/stack/.env"
sed -i.bak 's/^COMPOSE_PROFILES=.*/COMPOSE_PROFILES=full,helpers/' "$T/stack/.env"; rm -f "$T/stack/.env.bak"
cp "$T/stack/.env" "$T/env.before"
svc_run
check "helpers with the full profile on: refused, .env untouched" sh -c "
  grep -q 'the helpers always run on this box' '$T/sig/service-status.json' && cmp -s '$T/stack/.env' '$T/env.before'"

# ── calls (LiveKit): the brain reads the key and the host from its env ──
# 2026-11-02 on dev: a switch wrote MANTLE_CALLS_HOST, started only livekit,
# and the brain kept an empty host, so every call answered 404 until web was
# recreated by hand. A value the app reads that the switch writes now
# recreates the app containers, the same rule as a new token.
calls_case() { # <name>: the secret and key from a roll, a hostname site
  svc_case "$1" '{"service":"calls","enable":true}'
  mkdir -p "$T/stack/infra/livekit"; printf 'port: 7880\n' > "$T/stack/infra/livekit/livekit.yaml"
  printf 'MANTLE_LIVEKIT_API_SECRET=sss\nMANTLE_LIVEKIT_API_KEY=mkkey\nMANTLE_SITE_ADDRESS=brain.example.com, www.brain.example.com\n' >> "$T/stack/.env"
  cp "$T/stack/.env" "$T/env.before"
}
calls_case callsnohost; svc_run
check "calls on, no host yet: status done" grep -q '"phase":"done","service":"calls","enable":true.*"ok":true' "$T/sig/service-status.json"
check "calls on, no host yet: the host is the first site address" grep -qx 'MANTLE_CALLS_HOST=brain.example.com' "$T/stack/.env"
check "calls on, no host yet: the app containers are recreated to carry it" grep -qE 'profile calls up -d web api worker_files$' "$T/calls"
check "calls on, no host yet: never the updater or caddy" sh -c "! grep -E ' up -d ' '$T/calls' | grep -qE 'updater|caddy'"
check "calls on, no host yet: the log names the new value" grep -q 'new MANTLE_CALLS_HOST: recreating the app containers' "$T/sig/service.log"
check "calls on, no host yet: the key and secret kept" sh -c "
  grep -qx 'MANTLE_LIVEKIT_API_KEY=mkkey' '$T/stack/.env' && grep -qx 'MANTLE_LIVEKIT_API_SECRET=sss' '$T/stack/.env'"
calls_case callsnokey
sed -i.bak '/^MANTLE_LIVEKIT_API_KEY=/d' "$T/stack/.env"; rm -f "$T/stack/.env.bak"
printf 'MANTLE_CALLS_HOST=calls.example.com\n' >> "$T/stack/.env"
svc_run
check "calls on, no key yet: the key is written and the app containers recreated" sh -c "
  grep -qE '^MANTLE_LIVEKIT_API_KEY=mk[0-9a-f]{16}$' '$T/stack/.env' && grep -qE 'profile calls up -d web api worker_files$' '$T/calls'"
check "calls on, no key yet: an existing host is kept" grep -qx 'MANTLE_CALLS_HOST=calls.example.com' "$T/stack/.env"
calls_case callsready
printf 'MANTLE_CALLS_HOST=calls.example.com\n' >> "$T/stack/.env"
svc_run
check "calls on, all from a roll: starts only livekit (--no-deps)" sh -c "
  grep -qE 'profile calls up -d --no-deps livekit$' '$T/calls' && ! grep -qE ' up -d [^-]' '$T/calls'"
check "calls on, all from a roll: waits on mantle_livekit" grep -q 'inspect .*mantle_livekit' "$T/calls"
calls_case callsip
sed -i.bak 's/^MANTLE_SITE_ADDRESS=.*/MANTLE_SITE_ADDRESS=203.0.113.7/' "$T/stack/.env"; rm -f "$T/stack/.env.bak"
cp "$T/stack/.env" "$T/env.before"
svc_run
check "calls on, an IP site: refused with the reason, .env restored, nothing started" sh -c "
  grep -q 'is an IP address (203.0.113.7)' '$T/sig/service-status.json' && cmp -s '$T/stack/.env' '$T/env.before' && ! grep -q ' up ' '$T/calls'"

# ── unconfigured, and the real poll loop ──
svc_case unconf '{"service":"sandboxes","enable":true}'
rm "$T/stack/docker-compose.yml"
svc_run
check "unconfigured updater: refused with the reason" grep -q 'updater not configured' "$T/sig/service-status.json"
svc_case loop '{"service":"sandboxes","enable":true}'
for s in $SCRIPTS; do printf '#!/bin/sh\n' > "$T/stack/scripts/$s"; done
MANTLE_STACK_DIR="$T/stack" MANTLE_SIGNAL_DIR="$T/sig" CALLS="$T/calls" "$SH" -c "$SVC_STUB
sleep() { exit 0; }
. '$ROOT/infra/updater/updater.sh'" > "$T/loop.out" 2>&1
check "poll loop: a service request is handled" grep -q '"phase":"done","service":"sandboxes"' "$T/sig/service-status.json"
check "poll loop: the request is consumed" test ! -e "$T/sig/service-request.json"
check "poll loop: the update status is untouched by a switch" sh -c "! grep -q sandboxes '$T/sig/status.json'"
check "the updater advertises the service verb" grep -q '"verbs":\["roll","service"\]' "$T/sig/services.json"

# ═════════════════════════════════════════════════════════════════════════════
echo "docker-compose.yml: the parser starts on every box, one job with the whole memory"
# The parser is core: a default a box cannot grant (cpus past the box's
# cores) keeps it from starting there, and with it every file read. The
# smallest box shape has 2 vCPU (install.sh --core); a 1-vCPU box sets
# PARSER_CPUS=1.
# The parser and its extra copies (parser_more) take every setting from one
# block, x-parser (packages/content/src/invariants.test.ts pins the two
# services to it): read there, indented as a service's keys.
PARSER_SVC=$(sed -n '/^x-parser: &parser-service$/,/^services:$/p' "$ROOT/docker-compose.yml" | sed 's/^/  /')
check "parser: the parser and its extra copies merge the x-parser block" sh -c "[ \"\$(sed -n '/^  parser:\$/,/^  [a-z_]*:\$/p;/^  parser_more:\$/,/^  [a-z_]*:\$/p' '$ROOT/docker-compose.yml' | grep -c '^    <<: \*parser-service\$')\" = 2 ]"
pcpus=$(printf '%s\n' "$PARSER_SVC" | sed -n 's/^    cpus: \${PARSER_CPUS:-\([0-9.]*\)}$/\1/p')
check "parser: the default cpus is set" test -n "$pcpus"
check "parser: the default cpus is at most 2 (a 2-vCPU box starts it)" awk -v v="$pcpus" 'BEGIN { exit !(v + 0 > 0 && v + 0 <= 2) }'
# A long read gives way to the web, the api and Postgres on a box short of
# CPU: the parser's weight is below Docker's default of 1024.
pshares=$(printf '%s\n' "$PARSER_SVC" | sed -n 's/^    cpu_shares: \${PARSER_CPU_SHARES:-\([0-9]*\)}$/\1/p')
check "parser: its CPU weight is set, and below the default of the other services" awk -v v="$pshares" 'BEGIN { exit !(v + 0 >= 2 && v + 0 < 1024) }'
pmem=$(printf '%s\n' "$PARSER_SVC" | sed -n 's/^    mem_limit: \(.*\)$/\1/p')
check "parser: no swap past its memory (memswap_limit is mem_limit)" sh -c "printf '%s\n' \"\$1\" | grep -qxF \"    memswap_limit: \$2\"" _ "$PARSER_SVC" "$pmem"
check "parser: a size-limited tmpfs for its scratch space" sh -c "printf '%s\n' \"\$1\" | grep -q '/tmp:size=\${PARSER_TMP_SIZE:-'" _ "$PARSER_SVC"
check "parser: no DNS past the stack" sh -c "printf '%s\n' \"\$1\" | grep -qx '    dns: 0.0.0.0'" _ "$PARSER_SVC"
check "parser: a read-only root filesystem (the job user writes only to its tmpfs mounts)" sh -c "printf '%s\n' \"\$1\" | grep -qx '    read_only: true'" _ "$PARSER_SVC"
check "parser: one job at a time, no setting to raise it (PARSER_MAX_JOBS is gone)" sh -c "! grep -rq PARSER_MAX_JOBS '$ROOT/packages/config/src' '$ROOT/server/parser/src' '$ROOT/docker-compose.yml' '$ROOT/.env.example' '$ROOT/.env.prod.example'"
check "parser image: the server keeps no Bun transpiler cache in /tmp" sh -c "sed -n '/^FROM parser-base AS parser/,/^CMD/p' '$ROOT/Dockerfile' | grep -q 'BUN_RUNTIME_TRANSPILER_CACHE_PATH=0'"

# ═════════════════════════════════════════════════════════════════════════════
echo "Dockerfile: neither run image has Node"
# Each run stage runs scripts/drop-node.sh after the last step that needs
# Node (the server's web build), and compose names nothing of Node (node,
# npx, npm, tsx, corepack or a node_modules/.bin shim) outside a comment.
# The release probes check the built images.
check "the parser and the server stage drop Node, the server after its web build" sh -c "sed -n '/^FROM parser-base AS parser\$/,/^CMD/p' '$ROOT/Dockerfile' | grep -qx 'RUN sh scripts/drop-node.sh' && sed -n '/^FROM deps AS server\$/,/^CMD/p' '$ROOT/Dockerfile' | sed -n '/^RUN bun run --cwd server\/web build/,\$p' | grep -qx 'RUN sh scripts/drop-node.sh'"
# The whole file, comment lines left out, so a shared block (the worker
# healthcheck anchor) counts too.
check "docker-compose.yml names nothing of Node" sh -c "! grep -vE '^[[:space:]]*#' '$ROOT/docker-compose.yml' | grep -qE '(^|[^a-z_.-])(node|npx|npm|tsx|corepack)([^a-z_.-]|\$)|\.bin/'"

# ═════════════════════════════════════════════════════════════════════════════
echo "sso-env.sh: the sign-in lines, set from one place"
# The box side runs with a local sh (SSO_ENV_LOCAL=1, --no-up): no ssh, no docker.
SS="$WORK/sso"; mkdir -p "$SS"
printf 'MANTLE_PUBLIC_URL=https://box.example.test\nMANTLE_OIDC_MODE=off\nKEEP_ME=1\n' > "$SS/.env"; chmod 600 "$SS/.env"
cp "$SS/.env" "$WORK/sso.before"
SG1=11111111-2222-3333-4444-555555555555; SG2=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee
sso() { SSO_ENV_LOCAL=1 "$BASH" "$ROOT/scripts/sso-env.sh" --no-up --stack "$SS" "$@" > "$WORK/sso.out" 2>&1; }
check "sso-env: a dry run writes nothing" sh -c "SSO_ENV_LOCAL=1 '$BASH' '$ROOT/scripts/sso-env.sh' --dry-run --no-up --stack '$SS' --tenant $SG1 --client $SG2 > /dev/null && cmp -s '$SS/.env' '$WORK/sso.before'"
check "sso-env: a bad tenant is refused, .env as it was" sh -c "! SSO_ENV_LOCAL=1 '$BASH' '$ROOT/scripts/sso-env.sh' --no-up --stack '$SS' --tenant 'x;id' --client $SG2 2> /dev/null && cmp -s '$SS/.env' '$WORK/sso.before'"
check "sso-env: a label with a sed delimiter is refused" sh -c "! SSO_ENV_LOCAL=1 '$BASH' '$ROOT/scripts/sso-env.sh' --no-up --stack '$SS' --tenant $SG1 --client $SG2 --label 'a|b' 2> /dev/null"
check "sso-env: it writes setup, the issuer, the client id and the label" sso --tenant $SG1 --client $SG2
check "sso-env: the lines are there" sh -c "grep -qx 'MANTLE_OIDC_MODE=setup' '$SS/.env' && grep -qx 'MANTLE_OIDC_ISSUER=https://login.microsoftonline.com/$SG1/v2.0' '$SS/.env' && grep -qx 'MANTLE_OIDC_CLIENT_ID=$SG2' '$SS/.env' && grep -qx 'MANTLE_OIDC_LABEL=Microsoft' '$SS/.env'"
check "sso-env: other lines are kept" grep -qx 'KEEP_ME=1' "$SS/.env"
check "sso-env: .env keeps mode 600" sh -c "[ \"\$(stat -c %a '$SS/.env' 2>/dev/null || stat -f %Lp '$SS/.env')\" = 600 ]"
check "sso-env: the old .env is in backups/env" sh -c "ls -a '$SS/backups/env/' | grep -q -- '-sso\$' && cmp -s \"\$(ls -d '$SS'/backups/env/.env-*-sso | head -1)\" '$WORK/sso.before'"
check "sso-env: no value is printed, only same or changes" sh -c "! grep -q '$SG2' '$WORK/sso.out'"
check "sso-env: a second run changes nothing" sh -c "SSO_ENV_LOCAL=1 '$BASH' '$ROOT/scripts/sso-env.sh' --no-up --stack '$SS' --tenant $SG1 --client $SG2 | grep -qx 'nothing to change'"
check "sso-env: --mode alone changes only the mode" sh -c "SSO_ENV_LOCAL=1 '$BASH' '$ROOT/scripts/sso-env.sh' --no-up --stack '$SS' --mode optional > /dev/null && grep -qx 'MANTLE_OIDC_MODE=optional' '$SS/.env' && grep -qx 'MANTLE_OIDC_CLIENT_ID=$SG2' '$SS/.env'"
check "sso-env: --scim off writes the off line, sign-in lines kept" sh -c "SSO_ENV_LOCAL=1 '$BASH' '$ROOT/scripts/sso-env.sh' --no-up --stack '$SS' --scim off > /dev/null && grep -qx 'MANTLE_SCIM_TOKEN_HASH=off' '$SS/.env' && grep -qx 'MANTLE_OIDC_MODE=optional' '$SS/.env'"
check "sso-env: --scim on removes only the off line" sh -c "SSO_ENV_LOCAL=1 '$BASH' '$ROOT/scripts/sso-env.sh' --no-up --stack '$SS' --scim on > /dev/null && ! grep -q '^MANTLE_SCIM_TOKEN_HASH=' '$SS/.env' && grep -qx 'KEEP_ME=1' '$SS/.env'"
printf 'MANTLE_SCIM_TOKEN_HASH=%s\n' "$(printf 'a%.0s' $(seq 1 64))" >> "$SS/.env"
check "sso-env: --scim on keeps a real hash" sh -c "SSO_ENV_LOCAL=1 '$BASH' '$ROOT/scripts/sso-env.sh' --no-up --stack '$SS' --scim on | grep -q 'nothing to change' && grep -q '^MANTLE_SCIM_TOKEN_HASH=aaaa' '$SS/.env'"
check "sso-env: --mode cc removes only the mode line" sh -c "SSO_ENV_LOCAL=1 '$BASH' '$ROOT/scripts/sso-env.sh' --no-up --stack '$SS' --mode cc > /dev/null && ! grep -q '^MANTLE_OIDC_MODE=' '$SS/.env' && grep -qx 'MANTLE_OIDC_CLIENT_ID=$SG2' '$SS/.env' && grep -qx 'KEEP_ME=1' '$SS/.env'"
check "sso-env: --mode cc again changes nothing" sh -c "SSO_ENV_LOCAL=1 '$BASH' '$ROOT/scripts/sso-env.sh' --no-up --stack '$SS' --mode cc | grep -qx 'nothing to change'"
# The apply step must never be a plain `up -d`: on a box whose compose file is
# newer than its infra containers, that recreates Postgres and the object store.
check "sso-env: the apply recreates only the app services (--no-deps)" sh -c "grep -qF 'docker compose up -d --no-deps' '$ROOT/scripts/sso-env.sh' && ! grep -F 'docker compose up -d' '$ROOT/scripts/sso-env.sh' | grep -vqF -- '--no-deps'"
check "sso-env: --mode cc takes no --tenant" sh -c "! SSO_ENV_LOCAL=1 '$BASH' '$ROOT/scripts/sso-env.sh' --no-up --stack '$SS' --mode cc --tenant $SG1 --client $SG2 2> /dev/null"
check "sso-env: no option at all is refused" sh -c "! SSO_ENV_LOCAL=1 '$BASH' '$ROOT/scripts/sso-env.sh' --no-up --stack '$SS' 2> /dev/null"

# ═════════════════════════════════════════════════════════════════════════════
echo
# Inner runs use "$BASH" (this same bash), not the first bash on PATH, so a
# Mac with a newer bash on PATH still tests the scripts under /bin/bash.
printf '(bash %s; inner runs: %s)\n' "$BASH_VERSION" "$("$BASH" -c 'printf %s "$BASH_VERSION"')"
printf '%d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
