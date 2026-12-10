/**
 * The golden compare of the move of `sheet` (docs/pipelines.md, "The
 * same-result proof of a move"). The golden files in
 * packages/files/src/pipelines/pkg/sheet/golden/ were written by the OLD path
 * (the adapter in file-database.ts: the parser's grid job for a workbook, the
 * brain's own read for a CSV) before the move, in their own commits. Here the
 * step runs in this process, its result is mapped as readSheets maps it, and
 * it must give the same golden text and the same stamp. A golden file is
 * never changed to make this pass.
 *
 * The edges, stated:
 * - The files the old path called unreadable (a legacy file that cannot be
 *   converted, a CSV with a stray quote, a legacy workbook under .csv): the
 *   step throws, and the parser job fails with
 *   `failed`, which is a verdict at once, so parseFileSheets gives the same
 *   word `unreadable` on the first read (the end-to-end case in
 *   ./pipeline-runner.test.ts). Before, the CSV's word came from
 *   DelimitedReadError in this process; now it comes from the job.
 * - bad-date.xlsx: a change of behaviour on purpose, not a move (v0.803.13,
 *   owner's word 2026-12-03). The old path called it unreadable: one date
 *   cell that is no date failed the whole workbook. Now that cell reads as
 *   empty and the rest of the workbook is read. Its golden file was written
 *   again from the new read in that fix's own commit.
 * - over-cap.csv: it was refused whole (`too-large`, the core's early cap).
 *   Now the step reads it in part (the ingest program): the first rows
 *   to the read budget or the import ceiling, and the cut in its write. So
 *   it has no golden file: its case says the head and the cut.
 * - sheets.xlsx: its sheet Merged is a form (a merged cell), so since 1.1.0
 *   (2026-12-09) the read adds the tab Cells, last. The golden file was
 *   written again from the new read in that change's own commit: the tabs
 *   of the sheets are the same, the tab Cells is new.
 * - html-page.xls: a made-up web page saved with an .xls name (an "export
 *   to Excel" of a web tool). The old path called it unreadable (no
 *   workbook to convert). Since 1.1.1 (2026-12-10) its tables' rows are one
 *   tab. A new fixture, its golden file written from the new read in that
 *   change's own commit.
 * - macro.xlsm: `.xlsm` is not in the reader's match list, so no upload
 *   reaches the reader with it, before or after. Its golden file is the old
 *   adapter's code on its bytes, and the step is given the extension `xlsm`.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { readerFor, BUILTIN_PIPELINES, PIPELINE_API, pipelineStampOf } from '@mantle/files';
import { PIPELINE_PACKAGES } from '@mantle/files/pipelines/pkg';
import { inProcessStepJob } from '@mantle/files/pipelines/test-job';
import { parsedFileOfRun, type ParsedFile } from './file-database';
import { goldenOf } from './pipeline-golden';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(HERE, '..', '..', 'files', 'src', 'pipelines', 'pkg', 'sheet');
const FIXTURES = readdirSync(path.join(PKG, 'fixtures'))
  .filter((n) => !n.startsWith('.'))
  .sort();
const SHEET = readerFor(BUILTIN_PIPELINES, 'xlsx')!;
const dir = mkdtempSync(path.join(os.tmpdir(), 'sheet-golden-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const extOf = (name: string) => name.slice(name.lastIndexOf('.') + 1);
const fixture = (name: string) => readFileSync(path.join(PKG, 'fixtures', name));
const golden = (name: string) =>
  JSON.parse(readFileSync(path.join(PKG, 'golden', `${name}.json`), 'utf8')) as unknown;

/** The old path's verdicts on the document: the step throws for these. */
const UNREADABLE = ['broken.xls', 'stray-quote.csv', 'xls-bytes.csv'];

/** The step in this process, its result mapped as readSheets maps it. */
async function readInProcess(name: string): Promise<ParsedFile> {
  const bytes = fixture(name);
  const { step } = await PIPELINE_PACKAGES.sheet!();
  const result = await step(
    {
      api: PIPELINE_API,
      step: 1,
      options: {},
      file: { name, ext: extOf(name), size: bytes.length, sha256: 'x' },
    },
    inProcessStepJob(bytes, dir),
  );
  const write = result.calls?.find((c) => c.call === 'tool');
  return parsedFileOfRun(SHEET, {
    status: result.status,
    ...(write ? { write: write.input as never } : {}),
  });
}

describe('sheet: the step gives what the old path gave', () => {
  it('the fixed set is the twenty-three made-up files, and sheet is a package', () => {
    expect(FIXTURES).toEqual([
      'bad-date.xlsx',
      'bom.csv',
      'broken.xls',
      'comma.csv',
      'empty.csv',
      'header-only.csv',
      'html-page.xls',
      'large.xlsx',
      'legacy.xls',
      'macro.xlsm',
      'odd-numbers.csv',
      'odd-numbers.xlsx',
      'only-empty.xlsx',
      'over-cap.csv',
      'png-bytes.xlsx',
      'quoted.csv',
      'semicolon.csv',
      'sheets.xlsx',
      'stray-quote.csv',
      'tabs.csv',
      'typed.xlsx',
      'xls-bytes.csv',
      'zip-not-workbook.csv',
    ]);
    for (const ext of ['xlsx', 'xls', 'csv']) {
      expect(readerFor(BUILTIN_PIPELINES, ext)).toMatchObject({
        id: 'sheet',
        runtime: 'bun',
        entry: 'step.ts',
      });
    }
    expect(readerFor(BUILTIN_PIPELINES, 'xlsm')).toBeNull();
    expect(SHEET.needs.timeMs).toBe(240_000);
  });

  for (const name of FIXTURES.filter((n) => !UNREADABLE.includes(n) && n !== 'over-cap.csv')) {
    it(`${name}: the same tabs, their order and names, columns, types and rows`, async () => {
      expect(JSON.parse(goldenOf(await readInProcess(name)))).toEqual(golden(name));
    });
  }

  for (const name of UNREADABLE) {
    it(`${name}: the old word was unreadable, and the step throws (a failed job)`, async () => {
      expect(golden(name)).toEqual({ kind: 'none', word: 'unreadable' });
      await expect(readInProcess(name)).rejects.toThrow();
    });
  }

  it('over-cap.csv past the read budget: the head of the file, and the cut', async () => {
    vi.stubEnv('MANTLE_FILE_DB_CSV_MAX_MB', '0.25');
    const parsed = await readInProcess('over-cap.csv');
    if (parsed.kind !== 'sheets') throw new Error('no sheets');
    const cut = parsed.readCuts?.database_size;
    expect(cut).toMatchObject({ what: 'rows', total: 15_996, limit: 262_144 });
    expect(cut!.read).toBeGreaterThan(1_000);
    expect(cut!.read).toBeLessThan(15_996);
    // The header is one of the rows kept; the rows are the first ones.
    expect(parsed.sheets[0]!.rows).toHaveLength(cut!.read - 1);
    expect(parsed.sheets[0]!.rows[0]).toEqual(['T-1', 'Area 1', 13.5]);
    expect(parsed.sheets[0]!.columns.map((c) => c.name)).toEqual(['Tag', 'Area', 'Reading']);
  });

  it('over-cap.csv past the import ceiling: the first rows to it, and the cut', async () => {
    vi.stubEnv('TABLE_IMPORT_MAX_ROWS', '100');
    const parsed = await readInProcess('over-cap.csv');
    if (parsed.kind !== 'sheets') throw new Error('no sheets');
    expect(parsed.readCuts).toEqual({
      database_rows: { what: 'rows', read: 100, total: 15_996, limit: 100 },
    });
    expect(parsed.sheets[0]!.rows).toHaveLength(99);
  });

  it('a file within both says no cut', async () => {
    const parsed = await readInProcess('over-cap.csv');
    expect(parsed).toMatchObject({ kind: 'sheets' });
    expect((parsed as { readCuts?: unknown }).readCuts).toBeUndefined();
  });

  it('the stamp: the id, and the version 1.1.1 of the HTML page as .xls', async () => {
    const parsed = await readInProcess('sheets.xlsx');
    if (parsed.kind !== 'sheets') throw new Error('no sheets');
    expect(
      pipelineStampOf(
        SHEET,
        parsed.sheets.map((s) => ({ name: s.name, columns: s.columns.map((c) => c.name) })),
      ),
    ).toEqual({
      pipeline_id: 'sheet',
      pipeline_version: '1.1.1',
      pipeline_api: '1',
      shapes: '',
    });
  });
});
