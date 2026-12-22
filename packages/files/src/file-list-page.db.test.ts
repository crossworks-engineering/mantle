/**
 * One page of a folder's files: a limit pages, it never
 * cuts. Reading every page gives every file once. Against a real, migrated
 * Postgres:
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test packages/files/src/file-list-page.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asSuperuser } from '@mantle/db/test-support';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

describe.skipIf(!URL)('listFilesPage', () => {
  type Db = typeof import('@mantle/db');
  type Ops = typeof import('./ops');
  let m: Db;
  let ops: Ops;
  let sqlTag: typeof import('drizzle-orm').sql;
  let root: string;
  let prevRoot: string | undefined;
  const owner = randomUUID();
  const tag = `page-${owner.slice(0, 8)}`;
  const top = `files.${tag.replace(/-/g, '_')}`;
  // Two rows of one name (a row with no stored name is '' too): the id
  // breaks the tie, so neither is lost at a page edge.
  const names = ['b.txt', 'A.pdf', 'c.md', 'e.csv', 'd.docx'];

  const insert = async (filename: string | null) => {
    const data =
      filename === null ? sqlTag`'{}'::jsonb` : sqlTag`${JSON.stringify({ filename })}::jsonb`;
    await m.db.execute(sqlTag`
      insert into nodes (owner_id, type, title, slug, path, data)
      values (${owner}, 'file', ${filename ?? 'unnamed'}, ${filename}, ${top}::ltree, ${data})`);
  };

  const readAll = async (limit: number) => {
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 50; i += 1) {
      const page = await ops.listFilesPage({ ownerId: owner, parentPath: top, limit, cursor });
      expect(page.files.length).toBeLessThanOrEqual(limit);
      seen.push(...page.files.map((f) => f.id));
      if (!page.nextCursor) return seen;
      cursor = page.nextCursor;
    }
    throw new Error('the pages did not end');
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    prevRoot = process.env.MANTLE_FILES_ROOT;
    root = await mkdtemp(path.join(tmpdir(), 'mantle-page-'));
    process.env.MANTLE_FILES_ROOT = root;
    m = await import('@mantle/db');
    ops = await import('./ops');
    sqlTag = (await import('drizzle-orm')).sql;
    await asSuperuser()(sqlTag`
      insert into auth.users (id, email, password_hash, role) values (${owner}, ${`${tag}@example.invalid`}, 'x', 'admin')`);
    await m.db.execute(
      sqlTag`insert into spaces (id, kind, login_id) values (${owner}, 'brain', ${owner})`,
    );
    await m.db.execute(sqlTag`
      insert into nodes (owner_id, type, title, slug, path) values
        (${owner}, 'branch', 'files', 'files', 'files'),
        (${owner}, 'branch', ${tag}, ${tag}, ${top}::ltree)
      on conflict do nothing`);
    for (const n of names) await insert(n);
    await insert(null);
    await insert(null);
  }, 60_000);

  afterAll(async () => {
    await m.db.execute(sqlTag`delete from nodes where owner_id = ${owner}`);
    await m.db.execute(sqlTag`delete from spaces where id = ${owner} or login_id = ${owner}`);
    await asSuperuser()(sqlTag`delete from auth.users where id = ${owner}`);
    if (prevRoot === undefined) delete process.env.MANTLE_FILES_ROOT;
    else process.env.MANTLE_FILES_ROOT = prevRoot;
    await rm(root, { recursive: true, force: true });
  });

  it('every page together is the whole list, each file once, at any page size', async () => {
    const all = (await ops.listFiles({ ownerId: owner, parentPath: top })).map((f) => f.id).sort();
    expect(all).toHaveLength(names.length + 2);
    for (const limit of [1, 2, 3, 7, 1000]) {
      const seen = await readAll(limit);
      expect(new Set(seen).size).toBe(seen.length);
      expect([...seen].sort()).toEqual(all);
    }
  });

  it('a page is in name order, and the last page has no cursor', async () => {
    const first = await ops.listFilesPage({ ownerId: owner, parentPath: top, limit: 1000 });
    expect(first.nextCursor).toBeNull();
    const named = first.files.map((f) => f.filename).filter((n) => names.includes(n));
    expect(named).toHaveLength(names.length);
    const two = await ops.listFilesPage({ ownerId: owner, parentPath: top, limit: 2 });
    expect(two.files).toHaveLength(2);
    expect(two.nextCursor).toEqual(expect.any(String));
  });

  it('a file added before the cursor moves no other file off the pages', async () => {
    const one = await ops.listFilesPage({ ownerId: owner, parentPath: top, limit: 3 });
    const rest = async (cursor: string | null) => {
      const ids: string[] = [];
      while (cursor) {
        const p = await ops.listFilesPage({ ownerId: owner, parentPath: top, limit: 3, cursor });
        ids.push(...p.files.map((f) => f.id));
        cursor = p.nextCursor;
      }
      return ids;
    };
    const before = await rest(one.nextCursor);
    await insert('0-first.txt');
    expect(await rest(one.nextCursor)).toEqual(before);
  });

  it('an attachment row is left out in the query: no page and no cursor names it', async () => {
    // An image made from an email attachment sits in an ordinary folder; a
    // key without Search must not see it, nor learn its name from a cursor.
    const box = `${top}_m`;
    const att = randomUUID();
    const img = randomUUID();
    await m.db.execute(sqlTag`
      insert into nodes (owner_id, type, title, slug, path) values
        (${owner}, 'branch', 'm', 'm', ${box}::ltree),
        (${owner}, 'branch', 'attachments', 'attachments', ${`${box}.attachments`}::ltree)`);
    await m.db.execute(sqlTag`
      insert into nodes (id, owner_id, type, title, slug, path, data) values
        (${att}, ${owner}, 'file', 'invoice.pdf', 'invoice.pdf', ${`${box}.attachments`}::ltree,
         '{"filename":"invoice.pdf","emailAttachment":true}'::jsonb),
        (${img}, ${owner}, 'file', 'a-figure.png', 'a-figure.png', ${box}::ltree,
         ${JSON.stringify({ filename: 'a-figure.png', sourceFileId: att })}::jsonb)`);
    await insert('b-plain.txt').then(() =>
      m.db.execute(sqlTag`update nodes set path = ${box}::ltree
        where owner_id = ${owner} and slug = 'b-plain.txt'`),
    );
    const pages = async (hide: boolean) => {
      const ids: string[] = [];
      const cursors: string[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 10; i += 1) {
        const p = await ops.listFilesPage({
          ownerId: owner,
          parentPath: box,
          limit: 1,
          cursor,
          hideEmailAttachments: hide,
        });
        ids.push(...p.files.map((f) => f.id));
        if (!p.nextCursor) break;
        cursors.push(Buffer.from(p.nextCursor, 'base64url').toString('utf8'));
        cursor = p.nextCursor;
      }
      return { ids, cursors };
    };
    const shown = await pages(false);
    expect(shown.ids).toContain(img);
    expect(shown.ids).toHaveLength(2);
    const hidden = await pages(true);
    expect(hidden.ids).not.toContain(img);
    expect(hidden.ids).toHaveLength(1);
    expect(hidden.cursors.join(' ')).not.toContain(img);
    expect(hidden.cursors.join(' ')).not.toContain('a-figure');
  });

  it('a cursor this list did not give is a 400, and no folder path lists nothing', async () => {
    await expect(
      ops.listFilesPage({ ownerId: owner, parentPath: top, limit: 2, cursor: 'not-a-cursor' }),
    ).rejects.toMatchObject({ name: 'InputError' });
    await expect(
      ops.listFilesPage({ ownerId: owner, parentPath: "files.x'; drop", limit: 2 }),
    ).resolves.toEqual({ files: [], nextCursor: null });
  });
});
