# Editions

An edition is a layer on top of Mantle base for one company or one market.
It brings its own tools, tool groups, agents, skills, workers, colour themes
and switch defaults, and its own routes and screens. Base stays general and
public, and runs the same with no edition at all.

## The Enterprise Edition is in base

The Enterprise Edition (EE) ships in the public image (owner, 2026-12-21).
Its code is in folders named `ee` (for example `packages/tools/src/ee/`,
`server/web/lib/ee/`) or `(ee)` (route folders, such as
`server/web/app/api/(ee)/fleet/`, which keep their URLs). Every file in such
a folder is under the [EE license](../LICENSE-EE.md), not the FSL. Production
use of an EE feature needs an Enterprise Subscription
([`ENTERPRISE-AGREEMENT.md`](../ENTERPRISE-AGREEMENT.md)).

Each EE feature is off until its switch turns it on ("Edition switches",
below). Off, it adds no load: the stubs import its code only while its switch
is on, its routes answer 404 before they load anything, and its service
idles. `server/web/lib/ee/control/cc-only-fleet.test.ts` holds this for the
Control Center.

New EE code goes in an `ee` folder, and is reached from base only through a
stub (below) or a route.

## Edition repositories

An edition can also keep its code in its own repository. Its build takes one
base release tag, lays the edition's files over it, and builds its own
images. A box runs such an edition when its `.env` points at that edition's
image namespace (`MANTLE_IMAGE_NAMESPACE`). Rolls, the updater and the client
pair work as they do for base. None is in use: the EE moved into base.

## The rule: an edition adds, it never replaces

An edition's files sit at their base paths. Every one must be new to the
base tree, except the stubs below, which base ships empty for an edition to
replace. `scripts/edition-check.sh <overlay-dir>` checks this before the
build copies anything, and refuses a file that would replace any other base
file.

## The stubs

The one list is `scripts/edition-stubs.txt`.

| Stub                                                | What an edition puts there                                                                                                | Read by                                                                                             |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `packages/tools/src/edition.ts`                     | `EDITION_TOOLS`: builtin tool definitions                                                                                 | the tool registry, and the MCP surface (`editionTools()`)                                           |
| `packages/config/src/edition.ts`                    | `EDITION_FEATURE_DEFAULTS`: another default for a base environment switch; `EDITION_SWITCHES`: the edition's own switches | `feature()` (`features.ts`), `editionFeature()` (`edition-switches.ts`); the box's `.env` line wins |
| `server/web/lib/system-manifest/edition.ts`         | `EDITION_MANIFEST`: manifest entries and own pipelines (lists below)                                                      | the system manifest, so the seed and the reconcile                                                  |
| `packages/share-ui/themes/edition-seeds.mjs`        | `EDITION_THEME_SEEDS`: colour theme seeds                                                                                 | `seeds.mjs`, so `bun run themes:build` and the picker                                                  |
| `server/web/lib/auth/route-mcp-ledger.edition.json` | the route-to-tool lines of the edition's own routes                                                                       | `route-mcp-ledger.test.ts`                                                                          |
| `packages/tools/src/owner-call-sites.edition.json`  | a line per call site of the edition's own files that runs a tool                                                          | `owner-call-sites.test.ts`                                                                          |
| `packages/tools/src/person-only-acts.edition.ts`    | `EDITION_PERSON_ONLY_ACTS`: the person-only rows of the edition's own tools                                               | `person-only-acts.ts`, so the gate                                                                  |
| `server/web/workers/control.ts`                     | the control service: it imports `lib/ee/control/service.ts` when the Control Center is on, and idles when it is off       | the compose service `worker_control` (profile `control`)                                            |

Two more places take an edition's files, with no stub. `@mantle/db` and
`@mantle/tools` export `./ee/*` (`src/ee/*.ts`): an EE store or helper goes
in that folder, and is imported as `@mantle/db/ee/<name>` (only from EE code,
or lazily behind its switch). And three rate limit names in
`server/web/lib/route-limits.ts` (`EDITION_RATE_LIMITS`) are kept for the
Control Center's routes, because a route names its limit from that one
table.

Each hook appends the edition's entries after the base ones. An entry on a
name base already holds fails: a tool name any base tool holds (a builtin,
a tool the MCP surface defines itself) at load, a theme
id at the generator, a ledger line in its test, a manifest slug in
`manifest.test.ts` (an HTTP tool's slug too, against the other HTTP tools
and every tool name the registry holds), a Recall map's key in
`recall-maps.test.ts`.

## Edition switches

Each edition feature has one switch, on or off, with one answer in every
process (owner, 2026-12-15). The edition registers each key once, with its
default, in `EDITION_SWITCHES` (the stub `packages/config/src/edition.ts`).
`editionFeature(key)` (`@mantle/config`, `edition-switches.ts`) is the one
reader. The first answer wins:

1. the box's `.env`: `MANTLE_EDITION_FEATURES=atlas=on,other=off`;
2. the settings pack: `features` in its `pack.json` (below);
3. the edition's default in `EDITION_SWITCHES`.

A key the edition does not register is off, whatever the first two say,
and a pack that names a feature the image does not have does nothing.

The EE registers these, each off by default:

| Key              | Feature                                                                      |
| ---------------- | ---------------------------------------------------------------------------- |
| `atlas`          | each workspace's Bulletin ([bulletin.md](bulletin.md))                       |
| `cad`            | the drawing readers and drawing tools ("The drawing readers", below)         |
| `control-center` | the Control Center's own half ([control-center-ee.md](control-center-ee.md)) |
| `switchboard`    | chats between the boxes of one company ([switchboard.md](switchboard.md))    |

One switch closes the feature everywhere:

- **Tools.** The edition's `EDITION_TOOLS` imports a feature's tools only
  when its switch is on, so off, they are in no process and no MCP list,
  and their code is not loaded.
- **Routes.** The feature's routes answer 404 when it is off.
- **Screens.** `GET /api/shell` sends every registered switch in
  `features.edition`. The client shows an edition screen and its menu item
  only when its key is `true` there.

The switches read `pack.json` alone, in every process, once per process
(owner, 2026-12-15): a `pack.json` that fails its check (its shape, or a
`minVersion` above the image) gives no switches. A fault in a manifest list
refuses the lists, the name and the logos, and leaves the switches.

## Where an edition's screens live

The client half of an edition feature (its screen, its menu item, its
client tests) is in the base client, `mantle-client`, hidden by the
feature's switch (owner, 2026-12-15). So there is one client, one desktop
app and one phone app, and an edition box runs the public client image.
The desktop app builds the client in, so a screen only in an edition
client would never reach it. The server half (routes, tools, the logic)
stays in the edition. The screen code is public: it is sent to every
browser anyway. The client edition stub (in mantle-client, the web-ui
package's edition.ts) stays for a name, marks and menu items that are not a
switched feature.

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
edition up, so base CI catches a broken hook. The MCP surface lists `editionTools()`.

## The settings pack

A settings pack is a customer's settings, with no code: manifest entries,
the prompts they name, a product name and logos. One image serves every
customer of an edition; the pack makes the box theirs. It is a folder on
the box, `${MANTLE_DATA_DIR}/edition-pack/`, which compose mounts
read-only at `/edition-pack` in every app service
(`MANTLE_EDITION_PACK_DIR`). The server reads it at boot
(`server/web/lib/system-manifest/pack.ts`). A folder with no `pack.json`
is no pack, so a box without one runs as before (docker makes the folder
empty when it is absent).

```
edition-pack/
  pack.json             id, name, version, minVersion, productName, shortName,
                        sharedName, defaultTheme, features
  manifest/<list>.json  one JSON array per list: skills, toolGroups, agents,
                        workers, httpTools, recallMaps, pipelines
  prompts/<name>.md     the texts the entries name
  brand/logo-light.*    brand/logo-dark.*   (svg, png, jpg or webp)
  brand/product-light.* product-dark.* product-square.* product-square-dark.*
  brand/icon.*          the product's own marks
```

- **The lists** have the shapes of `EDITION_MANIFEST`'s (above), checked
  strictly: a field the shape does not have is a fault. A text can sit in
  `prompts/` instead: a skill's `instructionsFile`, an agent's
  `systemPromptFile`, a Recall map's `prompt.bodyFile`. `manifest.ts`
  appends each list after the base and edition entries, where
  `EDITION_MANIFEST` is appended, so the seed, the boot reconcile, the
  config checker and the integrity check treat them as manifest entries.
  A pack's own pipelines install with the edition's
  (`installEditionPipelines`).
- **Add only.** An entry on a slug or key a base or edition entry holds is
  refused: a skill, group or agent slug, a Recall map key, an HTTP tool's
  slug against every tool name, a worker's kind (a pack adds a worker of a
  kind base does not ship; it never replaces one). An agent may not be the
  persona.
- **Names are checked.** A group's tools, an agent's groups and skills
  must be known (base, edition or the pack), and a group of the pack holds
  each of its HTTP tools.
- **minVersion.** A pack whose `minVersion` is above the image is refused.
- **Whole or not at all.** Any fault refuses the whole pack: one log line
  (`[edition-pack] settings pack <id>@<version> REFUSED ...` with the
  detail), the codes on the box status, and the box runs as if there were
  no pack. A bad pack never stops a box.
- **Box status.** `box_status` (and so MCP, and `GET /api/box-status`)
  carries `editionPack`: `state` (`none`, `loaded`, `refused`), the id and
  version, the entries per list, and the codes of a refusal (fixed words,
  `EDITION_PACK_ERROR_CODES` in `@mantle/client-types`).
- **Brand.** `/api/appearance` and `/api/shell` carry `productName` (the
  client's name where the box has no site name).
- **Logos.** `brand/logo-light.<ext>` and `brand/logo-dark.<ext>`, each
  optional, one file per variant (two of one variant is a fault). The
  type comes from the bytes, as for an upload (`logo-validation.ts`):
  SVG, PNG, JPEG or WebP, at most 512 KB, and an SVG with active content
  (script, an event handler, `foreignObject`, a `javascript:` link) is a
  fault. Any size and aspect: a wide wordmark is fine (shown at header
  height, width scales). A box with no logo upload of its own (neither
  variant) shows the pack's logos everywhere the box logo shows: the
  sign-in screen (`/api/appearance`), the shell (`/api/shell`) and the
  bytes at `/api/appearance/logo` and `?variant=dark`. With no dark logo
  the client shows the light one in dark mode. The version is `p` and the
  first 8 hex of the file's sha256 (an upload's is 8 hex), so the cache
  is sha-addressed and the appearance screen shows it as the pack's: an
  upload replaces it, and Remove is not offered. The order: the box's
  upload, then the pack, then the edition, then base. An upload and a
  pack logo are never mixed.
- **Product marks.** The logos above are the box owner's. The product marks
  name the product, and stand where the MantleOS marks show, whatever logo
  the box has: `brand/product-light.<ext>` and `brand/product-dark.<ext>`
  (the wordmark: sign-in, the rail, the mobile bar),
  `brand/product-square.<ext>` and, when it needs one,
  `brand/product-square-dark.<ext>` (the update notice, about 144 px high),
  and `brand/icon.<ext>` (16 to 32 px: the folded rail, the version line, the
  tab icon, a share page's too). Each is optional, with the same checks as a
  logo. One of a light and dark pair alone shows in both modes, and with no
  icon the square one stands in. `/api/appearance` carries their versions as
  `productMarks` (null with none), and `/api/appearance/logo` serves the
  bytes at `?variant=product-<mark>` (`light`, `dark`, `square`,
  `square-dark`, `icon`). The desktop app's own window icon stays MantleOS:
  one app serves every box.
- **No secrets, no tables.** A key stays in `.env` or the vault: an HTTP
  tool names it as a vault ref (`{{secret:service/label}}`).
- **A change** reaches the brain by a restart: the boot reconcile runs once
  per key, and the key is the image version with the loaded pack's id,
  version and hash (`reconcileKey` in `pack.ts`). So a changed pack writes
  its new entries at the next restart, as a new base release does. The hash
  covers the files the box reads (`pack.json`, `manifest/`, `prompts/`,
  `brand/`), and box status shows its first 12 hex (`editionPack.hash`):
  two boxes with one hash run the same pack. A Recall map is seeded once
  per brain by key. Taking an entry out of a pack does not take it off a
  brain: the reconcile adds, as for base entries; disable it there.

### How a box gets the pack

The box's `.env` names the pack and its tag:
`MANTLE_EDITION_PACK=pe@v0.1.0` (`<name>@<tag>`). `scripts/roll.sh` checks
it before anything changes (step 2h): the tag is in a local checkout of
`mantle-<name>` (next to this repo's main clone, or in `ROLL_PACKS_DIR`),
and its `minVersion` is not above the release the roll goes to. Then it
copies `pack.json`, `manifest/`, `prompts/` and `brand/` at that tag into
the folder the app containers mount at `/edition-pack` (step 3d), so the
roll's own restart loads it. `scripts/roll.sh --pack-only <box>` copies the
pack and restarts the containers that mount it, with no release: the way to
ship a pack change alone. With no `MANTLE_EDITION_PACK` line the folder is
left as it is.

`features` sets the edition switches (above). Not applied yet:
`defaultTheme` and `shortName` are read and checked, and nothing uses them.
Any other file in `brand/` (`favicon.*` too) is allowed and not read.

The format is the schema in `pack.ts` (`PackJson` and the list schemas,
strict) and this section; the sample pack below holds every part. A pack
is checked by loading it: `box_status` says `loaded`, or the codes of a
refusal, and the boot log line names each fault with its file.

The public sample pack is `server/web/lib/system-manifest/__fixtures__/sample-pack`
(`pack.test.ts`, `pack.db.test.ts`).

## The edition build

1. Check out base at one release tag.
2. `scripts/edition-check.sh <overlay>` on the files the edition writes by
   hand. It does not cover generated files.
3. Copy the overlay in.
4. Regenerate every generated file and snapshot, since the edition's tools,
   themes and routes change them: `bun run themes:build`, the route manifest,
   and the MCP and route-policy snapshots (`tools-list.*.json`,
   `surface-decisions.json`, `route-policy.rows.json`). Then run the full
   verify on the merged tree.
5. Build the images, and push them to the edition's private namespace.

Edition themes reach a client only through a `share-ui` built from this
merged tree: the client edition build uses that package, not the published
`@crossworks/share-ui`.

## Base tests count base

A base test that pins base by name or count (the MCP surface, the route
rows, the tool policy lists, the write-route sweeps) leaves the edition's
own tools and routes out, so a merged tree passes it. Two helpers say what
the edition added:

- `isEditionTool(slug)` and `listBaseBuiltins()` (`@mantle/tools`): the
  tools of `EDITION_TOOLS`.
- `isEditionRoute(key)` (`server/web/lib/auth/edition-routes.ts`): the
  routes of the edition ledger file (every route has a ledger line).

A rule every tool or route must hold still reads them all: a declared
policy on every MCP tool, a caller on every route row, a named surface on
every call site that runs a tool (the edition's call sites go in its stub).
The tests of the stubs check their shape, not that they are empty. The
edition brings its own tests for its own tools and routes.

The EE's files are in base, so a base pin that lists files (the process
inventory, `docs/process-inventory.md`) lists them too.

## Person-only acts

There is one list (`packages/tools/src/person-only-acts.ts`, owner
2026-11-07). Base holds its own rows. An edition tool that must be a
person's act gets its row in the stub `person-only-acts.edition.ts`, and the
list appends it. A row only refuses: an edition can add one, and it cannot
remove or change a base row. The edition's test holds its rows by name.

## The Control Center

The Control Center has two halves ([control-center.md](control-center.md),
owner 2026-12-16). The box half is base: the signed call a linked box
accepts, the control tables, and the part of the store that makes a ban
(`@mantle/db/control-bans`, for SCIM). The CC half is EE
([control-center-ee.md](control-center-ee.md)), behind the switch
`control-center` (`CONTROL_CENTER_SWITCH`, `@mantle/config`): the Fleet
routes, the control_* tools, the control service and SCIM.

**A Control Center of before the move.** Up to v0.804.25 a box was a
Control Center by `MANTLE_IS_CONTROL_CENTER=on` in its `.env`. No later
release reads that key. From v0.804.26 until the EE came into base, no
release had the CC half at all. `scripts/roll.sh` refuses to roll a box
whose `.env` has the old key on, to a release whose `docker-compose.yml` no
longer hands the key to the containers (step 2i). A dry run refuses it too.
To move such a box: set `MANTLE_EDITION_FEATURES=control-center=on`, take
the old line out of its `.env`, and roll it to a release whose
`packages/config/src/edition.ts` registers `control-center`. With no old
line, step 2i asks nothing. The check is `roll.sh`'s only. The box's own
updater (the Update button) does not ask it, so do not update such a box
from its own screen.

## The drawing readers

The readers of engineering drawings are EE (owner, 2026-12-21), behind the
switch `cad`: the built-ins drawing-cad (DWG, DXF, DGN), plot-dwf (DWF,
DWFX), drawing-pdf (PDF drawings), drawing-raster (TIF scans, SMF, HP-GL
plots), site-tags, iso-title-block and pdf-sheet-read, and the tools
circuit_trace, circuit_verify, dwg_render and drawing_redraw. Their code is
in `packages/files/src/pipelines/pkg/ee/`, `server/parser/cad/ee/` and
`packages/tools/src/ee/cad/`. The readers ezdwg, ezdgn and ezdxf stay
third-party code under their own MIT licences. Base keeps the PDF router,
the PDF book, page and form readers, sheets, mail, Access, DocLang, links
and plans.

Off, `EDITION_PIPELINES` (`packages/files/src/pipelines/builtin.ts`) keeps
these built-ins off the box's list (`builtinsOn`, the registry's
`pipelinesOf`), so no job of theirs is sent and no step of theirs loads. A
drawing stays a plain file: the core gives it no text and no pictures
(`isEnterpriseDrawingExt`, `@mantle/files/slug`), and a PDF the router
names a drawing has no reader. The tools are not registered, and the MCP
server text does not name circuit_trace. Their ids stay the built-ins', so
no own pipeline takes them.

**A box with drawings.** Every box that reads drawings gets
`cad=on` in `MANTLE_EDITION_FEATURES` in its `.env` before its roll (owner,
2026-12-21). `scripts/roll.sh` refuses to roll a box that holds drawing
files (by name: DWG, DXF, DGN, DWF, DWFX) and has no `cad=on` in its `.env`
to a release whose `packages/config/src/edition.ts` registers `cad` (step
2j). A dry run refuses it too. As 2i, the check is `roll.sh`'s only.

## What is not a hook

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
