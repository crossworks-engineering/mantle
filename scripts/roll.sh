#!/usr/bin/env bash
# runs-on: mac. A dev or operator machine, the Mac included: keep it bash 3.2 and BSD-tool safe.
#
# roll.sh: roll ONE box to a release tag through its own updater, with the
# guards the fleet rules ask for, and stop loudly the moment one fails.
#
#   1. preflight: the updater is idle, no request is pending
#   2. count apps, sandboxes (Postgres) and app-db files (mantle_web) BEFORE;
#      refuse a roll to the workspaces switch (v0.239.90 on) on a box with
#      clients that is not on workspaces yet (2a), a box that
#      still has a page-built (v1) Recall map (2b), and one
#      where the roll would open connector write tools to members, clients or
#      apps (2c) unless --ack-connector-writes, or
#      breaks a live app's run-time schema SQL for members, clients or
#      contacts (2c, rows only below admin) unless --ack-app-ddl; refuse a
#      roll to a release that ships the checks' floor
#      (*_check_mode_floor.sql in the target's tree; a target this
#      checkout cannot tell counts as one) on a box whose actor or edit
#      check is not on, unless its .env says MANTLE_CHECK_FLOOR=keep (2d);
#      refuse a roll to a release that ships 0330 (the role follows Admin
#      membership) while any login holds an Admin seat without role admin,
#      whose migrate would refuse and leave the site down (2e); refuse a
#      roll to a release that ships the parser service on a box whose
#      docker-compose.yml the roll will not refresh (local edits or no
#      baseline) and that does not define the parser, whose Docker
#      filesystem has less than ROLL_MIN_FREE_GB (8) free, or where the
#      release's compose with the box's own override and .env does not load
#      (`docker compose config -q`, on the box) (2f); refuse a roll whose
#      images are not in the registry yet (2g); refuse a roll that would
#      turn a Control Center off: a box whose .env says
#      MANTLE_IS_CONTROL_CENTER=on, to a release that no longer reads that
#      key (2i); refuse a roll that would turn the drawing readers off: a
#      box with drawing files and no cad=on in MANTLE_EDITION_FEATURES, to a
#      release that registers the switch cad (2j); refuse a roll that would
#      turn the Bulletin off: its switch on by its old name, bulletin, to a
#      release that calls it atlas (2k)
#   3. backup: scripts/db-dump.sh on the box, strict, its OWN exit status
#      (no pipe in front of it). Skipped only when the box's updater takes
#      its own strict pre-roll backup (see pre_roll_backup in
#      infra/updater/updater.sh), which it then must have done.
#   3b. the runtime role's line: a .env with no MANTLE_DB_RUNTIME_ROLE line
#      gets one holding the value the running mantle_web has (the
#      functions are this checkout's infra/updater/updater.sh). A failure
#      is said and the roll goes on: nothing on the box changes its value.
#   3c. the documents engine on by default: a box without the `documents`
#      profile gets it (the functions are this checkout's
#      infra/updater/updater.sh), unless MANTLE_DOCUMENTS_OFF=1 or the
#      newest accepted Settings > Services switch of it was an off; it prints
#      the disk and memory it adds, and never fails the roll
#   3d. the settings pack: a box whose .env names one
#      (MANTLE_EDITION_PACK=<name>@<tag>, docs/editions.md "How a box gets
#      the pack") gets the pack folder copied in from a local checkout of
#      mantle-<name> at that tag (checked at 2h, before anything changes).
#      The roll's own restart loads it.
#   4. request: request.json holding only {"target": <tag>}, written into the
#      updater's signal dir by a throwaway alpine container (the dir is
#      root-owned on the host), exactly as the in-app Update button would
#   5. wait for a NEW started_at with this target and a finished_at, ok:true;
#      when not ok, the tail of update.log and of the mantle_migrate log
#      (masked as in 6): a refused migrate is why compose up failed
#   6. wait for mantle_web healthy, then mantle_parser (when the release has
#      it: a release that ships it with no mantle_parser after the roll is a
#      failure), then fetch the parser's /healthz from inside mantle_web (its
#      PARSER_URL: unreachable is a failure); if one never is, a loud banner
#      and the last 20 lines of its log, every line, with secret values
#      masked. No automatic rollback: the operator decides.
#   7. count again: ANY drop in apps, sandboxes or app-db files stops with a
#      loud error (mini sandbox apps are never to be lost in a roll)
#   8. print /api/version, the free disk and the sandbox base images kept
#
# Usage:
#   scripts/roll.sh [--dry-run] [--ack-connector-writes] [--ack-app-ddl] [--app-ddl-ids] <box-label> <tag>
#   scripts/roll.sh [--dry-run] [--ack-connector-writes] [--ack-app-ddl] [--app-ddl-ids] --ssh <alias> [--stack <dir>] [--url <origin>] <tag>
#   scripts/roll.sh --pack-only <box-label>      (or --ssh <alias> [--stack <dir>])
# --pack-only: copy the settings pack the box's .env names (3d) and restart
# the containers that mount it, with no release, backup or request. The
# boot reconcile seeds a changed pack (its key holds the pack's hash).
# --app-ddl-ids: print the ids (only) of the live apps below admin whose
# run-time SQL would break after the roll, then stop (read only).
#
# <box-label> is looked up in .mantle-fleet.json at the repo root (untracked,
# see .mantle-fleet.example.json; MANTLE_FLEET_FILE points elsewhere), the same
# file `bun run status` reads: `ssh` (required here), `url` (for /api/version) and
# optional `stack`. Hostnames never live in this script or anywhere tracked.
# Without `stack` the stack dir is read from the box's updater container
# (MANTLE_STACK_DIR), so a box whose stack is not in ~/mantle is still right.
#
# --dry-run runs steps 1 and 2 only: read-only, no backup, no request.
#
# ROLL_ALLOW_V1_RECALL=1 lets step 2b pass a page-built Recall map.
# ROLL_PACKS_DIR: the folder that holds the pack checkouts (mantle-<name>);
# default: the folder this checkout's main clone sits in.
# ROLL_RELEASE_GIT: the git checkout step 2d reads the target's tag from
# (default: the one this script is in).
#
# Exit codes: 0 rolled and verified, 1 a step failed (nothing requested when it
# failed before step 4), 2 usage, 3 COUNTS DROPPED after the roll.
#
# Env: ROLL_POLL_SECS (15), ROLL_TIMEOUT_SECS (2400), ROLL_HEALTH_TIMEOUT_SECS (900),
# ROLL_MIN_FREE_GB (8: the free space on the box's Docker filesystem a roll
# to a release that ships the parser needs, step 2f).

set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
POLL=${ROLL_POLL_SECS:-15}
TIMEOUT=${ROLL_TIMEOUT_SECS:-2400}
HEALTH_TIMEOUT=${ROLL_HEALTH_TIMEOUT_SECS:-900}

die() { printf '\n✗ %s\n' "$*" >&2; exit 1; }
usage() { sed -n '/^# Usage:/,/^# --dry-run/p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }

DRY=""; ACK_CONNECTOR_WRITES=""; ACK_APP_DDL=""; APP_DDL_IDS=""; SSH_ALIAS=""; STACK=""; URL=""; LABEL=""; TAG=""; PACK_ONLY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1; shift ;;
    --pack-only) PACK_ONLY=1; shift ;;
    --ack-connector-writes) ACK_CONNECTOR_WRITES=1; shift ;;
    --ack-app-ddl) ACK_APP_DDL=1; shift ;;
    --app-ddl-ids) APP_DDL_IDS=1; shift ;;
    --ssh) SSH_ALIAS=${2:-}; shift 2 ;;
    --stack) STACK=${2:-}; shift 2 ;;
    --url) URL=${2:-}; shift 2 ;;
    -h | --help) usage ;;
    -*) echo "unknown option: $1" >&2; usage ;;
    *)
      if [ -z "$SSH_ALIAS" ] && [ -z "$LABEL" ]; then LABEL=$1; else TAG=$1; fi
      shift ;;
  esac
done
[ -n "$TAG" ] || [ -n "$PACK_ONLY" ] || usage
[ -z "$TAG" ] || [ -z "$PACK_ONLY" ] || { echo "--pack-only takes no tag" >&2; exit 2; }
# The updater's own whitelist: a tag reaches a docker command.
case "$TAG" in *[!A-Za-z0-9._-]*) echo "invalid tag: $TAG" >&2; exit 2 ;; esac

# ── the box ──────────────────────────────────────────────────────────────────
if [ -n "$LABEL" ]; then
  FLEET=${MANTLE_FLEET_FILE:-$ROOT/.mantle-fleet.json}
  [ -f "$FLEET" ] || die "no $FLEET: pass --ssh <alias> or add the box there (see .mantle-fleet.example.json)"
  command -v node >/dev/null || die "node is needed to read $FLEET"
  # shellcheck disable=SC2016  # JavaScript, not shell: nothing to expand
  BOX=$(node -e '
    const [file, label] = process.argv.slice(1);
    const raw = JSON.parse(require("fs").readFileSync(file, "utf8"));
    const boxes = Array.isArray(raw) ? raw : raw.boxes ?? [];
    const b = boxes.find((x) => x && x.label === label);
    if (!b) { console.error(`no box labelled "${label}" in ${file}`); process.exit(1); }
    console.log([b.ssh ?? "", b.stack ?? "", b.url ?? ""].join("\x1f"));
  ' "$FLEET" "$LABEL") || die "box lookup failed"
  # Unit separator, not a tab: read merges runs of a whitespace IFS, so an
  # empty "stack" between two tabs would shift the url into it.
  IFS=$'\x1f' read -r cfg_ssh cfg_stack cfg_url <<< "$BOX" || true
  SSH_ALIAS=${SSH_ALIAS:-$cfg_ssh}; STACK=${STACK:-$cfg_stack}; URL=${URL:-$cfg_url}
  [ -n "$SSH_ALIAS" ] || die "box \"$LABEL\" has no \"ssh\" in $FLEET"
fi
[ -n "$SSH_ALIAS" ] || usage

rsh() { ssh -o BatchMode=yes -o ConnectTimeout=10 "$SSH_ALIAS" "$@"; }

# Stack dir and signal dir, from the updater container itself (the only
# authoritative answer; a directory that merely looks right is not evidence).
UPD_JSON=$(rsh docker inspect mantle_updater) || die "cannot inspect mantle_updater on $SSH_ALIAS (no updater on this box?)"
# shellcheck disable=SC2016  # JavaScript, not shell: nothing to expand
read -r UPD_STACK SIGDIR < <(node -e '
  const j = JSON.parse(require("fs").readFileSync(0, "utf8"))[0] ?? {};
  const env = (j.Config?.Env ?? []).find((e) => e.startsWith("MANTLE_STACK_DIR=")) ?? "";
  const sig = (j.Mounts ?? []).find((m) => m.Destination === "/signal")?.Source ?? "";
  console.log(`${env.slice("MANTLE_STACK_DIR=".length) || "-"} ${sig || "-"}`);
' <<< "$UPD_JSON") || die "cannot read the updater's config"
[ "$UPD_STACK" = - ] && UPD_STACK=""
[ "$SIGDIR" = - ] && die "the updater on $SSH_ALIAS has no /signal mount"
STACK=${STACK:-$UPD_STACK}
[ -n "$STACK" ] || die "no stack dir: the updater has no MANTLE_STACK_DIR; pass --stack"
# Both reach a remote shell; keep them to plain path characters.
for p in "$STACK" "$SIGDIR"; do
  case "$p" in /*) ;; *) die "not an absolute path: $p" ;; esac
  case "$p" in *[!A-Za-z0-9._/-]*) die "unexpected characters in path: $p" ;; esac
done

field() { sed -n "s/.*\"$1\":\"\\{0,1\\}\\([^\",}]*\\).*/\\1/p" | head -1; }

# ── the settings pack (2h, 3d, --pack-only) ─────────────────────────────────
# The box's .env names its pack as MANTLE_EDITION_PACK=<name>@<tag>; the pack
# comes from a local checkout of mantle-<name> at that tag. Nothing named:
# the box's pack folder is left as it is.
PACK_SPEC=""; PACK_NAME=""; PACK_TAG=""; PACK_REPO=""; PACK_DIR=""
pack_check() {
  # A failed read is not "no pack": the roll would skip the pack in silence.
  PACK_SPEC=$(rsh "test -r '$STACK/.env' && sed -n 's/^MANTLE_EDITION_PACK=//p' '$STACK/.env' | tail -1") \
    || die "cannot read $STACK/.env on $SSH_ALIAS for MANTLE_EDITION_PACK. Nothing was changed."
  PACK_SPEC=$(printf '%s' "$PACK_SPEC" | tr -d "\r\"' ")
  if [ -z "$PACK_SPEC" ]; then
    echo "pack: none named in the box's .env (MANTLE_EDITION_PACK)"
    return 0
  fi
  case "$PACK_SPEC" in
    *[!A-Za-z0-9._@-]* | *@*@* | @* | *@) die "unexpected MANTLE_EDITION_PACK in the box's .env: $PACK_SPEC (want <name>@<tag>)" ;;
    *@*) ;;
    *) die "MANTLE_EDITION_PACK in the box's .env names no tag: $PACK_SPEC (want <name>@<tag>)" ;;
  esac
  PACK_NAME=${PACK_SPEC%@*}; PACK_TAG=${PACK_SPEC#*@}
  local packs common
  common=$(git -C "$ROOT" rev-parse --git-common-dir 2> /dev/null || echo "$ROOT/.git")
  case "$common" in /*) ;; *) common="$ROOT/$common" ;; esac
  packs=${ROLL_PACKS_DIR:-$(cd "$common/../.." && pwd)}
  PACK_REPO="$packs/mantle-$PACK_NAME"
  git -C "$PACK_REPO" rev-parse -q --verify "refs/tags/$PACK_TAG^{commit}" > /dev/null 2>&1 \
    || die "PACK MISSING: no tag $PACK_TAG in $PACK_REPO (git fetch --tags there, or set ROLL_PACKS_DIR). Nothing was changed."
  git -C "$PACK_REPO" cat-file -e "$PACK_TAG:pack.json" 2> /dev/null \
    || die "PACK MISSING: $PACK_REPO has no pack.json at $PACK_TAG. Nothing was changed."
  # The folder the app containers really mount at /edition-pack (as the
  # updater's /signal is read above), so the copy lands where they read.
  # A box on a release before the pack mount: MANTLE_DATA_DIR from .env.
  local data
  # shellcheck disable=SC2016  # JavaScript, not shell: nothing to expand
  PACK_DIR=$(rsh docker inspect mantle_web 2> /dev/null | node -e '
    const j = JSON.parse(require("fs").readFileSync(0, "utf8") || "[]")[0] ?? {};
    console.log((j.Mounts ?? []).find((m) => m.Destination === "/edition-pack")?.Source ?? "");
  ' 2> /dev/null || true)
  if [ -z "$PACK_DIR" ]; then
    data=$(rsh "sed -n 's/^MANTLE_DATA_DIR=//p' '$STACK/.env' | tail -1" 2> /dev/null || true)
    data=$(printf '%s' "$data" | tr -d "\r\"' ")
    data=${data:-./data}
    case "$data" in /*) ;; *) data="$STACK/${data#./}" ;; esac
    PACK_DIR="$data/edition-pack"
  fi
  case "$PACK_DIR" in /*) ;; *) die "not an absolute path: $PACK_DIR" ;; esac
  case "$PACK_DIR" in *[!A-Za-z0-9._/-]*) die "unexpected characters in the pack folder: $PACK_DIR" ;; esac
  # The pack's minVersion against the release this roll goes to: a pack too
  # new for the image would be refused at boot, its switches off.
  local min
  # shellcheck disable=SC2016  # JavaScript, not shell: nothing to expand
  min=$(git -C "$PACK_REPO" show "$PACK_TAG:pack.json" | node -e '
    const v = JSON.parse(require("fs").readFileSync(0, "utf8")).minVersion;
    console.log(typeof v === "string" ? v : "");
  ') || die "PACK BROKEN: pack.json at $PACK_TAG in $PACK_REPO is not JSON. Nothing was changed."
  if [ -n "$TAG" ] && [ -n "$min" ] && ! tag_at_or_past "$min" "$TAG"; then
    die "PACK TOO NEW: $PACK_SPEC needs $min, this roll goes to $TAG. Nothing was changed."
  fi
  [ -z "$TAG" ] && echo "pack: needs ${min:-any} or later; check box_status after the restart"
  echo "pack: $PACK_NAME@$PACK_TAG from $PACK_REPO, to $PACK_DIR"
}
# Copy the pack's folders in place: the folder is bind-mounted, so its
# contents change, never the folder itself. The tar is unpacked to a scratch
# folder first, so a broken stream leaves the old pack. The folder is
# root-owned (docker made it), hence the throwaway container.
pack_copy() {
  [ -n "$PACK_SPEC" ] || return 0
  local parts
  parts=$(git -C "$PACK_REPO" ls-tree --name-only "$PACK_TAG" | grep -E '^(pack\.json|manifest|prompts|brand)$' | tr '\n' ' ')
  echo "▶ pack: copying $PACK_SPEC ($parts)"
  # shellcheck disable=SC2086  # the parts are plain names, split on purpose
  git -C "$PACK_REPO" archive --format=tar "$PACK_TAG" -- $parts \
    | rsh "docker run --rm -i -v '$PACK_DIR:/p' alpine sh -c 'set -e; t=\$(mktemp -d); tar -x -C \"\$t\"; test -f \"\$t/pack.json\"; find /p -mindepth 1 -delete; cp -R \"\$t\"/. /p/'" \
    || die "PACK COPY FAILED: $PACK_SPEC may be partly in $PACK_DIR. Run scripts/roll.sh --pack-only for this box before any restart."
  echo "pack: $PACK_SPEC in place"
}

if [ -n "$PACK_ONLY" ]; then
  pack_check
  [ -n "$PACK_SPEC" ] || die "--pack-only: the box's .env names no pack (MANTLE_EDITION_PACK=<name>@<tag>)"
  pack_copy
  # The containers that mount the pack read it at boot.
  IDS=$(rsh "docker ps -q --filter volume=/edition-pack" | tr '\n' ' ')
  [ -n "${IDS// /}" ] || die "--pack-only: no running container mounts /edition-pack"
  echo "▶ restart: the containers that mount /edition-pack"
  # shellcheck disable=SC2086  # container ids, split on purpose
  rsh "docker restart $IDS" > /dev/null || die "restart failed: check the box (docker ps)"
  echo "✔ pack $PACK_SPEC copied and the app restarted; check box_status (editionPack: loaded, hash)"
  exit 0
fi

status_json() { rsh docker exec mantle_updater cat /signal/status.json 2>/dev/null || true; }

# counts: "<apps> <sandboxes> <app-db files>", each a whole number, or fail.
counts() {
  local out
  out=$(rsh 'sh -s' <<'EOF'
set -e
a=$(docker exec mantle_pg psql -U postgres -d postgres -Atc 'select count(*) from apps')
s=$(docker exec mantle_pg psql -U postgres -d postgres -Atc 'select count(*) from sandboxes')
f=$(docker exec mantle_web sh -c 'd="${APP_DB_DIR:-/data/app-dbs}"; if [ -d "$d" ]; then find "$d" -type f -name "*.sqlite" | wc -l; else echo 0; fi')
echo "$a $s $f"
EOF
  ) || return 1
  out=$(printf '%s' "$out" | tr -d '\r' | tr -s ' ')
  case "$out" in *[!0-9\ ]* | '') return 1 ;; esac
  [ "$(printf '%s\n' "$out" | wc -w | tr -d ' ')" = 3 ] || return 1
  printf '%s' "$out"
}

echo "===== $SSH_ALIAS → $TAG   (stack $STACK)"

# ── 1. preflight ─────────────────────────────────────────────────────────────
S0=$(status_json)
[ -n "$S0" ] || die "cannot read the updater status on $SSH_ALIAS"
echo "status before: $S0"
PHASE0=$(printf '%s' "$S0" | field phase)
case "$PHASE0" in
  pulling | rolling) die "an update is already running (phase $PHASE0); wait for it" ;;
  unconfigured) die "the updater is not configured: $(printf '%s' "$S0" | field error)" ;;
esac
if rsh "test -e '$SIGDIR/request.json'" 2>/dev/null; then
  die "a request.json is already waiting in $SIGDIR; not stacking a second one"
fi
OLD_STARTED=$(printf '%s' "$S0" | field started_at)
rsh "df -h '$STACK' | tail -1" || true

# ── 2. counts before ─────────────────────────────────────────────────────────
C0=$(counts) || die "could not count apps / sandboxes / app-db files (is the stack up?)"
read -r APPS0 SBX0 FILES0 <<< "$C0"
echo "before: apps=$APPS0 sandboxes=$SBX0 app-db files=$FILES0"

# ── 2a. workspaces: a box with clients is set up by hand first ─────────────
# From the workspaces switch (migration 0261) the grants alone decide
# who reads what. A brain that is NOT on workspaces because it has clients
# (an anchor, no Admin workspace, and client logins or client-level items)
# is left on its levels by 0261, but the code of that release
# reads no level: its members, clients and assistants would read nothing.
# So a roll to v$WS_SWITCH_FLOOR or later (`latest` and any tag that is not
# a release version count as later) is refused on such a box until its
# workspaces are set up by hand. "No Admin workspace" is the release's own
# test (mantle_ws_skip_reason: no workspace with bridge_key 'admin'). Plain
# SQL on the box's CURRENT schema, from v0.239.35 on (no workspaces table
# there, no mantle_ws_skip_reason): SELECT only, digits only. The updater
# runs the same SQL (infra/updater/updater.sh, ws_switch_refusal); a test
# pins the two copies equal (packages/db/src/ws-switch-preflight.db.test.ts).
# WS_SWITCH_FLOOR is a lower bound for the release that carries the switch
# (the next one after v0.239.89): a release between it and the real one is
# refused too on such a box, which only stops a roll that was safe.
WS_SWITCH_FLOOR=0.239.90
# 0 when <tag> (the second argument) is at or past release <floor> (the
# first), or not a release version.
tag_at_or_past() {
  local f=$1 v=${2#v} x y i
  case "$v" in *.*.*.* | *[!0-9.]* | .* | *. | *..*) return 0 ;; *.*.*) ;; *) return 0 ;; esac
  for i in 1 2 3; do
    x=${v%%.*}; y=${f%%.*}
    [ "$x" -lt "$y" ] && return 1
    [ "$x" -gt "$y" ] && return 0
    v=${v#*.}; f=${f#*.}
  done
  return 0
}
# 0 when <tag> is at or past the switch release, or not a release version.
crosses_ws_switch() { tag_at_or_past "$WS_SWITCH_FLOOR" "$1"; }
ws_switch_sql() {
  cat <<'WS_SWITCH_SQL'
with brain as (
  select u.id from auth.users u where u.is_owner order by u.created_at limit 1
), s as (
  select
    (select count(*) from brain) as anchored,
    case when to_regclass('public.workspaces') is null then 0
         else (xpath('/row/n/text()', query_to_xml(format(
           'select count(*) as n from public.workspaces w where w.owner_id = %L and to_jsonb(w)->>%L = %L',
           (select b.id from brain b), 'bridge_key', 'admin'), false, true, '')))[1]::text::bigint
    end as admin_ws,
    (select count(*) from auth.users u where to_jsonb(u)->>'role' = 'client') as clients,
    (select count(*) from public.nodes n
      where n.owner_id = (select b.id from brain b)
        and (n.audience::text = 'client' or n.inherited_level::text = 'client'
             or n.embedded_level::text = 'client')) as client_items
)
select case when anchored = 1 and admin_ws = 0 and (clients > 0 or client_items > 0)
            then 1 else 0 end,
       clients, client_items
  from s;
WS_SWITCH_SQL
}
if crosses_ws_switch "$TAG"; then
  WS=$(ws_switch_sql | rsh "docker exec -i mantle_pg psql -U postgres -d postgres -v ON_ERROR_STOP=1 -At -F ' '") ||
    die "could not check whether this box is on workspaces"
  WS=$(printf '%s' "$WS" | tr -d '\r' | tr -s ' ')
  case "$WS" in *[!0-9\ ]* | '') die "unexpected workspaces check: $WS" ;; esac
  read -r WS_REFUSE WS_CLIENTS WS_CLIENT_ITEMS <<< "$WS"
  if [ "$WS_REFUSE" = 1 ]; then
    die "this box has clients and is not on workspaces yet ($WS_CLIENTS client login(s), $WS_CLIENT_ITEMS client-level item(s)). From v$WS_SWITCH_FLOOR the grants alone decide reads, so its members, clients and assistants would read nothing after this roll. Set up workspaces by hand first (plan 21.9), then roll."
  fi
  echo "workspaces: nothing stops the switch here (client logins: $WS_CLIENTS, client-level items: $WS_CLIENT_ITEMS)"
else
  echo "workspaces: $TAG is before the switch (v$WS_SWITCH_FLOOR); not checked"
fi

# ── 2b. Recall: no page-built (v1) map may be left ──────────────────────────
# From Recall R5 (migration 0209) a page-built map is not served, and 0209
# deletes it. Its slug must first be retired by hand on a release that still
# has the v1 code (docs/update-prod.md, "Rolling to the Recall R5 release"),
# or every agent and skill that remembers it loses it silently. So a box that
# still has one is refused. A box before Recall v2 has no node_id column: all
# of its maps are page-built. ROLL_ALLOW_V1_RECALL=1 overrides, for a map the
# owner agreed may go (or a roll to a tag before R5).
V1=$(rsh 'sh -s' <<'EOF'
set -e
q() { docker exec -i mantle_pg psql -U postgres -d postgres -v ON_ERROR_STOP=1 -At -c "$1"; }
if [ "$(q "select to_regclass('public.recall_maps') is not null")" != t ]; then exit 0; fi
if [ "$(q "select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'recall_maps' and column_name = 'node_id'")" = 1 ]; then
  q "select coalesce(string_agg(slug, ' ' order by slug), '') from recall_maps where node_id is null"
else
  q "select coalesce(string_agg(slug, ' ' order by slug), '') from recall_maps"
fi
EOF
) || die "could not check for page-built Recall maps"
V1=$(printf '%s' "$V1" | tr -d '\r')
if [ -n "$V1" ]; then
  if [ "${ROLL_ALLOW_V1_RECALL:-}" = 1 ]; then
    echo "recall: page-built map(s) left, allowed by ROLL_ALLOW_V1_RECALL=1: $V1"
  else
    die "page-built Recall map(s) still on this box: $V1. Retire them first (untag the root on the current release, then move the slug onto the native map; docs/update-prod.md), or set ROLL_ALLOW_V1_RECALL=1 if the owner agreed they may go."
  fi
else
  echo "recall: no page-built maps"
fi

# ── 2c. connectors by level: what the roll opens ────────────────────────────
# A connector's level decides who may use its tools,
# and a tool without the admin's read-only mark can change data: on a
# connector already below admin (set for the team assistant in chat) every
# unmarked tool becomes callable as a write by members' apps and MCP the
# moment the box rolls. Counted here in plain SQL (the box's current image
# may not have the connector-levels script yet), numbers only, read only.
# The roll stops while any such write would open, unless the operator passed
# --ack-connector-writes after an admin looked (mark the tools read-only,
# disable them, or raise the connector to admin level first).
# Only the roll that CROSSES into connectors by level counts (M3 audit): a
# box whose database already has apps.author_level (migration 0235, shipped
# with connectors by level) is past it, so its later rolls open nothing new
# and need no acknowledgement. SELECT only, digits only.
CW=$(rsh 'sh -s' <<'EOF'
set -e
q() { docker exec -i mantle_pg psql -U postgres -d postgres -v ON_ERROR_STOP=1 -At -F ' ' -c "$1"; }
if [ "$(q "select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'tools' and column_name = 'external_access'")" != 1 ]; then
  echo "0 0 0 0"; exit 0
fi
if [ "$(q "select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'apps' and column_name = 'author_level'")" = 1 ]; then
  echo "1 0 0 0"; exit 0
fi
q "with g as (
     select slug from tool_groups
      where integration ? 'mcp' and enabled and audience <> 'admin'),
   w as (
     select t.slug from tools t join g on g.slug = t.handler->>'group'
      where t.handler->>'kind' = 'mcp' and t.enabled and not t.requires_confirm
        and t.external_access is null)
   select 0, (select count(*) from g), (select count(*) from w),
          (select count(*) from apps a join nodes n on n.id = a.node_id
            where (n.audience <> 'admin' or n.inherited_level is not null)
              and exists (select 1 from w where a.manifest->'toolSlugs' ? w.slug))"
EOF
) || die "could not count the connectors below admin"
CW=$(printf '%s' "$CW" | tr -d '\r' | tr -s ' ')
case "$CW" in *[!0-9\ ]* | '') die "unexpected connector count: $CW" ;; esac
read -r PAST OPEN_GROUPS OPEN_WRITES APPS_OPENING <<< "$CW"
[ "$PAST" = 1 ] && echo "connectors: this box already has connectors by level; nothing new opens"
echo "connectors below admin: $OPEN_GROUPS, unmarked (write) tools in them: $OPEN_WRITES, apps below admin declaring one: $APPS_OPENING"
if [ "$OPEN_WRITES" -gt 0 ] || [ "$APPS_OPENING" -gt 0 ]; then
  if [ -n "$ACK_CONNECTOR_WRITES" ]; then
    echo "connectors: write tools open after this roll, acknowledged by --ack-connector-writes"
  else
    die "this roll opens $OPEN_WRITES connector write tool(s) to members, clients or apps ($APPS_OPENING app(s) below admin declare one). Have an admin mark them read-only, disable them, or raise their connector to admin level; or pass --ack-connector-writes if Jason agreed."
  fi
fi

# ── 2c (2). run-time schema SQL that rows-only breaks ─────────────────────
# A member's, client's or contact's write runs rows
# only: CREATE TABLE / CREATE INDEX IF NOT EXISTS on an object that exists is
# a no-op, but any other create, ALTER, DROP, PRAGMA, transaction control,
# VACUUM, REINDEX or ANALYZE run through host.db.exec is refused for them.
# Counted on the live published apps' source text: total, below admin (what
# members, clients or contacts run), with a live share link. Same boundary
# rule as above: only the roll that crosses into it. SELECT only, digits
# only; --app-ddl-ids prints the ids of those below admin for a follow-up.
# A LOWER BOUND: it matches only a literal `host.db.exec(` with the SQL
# written right there. An app that aliases the bridge (`const exec =
# host.db.exec`), builds the SQL in a variable, or wraps it in its own
# helper is not counted; read such an app's source when it matters.
# Apps must declare their schema (app_db_schema_set) instead.
# The remote script is read into a variable first: its regex holds an
# unbalanced parenthesis, which a heredoc inside $( ) cannot carry on older
# bash.
IFS= read -r -d '' DDL_SCRIPT <<'EOF' || true
set -e
q() { docker exec -i mantle_pg psql -U postgres -d postgres -v ON_ERROR_STOP=1 -At -F ' ' -c "$1"; }
if [ "$(q "select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'apps' and column_name = 'author_level'")" = 1 ]; then
  echo "1 0 0 0"; exit 0
fi
BREAKS="a.source_text ~* 'host\.db\.exec\s*\(\s*.\s*(alter|drop|pragma|begin|commit|end|rollback|savepoint|release|vacuum|reindex|analyze|create\s+(?!(unique\s+)?(table|index)\s+if\s+not\s+exists))'"
LIVE="(a.published_build->>'ok')::boolean is true"
BELOW="(n.audience <> 'admin' or n.inherited_level is not null)"
if [ -n "$APP_DDL_IDS" ]; then
  q "select n.id from apps a join nodes n on n.id = a.node_id where $LIVE and $BELOW and $BREAKS order by n.id"
  exit 0
fi
q "select 0,
     count(*),
     count(*) filter (where $BELOW),
     count(*) filter (where exists (select 1 from shares s where s.node_id = n.id and s.revoked_at is null))
   from apps a join nodes n on n.id = a.node_id where $LIVE and $BREAKS"
EOF
DDL=$(printf '%s' "$DDL_SCRIPT" | rsh "APP_DDL_IDS='$APP_DDL_IDS' sh -s") ||
  die "could not count the apps with run-time schema SQL"
DDL=$(printf '%s' "$DDL" | tr -d '\r')
if [ -n "$APP_DDL_IDS" ]; then
  case "$DDL" in *[!0-9a-f$'\n'-]*) die "unexpected app id list" ;; esac
  printf 'apps below admin whose run-time schema SQL breaks after this roll:\n%s\n' "${DDL:-(none)}"
  exit 0
fi
DDL=$(printf '%s' "$DDL" | tr -s ' ')
case "$DDL" in *[!0-9\ ]* | '') die "unexpected app DDL count: $DDL" ;; esac
read -r DDL_PAST DDL_TOTAL DDL_BELOW DDL_SHARED <<< "$DDL"
[ "$DDL_PAST" = 1 ] && echo "app schema SQL: this box already runs rows only below admin"
echo "live apps with run-time schema SQL: $DDL_TOTAL, below admin: $DDL_BELOW, with a live share link: $DDL_SHARED"
if [ "$DDL_BELOW" -gt 0 ] || [ "$DDL_SHARED" -gt 0 ]; then
  if [ -n "$ACK_APP_DDL" ]; then
    echo "app schema SQL: acknowledged by --ack-app-ddl"
  else
    die "$DDL_BELOW live app(s) below admin ($DDL_SHARED with a share link) run schema SQL through host.db.exec that members, clients and contacts can no longer run. Declare their schema (app_db_schema_set) first, list them with --app-ddl-ids, or pass --ack-app-ddl if Jason agreed."
  fi
fi

# ── 2d. the checks' floor: both checks on before the pre-checks go ────────
# From the release that ships the migration named *_check_mode_floor.sql
# the database's actor and edit checks are a tool write's only item check
# (docs/actors.md, "Checks and modes"), and that release's migrate raises a
# check below on that no recorded lowering covers (docs/update-prod.md,
# "The checks' floor"). A
# roll is never how a box's checks change: a box below on is refused unless
# its stack .env says MANTLE_CHECK_FLOOR=keep (kept below on on purpose: its
# migrate leaves it and records why), or the TARGET release does not ship
# the floor. No release number is written here: whether the target ships it
# is read from the target's own tree (its tag in this checkout, or
# ROLL_RELEASE_GIT's), the migration file by its name. A target this
# checkout cannot tell (`latest`, a tag not fetched) counts as shipping it.
# CHECK_FLOOR_NOT_BEFORE only skips the question for a release older than
# any that could ship it (the floor was written on v0.300.81). The modes are
# plain SQL on the box's CURRENT schema (a box before 0280 has no
# mantle_check_box_mode: both off), words only; the updater asks the same
# SQL (infra/updater/updater.sh, check_floor_refusal), pinned equal by
# packages/db/src/check-floor-preflight.db.test.ts.
CHECK_FLOOR_NOT_BEFORE=0.300.82
check_modes_sql() {
  cat <<'CHECK_MODES_SQL'
select case when to_regprocedure('public.mantle_check_box_mode(text)') is null then 'off off'
            else (xpath('/row/m/text()', query_to_xml(
              'select public.mantle_check_box_mode(''actor_check'') || '' '' || '
              || 'public.mantle_check_box_mode(''edit_check'') as m', false, true, '')))[1]::text
       end;
CHECK_MODES_SQL
}
# migration_in_release <tag> <name end>: yes when release <tag>'s tree holds
# a migration whose file name ends so, no when it does not, unknown when this
# checkout has no such tag.
migration_in_release() {
  local git_dir=${ROLL_RELEASE_GIT:-$ROOT} ref names
  for ref in "refs/tags/v${1#v}" "refs/tags/$1"; do
    git -C "$git_dir" rev-parse -q --verify "$ref^{commit}" > /dev/null 2>&1 || continue
    names=$(git -C "$git_dir" ls-tree --name-only "$ref" packages/db/migrations/ 2> /dev/null) || {
      echo unknown
      return 0
    }
    case "$names" in
      *"$2"*) echo yes ;;
      *) echo no ;;
    esac
    return 0
  done
  echo unknown
}
# floor_in_release <tag>: the checks' floor's migration in release <tag>.
floor_in_release() { migration_in_release "$1" _check_mode_floor.sql; }
if tag_at_or_past "$CHECK_FLOOR_NOT_BEFORE" "$TAG"; then
  CF=$(check_modes_sql | rsh "docker exec -i mantle_pg psql -U postgres -d postgres -v ON_ERROR_STOP=1 -At") ||
    die "could not read this box's check modes"
  CF=$(printf '%s' "$CF" | tr -d '\r' | tr -s ' ')
  case "$CF" in off\ off | off\ warn | off\ on | warn\ off | warn\ warn | warn\ on | on\ off | on\ warn | on\ on) ;;
    *) die "unexpected check modes: $CF" ;; esac
  read -r CF_ACTOR CF_EDIT <<< "$CF"
  CF_KEEP=$(rsh "sed -n 's/^MANTLE_CHECK_FLOOR=//p' '$STACK/.env' 2>/dev/null | tail -1" || true)
  CF_KEEP=$(printf '%s' "$CF_KEEP" | tr -d '\r"'"'"' ' | tr '[:upper:]' '[:lower:]')
  echo "checks: actor $CF_ACTOR, edit $CF_EDIT (MANTLE_CHECK_FLOOR: ${CF_KEEP:-raise})"
  if [ "$CF_ACTOR" != on ] || [ "$CF_EDIT" != on ]; then
    if [ "$CF_KEEP" = keep ]; then
      echo "checks: below on, kept on purpose (MANTLE_CHECK_FLOOR=keep in $STACK/.env): the roll's migrate leaves them and records why"
    else
      CF_SHIPS=$(floor_in_release "$TAG")
      CF_HOW="Turn them on first (docs/edit-check.md: select mantle_set_actor_check('on'); select mantle_set_edit_check('on');), or keep this box below on on purpose: MANTLE_CHECK_FLOOR=keep and MANTLE_CHECK_FLOOR_REASON in its .env (docs/update-prod.md, \"Keep one box below on, on purpose\")."
      case "$CF_SHIPS" in
        no) echo "checks: below on, and $TAG does not ship the checks' floor (no *_check_mode_floor.sql in its tree): not refused" ;;
        yes) die "this box's checks are not both on (actor $CF_ACTOR, edit $CF_EDIT), and $TAG ships the checks' floor: the tools' item pre-checks are gone there and the roll's migrate would raise them. $CF_HOW" ;;
        *) die "this box's checks are not both on (actor $CF_ACTOR, edit $CF_EDIT), and this checkout cannot tell whether $TAG ships the checks' floor (no such tag here: git fetch --tags), so it counts as shipping it. $CF_HOW" ;;
      esac
    fi
  fi
else
  echo "checks: $TAG is older than any release with the checks' floor (v$CHECK_FLOOR_NOT_BEFORE); not checked"
fi

# ── 2e. no Admin seat without role admin before 0330 ─────────────────────
# From migration 0330 (the role follows Admin membership) the seat alone
# makes an Admin user, so its migrate refuses (42501) while any login holds
# an Admin seat without role admin, a disabled one and a former client
# too: each would become an Admin user. A refused migrate leaves the site
# down (every service waits on mantle_migrate) until the old tag is pinned
# back (docs/update-prod.md, "Going up to 0330"). So the roll is refused
# first, with the count and the repair. Whether the target ships 0330 is
# read from its own tree, as 2d; a target this checkout cannot tell counts
# as shipping it. The count is plain SQL on the box's CURRENT schema, 0 once
# 0330 is in (its guard function there: that migrate never runs again) or
# before the workspace tables; the updater asks the same SQL
# (infra/updater/updater.sh, s8b_seat_refusal), pinned equal and against
# 0330's own count by packages/db/src/s8b-seat-preflight.db.test.ts.
# S8B_SEAT_NOT_BEFORE only skips the question for a release older than any
# that could ship 0330 (main was v0.300.137 when it was written). A number
# only comes back over ssh.
S8B_SEAT_NOT_BEFORE=0.300.138
S8B_MIGRATION=_s8b_role_follows_membership.sql
s8b_seat_sql() {
  cat <<'S8B_SEAT_SQL'
select case when to_regprocedure('public.mantle_login_role_guard()') is not null then 0
            when to_regclass('public.workspace_users') is null then 0
            else (xpath('/row/n/text()', query_to_xml(
              'select count(*) as n from auth.users l '
              || 'where not coalesce(l.role = ''admin'', false) and exists ('
              || 'select 1 from public.workspaces w '
              || 'join public.workspace_users u on u.workspace_id = w.id and u.login_id = l.id '
              || 'join auth.users o on o.id = w.owner_id and o.is_owner '
              || 'where w.is_admin and w.archived_at is null)', false, true, '')))[1]::text::bigint
       end;
S8B_SEAT_SQL
}
if tag_at_or_past "$S8B_SEAT_NOT_BEFORE" "$TAG"; then
  SEAT=$(s8b_seat_sql | rsh "docker exec -i mantle_pg psql -U postgres -d postgres -v ON_ERROR_STOP=1 -At") ||
    die "could not count this box's Admin seats without role admin"
  SEAT=$(printf '%s' "$SEAT" | tr -d '\r ')
  case "$SEAT" in '' | *[!0-9]*) die "unexpected Admin seat count: $SEAT" ;; esac
  echo "admin seats without role admin: $SEAT"
  if [ "$SEAT" -gt 0 ]; then
    S8B_HOW="Take each out of Admin first (the Admin workspace's users, or mantle_ws_remove_user), then roll again. Only a login that should be an Admin user gets role admin instead (the Users screen's promotion): that makes it an Admin user. docs/update-prod.md, \"Going up to 0330\"."
    case "$(migration_in_release "$TAG" "$S8B_MIGRATION")" in
      no) echo "admin seats: $TAG does not ship 0330 (no *$S8B_MIGRATION in its tree): not refused" ;;
      yes) die "$SEAT login(s) on this box hold an Admin seat without role admin, and $TAG ships 0330 (the role follows Admin membership): its migrate refuses them, and a refused migrate leaves the site down until the old tag is pinned back. $S8B_HOW" ;;
      *) die "$SEAT login(s) on this box hold an Admin seat without role admin, and this checkout cannot tell whether $TAG ships 0330 (no such tag here: git fetch --tags), so it counts as shipping it. $S8B_HOW" ;;
    esac
  fi
else
  echo "admin seats: $TAG is older than any release with 0330 (v$S8B_SEAT_NOT_BEFORE); not checked"
fi

# ── 2f. the parser service: a compose the roll will not refresh ─────────
# From the release that adds the parser service (docker-compose.yml defines
# `container_name: mantle_parser`) the brain reads every file through it.
# The updater refreshes a pristine box compose to the release's in the same
# roll; a compose with local edits, or with no baseline
# (docker-compose.yml.release, from scripts/compose-adopt.sh), is left as it
# is. The FIRST roll to that release is run by the box's CURRENT updater, a
# release before the parser, which does not refuse that (the new updater
# does, parser_compose_refusal): it would bring up a brain that reads no
# file and report success. So this checkout refuses it here, before the
# backup and the request, unless the box's compose already defines the
# parser. Pristine is the updater's own test (the compose equals its
# baseline, what stack.json's compose_sha and baseline_sha record), read live
# on the box. Whether the target ships the parser is read from its own tree
# (its docker-compose.yml), as 2d; a target this checkout cannot tell counts
# as shipping it. PARSER_NOT_BEFORE only skips the question for a release
# older than any that could ship it (main was v0.400.13 when it was written).
PARSER_NOT_BEFORE=0.400.14
# The parser's own line in a compose file; a commented-out one is not it.
PARSER_LINE_RE='^[[:space:]]*container_name:[[:space:]]*mantle_parser[[:space:]]*$'
# compose_line_in_release <tag> <line regex>: yes when release <tag>'s
# docker-compose.yml has a line that matches, no when it has none, unknown
# when this checkout has no such tag.
# The file is read whole into a variable first: `git show | grep -q` under
# pipefail answered "no" at random, as grep -q stops at the line and git show
# then dies of SIGPIPE on a compose past a pipe buffer. A here-string is no
# pipe.
compose_line_in_release() {
  local git_dir=${ROLL_RELEASE_GIT:-$ROOT} ref compose
  for ref in "refs/tags/v${1#v}" "refs/tags/$1"; do
    git -C "$git_dir" rev-parse -q --verify "$ref^{commit}" > /dev/null 2>&1 || continue
    compose=$(git -C "$git_dir" show "$ref:docker-compose.yml" 2> /dev/null) || compose=
    if grep -qE "$2" <<< "$compose"; then
      echo yes
    else
      echo no
    fi
    return 0
  done
  echo unknown
}
# parser_in_release <tag>: whether release <tag>'s docker-compose.yml defines
# the parser.
parser_in_release() { compose_line_in_release "$1" "$PARSER_LINE_RE"; }
# release_file <tag> <file>: release <tag>'s <file>; this checkout's own
# when it has no such tag.
release_file() {
  local git_dir=${ROLL_RELEASE_GIT:-$ROOT} ref
  for ref in "refs/tags/v${1#v}" "refs/tags/$1"; do
    git -C "$git_dir" rev-parse -q --verify "$ref^{commit}" > /dev/null 2>&1 || continue
    git -C "$git_dir" show "$ref:$2"
    return
  done
  cat "$git_dir/$2"
}
PARSER_SHIPS=before
if tag_at_or_past "$PARSER_NOT_BEFORE" "$TAG"; then
  PARSER_SHIPS=$(parser_in_release "$TAG")
fi
case "$PARSER_SHIPS" in
  before) echo "parser: $TAG is older than any release with the parser service (v$PARSER_NOT_BEFORE); not checked" ;;
  no) echo "parser: $TAG does not ship the parser service (its docker-compose.yml does not define it); not checked" ;;
  *)
    PC=$(rsh "cd '$STACK' && if grep -qE '$PARSER_LINE_RE' docker-compose.yml 2>/dev/null; then echo has; elif [ ! -f docker-compose.yml ] || [ ! -f docker-compose.yml.release ]; then echo no-baseline; elif cmp -s docker-compose.yml docker-compose.yml.release; then echo pristine; else echo modified; fi") ||
      die "could not read this box's docker-compose.yml"
    PC=$(printf '%s' "$PC" | tr -d '\r ')
    PARSER_HOW="Move the local edits to docker-compose.override.yml and run scripts/compose-adopt.sh --apply on the box (docs/update-prod.md, \"Rolling to the parser service\"), then roll again."
    if [ "$PARSER_SHIPS" = yes ]; then
      PARSER_WHY="$TAG ships the parser service"
    else
      PARSER_WHY="this checkout cannot tell whether $TAG ships the parser service (no such tag here: git fetch --tags), so it counts as shipping it"
    fi
    case "$PC" in
      has) echo "parser: this box's docker-compose.yml defines the parser service" ;;
      pristine) echo "parser: this box's docker-compose.yml is the release's (pristine): the roll refreshes it to one with the parser service" ;;
      no-baseline) die "this box's docker-compose.yml has no baseline (docker-compose.yml.release), so the roll will not refresh it, and it does not define the parser service; $PARSER_WHY. The box's current updater would roll on and bring up a brain that reads no file. $PARSER_HOW" ;;
      modified) die "this box's docker-compose.yml has local edits, so the roll will not refresh it, and it does not define the parser service; $PARSER_WHY. The box's current updater would roll on and bring up a brain that reads no file. $PARSER_HOW" ;;
      *) die "unexpected compose check: $PC" ;;
    esac

    # Disk. The parser image is 2.70 GB and the server image 1.84 GB, and the
    # first roll to the parser release pulls the server image whole again,
    # while the old images stay until the updater prunes them: a box short of
    # space fails mid-pull. Read on the box, before anything changes.
    MIN_FREE_GB=${ROLL_MIN_FREE_GB:-8}
    case "$MIN_FREE_GB" in '' | *[!0-9]*) die "ROLL_MIN_FREE_GB must be a whole number of GB (got: $MIN_FREE_GB)" ;; esac
    FREE_KB=$(rsh 'sh -s' <<'EOF'
d=$(docker info -f '{{.DockerRootDir}}' 2>/dev/null) || d=""
[ -n "$d" ] || d=/var/lib/docker
df -Pk "$d" | awk 'NR == 2 { print $4 }'
EOF
    ) || die "could not read the free space on this box's Docker filesystem"
    FREE_KB=$(printf '%s' "$FREE_KB" | tr -d '\r ')
    case "$FREE_KB" in '' | *[!0-9]*) die "unexpected free-space answer from the box: $FREE_KB" ;; esac
    if [ "$FREE_KB" -lt $((MIN_FREE_GB * 1024 * 1024)) ]; then
      die "this box's Docker filesystem has $((FREE_KB / 1024 / 1024)) GB free, under the $MIN_FREE_GB GB a roll to $TAG needs (the parser image is 2.70 GB, the server image 1.84 GB, and the first roll to the parser release pulls the server image whole). Free space on the box (docker image prune, old backups), then roll again (docs/update-prod.md, \"Rolling to the parser service\"). ROLL_MIN_FREE_GB sets another threshold."
    fi
    echo "disk: $((FREE_KB / 1024 / 1024)) GB free on the Docker filesystem (a roll to $TAG needs $MIN_FREE_GB)"

    # The release's compose with this box's own files. The roll refreshes
    # docker-compose.yml (and docker-compose.core.yml) to the release's but
    # keeps docker-compose.override.yml and .env: an override that names a
    # service the release no longer has (tika, media) or a setting the new
    # compose requires and .env lacks makes every compose command on the box
    # fail AFTER the roll changed things. So the release's files are copied
    # to a temp dir on the box and loaded there with the box's own, exactly
    # as compose will, before anything changes.
    if [ "$PARSER_SHIPS" = yes ]; then
      CC_FROM="$TAG"
    else
      CC_FROM="this checkout (no tag $TAG here)"
    fi
    CC_TMP=$(rsh 'mktemp -d "${TMPDIR:-/tmp}/mantle-roll-compose.XXXXXX"') || die "could not make a temp dir on the box for the compose check"
    CC_TMP=$(printf '%s' "$CC_TMP" | tr -d '\r')
    case "$CC_TMP" in /*/mantle-roll-compose.*) ;; *) die "unexpected temp dir from the box: $CC_TMP" ;; esac
    case "$CC_TMP" in *[!A-Za-z0-9._/-]*) die "unexpected characters in the box's temp dir: $CC_TMP" ;; esac
    cc_clean() {
      rsh "rm -f '$CC_TMP/docker-compose.yml' '$CC_TMP/docker-compose.core.yml' && rmdir '$CC_TMP'" > /dev/null 2>&1 \
        || echo "⚠ compose check: could not remove $CC_TMP on the box (remove it by hand)" >&2
    }
    CC_FILES="-f '$CC_TMP/docker-compose.yml'"
    if ! release_file "$TAG" docker-compose.yml | rsh "cat > '$CC_TMP/docker-compose.yml'"; then
      cc_clean
      die "could not copy the release's docker-compose.yml to the box for the compose check"
    fi
    # A core box's core file: the release's only when the box's is pristine
    # (equal to its baseline, the updater's own rule); one with local edits
    # stays, so its own is loaded.
    if rsh "grep -q '^COMPOSE_FILE=.*docker-compose.core.yml' '$STACK/.env'" 2> /dev/null; then
      if rsh "cd '$STACK' && [ -f docker-compose.core.yml.release ] && cmp -s docker-compose.core.yml docker-compose.core.yml.release" 2> /dev/null; then
        if ! release_file "$TAG" docker-compose.core.yml | rsh "cat > '$CC_TMP/docker-compose.core.yml'"; then
          cc_clean
          die "could not copy the release's docker-compose.core.yml to the box for the compose check"
        fi
        CC_FILES="$CC_FILES -f '$CC_TMP/docker-compose.core.yml'"
      else
        CC_FILES="$CC_FILES -f '$STACK/docker-compose.core.yml'"
      fi
    fi
    # The override only when .env sets no COMPOSE_FILE: compose does not load
    # it on its own then.
    CC_RC=0
    CC_CMD="cd '$STACK' && if [ -f docker-compose.override.yml ] && ! grep -q '^COMPOSE_FILE=' .env 2>/dev/null; then o='-f docker-compose.override.yml'; else o=''; fi && docker compose --project-directory '$STACK' --env-file .env $CC_FILES \$o config"
    CC_OUT=$(rsh "$CC_CMD -q 2>&1") || CC_RC=$?
    # The Postgres image the box runs after the roll, read with the same files.
    PG_IMG=""
    [ "$CC_RC" -ne 0 ] || PG_IMG=$(rsh "$CC_CMD --images postgres 2>/dev/null") || PG_IMG=""
    cc_clean
    if [ "$CC_RC" -ne 0 ]; then
      printf '%s\n' "$CC_OUT" | sed 's/^/    /' >&2
      die "the release's compose (from $CC_FROM) does not load with this box's docker-compose.override.yml and .env (docker compose config, above), so every compose command would fail after the roll. Fix the override (a service the release no longer has, such as tika or media, must go from it) or .env, then roll again."
    fi
    echo "compose: the release's compose (from $CC_FROM) loads with this box's override and .env"

    # Postgres stays on a pinned image. The release compose pins pgvector by
    # digest, so every box runs the same Postgres on the same glibc. A box that
    # names its own tag (an image: in the override, or POSTGRES_IMAGE_TAG in
    # .env) floats with the registry: on 2026-12-08 pg18 moved from glibc 2.36
    # to 2.41, and 4 boxes came back with text indexes sorted by other rules
    # than their data (collation version mismatch).
    PG_IMG=$(printf '%s' "$PG_IMG" | tr -d '\r' | head -1)
    case "$PG_IMG" in
      *@sha256:*) echo "postgres: pinned image (${PG_IMG%%@*}, by digest)" ;;
      '') die "could not read the Postgres image this box would run (docker compose config --images postgres)" ;;
      *) die "postgres: this box would run $PG_IMG, a tag with no digest, so its Postgres can change under it on any roll (glibc, and so the sort order of every text index). Take the image: line for postgres out of docker-compose.override.yml and POSTGRES_IMAGE_TAG out of .env, so the release's pinned image applies, then roll again." ;;
    esac ;;
esac

# ── 2g. the images exist ────────────────────────────────────────────────────
# The updater pulls <ns>/mantle-server:<tag> (and mantle-parser:<tag> for a
# release with the parser) only after the backup and the request; a tag
# whose images CI has not pushed yet fails there. Asked of the registry from
# the box (its own credentials), before anything changes.
IMG_NS=$(rsh "sed -n 's/^MANTLE_IMAGE_NAMESPACE=//p' '$STACK/.env' | tail -1" 2> /dev/null || true)
IMG_NS=$(printf '%s' "$IMG_NS" | tr -d "\r\"' ")
IMG_NS=${IMG_NS:-titanwest}
case "$IMG_NS" in *[!A-Za-z0-9._/:-]*) die "unexpected MANTLE_IMAGE_NAMESPACE in the box's .env: $IMG_NS" ;; esac
IMAGES="$IMG_NS/mantle-server:$TAG"
case "$PARSER_SHIPS" in before | no) ;; *) IMAGES="$IMAGES $IMG_NS/mantle-parser:$TAG" ;; esac
for img in $IMAGES; do
  rsh "docker manifest inspect '$img' > /dev/null 2>&1" \
    || die "IMAGE MISSING: $img is not in the registry (docker manifest inspect, on the box). Nothing was requested: wait for the release's images, then roll again."
  echo "image: $img"
done

# ── 2h. the settings pack: named, and at hand ───────────────────────────────
pack_check

# ── 2i. a Control Center of before its move to an EE switch ─────────────────
# Up to v0.804.25 a box is a Control Center by MANTLE_IS_CONTROL_CENTER=on
# in its .env. From the release that moves the Control Center's own half out
# of base (docs/editions.md, "The Control Center"; owner, 2026-12-16)
# nothing reads that key: a base image brings such a box up with no Fleet
# screen, no control tools and no control service. Its rows stay. So a box
# whose .env has the key on is refused a target whose docker-compose.yml no
# longer hands the key to the containers. Whether the target does is read
# from its own tree, as 2f, so no release number decides here; a target this
# checkout cannot tell counts as one that does not. The way on for such a
# box: a release with the Control Center back in base as an Enterprise
# Edition feature (packages/config/src/edition.ts registers
# control-center), MANTLE_EDITION_FEATURES=control-center=on in its .env,
# and the old line out of it: with no such line, nothing is asked. The
# .env is readable here (2h read it). One check, of this script only: the
# box's own updater (the in-app Update button) does not ask it.
CC_KEY_LINE_RE='^[[:space:]]*MANTLE_IS_CONTROL_CENTER:'
CC_OLD=$(rsh "sed -n 's/^MANTLE_IS_CONTROL_CENTER=//p' '$STACK/.env' | tail -1") \
  || die "cannot read $STACK/.env on $SSH_ALIAS for MANTLE_IS_CONTROL_CENTER. Nothing was changed."
CC_OLD=$(printf '%s' "$CC_OLD" | tr -d '\r"'"'"' ' | tr '[:upper:]' '[:lower:]')
case "$CC_OLD" in
  1 | true | yes | on)
    CC_HOW="Nothing was changed. To keep this box a Control Center, set MANTLE_EDITION_FEATURES=control-center=on in its .env, take the MANTLE_IS_CONTROL_CENTER line out, and roll it to a release whose packages/config/src/edition.ts registers control-center (docs/editions.md, \"The Control Center\")."
    case "$(compose_line_in_release "$TAG" "$CC_KEY_LINE_RE")" in
      yes) echo "control center: this box is one (MANTLE_IS_CONTROL_CENTER=on in its .env), and $TAG reads that key" ;;
      no) die "CONTROL CENTER: this box is one (MANTLE_IS_CONTROL_CENTER=on in $STACK/.env), and $TAG no longer reads that key: the Control Center is now an Enterprise Edition switch, so this roll would bring the box up with no Fleet screen, no control tools and no control service. $CC_HOW" ;;
      *) die "CONTROL CENTER: this box is one (MANTLE_IS_CONTROL_CENTER=on in $STACK/.env), and this checkout cannot tell whether $TAG still reads that key (no such tag here: git fetch --tags), so it counts as a release that does not. $CC_HOW" ;;
    esac ;;
  *) echo "control center: not this box (no MANTLE_IS_CONTROL_CENTER=on in its .env)" ;;
esac

# ── 2j. drawings, from the release that makes them an EE switch ────────────
# From the release whose packages/config/src/edition.ts registers `cad`
# (owner, 2026-12-21; docs/editions.md, "The drawing readers"), the drawing
# readers and tools are Enterprise Edition code, off by default: a box rolled
# there with no `cad=on` keeps its drawings as plain files, with no reads,
# no circuit_trace and no drawing tools. So a box whose files hold a drawing
# (DWG, DXF, DGN, DWF, DWFX by name) is refused such a target unless its
# .env has MANTLE_EDITION_FEATURES with cad=on. A target this checkout
# cannot tell is read from this checkout (release_file), which registers it.
# One check, of this script only, as 2i.
CAD_REG=$(release_file "$TAG" packages/config/src/edition.ts 2> /dev/null | grep -cE '^[[:space:]]+cad: \{' || true)
if [ "${CAD_REG:-0}" -gt 0 ]; then
  CAD_FEAT=$(rsh "sed -n 's/^MANTLE_EDITION_FEATURES=//p' '$STACK/.env' | tail -1") \
    || die "cannot read $STACK/.env on $SSH_ALIAS for MANTLE_EDITION_FEATURES. Nothing was changed."
  CAD_FEAT=$(printf '%s' "$CAD_FEAT" | tr -d '\r"'"'"' ' | tr '[:upper:]' '[:lower:]')
  if printf ',%s,' "$CAD_FEAT" | grep -qE ',cad=(1|true|yes|on),'; then
    echo "drawings: cad=on in this box's .env"
  else
    CAD_N=$(rsh "docker exec -i mantle_pg psql -U postgres -d postgres -v ON_ERROR_STOP=1 -At" << 'SQL'
select count(*) from nodes
where type = 'file'
  and lower(coalesce(data->>'filename', title)) ~ '\.(dwg|dxf|dgn|dwf|dwfx)$';
SQL
    ) || die "cannot count this box's drawings (psql on $SSH_ALIAS), and $TAG makes the drawing readers an Enterprise Edition switch. Nothing was changed."
    CAD_N=$(printf '%s' "$CAD_N" | tr -dc '0-9')
    if [ "${CAD_N:-0}" -gt 0 ]; then
      die "DRAWINGS: this box holds $CAD_N drawing files, and $TAG makes the drawing readers an Enterprise Edition switch (cad), off by default: this roll would turn them off. Nothing was changed. Add cad=on to MANTLE_EDITION_FEATURES in $STACK/.env (comma between switches, such as control-center=on,cad=on), then roll again (docs/editions.md, \"The drawing readers\")."
    fi
    echo "drawings: none on this box, so cad may stay off"
  fi
fi

# ── 2k. the Bulletin's switch, from the release that calls it atlas ────────
# From the release whose packages/config/src/edition.ts registers `atlas`,
# the Bulletin's switch `bulletin` has that name (docs/bulletin.md), and the
# old key does nothing: a box that has it on, in its .env or in its settings
# pack, would lose the Bulletin with no word. Refused, unless the .env or the
# pack says atlas. As 2j otherwise.
ATLAS_REG=$(release_file "$TAG" packages/config/src/edition.ts 2> /dev/null | grep -cE '^[[:space:]]+atlas: \{' || true)
if [ "${ATLAS_REG:-0}" -gt 0 ]; then
  ATLAS_FEAT=$(rsh "sed -n 's/^MANTLE_EDITION_FEATURES=//p' '$STACK/.env' | tail -1") \
    || die "cannot read $STACK/.env on $SSH_ALIAS for MANTLE_EDITION_FEATURES. Nothing was changed."
  ATLAS_FEAT=,$(printf '%s' "$ATLAS_FEAT" | tr -d '\r"'"'"' ' | tr '[:upper:]' '[:lower:]'),
  ATLAS_OLD=""
  # The .env wins over the pack, a switch at a time.
  case "$ATLAS_FEAT" in
    *,atlas=*) ;;
    *,bulletin=1,* | *,bulletin=true,* | *,bulletin=yes,* | *,bulletin=on,*) ATLAS_OLD="$STACK/.env" ;;
    *,bulletin=*) ;;
    *)
      if [ -n "$PACK_SPEC" ] && git -C "$PACK_REPO" show "$PACK_TAG:pack.json" | node -e '
        const f = JSON.parse(require("fs").readFileSync(0, "utf8")).features ?? {};
        process.exit(f.bulletin === true && !("atlas" in f) ? 0 : 1);
      '; then ATLAS_OLD="the settings pack $PACK_SPEC"; fi ;;
  esac
  [ -z "$ATLAS_OLD" ] || die "BULLETIN: $ATLAS_OLD has the switch bulletin on, and $TAG calls it atlas: this roll would turn the Bulletin off. Nothing was changed. Write atlas=on in MANTLE_EDITION_FEATURES in $STACK/.env (in place of bulletin=on), or name a pack tag that says atlas, then roll again (docs/bulletin.md)."
fi

if [ -n "$DRY" ]; then
  echo "dry run: stopping before the backup and the request"
  exit 0
fi

# ── 3. backup ────────────────────────────────────────────────────────────────
UPDATER_DUMPS=""
if rsh "grep -q '^pre_roll_backup()' '$STACK/infra/updater/updater.sh'" 2>/dev/null \
  && ! rsh "grep -q '^MANTLE_PRE_ROLL_BACKUP=0' '$STACK/.env'" 2>/dev/null; then
  UPDATER_DUMPS=1
  echo "backup: the updater takes a strict pre-roll backup itself (backups/pre-roll)"
else
  echo "▶ backup: scripts/db-dump.sh (strict)"
  DUMP_LOG=$(mktemp)
  trap 'rm -f "$DUMP_LOG"' EXIT
  # Its own exit status: output goes to a file, not through a pipe.
  if ! rsh "cd '$STACK' && MANTLE_DUMP_STRICT=1 bash scripts/db-dump.sh" > "$DUMP_LOG" 2>&1; then
    cat "$DUMP_LOG"
    die "BACKUP FAILED: db-dump.sh exited non-zero. Nothing was requested."
  fi
  cat "$DUMP_LOG"
  # A box whose db-dump.sh predates strict mode reports a lost part and exits 0.
  if grep -qE 'NOT backed up|FAILED' "$DUMP_LOG"; then
    die "BACKUP INCOMPLETE: a part was not backed up (see above). Nothing was requested."
  fi
  grep -q '✔ Wrote .*mantle-[0-9-]*\.dump' "$DUMP_LOG" || die "BACKUP FAILED: no Postgres dump reported. Nothing was requested."
fi

# ── 3b. the runtime role's line in .env ──────────────────────────────────────
# The box's own updater writes it on the roll too, once it runs this release.
# Sent from this checkout's updater.sh so the two never differ.
RRL_FUNCS=$(sed -n -e '/^file_owner() /p' -e '/^file_mode() /p' \
  -e '/^env_rewrite() {/,/^}/p' -e '/^persist_env() {/,/^}/p' \
  -e '/^runtime_role_flag() {/,/^}/p' -e '/^ensure_runtime_role_line() {/,/^}/p' \
  "$ROOT/infra/updater/updater.sh")
if RRL_OUT=$(printf "STACK='%s'\n%s\nensure_runtime_role_line\n" "$STACK" "$RRL_FUNCS" | rsh 'sh -s' 2>&1); then
  echo "$RRL_OUT"
else
  echo "$RRL_OUT"
  echo "⚠ runtime role: the line was not written (the updater writes it on the roll once it runs this release)"
fi

# ── 3c. the documents engine: on by default ─────────────────────────────────
# A box gets the documents engine (Gotenberg) on at this roll unless an admin
# switched it off on purpose; the box's own updater does the same on every
# roll once it runs this release. Sent from this checkout's updater.sh, so the
# roll that brings the release (run by the updater before it) already pulls
# and starts it. It prints what it adds (disk, memory) and never fails.
EDD_FUNCS=$(sed -n -e '/^file_owner() /p' -e '/^file_mode() /p' -e '/^env_val() /p' \
  -e '/^num_or() /p' -e '/^free_kb() /p' -e '/^profile_active() /p' -e '/^DOCUMENTS_IMAGE_MB=/p' -e '/^DOCUMENTS_MIN_MEM_MB=/p' \
  -e '/^env_rewrite() {/,/^}/p' -e '/^persist_env() {/,/^}/p' -e '/^profiles_csv() {/,/^}/p' \
  -e '/^gen_token() {/,/^}/p' -e '/^documents_switched_off() {/,/^}/p' \
  -e '/^ensure_documents_default() {/,/^}/p' \
  "$ROOT/infra/updater/updater.sh")
if EDD_OUT=$(printf "STACK='%s'\n%s\nensure_documents_default\n" "$STACK" "$EDD_FUNCS" | rsh 'sh -s' 2>&1); then
  echo "${EDD_OUT:-documents engine: on already}"
else
  echo "$EDD_OUT"
  echo "⚠ documents engine: not checked (the updater switches it on at a roll once it runs this release)"
fi

# ── 3d. the settings pack ───────────────────────────────────────────────────
# Copied before the request, so the roll's own restart loads it.
pack_copy

# ── 4. request ───────────────────────────────────────────────────────────────
echo "▶ requesting $TAG at $(date -u +%H:%M:%SZ) (previous started_at: ${OLD_STARTED:-none})"
rsh 'sh -s' <<EOF || die "REQUEST FAILED: could not write request.json"
set -e
docker run --rm -i -v "$SIGDIR:/s" alpine sh -c 'cat > /s/request.json.tmp && mv /s/request.json.tmp /s/request.json' <<'REQ'
{"target":"$TAG"}
REQ
EOF

# ── log tails, masked (steps 5 and 6) ───────────────────────────────────────
# A web that never comes up is the worst roll outcome (v0.300.64: every server
# process crash-looped at start on an import error), so say it loudly and show
# why: the tail of its own log, every line of it, with secret VALUES masked
# (dropping whole lines hid the very lines that explain a boot failure, like
# "SESSION_SECRET must be at least 32 characters", and still let a URL with a
# password through). Each line is cut to 2000 characters first (" [cut]" marks
# it): the name rule below backtracks quadratically on a hostile line, and a
# 100k-character "keykeykey..." took minutes; cut, it takes milliseconds. A cut
# line also loses its last partial token after masking (everything after the
# last space, comma, semicolon or quote), so a secret the cut runs through (a
# URL password, a 64-hex key, a ghp_ token too short now for its rule) never
# prints its first half.
# Masked: URL credentials (scheme://user:pass@ -> scheme://[redacted]@; for
# postgres, postgresql, redis, rediss, mysql, mssql, sqlserver, amqp, amqps,
# mongodb and mongodb+srv up to the LAST @ before a space or quote, and for any
# other scheme when a user:password pair opens it, so a password holding an
# unencoded / or @ is masked whole; https://example.com/a/b@c has no pair, and
# a host:port (1 to 5 digits, then /, ?, # or the end) is no pair, so
# http://localhost:3000/api/users/@me and an npm @scope path print whole),
# the rest of an Authorization or Cookie header, the word after "Bearer", the
# value after --password, --token and the like (--db-password X,
# a quoted "two words" whole), a PEM or PGP private key block (its BEGIN line
# and END line print as [redacted]; when BEGIN ends its line, or ends it with
# a literal \n, a quote and a + (a key in a Node-inspected object prints as
# quoted lines joined by +), the lines after it that look like key body,
# base64, =checksum, Proc-Type:, DEK-Info:, Version: and the like, bare or
# quoted that way, print as [redacted] too, at most 200, and the first
# line that does not ends the block and is masked as any other line, so an
# error that quotes "-----BEGIN RSA PRIVATE KEY-----" or a one-line JSON key cut
# before its END cannot swallow the stack trace after it; a line that is
# nothing but a 40+ character base64 run prints as [redacted] too, so a log
# tail that starts inside a block is masked), a bare token wherever it stands
# (sk-ant-, sk-or-, sk-proj-, sk-svcacct-, sk-admin-, any sk- with 20 or more
# characters after it, sk_live_, sk_test_, rk_live_, rk_test_, ghp_ and its
# gho_/ghs_/ghu_/ghr_ siblings, github_pat_, xoxb-, xoxp-, xoxa- and the other
# Slack xox?- kinds, xapp-, whsec_, glpat-, npm_, hf_, a SendGrid SG.x.y key,
# an AWS AKIA/ASIA key id, mtlk_...
# dashes included, a JWT eyJ..., a Telegram bot token, a 64-hex string), and
# the value after a name
# holding key, token, secret, passw..., pwd, authorization, cookie, bearer or
# session (word characters and dashes may finish it), or the name pass exactly
# (SMTP_PASS=, "pass":), when the = or : comes RIGHT after that name (a
# closing quote and spaces may come between). A quoted value is masked to its
# real closing quote, past escaped ones, or to the end of the line when it has
# none (a cut line); a value quoted with escaped quotes (JSON inside a JSON
# string: "{\"apiKey\":\"a b\"}") is masked to its closing \". Anchoring the
# name to its separator keeps the lines that explain a crash whole: a stack
# frame (secrets.ts:44:11), a Zod "Required" next to a key path, a
# "[token-refresh] failed: connect ECONNREFUSED", "tests passed:".
# Case-insensitive; perl, not sed: BSD sed has no case-insensitive flag. $pem
# is a package variable on purpose: it carries the open block across lines.
REDACT_PERL='
my $cut = s{\A(.{2000}).+}{$1};
if ($pem) { if (s{\A[\s\x22\x27A-Za-z0-9+/=]*-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----}{\[redacted\]}) { $pem = 0 } elsif ($pem++ <= 200 && /\A\s*[\x22\x27]?(?:[A-Za-z0-9+\/]+={0,2}|=[A-Za-z0-9+\/]+|(?:Proc-Type|DEK-Info|Version|Comment|Hash|Charset):.*)?(?:\\n)?[\x22\x27]?\s*\+?\s*\z/) { s{.*}{\[redacted\]} } else { $pem = 0 } }
s{-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----.*?-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----}{\[redacted\]}g;
if (s{-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----(.*)}{\[redacted\]}) { $pem = 1 if $1 =~ /\A(?:\s*|\\n[\x22\x27]\s*\+\s*)\z/ }
s{\A(\s*)[A-Za-z0-9+/]{40,}={0,2}(\s*)\z}{$1\[redacted\]$2};
s{\b(?:sk-(?:ant|or|proj|svcacct|admin)-[\w-]{8,}|sk-[A-Za-z0-9_-]{20,}|[sr]k_(?:live|test)_\w{8,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|xox[abeoprs]-[\w-]{8,}|xapp-[\w-]{8,}|whsec_\w{8,}|glpat-[\w-]{8,}|npm_[A-Za-z0-9]{30,}|hf_[A-Za-z0-9]{30,}|SG\.[\w-]{16,}\.[\w-]{16,}|(?:AKIA|ASIA)[0-9A-Z]{16}|mtlk_[\w-]+|eyJ[\w-]+\.[\w-]+\.[\w-]*)}{\[redacted\]}g;
s{(/bot)\d+:[\w-]+}{$1\[redacted\]}g;
s{\b\d{6,}:[A-Za-z0-9_-]{30,}}{\[redacted\]}g;
s{\b[0-9a-fA-F]{64}\b}{\[redacted\]}g;
s{\b((?:postgres(?:ql)?|rediss?|mysql|mssql|sqlserver|amqps?|mongodb(?:\+srv)?)://)[^\s\x22\x27]*\@}{$1\[redacted\]\@}gi;
s{://[^/\s\@:\x22\x27]+:(?!\d{1,5}(?:[/?#]|\z))[^\s\x22\x27]*\@}{://[redacted]\@}g;
s{://[^/\s\@]+\@}{://[redacted]\@}g;
s{\b((?:proxy-)?authorization|(?:set-)?cookie)(\s*[=:]\s*).*}{$1$2\[redacted\]}gi;
s{\b(bearer)\s+[^\s,;\x22\x27]+}{$1 \[redacted\]}gi;
s{((?<![\w-])--[\w-]*?(?:passw[a-z]*|pwd|pass|token|secret|key)\s+)(?:\x22[^\x22\n]*+(?:\x22|$)|\x27[^\x27\n]*+(?:\x27|$)|[^\s,;]+)}{$1\[redacted\]}gi;
s{((?:(?:key|token|secret|passw[a-z]*|pwd|authorization|cookie|bearer|session)[\w-]*+|pass)(?:\\?\x22|\x27)?\s*[=:]\s*)(?:\x22(?:[^\x22\\\n]|\\.)*+(?:\x22|$)|\x27(?:[^\x27\\\n]|\\.)*+(?:\x27|$)|\\\x22(?:[^\\\x22\n]|\\[^\\\x22\n]|\\\\(?:\\.|[^\\\x22\n]))*+(?:\\\x22|$)|[^\s,;]+)}{$1\[redacted\]}gi;
s{[^\s,;\x22\x27]*(?=\n?\z)}{} if $cut;
s{(?=\n?\z)}{ [cut]} if $cut;
'
redact_secrets() { perl -pe "$REDACT_PERL"; }
# show_log_tail <container> <lines>: the tail of a container's log on the
# box, masked as above, to stderr; said so when it cannot be read or masked.
show_log_tail() {
  local logs
  logs=$(rsh "docker logs --tail $2 $1 2>&1" 2>/dev/null) || logs=""
  if [ -z "$logs" ]; then
    printf '(could not read the %s log on %s)\n' "$1" "$SSH_ALIAS" >&2
  elif ! command -v perl >/dev/null 2>&1; then
    printf '(perl not found: the log cannot be masked, so it is not shown; read it on the box:\n' >&2
    printf '  ssh %s docker logs --tail %s %s)\n' "$SSH_ALIAS" "$2" "$1" >&2
  else
    printf 'last lines of the %s log (secret values masked):\n' "$1" >&2
    printf '%s\n' "$logs" | redact_secrets | sed 's/^/    /' >&2 || true
  fi
}

# ── 5. wait for THIS run to finish ───────────────────────────────────────────
S=""; waited=0
while :; do
  S=$(status_json)
  if [ "$(printf '%s' "$S" | field target)" = "$TAG" ] \
    && [ "$(printf '%s' "$S" | field started_at)" != "$OLD_STARTED" ] \
    && [ -n "$(printf '%s' "$S" | field finished_at)" ]; then
    break
  fi
  [ "$waited" -ge "$TIMEOUT" ] && die "TIMED OUT after ${TIMEOUT}s waiting for the roll; last status: $S"
  sleep "$POLL"; waited=$((waited + POLL))
  [ "$POLL" -gt 0 ] || waited=$((waited + 1))
done
echo "status: $S"
if ! printf '%s' "$S" | grep -q '"ok":true'; then
  rsh docker exec mantle_updater tail -n 30 /signal/update.log 2>/dev/null || true
  # A migrate that refused (0330's seat check, any migration's error) is
  # why compose up fails: every service waits on mantle_migrate, so the site
  # stays down until the old tag is pinned back (docs/update-prod.md).
  show_log_tail mantle_migrate 30
  die "ROLL NOT OK: $(printf '%s' "$S" | field error)"
fi
if [ -n "$UPDATER_DUMPS" ]; then
  # One string: ssh joins its arguments, so separate quoted words lose their
  # quotes on the box and grep reads "backup" and "ok" as file names.
  rsh "docker exec mantle_updater grep -q 'pre-roll backup ok' /signal/update.log" 2>/dev/null \
    || die "the roll finished but update.log shows no pre-roll backup; check backups/pre-roll by hand"
fi

# ── 6. health ────────────────────────────────────────────────────────────────
web_not_healthy() { # <last health status>
  printf '\n!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!\n' >&2
  printf '!!  WEB NOT HEALTHY on %s %ss after the roll to %s (last: %s).\n' \
    "$SSH_ALIAS" "$HEALTH_TIMEOUT" "$TAG" "${1:-unknown}" >&2
  printf '!!  The box is DOWN or degraded. Nothing was rolled back. Roll nothing\n' >&2
  printf '!!  else; read the log below, then fix forward or roll back by hand\n' >&2
  printf '!!  (docs/update-prod.md). The pre-roll backup is the way back.\n' >&2
  printf '!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!\n' >&2
  show_log_tail mantle_web 20
  exit 1
}
HS=""; waited=0
while :; do
  HS=$(rsh "docker inspect -f '{{.State.Health.Status}}' mantle_web" 2>/dev/null || true)
  [ "$HS" = healthy ] && break
  [ "$waited" -ge "$HEALTH_TIMEOUT" ] && web_not_healthy "$HS"
  sleep "$POLL"; waited=$((waited + POLL))
  [ "$POLL" -gt 0 ] || waited=$((waited + 1))
done
echo "mantle_web: $HS"

# The parser reads every file the brain receives: a roll whose parser never
# comes up healthy, or never comes up at all on a release that ships it
# (2f), leaves a brain that reads nothing. A release before the parser has
# no mantle_parser (nothing to wait for).
if ! rsh "docker inspect mantle_parser" > /dev/null 2>&1; then
  case "$PARSER_SHIPS" in
    before | no) echo "mantle_parser: none (a release before the parser service)" ;;
    *)
      printf '\n!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!\n' >&2
      printf '!!  PARSER MISSING on %s after the roll to %s: there is no mantle_parser.\n' "$SSH_ALIAS" "$TAG" >&2
      printf '!!  The release reads every file through it, so the brain reads no file.\n' >&2
      printf '!!  The compose the box ran was not the release'"'"'s (update.log says why).\n' >&2
      printf '!!  Nothing was rolled back; bring the compose up to the release\n' >&2
      printf '!!  (docs/update-prod.md, "Rolling to the parser service") or roll back.\n' >&2
      printf '!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!\n' >&2
      exit 1 ;;
  esac
else
  PS=""; waited=0
  while :; do
    PS=$(rsh "docker inspect -f '{{.State.Health.Status}}' mantle_parser" 2>/dev/null || true)
    [ "$PS" = healthy ] && break
    if [ "$waited" -ge "$HEALTH_TIMEOUT" ]; then
      printf '\n!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!\n' >&2
      printf '!!  PARSER NOT HEALTHY on %s %ss after the roll to %s (last: %s).\n' \
        "$SSH_ALIAS" "$HEALTH_TIMEOUT" "$TAG" "${PS:-unknown}" >&2
      printf '!!  The brain is up but reads no file. Nothing was rolled back; read the\n' >&2
      printf '!!  log below, then fix forward or roll back by hand (docs/update-prod.md).\n' >&2
      printf '!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!\n' >&2
      show_log_tail mantle_parser 20
      exit 1
    fi
    sleep "$POLL"; waited=$((waited + POLL))
    [ "$POLL" -gt 0 ] || waited=$((waited + 1))
  done
  echo "mantle_parser: $PS"
  # Healthy is the parser's own view. The brain reaches it over the parser
  # network at PARSER_URL: asked from inside mantle_web, as every file read
  # will be. With extra copies (PARSER_EXTRA_COPIES) that name may answer
  # from a copy still starting, so it is asked up to 3 times.
  reached=""
  for try in 1 2 3; do
    if rsh 'sh -s' <<'EOF'
docker exec mantle_web bun --no-env-file -e "fetch((process.env.PARSER_URL || 'http://parser:8095') + '/healthz', { signal: AbortSignal.timeout(10000) }).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
EOF
    then reached=1; break; fi
    [ "$try" = 3 ] || sleep "$POLL"
  done
  if [ -z "$reached" ]; then
    printf '\n!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!\n' >&2
    printf '!!  PARSER UNREACHABLE on %s after the roll to %s: mantle_web cannot\n' "$SSH_ALIAS" "$TAG" >&2
    printf '!!  fetch its PARSER_URL /healthz. The brain reads no file. Nothing was\n' >&2
    printf '!!  rolled back; check the parser network and PARSER_URL in .env, then fix\n' >&2
    printf '!!  forward or roll back by hand (docs/update-prod.md).\n' >&2
    printf '!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!\n' >&2
    exit 1
  fi
  echo "mantle_parser: reachable from mantle_web"
fi

# The documents engine, when the box runs it: its health, never fatal (the
# brain answers that the service is unavailable until it is up).
if rsh "docker inspect mantle_gotenberg" > /dev/null 2>&1; then
  GS=""; waited=0
  while :; do
    GS=$(rsh "docker inspect -f '{{.State.Health.Status}}' mantle_gotenberg" 2>/dev/null || true)
    [ "$GS" = healthy ] && break
    [ "$waited" -ge 180 ] && break
    sleep "$POLL"; waited=$((waited + POLL))
    [ "$POLL" -gt 0 ] || waited=$((waited + 1))
  done
  if [ "$GS" = healthy ]; then
    echo "mantle_gotenberg: healthy (the documents engine; up to 2 GB memory)"
  else
    echo "⚠ mantle_gotenberg: ${GS:-unknown} after 180s; the documents tools answer unavailable until it is healthy (docker logs mantle_gotenberg)"
  fi
fi

# ── 7. counts after ──────────────────────────────────────────────────────────
C1=$(counts) || die "could not count apps / sandboxes / app-db files after the roll"
read -r APPS1 SBX1 FILES1 <<< "$C1"
echo "after:  apps=$APPS1 sandboxes=$SBX1 app-db files=$FILES1"
DROPS=""
[ "$APPS1" -ge "$APPS0" ] || DROPS="$DROPS apps ${APPS0}→${APPS1};"
[ "$SBX1" -ge "$SBX0" ] || DROPS="$DROPS sandboxes ${SBX0}→${SBX1};"
[ "$FILES1" -ge "$FILES0" ] || DROPS="$DROPS app-db files ${FILES0}→${FILES1};"
if [ -n "$DROPS" ]; then
  printf '\n!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!\n' >&2
  printf '!!  COUNTS DROPPED on %s after the roll to %s:%s\n' "$SSH_ALIAS" "$TAG" "$DROPS" >&2
  printf '!!  STOP. Roll nothing else. The pre-roll backup is the way back.\n' >&2
  printf '!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!\n' >&2
  exit 3
fi

# ── 8. version ───────────────────────────────────────────────────────────────
if [ -n "$URL" ]; then
  echo "version: $(curl -fsS --max-time 10 "$URL/api/version" || echo '(unreachable)')"
else
  echo "version: $(rsh 'sh -s' <<'EOF' || echo '(unreadable)'
docker exec mantle_web bun --no-env-file -e "fetch('http://127.0.0.1:3000/api/version').then((r) => r.text()).then((t) => console.log(t))"
EOF
  )"
fi
# Disk after, and the sandbox base images. The updater pulls a newly pinned
# one and prunes old ones right after it reports done (sandbox_image_sync),
# so this can show the moment before that finishes.
rsh "df -h '$STACK' | tail -1" || true
rsh "docker image ls --format '{{.Repository}}:{{.Tag}} {{.Size}}' | grep '/mantle-sandbox:' || true" || true
echo "✔ $SSH_ALIAS rolled to $TAG; apps, sandboxes and app-db files intact"
