#!/bin/sh
# runs-on: box.
# guard <cscli arguments>: talk to the engine from the host, for example
# `docker exec mantle_caddy guard alerts list` (README.md).
# guard blocked: whom the front door refused, and why, newest last.
if [ "${1:-}" = blocked ]; then
  cat /run/edge-guard/access*.log | awk -f /usr/local/share/edge-guard/blocks.awk | sort -n \
    | awk -F '\t' '{ printf "%s  %-39s  %-6s  %5d x  %s\n", strftime("%Y-%m-%d %H:%M", $1), $2, $3, $4, $5 }'
  exit
fi
exec su -s /bin/sh -c 'exec cscli -c /run/edge-guard/config.yaml "$@"' guard -- guard "$@"
