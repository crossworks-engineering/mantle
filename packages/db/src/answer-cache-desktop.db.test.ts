/**
 * A desktop agent's answers in the answer cache (./answer-cache.ts
 * keepDesktopAnswers, desktopAnswersOf; docs/pipelines.md, "A desktop agent
 * answers the asks"), on a real, migrated Postgres: an answer is kept under
 * a key the table's check takes (0392: 64 hex) and read back by the hash of
 * its ask; a newer answer of the same ask takes its place; the answers are
 * per node, are no paid answer (keptAnswer never gives one), and go with
 * the node.
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test packages/db/src/answer-cache-desktop.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

describe.skipIf(!URL)("a desktop agent's answers in the answer cache", () => {
  let m: typeof import('./index');
  let cache: typeof import('./answer-cache');
  type Admin = Parameters<(typeof import('./index'))['ensureViewerRoles']>[0];
  let admin: Admin;
  let owner = '';
  const hash = (c: string) => c.repeat(64);
  const newNode = async (): Promise<string> => {
    const id = randomUUID();
    const name = `desktop-answer-${id}.pdf`;
    await admin`insert into nodes (id, owner_id, type, title, path, data)
      values (${id}, ${owner}, 'file', ${name}, 'files', jsonb_build_object('filename', ${name}::text))`;
    return id;
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    m = await import('./index');
    cache = await import('./answer-cache');
    admin = (m.systemDb as unknown as { $client: Admin }).$client;
    owner = await (await import('./test-support')).ensureTestAnchor(admin);
  }, 60_000);

  afterAll(async () => {
    if (admin) {
      await admin`delete from nodes where owner_id = ${owner}::uuid
        and title like 'desktop-answer-%.pdf'`;
    }
    await m?.closeDb();
  });

  it('keeps an answer by the hash of its ask and reads it back; a newer one takes its place', async () => {
    const node = await newNode();
    await cache.keepDesktopAnswers(node, [
      { hash: hash('a'), answer: { text: '{"Line":"L-1"}', model: 'made-up' } },
      { hash: hash('b'), answer: { text: '{"Line":"L-2"}', model: 'made-up' } },
    ]);
    await cache.keepDesktopAnswers(node, [
      { hash: hash('a'), answer: { text: '{"Line":"L-9"}', model: 'made-up-2' } },
    ]);
    const kept = await cache.desktopAnswersOf(node);
    expect([...kept].sort()).toEqual([
      [hash('a'), { text: '{"Line":"L-9"}', model: 'made-up-2' }],
      [hash('b'), { text: '{"Line":"L-2"}', model: 'made-up' }],
    ]);
    // Per node: another file has none.
    expect((await cache.desktopAnswersOf(await newNode())).size).toBe(0);
  });

  it('is no paid answer, keeps well-formed text, and goes with the node', async () => {
    const node = await newNode();
    await cache.keepDesktopAnswers(node, [
      { hash: hash('c'), answer: { text: `a${String.fromCharCode(0)}b\ud800`, model: 'm' } },
    ]);
    expect((await cache.desktopAnswersOf(node)).get(hash('c'))).toEqual({
      text: 'ab\uFFFD',
      model: 'm',
    });
    // The scoped cache of paid answers never gives it: not by the hash of
    // the ask, not by its own key.
    const paid = await m.runAsSystem('test:desktop-answer', () =>
      cache.withAnswerCache(
        async () => [
          await cache.keptAnswer(hash('c')),
          await cache.keptAnswer(cache.answerKey('vision', [hash('c')])),
        ],
        null,
        node,
      ),
    );
    expect(paid).toEqual([null, null]);
    await admin`delete from nodes where id = ${node}::uuid`;
    expect((await cache.desktopAnswersOf(node)).size).toBe(0);
  });

  it('keeps the mark of a correction, and only a true one', async () => {
    const node = await newNode();
    await cache.keepDesktopAnswers(node, [
      { hash: hash('d'), answer: { text: '{"Line":"L-1"}', model: 'm', correct: true } },
      { hash: hash('e'), answer: { text: '{"Line":"L-2"}', model: 'm' } },
    ]);
    const kept = await cache.desktopAnswersOf(node);
    expect(kept.get(hash('d'))).toEqual({ text: '{"Line":"L-1"}', model: 'm', correct: true });
    expect(kept.get(hash('e'))).toEqual({ text: '{"Line":"L-2"}', model: 'm' });
  });
  it("is kept from a member's request scope, where the system pool takes the narrow route", async () => {
    // pipeline_answer runs in the caller's request: systemDb there takes
    // the narrow route, and the narrow role only reads this table. The one
    // write runs at its full-route spot (viewer.ts FULL_ROUTE_SPOTS
    // 'desktop-answer'); the read stays narrow.
    const ts = await import('./test-support');
    // The Admin workspace is made by the superuser: under the runtime role
    // the system pool holds no right on workspace_users.
    const su = ts.superuserClient(URL!);
    let ws = '';
    try {
      ws = await ts.ensureAdminUsers(su, []);
    } finally {
      await su.end();
    }
    const inRequest = <T>(fn: () => Promise<T>): Promise<T> =>
      m.runInRequestSlot(async () => {
        const scope = Object.freeze({
          kind: 'user' as const,
          loginId: owner,
          ws: Object.freeze([ws]),
          modWs: Object.freeze([]),
        });
        expect(m.enterRequestScope(scope, { writes: true, drafts: false })).toBe(true);
        return fn();
      });
    const node = await newNode();
    ts.takeNarrowDenials();
    ts.takeSpotUses();
    await inRequest(() =>
      cache.keepDesktopAnswers(node, [
        { hash: hash('f'), answer: { text: '{"Line":"L-3"}', model: 'm' } },
      ]),
    );
    const kept = await inRequest(() => cache.desktopAnswersOf(node));
    expect(kept.get(hash('f'))).toEqual({ text: '{"Line":"L-3"}', model: 'm' });
    expect(ts.takeNarrowDenials()).toEqual([]);
    expect(ts.takeSpotUses()).toContain('desktop-answer');
  });
});
