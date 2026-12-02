# Editions

An edition is a layer on top of Mantle base for one company or one market.
It brings its own tools, tool groups, agents, skills, workers, colour themes
and switch defaults, and its own routes and screens. Base stays general and
public, and runs the same with no edition at all.

An edition's code lives in its own repository, not in this one. Its build
takes one base release tag, lays the edition's files over it, and builds its
own images. A box runs an edition when its `.env` points at that edition's
image namespace (`MANTLE_IMAGE_NAMESPACE`). Rolls, the updater and the client
pair work as they do for base.

## The rule: an edition adds, it never replaces

An edition's files sit at their base paths. Every one must be new to the
base tree, except the stubs below, which base ships empty for an edition to
replace. `scripts/edition-check.sh <overlay-dir>` checks this before the
build copies anything, and refuses a file that would replace any other base
file.

## The stubs

The one list is `scripts/edition-stubs.txt`.

| Stub                                                | What an edition puts there                                                | Read by                                                   |
| --------------------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------- |
| `packages/tools/src/edition.ts`                     | `EDITION_TOOLS`: builtin tool definitions                                 | the tool registry, and the MCP surface (`editionTools()`) |
| `packages/config/src/edition.ts`                    | `EDITION_FEATURE_DEFAULTS`: another default for a base environment switch | `feature()` (`features.ts`); the box's `.env` line wins   |
| `server/web/lib/system-manifest/edition.ts`         | `EDITION_MANIFEST`: manifest entries and own pipelines (lists below)      | the system manifest, so the seed and the reconcile        |
| `packages/share-ui/themes/edition-seeds.mjs`        | `EDITION_THEME_SEEDS`: colour theme seeds                                 | `seeds.mjs`, so `pnpm themes:build` and the picker        |
| `server/web/lib/auth/route-mcp-ledger.edition.json` | the route-to-tool lines of the edition's own routes                       | `route-mcp-ledger.test.ts`                                |

Each hook appends the edition's entries after the base ones. An entry on a
name base already holds fails: a tool name any base tool holds (a builtin,
a `control_*` tool, a tool the MCP surface defines itself) at load, a theme
id at the generator, a ledger line in its test, a manifest slug in
`manifest.test.ts` (an HTTP tool's slug too, against the other HTTP tools
and every tool name the registry holds), a Recall map's key in
`recall-maps.test.ts`.

## What the manifest stub holds

`EDITION_MANIFEST` has one list per kind. Base ships every list empty.

- **Skills, tool groups, agents, workers.** As a base manifest entry of the
  same kind (`server/web/lib/system-manifest/CLAUDE.md`, "The propagation
  contract").
- **HTTP tools** (`httpTools`). Seeded as the base ones are, before the tool
  groups. A tool group must hold each one, and no base group takes an
  edition's tool, so the edition brings that group in `toolGroups`. The key is a vault reference: the box adds the key.
- **Recall maps** (`recallMaps`). Seeded once per brain by key, as the base
  ones are: published, the prompt confirmed. A map the owner edits or
  deletes later stays as the owner left it. Changed words reach fresh
  brains only.
- **Own pipelines** (`pipelines`). Each entry is the whole package
  `pipeline_install` takes (`{ files }`, docs/pipelines.md, "Own
  pipelines"). The boot reconcile and the onboarding install each one with
  the same function an Admin's install runs (`installEditionPipelines` in
  `seed.ts`, which calls `installPipeline`), so every check of an install
  holds:
  - a box set to curated pipelines (`MANTLE_PIPELINES=curated`) and a box
    with no pipelines folder install none;
  - an id a built-in holds is refused, and so is an extension another
    reader reads;
  - the same version with the same files changes nothing; a higher version
    in a later edition release replaces the package; a higher version an
    Admin installed is kept.

  A package that is refused, or whose install fails, is logged and the
  others go on. It is tried again at the next release's reconcile; an Admin
  can install it by hand before that. There is no record of its own: the stored package is the
  record. So an edition pipeline an Admin removes comes back at the next
  release's reconcile, as a built-in cannot be removed at all. To stop one
  for a workspace, switch it off there (`pipeline_set`): the off list stays
  through an install.

  **Cost.** The install starts no run. It reads no file that is on the box:
  no re-read, no reindex, no extraction. Only new uploads use the pipeline.
  A person starts a re-read of the files that are there (`pipeline_run`).

A stub imports only TYPES from the file that reads it (`registry.ts`,
`features.ts`, `manifest.ts`). A value import would load that file from
inside its own load.

A public sample edition in the tests (`server/web/lib/system-manifest/edition-slot.test.ts`,
`server/web/lib/system-manifest/edition-pipelines.db.test.ts`,
`packages/tools/src/edition-slot.test.ts`, `packages/config/src/edition.test.ts`)
proves the registry, switch, manifest, pipeline and theme hooks pick an
edition up, so base CI catches a broken hook. The MCP surface lists `editionTools()` the
same way it lists `controlTools()`.

## The edition build

1. Check out base at one release tag.
2. `scripts/edition-check.sh <overlay>` on the files the edition writes by
   hand. It does not cover generated files.
3. Copy the overlay in.
4. Regenerate every generated file and snapshot, since the edition's tools,
   themes and routes change them: `pnpm themes:build`, the route manifest,
   and the MCP and route-policy snapshots (`tools-list.*.json`,
   `surface-decisions.json`, `route-policy.rows.json`). Then run the full
   verify on the merged tree.
5. Build the images, and push them to the edition's private namespace.

Edition themes reach a client only through a `share-ui` built from this
merged tree: the client edition build uses that package, not the published
`@crossworks/share-ui`.

## What is not a hook

- **Person-only acts.** There is one list (`packages/tools/src/person-only-acts.ts`,
  owner 2026-11-07). An edition tool that must be a person's act gets its
  row there, in base, by name, as the Control Center's tools do.
- **The parser image.** An edition's pipelines are own pipelines, installed
  as data (the manifest stub's `pipelines`, above), so the parser image
  stays the base one. A preset is a switch default (above) or a manifest
  entry.
- **Routes and screens.** New files at new paths; the route manifest picks
  them up. Their ledger lines go in the edition ledger file.

## Private images: the updater's registry login

A box on private images needs a pull login. Put a Docker `config.json` with
a read-only pull token in `${MANTLE_DATA_DIR}/registry-auth/`. The updater
reads it (`DOCKER_CONFIG=/registry-auth` in `docker-compose.yml`). With no
file there, the updater pulls with no login, as before. The updater
container picks up this mount only when it is made again
(`docker compose up -d updater`); a roll leaves the updater as it is.

A pull or a registry check run outside the updater (an install,
`scripts/roll.sh`'s check that the images exist, a manual
`docker compose pull`) needs its own login where it runs (`docker login`).
