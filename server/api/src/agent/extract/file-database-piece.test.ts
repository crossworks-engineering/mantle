import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ abs: null as string | null }));
vi.mock('@mantle/files', () => ({ fileDbSqlitePath: async () => h.abs }));

import { writeDocFile } from '@mantle/tabledb/write';
import { FILE_DATABASE_HEADING, fileDatabasePiece } from './file-database-piece';

const dir = mkdtempSync(path.join(tmpdir(), 'file-db-piece-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const NODE = '5b1e7c1a-2f37-4c0e-9d57-0a4b6f3c2d10';
const file = { id: NODE, type: 'file', title: 'pump-list.xlsx', data: { sha256: 'a'.repeat(64) } };

function database(name: string, description?: string): string {
  const abs = path.join(dir, `${name}.sqlite`);
  writeDocFile(
    abs,
    {
      columns: [
        { id: 'c-tag', name: 'Tag', type: 'text' },
        { id: 'c-seal', name: 'Seal type', type: 'text' },
      ],
      rows: [{ id: 'r1', cells: { 'c-tag': 'P-0001', 'c-seal': 'duplex' } }],
    },
    {
      nodeId: NODE,
      ownerId: 'owner-1',
      tabName: 'Pumps',
      ...(description ? { extraMeta: { description } } : {}),
    },
  );
  return abs;
}

describe('fileDatabasePiece', () => {
  it("describes the file's database: tabs, columns, the query tool and its description", async () => {
    h.abs = database('with', 'One row for each pump of the unit.');
    const piece = await fileDatabasePiece(file);
    expect(piece?.headingPath).toBe(FILE_DATABASE_HEADING);
    expect(piece?.text).toContain('# pump-list.xlsx — file database');
    expect(piece?.text).toContain(`File id: ${NODE}`);
    expect(piece?.text).toContain('> One row for each pump of the unit.');
    expect(piece?.text).toContain('Pumps (1 rows × 2 cols)');
    expect(piece?.text).toContain('Columns: Tag (text), Seal type (text).');
    expect(piece?.text).toContain('Query with file_sql');
    expect(piece?.text).not.toContain('table_sql');
  });

  it('works with no description in the database', async () => {
    h.abs = database('plain');
    const piece = await fileDatabasePiece(file);
    expect(piece?.text).toContain('Columns: Tag (text), Seal type (text).');
    expect(piece?.text).not.toContain('> ');
  });

  it('is nothing for a file with no database, a database that cannot be read, or another kind', async () => {
    h.abs = null;
    expect(await fileDatabasePiece(file)).toBeNull();
    h.abs = path.join(dir, 'missing.sqlite');
    expect(await fileDatabasePiece(file)).toBeNull();
    h.abs = database('page');
    expect(await fileDatabasePiece({ ...file, type: 'page' })).toBeNull();
  });
});
