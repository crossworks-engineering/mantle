/**
 * The client's talk over /api/mcp (plan 8a2019f2, P0 and P1), on a real
 * migrated Postgres through the real app, signed in as Claude desktop is
 * (OAuth), each login with its own grant:
 *
 *  - `chat_record` by a member: the question and answer land in the
 *    member's OWN thread with its workspace's assistant (login_id the
 *    member, channel mcp, a trace), and its facts become one note tagged
 *    `learned` (through note_create);
 *  - `chat_record` by an Admin user: its own thread with the web default
 *    responder, never the member's;
 *  - an API key lists none of the three (a key needs them named), and a
 *    call of `chat_record` it does not list writes nothing;
 *  - `brain_brief` for a member: the Q5 line first, its workspace and
 *    assistant, its own digest, never the owner's Journal;
 *  - `skill_get` reads an enabled skill for a member, and refuses a disabled
 *    one with the way to find a slug.
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test server/web/lib/mcp-chat-record.db.test.ts
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  asSuperuser,
  createMigratedScratchDatabase,
  ensureTestAnchor,
  ensureWorkspace,
  runWorkspacesSwitch,
  superuserClient,
} from '@mantle/db/test-support';

const DB_URL = process.env.MANTLE_TEST_DATABASE_URL;
const PUBLIC = 'https://brain.example.invalid';
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';

type Row = Record<string, unknown>;
type Json = Record<string, unknown>;
type ToolResult = { isError?: boolean; content: Array<{ type: string; text: string }> };

describe.skipIf(!DB_URL)('the client talk tools over /api/mcp', () => {
  let m: typeof import('@mantle/db');
  let sql: Parameters<typeof m.ensureViewerRoles>[0];
  let app: import('hono').Hono;
  let tokens: typeof import('./auth/tokens');
  let scratch: Awaited<ReturnType<typeof createMigratedScratchDatabase>> | undefined;
  let anchor = '';
  const tag = `chatrec-${randomUUID().slice(0, 8)}`;
  const PASSWORD = 'a long enough password';
  const admin = randomUUID();
  const member = randomUUID();
  const ownerAgent = randomUUID();
  const opsAgent = randomUUID();
  const emailOf = (s: string) => `${tag}-${s}@example.com`;
  let ip = 0;

  const call = async (
    path: string,
    init: { method?: string; cookie?: string; bearer?: string; body?: unknown } = {},
  ) => {
    ip += 1;
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
      'x-forwarded-for': `198.51.100.${ip % 250}`,
    };
    if (init.cookie) headers.cookie = init.cookie;
    if (init.bearer) headers.authorization = `Bearer ${init.bearer}`;
    return app.request(path, {
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  };
  const cookieOf = (id: string) => `mantle_session=${tokens.buildSessionCookie(id).value}`;
  /** A key made by `as` for its own login. */
  const makeKey = async (as: string, access: 'read' | 'read_write') => {
    const res = await call('/api/access-keys', {
      method: 'POST',
      cookie: cookieOf(as),
      body: { name: 'Chat record test', access, areas: null, password: PASSWORD },
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { secret: string }).secret;
  };

  /** Sign in as an MCP client does: register, consent, exchange. The
   *  login's access token. */
  const signIn = async (login: string) => {
    const form = (path: string, body: Record<string, string>, cookie?: string) => {
      ip += 1;
      return app.request(path, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-forwarded-for': `198.51.100.${ip % 250}`,
          ...(cookie ? { cookie } : {}),
        },
        body: new URLSearchParams(body).toString(),
      });
    };
    const reg = await call('/api/oauth/register', {
      method: 'POST',
      body: {
        client_name: 'Claude',
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      },
    });
    expect(reg.status).toBe(201);
    const clientId = ((await reg.json()) as { client_id: string }).client_id;
    const verifier = randomBytes(32).toString('base64url');
    const q = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      state: 'st',
      scope: 'mcp',
    });
    const page = await call(`/api/oauth/authorize?${q}`, { cookie: cookieOf(login) });
    expect(page.status).toBe(200);
    const consentToken = /name="consent_token" value="([^"]+)"/.exec(await page.text())?.[1];
    expect(consentToken).toBeTruthy();
    const allowBody = Object.fromEntries(q);
    delete allowBody.response_type;
    const allow = await form(
      '/api/oauth/authorize',
      { ...allowBody, decision: 'allow', consent_token: consentToken!, password: PASSWORD },
      cookieOf(login),
    );
    expect(allow.status).toBe(302);
    const code = new URL(allow.headers.get('location')!).searchParams.get('code')!;
    const exchange = await form('/api/oauth/token', {
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT,
      client_id: clientId,
      code_verifier: verifier,
    });
    expect(exchange.status).toBe(200);
    return ((await exchange.json()) as { access_token: string }).access_token;
  };

  /** One JSON-RPC call to /api/mcp (the full list); its result. */
  let rpcId = 0;
  const rpc = async (bearer: string, method: string, params: Json = {}) => {
    rpcId += 1;
    const res = await call('/api/mcp?tools=full', {
      method: 'POST',
      bearer,
      body: { jsonrpc: '2.0', id: rpcId, method, params },
    });
    const text = await res.text();
    const data = text.startsWith('{')
      ? text
      : (text
          .split('\n')
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trim())
          .pop() ?? '{}');
    expect(res.status, `${method}: ${text.slice(0, 300)}`).toBe(200);
    return (JSON.parse(data) as { result: unknown }).result;
  };
  const tool = async (bearer: string, name: string, args: Json) =>
    (await rpc(bearer, 'tools/call', { name, arguments: args })) as ToolResult;
  const listed = async (bearer: string) =>
    ((await rpc(bearer, 'tools/list')) as { tools: Array<{ name: string }> }).tools.map(
      (t) => t.name,
    );

  beforeAll(async () => {
    scratch = await createMigratedScratchDatabase(DB_URL!);
    process.env.DATABASE_URL = scratch.url;
    process.env.MANTLE_PUBLIC_URL = PUBLIC;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    process.env.SESSION_SECRET = 'chat-record-db-test-secret-32-chars-plus-more';
    delete process.env.MANTLE_DETACHED_DEV;
    m = await import('@mantle/db');
    sql = (m.systemDb as unknown as { $client: typeof sql }).$client;
    tokens = await import('./auth/tokens');
    anchor = await ensureTestAnchor(sql);
    const hash = bcrypt.hashSync(PASSWORD, 4);
    await asSuperuser()`insert into auth.users (id, email, password_hash, role, display_name) values
      (${admin}, ${emailOf('admin')}, ${hash}, 'admin', 'Ada Admin'),
      (${member}, ${emailOf('member')}, ${hash}, 'member', 'Mia Member')`;
    await runWorkspacesSwitch(scratch.url);
    // The web default responder (an Admin user's thread), and the assistant
    // of the member's workspace.
    await asSuperuser()`insert into agents (id, owner_id, slug, name, model, system_prompt, role, enabled, skill_slugs) values
      (${ownerAgent}, ${anchor}, ${`${tag}-rea`}, 'Rea', 'test/model', 'You are a test.', 'assistant', true, '{}'),
      (${opsAgent}, ${anchor}, ${`${tag}-ops`}, 'Ops helper', 'test/model', 'You are a test.', 'assistant', true, ${[`${tag}-steps`]})`;
    // A fixture write, on a superuser client (the system pool is the narrow
    // role under the runtime-role lane).
    const su = superuserClient(scratch.url);
    const opsWs = await (async () => {
      try {
        await su`select set_config('mantle.actor', 'system:test', false)`;
        return await ensureWorkspace(su, `${tag} Ops`, {
          logins: [member],
          assistantId: opsAgent,
        });
      } finally {
        await su.end();
      }
    })();
    await asSuperuser()`insert into skills (owner_id, slug, name, description, instructions, enabled) values
      (${anchor}, ${`${tag}-steps`}, 'Pump steps', 'How to read a pump sheet.', '1. Open the sheet. 2. Read the seals.', true),
      (${anchor}, ${`${tag}-off`}, 'Old steps', 'Off.', 'Never.', false)`;
    // The owner's Journal (never in a member's brief) and one digest of the
    // member's own thread (its Recent work).
    await asSuperuser()`insert into nodes (owner_id, type, title, path, data) values
      (${anchor}, 'journal', 'Who I am', 'journal',
       ${JSON.stringify({ kind: 'identity', body: `${tag} owner identity line` })}::text::jsonb)`;
    // Homed in the assistant's workspace, as the summarizer homes it.
    const digestId = randomUUID();
    await asSuperuser()`insert into nodes (id, owner_id, type, title, path, tags, login_id, data) values
      (${digestId}, ${anchor}, 'note', ${`${tag} pump digest`}, 'conversations',
       array['conversation-digest']::text[], ${member},
       ${JSON.stringify({ kind: 'conversation_digest', agent_id: opsAgent, login_id: member })}::text::jsonb)`;
    await asSuperuser()`delete from item_grants where node_id = ${digestId}`;
    await asSuperuser()`insert into item_grants (node_id, workspace_id, is_home)
      values (${digestId}, ${opsWs}, true)`;
    // A team lesson of the member's workspace (plan 8a2019f2 P3), and one
    // of Admin, which the member does not read.
    for (const [text, ws] of [
      [`${tag} read the rows before a vision call`, opsWs],
      [`${tag} an Admin only lesson`, null],
    ] as const) {
      const id = randomUUID();
      await asSuperuser()`insert into nodes (id, owner_id, type, title, path, tags, data) values
        (${id}, ${anchor}, 'note', ${text}, 'notes', array['team-lesson']::text[],
         ${JSON.stringify({ kind: 'team_lesson', content: text })}::text::jsonb)`;
      if (ws) {
        await asSuperuser()`delete from item_grants where node_id = ${id}`;
        await asSuperuser()`insert into item_grants (node_id, workspace_id, is_home)
          values (${id}, ${ws}, true)`;
      }
    }
    const { createApp } = await import('../server/app');
    app = await createApp();
    // The connector is off on a new brain (Settings > MCP).
    const on = await call('/api/mcp-settings', {
      method: 'PATCH',
      cookie: cookieOf(admin),
      body: { enabled: true },
    });
    expect(on.status).toBe(200);
  }, 180_000);

  afterAll(async () => {
    await m?.closeDb();
    await scratch?.drop();
  });

  it("a member's record lands in its own thread with its workspace assistant; facts become a learned note", async () => {
    const key = await signIn(member);
    expect(await listed(key)).toEqual(
      expect.arrayContaining(['chat_record', 'brain_brief', 'skill_get']),
    );
    const res = await tool(key, 'chat_record', {
      question: 'Which pumps had seal failures?',
      answer: 'Two of them, from the maintenance sheet.',
      facts: ['Pump A seals fail every four months'],
    });
    expect(res.isError ?? false, res.content[0]?.text).toBe(false);
    const out = JSON.parse(res.content[0]!.text) as Json;
    expect(out).toMatchObject({ saved: true, thread: { agent: { name: 'Ops helper' } } });

    const turns = await asSuperuser()<Row[]>`
      select direction, text, channel, login_id::text as login, agent_id::text as agent
        from assistant_messages where owner_id = ${anchor} and channel = 'mcp'
       order by created_at`;
    expect(turns).toEqual([
      {
        direction: 'inbound',
        text: 'Which pumps had seal failures?',
        channel: 'mcp',
        login: member,
        agent: opsAgent,
      },
      {
        direction: 'outbound',
        text: 'Two of them, from the maintenance sheet.',
        channel: 'mcp',
        login: member,
        agent: opsAgent,
      },
    ]);
    const traces = await asSuperuser()<Row[]>`
      select login_id::text as login from traces where data->>'surface' = 'mcp_chat_record'`;
    expect(traces).toEqual([{ login: member }]);

    const notes = await asSuperuser()<Row[]>`
      select title from nodes
       where owner_id = ${anchor} and type = 'note' and tags @> array['learned']::text[]`;
    expect(notes).toHaveLength(1);
    // Homed where a note the member makes by hand lands: its own private
    // workspace, not the assistant's.
    const home = await asSuperuser()<Row[]>`
      select w.name, w.id::text as id from nodes n
        join item_grants g on g.node_id = n.id and g.is_home
        join workspaces w on w.id = g.workspace_id
       where n.owner_id = ${anchor} and n.tags @> array['learned']::text[]`;
    expect(home).toHaveLength(1);
    expect((home[0] as unknown as Row).name).toBe('Mia Member (only you)');
    // Titled from the first fact: the question stays in the thread.
    expect(notes[0]).toMatchObject({ title: 'Learned: Pump A seals fail every four months' });
  });

  it("an Admin user's record lands in its own thread with the web default responder", async () => {
    const key = await signIn(admin);
    const res = await tool(key, 'chat_record', { question: 'q from admin', answer: 'a' });
    expect(res.isError ?? false, res.content[0]?.text).toBe(false);
    const rows = await asSuperuser()<Row[]>`
      select login_id::text as login, agent_id::text as agent from assistant_messages
       where owner_id = ${anchor} and channel = 'mcp' and text in ('q from admin', 'a')`;
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r).toEqual({ login: admin, agent: ownerAgent });
  });

  it('an API key lists none of the three unless named; a call of an unlisted chat_record writes nothing', async () => {
    const count = async () =>
      asSuperuser()<Row[]>`select count(*)::int as n from assistant_messages where channel = 'mcp'`;
    const before = await count();
    // A read_write key: not named, so not listed, and its call writes
    // nothing (the naming rule alone, not the read-only one).
    const writerKey = await makeKey(member, 'read_write');
    const writer = await listed(writerKey);
    expect(writer).not.toContain('chat_record');
    expect(writer).not.toContain('brain_brief');
    expect(writer).not.toContain('skill_get');
    for (const key of [writerKey, await makeKey(member, 'read')]) {
      const res = (await rpc(key, 'tools/call', {
        name: 'chat_record',
        arguments: { question: 'q', answer: 'a' },
      })) as ToolResult | undefined;
      expect(res?.isError ?? true).toBe(true);
    }
    expect(await count()).toEqual(before);
  });

  it('brain_brief tells a member what is kept, its workspace and assistant, and no Journal', async () => {
    const key = await signIn(member);
    const res = await tool(key, 'brain_brief', {});
    expect(res.isError ?? false, res.content[0]?.text).toBe(false);
    const text = res.content[0]!.text;
    expect(text.split('\n')[0]).toMatch(/^This memory core keeps the questions, answers and facts/);
    expect(text).toContain(`${tag} Ops`);
    expect(text).toContain('assistant Ops helper');
    expect(text).toContain(`${tag}-steps: Pump steps`);
    expect(text).toContain(`${tag} pump digest`);
    expect(text).not.toContain(`${tag} owner identity line`);
    expect(text).not.toContain('## Lessons');
    // Its workspace's team lesson, never one only Admin holds.
    expect(text).toContain('## Team lessons');
    expect(text).toContain(`- ${tag} read the rows before a vision call`);
    expect(text).not.toContain(`${tag} an Admin only lesson`);
  });

  it('skill_get reads an enabled skill, and refuses a disabled one with the way to find a slug', async () => {
    const key = await signIn(member);
    const ok = await tool(key, 'skill_get', { slug: `${tag}-steps` });
    expect(ok.isError ?? false, ok.content[0]?.text).toBe(false);
    expect(JSON.parse(ok.content[0]!.text)).toEqual({
      slug: `${tag}-steps`,
      name: 'Pump steps',
      description: 'How to read a pump sheet.',
      instructions: '1. Open the sheet. 2. Read the seals.',
    });
    const off = await tool(key, 'skill_get', { slug: `${tag}-off` });
    expect(off.isError).toBe(true);
    expect(off.content[0]!.text).toMatch(/brain_brief lists the skills/);
  });
});
