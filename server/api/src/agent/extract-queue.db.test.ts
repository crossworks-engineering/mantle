/**
 * The extract queue's three lanes on a real pg-boss (extract-queue.ts,
 * extract-lanes.ts), the extractor itself stubbed:
 *  - a drawing sent to `mantle.extract` is sent on to `mantle.extract.heavy`
 *    and extracted there, once; the main queue's job is completed with the
 *    output `{ lane: 'heavy' }`, which the queue counts leave out of "done";
 *  - a document is extracted on the main queue and never reaches the heavy
 *    one;
 *  - heavy files run one at a time, and a document sent after a batch of
 *    drawings does not wait for them;
 *  - the ceiling is in the path: on a box set to one extraction at a time, a
 *    document waits for the drawing that runs, and runs when it ends;
 *  - a book (a PDF of 10 MB or more) hops to `mantle.extract.book` and holds
 *    no place of the light and heavy ceiling: while it runs, a drawing and a
 *    document both run and end, on a box set to one extraction at a time;
 *  - a wait is only a wait: a read the provider holds many times in a row
 *    is sent again as a wait each time (nothing counted), never into the
 *    retries or the dead letters, and ends once the provider answers.
 *  - but a try whose paid answer could not be kept sends no wait: it takes
 *    pg-boss's bounded retries, so a broken cache never loops paid tries.
 *  - books at once is the saved setting (embedding_config, 0393), read live
 *    by the reconcile: at 2, two books run together.
 *  - the three lanes carry a heartbeat: a job whose process died (active,
 *    its stamp gone stale) is failed and run again, long before its expiry;
 *    a running job is stamped each quarter of the heartbeat.
 *  - no read loops the runner (extract-read-stops.ts): a read of a file's
 *    bytes is counted on the node while it runs and taken out when it ends,
 *    with `updated_at` kept; a file whose read the process died in three
 *    times is not read again: its job ends, the node says
 *    `read_stopped_runner` and the boot drain leaves it; two reads cut off
 *    before run one after the other.
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test server/api/src/agent/extract-queue.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// The drawing readers and tools are Enterprise Edition code (switch `cad`,
// LICENSE-EE.md): on for this file, before any module reads the switch.
vi.hoisted(() => {
  process.env.MANTLE_EDITION_FEATURES = 'cad=on';
});

const URL = process.env.MANTLE_TEST_DATABASE_URL;

/** The stubbed extractor: it records each run, and a run of a node in
 *  `held` waits until the test lets it go. */
const runs = vi.hoisted(() => ({
  started: [] as string[],
  ended: [] as string[],
  heavyAtOnce: 0,
  heavyMost: 0,
  heavy: new Set<string>(),
  release: new Map<string, () => void>(),
  held: new Set<string>(),
  /** How many tries of a node meet the provider's "not now", in turn. */
  waits: new Map<string, number>(),
  /** Nodes whose try pays for an answer the cache cannot keep, then waits. */
  keepFails: new Set<string>(),
  /** Nodes whose paid answer the caller cannot use: its first try waits. */
  unaccepted: new Set<string>(),
  /** What each try of such a node found kept ('kept' or 'none'). */
  found: new Map<string, string[]>(),
}));
vi.mock('./extractor.js', async () => {
  const { ProviderWaitError } = await import('@mantle/std');
  return {
    extractNode: vi.fn(async (nodeId: string) => {
      runs.started.push(nodeId);
      if (runs.keepFails.has(nodeId)) {
        // A paid answer the table refuses (its key check), then the
        // provider's "not now" to the next call.
        const { keepAnswer } = await import('@mantle/db/answer-cache');
        await keepAnswer('vision', 'not-a-key', { text: 'paid' }, true);
        throw new ProviderWaitError({ reason: 'rate_limit' }, 'vision');
      }
      if (runs.unaccepted.has(nodeId)) {
        // The extractor's reply, paid and kept but not one it can use (no
        // JSON); the first try then meets the provider's "not now".
        const { answerKey, keepAnswer, keptAnswer } = await import('@mantle/db/answer-cache');
        const key = answerKey('extractor', [nodeId]);
        const kept = await keptAnswer(key);
        const found = runs.found.get(nodeId) ?? [];
        found.push(kept ? 'kept' : 'none');
        runs.found.set(nodeId, found);
        if (!kept) await keepAnswer('extractor', key, { text: 'no JSON here' }, false);
        if (found.length === 1) throw new ProviderWaitError({ reason: 'rate_limit' }, 'extractor');
        runs.ended.push(nodeId);
        return;
      }
      const left = runs.waits.get(nodeId) ?? 0;
      if (left > 0) {
        runs.waits.set(nodeId, left - 1);
        throw new ProviderWaitError({ reason: 'rate_limit' }, 'scan_reader');
      }
      const isHeavy = runs.heavy.has(nodeId);
      if (isHeavy) runs.heavyMost = Math.max(runs.heavyMost, ++runs.heavyAtOnce);
      if (runs.held.has(nodeId)) {
        await new Promise<void>((resolve) => runs.release.set(nodeId, resolve));
      }
      if (isHeavy) runs.heavyAtOnce--;
      runs.ended.push(nodeId);
    }),
  };
});
// No provider is asked: the circuit's probes are not part of this test.
vi.mock('./extract/model.js', () => ({ probeExtractionModel: vi.fn(async () => {}) }));

async function until(what: string, ok: () => boolean | Promise<boolean>, ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await ok()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`timed out: ${what}`);
}

describe.skipIf(!URL)('the extract queue: a heavy lane for drawings', () => {
  type Ts = typeof import('@mantle/db/test-support');
  let scratch: Awaited<ReturnType<Ts['createMigratedScratchDatabase']>> | undefined;
  let su: ReturnType<Ts['superuserClient']>;
  let m: typeof import('@mantle/db');
  let q: typeof import('./extract-queue');
  let owner = '';

  const file = async (name: string): Promise<string> => {
    const id = randomUUID();
    await su`insert into nodes (id, owner_id, type, title, path, data)
      values (${id}, ${owner}, 'file', ${name}, 'files', ${JSON.stringify({ filename: name })}::jsonb)`;
    return id;
  };
  const pdfOf = async (name: string, sizeBytes: number): Promise<string> => {
    const id = randomUUID();
    // Built in SQL: a JSON text bound as a parameter lands as one jsonb
    // string, with no keys to read.
    await su`insert into nodes (id, owner_id, type, title, path, data)
      values (${id}, ${owner}, 'file', ${name}, 'files',
              jsonb_build_object('filename', ${name}::text, 'size_bytes', ${sizeBytes}::bigint))`;
    return id;
  };
  /** A file with bytes (a sha256): its reads are counted. `stops`: the
   *  reads of these bytes the process died in before. */
  const fileWithBytes = async (name: string, stops = 0): Promise<string> => {
    const id = randomUUID();
    const sha = id.replace(/-/g, '').padEnd(64, '0');
    await su`insert into nodes (id, owner_id, type, title, path, data)
      values (${id}, ${owner}, 'file', ${name}, 'files',
              jsonb_build_object('filename', ${name}::text, 'sha256', ${sha}::text))`;
    const { readBegins } = await import('./extract/parser-failures');
    for (let i = 0; i < stops; i += 1) {
      await m.runAsSystem('queue:extract', () => readBegins(id, owner));
    }
    return id;
  };
  const stopsOf = async (nodeId: string) =>
    (
      await su<{ n: number | null; updated_at: Date; skipped: string | null }[]>`
        select (data->'parser_failures'->('runner:' || (data->>'sha256'))->>'n')::int as n,
               updated_at, data->'extract_skipped'->>'reason' as skipped
        from nodes where id = ${nodeId}`
    )[0]!;
  const jobs = (nodeId: string) =>
    su<{ name: string; state: string; lane: string | null }[]>`
      select name, state, output->>'lane' as lane from pgboss.job
      where data->>'nodeId' = ${nodeId} order by created_on`;

  beforeAll(async () => {
    const ts = await import('@mantle/db/test-support');
    scratch = await ts.createMigratedScratchDatabase(URL!);
    process.env.DATABASE_URL = scratch.url;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    // Two main workers, as a box has by default.
    process.env.EXTRACT_CONCURRENCY = '2';
    su = ts.superuserClient(scratch.url);
    owner = await ts.ensureTestAnchor(su);
    m = await import('@mantle/db');
    q = await import('./extract-queue');
    await m.runAsSystem('test:extract-queue', () => q.startExtractQueue(scratch!.url, owner));
  }, 180_000);

  afterAll(async () => {
    for (const release of runs.release.values()) release();
    await q?.stopExtractQueue();
    await m?.closeDb();
    await su?.end();
    await scratch?.drop();
  }, 60_000);

  it('a drawing hops to the heavy lane and is extracted there once; a document stays on the main queue', async () => {
    const dwg = await file('P-101.dwg');
    const pdf = await file('report.pdf');
    runs.heavy.add(dwg);
    await q.enqueueExtract(dwg);
    await q.enqueueExtract(pdf);
    await until('both extracted', () => runs.ended.includes(dwg) && runs.ended.includes(pdf));
    await until('the jobs are completed', async () =>
      [...(await jobs(dwg)), ...(await jobs(pdf))].every((j) => j.state === 'completed'),
    );

    expect(runs.started.filter((id) => id === dwg)).toHaveLength(1);
    expect(runs.started.filter((id) => id === pdf)).toHaveLength(1);
    expect(await jobs(dwg)).toEqual([
      { name: 'mantle.extract', state: 'completed', lane: 'heavy' },
      { name: 'mantle.extract.heavy', state: 'completed', lane: null },
    ]);
    expect(await jobs(pdf)).toEqual([{ name: 'mantle.extract', state: 'completed', lane: null }]);
  }, 90_000);

  it('heavy files run one at a time, and a document does not wait behind them', async () => {
    const drawings = await Promise.all(['a.dwg', 'b.dgn', 'c.dxf', 'd.dwf'].map(file));
    for (const id of drawings) {
      runs.heavy.add(id);
      runs.held.add(id);
    }
    for (const id of drawings) await q.enqueueExtract(id);
    await until('the first drawing runs', () => drawings.some((id) => runs.started.includes(id)));

    // Every drawing is queued or running, and a document sent now is done
    // while the first drawing still holds the lane.
    const doc = await file('minutes.docx');
    await q.enqueueExtract(doc);
    await until('the document is extracted', () => runs.ended.includes(doc));
    expect(drawings.filter((id) => runs.started.includes(id))).toHaveLength(1);
    expect(drawings.filter((id) => runs.ended.includes(id))).toHaveLength(0);

    // Let them go, one after the other: never two at once.
    for (let i = 0; i < drawings.length; i++) {
      await until(`drawing ${i + 1} holds the lane`, () => runs.release.size > 0);
      const [id, release] = [...runs.release.entries()][0]!;
      runs.release.delete(id);
      release();
      await until(`drawing ${i + 1} ends`, () => runs.ended.includes(id));
    }
    expect(drawings.every((id) => runs.ended.includes(id))).toBe(true);
    expect(runs.heavyMost).toBe(1);
  }, 120_000);

  it('a box set to one extraction at a time: a document waits for the drawing that runs', async () => {
    // The queue again, as a box with the setting at 1 starts it.
    await q.stopExtractQueue();
    process.env.EXTRACT_CONCURRENCY = '1';
    await m.runAsSystem('test:extract-queue', () => q.startExtractQueue(scratch!.url, owner));

    const dwg = await file('one-at-a-time.dwg');
    runs.heavy.add(dwg);
    runs.held.add(dwg);
    await q.enqueueExtract(dwg);
    await until('the drawing holds the only place', () => runs.release.has(dwg));

    const doc = await file('waits.docx');
    await q.enqueueExtract(doc);
    // The main worker has taken the document's job (it is active) and waits
    // for a place: the extractor has not been called for it.
    await until('the document job is active', async () =>
      (await jobs(doc)).some((j) => j.name === 'mantle.extract' && j.state === 'active'),
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(runs.started).not.toContain(doc);

    runs.release.get(dwg)!();
    runs.release.delete(dwg);
    await until('the document runs once the drawing ends', () => runs.ended.includes(doc));
    expect(runs.ended.indexOf(dwg)).toBeLessThan(runs.started.lastIndexOf(doc));
  }, 120_000);

  it('a book takes its own lane, and a drawing and a document run while it holds it', async () => {
    // The box is still set to one extraction at a time (the test above).
    const book = await pdfOf('manual.pdf', 20 * 1024 * 1024);
    runs.held.add(book);
    await q.enqueueExtract(book);
    await until('the book holds its lane', () => runs.release.has(book));
    expect((await jobs(book)).map((j) => [j.name, j.lane])).toEqual([
      ['mantle.extract', 'book'],
      ['mantle.extract.book', null],
    ]);

    // A drawing in the heavy lane and a document on the main queue: both
    // run and end while the book still runs.
    const dwg = await file('beside-the-book.dwg');
    const doc = await file('beside-the-book.docx');
    runs.heavy.add(dwg);
    await q.enqueueExtract(dwg);
    await q.enqueueExtract(doc);
    await until('the drawing and the document end', () =>
      [dwg, doc].every((id) => runs.ended.includes(id)),
    );
    expect(runs.ended).not.toContain(book);
    expect((await jobs(dwg)).map((j) => j.name)).toEqual([
      'mantle.extract',
      'mantle.extract.heavy',
    ]);

    // A second book waits for the first: one book at a time by default.
    const book2 = await pdfOf('second.pdf', 30 * 1024 * 1024);
    runs.held.add(book2);
    await q.enqueueExtract(book2);
    await until('the second book is in the book lane', async () =>
      (await jobs(book2)).some((j) => j.name === 'mantle.extract.book'),
    );
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(runs.started).not.toContain(book2);

    runs.release.get(book)!();
    runs.release.delete(book);
    await until('the second book runs once the first ends', () => runs.release.has(book2));
    runs.release.get(book2)!();
    runs.release.delete(book2);
    await until('the second book ends', () => runs.ended.includes(book2));
    // The hop of a book is not a finished extraction. pg-boss marks the
    // last job done a moment after its read ends: the counts are read then
    // (read at once, a busy database gave 1 running).
    await until('no job runs or waits', async () => {
      const counts = await m.extractionQueueCounts();
      return counts.running + counts.waiting === 0;
    });
  }, 120_000);
  it('a wait never dead-letters: eight waits in turn are each sent again as a wait, and the read ends', async () => {
    const pdf = await file('scan-held-long.pdf');
    const WAITS = 8;
    runs.waits.set(pdf, WAITS);
    const main = () =>
      su<{ state: string; waits: number | null; from: string | null; keys: string[] | null }[]>`
        select state, (data->'wait'->>'waits')::int as waits, data->'wait'->>'from' as from,
               (select array_agg(k order by k) from jsonb_object_keys(data->'wait') k) as keys
        from pgboss.job
        where data->>'nodeId' = ${pdf} and name = 'mantle.extract' order by created_on`;
    await q.enqueueExtract(pdf);
    for (let sent = 1; sent <= WAITS; sent += 1) {
      await until(`wait ${sent} is sent`, async () => (await main()).length === sent + 1);
      // Due now, not after the wait's gap.
      await su`update pgboss.job set start_after = now()
        where data->>'nodeId' = ${pdf} and state = 'created'`;
    }
    await until('the read ended', () => runs.ended.includes(pdf));
    await until('its job is done', async () => (await main()).at(-1)!.state === 'completed');
    const all = await main();
    // Each wait a new job with its wait alone on it (no count), every one
    // completed: none in the retries, none in the dead letters. Each carries
    // its chain's `from`, the first try's, unchanged.
    expect(all.map((j) => j.waits)).toEqual([null, ...Array.from({ length: WAITS }, (_, i) => i)]);
    for (const j of all.slice(1)) {
      expect(j.keys).toEqual(['for', 'from', 'reason', 'until', 'waits']);
    }
    expect(new Set(all.slice(1).map((j) => j.from)).size).toBe(1);
    expect(all.every((j) => j.state === 'completed')).toBe(true);
    const dead = await su<{ n: number }[]>`select count(*)::int as n from pgboss.job
      where data->>'nodeId' = ${pdf} and name = 'mantle.extract.dead'`;
    expect(dead[0]!.n).toBe(0);
    expect(runs.started.filter((id) => id === pdf)).toHaveLength(WAITS + 1);
  }, 120_000);

  it('a try whose paid answer was not kept sends no wait: it takes the retries', async () => {
    const pdf = await file('scan-unkept.pdf');
    runs.keepFails.add(pdf);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await q.enqueueExtract(pdf);
      await until('the try is in the retries', async () =>
        (await jobs(pdf)).some((j) => j.state === 'retry'),
      );
      // One job, in its retries: no new job sent as a wait.
      expect(await jobs(pdf)).toEqual([{ name: 'mantle.extract', state: 'retry', lane: null }]);
      expect(error.mock.calls.some((c) => String(c[0]).includes('[answer-cache]'))).toBe(true);
      // Its retry, with the cache keeping again, reads the file.
      runs.keepFails.delete(pdf);
      await su`update pgboss.job set start_after = now()
        where data->>'nodeId' = ${pdf} and state = 'retry'`;
      await until('the read ended', () => runs.ended.includes(pdf));
      await until('its job is done', async () =>
        (await jobs(pdf)).every((j) => j.state === 'completed'),
      );
      expect(await jobs(pdf)).toHaveLength(1);
    } finally {
      error.mockRestore();
    }
  }, 90_000);

  it("a wait's try again takes the answer its first try could not use; a fresh job asks again", async () => {
    const pdf = await file('scan-unaccepted.pdf');
    runs.unaccepted.add(pdf);
    try {
      await q.enqueueExtract(pdf);
      await until('the wait is sent', async () => (await jobs(pdf)).length === 2);
      await su`update pgboss.job set start_after = now()
        where data->>'nodeId' = ${pdf} and state = 'created'`;
      await until('the try again ended', () => runs.ended.includes(pdf));
      await until('its jobs are done', async () =>
        (await jobs(pdf)).every((j) => j.state === 'completed'),
      );
      // The first try paid and kept; the wait's try again took it.
      expect(runs.found.get(pdf)).toEqual(['none', 'kept']);
      // A fresh job (a person's run again) asks again.
      await q.enqueueExtract(pdf);
      await until('the fresh job ran', () => (runs.found.get(pdf)?.length ?? 0) === 3);
      expect(runs.found.get(pdf)).toEqual(['none', 'kept', 'none']);
    } finally {
      runs.unaccepted.delete(pdf);
    }
  }, 90_000);

  it('the three lanes carry the heartbeat, and the dead letters none', async () => {
    const rows = await su<{ name: string; beat: number | null }[]>`
      select name, heartbeat_seconds as beat from pgboss.queue
      where name like 'mantle.extract%' order by name`;
    const beats = Object.fromEntries(rows.map((r) => [r.name, r.beat]));
    expect(beats['mantle.extract']).toBe(q.EXTRACT_HEARTBEAT_SECONDS);
    expect(beats['mantle.extract.heavy']).toBe(q.EXTRACT_HEARTBEAT_SECONDS);
    expect(beats['mantle.extract.book']).toBe(q.EXTRACT_HEARTBEAT_SECONDS);
    expect(beats['mantle.extract.dead']).toBeNull();
  });

  it('a running job is stamped each quarter of the heartbeat, so one failed stamp fails no live job', async () => {
    const doc = await file('long-read.docx');
    runs.held.add(doc);
    await q.enqueueExtract(doc);
    await until('it runs', () => runs.release.has(doc));
    const stamp = async () => {
      const rows = await su<{ at: Date | null }[]>`select heartbeat_on as at from pgboss.job
        where data->>'nodeId' = ${doc} and name = 'mantle.extract' and state = 'active'`;
      return rows[0]?.at?.getTime() ?? 0;
    };
    const first = await stamp();
    // The next stamp comes after a quarter (30 s), well before pg-boss's
    // own half (60 s).
    await until('the next stamp', async () => (await stamp()) > first, 45_000);
    runs.release.get(doc)!();
    await until('the read ended', () => runs.ended.includes(doc));
  }, 90_000);

  it('a job whose process died is found by its heartbeat and run again, long before its expiry', async () => {
    const doc = await file('killed-mid-read.docx');
    // A job no worker of this process takes yet (it starts in an hour),
    // sent as the queue sends one, so it carries the lane's own settings.
    const { PgBoss } = await import('pg-boss');
    const client = new PgBoss({
      connectionString: scratch!.url,
      schema: 'pgboss',
      supervise: false,
      schedule: false,
      migrate: false,
    });
    await client.start();
    try {
      await client.send('mantle.extract', { nodeId: doc }, { singletonKey: doc, startAfter: 3600 });
    } finally {
      await client.stop({ graceful: false });
    }
    // What a killed process leaves: the job `active`, its last stamp long
    // ago, far inside its expiry (60 minutes).
    const left = await su`update pgboss.job
      set state = 'active', started_on = now(), start_after = now(),
          heartbeat_on = now() - interval '10 minutes'
      where data->>'nodeId' = ${doc} and name = 'mantle.extract' and state = 'created'
        and heartbeat_seconds = ${q.EXTRACT_HEARTBEAT_SECONDS}
      returning id`;
    expect(left).toHaveLength(1);
    expect(runs.started).not.toContain(doc);
    // The supervisor (each 60 s) fails it by its heartbeat: it leaves
    // `active` for its retry.
    await until(
      'the dead job left active',
      async () => (await jobs(doc)).every((j) => j.state !== 'active'),
      200_000,
    );
    // Due now, not after the retry's delay.
    await su`update pgboss.job set start_after = now()
      where data->>'nodeId' = ${doc} and state in ('retry', 'created')`;
    await until('it was read again', () => runs.ended.includes(doc));
    await until('its job is done', async () =>
      (await jobs(doc)).some((j) => j.name === 'mantle.extract' && j.state === 'completed'),
    );
    const dead = await su<{ n: number }[]>`select count(*)::int as n from pgboss.job
      where data->>'nodeId' = ${doc} and name = 'mantle.extract.dead'`;
    expect(dead[0]!.n).toBe(0);
  }, 300_000);

  it('a read is counted while it runs and taken out when it ends, with updated_at kept', async () => {
    const doc = await fileWithBytes('counted.docx');
    const before = await stopsOf(doc);
    expect(before.n).toBeNull();
    runs.held.add(doc);
    await q.enqueueExtract(doc);
    await until('the read began', () => runs.started.includes(doc));
    expect((await stopsOf(doc)).n).toBe(1);
    runs.release.get(doc)!();
    await until('its job is done', async () =>
      (await jobs(doc)).some((j) => j.name === 'mantle.extract' && j.state === 'completed'),
    );
    const after = await stopsOf(doc);
    expect(after.n).toBeNull();
    expect(after.updated_at.getTime()).toBe(before.updated_at.getTime());
  }, 60_000);

  it('a file whose read stopped the runner three times is on hold: not read again, and the drain leaves it', async () => {
    // What three lives of the runner leave: three reads begun, none ended.
    const book = await fileWithBytes('stops-the-runner.docx', 3);
    expect((await stopsOf(book)).n).toBe(3);
    // Whatever sends it again (a retry, the dead letters re-driven on a
    // start, a drain): its job ends with no read.
    for (let again = 0; again < 2; again += 1) {
      await q.enqueueExtract(book);
      await until('its job is done', async () => {
        const all = await jobs(book);
        return all.length === again + 1 && all.every((j) => j.state === 'completed');
      });
    }
    expect(runs.started).not.toContain(book);
    const held = await stopsOf(book);
    expect(held.skipped).toBe('read_stopped_runner');
    expect(held.n).toBe(3);
    // The stamp is a terminal skip: the boot drain's query leaves the file.
    const { unextractedNodeConds } = await import('@mantle/db');
    const drained = await m.runAsSystem('test:extract-queue', () =>
      m.db
        .select({ id: m.nodes.id })
        .from(m.nodes)
        .where(unextractedNodeConds(owner, new Date(Date.now() - 3_600_000))),
    );
    expect(drained.map((r) => r.id)).not.toContain(book);
    const traces = await su<{ n: number }[]>`select count(*)::int as n from traces
      where subject_id = ${book} and status = 'skipped'
        and data->>'disposition' = 'read_stopped_runner'`;
    expect(traces[0]!.n).toBe(2);
  }, 90_000);

  it('two reads cut off before run one after the other, so only the one that runs is counted', async () => {
    const [a, b] = [
      await fileWithBytes('cut-off-a.docx', 1),
      await fileWithBytes('cut-off-b.docx', 1),
    ];
    runs.held.add(a);
    runs.held.add(b);
    await q.enqueueExtract(a);
    await q.enqueueExtract(b);
    const startedOf = () => [a, b].filter((id) => runs.started.includes(id));
    await until('one of them began', () => startedOf().length === 1);
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    const [first] = startedOf();
    expect(startedOf()).toHaveLength(1);
    const second = first === a ? b : a;
    expect((await stopsOf(first!)).n).toBe(2);
    expect((await stopsOf(second)).n).toBe(1);
    runs.release.get(first!)!();
    await until('the other began', () => runs.started.includes(second));
    runs.release.get(second)!();
    await until('both ended', () => [a, b].every((id) => runs.ended.includes(id)));
    await until('both counts are out', async () =>
      (await Promise.all([a, b].map(stopsOf))).every((r) => r.n === null),
    );
  }, 90_000);

  it('books at once is a saved setting, read live: two books run together once it is 2', async () => {
    // The env value is unset (1 at a time); the saved setting wins (0393).
    await su`insert into embedding_config (owner_id, model, primary_provider)
      values (${owner}, 'embeddinggemma', 'local') on conflict (owner_id) do nothing`;
    await su`update embedding_config set extraction_book_concurrency = 2 where owner_id = ${owner}`;
    // Held to 1 to 4 by the column itself, as by the route and the tool.
    await expect(
      su`update embedding_config set extraction_book_concurrency = 5 where owner_id = ${owner}`,
    ).rejects.toMatchObject({ code: '23514' });
    // A save tells the agent at once (the provider_recover NOTIFY); the
    // reconcile it runs is the one of the 30 s tick.
    q.requestProviderRecovery('config');

    const a = await pdfOf('live-a.pdf', 20 * 1024 * 1024);
    const b = await pdfOf('live-b.pdf', 20 * 1024 * 1024);
    runs.held.add(a);
    runs.held.add(b);
    await q.enqueueExtract(a);
    await q.enqueueExtract(b);
    await until('both books run at once', () => runs.release.has(a) && runs.release.has(b), 60_000);
    for (const id of [a, b]) {
      runs.release.get(id)!();
      runs.release.delete(id);
    }
    await until('both books end', () => [a, b].every((id) => runs.ended.includes(id)));
  }, 120_000);
});
