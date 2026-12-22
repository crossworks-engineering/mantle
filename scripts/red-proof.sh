#!/usr/bin/env bash
# One-off proof, not for main: puts one fault in the tree.
set -euo pipefail
case "$1" in
  control) ;;
  type-package)
    echo "export const planted: number = 'text';" >>packages/std/src/repo-root.ts ;;
  type-web)
    echo "export const planted: number = 'text';" >>server/web/lib/maintenance/run-store.ts ;;
  own-rule) # eslint-rules/no-bare-fetch.mjs
    echo "export const planted = () => fetch('https://example.com');" >>packages/content/src/app-broker.ts ;;
  ts-rule) # @typescript-eslint/no-explicit-any
    echo "export const planted = (x: any) => x;" >>packages/std/src/repo-root.ts ;;
  hook-rule) # react-hooks/rules-of-hooks
    printf '%s\n' "import { useState } from 'react';" "export function Planted({ on }: { on: boolean }) {" \
      "  if (on) useState(0);" "  return null;" "}" >packages/share-ui/src/planted.tsx ;;
  format)
    echo 'export const planted  = "text"' >>packages/std/src/repo-root.ts ;;
  *) echo "no such case: $1" >&2; exit 2 ;;
esac
git add -A -N .
git --no-pager diff
