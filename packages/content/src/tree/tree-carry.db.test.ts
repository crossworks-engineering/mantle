/**
 * Members' drafts ride along with the brain's folders (folder plan phase 5):
 * when an admin renames, moves or deletes a brain folder, the rows a member's
 * space holds under it (drafts and the member's own folders) follow in the
 * same transaction, merging with the member's existing folders by path and
 * clamped to the tree's folder levels. Against a real, migrated Postgres and a
 * temporary files root:
 *   MANTLE_TEST_DATABASE_URL=postgres://… pnpm vitest run packages/content/src/tree/tree-carry.db.test.ts
 *
 * A carry reaches every personal space in the database (one brain per
 * database), so a test file that moves a folder of the same path moves this
 * file's rows too. Keep these folder names to this file: "Clients" here met
 * tree-kinds.db.test.ts moving its own, at random, when the two overlapped.
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asSuperuser } from '@mantle/db/test-support';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

describe.skipIf(!URL)('members’ drafts follow the memory core’s folders', () => {
  type Db = typeof import('@mantle/db');
  let m: Db;
  let tree: typeof import('./index');
  let files: typeof import('@mantle/files');
  let sqlTag: typeof import('drizzle-orm').sql;
  let root: string;
  let prevRoot: string | undefined;
  const brain = randomUUID();
  const member = randomUUID();
  const other = randomUUID();
  const tag = `carry-${brain.slice(0, 8)}`;
  let space = '';
  let otherSpace = '';

  /** A row owned by a member's space at `p` (a draft, or a folder). */
  const spaceRow = async (owner: string, type: 'note' | 'branch' | 'file', p: string) => {
    const id = randomUUID();
    const label = p.split('.').at(-1)!;
    await m.db.execute(sqlTag`
      insert into nodes (id, owner_id, type, title, slug, path, data, tags)
      values (${id}, ${owner}, ${type}::node_type, ${`${tag} ${type} ${label}`},
              ${type === 'branch' ? label : null}, ${p}::ltree, '{}'::jsonb, '{}')`);
    return id;
  };
  const pathOf = async (id: string) => {
    const [row] = (await m.db.execute(
      sqlTag`select path::text as path from nodes where id = ${id}`,
    )) as unknown as { path: string }[];
    return row?.path ?? null;
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    prevRoot = process.env.MANTLE_FILES_ROOT;
    root = await mkdtemp(path.join(tmpdir(), 'mantle-carry-'));
    process.env.MANTLE_FILES_ROOT = root;
    m = await import('@mantle/db');
    tree = await import('./index');
    files = await import('@mantle/files');
    sqlTag = (await import('drizzle-orm')).sql;
    await asSuperuser()(sqlTag`
      insert into auth.users (id, email, password_hash, role) values
        (${brain}, ${`${tag}-a@example.invalid`}, 'x', 'admin'),
        (${member}, ${`${tag}-m@example.invalid`}, 'x', 'member'),
        (${other}, ${`${tag}-o@example.invalid`}, 'x', 'member')`);
    await m.db.execute(sqlTag`
      insert into spaces (id, kind, login_id) values (${brain}, 'brain', ${brain})`);
    const rows = (await m.db.execute(sqlTag`
      select id, login_id from spaces where kind = 'personal'
         and login_id in (${member}, ${other})`)) as unknown as { id: string; login_id: string }[];
    space = rows.find((r) => r.login_id === member)!.id;
    otherSpace = rows.find((r) => r.login_id === other)!.id;
    await tree.ensureKindRoot(brain, 'notes');
    await files.ensureFilesRootBranch(brain);
  }, 60_000);

  afterAll(async () => {
    await m.db.execute(
      sqlTag`delete from nodes where owner_id in (${brain}, ${space}, ${otherSpace})`,
    );
    await m.db.execute(
      sqlTag`delete from spaces where id = ${brain} or login_id in (${member}, ${other})`,
    );
    await m.db.execute(sqlTag`delete from auth.users where id in (${brain}, ${member}, ${other})`);
    if (prevRoot === undefined) delete process.env.MANTLE_FILES_ROOT;
    else process.env.MANTLE_FILES_ROOT = prevRoot;
    await rm(root, { recursive: true, force: true });
  });

  it('a rename carries the drafts and folders of every member under the folder', async () => {
    const f = await tree.createTreeFolder(brain, 'notes', { parentId: null, name: 'Buyers' });
    const draft = await spaceRow(space, 'note', 'notes.buyers');
    const mine = await spaceRow(space, 'branch', 'notes.buyers.mine');
    const deep = await spaceRow(space, 'note', 'notes.buyers.mine');
    const theirs = await spaceRow(otherSpace, 'note', 'notes.buyers');
    const elsewhere = await spaceRow(space, 'note', 'notes');
    await tree.updateTreeFolder(brain, 'notes', f.id, { name: 'Customers' });
    expect(await pathOf(draft)).toBe('notes.customers');
    expect(await pathOf(mine)).toBe('notes.customers.mine');
    expect(await pathOf(deep)).toBe('notes.customers.mine');
    expect(await pathOf(theirs)).toBe('notes.customers');
    expect(await pathOf(elsewhere)).toBe('notes');
  });

  it('a member folder whose new path the member already has merges into it', async () => {
    const f = await tree.createTreeFolder(brain, 'notes', { parentId: null, name: 'Old' });
    const oldTwin = await spaceRow(space, 'branch', 'notes.old');
    const newTwin = await spaceRow(space, 'branch', 'notes.new');
    const draft = await spaceRow(space, 'note', 'notes.old');
    await tree.updateTreeFolder(brain, 'notes', f.id, { name: 'New' });
    expect(await pathOf(oldTwin)).toBeNull();
    expect(await pathOf(newTwin)).toBe('notes.new');
    expect(await pathOf(draft)).toBe('notes.new');
  });

  it('a move carries them and clamps a member’s folders to five levels', async () => {
    const a = await tree.createTreeFolder(brain, 'notes', { parentId: null, name: 'Area' });
    const x = await tree.createTreeFolder(brain, 'notes', { parentId: null, name: 'Xs' });
    const y = await tree.createTreeFolder(brain, 'notes', { parentId: x.id, name: 'Ys' });
    const z = await tree.createTreeFolder(brain, 'notes', { parentId: y.id, name: 'Zs' });
    const w = await tree.createTreeFolder(brain, 'notes', { parentId: z.id, name: 'Ws' });
    const m1 = await spaceRow(space, 'branch', 'notes.area.m1');
    const m2 = await spaceRow(space, 'branch', 'notes.area.m1.m2');
    const inM2 = await spaceRow(space, 'note', 'notes.area.m1.m2');
    const inArea = await spaceRow(space, 'note', 'notes.area');
    // The brain's own subtree fits (Area has no subfolders, and lands as the
    // fifth level); the member's private folders never block the admin.
    await tree.updateTreeFolder(brain, 'notes', a.id, { parentId: w.id });
    expect(await pathOf(inArea)).toBe('notes.xs.ys.zs.ws.area');
    expect(await pathOf(m1)).toBeNull();
    expect(await pathOf(m2)).toBeNull();
    expect(await pathOf(inM2)).toBe('notes.xs.ys.zs.ws.area');
  });

  it('a move that leaves room keeps a member’s folders at the fourth and fifth level', async () => {
    const a = await tree.createTreeFolder(brain, 'notes', { parentId: null, name: 'Room' });
    const x = await tree.createTreeFolder(brain, 'notes', { parentId: null, name: 'Rx' });
    const y = await tree.createTreeFolder(brain, 'notes', { parentId: x.id, name: 'Ry' });
    const m1 = await spaceRow(space, 'branch', 'notes.room.m1');
    const m2 = await spaceRow(space, 'branch', 'notes.room.m1.m2');
    const inM2 = await spaceRow(space, 'note', 'notes.room.m1.m2');
    // Three was the limit before: this move cut both member folders away.
    await tree.updateTreeFolder(brain, 'notes', a.id, { parentId: y.id });
    expect(await pathOf(m1)).toBe('notes.rx.ry.room.m1');
    expect(await pathOf(m2)).toBe('notes.rx.ry.room.m1.m2');
    expect(await pathOf(inM2)).toBe('notes.rx.ry.room.m1.m2');
  });

  it('deleting a folder lifts the drafts to its parent and drops the member’s twin of it', async () => {
    const p = await tree.createTreeFolder(brain, 'notes', { parentId: null, name: 'Parent' });
    const gone = await tree.createTreeFolder(brain, 'notes', { parentId: p.id, name: 'Gone' });
    const twin = await spaceRow(space, 'branch', 'notes.parent.gone');
    const sub = await spaceRow(space, 'branch', 'notes.parent.gone.sub');
    const draft = await spaceRow(space, 'note', 'notes.parent.gone');
    const inSub = await spaceRow(space, 'note', 'notes.parent.gone.sub');
    await tree.deleteTreeFolder(brain, 'notes', gone.id);
    expect(await pathOf(gone.id)).toBeNull();
    expect(await pathOf(twin)).toBeNull();
    expect(await pathOf(draft)).toBe('notes.parent');
    expect(await pathOf(sub)).toBe('notes.parent.sub');
    expect(await pathOf(inSub)).toBe('notes.parent.sub');
  });

  it('a delete that merges carries the drafts into the folder it merged into', async () => {
    const target = await tree.createTreeFolder(brain, 'notes', { parentId: null, name: 'Mtgt' });
    const del = await tree.createTreeFolder(brain, 'notes', { parentId: null, name: 'Mdel' });
    const twin = await tree.createTreeFolder(brain, 'notes', { parentId: del.id, name: 'Mtgt' });
    const draft = await spaceRow(space, 'note', 'notes.mdel.mtgt');
    const own = await spaceRow(space, 'branch', 'notes.mdel.mtgt.mine');
    const inOwn = await spaceRow(space, 'note', 'notes.mdel.mtgt.mine');
    const theirs = await spaceRow(otherSpace, 'note', 'notes.mdel');
    await tree.deleteTreeFolder(brain, 'notes', del.id);
    expect(await pathOf(twin.id)).toBeNull();
    expect(await pathOf(target.id)).toBe('notes.mtgt');
    expect(await pathOf(draft)).toBe('notes.mtgt');
    expect(await pathOf(own)).toBe('notes.mtgt.mine');
    expect(await pathOf(inOwn)).toBe('notes.mtgt.mine');
    expect(await pathOf(theirs)).toBe('notes');
  });

  it('a Files delete that merges carries member files into the folder it merged into', async () => {
    const target = await tree.createTreeFolder(brain, 'files', { parentId: null, name: 'Ftgt' });
    const del = await tree.createTreeFolder(brain, 'files', { parentId: null, name: 'Fdel' });
    await tree.createTreeFolder(brain, 'files', { parentId: del.id, name: 'Ftgt' });
    const file = await spaceRow(space, 'file', 'space_files.fdel.ftgt');
    const own = await spaceRow(space, 'branch', 'space_files.fdel.ftgt.mine');
    const lifted = await spaceRow(space, 'file', 'space_files.fdel');
    await tree.deleteTreeFolder(brain, 'files', del.id);
    expect(await pathOf(target.id)).toBe('files.ftgt');
    expect(await pathOf(file)).toBe('space_files.ftgt');
    expect(await pathOf(own)).toBe('space_files.ftgt.mine');
    expect(await pathOf(lifted)).toBe('space_files');
  });

  it('a lift whose rows land on each other’s old paths goes through (audit C3)', async () => {
    // The member's own "Campaign" inside the brain's "Campaign", each holding "Y":
    // lifting maps notes.campaign.campaign.y onto notes.campaign.y, which itself moves
    // on to notes.y. A one-pass rewrite hit the unique index by row order.
    const proj = await tree.createTreeFolder(brain, 'notes', { parentId: null, name: 'Campaign' });
    // Inner rows first: a one-pass rewrite then meets them before the outer
    // "Y" has left notes.campaign.y.
    const yInner = await spaceRow(space, 'branch', 'notes.campaign.campaign.y');
    const ownCampaign = await spaceRow(space, 'branch', 'notes.campaign.campaign');
    const yOuter = await spaceRow(space, 'branch', 'notes.campaign.y');
    const inInner = await spaceRow(space, 'note', 'notes.campaign.campaign.y');
    await tree.deleteTreeFolder(brain, 'notes', proj.id);
    expect(await pathOf(proj.id)).toBeNull();
    expect(await pathOf(yOuter)).toBe('notes.y');
    expect(await pathOf(ownCampaign)).toBe('notes.campaign');
    expect(await pathOf(yInner)).toBe('notes.campaign.y');
    expect(await pathOf(inInner)).toBe('notes.campaign.y');
    const [left] = (await m.db.execute(sqlTag`
      select count(*)::int as n from nodes where path <@ 'mantle_carry_tmp'`)) as unknown as {
      n: number;
    }[];
    expect(left!.n).toBe(0);
  });

  it('a member file whose name the member already has above takes a -2 name (review F6)', async () => {
    const memberFile = async (p: string, filename: string) => {
      const id = randomUUID();
      await m.db.execute(sqlTag`
        insert into nodes (id, owner_id, type, title, path, data, tags)
        values (${id}, ${space}, 'file', ${filename}, ${p}::ltree,
                ${JSON.stringify({ filename, storage: 'space' })}::jsonb, '{}')`);
      return id;
    };
    const nameOf = async (id: string) =>
      (
        (await m.db.execute(sqlTag`
          select path::text as path, data->>'filename' as filename from nodes where id = ${id}`)) as unknown as Array<{
          path: string;
          filename: string;
        }>
      )[0];
    const top = await tree.createTreeFolder(brain, 'files', { parentId: null, name: 'Reports' });
    const sub = await tree.createTreeFolder(brain, 'files', { parentId: top.id, name: 'Q3' });
    const above = await memberFile('space_files.reports', 'report.pdf');
    const below = await memberFile('space_files.reports.q3', 'report.pdf');
    await tree.deleteTreeFolder(brain, 'files', sub.id);
    expect(await nameOf(above)).toEqual({ path: 'space_files.reports', filename: 'report.pdf' });
    expect(await nameOf(below)).toEqual({ path: 'space_files.reports', filename: 'report-2.pdf' });
  });

  it('Files folders carry member files, mirrored under space_files (rename, move, delete)', async () => {
    const f = await tree.createTreeFolder(brain, 'files', { parentId: null, name: 'Docs' });
    const to = await tree.createTreeFolder(brain, 'files', { parentId: null, name: 'Archive' });
    const file = await spaceRow(space, 'file', 'space_files.docs');
    const folder = await spaceRow(space, 'branch', 'space_files.docs.drafts');
    const unsorted = await spaceRow(space, 'file', 'space_files');
    await tree.updateTreeFolder(brain, 'files', f.id, { name: 'Papers' });
    expect(await pathOf(file)).toBe('space_files.papers');
    expect(await pathOf(folder)).toBe('space_files.papers.drafts');
    await tree.updateTreeFolder(brain, 'files', f.id, { parentId: to.id });
    expect(await pathOf(file)).toBe('space_files.archive.papers');
    expect(await pathOf(folder)).toBe('space_files.archive.papers.drafts');
    await tree.deleteTreeFolder(brain, 'files', f.id);
    expect(await pathOf(file)).toBe('space_files.archive');
    expect(await pathOf(folder)).toBe('space_files.archive.drafts');
    expect(await pathOf(unsorted)).toBe('space_files');
  });

  it('a member reorganising its own space moves only its own rows', async () => {
    await m.db.execute(sqlTag`
      insert into nodes (owner_id, type, title, slug, path, data, tags)
      values (${space}, 'branch', 'Notes', 'notes', 'notes'::ltree, '{}'::jsonb, '{}')
      on conflict do nothing`);
    const own = await spaceRow(space, 'branch', 'notes.solo');
    const theirs = await spaceRow(otherSpace, 'note', 'notes.solo');
    await tree.updateTreeFolder(space, 'notes', own, { name: 'Alone' });
    expect(await pathOf(own)).toBe('notes.alone');
    expect(await pathOf(theirs)).toBe('notes.solo');
  });
});
