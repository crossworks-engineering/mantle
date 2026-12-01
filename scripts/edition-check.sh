#!/usr/bin/env bash
# runs-on: both. A build host or the Mac: keep it bash 3.2 and BSD-tool safe.
#
# edition-check.sh: the add-only rule of an edition (docs/editions.md).
#
#   scripts/edition-check.sh <overlay-dir>
#
# <overlay-dir> holds the files an edition writes by hand, at their base
# paths (the server/ folder of an edition repo). Every one must be a plain
# file, NEW to this tree, or one of the stubs named in
# scripts/edition-stubs.txt. A file that would replace any other base file,
# and any symlink, is refused with its path, and the script exits 1. An
# overlay with no files is refused too. Nothing is copied: the edition build
# copies after this passes, then regenerates the generated files and
# snapshots (docs/editions.md, "The edition build").
set -euo pipefail

overlay="${1:-}"
if [ -z "$overlay" ] || [ ! -d "$overlay" ]; then
  echo "usage: scripts/edition-check.sh <overlay-dir>" >&2
  exit 2
fi

root="$(cd "$(dirname "$0")/.." && pwd -P)"
overlay="$(cd "$overlay" && pwd -P)"
stubs="$root/scripts/edition-stubs.txt"

is_stub() {
  tr -d '\r' < "$stubs" | grep -v '^#' | grep -xF -- "$1" > /dev/null
}

bad=0
count=0
while IFS= read -r file; do
  rel="${file#"$overlay"/}"
  count=$((count + 1))
  if [ -L "$file" ]; then
    echo "refused: $rel is a symlink (an edition brings plain files)" >&2
    bad=1
  elif [ -e "$root/$rel" ] && ! is_stub "$rel"; then
    echo "refused: $rel replaces a base file (an edition adds files; only the stubs in scripts/edition-stubs.txt may be replaced)" >&2
    bad=1
  fi
done < <(find "$overlay" ! -type d ! -path '*/.git/*' | LC_ALL=C sort)

if [ "$count" -eq 0 ]; then
  echo "refused: $overlay holds no files" >&2
  exit 1
fi
if [ "$bad" -ne 0 ]; then
  exit 1
fi
echo "edition-check: $count files, add-only: ok"
