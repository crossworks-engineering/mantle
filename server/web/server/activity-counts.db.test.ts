/**
 * What an Activity row counts (GET /api/activity, GET /api/debug/journey),
 * on a migrated scratch database through the full HTTP pipeline: the
 * mentions and the relations of the item each trace read. The relations are
 * counted in one read for all rows (lib/journey.ts relationCounts), so two
 * traces of one item both show its count, and an item with none shows 0.
 * The running, recent and failed lists each keep their own rows, newest
 * first.
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test server/web/server/activity-counts.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ActivityItem, LiveActivity } from '@mantle/client-types/journey-format';
import { asSuperuser } from '@mantle/db/test-support';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

describe.skipIf(!URL)('the counts of an Activity row', () => {
  type Ts = typeof import('@mantle/db/test-support');
  let scratch: Awaited<ReturnType<Ts['createMigratedScratchDatabase']>> | undefined;
  let runRoute: typeof import('./run-route').runRoute;
  let raw: postgres.Sql;
  const OWNER = randomUUID();
  let linked = ''; // a note that drew two relations and one mention
  let bare = ''; // a note that drew none
  const T = {
    running: randomUUID(),
    linkedNew: randomUUID(),
    linkedOld: randomUUID(),
    bare: randomUUID(),
    noSubject: randomUUID(),
    failed: randomUUID(),
  };

  const read = async <R>(url: string): Promise<R> => {
    const res = await runRoute(OWNER, 'GET', url);
    expect(res.status).toBe(200);
    return (await res.json()) as R;
  };
  const counts = (items: ActivityItem[]) =>
    items.map((i) => [i.traceId, i.relationCount, i.mentionCount]);

  beforeAll(async () => {
    const ts: Ts = await import('@mantle/db/test-support');
    scratch = await ts.createMigratedScratchDatabase(URL!);
    process.env.DATABASE_URL = scratch.url;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    process.env.SESSION_SECRET = 'activity-counts-test-secret-at-least-32-chars';
    const m = await import('@mantle/db');
    runRoute = (await import('./run-route')).runRoute;
    raw = postgres(scratch.url, { max: 1, prepare: false, onnotice: () => {} });
    await asSuperuser()`insert into auth.users (id, email, password_hash, is_owner, role, display_name)
      values (${OWNER}, ${`${OWNER}@example.invalid`}, 'x', true, 'admin', 'Owner')`;
    await raw`insert into spaces (id, kind, login_id) values (${OWNER}, 'brain', ${OWNER})
              on conflict (id) do nothing`;
    await raw`select * from mantle_ws_migrate()`;
    const adminWs = (
      await raw<{ id: string }[]>`select id::text as id from workspaces
                                    where owner_id = ${OWNER} and is_admin`
    )[0]!.id;
    const notes = await import('@mantle/content/notes');
    const note = async (title: string) =>
      (
        await m.asSystem(
          () =>
            m.withCreateHome({ createWs: adminWs, privateWs: null, quiet: true }, () =>
              notes.createNote(OWNER, { title, content: `${title} body` }),
            ),
          'test',
        )
      ).id;
    linked = await note('linked');
    bare = await note('bare');

    await raw`insert into entity_edges
        (owner_id, source_id, source_kind, target_id, target_kind, relation, data) values
      (${OWNER}, ${randomUUID()}, 'entity', ${randomUUID()}, 'entity', 'works_with',
        ${raw.json({ source_node_id: linked })}),
      (${OWNER}, ${randomUUID()}, 'entity', ${randomUUID()}, 'entity', 'part_of',
        ${raw.json({ source_node_id: linked })}),
      (${OWNER}, ${randomUUID()}, 'entity', ${randomUUID()}, 'entity', 'part_of',
        ${raw.json({ source_node_id: randomUUID() })}),
      (${OWNER}, ${randomUUID()}, 'entity', ${linked}, 'node', 'mentioned_in', '{}')`;
    const trace = (id: string, status: string, node: string | null, minutesAgo: number) =>
      raw`insert into traces (id, owner_id, kind, status, subject_kind, subject_id, started_at)
        values (${id}, ${OWNER}, 'extractor_run', ${status}, ${node ? 'node' : null}, ${node},
                now() - ${minutesAgo} * interval '1 minute')`;
    await trace(T.running, 'running', linked, 1);
    await trace(T.linkedNew, 'success', linked, 2);
    await trace(T.bare, 'success', bare, 3);
    await trace(T.noSubject, 'success', null, 4);
    await trace(T.linkedOld, 'success', linked, 5);
    await trace(T.failed, 'error', bare, 6);
  });

  afterAll(async () => {
    await raw?.end();
    await scratch?.drop();
  });

  it('the Activity lists count each item, newest first', async () => {
    const live = await read<LiveActivity>('/api/activity');
    expect(counts(live.active)).toEqual([[T.running, 2, 1]]);
    expect(counts(live.recent)).toEqual([
      [T.linkedNew, 2, 1],
      [T.bare, 0, 0],
      [T.noSubject, 0, 0],
      [T.linkedOld, 2, 1],
    ]);
    expect(counts(live.failures)).toEqual([[T.failed, 0, 0]]);
    expect(live.recent.map((i) => i.title)).toEqual(['linked', 'bare', null, 'linked']);
  });

  it('the journey feed counts the same', async () => {
    const { items } = await read<{ items: ActivityItem[] }>('/api/debug/journey');
    expect(counts(items)).toEqual([
      [T.running, 2, 1],
      [T.linkedNew, 2, 1],
      [T.bare, 0, 0],
      [T.noSubject, 0, 0],
      [T.linkedOld, 2, 1],
      [T.failed, 0, 0],
    ]);
  });

  it('the two trace indexes the lists read by build on the real table', async () => {
    const { CONCURRENT_INDEXES, ensureConcurrentIndexes } = await import('@mantle/db');
    const list = CONCURRENT_INDEXES.filter((ix) => ix.name.startsWith('traces_'));
    expect(await ensureConcurrentIndexes(raw, list)).toEqual({
      traces_owner_started_idx: 'built',
      traces_running_idx: 'built',
    });
  });
});
