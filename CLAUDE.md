# Mantle: repo guidance

## Worktrees are the default for parallel work

If more than one session touches this repo at once, a second Claude session, or
a session running alongside your editor; they must **not** share the original
checkout. Sharing one working directory has caused real failures here: a session
switched the branch out from under another, uncommitted edits intermingled, and a
shared `node_modules`/lockfile broke imports (a package showed up "not found"
after a revert that never re-installed). Give each parallel session its own git
worktree (separate working dir, branch, index, and `node_modules`) and none of
that class of bug can happen.

**Spin one up (one command):**

```sh
scripts/new-worktree.sh <name> [base]      # base defaults to main
cd .claude/worktrees/<name>
```

It forks a branch (`feat/<name>`), runs `bun install` (from Bun's shared
cache, so ~seconds), and copies `.env.local`. Tear down with
`scripts/rm-worktree.sh <name>`.

**Rules of the road**

- The **original clone is the integrator**: keep it on `main` and use it for
  merges/releases. Don't develop features directly in it while other sessions
  run; do feature work in a worktree.
- **Only the integrator merges to main, and only on the owner's word.** Build
  and commit on your own branch, then hand it over. A word to build is not a
  word to merge.
- `main` (or any branch) can be checked out in **only one** worktree at a time.
  Land a finished branch with **`scripts/merge-branch.sh <branch>`** (runs from
  anywhere, operates in the integrator): ff-only merge, then the version bump as
  its own `release:` commit ON MAIN. Feature branches never touch version
  fields; bumping there made every concurrent session edit the same 4
  package.json lines, a guaranteed conflict; `bun run version:bump` now refuses to
  run off main. If the merge isn't a fast-forward, rebase in your worktree and
  re-run the script.
- **Refs are shared** across worktrees, branches, tags, and the **stash stack**.
  Use unique branch names; don't run a bare `git stash` while others are active
  (scope it: `git stash push -- <paths>`).
- Each worktree has its own `.next`, so concurrent `next build`s are safe (the
  "one build at a time" hazard only applies inside a _shared_ checkout).
- Run the dev server on a non-default port when another session holds `:3000`
  (`PORT=3100 bun run --cwd server/web dev`).
- **The dev stack belongs to the original clone, not to your worktree.** Its
  Postgres and object-store (RustFS) data are bind mounts resolved relative to compose's working
  directory, and the compose project name is pinned (`mantle-dev`), so running
  compose from a worktree does not give you a separate stack, it gives you THE
  SAME containers pointed at a DIFFERENT data directory. `bun run infra:up`,
  `start`, `stop`, `reset` and friends all go through `scripts/dev-compose.sh`,
  which resolves the clone from the shared git dir and operates there; use those
  rather than a bare `docker compose -f docker-compose.dev.yml`. Your worktree
  still runs its own dev servers against that one database, which is the point.

  This is not hypothetical: on 2026-08-01 a stack brought up inside a worktree
  put the database in it, `rm-worktree.sh` deleted the worktree, and Postgres
  PANICked on a data directory that had been pulled out from under it. Nothing
  warned, because every individual step was doing exactly what it was told.

## Commits: no agent co-authorship

This repo is **public**, and the commits are Jason's work. Never add a
`Co-Authored-By: Claude …` trailer or a `🤖 Generated with [Claude Code]` line
to a commit message, GitHub renders them as a real co-author on the commit and
in the contributors graph, which misrepresents authorship. This holds for every
session, every model, every worktree.

A `commit-msg` hook strips them mechanically, but only once the clone opts in:

```sh
git config core.hooksPath scripts/git-hooks   # once per clone/worktree
```

That same setting enables the `pre-push` gate, which runs `bun run verify` before
a push (bypass with `--no-verify`). Write commit messages without the trailers
anyway; the hook is the backstop, not the rule.

History before 2026-07-25 still carries ~1695 of these. Left deliberately:
scrubbing them means rewriting every SHA and re-pointing 115 release tags,
which would re-fire the tag-triggered image builds.

## Runtime: Bun only

Web, api, the gateway, the workers, the migrate chain (`migrate`,
`pgboss:init`, `provision`, `objectstore:ensure`), the parser with its
readers and sandboxd run on Bun, with their scripts and the tests (owner's
word, 2026-11-07; plan: dev-brain page 06966c22, section 19). There is no
switch and no Node path for them.

- New server code runs on Bun. Do not add a Node path or a runtime check.
- Prefer what Bun gives natively where the plan says so (for example
  `Bun.S3Client` in `packages/storage`).
- Node stays, on purpose, for these only: the tools on a dev host and in CI
  that are not Bun's own (the repo's scripts that start with `node`), the image
  build, and the contract packages that mantle-client's tools (its build and
  tests) load on Node. The shipped client has no Node: Bun runs its box host,
  the rest runs in a browser (Jason, 2026-12-14). `bun run test:node` checks
  that those packages, and packages/config, load on Node.
- Neither run image has Node (`scripts/drop-node.sh`). In the image, `pnpm`
  is a small script (`scripts/pnpm-shim.sh`), so `docker exec ... pnpm -C ...`
  still works.
- Bun is the package manager too (`bun install`, `bun.lock`; Jason,
  2026-12-22). pnpm is gone: `packageManager` names Bun, so an old `pnpm`
  command stops with a message. Scripts run with `bun run <script>`, in a
  package with `bun run --cwd <dir> <script>`. `bun run <script>` reads no
  `.env` file; `bun <file>` does, unless it gets `--no-env-file`. Why each
  version is pinned: `docs/dependency-overrides.md`.

You need Bun on your path at the version in `.bun-version`.

The type check, the lint and the format are Bun's too (Jason, 2026-12-22):
`bun check`, `bun lint` on `eslint.config.mjs` and our own rules in
`eslint-rules/`, `bun fmt` on `.prettierrc.json`. Start them with
`bun run typecheck`, `bun run lint` and `bun run format`.

The tests run on `bun test` (Jason, 2026-12-22; vitest is gone). Run one file
with `bun run test <path>`: a bare `bun test` skips the setup in `scripts/test.ts`.
Test files still import from `'vitest'`: that name is a module inside Bun.

## KISS: a complex solution is not a good solution

MantleOS rule (owner, 2026-11-04). If a solution is not simple, it is not done.
Stop, and explore another solution that works better and is simpler.

- Some things are complex by nature. Do not add complexity on top of them.
- Security must not become so complicated that it compromises team work.
- **A Write switch is the final rule, for people.** If an item gets a Write
  switch for a workspace, members of that workspace may write it by hand. Do not
  add a second check on top. Test any rights rule for a person with one question:
  would the same member be allowed by hand?
- **Apps have no Table access at all**, even when the running member has the
  Write switch (owner decision, 2026-11-05). An app reads a file's rows with
  `file_sql` and keeps its own rows in `host.db`. One gate at the broker holds it
  on a box with `MANTLE_NO_AUTO_TABLES`; before that line, `app_tools_set` refuses
  a new Table tool, and one a list already holds still runs.

- **One or two checks (owner, 2026-11-07).** If a rule cannot be done with one
  or two checks, and it needs a tangent of many small checks, the checks have a
  flaw. Do not add a third check. Rethink the checks.
- **Users in a brain are trusted (owner, 2026-11-07).** They are highly trusted
  members, on an isolated box. Do not burden the system with endless checks
  between them. Close obvious holes, and do not treat each user as untrusted.
  The attacker is outside the brain. A finding that needs one trusted login to
  act against another is not a HIGH or a MEDIUM: log it as accepted risk or drop
  it, and add no guard. Accepted risks are in `docs/agent-ui.md`. Put this rule
  in every build brief and audit brief.

Stop and step back when a design needs a new column, trigger, state or
exception to explain a simple idea, or when audit rounds keep finding the same
class of hole. Bring the simpler option to the owner, with what it costs.

This does not remove the audits, the cost caps, or the strict rules for those
outside the team: public share links, read-only logins, API keys and
peers. The one owner-ruled limit: a person who may share may share any
item they can reach, another login's own item included.

## An agent may tighten a gate, never loosen one

One list, one test: `packages/tools/src/person-only-acts.ts` (owner, 2026-11-07).
A new approval, confirm, attest or publish step goes on it or on the test's stated exempt list.

## Other guidance

- **A handover heading's step code goes in the counters' list in the same
  commit.** The headings of `docs/_archive/actors-history.md` and
  `docs/_archive/plan-v3-*-handover.md` are read for step codes (R0, S3,
  S11a): a code in neither `HISTORY_HEADING_CODES` nor
  `HEADING_CODES_LEFT_OUT` (`eslint-rules/cleanup-counts.mjs`, the latter
  with why) fails `bun run arch:check`, so `bun run verify` and CI go red. Add it
  to one of them, with the handover, and re-pin `historyCodeComments` if
  the count moves.
- **The frontend lives in its own repo since 2026-08-13** (named jackdaw
  until 2026-10-21, now mantle-client; never recreate a repo called jackdaw,
  installed desktop apps reach the new name through GitHub's redirect):
  [crossworks-engineering/mantle-client](https://github.com/crossworks-engineering/mantle-client)
  (the owner UI + Tauri shell + web-ui kit + UI e2e; the Electron shell was
  removed on 2026-11-25). It consumes this repo's published contract packages
  (@crossworks/{client-types,content-core,voice-client,share-ui,app-build}).
  Plain `bun run dev` here runs the BRAIN (server + workers) and expects a full
  local stack.
- **A new route gets its line in `server/web/lib/auth/route-mcp-ledger.json` in
  the same commit** (owner, 2026-11-06: whatever a person can do in the client,
  their agent can do through MCP, for every call that is logical and useful).
  The line names the tool, the planned tool, or a stated reason for no tool. A
  route with no line, or a tool whose gate scope differs from its route with no
  stated reason, fails `route-mcp-ledger.test.ts`. A new person-only line also
  moves `PEOPLE_ONLY_ROWS` there, with the owner's word and a stated harm.
- **A new tool or route moves record files: run `bun run pins:update`**, then
  read each diff (`docs/scripts.md`). It only adds lines. It writes no
  baseline again, no raised pin and no ledger line: those stay a person's
  change. Never set a test's own `*_RECORD` switch to get green.
- UI conventions: [server/web/CLAUDE.md](server/web/CLAUDE.md).
- What a brain ships with (agents/skills/tool-groups/workers/persona): the system
  manifest is the single source of truth, see
  [server/web/lib/system-manifest/CLAUDE.md](server/web/lib/system-manifest/CLAUDE.md).
