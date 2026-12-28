/**
 * bulletin_read and bulletin_set on a migrated scratch brain on workspaces,
 * each call in the caller's own scope as an MCP call runs. The handlers are
 * called directly, so a refusal is the database rule's own
 * (mantle_ws_set_bulletin, 0420).
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://... bun run test packages/tools/src/bulletin/tools.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BulletinBoard } from './board';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

describe.skipIf(!URL)('the Bulletin tools, in the caller scope', () => {
  type Ts = typeof import('@mantle/db/test-support');
  let scratch: Awaited<ReturnType<Ts['createMigratedScratchDatabase']>> | undefined;
  let m: typeof import('@mantle/db');
  let tools: typeof import('./tools');
  let sqlTag: typeof import('drizzle-orm').sql;
  let su: (q: ReturnType<typeof import('drizzle-orm').sql>) => Promise<unknown[]>;

  const tag = `bb${randomUUID().replace(/-/g, '').slice(0, 8)}`;
  const owner = randomUUID();
  const mod = randomUUID();
  const member = randomUUID();
  const outsider = randomUUID();
  const W = randomUUID();
  const V = randomUUID();
  const page = randomUUID();
  const picture = randomUUID();
  const elsewhere = randomUUID();
  const note = randomUUID();

  type Reply = { ok: boolean; output?: unknown; error?: string };
  /** The tool in `loginId`'s write request scope, as an MCP call with a
   *  write key runs it (api-tool-update-area.db.test.ts does the same). */
  const call = (slug: string, loginId: string, input: Record<string, unknown> = {}) =>
    m.runInRequestSlot(async () => {
      const scope = await m.loginScopeFor(loginId);
      expect(m.enterRequestScope(scope, { writes: true, drafts: false })).toBe(true);
      return tools.BULLETIN_TOOLS.find((t) => t.slug === slug)!.handler(input, {
        ownerId: owner,
        surface: {
          kind: 'owner',
          via: 'mcp',
          loginId,
          mcp: { via: 'key', write: true, keyId: 'k' },
        },
      } as never);
    }) as Promise<Reply>;
  const board = async (loginId: string) => {
    const res = await call('bulletin_read', loginId, { workspace: W });
    expect(res.error).toBeUndefined();
    return res.output as BulletinBoard;
  };
  const put = (loginId: string, change: Record<string, unknown>) =>
    call('bulletin_set', loginId, { workspace: W, ...change });
  const ids = (b: BulletinBoard) => b.cards.map((c) => c.id);
  /** The column as it is kept. */
  const kept = async () =>
    (
      (await su(sqlTag`select bulletin from workspaces where id = ${W}`))[0] as {
        bulletin: { cards: { id: string; summary: string }[] };
      }
    ).bulletin;
  const keep = (b: unknown) =>
    su(sqlTag`update workspaces set bulletin = ${JSON.stringify(b)}::jsonb where id = ${W}`);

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
    // The Moderator of W is in V too, where one of the pictures is.
    await su(sqlTag`insert into workspace_users (workspace_id, login_id, moderator) values
      (${W}, ${mod}, true), (${W}, ${member}, false), (${V}, ${mod}, true), (${V}, ${outsider}, true)`);
    const item = async (id: string, type: string, title: string, data: object, ws: string) => {
      await su(sqlTag`insert into nodes (id, owner_id, type, title, path, data)
        values (${id}, ${owner}, ${type}, ${title}, ${`t.${id.replace(/-/g, '_')}`}::ltree,
                ${JSON.stringify(data)}::jsonb)`);
      await su(sqlTag`insert into item_grants (node_id, workspace_id) values (${id}, ${ws})
        on conflict do nothing`);
    };
    await item(page, 'page', 'Shutdown plan', { summary: 'Each unit runs a reduced crew.' }, W);
    await item(picture, 'file', 'unit.png', { mime_type: 'image/png' }, W);
    await item(elsewhere, 'file', 'other.png', { mime_type: 'image/png' }, V);
    await item(
      note,
      'note',
      'Gate hours',
      { content: `Open from six.\n\n![Gate](media:${picture})` },
      W,
    );
    const img = (id: string) => ({ type: 'image', attrs: { src: `/api/files/files/${id}?raw=1` } });
    await su(sqlTag`insert into pages (node_id, doc, doc_text) values (${page},
      ${JSON.stringify({ type: 'doc', content: [img(elsewhere), img(picture)] })}::jsonb, 'Words')
      on conflict (node_id) do update set doc = excluded.doc, doc_text = excluded.doc_text`);
  }, 180_000);

  afterAll(async () => {
    await m?.closeDb();
    await scratch?.drop();
  }, 120_000);

  it('a workspace has no Bulletin until a Moderator turns it on', async () => {
    expect(await board(member)).toMatchObject({ on: false, cards: [], moderator: false });
    expect((await call('bulletin_read', member)).output).toEqual({ workspaces: [] });
    expect((await call('bulletin_read', mod)).output).toMatchObject({
      workspaces: [
        { id: V, on: false, moderator: true },
        { id: W, on: false, moderator: true },
      ],
    });
  });

  it('a user who is no Moderator changes nothing', async () => {
    const res = await put(member, { card: { id: page } });
    expect(res).toMatchObject({ ok: false });
    expect(res.error).toContain('Only a Moderator');
    expect(await board(member)).toMatchObject({ on: false });
  });

  it("another workspace's user reads and changes nothing", async () => {
    expect(await call('bulletin_read', outsider, { workspace: W })).toMatchObject({ ok: false });
    expect(await put(outsider, { on: true })).toMatchObject({ ok: false });
  });

  it('a card shows its item, with a picture only the workspace holds', async () => {
    expect((await put(mod, { card: { id: page, label: 'News' } })).error).toBeUndefined();
    // A card alone turns nothing on.
    expect(await board(member)).toMatchObject({ on: false, cards: [] });
    await put(mod, { on: true });
    const b = await board(member);
    expect(b).toMatchObject({ on: true, moderator: false });
    expect((await call('bulletin_read', member)).output).toMatchObject({
      workspaces: [{ id: W, on: true, cards: 1 }],
    });
    expect(b.settings).toBeUndefined();
    expect(b.cards).toMatchObject([
      {
        id: page,
        kind: 'page',
        label: 'News',
        title: 'Shutdown plan',
        summary: 'Each unit runs a reduced crew.',
        cover: picture,
      },
    ]);
  });

  it('an item the workspace does not hold cannot go up', async () => {
    const res = await put(mod, { card: { id: elsewhere } });
    expect(res.error).toContain('Share the item with the workspace first');
  });

  it('a draft card and a board that is off are a Moderator’s only', async () => {
    await put(mod, { card: { id: note, draft: true, pinned: true } });
    expect(ids(await board(mod))).toEqual([note, page]);
    expect(ids(await board(member))).toEqual([page]);
    await put(mod, { on: false });
    expect(await board(member)).toMatchObject({ on: false, cards: [] });
    expect(ids(await board(mod))).toEqual([note, page]);
    await put(mod, { on: true, card: { id: note, draft: false } });
    expect(ids(await board(member))).toEqual([note, page]);
    // The note has no summary: its own first words, and the picture it names.
    expect((await board(member)).cards[0]).toMatchObject({
      summary: 'Open from six.',
      cover: picture,
    });
  });

  it('a full board takes no other card, and loses none', async () => {
    const full = Array.from({ length: 60 }, (_, i) => ({ id: randomUUID(), i }));
    for (const { id, i } of full) {
      await su(sqlTag`insert into nodes (id, owner_id, type, title, path)
        values (${id}, ${owner}, 'note', ${`Card ${i}`}, ${`t.${id.replace(/-/g, '_')}`}::ltree)`);
      await su(sqlTag`insert into item_grants (node_id, workspace_id) values (${id}, ${W})
        on conflict do nothing`);
    }
    const before = await kept();
    const cards = full.map(({ id }) => ({
      id,
      label: null,
      summary: '',
      pinned: false,
      draft: false,
      at: '2020-01-01T00:00:00.000Z',
    }));
    // One whose item is gone takes no place: a Moderator could not see it.
    const gone = { ...cards[0]!, id: randomUUID() };
    await keep({ ...before, cards: [gone, ...cards] });
    expect((await put(mod, { card: { id: page } })).error).toContain('The board is full');
    expect((await kept()).cards).toHaveLength(61);
    expect((await put(mod, { card: { id: cards[0]!.id, pinned: true } })).error).toBeUndefined();
    await put(mod, { card: { id: cards[1]!.id, remove: true } });
    expect((await put(mod, { card: { id: page } })).error).toBeUndefined();
    await keep(before);
  });

  it('a chosen lead comes first, and a label left off hides its cards', async () => {
    await put(mod, { lead: page });
    expect(ids(await board(member))).toEqual([page, note]);
    await put(mod, { hidden: ['News'] });
    expect(ids(await board(member))).toEqual([note]);
    await put(mod, { hidden: [], lead: null });
  });

  it('a value that is not a setting is refused', async () => {
    for (const bad of [{ days: 7 }, { order: 'x' }, { card: { id: page, label: 'Gossip' } }]) {
      expect(await put(mod, bad)).toMatchObject({ ok: false });
    }
  });

  it('a card past its time is kept and not shown, and its item can go up again as new', async () => {
    const old = '2020-01-01T00:00:00.000Z';
    await su(sqlTag`update workspaces set bulletin = jsonb_set(bulletin, '{cards}', (
      select jsonb_agg(c || jsonb_build_object('at', ${old}::text, 'pinned', false))
      from jsonb_array_elements(bulletin->'cards') c)) where id = ${W}`);
    await put(mod, { days: 30 });
    expect(ids(await board(mod))).toEqual([]);
    await put(mod, { card: { id: note } });
    expect(ids(await board(member))).toEqual([note]);
    expect((await kept()).cards.map((c) => c.id).sort()).toEqual([note, page].sort());
    // A longer time shows it again.
    await put(mod, { days: 0 });
    expect(ids(await board(member))).toEqual([note, page]);
  });

  it('an item taken off the workspace leaves the board, and a card taken off leaves the item', async () => {
    await su(sqlTag`delete from item_grants where node_id = ${note} and workspace_id = ${W}`);
    expect(ids(await board(member))).toEqual([page]);
    await put(mod, { card: { id: page, remove: true } });
    expect(ids(await board(member))).toEqual([]);
    const left = await su(sqlTag`select 1 from nodes where id = ${page}`);
    expect(left).toHaveLength(1);
  });
});
