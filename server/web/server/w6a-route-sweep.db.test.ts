/**
 * W6a route sweep (workspaces plan 11, T4, U5), on a migrated scratch
 * database through the real app (createApp), with signed session cookies.
 * The route loader opens a request slot around every handler and the
 * session guard fills it; this file reads what the guard did per request.
 *
 *  - an Admin user: every GET of an owner route of brain items reads in the
 *    user's own scope (kind 'user'); nothing answers 500;
 *  - an Admin user with every area switched off: every management route
 *    refuses it (403 reason 'area') before its handler runs;
 *  - a member: every route, every method. Never the system pool (except
 *    the sign-in routes about its own login row); the owner routes refuse it
 *    except the reads opened to every login (MEMBER_OPEN_READS), which run
 *    in its scope; the member routes that read brain items run in its scope
 *    too (W7e), only its own things ('self') hold their own rule; nothing
 *    answers 500;
 *  - no admin screen shows another user's private item: a member's private
 *    workspace item and an item of a workspace the Admin user is not in
 *    appear on no list, search or item route for the Admin user.
 *  - drafts: an Admin user reads the draft of an item it may edit; a member
 *    never reads a draft on the owner routes.
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test server/web/server/w6a-route-sweep.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RequestOutcome } from '@mantle/db';
import { buildRoutePolicy, memberOpenRead, memberOpenWrite } from '../lib/auth/route-policy';
import { rowAnswers, type RowAnswers } from './test-support';
import { PUBLIC_PATHS } from '../lib/auth-constants';
import { asSuperuser } from '@mantle/db/test-support';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

const seen = vi.hoisted(() => ({
  last: null as unknown,
  reads: [] as readonly string[],
  writes: [] as readonly string[],
}));

// Read what the guard did, inside the request's own slot, once the handler
// is done.
vi.mock('@mantle/db', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@mantle/db')>();
  return {
    ...orig,
    runInRequestSlot: <T>(fn: () => T) =>
      orig.runInRequestSlot(async () => {
        try {
          return await fn();
        } finally {
          seen.last = orig.currentRequestOutcome();
          seen.reads = orig.ownRuleSystemReads();
          seen.writes = orig.requestSystemWrites();
        }
      }),
  };
});

// A canvas frame's document needs the built canvas runtime, which a test
// clone lacks: the frame answers the canvas it read, as is (the canvas
// cell asks which canvas the frame reads, not how it renders).
vi.mock('../lib/canvas-frame', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/canvas-frame')>()),
  renderCanvasFrame: async (_req: Request, _ownerId: string, canvas: { source: string }) =>
    new Response(canvas.source, { status: 200, headers: { 'content-type': 'text/html' } }),
}));

// The object store (RustFS) is outside this box's test: an app build puts
// its bundle there. Content-addressed keys, nothing kept (A0 fix round 2,
// M-3: the member sweep runs the build route on a real app).
vi.mock('@mantle/storage/write', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mantle/storage/write')>()),
  putContent: async (body: Buffer) => {
    const { createHash } = await import('node:crypto');
    const sha256 = createHash('sha256').update(body).digest('hex');
    return { key: `test/${sha256}`, sha256, size: body.length, deduped: false };
  },
}));

/**
 * The writes a request scope sends to the system pool (W6a fix round 1,
 * L2), by login kind, route and calling file (the first outside
 * @mantle/db): the typed writes (insert, update, delete), executeWrite and,
 * since fix round 2 (L-c), each system transaction (withSystemTx and the
 * heads helpers) of a READ request in the login's scope. The system's own
 * bookkeeping only:
 *  - GET /api/activity: journey.ts closes abandoned running traces (the
 *    self-heal before the read), through @mantle/tracing closeStaleTraces;
 *  - GET /api/app-nav: tree/apps-nav.ts moves the pre-tree sidebar layout
 *    and the login's own pins and opens into the tree, once; the apps
 *    kind root (tree/node-ops.ts ensureKindRoot) when it is missing;
 *  - GET /api/docs/reader: files/docs.ts registers the documentation
 *    collection on first read;
 *  - GET /api/files/files: files/ops/shared.ts makes the files root row
 *    when it is missing;
 *  - GET /api/pages/:id: pages/read.ts stores missing block ids, only for a
 *    reader who may edit the page (mayEdit);
 *  - GET /api/tree/:kind (an Admin user and a member): tree/node-ops.ts
 *    makes the kind's root row when the reader does not see one (insert on
 *    conflict do nothing; it returns no row to the reader);
 *  - GET /api/tree/apps: the kind root as above (tree/node-ops.ts), and
 *    tree/apps-nav.ts copies the login's own app pins and opens into its
 *    item_marks rows and notes that on the apps root row, once (a member
 *    and an Admin user); the pre-tree layout move (claim, folders, placing
 *    apps, its mark) runs for an Admin user only (reconcileAppNav). The
 *    sweeps fill :kind with 'notes', so apps have a cell of their own.
 * The list only shrinks; a new entry needs review.
 */
const REQUEST_SCOPE_SYSTEM_WRITES: ReadonlySet<string> = new Set<string>([
  'admin GET /api/activity update packages/tracing/src/close.ts',
  'admin GET /api/app-nav update packages/content/src/tree/apps-nav.ts',
  'admin GET /api/app-nav withSystemTx packages/content/src/tree/node-ops.ts',
  'admin GET /api/docs/reader insert packages/files/src/docs.ts',
  'admin GET /api/files/files withSystemTx packages/files/src/ops/shared.ts',
  'admin GET /api/pages/:id update packages/content/src/pages/read.ts',
  'admin GET /api/tree/:kind withSystemTx packages/content/src/tree/node-ops.ts',
  'admin GET /api/tree/apps update packages/content/src/tree/apps-nav.ts',
  'member GET /api/tree/:kind withSystemTx packages/content/src/tree/node-ops.ts',
  'member GET /api/tree/apps insert packages/content/src/tree/apps-nav.ts',
  'member GET /api/tree/apps update packages/content/src/tree/apps-nav.ts',
  'member GET /api/tree/apps withSystemTx packages/content/src/tree/node-ops.ts',
]);

/** The member entries of that list: a member's read writes nothing else. */
const MEMBER_SCOPE_SYSTEM_WRITES = [
  'member GET /api/tree/:kind withSystemTx packages/content/src/tree/node-ops.ts',
  'member GET /api/tree/apps insert packages/content/src/tree/apps-nav.ts',
  'member GET /api/tree/apps update packages/content/src/tree/apps-nav.ts',
  'member GET /api/tree/apps withSystemTx packages/content/src/tree/node-ops.ts',
];

/**
 * The reads a member route ('own-rule') sends to the system pool, by route
 * and calling file. Since W7e only the member routes about the login's own
 * things hold their own rule (route-scope.ts classes them 'self': its push
 * devices, the live stream, the old shell): its preferences, its push
 * devices. Its MCP screen is an any-login row since 2026-12-18 (an Admin
 * user reads it too) and leaves the login's scope by name (rule-in-query). The member home reads team
 * items, so it runs in the login's scope (W7e fix round 1, L1). Every member route that reads brain items runs in the
 * login's request scope (W7e), so no member route reads content on the
 * system pool. The list only shrinks, and holds only 'self' routes (tested).
 */
const OWN_RULE_SYSTEM_READS: ReadonlySet<string> = new Set([
  'GET /api/member/push/preferences server/web/lib/push/store.ts',
  'PUT /api/member/push/preferences server/web/lib/push/store.ts',
  'GET /api/member/push/subscriptions server/web/lib/push/store.ts',
]);

type Json = Record<string, unknown>;

/** Streams that never end, and routes that reach outside this box. Their
 *  gate is the same function as their siblings'; they are skipped here. */
const SKIP = [
  /\/stream$/,
  /^\/api\/realtime$/,
  /^\/api\/member\/realtime$/,
  /^\/api\/updates/,
  /^\/api\/mcp(\/|$)/,
  /^\/api\/oauth(\/|$)/,
];

describe.skipIf(!URL)('W6a route sweep: scoped reads for every login', () => {
  type Ts = typeof import('@mantle/db/test-support');
  let scratch: Awaited<ReturnType<Ts['createMigratedScratchDatabase']>> | undefined;
  let m: typeof import('@mantle/db');
  let app: import('hono').Hono;
  let manifest: readonly import('../lib/auth/route-policy').RouteManifestEntry[];
  let cookieOf: (id: string) => string;
  const owner = randomUUID(); // the anchor, an Admin user
  const noArea = randomUUID(); // an Admin user with every area off
  const mem = randomUUID(); // a member (Team), with a private workspace
  const mem2 = randomUUID(); // a member (Team), alone in "Side"
  const tag = `w6a${randomUUID().slice(0, 6)}`;
  const PASSWORD = 'a long enough password';
  const teamNote = randomUUID();
  const adminNote = randomUUID();
  const sideNote = randomUUID();
  const privNote = randomUUID();
  const teamPage = randomUUID();
  let team = '';
  let adminWs = '';
  let side = '';
  let priv = '';

  const x = async <T>(q: ReturnType<typeof sql>): Promise<T[]> =>
    (await m.systemDb.execute(q)) as unknown as T[];
  /** A fixture write to the workspace tables, as the superuser: the app
   *  pools only read them. */
  const su = async <T>(q: ReturnType<typeof sql>): Promise<T[]> =>
    (await import('@mantle/db/test-support')).superuserExec<T>(scratch!.url, q);
  const email = (who: string) => `${tag}-${who}@example.invalid`;

  const call = async (
    path: string,
    as: string | null,
    method = 'GET',
    body?: unknown,
  ): Promise<{
    status: number;
    text: string;
    outcome: RequestOutcome | null;
    reads: readonly string[];
    writes: readonly string[];
  }> => {
    seen.last = null;
    seen.reads = [];
    seen.writes = [];
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (as?.startsWith('mtlk_')) headers.authorization = `Bearer ${as}`;
    else if (as) headers.cookie = cookieOf(as);
    const res = await Promise.race([
      app.request(path, {
        method,
        headers,
        ...(method === 'GET' || method === 'HEAD' ? {} : { body: JSON.stringify(body ?? {}) }),
      }),
      new Promise<null>((r) => setTimeout(() => r(null), 20_000)),
    ]);
    if (!res) return { status: 0, text: 'timeout', outcome: null, reads: [], writes: [] };
    const text = method === 'HEAD' ? '' : await res.text().catch(() => '');
    return {
      status: res.status,
      text,
      outcome: seen.last as RequestOutcome | null,
      reads: seen.reads,
      writes: seen.writes,
    };
  };

  const homeIn = async (id: string, ws: string) => {
    await m.withHeads([id], 'update', async (tx) => {
      await tx.execute(sql`delete from item_grants where node_id = ${id}`);
      await tx.execute(sql`insert into item_grants (node_id, workspace_id, is_home)
                           values (${id}, ${ws}, true)
                           on conflict (node_id, workspace_id)
                           do update set is_home = true, via_folder_id = null, excluded = false`);
    });
  };
  const alsoIn = async (id: string, ws: string) => {
    await m.withHeads([id], 'update', async (tx) => {
      await tx.execute(sql`insert into item_grants (node_id, workspace_id) values (${id}, ${ws})
                           on conflict do nothing`);
    });
  };

  /** A concrete path for `pattern`: the Team note or page for an item id,
   *  'notes' for a tree kind, a fresh uuid for anything else. */
  const concrete = (pattern: string, real: boolean): string =>
    pattern
      .split('/')
      .map((seg) => {
        if (seg === '*') return 'x';
        if (!seg.startsWith(':')) return seg;
        if (seg === ':kind') return 'notes';
        if (real && (seg === ':id' || seg === ':nodeId')) {
          return pattern.startsWith('/api/pages') ? teamPage : teamNote;
        }
        return randomUUID();
      })
      .join('/');

  /** The kind of item an open write route names by its `:id`, or null
   *  when it names none (a create, a move by body). */
  const editKindOf = (pattern: string): string | null => {
    if (!pattern.includes('/:id')) return null;
    for (const [prefix, kind] of [
      ['/api/pages/', 'page'],
      ['/api/notes/', 'note'],
      ['/api/draws/', 'draw'],
      ['/api/tables/', 'table'],
      ['/api/apps/', 'app'],
      ['/api/files/files/', 'file'],
      ['/api/files/folders/', 'files-folder'],
      ['/api/tree/:kind/folders/', 'tree-folder'],
      ['/api/tree/items/', 'note'],
      ['/api/v1/pages/', 'page'],
      ['/api/v1/tables/', 'table'],
    ] as const) {
      if (pattern.startsWith(prefix)) return kind;
    }
    return null;
  };
  let made = 0;
  /** A fresh item of `kind` the member may edit and manage (A0 fix round,
   *  M3): made by the Admin user through its own create route, so every
   *  side row exists, then homed in the member's private workspace. One per
   *  write, so a delete never takes the item of the next. */
  const memberItem = async (kind: string): Promise<string> => {
    made += 1;
    const name = `${tag}-${kind}-${made}`;
    const [path, body, key] = (
      {
        page: ['/api/pages', { title: name }, 'page'],
        note: ['/api/notes', { title: name }, 'note'],
        draw: ['/api/draws', { title: name }, 'draw'],
        table: ['/api/tables', { title: name }, 'table'],
        app: ['/api/apps', { name }, 'app'],
        file: [
          '/api/files/files',
          { parentPath: 'files', filename: `${name}.txt`, content: 'x' },
          'file',
        ],
        'files-folder': ['/api/files/folders', { parentPath: 'files', slug: name }, 'folder'],
        'tree-folder': ['/api/tree/notes/folders', { parentId: null, name }, 'folder'],
      } as Record<string, [string, Json, string]>
    )[kind]!;
    const r = await call(path, owner, 'POST', body);
    expect(r.status, `${kind}: ${r.text.slice(0, 200)}`).toBeLessThan(300);
    const row = (JSON.parse(r.text) as Record<string, Json>)[key]!;
    const id = String(row.id ?? row.nodeId);
    expect(id, `${kind}: ${r.text.slice(0, 200)}`).toMatch(/^[0-9a-f-]{36}$/);
    await homeIn(id, priv);
    return id;
  };

  beforeAll(async () => {
    const ts: Ts = await import('@mantle/db/test-support');
    scratch = await ts.createMigratedScratchDatabase(URL!);
    process.env.DATABASE_URL = scratch.url;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    process.env.SESSION_SECRET = 'w6a-route-sweep-secret-at-least-32-characters';
    // The app build reads the app runtime's exports map; a box that never
    // built the runtime has none. A stub of its own, so the member sweep
    // really runs the build route on a real app (A0 fix round 2, M-3).
    const runtime = mkdtempSync(join(tmpdir(), 'w6a-runtime-'));
    writeFileSync(
      join(runtime, 'manifest.json'),
      JSON.stringify({
        exports: {
          '@host': ['host'],
          react: ['default', 'useState', 'useEffect', 'useMemo', 'useRef', 'useCallback'],
          'react/jsx-runtime': ['jsx', 'jsxs', 'Fragment'],
        },
      }),
    );
    process.env.MANTLE_APP_RUNTIME_MANIFEST = join(runtime, 'manifest.json');
    delete process.env.MANTLE_DETACHED_DEV;
    m = await import('@mantle/db');
    const hash = (await import('bcryptjs')).default.hashSync(PASSWORD, 4);
    await asSuperuser()(sql`insert into auth.users (id, email, password_hash, is_owner, role, display_name) values
      (${owner}, ${email('owner')}, 'x', true, 'admin', 'Olive Owner'),
      (${noArea}, ${email('noarea')}, 'x', false, 'admin', 'Nora Noarea'),
      (${mem}, ${email('mem')}, ${hash}, false, 'member', 'Mia Member'),
      (${mem2}, ${email('mem2')}, 'x', false, 'member', 'Max Member')`);
    await x(sql`insert into spaces (id, kind, login_id) values (${owner}, 'brain', ${owner})
      on conflict (id) do nothing`);
    await (await import('@mantle/db/test-support')).runWorkspacesSwitch();
    const ws = await x<{ id: string; key: string | null }>(sql`
      select id::text as id, (case when is_admin then 'admin' when name = 'Team' then 'team' end) as key from workspaces where owner_id = ${owner}`);
    team = ws.find((w) => w.key === 'team')!.id;
    const admin = ws.find((w) => w.key === 'admin')!.id;
    adminWs = admin;
    await su(
      sql`update workspace_users set limits = ${JSON.stringify({
        areas: { settings: false, users: false, assistants: false, connectors: false, keys: false },
      })}::jsonb where workspace_id = ${admin} and login_id = ${noArea}`,
    );
    const tokens = await import('../lib/auth/tokens');
    cookieOf = (id) => `mantle_session=${tokens.buildSessionCookie(id).value}`;
    const { createApp } = await import('./app');
    app = await createApp();
    manifest = (await import('./route-manifest.gen')).routeManifest;
    answers = rowAnswers(manifest);
    // Two workspaces through the real routes: Side (mem2 only) and the
    // member's private one (mem only).
    side = JSON.parse((await call('/api/workspaces', mem2, 'POST', { name: 'Side' })).text).id;
    priv = JSON.parse(
      (await call('/api/workspaces', mem, 'POST', { name: 'Mia private' })).text,
    ).id;
    expect(side && priv).toBeTruthy();
    // The items (made on the system pool, homed in Admin by the trigger).
    for (const [id, title] of [
      [teamNote, `${tag} team note`],
      [adminNote, `${tag} admin note`],
      [sideNote, `${tag} side note`],
      [privNote, `${tag} private note`],
    ] as const) {
      await x(sql`insert into nodes (id, owner_id, type, title, path)
                  values (${id}, ${owner}, 'note', ${title}, 'notes')`);
    }
    await x(sql`insert into nodes (id, owner_id, type, title, path)
                values (${teamPage}, ${owner}, 'page', ${`${tag} team page`}, 'pages')`);
    await x(sql`insert into pages (node_id, doc, draft_doc, draft_rev, draft_updated_at)
                values (${teamPage}, '{"type":"doc","content":[]}'::jsonb,
                        '{"type":"doc","content":[{"type":"paragraph"}]}'::jsonb, 1, now())`);
    await alsoIn(teamNote, team);
    await alsoIn(teamPage, team);
    await homeIn(sideNote, side);
    await homeIn(privNote, priv);
  }, 240_000);

  afterAll(async () => {
    await m?.closeDb();
    await scratch?.drop();
  });

  const skipped = (pattern: string) => SKIP.some((re) => re.test(pattern));
  /** The request-scope writes the sweeps saw (L2), checked at the end. */
  const scopeWrites = new Set<string>();
  const noteWrites = (who: 'admin' | 'member', key: string, writes: readonly string[]) => {
    for (const w of writes) {
      const file = w.replace(/^\S+ /, '').replace(/^.*?((packages|server)\/)/, '$1');
      scopeWrites.add(`${who} ${key} ${w.split(' ')[0]} ${file}`);
    }
  };
  const isPublic = (pattern: string) =>
    PUBLIC_PATHS.some((p) => pattern === p || pattern.startsWith(`${p}/`));
  /** A row open to a login outside Admin, read off its ROUTE_POLICY row:
   *  the owner lists, and a v1 row whose base route is one (D3, the A8
   *  finding F1). */
  let policy: ReturnType<typeof buildRoutePolicy> | null = null;
  const rowOf = (method: string, pattern: string) => {
    policy ??= buildRoutePolicy(manifest);
    return policy.get(`${method.toUpperCase()} ${pattern}`) ?? null;
  };
  const memberMayRead = (method: string, pattern: string) => {
    const row = rowOf(method, pattern);
    return !!row && memberOpenRead(row);
  };
  const memberMayWrite = (method: string, pattern: string) => {
    const row = rowOf(method, pattern);
    return !!row && memberOpenWrite(row);
  };

  // What the deleted route lists answered, off the rows (S9 part 3,
  // test-support.ts rowAnswers: proved equal over every route and method).
  let answers: RowAnswers | null = null;
  const isMemberRoute = (m: string, p: string) => answers!.isMemberRoute(m, p);
  const isAnyLoginRoute = (m: string, p: string) => answers!.isAnyLoginRoute(m, p);
  const isReadRequest = (m: string, p: string) => answers!.isReadRequest(m, p);
  const routeClass = (p: string) => answers!.prefixClass(p);
  // The item a write names for a pre-check: none since plan v3.2 S6 c2
  // (S11b took the gate's reader, routeItemTarget, out). Every write is
  // answered by its handler and the database.
  const itemWriteTarget = (
    _m: string,
    _p: string,
    _path: string,
  ): { need: 'read' | 'edit' | 'manage'; ref: 'node' } | null => null;

  const isOwnerRoute = (method: string, pattern: string) =>
    pattern.startsWith('/api/') &&
    !isPublic(pattern) &&
    !isMemberRoute(method, pattern) &&
    !pattern.startsWith('/api/client/') &&
    !isAnyLoginRoute(method, pattern) &&
    routeClass(pattern) !== null;

  it('an Admin user: every read of memory core items runs in its scope, none answers 500', async () => {
    const failures: string[] = [];
    let scoped = 0;
    for (const e of manifest) {
      if (skipped(e.pattern) || !e.methods.includes('GET')) continue;
      const cls = routeClass(e.pattern);
      const anyLogin = isAnyLoginRoute('GET', e.pattern);
      if (!anyLogin && cls?.kind !== 'content') continue;
      if (isMemberRoute('GET', e.pattern) || e.pattern.startsWith('/api/client/')) continue;
      const r = await call(concrete(e.pattern, true), owner);
      const key = `GET ${e.pattern}`;
      noteWrites('admin', key, r.writes);
      if (r.status >= 500 || r.status === 0)
        failures.push(`${key} ${r.status} ${r.text.slice(0, 160)}`);
      else if (r.status !== 401 && r.status !== 403 && r.outcome?.kind !== 'user') {
        failures.push(`${key} ran as ${JSON.stringify(r.outcome)}`);
      } else scoped += 1;
    }
    expect(failures).toEqual([]);
    expect(scoped).toBeGreaterThan(60);
  }, 600_000);

  it('an Admin user without an area: every management route refuses it before its handler', async () => {
    const failures: string[] = [];
    let checked = 0;
    for (const e of manifest) {
      const cls = routeClass(e.pattern);
      if (cls?.kind !== 'area' || skipped(e.pattern)) continue;
      for (const method of e.methods) {
        if (method === 'OPTIONS' || !isOwnerRoute(method, e.pattern)) continue;
        const r = await call(concrete(e.pattern, false), noArea, method);
        checked += 1;
        const body = (() => {
          try {
            return JSON.parse(r.text) as Json;
          } catch {
            return {};
          }
        })();
        if (r.status !== 403 || body.reason !== 'area' || r.outcome?.kind === 'system') {
          failures.push(`${method} ${e.pattern} ${r.status} ${r.text.slice(0, 120)}`);
        }
      }
    }
    expect(failures).toEqual([]);
    expect(checked).toBeGreaterThan(100);
  }, 600_000);

  it('a member: never the system pool, owner routes refused but the open reads, none answers 500', async () => {
    const failures: string[] = [];
    let opened = 0;
    let openWrites = 0;
    let onItem = 0;
    let ownRule = 0;
    const systemReads = new Set<string>();
    for (const e of manifest) {
      if (!e.pattern.startsWith('/api/') || skipped(e.pattern)) continue;
      for (const method of e.methods) {
        if (method === 'OPTIONS') continue;
        const read = method === 'GET';
        // An open write on an item runs on one the member may edit, so the
        // handler runs and the scope check below covers it (M3). The
        // random-id 404 is its own pass, after this one.
        const openOnItem =
          isOwnerRoute(method, e.pattern) &&
          !memberMayRead(method, e.pattern) &&
          memberMayWrite(method, e.pattern) &&
          editKindOf(e.pattern) !== null;
        const path = openOnItem
          ? (() => {
              const kind = editKindOf(e.pattern)!;
              // A history entry's delete, open to a member since it asks
              // manage, names its entry by a uuid: none here, so its handler
              // runs on the member's item and answers its 404.
              const named = (seg: string) => (seg === ':sid' ? randomUUID() : seg);
              return memberItem(kind).then((id) =>
                e.pattern
                  .split('/')
                  .map((seg) => (seg === ':id' ? id : seg === ':kind' ? 'notes' : named(seg)))
                  .join('/'),
              );
            })()
          : Promise.resolve(concrete(e.pattern, read));
        const r = await call(await path, mem, method);
        const key = `${method} ${e.pattern}`;
        noteWrites('member', key, r.writes);
        if (r.status >= 500 || r.status === 0) {
          failures.push(`${key} ${r.status} ${r.text.slice(0, 160)}`);
          continue;
        }
        if (r.outcome?.kind === 'system' && r.outcome.why !== 'login-self') {
          failures.push(`${key} ran on the system pool (${r.outcome.why})`);
        }
        // The client portal stubs (410 to any login since W8a) run the
        // any-login gate first, which notes the request as login-self.
        if (
          r.outcome?.kind === 'system' &&
          !e.pattern.startsWith('/api/auth/') &&
          !e.pattern.startsWith('/api/client/')
        ) {
          failures.push(`${key} ran as login-self outside /api/auth`);
        }
        // A member route holds its own rule (withViewer per read, W5b2).
        if (r.outcome?.kind === 'own-rule' && !isMemberRoute(method, e.pattern)) {
          failures.push(`${key} ran by its own rule outside the member routes`);
        }
        // W7e: only a member route about the login's own things holds its
        // own rule; one that reads brain items runs in the login's scope.
        if (r.outcome?.kind === 'own-rule' && routeClass(e.pattern)?.kind !== 'self') {
          failures.push(`${key} ran by its own rule, not in the login's scope`);
        }
        if (
          isMemberRoute(method, e.pattern) &&
          routeClass(e.pattern)?.kind === 'content' &&
          r.status !== 401 &&
          r.outcome?.kind !== 'user'
        ) {
          failures.push(`${key} member content route ran as ${JSON.stringify(r.outcome)}`);
        }
        if (r.outcome?.kind === 'own-rule') {
          ownRule += 1;
          for (const read of r.reads) {
            const file = read.replace(/^\S+ /, '').replace(/^.*?((packages|server)\/)/, '$1');
            systemReads.add(`${key} ${file}`);
          }
        }
        if (isOwnerRoute(method, e.pattern)) {
          if (memberMayRead(method, e.pattern)) {
            opened += 1;
            if (r.status === 403 || r.outcome?.kind !== 'user') {
              failures.push(`${key} open read: ${r.status} ${JSON.stringify(r.outcome)}`);
            }
          } else if (openOnItem) {
            // An open write on an item the member may edit: the gate lets it
            // through and the handler runs in the member's scope (M3).
            openWrites += 1;
            onItem += 1;
            if (r.outcome?.kind !== 'user' || r.text.includes('"item-workspace"')) {
              failures.push(`${key} open write on its item: ${r.status} ${r.text.slice(0, 120)}`);
            }
            // The member builds its own app (A0 fix round 3, L-d): a 4xx
            // (a missing runtime import) fails here too.
            if (key === 'POST /api/apps/:id/build' && r.status >= 300) {
              failures.push(`${key} the member's build: ${r.status} ${r.text.slice(0, 160)}`);
            }
          } else if (memberMayWrite(method, e.pattern)) {
            // W6b: an open write with no item runs in the member's scope, or
            // is refused by the workspace check, never by member-login and
            // never on the system pool.
            openWrites += 1;
            const checked =
              (r.status === 403 &&
                (r.text.includes('"item-workspace"') || r.text.includes('"workspace"'))) ||
              (r.status === 404 && r.text === '{"ok":false,"error":"not found"}');
            if (r.text.includes('member-login') || (!checked && r.outcome?.kind !== 'user')) {
              failures.push(`${key} open write: ${r.status} ${JSON.stringify(r.outcome)}`);
            }
          } else if (r.status !== 403 && r.status !== 401) {
            // 403 from the session gates, 401 from the byte routes' asset
            // gate and the ticket-gated frame.
            failures.push(`${key} not refused: ${r.status}`);
          }
        }
      }
    }
    // A member route reads the system pool only by its own rule, and only
    // where it did when W6a shipped.
    expect([...systemReads].filter((r) => !OWN_RULE_SYSTEM_READS.has(r))).toEqual([]);
    // The own-rule list holds only 'self' routes (W7e).
    for (const entry of OWN_RULE_SYSTEM_READS) {
      expect(routeClass(entry.split(' ')[1]!), entry).toEqual({ kind: 'self' });
    }
    // 6 since 2026-12-18: the GET and HEAD of a login's own MCP screen are
    // any-login rows (they were 2 of the 8).
    expect(ownRule).toBeGreaterThanOrEqual(6);
    expect(failures).toEqual([]);
    expect(opened).toBeGreaterThan(20);
    expect(openWrites).toBeGreaterThan(30);
    expect(onItem).toBeGreaterThan(25);
  }, 900_000);

  it('a member: an open write on an id it cannot read, or no row has, is one 404', async () => {
    // The other half of M3: the same routes on a random id, and on an item
    // homed where the member is not, answer the same 404 before any handler.
    // A route whose pre-check went (the pre-check removal part 2,
    // docs/actors.md: itemWriteTarget names no item) is answered by its
    // handler in the member's scope: the two ids get the same answer (each
    // uuid in it read as <id>: Recall's map_not_found names the id), the
    // handler's 404, a 400 for the sweep's empty body that it answers
    // before any read, or a 403 it gives every id alike (an owner's act).
    const failures: string[] = [];
    let checked = 0;
    let handlerAnswered = 0;
    for (const e of manifest) {
      if (!e.pattern.startsWith('/api/') || skipped(e.pattern)) continue;
      for (const method of e.methods) {
        if (
          !isOwnerRoute(method, e.pattern) ||
          memberMayRead(method, e.pattern) ||
          !memberMayWrite(method, e.pattern) ||
          editKindOf(e.pattern) === null
        ) {
          continue;
        }
        const at = (id: string) =>
          e.pattern
            .split('/')
            .map((seg) => (seg === ':id' ? id : seg === ':kind' ? 'notes' : seg))
            .join('/');
        if (itemWriteTarget(method, e.pattern, at(randomUUID())) === null) {
          const [none, unread] = [
            await call(at(randomUUID()), mem, method),
            await call(at(sideNote), mem, method),
          ];
          checked += 2;
          handlerAnswered += 1;
          const uuids = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
          const ids = (text: string) => text.replace(uuids, '<id>');
          const one =
            [400, 403, 404].includes(none.status) && !none.text.includes('item-workspace');
          if (!one || unread.status !== none.status || ids(unread.text) !== ids(none.text)) {
            failures.push(
              `${method} ${e.pattern} (handler) no row ${none.status} ${none.text.slice(0, 80)}; unread ${unread.status} ${unread.text.slice(0, 80)}`,
            );
          }
          continue;
        }
        for (const id of [randomUUID(), sideNote]) {
          const r = await call(at(id), mem, method);
          checked += 1;
          if (
            r.status !== 404 ||
            r.text !== '{"ok":false,"error":"not found"}' ||
            r.outcome?.kind === 'user'
          ) {
            failures.push(
              `${method} ${e.pattern} (${id === sideNote ? 'unread' : 'no row'}) ${r.status} ${r.text.slice(0, 120)}`,
            );
          }
        }
      }
    }
    expect(failures).toEqual([]);
    expect(checked).toBeGreaterThan(50);
    expect(handlerAnswered).toBeGreaterThan(0);
  }, 600_000);

  it('a member with a Write grant only: delete and move stay refused (A0 fix round 2, L-10)', async () => {
    // An item homed in Side (mem2 moderates) with a Write grant to the
    // member's private workspace: the member edits it, never manages it.
    const writeOnly = async (kind: string) => {
      const id = await memberItem(kind);
      await homeIn(id, side);
      await m.withHeads([id], 'update', async (tx) => {
        await tx.execute(sql`insert into item_grants (node_id, workspace_id, write)
                             values (${id}, ${priv}, true)
                             on conflict (node_id, workspace_id) do update set write = true`);
      });
      return id;
    };
    const failures: string[] = [];
    let manageChecked = 0;
    for (const e of manifest) {
      if (!e.pattern.startsWith('/api/') || skipped(e.pattern)) continue;
      const kind = editKindOf(e.pattern);
      if (!kind) continue;
      for (const method of e.methods) {
        if (!isOwnerRoute(method, e.pattern) || !memberMayWrite(method, e.pattern)) continue;
        const at = (id: string) =>
          e.pattern
            .split('/')
            .map((seg) => (seg === ':id' ? id : seg === ':kind' ? 'notes' : seg))
            .join('/');
        // A write that manages the item: the pre-check's need, or for a route
        // whose entry went (pre-check removal part 2) the item's delete or a
        // move, which the database (0266, the move check) and the handler
        // (assertItemRight manage) refuse a Write grant alone.
        const target = itemWriteTarget(method, e.pattern, at(randomUUID()));
        const manages = target
          ? target.need === 'manage'
          : (method === 'DELETE' && /^\/api\/[^:]+\/:id$/.test(e.pattern)) ||
            e.pattern.endsWith('/:id/move');
        if (!manages) continue;
        const path = at(await writeOnly(kind));
        manageChecked += 1;
        // A move with no destination is the route's 400 before any read:
        // name one (the root), so the refusal is the item's.
        const body = e.pattern.endsWith('/:id/move') ? { folderId: null } : undefined;
        const r = await call(path, mem, method, body);
        if (r.status !== 403 && r.status !== 404) {
          failures.push(`${method} ${e.pattern} ${r.status} ${r.text.slice(0, 120)}`);
        }
      }
    }
    expect(failures).toEqual([]);
    expect(manageChecked).toBeGreaterThan(6);
  }, 600_000);

  it('tasks, events, Recall maps and links: a Write grant alone manages nothing; an Admin user who reads the item does (A0 fix round 3, M-b; decision A)', async () => {
    // Real items, made by the Admin user through their own routes, then
    // homed in Side with a Write grant only: to the member's private
    // workspace, and to Admin. The member edits them and manages nothing.
    // The Admin user reads them (through Admin), so it counts as a Moderator
    // of their home and manages them (owner page d7313c67, decision A; it
    // never managed them before).
    const grantWriteOnly = async (id: string) => {
      await homeIn(id, side);
      await m.withHeads([id], 'update', async (tx) => {
        for (const ws of [priv, adminWs]) {
          await tx.execute(sql`insert into item_grants (node_id, workspace_id, write)
                               values (${id}, ${ws}, true)
                               on conflict (node_id, workspace_id) do update set write = true`);
        }
      });
    };
    const made = async (path: string, body: Json, pick: (j: Json) => unknown) => {
      const r = await call(path, owner, 'POST', body);
      expect(r.status, `${path}: ${r.text.slice(0, 200)}`).toBeLessThan(300);
      return String(pick(JSON.parse(r.text) as Json));
    };
    const seed = async () => {
      const name = `${tag}-${randomUUID().slice(0, 6)}`;
      const task = await made('/api/tasks', { title: name }, (j) => (j.task as Json).id);
      const event = await made(
        '/api/events',
        { title: name, startsAt: '2026-11-01T10:00:00Z' },
        (j) => (j.event as Json).id,
      );
      const map = await made(
        '/api/recall/maps',
        { title: name, enterWhen: 'a test' },
        (j) => j.mapId,
      );
      const note = await made('/api/notes', { title: name }, (j) => (j.note as Json).id);
      const share = await made('/api/shares', { nodeId: note }, (j) => (j.share as Json).id);
      return { task, event, map, note, share };
    };
    const writes = (ids: Awaited<ReturnType<typeof seed>>) =>
      [
        ['DELETE', `/api/tasks/${ids.task}`],
        ['DELETE', `/api/events/${ids.event}`],
        ['DELETE', `/api/recall/maps/${ids.map}`],
        ['DELETE', `/api/shares/${ids.share}`],
      ] as const;
    const writeOnly = await seed();
    for (const id of [writeOnly.task, writeOnly.event, writeOnly.map, writeOnly.note]) {
      await grantWriteOnly(id);
    }
    const failures: string[] = [];
    for (const [method, path] of writes(writeOnly).slice(0, 3)) {
      // The member: refused (these routes are not open to members at all).
      const r = await call(path, mem, method);
      if (r.status !== 403 && r.status !== 404)
        failures.push(`member ${method} ${path} ${r.status}`);
    }
    // A link is open to whoever may edit its item: the member, by its Write grant.
    const [closeMethod, closePath] = writes(writeOnly)[3]!;
    const closed = await call(closePath, mem, closeMethod);
    if (closed.status !== 200) failures.push(`member closes a link ${closed.status}`);
    for (const [method, path] of writes(writeOnly).slice(0, 3)) {
      // An Admin user with the users area may close any link (the guide),
      // so the link is checked on the others only. The item gate lets the
      // Admin user by: it reads the item (decision A).
      const r = await call(path, owner, method);
      if (r.status >= 300 || r.text.includes('item-workspace')) {
        failures.push(`admin ${method} ${path} ${r.status} ${r.text.slice(0, 120)}`);
      }
    }
    expect(failures).toEqual([]);
    // The control: the same writes on items homed in Admin, which the Admin
    // user (a Moderator of Admin) manages, pass the gate. Without the gate's manage check the
    // write-only items above would pass the same way.
    const managed = await seed();
    for (const [method, path] of writes(managed).slice(0, 3)) {
      const r = await call(path, owner, method);
      expect(r.text, `control ${method} ${path}`).not.toContain('item-workspace');
      expect(r.status, `control ${method} ${path} ${r.text.slice(0, 120)}`).toBeLessThan(300);
    }
  }, 600_000);

  it('a member API key (U5): /api/v1 answers as its base route answers the member (D3, A8 F1)', async () => {
    const made = await call('/api/access-keys', mem, 'POST', {
      name: 'U5',
      access: 'read_write',
      areas: null,
      password: PASSWORD,
    });
    expect(made.status, made.text).toBe(201);
    const secret = (JSON.parse(made.text) as { secret: string }).secret;
    const failures: string[] = [];
    let checked = 0;
    let based = 0;
    for (const e of manifest) {
      if (!e.pattern.startsWith('/api/v1/')) continue;
      for (const method of e.methods) {
        if (method === 'OPTIONS') continue;
        const key = `${method} ${e.pattern}`;
        const path = concrete(e.pattern, method === 'GET');
        const r = await call(path, secret, method);
        checked += 1;
        if (r.outcome?.kind === 'system') failures.push(`${key} ran on the system pool`);
        if (key === 'GET /api/v1/whoami') {
          if (r.status !== 200 || r.outcome?.kind !== 'user') failures.push(`${key} ${r.status}`);
          continue;
        }
        // The base route: the one the file re-exports, or the one its
        // declaration names (`base`, a v1 file with a handler of its own).
        const row = rowOf(method, e.pattern);
        const declared = (e.policy as Readonly<Record<string, { base?: string }>> | undefined)?.[
          method
        ];
        const base = row?.aliasOf ?? declared?.base ?? null;
        if (!base) {
          // No base (the table row writes): Admin users only.
          if (r.status !== 403 || !r.text.includes('member-login')) {
            failures.push(`${key} with no base not refused: ${r.status}`);
          }
          continue;
        }
        // The same ids on the base pattern; the download is the bytes.
        const values = e.pattern
          .split('/')
          .map((seg, i) => (seg.startsWith(':') ? path.split('/')[i]! : null))
          .filter((v): v is string => v !== null);
        let n = 0;
        const basePattern = base.slice(base.indexOf(' ') + 1);
        const basePath =
          basePattern
            .split('/')
            .map((seg) => (seg.startsWith(':') ? values[n++]! : seg))
            .join('/') + (e.pattern.endsWith('/download') ? '?raw=1' : '');
        const b = await call(basePath, mem, base.slice(0, base.indexOf(' ')));
        based += 1;
        if (r.status !== b.status) {
          failures.push(`${key}: v1 key ${r.status}, base ${basePath} ${b.status}`);
        }
        if (memberMayRead(method, e.pattern) || memberMayWrite(method, e.pattern)) {
          if (r.text.includes('member-login')) failures.push(`${key} refused as a member`);
        } else if (r.status !== 403 || !r.text.includes('member-login')) {
          failures.push(`${key} not refused where its base refuses: ${r.status}`);
        }
      }
    }
    expect(failures).toEqual([]);
    expect(checked).toBeGreaterThan(10);
    expect(based).toBeGreaterThan(10);
  }, 300_000);

  it('no admin screen shows another user’s private item (nor an item of a workspace it is not in)', async () => {
    const hidden = [privNote, sideNote, `${tag} private note`, `${tag} side note`];
    const lists = [
      '/api/notes',
      '/api/pages',
      '/api/tree/notes',
      `/api/tree/notes/search?q=${tag}`,
      `/api/search?q=${tag}`,
      `/api/mentions/search?q=${tag}`,
      '/api/apps',
      '/api/tables',
      '/api/draws',
      '/api/files/files',
      '/api/tasks',
      '/api/activity',
      '/api/dashboard',
    ];
    const leaks: string[] = [];
    let sawTeam = false;
    for (const path of lists) {
      const r = await call(path, owner);
      expect(r.status, `${path} ${r.text.slice(0, 200)}`).toBeLessThan(500);
      for (const h of hidden) if (r.text.includes(h)) leaks.push(`${path} shows ${h}`);
      if (r.text.includes(teamNote)) sawTeam = true;
    }
    for (const id of [privNote, sideNote]) {
      for (const path of [`/api/nodes/${id}`, `/api/notes/${id}`, `/api/grants/${id}`]) {
        const r = await call(path, owner);
        if (r.status !== 404) leaks.push(`${path} answers ${r.status}`);
      }
    }
    expect(leaks).toEqual([]);
    expect(sawTeam).toBe(true);
    // Each item's own user reads it; the other member does not.
    expect((await call(`/api/notes/${privNote}`, mem)).status).toBe(200);
    expect((await call(`/api/notes/${sideNote}`, mem2)).status).toBe(200);
    expect((await call(`/api/notes/${sideNote}`, mem)).status).toBe(404);
    expect((await call(`/api/notes/${adminNote}`, mem)).status).toBe(404);
    expect((await call(`/api/notes/${adminNote}`, owner)).status).toBe(200);
  }, 300_000);

  it('an Admin user writes no item homed in a workspace it is not in (S1; F4: not found)', async () => {
    // Every owner write route that names an item: the private and the Side
    // item are refused before the handler runs (nothing is written), with
    // the 404 of an id no row has since F4 (D2: no existence leak; the 403
    // "Add yourself to it first" before).
    const failures: string[] = [];
    let checked = 0;
    for (const e of manifest) {
      if (skipped(e.pattern)) continue;
      for (const method of e.methods) {
        if (method === 'OPTIONS' || isReadRequest(method, e.pattern)) continue;
        if (!isOwnerRoute(method, e.pattern)) continue;
        if (routeClass(e.pattern)?.kind !== 'content') continue;
        const probe = concrete(e.pattern, false);
        // Routes whose id names another row (a share, a revision, a
        // deleted app) are checked in w6a-fix-sweep.db.test.ts.
        if (itemWriteTarget(method, e.pattern, probe)?.ref !== 'node') continue;
        for (const id of [privNote, sideNote]) {
          const parts = probe.split('/');
          parts[e.pattern.split('/').indexOf(':id')] = id;
          const path = parts.join('/');
          const r = await call(path, owner, method);
          checked += 1;
          if (r.status !== 404 || r.text !== '{"ok":false,"error":"not found"}') {
            failures.push(`${method} ${e.pattern} ${r.status} ${r.text.slice(0, 120)}`);
          }
        }
      }
    }
    expect(failures).toEqual([]);
    // Fewer with each family whose entry went in the pre-check removal part
    // 2 (its routes name no item now; precheck-removal-http.db.test.ts
    // proves them, the hidden item's answer equal to an id no row has):
    // the apps and tree items went last (round 4), so no route names a node
    // item now; the share and the deleted app are w6a-fix-sweep's.
    expect(checked).toBe(0);
    // An item of its own workspaces it still writes, and an id no row has
    // gets the handler's answer.
    const ok = await call(`/api/notes/${adminNote}`, owner, 'PATCH', {
      title: `${tag} admin note`,
    });
    expect(ok.status, ok.text.slice(0, 200)).toBe(200);
    const none = await call(`/api/notes/${randomUUID()}`, owner, 'PATCH', { title: 'x' });
    expect(none.text).not.toContain('item-workspace');
    // The member that holds the private workspace (its Moderator) writes its
    // own item through the owner route since W6b.
    expect((await call(`/api/notes/${privNote}`, mem, 'PATCH', { title: 'x' })).status).toBe(200);
  }, 600_000);

  it('a member’s Apps tree read copies only its own pins; the layout move waits for an Admin user', async () => {
    // The sweeps above fill :kind with 'notes'; apps run the two pinned
    // read-path writes of tree/apps-nav.ts (READ_PATH_WRITES backfill:app-nav
    // and backfill:app-marks), so this cell reads GET /api/tree/apps as the
    // member and pins what it writes. The layout move is made to wait again
    // (the Admin sweep's GET /api/app-nav did it), and the member has an app
    // pin of its own to copy.
    const pinned = randomUUID();
    await x(sql`insert into nodes (id, owner_id, type, title, path)
                values (${pinned}, ${owner}, 'app', ${`${tag} pinned app`}, 'apps')`);
    await alsoIn(pinned, team);
    await su(sql`insert into profiles (user_id, preferences)
                 values (${mem}, ${JSON.stringify({ appPins: [pinned] })}::jsonb)
                 on conflict (user_id) do update
                 set preferences = profiles.preferences || excluded.preferences`);
    await su(sql`update nodes set data = coalesce(data, '{}'::jsonb)
                   - 'appNavMigratedAt' - 'appNavMigratingAt' - 'appMarksMigrated'
                 where owner_id = ${owner} and type = 'branch' and path = 'apps'`);
    const rootData = async () =>
      (
        await su<{ data: Record<string, unknown> | null }>(sql`
          select data from nodes where owner_id = ${owner} and type = 'branch' and path = 'apps'`)
      )[0]?.data ?? {};

    const r = await call('/api/tree/apps', mem);
    expect(r.status, r.text.slice(0, 200)).toBe(200);
    expect(r.outcome?.kind).toBe('user');
    noteWrites('member', 'GET /api/tree/apps', r.writes);
    const afterMember = await rootData();
    // No layout move for a member: neither its claim nor its mark.
    expect(afterMember.appNavMigratedAt).toBeUndefined();
    expect(afterMember.appNavMigratingAt).toBeUndefined();
    expect(afterMember.appMarksMigrated).toEqual([mem]);
    // The marks it wrote are its own, of its own pin.
    const marks = await su<{ actor: string; node: string }>(sql`
      select actor_id::text as actor, node_id::text as node from item_marks
       where node_id = ${pinned}`);
    expect(marks).toEqual([{ actor: mem, node: pinned }]);

    // An Admin user's read makes the move.
    const o = await call('/api/tree/apps', owner);
    expect(o.status, o.text.slice(0, 200)).toBe(200);
    noteWrites('admin', 'GET /api/tree/apps', o.writes);
    expect(typeof (await rootData()).appNavMigratedAt).toBe('string');
  });

  it('a member’s canvases: its Present tree, frame ticket and frame read its own row rule', async () => {
    // A canvas of Team (the member's), one of Side (mem2's only) and one
    // homed in Admin. Through the real routes as the member: the tree and
    // the list show the Team canvas only; GET by id, the frame ticket and
    // the frame answer the Team canvas and 404 the others; a ticket of one
    // canvas opens no other.
    const canvas = { team: randomUUID(), side: randomUUID(), admin: randomUUID() };
    for (const [key, id] of Object.entries(canvas)) {
      await x(sql`insert into nodes (id, owner_id, type, title, path)
                  values (${id}, ${owner}, 'present', ${`${tag} ${key} canvas`}, 'present')`);
      await x(sql`insert into presents (node_id, source, meta)
                  values (${id}, '<div>w6a</div>', '{}'::jsonb)`);
    }
    await alsoIn(canvas.team, team);
    await homeIn(canvas.side, side);
    const note = (key: string, r: { writes: readonly string[] }) =>
      noteWrites('member', key, r.writes);

    const treeRead = await call('/api/tree/present', mem);
    note('GET /api/tree/:kind', treeRead);
    expect(treeRead.status, treeRead.text.slice(0, 200)).toBe(200);
    expect(treeRead.outcome?.kind).toBe('user');
    const list = await call('/api/presents', mem);
    note('GET /api/presents', list);
    expect(list.status, list.text.slice(0, 200)).toBe(200);
    for (const r of [treeRead, list]) {
      expect(r.text).toContain(canvas.team);
      expect(r.text).not.toContain(canvas.side);
      expect(r.text).not.toContain(canvas.admin);
    }

    const get = async (id: string) => {
      const r = await call(`/api/presents/${id}`, mem);
      note('GET /api/presents/:id', r);
      return r.status;
    };
    const ticket = async (id: string) => {
      const r = await call(`/api/presents/${id}/frame-ticket`, mem, 'POST', {});
      note('POST /api/presents/:id/frame-ticket', r);
      return r;
    };
    expect(await get(canvas.team)).toBe(200);
    expect(await get(canvas.side)).toBe(404);
    expect(await get(canvas.admin)).toBe(404);
    const own = await ticket(canvas.team);
    expect(own.status, own.text.slice(0, 200)).toBe(200);
    expect((await ticket(canvas.side)).status).toBe(404);
    expect((await ticket(canvas.admin)).status).toBe(404);

    const t = encodeURIComponent((JSON.parse(own.text) as { ticket: string }).ticket);
    const frame = await call(`/api/presents/${canvas.team}/frame?t=${t}`, null);
    expect(frame.status, frame.text.slice(0, 200)).toBe(200);
    expect(frame.text).toContain('w6a');
    for (const other of [canvas.side, canvas.admin]) {
      const r = await call(`/api/presents/${other}/frame?t=${t}`, null);
      expect(r.status, `${other} ${r.text.slice(0, 120)}`).toBe(401);
      expect(r.text).not.toContain('w6a');
    }
  });

  it('L2: the system-pool writes of request scopes are the pinned list', () => {
    // Runs after the Admin and member sweeps above (same file, in order).
    // Bun's stacks lose frames, so a system transaction can have no file to
    // name (`?`, or `native` for Bun's own code). It must still be one the list
    // pins for that route.
    const named = (w: string) => {
      const start = /^(.* withSystemTx )(?:\?|native)$/.exec(w)?.[1];
      return (start && [...REQUEST_SCOPE_SYSTEM_WRITES].find((p) => p.startsWith(start))) || w;
    };
    const writes = [...new Set([...scopeWrites].map(named))];
    expect(writes.filter((w) => !REQUEST_SCOPE_SYSTEM_WRITES.has(w)).sort()).toEqual([]);
    expect(writes.filter((w) => w.startsWith('member ')).sort()).toEqual(
      MEMBER_SCOPE_SYSTEM_WRITES,
    );
  });

  it('drafts: an Admin user reads the draft of an item it may edit, a member none', async () => {
    const a = JSON.parse((await call(`/api/pages/${teamPage}`, owner)).text) as Json;
    expect(JSON.stringify(a)).toContain('paragraph');
    // The member moderates Team, which holds the page (Write off): since
    // 0383 a Moderator of a workspace that holds an item edits it (owner
    // page d7313c67), so it reads the draft. As a plain user of Team it
    // reads none.
    const b = JSON.parse((await call(`/api/pages/${teamPage}`, mem)).text) as Json;
    expect(JSON.stringify(b)).toContain('paragraph');
    await su(sql`update workspace_users set moderator = false
                  where workspace_id = ${team} and login_id = ${mem}`);
    try {
      const c = JSON.parse((await call(`/api/pages/${teamPage}`, mem)).text) as Json;
      expect(JSON.stringify(c)).not.toContain('paragraph');
    } finally {
      await su(sql`update workspace_users set moderator = true
                    where workspace_id = ${team} and login_id = ${mem}`);
    }
  });
});
