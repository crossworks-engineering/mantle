/**
 * Durable extractor queue (pg-boss).
 *
 * Replaces the old in-memory debounce (`scheduleExtract` — a 2s setTimeout that
 * collected node ids then fired `extractNode` for ALL of them at once, with no
 * concurrency cap, no retry, and errors swallowed by a bare `.catch`). A burst
 * of 20–30 file inserts therefore launched 20–30 concurrent extractions — each
 * itself a fan-out of summary + embedding + fact-extraction + per-fact
 * classifier LLM calls — and the provider rate-limited the storm. The failures
 * were logged and dropped, so those files silently never got a summary,
 * embedding, or facts.
 *
 * This module solves all three at once with one battle-tested mechanism (the
 * same pg-boss already driving the email/telegram workers, schema `pgboss`):
 *
 *   1. Concurrency cap   — N independent `batchSize:1` workers (pg-boss v10
 *                          dropped teamSize) on the main queue, one more
 *                          on the heavy lane and B on the book lane (point
 *                          5). N is the hard ceiling on in-flight light and
 *                          heavy extractions regardless of how big the
 *                          insert burst is: one in-process ceiling holds the
 *                          N + 1 workers to N runs; the book lane has its
 *                          own ceiling of B. Config row →
 *                          `EXTRACT_CONCURRENCY` env → 2, re-read every 30s
 *                          so a UI change is live.
 *   2. Retry w/ backoff  — a transient failure (rate-limit, flaky provider)
 *                          throws out of the handler → pg-boss retries the whole
 *                          job after an exponential-backoff delay. extractNode
 *                          is retry-safe: the already_extracted guard keys on the
 *                          end-of-pass `extract_completed_at` marker, so a retry
 *                          after a partial failure re-runs instead of skipping.
 *   3. Durability        — jobs live in the `pgboss` tables, so a burst survives
 *                          an agent crash/restart. Jobs that exhaust their
 *                          retries land in a dead-letter queue, which is
 *                          RE-DRIVEN on every agent start and surfaced by the
 *                          /debug/integrity dead-letter check — visible AND
 *                          self-healing, not just "not lost".
 *   4. Provider circuit: an ACCOUNT error (no credits, refused key) pauses
 *                          the queue instead of burning every job's retries,
 *                          alerts the admins, probes with backoff, and on
 *                          recovery re-drives the dead letters and sweeps the
 *                          unextracted nodes with no restart
 *                          (provider-circuit.ts, docs/embeddings.md
 *                          "Provider outages").
 *   5. Three lanes:        a drawing (DWG, DXF, DGN, DWF) is a heavy
 *                          extraction, and a book (a PDF of 10 MB or more,
 *                          or of more than 200 pages) a long one. The main
 *                          worker that takes such a job sends it on to
 *                          `mantle.extract.heavy` (one worker, a drawing at
 *                          a time) or `mantle.extract.book` (B workers:
 *                          the saved "books at once", else
 *                          EXTRACT_BOOK_CONCURRENCY, default 1, re-read
 *                          every 30s as N is); the main
 *                          workers stay free for light files, and a book
 *                          never holds a drawing back. Every sender still
 *                          sends to `mantle.extract` only. One ceiling holds
 *                          light and heavy together at N; a book's place is
 *                          its own lane's (extract-lanes.ts).
 *   6. A run on demand   — a job with `run` (enqueuePipelineRun, sent only
 *                          for a `pipeline_run` notify: the tool, its two
 *                          routes, `pipeline_reread` and its route,
 *                          the upload's `after` chain, once,
 *                          when the parser was busy or unavailable,
 *                          and an upload's build for each Agent of the
 *                          file type)
 *                          builds or patches the file's database and
 *                          does nothing else (extract/pipeline-run.ts).
 *                          A Reader's or an `after` pipeline's run asks
 *                          no model. An Agent's run may ask a model,
 *                          behind the guards of extract/pipeline-ask.ts.
 *                          It takes the same lanes, ceiling and per-node
 *                          chain. A run job that asks a model (an
 *                          Agent's, or one with page asks) has no retry;
 *                          a run that asks none (`modelFree`) has one, so
 *                          a roll or a kill that cuts it off does not end
 *                          it for good (its try again pays nothing). A
 *                          dead-lettered run is never re-driven, with
 *                          the one exception of point 7.
 *   7. The provider is the cap (owner decision 2026-11-19: no limit of the
 *                          brain's own on paid work). A provider's "not
 *                          now" (429 rate limit, 402 no credit, 503/529
 *                          busy: @mantle/std provider-wait.ts) is no
 *                          failure: the job is sent again with a growing
 *                          gap (1, 2, 4 ... minutes, then hourly; a try
 *                          that got work done starts the gaps over) and
 *                          never goes to the dead letters (waitAgain).
 *                          Nothing is counted: every paid AI answer of a
 *                          job is kept before anything after it can wait
 *                          (@mantle/db answer-cache.ts, withAnswerCache
 *                          around each job), so a try again takes it and
 *                          pays for it once. An
 *                          Agent's run held at the day cap of paid asks
 *                          is sent again once the cap has room. While it
 *                          waits the job carries `wait`, and a file's
 *                          status says "waiting" and why (extractJobsFor,
 *                          extractJobWaitOf in @mantle/db). Nothing here
 *                          starts work: each job sent again is work that
 *                          was already asked for (an upload, a run).
 *   8. An archive's      : a job with `archive` (enqueueArchiveExtract,
 *      extraction          sent only for an `archive_extract` notify: a
 *                          person's "Extract contents", docs/files.md
 *                          "Archives") unpacks the archive into the folder
 *                          its queued stamp names and does nothing else
 *                          (@mantle/files archive-extract.ts). It always
 *                          takes the heavy lane (heavyLaneWorkers), is tried
 *                          once and is never re-driven: nothing extracts an
 *                          archive by itself.
 *   9. No read loops    : a file whose read stops the runner (a stalled
 *      the runner          event loop, a kill) is put on hold after
 *                          READ_STOPS_MAX stops, whatever re-queues it: the
 *                          retries, the dead letters re-driven on each start,
 *                          the drains (extract-read-stops.ts).
 *
 * Same-node concurrency is excluded by two layers:
 *
 *   - Queue `policy: 'short'` — pg-boss's partial unique index on
 *     (name, singleton_key) WHERE state='created' collapses duplicate
 *     `node_ingested` notifies while a job for that node is still QUEUED.
 *     (`singletonKey` alone does NOTHING on a 'standard' queue — no unique
 *     index covers it; that was the original bug: duplicate notifies created
 *     duplicate jobs, and two workers could run the same node concurrently,
 *     interleaving the delete-then-rebuild writes.)
 *   - In-process per-node chaining — 'short' doesn't cover a job enqueued
 *     while the node's previous job is ACTIVE (the index only covers
 *     'created'); another worker can fetch it immediately. All workers live
 *     in this one process, so a Map<nodeId, Promise> chain serialises runs
 *     per node while keeping the N workers fully parallel across nodes.
 */

import { eq, sql } from 'drizzle-orm';
import { PgBoss } from 'pg-boss';
import {
  clearEmbeddingModelCache,
  probeConfiguredEmbedding,
  resolveEmbeddingConfig,
  resolveExtractionConcurrency,
  type EmbeddingConfig,
} from '@mantle/embeddings';
import { resolveExtractionTimeBudget } from '@mantle/embeddings/extraction-concurrency';
import {
  HEADS_DEAD_QUEUE,
  notifyParked,
  parkHeadsFailure,
  stampExtractParked,
} from './extract-heads-park';
import {
  countDeadLetteredExtracts,
  db,
  isProbedSubject,
  listOpenProviderAlerts,
  nodes,
  type ProviderSubject,
  recordProviderFailure,
  recordProviderProbeFailure,
  resolveProviderAlert,
  runAsSystem,
  setProviderAlertPaused,
} from '@mantle/db';
import { parserPdfPageCount, readFileById } from '@mantle/files';
import { extractNode } from './extractor.js';
import {
  BOOK_HOP_OUTPUT,
  bookExpireMinutes,
  bookLaneWorkers,
  ExtractCeiling,
  extractLaneOfNode,
  HEAVY_HOP_OUTPUT,
  heavyLaneWorkers,
} from './extract-lanes.js';
import { probeExtractionModel } from './extract/model.js';
import { guardRead, READ_STOPPED_RUNNER, type ReadStopDeps } from './extract-read-stops.js';
import { readBegins, readEnds, readStopsOf } from './extract/parser-failures.js';
import { recordTerminalSkip } from './extract/terminal.js';
import { isAfterRun, runAsksNoModel, runPipelineJob } from './extract/pipeline-run.js';
import {
  FACTS_PACE_MS,
  processDeferredFacts,
  type DeferredFacts,
  type DeferredFactsOut,
} from './extract/facts.js';
import { runArchiveExtract } from '@mantle/files/archive-extract';
import { ProviderCircuit } from './provider-circuit.js';
import { envNum } from '@mantle/config';
import { log, recordSkippedTrace, startTrace } from '@mantle/tracing';
import { assertNoViewer } from '@mantle/db/viewer';
import { answerCacheNow, answerKeepFailed, withAnswerCache } from '@mantle/db/answer-cache';
import {
  errorMessage,
  providerWaitDelayMs,
  providerWaitOf,
  type ProviderWait,
  type ProviderWaitReason,
} from '@mantle/std';

/** A job's wait (point 7), as its data carries it: what it waits for, the
 *  provider's reason, how many times in a row it waited, when it is due,
 *  and when its chain's first try began (the database's clock, ISO): its
 *  try again takes an answer not accepted only when that chain kept it
 *  (@mantle/db answer-cache.ts). extractJobWaitOf in @mantle/db reads it
 *  for a file's status. */
type ExtractJobWait = {
  for: 'provider' | 'day_cap' | 'desktop';
  reason?: ProviderWaitReason;
  waits: number;
  until: string;
  from?: string;
  /** A desktop wait: when the run first stopped for a desktop agent, kept
   *  on its later desktop waits (pipeline_waiting's oldest first). */
  since?: string;
};

/** What a wait is sent again for. */
type ExtractJobWaitInput =
  | { for: 'provider'; provider: ProviderWait }
  | { for: 'day_cap'; until: Date }
  | { for: 'desktop'; until: Date };

const EXTRACT_QUEUE = 'mantle.extract';
/** The heavy lane (extract-lanes.ts). Nothing sends to it but the main
 *  queue's own workers. Its failed jobs go to the same dead-letter queue, and
 *  a re-drive from there enters by the main queue again. */
const HEAVY_QUEUE = 'mantle.extract.heavy';
/** The book lane (extract-lanes.ts): the same as the heavy lane, for books. */
const BOOK_QUEUE = 'mantle.extract.book';
const DEAD_LETTER_QUEUE = 'mantle.extract.dead';

/** How long a worker may hold a single extraction before pg-boss declares the
 *  job expired and retries it. pg-boss defaults to **15 min** — too tight for a
 *  slow/CPU embedder on a bulky document: hundreds of chunks embed serially for
 *  >15 min, so the job expires mid-run, retries, and eventually dead-letters
 *  without ever finishing (the embedding cache lets a retry resume, but on a
 *  slow box it mostly thrashes). 60 min gives a big extraction room to complete
 *  in one clean pass; raise via `MANTLE_EXTRACT_EXPIRE_MIN` on very slow
 *  hardware (a GPU/upgraded box can leave it at the default). */
const EXTRACT_EXPIRE_MIN = envNum('MANTLE_EXTRACT_EXPIRE_MIN');

/** How often a running job must show it is alive. pg-boss's worker stamps
 *  the job by itself (each EXTRACT_HEARTBEAT_REFRESH_SECONDS); a job with no
 *  stamp for this long is failed by the supervisor and takes its retries.
 *  Without it a job whose
 *  process was killed (an OOM, a hard stop) stays `active` until its expiry:
 *  60 minutes, and up to 480 on the book lane, while its file shows
 *  "running" and nothing runs. Two minutes is far above any pause of a live
 *  process; the expiry still bounds a job that is alive and stuck. */
export const EXTRACT_HEARTBEAT_SECONDS = 120;

/** How often a worker stamps its running job: a quarter of the heartbeat,
 *  not pg-boss's half. A stamp that fails (a database blip) is not tried
 *  again before the next one, and at half, one failed stamp left no room: a
 *  live job could be failed and read twice. At a quarter, three stamps in a
 *  row must fail. */
const EXTRACT_HEARTBEAT_REFRESH_SECONDS = EXTRACT_HEARTBEAT_SECONDS / 4;

/** Retry policy lives on the queue so every job inherits it. With backoff the
 *  delays grow ~30s → 60s → 120s → 240s → 480s, spreading rate-limit retries
 *  out over minutes instead of hammering the provider. After 5 failed tries
 *  the job moves to the dead-letter queue. */
const EXTRACT_QUEUE_OPTIONS = {
  policy: 'short' as const,
  retryLimit: 5,
  retryDelay: 30,
  retryBackoff: true,
  expireInSeconds: EXTRACT_EXPIRE_MIN * 60,
  heartbeatSeconds: EXTRACT_HEARTBEAT_SECONDS,
  deadLetter: DEAD_LETTER_QUEUE,
};

/** A job of a file. With `run`, a run on demand of that pipeline
 *  (enqueuePipelineRun): it builds or patches the file's database only.
 *  With `wait`, a job sent again after a provider's "not now" or the day
 *  cap (point 7): `waits` is how many times in a row it waited. With
 *  `facts`, the facts of a read deferred by the extractor's cost cap or a
 *  provider's "not now" (extract/facts.ts, processDeferredFacts). With
 *  `archive`, an archive's extraction (enqueueArchiveExtract, point 8). */
type ExtractJob = {
  nodeId: string;
  run?: string;
  /** With `run`: the page asks of a person's run of one PDF (Q2,
   *  notifyPipelineRun's `pages`). */
  pages?: true;
  wait?: ExtractJobWait;
  /** With `run`: the run waited for a desktop agent ("desktop first",
   *  pipeline-ask.ts) at least once, so its tries may pay after the quiet
   *  time. Kept on every later wait of the run (a day cap after it too). */
  desktopDue?: true;
  facts?: DeferredFacts;
  archive?: true;
  /** With `run`: the run asks no model (runAsksNoModel, set where the run
   *  is sent), so it takes RUN_RETRY_LIMIT. Kept on the job's hop to its
   *  lane. */
  modelFree?: true;
};

/** A job's singleton key: the node, `<pipeline>:<node>` for a run (with
 *  `:desktop` while it waits for a desktop agent),
 *  `facts:<node>:<read token>` for deferred facts, or `archive:<node>` for
 *  an extraction, so none of them collapse into another. */
const keyOf = (job: ExtractJob): string =>
  job.archive
    ? `archive:${job.nodeId}`
    : job.run
      ? // A person's run with page asks keeps its own key: a model-free run
        // of the same file waiting never takes its place.
        // A run that waits for a desktop agent keeps its own key too: the
        // run a desktop agent's answers queue (pipeline_answer) goes now,
        // and does not collapse into the wait of hours (pipeline-run.ts).
        `${job.run}:${job.nodeId}${job.pages ? ':pages' : ''}${job.wait?.for === 'desktop' ? ':desktop' : ''}`
      : job.facts
        ? // The read's token in the key: a newer read's deferred facts never
          // collapse into an older read's job still waiting (the 'short'
          // policy keeps one created job a key).
          `facts:${job.nodeId}:${job.facts.at}`
        : job.nodeId;

/** The tries again of a run that asks no model: one, for
 *  a job a roll or a kill cut off (the heartbeat fails it). Its try again
 *  builds or patches the file's database once more and pays nothing. A run
 *  never fails by its own work (pipeline-run.ts never throws), so this is
 *  the kill, or the time budget passed. */
const RUN_RETRY_LIMIT = 1;

/** The send options of a job. An extraction and a run that may ask a model
 *  are tried once (`retryLimit: 0` over the queue's 5): one that expired
 *  fails and is not run again by itself (only a wait sends a run again,
 *  point 7), so a try again never pays twice for an answer. A run that asks
 *  no model takes RUN_RETRY_LIMIT. An extract keeps the queue's policy. An
 *  extraction stays at one try: it runs only for a `queued` stamp, which
 *  the cut-off try already moved on, and a try again after a part was
 *  unpacked would write each file a second time. */
const sendOptionsOf = (job: ExtractJob) =>
  job.archive
    ? { singletonKey: keyOf(job), retryLimit: 0 }
    : job.run
      ? { singletonKey: keyOf(job), retryLimit: job.modelFree ? RUN_RETRY_LIMIT : 0 }
      : { singletonKey: keyOf(job) };

/**
 * Send a job again after a wait (point 7): the provider's "not now" with a
 * growing gap (providerWaitDelayMs; the provider's own Retry-After when it
 * asks for longer), the day cap at the moment it has room. The job is the
 * same work (its node, run or facts) with its wait on it; a job of the same
 * key already waiting takes its place (the 'short' policy). Returns when it
 * is due.
 */
export async function waitAgain(
  send: (data: ExtractJob, opts: Record<string, unknown>) => Promise<unknown>,
  job: ExtractJob,
  wait: ExtractJobWaitInput,
  now = Date.now(),
  opts: { progressed?: boolean; from?: string } = {},
): Promise<Date> {
  // `waits` counts the waits in a row for the gap only: a try that got work
  // done (asks answered, facts applied) starts the gaps over.
  const before = job.wait?.for === wait.for && !opts.progressed ? job.wait.waits : -1;
  const waits = before + 1;
  const due =
    wait.for === 'provider'
      ? new Date(now + providerWaitDelayMs(waits, wait.provider))
      : wait.until;
  const next: ExtractJob = {
    ...job,
    ...(wait.for === 'desktop' ? { desktopDue: true as const } : {}),
    wait: {
      for: wait.for,
      ...(wait.for === 'provider' ? { reason: wait.provider.reason } : {}),
      waits,
      until: due.toISOString(),
      ...(opts.from ? { from: opts.from } : {}),
      ...(wait.for === 'desktop'
        ? { since: (job.wait?.for === 'desktop' && job.wait.since) || new Date(now).toISOString() }
        : {}),
    },
  };
  await send(next, { ...sendOptionsOf(next), startAfter: due });
  return due;
}

let boss: PgBoss | null = null;
/** The same boss for the waits of jobs in flight (point 7): kept until a
 *  graceful stop has let those jobs end, so a wait at a stop is still sent. */
let waitBoss: PgBoss | null = null;

/** Per-node in-flight chain — see the same-node concurrency note above. */
const inflightByNode = new Map<string, Promise<unknown>>();

/** Live worker pool: one pg-boss work id per worker, sized from the config. */
const workerIds: string[] = [];
/** The heavy lane's workers: heavyLaneWorkers() while the queue runs, none
 *  while it is paused. */
const heavyWorkerIds: string[] = [];
/** The book lane's workers: bookLimit while the queue runs, none while it
 *  is paused. */
const bookWorkerIds: string[] = [];
/** Books at once as last read: the saved setting, else the env value
 *  (bookLaneWorkers), set at start and by each reconcile. */
let bookLimit = bookLaneWorkers();
/** Light and heavy together never pass the configured worker count. */
const ceiling = new ExtractCeiling(envNum('EXTRACT_CONCURRENCY'));
/** Books never pass the book lane's count, and take no place of the one
 *  above (extract-lanes.ts, rule 3). */
const bookCeiling = new ExtractCeiling(bookLimit);
/** The reads cut off before, one at a time (point 9, extract-read-stops.ts). */
const cutOffLine = new ExtractCeiling(1);
let activeOwnerId: string | null = null;
let activeExpireMin = EXTRACT_EXPIRE_MIN;
let reconcileTimer: ReturnType<typeof setInterval> | null = null;
let reconciling = false;
const RECONCILE_INTERVAL_MS = 30_000;

/** The provider circuit (provider-circuit.ts): pauses the queue on a
 *  confirmed account error, probes, and recovers with no restart. */
let circuit: ProviderCircuit | null = null;
/** The embedding routes as last seen, to notice a saved change. */
let routesFingerprint: string | null = null;
/** The unextracted-node sweep the agent runs at boot (runtime.ts), handed in
 *  so a recovery runs the same bounded code path. */
let sweepUnextracted: () => Promise<void> = async () => {};

function fingerprintRoutes(cfg: EmbeddingConfig): string {
  const r = (x: EmbeddingConfig['primary'] | null) =>
    x ? [x.provider, x.baseUrl ?? '', x.apiKeyId ?? ''].join('|') : '-';
  return [cfg.model, r(cfg.primary), r(cfg.backup)].join('#');
}

function buildCircuit(ownerId: string): ProviderCircuit {
  return new ProviderCircuit({
    now: () => Date.now(),
    probe: (subject: ProviderSubject) =>
      subject === 'embedding' ? probeConfiguredEmbedding(ownerId) : probeExtractionModel(ownerId),
    pauseWorkers: async () => {
      await setWorkerCount(0);
    },
    resumeWorkers: async () => {
      const cfg = await resolveEmbeddingConfig(ownerId).catch(() => null);
      if (cfg) bookLimit = bookLaneWorkers(cfg.extractionBookConcurrency);
      await setWorkerCount(resolveExtractionConcurrency(cfg?.extractionConcurrency));
    },
    recover: async () => {
      const redriven = await redriveDeadLetters();
      await sweepUnextracted();
      return { redriven };
    },
    deadLetterCount: countDeadLetteredExtracts,
    store: {
      // The circuit's subjects only: a model_policy alert (0348) is the box
      // policy's and a decision alert (0353) the decider's, never probed or
      // paused here.
      listOpen: async () =>
        (await listOpenProviderAlerts(ownerId))
          .filter((r) => isProbedSubject(r.subject))
          .map((r) => ({
            subject: r.subject as ProviderSubject,
            paused: r.paused,
            visible: r.visible,
            nextProbeAt: r.nextProbeAt,
            probeAttempts: r.probeAttempts,
          })),
      recordFailure: async (subject, cls) => {
        await recordProviderFailure(ownerId, subject, {
          code: cls.code,
          permanent: cls.permanent,
          reason: cls.reason,
        });
      },
      setPaused: (subject, paused, nextProbeAt) =>
        setProviderAlertPaused(ownerId, subject, paused, nextProbeAt),
      probeFailed: (subject, nextProbeAt) =>
        recordProviderProbeFailure(ownerId, subject, nextProbeAt),
      resolve: (subject) => resolveProviderAlert(ownerId, subject),
    },
    log: (msg) => console.log(`[extract-queue] ${msg}`),
  });
}

/**
 * Re-drive dead-lettered extract jobs back onto the main queue. Runs at every
 * agent start, and when the provider circuit recovers (a probe that works, an
 * alert closing, a config save, an admin's "Try again"): a node that exhausted
 * its 5 retries (e.g. the embedder was down all evening) gets a fresh round
 * without a restart, instead of sitting in the DLQ forever with no reader. A genuinely poisoned job cycles
 * back to the DLQ after 5 more failures — bounded per start, and standing
 * visibility comes from the /debug/integrity dead-letter check.
 */
async function redriveDeadLetters(): Promise<number> {
  if (!boss) return 0;
  let total = 0;
  // Bounded sweep: 50 × 20 = 1000 jobs max per start or recovery.
  for (let i = 0; i < 50; i++) {
    const jobs = await boss.fetch<ExtractJob>(DEAD_LETTER_QUEUE, { batchSize: 20 });
    if (!jobs || jobs.length === 0) break;
    for (const job of jobs) {
      // A run on demand or an extraction is never sent again: nothing
      // starts by itself. Deferred facts keep their own key (keyOf).
      if (job.data?.nodeId && !job.data.run && !job.data.archive) {
        await boss.send(EXTRACT_QUEUE, job.data, sendOptionsOf(job.data));
      }
      await boss.complete(DEAD_LETTER_QUEUE, job.id);
      total++;
    }
  }
  return total;
}

/**
 * Start the boss, create the queue (+ dead-letter), and register the workers.
 * Idempotent on the pgboss schema — safe to call alongside the web email worker
 * which shares the same `pgboss` schema.
 */
export async function startExtractQueue(
  databaseUrl: string,
  ownerId: string,
  opts: { sweepUnextracted?: () => Promise<void> } = {},
): Promise<void> {
  if (opts.sweepUnextracted) sweepUnextracted = opts.sweepUnextracted;
  boss = new PgBoss({ connectionString: databaseUrl, schema: 'pgboss' });
  waitBoss = boss;
  boss.on('error', (err) => console.error('[extract-queue] pg-boss error:', err));
  await boss.start();

  // Resolve the per-owner throughput tuning from the embedding config (null →
  // env → code default). reconcileWithConfig re-reads it every 30s, so a UI
  // change applies without a restart. Best-effort — a DB hiccup falls back to
  // env/default.
  const cfg = await resolveEmbeddingConfig(ownerId).catch(() => null);
  const expireMin = resolveExtractionTimeBudget(cfg?.extractionTimeBudgetMinutes);
  bookLimit = bookLaneWorkers(cfg?.extractionBookConcurrency);
  const queueOptions = { ...EXTRACT_QUEUE_OPTIONS, expireInSeconds: expireMin * 60 };

  // Dead-letter target first — the main queue references it by name.
  // pg-boss 12 types the options as Omit<Queue,'name'>: the queue name is the
  // first argument, so repeating it in the options object is now rejected.
  await boss.createQueue(DEAD_LETTER_QUEUE, { policy: 'standard' });
  await boss.createQueue(HEADS_DEAD_QUEUE, { policy: 'standard' });

  await boss.createQueue(EXTRACT_QUEUE, queueOptions);
  await boss.createQueue(HEAVY_QUEUE, queueOptions);
  await boss.createQueue(BOOK_QUEUE, queueOptions);
  // createQueue is ON CONFLICT DO NOTHING, so an existing queue keeps the
  // settings it was first created with; updateQueue lands the resolved expiry
  // (which the user can change in the UI) on an already-created queue.
  //
  // `policy` MUST NOT be in that payload. pg-boss 12 throws
  // "queue policy cannot be changed after creation" whenever the key is
  // present — unconditionally, even when the value matches what is stored — so
  // passing queueOptions wholesale kills the API at boot on every box.
  // Migrating a pre-existing 'standard' queue to 'short' (the original reason
  // this call existed) is simply not possible in 12; it is also moot, because
  // the 10 → 12 hop drops and rebuilds the pgboss schema, so every queue is
  // created fresh from queueOptions with the right policy above.
  const { policy: _policy, ...mutableQueueOptions } = queueOptions;
  await boss.updateQueue(EXTRACT_QUEUE, mutableQueueOptions);
  await boss.updateQueue(HEAVY_QUEUE, mutableQueueOptions);
  await boss.updateQueue(BOOK_QUEUE, mutableQueueOptions);

  const redriven = await redriveDeadLetters();
  if (redriven > 0) {
    console.log(
      `[extract-queue] re-drove ${redriven} dead-lettered job(s) for a fresh retry round`,
    );
  }

  activeOwnerId = ownerId;
  activeExpireMin = expireMin;
  if (cfg) routesFingerprint = fingerprintRoutes(cfg);

  // An outage that was open when the agent stopped holds the queue paused
  // again, and probes at once (a restart is a "try again" too).
  circuit = buildCircuit(ownerId);
  await circuit.tick().catch((err) => {
    console.error('[extract-queue] circuit start:', err instanceof Error ? err.message : err);
  });
  const concurrency = resolveExtractionConcurrency(cfg?.extractionConcurrency);
  if (!circuit.isPaused()) await setWorkerCount(concurrency);

  // The worker count and the time budget are LIVE: the UI writes the config
  // row from another process, so poll it. Each tick drops the resolver cache
  // first, so a saved change lands within one interval with no restart.
  // Each reconcile tick is the runner's own work.
  reconcileTimer = setInterval(() => {
    void runAsSystem('tick:extract-reconcile', () => reconcileWithConfig());
  }, RECONCILE_INTERVAL_MS);
  reconcileTimer.unref?.();

  console.log(
    `[extract-queue] ${circuit.isPaused() ? `0 worker(s), PAUSED by a provider outage (${concurrency} when it works)` : `${concurrency} worker(s)`} on ${EXTRACT_QUEUE} ` +
      `(policy=short, ${expireMin}min budget, retry 5× w/ backoff → ${DEAD_LETTER_QUEUE}); ` +
      `heavy files ${heavyLaneWorkers(concurrency)} at a time on ${HEAVY_QUEUE}; ` +
      `books ${bookLimit} at a time on ${BOOK_QUEUE}`,
  );
}

/** The lane of a node's extraction (extract-lanes.ts). A node that is gone
 *  is light: the extractor finds that out and says so itself. A PDF's page
 *  count is read here (pdfPagesOf): a long one is a book whatever its bytes,
 *  and its count sets the book job's time budget. */
async function laneOfNode(
  nodeId: string,
): Promise<{ lane: 'light' | 'heavy' } | { lane: 'book'; pages: number | null }> {
  const [row] = await db
    .select({
      type: nodes.type,
      title: nodes.title,
      ownerId: nodes.ownerId,
      filename: sql<string | null>`${nodes.data}->>'filename'`,
      sizeBytes: sql<number | null>`(${nodes.data}->>'size_bytes')::bigint`,
    })
    .from(nodes)
    .where(eq(nodes.id, nodeId))
    .limit(1);
  if (!row) return { lane: 'light' };
  const sizeBytes = row.sizeBytes === null ? null : Number(row.sizeBytes);
  const name = (row.filename ?? row.title ?? '').toLowerCase();
  const pdf = row.type === 'file' && name.endsWith('.pdf');
  const pages = pdf ? await pdfPagesOf(row.ownerId, nodeId) : null;
  const lane = extractLaneOfNode({ ...row, sizeBytes, pages });
  return lane === 'book' ? { lane, pages } : { lane };
}

/** A PDF's page count (qpdf in the parser, no page decode), or null when it
 *  cannot be read (the parser busy, the bytes gone): then its bytes alone
 *  say its lane. */
async function pdfPagesOf(ownerId: string, nodeId: string): Promise<number | null> {
  try {
    const file = await readFileById({ ownerId, fileId: nodeId });
    return file ? await parserPdfPageCount(file.bytes) : null;
  } catch {
    return null;
  }
}

/**
 * The time budget of a heavy PDF's job (extract-lanes.ts bookExpireMinutes,
 * decision 3 of the large-PDF finish): the base for its first window, more
 * for each page window, by its page count. Set on the job sent to the book
 * lane: pg-boss bounds a handler by the expiry it was fetched with. A count
 * that could not be read, or a run that may ask a model: the most, still
 * bounded.
 */
function bookExpireSeconds(pages: number | null, asks: boolean): number {
  return bookExpireMinutes(activeExpireMin, pages, asks) * 60;
}

/** A job of the main queue: a heavy file or a book goes on to its lane,
 *  and this worker is free again at once. The 'short' policy collapses a
 *  second hop of the same node while the first still waits there. */
async function handleMainJob(
  jobs: { data: ExtractJob }[],
): Promise<typeof HEAVY_HOP_OUTPUT | typeof BOOK_HOP_OUTPUT | void> {
  const job = jobs[0]?.data;
  // An archive's extraction: always the heavy lane (heavyLaneWorkers at a time).
  if (job?.archive && boss && heavyWorkerIds.length > 0) {
    await boss.send(HEAVY_QUEUE, job, sendOptionsOf(job));
    return HEAVY_HOP_OUTPUT;
  }
  // A run of an `after` pipeline stays here: a patch reads no bytes.
  const afterRun = !!job?.run && !!activeOwnerId && (await isAfterRun(activeOwnerId, job.run));
  const lanes = heavyWorkerIds.length > 0 && bookWorkerIds.length > 0;
  // Deferred facts read no bytes either: they stay here.
  const lane =
    job?.nodeId && !afterRun && !job.facts && boss && lanes
      ? await laneOfNode(job.nodeId)
      : { lane: 'light' as const };
  if (job && boss && lane.lane === 'book') {
    // A book's time budget grows with its pages (bookExpireSeconds).
    await boss.send(BOOK_QUEUE, job, {
      ...sendOptionsOf(job),
      expireInSeconds: bookExpireSeconds(lane.pages, !!job.run && !job.modelFree),
    });
    return BOOK_HOP_OUTPUT;
  }
  if (job && boss && lane.lane === 'heavy') {
    await boss.send(HEAVY_QUEUE, job, sendOptionsOf(job));
    return HEAVY_HOP_OUTPUT;
  }
  return handleExtractJob(jobs, ceiling);
}

/** One pg-boss registration per worker: each polls on its own, pg-boss hands
 *  out distinct jobs via SKIP LOCKED, so N workers = up to N concurrent
 *  extractions, each retried independently. batchSize:1 keeps a slow/failing
 *  node from coupling its fate to a batch-mate. */
async function handleExtractJob(
  [job]: { data: ExtractJob }[],
  under: ExtractCeiling,
): Promise<void> {
  if (!job?.data?.nodeId || !activeOwnerId) return;
  const ownerId = activeOwnerId;
  const { nodeId, run: pipelineId, archive } = job.data;
  // Serialise per node (parallel across nodes) — see module header.
  const prev = inflightByNode.get(nodeId);
  // Under its ceiling: light and heavy together never pass the worker count;
  // a book its own lane's. The wait for a place is inside the job's time
  // budget (pg-boss counts from the fetch): the heavy lane is always at least
  // one place narrower than the ceiling (heavyLaneWorkers), so a waiter
  // waits for one run of another file at most.
  // A run on demand calls its job and nothing else (pipeline-run.ts): it
  // never throws. A run that may ask a model is sent with no retry, so past
  // its time budget it fails once; a run that asks none is tried once more
  // (RUN_RETRY_LIMIT).
  // An extraction calls its job and nothing else (archive-extract.ts): it
  // says its own failures on the archive's stamp, and is sent with no retry.
  const data = job.data;
  // The queue as this job found it: a wait at a graceful stop is still
  // sent (stopExtractQueue drops `boss` before the jobs end).
  const b = waitBoss;
  // When this job's chain of tries began (the answer cache, below).
  let from = data.wait?.from;
  // A book's read is one trace (the owner UI's Activity lists the running
  // ones): every pass inside it nests there (a pass opens its own trace only
  // when none is open, extract/trace.ts), and its lane ('book', inherited by
  // the traces opened inside it) gives it the book lane's budget before the
  // stale-trace reapers take it as abandoned (server/web journey.ts). A run
  // on demand in the book lane keeps its own one trace, with the lane.
  const book = under === bookCeiling;
  const readNode = () =>
    book
      ? startTrace(
          {
            kind: 'pipeline_run',
            ownerId,
            subjectId: nodeId,
            subjectKind: 'node',
            data: { source: 'book', lane: 'book' },
          },
          () => extractNode(nodeId, ownerId),
        )
      : extractNode(nodeId, ownerId);
  // A read of the file's bytes (an extract, a run) is counted, and a file
  // whose read stops the runner is put on hold (point 9).
  const read = (work: () => Promise<unknown>) =>
    guardRead(nodeId, { under, line: cutOffLine }, readStopDeps(ownerId, pipelineId), work);
  const extract = (): Promise<unknown> =>
    archive
      ? under.run(() => runArchiveExtract(ownerId, nodeId))
      : pipelineId
        ? read(() =>
            runPipelineJob(
              ownerId,
              nodeId,
              pipelineId,
              book ? 'book' : undefined,
              data.pages === true,
              {},
              data.desktopDue === true,
            ).then(async (out) => {
              // An Agent's new page text on a file whose extract found too
              // little text: its extract once more (pipeline-run.ts).
              if (out.extractAgain) await enqueueExtract(nodeId);
              // An Agent's run held by the provider or the day cap: the same
              // run again later (point 7). Never a retry of anything else.
              if (out.wait) {
                await sendWaiting(
                  b,
                  data,
                  out.wait.for === 'provider'
                    ? { for: 'provider', provider: { reason: out.wait.reason } }
                    : { for: out.wait.for, until: out.wait.until },
                  { progressed: out.status === 'asked' && out.made > 0, from },
                );
              }
            }),
          )
        : data.facts
          ? under.run(() =>
              processDeferredFacts(nodeId, ownerId, data.facts!).then(async (out) => {
                // Facts left for later (the cost cap again, or the provider's
                // "not now"): the rest in a job of their own.
                if (out.deferred) {
                  await sendDeferredFacts(b, data, out.deferred, {
                    progressed: out.applied > 0,
                    from,
                  });
                }
              }),
            )
          : read(readNode);
  // Every paid AI answer of the job is kept as it comes, for its node
  // (@mantle/db answer-cache.ts): a try again after a wait pays for none of
  // them twice. A wait's try again takes an answer its chain's tries could
  // not use too, so it does what the first try did, unpaid: one kept since
  // the chain's first try began (`from`, the database's clock), never one
  // an older job kept. A first try reads that moment once as it starts
  // (after the node's job before it), and every wait it sends carries it
  // on. The scope holds the job's wait too: after a keep that failed, no
  // wait is sent (sendWaiting).
  const begin = async () => {
    from ??= (await answerCacheNow())?.toISOString();
    return extract();
  };
  return withAnswerCache(
    async () => {
      const run = prev ? prev.catch(() => {}).then(begin) : begin();
      const tracked: Promise<unknown> = run
        .catch(() => {})
        .finally(() => {
          if (inflightByNode.get(nodeId) === tracked) inflightByNode.delete(nodeId);
        });
      inflightByNode.set(nodeId, tracked);
      // Let it throw: a thrown error propagates to pg-boss and triggers the
      // queue's retry/backoff. A swallowed error is the bug we're fixing.
      try {
        await run;
      } catch (err) {
        // The heads check refused a write (plan V5): parked once, no retry.
        if (
          await parkHeadsFailure(err, nodeId, {
            stamp: stampExtractParked,
            park: boss
              ? async (data) => {
                  await boss?.send(HEADS_DEAD_QUEUE, data);
                }
              : null,
            alert: () => notifyParked(ownerId),
            log: (msg) => console.error(`[extract-queue] ${msg}`),
          })
        ) {
          return;
        }
        // An account error (no credits, refused key) pauses the queue once a
        // probe confirms it; anything else retries as before. Not awaited: the
        // confirm probe must not hold this job's failure back from pg-boss.
        void circuit
          ?.onJobError(err)
          .catch((e) => console.error('[extract-queue] circuit:', errorMessage(e)));
        // The provider's "not now": the job waits and is sent again, never a
        // failure that ends in the dead letters (point 7). Nothing is counted:
        // what the try paid for is kept (withAnswerCache above).
        const wait = providerWaitOf(err);
        if (wait) {
          await sendWaiting(b, data, { for: 'provider', provider: wait }, { from });
          return;
        }
        throw err;
      }
    },
    null,
    nodeId,
    { from: data.wait?.from ? new Date(data.wait.from) : null },
  );
}

/** The hold of a file whose read stopped the runner (point 9): an extract's
 *  is a terminal skip (its trace, the node's stamp the drains skip, the
 *  admins' notice); a run's is its trace alone, as a run says its own end. */
function readStopDeps(ownerId: string, pipelineId: string | undefined): ReadStopDeps {
  return {
    stopsOf: (id) => readStopsOf(id, ownerId),
    begins: (id) => readBegins(id, ownerId),
    ends: (id) => readEnds(id, ownerId),
    hold: async (id, stops) => {
      const skip = {
        kind: pipelineId ? ('pipeline_run' as const) : ('extractor_run' as const),
        ownerId,
        subjectId: id,
        subjectKind: 'node',
        disposition: READ_STOPPED_RUNNER,
        details: {
          stops,
          ...(pipelineId ? { pipeline_id: pipelineId } : {}),
          hint: 'The read of this file stopped the runner each time it began, so it is on hold. New bytes or a reindex give it a new try.',
        },
      };
      if (pipelineId) {
        await recordSkippedTrace(skip);
        return;
      }
      const [node] = await db
        .select({ data: nodes.data })
        .from(nodes)
        .where(eq(nodes.id, id))
        .limit(1);
      await recordTerminalSkip(skip, node ?? { data: null });
    },
    log: (msg) => log('extract-queue').error(msg),
  };
}

/** Send a waiting job again (waitAgain) on the main queue, which takes it
 *  to its lane when it is due. Logged once a wait. */
async function sendWaiting(
  b: PgBoss | null,
  job: ExtractJob,
  wait: ExtractJobWaitInput,
  opts: { progressed?: boolean; from?: string } = {},
): Promise<void> {
  // No queue to send to: fail the job, so pg-boss keeps it, rather than
  // ending it as done with its work lost.
  if (!b) throw new Error('the extract queue is not running: the wait was not sent');
  // A paid answer of this try was not kept (@mantle/db answer-cache.ts): a
  // try again would pay for it again, so the job takes pg-boss's bounded
  // retries instead of a wait (a run, with no retry, fails once; its trace
  // says no wait, pipeline-run.ts), and a cache that cannot keep never
  // makes an endless paid loop.
  if (answerKeepFailed()) {
    throw new Error('a paid answer was not kept: the wait takes the retries');
  }
  const due = await waitAgain((d, o) => b.send(EXTRACT_QUEUE, d, o), job, wait, Date.now(), opts);
  console.log(
    `[extract-queue] ${job.run ? `run ${job.run} of` : job.facts ? 'facts of' : 'read of'} ${job.nodeId} waits ` +
      `(${wait.for === 'provider' ? `provider: ${wait.provider.reason}` : wait.for === 'desktop' ? 'a desktop agent' : 'day cap'}) until ${due.toISOString()}`,
  );
}

/** The facts a read left for later, in a job of their own: soon after a
 *  cost cap (a pace, so other files get their turn), with the provider's
 *  gap after its "not now". */
async function sendDeferredFacts(
  b: PgBoss | null,
  job: ExtractJob,
  deferred: DeferredFactsOut,
  opts: { progressed?: boolean; from?: string } = {},
): Promise<void> {
  const next: ExtractJob = { nodeId: job.nodeId, facts: deferred.facts };
  if (deferred.wait) {
    await sendWaiting(
      b,
      { ...next, ...(job.wait ? { wait: job.wait } : {}) },
      { for: 'provider', provider: deferred.wait },
      opts,
    );
    return;
  }
  if (!b) throw new Error('the extract queue is not running: the deferred facts were not sent');
  await b.send(EXTRACT_QUEUE, next, {
    ...sendOptionsOf(next),
    startAfter: new Date(Date.now() + FACTS_PACE_MS),
  });
}

/** One more worker on a queue of any lane. An extraction is the runner's
 *  own work: this is the one place a job is bound to it. */
function addWorker(
  b: PgBoss,
  queue: string,
  handle: (jobs: { data: ExtractJob }[]) => Promise<unknown>,
): Promise<string> {
  return b.work<ExtractJob>(
    queue,
    {
      batchSize: 1,
      pollingIntervalSeconds: 2,
      heartbeatRefreshSeconds: EXTRACT_HEARTBEAT_REFRESH_SECONDS,
    },
    (jobs) => runAsSystem('queue:extract', () => handle(jobs)),
  );
}

/** Grow or shrink the worker pool to `target`. A removed worker stops polling
 *  and finishes the job it holds (offWork without wait), so nothing is cut off
 *  mid-extraction. */
async function setWorkerCount(target: number): Promise<void> {
  if (!boss) return;
  // A paused queue (0) keeps the ceilings it had: the runs in flight finish
  // under them.
  const books = bookLimit;
  if (target > 0) {
    ceiling.setLimit(target);
    bookCeiling.setLimit(books);
  }
  // The heavy and book lanes first, so a main worker never takes a heavy
  // file or a book while its lane has no worker to give it to; and last
  // out, the same way.
  const heavyTarget = target > 0 ? heavyLaneWorkers(target) : 0;
  const bookTarget = target > 0 ? books : 0;
  while (heavyWorkerIds.length < heavyTarget) {
    heavyWorkerIds.push(
      await addWorker(boss, HEAVY_QUEUE, (jobs) => handleExtractJob(jobs, ceiling)),
    );
  }
  while (bookWorkerIds.length < bookTarget) {
    bookWorkerIds.push(
      await addWorker(boss, BOOK_QUEUE, (jobs) => handleExtractJob(jobs, bookCeiling)),
    );
  }
  while (workerIds.length < target) {
    workerIds.push(await addWorker(boss, EXTRACT_QUEUE, handleMainJob));
  }
  while (workerIds.length > target) {
    const id = workerIds.pop();
    if (id) await boss.offWork(EXTRACT_QUEUE, { id, wait: false });
  }
  while (heavyWorkerIds.length > heavyTarget) {
    const id = heavyWorkerIds.pop();
    if (id) await boss.offWork(HEAVY_QUEUE, { id, wait: false });
  }
  while (bookWorkerIds.length > bookTarget) {
    const id = bookWorkerIds.pop();
    if (id) await boss.offWork(BOOK_QUEUE, { id, wait: false });
  }
}

/** Re-read the config and apply a changed worker count or time budget. */
async function reconcileWithConfig(): Promise<void> {
  if (!boss || !activeOwnerId || reconciling) return;
  reconciling = true;
  try {
    clearEmbeddingModelCache(activeOwnerId);
    const cfg = await resolveEmbeddingConfig(activeOwnerId);
    // A saved change to the embedding routes is a reason to try again: probe
    // an open alert now, and recover a waiting backlog (provider-circuit.ts).
    const fp = fingerprintRoutes(cfg);
    if (routesFingerprint !== null && fp !== routesFingerprint) circuit?.requestRecovery('config');
    routesFingerprint = fp;
    await circuit?.tick();
    // A paused queue stays at zero workers until the circuit resumes it.
    const target = circuit?.isPaused()
      ? 0
      : resolveExtractionConcurrency(cfg.extractionConcurrency);
    // Books at once, live as the count above: a paused queue keeps the new
    // value for its resume.
    const books = bookLaneWorkers(cfg.extractionBookConcurrency);
    const booksChanged = books !== bookLimit;
    bookLimit = books;
    if (
      booksChanged ||
      target !== workerIds.length ||
      (target > 0 && bookWorkerIds.length !== books)
    ) {
      const from = workerIds.length;
      const booksFrom = bookWorkerIds.length;
      await setWorkerCount(target);
      const changed = [
        from !== target ? `workers ${from} → ${target}` : null,
        booksChanged && target > 0 ? `books ${booksFrom} → ${books}` : null,
      ].filter(Boolean);
      if (changed.length > 0) {
        console.log(`[extract-queue] ${changed.join(', ')} (config change, no restart)`);
      }
    }
    const expireMin = resolveExtractionTimeBudget(cfg.extractionTimeBudgetMinutes);
    if (expireMin !== activeExpireMin) {
      const { policy: _policy, ...mutable } = EXTRACT_QUEUE_OPTIONS;
      await boss.updateQueue(EXTRACT_QUEUE, { ...mutable, expireInSeconds: expireMin * 60 });
      await boss.updateQueue(HEAVY_QUEUE, { ...mutable, expireInSeconds: expireMin * 60 });
      await boss.updateQueue(BOOK_QUEUE, { ...mutable, expireInSeconds: expireMin * 60 });
      console.log(`[extract-queue] time budget ${activeExpireMin} → ${expireMin} min`);
      activeExpireMin = expireMin;
    }
  } catch (err) {
    console.error('[extract-queue] reconcile error:', err instanceof Error ? err.message : err);
  } finally {
    reconciling = false;
  }
}

/**
 * Enqueue a node for extraction. With the queue's 'short' policy,
 * `singletonKey` collapses duplicate `node_ingested` notifies for the same
 * node while a job is still QUEUED (the coalescing the old 2s debounce gave
 * us); a notify during an ACTIVE run queues exactly one follow-up.
 * Best-effort: a failed enqueue is logged, and the boot-time
 * `drainUnextractedNodes` sweep is the safety net for anything that slips
 * through. No-op if the queue isn't started.
 */
export async function enqueueExtract(nodeId: string): Promise<void> {
  assertNoViewer('enqueueExtract');
  if (!boss || !nodeId) return;
  await boss.send(EXTRACT_QUEUE, { nodeId } satisfies ExtractJob, { singletonKey: nodeId });
}

/** Facts deferred from a read (extract/facts.ts) in a job of their own,
 *  sent by the extractor in the same job that read them: the work was
 *  asked for by that read. With no queue to send to (stopped) it throws,
 *  so the read's job fails and is tried again rather than ending with its
 *  facts lost (sendDeferredFacts). */
export async function enqueueDeferredFacts(
  nodeId: string,
  deferred: DeferredFactsOut,
): Promise<void> {
  if (!nodeId) return;
  await sendDeferredFacts(waitBoss, { nodeId }, deferred);
}

/**
 * Enqueue a run on demand of one pipeline on one file: the `pipeline_run`
 * notify's job (runtime.ts; the tool, its two routes, `pipeline_reread`
 * and its route (never an Agent), the upload's
 * `after` chain, once, when the parser was busy or unavailable
 * (model-free), and an upload's build for each Agent of the file type), and
 * nothing else sends one. Its singleton key
 * is `<pipeline>:<node>` (`:pages` after it for a person's run with page
 * asks, `pages`), so a second notify for the same file and
 * pipeline while the first waits sends no second job. A reader's run of a
 * heavy file or a book goes on to the heavy or the book lane as an extract
 * does (handleMainJob); an `after` run stays on this queue. No-op if the queue isn't started.
 */
export async function enqueuePipelineRun(
  nodeId: string,
  pipelineId: string,
  pages?: true,
): Promise<void> {
  assertNoViewer('enqueuePipelineRun');
  if (!boss || !nodeId || !pipelineId) return;
  // A registry read that fails sends the run as before: tried once.
  const modelFree =
    !!activeOwnerId &&
    (await runAsksNoModel(activeOwnerId, pipelineId, pages === true).catch(() => false));
  const job = {
    nodeId,
    run: pipelineId,
    ...(pages ? { pages } : {}),
    ...(modelFree ? { modelFree: true as const } : {}),
  } satisfies ExtractJob;
  await boss.send(EXTRACT_QUEUE, job, sendOptionsOf(job));
}

/**
 * Enqueue an archive's extraction: the `archive_extract` notify's job
 * (runtime.ts), sent only after a person's ask (@mantle/files
 * archive-extract.ts startArchiveExtract), and nothing else sends one. Its
 * singleton key is `archive:<node>`, so a second notify while the first
 * waits sends no second job; the job itself runs only for a queued stamp.
 * It goes on to the heavy lane (handleMainJob). No-op if the queue isn't
 * started.
 */
export async function enqueueArchiveExtract(nodeId: string): Promise<void> {
  assertNoViewer('enqueueArchiveExtract');
  if (!boss || !nodeId) return;
  const job = { nodeId, archive: true } satisfies ExtractJob;
  await boss.send(EXTRACT_QUEUE, job, sendOptionsOf(job));
}

/**
 * An admin saved provider settings or pressed "Try again" (the
 * `provider_recover` NOTIFY, runtime.ts): probe open alerts and recover a
 * waiting backlog now, not on the next 30 s tick. Bounded by the circuit's
 * own gaps (provider-circuit.ts).
 */
export function requestProviderRecovery(trigger: 'config' | 'admin'): void {
  if (!circuit) return;
  circuit.requestRecovery(trigger);
  void reconcileWithConfig();
}

/** Gracefully stop the boss (lets in-flight jobs finish). */
export async function stopExtractQueue(): Promise<void> {
  if (reconcileTimer) clearInterval(reconcileTimer);
  reconcileTimer = null;
  workerIds.length = 0;
  heavyWorkerIds.length = 0;
  bookWorkerIds.length = 0;
  circuit = null;
  routesFingerprint = null;
  if (!boss) return;
  const b = boss;
  boss = null;
  try {
    await b.stop({ graceful: true });
  } catch (err) {
    console.error('[extract-queue] stop error:', err instanceof Error ? err.message : err);
  } finally {
    waitBoss = null;
  }
}
