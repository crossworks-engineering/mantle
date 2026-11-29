/**
 * A tag of the query matches as one term in the passage search, on a real,
 * migrated Postgres:
 *
 *  - `P-101` and `-101` and `p` are each in more rows than the keyword arm's
 *    pool (the rows hold `E-101` and `P-102`), so the rarity gate drops
 *    every term of "tell me about P-101" and the arm used to stay silent.
 *    With the tag the arm returns the passage that holds `P-101`, first;
 *  - the form with no separators (`P101`) and an en dash match too;
 *  - `P-101A` is another machine: it does not match `P-101`;
 *  - `T-101`: the parser drops the stop word `t`, so the index alone holds
 *    only `-101`, as every crowd row does. The text check keeps the tank;
 *  - `E-101` is in all 60 crowd rows, more than the pool: a tag that common
 *    carries no signal and is left out, as a common term is.
 *
 * Seeds its own rows on the shared anchor and removes them after.
 *   MANTLE_TEST_DATABASE_URL=postgres://… pnpm vitest run packages/search/src/passage-tags.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

describe.skipIf(!URL)('passage search: a tag is one term', () => {
  type Db = typeof import('@mantle/db');
  type Admin = Parameters<Db['ensureViewerRoles']>[0];
  let m: Db;
  let s: typeof import('./index');
  let admin: Admin;
  let anchor = '';
  const mark = `ptag${randomUUID().replace(/-/g, '').slice(0, 10)}`;
  const axis = (k: number) => Array.from({ length: 768 }, (_, i) => (i === k ? 1 : 0));
  const lit = (v: number[]) => `[${v.join(',')}]`;
  const target = randomUUID(); // holds P-101
  const compact = randomUUID(); // holds P101
  const neighbour = randomUUID(); // holds P-101A
  const dash = randomUUID(); // holds P, an en dash, 101
  const tank = randomUUID(); // holds T-101
  const crowd: string[] = Array.from({ length: 60 }, () => randomUUID()); // hold E-101 and P-102
  const all = [target, compact, neighbour, dash, tank, ...crowd];

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    m = await import('@mantle/db');
    s = await import('./index');
    const { ensureTestAnchor, superuserClient } = await import('@mantle/db/test-support');
    // The fixtures run as the superuser, not on the app's pool: under
    // MANTLE_DB_RUNTIME_ROLE that pool logs in as the runtime role, which
    // may not ANALYZE (it owns no table). The ANALYZE is refused with a
    // warning only, and on a fresh database the table's size stays 0, so
    // every term reads as in all rows and the rare terms drop out.
    admin = superuserClient(URL!, 1);
    await m.ensureViewerRoles(admin, process.env.MANTLE_MASTER_KEY);
    anchor = await ensureTestAnchor(admin);
    const text = (id: string, i: number) =>
      id === target
        ? `${mark} casing of pump P-101 is rated for 28 barg`
        : id === compact
          ? `${mark} seal of pump P101 was replaced`
          : id === neighbour
            ? `${mark} pump P-101A runs on standby`
            : id === dash
              ? `${mark} vibration of P\u2013101 is high`
              : id === tank
                ? `${mark} level of tank T-101 is 40 percent`
                : `${mark} record ${i}: exchanger E-101 and pump P-102 were cleaned`;
    for (const [i, id] of all.entries()) {
      await admin`insert into nodes (id, owner_id, type, title, path)
        values (${id}, ${anchor}, 'note', ${`${mark} ${i}`}, 'notes')`;
      // Every vector is far from the question: only the keyword arm can
      // order these rows.
      await admin`insert into content_chunks (owner_id, node_id, ordinal, text, embedding)
        values (${anchor}, ${id}, 0, ${text(id, i)}, ${lit(axis(1))}::vector)`;
    }
    await admin`analyze content_chunks`;
  }, 120_000);

  afterAll(async () => {
    if (!admin) return;
    await admin`delete from nodes where title like ${`${mark}%`}`;
    await admin.end();
    await m?.closeDb();
  });

  const keywordArm = (q: string) =>
    s.searchChunksExplained({
      ownerId: anchor,
      embedding: axis(0),
      q,
      limit: 10,
      nodeIds: all,
      arms: 'keyword',
    });

  it('returns the passage that holds the tag, first, though its terms are common', async () => {
    const { hits, search } = await keywordArm('tell me about P-101');
    expect(hits[0]?.nodeId).toBe(target);
    expect(search.terms).toContain('P-101');
  });

  it('matches the form with no separators and an en dash, not the neighbour tag', async () => {
    const { hits } = await keywordArm('tell me about P-101');
    expect(new Set(hits.map((h) => h.nodeId))).toEqual(new Set([target, compact, dash]));
  });

  it('a tag with a stop word (T-101) matches its own row only', async () => {
    const { hits } = await keywordArm('what is the level of T-101');
    expect(hits.map((h) => h.nodeId)).toEqual([tank]);
  });

  it('a rare term and a tag together: the rows of both, the tag first', async () => {
    const { hits } = await keywordArm('the casing and the standby of P-101');
    const found = hits.map((h) => h.nodeId);
    // `casing` is only in the target, `standbi` only in the neighbour.
    expect(found[0]).toBe(target);
    expect(found).toContain(neighbour);
    expect(found.filter((id) => crowd.includes(id))).toEqual([]);
  });

  it('two tags: the rows of each', async () => {
    const { hits } = await keywordArm('compare P-101 and T-101');
    expect(new Set(hits.map((h) => h.nodeId))).toEqual(new Set([target, compact, dash, tank]));
  });

  it('a tag in more rows than the pool is left out', async () => {
    const { hits, search } = await keywordArm('tell me about E-101');
    expect(hits).toEqual([]);
    expect(search.terms ?? []).not.toContain('E-101');
  });

  it('in the hybrid search the tag passage is in the cut', async () => {
    const { hits } = await s.searchChunksExplained({
      ownerId: anchor,
      embedding: axis(0),
      q: 'tell me about P-101',
      limit: 5,
      nodeIds: all,
    });
    expect(hits.map((h) => h.nodeId)).toContain(target);
  });

  it('a query with no tag is the search as before: the gate keeps the arm silent', async () => {
    const { hits } = await keywordArm('tell me about the exchanger record');
    // `exchang` and `record` are in the 60 crowd rows, more than the pool.
    expect(hits).toEqual([]);
  });
});
