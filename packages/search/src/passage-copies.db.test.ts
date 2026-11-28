/**
 * Exact copies take one place in the passage search,
 * on a real, migrated Postgres. Two items hold the same passage text, a
 * third a different one:
 *
 *  - the hybrid search (a query text) returns one of the copies and the
 *    other passage, so the cut is filled with two different texts;
 *  - the vector search (no query text) does the same;
 *  - the copy kept is the closer one.
 *
 * Seeds its own rows on the shared anchor and removes them after.
 *   MANTLE_TEST_DATABASE_URL=postgres://… pnpm vitest run packages/search/src/passage-copies.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

describe.skipIf(!URL)('passage search: exact copies take one place', () => {
  type Db = typeof import('@mantle/db');
  type Admin = Parameters<Db['ensureViewerRoles']>[0];
  let m: Db;
  let s: typeof import('./index');
  let admin: Admin;
  let anchor = '';
  const mark = `pcopy${randomUUID().replace(/-/g, '').slice(0, 10)}`;
  const lit = (v: number[]) => `[${v.join(',')}]`;
  const at = (a: number, b: number) =>
    Array.from({ length: 768 }, (_, i) => (i === 0 ? a : i === 1 ? b : 0));
  const first = randomUUID(); // the copy closest to the question
  const second = randomUUID(); // the same text, a bit further
  const other = randomUUID(); // another text, further still
  const ids = [first, second, other];

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    m = await import('@mantle/db');
    s = await import('./index');
    const { ensureTestAnchor } = await import('@mantle/db/test-support');
    admin = (m.systemDb as unknown as { $client: Admin }).$client;
    await m.ensureViewerRoles(admin, process.env.MANTLE_MASTER_KEY);
    anchor = await ensureTestAnchor(admin);
    const copy = `${mark} wear a face shield over safety glasses before breaking a flange`;
    const rows: Array<[string, string, number[]]> = [
      [first, copy, at(1, 0)],
      [second, copy, at(0.95, 0.31)],
      [other, `${mark} drain the line to the closed drain first`, at(0.8, 0.6)],
    ];
    for (const [id, text, v] of rows) {
      await admin`insert into nodes (id, owner_id, type, title, path)
        values (${id}, ${anchor}, 'note', ${`${mark} ${id}`}, 'notes')`;
      await admin`insert into content_chunks (owner_id, node_id, ordinal, text, embedding)
        values (${anchor}, ${id}, 0, ${text}, ${lit(v)}::vector)`;
    }
  }, 60_000);

  afterAll(async () => {
    if (!admin) return;
    await admin`delete from nodes where title like ${`${mark}%`}`;
    await m?.closeDb();
  });

  const search = (q?: string) =>
    s.searchChunks({ ownerId: anchor, embedding: at(1, 0), q, limit: 2, nodeIds: ids });

  it('hybrid: one copy and the other passage fill the cut', async () => {
    const hits = await search(`${mark} face shield`);
    expect(hits.map((h) => h.nodeId)).toEqual([first, other]);
  });

  it('vector only: the same', async () => {
    const hits = await search();
    expect(hits.map((h) => h.nodeId)).toEqual([first, other]);
  });
});
