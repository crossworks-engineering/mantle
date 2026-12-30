/**
 * What a linked box reads here as its box login (docs/federation.md,
 * "Shared workspaces: a box is a user"), end to end on a real, migrated
 * Postgres: the peer token becomes the caller, the one MCP surface runs in
 * the box login's workspaces, and `?ws=` narrows a connection to one
 * of them. The box login has no private workspace of its own.
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test server/web/lib/shared-source.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createMigratedScratchDatabase, superuserExec } from '@mantle/db/test-support';
import { boxLoginEmail } from '@mantle/client-types/box-login';
import { mapAccessError } from '@mantle/std';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

/** One axis a word, so a search ranks what shares the most words first. */
const vectorOf = (text: string) => {
  const v = Array.from({ length: 768 }, () => 0.001);
  for (const w of text.toLowerCase().match(/[a-z]+/g) ?? []) {
    v[[...w].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 768, 7)]! += 1;
  }
  return v;
};
vi.mock('@mantle/embeddings', async (original) => ({
  ...(await original<typeof import('@mantle/embeddings')>()),
  embed: async (_owner: string, text: string) => vectorOf(text),
}));

type Handler = (args: Record<string, unknown>, extra: unknown) => Promise<unknown>;
const APP_V1 = 'export default function App() { return <div>One</div>; }';
const APP_V2 = 'export default function App() { return <div>Two</div>; }';

type Reply = { isError?: boolean; content?: { text?: string }[] };

describe.skipIf(!URL)('a linked box reads the workspaces shared with it', () => {
  let m: typeof import('@mantle/db');
  let sql: Parameters<typeof m.ensureViewerRoles>[0];
  let ls: typeof import('@mantle/mcp-core');
  let auth: typeof import('./mcp-auth');
  let scratch: Awaited<ReturnType<typeof createMigratedScratchDatabase>> | null = null;
  const anchor = randomUUID();
  const box = randomUUID();
  const wsA = randomUUID();
  const wsB = randomUUID();
  const wsOther = randomUUID();
  let noteOther = '';
  let pageA = '';
  let fileA = '';
  let fileOther = '';
  let libraryId = '';
  let guidesId = '';
  let pageInGuides = '';
  let pageInLibrary = '';
  let canvasA = '';
  let canvasOther = '';
  /** One of each kind that holds no file of its own, in Engineering, and its
   *  twin in the workspace that is not shared. */
  type Plain = { table: string; draw: string; formula: string; task: string; event: string };
  let plainA: Plain;
  let plainOther: Plain;
  let taskFileA = '';
  let taskFileOther = '';
  const peerNode = randomUUID();
  const peerId = randomUUID();
  const token = `mtlpeer_${randomUUID().replace(/-/g, '')}`;
  // The receiving side: this same brain, linked to itself (the peer's own
  // address and token), and one of its users.
  const reader = randomUUID();
  const outsider = randomUUID();
  const wsLocal = randomUUID();
  const files = mkdtempSync(path.join(tmpdir(), 'shared-source-'));
  let web: Server;
  /** The object store of the app builds, in memory. */
  let store: Server;
  let appA = '';
  let appDraftOnly = '';
  /** The linked box answers every call with a redirect to itself. */
  let redirect = false;

  /** The caller of one MCP request with the box's token. */
  const callerOf = (query = '') =>
    auth.resolveMcpCaller(
      new Request(`http://x/api/mcp${query}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
      }),
    );
  const surface = async (query = '') => {
    const caller = await callerOf(query);
    if (!caller) throw new Error('no caller');
    const prepared = await ls.prepareCallerTools(caller);
    const out = new Map<string, Handler>();
    const fake = {
      registerTool: (name: string, _c: unknown, handler: Handler) => void out.set(name, handler),
    };
    ls.registerPreparedTools(fake as never, prepared);
    return out;
  };
  const read = async (tool: string, args: Record<string, unknown> = {}, query = '') => {
    const handler = (await surface(query)).get(tool);
    if (!handler) throw new Error(`${tool} is not on the surface`);
    const r = (await handler(args, {})) as Reply;
    const text = (r.content ?? []).map((p) => p.text ?? '').join('\n');
    return { isError: r.isError ?? false, text, json: r.isError ? null : JSON.parse(text) };
  };

  /** Build and publish an app's draft, as its author does. */
  const publishNew = async (id: string) => {
    const [apps, tools] = await Promise.all([import('@mantle/content'), import('@mantle/tools')]);
    expect((await tools.buildAndStageApp(anchor, id))?.buildOk).toBe(true);
    await apps.publishApp(anchor, id);
  };

  beforeAll(async () => {
    scratch = await createMigratedScratchDatabase(URL!);
    process.env.DATABASE_URL = scratch.url;
    // The view roles' passwords come from the cluster's shared test key; the
    // peer's token is sealed with a real one.
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    process.env.MANTLE_MASTER_KEY_NEXT = Buffer.alloc(32, 7).toString('base64');
    process.env.MANTLE_FILES_ROOT = path.join(files, 'files');
    process.env.APP_DB_DIR = path.join(files, 'app-dbs');
    process.env.MANTLE_APP_RUNTIME_MANIFEST = path.join(files, 'app-runtime.json');
    writeFileSync(
      process.env.MANTLE_APP_RUNTIME_MANIFEST,
      JSON.stringify({
        exports: { react: ['createElement', 'default'], 'react/jsx-runtime': ['jsx', 'jsxs'] },
      }),
    );
    const objects = new Map<string, Buffer>();
    store = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const key = (req.url ?? '').split('?')[0]!;
        if (req.method === 'PUT') {
          objects.set(key, Buffer.concat(chunks));
          return void res.writeHead(200, { etag: '"x"' }).end();
        }
        const found = objects.get(key);
        res.writeHead(found ? 200 : 404, { etag: '"x"', 'content-length': found?.length ?? 0 });
        res.end(req.method === 'GET' ? found : undefined);
      });
    });
    await new Promise<void>((done) => store.listen(0, '127.0.0.1', done));
    Object.assign(process.env, {
      S3_ENDPOINT: `http://127.0.0.1:${(store.address() as AddressInfo).port}`,
      S3_ACCESS_KEY: 'test',
      S3_SECRET_KEY: 'test-secret',
      S3_BUCKET: 'test',
      S3_FORCE_PATH_STYLE: 'true',
    });
    m = await import('@mantle/db');
    sql = (m.systemDb as unknown as { $client: typeof sql }).$client;
    ls = await import('@mantle/mcp-core');
    auth = await import('./mcp-auth');
    const { hashToken } = await import('@mantle/content/peers-crypto');
    await sql`insert into auth.users (id, email, password_hash, is_owner, role, display_name) values
      (${anchor}, 'owner@example.invalid', 'x', true, 'admin', 'Olive Owner')`;
    await sql`insert into spaces (id, kind, login_id) values (${anchor}, 'brain', ${anchor})
      on conflict (id) do nothing`;
    await (await import('@mantle/db/test-support')).runWorkspacesSwitch();
    await sql`insert into auth.users (id, email, password_hash, is_owner, role, display_name)
      values (${box}, ${boxLoginEmail(box)}, 'x', false, 'member', 'Site box'),
             (${reader}, 'reader@example.invalid', 'x', false, 'member', 'Rita Reader'),
             (${outsider}, 'outsider@example.invalid', 'x', false, 'member', 'Otto Outsider')`;
    await sql`insert into profiles (user_id, preferences)
      values (${anchor}, '{"remoteMcpEnabled":true}'::jsonb)
      on conflict (user_id) do update set preferences = excluded.preferences`;
    await superuserExec(
      scratch.url,
      m.sql`insert into workspaces (id, owner_id, name) values
        (${wsA}, ${anchor}, 'Engineering'), (${wsB}, ${anchor}, 'Safety'),
        (${wsOther}, ${anchor}, 'Not shared'), (${wsLocal}, ${anchor}, 'Site team')`,
    );
    await superuserExec(
      scratch.url,
      m.sql`insert into workspace_users (workspace_id, login_id) values (${wsA}, ${box}), (${wsB}, ${box}), (${wsLocal}, ${reader}),
        (${wsOther}, ${outsider})`,
    );
    const notes = await import('@mantle/content/notes');
    const grant = async (id: string, ws: string) => {
      await m.withSubtreeHeads(id, [], (tx) =>
        tx.execute(m.sql`insert into item_grants (node_id, workspace_id) values (${id}, ${ws})`),
      );
      return id;
    };
    const place = async (title: string, ws: string) =>
      grant((await notes.createNote(anchor, { title, content: `# ${title}` })).id, ws);
    await place('Pump guide', wsA);
    await place('Permit guide', wsB);
    noteOther = await place('Private plan', wsOther);
    const pages = await import('@mantle/content/pages');
    const doc = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Start the pump.' }] }],
    };
    pageA = await grant((await pages.createPage(anchor, { title: 'Pump page', doc })).id, wsA);
    await sql`insert into nodes (id, owner_id, type, title, slug, path)
      values (${randomUUID()}, ${anchor}, 'branch', 'Files', 'files', 'files')`;
    const { upsertFile } = await import('@mantle/files');
    const file = async (filename: string, ws: string) => {
      const row = await upsertFile({
        ownerId: anchor,
        parentPath: 'files',
        filename,
        bytes: Buffer.from(`the bytes of ${filename}`),
      });
      return grant(row.id, ws);
    };
    fileA = await file('pump.txt', wsA);
    fileOther = await file('plan.txt', wsOther);
    // Folders: Guides (shared) in Library (not shared), with a page in each.
    const tree = await import('@mantle/content/tree');
    const folder = (name: string, parentId: string | null) =>
      tree.createTreeFolder(anchor, 'pages', { name, parentId });
    libraryId = (await folder('Library', null)).id;
    guidesId = (await folder('Guides', libraryId)).id;
    const pageIn = async (title: string, folderId: string, tags: string[], ws: string) =>
      grant((await pages.createPage(anchor, { title, doc, folderId, tags })).id, ws);
    pageInGuides = await pageIn('Valve guide', guidesId, ['valves'], wsA);
    pageInLibrary = await pageIn('Alone', libraryId, [], wsA);
    await pageIn('Library secret plan', libraryId, ['hush'], wsOther);
    await grant(guidesId, wsA);
    // An app that asks for tools and keeps data, live in Engineering, and one
    // that was never published.
    const apps = await import('@mantle/content');
    const made = await apps.createApp(anchor, {
      title: 'Pump log',
      description: 'Log the pump readings.',
      icon: 'lucide:gauge',
      color: 'blue',
      tags: ['pumps'],
      source: { entry: 'App.tsx', files: { 'App.tsx': APP_V1 } },
    });
    appA = made.id;
    await apps.setManifest(anchor, appA, {
      toolSlugs: ['note_list', 'no_such_tool'],
      sqlite: { schemaSql: 'CREATE TABLE IF NOT EXISTS readings (v REAL);', schemaVersion: 1 },
    });
    await publishNew(appA);
    await grant(appA, wsA);
    appDraftOnly = (await apps.createApp(anchor, { title: 'Not live yet', tags: [] })).id;
    await grant(appDraftOnly, wsA);
    // A canvas in Engineering, and one in a workspace that is not shared.
    const { createPresent } = await import('@mantle/content/presents');
    const canvas = async (title: string, ws: string) => {
      const source = `<html><head><title>${title}</title></head><body><h1>${title}</h1></body></html>`;
      return grant((await createPresent(anchor, { title, source })).id, ws);
    };
    canvasA = await canvas('Pump tour', wsA);
    canvasOther = await canvas('Private tour', wsOther);
    const { FORMULA_SEED } = await import('@mantle/content-core/formula-seed');
    const plain = async (ws: string): Promise<Plain> => {
      const table = await apps.createTable(anchor, {
        title: 'Spares',
        data: {
          columns: [
            { id: 'c1', name: 'Part', type: 'text' },
            {
              id: 'c2',
              name: 'Price',
              type: 'currency',
              format: { currency: 'EUR', decimals: 2 },
            },
          ],
          rows: [
            { id: 'r1', cells: { c1: `A seal kit ${'with a long name '.repeat(8)}`, c2: 12.5 } },
            { id: 'r2', cells: { c1: 'Bearing', c2: 40 } },
          ],
          aggregates: { c2: 'sum' },
        },
      });
      const draw = await apps.createDraw(anchor, {
        title: 'Pump sketch',
        scene: { elements: [{ id: 'e1', type: 'text', text: 'Pump P-101', x: 0, y: 0 }] },
      });
      const formula = await apps.createFormula(anchor, { spec: FORMULA_SEED[0]!.spec });
      const task = await apps.createTask(anchor, { title: 'Change the seal', body: 'Before May.' });
      const event = await apps.createEvent(anchor, {
        title: 'Shutdown',
        startsAt: '2030-05-01T08:00:00Z',
      });
      const ids = { table: table.id, draw: draw.id, formula: formula.id, task: task.id };
      for (const id of [...Object.values(ids), event.id]) await grant(id, ws);
      return { ...ids, event: event.id };
    };
    plainA = await plain(wsA);
    plainOther = await plain(wsOther);
    const onTask = async (taskId: string) =>
      (await apps.addTaskFile({
        ownerId: anchor,
        taskId,
        filename: 'log.txt',
        bytes: Buffer.from('the log of the seal'),
      }))!.id;
    taskFileA = await onTask(plainA.task);
    taskFileOther = await onTask(plainOther.task);
    await sql`insert into nodes (id, owner_id, type, title, path)
      values (${peerNode}, ${anchor}, 'mantle_peer', 'Site', 'peers')`;
    // The two routes a linked box calls, served for real.
    const mcp = await import('@/app/api/mcp/route');
    const bytes = await import('@/app/api/federation/files/[id]/route');
    const secrets = await import('@/app/api/federation/secrets/[id]/reveal/route');
    web = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', async () => {
        const url = new globalThis.URL(req.url ?? '/', 'http://x');
        if (redirect && !url.searchParams.has('again')) {
          url.searchParams.set('again', '1');
          res.writeHead(307, { location: `${url.pathname}${url.search}` });
          return void res.end();
        }
        const request = new Request(url, {
          method: req.method,
          headers: req.headers as Record<string, string>,
          ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
        });
        const id = url.pathname.split('/').pop() ?? '';
        const out = url.pathname.startsWith('/api/federation/files/')
          ? await bytes.GET(request, { params: Promise.resolve({ id }) })
          : url.pathname.startsWith('/api/federation/secrets/')
            ? await secrets.POST(request, {
                params: Promise.resolve({ id: url.pathname.split('/').at(-2) ?? '' }),
              })
            : await mcp.POST(request);
        res.writeHead(out.status, Object.fromEntries(out.headers));
        res.end(Buffer.from(await out.arrayBuffer()));
      });
    });
    await new Promise<void>((done) => web.listen(0, '127.0.0.1', done));
    const { seal } = await import('@mantle/crypto');
    await sql`insert into mantle_peers
        (id, owner_id, node_id, display_name, base_url, inbound_token_hash, outbound_token_enc,
         acts_as_login_id)
      values (${peerId}, ${anchor}, ${peerNode}, 'Site',
              ${`http://127.0.0.1:${(web.address() as AddressInfo).port}`},
              ${hashToken(token)}, ${seal(token, peerId).ciphertext}, ${box})`;
    await superuserExec(
      scratch.url,
      m.sql`insert into workspace_resources (workspace_id, type, ref_id)
        values (${wsLocal}, 'peer', ${peerId})`,
    );
  }, 180_000);

  afterAll(async () => {
    web?.close();
    store?.close();
    rmSync(files, { recursive: true, force: true });
    if (m) await m.closeDb();
    await scratch?.drop();
  }, 60_000);

  it('lists the workspaces shared with it, and no private one', async () => {
    const r = await read('workspaces_list');
    expect(r.isError, r.text).toBe(false);
    const names = (r.json as { workspaces: { name: string }[] }).workspaces.map((w) => w.name);
    expect(names.sort()).toEqual(['Engineering', 'Safety']);
  });

  it('reads what those workspaces hold, and nothing else', async () => {
    const list = await read('note_list');
    const titles = (list.json as { title: string }[]).map((n) => n.title).sort();
    expect(titles).toEqual(['Permit guide', 'Pump guide']);
    expect((await read('note_get', { id: noteOther })).isError).toBe(true);
  });

  it('?ws= narrows a connection to one of them; one it is not in reads nothing', async () => {
    const titles = async (query: string) =>
      ((await read('note_list', {}, query)).json as { title: string }[]).map((n) => n.title);
    expect(await titles(`?ws=${wsA}`)).toEqual(['Pump guide']);
    expect(await titles(`?ws=${wsB.toUpperCase()}`)).toEqual(['Permit guide']);
    for (const ws of [wsOther, 'not-an-id']) {
      expect((await surface(`?ws=${ws}`)).size, ws).toBe(0);
    }
  });

  it('a page comes with its document, for the screen that draws it', async () => {
    const page = (await read('page_get', { id: pageA })).json as { doc: { type: string } };
    expect(page.doc.type).toBe('doc');
  });

  it('counts what each shared workspace holds, only when asked', async () => {
    type Row = { name: string; items?: Record<string, number> };
    const rows = async (args: Record<string, unknown>, query = '') =>
      ((await read('workspaces_list', args, query)).json as { workspaces: Row[] }).workspaces;
    expect((await rows({})).every((w) => w.items === undefined)).toBe(true);
    const of = Object.fromEntries((await rows({ contents: true })).map((w) => [w.name, w.items]));
    expect(of).toEqual({
      Engineering: {
        notes: 1,
        pages: 3,
        files: 1,
        apps: 2,
        present: 1,
        tables: 1,
        draw: 1,
        formulas: 1,
        tasks: 1,
        events: 1,
      },
      Safety: { notes: 1 },
    });
    expect((await rows({ contents: true }, `?ws=${wsB}`)).map((w) => w.items)).toEqual([
      { notes: 1 },
    ]);
  });

  describe('tree_folder_items, the lists of a shared workspace', () => {
    type Named = { id: string; title?: string; name?: string };
    const list = async (args: Record<string, unknown>, query = `?ws=${wsA}`) => {
      const r = await read('tree_folder_items', { kind: 'pages', ...args }, query);
      if (r.isError) return { error: r.text, folders: [], items: [], nextCursor: null };
      return r.json as {
        folders: Named[];
        items: (Named & { crumbs?: { name: string }[] })[];
        nextCursor: string | null;
        tags?: { tag: string; count: number }[];
        error?: string;
      };
    };
    const titles = (r: { items: Named[] }) => r.items.map((i) => i.title);

    it('what sits in a folder that is not shared is at the top; the folder is not named', async () => {
      const top = await list({ sort: 'name' });
      expect(top.folders.map((f) => f.name)).toEqual(['Guides']);
      expect(titles(top)).toEqual(['Alone', 'Pump page']);
      expect(JSON.stringify(top)).not.toContain('"Library"');
      const guides = await list({ folder_id: guidesId });
      expect(titles(guides)).toEqual(['Valve guide']);
      expect((await list({ folder_id: libraryId })).error).toMatch(/not found/);
      expect((await list({ folder_id: guidesId }, `?ws=${wsB}`)).error).toMatch(/not found/);
    });

    it('pages by the cursor, in either order', async () => {
      const one = await list({ sort: 'name', limit: 1 });
      expect(titles(one)).toEqual(['Alone']);
      const two = await list({ sort: 'name', limit: 1, cursor: one.nextCursor });
      expect([titles(two), two.nextCursor]).toEqual([['Pump page'], null]);
      expect(titles(await list({ sort: 'updated' })).sort()).toEqual(['Alone', 'Pump page']);
    });

    it('names, tags and ids: what the workspace reads, never another item', async () => {
      expect(titles(await list({ view: 'names' }))).toEqual(['Alone', 'Pump page', 'Valve guide']);
      const valve = await list({ view: 'names', q: 'valve' });
      expect(valve.items[0]!.crumbs!.map((c) => c.name)).toEqual(['Guides']);
      expect(titles(await list({ view: 'names', q: 'plan' }))).toEqual([]);
      expect(titles(await list({ view: 'names', tag: 'valves' }))).toEqual(['Valve guide']);
      const tags = (await list({ view: 'tags' })).tags!.map((t) => t.tag);
      expect(tags).toContain('valves');
      expect(tags).not.toContain('hush');
      const ids = [pageInGuides, pageInLibrary, noteOther];
      expect(titles(await list({ view: 'names', ids }))).toEqual(['Alone', 'Valve guide']);
      expect(titles(await list({ view: 'names', ids: [] }))).toEqual([]);
    });

    it('serves files and apps too, and never secrets', async () => {
      expect(titles(await list({ kind: 'files' }))).toEqual(['pump.txt']);
      expect(titles(await list({ kind: 'apps', sort: 'name' }))).toEqual([
        'Not live yet',
        'Pump log',
      ]);
      expect((await list({ kind: 'secrets' })).error).toBeTruthy();
    });

    it('comes over the link to a user of a workspace that holds the box', async () => {
      const shared = await import('@mantle/tools/shared-read');
      const res = await as(reader, () =>
        shared.sharedRead(anchor, peerId, 'tree_folder_items', { kind: 'notes' }, { ws: wsB }),
      );
      expect(titles((res as unknown as { output: { items: Named[] } }).output)).toEqual([
        'Permit guide',
      ]);
    });
  });

  describe('tables, drawings, formulas, tasks and events', () => {
    const one = async (tool: string, args: Record<string, unknown>) =>
      (await read(tool, args, `?ws=${wsA}`)).json as Record<string, unknown>;

    it('a table comes as text, or as stored for a grid', async () => {
      const text = (await one('table_get', { id: plainA.table })) as {
        columns: Record<string, unknown>[];
        rows: { cells: Record<string, unknown> }[];
      };
      expect(text.columns[1]).toEqual({ id: 'c2', name: 'Price', type: 'currency' });
      expect(typeof text.rows[0]!.cells.c2).toBe('string');
      const grid = await one('table_get', { id: plainA.table, grid: true, limit: 1 });
      expect(grid).toMatchObject({
        columns: [
          { id: 'c1' },
          { id: 'c2', type: 'currency', format: { currency: 'EUR', decimals: 2 } },
        ],
        rows: [{ id: 'r1', cells: { c2: 12.5 } }],
        total_rows: 2,
        aggregates: { c2: 'sum' },
      });
      // Whole, where the text has its first 60 characters.
      const cellsOf = (r: Record<string, unknown>) =>
        (r.rows as { cells: Record<string, string> }[])[0]!.cells;
      expect(cellsOf(grid).c1).toBe(`A seal kit ${'with a long name '.repeat(8)}`);
      const next = await one('table_get', { id: plainA.table, grid: true, offset: 1 });
      expect(next).toMatchObject({ rows: [{ id: 'r2' }], total_rows: 2 });
    });

    it('a workbook opens on any of its tabs, past the rows a read holds in memory', async () => {
      const { createTable } = await import('@mantle/content');
      const tab = (name: string, n: number) => ({
        id: randomUUID(),
        name,
        columns: [{ id: 'n', name: 'No', type: 'number' as const }],
        rows: Array.from({ length: n }, (_, i) => ({ id: `${name}-${i}`, cells: { n: i } })),
      });
      const tabs = [tab('Few', 2), tab('Many', 10_005)];
      const { id } = await createTable(anchor, { title: 'Log', tabs });
      await superuserExec(
        scratch!.url,
        m.sql`insert into item_grants (node_id, workspace_id) values (${id}, ${wsB})`,
      );
      const page = async (args: Record<string, unknown>) =>
        (await read('table_get', { id, grid: true, ...args }, `?ws=${wsB}`)).json;
      const first = (await page({})) as { tabs: { id: string; name: string }[] };
      expect(first).toMatchObject({ total_rows: 2, tabs: [{ name: 'Few' }, { name: 'Many' }] });
      const many = first.tabs[1]!.id;
      expect(await page({ tab: many, offset: 10_004 })).toMatchObject({
        tab_id: many,
        total_rows: 10_005,
        rows: [{ cells: { n: 10_004 } }],
      });
      expect(await page({ tab: 'gone' })).toMatchObject({ tab_id: first.tabs[0]!.id });
      await superuserExec(scratch!.url, m.sql`delete from item_grants where node_id = ${id}`);
    });

    it('a table shows its published rows, never the draft', async () => {
      const { saveTableDraft } = await import('@mantle/content');
      await saveTableDraft(anchor, plainA.table, {
        columns: [{ id: 'c1', name: 'Part', type: 'text' }],
        rows: [{ id: 'r9', cells: { c1: 'Not yet' } }],
      });
      for (const grid of [true, false]) {
        const got = await one('table_get', { id: plainA.table, grid });
        expect(got).toMatchObject({ total_rows: 2 });
        expect(JSON.stringify(got)).not.toContain('Not yet');
      }
    });

    it('a drawing comes as text, or as its scene for a canvas', async () => {
      expect(await one('draw_get', { id: plainA.draw })).toMatchObject({
        content: expect.stringContaining('Pump P-101'),
      });
      const drawn = await one('draw_get', { id: plainA.draw, scene: true });
      expect(drawn).toMatchObject({
        title: 'Pump sketch',
        scene: { elements: [{ id: 'e1', text: 'Pump P-101' }] },
        file_refs: {},
      });
    });

    it('a formula, a task with its files, and an event', async () => {
      const formula = await one('formula_get', { id: plainA.formula });
      expect(formula).toMatchObject({ spec: { id: expect.any(String) }, targets: [{}] });
      expect(await one('task_get', { id: plainA.task })).toMatchObject({
        title: 'Change the seal',
        files: [{ id: taskFileA, filename: 'log.txt' }],
      });
      expect(await one('task_list', {})).toMatchObject({ total: 1, tasks: [{ id: plainA.task }] });
      expect(await one('event_get', { id: plainA.event })).toMatchObject({ title: 'Shutdown' });
      expect(await one('event_list', { window: 'all' })).toMatchObject({ count: 1 });
    });

    it('none of another workspace', async () => {
      for (const [kind, id] of Object.entries(plainOther)) {
        const extra = { grid: true, scene: true };
        for (const args of [{ id }, { id, ...(kind === 'table' || kind === 'draw' ? extra : {}) }])
          expect((await read(`${kind}_get`, args)).isError, kind).toBe(true);
      }
      const asked = { id: plainOther.formula, target: 'x', inputs: {} };
      expect((await read('formula_evaluate', asked)).isError).toBe(true);
      expect((await read('table_query', { table_id: plainOther.table })).isError).toBe(true);
    });

    it("a task's file opens with the task, from its own workspace", async () => {
      const { GET } = await import('@/app/api/federation/files/[id]/route');
      const get = async (id: string, query: string) => {
        const res = await GET(
          new Request(`http://x/api/federation/files/${id}?raw=1${query}`, {
            headers: { authorization: `Bearer ${token}` },
          }),
          { params: Promise.resolve({ id }) },
        ).catch((err: unknown) => {
          // The server's own mapper answers a refusal of the item check.
          const http = mapAccessError(err)?.http;
          return new Response(null, { status: http?.status ?? 500 });
        });
        return res.ok ? res.text() : res.status;
      };
      expect(await get(taskFileA, `&task=${plainA.task}`)).toBe('the log of the seal');
      expect(await get(taskFileA, `&task=${plainA.task}&ws=${wsA}`)).toBe('the log of the seal');
      expect(await get(taskFileA, `&task=${plainA.task}&ws=${wsB}`)).toBe(404);
      // Without the task, with another one, a file that is not on it, a task
      // that is not shared, and no id at all.
      expect(await get(taskFileA, '')).toBe(404);
      expect(await get(taskFileOther, `&task=${plainA.task}`)).toBe(404);
      expect(await get(fileOther, `&task=${plainA.task}`)).toBe(404);
      expect(await get(taskFileOther, `&task=${plainOther.task}`)).toBe(404);
      expect(await get(taskFileA, '&task=x')).toBe(404);
      const shared = await import('@mantle/tools/shared-read');
      const over = await as(reader, () =>
        shared.sharedFile(anchor, peerId, taskFileA, 'raw', { ws: wsA, task: plainA.task }),
      );
      expect(await over!.text()).toBe('the log of the seal');
    });
  });

  it('GET /api/federation/files/:id streams a shared file, and only a shared one', async () => {
    const { GET } = await import('@/app/api/federation/files/[id]/route');
    const get = (id: string, query = '?raw=1', bearer = token, method = 'GET') =>
      GET(
        new Request(`http://x/api/federation/files/${id}${query}`, {
          method,
          headers: { authorization: `Bearer ${bearer}` },
        }),
        { params: Promise.resolve({ id }) },
      );
    const ok = await get(fileA);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe('the bytes of pump.txt');
    expect((await get(fileA, `?raw=1&ws=${wsA}`)).status).toBe(200);
    // Not in that workspace, not shared at all, no part asked, no token.
    expect((await get(fileA, `?raw=1&ws=${wsB}`)).status).toBe(404);
    expect((await get(fileOther)).status).toBe(404);
    expect((await get(fileOther, `?raw=1&ws=${wsOther}`)).status).toBe(404);
    expect((await get(fileA, '')).status).toBe(400);
    expect((await get(fileA, '?raw=1', 'mtlpeer_none')).status).toBe(401);
    const head = await get(fileA, '?raw=1', token, 'HEAD');
    expect(head.headers.get('content-length')).toBe('21');
    expect(await head.text()).toBe('');
    // Every read is a trace row, a small picture's too (here: none to make).
    const traces = async () =>
      (await sql`select count(*)::int as n from traces where kind = 'federation_request'`)[0]!.n;
    const before = await traces();
    expect((await get(fileA, '?thumb=1')).status).toBe(404);
    expect(await traces()).toBe(before + 1);
    // A workspace it is not in: refused, and the row is there.
    expect((await get(fileA, `?raw=1&ws=${wsOther}`)).status).toBe(404);
    expect(await traces()).toBe(before + 2);
    // A status-only link, a link or a login switched off, remote MCP off.
    const refused = async (off: () => Promise<unknown>, on: () => Promise<unknown>) => {
      await off();
      const { status } = await get(fileA);
      await on();
      return status;
    };
    const scope = (to: string) => sql`update mantle_peers set access_scope = ${to}`;
    expect(
      await refused(
        () => scope('status'),
        () => scope('full'),
      ),
    ).toBe(401);
    const link = (on: boolean) => sql`update mantle_peers set enabled = ${on}`;
    expect(
      await refused(
        () => link(false),
        () => link(true),
      ),
    ).toBe(401);
    const disabled = (off: boolean) =>
      sql`update auth.users set disabled_at = case when ${off} then now() end where id = ${box}`;
    expect(
      await refused(
        () => disabled(true),
        () => disabled(false),
      ),
    ).toBe(401);
    const remote = (on: boolean) =>
      sql`update profiles set preferences = jsonb_build_object('remoteMcpEnabled', ${on}::boolean)`;
    expect(
      await refused(
        () => remote(false),
        () => remote(true),
      ),
    ).toBe(404);
    expect((await get(fileA)).status).toBe(200);
  });

  it('reads a knowledge base over the link: one that is on, with what is shared', async () => {
    const section = (id: string, over: object) => ({
      id,
      title: id,
      description: '',
      icon: 'book',
      step: false,
      hidden: false,
      folder: null,
      items: [],
      ...over,
    });
    const lay = (ws: string, on: boolean, title: string) =>
      superuserExec(
        scratch!.url,
        m.sql`update workspaces set kb = ${JSON.stringify({
          on,
          title,
          intro: '',
          start: [pageA, fileOther],
          sections: [
            section('guides', { folder: guidesId }),
            section('picked', { items: [pageA, fileA, fileOther] }),
            section('unshared', { items: [fileOther] }),
            section('hidden', { items: [pageA], hidden: true }),
          ],
        })}::jsonb where id = ${ws}`,
      );
    await lay(wsA, true, 'Pump handbook');
    await lay(wsB, false, 'Not ready');
    await lay(wsOther, true, 'Not shared');
    const shared = await import('@mantle/tools/shared-read');
    await as(reader, async () => {
      type Item = { id: string };
      const ask = async <T>(args: object, ws: string) => {
        const r = await shared.sharedRead(anchor, peerId, 'kb_read', { ...args }, { ws });
        return r.ok ? (r.output as T) : null;
      };
      const list = await shared.sharedRead(anchor, peerId, 'kb_read', {});
      expect(list).toMatchObject({
        ok: true,
        output: { workspaces: [{ id: wsA, title: 'Pump handbook', on: true, moderator: false }] },
      });
      const home = await ask<{ start: Item[]; sections: { id: string; count: number }[] }>(
        { workspace: wsA },
        wsA,
      );
      expect(home!.start.map((i) => i.id)).toEqual([pageA]);
      expect(home!.sections.map((s) => [s.id, s.count])).toEqual([
        ['guides', 1],
        ['picked', 2],
      ]);
      expect(home).not.toHaveProperty('settings');
      const guides = await ask<{ groups: { items: Item[] }[] }>(
        { workspace: wsA, section: 'guides' },
        wsA,
      );
      expect(guides!.groups.flatMap((g) => g.items.map((i) => i.id))).toEqual([pageInGuides]);
      // A section left out of the front page is not there by its id either.
      expect(await ask({ workspace: wsA, section: 'unshared' }, wsA)).toBeNull();
      expect(await ask({ workspace: wsA, section: 'hidden' }, wsA)).toBeNull();
      // Off: no more than its name. Another workspace of the box: nothing.
      expect(await ask({ workspace: wsB }, wsB)).toMatchObject({
        on: false,
        title: '',
        sections: [],
      });
      expect(await ask({ workspace: wsB, section: 'picked' }, wsB)).toBeNull();
      expect(await ask({ workspace: wsA }, wsB)).toBeNull();
      expect(await ask({ workspace: wsOther }, wsOther)).toBeNull();
      const set = await shared.sharedRead(anchor, peerId, 'kb_set', { workspace: wsA, on: false });
      expect(set.ok).toBe(false);
    });
  });

  it('a linked box does not read a third box through this one', async () => {
    // The tools that read a linked box are not on a linked box's surface.
    const on = await surface();
    expect(on.has('note_list')).toBe(true);
    for (const tool of ['shared_list', 'shared_read']) {
      expect(on.has(tool), tool).toBe(false);
    }
  });

  /** Run as a user of this brain, in their scope. */
  const as = async <T>(login: string, fn: () => Promise<T>): Promise<T> =>
    m.withTurnScope(await ls.mcpLoginScope({ loginId: login, via: 'oauth' }), fn, { writes: true });

  it('the other side: a user of a workspace that holds the box reads it, live', async () => {
    const shared = await import('@mantle/tools/shared-read');
    await as(reader, async () => {
      const [held] = await shared.sharedBoxes(anchor);
      expect(held).toMatchObject({ id: peerId, name: 'Site' });
      expect(held!.workspaces).toEqual([{ id: wsLocal, name: 'Site team' }]);
      const list = await shared.sharedRead(anchor, peerId, 'note_list', {}, { ws: wsA });
      expect((list as { output: { title: string }[] }).output.map((n) => n.title)).toEqual([
        'Pump guide',
      ]);
      const file = await shared.sharedFile(anchor, peerId, fileA, 'raw', { ws: wsA });
      expect(await file!.text()).toBe('the bytes of pump.txt');
      expect((await shared.sharedFile(anchor, peerId, fileOther, 'raw'))!.status).toBe(404);
      const head = await shared.sharedFile(anchor, peerId, fileA, 'raw', { method: 'HEAD' });
      expect(head!.status).toBe(200);
      expect(await head!.text()).toBe('');
      // A linked box that redirects is not followed.
      redirect = true;
      expect(await shared.sharedFile(anchor, peerId, fileA, 'raw')).toBeNull();
      expect((await shared.sharedRead(anchor, peerId, 'note_list', {})).ok).toBe(false);
      redirect = false;
    });
  });

  it('the other side: a user no workspace of whom holds the box reads nothing', async () => {
    const shared = await import('@mantle/tools/shared-read');
    await as(outsider, async () => {
      expect(await shared.sharedBoxes(anchor)).toEqual([]);
      expect((await shared.sharedRead(anchor, peerId, 'note_list', {})).ok).toBe(false);
      expect(await shared.sharedFile(anchor, peerId, fileA, 'raw')).toBeNull();
    });
  });

  it('a canvas is listed and read, as it is now, only from a workspace it is in', async () => {
    const shared = await import('@mantle/tools/shared-read');
    const { readSharedCanvas } = await import('./shared-canvas');
    await as(reader, async () => {
      const list = await shared.sharedRead(anchor, peerId, 'present_list', {}, { ws: wsA });
      expect(JSON.stringify(list)).toContain('Pump tour');
      expect(JSON.stringify(list)).not.toContain('Private tour');
      const got = await readSharedCanvas(anchor, { peer: peerId, ws: wsA, id: canvasA });
      expect(got).toMatchObject({ rev: 1, source: expect.stringContaining('<h1>Pump tour</h1>') });
      expect(await readSharedCanvas(anchor, { peer: peerId, id: canvasA })).toMatchObject({
        rev: 1,
      });
      // Of another workspace of the box, of one the box login is not in.
      for (const ref of [
        { peer: peerId, ws: wsB, id: canvasA },
        { peer: peerId, ws: wsOther, id: canvasOther },
        { peer: peerId, id: canvasOther },
      ]) {
        expect(await readSharedCanvas(anchor, ref)).toHaveProperty('error');
      }
    });
    await as(outsider, async () => {
      expect(await readSharedCanvas(anchor, { peer: peerId, id: canvasA })).toHaveProperty('error');
    });
  });

  it('an agent lists and reads what is shared, by the same reader', async () => {
    const { SHARED_TOOLS } = await import('@mantle/tools');
    const run = (slug: string, input: Record<string, unknown>) =>
      as(reader, () =>
        SHARED_TOOLS.find((t) => t.slug === slug)!.handler(input, { ownerId: anchor } as never),
      );
    const list = (await run('shared_list', {})) as {
      output: { boxes: { workspaces: { name: string }[] }[] };
    };
    expect(list.output.boxes[0]!.workspaces.map((w) => w.name).sort()).toEqual([
      'Engineering',
      'Safety',
    ]);
    const page = await run('shared_read', { box: 'site', tool: 'page_get', args: { id: pageA } });
    expect(page).toMatchObject({ ok: true, untrusted: true, output: { title: 'Pump page' } });
    expect((await run('shared_read', { box: 'site', tool: 'page_create' })).ok).toBe(false);
    expect((await run('shared_read', { box: 'other', tool: 'page_list' })).ok).toBe(false);
  });

  describe('Recall maps: an agent reads one only after an Admin user accepted it', () => {
    let mapA = '';
    let mapPlain = '';
    let mapOther = '';
    const OWNER = { kind: 'owner', id: '', name: null } as const;
    const surfaceOf = (login: string) => ({ kind: 'owner', via: 'mcp', loginId: login });
    type Out = { ok: boolean; output?: Record<string, unknown>; error?: string };

    beforeAll(async () => {
      const content = await import('@mantle/content');
      const map = async (title: string, ws: string, link?: string) => {
        const by = { ...OWNER, id: anchor };
        const made = await content.createRecallMap(
          anchor,
          { title, enterWhen: `Work on ${title}` },
          by,
        );
        let version = made.version;
        const put = async (
          slug: string | null,
          input: Parameters<typeof content.putRecallCard>[3],
        ) => {
          const done = await content.putRecallCard(anchor, made.mapId, slug, input, by, version);
          version = done.version;
        };
        await put(null, { title: 'Seals', bodyMd: `The seals of ${title}.` });
        await put('start', {
          title,
          bodyMd: `Start of ${title}.`,
          options: [
            { label: 'Seals', useWhen: 'A seal leaks', targetSlug: 'seals' },
            ...(link
              ? [{ label: 'More', useWhen: 'Else', targetSlug: link, targetMap: link }]
              : []),
          ],
        });
        await superuserExec(
          scratch!.url,
          m.sql`insert into item_grants (node_id, workspace_id) values (${made.mapId}, ${ws})`,
        );
        return made;
      };
      mapOther = (await map('Private', wsOther)).mapId;
      mapPlain = (await map('Valves', wsA, 'private')).mapId;
      mapA = (await map('Pumps', wsA, 'valves')).mapId;
    });

    /** A Recall tool as an agent of `login` runs it, on this side. */
    const agent = async (
      login: string,
      slug: string,
      input: Record<string, unknown> = {},
      ctx: Record<string, unknown> = {},
    ): Promise<Out> => {
      const { RECALL_TOOLS, SHARED_TOOLS } = await import('@mantle/tools');
      const tool = [...RECALL_TOOLS, ...SHARED_TOOLS].find((t) => t.slug === slug)!;
      return as(login, async () =>
        tool.handler(input, { ownerId: anchor, surface: surfaceOf(login), ...ctx } as never),
      ) as Promise<Out>;
    };
    const accept = async (
      login: string,
      id: string,
      yes = true,
      ws = wsA,
    ): Promise<{ ok: boolean }> => {
      const { acceptSharedMap } = await import('@mantle/tools/shared-recall');
      return acceptSharedMap(anchor, peerId, { id, ws, accept: yes }, login);
    };
    const sharedMaps = async (login: string, ctx = {}) => {
      const res = await agent(login, 'recall_index', {}, ctx);
      expect(res.ok, res.error).toBe(true);
      return (res.output!.maps as { map: string; shared?: unknown }[]).filter((r) => r.shared);
    };

    it('a person reads a whole map of the shared workspace, and no other', async () => {
      const { sharedRead } = await import('@mantle/tools/shared-read');
      await as(reader, async () => {
        const args = { map: mapA, cards: true };
        const got = (await sharedRead(anchor, peerId, 'recall_open', args, { ws: wsA })) as Out;
        expect(got.output).toMatchObject({
          map: 'pumps',
          about: { id: mapA, title: 'Pumps', enter_when: 'Work on Pumps' },
          cards: [
            { node: 'start', kind: 'index', options: [{ target: 'seals' }, { map: 'valves' }] },
            { node: 'seals', kind: 'knowledge', title: 'Seals' },
          ],
        });
        expect(JSON.stringify(got.output!.cards)).not.toContain('The seals of');
        // An option to a map the box login does not hold is not named.
        const own = { map: mapPlain, cards: true };
        const plain = (await sharedRead(anchor, peerId, 'recall_open', own, { ws: wsA })) as Out;
        expect(JSON.stringify(plain.output)).not.toContain('private');
        for (const [map, ws] of [
          [mapA, wsB],
          [mapOther, wsA],
          [mapOther, undefined],
        ] as const) {
          const none = await sharedRead(anchor, peerId, 'recall_open', { map }, { ws });
          expect(none.ok).toBe(false);
        }
      });
    });

    it('an agent has no way to one that is not accepted', async () => {
      expect(await sharedMaps(reader)).toEqual([]);
      expect((await agent(reader, 'recall_open', { map: `shared:${mapA}` })).ok).toBe(false);
      for (const tool of ['recall_open', 'recall_go']) {
        const args = { map: mapA, target: 'seals' };
        expect((await agent(reader, 'shared_read', { box: 'site', tool, args })).ok).toBe(false);
      }
    });

    it('accepted, every agent whose user holds the box walks it live, and only it', async () => {
      expect((await accept(outsider, mapA)).ok).toBe(false);
      expect((await accept(reader, mapOther, true, wsOther)).ok).toBe(false);
      expect(await accept(reader, mapA)).toEqual({ ok: true });
      expect(await accept(reader, mapA)).toEqual({ ok: true });
      const ref = `shared:${mapA}`;
      expect(await agent(reader, 'recall_index')).toMatchObject({ untrusted: true });
      expect(await sharedMaps(reader)).toEqual([
        {
          map: ref,
          title: 'Pumps',
          enter_when: 'Work on Pumps',
          shared: { box: 'Site', box_id: peerId, workspace_id: wsA },
        },
      ]);
      const entry = await agent(reader, 'recall_open', { map: ref });
      expect(entry).toMatchObject({ ok: true, untrusted: true });
      // The option to the map nobody accepted is not there, and its name
      // leads nowhere.
      expect(entry.output).toMatchObject({
        map: ref,
        title: 'Pumps',
        options: [{ label: 'Seals', target: 'seals' }],
      });
      expect(entry.output!.options).toHaveLength(1);
      expect((await agent(reader, 'recall_go', { map: ref, target: 'valves' })).ok).toBe(false);
      const card = await agent(reader, 'recall_go', { map: ref, target: 'seals' });
      expect(card.output).toMatchObject({ map: ref, body_md: 'The seals of Pumps.' });
      expect((await agent(reader, 'recall_open', { map: `shared:${mapPlain}` })).ok).toBe(false);

      // Still the same map after the other side gives it a new slug.
      const { updateRecallMap } = await import('@mantle/content');
      const { version } = await m.db.query.recallMaps
        .findFirst({ where: (t, { eq }) => eq(t.id, mapA) })
        .then((r) => r!);
      await updateRecallMap(anchor, mapA, { slug: 'pumps-2', version }, { ...OWNER, id: anchor });
      expect((await agent(reader, 'recall_go', { map: ref, target: 'seals' })).ok).toBe(true);
      expect((await agent(reader, 'recall_go', { map: ref, target: 'valves' })).ok).toBe(false);

      // A box that fails says it in our words, not its own.
      redirect = true;
      expect(await agent(reader, 'recall_go', { map: ref, target: 'seals' })).toEqual({
        ok: false,
        error: 'Site did not give this card.',
      });
      redirect = false;

      // Not for a user who does not hold the box, a linked box or an app.
      expect(await sharedMaps(outsider)).toEqual([]);
      expect((await agent(outsider, 'recall_open', { map: ref })).ok).toBe(false);
      const link = { surface: { ...surfaceOf(reader), via: 'federation' } };
      for (const ctx of [link, { caller: { entry: 'app' } }]) {
        expect(await sharedMaps(reader, ctx)).toEqual([]);
        expect((await agent(reader, 'recall_open', { map: ref }, ctx)).ok).toBe(false);
      }
    });

    it('taken back, it is gone for agents at once', async () => {
      expect(await accept(reader, mapA, false)).toEqual({ ok: true });
      expect(await sharedMaps(reader)).toEqual([]);
      expect((await agent(reader, 'recall_open', { map: `shared:${mapA}` })).ok).toBe(false);
    });
  });

  describe('secrets: a person reveals one by hand, once an Admin user lets their box', () => {
    let secret = '';
    let other = '';
    type Out = { ok: boolean; output?: unknown; error?: string };
    /** What Rita's screen asks for over the link. */
    const shared = async (tool: string, args: Record<string, unknown>, ws = wsA) => {
      const { sharedRead } = await import('@mantle/tools/shared-read');
      return withRita(() => sharedRead(anchor, peerId, tool, args, { ws })) as Promise<Out>;
    };
    const withRita = <T>(fn: () => Promise<T>) => m.withViewer({ login: reader }, fn);
    const reveal = async (id: string, opts: { login?: string; ws?: string } = {}) => {
      const { sharedSecretReveal } = await import('@mantle/tools/shared-read');
      const res = await m.withViewer({ login: opts.login ?? reader }, () =>
        sharedSecretReveal(anchor, peerId, id, { ws: opts.ws ?? wsA, by: 'Rita Reader' }),
      );
      return res && { status: res.status, body: await res.json() };
    };
    const allow = async (on: boolean) => {
      const { setPeerAccess } = await import('@mantle/content');
      await setPeerAccess(anchor, peerId, { revealSecrets: on });
    };
    const logged = () =>
      sql<{ actor_id: string; detail: Record<string, string> }[]>`
        select actor_id, detail from audit_log where action = 'secret.reveal' order by created_at`;

    beforeAll(async () => {
      const { createSecret } = await import('@mantle/content/secrets');
      const make = async (title: string, ws: string) => {
        const { id } = await createSecret(anchor, {
          title,
          description: 'For the pump panel.',
          kind: 'password',
          tags: ['panel'],
          note: 'Ask Ada first.',
          fields: [{ label: 'PIN', value: 'k7-hush-42' }],
        });
        await m.withSubtreeHeads(id, [], (tx) =>
          tx.execute(m.sql`insert into item_grants (node_id, workspace_id) values (${id}, ${ws})`),
        );
        return id;
      };
      secret = await make('Panel PIN', wsA);
      other = await make('Private PIN', wsOther);
      // What the extractor may keep of a secret's words, and a folder of them.
      const vec = `[${vectorOf('panel PIN pump').join(',')}]`;
      await sql`update nodes set embedding = ${vec}::vector where id = ${secret}`;
      await sql`insert into content_chunks (owner_id, node_id, ordinal, text, embedding)
        values (${anchor}, ${secret}, 0, 'Panel PIN passage', ${vec}::vector)`;
      const thing = randomUUID();
      await sql`insert into entities (id, owner_id, kind, name) values
        (${thing}, ${anchor}, 'org', 'Pump maker')`;
      await sql`insert into facts (owner_id, content, kind, entity_id, source_node_id)
        values (${anchor}, 'a4-panel-fact', 'factual', ${thing}, ${secret})`;
      const { createTreeFolder } = await import('@mantle/content/tree');
      const vault = await createTreeFolder(anchor, 'secrets', {
        name: 'Panel vault',
        parentId: null,
      });
      await m.withSubtreeHeads(vault.id, [], (tx) =>
        tx.execute(
          m.sql`insert into item_grants (node_id, workspace_id) values (${vault.id}, ${wsA})`,
        ),
      );
    }, 60_000);

    /** A tool's arguments, guessed from its schema to name `id` and the
     *  Secrets tree: the needed ones, all, and each other one alone. */
    const guesses = (schema: unknown, id: string): Record<string, unknown>[] => {
      type Prop = { type?: string; format?: string; enum?: unknown[]; items?: Prop };
      const { properties = {}, required = [] } = (schema ?? {}) as {
        properties?: Record<string, Prop>;
        required?: string[];
      };
      const value = (name: string, p: Prop): unknown => {
        if (p.enum) return p.enum.find((v) => v === 'secrets' || v === 'secret') ?? p.enum[0];
        if (p.type === 'array') return [value(name.replace(/s$/, ''), p.items ?? {})];
        if (p.type === 'boolean') return true;
        if (p.type === 'integer' || p.type === 'number') return 20;
        if (p.type === 'object') return {};
        if (p.format === 'uuid' || /(^|_)(id|node|item|folder|parent)$/.test(name)) return id;
        return /path|branch/.test(name) ? 'secrets' : 'panel';
      };
      const all = Object.fromEntries(Object.entries(properties).map(([k, p]) => [k, value(k, p)]));
      const need = Object.fromEntries(Object.entries(all).filter(([k]) => required.includes(k)));
      return [need, all, ...Object.entries(all).map(([k, v]) => ({ ...need, [k]: v }))];
    };
    /** What every tool the box may call says of `id`, over its real MCP
     *  surface. Not those that draw a picture or wait for a message. */
    const everyTool = async (id: string) => {
      const { getBuiltin } = await import('@mantle/tools');
      const out = new Map<string, string>();
      for (const [name, call] of await surface(`?ws=${wsA}`)) {
        if (/render|screenshot|image|pdf|_wait$/.test(name)) continue;
        for (const [n, args] of guesses(getBuiltin(name)?.inputSchema, id).entries()) {
          const r = (await call(args, {})) as Reply;
          out.set(`${name} ${n}`, (r.content ?? []).map((p) => p.text ?? '').join('\n'));
        }
      }
      return out;
    };

    it('off, as every link is: no tool says anything of a secret', async () => {
      const says = await everyTool(secret);
      expect(says.size).toBeGreaterThan(300);
      const about = /Panel PIN|pump panel|Panel vault|a4-panel-fact/;
      expect([...says].filter(([, text]) => about.test(text))).toEqual([]);
      // Nor that there is one: the answer is the one an unknown id has.
      const none = randomUUID();
      const unknown = await everyTool(none);
      const plain = (text = '') => text.replaceAll(secret, 'ID').replaceAll(none, 'ID');
      expect([...says].filter(([k, text]) => plain(text) !== plain(unknown.get(k)))).toEqual([]);
      expect(await reveal(secret)).toMatchObject({ status: 403 });
      expect(await logged()).toEqual([]);
    }, 300_000);

    it('off, an assistant that a call starts reads none either', async () => {
      const titles = async () =>
        await m.db.execute(m.sql`select title from nodes where id = ${secret}`);
      const turn = { kind: 'assistant' as const, loginId: box, ws: [wsA], modWs: [] };
      const started = () => m.withTurnScope(turn, titles);
      const { mcpLoginScope } = ls;
      const from = async (secrets: boolean) => {
        const scope = await mcpLoginScope({
          loginId: box,
          via: 'peer',
          ...(secrets ? { secrets: true as const } : {}),
        });
        const run = <T>(fn: () => Promise<T>) => m.withTurnScope(scope, fn, { writes: true });
        return [
          (await run(started)).length,
          (await run(() => m.asSystem(started, 'app-data'))).length,
        ];
      };
      expect(await from(false)).toEqual([0, 0]);
      expect(await from(true)).toEqual([1, 1]);
    });

    it('on: the list, and the value with a row that says who asked', async () => {
      await allow(true);
      const says = [...(await everyTool(secret)).values()];
      expect(says.filter((text) => text.includes('Panel PIN')).length).toBeGreaterThan(3);
      expect(says.filter((text) => text.includes('hush'))).toEqual([]);
      const list = await shared('tree_folder_items', { kind: 'secrets', view: 'names' });
      expect(JSON.stringify(list.output)).toContain('Panel PIN');
      expect(JSON.stringify(list.output)).not.toContain('Private PIN');
      const counts = await shared('workspaces_list', { contents: true });
      expect(counts.output).toMatchObject({
        workspaces: [{ id: wsA, items: { secrets: 1 } }],
      });
      const shown = await reveal(secret);
      expect(shown).toMatchObject({
        status: 200,
        body: { payload: { note: 'Ask Ada first.', fields: [{ value: 'k7-hush-42' }] } },
      });
      const rows = await logged();
      expect(rows).toMatchObject([
        { actor_id: box, detail: { secretId: secret, peerId, box: 'Site', by: 'Rita Reader' } },
      ]);
      expect(JSON.stringify(rows)).not.toContain('hush');
    });

    it('no other secret, workspace or user', async () => {
      expect(await reveal(other)).toMatchObject({ status: 404 });
      expect(await reveal(other, { ws: wsOther })).toMatchObject({ status: 404 });
      expect(await reveal(secret, { ws: wsB })).toMatchObject({ status: 404 });
      expect(await reveal(secret, { login: outsider })).toBeNull();
      expect(await logged()).toHaveLength(1);
    });

    it('no row, no value', async () => {
      const audit = await import('./audit');
      const spy = vi.spyOn(audit, 'logAudit').mockRejectedValue(new Error('the log is full'));
      const route = await import('@/app/api/federation/secrets/[id]/reveal/route');
      const asked = route.POST(
        new Request(`http://x/api/federation/secrets/${secret}/reveal?ws=${wsA}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: '{"by":"Rita"}',
        }),
        { params: Promise.resolve({ id: secret }) },
      );
      await expect(asked).rejects.toThrow('the log is full');
      spy.mockRestore();
    });

    it('no tool reads the value', async () => {
      const node = await shared('node_read', { node_id: secret });
      expect(JSON.stringify(node.output)).toContain('For the pump panel.');
      expect(JSON.stringify(node.output)).not.toContain('hush');
    });

    it('turned off again, it stops at once', async () => {
      await allow(false);
      expect(await reveal(secret)).toMatchObject({ status: 403 });
      expect((await shared('tree_folder_items', { kind: 'secrets' })).ok).toBe(false);
    });

    it('goes off when the box acts as another login', async () => {
      const { setPeerAccess } = await import('@mantle/content');
      await allow(true);
      const moved = await setPeerAccess(anchor, peerId, { actsAs: { loginId: reader } });
      expect(moved?.peer.revealSecrets).toBe(false);
      const back = await setPeerAccess(anchor, peerId, { actsAs: { loginId: box } });
      expect(back?.peer.revealSecrets).toBe(false);
      // Its login's sessions end (lib/peer-unbind.ts): set again, it is off.
      await allow(true);
      await sql`update mantle_peers
        set acts_as_login_id = null, ended_acts_as_login_id = ${box} where id = ${peerId}`;
      const again = await setPeerAccess(anchor, peerId, { actsAs: { loginId: box } });
      expect(again?.peer.revealSecrets).toBe(false);
    });
  });

  describe('an app of a shared workspace', () => {
    const moderates = (yes: boolean) =>
      superuserExec(
        scratch!.url,
        m.sql`update workspace_users set moderator = ${yes} where login_id = ${reader}`,
      );
    beforeAll(async () => {
      await (await import('@mantle/tools')).seedBuiltinTools(anchor);
      await moderates(true);
      // As a box runs: the database itself refuses what a rule forbids.
      await superuserExec(
        scratch!.url,
        m.sql`select mantle_set_actor_check('on'), mantle_set_edit_check('on')`,
      );
    }, 60_000);

    const adopt = async (login: string, title?: string) => {
      const { adoptSharedApp } = await import('@mantle/tools');
      return as(login, () =>
        m.withCreateHome({ createWs: wsLocal, privateWs: null }, () =>
          adoptSharedApp(
            anchor,
            { peerId, appId: appA, ws: wsA },
            { ...(title ? { title } : {}), authorLoginId: login },
          ),
        ),
      );
    };
    const local = async (id: string) => {
      const { getApp } = await import('@mantle/content');
      const app = await as(reader, () => getApp(anchor, id));
      if (!app) throw new Error('the reader does not read the copy');
      return app;
    };
    let copy = '';
    /** app_publish as the reader's agent. */
    const agentPublish = async () => {
      const { BUILTIN_TOOLS, turnCaller } = await import('@mantle/tools');
      const tool = BUILTIN_TOOLS.find((t) => t.slug === 'app_publish')!;
      return as(reader, () =>
        tool.handler({ id: copy }, {
          ownerId: anchor,
          surface: { kind: 'web', loginId: reader },
          caller: turnCaller(),
        } as never),
      );
    };

    it('is listed and shown with what it needs here, never its draft', async () => {
      const { previewSharedApp } = await import('@mantle/tools');
      const shared = await import('@mantle/tools/shared-read');
      await as(reader, async () => {
        const list = await shared.sharedRead(anchor, peerId, 'app_list', {}, { ws: wsA });
        const rows = (list as { output: Record<string, unknown>[] }).output;
        expect(rows.find((a) => a.id === appA)).toMatchObject({
          name: 'Pump log',
          icon: 'lucide:gauge',
          color: 'blue',
          folder: null,
          coverAt: null,
        });
        const seen = await previewSharedApp(anchor, peerId, appA, wsA);
        expect(seen).toMatchObject({
          ok: true,
          preview: {
            title: 'Pump log',
            published: true,
            hasData: true,
            tools: { here: ['note_list'], missing: ['no_such_tool'] },
          },
        });
        expect((await previewSharedApp(anchor, peerId, appA, wsB)).ok).toBe(false);
      });
      await as(outsider, async () => {
        expect((await previewSharedApp(anchor, peerId, appA, wsA)).ok).toBe(false);
      });
    });

    it('its pictures come by the bytes route, in the shared workspace only', async () => {
      const { setAppPicture } = await import('@mantle/content');
      const { appCoverWebp } = await import('@mantle/tools');
      const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        'base64',
      );
      const webp = (await appCoverWebp(png))!;
      await setAppPicture(anchor, appA, webp);
      const shared = await import('@mantle/tools/shared-read');
      await as(reader, async () => {
        const get = (part: 'cover' | 'preview', ws: string) =>
          shared.sharedFile(anchor, peerId, appA, part, { ws });
        const cover = await get('cover', wsA);
        expect(cover!.headers.get('content-type')).toBe('image/webp');
        expect(Buffer.from(await cover!.arrayBuffer()).equals(webp)).toBe(true);
        expect((await get('preview', wsA))!.status).toBe(404);
        expect((await get('cover', wsB))!.status).toBe(404);
      });
      // A separate preview picture of before still shows, until a new header.
      await superuserExec(
        scratch!.url,
        m.sql`with q as (select set_config('session_replication_role', 'replica', true))
          update apps set preview = cover, preview_at = now() from q where node_id = ${appA}`,
      );
      const oldPicture = () =>
        as(reader, () => shared.sharedFile(anchor, peerId, appA, 'preview', { ws: wsA }));
      const before = await oldPicture();
      expect(before!.status).toBe(200);
      await before!.body?.cancel();
      // A screenshot: the published build, drawn as the author.
      const { registerAppRenderer, setAppCoverFromScreenshot } = await import('@mantle/tools');
      const { getApp } = await import('@mantle/content');
      const drawn: unknown[] = [];
      registerAppRenderer(async (o) => {
        drawn.push(o.build.storageKey);
        return {
          ok: true,
          png,
          mime: 'image/png',
          width: 1,
          height: 1,
          ready: true,
          consoleErrors: [],
          blocked: [],
          refused: [],
          hostCalls: 0,
        };
      });
      const ctx = { ownerId: anchor, surface: { kind: 'web', loginId: anchor } } as never;
      const was = (await getApp(anchor, appA))!.coverAt;
      expect(await setAppCoverFromScreenshot(ctx, appA)).toEqual({ ok: true });
      expect(drawn).toHaveLength(1);
      expect((await getApp(anchor, appA))!.coverAt).not.toBe(was);
      expect((await oldPicture())!.status).toBe(404);
      expect((await setAppCoverFromScreenshot(ctx, appDraftOnly)).ok).toBe(false);
    });

    it('names its guide only to who reads that Page or Present too', async () => {
      const { getApp, updateAppMeta } = await import('@mantle/content');
      const { previewSharedApp } = await import('@mantle/tools');
      const seen = async () => {
        const res = await as(reader, () => previewSharedApp(anchor, peerId, appA, wsA));
        return res.ok ? res.preview.guide : res;
      };
      expect(await seen()).toBeNull();
      await updateAppMeta(anchor, appA, { guideId: pageA });
      expect(await seen()).toEqual({ id: pageA, kind: 'page', title: 'Pump page' });
      await updateAppMeta(anchor, appA, { guideId: canvasA });
      expect(await seen()).toMatchObject({ id: canvasA, kind: 'present' });
      // One the linked box may not read: its author sees it, the box does not.
      await updateAppMeta(anchor, appA, { guideId: canvasOther });
      expect((await getApp(anchor, appA))!.guide).toMatchObject({ id: canvasOther });
      expect(await seen()).toBeNull();
      // Neither a file, nor an app, nor nothing at all.
      for (const guideId of [fileA, appA, randomUUID()]) {
        await expect(updateAppMeta(anchor, appA, { guideId })).rejects.toThrow(/No such Page/);
      }
      await updateAppMeta(anchor, appA, { guideId: null });
      expect((await getApp(anchor, appA))!.guide).toBeNull();
    });

    it('runs as a trial on an empty file of its own, and leaves nothing here', async () => {
      const { buildSharedApp } = await import('@mantle/tools');
      const trials = await import('@mantle/content/app-trial');
      const counts = async () =>
        (
          await sql`select (select count(*) from nodes)::int as nodes,
            (select count(*) from app_databases)::int as dbs`
        )[0]!;
      const before = await counts();
      const from = { peerId, appId: appA, ws: wsA };
      expect((await as(outsider, () => buildSharedApp(anchor, from))).ok).toBe(false);
      expect(
        (await as(reader, () => buildSharedApp(anchor, { ...from, appId: appDraftOnly }))).ok,
      ).toBe(false);
      const made = await as(reader, () => buildSharedApp(anchor, from));
      if (!made.ok) throw new Error(made.error);
      expect(made.build.code).toContain('One');
      expect(made.build.sourceWs).toBeNull();

      await trials.startAppTrial(reader, 'k', made.build);
      const run = async (sqlText: string, op: 'query' | 'exec' = 'query', params: unknown[] = []) =>
        trials.appTrialSql(trials.appTrial(reader, 'k')!, { op, sql: sqlText, params });
      await run('INSERT INTO readings (v) VALUES (?)', 'exec', [3]);
      expect(await run('SELECT v FROM readings')).toEqual([{ v: 3 }]);
      expect(await run('SELECT :host_me_name AS n')).toEqual([{ n: 'Preview' }]);
      await expect(run('DELETE FROM readings')).rejects.toThrow();
      await expect(run("ATTACH DATABASE '/tmp/x' AS x", 'exec')).rejects.toThrow(/not allowed/);
      expect(
        await trials.appTrialSql(trials.appTrial(reader, 'k')!, {
          op: 'batch',
          statements: [{ sql: 'INSERT INTO readings (v) VALUES (4)', params: [] }],
        }),
      ).toEqual({ changes: [1] });
      // Another login has none, and a new start is empty again.
      expect(trials.appTrial(outsider, 'k')).toBeNull();
      const old = trials.appTrial(reader, 'k')!;
      await trials.startAppTrial(reader, 'k', made.build);
      expect(await run('SELECT v FROM readings')).toEqual([]);
      // A write of the ended one that comes late leaves no file behind.
      await trials
        .appTrialSql(old, { op: 'exec', sql: 'CREATE TABLE late (v)', params: [] })
        .catch(() => {});
      await vi.waitFor(() => expect(existsSync(old.file)).toBe(false));
      // The oldest goes when too many are held.
      for (let i = 0; i < trials.APP_TRIALS_MAX; i++) {
        await trials.startAppTrial(reader, `n${i}`, {
          code: '',
          css: '',
          schemaSql: '',
          sourceWs: null,
        });
      }
      expect(trials.appTrial(reader, 'k')).toBeNull();
      expect(await counts()).toEqual(before);
    });

    it("shows the data on its own box, read only, when that box opened the app's data", async () => {
      const { buildSharedApp, readSharedAppData } = await import('@mantle/tools');
      const { updateAppMeta, getApp } = await import('@mantle/content');
      const { appDbExec } = await import('@mantle/content/app-broker');
      const from = { peerId, appId: appA, ws: wsA };
      const schema = (await getApp(anchor, appA))!.manifest.sqlite;
      await m.asSystem(
        () => appDbExec(anchor, appA, 'INSERT INTO readings (v) VALUES (7)', [], schema),
        'app-data',
      );
      const read = (sqlText: string, login = reader, at: typeof from = from) =>
        as(login, () => readSharedAppData(anchor, at, { sql: sqlText, params: [] }));
      const rows = 'SELECT v FROM readings';
      expect((await read(rows)).ok).toBe(false);
      await updateAppMeta(anchor, appA, { mcpAccess: true });
      expect(await read(rows)).toEqual({ ok: true, rows: [{ v: 7 }] });
      expect((await read('DELETE FROM readings RETURNING v')).ok).toBe(false);
      expect(await read(rows)).toEqual({ ok: true, rows: [{ v: 7 }] });
      // Not from a workspace that does not hold it, nor for one with no link.
      expect((await read(rows, reader, { ...from, ws: wsB })).ok).toBe(false);
      expect((await read(rows, outsider)).ok).toBe(false);
      const made = await as(reader, () => buildSharedApp(anchor, from));
      expect(made).toMatchObject({ ok: true, build: { sourceWs: wsA } });
      // Only the preview asks it: no agent, no other screen.
      const shared = await import('@mantle/tools/shared-read');
      expect(shared.isSharedReadTool('app_data_query')).toBe(false);
      expect(shared.isSharedScreenTool('app_data_query')).toBe(false);
      await updateAppMeta(anchor, appA, { mcpAccess: false });
      expect((await read(rows)).ok).toBe(false);
    });

    it('is adopted: the code, the look and where it came from; no tools, no data', async () => {
      const res = await adopt(reader, 'Our pump log');
      expect(res).toMatchObject({
        ok: true,
        app: {
          title: 'Our pump log',
          buildOk: true,
          heldToolSlugs: [],
          requestedToolSlugs: ['note_list'],
          droppedToolSlugs: ['no_such_tool'],
        },
      });
      copy = (res as { app: { id: string } }).app.id;
      const app = await local(copy);
      expect(app).toMatchObject({
        authorLevel: 'team',
        // A draft: it runs for no one until a person publishes it.
        hasDraft: true,
        publishedBuild: null,
        draft: { files: { 'App.tsx': APP_V1 } },
        description: 'Log the pump readings.',
        color: 'blue',
        source: { files: { 'App.tsx': APP_V1 } },
        adoptedFrom: { peerId, box: 'Site', appId: appA, ws: wsA },
      });
      expect(app.manifest.toolSlugs).toEqual([]);
      expect(app.manifest.sqlite?.schemaSql).toContain('readings');
      expect(app.coverAt).not.toBeNull();
      expect(await agentPublish()).toMatchObject({
        ok: false,
        error: expect.stringContaining('a person publishes that by hand'),
      });
      const { publishApp } = await import('@mantle/content');
      await as(reader, () => publishApp(anchor, copy, {}));
      expect(await local(copy)).toMatchObject({ hasDraft: false, publishedBuild: { ok: true } });
    });

    it('is refused for a user who does not hold the box, and before it is published', async () => {
      const { adoptSharedApp } = await import('@mantle/tools');
      const count = async () =>
        (await sql`select count(*)::int as n from nodes where type = 'app'`)[0]!.n;
      const before = await count();
      expect((await adopt(outsider)).ok).toBe(false);
      const none = await as(reader, () =>
        adoptSharedApp(anchor, { peerId, appId: appDraftOnly, ws: wsA }),
      );
      expect(none).toMatchObject({ ok: false, error: expect.stringContaining('not published') });
      expect(await count()).toBe(before);
    });

    it('takes a newer version into its draft, with a backup, and keeps the live code', async () => {
      const apps = await import('@mantle/content');
      const { updateAdoptedApp } = await import('@mantle/tools');
      const update = (discardDraft?: boolean, schemaHash?: string) =>
        as(reader, () =>
          updateAdoptedApp(anchor, copy, { discardDraft, schemaHash, actorLoginId: reader }),
        );
      expect(await update()).toMatchObject({
        ok: false,
        error: expect.stringContaining('newest version'),
      });

      await apps.saveDraftSource(anchor, appA, { entry: 'App.tsx', files: { 'App.tsx': APP_V2 } });
      await apps.setManifest(anchor, appA, {
        sqlite: {
          schemaSql:
            'CREATE TABLE IF NOT EXISTS readings (v REAL); CREATE TABLE IF NOT EXISTS pumps (n TEXT);',
          schemaVersion: 2,
        },
      });
      await publishNew(appA);
      // An Admin user trusted the copy's tools: new code from the box is not
      // that code, so it is at team rules again.
      await apps.setAppAuthorLevel(anchor, copy, 'admin');
      const was = (await local(copy)).adoptedFrom!.version;
      // Only who may change its code.
      await moderates(false);
      await expect(update()).rejects.toThrow(/not allowed/);
      await moderates(true);
      // The other box's SQL runs on the data here only for who saw it.
      const asked = await update();
      expect(asked).toMatchObject({
        ok: false,
        reason: 'schema',
        schema: { sql: expect.stringContaining('pumps') },
      });
      expect(await update(false, 'f'.repeat(64))).toMatchObject({ ok: false, reason: 'schema' });
      const same = await local(copy);
      expect(same).toMatchObject({ hasDraft: false, authorLevel: 'admin' });
      expect(same.manifest.sqlite?.schemaSql).not.toContain('pumps');
      const { hash } = (asked as { schema: { hash: string } }).schema;
      expect(await update(false, hash)).toMatchObject({
        ok: true,
        app: { buildOk: true },
      });
      const staged = await local(copy);
      expect(staged).toMatchObject({
        authorLevel: 'team',
        hasDraft: true,
        source: { files: { 'App.tsx': APP_V1 } },
        draft: { files: { 'App.tsx': APP_V2 } },
        adoptedFrom: { version: was },
      });
      expect(staged.adoptedNextVersion).toBeGreaterThan(was);
      expect(staged.manifest.sqlite).toMatchObject({
        schemaVersion: 2,
        schemaSql: expect.stringContaining('pumps'),
      });
      const [kept] =
        await sql`select note from node_snapshots where node_id = ${copy} and trigger = 'pre_import'`;
      expect(kept!.note).toBe('before an update from Site');

      // The draft is unpublished work now: only a yes replaces it.
      expect(await update()).toMatchObject({ ok: false, reason: 'draft' });
      expect(await update(true)).toMatchObject({ ok: true });

      expect((await agentPublish()).ok).toBe(false);
      await as(reader, () => apps.publishApp(anchor, copy, {}));
      const live = await local(copy);
      expect(live).toMatchObject({
        hasDraft: false,
        source: { files: { 'App.tsx': APP_V2 } },
        adoptedNextVersion: null,
        adoptedFrom: { version: staged.adoptedNextVersion, box: 'Site' },
      });
    });

    it('an app that was made here has nothing to update from', async () => {
      const { updateAdoptedApp } = await import('@mantle/tools');
      expect((await updateAdoptedApp(anchor, appA)).ok).toBe(false);
    });
  });

  describe('one search for this memory core and the linked boxes', () => {
    const offline = randomUUID();
    const slow = randomUUID();
    let hanging: Server;
    type Hit = {
      id?: string;
      nodeId?: string;
      title?: string;
      nodeTitle?: string;
      text?: string;
      url?: string;
      workspace?: { name: string };
      shared?: { box: string; box_id: string; workspace?: string; workspace_id?: string };
      error?: string;
    };
    const search = async (
      login: string,
      slug: string,
      input: Record<string, unknown>,
      ctx = {},
    ) => {
      const { SEARCH_TOOLS } = await import('@mantle/tools');
      const tool = SEARCH_TOOLS.find((t) => t.slug === slug)!;
      const res = await as(login, () =>
        tool.handler(input, {
          ownerId: anchor,
          surface: { kind: 'web', loginId: login },
          ...ctx,
        } as never),
      );
      if (!res.ok) throw new Error(res.error);
      return { hits: res.output as Hit[], untrusted: res.untrusted };
    };
    const passage = (node: string, heading: string, text: string) =>
      superuserExec(
        scratch!.url,
        m.sql`insert into content_chunks (owner_id, node_id, ordinal, heading_path, text, embedding)
          values (${anchor}, ${node}, 0, ${heading}, ${text}, ${JSON.stringify(vectorOf(text))}::vector)`,
      );
    const link = async (id: string, name: string, url: string) => {
      const { seal } = await import('@mantle/crypto');
      const { hashToken } = await import('@mantle/content/peers-crypto');
      const node = randomUUID();
      await superuserExec(
        scratch!.url,
        m.sql`insert into nodes (id, owner_id, type, title, path)
          values (${node}, ${anchor}, 'mantle_peer', ${name}, 'peers')`,
      );
      await sql`insert into mantle_peers
          (id, owner_id, node_id, display_name, base_url, inbound_token_hash, outbound_token_enc)
        values (${id}, ${anchor}, ${node}, ${name}, ${url}, ${hashToken(id)},
                ${seal('x', id).ciphertext})`;
      await superuserExec(
        scratch!.url,
        m.sql`insert into workspace_resources (workspace_id, type, ref_id)
          values (${wsLocal}, 'peer', ${id})`,
      );
    };
    const unlink = (id: string) => sql`delete from mantle_peers where id = ${id}`;

    beforeAll(async () => {
      const notes = await import('@mantle/content/notes');
      const mine = await notes.createNote(anchor, { title: 'Our pump log', content: 'pump' });
      await m.withSubtreeHeads(mine.id, [], (tx) =>
        tx.execute(
          m.sql`insert into item_grants (node_id, workspace_id) values (${mine.id}, ${wsLocal})`,
        ),
      );
      await passage(mine.id, 'Log', 'the pump ran hot on monday');
      await passage(pageA, 'Start', 'prime the pump before you start it');
      await passage(noteOther, 'Plan', 'the private pump plan');
      hanging = createServer(() => {});
      await new Promise<void>((done) => hanging.listen(0, '127.0.0.1', done));
    }, 60_000);
    afterAll(async () => {
      hanging?.closeAllConnections();
      hanging?.close();
      await unlink(offline);
      await unlink(slow);
    });

    it('search_nodes finds ours and theirs, each with where it is from', async () => {
      const { hits, untrusted } = await search(reader, 'search_nodes', { q: 'pump' });
      expect(untrusted).toBe(true);
      expect(hits[0]).toMatchObject({ title: 'Our pump log' });
      expect(hits[0]!.shared).toBeUndefined();
      const page = hits.find((h) => h.id === pageA);
      expect(page!.shared).toEqual({
        box: 'Site',
        box_id: peerId,
        workspace: 'Engineering',
        workspace_id: wsA,
      });
      expect(hits.filter((h) => h.id === pageA)).toHaveLength(1);
      expect(page!.url).toMatch(
        new RegExp(`/shared/${peerId}\\.${wsA}\\?tab=pages&item=${pageA}$`),
      );
      // What the box does not share is not found.
      expect(hits.some((h) => h.id === noteOther)).toBe(false);
    });

    it('search_chunks brings their passages, and shared_read reads on', async () => {
      const { hits, untrusted } = await search(reader, 'search_chunks', { q: 'prime the pump' });
      expect(untrusted).toBe(true);
      const theirs = hits.filter((h) => h.shared);
      expect(theirs[0]).toMatchObject({
        nodeId: pageA,
        text: 'prime the pump before you start it',
        shared: { box_id: peerId, workspace: 'Engineering' },
      });
      expect(hits.some((h) => h.text?.includes('private'))).toBe(false);
      const { SHARED_TOOLS } = await import('@mantle/tools');
      const read = SHARED_TOOLS.find((t) => t.slug === 'shared_read')!;
      const section = await as(reader, () =>
        read.handler(
          {
            box: theirs[0]!.shared!.box_id,
            tool: 'read_section',
            args: { node_id: pageA, heading: 'Start' },
          },
          { ownerId: anchor } as never,
        ),
      );
      expect(section).toMatchObject({ ok: true, untrusted: true });
      expect(JSON.stringify(section)).toContain('prime the pump');
    });

    it('stays on this memory core for a folder of it, an app, a link and a user with no box', async () => {
      const own = async (login: string, input: Record<string, unknown>, ctx = {}) => {
        for (const slug of ['search_nodes', 'search_chunks']) {
          const r = await search(login, slug, input, ctx);
          expect(
            r.hits.some((h) => h.shared),
            slug,
          ).toBe(false);
          expect(r.untrusted, slug).toBeUndefined();
        }
      };
      await own(reader, { q: 'pump', branch: 'files.pumps' });
      await own(reader, { q: 'pump' }, { caller: { entry: 'app', via: 'app' } });
      await own(reader, { q: 'pump' }, { surface: { kind: 'owner', via: 'federation' } });
      await own(outsider, { q: 'pump' });
    });

    it('a linked box searches passages in what is shared with it, and hears the workspace', async () => {
      const r = await read('search_chunks', { q: 'pump' });
      expect(r.isError, r.text).toBe(false);
      const hits = r.json as Hit[];
      expect(hits.map((h) => h.nodeId)).toEqual([pageA]);
      expect(hits[0]!.workspace).toEqual({ id: wsA, name: 'Engineering' });
    });

    it('a model is told what is shared, in the turn and in the brief', async () => {
      const { sharedWorkspacesBlock } = await import('@mantle/tools');
      const block = (login: string) => as(login, () => sharedWorkspacesBlock({ ownerId: anchor }));
      expect(await block(reader)).toContain('- Site: Engineering; Safety');
      expect(await block(outsider)).toBe('');
    });

    it('a box that is off or slow is named, and does not hold up the answer', async () => {
      await link(offline, 'Closed site', 'http://127.0.0.1:1');
      await link(slow, 'Slow site', `http://127.0.0.1:${(hanging.address() as AddressInfo).port}`);
      const t0 = Date.now();
      const { hits } = await search(reader, 'search_chunks', { q: 'prime the pump' });
      expect(Date.now() - t0).toBeLessThan(10_000);
      expect(hits.some((h) => h.nodeId === pageA)).toBe(true);
      expect(hits.some((h) => h.text === 'the pump ran hot on monday')).toBe(true);
      expect(
        hits
          .filter((h) => h.error)
          .map((h) => h.shared!.box)
          .sort(),
      ).toEqual(['Closed site', 'Slow site']);
      // A link that is switched off is not asked, and not named.
      await sql`update mantle_peers set enabled = false where id in ${sql([offline, slow])}`;
      const later = await search(reader, 'search_chunks', { q: 'prime the pump' });
      expect(later.hits.some((h) => h.error)).toBe(false);
    }, 20_000);
  });

  // Last: it spends the whole budget.
  it('a linked box has one budget for files, whatever address it calls from', async () => {
    const { GET } = await import('@/app/api/federation/files/[id]/route');
    const { rateLimit } = await import('./rate-limit');
    const budget = { max: 600, windowMs: 60_000 };
    while (rateLimit(`federation-files:${peerId}`, budget).ok);
    const out = await GET(
      new Request(`http://x/api/federation/files/${fileA}?raw=1`, {
        headers: { authorization: `Bearer ${token}`, 'x-forwarded-for': '203.0.113.9' },
      }),
      { params: Promise.resolve({ id: fileA }) },
    );
    expect(out.status).toBe(429);
    expect(Number(out.headers.get('retry-after'))).toBeGreaterThan(0);
  });
});
