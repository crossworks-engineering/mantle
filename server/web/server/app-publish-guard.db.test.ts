/**
 * The app publish guard (owner, 2026-11-30): the draft records the login
 * that changed it last (apps.draft_updated_by, 0406), and a publish by
 * another login, or of a draft with no recorded writer, is refused until the
 * call confirms. One check, in publishApp (packages/content/src/apps.ts),
 * met by both surfaces: the MCP tool app_publish (`confirm_other_author`)
 * and the web route POST /api/apps/:id/publish (`confirmOtherAuthor`, 409
 * `reason: 'draft_other_author'`). The refusal names the writer and the
 * time; the app read (GET /api/apps/:id) gives them before Publish; a
 * confirmed publish of another's draft leaves an audit row
 * (`app.publish_other_author`: who published, whose draft).
 *
 * On a migrated scratch database, with two Admin users (the owner and a
 * second Admin user who moderates the app's home). The object store and
 * esbuild are stubbed; network is stubbed.
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test server/web/server/app-publish-guard.db.test.ts
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { asSuperuser } from '@mantle/db/test-support';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

vi.mock('@mantle/app-build', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@mantle/app-build')>();
  return {
    ...orig,
    loadRuntimeExports: async () => ({}),
    buildApp: async (source: unknown) => {
      const code = `/* ${createHash('sha256').update(JSON.stringify(source)).digest('hex')} */`;
      return { ok: true, code, errors: [], warnings: [], esbuildVersion: 'test' };
    },
  };
});
vi.mock('@mantle/storage/write', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@mantle/storage/write')>();
  return { ...orig, putContent: async () => undefined };
});

type Json = Record<string, unknown>;
type Reply = { isError?: boolean; content?: { text?: string }[] };
type Source = { entry: string; files: Record<string, string> };
type Login = 'owner' | 'admin';

const text = (r: unknown) =>
  ((r as Reply | null)?.content ?? []).map((p) => p.text ?? '').join(' ');

const PUBLISHED: Source = {
  entry: 'App.tsx',
  files: { 'App.tsx': 'export default function App() { return null; }\n' },
};
const draftOf = (tag: string): Source => ({
  entry: 'App.tsx',
  files: { 'App.tsx': `export default function App() { return <p>${tag}</p>; }\n` },
});

describe.skipIf(!URL)('the app publish guard: another login’s draft asks a confirm', () => {
  type Ts = typeof import('@mantle/db/test-support');
  let scratch: Awaited<ReturnType<Ts['createMigratedScratchDatabase']>> | undefined;
  let m: typeof import('@mantle/db');
  let ls: typeof import('@mantle/mcp-core');
  let content: typeof import('@mantle/content');
  let web: import('hono').Hono;
  let cookieOf: (id: string) => string;
  let dir = '';
  const tag = `apg${randomUUID().slice(0, 6)}`;
  const ids: Record<Login, string> = { owner: randomUUID(), admin: randomUUID() };
  let projWs = '';
  /** The audit rows the gate and the guard wrote (startCallAudit's sink). */
  const audit: import('@mantle/db').CallAuditRow[] = [];

  const x = async <T>(q: ReturnType<typeof sql>): Promise<T[]> =>
    (await m.systemDb.execute(q)) as unknown as T[];
  const email = (who: string) => `${tag}-${who}@example.invalid`;

  /** A published app homed in the project workspace both logins moderate. */
  const newApp = async (): Promise<string> => {
    const app = await m.asSystem(
      () =>
        m.withCreateHome({ createWs: projWs, privateWs: null, quiet: true }, () =>
          content.createApp(ids.owner, { title: `${tag} app`, source: PUBLISHED }),
        ),
      'test',
    );
    return app.id;
  };

  const row = async (id: string) =>
    (
      await x<{ draft: Source | null; source: Source; by: string | null }>(
        sql`select a.draft_source as draft, a.source, a.draft_updated_by::text as by
              from apps a where a.node_id = ${id}`,
      )
    )[0]!;

  /** An MCP client on the login's surface, as /api/mcp serves it. */
  const connect = async (login: Login) => {
    const { McpServer, InMemoryTransport } = await import('@modelcontextprotocol/server');
    const { Client } = await import('@modelcontextprotocol/client');
    const prepared = await ls.prepareCallerTools({
      role: 'admin',
      anchorId: ids.owner,
      loginId: ids[login],
      via: 'oauth',
      write: true,
    });
    const server = new McpServer({ name: 'test', version: '0' });
    ls.registerPreparedTools(server, prepared);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const c = new Client({ name: 'app-publish-guard', version: '0' });
    await Promise.all([server.connect(a), c.connect(b)]);
    const call = async (name: string, args: Json) => {
      const r = (await c.callTool({ name, arguments: args })) as Reply;
      expect(r.isError ?? false, `${name}: ${text(r)}`).toBe(false);
      return r;
    };
    const refused = async (name: string, args: Json) => {
      const r = (await c.callTool({ name, arguments: args })) as Reply;
      expect(r.isError ?? false, `${name}: ${text(r)}`).toBe(true);
      return text(r);
    };
    return { call, refused, close: () => c.close() };
  };

  /** A request to the real web app with the login's session. */
  const request = async (p: string, login: Login, method: string, body?: unknown) => {
    const res = await web.request(p, {
      method,
      headers: { 'content-type': 'application/json', cookie: cookieOf(ids[login]) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const out = await res.text();
    let json: Json = {};
    try {
      json = JSON.parse(out) as Json;
    } catch {
      /* not json */
    }
    return { status: res.status, text: out, json };
  };

  /** The login writes a draft over MCP and builds it. */
  const draftBy = async (login: Login, id: string): Promise<Source> => {
    const draft = draftOf(`${tag} ${login} ${randomUUID().slice(0, 4)}`);
    const c = await connect(login);
    try {
      await c.call('app_source_set', { id, ...draft });
      await c.call('app_build', { id });
    } finally {
      await c.close();
    }
    return draft;
  };

  const otherAuthorRows = async () => {
    await m.callAuditsSettled();
    return audit.filter((r) => r.action === 'app.publish_other_author');
  };

  beforeAll(async () => {
    const ts: Ts = await import('@mantle/db/test-support');
    scratch = await ts.createMigratedScratchDatabase(URL!);
    dir = await mkdtemp(path.join(tmpdir(), 'app-publish-guard-'));
    process.env.DATABASE_URL = scratch.url;
    process.env.TABLE_DB_DIR = path.join(dir, 'tables');
    process.env.APP_DB_DIR = path.join(dir, 'apps');
    process.env.FILES_DIR = path.join(dir, 'files');
    process.env.MANTLE_FILES_ROOT = path.join(dir, 'files');
    process.env.MANTLE_SPACES_ROOT = path.join(dir, 'spaces');
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    process.env.SESSION_SECRET = 'app-publish-guard-secret-at-least-32-characters!!';
    delete process.env.MANTLE_DETACHED_DEV;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('offline in the app publish guard test', { status: 503 })),
    );
    m = await import('@mantle/db');
    ls = await import('@mantle/mcp-core');
    content = await import('@mantle/content');
    await asSuperuser()(sql`insert into auth.users (id, email, password_hash, is_owner, role, display_name) values
      (${ids.owner}, ${email('owner')}, 'x', true, 'admin', 'Owner'),
      (${ids.admin}, ${email('admin')}, 'x', false, 'admin', 'Second Admin')`);
    await x(sql`insert into spaces (id, kind, login_id) values (${ids.owner}, 'brain', ${ids.owner})
      on conflict (id) do nothing`);
    await ts.runWorkspacesSwitch();
    const [proj] = await ts.superuserExec<{ id: string }>(
      scratch.url,
      sql`insert into workspaces (owner_id, name) values (${ids.owner}, ${`${tag} Proj`})
          returning id::text`,
    );
    projWs = proj!.id;
    await ts.superuserExec(
      scratch.url,
      sql`insert into workspace_users (workspace_id, login_id, moderator)
          values (${projWs}, ${ids.admin}, true), (${projWs}, ${ids.owner}, true)
          on conflict (workspace_id, login_id) do update set moderator = excluded.moderator`,
    );
    const tokens = await import('../lib/auth/tokens');
    cookieOf = (id) => `mantle_session=${tokens.buildSessionCookie(id).value}`;
    const { createApp } = await import('./app');
    web = await createApp();
    m.startCallAudit({ sink: (r) => audit.push(r) });
  }, 240_000);

  afterAll(async () => {
    m?.stopCallAudit();
    vi.unstubAllGlobals();
    await m?.closeDb();
    await scratch?.drop();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('the same login publishes its own draft with no confirm (MCP and web)', async () => {
    const id = await newApp();
    const draft = await draftBy('admin', id);
    expect((await row(id)).by).toBe(ids.admin);
    const c = await connect('admin');
    try {
      await c.call('app_publish', { id });
    } finally {
      await c.close();
    }
    const live = await row(id);
    expect(live.source).toEqual(draft);
    expect(live.draft).toBeNull();
    // The writer goes with the draft.
    expect(live.by).toBeNull();

    const own = await request(`/api/apps/${id}/draft`, 'owner', 'PUT', {
      ...draftOf(`${tag} own web`),
      baseDraftUpdatedAt: null,
    });
    expect(own.status, own.text.slice(0, 300)).toBe(200);
    expect((await row(id)).by).toBe(ids.owner);
    const committed = await request(`/api/apps/${id}/publish`, 'owner', 'POST', {});
    expect(committed.status, committed.text.slice(0, 300)).toBe(200);
    expect((await row(id)).draft).toBeNull();
    expect(await otherAuthorRows()).toEqual([]);
  }, 60_000);

  it('the app read gives the draft’s writer and time before Publish', async () => {
    const id = await newApp();
    await draftBy('admin', id);
    const read = await request(`/api/apps/${id}`, 'owner', 'GET');
    expect(read.status, read.text.slice(0, 300)).toBe(200);
    const app = read.json.app as Json;
    expect(app.draftUpdatedBy).toBe(ids.admin);
    expect(app.draftUpdatedByName).toBe('Second Admin');
    expect(typeof app.draftUpdatedAt).toBe('string');
  }, 60_000);

  it('MCP: another login’s draft is refused with the writer’s name, and goes live with confirm_other_author', async () => {
    const id = await newApp();
    const draft = await draftBy('admin', id);
    const c = await connect('owner');
    try {
      const words = await c.refused('app_publish', { id });
      expect(words).toContain('Second Admin');
      expect(words).toContain(ids.admin);
      expect(words).toContain('confirm_other_author: true');
      // Nothing went live.
      expect((await row(id)).source).toEqual(PUBLISHED);
      expect((await row(id)).draft).toEqual(draft);
      await c.call('app_publish', { id, confirm_other_author: true });
    } finally {
      await c.close();
    }
    expect((await row(id)).source).toEqual(draft);
    const rows = await otherAuthorRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      loginId: ids.owner,
      detail: { appId: id, draftUpdatedBy: ids.admin },
    });
    audit.length = 0;
  }, 60_000);

  it('web: another login’s draft answers 409 draft_other_author, and goes live with confirmOtherAuthor', async () => {
    const id = await newApp();
    const draft = await draftBy('admin', id);
    const refused = await request(`/api/apps/${id}/publish`, 'owner', 'POST', {});
    expect(refused.status, refused.text.slice(0, 300)).toBe(409);
    expect(refused.json).toMatchObject({
      reason: 'draft_other_author',
      draftUpdatedBy: ids.admin,
      draftUpdatedByName: 'Second Admin',
    });
    expect(typeof refused.json.draftUpdatedAt).toBe('string');
    expect(String(refused.json.error)).toContain('Second Admin');
    expect(String(refused.json.error)).toContain('confirmOtherAuthor: true');
    expect((await row(id)).source).toEqual(PUBLISHED);

    const ok = await request(`/api/apps/${id}/publish`, 'owner', 'POST', {
      confirmOtherAuthor: true,
    });
    expect(ok.status, ok.text.slice(0, 300)).toBe(200);
    expect((await row(id)).source).toEqual(draft);
    const rows = await otherAuthorRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      loginId: ids.owner,
      detail: { appId: id, draftUpdatedBy: ids.admin },
    });
    audit.length = 0;
  }, 60_000);

  it('a draft with no recorded writer asks the same confirm, and says so', async () => {
    const id = await newApp();
    const draft = draftOf(`${tag} unknown`);
    // Written by no login (a script; a draft from before 0406 reads the same).
    await m.asSystem(() => content.saveDraftSource(ids.owner, id, draft), 'test');
    expect((await row(id)).by).toBeNull();
    const refused = await request(`/api/apps/${id}/publish`, 'owner', 'POST', {});
    expect(refused.status, refused.text.slice(0, 300)).toBe(409);
    expect(refused.json).toMatchObject({
      reason: 'draft_other_author',
      draftUpdatedBy: null,
      draftUpdatedByName: null,
    });
    expect(String(refused.json.error)).toMatch(/no single recorded writer/);
    const ok = await request(`/api/apps/${id}/publish`, 'owner', 'POST', {
      confirmOtherAuthor: true,
    });
    expect(ok.status, ok.text.slice(0, 300)).toBe(200);
    expect((await row(id)).source).toEqual(draft);
    expect(await otherAuthorRows()).toHaveLength(1);
    audit.length = 0;
  }, 60_000);

  it('a touch after another login’s changes never hides them: no single writer, the confirm stays', async () => {
    const id = await newApp();
    await draftBy('admin', id);
    // The owner reads the admin's draft and changes one file on top of it.
    const read = await request(`/api/apps/${id}`, 'owner', 'GET');
    const app = read.json.app as { draft: Source; draftUpdatedAt: string };
    const touched = await request(`/api/apps/${id}/draft`, 'owner', 'PUT', {
      entry: app.draft.entry,
      files: { ...app.draft.files, 'lib/x.ts': 'export const x = 1;\n' },
      baseDraftUpdatedAt: app.draftUpdatedAt,
    });
    expect(touched.status, touched.text.slice(0, 300)).toBe(200);
    expect((await row(id)).by).toBeNull();
    // A later write of its own does not make it the owner's alone.
    const again = await request(`/api/apps/${id}/draft`, 'owner', 'PUT', {
      entry: app.draft.entry,
      files: { ...app.draft.files, 'lib/x.ts': 'export const x = 2;\n' },
    });
    expect(again.status, again.text.slice(0, 300)).toBe(200);
    expect((await row(id)).by).toBeNull();
    const refused = await request(`/api/apps/${id}/publish`, 'owner', 'POST', {});
    expect(refused.status, refused.text.slice(0, 300)).toBe(409);
    expect(refused.json).toMatchObject({ reason: 'draft_other_author', draftUpdatedBy: null });
    expect((await row(id)).source).toEqual(PUBLISHED);
  }, 60_000);

  it('the same login keeps the draft its own over several writes', async () => {
    const id = await newApp();
    const c = await connect('admin');
    try {
      await c.call('app_source_set', { id, ...draftOf(`${tag} one`) });
      await c.call('app_file_write', { id, path: 'lib/y.ts', content: 'export const y = 1;\n' });
    } finally {
      await c.close();
    }
    expect((await row(id)).by).toBe(ids.admin);
  }, 60_000);

  it('an import replaces the draft whole: its login is the one writer, and its publish asks no confirm', async () => {
    const id = await newApp();
    await draftBy('admin', id);
    const tree = draftOf(`${tag} imported`);
    const res = await request('/api/apps/import', 'owner', 'POST', {
      appId: id,
      ...tree,
      publish: true,
    });
    expect(res.status, res.text.slice(0, 300)).toBe(200);
    expect(res.json.published, res.text.slice(0, 300)).toBe(true);
    expect((await row(id)).source).toEqual(tree);
  }, 60_000);

  it('a discard clears the writer with the draft', async () => {
    const id = await newApp();
    await draftBy('admin', id);
    const gone = await request(`/api/apps/${id}/draft`, 'owner', 'DELETE');
    expect(gone.status, gone.text.slice(0, 300)).toBe(200);
    expect(await row(id)).toMatchObject({ draft: null, by: null });
  }, 60_000);
});
