/**
 * The rows of a Table or a file database in the context, on a real migrated
 * Postgres and real SQLite files: the two doors (tableSqlSurface for a
 * Table, readableFileDb for a file, with its file-rows wall) and the pick.
 *  - a Table and a file database give the rows that hold a word of the
 *    message, and name the tool for the rest;
 *  - a file set private (indexing metadata) after its database was built
 *    gives no rows, and the search goes on to the next item;
 *  - a file with no database is passed over;
 *  - a message with no word that picks rows reads nothing.
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test packages/runtime/src/agent/conversation/item-rows.db.test.ts
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tableDocFromGrid } from '@mantle/content-core/table-model';
import { asSuperuser } from '@mantle/db/test-support';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

describe.skipIf(!URL)('the rows of a Table or a file database in the context', () => {
  type Db = typeof import('@mantle/db');
  let m: Db;
  let admin: Parameters<Db['ensureViewerRoles']>[0];
  let rows: typeof import('./item-rows');
  const owner = randomUUID();
  const tag = owner.slice(0, 8);
  const root = mkdtempSync(path.join(tmpdir(), 'item-rows-db-'));
  const ids = { table: '', lines: randomUUID(), hidden: randomUUID(), plain: randomUUID() };

  /** A file row with a database built from `rows`, as a reader's output is. */
  async function fileWithDatabase(id: string, title: string, data: Record<string, unknown>) {
    const bytes = Buffer.from(`made-up ${id}`);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    await admin`insert into nodes (id, owner_id, type, title, path, data) values
      (${id}, ${owner}, 'file', ${title}, 'files',
       ${JSON.stringify({ filename: title, sha256 })}::jsonb)`;
    const { buildFileDatabase } = await import('@mantle/content/file-database');
    const built = await buildFileDatabase({
      fileId: id,
      ownerId: owner,
      sha256,
      bytes,
      filename: title,
      parsed: {
        kind: 'sheets',
        sheets: [
          {
            name: 'Lines',
            columns: [
              { name: 'Line number', type: 'text' },
              { name: 'Heat traced', type: 'text' },
            ],
            rows: [
              ['6-HC-2301-014', 'no'],
              ['8-DS-2305-010', 'yes'],
            ],
          },
        ],
      },
    });
    expect(built.status).toBe('built');
    // Set private after the build, as a person does by hand: the database
    // stays on disk, and only the file-rows wall keeps its rows out.
    if (Object.keys(data).length > 0) {
      await admin`update nodes set data = data || ${JSON.stringify(data)}::jsonb where id = ${id}`;
    }
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    process.env.TABLE_DB_DIR = path.join(root, 'tables');
    process.env.MANTLE_FILES_ROOT = path.join(root, 'files');
    mkdirSync(process.env.TABLE_DB_DIR, { recursive: true });
    mkdirSync(process.env.MANTLE_FILES_ROOT, { recursive: true });
    m = await import('@mantle/db');
    admin = (m.systemDb as unknown as { $client: typeof admin }).$client;
    rows = await import('./item-rows');
    await asSuperuser()`insert into auth.users (id, email, password_hash, role) values
      (${owner}, ${`ir-${tag}@example.invalid`}, 'x', 'admin')`;
    await admin`insert into spaces (id, kind, login_id) values (${owner}, 'brain', ${owner})`;
    const { createTable } = await import('@mantle/content');
    const grid = tableDocFromGrid({
      columns: [
        { name: 'Tag', type: 'text' },
        { name: 'Seal arrangement', type: 'text' },
      ],
      rows: [
        ['P-101', 'single'],
        ['P-101A', 'dual pressurised'],
        ['P-102A', 'single'],
      ],
    });
    ids.table = (
      await createTable(owner, { title: `${tag} equipment`, tabs: [{ ...grid, name: 'Sheet1' }] })
    ).id;
    await fileWithDatabase(ids.lines, `${tag} line list.csv`, {});
    await fileWithDatabase(ids.hidden, `${tag} private list.csv`, { indexing: 'metadata' });
    await admin`insert into nodes (id, owner_id, type, title, path, data) values
      (${ids.plain}, ${owner}, 'file', ${`${tag} notes.docx`}, 'files', '{}'::jsonb)`;
  }, 120_000);

  afterAll(async () => {
    if (admin) {
      await admin`delete from nodes where owner_id = ${owner}`;
      await admin`delete from spaces where login_id = ${owner}`;
      await asSuperuser()`delete from auth.users where id = ${owner}`;
      await m.closeDb();
    }
    rmSync(root, { recursive: true, force: true });
  });

  it('a Table gives the rows that hold a word of the message, best first', async () => {
    const out = await rows.itemRowsFor(owner, [ids.table], 'Which pump has a dual seal?');
    expect(out?.nodeId).toBe(ids.table);
    const lines = out!.text.split('\n');
    expect(lines[0]).toContain('query it with table_sql');
    // "seal" is in a column name, so every row is picked; "dual" puts P-101A first.
    expect(lines.slice(3)).toEqual([
      'P-101A | dual pressurised',
      'P-101 | single',
      'P-102A | single',
    ]);
  });

  it('a file database gives its rows through file_sql', async () => {
    const out = await rows.itemRowsFor(owner, [ids.lines], 'Is 8-DS-2305-010 heat traced?');
    expect(out?.nodeId).toBe(ids.lines);
    expect(out!.text).toContain('query it with file_sql');
    expect(out!.text).toContain('8-DS-2305-010 | yes');
  });

  it('a private file gives no rows, and the next item is read', async () => {
    const question = 'Which lines are heat traced? And the seal of P-101A?';
    expect(await rows.itemRowsFor(owner, [ids.hidden], question)).toBeNull();
    const out = await rows.itemRowsFor(owner, [ids.hidden, ids.table], question);
    expect(out?.nodeId).toBe(ids.table);
    expect(out!.text).not.toContain('8-DS-2305-010');
  });

  it('a file with no database is passed over', async () => {
    const out = await rows.itemRowsFor(owner, [ids.plain, ids.lines], 'heat traced lines');
    expect(out?.nodeId).toBe(ids.lines);
  });

  it('reads nothing for a message with no word that picks rows', async () => {
    expect(await rows.itemRowsFor(owner, [ids.table, ids.lines], 'What does it do?')).toBeNull();
  });
});
