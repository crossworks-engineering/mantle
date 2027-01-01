import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { addNewCells } from './baseline-add';

const dir = mkdtempSync(join(tmpdir(), 'baseline-add-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const DAY = new Date('2027-01-01T10:00:00Z');
const HELD = ['# recorded on main', 'POST /api/a owner valid => 200 ok', ''].join('\n');

describe('addNewCells', () => {
  it('adds only the cells the file does not hold, under one dated line', () => {
    const file = join(dir, 'adds.txt');
    writeFileSync(file, HELD);
    const before = new Map([['POST /api/a owner valid', '200 ok']]);
    const now = new Map([
      ['POST /api/a owner valid', '200 ok'],
      ['PUT /api/kb owner valid', '400 no'],
      ['PUT /api/kb owner empty', '400 no'],
      ['POST /api/kb/:id owner valid', '404 none'],
    ]);
    expect(addNewCells(file, before, now, DAY)).toBe(3);
    expect(readFileSync(file, 'utf8')).toBe(
      [
        '# recorded on main',
        'POST /api/a owner valid => 200 ok',
        "# 2027-01-01 (bun run pins:update; say here what added them): PUT /api/kb, POST /api/kb/:id had no cell on main; these are the branch's own answers",
        'PUT /api/kb owner valid => 400 no',
        'PUT /api/kb owner empty => 400 no',
        'POST /api/kb/:id owner valid => 404 none',
        '',
      ].join('\n'),
    );
    expect([...before.keys()]).toEqual([...now.keys()]);
    // A second run finds nothing to add.
    expect(addNewCells(file, before, now, DAY)).toBe(0);
  });

  it('leaves a held cell as recorded when its answer changed', () => {
    const file = join(dir, 'holds.txt');
    writeFileSync(file, HELD);
    const before = new Map([['POST /api/a owner valid', '200 ok']]);
    expect(addNewCells(file, before, new Map([['POST /api/a owner valid', '500 no']]), DAY)).toBe(
      0,
    );
    expect(readFileSync(file, 'utf8')).toBe(HELD);
    expect(before.get('POST /api/a owner valid')).toBe('200 ok');
  });

  it('starts on a new line when the file does not end with one', () => {
    const file = join(dir, 'no-newline.txt');
    writeFileSync(file, 'POST /api/a owner valid => 200 ok');
    addNewCells(file, new Map(), new Map([['GET /api/b none', '401']]), DAY);
    expect(readFileSync(file, 'utf8').split('\n')).toHaveLength(4);
  });
});
