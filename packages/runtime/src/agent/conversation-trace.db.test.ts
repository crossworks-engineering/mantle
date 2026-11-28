/**
 * Decision trace v1 on the real loader: snapshot.trace names every passage
 * of the pool with the arm that found it and the reason it was kept or
 * dropped, and its kept rows are exactly what the prompt got. Only the query
 * embedding is faked: it points along one axis the seeded rows own, so the
 * shared test anchor's other rows sit far away. The vector searches plan
 * exactly, not through the approximate HNSW index (the `@mantle/db` mock).
 *
 * Seeds its own rows on the shared test anchor (unique tag), removes them by
 * id after (the anchor stays).
 *   MANTLE_TEST_DATABASE_URL=postgres://… pnpm vitest run packages/runtime/src/agent/conversation-trace.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ContextTraceRow } from '@mantle/client-types';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

/** Two axes no other test uses: the query sits on A; a row at angle t from A
 *  has cosine distance 1 - cos(t). */
const AXIS_A = 517;
const AXIS_B = 518;
const at = (dist: number): number[] => {
  const c = 1 - dist;
  const v = new Array<number>(768).fill(0);
  v[AXIS_A] = c;
  v[AXIS_B] = Math.sqrt(Math.max(0, 1 - c * c));
  return v;
};
const lit = (v: number[]) => `[${v.join(',')}]`;

vi.mock('@mantle/embeddings', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  embed: vi.fn(async () => at(0)),
}));

// Every vector search here plans exactly: its read transaction runs with
// index scans off, so it sorts by true distance and never takes the HNSW
// index. The index is approximate: after the earlier lanes' churn the shared
// test database's `nodes` is bloated, the planner picks the index, and the
// index walk can miss this file's rows (0 rows back with 2 live matches).
// A fresh database plans exactly anyway; this makes every run do so.
vi.mock('@mantle/db', async (importOriginal) => {
  const real = await importOriginal<typeof import('@mantle/db')>();
  const { sql } = await import('drizzle-orm');
  return {
    ...real,
    readTransaction: ((fn) =>
      real.readTransaction(async (tx) => {
        await tx.execute(sql.raw('set local enable_indexscan = off'));
        return fn(tx);
      })) as typeof real.readTransaction,
  };
});

describe.skipIf(!URL)('the decision trace on a real turn', () => {
  type Db = typeof import('@mantle/db');
  type Admin = Parameters<Db['ensureViewerRoles']>[0];
  let m: Db;
  let admin: Admin;
  let ownerId = '';
  const tag = `ctrace-${randomUUID().slice(0, 8)}`;
  // A coined word only the far passage holds: the keyword arm's rare literal.
  const rare = `zq${randomUUID()
    .slice(0, 6)
    .replace(/[^a-z]/g, 'x')}vold`;
  const node = { near: randomUUID(), far: randomUUID(), filler: randomUUID() };
  const factId = randomUUID();

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    m = await import('@mantle/db');
    const { ensureTestAnchor, superuserClient, superuserExec } =
      await import('@mantle/db/test-support');
    admin = (m.systemDb as unknown as { $client: Admin }).$client;
    // The roles as the superuser (arch A9): the app's pool may be the
    // runtime role, which may not manage roles.
    const su = superuserClient(URL!);
    try {
      expect(await m.ensureViewerRoles(su, process.env.MANTLE_MASTER_KEY)).toBe('ok');
    } finally {
      await su.end();
    }
    ownerId = await ensureTestAnchor(admin);
    await admin`insert into nodes (id, owner_id, type, title, path, data, embedding, audience) values
      (${node.near}, ${ownerId}, 'page', ${`${tag} near page`}, 'pages',
       ${JSON.stringify({ summary: 'the near page' })}::jsonb, ${lit(at(0.1))}::vector, 'admin'),
      (${node.far}, ${ownerId}, 'page', ${`${tag} far page`}, 'pages',
       ${JSON.stringify({ summary: 'the far page' })}::jsonb, ${lit(at(0.9))}::vector, 'admin'),
      (${node.filler}, ${ownerId}, 'note', ${`${tag} filler`}, 'notes', '{}'::jsonb, null, 'admin')`;
    // Six near passages at rising distance, one far passage holding the
    // coined word (the keyword arm finds it; the 0.65 cutoff drops it).
    for (let i = 0; i < 6; i++) {
      await admin`insert into content_chunks (owner_id, node_id, ordinal, text, embedding) values
        (${ownerId}, ${node.near}, ${i}, ${`${tag} passage ${i} about the plan`},
         ${lit(at(0.05 + i * 0.05))}::vector)`;
    }
    await admin`insert into content_chunks (owner_id, node_id, ordinal, text, embedding) values
      (${ownerId}, ${node.far}, 0, ${`${tag} the ${rare} clause`}, ${lit(at(0.9))}::vector)`;
    // Rarity is table-wide (keyword-query.ts): unembedded filler rows and a
    // fresh ANALYZE make the coined word rare on a near-empty test database.
    for (let i = 0; i < 40; i++) {
      await admin`insert into content_chunks (owner_id, node_id, ordinal, text) values
        (${ownerId}, ${node.filler}, ${i}, ${`${tag} filler row ${i}`})`;
    }
    // As the superuser (arch A9): the runtime role owns no table, and
    // ANALYZE skips a table its caller does not own.
    await superuserExec(URL!, 'analyze content_chunks');
    await admin`insert into facts (id, owner_id, content, kind, source_node_id, embedding) values
      (${factId}, ${ownerId}, ${`${tag} the plan is due in May`}, 'factual', ${node.near},
       ${lit(at(0.08))}::vector)`;
  }, 60_000);

  afterAll(async () => {
    if (!admin) return;
    await admin`delete from facts where id = ${factId}`;
    await admin`delete from nodes where id in ${admin(Object.values(node))}`;
    await m.closeDb();
  });

  it('names each candidate, its arm and why, and its kept rows are what the prompt got', async () => {
    const { loadConversationContext } = await import('./conversation');
    const agent = {
      id: randomUUID(),
      ownerId,
      slug: `assistant-${tag}`,
      memoryConfig: {
        digest_limit: 0,
        history_limit: 0,
        corpus_map_limit: 0,
        fact_limit: 3,
        // The widest pool (200). Every other test's row sits at distance 1
        // on its own axis. With the exact plan (the `@mantle/db` mock) the
        // near page is always in the pool; the HNSW index lost it in about
        // 1 of 80 builds at a pool of 50, and every time on the bloated
        // database the earlier lanes leave.
        content_hit_limit: 40,
        chunk_limit: 3,
      },
      personaNotes: [],
    } as never;
    const ctx = await loadConversationContext({
      ownerId,
      agent,
      inboundText: `what does the ${rare} clause say about the plan?`,
      includeJournal: false,
    });
    const trace = ctx.snapshot.trace!;
    expect(trace.v).toBe(1);
    const row = (b: ContextTraceRow['b'], k: string) =>
      trace.rows.find((r) => r.b === b && r.k === k);

    // Kept passages in the trace = the passages the prompt got.
    const keptChunks = trace.rows
      .filter((r) => r.b === 'chunk' && r.out === 'kept')
      .map((r) => r.k);
    expect(new Set(keptChunks)).toEqual(
      new Set(ctx.chunkHits.map((c) => `${c.nodeId}:${c.ordinal ?? ''}`)),
    );
    expect(ctx.chunkHits).toHaveLength(3);

    // The 4th and 5th near passages lost to the budget cap.
    expect(row('chunk', `${node.near}:0`)).toMatchObject({
      out: 'kept',
      at: 'select',
      why: 'sent',
    });
    expect(row('chunk', `${node.near}:3`)).toMatchObject({
      out: 'dropped',
      at: 'select',
      why: 'limit:3',
    });
    // The coined word: found by the keyword arm and fused near the top. Its
    // distance (0.9) is past the 0.65 cutoff; the T2 rule keeps it anyway.
    const far = row('chunk', `${node.far}:0`)!;
    expect(far.kr).toBe(1);
    expect(['keyword', 'both']).toContain(far.arm);
    expect(far).toMatchObject({ out: 'kept', at: 'select', why: 'exempt:keyword' });
    expect(ctx.chunkHits.some((c) => c.nodeId === node.far)).toBe(true);
    expect(trace.search).toMatchObject({ mode: 'hybrid', keyword: 'rare' });

    // Facts and content hits carry their raw and ranking distances.
    const fact = row('fact', factId)!;
    expect(fact).toMatchObject({ out: 'kept', at: 'facts', why: 'sent', arm: 'vector', rank: 1 });
    expect(fact.d).toBeCloseTo(0.08, 2);
    // The near page also has passages here, so its content hit gives its
    // place to the next item (distinctFromPassages).
    expect(row('hit', node.near)).toMatchObject({
      out: 'dropped',
      at: 'hits',
      why: 'dup:passage',
      arm: 'vector',
    });
    expect(ctx.contentHits.some((h) => h.nodeId === node.near)).toBe(false);
    expect(row('hit', node.far)).toMatchObject({ out: 'dropped', why: 'cut:0.6' });

    const names = trace.stages.map((s) => s.name);
    for (const s of ['embed', 'facts', 'hits', 'search', 'select'] as const)
      expect(names).toContain(s);
    // Ids and codes only: no passage text rides in the trace.
    expect(JSON.stringify(trace)).not.toContain('about the plan');
  });

  it('a query embedding that fails twice is said: the flag on the context and the note of the embed stage', async () => {
    const { embed } = await import('@mantle/embeddings');
    const { loadConversationContext, RETRIEVAL_FAILED_NOTE } = await import('./conversation');
    const calls = vi.mocked(embed).mock.calls.length;
    vi.mocked(embed).mockRejectedValue(new Error('the provider is down'));
    try {
      const ctx = await loadConversationContext({
        ownerId,
        agent: {
          id: randomUUID(),
          ownerId,
          slug: `assistant-${tag}-down`,
          memoryConfig: {
            digest_limit: 0,
            history_limit: 0,
            corpus_map_limit: 0,
            fact_limit: 3,
            content_hit_limit: 5,
            chunk_limit: 3,
          },
          personaNotes: [],
        } as never,
        inboundText: `what does the ${rare} clause say about the plan?`,
        includeJournal: false,
      });
      // The first try and one more, never a third.
      expect(vi.mocked(embed).mock.calls.length - calls).toBe(2);
      expect(ctx.retrievalFailed).toBe(true);
      const stage = ctx.snapshot.trace!.stages.find((s) => s.name === 'embed');
      expect(stage).toMatchObject({ out: 0, note: RETRIEVAL_FAILED_NOTE });
    } finally {
      vi.mocked(embed).mockImplementation(async () => at(0));
    }
  });
});
