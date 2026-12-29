#!/bin/sh
# runs-on: box.
# guard <cscli arguments>: talk to the engine from the host, for example
# `docker exec mantle_caddy guard alerts list` (README.md).
exec su -s /bin/sh -c 'exec cscli -c /run/edge-guard/config.yaml "$@"' guard -- guard "$@"
