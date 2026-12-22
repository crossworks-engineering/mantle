/**
 * The search reranker inside searchChunksExplained, on a real, migrated
 * Postgres, with a fake rerank call (no provider):
 *
 *  - switch off (no route): the search's own order, no `rerank` trace;
 *  - on: the search is asked for the pool, the model's order comes back cut
 *    at the limit, and the trace has the model, the cost and the order change;
 *  - `rerank: false` (a caller that may not spend): the search's own order;
 *  - a failing call: the exact order of the search at the asked limit.
 *
 * Seeds its own rows on the shared anchor and removes them after.
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test packages/search/src/rerank.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

describe.skipIf(!URL)('passage search: the reranker', () => {
  type Db = typeof import('@mantle/db');
  type Admin = Parameters<Db['ensureViewerRoles']>[0];
  let m: Db;
  let s: typeof import('./index');
  let admin: Admin;
  let anchor = '';
  const mark = `prr${randomUUID().replace(/-/g, '').slice(0, 10)}`;
  const lit = (v: number[]) => `[${v.join(',')}]`;
  const at = (a: number, b: number) =>
    Array.from({ length: 768 }, (_, i) => (i === 0 ? a : i === 1 ? b : 0));
  // Six passages, each a bit further from the question than the one before.
  const ids: string[] = Array.from({ length: 6 }, () => randomUUID());
  const route = {
    provider: 'openrouter',
    model: 'test/rerank',
    apiKey: 'k',
    pool: 5,
    timeoutMs: 500,
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    m = await import('@mantle/db');
    s = await import('./index');
    const { ensureTestAnchor } = await import('@mantle/db/test-support');
    admin = (m.systemDb as unknown as { $client: Admin }).$client;
    await m.ensureViewerRoles(admin, process.env.MANTLE_MASTER_KEY);
    anchor = await ensureTestAnchor(admin);
    for (const [i, id] of ids.entries()) {
      const a = 1 - i * 0.05;
      await admin`insert into nodes (id, owner_id, type, title, path)
        values (${id}, ${anchor}, 'note', ${`${mark} ${i}`}, 'notes')`;
      await admin`insert into content_chunks (owner_id, node_id, ordinal, text, embedding)
        values (${anchor}, ${id}, 0, ${`${mark} passage ${i} about the pump seal`},
                ${lit(at(a, Math.sqrt(1 - a * a)))}::vector)`;
    }
  }, 60_000);

  afterEach(() => s?.setRerankerForTests(null));

  afterAll(async () => {
    if (!admin) return;
    await admin`delete from nodes where title like ${`${mark}%`}`;
    await m?.closeDb();
  });

  const search = (extra: { rerank?: boolean } = {}) =>
    s.searchChunksExplained({
      ownerId: anchor,
      embedding: at(1, 0),
      // Words no passage holds: the keyword arm is silent, so the search
      // order is the vector order (0, 1, 2, ...).
      q: 'impeller cavitation',
      limit: 3,
      nodeIds: ids,
      ...extra,
    });
  const order = (hits: Array<{ nodeId: string }>) => hits.map((h) => ids.indexOf(h.nodeId));

  it('off: the search order, no rerank in the trace', async () => {
    s.setRerankerForTests({ route: null });
    const r = await search();
    expect(order(r.hits)).toEqual([0, 1, 2]);
    expect(r.search.rerank).toBeUndefined();
  });

  it('on: the pool is reranked and cut at the limit', async () => {
    let sent = 0;
    s.setRerankerForTests({
      route,
      call: async (_r, _q, docs) => {
        sent = docs.length;
        return { order: [4, 3, 0], usd: 0.0001 };
      },
    });
    const r = await search();
    expect(sent).toBe(5);
    expect(order(r.hits)).toEqual([4, 3, 0]);
    expect(r.search.rerank).toMatchObject({
      model: 'test/rerank',
      pool: 5,
      usd: 0.0001,
      before: [5, 4, 1, 2, 3],
      moved: 5,
    });
  });

  it('rerank: false: the search order, the model is not asked', async () => {
    let asked = false;
    s.setRerankerForTests({
      route,
      call: async () => {
        asked = true;
        return { order: [4] };
      },
    });
    const r = await search({ rerank: false });
    expect(asked).toBe(false);
    expect(order(r.hits)).toEqual([0, 1, 2]);
  });

  it('a failing call: the search order at the asked limit, the failure traced', async () => {
    s.setRerankerForTests({
      route,
      call: async () => {
        throw new Error('HTTP 503');
      },
    });
    const r = await search();
    expect(order(r.hits)).toEqual([0, 1, 2]);
    expect(r.search.rerank).toMatchObject({ failed: 'HTTP 503' });
  });
});
