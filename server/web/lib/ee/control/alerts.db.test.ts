/**
 * Box alerts through the control service's run on a real migrated Postgres
 * (docs/control-center.md, "Box alerts"). The box is a fetch that answers
 * the run's two reads (`logins`, `facts`) with the numbers the test sets,
 * or does not answer at all.
 *
 *  - a rule that turns red: the box row keeps it, and each Admin user of
 *    the Control Center gets one notice (never a member, never a disabled
 *    login);
 *  - while it stays red: no notice, at any run;
 *  - when it clears: one notice, and the row forgets it;
 *  - a box that does not answer: no notice before 15 minutes, one then,
 *    one when it answers again; its number rules stay as they were;
 *  - the notice holds the box's label and numbers; the box list shows the
 *    rules that are red.
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test server/web/lib/ee/control/alerts.db.test.ts
 */
import { generateKeyPairSync, randomUUID, type KeyObject } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createMigratedScratchDatabase,
  ensureAdminUsers,
  ensureTestAnchor,
  runWorkspacesSwitch,
  superuserClient,
} from '@mantle/db/test-support';

/** What the box answers now. */
const box = vi.hoisted(() => ({
  down: false,
  disk: 10,
  dead: 0,
  errors: 0,
  calls: [] as string[],
}));
vi.mock('@mantle/std/egress', async (orig) => ({
  ...(await orig<typeof import('@mantle/std/egress')>()),
  egressFetch: (_input: unknown, init?: RequestInit) => {
    if (box.down) return Promise.reject(new Error('connect refused'));
    const { op } = JSON.parse(String(init?.body)) as { op: string };
    box.calls.push(op);
    const answers: Record<string, unknown> = {
      logins: { logins: [] },
      facts: {
        schema: 1,
        at: new Date().toISOString(),
        status: {
          schema: 1,
          ts: new Date().toISOString(),
          build: { version: '0.0.0' },
          host: { disk: { usedBytes: 1, totalBytes: 100, freeBytes: 1, usedPct: box.disk } },
          extraction: { deadLettered: box.dead },
          spend: { errors24h: box.errors },
          degraded: [],
        },
        signIn: 'off',
        agents: [],
        workers: [],
        counts: { workspaces: 1, apps: 0 },
        backup: null,
      },
    };
    return Promise.resolve(
      op in answers
        ? Response.json(answers[op])
        : Response.json({ reason: 'bad-call' }, { status: 400 }),
    );
  },
}));

const sent = vi.hoisted(() => ({
  notices: [] as { loginId: string; admin: boolean; text: string; collapseKey: string }[],
}));
vi.mock('@/lib/access-keys-notify', () => ({
  noticeToLogin: vi.fn(
    async (n: { loginId: string; admin: boolean; text: string; collapseKey: string }) => {
      sent.notices.push({
        loginId: n.loginId,
        admin: n.admin,
        text: n.text,
        collapseKey: n.collapseKey,
      });
    },
  ),
}));

const URL_ = process.env.MANTLE_TEST_DATABASE_URL;
const BOX = 'https://box-one.example.invalid';

describe.skipIf(!URL_)('box alerts through the run', () => {
  let scratch: Awaited<ReturnType<typeof createMigratedScratchDatabase>> | undefined;
  let m: typeof import('@mantle/db');
  let cc: typeof import('@mantle/db/ee/control-center');
  let run: typeof import('./run');
  let alertsCode: typeof import('./alerts');
  let sql: Parameters<typeof m.ensureViewerRoles>[0];
  let key: KeyObject;
  let anchor = '';
  let boxId = '';
  const tag = `al-${randomUUID().slice(0, 8)}`;
  const boss = randomUUID(); // an Admin user
  const gone = randomUUID(); // an Admin user, disabled
  const pat = randomUUID(); // a member
  const emailOf = (id: string) => `${tag}-${id.slice(0, 8)}@example.com`;

  /** One run of the box, and the notices it sent. */
  const runOnce = async () => {
    sent.notices.length = 0;
    await cc.requestControlRun();
    expect(await run.runDueBoxes(key)).toBe(1);
    // The run does not wait for its notices.
    await alertsCode.boxNoticesSent();
    return sent.notices.slice();
  };
  const alerts = async () =>
    (
      await sql<{ alerts: Record<string, string> | null }[]>`
      select alerts from control_boxes where id = ${boxId}`
    )[0]!.alerts;

  beforeAll(async () => {
    scratch = await createMigratedScratchDatabase(URL_!);
    process.env.DATABASE_URL = scratch.url;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    process.env.MANTLE_EDITION_FEATURES = 'control-center=on';
    m = await import('@mantle/db');
    sql = superuserClient(scratch.url) as unknown as typeof sql;
    anchor = await ensureTestAnchor(sql);
    await sql`insert into auth.users (id, email, password_hash, role) values
      (${boss}, ${emailOf(boss)}, '', 'admin'),
      (${pat}, ${emailOf(pat)}, '', 'member')`;
    await sql`insert into auth.users (id, email, password_hash, role) values
      (${gone}, ${emailOf(gone)}, '', 'admin')`;
    await runWorkspacesSwitch(scratch.url);
    await ensureAdminUsers(sql as never, [boss, gone]);
    await sql`update auth.users set disabled_at = now() where id = ${gone}`;
    key = generateKeyPairSync('ed25519').privateKey;
    cc = await import('@mantle/db/ee/control-center');
    run = await import('./run');
    alertsCode = await import('./alerts');
    boxId = (await cc.addControlBox(BOX, 'Plant 7', 'test'))!.id;
  }, 120_000);

  afterAll(async () => {
    process.env.MANTLE_EDITION_FEATURES = 'control-center=off';
    await (sql as unknown as { end?: () => Promise<void> } | undefined)?.end?.();
    await m?.closeDb();
    await scratch?.drop();
  });

  it('a healthy box: no rule red, no notice, and no call but the run reads', async () => {
    expect(await runOnce()).toEqual([]);
    expect(await alerts()).toBeNull();
    expect(box.calls).toEqual(['logins', 'facts']);
  });

  it('a rule turns red: one notice to each Admin user, none while it stays red, one when it clears', async () => {
    box.disk = 91;
    const red = await runOnce();
    // The original account and the Admin user: never the member, never the
    // disabled Admin user.
    expect(red.map((n) => n.loginId).sort()).toEqual([anchor, boss].sort());
    for (const n of red) {
      expect(n).toMatchObject({
        admin: true,
        text: 'Box Plant 7: the disk is 91 percent full.',
        collapseKey: `box-${boxId}-disk`,
      });
    }
    expect(Object.keys((await alerts())!)).toEqual(['disk']);
    // The box list (the Fleet screen, control_box_list) shows it.
    expect((await cc.listControlBoxes())[0]!.alerts).toEqual(await alerts());

    // Still red, and between the two limits: nothing.
    expect(await runOnce()).toEqual([]);
    box.disk = 82;
    expect(await runOnce()).toEqual([]);
    expect(Object.keys((await alerts())!)).toEqual(['disk']);

    box.disk = 70;
    const clear = await runOnce();
    expect(clear.map((n) => n.loginId).sort()).toEqual([anchor, boss].sort());
    expect(clear[0]).toMatchObject({
      text: 'Box Plant 7: the disk is back to 70 percent full.',
      collapseKey: `box-${boxId}-disk`,
    });
    expect(await alerts()).toEqual({});
    expect(await runOnce()).toEqual([]);
  });

  it('two rules in one run: a notice for each', async () => {
    box.dead = 2;
    box.errors = 25;
    const red = await runOnce();
    expect([...new Set(red.map((n) => n.text))].sort()).toEqual([
      'Box Plant 7: 2 read jobs are dead-lettered.',
      'Box Plant 7: 25 errors in 24 hours.',
    ]);
    expect(Object.keys((await alerts())!).sort()).toEqual(['dead-letter', 'errors']);
  });

  it('a box that does not answer: told after 15 minutes, once, and when it answers again', async () => {
    box.down = true;
    // It answered a moment ago: one failed run is not told.
    expect(await runOnce()).toEqual([]);
    expect(Object.keys((await alerts())!).sort()).toEqual(['dead-letter', 'errors']);

    await sql`update control_boxes set last_ok_at = now() - interval '16 minutes'
      where id = ${boxId}`;
    const red = await runOnce();
    expect(red.map((n) => n.loginId).sort()).toEqual([anchor, boss].sort());
    expect(red[0]).toMatchObject({
      text: 'Box Plant 7: does not answer the Control Center (unreachable).',
      collapseKey: `box-${boxId}-silent`,
    });
    // Its number rules stay as they were: nothing was read.
    expect(Object.keys((await alerts())!).sort()).toEqual(['dead-letter', 'errors', 'silent']);
    expect(await runOnce()).toEqual([]);

    // It answers again, healthy: each rule clears with its own notice.
    box.down = false;
    box.dead = 0;
    box.errors = 3;
    const clear = await runOnce();
    expect([...new Set(clear.map((n) => n.text))].sort()).toEqual([
      'Box Plant 7: answers the Control Center again.',
      'Box Plant 7: errors are down to 3 in 24 hours.',
      'Box Plant 7: no read job is dead-lettered now.',
    ]);
    expect(await alerts()).toEqual({});
  });

  it('a box with no label is named by its host name', async () => {
    await sql`update control_boxes set label = null where id = ${boxId}`;
    box.disk = 95;
    const red = await runOnce();
    expect(red[0]!.text).toBe('Box box-one.example.invalid: the disk is 95 percent full.');
  });
});
