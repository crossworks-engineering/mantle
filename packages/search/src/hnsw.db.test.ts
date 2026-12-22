/**
 * The relaxed vector scan of a pool read is on from the first read of a
 * process, on a connection that has not used pgvector yet. Before, the
 * probe asked that connection for the setting, got NULL (the setting is
 * unknown until the extension's library loads), and the process then never
 * turned the relaxed scan on: a filtered search could return a short list,
 * with nothing said.
 *
 * This file's first statement on the pool is the read below, so the old
 * probe ran on a fresh connection. Reads only: it writes nothing.
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test packages/search/src/hnsw.db.test.ts
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

describe.skipIf(!URL)('withHnswPool on a fresh connection', () => {
  let s: typeof import('./hnsw');

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    s = await import('./hnsw');
  });

  it('sets the relaxed scan and the pool size for the read', async () => {
    const rows = (await s.withHnswPool(120, (tx) =>
      tx.execute(
        sql`select current_setting('hnsw.iterative_scan', true) as scan,
                   current_setting('hnsw.ef_search', true) as ef`,
      ),
    )) as unknown as Array<{ scan: string | null; ef: string | null }>;
    expect(rows[0]?.scan).toBe('relaxed_order');
    expect(rows[0]?.ef).toBe('120');
  });
});
