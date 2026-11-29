/**
 * `upsertExternalEvent` and the insert race.
 *
 * The function reads then writes: SELECT the event node for (owner, account,
 * uid), UPDATE it if found, INSERT if not. Calendar sync is exactly the
 * workload that runs that concurrently — a scheduled sync overlapping a manual
 * one, or a retried job — so both callers can miss the row and both insert.
 * Until migration 0155 there was no constraint to stop them, and the result was
 * permanent: the same meeting twice in the calendar, embedded twice, answering
 * twice in retrieval, with an upstream feed that still holds exactly one.
 *
 * The index makes the second insert impossible. What these tests cover is the
 * half the index cannot do on its own — that losing the race produces the RIGHT
 * ANSWER rather than a failed sync, and that a retry which still cannot find
 * the row is reported instead of spun on.
 *
 * The db is stubbed at the three shapes this function uses (select chain,
 * update chain, insert chain); the branching, the merge and the retry are real.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Every row the db hands back carries these; rowOf() calls toISOString. */
const stamps = {
  createdAt: new Date('2026-09-01T00:00:00Z'),
  updatedAt: new Date('2026-09-01T00:00:00Z'),
};

const h = vi.hoisted(() => ({
  /** Rows each SELECT returns, in call order; falls back to `selectRows` once
   *  drained. A QUEUE rather than a per-test mockImplementation because
   *  `clearAllMocks` clears CALLS, not implementations — a replaced select
   *  leaked into the two tests after it and quietly made them pass the wrong
   *  branch. */
  selectQueue: [] as unknown[][],
  /** Rows a SELECT returns once the queue is drained. */
  selectRows: [] as unknown[],
  /** Rows the next INSERT ... ON CONFLICT DO NOTHING returns; [] = it lost. */
  insertRows: [] as unknown[],
  updates: [] as Record<string, unknown>[],
  inserted: [] as Record<string, unknown>[],
  conflictClauses: 0,
  /** markContentChanged's calls: the item and the fields it was told of. */
  marked: [] as Array<{ id: string; type: string; fields: readonly string[] }>,
}));

vi.mock('@mantle/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mantle/db')>();
  const db: Record<string, unknown> = {
    ...actual.db,
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(db)),
    // The keep_updated_at setting of a cut-only write.
    execute: vi.fn(async () => []),
    select: vi.fn(() => ({
      from: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      limit: vi.fn(async () => (h.selectQueue.length ? h.selectQueue.shift()! : h.selectRows)),
    })),
    update: vi.fn(() => ({
      set: vi.fn((patch: Record<string, unknown>) => {
        h.updates.push(patch);
        return {
          where: vi.fn(() => ({
            returning: async () => [
              { ...stamps, id: 'existing', data: patch.data, title: patch.title, tags: [] },
            ],
          })),
        };
      }),
    })),
    insert: vi.fn(() => ({
      values: vi.fn((row: Record<string, unknown>) => {
        // Every call also runs ensureRoot, which inserts the `branch` node for
        // the events root under its own conflict clause. Ignore it here or it
        // doubles every count these tests are about.
        const isEventsRoot = row.type === 'branch';
        if (!isEventsRoot) h.inserted.push(row);
        return {
          onConflictDoNothing: vi.fn(() => {
            if (!isEventsRoot) h.conflictClauses++;
            return { returning: async () => h.insertRows };
          }),
        };
      }),
    })),
  };
  // The heads helpers open a real transaction; here they hand the stub over
  // as `tx` and run once.
  const viaStub = async (...args: unknown[]) =>
    (args[args.length - 1] as (tx: unknown) => Promise<unknown>)(db);
  return {
    ...actual,
    db,
    withDeadlockRetry: vi.fn((run: () => Promise<unknown>) => run()),
    withNodeInsertHeads: vi.fn(viaStub),
    withNodeDeleteHeads: vi.fn(viaStub),
    // The reset and its announcement (A10 #7): recorded here; what they do
    // on a real database is server/web/server/a10-content-changed.db.test.ts.
    markContentChanged: vi.fn(
      async (_tx: unknown, node: { id: string; type: string }, fields: readonly string[]) => {
        h.marked.push({ id: node.id, type: node.type, fields });
        return null;
      },
    ),
  };
});
import { upsertExternalEvent } from './events';

const INPUT = {
  externalAccountId: 'acct-1',
  externalUid: 'uid-abc',
  externalSource: 'ics',
  title: 'Standup',
  startsAt: '2026-09-10T09:00:00.000Z',
};

/** A stored node as the SELECT returns it. */
const stored = (over: Record<string, unknown> = {}) => ({
  ...stamps,
  id: 'existing',
  ownerId: 'o1',
  type: 'event',
  title: 'Standup',
  tags: [],
  data: {
    // `body` is always written on insert (description ?? ''), so a fixture
    // without it reads as a content change and no-op detection never fires.
    body: '',
    starts_at: '2026-09-10T09:00:00.000Z',
    external_uid: 'uid-abc',
    external_account_id: 'acct-1',
    external_source: 'ics',
  },
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  h.selectQueue.length = 0;
  h.selectRows = [];
  h.insertRows = [
    { ...stamps, id: 'fresh', ownerId: 'o1', type: 'event', title: 'Standup', data: {}, tags: [] },
  ];
  h.updates.length = 0;
  h.inserted.length = 0;
  h.conflictClauses = 0;
  h.marked.length = 0;
});

describe('upsertExternalEvent', () => {
  it('inserts under a conflict clause, so a concurrent insert cannot duplicate', async () => {
    await upsertExternalEvent('o1', INPUT);
    // Without this the unique index turns a lost race into a failed sync.
    expect(h.conflictClauses).toBe(1);
    expect(h.inserted[0]).toMatchObject({ ownerId: 'o1', type: 'event', title: 'Standup' });
  });

  it('LOST RACE: re-runs once and takes the update path on the winner’s row', async () => {
    // First pass: nothing found, insert returns nothing (the other sync won).
    // Second pass: the SELECT now sees their row, with content that differs.
    h.insertRows = [];
    h.selectQueue.push([], [stored({ title: 'Old title' })]);

    const res = await upsertExternalEvent('o1', INPUT);
    // One insert attempt, then the retry resolved through UPDATE — not a throw,
    // and not a second insert.
    expect(h.inserted).toHaveLength(1);
    expect(h.updates).toHaveLength(1);
    expect(res.title).toBe('Standup');
    // The update path owns the announcement, because ON CONFLICT DO NOTHING
    // fires no insert trigger.
    expect(h.marked).toEqual([{ id: 'existing', type: 'event', fields: ['title'] }]);
  });

  it('LOST RACE then still missing: reports rather than spinning', async () => {
    // The index says a row exists; the lookup says it does not. That is a real
    // disagreement, and looping on it would hide it forever.
    h.insertRows = [];
    await expect(upsertExternalEvent('o1', INPUT)).rejects.toThrow(
      /the unique index and the lookup disagree/,
    );
    // Exactly two attempts — the original and the one retry.
    expect(h.inserted).toHaveLength(2);
  });

  it('no-ops a re-sync that changed nothing, so a poll does not churn the memory core', async () => {
    h.selectRows = [stored()];
    await upsertExternalEvent('o1', INPUT);
    expect(h.updates).toEqual([]);
    expect(h.inserted).toEqual([]);
    expect(h.marked).toEqual([]);
  });

  it('drops stale extractor output when the content really changed', async () => {
    h.selectRows = [
      stored({ title: 'Old title', data: { ...stored().data, summary: 's', entities: ['x'] } }),
    ];
    await upsertExternalEvent('o1', INPUT);
    // The summary described the OLD event; keeping it would leave the brain
    // answering from a meeting that moved. The changed title is named to
    // markContentChanged, which drops the summary keys and the vector (an
    // event's title is 'extract' in the kind registry).
    expect(h.marked).toEqual([{ id: 'existing', type: 'event', fields: ['title'] }]);
  });

  it('a description the feed cut is said on the event (read_cut), its length kept', async () => {
    await upsertExternalEvent('o1', {
      ...INPUT,
      description: 'd'.repeat(4000),
      descriptionChars: 9000,
    });
    expect(h.inserted[0]!.data).toMatchObject({
      read_cut: { description: { what: 'characters', read: 4000, total: 9000 } },
    });
    // A description that came whole says nothing.
    await upsertExternalEvent('o1', { ...INPUT, externalUid: 'u2', description: 'short' });
    expect(h.inserted[1]!.data).not.toHaveProperty('read_cut');
  });

  it('a re-sync whose only change is the cut writes it, with no new read', async () => {
    h.selectRows = [stored({ data: { ...stored().data, body: 'd'.repeat(4000) } })];
    await upsertExternalEvent('o1', {
      ...INPUT,
      description: 'd'.repeat(4000),
      descriptionChars: 9000,
    });
    expect(h.updates).toHaveLength(1);
    expect(h.marked).toEqual([]);
    // The same cut again: nothing written.
    h.updates.length = 0;
    h.selectRows = [
      stored({
        data: {
          ...stored().data,
          body: 'd'.repeat(4000),
          read_cut: { description: { what: 'characters', read: 4000, total: 9000 } },
        },
      }),
    ];
    await upsertExternalEvent('o1', {
      ...INPUT,
      description: 'd'.repeat(4000),
      descriptionChars: 9000,
    });
    expect(h.updates).toEqual([]);
  });
});
