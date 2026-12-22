#!/bin/sh
# runs-on: box. The image build only (Linux, GNU tools), as the last step
# that needs Node in each run stage (Dockerfile, parser and server): POSIX sh.
#
# Node leaves the run image. It ran the packages' install scripts and the web
# build, and nothing in the image runs on it. `pnpm` stays the operator command
# (`docker exec ... pnpm -C ...`), as a small script that Bun runs behind
# (scripts/pnpm-shim.sh). The base image's entrypoint goes too: it put `node`
# in front of any command it did not know (the stage sets `ENTRYPOINT []`).
set -eu
rm -rf /usr/local/bin/node /usr/local/bin/nodejs /usr/local/bin/npm /usr/local/bin/npx \
  /usr/local/bin/corepack /usr/local/bin/docker-entrypoint.sh \
  /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/include/node
install -m 755 "$(dirname "$0")/pnpm-shim.sh" /usr/local/bin/pnpm
