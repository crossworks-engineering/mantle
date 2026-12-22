/**
 * The MCP session digest and the team lessons it writes (plan 8a2019f2, P2
 * and P3), on a real migrated Postgres. Only the model call, the worker
 * lookup and the embedder are faked.
 *
 *  - a login's new session digests the session before it, once: one model
 *    call, one digest note, the login's own row in its assistant's
 *    workspace; a second notify makes no second call;
 *  - a session under three calls, a peer's session and a login with no
 *    assistant cost no model call;
 *  - a lesson lands in each workspace of the login that reads every item
 *    the session touched, and in no other; the login's own learned note
 *    does not hold it back; a lesson with a number is dropped;
 *  - a workspace keeps one copy of a lesson it already holds;
 *  - a colleague of that workspace reads the lesson, a login outside it
 *    does not, and nobody but the login reads its digest.
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test server/api/src/agent/mcp-session-digest.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  asSuperuser,
  createMigratedScratchDatabase,
  ensureTestAnchor,
  ensureWorkspace,
  runWorkspacesSwitch,
  superuserClient,
} from '@mantle/db/test-support';

const DB_URL = process.env.MANTLE_TEST_DATABASE_URL;

const h = vi.hoisted(() => ({ calls: [] as string[], lessons: [] as string[] }));

vi.mock('@mantle/embeddings', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  embedBatch: vi.fn(async (_o: string, texts: string[]) => texts.map(() => null)),
}));

vi.mock('@mantle/db', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getDefaultWorker: vi.fn(async () => ({
    id: randomUUID(),
    slug: 'summarizer-test',
    provider: 'openrouter',
    model: 'test/flash-lite',
    apiKeyId: null,
    baseUrl: null,
    viaTailnet: false,
    backupEnabled: false,
    params: {},
    systemPrompt: null,
  })),
  bumpWorkerUsage: vi.fn(async () => {}),
}));

vi.mock('@mantle/runtime/agent', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveChatKey: vi.fn(async () => ({ ok: true, apiKey: 'sk-test' })),
  chatWithFailover: vi.fn(async (_o: string, _r: unknown, opts: { messages: unknown[] }) => {
    h.calls.push(JSON.stringify(opts.messages));
    return {
      result: {
        text: JSON.stringify({
          label: 'Seal Review',
          summary: 'The person searched the seal records and read a page.',
          lessons: h.lessons,
        }),
        tokensIn: 10,
        tokensOut: 10,
        model: 'test/flash-lite',
      },
      failedOver: false,
      usedProvider: 'openrouter',
    };
  }),
}));

type Row = Record<string, unknown>;

const ROWS = 'Read the rows of a sheet with the row reader before any vision call.';
const INDEX = 'Open the drawing index of a unit before a search by tag name.';
const WITH_NUMBER = 'Pump P-101 failed 3 times, so check its seal plan first.';

describe.skipIf(!DB_URL)('the MCP session digest and team lessons', () => {
  let m: typeof import('@mantle/db');
  let content: typeof import('@mantle/content');
  let digestPrevious: (typeof import('./mcp-session-digest'))['digestPreviousMcpSession'];
  let scratch: Awaited<ReturnType<typeof createMigratedScratchDatabase>> | undefined;
  let anchor = '';
  let ops = '';
  let lab = '';
  /** The workspace the switch gives every member. */
  let team = '';
  const tag = `mcpdig-${randomUUID().slice(0, 8)}`;
  const mia = randomUUID();
  const cal = randomUUID();
  const lou = randomUUID();
  const opsAgent = randomUUID();
  const pageOps = randomUUID();
  const pageLab = randomUUID();
  const learned = randomUUID();

  /** A session of `login`: `n` calls, `agoMin` minutes ago, naming `items`. */
  const session = async (
    login: string,
    n: number,
    agoMin: number,
    items: string[] = [],
    via = 'oauth',
  ) => {
    const id = randomUUID();
    for (let i = 0; i < n; i++) {
      await asSuperuser()`
        insert into mcp_calls (login_id, via, session_id, tool, args, ok, duration_ms, item_ids, result_bytes, created_at)
        values (${login}, ${via}, ${id}, 'search', ${JSON.stringify({ q: `${tag} seals` })}::text::jsonb,
                true, 5, ${items}::uuid[], 10,
                now() - make_interval(mins => ${agoMin}) + make_interval(secs => ${i}))`;
    }
    return id;
  };
  const run = (newSession: string) =>
    m.runAsSystem('listen:mcp-session-due', () => digestPrevious(anchor, newSession));
  const lessonsIn = async (ws: string) =>
    (
      (await asSuperuser()<Row[]>`
        select n.data->>'content' as content from nodes n
          join item_grants g on g.node_id = n.id and g.is_home
         where n.owner_id = ${anchor} and n.tags @> array['team-lesson']::text[]
           and g.workspace_id = ${ws} order by 1`) as unknown as Row[]
    ).map((r) => String(r.content));
  const item = async (id: string, type: string, title: string, home: string, tags: string[]) => {
    await asSuperuser()`insert into nodes (id, owner_id, type, title, path, tags, data)
      values (${id}, ${anchor}, ${type}, ${title}, ${type === 'page' ? 'pages' : 'notes'},
              ${tags}::text[], '{}'::jsonb)`;
    await asSuperuser()`delete from item_grants where node_id = ${id}`;
    await asSuperuser()`insert into item_grants (node_id, workspace_id, is_home)
      values (${id}, ${home}, true)`;
  };

  beforeAll(async () => {
    scratch = await createMigratedScratchDatabase(DB_URL!);
    process.env.DATABASE_URL = scratch.url;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    m = await import('@mantle/db');
    content = await import('@mantle/content');
    digestPrevious = (await import('./mcp-session-digest')).digestPreviousMcpSession;
    const sql = (m.systemDb as unknown as { $client: Parameters<typeof ensureTestAnchor>[0] })
      .$client;
    anchor = await ensureTestAnchor(sql);
    for (const [id, name] of [
      [mia, 'mia'],
      [cal, 'cal'],
      [lou, 'lou'],
    ] as const) {
      await asSuperuser()`insert into auth.users (id, email, password_hash, role, display_name)
        values (${id}, ${`${tag}-${name}@example.com`}, 'x', 'member', ${name})`;
    }
    await runWorkspacesSwitch(scratch.url);
    await asSuperuser()`insert into agents (id, owner_id, slug, name, model, system_prompt, role, enabled)
      values (${opsAgent}, ${anchor}, ${`${tag}-ops`}, 'Ops helper', 'test/model', 'You are a test.', 'assistant', true)`;
    const su = superuserClient(scratch.url);
    try {
      await su`select set_config('mantle.actor', 'system:test', false)`;
      // Mia is in both; Cal only in Ops; Lou only in Lab.
      ops = await ensureWorkspace(su, `${tag} Ops`, { logins: [mia, cal], assistantId: opsAgent });
      lab = await ensureWorkspace(su, `${tag} Lab`, { logins: [mia, lou] });
    } finally {
      await su.end();
    }
    const [t] = await asSuperuser()<Row[]>`
      select id::text as id from workspaces where owner_id = ${anchor} and name = 'Team'`;
    team = String((t as unknown as Row).id);
    await item(pageOps, 'page', `${tag} seal page`, ops, []);
    await item(pageLab, 'page', `${tag} lab page`, lab, []);
    // Mia's own facts note, where chat_record puts it: read by no team.
    await item(learned, 'note', `${tag} learned`, lab, ['learned']);
    await asSuperuser()`update nodes set login_id = ${mia} where id = ${learned}`;
  }, 180_000);

  afterAll(async () => {
    await m?.closeDb();
    await scratch?.drop();
  });

  it('digests the session before a new one, once, as the login own row', async () => {
    h.lessons = [ROWS, WITH_NUMBER];
    const first = await session(mia, 4, 300, [pageOps, learned]);
    const second = await session(mia, 1, 260);
    await run(second);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]).toContain(`${tag} seals`);

    const digests = await asSuperuser()<Row[]>`
      select n.login_id::text as login, n.tags, n.data, g.workspace_id::text as home
        from nodes n join item_grants g on g.node_id = n.id and g.is_home
       where n.owner_id = ${anchor} and n.data->>'mcp_session_id' = ${first}`;
    expect(digests).toHaveLength(1);
    const d = digests[0] as unknown as { login: string; tags: string[]; data: Row; home: string };
    expect(d.login).toBe(mia);
    expect(d.home).toBe(ops);
    expect(d.tags).toEqual(expect.arrayContaining(['conversation-digest', 'mcp-session']));
    expect(d.data).toMatchObject({
      kind: 'conversation_digest',
      agent_id: opsAgent,
      login_id: mia,
      topic: 'Seal Review',
      source_call_count: 4,
    });

    // The page is read in Ops only, so the lesson goes to Ops only. The
    // learned note did not hold it back; the lesson with a number is gone.
    expect(await lessonsIn(ops)).toEqual([ROWS]);
    expect(await lessonsIn(lab)).toEqual([]);
    // Read by its home workspace and no other, and no login's own row.
    const all = await asSuperuser()<Row[]>`
      select login_id, read_ws from nodes where owner_id = ${anchor} and tags @> array['team-lesson']::text[]`;
    expect(all).toEqual([{ login_id: null, read_ws: [ops] }]);

    await run(second);
    expect(h.calls).toHaveLength(1);
    expect(await lessonsIn(ops)).toEqual([ROWS]);
  });

  it('a session with no item teaches every workspace of the login, one copy each', async () => {
    h.lessons = [`${ROWS.slice(0, -1)}!`, INDEX];
    await session(mia, 3, 200);
    await run(await session(mia, 1, 160));
    expect(h.calls).toHaveLength(2);
    // What Ops knows was shown to the model, and its copy is not doubled.
    expect(h.calls[1]).toContain('Lessons already known:');
    expect(h.calls[1]).toContain(ROWS);
    expect(await lessonsIn(ops)).toEqual([INDEX, ROWS].sort());
    // Lab and Team (every member's workspace) held none: both lessons each.
    expect((await lessonsIn(lab)).sort()).toEqual([INDEX, `${ROWS.slice(0, -1)}!`].sort());
    expect((await lessonsIn(team)).sort()).toEqual([INDEX, `${ROWS.slice(0, -1)}!`].sort());
  });

  it('an item no workspace of the login reads holds every lesson back', async () => {
    h.lessons = ['Ask the owner of a folder before a move of its pages elsewhere.'];
    const count = async () =>
      (await lessonsIn(ops)).length +
      (await lessonsIn(lab)).length +
      (await lessonsIn(team)).length;
    const before = await count();
    // Both pages: Ops does not read the Lab page, Lab does not read the Ops one.
    await session(mia, 3, 100, [pageOps, pageLab]);
    await run(await session(mia, 1, 60));
    expect(h.calls).toHaveLength(3);
    expect(await count()).toBe(before);
  });

  it('a key session gets its digest and teaches no team', async () => {
    h.lessons = ['Check the revision of a drawing before a read of its line list.'];
    const calls = h.calls.length;
    const first = await session(cal, 3, 200, [], 'key');
    await run(await session(cal, 1, 160, [], 'key'));
    expect(h.calls).toHaveLength(calls + 1);
    const digests = await asSuperuser()<Row[]>`
      select 1 as one from nodes where data->>'mcp_session_id' = ${first}`;
    expect(digests).toHaveLength(1);
    expect([...(await lessonsIn(ops)), ...(await lessonsIn(team))]).not.toContain(h.lessons[0]);
  });

  it('a login past its daily digests costs no call until a day has passed', async () => {
    h.lessons = [];
    // Cal has one digest today (the key session); eleven more reach the cap.
    for (let i = 0; i < 11; i++) {
      await asSuperuser()`insert into nodes (owner_id, type, title, path, tags, login_id, data)
        values (${anchor}, 'note', ${`${tag} filler ${i}`}, 'notes',
                array['conversation-digest', 'mcp-session']::text[], ${cal}, '{}'::jsonb)`;
    }
    const calls = h.calls.length;
    const capped = await session(cal, 4, 120);
    const next = await session(cal, 1, 80);
    await run(next);
    expect(h.calls).toHaveLength(calls);
    // A day later the same session is digested.
    await asSuperuser()`update nodes set created_at = now() - interval '25 hours'
      where owner_id = ${anchor} and title like ${`${tag} filler %`}`;
    await run(next);
    expect(h.calls).toHaveLength(calls + 1);
    const made = await asSuperuser()<Row[]>`
      select 1 as one from nodes where data->>'mcp_session_id' = ${capped}`;
    expect(made).toHaveLength(1);
  });

  it('a short session, a peer session and a login with no assistant cost no call', async () => {
    const calls = h.calls.length;
    await session(cal, 2, 90);
    await run(await session(cal, 1, 0));
    await session(cal, 5, 90, [], 'peer');
    await run(await session(cal, 1, 0, [], 'peer'));
    // Lou's only workspace has no assistant.
    await session(lou, 5, 90);
    await run(await session(lou, 1, 0));
    await run('not-a-session');
    expect(h.calls).toHaveLength(calls);
  });

  it('the workspace reads a lesson, a login outside it does not; a digest is its login own', async () => {
    const titlesFor = (login: string) =>
      m.withViewer({ login }, async () => ({
        lessons: await content.listTeamLessons(anchor, { limit: 20 }),
        digests: (await content.listNotes(anchor, { tag: 'conversation-digest', limit: 20 })).map(
          (n) => n.title,
        ),
      }));
    const calSees = await titlesFor(cal);
    // Cal reads Ops and Team, never Lab's copies; Lou reads Lab and Team,
    // never the lesson only Ops holds.
    expect(calSees.lessons.sort()).toEqual(
      [...(await lessonsIn(ops)), ...(await lessonsIn(team))].sort(),
    );
    // Cal's own digests only, never one of Mia's three.
    const mias = await asSuperuser()<Row[]>`
      select title from nodes where login_id = ${mia} and tags @> array['mcp-session']::text[]`;
    expect(mias).toHaveLength(3);
    expect(calSees.digests.length).toBeGreaterThan(0);
    const miaSees = await titlesFor(mia);
    expect(miaSees.digests).toHaveLength(3);
    const louSees = await titlesFor(lou);
    expect(louSees.lessons.sort()).toEqual(
      [...(await lessonsIn(lab)), ...(await lessonsIn(team))].sort(),
    );
    expect(louSees.lessons).not.toContain(ROWS);
    expect(louSees.digests).toEqual([]);

    expect(await content.teamLessonWorkspaces(anchor, randomUUID(), [])).toEqual([]);
    expect((await content.teamLessonWorkspaces(anchor, mia, [])).sort()).toEqual(
      [ops, lab, team].sort(),
    );
    expect(await content.teamLessonWorkspaces(anchor, mia, [pageOps])).toEqual([ops]);
    // An id that names no item is not an item; one login's own row is out
    // of every team's reach, unless it is that login's saved memory.
    expect(await content.teamLessonWorkspaces(anchor, mia, [pageOps, randomUUID()])).toEqual([ops]);
    expect(await content.teamLessonWorkspaces(anchor, mia, [pageOps, learned])).toEqual([ops]);
    await asSuperuser()`update nodes set login_id = ${mia} where id = ${pageOps}`;
    expect(await content.teamLessonWorkspaces(anchor, mia, [pageOps])).toEqual([]);
  });
});
