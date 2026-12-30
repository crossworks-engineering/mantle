#!/bin/sh
# runs-on: box.
# Fetch the list of known attackers from the server that gives it out
# (MANTLE_EDGE_GUARD_LIST) and put it in this box's engine. The new list goes
# in before the old one goes out, so there is no moment without a list.
# entrypoint.sh runs it as the engine's user. Exit 0: the new list is in.
set -eu
umask 077
cd /data/crowdsec
exec 9> pull.lock
flock -n 9 || { echo "a pull runs already" >&2; exit 1; }
trap 'rm -f pull.json pull.bans pull.log' EXIT
api() { path=$1; shift; curl -fsS -m 120 -H 'Content-Type: application/json' "$@" "http://127.0.0.1:7421/v1/$path"; }
drop() { cscli -c /run/edge-guard/config.yaml "$1" delete --scenario "$2" > pull.log 2>&1 || { tail -n 1 pull.log >&2; return 1; }; }
new=list-$(date +%s)
read -r old older < list.names 2> /dev/null || :

# Keys and tokens go in on stdin: an argument shows in the process list.
printf 'header = "Authorization: %s"\n' "${MANTLE_EDGE_GUARD_LIST_KEY:-}" \
  | curl -fsS -m 300 --max-filesize 100000000 --compressed -K - -o pull.json "$MANTLE_EDGE_GUARD_LIST"

# The answer is {"new": [bans], "deleted": [bans that ended]}. Keep the first
# part, one ban a line, under a name of our own and for 3 days. 80,000 at most:
# a change of list holds two, and Caddy shares the memory.
sed 's/^{"new": \[//; s/\], "deleted": .*//' pull.json | tr '}' '\n' | grep '"type":"ban"' | head -n 80000 \
  | sed -e 's/^,//' -e 's/"id":[0-9]*,//' -e 's/"duration":"[^"]*"/"duration":"72h"/' \
    -e "s/\"scenario\":\"[^\"]*\"/\"scenario\":\"$new\"/" -e 's/$/}/' -e '$!s/$/,/' > pull.bans
count=$(wc -l < pull.bans)
[ "$count" -gt 0 ] || { echo "the answer holds no list" >&2; exit 1; }

# Straight to the engine and not with `cscli decisions import`: these bans keep
# CrowdSec's origin, so `guard alerts list` leaves them out. It would else load
# them all, and run the container out of memory.
token=$(sed -n 's/^login: *//p; s/^password: *//p' engine.yaml | { read -r l; read -r p; printf '{"machine_id":"%s","password":"%s"}' "$l" "$p"; } \
  | api watchers/login -d @- | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
{
  printf '[{"scenario":"%s","message":"","source":{"scope":"lists:server","value":""},"events":[],"events_count":%s,' "$new" "$count"
  printf '"start_at":"%s","stop_at":"%s","capacity":0,"leakspeed":"","simulated":false,' "$now" "$now"
  printf '"scenario_hash":"","scenario_version":"","decisions":['
  cat pull.bans
  printf ']}]'
} > pull.json
printf 'header = "Authorization: Bearer %s"\n' "$token" | api alerts -K - --data-binary @pull.json -o /dev/null \
  || { drop decisions "$new"; exit 1; }

# The old bans end now, so Caddy hears of it. The ones before them it has
# forgotten already: they leave the database. The names change after the end of
# the old bans: a pull that stops before that ends them the next time.
[ -z "${old:-}" ] || drop decisions "$old"
echo "$new ${old:-}" > list.names
echo "$count" > list.count
[ -z "${older:-}" ] || drop alerts "$older"
echo "$count known attackers from the list server" >&2
