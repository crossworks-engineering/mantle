import { afterEach, describe, expect, it } from 'vitest';
import {
  applyRerank,
  rerankDocument,
  rerankPassages,
  rerankSettings,
  setRerankerForTests,
  type RerankRoute,
} from './rerank';

const ROUTE: RerankRoute = {
  provider: 'openrouter',
  model: 'cohere/rerank-5-fast',
  apiKey: 'k',
  pool: 4,
  timeoutMs: 200,
};

const hits = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, text: `text ${id}` }));
const passageOf = (h: { id: string; text: string }) => ({
  title: h.id,
  heading: null,
  text: h.text,
});

afterEach(() => setRerankerForTests(null));

describe('rerankSettings', () => {
  it('defaults and clamps', () => {
    expect(rerankSettings(null)).toEqual({ pool: 30, timeoutMs: 1500 });
    expect(rerankSettings({ pool: 1, timeout_ms: 99_999 })).toEqual({ pool: 5, timeoutMs: 3000 });
    expect(rerankSettings({ pool: 1000, timeout_ms: 10 })).toEqual({ pool: 100, timeoutMs: 200 });
  });
});

describe('rerankDocument', () => {
  it('puts the title and heading before the text and cuts a long one', () => {
    expect(rerankDocument({ title: 'T', heading: 'H', text: 'x' })).toBe('T\nH\n\nx');
    expect(rerankDocument({ title: '', heading: null, text: 'x' })).toBe('x');
    expect(rerankDocument({ title: 'T', heading: null, text: 'y'.repeat(9000) })).toHaveLength(
      4000,
    );
  });
});

describe('applyRerank', () => {
  it('orders the pool, keeps a left-out passage and the rest after it, drops none', () => {
    const out = applyRerank(['a', 'b', 'c', 'd', 'e'], 3, [2, 0, 9, 2, -1]);
    expect(out.hits).toEqual(['c', 'a', 'b', 'd', 'e']);
    expect(out.before).toEqual([3, 1, 2, 4, 5]);
  });
});

describe('rerankPassages', () => {
  it('reorders the pool and traces the time, the cost and the order change', async () => {
    setRerankerForTests({
      route: ROUTE,
      call: async (_r, q, docs) => {
        expect(q).toBe('the query');
        expect(docs).toHaveLength(4);
        return { order: [3, 0, 1, 2], usd: 0.0002 };
      },
    });
    const r = await rerankPassages(ROUTE, 'the query', hits, passageOf);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.hits.map((h) => h.id)).toEqual(['d', 'a', 'b', 'c', 'e', 'f']);
    expect(r.trace).toMatchObject({
      model: 'cohere/rerank-5-fast',
      pool: 4,
      usd: 0.0002,
      moved: 4,
      before: [4, 1, 2, 3],
    });
  });

  it('fails open on an error, a timeout and an empty answer', async () => {
    setRerankerForTests({
      route: ROUTE,
      call: async () => {
        throw new Error('HTTP 500');
      },
    });
    const err = await rerankPassages(ROUTE, 'q', hits, passageOf);
    expect(err).toMatchObject({ ok: false, trace: { failed: 'HTTP 500' } });

    setRerankerForTests({ route: ROUTE, call: () => new Promise(() => {}) });
    const t0 = Date.now();
    const slow = await rerankPassages(ROUTE, 'q', hits, passageOf);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(slow).toMatchObject({ ok: false, trace: { failed: 'no answer in 200 ms' } });

    setRerankerForTests({ route: ROUTE, call: async () => ({ order: [] }) });
    expect((await rerankPassages(ROUTE, 'q', hits, passageOf)).ok).toBe(false);
  });

  it('pauses after 3 failures in a row: the 4th call is not sent', async () => {
    let calls = 0;
    setRerankerForTests({
      route: ROUTE,
      call: async () => {
        calls++;
        throw new Error('down');
      },
    });
    for (let i = 0; i < 3; i++) await rerankPassages(ROUTE, 'q', hits, passageOf);
    const r = await rerankPassages(ROUTE, 'q', hits, passageOf);
    expect(calls).toBe(3);
    expect(r).toMatchObject({ ok: false, trace: { skipped: 'failing, paused 5 min' } });
  });

  it('does not call the model for fewer than 2 passages', async () => {
    let called = false;
    setRerankerForTests({
      route: ROUTE,
      call: async () => {
        called = true;
        return { order: [0] };
      },
    });
    const r = await rerankPassages(ROUTE, 'q', hits.slice(0, 1), passageOf);
    expect(called).toBe(false);
    expect(r).toMatchObject({ ok: false, trace: { skipped: 'too few passages' } });
  });
});
