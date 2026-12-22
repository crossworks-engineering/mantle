/**
 * A failed use count costs the `usage` part only (lib/box-status.ts
 * collectBoxStatus): it reads null, `degraded` names it, and the rest of
 * the status is whole. A reader shows "no data" for it, never stale.
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test server/web/lib/box-usage-degraded.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import postgres from 'postgres';
import { ensureTestAnchor } from '@mantle/db/test-support';
import { shapeBoxStatus } from '@mantle/tools';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

vi.mock('./box-usage', () => ({
  collectUsage: vi.fn(async () => {
    throw new Error('the count failed');
  }),
}));

describe.skipIf(!URL)('box status: a failed use count', () => {
  let m: typeof import('@mantle/db');
  let anchor = '';

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    m = await import('@mantle/db');
    const sql = postgres(URL!, { max: 1, prepare: false, onnotice: () => {} });
    anchor = await ensureTestAnchor(sql as unknown as Parameters<typeof ensureTestAnchor>[0]);
    await sql.end();
  }, 120_000);

  afterAll(async () => {
    await m.closeDb();
  });

  it('usage is null and named in degraded; the logins still count', async () => {
    const { collectBoxStatus } = await import('./box-status');
    const s = await m.runAsSystem('test:box-usage', () => collectBoxStatus(anchor));
    expect(s.usage).toBeNull();
    expect(s.degraded).toContain('usage');
    expect(s.logins?.total).toBeGreaterThanOrEqual(1);
    expect(shapeBoxStatus(s)).toEqual(s);
  }, 60_000);
});
