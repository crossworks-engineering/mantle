# Versioning

Mantle uses [semantic versioning](https://semver.org/). The version is shown in
small text beside the **mantle** wordmark at the foot of the left rail's nav
(the changelog link), and served at `/api/version` for ops/uptime probes.

## Scheme

Pre-1.0, the parts mean:

- **minor** (`0.19`) tracks **major feature milestones shipped** (ingest + tiered
  memory, knowledge graph, embeddings, pages, tables, contacts, email in/out,
  recall, researcher, federation, telegram, journals, heartbeats, chat failover,
  tailscale inference, documentation, unified conversation, onboarding, …).
- **patch** (`.0`): fixes/iterations within a milestone; resets each minor.
- **`-alpha`**: the system runs in production and is used daily, but it's
  single-user, makes no stability guarantees, and the schema is still churning
  (breaking migrations still land). That's alpha, honestly, not beta. The tag
  drops when those guarantees firm up.

## Single source of truth

The root [`package.json`](../package.json) `version` field.
`server/web/package.json` is kept in lockstep so it never drifts. (The owner
UI and desktop app version on their own stream in the jackdaw repo since the
2026-08-13 split.)

## Bumps happen on main, as part of the merge

Feature branches **never** touch version fields. The old ritual (bump on the
branch, then merge) made every concurrent worktree edit the same 4 version
lines, so two sessions in flight meant a guaranteed conflict, or a silent
dedupe, at whichever rebase happened second. Merges into main are serialized
through the integrator clone (only it has main checked out), so the bump rides
the merge instead:

```bash
scripts/merge-branch.sh feat/my-thing          # ff-only merge + patch bump + release commit
scripts/merge-branch.sh feat/my-thing minor    # new milestone
scripts/merge-branch.sh feat/my-thing 0.700.0  # an exact version, for a release the owner names
```

If the merge isn't a fast-forward, the script tells you to rebase in the
branch's own worktree and re-run. It never tags and never pushes.

Migration numbers are claimed here, at merge time, never reserved ahead:
lanes merge out of order. Before the merge the script prints the next free
migration number (and the journal `when` it must beat), and refuses a branch
whose new migration has a number or a `when` at or below main's last. The
runner treats a `when` it has already applied as applied and skips the file
without a word, so a clash would ship a migration no box runs. On a refusal
nothing is merged: renumber in the branch's worktree (file name, journal tag
and idx, a `when` above main's last), keep the renumber proof test, and re-run.

`pnpm version:bump` is still there for release prep directly on main
(`pnpm version:bump 0.19.3-alpha` to set an explicit version, tag drops as
usual), but it now **refuses to run on any other branch**: that's the
mechanical enforcement of this section, same spirit as the pre-push demo gate.
`--force` overrides when you genuinely know better.

`patch`/`minor`/`major` operate on the numeric core and drop any `-alpha` tag,
pass it back explicitly (`0.20.0-alpha`) to keep carrying it while pre-1.0.

Tag and push only when cutting a release:

```bash
git tag v0.2.0
git push origin main v0.2.0   # the tag push cuts the release (see below)
```

> **Pushing a `v*` tag publishes a release.**
> [`.github/workflows/release.yml`](../.github/workflows/release.yml) builds the
> multi-arch image, pushes `titanwest/mantle:<tag>` + `:latest` to Docker Hub,
> and creates a GitHub Release with the deploy bundle. Self-hosters then see the
> new version in **Settings → Updates** (and the sidebar "Update available"
> chip). So the version bump isn't just cosmetic; the tag is the release
> trigger. See [`self-hosting.md`](./self-hosting.md).

## How it reaches the UI

Both tiers surface build identity through the shared `@mantle/web-ui/version`
module, which reads three `NEXT_PUBLIC_*` env values and exposes `VERSION_LABEL`
(`v0.19.0-alpha`) for the wordmark and `versionDetail()`
(`v0.19.0-alpha · 5a96bcd · 2026-06-05`) for the hover tooltip:

| value                     | source                                                  |
| ------------------------- | ------------------------------------------------------- |
| `NEXT_PUBLIC_APP_VERSION` | root `package.json` `version`                           |
| `NEXT_PUBLIC_GIT_SHA`     | `MANTLE_GIT_SHA` env, else `git rev-parse --short HEAD` |
| `NEXT_PUBLIC_BUILD_TIME`  | `MANTLE_BUILD_TIME` env, else wall-clock (UTC ISO)      |

Where those vars come from differs by tier:

- **`jackdaw` (Next.js)** inlines them at **build** in its `next.config.ts`,
  so there's no runtime cost; the values are baked into the client bundle.
- **`server/web` (Hono on Bun, no build step)** resolves them at **boot**
  in `server/web/server/main.ts`, reading the root `package.json` version plus
  `MANTLE_GIT_SHA`/`MANTLE_BUILD_TIME`, and sets the same `NEXT_PUBLIC_*` env
  before the app starts. `/api/version` reports from there.

## Changelog entries

User-facing releases get a markdown entry at `docs/_changelog/<x.y.z>.md`
(the `_` prefix keeps the folder out of the `/docs` reader and memory core indexing).
The in-app **/changelog** page renders the newest entry and links the rest;
the sidebar's version link shows a "What's new?" pill until the changelog has
been viewed on this build (localStorage `mantle_changelog_last_seen_version`
vs `APP_VERSION`). Entry format: an `# x.y.z — <date>` heading, then
`## Highlights` / `## Fixes` / `## Notes` sections, written for the operator
(what changed and where to find it), not commit-log prose. Not every patch
needs one, write entries for releases worth announcing.

## Docker builds

`.git` is excluded from the build context ([`.dockerignore`](../.dockerignore)),
so the build can't run `git` inside the image. The build script resolves the SHA

- time on the host and passes them in as build args:

* [`scripts/docker-build-push.sh`](../scripts/docker-build-push.sh) stamps
  `MANTLE_GIT_SHA` (short HEAD) and `MANTLE_BUILD_TIME` (UTC ISO).
* [`docker-compose.yml`](../docker-compose.yml) forwards them as `build.args`.
* The [`Dockerfile`](../Dockerfile) turns those ARGs into ENV in each app
  target. The **client** target picks them up during `next build` (inlined into
  the bundle); the **server** target has no build step, so they stay as ENV and
  `server/web/server/main.ts` reads them at boot.

A bare `docker build .` with no args still works, the SHA/time are simply
omitted from the label.
