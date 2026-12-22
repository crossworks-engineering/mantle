/**
 * Page history (docs/pages.md, "History"; migration 0417), through the full
 * HTTP pipeline (runRoute: the gate, the route's row, the handler) on a
 * migrated scratch database, the checks on:
 *
 *  - a commit keeps the doc it replaces (a blank first doc and an unchanged
 *    doc keep none); the row names who committed and the page's version;
 *  - listing and reading a version: whoever reads the page; an outsider,
 *    not found;
 *  - restore: whoever may edit the page (a user with Write on, the owner);
 *    a plain reader, no. A restore writes the DRAFT only, refuses over a
 *    draft unless replaceDraft, and the commit after it keeps the doc it
 *    replaces;
 *  - the per-page keep (PAGE_HISTORY_KEEP), oldest first;
 *  - the nightly purge takes a deleted page's history.
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test server/web/server/page-history.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { asSuperuser } from '@mantle/db/test-support';

const DB_URL = process.env.MANTLE_TEST_DATABASE_URL;

const VEC = Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0));
vi.mock('@mantle/embeddings', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  embed: vi.fn(async () => VEC),
  embedBatch: vi.fn(async (_o: string, texts: unknown[]) => texts.map(() => VEC)),
}));

type Role = 'writeUser' | 'reader' | 'outsider';

type Version = { id: string; seq: number; pageVersion: number | null; actor: string };

describe.skipIf(!DB_URL)('page history (0417)', () => {
  type Ts = typeof import('@mantle/db/test-support');
  let scratch: Awaited<ReturnType<Ts['createMigratedScratchDatabase']>> | undefined;
  let raw: ReturnType<typeof postgres>;
  let m: typeof import('@mantle/db');
  let pages: typeof import('@mantle/content/pages');
  let runRoute: typeof import('./run-route').runRoute;
  let dir = '';
  const tag = `ph${randomUUID().slice(0, 6)}`;
  const owner = randomUUID();
  const L: Record<Role, string> = {
    writeUser: randomUUID(),
    reader: randomUUID(),
    outsider: randomUUID(),
  };
  const ws = { admin: '', V: '', R: '', O: '' };

  const sys = <T>(fn: () => Promise<T>) => m.runAsSystem('test:page-history', fn) as Promise<T>;
  const doc = (text: string) => ({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  });

  /** A page the owner made blank, granted: Admin and R hold it (Write
   *  off), V holds it with Write on. */
  const newPage = async (): Promise<string> => {
    const r = await runRoute(owner, 'POST', '/api/pages', { title: `${tag} page` });
    expect(r.status, await r.clone().text()).toBe(201);
    const id = ((await r.json()) as { page: { id: string } }).page.id;
    await raw.begin(async (tx) => {
      await tx`select set_config('mantle.actor', 'system:test', true)`;
      await tx`select mantle_lock_heads(array[${id}]::uuid[], 'update')`;
      await tx`delete from item_grants where node_id = ${id}`;
      await tx`insert into item_grants (node_id, workspace_id, is_home, write) values
        (${id}, ${ws.admin}, true, false), (${id}, ${ws.R}, false, false),
        (${id}, ${ws.V}, false, true)`;
    });
    return id;
  };
  const commit = async (who: string, id: string, text: string) => {
    const r = await runRoute(who, 'POST', `/api/pages/${id}/commit`, { doc: doc(text) });
    expect(r.status, await r.clone().text()).toBe(200);
  };
  const history = async (who: string, id: string) => {
    const r = await runRoute(who, 'GET', `/api/pages/${id}/history`);
    return {
      status: r.status,
      body: (await r.json()) as { versions: Version[]; mayRestore: boolean },
    };
  };
  const published = async (id: string) =>
    (await raw<{ t: string }[]>`select doc_text as t from pages where node_id = ${id}`)[0]!.t;
  const draftText = async (id: string) =>
    (await raw<{ d: unknown }[]>`select draft_doc as d from pages where node_id = ${id}`)[0]!.d;

  beforeAll(async () => {
    const ts: Ts = await import('@mantle/db/test-support');
    scratch = await ts.createMigratedScratchDatabase(DB_URL!);
    dir = await mkdtemp(path.join(tmpdir(), 'page-history-'));
    process.env.DATABASE_URL = scratch.url;
    process.env.MANTLE_FILES_ROOT = path.join(dir, 'files');
    process.env.FILES_DIR = path.join(dir, 'files');
    process.env.MANTLE_SPACES_ROOT = path.join(dir, 'spaces');
    process.env.TABLE_DB_DIR = path.join(dir, 'tables');
    process.env.APP_DB_DIR = path.join(dir, 'apps');
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    process.env.SESSION_SECRET = 'page-history-test-secret-at-least-32-chars';
    delete process.env.MANTLE_DETACHED_DEV;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('offline in the page history test', { status: 503 })),
    );
    m = await import('@mantle/db');
    pages = await import('@mantle/content/pages');
    runRoute = (await import('./run-route')).runRoute;
    raw = postgres(scratch.url, { max: 2, prepare: false, onnotice: () => {} });

    await asSuperuser()`insert into auth.users (id, email, password_hash, is_owner, role, display_name)
      values (${owner}, ${`${tag}-owner@example.invalid`}, 'x', true, 'admin', 'Owner')`;
    for (const [role, id] of Object.entries(L)) {
      await asSuperuser()`insert into auth.users (id, email, password_hash, is_owner, role, display_name)
        values (${id}, ${`${tag}-${role.toLowerCase()}@example.invalid`}, 'x', false, 'member', ${role})`;
    }
    await raw`insert into spaces (id, kind, login_id) values (${owner}, 'brain', ${owner})
      on conflict (id) do nothing`;
    await raw`select * from mantle_ws_migrate()`;
    ws.admin = (
      await raw<{ id: string }[]>`select id::text as id from workspaces
                                    where owner_id = ${owner} and is_admin`
    )[0]!.id;
    for (const key of ['V', 'R', 'O'] as const) {
      ws[key] = (
        await raw<{ id: string }[]>`insert into workspaces (owner_id, name)
          values (${owner}, ${`${tag} ${key}`}) returning id::text as id`
      )[0]!.id;
    }
    const logins = [owner, ...Object.values(L)];
    await raw`delete from workspace_users u using workspaces w
               where w.id = u.workspace_id and not w.is_admin
                 and w.bridge_key is distinct from 'system' and u.login_id = any(${logins}::uuid[])`;
    await raw`insert into workspace_users (workspace_id, login_id, moderator)
      values (${ws.V}, ${L.writeUser}, false), (${ws.R}, ${L.reader}, false),
             (${ws.O}, ${L.outsider}, true)
      on conflict (workspace_id, login_id) do update set moderator = excluded.moderator`;
    // Both checks on, as a box runs them (a lane migrates with them off).
    await raw`select mantle_set_actor_check('on', 50, 'test')`;
    await raw`select mantle_set_edit_check('on', 50, 'test')`;
    process.env.MANTLE_ACTOR_CHECK = 'on';
    (await import('../../../packages/db/src/actor')).noteBoxActorCheckMode('on');
  }, 300_000);

  afterAll(async () => {
    process.env.MANTLE_ACTOR_CHECK = 'warn';
    vi.unstubAllGlobals();
    await raw?.end();
    await m?.closeDb();
    await scratch?.drop();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('a commit keeps the doc it replaces; a blank first doc and an unchanged doc keep none', async () => {
    const id = await newPage();
    await commit(owner, id, 'first words');
    expect((await history(owner, id)).body.versions).toEqual([]);
    await commit(owner, id, 'first words');
    expect((await history(owner, id)).body.versions).toEqual([]);
    await commit(L.writeUser, id, 'second words');
    const h = await history(owner, id);
    expect(h.status).toBe(200);
    expect(h.body.mayRestore).toBe(true);
    expect(h.body.versions).toHaveLength(1);
    expect(h.body.versions[0]).toMatchObject({ seq: 1, actor: 'member' });
    expect(h.body.versions[0]!.pageVersion).toBeGreaterThan(0);
    const got = await runRoute(owner, 'GET', `/api/pages/${id}/history/${h.body.versions[0]!.id}`);
    expect(got.status).toBe(200);
    expect(((await got.json()) as { text: string }).text).toContain('first words');
  });

  it('read where the page is read; restore for whoever may edit it', async () => {
    const id = await newPage();
    await commit(owner, id, 'alpha');
    await commit(owner, id, 'beta');
    const v = (await history(owner, id)).body.versions[0]!;

    const asReader = await history(L.reader, id);
    expect(asReader.status).toBe(200);
    expect(asReader.body.versions.map((x) => x.id)).toEqual([v.id]);
    expect(asReader.body.mayRestore).toBe(false);
    expect((await history(L.writeUser, id)).body.mayRestore).toBe(true);
    expect((await history(L.outsider, id)).status).toBe(404);
    const outsiderGet = await runRoute(L.outsider, 'GET', `/api/pages/${id}/history/${v.id}`);
    expect(outsiderGet.status).toBe(404);
    // A version of one page under another page's id: none.
    const other = await newPage();
    const cross = await runRoute(owner, 'GET', `/api/pages/${other}/history/${v.id}`);
    expect(cross.status).toBe(404);
    const crossRestore = await runRoute(
      owner,
      'POST',
      `/api/pages/${other}/history/${v.id}/restore`,
    );
    expect(crossRestore.status).toBe(404);

    const restore = (who: string, body?: unknown) =>
      runRoute(who, 'POST', `/api/pages/${id}/history/${v.id}/restore`, body);
    const refused = await restore(L.reader);
    expect([403, 404]).toContain(refused.status);
    expect(await draftText(id)).toBeNull();
    expect(await restore(L.outsider).then((r) => r.status)).toBe(404);

    const ok = await restore(L.writeUser);
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect(((await ok.json()) as { restored: { seq: number } }).restored.seq).toBe(v.seq);
    // The draft holds it; the published doc is unchanged.
    expect(JSON.stringify(await draftText(id))).toContain('alpha');
    expect(await published(id)).toContain('beta');

    // A draft in the way: 409, nothing changes; replaceDraft goes ahead.
    const again = await restore(owner);
    expect(again.status).toBe(409);
    expect(((await again.json()) as { reason: string }).reason).toBe('draft');
    expect((await restore(owner, { replaceDraft: true })).status).toBe(200);

    // The commit after it keeps the doc it replaces: the restore is undone
    // the same way.
    const c = await runRoute(owner, 'POST', `/api/pages/${id}/commit`, {
      doc: (await draftText(id)) as Record<string, unknown>,
    });
    expect(c.status).toBe(200);
    expect(await published(id)).toContain('alpha');
    const after = (await history(owner, id)).body.versions;
    expect(after).toHaveLength(2);
    expect(after[0]!.seq).toBe(2);
    const kept = await runRoute(owner, 'GET', `/api/pages/${id}/history/${after[0]!.id}`);
    expect(((await kept.json()) as { text: string }).text).toContain('beta');
  });

  it('keeps the newest PAGE_HISTORY_KEEP versions per page', async () => {
    const id = await newPage();
    const n = pages.PAGE_HISTORY_KEEP + 3;
    for (let i = 0; i <= n; i++) {
      await sys(() => pages.commitPage(owner, id, doc(`round ${i}`)));
    }
    const rows = await raw<{ seq: number }[]>`select seq from node_snapshots
      where node_id = ${id} and node_kind = 'page' order by seq`;
    expect(rows).toHaveLength(pages.PAGE_HISTORY_KEEP);
    expect(rows[0]!.seq).toBe(n - pages.PAGE_HISTORY_KEEP + 1);
    expect(rows.at(-1)!.seq).toBe(n);
  });

  it('the nightly purge takes a deleted page history', async () => {
    const id = await newPage();
    await commit(owner, id, 'one');
    await commit(owner, id, 'two');
    const count = async () =>
      Number(
        (
          await raw<{ n: number }[]>`select count(*)::int as n from node_snapshots
                                       where node_id = ${id} and node_kind = 'page'`
        )[0]!.n,
      );
    expect(await count()).toBe(1);
    expect(await sys(() => pages.deletePage(owner, id))).toBe(true);
    expect(await count()).toBe(1);
    const dry = await sys(() => pages.purgeOrphanPageHistory({ dryRun: true }));
    expect(dry.pages).toBeGreaterThanOrEqual(1);
    await sys(() => pages.purgeOrphanPageHistory());
    expect(await count()).toBe(0);
  });
});
