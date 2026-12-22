# Dependency overrides

Why the root `package.json` pins or patches a package. JSON holds no comments,
so the reasons are here. Change both together. Drop a line when its reason is
gone, then run `bun install` and check `bun why <package>`.

## One copy in the tree

| Override          | Why                                                                                                                                                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pdfjs-dist`      | pdfjs compares the API and Worker version strings exactly and fails the load on any difference, and its worker config is process-wide. Two copies in one process break whichever loads second. `pdf-parse` declares its own (5.4.296). |
| `@napi-rs/canvas` | Goes with `pdfjs-dist`.                                                                                                                                                                                                                |
| `pg`              | drizzle-orm peers on `pg`. Two versions make two drizzle instances whose `SQL<>` types do not match: 273 type errors that look nothing like their cause. pg-boss 12 needs ^8.22.0.                                                     |

## Security: a parent pins a version with a known hole

`parent>package` limits the override to that parent. Drop it when the parent
updates.

| Override                                          | Why                                                                                                                        |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `@esbuild-kit/core-utils>esbuild`                 | Pins ^0.18.20 (GHSA-67mh, dev server CORS). The parent is deprecated; drizzle-kit still pulls it.                          |
| `@excalidraw/mermaid-to-excalidraw>nanoid`        | Pins 4.0.2. No patched 4.x exists.                                                                                         |
| `exceljs>uuid`                                    | Pins ^8.3.0 (GHSA-w5hq). uuid 11 still ships CJS, and exceljs only uses v4.                                                |
| `html-to-text>deepmerge-ts`                       | Pins ^7.1.5 (GHSA-ggr8). v8 still ships CJS.                                                                               |
| `lodash-es@4.17.21`                               | chevrotain pins it exactly (GHSA-r5fr, `_.template` injection).                                                            |
| `concurrently>shell-quote`                        | Pins 1.9.0 exactly (GHSA-pqg4, critical). Dev only.                                                                        |
| `@tailwindcss/typography>postcss-selector-parser` | Pins 6.0.10 (GHSA-rj75). The one break of 7.0 is a safe insert during a walk; the generated CSS was checked byte for byte. |
| `@modelcontextprotocol/node>@hono/node-server`    | Declares ^1.19.9 or ^2.1.3, and the install takes the 1.x side. No 1.x has the fix (fixed in 2.1.3).                       |

Every other line (`package@<range>`) is a floor under a package that a parent's
own range already allows. It does nothing once the tree resolves past it: then
delete the line.

## Patches

`patchedDependencies` applies the files in `patches/`.

## Install scripts

Bun runs the install script of a package only if `trustedDependencies` names
it: `@openrouter/sdk`, `esbuild`, `sharp` and `unrs-resolver`. Without its
script a package has no native binary, which breaks the web build and the
workers. `@parcel/watcher` is left out on purpose: it is the file watcher of the
Tailwind CLI, and our one compile never watches.

## Age of a release

`bunfig.toml` refuses a version younger than one day. `katex@0.19.1` is exempt:
the canvas runtime pinned it days after its release (Jason, 2026-10-24,
`docs/proposals/canvas-files.md` section 13).
