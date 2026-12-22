# Dependency upgrade: 2026-07

Plan of record for bringing the dependency tree up to date. Branch:
`chore/dependency-upgrades`, forked from `main` at `f3249341` (v0.158.4).

Snapshot taken 2026-07-22 with `pnpm outdated -r`. Counts drift daily, re-run
before starting a wave; the _shape_ of the plan is what matters, not the exact
patch numbers.

## The situation

**86 packages behind**: 22 major, 39 minor, 24 patch, 2 deprecated.

The important split is not major-vs-minor, it's **what needs a manifest edit**:

|                                           |  count | how                                      |
| ----------------------------------------- | -----: | ---------------------------------------- |
| Already allowed by the declared `^` range | **67** | `pnpm update -r`, no `package.json` edit |
| Needs an explicit range bump              | **19** | edit the manifest, one at a time         |

Most of the drift is a **stale lockfile**, not stale manifests. 78% of it comes
back for the cost of one command and a verify run. The remaining 19 are the real
work.

### Baseline is green

Verified on this branch before any change:

```
pnpm verify   # typecheck (29 packages) + lint + format:check + vitest
→ 225 passed | 1 skipped (226 files) · 2565 tests passed | 38 skipped · exit 0
```

That is the gate for every wave below. CI (`build-check.yml`) runs the same four
steps plus `pnpm -C server/web build`, so anything that passes locally passes CI.

## Rules of the road

1. **One wave per release.** `pnpm version:bump patch`, commit, `--no-ff` merge to
   `main` from the integrator. A wave that can't be described in one changelog
   line is too big.
2. **Never batch a major with anything else.** One major per commit, so a
   regression is a `git revert`, not an archaeology dig.
3. **`pnpm verify` + `pnpm -C server/web build` green before every commit.** No
   exceptions, no "I'll fix the types after".
4. **UI-touching waves get a real look**: `pnpm dev:fe` against the workstation
   stack, not just a passing build.
5. **Anything that touches Postgres gets a backup first** and rolls to one box
   before the fleet.
6. **Re-run `pnpm licenses:notices`** at the end of each wave, the notices file
   is already ~6 weeks stale and has no CI guard (see the follow-up task).

## Wave 1: in-range refresh (67 packages, no manifest edits)

The cheap 78%. `pnpm update -r` moves everything to the top of its existing
range. Split into three commits so a regression is bisectable:

**1a, backend, tooling, types.** Everything except the editor and UI kit.
Notable movers: `@dbos-inc/dbos-sdk` 4.22→4.24 (durable runner), `@openrouter/sdk`
0.12.35→0.12.79 (44 releases of a 0.x, read its changelog), `imapflow` 1.3→1.4 and
`mailparser` 3.9.8→3.9.14 (email ingest), `grammy` 1.42→1.45 (telegram),
`undici` 8.3→8.8, `next` 15.5.18→15.5.21, `prettier` 3.8→3.9 (may reformat, run
`pnpm format` and commit the churn separately).

**1b, TipTap 3.23 → 3.28.** Sixteen `@tiptap/*` packages that must move together
or the editor breaks on mismatched peer versions. Gate: open a Page, exercise
tables, math, mentions, task lists, drag handles, code blocks.

**1c, Radix + UI.** `radix-ui` umbrella 1.4→1.6 plus ~15 individual
`@radix-ui/react-*`. Several are minors (avatar 1.1→1.2, slider 1.3→1.4, switch
1.2→1.3, select 2.2→2.3, slot 1.2→1.3). Gate: the master-detail settings screens,
dialogs, and every `Switch`/`Select` surface.

> **Checked, and it's fine:** the tree declares _both_ the `radix-ui` umbrella
> package and ~15 individual `@radix-ui/react-*` packages, and both import styles
> are in real use (5 files from the umbrella, ~19 from individual packages). That
> looks like it should produce two physical copies of each primitive and hence
> two React contexts, but the lockfile resolves **exactly one version per
> primitive**, so there is no skew and no double-context bug. (Duplicate
> `@radix-ui+*` directories under `node_modules/.pnpm` are stale leftovers from
> earlier installs, not live resolutions, don't be fooled by them, as I was.)
> Collapsing to one import style is tidiness, not a correctness fix.

### Wave 1 status: ✅ done (2026-07-22)

`86 → 27 outdated.` 59 packages moved, no major crossed, nothing added or
removed. Commits: `5bdfd251` (1a) · `0bbb83e1` (prettier churn) · `16313bd7`
(1b) · `fe90c621` (1c).

Gates at the end of the wave: `pnpm verify` green (2565 tests) **and** a full
`pnpm -C server/web build` green.

Two things worth carrying forward:

- **`pnpm update` rewrites the declared ranges, not just the lockfile.** The
  caret baselines moved too (`react ^19.0.0` → `^19.2.7`). Harmless and arguably
  good hygiene, but it means "in-range refresh" still produces a manifest diff,
  check it for net-new/removed deps rather than assuming it's lockfile-only.
- **`@types/heic-convert` 2.1.0→2.1.1 paid for itself.** It corrected
  `ConversionOptions.buffer` from `ArrayBufferLike` to `Uint8Array`, which let us
  delete a `as unknown as ArrayBufferLike` cast in `packages/files/src/transcode.ts`.
  Typecheck caught it; the fix was to remove the workaround, not re-fudge it.

Still outstanding (27), all needing an explicit range bump: the 19 originally
identified, plus 8 that took their in-range bump but still have a major waiting
(`eslint` 9.39.5→10, `next` 15.5.20→16, `@types/node` 22.20.1→26,
`@openrouter/sdk` 0.12.79→1.0, `concurrently`, `eslint-config-next`,
`@eslint/js`, `@types/nodemailer`).

## Wave 2: isolated majors (small blast radius, one commit each)

Each of these touches 0–3 files. Cheap, independent, high confidence.

| package                            | jump        |    files | what to prove                                                                                                                                                                                                                                                           |
| ---------------------------------- | ----------- | -------: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bcryptjs` + `@types/bcryptjs`     | 2 → 3       |        3 | **Existing password hashes still verify.** Log in as an existing user before _and_ after. v3 ships its own types → delete `@types/bcryptjs` (it's flagged deprecated).                                                                                                  |
| `chokidar`                         | 4 → 5       |        2 | Docs-collection watcher still picks up file changes.                                                                                                                                                                                                                    |
| `react-day-picker`                 | 9 → 10      |        2 | The shared `DateTimePicker`, events, todos, secrets.                                                                                                                                                                                                                    |
| `katex`                            | 0.16 → 0.18 |        , | Math rendering in Pages.                                                                                                                                                                                                                                                |
| `@openrouter/sdk`                  | 0.12 → 1.0  |        2 | Chat + embeddings still route. Pairs with 1a.                                                                                                                                                                                                                           |
| `nodemailer` + `@types/nodemailer` | 6 → 9       |        1 | **Send a real email.** Three majors on the outbound path. Check whether v9 ships its own types and drop `@types/nodemailer` if so.                                                                                                                                      |
| `pdf-parse` 1→2, `pdfjs-dist` 5→6  |             |        2 | PDF ingest + the password-protected path. `pdf-password.ts` dynamically imports `pdfjs-dist/legacy/build/pdf.mjs`, **that subpath may have moved in v6**; verify before assuming.                                                                                       |
| `esbuild`                          | 0.24 → 0.28 |        2 | Mini-app bundling (`packages/app-build`). Has an `allowBuilds` entry in `pnpm-workspace.yaml`. Build + publish an app, load it in the sandbox.                                                                                                                          |
| `@napi-rs/canvas`                  | 0.1 → 1.0   | 0 direct | Pinned `~0.1.100` deliberately. `next.config.ts` externalizes it _by name_ (including per-platform `@napi-rs/canvas-<os>-<arch>`) for the webpack production build, **read that block before bumping**, and prove `pnpm -C server/web build` still works, not just dev. |
| `@types/libsodium-wrappers`        | deprecated  |        , | No newer version exists. Check whether `libsodium-wrappers` now ships its own types; if so delete, else leave and document why.                                                                                                                                         |

### Wave 2 status: ✅ done, with two caveats (2026-07-22)

Nine of ten items landed. One was deliberately **not** taken.

| item                             | outcome                                            |
| -------------------------------- | -------------------------------------------------- |
| `@types/libsodium-wrappers`      | removed, upstream ships real types                 |
| `katex` 0.16→0.18                | ✅                                                 |
| `chokidar` 4→5                   | ✅ proved at runtime                               |
| `react-day-picker` 9→10          | ✅ `table` classNames key → `month_grid`           |
| `bcryptjs` 2→3 (+drop `@types/`) | ✅ v2 hashes proved to verify under v3             |
| `@openrouter/sdk` 0.12→1.0       | ✅ `/models/errors` subpath survived               |
| `nodemailer` 6→9 (+types 6→8)    | ✅ message building proved; real send still manual |
| `pdf-parse` 1→2                  | ❌ **held at 1.x**: see below                      |
| `pdfjs-dist` 5→6                 | ✅ + single-version pin                            |
| `esbuild` 0.24→0.28              | ✅                                                 |
| `@napi-rs/canvas` 0.1→1.0        | ✅ (was a required repair, not a bump)             |

**The big lesson: wave 1 shipped two latent breakages that its gates could
not see.** Both were in-range bumps whose transitive native deps moved:

- `pdf-to-png-converter` 4.0.0→4.1.1 pulled a second `pdfjs-dist` (6.0.227
  alongside 5.7.284). pdfjs compares API and Worker version strings _exactly_
  and its worker config is process-global, so two copies in one process break
  whichever loads second.
- The same bump moved its `@napi-rs/canvas` to 1.0.2 while `server/web` stayed
  pinned at `~0.1.100`. That pin exists so next.config.ts's webpack
  externalization _resolves_ at runtime, so the mismatch would have handed a
  0.1.x native binding to a library built for 1.0.x.

Neither `pnpm verify` nor `next build` executes a PDF, so both passed clean.
**Add a runtime smoke check to the gate for anything with a native binding
or a process-global singleton**, types and a successful build are not
evidence there.

**Done (2026-09-07):** `packages/files/src/pdf-stack.test.ts` (+
`pdf-stack-order.test.ts`) asserts that every consumer — pdf-parse,
pdf-to-png-converter and our own direct use — resolves pdfjs to the same file,
and runs all four pdfjs entry points in one process in both orders. It is in
`vitest run`, so `pnpm verify` and the pre-push gate now execute a PDF.

~~`pdf-parse` 2 is held back~~ **, superseded, see below.** It was held back on
the assumption that forcing it onto our pdfjs would degrade extraction. That
assumption was tested afterwards and was wrong; pdf-parse 2 was adopted in
`8201a03e`. See "pdf-parse 2, revisited".

Also worth carrying forward: **pnpm 11 reads `overrides` from
`pnpm-workspace.yaml`, not `package.json`.** A `pnpm.overrides` block in
package.json is silently ignored, `pnpm install` just reports "Already up to
date" and changes nothing.

## Wave 3: wide but mechanical

**`lucide-react` 0.469 → 1.25**: 201 files. It's an icon library going 0.x→1.0;
the risk is renamed or removed icon names, and **typecheck catches every single
one**. Big diff, low danger. Do it alone, let `tsc` drive the rename list.

**`recharts` 2 → 3**: 11 files. Real API changes between majors. Charts live in
the dashboard and `/debug/spend`; check each rendered chart visually.

### Wave 3 status: ✅ done (2026-07-22)

Both items landed. `16 → 14 outdated.`

**`lucide-react` 0.469 → 1.25 needed zero code changes** across all 201 import
sites, not one icon we use was renamed or removed. That clean pass was checked
to be _meaningful_ rather than vacuous: a canary importing a non-existent icon
fails with TS2305, so lucide's types are strict and typecheck really is proof
here. Bundle unchanged at 103 kB.

**`recharts` 2 → 3 needed five fixes**, all in the typing of custom tooltip and
legend content, all resolved using recharts' own exported types rather than
hand-rolled shapes:

| change                                                                 | fix                                                             |
| ---------------------------------------------------------------------- | --------------------------------------------------------------- |
| `payload`/`label`/`active` off public Tooltip props (context-injected) | use exported `TooltipContentProps`, as `Partial<>`              |
| `LegendProps` Omits `payload`, keeps `verticalAlign`                   | split the `Pick<>`; declare `payload?: LegendPayload[]`         |
| `dataKey` widened to allow a function                                  | no longer valid as a React key, reuse the stringified local     |
| `<Bar layout>` removed                                                 | parent `<BarChart layout>` already drove it; prop was redundant |
| `labelFormatter` first arg now `ReactNode`                             | narrow with `String()` before parsing                           |

> **Open verification gap.** There is no jsdom or testing-library in this repo,
> `vitest.config.ts` says outright that "UI behaviour goes through `pnpm build`
>
> - manual smoke". So verify + build being green says nothing about whether
>   charts actually _render_. Before merge, eyeball the dashboard
>   (`ingest-chart`, `spend-chart`, `brain-breakdown`) and `/debug/spend`.
>   Adding a render-test setup is worth considering, but not mid-upgrade.

### pdf-parse 2, revisited: adopted after testing (2026-07-22)

Wave 2 held pdf-parse at 1.x on the _assumption_ that forcing it onto pdfjs
6.1.200 (a full major above its pinned 5.4.296) would risk silently degraded
extraction. That was caution, not evidence. Tested afterwards; the assumption
was wrong.

**It works.** Two pins were needed rather than one, pdf-parse 2 also drags in
its own `@napi-rs/canvas` (0.1.80) beside our 1.0.2. With both pinned in
`pnpm-workspace.yaml`, the tree holds exactly one pdfjs and one canvas, and
every path passes: `parsePdf` → `extractPdfTextWithPassword` (the order that
previously failed), and rasterize either side of it.

**Extraction output changes, for the better:**

|                              |             pdf-parse 1.x |    pdf-parse 2 |
| ---------------------------- | ------------------------: | -------------: |
| output                       |              11,045 chars |    2,038 chars |
| tokens in v1 missing from v2 |                         , |       **none** |
| formatting                   | fixed-width, space-padded |          clean |
| page markers                 |                      none | `-- N of M --` |

81% of v1's output was whitespace padding that every PDF chunk carried into its
embedding. Decision: adopt, and **do not re-extract** existing PDFs, old ones
keep padded text, new ones get clean text, both retrieve fine.

> Correction to an earlier note in this doc: page markers are a **v1→v2**
> difference, not a pdf-parse-vs-pdfjs one. v1 emits none; v2 adds them. Raw
> pdfjs (the consolidation route) emits clean text with no markers.

**It also appeared to expose a drizzle instance split; it did not.** Worth
recording because the false trail cost real time, twice.

Removing the obsolete `@types/pdf-parse` stub produced 96 errors in
`packages/files/src/ops.ts`: `SQL<unknown> | undefined` "not assignable" to a
superset of itself, which genuinely is the signature of two copies of drizzle's
types. Reading the symlink in `node_modules/.pnpm` showed `packages/files` on a
bare `drizzle-orm` instance and `@mantle/db` on a peer-resolved one, so I
declared `postgres` to align them and filed a high-priority task claiming 12
packages were on the wrong instance.

**All of that was wrong.** Measured properly, `rm -rf node_modules` then
`pnpm install --frozen-lockfile`, i.e. what CI actually does:

```
21 packages → drizzle-orm@0.38.4_@types+react…postgres@3.4.9_react@19.2.7
 1 instance on disk
```

Every workspace package already shares one instance; pnpm's peer dedupe handles
it. The `postgres` dep was a phantom and is reverted (`3c120b40`). **Wave 4's
drizzle upgrade has no such blocker.**

> ### The lesson that actually generalises
>
> **`node_modules/.pnpm` accumulates stale `<pkg>@<ver>_<peers>` directories
> across incremental installs.** They are indistinguishable by eye from live
> duplicate resolutions, and a workspace package can be left symlinked to a dead
> one, producing type errors that look completely real and reproducible, and
> that vanish on a clean install.
>
> This caught me **twice** in this effort: first as "duplicate Radix copies" in
> wave 1, then here. Both walked back.
>
> 1. Verify duplicate-version claims against **`pnpm-lock.yaml`**, never
>    `ls node_modules/.pnpm`.
> 2. Reproduce any resolution diagnosis after
>    `rm -rf node_modules && pnpm install --frozen-lockfile` before believing it.
> 3. Don't infer a workspace-wide property from two packages, enumerate.
>
> The `pdfjs-dist` and `@napi-rs/canvas` overrides are the real thing by
> contrast: verified against the lockfile, and still one copy each after a clean
> install.

## Wave 4: deep, one release each

**`eslint` 9 → 10** (+ `@eslint/js`, `typescript-eslint`, `eslint-config-next`).
Lint-only, zero runtime risk, do it first in this wave to get a win. Flat config
is already in use. `eslint-config-next` is coupled to the Next major, so either
hold it at 15.x here or fold it into Wave 5.

**`vitest` 2 → 4**: two majors across 226 test files. Config and mocking APIs
move between majors. Risk is _test-only_, but a broken suite blinds every later
wave, so it must land clean.

**`zod` 3 → 4**: 141 files. Almost all of it is `z.object({...}).parse(body)` in
`server/web/app/api/**` route handlers: mechanical, and typecheck-guided. The one
genuinely risky site is **`packages/mcp-core/src/build-server.ts`**, where zod
shapes become JSON Schema for MCP tool definitions, a silent shape change there
degrades every tool the assistant sees. Diff the generated tool schemas before
and after and compare them explicitly. Zod 4 ships a `zod/v3` compat entrypoint,
so a staged migration is possible if the big-bang diff gets ugly.

**`drizzle-orm` 0.38 → 0.45** (+ `drizzle-kit` 0.30 → 0.31): 238 files, the
widest surface in the repo. Mitigating factor: **migrations here are hand-written
SQL run by our own per-migration-transaction runner**, not drizzle-kit generated,
so this is a query-API upgrade, not a migration-tooling upgrade. Still 0.x, where
minors are breaking by convention. Gate on the full suite plus a real
`/debug/integrity` corpus audit.

### Wave 4 status: ✅ done (2026-07-22)

`14 → 10 outdated.` The two tooling items are done; the two code-touching ones
remain.

**`eslint` 9 → 10** (`ec3a198f`, `e09419df`). The apparent blocker,
`eslint-config-next@15` peering `eslint ^7 || ^8 || ^9`, which would have
dragged Next 16 into this wave, turned out to be **dead weight**:
`eslint.config.mjs` uses `@next/eslint-plugin-next` directly and never
references it, there are no legacy `.eslintrc` files, and CI runs the root
`eslint .`. Removed it, plus `server/web`'s unused `lint: "next lint"` script
(`next lint` is itself gone in Next 16) and its stray eslint 9 devDep.

eslint 10 promotes two rules into `recommended`, and both found real things,
14 errors, all fixed, none suppressed:

- **`no-useless-assignment` ×11.** Two shapes: a `catch` re-assigning the same
  default the initializer already had (redundant assignment removed, comment
  explains why the default stands), and dead initializers where every branch
  assigns before use (`let x: T;` instead). The latter is a strict tightening,
  the initializer had been _suppressing_ TypeScript's definite-assignment check.
- **`preserve-caught-error` ×3.** Two extractor throws and a seed script were
  interpolating a caught error's message but discarding the error itself, losing
  the cause chain exactly on the DLQ path where debugging matters.

**`vitest` 2 → 4** (`33f01a09`). Suite size identical to baseline, 226 files,
2565 passed, 38 skipped. That's the check that matters: a runner major can
quietly stop collecting files and still exit green. Three fixes:

1. **vite had to be declared.** vitest 4 peers `vite ^6 || ^7 || ^8`, nothing
   declared vite, so the tree kept vitest 2's transitive vite 5 and pnpm just
   reported an unmet peer. Startup died on `ERR_PACKAGE_PATH_NOT_EXPORTED` for
   `./module-runner`. vite is now explicit at ^8.
2. **A mock had to become constructible.** `vi.fn().mockImplementation(() => …)`
   worked under vitest 2; vitest 4 forwards `new` to the implementation and an
   arrow can't construct, so `new OpenRouter(...)` threw and took out 21 tests.
   Now a class.
3. **`ReturnType<typeof vi.fn>` no longer describes a callable**: it widens to
   `Mock<Procedure | Constructable>`. 13 declarations across 3 files now carry
   explicit signatures.

**`zod` 3 → 4** (`08a78a73`). 141 import sites, **one** breaking change: zod 4
requires an explicit key type on `z.record()`. 16 single-arg call sites became
`z.record(z.string(), …)`. Nothing else needed touching.

> **The plan had the risk backwards.** It flagged `build-server.ts` on the theory
> that zod shapes become JSON Schema for MCP tools. It's the reverse, the bridge
> runs **JSON Schema → zod**. Tool schemas come from our own JSON Schema literals
> in `packages/tools/src/builtins-*.ts`, so the LLM-visible tool surface isn't
> generated by zod and can't drift here. What zod does at that boundary is
> _validate tool input_.
>
> That still needed proving: the bridge has **no test coverage** (the 9 mcp-core
> tests never touch `zodShapeFromJsonSchema`), and a validation change would
> loosen or tighten the MCP boundary silently rather than fail loudly. Every
> construct the bridge emits was checked at runtime under zod 4, including two
> whose change would be invisible and dangerous: unknown keys are still
> **stripped, not rejected**, and there's still **no implicit string→number
> coercion**. All unchanged.

**`drizzle-orm` 0.38 → 0.45 + `drizzle-kit` 0.30 → 0.31** (`88090933`). Seven 0.x
minors across 238 files and 18 declaring packages, bumped in one commit (a
partial bump _would_ split the workspace). **Zero code changes; typecheck clean.**

Types say nothing about emitted SQL, so two runtime checks:

1. **SQL is byte-identical.** 11 representative query shapes built under both
   versions and `.toSQL()` diffed, 11/11 identical, same param counts. `.toSQL()`
   is pure, so no database was needed.
2. **Migration hashes are unchanged**: the dangerous one. `migrate.ts` uses
   `readMigrationFiles` and records each hash in `drizzle.__drizzle_migrations`.
   Different hashing would make all 136 applied migrations look unapplied and
   **re-run against live databases on deploy**. All 136 hashes match exactly.

drizzle-kit is only reached by `pnpm db:studio`; the migration runner is ours and
doesn't use it, so its bump carries no deploy risk.

**Wave 4 complete. `14 → 6 outdated.`**

## Wave 5: framework

**`next` 15 → 16** (+ `eslint-config-next` 16). React 19.2 is already in place, so
the peer requirement is satisfied. Surfaces to check: `next.config.ts` (it carries
a hand-written webpack externals block for `@napi-rs/canvas`), route handlers,
middleware, the `(app)` route group, and the public `/s/[token]` surface outside
it. Detached mode (`pnpm dev:fe`) must still work, that's a documented
constraint in `server/web/CLAUDE.md`.

Do this **after** Wave 4 so zod/drizzle churn isn't tangled with framework churn.

### Wave 5 status: ✅ done (2026-07-22)

`6 → 5 outdated.` `next` 15.5.20 → 16.2.10 (`45ef942c`), worked through the
official upgrade guide against our real surface (94 pages, 7 layouts, 269 route
handlers, 282 client components).

**Most of Next 16's breaking changes don't reach us**: `params`/`searchParams`
were already `Promise<>` and awaited from the Next 15 migration, and there are no
parallel routes, no `revalidateTag`, no `unstable_` cache APIs, no server
actions, no AMP, no `serverRuntimeConfig`/`publicRuntimeConfig`, no `images`
config, and no global `scroll-behavior`. **Typecheck clean with zero code
changes.**

Three things needed attention:

1. **Turbopack is the default for `next build`, and a custom webpack config makes
   the build fail.** We have one (the `@napi-rs/canvas` + `esbuild`
   externalization) and it _didn't_ fire; because the hook is gated behind
   `process.env.TURBOPACK` with a comment claiming "`next build` leaves it
   unset". True under 15; **Next 16 sets `TURBOPACK="auto"` for `next build`
   too** (probed it), so the gate now excludes the hook and Turbopack never sees
   a webpack config. Accidentally correct. The comment is fixed; the hook stays
   as the code path for the documented `next build --webpack` opt-out.

   Turbopack was confirmed to externalize the native binding as well as webpack
   did, no `.node` bundled, and the emitted server JS calls
   `createRequire(...)("@napi-rs/canvas")` at runtime.

2. **`turbopack.root` is now pinned**: and this one matters for this repo's
   workflow. Next infers the workspace root by walking up for a lockfile, and
   from a worktree under `.claude/worktrees/` it walks _past_ this tree and picks
   the **integrator checkout**, resolving files from a different copy of the
   repo. Now derived from the config file's own location, correct everywhere.

3. **`--turbo` dropped from the dev script** (default in 16; superseded alias).

> **Deliberately not done: the `middleware` → `proxy` rename.** `proxy` is
> nodejs-only, our middleware is edge (Web Crypto session-cookie check), and the
> guide says to keep `middleware` if you need edge, with edge instructions for
> `proxy` promised in a later minor. Still supported; the build prints one
> deprecation warning.

Two things to know for later:

- **Pre-existing, not caused by the upgrade:** Turbopack's NFT tracer warns that
  `next.config.ts` → `packages/content/src/backup.ts` does dynamic filesystem
  work (the `/.dockerenv` and `/proc/self/mounts` probes) and traces broadly.
  Harmless here; we don't use `output: 'standalone'`, so tracing prunes nothing;
  the Dockerfile ships source + `node_modules` + `.next`.
- **`next build` no longer prints `size` / `First Load JS`** (removed in 16 as
  inaccurate under RSC). Any gate that greps for it needs updating.

## Wave 6: pg-boss 10 → 12 (highest risk, own release, staged rollout)

Two majors on the job queue. This is the only item on the list that can lose data.

- **30+ touchpoints** across `server/api`, `server/web/workers`, `packages/runs`,
  `packages/email`, `packages/telegram` (and the Microsoft package, since removed).
- **It owns and migrates its own `pgboss` schema on boot.** Once a box starts on
  v12 the schema is migrated; rolling back the image does _not_ roll back the
  schema.
- In-flight jobs at upgrade time are the failure mode to think hardest about.

Required sequence:

1. Read the v11 and v12 migration notes end to end. Budget real time for this.
2. `pnpm db:dump`, verified backup, restore-tested, before anything.
3. Drain the queues (stop workers, let in-flight jobs finish) before the roll.
4. Upgrade the **dev memory core only**. Run it for several days under real load,
   email sync, telegram, runs, heartbeats, maintenance sweeps.
5. Then one production box. Then the rest of the fleet.

Do not bundle this with any other change.

### Wave 6 status: ⛔ BLOCKED (2026-07-22)

**pg-boss stays at ^10.1.6.** Tested against a throwaway Postgres 17 (isolated
container; the live memory core was never touched and was verified unchanged at schema
24 / 5598 jobs afterwards).

Our memory cores run **pgboss schema version 24**. pg-boss 12 refuses to migrate from
it:

```
AssertionError: Cannot migrate pg-boss schema from version 24: the oldest
supported starting version is 25. Upgrade to a schema at or above that
version using an older pg-boss release first.
```

**A naive bump means every worker fails to boot**: email-sync, extract,
runs-dispatch, telegram-poll, calendar-sync, maintenance, heartbeats, on every
box in the fleet. And no path to 25 was found:

| release               | against schema 24                                               |
| --------------------- | --------------------------------------------------------------- |
| 10.4.2 (current)      | migration store holds **22..24**: 24 is the end of the v10 line |
| 11.0.0                | `AssertionError: Version 24 not found.`                         |
| 11.1.2                | `error: relation "pgboss.job_common" does not exist`            |
| 12.26.1 library       | refuses (above)                                                 |
| 12.26.1 CLI `migrate` | **same refusal, even `--dry-run`**                              |

Three things worth carrying:

1. **The CLI's `version` command is misleading.** It reports `Current 24 / Latest
37 / Migrations pending: 13`, arithmetic, _not_ a migratability check.
   `migrate` then refuses. Don't read "13 pending" as "13 will run".
2. **Failed attempts are safe.** After every failure the schema was still exactly
   24 with all seeded jobs intact; they abort before mutating. The failure mode
   is crash-on-boot, not corruption.
3. **pg-boss 12 is ESM-only with named exports.** `import PgBoss from 'pg-boss'`
   throws; all **10 import sites** would need `import { PgBoss }`. It also ships a
   CLI (`migrate`/`create`/`version`/`doctor`/`rollback`/`plans`), the right tool
   for the eventual migration, just not from 24.

Routes forward, none yet chosen: find the 11.0.x that does 24→25 (11.0.1–11.0.7
untested individually); get upstream guidance; hand-write the 24→25 migration; or
drain the queues and let 12 build the schema fresh at 37, accepting the loss of
queued/scheduled state. Filed as its own task.

> Worth noting for calibration: types and tests would have _passed_. `pnpm verify`
> stays green through a pg-boss bump, the failure only exists where a real
> pg-boss 12 meets a real schema-24 database.

## Deferred: TypeScript 5.9 → 7.0

> **Changed 2026-12-22 (Jason): the gate's type check is TypeScript 7.** `bun check`
> took the place of `tsc`. It uses the checker inside Bun, TypeScript 7.1.2 in
> Bun 1.5.0, so its version moves with `.bun-version`. The lint is `bun lint`. What
> stays deferred is the `typescript` **package** (5.9.3), which editors, the
> `typescript-eslint` parser and the count scripts load. The text below is about
> that package.

**Recommendation: do not attempt in this effort.** TypeScript 7 is the native
port, a different compiler implementation, not an incremental release. It lands
across all 29 workspace packages at once, and `typescript-eslint` 8.65 is very
unlikely to support it yet, which would take the entire lint gate offline exactly
when we need it most.

**Re-checked 2026-07-22, after eslint 10 and Next 16 landed, still deferred, and
now on evidence rather than caution:**

```
typescript-eslint@8.65.0  peerDependencies:
  eslint:     ^8.57.0 || ^9.0.0 || ^10.0.0     ← eslint 10 is fine
  typescript: >=4.8.4 <6.1.0                   ← excludes 7.x, and even 6.1
```

TypeScript 7 is outside `typescript-eslint`'s supported range, and the only newer
publishes are `8.65.1-alpha.*` prereleases. Next 16 is _not_ a blocker; it
declares no `typescript` peer at all.

So adopting TS 7 today means running the lint gate unsupported or losing it. That
gate is not decorative: the eslint 9→10 bump alone surfaced 14 real defects,
including dead initializers that were suppressing TypeScript's own
definite-assignment checking.

**Revisit condition, concrete and checkable:** when
`npm view typescript-eslint peerDependencies.typescript` includes 7.x.

## Sequencing summary

```
Wave 1  in-range refresh (67 pkgs, 3 commits)     ← start here, biggest win/effort ratio
Wave 2  isolated majors (10 items, 1 commit each)
Wave 3  lucide-react, recharts
Wave 4  eslint → vitest → zod → drizzle
Wave 5  next 16
Wave 6  pg-boss (backup + staged fleet rollout)
────────
defer   typescript 7
```

Waves 1–3 are low-risk and can move quickly. Wave 4 onward wants one release each
and time on the dev memory core between them.

## Keeping it from rotting again

The reason we're 86 behind is that nothing watches. Before closing this out:

- Re-run `pnpm licenses:notices` and commit (last generated 2026-06-10).
- Add a CI drift check that regenerates the notices and fails on a diff.
- Add a scheduled `pnpm outdated -r` report so drift is visible monthly instead
  of discovered annually.

---

# Refresh: 2026-09-07

A second pass, branch `feat/deps-refresh` off v0.232.177. Not a re-plan — the
waves above already did the hard migrations; this is the drift that accumulated
since, plus the majors that have appeared. `pnpm -C server/web deps:drift
--majors` (the tool the July effort's follow-up asked for, now built) reported
**49 in-range + 5 majors** at the start and **0 in-range + 3 held** at the end.

|                  |                                                                                  |
| ---------------- | -------------------------------------------------------------------------------- |
| in-range refresh | 49 packages, 33 manifests, 0 deps added or removed                               |
| majors taken     | `concurrently` 9→10, `vitest` 4→5, `nodemailer` 9→10 (+drop `@types/nodemailer`) |
| majors held      | `mcp-handler` 1→2, `typescript` 5.9→7                                            |
| pins left alone  | `pdfjs-dist` 6.2.108, `@napi-rs/canvas` 1.0.2                                    |

**Every one of the 12 open advisories (8 high, 4 moderate) closed on the
in-range refresh alone.** `pnpm audit` goes from 12 to "No known
vulnerabilities found" without a single override edit. Worth knowing before
reaching for a backstop entry: several of the existing ones in
`pnpm-workspace.yaml` had gone stale in the other direction — the `qs` floor
said `^6.15.2` while the live advisory wanted `>=6.16.0` — so a floor that was
right when written can quietly stop covering the thing it was added for.

## Held, with reasons

**`mcp-handler` 1.1 → 2.1 is not a bump, it's an SDK migration.** v2 peers
`@modelcontextprotocol/server@^2.0.0`, the successor package to
`@modelcontextprotocol/sdk` 1.x, which four workspace packages declare and
eight source files import. Same upstream repo and same exports shape (checked —
it is not a name takeover), but taking it means moving the whole MCP core onto
a new package major, which is its own project and touches the tool surface the
assistant sees. `mcp-handler` stays at ^1.1.0.

> **Taken (2026-10-08, branch `feat/mcp-sdk-v2`).** `@modelcontextprotocol/sdk`
> 1.30 became `@modelcontextprotocol/server` and `/client` 2.3.1, and
> `mcp-handler` is gone: `/api/mcp` serves through the SDK's own
> `createMcpHandler`, which is web-standard (`Request` in, `Response` out) and
> fits the route as it is. The official Hono adapter (`@modelcontextprotocol/hono`)
> was not needed: it only builds a Hono app with body parsing and Host checks,
> and the route is a file-routed handler behind our own gate. Three things to
> know:
>
> - **The tool surface did not change.** SDK 2 converts schemas to
>   draft-2020-12 by itself; `packages/mcp-core/src/register/tool-input.ts`
>   keeps the SDK 1 draft-07 output. `tools/list` was dumped before and after
>   over a real client: 285 owner tools and 292 login tools, names, order,
>   descriptions and input schemas byte-identical. The only change is that
>   `execution: { taskSupport: 'forbidden' }` is no longer sent (SDK 2 removed
>   tasks; an absent value means "forbidden"). `tools-list.test.ts` pins this.
> - **No `subscriptions/listen`.** SDK 2 also serves the 2026-07-28 protocol,
>   whose `subscriptions/listen` is an SSE stream with no end. The SDK caps
>   open listens per handler, and the route builds one per request, so that
>   is no cap. The server says `tools.listChanged: false` (nothing to listen
>   for) and the route answers a listen 405 (`server/web/lib/mcp-http.ts`).
> - **`createMcpHandler` caps a body at 4 MiB by default.** The route sets
>   `maxRequestBodySize` to the 128 MB ceiling `/api/mcp` already had, or an
>   owner's `file_upload` over MCP would 413.
> - **Connector OAuth.** SDK 2 checks the authorization server's issuer. A
>   pre-registered app (the Microsoft app, a manual app) names its server
>   itself, and Entra's metadata names the tenant GUID, so the provider now
>   hands the SDK that server's metadata as discovery state. The callback route
>   passes `iss` on (RFC 9207), except to such a configured server: Entra's
>   `common` metadata names a literal `{tenantid}` issuer. An unknown tool
>   call now answers a protocol error (-32602) instead of an `isError` result.
> - **Follow-up.** Persist discovery state (`saveDiscoveryState`), so the
>   SEP-2352 same-server check also runs for discovered connectors. Until
>   then the SDK logs one warning per OAuth callback.

**`pdfjs-dist` 6.2.108 → 6.3.289 and `@napi-rs/canvas` 1.0.2 → 1.0.8 stay
pinned.** These are the exact-pinned singletons from wave 2, so `deps:drift`
lists them as out-of-range majors; they are neither. They were left alone
because the runtime gate for them is currently red for an unrelated reason (see
below), and wave 2's own lesson is that a native binding must not be moved on
the strength of types and a build alone.

**`typescript` 5.9 → 7.0 remains deferred, and the documented revisit condition
is still unmet.** The July note says to revisit when
`npm view typescript-eslint peerDependencies.typescript` includes 7.x. Checked
2026-09-07 against `typescript-eslint@8.69.0`:

```
typescript: >=4.8.4 <6.1.0     ← still excludes 7.x
eslint:     ^8.57.0 || ^9.0.0 || ^10.0.0
```

## A pre-existing PDF bug the smoke check found

Wave 2's parting instruction was to add a runtime smoke for anything with a
native binding or a process-global singleton. Doing that here surfaced a live
defect that has nothing to do with this refresh — it fails identically on main:

```
rasterize first  → parsePdf fails:   API version "5.4.296" != Worker version "6.2.108"
parse first      → rasterize fails:  API version "6.2.108" != Worker version "5.4.296"
```

`pdf-parse` **vendors its own pdfjs 5.4.296 inside its dist**, where the
`pdfjs-dist` override cannot reach it. The lockfile shows exactly one
`pdfjs-dist` and looks correct. Since pdfjs compares version strings exactly
and its worker config is process-global, whichever of parse/rasterize runs
first wins and the other fails for the life of the process — and both live in
the extract worker (`load-body.ts` → `parseDocumentBytes` → `parsePdf`;
`images.ts` → `rasterizePdfToPngs`). Filed as its own task.

The generalisable bit: **an override pins what npm RESOLVES, not what a package
vendors into its own dist.** A single-version lockfile check cannot see this
class, and neither can typecheck or the build. Only running both paths in one
process shows it.

## Two smaller things worth carrying

- **Every katex bump costs a patch regeneration.** `patchedDependencies` keys
  an exact version, so the install fails outright (`ERR_PNPM_UNUSED_PATCH`)
  rather than silently dropping the patch — which is the good failure mode, but
  it means a katex bump is never a one-liner. The transform is mechanical
  (strip woff/truetype `src` fallbacks, keep woff2), so regenerating is cheap;
  verify it against the installed copy under `node_modules/.pnpm`, not against
  the patch file.
- **`pnpm update` resolves against a cached registry view.** katex 0.18.7 was
  published too recently for it, so `update` kept reporting 0.18.6 as the top of
  `^0.18.6`. An explicit `add pkg@version` forces the refetch. "Nothing to do"
  is not the same as current — which is the same lesson `deps:drift` exists to
  teach, one level down.

---

# Refresh: 2026-10-08

Third pass, branch `feat/deps-refresh` off v0.239.37. One commit per major,
the in-range moves together, image and tool pins alongside the npm tree.

|                  |                                                                                                    |
| ---------------- | -------------------------------------------------------------------------------------------------- |
| `pnpm audit`     | 39 advisories (2 critical, 18 high) to 3, none of which has a fix to take                          |
| in-range refresh | about 45 packages, plus `@firecms/neat` 1.0.2 to 1.1.0 and the two pinned singletons               |
| majors taken     | `katex` 0.19, `imapflow` 2, `@dbos-inc/dbos-sdk` 5, LibreDWG 0.14, Python 3.13 (media), sharp 0.35 |
| images           | browserless v2.57.0, tailscale v1.102.5, RustFS 1.0.1, ollama 0.40.1, ezdwf 0.0.7 from PyPI        |
| tooling          | pnpm 11.1.2 to 11.28.5                                                                             |
| held             | `typescript` 7, `mcp-handler` 2, Tika 4 (own task), `docker:29-cli`                                |

## What the gates do not see, and what was run instead

`pnpm verify` and the c2 gate (fresh Postgres, all 233 migrations, DB tests)
passed, but the runtime-sensitive moves each got their own check on the
workstation:

- **DBOS 4 to 5** changes the system database schema. A 4.27.6 runner wrote a
  finished workflow and left one enqueued; then the 5.2.11 code migrated the
  schema (`provision`, now running `dbos schema` in the migrate gate), a 5.x
  `DBOSClient` read the 4.x result, the 5.x runner finished the 4.x-enqueued
  workflow, and a fresh client enqueue ran. Roll one box first; the
  rollback recipe below was tested the same way.
- **imapflow 2 and nodemailer 10.0.15** against a throwaway GreenMail server:
  SMTP send, `probeImapConnection`, fetch, `mailparser`, attachment intact.
- **browserless v2.57.0 with puppeteer-core 25.12**: `browserHealth` and an
  A4 PDF.
- **Media image** (ezdwf 0.0.7, ezdwg 0.12.12, dwg2dxf 0.14, Python 3.13):
  built, and `/dwg/render` and `/dwf/render` render real DWGs and a
  synthetic DWF.
- **RustFS 1.0.1**: 1.0.0 wrote objects, 1.0.1 read and re-hashed them, 1.0.0
  read them again. Rollback by tag works. The mirror tag must be published by
  `rustfs-image.yml` before a roll.
- **ollama 0.40.1**: same embeddinggemma blob on both versions, cosine 1.000000
  on both embed APIs. Disk: 0.40 writes a converted copy of the model on first
  use, so `data/ollama` roughly doubles (593 MB to 1.2 GB).
- **A throwaway memory core** on the branch: web and runner boot, signup, page with
  math, share link, the public share view (server-rendered, KaTeX), search,
  table create.

## Rolling a box back from DBOS 5

Tested on the workstation with a 4.27.6 runner put back on a system database
that 5.2.11 had migrated and used:

- **4.x runs on the migrated schema.** It launches, runs new workflows and
  reads results 4.x wrote. It reads a result 5.x wrote as `null` (wrong, but
  silent), so `/runners` history from the 5.x period shows empty results.
- **4.x cannot run a workflow 5.x queued** (the upgrade guide says so too). It
  dequeues it, fails in dispatch, and leaves it `PENDING` for good. That is
  the one real hazard: a turn queued or in flight under 5.x at rollback time.
- **Restoring a pre-roll dump of `mantle_dbos_sys` also works, and is worse.**
  Workflows that were queued at dump time come back `ENQUEUED`, although 5.x
  already finished them, so 4.x runs them a second time (a duplicate reply).
- **The roll's own backup does not cover it.** `scripts/db-dump.sh` (and so
  the updater's pre-roll backup) dumps the `postgres` database only.

So the rollback is an image rollback without a restore:

1. Stop new work on the 5.x stack: stop `web` and `worker_runs`, the two
   services that enqueue through the DBOS client. Keep `api` running so the
   queue drains (it also starts Telegram turns itself; those finish within
   one turn).
2. Confirm the queue is empty in `mantle_dbos_sys`:
   `select status, count(*) from dbos.workflow_status where status in ('ENQUEUED','PENDING') group by 1;`
   Cancel anything left (`POST /api/runners/<id>` with `{"action":"cancel"}`,
   which needs `web` up for that one call, or `DBOSClient.cancelWorkflow`).
3. Roll the image back to the 4.x release. No database restore.

Keep a dump of `mantle_dbos_sys` before the roll anyway
(`docker exec mantle_pg pg_dump -U postgres -d mantle_dbos_sys -Fc`), but only
for a damaged schema, never as the routine way back.

## Held, with reasons

- **TypeScript 7**, the package only: `typescript-eslint` 8.71.1 still peers
  `typescript >=4.8.4 <6.1.0`. Revisit condition unchanged. The gate's type check
  is on TypeScript 7 since 2026-12-22 (`bun check`, see the section "Deferred:
  TypeScript 5.9 → 7.0").
- **mcp-handler 2.3**: still peers `@modelcontextprotocol/server` 2, the SDK
  successor package. A migration of the MCP core, not a bump.
- **Apache Tika 4**: a migration (Markdown by default on `/tika`, `X-Tika-PDF*`
  headers gone, forked-JVM sizing against the container limit). Split out as
  its own task. 3.3.1.0 is already the newest 3.x.
- **`docker:29-cli`** for the updater: it bundles Compose v5 where today's image
  runs v2.40, and the updater drives every roll. Needs its own updater test.
- **No fix published**: `braces` >=3.0.4 and `sprintf-js` >=1.1.4 do not exist
  (latest 3.0.3 and 1.1.3; lint and mammoth's CLI paths); the `katex` inside
  `mermaid` needs mermaid off `^0.16` (mermaid 12 still declares it).
- **Five packages one release back** (`nodemailer` 10.0.16, `imapflow` 2.2.10,
  `firecrawl` 4.45.0, `lucide-react` 1.53.0, `@hono/node-server` 2.1.4): all
  under a day old, which pnpm 11.28's default `minimumReleaseAge` refuses.
  They will pass the next plain `pnpm update`.
- **The sandbox image** (Node 22 on Ubuntu 24.04) and the retired MinIO build
  were left alone: a sandbox move is a new published tag, and MinIO is kept
  only for rollback.

## Two things worth carrying

- **pnpm 11.28 enforces `minimumReleaseAge` on the lockfile, not just on
  resolution.** A lockfile with an entry under a day old fails
  `--frozen-lockfile`. Forcing an `update pkg@x` to a fresh release now breaks
  CI the same day, so stop one release short.
- **pnpm 11.28 changed `licenses list` at the workspace root** to cover the
  root package only. `scripts/generate-notices.mjs` now passes `--recursive`.
  Generate the notices on Linux: a Mac run lists darwin-arm64 native
  packages instead of the linux-x64 ones the image ships.
