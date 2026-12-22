/**
 * The stale-trace reapers (journey.ts abandonedTraceSql) on a real, migrated
 * Postgres: a plain trace still `running` past the longer of the extract
 * budget env and the most a saved base budget may be (12 hours), plus 15
 * minutes, is closed as abandoned: eleven hours in (past the old env + 15
 * limit) it stays running, twelve and a half hours in it is closed. A book
 * read's trace (`data.lane` 'book', the extract queue's book lane, and every
 * trace opened inside it) has the book lane's longest budget plus 15 (the
 * longer cap): two hours in, and eleven, it stays running; thirteen hours in,
 * it is closed. The owner-scoped self-heal, the all-owner sweep and the
 * corpus audit's abandoned_traces check keep the one rule. The restart close
 * (the api at boot, @mantle/tracing leftByRestartSql) takes the same write:
 * only its own kinds' running rows that started before its boot. A scratch
 * database (with a pg-boss schema: the audit's queue checks read it),
 * dropped after.
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test server/web/lib/journey-reap.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureTestAnchor } from '@mantle/db/test-support';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

describe.skipIf(!URL)('the stale-trace reapers', () => {
  let m: typeof import('@mantle/db');
  let j: typeof import('./journey');
  let scratch: { url: string; drop: () => Promise<void> } | undefined;
  let anchor = '';
  const su = async (q: ReturnType<typeof sql>) =>
    (await import('@mantle/db/test-support')).superuserExec(scratch!.url, q);

  /** A running trace started `hours` ago, of a lane or none. */
  const trace = async (hours: number, lane?: string): Promise<string> => {
    const id = randomUUID();
    await su(sql`insert into traces (id, owner_id, kind, status, started_at, data)
      values (${id}, ${anchor}, 'pipeline_run', 'running',
              now() - make_interval(mins => ${Math.round(hours * 60)}),
              ${JSON.stringify(lane ? { source: 'book', lane } : { source: 'upload' })}::jsonb)`);
    return id;
  };
  const statusOf = async (id: string) =>
    (
      (await m.systemDb.execute(
        sql`select status::text as s, error from traces where id = ${id}::uuid`,
      )) as unknown as Array<{ s: string; error: string | null }>
    )[0]!;

  beforeAll(async () => {
    scratch = await (await import('@mantle/db/test-support')).createMigratedScratchDatabase(URL!);
    process.env.DATABASE_URL = scratch.url;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key'; // as audit-read-only.db.test
    m = await import('@mantle/db');
    j = await import('./journey');
    const admin = (m.systemDb as unknown as { $client: Parameters<typeof ensureTestAnchor>[0] })
      .$client;
    anchor = await ensureTestAnchor(admin);
    const { PgBoss } = await import('pg-boss');
    const boss = new PgBoss({ connectionString: scratch.url, schema: 'pgboss' });
    await boss.start();
    await boss.stop({ graceful: false, timeout: 5_000 });
  }, 180_000);

  afterAll(async () => {
    await m?.closeDb();
    await scratch?.drop();
  });

  it('a plain trace inside the saved budget cap stays running; past the cap plus 15 it is abandoned', async () => {
    const dead = await trace(12.5);
    const live = await trace(11); // past the old env + 15 limit (75 minutes)
    const book = await trace(2, 'book');
    const fresh = await trace(0.1);
    expect((await j.listAbandonedTraces()).map((t) => t.id)).toEqual([dead]);
    expect(await m.runAsSystem('test:reap', () => j.reapAbandonedTraces(anchor))).toBe(1);
    expect(await statusOf(dead)).toMatchObject({ s: 'error' });
    expect((await statusOf(dead)).error).toMatch(/^abandoned/);
    expect(await statusOf(live)).toMatchObject({ s: 'running' });
    expect(await statusOf(book)).toMatchObject({ s: 'running' });
    expect(await statusOf(fresh)).toMatchObject({ s: 'running' });
  });

  it('a book read past the book lane budget is abandoned, by the all-owner sweep too', async () => {
    const old = await trace(13, 'book');
    const live = await trace(11, 'book');
    expect(await j.reapAbandonedTracesAllOwners()).toBe(1);
    expect(await statusOf(old)).toMatchObject({ s: 'error' });
    expect(await statusOf(live)).toMatchObject({ s: 'running' });
  });

  it('a restart closes the running rows of its own kinds that started before its boot, and no other', async () => {
    const { closeStaleTraces, leftByRestartSql, RESTART_ERROR } = await import('@mantle/tracing');
    /** A trace of `kind` and `status`, started `minutes` ago. */
    const row = async (kind: string, status: string, minutes: number): Promise<string> => {
      const id = randomUUID();
      await su(sql`insert into traces (id, owner_id, kind, status, started_at)
        values (${id}, ${anchor}, ${kind}::trace_kind, ${status}::trace_status,
                now() - make_interval(mins => ${minutes}))`);
      return id;
    };
    const left = await row('extractor_run', 'running', 20); // the stopped process's
    // photo_ingest, not pipeline_run: the tests above leave pipeline_run rows.
    const leftPic = await row('photo_ingest', 'running', 25);
    const after = await row('extractor_run', 'running', 1); // this process's, live
    const otherKind = await row('responder_turn', 'running', 20); // another process may own it
    const done = await row('extractor_run', 'success', 20);
    const bootedAt = new Date(Date.now() - 10 * 60_000);
    const closed = await m.runAsSystem('test:restart', () =>
      closeStaleTraces(
        leftByRestartSql(['extractor_run', 'photo_ingest'], bootedAt),
        RESTART_ERROR,
      ),
    );
    expect(closed).toBe(2);
    expect(await statusOf(left)).toEqual({ s: 'error', error: RESTART_ERROR });
    expect(await statusOf(leftPic)).toEqual({ s: 'error', error: RESTART_ERROR });
    expect(await statusOf(after)).toMatchObject({ s: 'running' });
    expect(await statusOf(otherKind)).toMatchObject({ s: 'running' });
    expect(await statusOf(done)).toMatchObject({ s: 'success' });
    const [f] = (await m.systemDb.execute(
      sql`select finished_at is not null as fin, duration_ms from traces where id = ${left}::uuid`,
    )) as unknown as Array<{ fin: boolean; duration_ms: number | null }>;
    expect(f).toEqual({ fin: true, duration_ms: null });
  });

  it('the corpus audit reports what the reapers reap: a plain read eleven hours in and a book read two hours in are live', async () => {
    const plain = await trace(13);
    const live = await trace(11);
    const book = await trace(2, 'book');
    const { runCorpusAudit } = await import('./integrity/audit');
    const check = (await runCorpusAudit(anchor)).checks.find((c) => c.key === 'abandoned_traces');
    expect(check?.samples.map((r) => r.id)).toEqual([plain]);
    expect(await statusOf(live)).toMatchObject({ s: 'running' });
    expect(await statusOf(book)).toMatchObject({ s: 'running' });
  });
});
