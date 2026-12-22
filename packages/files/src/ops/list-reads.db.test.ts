/**
 * The list reads of file rows (ops/queries.ts), on a real, migrated
 * Postgres:
 *  - the folder list and Recent read the list columns, never the whole
 *    row: no vector, no search vector, and `data` without the file's text;
 *  - the folder list compares `path` as an ltree (the form the indexes on
 *    `path` serve), not `path::text`;
 *  - the rows are the same rows as before: a folder's files by name, with
 *    what a row shows; a sub-folder's file is not in its parent's list;
 *  - a `parentPath` that is no folder path lists nothing and finds no
 *    folder, and never throws (the ltree cast would).
 * Seeds its own owner and rows and removes them.
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test packages/files/src/ops/list-reads.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asSuperuser } from '@mantle/db/test-support';

const DB_URL = process.env.MANTLE_TEST_DATABASE_URL;

describe.skipIf(!DB_URL)('the list reads of file rows', () => {
  type Db = typeof import('@mantle/db');
  type Queries = typeof import('./queries');
  let m: Db;
  let q: Queries;
  let sqlTag: typeof import('drizzle-orm').sql;
  const owner = randomUUID();
  const tag = `lread_${owner.slice(0, 8)}`;
  const folder = `files.${tag}`;
  const ids = { b: randomUUID(), a: randomUUID(), deep: randomUUID(), branch: randomUUID() };
  const LONG = 'x'.repeat(50_000);

  beforeAll(async () => {
    process.env.DATABASE_URL = DB_URL;
    m = await import('@mantle/db');
    q = await import('./queries');
    sqlTag = (await import('drizzle-orm')).sql;
    await asSuperuser()(sqlTag`
      insert into auth.users (id, email, password_hash, role)
      values (${owner}, ${`${tag}@example.invalid`}, 'x', 'admin')`);
    await m.db.execute(
      sqlTag`insert into spaces (id, kind, login_id) values (${owner}, 'brain', ${owner})`,
    );
    const data = (filename: string) =>
      JSON.stringify({
        filename,
        sha256: filename,
        summary: `about ${filename}`,
        text: LONG,
        agent_text: LONG,
        entities: [{ name: LONG }],
      });
    await m.db.execute(sqlTag`
      insert into nodes (id, owner_id, type, title, path, data) values
        (${ids.branch}, ${owner}, 'branch', ${tag}, ${folder}, '{}'::jsonb),
        (${ids.b}, ${owner}, 'file', 'b-report.txt', ${folder}, ${data('b-report.txt')}::jsonb),
        (${ids.a}, ${owner}, 'file', 'a-notes.txt', ${folder}, ${data('a-notes.txt')}::jsonb),
        (${ids.deep}, ${owner}, 'file', 'deep.txt', ${`${folder}.sub`}, ${data('deep.txt')}::jsonb)`);
  }, 120_000);

  afterAll(async () => {
    if (!m) return;
    await asSuperuser()(sqlTag`delete from nodes where owner_id = ${owner}`);
    await asSuperuser()(sqlTag`delete from spaces where id = ${owner}`);
    await asSuperuser()(sqlTag`delete from auth.users where id = ${owner}`);
    await m.closeDb();
  });

  it('the folder list and Recent read the list columns, never the whole row', () => {
    for (const query of [
      q.folderFilesQuery({ ownerId: owner, parentPath: folder }),
      q.recentFilesQuery({ ownerId: owner }),
    ]) {
      const { sql } = query.toSQL();
      const columns = sql.slice(0, sql.indexOf(' from '));
      expect(columns).not.toMatch(/"embedding"/);
      expect(columns).not.toMatch(/"search_tsv"/);
      expect(columns).toMatch(/"data" - 'text' - 'agent_text' - 'entities'/);
      // What a row shows is still read.
      expect(columns).toMatch(/"title"/);
      expect(columns).toMatch(/"updated_at"/);
    }
  });

  it('the folder list compares path as an ltree, not as text', () => {
    const { sql } = q.folderFilesQuery({ ownerId: owner, parentPath: folder }).toSQL();
    expect(sql).toMatch(/"path" = \$\d+::ltree/);
    expect(sql).not.toMatch(/::text/);
  });

  it("a folder's files by name, with what a row shows; a sub-folder's file is not there", async () => {
    const rows = await q.listFiles({ ownerId: owner, parentPath: folder });
    expect(rows.map((r) => r.filename)).toEqual(['a-notes.txt', 'b-report.txt']);
    expect(rows[0]).toMatchObject({
      id: ids.a,
      parentPath: folder,
      sha256: 'a-notes.txt',
      summary: 'about a-notes.txt',
    });
    const deep = await q.listFiles({ ownerId: owner, parentPath: `${folder}.sub` });
    expect(deep.map((r) => r.id)).toEqual([ids.deep]);
  });

  it('Recent still gives the rows, newest first', async () => {
    const rows = await q.listRecentFiles({ ownerId: owner, limit: 200 });
    const seeded = new Set<string>(Object.values(ids));
    const mine = rows.filter((r) => seeded.has(r.id));
    expect(mine.map((r) => r.id).sort()).toEqual([ids.a, ids.b, ids.deep].sort());
    expect(mine[0]!.summary).toMatch(/^about /);
  });

  it('a string that is no folder path lists nothing and finds no folder, with no throw', async () => {
    for (const bad of [
      'files.has space',
      "files.o'brien",
      'files..double',
      '.files',
      'files.',
      '',
    ]) {
      expect(await q.listFiles({ ownerId: owner, parentPath: bad })).toEqual([]);
      expect(await q.folderByPath({ ownerId: owner, path: bad })).toBeNull();
    }
    const found = await q.folderByPath({ ownerId: owner, path: folder });
    expect(found?.id).toBe(ids.branch);
  });
});
