/**
 * Wire-shape tests for the OpenRouter rerank adapter (POST /api/v1/rerank).
 * The search reranker keeps the search's order on any throw, so a shape
 * change upstream must fail here, not as a silent no-op in production.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildRerankBody, openrouterRerankAdapter, rerankOrder } from './openrouter-rerank';

const WIRE_OK = {
  id: 'gen-rerank-1',
  model: 'cohere/rerank-5-fast',
  provider: 'Cohere',
  results: [
    { index: 2, relevance_score: 0.91, document: { text: 'c' } },
    { index: 0, relevance_score: 0.4, document: { text: 'a' } },
    { index: 1, relevance_score: 0.1, document: { text: 'b' } },
  ],
  usage: { total_tokens: 812, search_units: 1, cost: 0.00016 },
};

describe('buildRerankBody', () => {
  it('sends model, query, every document, top_n and no data collection', () => {
    expect(buildRerankBody({ apiKey: 'k', model: 'm', query: 'q', documents: ['a', 'b'] })).toEqual(
      {
        model: 'm',
        query: 'q',
        documents: ['a', 'b'],
        top_n: 2,
        provider: { data_collection: 'deny' },
      },
    );
  });
});

describe('rerankOrder', () => {
  it('keeps the order, drops an index out of range or seen twice', () => {
    expect(
      rerankOrder(
        [
          { index: 1, relevance_score: 0.9 },
          { index: 5, relevance_score: 0.8 },
          { index: 1, relevance_score: 0.7 },
          { index: '0', relevance_score: 0.6 },
          { index: 0, relevance_score: 0.5 },
        ],
        2,
      ),
    ).toEqual([
      { index: 1, score: 0.9 },
      { index: 0, score: 0.5 },
    ]);
  });
});

describe('openrouterRerankAdapter.rerank', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('posts to the rerank endpoint and returns the order, tokens and cost', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(WIRE_OK), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const res = await openrouterRerankAdapter.rerank({
      apiKey: 'sk-test',
      model: 'cohere/rerank-5-fast',
      query: 'q',
      documents: ['a', 'b', 'c'],
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://openrouter.ai/api/v1/rerank');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');
    expect(res.order.map((o) => o.index)).toEqual([2, 0, 1]);
    expect(res.tokensIn).toBe(812);
    expect(res.reportedCostUsd).toBeCloseTo(0.00016, 9);
  });

  it('throws on a non-200 with the provider message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: { code: 402, message: 'Insufficient credits' } }), {
            status: 402,
          }),
      ),
    );
    await expect(
      openrouterRerankAdapter.rerank({ apiKey: 'k', model: 'm', query: 'q', documents: ['a'] }),
    ).rejects.toThrow(/402: Insufficient credits/);
  });

  it('throws when the reply has no results', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"model":"m"}', { status: 200 })),
    );
    await expect(
      openrouterRerankAdapter.rerank({ apiKey: 'k', model: 'm', query: 'q', documents: ['a'] }),
    ).rejects.toThrow(/no results/);
  });
});
