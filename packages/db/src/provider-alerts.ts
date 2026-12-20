/**
 * The provider-alert store (migration 0230, docs/embeddings.md "Provider
 * outages"). One row per brain and subject: the open embedding or extraction
 * failure, if any. Lives in @mantle/db so the embedder (@mantle/embeddings),
 * the extract queue (server/api) and the admin reads (@mantle/content,
 * server/web) share one set of rules.
 *
 * Every write goes through `systemDb`: an embed under a limited viewer (a
 * member's chat turn) still records the outage. Callers throttle their writes
 * (one per subject per minute), so a burst of failing jobs is a handful of
 * row updates, not one per call.
 */
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { systemDb } from './gateway/handles';
import { pgErrorCode } from './pg-error';
import { providerAlerts, type ProviderAlertRow } from './schema/provider-alerts';

/** `model_policy` (0348): a call the box policy refused (@mantle/voice
 *  model-policy.ts, docs/policy.md). `decision` (0353): the decider failing
 *  (@mantle/decisions decide.ts, docs/decisions.md). The extract circuit
 *  reads only the first two (`PROBED_SUBJECTS`). */
export type ProviderSubject = 'embedding' | 'extraction' | 'model_policy' | 'decision';
export const PROVIDER_SUBJECTS: readonly ProviderSubject[] = [
  'embedding',
  'extraction',
  'model_policy',
  'decision',
];

/** The subjects the extract circuit pauses on and probes. An alert of any
 *  other subject is shown and closed by its own writer, never probed. */
export const PROBED_SUBJECTS: readonly ProviderSubject[] = ['embedding', 'extraction'];

/** True for a subject the extract circuit probes (`PROBED_SUBJECTS`). */
export function isProbedSubject(subject: string): subject is 'embedding' | 'extraction' {
  return (PROBED_SUBJECTS as readonly string[]).includes(subject);
}

/** A transient failure (rate limit, 5xx, network) is shown only once it has
 *  lasted this long: a blip that retries fix never reaches an admin. */
export const PROVIDER_ALERT_VISIBLE_AFTER_MS = 10 * 60_000;

export interface ProviderFailure {
  code: string;
  permanent: boolean;
  /** Fixed text (PROVIDER_ERROR_REASONS), never provider text. */
  reason: string;
  provider?: string | null;
  model?: string | null;
}

export type { ProviderAlertRow };

/**
 * Record one failure. Opens the row (or starts a resolved one over) or adds
 * to the open one. An open PERMANENT reason is kept when a transient error
 * follows it: a network blip during a no-credits outage must not hide the
 * reason an admin has to act on.
 */
export async function recordProviderFailure(
  ownerId: string,
  subject: ProviderSubject,
  f: ProviderFailure,
  now: Date = new Date(),
): Promise<ProviderAlertRow | null> {
  const visibleCutoff = new Date(now.getTime() - PROVIDER_ALERT_VISIBLE_AFTER_MS);
  const open = sql`${providerAlerts.resolvedAt} IS NULL`;
  const keepOld = sql`(${open} AND ${providerAlerts.permanent} AND NOT excluded.permanent)`;
  const [row] = await systemDb
    .insert(providerAlerts)
    .values({
      ownerId,
      subject,
      code: f.code,
      permanent: f.permanent,
      reason: f.reason,
      provider: f.provider ?? null,
      model: f.model ?? null,
      failingSince: now,
      lastErrorAt: now,
      errorCount: 1,
      visible: f.permanent,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [providerAlerts.ownerId, providerAlerts.subject],
      set: {
        code: sql`CASE WHEN ${keepOld} THEN ${providerAlerts.code} ELSE excluded.code END`,
        reason: sql`CASE WHEN ${keepOld} THEN ${providerAlerts.reason} ELSE excluded.reason END`,
        provider: sql`CASE WHEN ${keepOld} THEN ${providerAlerts.provider} ELSE excluded.provider END`,
        model: sql`CASE WHEN ${keepOld} THEN ${providerAlerts.model} ELSE excluded.model END`,
        permanent: sql`${keepOld} OR excluded.permanent`,
        failingSince: sql`CASE WHEN ${open} THEN ${providerAlerts.failingSince} ELSE excluded.failing_since END`,
        errorCount: sql`CASE WHEN ${open} THEN ${providerAlerts.errorCount} + 1 ELSE 1 END`,
        paused: sql`CASE WHEN ${open} THEN ${providerAlerts.paused} ELSE false END`,
        nextProbeAt: sql`CASE WHEN ${open} THEN ${providerAlerts.nextProbeAt} ELSE NULL END`,
        probeAttempts: sql`CASE WHEN ${open} THEN ${providerAlerts.probeAttempts} ELSE 0 END`,
        lastProbeAt: sql`CASE WHEN ${open} THEN ${providerAlerts.lastProbeAt} ELSE NULL END`,
        visible: sql`${keepOld} OR excluded.permanent
          OR (${open} AND ${providerAlerts.failingSince} <= ${visibleCutoff.toISOString()}::timestamptz)`,
        lastErrorAt: sql`excluded.last_error_at`,
        resolvedAt: sql`NULL`,
        updatedAt: sql`excluded.updated_at`,
      },
    })
    .returning();
  return row ?? null;
}

/** A call worked: close the open alert. True when this closed one. */
export async function resolveProviderAlert(
  ownerId: string,
  subject: ProviderSubject,
  now: Date = new Date(),
): Promise<boolean> {
  const rows = await systemDb
    .update(providerAlerts)
    .set({ resolvedAt: now, paused: false, nextProbeAt: null, updatedAt: now })
    .where(
      and(
        eq(providerAlerts.ownerId, ownerId),
        eq(providerAlerts.subject, subject),
        isNull(providerAlerts.resolvedAt),
      ),
    )
    .returning({ subject: providerAlerts.subject });
  return rows.length > 0;
}

/** The extract queue paused (or resumed) for this open alert, and when to
 *  probe next. Pausing also shows it: the queue only pauses for a confirmed
 *  permanent error. */
export async function setProviderAlertPaused(
  ownerId: string,
  subject: ProviderSubject,
  paused: boolean,
  nextProbeAt: Date | null,
  now: Date = new Date(),
): Promise<void> {
  await systemDb
    .update(providerAlerts)
    .set({ paused, nextProbeAt, updatedAt: now, ...(paused ? { visible: true } : {}) })
    .where(
      and(
        eq(providerAlerts.ownerId, ownerId),
        eq(providerAlerts.subject, subject),
        isNull(providerAlerts.resolvedAt),
      ),
    );
}

/** A probe failed: count it and set the next one. */
export async function recordProviderProbeFailure(
  ownerId: string,
  subject: ProviderSubject,
  nextProbeAt: Date,
  now: Date = new Date(),
): Promise<void> {
  await systemDb
    .update(providerAlerts)
    .set({
      probeAttempts: sql`${providerAlerts.probeAttempts} + 1`,
      lastProbeAt: now,
      nextProbeAt,
      updatedAt: now,
    })
    .where(
      and(
        eq(providerAlerts.ownerId, ownerId),
        eq(providerAlerts.subject, subject),
        isNull(providerAlerts.resolvedAt),
      ),
    );
}

/** An admin's "Try again" or a key save: every open alert that is shown or
 *  holds the queue paused probes on the agent's next tick (within 30 s).
 *  Returns how many rows it touched. A blip (open, not yet shown, not
 *  paused) is left alone and not counted: the agent never probes one
 *  (retries handle it), and counting it would let a key saved during a
 *  blip send the recover NOTIFY, a probe and a dead-letter
 *  re-drive. Only the probed subjects: nothing probes a `model_policy` or
 *  `decision` row, so a probe time on one would only promise a retry that
 *  never comes. */
export async function requestProviderProbeNow(
  ownerId: string,
  now: Date = new Date(),
): Promise<number> {
  const rows = await systemDb
    .update(providerAlerts)
    .set({ nextProbeAt: now, updatedAt: now })
    .where(
      and(
        eq(providerAlerts.ownerId, ownerId),
        inArray(providerAlerts.subject, [...PROBED_SUBJECTS]),
        isNull(providerAlerts.resolvedAt),
        or(eq(providerAlerts.visible, true), eq(providerAlerts.paused, true)),
      ),
    )
    .returning({ subject: providerAlerts.subject });
  return rows.length;
}

/** Every alert row of the brain, open or resolved. */
export async function listProviderAlerts(ownerId: string): Promise<ProviderAlertRow[]> {
  return systemDb.select().from(providerAlerts).where(eq(providerAlerts.ownerId, ownerId));
}

/** One subject's row, open or resolved (a resolved row is the record of
 *  the last failure), or null when it never failed. */
export async function getProviderAlert(
  ownerId: string,
  subject: ProviderSubject,
): Promise<ProviderAlertRow | null> {
  // At most one row per subject, so the brain's few rows are read as one.
  return (await listProviderAlerts(ownerId)).find((r) => r.subject === subject) ?? null;
}

/** The open alerts. */
export async function listOpenProviderAlerts(ownerId: string): Promise<ProviderAlertRow[]> {
  return systemDb
    .select()
    .from(providerAlerts)
    .where(and(eq(providerAlerts.ownerId, ownerId), isNull(providerAlerts.resolvedAt)));
}

/** What an admin sees: open and visible. */
export function isAlertShown(row: Pick<ProviderAlertRow, 'visible' | 'resolvedAt'>): boolean {
  return row.visible && row.resolvedAt === null;
}

/**
 * Extract jobs that wait for the provider: queued, retrying, running and
 * dead-lettered. Null when pg-boss has no schema yet (a fresh brain before
 * the agent first started).
 */
export async function countExtractBacklog(): Promise<number | null> {
  try {
    const rows = (await systemDb.execute(sql`
      SELECT count(*)::int AS n FROM pgboss.job
      WHERE (name IN ('mantle.extract', 'mantle.extract.heavy', 'mantle.extract.book')
             AND state IN ('created', 'retry', 'active'))
         OR (name = 'mantle.extract.dead' AND state = 'created')`)) as unknown as Array<{
      n: number;
    }>;
    return rows[0]?.n ?? 0;
  } catch {
    return null;
  }
}

/*
 * The extractor's queue as counts, and the one busy rule of a start on
 * demand: GET /api/embedding/extraction and box_status
 * (server/web/lib/extraction-queue.ts) and pipeline_run
 * (packages/tools/src/pipeline-run.ts) read the job table through here
 * only. The busy rule is the one of scripts/box-maintain.sh ("Not into a
 * busy box"): more than EXTRACT_BUSY_JOBS jobs waiting (created or retry).
 * A run held for a desktop agent (data.wait.for 'desktop', start_after
 * ahead) is no work: it waits up to a day and is not counted, or a desktop
 * batch of more than 50 files would block every run on the box, the
 * desktop answers' own runs too. Change the two together. A drawing's or a
 * book's job is completed on the main queue when it is sent on to its lane, with the output
 * `{ lane: 'heavy' }` or `{ lane: 'book' }`: that hop is not a finished
 * extraction, so "done" leaves it out.
 */

/** More extract jobs waiting than this, and the box is busy: a start on
 *  demand sends nothing. The same number as scripts/box-maintain.sh. */
export const EXTRACT_BUSY_JOBS = 50;

export type ExtractionQueueCounts = {
  running: number;
  waiting: number;
  retrying: number;
  doneLast10Min: number;
  deadLettered: number;
};

type QueueRow = {
  running: number;
  waiting: number;
  retrying: number;
  done_10m: number;
  dead: number;
};

/** The counts of the three lanes' queues and the dead letters. */
export async function extractionQueueCounts(): Promise<ExtractionQueueCounts> {
  const rows = (await systemDb.execute(sql`
      SELECT
        count(*) FILTER (WHERE name IN ('mantle.extract', 'mantle.extract.heavy', 'mantle.extract.book')
                           AND state = 'active')::int AS running,
        count(*) FILTER (WHERE name IN ('mantle.extract', 'mantle.extract.heavy', 'mantle.extract.book')
                           AND state = 'created'
                           AND NOT coalesce(data->'wait'->>'for' = 'desktop' AND start_after > now(), false))::int AS waiting,
        count(*) FILTER (WHERE name IN ('mantle.extract', 'mantle.extract.heavy', 'mantle.extract.book')
                           AND state = 'retry')::int AS retrying,
        count(*) FILTER (WHERE name IN ('mantle.extract', 'mantle.extract.heavy', 'mantle.extract.book')
                           AND state = 'completed'
                           AND completed_on > now() - interval '10 minutes'
                           AND coalesce(output->>'lane', '') NOT IN ('heavy', 'book'))::int AS done_10m,
        count(*) FILTER (WHERE name = 'mantle.extract.dead' AND state = 'created')::int AS dead
      FROM pgboss.job
      WHERE name IN ('mantle.extract', 'mantle.extract.heavy', 'mantle.extract.book', 'mantle.extract.dead')`)) as unknown as QueueRow[];
  const q = rows[0];
  return {
    running: q?.running ?? 0,
    waiting: q?.waiting ?? 0,
    retrying: q?.retrying ?? 0,
    doneLast10Min: q?.done_10m ?? 0,
    deadLettered: q?.dead ?? 0,
  };
}

/** The counts, or null where pg-boss has no schema or job table yet (a
 *  fresh brain, a test database): what the extraction settings (GET
 *  /api/embedding/extraction, extraction_get) show. Any other answer of the
 *  database (a refused grant, a bad query) is thrown: a fault to see. */
export async function extractionQueueCountsOrNull(): Promise<ExtractionQueueCounts | null> {
  try {
    return await extractionQueueCounts();
  } catch (err) {
    const code = pgErrorCode(err);
    if (code === '42P01' || code === '3F000') return null;
    throw err;
  }
}

/** An extract job for a file, as a file's status shows it: waiting
 *  (created or retry) or running (active). */
/** The one read of pg-boss's job table for a file's jobs (the system
 *  pool: pg-boss's tables are no scoped data). */
function readExtractJobs(q: ReturnType<typeof sql>): Promise<unknown> {
  return systemDb.execute(q);
}

/** An extract job of a file: `queued`, `running`, or `waiting`: sent again
 *  after the model provider's "not now" or the Agents' day cap, and held
 *  until it is due (the extract queue's point 7; extractJobWaitOf says
 *  why). */
export type ExtractJobState = 'queued' | 'running' | 'waiting';

/**
 * The extract jobs (every lane) waiting or running for these node ids: ONE
 * read for a whole list, never one per row (a file's status in Files,
 * docs/files.md "Status and processing"). The ids are rows the caller's
 * scope already read: this answers only for them. Running wins over
 * queued, and queued over waiting (a job of the file that is not held). An
 * archive's extraction is no read of the file: its state is on the
 * archive's own stamp (data.archive_extract), not here. An empty map when
 * pg-boss has no schema or job table yet (a fresh brain) or no database is
 * reached; any other database error is thrown. `reads`: only a read of the
 * file counts, not an Agent's run nor deferred facts (the recovery drain:
 * a node whose only job is one of those still needs its read).
 */
export async function extractJobsFor(
  ids: readonly string[],
  opts: { reads?: boolean } = {},
): Promise<Map<string, ExtractJobState>> {
  return (await readFileJobs(ids, opts)).jobs;
}

/** The jobs of a list of files (extractJobsFor), and `dead`: the files
 *  whose read spent its retries and lies in the dead letters with no job
 *  of the file left in a lane. Nothing reads such a file again by itself
 *  until the dead letters are driven again (an api start, a provider that
 *  recovers), so its status must not say "waiting". */
export type FileJobs = { jobs: Map<string, ExtractJobState>; dead: Set<string> };

/**
 * extractJobsFor with the dead letters, in the same ONE read (a file's
 * status: withFileStatus in @mantle/files). A dead-lettered run on demand,
 * archive extraction or deferred facts is no read of the file: only a read
 * counts. The same empty answer and the same thrown errors as
 * extractJobsFor.
 */
export async function fileJobsFor(ids: readonly string[]): Promise<FileJobs> {
  return readFileJobs(ids, { dead: true });
}

async function readFileJobs(
  ids: readonly string[],
  opts: { reads?: boolean; dead?: boolean },
): Promise<FileJobs> {
  const out: FileJobs = { jobs: new Map(), dead: new Set() };
  if (ids.length === 0) return out;
  const lane = sql`name IN ('mantle.extract', 'mantle.extract.heavy', 'mantle.extract.book')`;
  try {
    const rows = (await readExtractJobs(sql`
      SELECT data->>'nodeId' AS id,
             coalesce(bool_or(state = 'active') FILTER (WHERE ${lane}), false) AS running,
             coalesce(bool_and(state = 'created' AND data ? 'wait' AND start_after > now())
               FILTER (WHERE ${lane}), false) AS waiting,
             bool_and(name = 'mantle.extract.dead') AS dead
      FROM pgboss.job
      WHERE ((${lane} AND state IN ('created', 'retry', 'active')
              ${opts.reads ? sql`AND NOT data ? 'run' AND NOT data ? 'facts'` : sql``})
             ${
               opts.dead
                 ? sql`OR (name = 'mantle.extract.dead' AND state = 'created'
                           AND NOT data ? 'run' AND NOT data ? 'facts')`
                 : sql``
             })
        AND data->>'nodeId' = any(string_to_array(${ids.join(',')}, ','))
        AND NOT coalesce(data ? 'archive', false)
      GROUP BY 1`)) as unknown as Array<{
      id: string;
      running: boolean;
      waiting: boolean;
      dead: boolean;
    }>;
    for (const r of rows) {
      if (r.dead) out.dead.add(r.id);
      else out.jobs.set(r.id, r.running ? 'running' : r.waiting ? 'waiting' : 'queued');
    }
  } catch (err) {
    // No pg-boss schema or job table yet (a fresh brain), or no database
    // reached at all (no SQLSTATE): nothing is queued. Any other answer of
    // the database (a refused grant, a bad query) is thrown, as
    // extractionQueueCounts throws: a fault to see, not an empty queue.
    const code = pgErrorCode(err);
    if (code !== null && code !== '42P01' && code !== '3F000') throw err;
  }
  return out;
}

/** An Agent's run that waits for a desktop agent: its file, the Agent,
 *  when it began this wait, and when the box tries it again (it pays then
 *  when "desktop first" and its quiet time passed). */
export type DesktopWaitingRun = {
  fileId: string;
  pipeline: string;
  since: string;
  until: string;
};

/**
 * The Agents' runs that wait for a desktop agent (the extract queue's
 * `desktop` wait), oldest first (when the run first stopped for a desktop
 * agent: the wait's `since`, else pg-boss `created_on`), at most `limit`.
 * ONE read
 * of pg-boss's job table, on the system pool: the caller shows only the
 * files its own scope reads. Empty when pg-boss has no schema yet; any
 * other database error is thrown.
 */
export async function desktopWaitingRuns(limit: number): Promise<DesktopWaitingRun[]> {
  try {
    const rows = (await readExtractJobs(sql`
      SELECT file_id, run, since, until FROM (
        SELECT DISTINCT ON (data->>'nodeId', data->>'run')
               data->>'nodeId' AS file_id, data->>'run' AS run,
               COALESCE((data->'wait'->>'since')::timestamptz, created_on) AS since,
               start_after AS until
        FROM pgboss.job
        WHERE name IN ('mantle.extract', 'mantle.extract.heavy', 'mantle.extract.book')
          AND state = 'created' AND data->'wait'->>'for' = 'desktop'
          AND data ? 'run'
        ORDER BY data->>'nodeId', data->>'run', created_on
      ) w
      ORDER BY since
      LIMIT ${Math.max(0, Math.floor(limit))}`)) as unknown as Array<{
      file_id: string;
      run: string;
      since: Date | string;
      until: Date | string;
    }>;
    return rows
      .map((r) => ({
        fileId: r.file_id,
        pipeline: r.run,
        since: new Date(r.since).toISOString(),
        until: new Date(r.until).toISOString(),
      }))
      .sort((a, b) => a.since.localeCompare(b.since));
  } catch (err) {
    const code = pgErrorCode(err);
    if (code === '42P01' || code === '3F000') return [];
    throw err;
  }
}

/** Why a file's job waits (the extract queue's point 7): the model
 *  provider's "not now" and its reason, the Agents' day cap of paid asks,
 *  or a desktop agent ("desktop first": the quiet time); the pipeline when it is an Agent's run; and when it is tried
 *  again. */
export type ExtractJobWait = {
  for: 'provider' | 'day_cap' | 'desktop';
  reason?: 'rate_limit' | 'quota' | 'overloaded';
  run?: string;
  until: string;
};

/**
 * The wait of one file's job, or null when none of its jobs waits. One
 * read, for one id the caller's scope already read (the Details panel).
 * Null too when pg-boss has no schema yet; any other database error is
 * thrown, as extractJobsFor throws.
 */
export async function extractJobWaitOf(id: string): Promise<ExtractJobWait | null> {
  try {
    const rows = (await readExtractJobs(sql`
      SELECT data->'wait'->>'for' AS for, data->'wait'->>'reason' AS reason,
             data->>'run' AS run, start_after AS until
      FROM pgboss.job
      WHERE name IN ('mantle.extract', 'mantle.extract.heavy', 'mantle.extract.book')
        AND state = 'created' AND data ? 'wait' AND start_after > now()
        AND data->>'nodeId' = ${id}
      ORDER BY start_after
      LIMIT 1`)) as unknown as Array<{
      for: string | null;
      reason: string | null;
      run: string | null;
      until: Date | string;
    }>;
    const r = rows[0];
    if (!r || (r.for !== 'provider' && r.for !== 'day_cap' && r.for !== 'desktop')) return null;
    const reason =
      r.reason === 'rate_limit' || r.reason === 'quota' || r.reason === 'overloaded'
        ? r.reason
        : undefined;
    return {
      for: r.for,
      ...(reason ? { reason } : {}),
      ...(r.run ? { run: r.run } : {}),
      until: new Date(r.until).toISOString(),
    };
  } catch (err) {
    const code = pgErrorCode(err);
    if (code !== null && code !== '42P01' && code !== '3F000') throw err;
    return null;
  }
}

/** Whether the extract queue is busy: more than EXTRACT_BUSY_JOBS jobs
 *  waiting or retrying (scripts/box-maintain.sh holds the same rule). A
 *  count that cannot be read (no pg-boss schema yet on a fresh brain)
 *  decides nothing, as in the shell. */
export async function extractQueueBusy(): Promise<boolean> {
  try {
    return extractQueueBusyOf(await extractionQueueCounts());
  } catch {
    return false;
  }
}

/** The busy rule on counts already read (the Activity column's `queue`
 *  block): the one rule, with no second read. */
export function extractQueueBusyOf(
  c: Pick<ExtractionQueueCounts, 'waiting' | 'retrying'>,
): boolean {
  return c.waiting + c.retrying > EXTRACT_BUSY_JOBS;
}

/** Jobs in the extract dead-letter queue: whether a config change has a
 *  backlog to recover. A run on demand (data with `run`) or an archive's
 *  extraction (`archive`) is no backlog: neither is ever re-driven. 0 when
 *  pg-boss has no schema yet. */
export async function countDeadLetteredExtracts(): Promise<number> {
  try {
    const rows = (await systemDb.execute(sql`
      SELECT count(*)::int AS n FROM pgboss.job
      WHERE name = 'mantle.extract.dead' AND state = 'created'
        AND NOT coalesce(data ? 'run', false) AND NOT coalesce(data ? 'archive', false)`)) as unknown as Array<{
      n: number;
    }>;
    return rows[0]?.n ?? 0;
  } catch {
    return 0;
  }
}
