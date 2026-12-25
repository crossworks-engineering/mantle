/**
 * The provider is the cap (owner decision 2026-11-19): an Agent's run that
 * stopped at the provider's "not now" or at the day cap is a wait, and the
 * queue sends the same work again later, never to the dead letters.
 *  - runWaitOf (pipeline-run.ts): which stops are waits, and when a run held
 *    at the day cap is due (the window's room, never sooner than its gap);
 *    a cap of 0 is no wait (the operator's "no Agent may ask");
 *  - waitAgain (extract-queue.ts): the same job, with its wait, sent with a
 *    growing gap; a run keeps its key and its "no retry" of anything else.
 *    A wait is only a wait: nothing is counted (a try again takes the paid
 *    answers kept before it, @mantle/db answer-cache.ts); it carries its
 *    chain's `from` for that cache.
 *  - "desktop first" (owner, 2026-12-19): a run that stopped for a desktop
 *    agent waits its quiet hours, from now, or on its try after the wait
 *    from the last desktop answer; "desktop only" looks again once a day. Its job
 *    has a key of its own (a desktop agent's run goes now) and carries
 *    `desktopDue`, so its try may pay (desktopQuietOver).
 */
import { describe, expect, it } from 'vitest';
import { runWaitOf, DAY_CAP_MIN_GAP_MS, type PipelineRunResult } from './pipeline-run';
import { desktopQuietOver } from './pipeline-ask';
import { enqueueDeferredFacts, waitAgain } from '../extract-queue';
import { PROVIDER_WAIT_MAX_GAP_MS } from '@mantle/std';

const asked = (stopped?: string): PipelineRunResult => ({
  status: 'asked',
  rows: 3,
  made: 1,
  reused: 2,
  warnings: [],
  ...(stopped !== undefined ? { stopped } : {}),
});

const NOW = new Date('2026-11-19T12:00:00Z');

describe('runWaitOf', () => {
  const deps = (free: Date | null, cap = 20_000) => ({
    dayCap: () => cap,
    freeAt: async () => free,
    now: () => NOW,
  });

  it('a provider stop is a wait for the provider, with its reason', async () => {
    for (const reason of ['rate_limit', 'quota', 'overloaded'] as const) {
      expect(await runWaitOf('o', asked(`provider_${reason}`), deps(null))).toEqual({
        for: 'provider',
        reason,
      });
    }
  });

  it('a day cap stop waits for the room the window gives', async () => {
    const free = new Date(NOW.getTime() + 3 * 3_600_000);
    expect(await runWaitOf('o', asked('day_cap'), deps(free))).toEqual({
      for: 'day_cap',
      until: free,
    });
  });

  it('never sooner than its gap: each try is a parser job', async () => {
    expect(await runWaitOf('o', asked('day_cap'), deps(NOW))).toEqual({
      for: 'day_cap',
      until: new Date(NOW.getTime() + DAY_CAP_MIN_GAP_MS),
    });
  });

  it('a cap of 0 (no Agent may ask) is no wait: the run stops as before', async () => {
    expect(await runWaitOf('o', asked('day_cap'), deps(null, 0))).toBeNull();
  });

  it('every other result is no wait', async () => {
    for (const stopped of [undefined, 'off', 'no_llm_work', 'no_worker', 'failed', 'cap']) {
      expect(await runWaitOf('o', asked(stopped), deps(NOW))).toBeNull();
    }
    expect(await runWaitOf('o', { status: 'failed' }, deps(NOW))).toBeNull();
    expect(await runWaitOf('o', { status: 'skipped', reason: 'gone' }, deps(NOW))).toBeNull();
  });
});

describe('runWaitOf: a desktop wait', () => {
  const HOUR = 3_600_000;
  const deps = (hours: number | null, last: Date | null | 'unknown' = null) => ({
    now: () => NOW,
    desktopHours: async () => hours,
    lastDesktopAnswer: async () => last,
  });
  const run = (desktopDue = false) => ({ pipelineId: 'pdf-sheet-read', desktopDue });

  it('a first stop waits the quiet hours from now', async () => {
    expect(await runWaitOf('o', asked('desktop'), deps(3), run())).toEqual({
      for: 'desktop',
      until: new Date(NOW.getTime() + 3 * HOUR),
    });
  });

  it('a try after the wait, held by a newer desktop answer, waits them from that answer', async () => {
    const last = new Date(NOW.getTime() - HOUR);
    expect(await runWaitOf('o', asked('desktop'), deps(3, last), run(true))).toEqual({
      for: 'desktop',
      until: new Date(last.getTime() + 3 * HOUR),
    });
  });

  it('"desktop only" looks again once a day, so the queue still names the file', async () => {
    expect(await runWaitOf('o', asked('desktop'), deps(null), run())).toEqual({
      for: 'desktop',
      until: new Date(NOW.getTime() + 24 * HOUR),
    });
    expect(await runWaitOf('o', asked('desktop'), deps(null), run(true))).toEqual({
      for: 'desktop',
      until: new Date(NOW.getTime() + 24 * HOUR),
    });
  });

  it('"desktop only" waits its day from now, also when the last desktop answer is old', async () => {
    const last = new Date(NOW.getTime() - 30 * HOUR);
    expect(await runWaitOf('o', asked('desktop'), deps(null, last), run(true))).toEqual({
      for: 'desktop',
      until: new Date(NOW.getTime() + 24 * HOUR),
    });
  });

  it('with no pipeline named, a desktop stop is no wait', async () => {
    expect(await runWaitOf('o', asked('desktop'), deps(3))).toBeNull();
  });
});

describe('desktopQuietOver', () => {
  const HOUR = 3_600_000;
  const d = (last: Date | null | 'unknown') => ({
    now: () => NOW,
    lastDesktopAnswer: async () => last,
  });

  it('pays only on a try after the wait, once the hours passed with no desktop answer', async () => {
    expect(await desktopQuietOver(3, true, d(null))).toBe(true);
    expect(await desktopQuietOver(3, true, d(new Date(NOW.getTime() - 4 * HOUR)))).toBe(true);
    expect(await desktopQuietOver(3, true, d(new Date(NOW.getTime() - 2 * HOUR)))).toBe(false);
  });

  it('never on a first run, never for "desktop only", never when the last answer cannot be read', async () => {
    expect(await desktopQuietOver(3, false, d(null))).toBe(false);
    expect(await desktopQuietOver(null, true, d(null))).toBe(false);
    expect(await desktopQuietOver(3, true, d('unknown'))).toBe(false);
  });
});

describe('waitAgain', () => {
  const sent0 = (until: Date) => ({
    nodeId: 'n3',
    run: 'pdf-sheet-read',
    desktopDue: true as const,
    wait: { for: 'desktop' as const, waits: 0, until: until.toISOString() },
  });
  const sent: { data: Record<string, unknown>; opts: Record<string, unknown> }[] = [];
  const send = async (data: unknown, opts: Record<string, unknown>) => {
    sent.push({ data: data as Record<string, unknown>, opts });
  };
  const at = NOW.getTime();

  it('a read the provider refused: the same job, a minute later, with its wait', async () => {
    sent.length = 0;
    const due = await waitAgain(
      send,
      { nodeId: 'n1' },
      { for: 'provider', provider: { reason: 'rate_limit' } },
      at,
    );
    expect(due).toEqual(new Date(at + 60_000));
    expect(sent[0]!.data).toEqual({
      nodeId: 'n1',
      wait: { for: 'provider', reason: 'rate_limit', waits: 0, until: due.toISOString() },
    });
    expect(sent[0]!.opts).toMatchObject({ singletonKey: 'n1', startAfter: due });
    expect(sent[0]!.opts.retryLimit).toBeUndefined();
  });

  it('it waits again: the gap doubles', async () => {
    sent.length = 0;
    const due = await waitAgain(
      send,
      {
        nodeId: 'n1',
        wait: { for: 'provider', reason: 'quota', waits: 2, until: NOW.toISOString() },
      },
      { for: 'provider', provider: { reason: 'quota' } },
      at,
    );
    expect(due).toEqual(new Date(at + 8 * 60_000));
    expect((sent[0]!.data.wait as { waits: number }).waits).toBe(3);
  });

  it("the wait carries its chain's from, for the answer cache of its try again", async () => {
    sent.length = 0;
    const from = new Date(at - 60_000).toISOString();
    await waitAgain(
      send,
      { nodeId: 'n1' },
      { for: 'provider', provider: { reason: 'rate_limit' } },
      at,
      { from },
    );
    expect(sent[0]!.data.wait).toMatchObject({ waits: 0, from });
  });

  it("an Agent's run at the day cap: its key, no retry of its own, due when the cap has room", async () => {
    sent.length = 0;
    const until = new Date(at + 5 * 3_600_000);
    const due = await waitAgain(
      send,
      { nodeId: 'n2', run: 'pdf-page-read' },
      { for: 'day_cap', until },
      at,
    );
    expect(due).toEqual(until);
    expect(sent[0]!.data).toMatchObject({
      nodeId: 'n2',
      run: 'pdf-page-read',
      wait: { for: 'day_cap', waits: 0 },
    });
    expect(sent[0]!.opts).toMatchObject({
      singletonKey: 'pdf-page-read:n2',
      retryLimit: 0,
      startAfter: until,
    });
  });

  it('a run that waits for a desktop agent: a key of its own, and its tries are due to pay', async () => {
    sent.length = 0;
    const until = new Date(at + 3 * 3_600_000);
    const due = await waitAgain(
      send,
      { nodeId: 'n3', run: 'pdf-sheet-read' },
      { for: 'desktop', until },
      at,
    );
    expect(due).toEqual(until);
    expect(sent[0]!.data).toMatchObject({
      nodeId: 'n3',
      run: 'pdf-sheet-read',
      desktopDue: true,
      wait: { for: 'desktop', waits: 0, since: new Date(at).toISOString() },
    });
    expect(sent[0]!.opts).toMatchObject({
      singletonKey: 'pdf-sheet-read:n3:desktop',
      retryLimit: 0,
      startAfter: until,
    });
    // A second desktop wait keeps when the run first waited (oldest first).
    const first = sent[0]!.data;
    sent.length = 0;
    await waitAgain(send, first as never, { for: 'desktop', until }, at + 3_600_000);
    expect(sent[0]!.data).toMatchObject({ wait: { since: new Date(at).toISOString() } });
    // A later wait of the same run (the day cap) keeps the mark.
    sent.length = 0;
    await waitAgain(send, sent0(until), { for: 'day_cap', until }, at);
    expect(sent[0]!.data).toMatchObject({ desktopDue: true, wait: { for: 'day_cap' } });
    expect(sent[0]!.opts).toMatchObject({ singletonKey: 'pdf-sheet-read:n3' });
  });

  it('deferred facts keep their own key', async () => {
    sent.length = 0;
    await waitAgain(
      send,
      { nodeId: 'n3', facts: { at: 'x', candidates: [] } },
      { for: 'provider', provider: { reason: 'overloaded' } },
      at,
    );
    expect(sent[0]!.opts.singletonKey).toBe('facts:n3:x');
  });

  it('a try that got work done starts the gaps over', async () => {
    sent.length = 0;
    const due = await waitAgain(
      send,
      {
        nodeId: 'n1',
        run: 'pdf-page-read',
        wait: { for: 'provider', reason: 'rate_limit', waits: 7, until: NOW.toISOString() },
      },
      { for: 'provider', provider: { reason: 'rate_limit' } },
      at,
      { progressed: true },
    );
    expect(due).toEqual(new Date(at + 60_000));
    expect((sent[0]!.data.wait as { waits: number }).waits).toBe(0);
  });

  it('a wait is only a wait: any waits in turn carry no count, and the gap grows to hourly, forever', async () => {
    sent.length = 0;
    let job: Parameters<typeof waitAgain>[1] = { nodeId: 'n4' };
    const reasons = ['rate_limit', 'overloaded', 'quota'] as const;
    for (let i = 0; i < 40; i += 1) {
      const due = await waitAgain(
        send,
        job,
        { for: 'provider', provider: { reason: reasons[i % 3]! } },
        at,
      );
      job = sent.at(-1)!.data as typeof job;
      // Nothing but the wait itself on the job: no count to bound it.
      expect(Object.keys(job.wait!).sort()).toEqual(['for', 'reason', 'until', 'waits']);
      expect(sent.at(-1)!.opts.retryLimit).toBeUndefined();
      expect(due.getTime() - at).toBeLessThanOrEqual(PROVIDER_WAIT_MAX_GAP_MS);
    }
    expect(sent).toHaveLength(40);
    expect(new Date(job.wait!.until).getTime() - at).toBe(PROVIDER_WAIT_MAX_GAP_MS);
  });
});

describe('enqueueDeferredFacts', () => {
  it('with no queue to send to (stopped), it throws: the read is tried again, its facts never lost', async () => {
    const deferred = { facts: { at: NOW.toISOString(), candidates: [] } };
    await expect(enqueueDeferredFacts('n6', deferred)).rejects.toThrow(/not running/);
    await expect(
      enqueueDeferredFacts('n6', { ...deferred, wait: { reason: 'rate_limit' } }),
    ).rejects.toThrow(/not running/);
  });
});
