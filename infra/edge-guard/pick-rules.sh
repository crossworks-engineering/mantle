#!/bin/sh
# runs-on: box.
# pick-rules.sh <hub> <lists> <rules.txt> <out>: copy the named hub rules, the
# attack rules of a named collection, and the lists they read, into <out>.
# A name that is not there fails the build.
set -eu
hub=$1 lists=$2 want=$3 out=$4
etc=$out/etc/crowdsec data=$out/usr/share/edge-guard
mkdir -p "$data"
grep -v '^#' "$want" | while read -r path skip; do
  case "$path" in
    collections/*)
      mkdir -p "$etc/appsec-rules"
      sed -n '/^appsec-rules:/,/^[a-z-]*:$/s|^ *- crowdsecurity/||p' "$hub/$path" | while read -r rule; do
        case " $skip " in *" $rule "*) continue ;; esac
        cp "$hub/appsec-rules/crowdsecurity/$rule.yaml" "$etc/appsec-rules/"
      done ;;
    *)
      to=$etc/${path%/crowdsecurity/*}
      mkdir -p "$to"
      cp "$hub/$path" "$to/"
      # A rule's data: source_url names the list, dest_file what the rule calls it.
      tr -d '"' < "$hub/$path" | sed -n 's|.*source_url: *https://hub-data.crowdsec.net/||p' > /tmp/src
      tr -d '"' < "$hub/$path" | sed -n 's|.*dest_file: *||p' > /tmp/dst
      paste /tmp/src /tmp/dst | while read -r src dst; do cp "$lists/$src" "$data/$dst"; done ;;
  esac
done
[ "$(find "$etc/appsec-rules" -name 'vpatch-*' | wc -l)" -gt 100 ]
cp "$hub/LICENSE" "$data/LICENSE.crowdsec-hub"
