# Maintenance runner: registry, CLI, scheduled sweeps

Status: **all three phases shipped.** Phase 1 (registry + `pnpm maintain`
CLI, v0.150.0), Phase 3 (Maintenance tab on `/debug/integrity`, v0.151.0,
brought forward so admins don't need a terminal), Phase 2 (nightly cron
worker + `maintenance_runs` unified history, v0.153.0).

## Why

The repo accumulated ~22 operational scripts under `server/web/scripts/` (plus one
in `packages/email`), each with its own pnpm alias, its own flag conventions
(`--apply` vs `--go` vs `--dry-run` vs `--dry`), and no shared answer to the
questions that actually matter before running one:

- Is this a **one-off backfill** that's already done, or **recurring hygiene**
  that drifts back as data arrives?
- Does it **spend money** (chat model / embedding calls) or is it pure SQL?
- Is it dry-run by default, or live by default?

A July 2026 audit answered those questions for every script. The headline:
almost nothing needs "constant running". Only one job is genuinely recurring
data hygiene (`entities-dedupe`; new ingest keeps minting near-duplicate
entities), and two are backups already invoked on the backup cadence by
`scripts/db-dump.sh`. Notably **`dedupe:edges` is NOT recurring**: the
extractor is delete-then-insert idempotent, so duplicate `mentioned_in` edges
cannot accrue; the dashboard Memory-index card monitors the live duplicate
count and the script is a one-shot remedy if a regression ever appears
(see `docs/architecture.md` §9k). Thirteen scripts are completed one-off
backfills kept only for reference.

## Design

One source of truth, multiple consumers, the same shape as the system
manifest (`server/web/lib/system-manifest/`):

```
server/web/lib/maintenance/registry.ts     ← the registry (data)
        │
        ├─ Phase 1: server/web/scripts/maintain.ts   (CLI: pnpm maintain)
        ├─ Phase 2: server/web/workers/maintenance.ts (pg-boss cron sweeps)
        └─ Phase 3: /debug/integrity Maintenance tab (UI + run history)
```

### Why not heartbeats

Heartbeats (`packages/runtime/src/heartbeats`) are the wrong substrate: every fire resolves
an agent + skill and runs a **model tool-loop**: there is no plain-code
execution path, and `kind:'cron'` is unimplemented (interval/once only).
Scheduling SQL hygiene through an LLM invocation adds cost and nondeterminism
for nothing.

### Why pg-boss

pg-boss is already the background-job substrate and already does cron:
the email/calendar/microsoft workers each run
`boss.schedule(QUEUE, '*/2 * * * *')`. Phase 2 reuses exactly that idiom.

## The registry

Every task declares:

| Field                      | Meaning                                                                                                                                                                                        |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `slug`                     | stable id, used by CLI / worker / UI                                                                                                                                                           |
| `kind`                     | `recurring` (drifts back), `remedy` (monitored one-shot, re-run when a dashboard flags drift), `ops` (deliberate event: model change, key rotation, deploy), `backfill` (historical migration) |
| `status`                   | `live` or `retired` (completed backfills, still runnable with `--all`, hidden by default)                                                                                                      |
| `cost`                     | `sql` \| `io` \| `imap` \| `crypto` \| `embedding` \| `llm`, what a live run spends                                                                                                            |
| `schedulable`              | eligible for the Phase-2 cron worker                                                                                                                                                           |
| `script` / `cwd`           | what the runner spawns (`bun <script>` in `<cwd>`)                                                                                                                                             |
| `applyFlag` / `dryRunFlag` | which convention the script uses; absence of both = live-on-invoke                                                                                                                             |
| `requiresEnv`              | env vars beyond `DATABASE_URL` the script needs                                                                                                                                                |
| `dryRunCost`               | what a DRY run spends when it is not free (a preview that calls a model); CLI and UI both ask to confirm it                                                                                    |
| `uiArgs`                   | values the UI collects and passes as `--<name>=<value>`: `agent` (a slug, for the dry run) or `page` (a review page id, for the apply)                                                         |
| `cliOnly`                  | a reason the UI must refuse the task (flags it cannot collect); unused while `uiArgs` covers the agent/page tasks                                                                              |

**Hard guardrail** (enforced by a runtime assertion at module load and by
`registry.test.ts`): `schedulable` tasks must be free (`isFreeCost`, `sql` or
`io`), `status: 'live'`, `kind: 'recurring'`, and either dry-run-by-default
(`applyFlag`) or `readOnly`. Per the standing cost-safety rule, **model-spending
tasks can never be scheduled**, `re-embed`, `extract-backfill`,
`relations-backfill` etc. stay manual forever. `imap` stays barred too: it burns
mailbox round-trips. `readOnly` is what lets a pure report be scheduled; a
report the operator has to remember to run is exactly the failure it exists to
catch.

`registry.test.ts` also enforces that `schedulable: true` **is true**: that the
task has an in-process sweep the cron will actually reach, and vice versa. See
Phase 2 for the three tasks that silently didn't.

## Phase 1: CLI (`pnpm maintain`) ✅

A single terminal entrypoint that wraps the existing battle-tested scripts
without rewriting them:

```sh
pnpm maintain                     # list live tasks, grouped by kind
pnpm maintain list --all          # include retired backfills
pnpm maintain info <slug>         # full detail: flags, env, cost, notes
pnpm maintain <slug> [flags…]     # run it (flags pass through to the script)
pnpm maintain <slug> --apply      # generic --apply is translated to the
                                  # script's own flag (e.g. --go)
```

Runner behaviour:

- Spawns `bun --no-env-file <script>` in the task's `cwd` (env inherited from
  the runner, which loads `.env.local`), passing flags through verbatim (except
  the generic `--apply` translation; `@mantle/std/self-spawn`). The Maintenance
  tab does the same.
- **Spend brake:** a live run of a `cost: llm | embedding` task requires an
  explicit `--yes` in addition to the script's own flags.
- Retired tasks run only with `--force-retired` (they're kept for reference,
  not for casual re-runs; several are destructive or superseded).
- Never schedules anything; Phase 1 is on-demand only.

This CLI is also the seam for a future in-app "CLI screen": the registry is
data, so a web terminal page only needs an API route that lists tasks and
streams a run.

The runner always ends with one line of its own: `maintain: <slug> (LIVE)
finished OK in 12.4 min`, or `FAILED after ...: exit 1`, or `FAILED after
...: killed by SIGKILL (often out of memory ...)`. It spawns Bun itself, not
`pnpm exec bun`, because pnpm exec turns a killed task into a plain exit 1.
A log with no such line was cut off from outside (the runner itself died, or
the terminal that owned its output went away).

## File databases (`dwg-reindex`)

`pnpm maintain dwg-reindex` builds the read-only database of a table-type file
(`server/web/lib/maintenance/dwg-reindex.ts`), with no model and no Table. It is a
dry run until `--apply`: the whole box, or `--file=<id>[,<id>]` or `--folder=<id>`.
It reads at most `--limit` files a run (100 by default, 1000 at most), one at a
time and in id order, and `--after=<id>` goes on from the last run, so a file it
skips or one that kills the run cannot use up the cap. It takes files with no
name; `--again` also replaces a file's word. `--dgn-data` takes DGN files only,
built or not, and builds them again, so a DGN read before the DGN data reader
gets its item data, tags and shared cells; the box needs the parser image with
the DGN data reader (`docs/parser.md`). It skips V7 files, bytes that are not a
DGN and a file whose data read failed (`data-error`), and stops at the first V8
DGN the parser still reads with the old reader (exit 1, nothing written for it;
`--after=<id>` goes past it). It does
not go with `--table`, `--orphans` or `--count`. See
`docs/parser.md`, "Old DGN files get the DGN data". `--dwg-reader` is the same
rebuild for `.dwg` files, so a DWG read before the ezdwg reader gets its
result; it skips bytes that are not a DWG, stops at the first DWG the parser
still reads with the old converter, and does not go with `--dgn-data` or
`--pdf` either (`docs/parser.md`, "Old DWG files get the reader's result"). A box needs it
once after the roll to the reader. `--symbols` is the same rebuild for every
`.dwg`, `.dxf` and `.dgn` file, so a drawing read before the symbols pass gets
its Symbols, Placements and Shapes tabs (and its Texts tab the Height,
Rotation and Width columns `drawing_redraw` draws texts by); it skips bytes that are not the extension's
format (`not-cad`), stops at the first file whose reply has no `symbols` (an
image before the pass), and does not go with another rebuild or mode
(`docs/parser.md`, "Old drawings get their symbols"). Nothing rebuilds by
itself.

`--pdf` takes PDF files only, which the plain run leaves out. A PDF that reads
as a drawing, a form or a table of rows gets its database
(`docs/file-ingestion.md`, 3b). A document gets no name: it is counted
(`skipped not-drawing`), and the next run lists it again, so go on with
`--after=<id>` as the run prints. No model is asked: a file the rules leave
unsure gets a database that says `unsure`, and the decider is not asked for it
later, because the extract asks only while a file's bytes have no name. With
`--again` it also reads a PDF that has the word `unreadable` or `too-large`;
it leaves `no-rows` alone, which for a PDF is the decider's answer that the
file is a document. It does not read a scanned drawing with the vision worker:
that read runs in an extract of the file (`docs/file-ingestion.md`, 3b). It
does not go with `--dgn-data`, `--dwg-reader`, `--symbols`, `--table`,
`--orphans` or `--count`.

- `--orphans` lists names with no live row, of other bytes, of a private row, and
  `.build-*` past the hour; only `--apply` removes them. `--apply` refuses when
  there are names and no row matches any, as that is a wrong database.
- `--count` compares rows per tab, old Table against database, and exits 1 on a
  difference. The old Checks tab is left out, and extra tabs are only listed. A
  file that changed after its Table was made is counted as `replaced` and does
  not fail the run: a drawing by its stamp, any other by the dates, so a rename
  an hour after the Table reads as a change too.
- `--table` is the older mode, by name only: it rebuilds a drawing's auto-import
  Table in place, and a live run needs `--may-spend`, as it can pay for a model
  call per table.

Output is ids, counts and fixed words: never a title, a tab's name or a cell.

## Read again by a newer pipeline (`pipeline-reread`)

`pnpm maintain pipeline-reread --pipeline=<id>` reads again the files a
built-in pipeline read at an older version, or before stamps
(`server/web/lib/maintenance/pipeline-reread.ts`; the pipelines and the stamp
are in `docs/pipelines.md`). It takes a file of that pipeline's extensions
that has a database for its bytes, when the database's stamp is missing or
has a lower version. Versions compare as numbers: `1.10.0` is higher than
`1.9.0`. The stamp is the only selector. A file with no database is counted
(`no database`) and left: building it is the job of `dwg-reindex`.

It is a dry run until `--apply`: the whole box, or `--file=<id>[,<id>]` or
`--folder=<id>`. It reads at most `--limit` files a run (100 by default, 1000
at most), one at a time and in id order, and `--after=<id>` goes on from the
last run. A file at the current version uses none of the cap.

It spends nothing. It builds with `buildFileDatabase` and passes no parse
result and no decider, so no model is asked. It starts no extract job and
changes no summary, passage or embedding: only the file's database is written
again. `docs/parser.md`, "Old DWG files get the reader's result (a person starts
it)", says what stays as it was, and why. `process_extraction` does not
give the rest: it skips a file that is already extracted.

`--pipeline=drawing-pdf` runs as the other readers do (since MV5), with no
model. A PDF's database can hold the decider's answer and the sketch read,
both paid for with a model call, so a read again keeps them: it reads the
stored kind and decision once, skips a database with a sketch read
(`sketch`) and a decider's `no-rows` (`not-drawing`), and writes only when
the database did not change meanwhile and the new read is not poorer
(`kept`). `docs/pipelines.md`, "The PDF set as packages", has the rule.

`--pipeline=site-tags` (a Transformer) takes the same files as the
tool `pipeline_reread`: a database with an entry of it that is not current.
A file it never patched is counted (`never patched`) and left; `pipeline_run`
on its folder gives it its tabs, where Site tags is on. The task does not
read the off list.

`--pipeline=<an Agent>` (`iso-title-block`) is refused with one sentence and
exit code 2, as a router is no id here: each file of an Agent can ask a
model, so no task walks the whole box with it. `pipeline_run` on a folder
runs it. `pipeline-compare` refuses an Agent the same way.

On a box it runs like `dwg-reindex --apply`, through `scripts/box-maintain.sh
--files-writable` (below). It needs the parser service. Output is ids, counts
and fixed words.

## Compare a pipeline with the databases it wrote (`pipeline-compare`)

`pnpm maintain pipeline-compare --pipeline=<id>` runs a built-in pipeline
now, with no write, on each file that has a database of it, and compares
the result with the stored database: the tab names, the columns of each
tab, the row count of each tab, and one hash of each tab's rows
(`server/web/lib/maintenance/pipeline-compare.ts`; the proof is in
`docs/pipelines.md`, "Compare a pipeline with what it wrote"). It is the
same-result proof of a reader that moved to a package.

It is read-only on a file's database: nothing of a file, its row or its
database is written. To read both sides the same way, it writes the fresh
rows to a scratch SQLite file in the temp folder, through the writer of a
real build, and removes it at once. No model is asked: a PDF whose kind the
decider gave gets the stored answer back, and a PDF with a sketch read, or
with no stored kind (`no-stored-kind`), is not compared. A parser failure
counts against nothing. A reader's stored database leaves out the tabs a
Transformer patched in; a database of an older version or of other options
is not compared (`older`).

A run with a difference ends with one line of where it is, summed over the
files: each tab with the number of files that differ in it, by kind, and for
a `hash` by the columns whose cells differ (one hash of each column is kept
beside the hash of the rows), for example
`different by tab: Symbols 28 (hash: SVG 20, column 7 8), tab 9 430 (columns 430)`.
A tab on one side only is `only stored` or `only now`; the same tabs in
another order are `(tab order)`.

The line prints a name only when the code can prove it is Mantle's own word:
a tab or column that the built-in pipeline being compared declares in its
manifest (`produces.tabs`, and the tabs and columns of its `produces.shapes`
in `packages/files/src/pipelines/shapes.ts`; `printableNamesOf`). Every other
tab or column is printed by its place, counted from 1 (`tab 9`, `column 7`):
those of a spreadsheet, a plan, a plot set and an own pipeline, a plan's own
field, a block's attribute tag, a tab a removed Transformer wrote. To turn a
place into a name, read the file's tabs with `file_sql` on the box (or on a
file of the same type on dev): the place is the tab's order in the database,
and the column's order in its tab.

`--older` compares a reader's databases written before stamps too (a box
that came from a release before v0.604), against a run now with the box's
options. They are counted in their own words (`to compare (before stamps)`,
`equal (before stamps)`, `different (before stamps) <kind>`); a stamp of
an older version or of other options stays `older`.

It is a dry run until `--apply` (the count only), with the same scope flags,
`--limit` (100 by default, 1000 at most) and `--after=<id>` as
`pipeline-reread`. `--apply` does not run while the extract queue is busy.
On a box it runs through `scripts/box-maintain.sh` (below), with no
`--files-writable`: the files folder stays read-only, and the scratch file
goes to the container's own temp folder. It needs the parser service, and it
uses the parser slot as a read does, so run it when the box is quiet. One
maintain run at a time on a box. Output is counts and fixed words, and the
last id to go on from.

## Version marks guessed from names (`name-versions-clear`)

`pnpm maintain name-versions-clear` clears the marks the removed name-based
version pass left on files (docs/files.md, "File history"): every file node
with `superseded_reason` 'version' whose `superseded_by` is a file in the
same folder (the shape that pass wrote), or no node any more (it has no
foreign key), gets `superseded_by` and `superseded_reason` cleared and
salience 1, and keeps its `updated_at`. Any other 'version' mark (to a live
page or a live file in another folder, set by hand through
`content_supersede`) is left, and 'corrected' and 'migrated' marks are never
touched. A 'version' mark a person set by hand between two files in the same
folder looks the same as that pass's and is cleared too. A dry run (the
default) prints two counts, to clear and left; `--apply` clears them in one
UPDATE and prints how many. Free, short, manual only; on a box
`docker exec mantle_web pnpm maintain name-versions-clear [--apply]`.

## Scanned drawings read in part (`scan-pages-stamp`)

`pnpm maintain scan-pages-stamp` marks the PDF files whose sketch read left
scan pages not read (docs/file-ingestion.md, 3b). Until 2026-11-24 that read
took at most 10 pages of a file and said no cut, so such a file counts as
read in full in `files:coverage` though its database states the pages past
the cap. A dry run (the default) counts the PDF files with no `scan_pages`
cut, those whose database for their current bytes holds a sketch read, and
those of them read in part (the File tab: `Scan pages not read`, or on an
older database `Scan pages past the cap`); a File tab that cannot be read now
is counted, never stamped. `--apply` puts the read cut `scan_pages` (read of
total) on each, keeping the node's other cuts and its `updated_at`, so the
file is `partial` and nothing queues a read. A person then reads the rest
with a read again (`file_reindex`). Free (no model, no queue), manual only,
counts only; on a box `docker exec mantle_web pnpm maintain scan-pages-stamp
[--apply]`. A second run finds none.

## Old steps recorded at $0 (`spend-backfill`)

`pnpm maintain spend-backfill` prices the model-call steps stored at a cost
of 0 before the cost fix of 2026-11-26 (`docs/spend-recording.md`, "Backfill
of old $0 steps", has the rules and the table of every stored cost). Run it
after the box has the release with the fix.

```sh
pnpm maintain spend-backfill                     # DRY RUN: numbers only
pnpm maintain spend-backfill --apply             # write the list prices
pnpm maintain spend-backfill --undo              # DRY RUN of the undo
pnpm maintain spend-backfill --undo --apply      # take them out again
```

- **A dry run is the default** and changes nothing. It prints, per provider
  and model, the steps it would price, their tokens in and out and the USD
  it would add; the steps it cannot price, per reason and model; the steps
  it leaves (free route, timed out); the steps of a run that has not ended,
  on their own line with their USD (`left: run still open`); the date range
  and the total.
- **The cost is the list price** of the stored token counts by the current
  price rules, not the billed cost. The output says so, and so does the mark
  on each step (`meta.cost_backfill`, basis `list_price`). Calibration: on
  one box, measured on 2026-11-26, the list-price total of the vision model's
  stored tokens was about 8 percent above the provider's bill for the same
  calls.
- `--apply` writes each step's cost and mark, and adds the same amount to
  the step's trace total, to the run item that copied that total and to
  that run's spent amount. A cost above 0 is never touched; token counts and
  the member token budget are never changed.
- **No live run is paused.** A step of a run that has not ended (the engine
  has not stamped `runs.completed_at`; a paused run counts as not ended) is
  left, with its run item and its run. Run the task again after the run has
  ended to price it.
- `--undo` lists the marked steps; with `--apply` it puts each step back to
  0, removes the mark and takes the amount out of the same totals.
- Bounds, for every mode: `--since=<date>` and `--until=<date>` (the step's
  start, UTC, `until` not included; `2026-11-01` or a full instant) and
  `--model=<id>` (the exact id on the step). `--batch=<n>` is the steps per
  transaction (1000 by default, 5000 at most).

Free: SQL only, no model, no provider call. It walks the steps by id, one
short transaction per page, and takes only steps of a trace that closed more
than an hour ago, so it can run while the box ingests. Stop it and start it
again at any point; a second run changes nothing. Output is counts, provider
ids and model ids only. The Maintenance tab can run the dry run and the
apply over the whole box; the bounds and `--undo` are terminal flags. On a
box: `scripts/box-maintain.sh <box> spend-backfill [--apply]`.

## Long runs on a box (`scripts/box-maintain.sh`)

A task that runs for more than a few minutes on a box (`chunk-windows
--apply`, `re-embed`, `extract-backfill`, a big `entities-dedupe`) runs in
its own throwaway container, from your machine:

```sh
scripts/box-maintain.sh <box> chunk-windows                         # dry run
scripts/box-maintain.sh <box> chunk-windows --apply --yes --parallel=16
scripts/box-maintain.sh <box> --follow                              # watch it
scripts/box-maintain.sh <box> --status                              # memory, last lines
```

`<box>` is a label from `.mantle-fleet.json` (as for `scripts/roll.sh`), or
`--ssh <alias>`, or `--here` when you are on the box. Options go before the
task (`--memory=3g`, `--heap=<MB>`, `--owner=<uuid>`, `--files-writable`,
`--force`);
everything after the task goes to `pnpm maintain` unchanged, spend brake
included. `--files-writable` mounts the files folder writable and leaves every
other volume read-only: `dwg-reindex --apply`, `dwg-reindex --orphans --apply`
and `pipeline-reread --apply` need it, as a file's database sits beside its bytes. `dwg-reindex --count` reads
Table workbooks and is short, so it runs inside mantle_web instead.

What it starts: `maint-<task>`, from the image mantle_web runs, in mantle_web's
working dir and network namespace (`--network container:mantle_web`: it
reaches Postgres and the providers exactly as the web tier does). It gets
mantle_web's env through a pipe (`--env-file /dev/fd/N`: never in argv, never
on disk), `ALLOWED_USER_ID` from that env or from Postgres
(`mantle_brain_id()`), its own memory limit (default 2g, no swap) and a heap
target at 75% of it: `BUN_JSC_forceRAMSize` holds a task's heap near that size
(a target, not a wall). The container limit is the hard stop. Its output goes to `docker logs` while it runs and to
`~/maint-logs/maint-<task>-<time>.log` on the box (mode 600), and the
container removes itself when the task ends (`--rm`), so the log file is
where the final line lives. `--stop` stops it (the tasks are resumable).

**One maintenance run per box.** It refuses to start while another `maint-*`
container runs, or while a `pnpm maintain` runs inside mantle_web. Two runs
at once in mantle_web OOM-restarted a web tier on 2026-09-24.

**Not into a busy box.** A run reads through the same parser and the same
Postgres as live work. Before it starts, the script prints one line, for
example `box: load 0.44 on 2 core(s), 3 extract job(s) waiting`, and refuses
when the 1-minute load is above twice the core count, or when more than 50
extract jobs wait (`mantle.extract`, `mantle.extract.heavy` and
`mantle.extract.book`, created or in retry). A dry run is checked too. `--force`, before the task, starts it
anyway and says so. A number that cannot be read decides nothing. There is
no waiting and no retry: start it later. The container also has a low CPU
weight (`--cpu-shares 256`; the web, the api and Postgres have Docker's
1024, the parser 512): on an idle box the run is as fast as before, and on a
busy one it gives way to live work. On 2026-11-13 a `dwg-reindex` run
started two minutes after a roll, into a batch of a few hundred drawings on
a 2-core box, and helped take its page down for minutes.

The traps it replaces (a 314k-window `chunk-windows` backfill, 2026-10-04,
took four tries):

- **ssh logout kills the run.** `nohup docker exec ... > log &` over ssh died
  the moment the session closed, with no error: the docker client and its
  output pipe belonged to the session. A `docker run -d` container belongs to
  the docker daemon.
- **`docker exec` shares mantle_web's memory limit.** The task and the live
  web tier sit in one cgroup (`WEB_MEM_LIMIT`, 3g by default). The task was
  OOM-killed twice (exit 137, `oom_kill` in mantle_web's `memory.events`);
  the next one could take the web tier with it. A sibling container has its
  own limit: a runaway task dies alone and the runner's last line says why.
- **A run that just stops.** The third try (`docker exec -d`, `--parallel=4`,
  a 1200 MB heap cap) stopped after about 20k windows with no error in its
  log and no new `oom_kill`. A Node heap abort or a thrown error goes to
  stderr, and a detached exec keeps only what you redirect. The sibling
  container sends both streams to its log, and the runner's last line names
  the exit code or the signal. (Not reproduced: the old code at
  `--parallel=4` peaked at 555 MB on a workstation copy, well under that
  heap cap. If it happens again, check whether mantle_web restarted at that
  time: `docker inspect mantle_web --format '{{.State.StartedAt}}'`.)
- **The Maintenance tab is not for long runs**: it runs the task inside the
  web process tree and kills it after 30 minutes.

## Phase 2: scheduled sweeps ✅

- `server/web/workers/maintenance.ts`, the worker idiom exactly (a Bun
  entrypoint + `waitForOwner` + pg-boss): queue `mantle.maintenance.sweep`,
  `boss.schedule('30 3 * * *', …, { tz: 'UTC' })` (nightly, off-peak). Wired into
  root `pnpm dev` (`maint`) and as `worker_maintenance` in
  `docker-compose.yml` (autoheal + worker healthcheck, depends on `migrate`).
  A dedicated worker was chosen over piggybacking the events worker's tick
  (the backups pattern) for consistency with the other cron workers and
  pg-boss observability (`checkPgBoss`).
- The handler runs `runScheduledSweeps` (`lib/maintenance/sweeps.ts`):
  iterates `schedulable` registry tasks and runs them **in-process** via a
  slug→sweep map, never by spawning scripts. Each task's logic is lifted into
  a shared function used by BOTH the CLI script and the cron, so a job has one
  definition: `runEntitiesDedupe()`, `runDepsDrift()`, `runModelsDrift()`,
  `reapAbandonedTracesAllOwners()`. Belt-and-braces: the sweep re-checks the
  cost on top of the registry assertion, via the registry's own `isFreeCost`.

  **That re-check used to be its own copy of the rule, and it silently ate
  three tasks.** It hardcoded `cost === 'sql'`; when the registry widened to
  `sql | io` for read-only reports the two disagreed, and `deps-drift` was
  dropped on every run despite declaring `schedulable: true`. `traces-reap`
  passed the cost gate but had no slug→sweep entry, so it was dropped too,
  for months, while its own docstring said it ran nightly. Both failure modes
  are silent by construction: the cron logs one `console.warn` at 03:30 UTC
  and carries on. `registry.test.ts` now enforces the claim in both directions
  (every schedulable task has a sweep; every sweep belongs to a schedulable
  task the runner will reach), so `schedulable: true` cannot be decoration
  again.

- **`maintenance_runs`** (migration 0128): slug, source (`cli`/`ui`/`cron`),
  live, state, started/finished, exit code, summary. All three surfaces
  write it, the CLI best-effort (skipped without `DATABASE_URL`), the UI
  run-store on start/finish/cancel/timeout, the cron per sweep. The
  Maintenance tab renders the last 20 as a History table. Rows orphaned in
  `running` by a dead process (CLI Ctrl-C, container restart) are reaped to
  `failed` after 35 min (`reapStaleRuns`, called before history reads and at
  worker boot).
- The table doubles as the cron's **double-fire guard**: a sweep is skipped
  when a `cron`-sourced row (any state, failures arm the guard too, like the
  backups scheduler) exists within ~20h. Protects restarts/duplicate slots on
  top of pg-boss's once-per-slot semantics. Each sweep also races a 30-min
  deadline (parity with the UI timeout).
- Cross-surface overlap is excluded at the database: applying
  `runEntitiesDedupe` takes `pg_try_advisory_xact_lock` on a slug-derived
  key, so CLI, UI, and cron (three different processes) can never merge
  concurrently, a contender fails fast with a clear message. Dry-runs skip
  the lock.
- The schedule contains twelve tasks: `entities-dedupe` (auto tier),
  `traces-reap` and `turns-reap` (all owners), `device-tokens-reap` (device
  token rows 30 days after they were revoked or expired; plain SQL; by hand `pnpm -C server/web device-tokens:reap`, dry
  run unless `--apply`),
  `app-access-log-reap` (app access log rows older than 90 days; the
  contact share trail `share_access_log` it also reaped was dropped in
  migration 0378, [sharing.md](./sharing.md) section 4b; plain SQL
  in batches, see [mcp-as-a-login.md](./mcp-as-a-login.md), "App data"; by hand
  `pnpm -C server/web app-access-log:reap`, dry run unless `--apply`),
  `app-trash-purge` (deleted apps past their 30 days in Recently deleted:
  their history rows and snapshot files; by hand
  `pnpm -C server/web app-trash:purge`, dry run unless `--apply`),
  `files-staged-reap` (the staging files a crash left beside a file create:
  only a dot-prefixed `.<uuid>.staged.tmp` an hour old or more under the
  files root, never a symlink, a dot folder, or the app, table, spaces or
  sandbox stores; the worker mounts /data/files for it; by hand
  `pnpm -C server/web files-staged:reap`, dry run unless `--apply`),
  `actor-misses-reap` (actor check miss rows in `actor_check_misses` older
  than 14 days, see [actors.md](./actors.md); plain SQL in batches; by hand
  `pnpm -C server/web actor-misses:reap`, dry run unless `--apply`),
  `mcp-calls-reap` (MCP call log rows in `mcp_calls` older than 90 days,
  see [mcp-as-a-login.md](./mcp-as-a-login.md); plain SQL in batches; by
  hand `pnpm -C server/web mcp-calls:reap`,
  dry run unless `--apply`),
  `ui-calls-reap` (agent UI call rows in `ui_calls` older than 24 hours,
  see [agent-ui.md](./agent-ui.md); plain SQL in batches; by hand
  `pnpm -C server/web ui-calls:reap`, dry run unless `--apply`),
  `app-export-catch-up` (app table exports still dirty 20 minutes after a
  write, a sync a restart lost; by hand only, as a changed table is
  re-indexed: `pnpm -C server/web app-export:catch-up`, dry run unless
  `--apply`; the web process already resumes them at boot), and
  the four read-only reports `deps-drift`, `models-drift`, `pinned-model-drift`
  and `pool-fit`. Backups stay on the
  `db-dump.sh` path; they are already scheduled there.

  Not on the schedule: `workspaces-check` (`pnpm -C server/web workspaces:check`,
  or the Maintenance tab), a read-only report run by hand. Since migration
  0261 (workspaces W5b2) the workspace grants are the only truth of who reads
  an item and the tier levels are frozen, so the level bridge's drift row and
  the nightly `share-drift` repair have nothing left to keep. The check counts
  what the grants should never hold: items whose derived read, write or home
  columns differ from their grants, orphan grants, memory core items without a
  home, workspaces without a Moderator who can sign in (Admin on its own),
  assistants not in exactly one workspace, and open links with no `served`
  key. Numbers only, in one READ ONLY transaction; its first count is the
  integrity row `workspaces_grant_drift`.

  The three model reports answer different questions and none subsumes the
  others. `models-drift` is CATALOGUE-level: does our onboarding dropdown still
  offer what providers serve? It skips OpenRouter, whose list is built from the
  provider and so cannot drift. `pinned-model-drift` is BRAIN-level: do the ids
  `agents.model` / `ai_workers.model` actually send still exist, and has the
  family moved on? A pin on OpenRouter absolutely can drift, a delisted slug
  404s at turn time, so it covers precisely what the other one skips.
  `pool-fit` is the third axis: not _does the model exist_ but _does it do the
  job_. It came out of 2026-09-02, when an image GENERATOR was sitting in the
  vision ("Read images") pool on all five memory cores. Generators accept image input
  exactly like readers do, so nothing on the input side caught it, and it would
  have billed image-generation tokens and returned a picture where the vision
  worker parses text. It reuses `poolModelIssue` — the same rule the four write
  guards enforce (docs/model-pools.md), so the report and the guards can never
  disagree.

  `pinned-model-drift` and `pool-fit` report anything they cannot judge as
  **not checked, with a reason**, never as a problem. A provider with no list API, an absent key, and
  a catalogue that does not cover the pin's modality all say nothing about
  whether the pin is valid. That distinction is the whole report: the naive
  version marked a healthy five-box fleet as three models retired, because
  OpenRouter's `/models` enumerates chat only (so every TTS/STT worker read as
  dead) and its auto-alias ids carry a leading `~`. A report that cries wolf
  gets muted, and then the real delisting goes unread too.

  The reports **summarise rather than fail**. A dependency publishing a patch,
  or a provider shipping a model, is not a failed run; a sweep that goes red on
  routine news gets muted within a week and then the signal is gone. Findings
  land in the `maintenance_runs` summary (e.g. `137 packages checked, 72
behind in range, 5 major(s) outside range`) and the Maintenance tab's History
  table is where you read them.

**Audited (2026-07-20):** two adversarial review passes (correctness/data +
concurrency/lifecycle/ops) over the Phase-2 commit; no high-severity
findings. The fixes from the audit: stop-request lifecycle in the run-store
(single-flight lock held until the child actually exits, SIGKILL escalation
after 10 s), the advisory lock above, stale-`running` reaping, cron-side
sweep timeout, worker signal handlers + `unhandledRejection` backstop
(email-sync parity), `{ tz: 'UTC' }` on the schedule, and a memoized toast
context (a pre-existing app-wide fetch/toast loop on persistent 5xx).

## Phase 3: UI ✅ (shipped ahead of Phase 2)

The **Maintenance** tab on `/debug/integrity`, so admins can run tasks
without a terminal:

- `app/(app)/debug/integrity/maintenance-tab.tsx` lists registry tasks
  grouped by kind (retired backfills collapsed), each with **Preview**
  (dry-run) and **Apply/Run** actions; live runs of spend/retired/no-dry-run
  tasks confirm via `AlertDialog` first.
- Server: `lib/maintenance/run-store.ts` spawns the task's script exactly like
  the CLI (single-flight, line-buffered output capped at 2000 lines, 30-min
  kill timer, cancel via SIGTERM) and `lib/maintenance/run-args.ts`, a pure
  `planRun()` shared with the routes, enforces the SAME rails as
  `pnpm maintain` server-side, so the UI cannot bypass them (spend/retired
  confirms, env checks, positional-arg tasks like the backups stay CLI-only).
- **Agent and page tasks** (`persona-notes-to-journal`,
  `journal-rules-reconcile`) run from the tab too: their `uiArgs` make the
  tab ask for the agent before a Preview and the review page before an
  Apply; `planRun()` checks each value's shape (a slug, a uuid) before it
  becomes argv. Their dry run spends (`dryRunCost: 'llm'`), so it confirms.
- **`ALLOWED_USER_ID`** is filled from the signed-in owner when the box
  leaves it empty (`runEnv()`, `SESSION_ENV`), so tasks that scope to the
  owner no longer show "needs env" in the tab. A value set on the box wins.
- Routes: `GET /api/debug/maintenance` (registry + env status + current run),
  `POST/GET /api/debug/maintenance/run` (start / poll), `…/run/cancel`.
  Rows of the settings area like every debug route: the gate answers the owner
  caller (and the area) before the handler, which reads `ownerCaller()`.
- The console pane polls ~1.2 s while a run is in flight and shows the exit
  state, including failures (e.g. DB unreachable) verbatim.

Still open from the original Phase-3 list: `maintenance_runs` history (lands
with Phase 2's table) and a Memory-index → `dedupe-edges` deep-link.

## Audit inventory (2026-07)

Recurring: `entities-dedupe` (sql, free), `backup-app-dbs` + `backup-table-dbs`
(io, via `db-dump.sh`).
Remedy: `dedupe-edges` (sql; dashboard-monitored).
Ops: `re-embed` (embedding, whole corpus, heavy), `rotate-master-key`
(crypto), `extract-backfill` (indirect LLM), `sync-now` (imap),
`imap-folders` (read-only probe), `pgboss-init` (deploy bootstrap).
Retired backfills: `relations-backfill` (LLM, expensive), `regenerate-digests`
(LLM), `backfill-digest-embeddings` (embedding), `widen-content-hits`,
`backfill-email-salience`, `classify-backfill`, `purge-noncontact-emails`
(destructive), `backfill-block-ids`, `backfill-conversation`,
`merge-part-tables`, `retire-table-blobs`, `backfill-rfc-msg-id`.

Full per-script detail (flags, idempotency, weight) lives in the registry
itself, `pnpm maintain info <slug>`.
