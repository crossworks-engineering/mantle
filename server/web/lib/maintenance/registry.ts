/**
 * Maintenance task registry — the single source of truth for every
 * operational/maintenance script in the repo. Consumed by:
 *
 *   - `pnpm maintain` (scripts/maintain.ts): the terminal runner
 *   - workers/maintenance.ts: pg-boss cron sweeps over `schedulable` tasks
 *   - the /debug/integrity Maintenance tab
 *
 * Design + audit rationale: docs/maintenance-runner.md. This module is pure
 * data (plus invariant assertions) — it must stay importable from CLI, worker,
 * and Next.js contexts alike, so no side effects and no app imports.
 */
import type {
  MaintenanceArg,
  TaskCost,
  TaskKind,
  TaskStatus,
} from '@mantle/client-types/types/maintenance';
export type { TaskCost, TaskKind, TaskStatus };

/** What a LIVE run of the task spends. `sql` and `io` are free; `imap` costs
 * network round-trips to the mailbox; `embedding`/`llm` are real model spend. */

export interface MaintenanceTask {
  slug: string;
  title: string;
  description: string;
  kind: TaskKind;
  status: TaskStatus;
  cost: TaskCost;
  /** Eligible for the Phase-2 nightly cron worker. Guardrail below restricts
   * this to free, dry-run-by-default, recurring, live tasks. */
  schedulable: boolean;
  /** Script path relative to `cwd`. */
  script: string;
  /** Repo-relative working directory to spawn in. */
  cwd: 'server/web';
  /** The task cannot mutate or spend — it only reads and reports. Such a task
   *  has no dry-run/apply split to opt into, so it satisfies the schedulable
   *  guardrail without an `applyFlag`. Set this ONLY when the script provably
   *  writes nothing: it is the thing that lets the unattended cron run it. */
  readOnly?: boolean;
  /** What a DRY run spends, when it is not free (a preview that calls a
   *  model). The runner then asks for --yes on the dry run too. */
  dryRunCost?: TaskCost;
  /** The task needs flags only a terminal can pass (an agent slug, a page
   *  id): the UI runner refuses it with this reason instead of failing. */
  cliOnly?: string;
  /** Values the UI runner collects and passes as `--<name>=<value>` (an
   *  agent slug for the dry run, a review page id for the apply). */
  uiArgs?: MaintenanceArg[];
  /** Flag that switches the script from dry-run (its default) to live. */
  applyFlag?: string;
  /** Flag that switches the script from live (its default) to dry-run. */
  dryRunFlag?: string;
  /** Other flags the script understands, for `maintain info`. */
  extraFlags?: string[];
  /** Required positional args, e.g. a backup destination dir. */
  positionalArgs?: string[];
  /** Env vars beyond DATABASE_URL the script needs. */
  requiresEnv?: string[];
  notes?: string;
}

export const MAINTENANCE_TASKS: MaintenanceTask[] = [
  // ── Recurring hygiene ────────────────────────────────────────────────────
  {
    slug: 'entities-dedupe',
    title: 'Entity near-duplicate consolidation',
    description:
      'Detects near-duplicate entities (auto/review tiers) and merges them, re-pointing edges + facts to the canonical and folding the variant in as an alias. New ingest keeps producing candidates, so this is the one genuinely recurring hygiene job.',
    kind: 'recurring',
    status: 'live',
    cost: 'sql',
    schedulable: true,
    script: 'scripts/entities-dedupe.ts',
    cwd: 'server/web',
    applyFlag: '--go',
    extraFlags: ['--include-review', '--merge=<canonicalId>,<dupId>'],
    notes:
      'Interactive equivalent: the /settings/entities review UI. --go applies only the high-confidence auto tier.',
  },
  {
    slug: 'entities-title-cleanup',
    title: 'Remove title-like entities, merge initials',
    description:
      'For document corpora: removes project/event entities whose name is a document title (or a bare "Sermon #12" label) with their edges, merges person entities whose names agree by initials ("C.H. Smith" = "Charles Smith"), and drops person aliases that name someone else. Writes a JSON backup before applying.',
    kind: 'remedy',
    status: 'live',
    cost: 'sql',
    schedulable: false,
    script: 'scripts/entities-title-cleanup.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    extraFlags: ['--types=file,documentation,sermon', '--backup-dir=<dir>', '--owner=<uuid>'],
    notes:
      'Title matching uses only nodes of --types, so a note or page named like a real project never removes it. Review the dry-run list before --apply.',
  },
  {
    slug: 'backup-app-dbs',
    title: 'Snapshot per-app SQLite DBs',
    description:
      'VACUUM INTO snapshots every per-app SQLite database into a destination dir. Invoked by scripts/db-dump.sh on the backup cadence.',
    kind: 'recurring',
    status: 'live',
    cost: 'io',
    schedulable: false,
    script: 'scripts/backup-app-dbs.ts',
    cwd: 'server/web',
    positionalArgs: ['<destDir>'],
    notes: 'Already scheduled via the db-dump.sh backup path — not for the cron worker.',
  },
  {
    slug: 'backup-table-dbs',
    title: 'Snapshot table workbook DBs',
    description:
      'VACUUM INTO snapshots every file-backed table workbook (published + draft) into a destination dir. The Tables-v2 durability gate, invoked by scripts/db-dump.sh.',
    kind: 'recurring',
    status: 'live',
    cost: 'io',
    schedulable: false,
    script: 'scripts/backup-table-dbs.ts',
    cwd: 'server/web',
    positionalArgs: ['<destDir>'],
    notes: 'Already scheduled via the db-dump.sh backup path — not for the cron worker.',
  },

  {
    slug: 'turns-reap',
    title: 'Reap stuck assistant turns (all owners)',
    description:
      "Fails assistant turns still 'pending' past MANTLE_TURN_STALE_MIN (default 30). An outbound row is written 'pending' when a turn starts and settled only at the end; a provider call that neither returns nor throws, or a runner killed mid-turn, strands it forever. Until 2026-09-09 nothing swept this surface — the only symptom was a composer stuck on \"Thinking…\", with no error, no failed status and nothing for a failure count to see.",
    kind: 'recurring',
    status: 'live',
    cost: 'sql',
    schedulable: true,
    script: 'scripts/turns-reap.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    notes:
      "Idempotent; a no-op once clean. Threshold sits well clear of the adapters' own guards (60s connect, 120s idle, 90s SDK retry envelope) and of a long tool-loop turn.",
  },
  {
    slug: 'device-tokens-reap',
    title: 'Reap dead device tokens',
    description:
      'Deletes device token rows (the phone app and the web client) 30 days after they were revoked or expired. The row is what says a token is revoked, and a rotated row is what detects an old token presented again; neither is needed past the lifetime of the token. The push devices a deleted row enrolled go with it.',
    kind: 'recurring',
    status: 'live',
    cost: 'sql',
    schedulable: true,
    script: 'scripts/device-tokens-reap.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    notes:
      'Plain SQL, no model, idempotent; a no-op once clean. The rule lives in server/web/lib/auth/device-token-reap.ts (reapDeviceTokens), shared by the cron and the script.',
  },
  {
    slug: 'app-access-log-reap',
    title: 'Trim the app access log',
    description:
      "Deletes app access log rows older than 90 days (client tier audit I4): every app ticket, tool call and write by a member, a client or a share link, and each caller's reads at most once a minute, land a row, and nothing else removes them. The owner's access log view shows the newest 100 rows of an app. Error rows (an app's failed SQL and tool calls) go after 14 days, and past the newest 2000 per app (apps audit 2026-10-02).",
    kind: 'recurring',
    status: 'live',
    cost: 'sql',
    schedulable: true,
    script: 'scripts/app-access-log-reap.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    notes:
      'Plain SQL in batches, no model, idempotent; a no-op once clean. The rules live in @mantle/content app-access-log.ts (reapAppAccessLog), shared by the cron and the script.',
  },
  {
    slug: 'app-trash-purge',
    title: 'Purge deleted apps',
    description:
      "Removes deleted apps past their 30 days in Recently deleted: the app's history rows. Until then the app can be restored with its id, code and data. Also clears the history rows of apps deleted before the trash existed, and of deleted tables, 30 days after the newest row, and the work files a crash left in APP_DB_DIR and TABLE_DB_DIR (schema trial copies, restore and snapshot temp files) after an hour. The snapshot files of the rows it removes are not removed here: each row's removal records its file (a tombstone), and the store-sweep removes it a day later (arch A3b part 2).",
    kind: 'recurring',
    status: 'live',
    cost: 'sql',
    schedulable: true,
    script: 'scripts/app-trash-purge.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    notes:
      'Plain SQL, and removal of crash work files, no model, idempotent; a no-op once clean. The rule lives in @mantle/content/app-trash (purgeExpiredDeletedApps), shared by the cron and the script.',
  },
  {
    slug: 'store-sweep',
    title: 'Remove store files no row points at',
    description:
      "Removes the old revisions of table workbooks and app database files: the file a save, a commit or a restore replaced, and a staged revision whose write never landed (refused, or cut off by a crash), only for an item whose row names another file that is on disk. A file goes only once it has been unreferenced on two runs an hour or more apart and is an hour old or more, so a write in flight and a reader that has just opened the old revision are never cut off. Never a file a row points at, never a file whose item has no row (a deleted item's, an app's from long ago: reported), never a draft from before the change (reported), never the work files. The history (_snapshots, app and table) and the accepted table copies are swept too (arch A3b part 2): a snapshot file goes a day after its row was deleted, pruned or purged (the tombstone its row left), while no row names it; a file with neither a row nor a tombstone is only reported, and so is a folder whose rows are all gone (never a failure). Each run removes at most the larger of 500 files and half a store, the oldest first; the rest wait for the next run (deferred, not a failure). For a week after a restore (db-restore.sh or app-dbs-restore.sh write a hold) a store is HELD: nothing removed, the run done and saying so (read its dry run, the script with --allow-many and no --apply, then run it with --apply --allow-many). A store stops with nothing removed, and the run fails, when a row names a file outside its folder, when no row names any file, or when a row names an older revision than on the last run (a restore no hold announced).",
    kind: 'recurring',
    status: 'live',
    cost: 'io',
    schedulable: true,
    script: 'scripts/store-sweep.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    notes:
      'File removal and one read of the registry rows, no model, no extraction; idempotent, a no-op once clean. The rule lives in @mantle/content/store-sweep (sweepStores) over the one helper (sweepOrphans, @mantle/db store-broker.ts), shared by the cron and the script (arch A3b, docs/store-brokers.md).',
  },
  {
    slug: 'files-staged-reap',
    title: 'Remove staging files a crash left in Files',
    description:
      "Removes the staging files a crash left beside a file create: a create writes its bytes under a dot-prefixed .<uuid>.staged.tmp in the file's folder and places or drops them within the request, so one an hour old or more is residue the files watcher never sees. Only that exact name, only regular files; never follows a symlink, never enters a dot folder (the upload spool, thumbnails) or the app, table, spaces or sandbox stores, even one mounted inside the files root.",
    kind: 'recurring',
    status: 'live',
    cost: 'io',
    schedulable: true,
    script: 'scripts/files-staged-reap.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    notes:
      'File removal only, no database, no model; idempotent, a no-op once clean. The rule lives in @mantle/files (sweepStagedLeftovers), the stores it skips in lib/maintenance/files-staged-reap.ts, shared by the cron and the script.',
  },
  {
    slug: 'actor-misses-reap',
    title: 'Trim the actor check miss log',
    description:
      'Deletes actor check miss rows (actor_check_misses) older than 14 days (workspaces arch A2a). A statement that ran with no actor lands a row, at most 100 an hour per check, and nothing else removes them; the misses worth reading are the recent ones.',
    kind: 'recurring',
    status: 'live',
    cost: 'sql',
    schedulable: true,
    script: 'scripts/actor-misses-reap.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    notes:
      'Plain SQL in batches, no model, idempotent; a no-op once clean. The rule lives in lib/maintenance/actor-misses-reap.ts (reapActorMisses), shared by the cron and the script.',
  },
  {
    slug: 'mcp-calls-reap',
    title: 'Trim the MCP call log',
    description:
      'Deletes MCP call log rows (mcp_calls) older than 90 days (Journal v3 J8). Every MCP tool call, on every connection, lands a row, and nothing else removes them.',
    kind: 'recurring',
    status: 'live',
    cost: 'sql',
    schedulable: true,
    script: 'scripts/mcp-calls-reap.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    notes:
      'Plain SQL in batches, no model, idempotent; a no-op once clean. The rule lives in lib/maintenance/mcp-calls-reap.ts (reapMcpCalls), shared by the cron and the script.',
  },
  {
    slug: 'ui-calls-reap',
    title: 'Trim the agent UI calls',
    description:
      "Deletes agent UI call rows (ui_calls) older than 24 hours (docs/agent-ui.md). A turn clears its rows' results, the person's window as the agent saw it, when it ends; this takes the rows themselves, and what a turn that never ended left.",
    kind: 'recurring',
    status: 'live',
    cost: 'sql',
    schedulable: true,
    script: 'scripts/ui-calls-reap.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    notes:
      'Plain SQL in batches, no model, idempotent; a no-op once clean. The rule lives in lib/maintenance/ui-calls-reap.ts (reapUiCalls), shared by the cron and the script.',
  },
  {
    slug: 'app-export-catch-up',
    title: 'Sync app table exports a restart left behind',
    description:
      'Syncs every app table export still marked dirty 20 minutes after an app write: a sync whose timer was lost (a restart, a crash) or that failed. The web process already resumes the dirty ones at boot; this catches the rest. Hash-gated: a table whose rows did not change commits nothing.',
    kind: 'recurring',
    status: 'live',
    // A changed table is committed, and the commit re-indexes it (extractor).
    cost: 'llm',
    schedulable: false,
    script: 'scripts/app-export-catch-up.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    notes:
      'One commit per export whose rows changed, the same commit the lost timer would have made; never on the nightly cron (it spends). The rule lives in @mantle/content/app-table-exports (syncDirtyAppTableExports).',
  },
  {
    slug: 'traces-reap',
    title: 'Reap abandoned traces (all owners)',
    description:
      "Closes traces stuck 'running' past the abandon threshold (the longer of MANTLE_EXTRACT_EXPIRE_MIN and 720, the most a saved base budget may be, + 15; a book read's traces, the book lane's longest budget + 15) — the cron twin of the owner-scoped reaper the live-activity view runs on poll. On a box nobody browses, crashed runs otherwise sit as \"active\" for days and skew every running-count rollup. Marks status=error 'abandoned…' with duration_ms NULL (the true duration is unknowable).",
    kind: 'recurring',
    status: 'live',
    cost: 'sql',
    schedulable: true,
    script: 'scripts/traces-reap.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    notes:
      'Idempotent; a no-op once clean. The /debug/integrity abandoned_traces audit check surfaces the same rows read-only.',
  },
  // ── Remedies (monitored one-shots) ───────────────────────────────────────
  {
    slug: 'dedupe-edges',
    title: 'Collapse duplicate mentioned_in edges',
    description:
      'Collapses duplicate mentioned_in entity edges (pre-idempotent-extractor legacy), keeping the earliest row per logical edge. The extractor is delete-then-insert now, so new dupes cannot accrue — the dashboard Memory-index card monitors the live duplicate count; run this only if it flags a regression.',
    kind: 'remedy',
    status: 'live',
    cost: 'sql',
    schedulable: false,
    script: 'scripts/dedupe-edges.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    extraFlags: ['--relation=<name>'],
    notes:
      'Deliberately NOT recurring (docs/architecture.md §9k). Non-default --relation can destroy meaningful temporal history — read the script header first.',
  },

  // ── Ops (deliberate events) ──────────────────────────────────────────────
  {
    slug: 're-embed',
    title: 'Re-embed the corpus',
    description:
      'Re-runs embed() over stored vectors in nodes/facts/entities/content_chunks — for switching embedding model or repopulating after a dimension migration. Same-model re-runs hit the embedding cache (free); a different model embeds the whole corpus.',
    kind: 'ops',
    status: 'live',
    cost: 'embedding',
    schedulable: false,
    script: 'scripts/re-embed.ts',
    cwd: 'server/web',
    dryRunFlag: '--dry-run',
    extraFlags: [
      '--model=<id>',
      '--tables=<list>',
      '--types=<list>',
      '--limit=<n>',
      '--batch-size=<n>',
      '--repopulate',
    ],
    requiresEnv: ['ALLOWED_USER_ID'],
    notes:
      'Heavy: full walk of up to four tables. Prints an estimated USD cost. Run off-hours. On a box, run it in its own container: scripts/box-maintain.sh <box> re-embed ... (docs/maintenance-runner.md).',
  },
  {
    slug: 'chunk-windows',
    title: 'Passage windows (build, switch off, clear)',
    description:
      'Builds the vectors INSIDE each passage (~800-char sentence windows) so a question about one sentence of a long passage can find it; switches embedding_config.chunk_windows on first, so the extractor keeps new passages covered. Dry run prints the chunks without windows, the windows to embed and the estimated cost. Measured on a 122k-chunk library memory core: paraphrased questions found their passage far more often (docs/recall-eval.md, "Passage windows"); about USD 6 and 314k windows there.',
    kind: 'ops',
    status: 'live',
    cost: 'embedding',
    schedulable: false,
    script: 'scripts/chunk-windows.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    extraFlags: ['--off', '--clear', '--parallel=N'],
    requiresEnv: ['ALLOWED_USER_ID'],
    notes:
      'Optional per memory core, default off. Resumable. --off switches the window arm off (rows kept); --clear also deletes the rows. A re-embed of content_chunks drops the windows (old space): run this again after one. --parallel=N (1 to 32, default 4) sets the embed calls in flight (about 100 windows each; memory stays under 2 x parallel x 100 vectors); a 429 backs off and retries. On a box, run it in its own container: scripts/box-maintain.sh <box> chunk-windows --apply --yes (docs/maintenance-runner.md).',
  },
  {
    slug: 'snapshot-copies',
    title: "Make the authors' copies of their accepted items",
    description:
      "Workspaces W6b (plan S3): for each accepted item the spaces fold recorded with a snapshot flag (homed in a private or Former user workspace), makes its author's read-only copy in that workspace from the accepted version, redacted at the author's level, then archives the accepted space_items rows away. Dry run prints the counts.",
    kind: 'ops',
    status: 'live',
    cost: 'sql',
    schedulable: false,
    script: 'scripts/snapshot-copies.ts',
    cwd: 'server/web',
    applyFlag: '--go',
    notes:
      'Also runs at every boot after the workspaces migration; idempotent (a copy that exists is skipped). No summary, no facts, no extractor notify, no queue job: each copy is stamped data.extract_skipped (snapshot_copy). A file the memory core changed since its accept gets no copy (counted).',
  },
  {
    slug: 'refold-embeds',
    title: 'Re-fold and re-chunk items that embed other items',
    description:
      "Workspaces W2 (always fold): rewrites the stored text (pages.doc_text, draws.scene_text), the chunks and passage windows of every page, note and drawing that embeds another item, so they hold the item's own words and a plain marker per embed, never the embed's words. Rows the 0247 mark flagged also get their node vector from the title and their own text. Dry run prints the counts (candidates and marked rows per type, rows to rewrite, chunks and texts to embed).",
    kind: 'ops',
    status: 'live',
    cost: 'embedding',
    schedulable: false,
    script: 'scripts/refold-embeds.ts',
    cwd: 'server/web',
    applyFlag: '--go',
    extraFlags: ['--limit=N', '--allow-remote-embedder'],
    requiresEnv: ['ALLOWED_USER_ID'],
    notes:
      'Hand-run once per box after the W2 migration; never on the cron. The embedder only (local; a remote route needs --allow-remote-embedder): no summary, no facts, no extractor notify, no queue job, updated_at kept. Resumable: rows already folded are skipped. Old summaries stay set aside until the extractor next summarises the item.',
  },
  {
    slug: 'extract-skip-stamp',
    title: 'Stop extractor loops on nodes with nothing to read',
    description:
      'Stamps data.extract_skipped on memory core nodes with no embedding whose last extractor run was a content verdict (no parser, body too short, unsupported media, needs export, encrypted PDF, bytes missing, type not extracted, conversation digest; a telegram turn under 2 chars). Without the stamp the boot drain and every provider recovery re-queued them. Prints counts by type and reason, and up to 10 ids.',
    kind: 'remedy',
    status: 'live',
    cost: 'sql',
    schedulable: false,
    script: 'scripts/extract-skip-stamp.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    notes:
      'Plain SQL, no model, idempotent. Run once per box after the release that added the stamp; the extractor stamps new cases itself. A stamp holds only until the node next changes, and an explicit re-extract always runs.',
  },
  {
    slug: 'ocr-rescan',
    title: 'Re-OCR scans indexed as page markers',
    description:
      'Scanned PDFs the page-marker bug indexed wrong before v0.238.2: a scan of 2+ pages indexed as its own "-- N of M --" markers, a 1-page scan stuck at body_too_short. Dry run (default) prints counts, total pages, the document and vision models that will run, their price (live provider catalog, else the fallback table) and an estimated USD. --apply clears the bad text, summary, embedding and chunks and re-queues each file through the normal extract queue, a batch at a time, waiting for each batch to finish. Prints ids and counts only.',
    kind: 'remedy',
    status: 'live',
    cost: 'llm',
    schedulable: false,
    script: 'scripts/ocr-rescan.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    extraFlags: ['--limit=<n>', '--batch=<n>', '--batch-timeout=<minutes>'],
    notes:
      'Spends on --apply: the OCR pass (native PDF on the document worker, page OCR on the vision worker if that reads nothing) plus summary and embedding per file. Needs the agent (server/api) running. Start with --apply --limit=3. A batch that does not finish in time stops the run; nothing is sent twice.',
  },
  {
    slug: 'blank-scans',
    title: 'Read again PDF scans that drew blank (JPX, CCITT, JBIG2)',
    description:
      'PDF scans whose images used JPX, CCITT or JBIG2 drew as white pages before v0.400.56 (pdfjs had no decoder): page OCR read nothing (no_text_layer) or a sentence that the page is blank, indexed as the document. Dry run (default) finds the PDFs page OCR read, searches their bytes for the three filter names (no model), and prints counts per codec, pages, the workers and an estimated USD. --apply --before=<the day this box got v0.400.56> clears and re-queues the hits read before that day, a batch at a time, and stamps each one so it is never sent twice. Prints ids and counts only.',
    kind: 'remedy',
    status: 'live',
    cost: 'llm',
    schedulable: false,
    cliOnly:
      '--apply needs --before=<YYYY-MM-DD>, the day this box got v0.400.56, which only a terminal can pass',
    script: 'scripts/blank-scans.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    extraFlags: [
      '--before=<YYYY-MM-DD>',
      '--ocr-max-chars=<n>',
      '--limit=<n>',
      '--batch=<n>',
      '--batch-timeout=<minutes>',
    ],
    notes:
      'Spends on --apply: the OCR pass (native PDF on the document worker, page OCR on the vision worker if that reads nothing) plus summary and embedding per file. Needs the parser service and the agent (server/api) running. Run the dry run first and read the counts; then --apply --before=<date> --limit=3. A file read after --before was read with the decoders and is left alone, and so is a file page OCR read with more than --ocr-max-chars (200) characters a page. A batch that does not finish in time stops the run; nothing is sent twice.',
  },
  {
    slug: 'name-versions-clear',
    title: 'Clear the version marks guessed from file names',
    description:
      "Until v0.709 the extractor marked a folder's files whose names differed only in runs of digits as older versions of the newest one (superseded_reason 'version', salience 0.5). Versions are never guessed from file names, so those marks are wrong. Dry run (default) counts the file nodes with reason 'version' whose superseded_by is a file in the same folder (the shape that pass wrote) or no node any more (no foreign key): to clear; and the other 'version' marks (to a live page or a live file in another folder, set by hand through content_supersede): left. --apply clears superseded_by and superseded_reason and puts salience back to 1 on the first kind, in one UPDATE that keeps updated_at. A 'version' mark a person set by hand between two files in the same folder looks the same as that pass's and is cleared too. Other 'version' marks, 'corrected' and 'migrated' marks and nodes that are not files are never touched. Prints counts only.",
    kind: 'remedy',
    status: 'live',
    cost: 'sql',
    schedulable: false,
    script: 'scripts/name-versions-clear.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    notes:
      'Manual only. Free and short: run the dry run first, read the count, then --apply. A second run finds none.',
  },
  {
    slug: 'scan-pages-stamp',
    title: 'Mark scanned drawings read in part by their sketch read',
    description:
      'Until 2026-11-24 the sketch read of a scanned drawing PDF read at most 10 pages of a file and said no cut, so the file counts as read in full though its database states the pages past the cap. Dry run (default) counts the PDF files with no scan_pages cut whose database for their current bytes holds a sketch read that left scan pages not read (the File tab: Scan pages not read, or on an older database Scan pages past the cap). --apply puts the read cut scan_pages (read of total) on each, so the file is partial and files:coverage counts it as not read in full; the write keeps updated_at, so nothing queues a read. A person then reads the rest with a read again (file_reindex). A file whose File tab cannot be read now is counted, never stamped. Prints counts only.',
    kind: 'remedy',
    status: 'live',
    cost: 'io',
    schedulable: false,
    script: 'scripts/scan-pages-stamp.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    notes:
      'Manual only. Free: no model, no queue; it reads the File tab of each PDF database. Run the dry run first, read the count, then --apply. A second run finds none.',
  },
  {
    slug: 'spend-backfill',
    title: 'Price the stored model-call steps recorded at $0',
    description:
      "Until 2026-11-26 a paid model call could be recorded with its tokens and a cost of 0 (an adapter left the provider's billed cost behind, or the price table had no row for the id the route recorded). Dry run (default) walks the stored steps with usage and a recorded cost of exactly 0 and prints, per provider and model, the steps it would price, their tokens and the USD it would add; the steps it cannot price, per reason and model; the date range and the total. --apply writes the cost on each step, marks the step (meta.cost_backfill: the amount, the basis list_price, the time), and adds the same amount to the step's trace total, to the run item that copied that total and to that run's spent amount. The cost is the LIST PRICE of the stored token counts by the current price rules, never the billed cost. A cost above 0, a free route, a timed-out step and a model with no price row are left as they are; token counts and the member token budget are never changed. A step of a run that has not ended is left too, with its run item and its run, and counted on its own line with its USD, so no live run is paused; a later run prices it after the run has ended. --undo lists the marked steps, and with --apply takes each mark and its amount out again. A second run changes nothing. Prints counts, provider ids and model ids only.",
    kind: 'remedy',
    status: 'live',
    cost: 'sql',
    schedulable: false,
    script: 'scripts/spend-backfill.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    extraFlags: ['--undo', '--since=<date>', '--until=<date>', '--model=<id>', '--batch=<n>'],
    notes:
      'Manual only, after the box runs the release with the cost fix. Free: SQL only, no model. It works in batches by step id, one short transaction each, and takes only steps of a trace that closed more than an hour ago, so it can run while the box works; stop it and run it again at any point. Run the dry run first and read the numbers, then --apply. The Maintenance tab can run the dry run and the apply over the whole box; the bounds and --undo are terminal flags.',
  },
  {
    slug: 'dwg-reindex',
    title: "Build table-type files' read-only databases",
    description:
      "Builds the read-only database of a table-type file (xlsx, xls, csv, plan xml, dwf, dwg, dxf, dgn) from its bytes: the whole box, or --file=<id>[,<id>] or --folder=<id>. No model and no Table. It takes files with no name; --again also replaces a file's word; --dgn-data builds every DGN file's database again (one that has its name too), so a DGN read before the DGN data reader gets its item data, tags and shared cells, it skips V7 files, bytes that are not a DGN and a file whose data read failed (data-error), and stops at the first V8 DGN the parser still reads with the old reader (--after=<id> goes past it); it needs the parser image with the DGN data reader. --dwg-reader is the same rebuild for DWG files, so a DWG read before the ezdwg reader gets its result (MULTILEADER label texts); it skips bytes that are not a DWG and stops at the first DWG the parser still reads with the old converter (--after=<id> goes past it); it does not go with --dgn-data or --pdf. --symbols is the same rebuild for every DWG, DXF and DGN file, so a drawing read before the symbols pass gets its Symbols and Placements tabs; it skips bytes that are not the extension's format and stops at the first file the parser reads with no symbols pass; it goes with no other rebuild. --pdf takes PDF files only (the plain run leaves them out): a PDF that reads as a drawing, a form or a table of rows gets its database, a document gets no name and is counted (skipped not-drawing), and no model is asked, so a file the rules leave unsure gets a database that says unsure; with --again it also reads a PDF with the word unreadable or too-large, and leaves no-rows (the decider's answer) alone. Dry run (default) lists each file. --apply reads at most --limit files (default 100, at most 1000), one at a time, in id order, and --after=<id> goes on from the last run. --orphans lists names nothing reads, and removes them only with --apply. --count compares rows per tab, old Table against database, and exits 1 on a difference. Prints ids and counts only. --table is the older mode, by name only: it rebuilds a drawing's auto-import Table in place, and it can pay.",
    kind: 'remedy',
    status: 'live',
    cost: 'io',
    schedulable: false,
    cliOnly:
      "a rebuild is an owner's word at a terminal: its --after and --limit follow the last run",
    script: 'scripts/dwg-reindex.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    extraFlags: [
      '--file=<id>[,<id>]',
      '--folder=<id>',
      '--limit=<n>',
      '--after=<id>',
      '--again',
      '--dgn-data',
      '--dwg-reader',
      '--symbols',
      '--pdf',
      '--orphans',
      '--count',
      '--table',
      '--may-spend',
      '--keep-edits',
      '--resummarize',
    ],
    notes:
      "Needs the parser service. On a box run it through scripts/box-maintain.sh --files-writable, which mounts only the files folder writable; --count reads Table workbooks and is short, so it runs in the web container. A parser code that counts against the bytes is retried once in the run, so a second failure earns its word; busy or unavailable writes nothing and counts. Bytes gone, or bytes that are not the row's, write nothing and count. Start with one --file. Table mode keeps each table summary by default, except a table whose old description said it has no vector geometry: its summary is rewritten, one model call each, at most --limit. So a live --table run needs --may-spend and the agent (server/api).",
  },
  {
    slug: 'pipeline-reread',
    title: 'Read files again with a newer built-in pipeline',
    description:
      "Reads again the files a built-in pipeline (--pipeline=<id>: sheet, plan-mspdi, drawing-pdf, plot-dwf, drawing-cad) read at an older version, or before stamps, and builds their read-only databases. It takes a file of that pipeline's extensions that has a database for its bytes, when the database's stamp is missing or of a lower version; a file with no database is counted and left to dwg-reindex. The whole box, or --file=<id>[,<id>] or --folder=<id>. No model, no extract job, no Table: the file's summary, passages and embedding stay as they are. Dry run (default) lists each file. --apply reads at most --limit files (default 100, at most 1000), one at a time, in id order, and --after=<id> goes on from the last run. A PDF drawing keeps its stored kind and the decider's answer, and a PDF whose database holds a sketch read is skipped (sketch), though the dry run counted it. Prints ids and counts only.",
    kind: 'remedy',
    status: 'live',
    cost: 'io',
    schedulable: false,
    cliOnly:
      'needs --pipeline=<id>, and an owner at a terminal: its --after and --limit follow the last run',
    script: 'scripts/pipeline-reread.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    extraFlags: [
      '--pipeline=<id>',
      '--file=<id>[,<id>]',
      '--folder=<id>',
      '--limit=<n>',
      '--after=<id>',
    ],
    notes:
      'Needs the parser service. On a box run it through scripts/box-maintain.sh --files-writable, which mounts only the files folder writable. A parser code that counts against the bytes is tried once more in the run, so a second failure earns its word; busy or unavailable writes nothing and counts. Start with one --file.',
  },
  {
    slug: 'pipeline-compare',
    title: 'Compare a pipeline with the databases it wrote',
    description:
      "Runs a built-in pipeline (--pipeline=<id>) now, with no write, on each file that has a database of it, and compares the result with the stored database: the tab names, the columns of each tab, the row count of each tab, and one hash of each tab's rows. The proof that a reader moved to a package gives the same rows. Read-only and model-free: a PDF whose kind the decider gave gets the stored answer back, and a PDF with a sketch read is not compared. The whole box, or --file=<id>[,<id>] or --folder=<id>. Dry run (default) counts the files. --apply compares at most --limit files (default 100, at most 1000), in id order, and --after=<id> goes on from the last run; it does not run while the extract queue is busy. Prints counts only: equal, different by kind, not compared by reason.",
    kind: 'ops',
    status: 'live',
    cost: 'io',
    schedulable: false,
    cliOnly:
      'needs --pipeline=<id>, and an owner at a terminal: its --after and --limit follow the last run',
    script: 'scripts/pipeline-compare.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    extraFlags: [
      '--pipeline=<id>',
      '--file=<id>[,<id>]',
      '--folder=<id>',
      '--limit=<n>',
      '--after=<id>',
    ],
    notes:
      'Needs the parser service. It uses the parser slot as a read does, so run it when the box is quiet; one maintain run at a time on a box. A parser failure counts against nothing. Start with one --file.',
  },
  {
    slug: 'part-repair',
    title: 'Give old import tables and images their file home and grants',
    description:
      'Import tables and extracted images made before the fix sit in Admin. This gives each the home and grants of its file, once. It changes only an item with the untouched Admin default, and leaves and counts anything changed by hand, with a deleted file, or whose file gives it nothing more than that default (a file private to one login does give more). Dry run (default) prints ids and counts. --apply changes at most --limit items (default 100, at most 1000). Never deletes anything. No model call.',
    kind: 'remedy',
    status: 'live',
    cost: 'io',
    schedulable: false,
    script: 'scripts/part-repair.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    extraFlags: ['--limit=<n>'],
    notes:
      'An item in Admin loses its Admin read unless the file holds Admin: that is the point, so read the counts first. An apply from the UI passes no --limit, so it changes at most 100 items a run. To try one item first, use a terminal: pnpm -C server/web part:repair --apply --limit=1. Run it again until no item is ready. A grant someone removes by hand from a repaired item that is still homed in Admin comes back if the task runs again.',
  },
  {
    slug: 'doc-reindex',
    title: 'Re-index documentation nodes with no summary or embedding',
    description:
      "Documentation nodes a docs sync changed while the agent was not listening (a roll), from before the safety nets windowed on updated_at: chunks present, but no summary and no node embedding, so search and the corpus map miss them. Dry run (default) prints the count, the extractor model, its price and an estimated USD (from this box's own extractor run costs, else the model price). --apply re-queues each node through the normal extract queue, a batch at a time, waiting for each batch to finish. Prints ids and counts only.",
    kind: 'remedy',
    status: 'live',
    cost: 'llm',
    schedulable: false,
    script: 'scripts/doc-reindex.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    extraFlags: ['--limit=<n>', '--batch=<n>', '--batch-timeout=<minutes>'],
    notes:
      'Spends on --apply: one extractor call per doc (retrieval depth: summary only, no facts) plus the node and chunk embeddings. Dev, 2026-10-05: 365 docs at about $0.0016 each, about $0.60. Needs the agent (server/api) running. Start with --apply --limit=5. A batch that does not finish in time stops the run; nothing is sent twice.',
  },
  {
    slug: 'extract-backfill',
    title: 'Re-fire extraction for unindexed nodes',
    description:
      'Re-fires node_ingested NOTIFY for nodes missing a summary/embedding so the running agent re-extracts them. Used to sweep old content after extractor changes.',
    kind: 'ops',
    status: 'live',
    cost: 'llm',
    schedulable: false,
    script: 'scripts/extract-backfill.ts',
    cwd: 'server/web',
    extraFlags: ['--types=<list>', '--since=<date>', '--limit=<n>', '--rate=<seconds>'],
    notes:
      'Indirect chat + embedding spend via the extractor; requires the agent (server/api) to be running. No dry-run flag — it prints the candidate count before firing.',
  },
  {
    slug: 'persona-notes-to-journal',
    title: "Move an agent's persona notes into the Journal",
    description:
      "Dry run (default): the agent's own chat model sorts every live persona note into a Journal kind (general = always on, topic = picked per turn by journal_recall), near-copies are merged, and the plan is written to a review page. --apply --page=<id> turns that reviewed plan into Journal entries (no sorting call; each entry is indexed, which runs the extractor; idempotent; notes retired since the dry run are skipped). Persona notes are never touched.",
    kind: 'ops',
    status: 'live',
    // Both runs spend: the dry run sorts with the agent's model; the apply
    // indexes each new entry, which runs the extractor.
    cost: 'llm',
    dryRunCost: 'llm',
    uiArgs: [
      { name: 'agent', kind: 'agent', label: 'Agent', for: 'dry' },
      { name: 'page', kind: 'page', label: 'Review page', for: 'apply' },
    ],
    schedulable: false,
    script: 'scripts/persona-notes-to-journal.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    extraFlags: ['--agent=<slug>', '--page=<review page id>'],
    requiresEnv: ['ALLOWED_USER_ID'],
    notes:
      "Spike 13 (dev-memory-core page 9f57fa46). The dry run spends the agent's model (measured 2026-09-23: $0.79 for 503 notes on Sonnet 5, $0.12 for 119 on grok) plus embeddings; applying creates one Journal entry per kept note, each indexed like any Journal write. Inside a box's container pass the owner: docker exec -e ALLOWED_USER_ID=<owner id>. The agent keeps reading its persona notes until memory_config.notes_target = journal, which also switches its Journal tiers live.",
  },
  {
    slug: 'journal-rules-reconcile',
    title: "Clean up an agent's learned Journal rules",
    description:
      "Dry run (default): every close pair of the agent's live learned rules goes to the decider's rule_reconcile use (same rule? does the newer one change the older?), and the older rules it would retire, each into its newer rule, are written to a review page. --apply --page=<id> applies that reviewed plan as supersede marks (reversible; a retire whose rules changed since the dry run is skipped). Only rules the agent learned; what it recorded for the user is never touched.",
    kind: 'ops',
    status: 'live',
    // Apply only writes supersede marks; the dry run calls the decider (Jev)
    // and the embedder.
    cost: 'sql',
    dryRunCost: 'llm',
    uiArgs: [
      { name: 'agent', kind: 'agent', label: 'Agent', for: 'dry' },
      { name: 'page', kind: 'page', label: 'Review page', for: 'apply' },
    ],
    schedulable: false,
    script: 'scripts/journal-rules-reconcile.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    extraFlags: ['--agent=<slug>', '--page=<review page id>'],
    requiresEnv: ['ALLOWED_USER_ID'],
    notes:
      "Spike 14 (dev-memory-core page d58e4ed3). Needs the decider's rule_reconcile use enabled (shadow or live). Jev cost is tiny (spike: $0.01 for 387 pairs); embeddings are cached by content. Inside a box's container pass the owner: docker exec -e ALLOWED_USER_ID=<owner id>.",
  },
  {
    slug: 'draws-re-render',
    title: 'Re-render drawing snapshots',
    description:
      'Regenerates draws.scene_svg for drawings whose snapshot is missing or was drawn by a different Excalidraw version, using the browser sidecar. The snapshot is a cache of a render, so this is how an upstream bump heals the corpus and how agent-authored drawings get a preview at all.',
    kind: 'ops',
    status: 'live',
    // Browser time, not tokens: the write path never notifies the extractor.
    cost: 'io',
    schedulable: false,
    script: 'scripts/draws-re-render.ts',
    cwd: 'server/web',
    dryRunFlag: '--dry-run',
    extraFlags: ['--all', '--limit=<n>'],
    notes:
      'Costs browser time, not tokens — it never re-runs the extractor. Requires the browser sidecar (BROWSER_WS_ENDPOINT). --all re-renders every drawing, not just stale ones.',
  },
  {
    slug: 'rotate-master-key',
    title: 'Rotate MANTLE_MASTER_KEY',
    description:
      'Re-seals every encrypted-at-rest column (api_keys, IMAP creds, channel tokens, secrets, the setup client secret) under MANTLE_MASTER_KEY_NEXT. Resumable; skips rows already re-sealed.',
    kind: 'ops',
    status: 'live',
    cost: 'crypto',
    schedulable: false,
    script: 'scripts/rotate-master-key.ts',
    cwd: 'server/web',
    requiresEnv: ['MANTLE_MASTER_KEY', 'MANTLE_MASTER_KEY_NEXT'],
    notes: 'Follow the documented env-swap procedure. No dry-run.',
  },
  {
    slug: 'pgboss-init',
    title: 'Materialise the pg-boss schema',
    description:
      'One boss.start() to deterministically create the pgboss schema before workers start. Wired into scripts/up.sh (dev) and the prod migrate gate; no-op once the schema exists.',
    kind: 'ops',
    status: 'live',
    cost: 'sql',
    schedulable: false,
    script: 'scripts/pgboss-init.ts',
    cwd: 'server/web',
  },

  {
    slug: 'extract-images-backfill',
    title: 'Extract embedded images from existing documents',
    description:
      'Re-fires node_ingested for documents ingested before embedded-image extraction existed, so their diagrams and screenshots become real image files under files/auto-filed/extracted-images/. Skips documents that already produced images.',
    kind: 'backfill',
    status: 'live',
    cost: 'llm',
    schedulable: false,
    script: 'scripts/extract-images-backfill.ts',
    cwd: 'server/web',
    applyFlag: '--go',
    extraFlags: ['--types=<list>', '--limit=<n>', '--rate=<seconds>'],
    notes:
      'The parent documents are FREE — the image pass sits ahead of the extractor’s already_extracted guard, so no text/summary/embedding work re-runs. Spend is one vision call per image KEPT (gated on dimensions, byte floor and duplicate collapse; capped at 30/doc). Dry-run by default: it prints the candidate count and an upper bound first. Start with --limit=20 --go and read the real yield off the extract_images trace steps.',
  },

  // ── Retired backfills (historical migrations — kept for reference) ───────
  {
    slug: 'relations-backfill',
    title: 'Backfill entity↔entity relations',
    description:
      'Re-fires node_ingested for nodes with mentions but zero relation edges, clearing data.summary to force a FULL re-extract through the relations-aware extractor.',
    kind: 'backfill',
    status: 'retired',
    cost: 'llm',
    schedulable: false,
    script: 'scripts/relations-backfill.ts',
    cwd: 'server/web',
    applyFlag: '--go',
    extraFlags: ['--types=<list>', '--since=<date>', '--limit=<n>', '--rate=<seconds>'],
    notes: 'EXPENSIVE — full re-extract (summary + embedding + facts + relations) per node.',
  },
  {
    slug: 'regenerate-digests',
    title: 'Repair clobbered conversation digests',
    description:
      'Re-summarises conversation-digest notes whose content was clobbered by an old extractor bug (detects via data.content IS NULL).',
    kind: 'backfill',
    status: 'retired',
    cost: 'llm',
    schedulable: false,
    script: 'scripts/regenerate-digests.ts',
    cwd: 'server/web',
    dryRunFlag: '--dry-run',
  },
  {
    slug: 'backfill-digest-embeddings',
    title: 'Embed conversation digests',
    description:
      'Embeds/re-embeds every conversation-digest note so digests are visible to find_window recall. Superseded: the summarizer embeds at insert time now.',
    kind: 'backfill',
    status: 'retired',
    cost: 'embedding',
    schedulable: false,
    script: 'scripts/backfill-digest-embeddings.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    requiresEnv: ['ALLOWED_USER_ID'],
    notes: 'Same-model re-runs hit the embedding cache — effectively free.',
  },
  {
    slug: 'widen-content-hits',
    title: 'Bump agents’ content_hit_limit',
    description:
      'Raises existing agents’ content_hit_limit from the old default (3) to 5. Run once per env; only touches rows below the target.',
    kind: 'backfill',
    status: 'retired',
    cost: 'sql',
    schedulable: false,
    script: 'scripts/widen-content-hits.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    extraFlags: ['--to=<n>'],
    requiresEnv: ['ALLOWED_USER_ID'],
  },
  {
    slug: 'sync-copy-accounts',
    title: 'Copy old accounts into Sync',
    description:
      'Copies each IMAP mailbox (its settings and sealed app password), each ICS calendar feed, the Microsoft app, each Microsoft account (its tokens and Outlook mail switch), each drive (its switch and chosen folders) and each drive file map the old sync left behind into the Sync service (service_state, sync_items), under the same ids, so stored mail, events and synced files stay linked and no file is downloaded again. No new password or consent. Run once on a box that had accounts before Sync, with Sync on. One already in Sync is skipped. Output is numbers only.',
    kind: 'backfill',
    status: 'live',
    cost: 'sql',
    schedulable: false,
    script: 'scripts/sync-copy-accounts.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    requiresEnv: ['MANTLE_MASTER_KEY'],
    notes: 'The old rows stay as they are (a later release drops their credential columns).',
  },
  {
    slug: 'purge-noncontact-emails',
    title: 'Purge emails from non-contacts',
    description:
      'DELETES already-ingested email nodes whose sender is not in the contacts allowlist (ContactGate cutover). Deletes are irreversible (FK cascade). Refuses to run if the contacts list is empty.',
    kind: 'backfill',
    status: 'retired',
    cost: 'sql',
    schedulable: false,
    script: 'scripts/purge-noncontact-emails.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    extraFlags: ['--account=<uuid>', '--limit=<n>', '--purge-orphan-files'],
    requiresEnv: ['ALLOWED_USER_ID'],
    notes: 'DESTRUCTIVE.',
  },
  {
    slug: 'backfill-block-ids',
    title: 'Persist stable page block ids',
    description:
      'Walks every page and persists per-block ids (forcing what getPage otherwise does lazily on read). Phase-2b pages rollout backfill.',
    kind: 'backfill',
    status: 'retired',
    cost: 'sql',
    schedulable: false,
    script: 'scripts/backfill-block-ids.ts',
    cwd: 'server/web',
    dryRunFlag: '--dry',
  },
  {
    slug: 'backfill-conversation',
    title: 'Migrate Telegram history to unified stream',
    description:
      'One-time Phase-6 migration copying Telegram history into assistant_messages and re-keying old conversation-digest notes with data.agent_id.',
    kind: 'backfill',
    status: 'retired',
    cost: 'sql',
    schedulable: false,
    script: 'scripts/backfill-conversation.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    requiresEnv: ['ALLOWED_USER_ID'],
  },
  {
    slug: 'merge-part-tables',
    title: 'Merge legacy "(part N/M)" tables',
    description:
      'Merges legacy part-split sibling tables back into one table (appends parts 2..M into part 1, renames, deletes the extras). Part-splitting is dead.',
    kind: 'backfill',
    status: 'retired',
    cost: 'sql',
    schedulable: false,
    script: 'scripts/merge-part-tables.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    notes: 'Deletes the merged part tables — families with mismatched columns are skipped.',
  },
  {
    slug: 'retire-table-blobs',
    title: 'Null legacy table JSONB blobs',
    description:
      'For each file-backed table, verifies the workbook file against the registry, then nulls the legacy JSONB data/draft_data blobs (Tables-v2 release N+1).',
    kind: 'backfill',
    status: 'retired',
    cost: 'sql',
    schedulable: false,
    script: 'scripts/retire-table-blobs.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
  },

  // ── Workspaces ───────────────────────────────────────────────────────────
  {
    slug: 'workspaces-check',
    title: 'Workspaces check',
    description:
      "Counts what the workspace grants should never hold now that they are the only truth (migration 0261, plan 7.8): items whose derived read, write or home columns differ from their grants, orphan grants (a missing item or workspace, or a folder row whose folder is not the item's folder or no longer grants that workspace), memory core items without a home, workspaces without a Moderator who can sign in (Admin counted on its own), assistants not in exactly one workspace, and open links whose settings carry no served key. Numbers only, never titles. Replaced the level bridge drift row.",
    kind: 'recurring',
    status: 'live',
    cost: 'sql',
    schedulable: false,
    script: 'scripts/workspaces-check.ts',
    cwd: 'server/web',
    readOnly: true,
    extraFlags: ['--json'],
    notes:
      'Hand-run only, no cron: one READ ONLY transaction, so it cannot write. Exits 0 even when it finds something. A link with no served key counts only once some open link carries the key (a box whose links predate it is not flagged). The grant drift count is also the integrity row workspaces_grant_drift.',
  },

  // ── Supply chain ─────────────────────────────────────────────────────────
  {
    slug: 'deps-drift',
    title: 'Dependency drift report',
    description:
      'Compares every declared dependency range against the npm registry and reports what a plain `pnpm update` would take. A caret range is permission, not a mechanism: @openrouter/sdk sat at 1.0.0 for 46 releases while its manifest said ^1.0.0, because nothing resolved it and nothing said so. Report-only — never installs, never writes, never touches the DB.',
    kind: 'recurring',
    status: 'live',
    cost: 'io',
    schedulable: true,
    script: 'scripts/deps-drift.ts',
    cwd: 'server/web',
    readOnly: true,
    extraFlags: ['--majors', '--json'],
    notes:
      "Read-only, so there is no dry-run/apply split — running it IS the report, and it exits 0 even when drift is found (a non-zero exit would make the nightly sweep read as failing every time a dependency shipped a patch). --majors also lists versions outside the declared range, which are deliberate migrations rather than update fodder. Ran nightly for real as of the SWEEPS entry — before that this said schedulable:true while the sweep runner's own cost==='sql' check dropped it every time.",
  },
  {
    slug: 'pinned-model-drift',
    title: 'Pinned-model drift report',
    description:
      "Checks the models this memory core's enabled agents and workers actually point at against each provider's live list, and reports pins that no longer exist plus newer versions of the same family. A pinned model is a decision, not a subscription — it was right the day it was chosen and nothing ages it. Complements models-drift, which asks whether our onboarding CATALOGUE is current and skips OpenRouter as un-driftable: true of a catalogue, false of a pin, since a delisted slug 404s at turn time. Report-only — never rewrites a model, which stays a cost decision.",
    kind: 'recurring',
    status: 'live',
    cost: 'io',
    schedulable: true,
    script: 'scripts/pinned-model-drift.ts',
    cwd: 'server/web',
    readOnly: true,
    extraFlags: ['--all', '--json'],
    requiresEnv: ['MANTLE_MASTER_KEY'],
    notes:
      'Lists each provider once (5-min cached) and invokes no model, so there is no token spend; the master key is needed only for providers whose list endpoint requires a key — OpenRouter, the common case, is keyless. Exits 0 even when drift is found. Everything it cannot see is reported as "not checked" with a reason, never as missing: a provider with no list API, an absent key, and a catalogue that does not cover the pin\'s modality all say nothing about whether the pin is valid. That distinction is the whole report — the naive version marked a healthy fleet as three models retired, because OpenRouter\'s /models enumerates chat only and its alias ids carry a leading tilde.',
  },
  {
    slug: 'pool-fit',
    title: 'Pool-fit report',
    description:
      'Checks every curated pool entry, enabled agent and enabled worker on an OpenRouter route against what that pool actually needs the model to DO, and reports the ones that cannot do it. The case it was built for: "Read images" and "Image generation" both accept image input, so an image GENERATOR passes every input-side check and then bills image-generation tokens and returns a picture where a text answer was expected. `architecture.output_modalities` is the half that separates them. Complements pinned-model-drift, which asks whether a model still EXISTS — this asks whether it belongs. Report-only: removing a curated entry is the owner\'s curation and repointing a live row is a cost decision.',
    kind: 'recurring',
    status: 'live',
    cost: 'io',
    schedulable: true,
    script: 'scripts/pool-fit.ts',
    cwd: 'server/web',
    readOnly: true,
    extraFlags: ['--all', '--json'],
    notes:
      "Keyless — OpenRouter's catalog is public, fetched once per run and cached 6h, and no model is invoked. Exits 0 even when a misfit is found. Only OpenRouter routes are subjects: the modality facts come from OpenRouter's catalog, so a direct-provider slug ('claude-opus-5') is out of scope rather than a finding, and the meta-routers (openrouter/auto*) are reported unchecked because their modalities are the union over everything they might route to. Same rule as the four write guards (`poolModelIssue`), so the report and the guards can never disagree.",
  },
  {
    slug: 'curate-pools',
    title: 'Re-curate model pools',
    description:
      "Rebuilds every curated model shortlist from live evidence: OpenRouter's catalog (what exists, what it costs, what it can DO), Artificial Analysis benchmark indices (what scores), and OpenRouter's usage rankings (what real traffic trusts). Benchmarks alone over-rate models nobody ships; usage alone over-rates whatever is cheapest, so the ranking blends them. Complements the three model reports, which all stop at a finding: pool-fit asks whether an entry can do its pool's job, pinned-model-drift whether a model still exists, models-drift whether our catalogue is current — none proposes a replacement, and this is the one that does. Dry-run by default: it prints the plan, and only --apply writes.",
    kind: 'recurring',
    status: 'live',
    cost: 'io',
    schedulable: false,
    script: 'scripts/curate-pools.ts',
    cwd: 'server/web',
    applyFlag: '--apply',
    extraFlags: ['--json', '--export'],
    requiresEnv: ['MANTLE_MASTER_KEY'],
    notes:
      "Invokes no model — the three datasets are HTTP reads and the ranking is arithmetic, so a run costs network round-trips and no tokens. The master key is needed only to decrypt the owner's OpenRouter key for the benchmark/usage endpoints; the catalog itself is keyless, and without a key the run still produces a plan but says out loud that it ranked on price and modality alone. NOT schedulable: --apply REPLACES each pool (a ranked list merged into a stale one yields an order that is neither), and a shortlist rearranging itself unattended is the kind of change an owner should see before it lands. --export <path> writes the repo template in the /api/model-pools/export shape, which is how a re-curation reaches a release.",
  },
  {
    slug: 'models-drift',
    title: 'Model catalogue drift report',
    description:
      "Compares each provider's live model list against our curated catalogue and reports both directions: models they serve that we don't offer, and entries we offer that they no longer serve. A static catalogue is a snapshot and nothing ages it — grok-4.5 shipped and our dropdown never mentioned it, which looks identical to the model not existing. Report-only: decrypts stored keys to authenticate the list calls, writes nothing.",
    kind: 'recurring',
    status: 'live',
    cost: 'io',
    schedulable: true,
    script: 'scripts/models-drift.ts',
    cwd: 'server/web',
    readOnly: true,
    extraFlags: ['--json'],
    requiresEnv: ['MANTLE_MASTER_KEY'],
    notes:
      'Reads api_keys and calls each provider once; no model is invoked, so there is no token spend. Skips OpenRouter, Copilot, local and custom — they build their lists from the provider and cannot drift by construction. Exits 0 even when drift is found: a provider shipping a model is not a failure.',
  },
];

/** Env the UI runner fills from the signed-in owner when the box leaves it
 *  empty: the scripts scope their work to that user. */
export const SESSION_ENV = ['ALLOWED_USER_ID'] as const;

export function getTask(slug: string): MaintenanceTask | undefined {
  return MAINTENANCE_TASKS.find((t) => t.slug === slug);
}

/** True when the given argv would make the task perform a live (mutating /
 * spending) run rather than a dry run. */
export function isLiveRun(task: MaintenanceTask, args: string[]): boolean {
  if (task.applyFlag) return args.includes(task.applyFlag);
  if (task.dryRunFlag) return !args.includes(task.dryRunFlag);
  return true; // no dry-run convention — invoking it IS the live run
}

/**
 * "Free" for scheduling purposes: costs nothing to run unattended.
 *
 * THE definition, exported so the cron's belt-and-braces re-check uses this
 * rather than its own copy. It had one, and the two drifted the moment this
 * widened from `sql` to `sql | io`: `deps-drift` shipped `schedulable: true`,
 * passed the registry assertion, and was then silently dropped by a stale
 * `cost !== 'sql'` in the sweep runner. It never ran once. A safety rule stated
 * in two places is a safety rule that will disagree with itself.
 */
export function isFreeCost(cost: TaskCost): boolean {
  return cost === 'sql' || cost === 'io';
}

/**
 * Cost-safety guardrail (see the standing "no runaway-LLM triggers" rule):
 * anything the cron worker may run unattended must be FREE and must not mutate
 * without an explicit opt-in. Throws at module load if the registry violates it.
 *
 * "Free" means `sql` or `io` — both are documented as costing nothing (see the
 * TaskCost note above); `imap` burns mailbox round-trips and `embedding`/`llm`
 * are real model spend, so those stay barred. The rule's intent has always been
 * about SPEND, and a local file read or a public-registry GET is not spend.
 *
 * "Must not mutate without opt-in" is satisfied two ways: a dry-run-by-default
 * task with an `applyFlag` the worker declines to pass, or a `readOnly` task
 * that has nothing to opt into. Widening to the latter is what lets a pure
 * report be scheduled — a report the operator has to remember to run is exactly
 * the failure it exists to catch.
 */
function assertRegistryInvariants(tasks: MaintenanceTask[]): void {
  const seen = new Set<string>();
  for (const t of tasks) {
    if (seen.has(t.slug)) throw new Error(`maintenance registry: duplicate slug "${t.slug}"`);
    seen.add(t.slug);
    if (t.applyFlag && t.dryRunFlag)
      throw new Error(`maintenance registry: "${t.slug}" declares both applyFlag and dryRunFlag`);
    if (t.readOnly && t.applyFlag)
      throw new Error(
        `maintenance registry: "${t.slug}" is readOnly but declares an applyFlag — a read-only task has nothing to apply`,
      );
    if (t.schedulable) {
      if (!isFreeCost(t.cost))
        throw new Error(
          `maintenance registry: schedulable task "${t.slug}" must be free (cost 'sql' or 'io')`,
        );
      if (t.kind !== 'recurring' || t.status !== 'live')
        throw new Error(
          `maintenance registry: schedulable task "${t.slug}" must be live and recurring`,
        );
      if (!t.applyFlag && !t.readOnly)
        throw new Error(
          `maintenance registry: schedulable task "${t.slug}" must be dry-run-by-default (applyFlag) or readOnly`,
        );
    }
  }
}

assertRegistryInvariants(MAINTENANCE_TASKS);
