/**
 * `processFacts` — the H4 dirty-flag protocol and the cost cap.
 *
 * The per-fact classifier is stubbed here; what these tests pin is the
 * bookkeeping AROUND it, because that is where a mistake destroys data rather
 * than merely producing a worse answer:
 *
 *  - Every live fact this node produced is marked suspect before the loop and
 *    the survivors are retired after it. That is what stops a fact deleted from
 *    an edited document living on with `valid_to = NULL` forever. Lose the
 *    owner or node scoping on either statement and one node's re-extract
 *    retires the whole brain's facts.
 *  - A cost-cap break must NOT retire. The later candidates were not looked
 *    at yet, so "not re-asserted" says nothing about them; the run instead
 *    clears the suspect flag, marks `data.extract_incomplete` (facts_deferred)
 *    and DEFERS the rest to a job of their own (owner decision 2026-11-19:
 *    cost controls pace, they never drop). A provider's "not now" on a
 *    classify call defers the same way, with its wait.
 *  - A cap of 0 means UNLIMITED, not "zero budget". `?? null` alone let a
 *    configured 0 through, and since the llm_extract step has already spent
 *    money by this point, `spent >= 0` is always true — every fact would be
 *    dropped at #0.
 *  - An embed-batch failure THROWS, so the queue retries. Returning quietly
 *    meant this node's facts were never written and never would be.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  embedBatch: vi.fn(),
  chatComplete: vi.fn(),
  /** Fact rows inserted — one per candidate that reached the apply step. */
  inserts: [] as unknown[],
  cost: 0,
  /** How many of the next inserts should throw. */
  insertFails: 0,
  /** Each db.update(table) call: the patch, and the where clause. */
  updates: [] as Array<{ patch: Record<string, unknown>; where: unknown }>,
  setSkipped: vi.fn(),
  setMeta: vi.fn(),
  setOutput: vi.fn(),
  /** Rows the next `select ... limit` reads give, in order (else none). */
  selectRows: [] as unknown[][],
  /** What the extract queue was handed for later. */
  deferred: [] as Array<{ nodeId: string; out: Record<string, unknown> }>,
  resolveExtractor: vi.fn(),
}));

vi.mock('@mantle/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mantle/db')>();
  const db = {
    ...actual.db,
    update: vi.fn(() => ({
      set: vi.fn((patch: Record<string, unknown>) => {
        const rec = { patch, where: undefined as unknown };
        h.updates.push(rec);
        const where = (clause: unknown) => {
          rec.where = clause;
          return Object.assign(Promise.resolve(undefined), {
            returning: async () => [] as unknown[],
          });
        };
        return { where };
      }),
    })),
    select: vi.fn(() => ({
      from: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockReturnThis(),
      limit: vi.fn(async () => h.selectRows.shift() ?? []),
    })),
    insert: vi.fn(() => ({
      values: vi.fn(async (row: unknown) => {
        h.inserts.push(row);
        if (h.insertFails-- > 0) throw new Error('insert blew up');
        return undefined;
      }),
    })),
    execute: vi.fn(async () => []),
  };
  return {
    ...actual,
    db,
    // The heads helpers (workspaces plan U1) open their own transaction on
    // the real pool; here they run the callback on the mocked db.
    withHeads: async (_ids: unknown, _mode: unknown, fn: (tx: unknown) => unknown) => fn(db),
    withNodeInsertHeads: async (_o: unknown, _i: unknown, fn: (tx: unknown) => unknown) => fn(db),
    withNodeDeleteHeads: async (_ids: unknown, fn: (tx: unknown) => unknown) => fn(db),
    withDeadlockRetry: async (fn: () => unknown) => fn(),
  };
});
vi.mock('@mantle/embeddings', () => ({ embedBatch: h.embedBatch, embed: vi.fn() }));
vi.mock('@mantle/tracing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mantle/tracing')>();
  return {
    ...actual,
    currentTrace: () => ({ costMicroUsd: h.cost }),
    startTrace: async (_init: unknown, fn: () => Promise<unknown>) => fn(),
    step: async (_spec: unknown, fn: (handle: unknown) => Promise<unknown>) =>
      fn({ setSkipped: h.setSkipped, setMeta: h.setMeta, setOutput: h.setOutput }),
  };
});
vi.mock('./model', () => ({
  chatComplete: h.chatComplete,
  resolveExtractor: h.resolveExtractor,
}));

import { processDeferredFacts, processFacts, retireUnassertedFacts } from './facts';
import { ProviderHttpError } from '@mantle/std';

/** The queue's door, as a list. */
const DEFER = {
  defer: async (nodeId: string, out: unknown) => {
    h.deferred.push({ nodeId, out: out as Record<string, unknown> });
  },
};
import { sqlValues } from './test-support';

const NODE = { id: 'n1', ownerId: 'o1', type: 'note', title: 'T', data: {} } as never;
const WORKER = { id: 'w1', slug: 'extractor', provider: 'local', model: 'm' } as never;

const factsOf = (...contents: string[]) => ({
  summary: 's',
  entities: [],
  facts: contents.map((content) => ({ content, entities: [] })),
});

/** The patch objects written, in call order. */
const patches = () => h.updates.map((u) => u.patch);

beforeEach(() => {
  vi.clearAllMocks();
  h.updates.length = 0;
  h.inserts.length = 0;
  h.cost = 0;
  h.insertFails = 0;
  h.selectRows.length = 0;
  h.deferred.length = 0;
  h.resolveExtractor.mockResolvedValue(WORKER);
  h.embedBatch.mockResolvedValue([[0.1], [0.2], [0.3]]);
  // The near-neighbour select returns nothing, so every candidate takes the
  // ADD fast path and the classifier is never consulted. That is deliberate:
  // the classifier's own behaviour is not what these tests are about, and one
  // insert per candidate is the cleanest "this candidate was processed" signal.
  h.chatComplete.mockResolvedValue({ text: 'NOOP', model: 'm' });
});

describe('processFacts — the dirty-flag protocol', () => {
  it('marks this node’s live facts suspect, then retires the survivors', async () => {
    const tally = await processFacts(NODE, 'o1', WORKER, {}, factsOf('a', 'b') as never, new Map());
    expect(tally.ADD).toBe(2);
    // Suspect first, retire last: reverse the order and a fact re-asserted by
    // this very pass would be retired anyway.
    expect(patches()[0]).toMatchObject({ dirty: true });
    const retire = patches().find((p) => 'validTo' in p);
    expect(retire).toMatchObject({ dirty: false });
    expect(retire?.validTo).toBeInstanceOf(Date);
    expect(tally.retired).toBe(0);
  });

  it('scopes BOTH statements to this owner and this node', async () => {
    // Without these terms a single re-extract retires facts belonging to other
    // nodes — or, with the owner term gone, to other brains.
    await processFacts(NODE, 'o1', WORKER, {}, factsOf('a') as never, new Map());
    const scoped = h.updates.filter((u) => 'dirty' in u.patch);
    expect(scoped.length).toBeGreaterThanOrEqual(2);
    for (const u of scoped) {
      expect(sqlValues(u.where)).toEqual(expect.arrayContaining(['o1', 'n1']));
    }
  });

  it('clears a stale incomplete marker after a complete pass', async () => {
    await processFacts(NODE, 'o1', WORKER, {}, factsOf('a') as never, new Map());
    const cleared = h.updates.find((u) =>
      sqlValues(u.patch.data).some((v) => String(v).includes('extract_incomplete')),
    );
    expect(cleared).toBeDefined();
  });
});

describe('processFacts — the cost cap paces, it never drops', () => {
  it('stops at the cap, retires NOTHING, and DEFERS the rest to a job of their own', async () => {
    h.cost = 5_000; // already over before the first candidate
    const tally = await processFacts(
      NODE,
      'o1',
      WORKER,
      { extract_cost_cap_micro_usd: 1_000 },
      factsOf('a', 'b', 'c') as never,
      new Map(),
      DEFER,
    );
    expect(h.inserts).toEqual([]); // not one candidate was processed in this pass
    expect(tally.retired).toBe(0);
    // No validTo is written and the suspect flag stays: the later
    // candidates were not looked at yet, so "not re-asserted" proves nothing
    // until the last deferred job (which retires what is still suspect).
    expect(patches().some((p) => 'validTo' in p)).toBe(false);
    expect(patches().some((p) => p.dirty === false)).toBe(false);
    // The marker says deferred, not dropped.
    const marker = h.updates.find((u) =>
      sqlValues(u.patch.data).some((v) => String(v).includes('facts_deferred')),
    );
    expect(String(sqlValues(marker!.patch.data))).toContain('"deferred":3');
    expect(String(sqlValues(marker!.patch.data))).toContain('"why":"cost_cap"');
    // Every candidate goes to the queue, with no wait (the cap's pace).
    expect(h.deferred).toHaveLength(1);
    const out = h.deferred[0]!.out as {
      facts: { candidates: { content: string }[] };
      wait?: unknown;
    };
    expect(out.facts.candidates.map((c) => c.content)).toEqual(['a', 'b', 'c']);
    expect(out.wait).toBeUndefined();
    expect(tally.deferred?.facts.candidates).toHaveLength(3);
    expect(h.setSkipped).toHaveBeenCalledWith('facts_deferred');
    expect(h.setMeta).toHaveBeenCalledWith(expect.objectContaining({ dropped: 0, deferred: 3 }));
  });

  it('treats a cap of 0 as UNLIMITED, not as zero budget', async () => {
    // The `?? null` trap: a configured 0 survived, and since money has already
    // been spent by this point `spent >= 0` is always true, so every fact was
    // dropped at #0.
    h.cost = 5_000;
    const tally = await processFacts(
      NODE,
      'o1',
      WORKER,
      { extract_cost_cap_micro_usd: 0 },
      factsOf('a', 'b') as never,
      new Map(),
    );
    expect(h.inserts).toHaveLength(2);
    expect(tally.ADD).toBe(2);
    expect(h.setSkipped).not.toHaveBeenCalled();
  });
});

describe('processFacts: the job time paces, it never drops', () => {
  it('past its time share it applies the first candidate, then DEFERS the rest', async () => {
    // The job started long ago: its time share has passed. A pass always
    // applies one candidate.
    const tally = await processFacts(
      NODE,
      'o1',
      WORKER,
      {},
      factsOf('a', 'b', 'c') as never,
      new Map(),
      { ...DEFER, startedAt: 0 },
    );
    expect(h.inserts).toHaveLength(1);
    expect(tally.retired).toBe(0);
    const marker = h.updates.find((u) =>
      sqlValues(u.patch.data).some((v) => String(v).includes('facts_deferred')),
    );
    expect(String(sqlValues(marker!.patch.data))).toContain('"why":"time"');
    expect(String(sqlValues(marker!.patch.data))).toContain('"deferred":2');
    const out = h.deferred[0]!.out as { facts: { candidates: { content: string }[] } };
    expect(out.facts.candidates.map((c) => c.content)).toEqual(['b', 'c']);
    expect(h.setMeta).toHaveBeenCalledWith(
      expect.objectContaining({ fact_time_share: 0.25, dropped: 0, deferred: 2 }),
    );
  });

  it('a job that just started applies every candidate', async () => {
    const tally = await processFacts(
      NODE,
      'o1',
      WORKER,
      {},
      factsOf('a', 'b', 'c') as never,
      new Map(),
      { ...DEFER, startedAt: Date.now() },
    );
    expect(h.inserts).toHaveLength(3);
    expect(h.deferred).toHaveLength(0);
    expect(tally.ADD).toBe(3);
  });
});

describe('processFacts: a window of a long text that gave no answer', () => {
  it('marks no fact suspect (and clears an old mark), so nothing can retire them', async () => {
    await processFacts(
      NODE,
      'o1',
      WORKER,
      {},
      { ...factsOf('a'), partsFailed: 1 } as never,
      new Map(),
      DEFER,
    );
    expect(h.inserts).toHaveLength(1);
    expect(patches()[0]).toEqual({ dirty: false });
    expect(patches().some((p) => p.dirty === true)).toBe(false);
  });

  it('the same when the pass defers: the last deferred job finds nothing marked', async () => {
    await processFacts(
      NODE,
      'o1',
      WORKER,
      {},
      { ...factsOf('a', 'b', 'c'), partsFailed: 1 } as never,
      new Map(),
      { ...DEFER, startedAt: 0 },
    );
    expect(h.deferred).toHaveLength(1);
    expect(patches()[0]).toEqual({ dirty: false });
    expect(patches().some((p) => p.dirty === true)).toBe(false);
  });

  it('a read whose windows all answered marks the facts suspect, as before', async () => {
    await processFacts(NODE, 'o1', WORKER, {}, factsOf('a') as never, new Map(), DEFER);
    expect(patches()[0]).toEqual({ dirty: true });
  });
});

describe('processFacts — failures', () => {
  it('THROWS when the embed batch fails, so the queue retries', async () => {
    h.embedBatch.mockRejectedValue(new Error('embedder offline'));
    await expect(
      processFacts(NODE, 'o1', WORKER, {}, factsOf('a') as never, new Map()),
    ).rejects.toThrow(/fact embed batch failed/);
    // Nothing was marked suspect: a partial pass must not leave the node's
    // facts flagged with no run to clear them.
    expect(h.updates).toEqual([]);
  });

  it('keeps going when ONE candidate fails to apply', async () => {
    h.insertFails = 1;
    const tally = await processFacts(NODE, 'o1', WORKER, {}, factsOf('a', 'b') as never, new Map());
    // One bad fact must not cost the node its whole extraction — and the pass
    // still counts as COMPLETE, so the retire sweep runs.
    expect(tally.ADD).toBe(1);
    expect(h.inserts).toHaveLength(2);
    expect(patches().some((p) => 'validTo' in p)).toBe(true);
  });
});

describe('retireUnassertedFacts — an edit that leaves no facts', () => {
  it('retires this node’s live facts, scoped to this owner and node', async () => {
    await retireUnassertedFacts('o1', 'n1');
    const retire = h.updates.find((u) => 'validTo' in u.patch);
    expect(retire?.patch).toMatchObject({ dirty: false });
    expect(retire?.patch.validTo).toBeInstanceOf(Date);
    expect(sqlValues(retire?.where)).toEqual(expect.arrayContaining(['o1', 'n1']));
  });
  it('clears a stale incomplete marker: the pass is complete', async () => {
    await retireUnassertedFacts('o1', 'n1');
    const cleared = h.updates.find((u) =>
      sqlValues(u.patch.data).some((v) => String(v).includes('extract_incomplete')),
    );
    expect(cleared).toBeDefined();
  });
});

describe('the provider says "not now" to a classify call', () => {
  it('defers the rest WITH the wait; the facts before it stay applied', async () => {
    // A near neighbour, so the classifier is asked (no ADD fast path).
    let calls = 0;
    const { db } = await import('@mantle/db');
    vi.mocked(db.select).mockImplementation(
      () =>
        ({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          orderBy: vi.fn().mockReturnThis(),
          limit: vi.fn(async () => [{ id: 'f9', content: 'near', dist: 0.1 }]),
        }) as never,
    );
    h.chatComplete.mockImplementation(async () => {
      calls++;
      if (calls === 2) {
        throw new Error('The model provider answered with an error.', {
          cause: new ProviderHttpError({ provider: 'openrouter', status: 429, body: 'slow' }),
        });
      }
      return { text: '{"decision":"ADD"}', model: 'm' };
    });
    const tally = await processFacts(
      NODE,
      'o1',
      WORKER,
      {},
      factsOf('a', 'b', 'c') as never,
      new Map(),
      DEFER,
    );
    expect(tally.ADD).toBe(1);
    const out = h.deferred[0]!.out as {
      facts: { candidates: { content: string }[] };
      wait?: { reason: string };
    };
    expect(out.facts.candidates.map((c) => c.content)).toEqual(['b', 'c']);
    expect(out.wait?.reason).toBe('rate_limit');
    expect(patches().some((p) => 'validTo' in p)).toBe(false);
    vi.mocked(db.select).mockReset();
  });
});

describe('processDeferredFacts — the job of the facts left for later', () => {
  const JOB = {
    at: '2026-11-19T10:00:00.000Z',
    candidates: [
      { content: 'a', kind: 'factual' as const, confidence: 0.9, entityId: null },
      { content: 'b', kind: 'factual' as const, confidence: 0.9, entityId: 'e1' },
    ],
  };
  const ALLOWED = { llmAllowed: async () => true };
  const nodeWith = (at: string) => ({
    ...(NODE as object),
    data: { extract_incomplete: { reason: 'facts_deferred', at } },
  });

  it('applies every candidate, retires what the read never re-asserted, clears the marker', async () => {
    h.selectRows.push([nodeWith(JOB.at)]);
    const out = await processDeferredFacts('n1', 'o1', JOB, ALLOWED);
    expect(out).toEqual({ applied: 2 });
    expect(h.inserts).toHaveLength(2);
    const cleared = h.updates.find((u) =>
      sqlValues(u.patch.data).some((v) => String(v).includes('extract_incomplete')),
    );
    expect(cleared).toBeDefined();
    // H4 across the jobs: the last one retires the still-suspect facts,
    // scoped to this owner and node.
    const retire = h.updates.find((u) => 'validTo' in u.patch);
    expect(retire?.patch).toMatchObject({ dirty: false });
    expect(sqlValues(retire?.where)).toEqual(expect.arrayContaining(['o1', 'n1']));
  });

  it('no model work allowed now, or facts off: nothing is classified, the marker stays', async () => {
    h.selectRows.push([nodeWith(JOB.at)]);
    expect(await processDeferredFacts('n1', 'o1', JOB, { llmAllowed: async () => false })).toEqual({
      applied: 0,
    });
    h.selectRows.push([nodeWith(JOB.at)]);
    h.resolveExtractor.mockResolvedValue({
      ...(WORKER as object),
      params: { extract_facts: false },
    });
    expect(await processDeferredFacts('n1', 'o1', JOB, ALLOWED)).toEqual({ applied: 0 });
    expect(h.inserts).toEqual([]);
    expect(h.updates).toEqual([]);
  });

  it('a node read again since (another marker) or gone: nothing to do', async () => {
    h.selectRows.push([nodeWith('2026-11-19T11:00:00.000Z')]);
    expect(await processDeferredFacts('n1', 'o1', JOB, ALLOWED)).toEqual({ applied: 0 });
    expect(await processDeferredFacts('n1', 'o1', JOB, ALLOWED)).toEqual({ applied: 0 });
    expect(h.inserts).toEqual([]);
    expect(h.embedBatch).not.toHaveBeenCalled();
  });

  it('the cap again: one candidate always goes through, the rest is deferred again', async () => {
    h.selectRows.push([nodeWith(JOB.at)]);
    h.resolveExtractor.mockResolvedValue({
      ...(WORKER as object),
      params: { extract_cost_cap_micro_usd: 1 },
    });
    h.cost = 5_000;
    const out = await processDeferredFacts('n1', 'o1', JOB, ALLOWED);
    expect(out.applied).toBe(1);
    expect(out.deferred?.facts.candidates.map((c) => c.content)).toEqual(['b']);
    expect(out.deferred?.facts.at).toBe(JOB.at);
    expect(h.inserts).toHaveLength(1);
  });
});
