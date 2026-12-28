/**
 * kb_read and kb_set on a migrated scratch brain on workspaces, each call in
 * the caller's own scope as an MCP call runs. The handlers are called
 * directly, so a refusal is the database rule's own (mantle_ws_set_kb, 0423).
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://... bun run test packages/tools/src/kb/tools.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KbHome, KbItem, KbSection } from './kb';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

describe.skipIf(!URL)('the knowledge base tools, in the caller scope', () => {
  type Ts = typeof import('@mantle/db/test-support');
  let scratch: Awaited<ReturnType<Ts['createMigratedScratchDatabase']>> | undefined;
  let m: typeof import('@mantle/db');
  let tools: typeof import('./tools');
  let sqlTag: typeof import('drizzle-orm').sql;
  let su: (q: ReturnType<typeof import('drizzle-orm').sql>) => Promise<unknown[]>;

  const tag = `kb${randomUUID().replace(/-/g, '').slice(0, 8)}`;
  const owner = randomUUID();
  const mod = randomUUID();
  const member = randomUUID();
  const outsider = randomUUID();
  const W = randomUUID();
  const V = randomUUID();
  /** Folders: Pages > Work > Permits, Pages > Work > Closed (held by V only). */
  const work = randomUUID();
  const permits = randomUUID();
  const notes = randomUUID();
  const page = { overview: randomUUID(), hot: randomUUID(), cold: randomUUID(), v: randomUUID() };
  const manual = randomUUID();
  const deck = randomUUID();
  const note = randomUUID();

  type Reply = { ok: boolean; output?: unknown; error?: string };
  const call = (slug: string, loginId: string, input: Record<string, unknown> = {}) =>
    m.runInRequestSlot(async () => {
      const scope = await m.loginScopeFor(loginId);
      expect(m.enterRequestScope(scope, { writes: true, drafts: false })).toBe(true);
      return tools.KB_TOOLS.find((t) => t.slug === slug)!.handler(input, {
        ownerId: owner,
        surface: {
          kind: 'owner',
          via: 'mcp',
          loginId,
          mcp: { via: 'key', write: true, keyId: 'k' },
        },
      } as never);
    }) as Promise<Reply>;
  const read = async <T>(loginId: string, args: Record<string, unknown> = {}) => {
    const res = await call('kb_read', loginId, { workspace: W, ...args });
    expect(res.error).toBeUndefined();
    return res.output as T;
  };
  const home = (loginId: string) => read<KbHome>(loginId);
  const set = (loginId: string, change: Record<string, unknown>) =>
    call('kb_set', loginId, { workspace: W, ...change });
  const titles = (items: KbItem[]) => items.map((i) => i.title);
  /** The first section of the layout as kept, sent back with a change. */
  const withFirst = async (patch: Record<string, unknown>) => {
    const { sections } = (await home(mod)).settings!;
    return set(mod, { sections: [{ ...sections[0]!, ...patch }, ...sections.slice(1)] });
  };

  beforeAll(async () => {
    const ts: Ts = await import('@mantle/db/test-support');
    scratch = await ts.createMigratedScratchDatabase(URL!);
    process.env.DATABASE_URL = scratch.url;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    m = await import('@mantle/db');
    tools = await import('./tools');
    sqlTag = (await import('drizzle-orm')).sql;
    await ts.ensureTestViewerRoles(URL!, process.env.MANTLE_MASTER_KEY);
    su = (q) => ts.superuserExec(scratch!.url, q);

    await su(sqlTag`insert into auth.users (id, email, password_hash, role, is_owner, display_name)
      values (${owner}, ${`${tag}-o@example.invalid`}, 'x', 'admin', true, 'Olive Owner')`);
    await ts.runWorkspacesSwitch(scratch.url);
    await su(sqlTag`insert into auth.users (id, email, password_hash, role, display_name) values
      (${mod}, ${`${tag}-m@example.invalid`}, 'x', 'member', 'Mo'),
      (${member}, ${`${tag}-a@example.invalid`}, 'x', 'member', 'Ann'),
      (${outsider}, ${`${tag}-z@example.invalid`}, 'x', 'member', 'Zed')`);
    await su(sqlTag`insert into workspaces (id, owner_id, name) values
      (${W}, ${owner}, ${`${tag} W`}), (${V}, ${owner}, ${`${tag} V`})`);
    await su(
      sqlTag`delete from workspace_users where login_id in (${mod}, ${member}, ${outsider})`,
    );
    // The Moderator of W is in V too: what only V holds must not show in W.
    await su(sqlTag`insert into workspace_users (workspace_id, login_id, moderator) values
      (${W}, ${mod}, true), (${W}, ${member}, false), (${V}, ${mod}, true), (${V}, ${outsider}, true)`);
    const put = async (
      id: string,
      type: string,
      title: string,
      path: string,
      data: object,
      ws: string[],
    ) => {
      await su(sqlTag`insert into nodes (id, owner_id, type, title, path, data)
        values (${id}, ${owner}, ${type}, ${title}, ${path}::ltree, ${JSON.stringify(data)}::jsonb)`);
      for (const w of ws) {
        await su(sqlTag`insert into item_grants (node_id, workspace_id) values (${id}, ${w})
          on conflict do nothing`);
      }
    };
    await put(work, 'branch', 'Work', 'pages.work', {}, [W, V]);
    await put(permits, 'branch', 'Permits', 'pages.work.permits', {}, [W, V]);
    await put(notes, 'branch', 'Jottings', 'notes.jottings', {}, [W]);
    await put(page.overview, 'page', 'How we work', 'pages.work', { summary: 'The whole job.' }, [
      W,
    ]);
    await put(page.hot, 'page', 'Hot work', 'pages.work.permits', { tree_rank: '1' }, [W]);
    await put(page.cold, 'page', 'Cold work', 'pages.work.permits', { tree_rank: '2' }, [W]);
    await put(page.v, 'page', 'Only in V', 'pages.work.permits', {}, [V]);
    // Filed in a folder, it took the folder's workspaces: taken off W again.
    await su(sqlTag`update item_grants set excluded = true
      where node_id = ${page.v} and workspace_id = ${W}`);
    await put(
      manual,
      'file',
      'Pump manual.pdf',
      'files.manuals',
      { mime_type: 'application/pdf', size_bytes: 2400 },
      [W],
    );
    await put(deck, 'present', 'Safety talk', 'present', {}, [W]);
    await put(note, 'note', 'A note', 'notes.jottings', {}, [W]);
  }, 180_000);

  afterAll(async () => {
    await m?.closeDb();
    await scratch?.drop();
  }, 120_000);

  it('a workspace has none until a Moderator lays one out', async () => {
    expect(await home(member)).toMatchObject({ on: false, sections: [], moderator: false });
    expect((await call('kb_read', member)).output).toEqual({ workspaces: [] });
    expect((await call('kb_read', mod)).output).toMatchObject({
      workspaces: [
        { id: V, on: false, moderator: true },
        { id: W, on: false, moderator: true },
      ],
    });
  });

  it('a user who is no Moderator changes nothing, nor does another workspace’s', async () => {
    const res = await set(member, { title: 'Mine' });
    expect(res.error).toContain('Only a Moderator');
    expect(await call('kb_read', outsider, { workspace: W })).toMatchObject({ ok: false });
    expect(await set(outsider, { title: 'Mine' })).toMatchObject({ ok: false });
    expect((await home(mod)).settings).toMatchObject({ title: '', sections: [] });
  });

  it('a section shows a folder as it is now, or the picked items, to every user', async () => {
    const res = await set(mod, {
      title: 'Library',
      start: [page.overview],
      sections: [
        { title: 'Plan', icon: 'checklist', step: true, folder: work },
        { title: 'Reference', items: [manual, deck] },
      ],
    });
    expect(res.error).toBeUndefined();
    const h = await home(member);
    expect(h).toMatchObject({ on: true, title: 'Library', moderator: false });
    expect(h.settings).toBeUndefined();
    expect(h.refs).toBeUndefined();
    expect(h.sections.map((s) => [s.title, s.step, s.count, titles(s.top)])).toEqual([
      ['Plan', true, 3, ['How we work', 'Hot work', 'Cold work']],
      ['Reference', false, 2, ['Pump manual.pdf', 'Safety talk']],
    ]);
    expect(h.start).toMatchObject([{ title: 'How we work', section: h.sections[0]!.id }]);
    expect(h.changed).toHaveLength(5);
    expect(h.changed.find((i) => i.id === manual)).toMatchObject({
      title: 'Pump manual.pdf',
      kind: 'file',
      mime: 'application/pdf',
      size: 2400,
      section: h.sections[1]!.id,
    });
    expect((await call('kb_read', member)).output).toMatchObject({
      workspaces: [{ id: W, on: true, title: 'Library', moderator: false }],
    });
  });

  it('a section groups its items by folder; what only another workspace holds is not in it', async () => {
    const [plan] = (await home(mod)).sections;
    // The Moderator reads V too, and still does not see V's page in W's view.
    const s = await read<KbSection>(mod, { section: plan!.id });
    expect(s.count).toBe(3);
    expect(s.groups.map((g) => [g.name, titles(g.items)])).toEqual([
      [null, ['How we work']],
      ['Permits', ['Hot work', 'Cold work']],
    ]);
    expect(s.groups[0]!.items[0]!.summary).toBe('The whole job.');
    expect(await call('kb_read', member, { workspace: W, section: 'nope' })).toMatchObject({
      ok: false,
    });
  });

  it('a search looks only in the sections shown', async () => {
    const hits = async (q: string) =>
      titles((await read<{ hits: KbItem[] }>(member, { q })).hits).sort();
    expect(await hits('work')).toEqual(['Cold work', 'Hot work', 'How we work']);
    expect(await hits('note')).toEqual([]);
  });

  it('a hidden section is in the layout and in nobody’s view', async () => {
    expect((await withFirst({ hidden: true })).error).toBeUndefined();
    const h = await home(mod);
    expect(h.sections.map((s) => s.title)).toEqual(['Reference']);
    expect(h.start).toMatchObject([{ title: 'How we work', section: null }]);
    expect(h.settings!.sections).toHaveLength(2);
    expect((await read<{ hits: KbItem[] }>(mod, { q: 'work' })).hits).toEqual([]);
    expect((await withFirst({ hidden: false })).error).toBeUndefined();
  });

  it('takes only what the workspace holds, of the kinds it shows', async () => {
    for (const s of [{ folder: notes }, { folder: page.hot }, { folder: randomUUID() }]) {
      expect((await set(mod, { sections: [{ title: 'X', ...s }] })).error).toContain(
        'no such folder',
      );
    }
    for (const id of [page.v, note, randomUUID()]) {
      expect((await set(mod, { start: [id] })).error).toContain('no such page, file or present');
    }
    expect(
      (await set(mod, { sections: [{ title: 'X', folder: work, items: [deck] }] })).error,
    ).toContain('not both');
    expect((await home(mod)).settings!.sections).toHaveLength(2);
  });

  it('an item the workspace no longer holds leaves the view and stops no change', async () => {
    await su(sqlTag`delete from nodes where id = ${deck}`);
    expect((await home(member)).sections[1]).toMatchObject({ count: 1 });
    const { settings, refs } = await home(mod);
    expect(settings!.sections[1]!.items).toEqual([manual, deck]);
    expect(refs).toMatchObject({
      [work]: { kind: 'folder', title: 'Work', of: 'page' },
      [manual]: { kind: 'file', title: 'Pump manual.pdf' },
    });
    expect(refs).not.toHaveProperty(deck);
    expect((await withFirst({ title: 'Plan the job' })).error).toBeUndefined();
  });

  it('off, only a Moderator sees it', async () => {
    expect((await set(mod, { on: false })).error).toBeUndefined();
    const h = await home(member);
    expect(h).toMatchObject({ on: false, title: '', start: [], sections: [], changed: [] });
    const id = (await home(mod)).sections[0]!.id;
    expect(await call('kb_read', member, { workspace: W, section: id })).toMatchObject({
      ok: false,
    });
    expect(await call('kb_read', member, { workspace: W, q: 'work' })).toMatchObject({ ok: false });
    expect((await home(mod)).sections).toHaveLength(2);
  });

  it('each change is an event of the workspace; an archived one takes none', async () => {
    const [last] = (await su(sqlTag`select subject, actor_id from workspace_events
      where workspace_id = ${W} and action = 'workspace.kb' order by at desc limit 1`)) as {
      subject: unknown;
      actor_id: string;
    }[];
    expect(last).toMatchObject({ subject: { on: false, sections: 2 }, actor_id: mod });
    await su(sqlTag`update workspaces set archived_at = now() where id = ${W}`);
    expect(await set(mod, { on: true })).toMatchObject({ ok: false });
    expect(await call('kb_read', mod, { workspace: W })).toMatchObject({ ok: false });
  });
});
