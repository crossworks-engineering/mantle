#!/bin/sh
# runs-on: box. The `pnpm` command of the run images (scripts/drop-node.sh
# installs it): POSIX sh.
#
# pnpm itself is gone (Bun installs and runs), but the operator commands keep
# their name: the box scripts, the docs and people's MCP settings all say
# `docker exec ... pnpm -C <package> <script>`, and a box can run a script of
# one release against the image of another. So this knows the two forms they
# use, and refuses the rest:
#   pnpm [-C dir] [-s] [run] <script> [args]
#   pnpm [-C dir] [-s] exec <command> [args]
# It never installs: an image's dependencies are its own frozen install.
set -eu
silent=
while [ $# -gt 0 ]; do
  case "$1" in
    -C | --dir)
      [ $# -ge 2 ] || { echo "pnpm: $1 needs a folder" >&2; exit 1; }
      cd -- "$2"
      shift 2
      ;;
    -s | --silent) silent=--silent; shift ;;
    *) break ;;
  esac
done
case "${1:-}" in
  exec)
    shift
    [ "${1:-}" != -- ] || shift
    [ $# -gt 0 ] || { echo "pnpm: exec needs a command" >&2; exit 1; }
    PATH="$PWD/node_modules/.bin:$PATH"
    export PATH
    exec "$@"
    ;;
  run) shift ;;
esac
# Only a script that this folder's package.json names: with any other word, `bun
# run` looks for a file or a system command.
if ! bun --no-env-file -e 'const { scripts } = JSON.parse(await Bun.file("package.json").text());
  process.exit(Object.hasOwn(scripts ?? {}, process.argv[1] ?? "") ? 0 : 1)' -- "${1:-}" 2>/dev/null; then
  echo "pnpm: this image runs package scripts only: pnpm [-C dir] [run] <script> | exec <command>" >&2
  exit 1
fi
# shellcheck disable=SC2086 # $silent is empty or one flag
exec bun --no-env-file run $silent "$@"
