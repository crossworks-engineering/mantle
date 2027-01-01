# Dependency overrides

Why the root `package.json` pins or patches a package. JSON holds no comments,
so the reasons are here. Change both together. Drop a line when its reason is
gone, then run `bun install` and check `bun why <package>`.

## One copy in the tree

| Override          | Why                                                                                                                                                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pdfjs-dist`      | pdfjs compares the API and Worker version strings exactly and fails the load on any difference, and its worker config is process-wide. Two copies in one process break whichever loads second. `pdf-parse` declares its own (5.4.296). |
| `@napi-rs/canvas` | Goes with `pdfjs-dist`. Held at 1.0.13: from 1.1.0 it draws a scan page in another way on some page sizes, and the piece cutter then cuts other pieces (see below).                                                                    |
| `pg`              | drizzle-orm peers on `pg`. Two versions make two drizzle instances whose `SQL<>` types do not match: 273 type errors that look nothing like their cause. pg-boss 12 needs ^8.22.0.                                                     |

`packages/files/package.json` names the same `pdfjs-dist` and `@napi-rs/canvas`
versions as the override. Move all four lines in one commit. Dependabot ignores
the two packages (`.github/dependabot.yml`): it cannot move an override, and its
update job failed on them while the two files differed (2026-12-14 to
2026-12-31).

`@napi-rs/canvas` stays at 1.0.13, the last version that draws a scan as 1.0
did. pdfjs draws a scan of 200 DPI at 300 DPI with smoothing off. From 1.1.0
the library smooths that image on some page sizes (2201 x 1614 pixels, letter
size at 200 DPI) and takes the neighbour pixel on others. `cad/pdf_pieces.py`
cuts that picture, so the pieces of the same scan change: one scan page on dev went
from 100 pieces to 87 with 1.2.1 (v0.901.42 to v0.901.48). `pdfjs-dist`
6.5.438 with 1.0.13 gave the old picture on every test page, byte for byte.
`packages/files/src/scan-draw.test.ts` holds the smoothing on one page size.
A new version needs more than that test: draw and cut the bench scans with the
old and the new version, and compare the pieces. konva (`packages/app-build`)
names `^1.1.0` as an optional peer; it draws in the browser and does not load
this library.

## An exact pin in a package

| Pin                                           | Why                                                                                                                                                                                                                                                                          |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@dicebear/core` 10.7.0 (`packages/share-ui`) | 10.7.2 refuses a style definition without a `canvas` field. Some styles of `@dicebear/styles` 10.6.0, the last 10.x, have none: the client's backdrops (waves, identicon) throw. share-ui is a contract package, so its range reaches the client. It moves with DiceBear 11. |

## Security: a parent pins a version with a known hole

`parent>package` limits the override to that parent. Drop it when the parent
updates.

| Override                                          | Why                                                                                                                        |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `@esbuild-kit/core-utils>esbuild`                 | Pins ^0.18.20 (GHSA-67mh, dev server CORS). The parent is deprecated; drizzle-kit still pulls it.                          |
| `@excalidraw/mermaid-to-excalidraw>nanoid`        | Pins 4.0.2. No patched 4.x exists.                                                                                         |
| `exceljs>uuid`                                    | Pins ^8.3.0 (GHSA-w5hq). uuid 11 still ships CJS, and exceljs only uses v4.                                                |
| `lodash-es@4.17.21`                               | chevrotain pins it exactly (GHSA-r5fr, `_.template` injection).                                                            |
| `concurrently>shell-quote`                        | Pins 1.9.0 exactly (GHSA-pqg4, critical). Dev only.                                                                        |
| `@tailwindcss/typography>postcss-selector-parser` | Pins 6.0.10 (GHSA-rj75). The one break of 7.0 is a safe insert during a walk; the generated CSS was checked byte for byte. |
| `@modelcontextprotocol/node>@hono/node-server`    | Declares ^1.19.9 or ^2.1.3, and the install takes the 1.x side. No 1.x has the fix (fixed in 2.1.3).                       |

Every other line (`package@<range>`) is a floor under a package that a parent's
own range already allows. It does nothing once the tree resolves past it: then
delete the line.

## Patches

`patchedDependencies` applies the files in `patches/`. A patch names one exact
version. To move a patched package, make the patch again for the new version
(`bun patch <name>@<version>`, the same changes, `bun patch --commit`), and
remove the old file.

## Install scripts

Bun runs the install script of a package only if `trustedDependencies` names
it: `@openrouter/sdk`, `esbuild`, `sharp` and `unrs-resolver`. Without its
script a package has no native binary, which breaks the web build and the
workers. `@parcel/watcher` is left out on purpose: it is the file watcher of the
Tailwind CLI, and our one compile never watches.

## Age of a release

`bunfig.toml` refuses a version younger than one day.

## Library day: how the updates land

Dependabot lists the updates; a person lands them, with the gate. Dependabot's
own PR is red by design when it moves a pinned or patched package.

1. `bun outdated -r` and `bun audit` say what is behind. `build-check` prints
   the same `bun audit` in its job summary on each run.
2. Move the minor and patch versions in each `package.json`, then `bun install`.
   A major version is its own task. `three` counts as a major on each release
   (its migration guide lists removals); it moves with its canvas guides, and
   Dependabot leaves it out of the weekly group (`.github/dependabot.yml`).
3. A package of the app or canvas runtime (`packages/app-build`) is pinned
   exactly: its guide in `docs/canvas-libraries` names the new version
   (`builtins-canvas-library.test.ts`), and
   `bun run --cwd packages/diagram-templates build` makes the template canvases
   again.
4. A patched package gets its patch again (Patches, above).
5. An advisory under a parent that the lock holds: add a floor above
   (`package@<range>`). `bun.lock` came from pnpm's lock and names each
   dependency of a package by its exact version, so `bun audit fix` can not
   move it.
6. `bun run licenses:notices`, then `bun run verify`.

The parser image's Python packages are apart from this: their versions are in
`server/parser/requirements.txt`, and that file says how a new version is
proven (the CAD tier tests, an image build, the bench drawings and PDFs).
Their Python is the `cad-python` stage of the Dockerfile (docs/parser.md,
"The CAD tier's Python"): a pinned archive per platform, moved by hand like
Bun. Dependabot does not read it.
