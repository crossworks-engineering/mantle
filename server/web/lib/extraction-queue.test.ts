/**
 * The Activity column's queue reader (lib/extraction-queue.ts
 * makeActivityQueueCache): the counts with the busy rule's answer, one read
 * shared for the TTL, and null (not a throw) when the counts cannot be
 * read. The counts' own SQL is held by extraction-queue.db.test.ts.
 */
import { describe, expect, it, vi } from 'vitest';
import { EXTRACT_BUSY_JOBS, type ExtractionQueueCounts } from '@mantle/db';
import { ACTIVITY_QUEUE_TTL_MS, makeActivityQueueCache } from './extraction-queue';

const counts = (over: Partial<ExtractionQueueCounts> = {}): ExtractionQueueCounts => ({
  running: 2,
  waiting: 7,
  retrying: 1,
  doneLast10Min: 30,
  deadLettered: 0,
  ...over,
});

describe('makeActivityQueueCache', () => {
  it('gives the counts and the busy rule: more than EXTRACT_BUSY_JOBS waiting or retrying', async () => {
    const quiet = makeActivityQueueCache(async () => counts());
    expect(await quiet()).toEqual({ ...counts(), busy: false });

    const atTheLine = makeActivityQueueCache(async () =>
      counts({ waiting: EXTRACT_BUSY_JOBS - 1, retrying: 1 }),
    );
    expect((await atTheLine())?.busy).toBe(false);

    const over = makeActivityQueueCache(async () =>
      counts({ waiting: EXTRACT_BUSY_JOBS, retrying: 1 }),
    );
    expect((await over())?.busy).toBe(true);
  });

  it('serves one read for the TTL, to every caller', async () => {
    let t = 0;
    const read = vi.fn(async () => counts());
    const get = makeActivityQueueCache(read, () => t);
    await Promise.all([get(), get(), get()]);
    t += ACTIVITY_QUEUE_TTL_MS - 1;
    await get();
    expect(read).toHaveBeenCalledTimes(1);
    t += 2;
    await get();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('a read that does not answer gives null: the lists are not held up', async () => {
    vi.useFakeTimers();
    try {
      const get = makeActivityQueueCache(() => new Promise<ExtractionQueueCounts>(() => {}));
      const answer = get();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await answer).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a read still running at the next TTL is not started again', async () => {
    vi.useFakeTimers();
    try {
      let t = 0;
      let answer: (c: ExtractionQueueCounts) => void = () => {};
      const read = vi.fn(
        () =>
          new Promise<ExtractionQueueCounts>((resolve) => {
            answer = resolve;
          }),
      );
      const get = makeActivityQueueCache(read, () => t);
      const first = get();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await first).toBeNull();
      t += ACTIVITY_QUEUE_TTL_MS + 1;
      const second = get();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await second).toBeNull();
      expect(read).toHaveBeenCalledTimes(1);
      // It answers at last: the next TTL reads again, and gets the counts.
      answer(counts());
      await vi.advanceTimersByTimeAsync(0);
      t += ACTIVITY_QUEUE_TTL_MS + 1;
      read.mockImplementation(async () => counts({ waiting: 9 }));
      expect((await get())?.waiting).toBe(9);
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a read that fails gives null, shared as long, then reads again', async () => {
    let t = 0;
    const read = vi.fn(async (): Promise<ExtractionQueueCounts> => {
      throw new Error('relation "pgboss.job" does not exist');
    });
    const get = makeActivityQueueCache(read, () => t);
    expect(await get()).toBeNull();
    expect(await get()).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
    t += ACTIVITY_QUEUE_TTL_MS + 1;
    expect(await get()).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  });
});
