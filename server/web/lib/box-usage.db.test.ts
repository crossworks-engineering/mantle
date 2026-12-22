/**
 * The use counts (lib/box-usage.ts collectUsage) on a real migrated
 * Postgres, with made-up logins and acts: a person's strong signs count (a
 * sign-in, a chat turn, a connector call, an opened item, an opened app),
 * and what only carries a login does not (an open client, a run's turn, an
 * extract, a heartbeat, a key's call, an app timer, an app's own polling,
 * an agent's tool). The acts sit in a far year picked at random, with `now`
 * there too, so the rows other test files (and another run of this one)
 * leave in the shared database are outside every window. Every login here
 * is a member: an Admin user needs the brain's Admin workspace, which this
 * shared database may not hold, so the pick between members and every
 * login is box-usage.test.ts's (usageFromCounts).
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test server/web/lib/box-usage.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureTestAnchor } from '@mantle/db/test-support';
import { shapeBoxStatus } from '@mantle/tools';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

const NOW = new Date(Date.UTC(2100 + Math.floor(Math.random() * 800), 2, 10, 12, 30));
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

describe.skipIf(!URL)('box usage: the counts', () => {
  let m: typeof import('@mantle/db');
  let sql: ReturnType<typeof postgres>;
  let anchor = '';
  const tag = `box-usage-${randomUUID().slice(0, 8)}`;
  // Six logins that are not Admin users: two that act, one that only
  // signed in, one disabled, one that only the system works for, one with
  // only an open client.
  const chatter = randomUUID();
  const desktop = randomUUID();
  const signer = randomUUID();
  const gone = randomUUID();
  const idle = randomUUID();
  const present = randomUUID();
  const logins = [chatter, desktop, signer, gone, idle, present];
  const page = randomUUID();
  const file = randomUUID();
  const app = randomUUID();

  const trace = (
    login: string,
    kind: string,
    subjectKind: string,
    at: string,
    data: Record<string, unknown> = {},
    subjectId: string = randomUUID(),
  ) => sql`
    insert into traces (owner_id, kind, subject_id, subject_kind, status, started_at, login_id, data)
    values (${anchor}, ${kind}::trace_kind, ${subjectId}, ${subjectKind}, 'success', ${at},
            ${login}, ${sql.json(data as never)})`;
  const call = (login: string, via: string, at: string, session: string = randomUUID()) => sql`
    insert into mcp_calls (login_id, via, session_id, tool, args, ok, duration_ms, result_bytes,
                           created_at)
    values (${login}, ${via}, ${session}, 'search', '{}'::jsonb, true, 1, 2, ${at})`;
  const appRow = (login: string, kind: string, via: string, at: string) => sql`
    insert into app_access_log (owner_id, app_node_id, actor_id, kind, detail, created_at)
    values (${anchor}, ${app}, ${login}, ${kind}, ${sql.json({ via })}, ${at})`;
  const opened = (login: string, node: string, at: string) => sql`
    insert into item_marks (actor_id, node_id, open_count, opened_at)
    values (${login}, ${node}, 1, ${at})`;

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    m = await import('@mantle/db');
    // Fixtures go through their own superuser client, not the app pool: under
    // the runtime-role lane the app pool logs in as mantle_runtime.
    sql = postgres(URL!, { max: 2, prepare: false, onnotice: () => {} });
    anchor = await ensureTestAnchor(sql as unknown as Parameters<typeof ensureTestAnchor>[0]);
    for (const [i, id] of logins.entries()) {
      await sql`insert into auth.users
                  (id, email, password_hash, role, display_name, disabled_at, last_login_at)
                values (${id}, ${`${tag}-${i}@example.com`}, 'x', 'member', ${`${tag} ${i}`},
                        ${id === gone ? ago(DAY) : null}, ${id === signer ? ago(2 * DAY) : null})`;
    }
    for (const [id, type] of [
      [page, 'page'],
      [file, 'file'],
      [app, 'app'],
    ] as const) {
      await sql`insert into nodes (id, owner_id, type, title, path)
                values (${id}, ${anchor}, ${type}::node_type, ${`${tag} ${type}`}, 'usage')`;
    }

    // chatter: a turn this week (two traces over one message: a retry), a
    // turn the week before, an upload, a note, an opened file.
    const message = randomUUID();
    await trace(chatter, 'responder_turn', 'assistant_message', ago(HOUR), {}, message);
    await trace(chatter, 'responder_turn', 'assistant_message', ago(HOUR - MIN), {}, message);
    await trace(chatter, 'responder_turn', 'team_turn', ago(10 * DAY));
    await trace(chatter, 'content_ingest', 'node', ago(DAY), { source: 'file_upload' });
    await trace(chatter, 'content_ingest', 'node', ago(8 * DAY), { source: 'note_create' });
    await opened(chatter, file, ago(6 * DAY));

    // desktop: works from a connector only. Two work sessions this week
    // (three calls), one the week before, an opened page, an app opened 20
    // days ago and again 26 hours ago.
    const session = randomUUID();
    await call(desktop, 'oauth', ago(2 * DAY), session);
    await call(desktop, 'oauth', ago(2 * DAY - MIN), session);
    await call(desktop, 'oauth', ago(3 * DAY));
    await call(desktop, 'stdio', ago(9 * DAY));
    await opened(desktop, page, ago(3 * DAY));
    await appRow(desktop, 'auth', 'member', ago(20 * DAY));
    await appRow(desktop, 'auth', 'member', ago(26 * HOUR));

    // signer: signed in two days ago (the login row), and nothing else.

    // present: a client open five minutes ago, and nothing else. An app
    // left open is no sign of a person.
    await sql`insert into login_presence (login_id, last_active_at)
              values (${present}, ${ago(5 * MIN)})`;

    // gone: disabled, with a turn an hour ago.
    await trace(gone, 'responder_turn', 'assistant_message', ago(HOUR));

    // idle: every row here is the system's or a program's work in this
    // login's name. None is a sign of the person.
    await trace(idle, 'responder_turn', 'run', ago(HOUR), { surface: 'runs' });
    await trace(idle, 'extractor_run', 'node', ago(HOUR));
    await trace(idle, 'heartbeat_fire', 'heartbeat', ago(HOUR));
    await trace(idle, 'run_item', 'run_item', ago(HOUR));
    await trace(idle, 'manual', 'app_timer', ago(HOUR));
    await trace(idle, 'content_ingest', 'node', ago(HOUR), { source: 'agent_tool' });
    await trace(idle, 'content_ingest', 'node', ago(HOUR), { source: 'extractor' });
    await trace(idle, 'content_ingest', 'node', ago(HOUR), { source: 'file_edit' });
    await trace(idle, 'content_ingest', 'node', ago(HOUR), { source: 'sync_create' });
    await call(idle, 'key', ago(HOUR));
    await call(idle, 'peer', ago(HOUR));
    await appRow(idle, 'tool', 'timer', ago(HOUR));
    await appRow(idle, 'tool', 'member', ago(HOUR));
    await appRow(idle, 'db', 'member', ago(HOUR));
    await appRow(idle, 'error', 'member', ago(HOUR));
    await appRow(idle, 'auth', 'team', ago(HOUR));
  }, 120_000);

  afterAll(async () => {
    await sql`delete from traces where login_id in ${sql(logins)}`;
    await sql`delete from login_presence where login_id in ${sql(logins)}`;
    await sql`delete from nodes where id in ${sql([page, file, app])}`;
    await sql`delete from auth.users where id in ${sql(logins)}`;
    await sql.end();
    await m.closeDb();
  });

  it('counts the strong signs of people, and nothing else', async () => {
    const { collectUsage } = await import('./box-usage');
    const u = await m.runAsSystem('test:box-usage', () => collectUsage(anchor, NOW));

    // The enabled logins: ours are five of them, the disabled one is none.
    expect(u.people.total).toBeGreaterThanOrEqual(5);
    expect(u.members.total).toBeGreaterThanOrEqual(5);
    // chatter today; desktop and signer within the week; present, idle and
    // gone never.
    expect(u.people.active1d).toBe(1);
    expect(u.people.active7d).toBe(3);
    expect(u.people.active30d).toBe(3);
    expect(u.members).toMatchObject({ active7d: 3, active30d: 3 });

    expect(u.week).toEqual({
      turns: [1, 1],
      connectorSessions: [2, 1],
      itemsAdded: [1, 1],
      appsOpened: [1, 0],
    });
    expect(u.itemsOpened7d).toBe(2);
    expect(u.areas30d).toEqual({
      chat: 1,
      files: 1,
      pages: 1,
      notes: 0,
      tables: 0,
      present: 0,
      draw: 0,
      apps: 1,
      tasks: 0,
      recall: 0,
      connector: 1,
    });

    expect(u.daysSinceActive).toBe(0);
    // Two people in 30 days and one this week: active, whatever the total.
    expect(u.state).toBe('active');

    // The tool's shape keeps it whole.
    const status = { schema: 1, usage: u } as never;
    expect(shapeBoxStatus(status)?.usage).toEqual(u);
  }, 60_000);

  it('a box whose people stopped: the days since, and stale', async () => {
    const { collectUsage } = await import('./box-usage');
    const later = new Date(NOW.getTime() + 40 * DAY);
    const u = await m.runAsSystem('test:box-usage', () => collectUsage(anchor, later));
    expect(u.people).toMatchObject({ active1d: 0, active7d: 0, active30d: 0 });
    expect(u.week.turns).toEqual([0, 0]);
    expect(u.week.connectorSessions).toEqual([0, 0]);
    expect(u.areas30d.connector).toBe(0);
    // Past 30 days the sign is a sign-in or an opened item: the sign-in,
    // two days before the first `now`.
    expect(u.daysSinceActive).toBe(42);
    expect(u.state).toBe('stale');
  }, 60_000);
});
