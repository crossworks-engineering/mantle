#!/bin/sh
# runs-on: box.
# Tell secwall every 5 minutes what this box refused, and that it is there
# (infra/secwall/README.md). entrypoint.sh runs it as the engine's user on a box
# that takes its list from a server. A report that does not arrive is dropped:
# nothing here can hold up the front door.
set -eu
umask 077
if [ "${1:-}" = send ]; then # the rows come in on stdin
  { printf 'box\t%s\t%s\n' "$MANTLE_EDGE_GUARD" "$(cat /data/crowdsec/list.count 2> /dev/null || echo 0)"; cat; } > /data/crowdsec/report.txt
  printf 'header = "Authorization: %s"\n' "${MANTLE_EDGE_GUARD_LIST_KEY:-}" \
    | curl -fsS -m 60 -K - --data-binary @/data/crowdsec/report.txt -o /dev/null "${MANTLE_EDGE_GUARD_LIST%/*}/guard-report" 2> /dev/null || :
  exit 0
fi
{
  tail -n 0 -F /run/edge-guard/access.log 2> /dev/null &
  # Without tail this would say "nothing refused": stop, and entrypoint.sh starts it again.
  while sleep "${EDGE_GUARD_REPORT_SECONDS:-300}"; do kill -0 $! || exit; echo tick; done
} | awk -v out='edge-guard-report send' -f /usr/local/share/edge-guard/blocks.awk
