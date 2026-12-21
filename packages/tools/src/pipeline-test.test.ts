/**
 * The test of one pipeline on one file (docs/pipelines.md, "Test on one
 * file"): testPipeline and `pipeline_test`. On a temporary files root with
 * made-up files and databases; the file row, its bytes and the state of a
 * pipeline are stand-ins, so no Postgres. The parser is a stubbed fetch.
 *
 * The check it holds: a test calls no writer. Every writer of a file's
 * database (the whole write and the patch, in @mantle/tabledb/write and in
 * the table broker; the word of a file) and the writer of the state are
 * spies that throw, and the database folder is the same after a test.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureWorkbookDoc, tableDocFromGrid } from '@mantle/content-core/table-model';
import { inProcessPipelineFetch, pipelineRunAnswer } from '@mantle/files/pipelines/test-job';
import type { ToolHandlerContext } from './types';

// The drawing readers and tools are Enterprise Edition code (switch `cad`,
// LICENSE-EE.md): on for this file, before any module reads the switch.
vi.hoisted(() => {
  process.env.MANTLE_EDITION_FEATURES = 'cad=on';
});

type Row = { id: string; path: string; title: string; data: Record<string, unknown> };
const h = vi.hoisted(() => ({
  rows: new Map<string, Row>(),
  bytes: new Map<string, Buffer>(),
  saved: {} as Record<string, unknown>,
  writes: [] as string[],
  /** The files file_sql refuses as private (a stand-in of fileDataRefusal). */
  private: new Set<string>(),
}));
const wrote = (name: string) => () => {
  h.writes.push(name);
  throw new Error(`a test called the writer ${name}`);
};

vi.mock('@mantle/tabledb/write', async (importOriginal) => {
  const real = await importOriginal<typeof import('@mantle/tabledb/write')>();
  return {
    ...real,
    writeDocFile: vi.fn(wrote('writeDocFile')),
    patchDocFile: vi.fn(wrote('patchDocFile')),
  };
});
vi.mock('@mantle/content/table-broker', async (importOriginal) => {
  const real = await importOriginal<typeof import('@mantle/content/table-broker')>();
  return {
    ...real,
    writeFileDatabaseDoc: vi.fn(wrote('writeFileDatabaseDoc')),
    patchFileDatabaseDoc: vi.fn(wrote('patchFileDatabaseDoc')),
  };
});
vi.mock('@mantle/files', async (importOriginal) => {
  const real = await importOriginal<typeof import('@mantle/files')>();
  return {
    ...real,
    writeFileDbNone: vi.fn(wrote('writeFileDbNone')),
    fileDataRow: vi.fn(async (_owner: string, id: string) => h.rows.get(id) ?? null),
    fileDataRefusal: vi.fn(async (_owner: string, row: Row) =>
      h.private.has(row.id) ? { code: 'private', message: 'This file is set to stay out.' } : null,
    ),
    readFileNodeBytes: vi.fn(async (row: Row) =>
      h.bytes.has(row.id)
        ? { bytes: h.bytes.get(row.id)!, filename: row.title, ext: '', mime: '' }
        : null,
    ),
  };
});
vi.mock('@mantle/content/pipeline-state', async () => {
  const f = await import('@mantle/files');
  return {
    // No own pipeline on this box (the registry's one read of them).
    ownManifests: async () => [],
    pipelineStateOf: vi.fn(async (_owner: string, m: import('@mantle/files').PipelineManifest) => {
      const options = f.effectiveOptions(m, h.saved);
      return {
        // A state with an off list: a test does not read it (below).
        offIn: ['00000000-0000-4000-8000-00000000aaaa'],
        options,
        optionsHash: f.optionsHash(m, options),
      };
    }),
    setPipelineState: vi.fn(wrote('setPipelineState')),
  };
});
// The spy on the one read: a test passes no decider, so no model call can start.
vi.mock('@mantle/content/file-database', async (importOriginal) => {
  const real = await importOriginal<typeof import('@mantle/content/file-database')>();
  return { ...real, parseFileSheets: vi.fn(real.parseFileSheets) };
});

// The spy on an Agent's one step: its made-up answer stands in for the
// parser job, and the count shows it ran one time.
vi.mock('@mantle/content/pipeline-runner', async (importOriginal) => {
  const real = await importOriginal<typeof import('@mantle/content/pipeline-runner')>();
  return { ...real, agentStep: vi.fn(real.agentStep) };
});

const { BUILTIN_PIPELINES, asksMaxOf, fileDbPaths, fileDbsDir, isAgent } =
  await import('@mantle/files');
const { parseFileSheets } = await import('@mantle/content/file-database');
const { agentStep } = await import('@mantle/content/pipeline-runner');
const realWrite =
  await vi.importActual<typeof import('@mantle/tabledb/write')>('@mantle/tabledb/write');
const {
  testPipeline,
  pipeline_test,
  PIPELINE_TEST_CELL_MAX,
  PIPELINE_TEST_COLUMNS_MAX,
  PIPELINE_TEST_NAME_MAX,
  PIPELINE_TEST_TABS_MAX,
} = await import('./pipeline-test');

const OWNER = '00000000-0000-4000-8000-000000000000';
const id = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const sha = (c: string) => c.repeat(64);

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'mantle-pipeline-test-'));
  vi.stubEnv('MANTLE_FILES_ROOT', root);
  mkdirSync(fileDbsDir(), { recursive: true });
  h.rows.clear();
  h.bytes.clear();
  h.saved = {};
  h.writes = [];
  h.private.clear();
  vi.mocked(parseFileSheets).mockClear();
  vi.mocked(agentStep).mockClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

/** A file row, with its bytes. */
function file(n: number, filename: string, c: string, bytes?: Buffer) {
  h.rows.set(id(n), {
    id: id(n),
    path: 'files',
    title: filename,
    data: { filename, sha256: sha(c) },
  });
  if (bytes) h.bytes.set(id(n), bytes);
}

/** The database of file `n` at its bytes, with these tabs. Written with the
 *  real writer, before any test runs. */
function database(
  n: number,
  c: string,
  tabs: { name: string; columns: string[]; rows: unknown[][] }[],
) {
  realWrite.writeDocFile(
    fileDbPaths(id(n), sha(c))!.sqlite,
    ensureWorkbookDoc({
      tabs: tabs.map((t) => ({
        ...tableDocFromGrid({
          columns: t.columns.map((name) => ({ name, type: 'text' })),
          rows: t.rows as (string | null)[][],
        }),
        name: t.name,
      })),
    }),
    { nodeId: id(n), ownerId: OWNER },
  );
}

/** The database folder: each file and a hash of its bytes. SQLite's own
 *  side files of a read (-shm, -wal) are left out: a read only open makes
 *  them, as file_sql's does, and the database's bytes stay the same. */
const dbFolder = () =>
  readdirSync(fileDbsDir())
    .filter((name) => !/-(shm|wal)$/.test(name))
    .sort()
    .map((name) => [
      name,
      createHash('sha256')
        .update(readFileSync(path.join(fileDbsDir(), name)))
        .digest('hex'),
    ]);

/** Every parser job answers `res(url, init)`. */
function stubParserWith(res: (url: unknown, init?: RequestInit) => Promise<Response>) {
  vi.stubEnv('PARSER_URL', 'http://parser.test:8095');
  const calls = vi.fn(res);
  vi.stubGlobal('fetch', calls);
  return calls;
}

/** Every parser job answers `res()`. */
function stubParser(res: () => Response) {
  vi.stubEnv('PARSER_URL', 'http://parser.test:8095');
  const calls = vi.fn(async () => res());
  vi.stubGlobal('fetch', calls);
  return calls;
}

const ok = async (...args: Parameters<typeof testPipeline>) => {
  const res = await testPipeline(...args);
  if (!res.ok) throw new Error(res.error);
  return res.result;
};

describe('testPipeline: a reader', () => {
  it('a CSV: its tab with the first 5 rows, each cell cut; nothing is written', async () => {
    const long = 'x'.repeat(PIPELINE_TEST_CELL_MAX + 50);
    const csv = ['tag,note', ...Array.from({ length: 8 }, (_, i) => `P-10${i},${long}`)].join('\n');
    file(1, 'list.csv', 'a', Buffer.from(csv));
    // A CSV is the package `sheet`: its parser job runs in this process.
    vi.stubEnv('PARSER_URL', 'http://parser.test:8095');
    vi.stubGlobal('fetch', inProcessPipelineFetch());
    const before = dbFolder();
    const r = await ok(OWNER, 'sheet', { fileId: id(1) });
    expect(r).toMatchObject({
      status: 'ok',
      pipeline: 'sheet',
      version: BUILTIN_PIPELINES.find((p) => p.id === 'sheet')!.version,
      writes: ['file_tabs_write'],
      word: null,
      warnings: [],
    });
    expect(r.tabs).toHaveLength(1);
    expect(r.tabs[0]).toMatchObject({ rows: 8, columns: ['tag', 'note'] });
    expect(r.tabs[0]!.first).toHaveLength(5);
    expect(r.tabs[0]!.first[0]).toEqual(['P-100', 'x'.repeat(PIPELINE_TEST_CELL_MAX)]);
    // Nothing in the database folder, and no writer was called.
    expect(dbFolder()).toEqual(before);
    expect(h.writes).toEqual([]);
  });

  it('a private file is not_mine with the word of its refusal, and nothing of it is parsed', async () => {
    file(5, 'kept-out.csv', 'e', Buffer.from('tag\nP-101\n'));
    h.private.add(id(5));
    const r = await ok(OWNER, 'sheet', { fileId: id(5) });
    expect(r).toMatchObject({ status: 'not_mine', tabs: [], writes: [], word: 'private' });
    expect(parseFileSheets).not.toHaveBeenCalled();
  });

  it('a wide book is bounded: 20 tabs, 100 columns a tab, names cut, one warning each', async () => {
    const long = 'n'.repeat(PIPELINE_TEST_NAME_MAX + 30);
    const sheets = Array.from({ length: PIPELINE_TEST_TABS_MAX + 5 }, (_, i) => ({
      name: `Tab ${i}`,
      columns: Array.from({ length: PIPELINE_TEST_COLUMNS_MAX + 20 }, (_, c) => ({
        name: c === 0 ? long : `c${c}`,
        type: 'text' as const,
      })),
      rows: [Array.from({ length: PIPELINE_TEST_COLUMNS_MAX + 20 }, (_, c) => `v${c}`)],
    }));
    vi.mocked(parseFileSheets).mockResolvedValueOnce({ kind: 'sheets', sheets });
    file(6, 'wide.xlsx', 'f', Buffer.from('made up'));
    const r = await ok(OWNER, 'sheet', { fileId: id(6) });
    expect(r.status).toBe('ok');
    expect(r.tabs).toHaveLength(PIPELINE_TEST_TABS_MAX);
    for (const t of r.tabs) {
      expect(t.columns).toHaveLength(PIPELINE_TEST_COLUMNS_MAX);
      expect(t.first[0]).toHaveLength(PIPELINE_TEST_COLUMNS_MAX);
    }
    expect(r.tabs[0]!.columns[0]).toBe(long.slice(0, PIPELINE_TEST_NAME_MAX));
    expect(r.warnings).toEqual([
      `Only the first ${PIPELINE_TEST_TABS_MAX} of ${PIPELINE_TEST_TABS_MAX + 5} tabs are shown.`,
      `Only the first ${PIPELINE_TEST_COLUMNS_MAX} columns of a tab are shown.`,
    ]);
  });

  it('an XML that is not a plan is not_mine', async () => {
    // The core's root check on the bytes in hand answers it: no parser job.
    const calls = stubParser(() => Response.json({}));
    file(2, 'notes.xml', 'b', Buffer.from('<?xml version="1.0"?><notes><n>hi</n></notes>'));
    const r = await ok(OWNER, 'plan-mspdi', { fileId: id(2) });
    expect(calls).not.toHaveBeenCalled();
    expect(r).toMatchObject({ status: 'not_mine', tabs: [], writes: [], word: null });
    expect(h.writes).toEqual([]);
  });

  it('a file of an extension the pipeline does not read is not_mine with no-match, and reads no bytes', async () => {
    file(3, 'list.csv', 'c', Buffer.from('a\n1\n'));
    const r = await ok(OWNER, 'drawing-cad', { fileId: id(3) });
    expect(r).toMatchObject({ status: 'not_mine', word: 'no-match' });
    expect(parseFileSheets).not.toHaveBeenCalled();
  });

  it('a PDF the rules leave unsure gives unsure, and passes no decider', async () => {
    // The made-up unsure fixture of the PDF set, read by the real steps of
    // pdf-router and drawing-pdf run in this process.
    vi.stubEnv('PARSER_URL', 'http://parser.test:8095');
    vi.stubGlobal('fetch', vi.fn(inProcessPipelineFetch()));
    const unsure = readFileSync(
      path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        '..',
        '..',
        'files',
        'src',
        'pipelines',
        'pkg',
        'ee',
        'drawing-pdf',
        'fixtures',
        'unsure-vector.pdf',
      ),
    );
    file(4, 'sheet.pdf', 'd', unsure);
    const r = await ok(OWNER, 'drawing-pdf', { fileId: id(4) });
    expect(r.status).toBe('unsure');
    expect(r.tabs.map((t) => t.name)).toContain('File');
    expect(r.shapes).toContain('pdf-file-v1');
    // The one read, with no decider: no model call can start.
    expect(parseFileSheets).toHaveBeenCalledTimes(1);
    expect(vi.mocked(parseFileSheets).mock.calls[0]![2]).not.toHaveProperty('pdfKind');
    // A test is no real read: the PDF router's run is not counted.
    expect(vi.mocked(parseFileSheets).mock.calls[0]![2]).not.toHaveProperty('count');
    expect(h.writes).toEqual([]);
  });

  it('a busy parser gives busy, asked once as an interactive call', async () => {
    const calls = stubParser(() =>
      Response.json({ ok: false, error: { code: 'busy', message: 'busy' } }, { status: 429 }),
    );
    file(5, 'plan.pdf', 'e', Buffer.from(randomUUID()));
    const r = await ok(OWNER, 'drawing-pdf', { fileId: id(5) });
    expect(r).toMatchObject({ status: 'busy', tabs: [], word: null });
    // A person waits: no busy retries.
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it('bytes that cannot be read are failed, with the word unreadable', async () => {
    file(6, 'gone.csv', 'f');
    expect(await ok(OWNER, 'sheet', { fileId: id(6) })).toMatchObject({
      status: 'failed',
      word: 'unreadable',
    });
  });
});

describe('testPipeline: an after pipeline', () => {
  // The package site-tags runs in a pipelineRun job: here its real step in
  // this process (pipelineRunAnswer). A file it does not match costs none.
  let jobs: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    jobs = stubParserWith((_url, init) => pipelineRunAnswer(init));
  });
  const TEXTS = {
    name: 'Texts',
    columns: ['Text', 'Layer'],
    rows: [
      ['EA-101 FIC-201', 'TAGS'],
      ['NOTE-1', 'TAGS'],
    ],
  };

  it('Site tags on a made-up drawing, with unsaved options over the saved ones; nothing is written', async () => {
    file(7, 'unit.dwg', '7');
    database(7, '7', [TEXTS]);
    const before = dbFolder();
    const plain = await ok(OWNER, 'site-tags', { fileId: id(7) });
    expect(plain.status).toBe('ok');
    expect(plain.tabs.map((t) => t.name)).toEqual(['Site tags']);
    const typeOf = (r: typeof plain, tag: string) => {
      const t = r.tabs[0]!;
      const row = t.first.find((x) => x[t.columns.indexOf('Tag')] === tag);
      return row?.[t.columns.indexOf('Type')];
    };
    expect(typeOf(plain, 'EA-101')).toBe('instrument');
    // Saved: one option. Tried: another, over it. The saved one stays.
    h.saved = { not_tags: ['FIC'] };
    const tried = await ok(OWNER, 'site-tags', {
      fileId: id(7),
      options: { equipment_types: ['EA'] },
    });
    expect(typeOf(tried, 'EA-101')).toBe('equipment');
    expect(typeOf(tried, 'FIC-201')).toBeUndefined();
    expect(tried.writes).toEqual(['file_tabs_write']);
    expect(dbFolder()).toEqual(before);
    expect(h.writes).toEqual([]);
    expect(jobs).toHaveBeenCalledTimes(2);
  });

  it('a busy parser is busy, a failed job is failed with its code; nothing is written', async () => {
    file(7, 'unit.dwg', '7');
    database(7, '7', [TEXTS]);
    const before = dbFolder();
    stubParser(() => Response.json({ ok: false, error: { code: 'busy' } }, { status: 429 }));
    expect(await ok(OWNER, 'site-tags', { fileId: id(7) })).toMatchObject({ status: 'busy' });
    stubParser(() => Response.json({ ok: false, error: { code: 'failed' } }, { status: 500 }));
    expect(await ok(OWNER, 'site-tags', { fileId: id(7) })).toMatchObject({
      status: 'failed',
      warnings: ['The parser answered failed.'],
    });
    expect(dbFolder()).toEqual(before);
    expect(h.writes).toEqual([]);
  });

  it('no database is not_mine with no-database; a database without the shape is no-match', async () => {
    file(8, 'none.dwg', '8');
    expect(await ok(OWNER, 'site-tags', { fileId: id(8) })).toMatchObject({
      status: 'not_mine',
      word: 'no-database',
    });
    file(9, 'other.dwg', '9');
    database(9, '9', [{ name: 'Layers', columns: ['Layer'], rows: [['0']] }]);
    expect(await ok(OWNER, 'site-tags', { fileId: id(9) })).toMatchObject({
      status: 'not_mine',
      word: 'no-match',
    });
    // A spreadsheet with a Texts tab: its extension is not in the list.
    file(1, 'texts.xlsx', '0');
    database(1, '0', [TEXTS]);
    expect(await ok(OWNER, 'site-tags', { fileId: id(1) })).toMatchObject({ word: 'no-match' });
    expect(jobs).not.toHaveBeenCalled();
  });
});

describe('testPipeline: an Agent', () => {
  // The first built-in Agent, by its role: the test names no id.
  const AGENT = BUILTIN_PIPELINES.find(isAgent)!;
  const EXT = AGENT.match.ext[0]!;
  const png = (more: string) =>
    Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(more)]);
  const FIELDS = [{ name: 'Line number', hint: 'as written' }, { name: 'Revision' }];
  const ask = (key: string, picture: string) => ({
    call: 'worker' as const,
    worker: 'vision',
    key,
    input: { picture, fields: FIELDS },
  });
  /** The answer of the Agent's one step: these asks, with two pictures. */
  const stepGives = (asks: ReturnType<typeof ask>[]) =>
    vi.mocked(agentStep).mockResolvedValueOnce({
      status: 'ok',
      asks: asks as Awaited<ReturnType<typeof agentStep>>['asks'],
      pictures: new Map([
        ['p1', png('one')],
        ['p2', png('the second')],
      ]),
      warnings: ['One sheet was read.'],
    });
  const SHEETS = { name: 'Sheets', columns: ['Sheet'], rows: [['1']] };

  it('runs its one step and shows each ask: no model is asked, and nothing is written', async () => {
    file(6, `iso.${EXT}`, '6', Buffer.from('made-up bytes'));
    database(6, '6', [SHEETS]);
    // Any call out of the process, a model's too, would be seen here.
    const net = vi.fn();
    vi.stubGlobal('fetch', net);
    stepGives([ask('title', 'p1'), ask('revisions', 'p2')]);
    const before = dbFolder();
    const r = await ok(OWNER, AGENT.id, { fileId: id(6) });
    expect(r).toMatchObject({
      status: 'ok',
      pipeline: AGENT.id,
      tabs: [],
      writes: [],
      word: null,
      warnings: ['One sheet was read.'],
    });
    expect(r.asks).toEqual([
      {
        key: 'title',
        worker: 'vision',
        fields: ['Line number', 'Revision'],
        bytes: png('one').length,
        mime: 'image/png',
      },
      {
        key: 'revisions',
        worker: 'vision',
        fields: ['Line number', 'Revision'],
        bytes: png('the second').length,
        mime: 'image/png',
      },
    ]);
    expect(agentStep).toHaveBeenCalledTimes(1);
    expect(net).not.toHaveBeenCalled();
    expect(dbFolder()).toEqual(before);
    expect(h.writes).toEqual([]);
  });

  it('asks that break a rule are failed with the reason, as a real run would ask nothing', async () => {
    file(6, `iso.${EXT}`, '6', Buffer.from('made-up bytes'));
    database(6, '6', [SHEETS]);
    // One ask more than the manifest allows for a file.
    const cap = asksMaxOf(AGENT);
    stepGives(Array.from({ length: cap + 1 }, (_, i) => ask(`k${i}`, 'p1')));
    const r = await ok(OWNER, AGENT.id, { fileId: id(6) });
    expect(r.status).toBe('failed');
    expect(r.warnings[0]).toContain('more asks of the worker vision');
    expect(r.asks).toBeUndefined();
    expect(h.writes).toEqual([]);
  });

  it('no database is not_mine with no-database, another extension no-match: the step does not run', async () => {
    file(6, `iso.${EXT}`, '6', Buffer.from('made-up bytes'));
    expect(await ok(OWNER, AGENT.id, { fileId: id(6) })).toMatchObject({
      status: 'not_mine',
      word: 'no-database',
    });
    file(7, 'unit.dwg', '7', Buffer.from('made-up bytes'));
    database(7, '7', [SHEETS]);
    expect(await ok(OWNER, AGENT.id, { fileId: id(7) })).toMatchObject({
      status: 'not_mine',
      word: 'no-match',
    });
    expect(agentStep).not.toHaveBeenCalled();
  });
});

describe('testPipeline: refusals', () => {
  it('an unknown pipeline, a file the caller cannot read, a bad option', async () => {
    expect(await testPipeline(OWNER, 'nope', { fileId: id(1) })).toMatchObject({
      ok: false,
      missing: 'pipeline',
    });
    expect(await testPipeline(OWNER, 'sheet', { fileId: id(2) })).toMatchObject({
      ok: false,
      missing: 'file',
    });
    file(3, 'a.dwg', '1');
    const bad = await testPipeline(OWNER, 'site-tags', {
      fileId: id(3),
      options: { not_an_option: 1 },
    });
    expect(bad).toEqual({ ok: false, error: 'Site tags has no option "not_an_option".' });
    expect(h.writes).toEqual([]);
  });

  it('a router is refused with its one sentence, and reads nothing', async () => {
    const { ROUTER_REFUSED } = await import('./pipeline-run');
    file(5, 'sheet.pdf', 'e', Buffer.from(randomUUID()));
    expect(await testPipeline(OWNER, 'pdf-router', { fileId: id(5) })).toEqual({
      ok: false,
      error: ROUTER_REFUSED,
    });
    expect(parseFileSheets).not.toHaveBeenCalled();
    expect(h.writes).toEqual([]);
  });
});

describe('the off list', () => {
  it('a test on one file and the re-read task do not read it: no call of pipelineOffHere', async () => {
    const { readFileSync } = await import('node:fs');
    const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
    for (const src of [
      read('./pipeline-test.ts'),
      read('../../../server/web/lib/maintenance/pipeline-reread.ts'),
    ]) {
      expect(src).not.toMatch(/pipelineOffHere|\.offIn\b/);
    }
    // The re-read of older files does not read it either. `missing` writes a
    // first database, so it reads it, on that one line only.
    const reread = read('./pipeline-reread.ts');
    expect(reread).not.toMatch(/\.offIn\b/);
    expect(reread.match(/pipelineOffHere\(/g)).toEqual(['pipelineOffHere(']);
    expect(reread).toMatch(/missing && pipelineOffHere\(state, now\.home\)/);
  });
});

describe('pipeline_test', () => {
  it('reads, MCP only, in the settings area, not systemWhole', () => {
    expect(pipeline_test.mcpOnly).toBe(true);
    expect(pipeline_test.policy).toMatchObject({ effect: 'read', spends: 'none' });
    expect(pipeline_test.policy.scope).toEqual({ area: 'settings' });
    expect(pipeline_test.inputSchema.required).toEqual(['id', 'file_id']);
  });

  it('gives the same result as testPipeline, but the time', async () => {
    file(4, 'b.csv', '2', Buffer.from('tag\nP-1\n'));
    const out = await pipeline_test.handler({ id: 'sheet', file_id: id(4) }, {
      ownerId: OWNER,
    } as ToolHandlerContext);
    const direct = await ok(OWNER, 'sheet', { fileId: id(4) });
    expect(out).toEqual({ ok: true, output: { ...direct, ms: expect.any(Number) } });
    expect(
      await pipeline_test.handler({ id: 'sheet', file_id: id(5) }, {
        ownerId: OWNER,
      } as ToolHandlerContext),
    ).toMatchObject({ ok: false, error: expect.stringContaining('file_list') });
  });
});

describe('testPipeline: a draft package (docs/pipelines.md, "Own pipelines")', () => {
  const TEMPLATE = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../docs/pipeline-template',
  );
  const draftFiles = (over: Record<string, unknown> = {}) => {
    const files: Record<string, string> = {};
    for (const n of readdirSync(path.join(TEMPLATE, 'bun'))) {
      files[n] = readFileSync(path.join(TEMPLATE, 'bun', n), 'utf8');
    }
    files['pipeline.json'] = JSON.stringify({ ...JSON.parse(files['pipeline.json']!), ...over });
    return files;
  };

  it('runs the draft from its draft folder on one file, writes nothing, and removes the folder', async () => {
    const mount = path.join(root, 'pipelines');
    mkdirSync(mount, { recursive: true });
    vi.stubEnv('MANTLE_PIPELINES_DIR', mount);
    file(41, 'log.lx9', 'd', readFileSync(path.join(TEMPLATE, 'sample.lx9')));
    const before = dbFolder();
    const seen: unknown[] = [];
    stubParserWith(async (_url, init) => {
      const all = Buffer.from(await new Response(init?.body ?? null).arrayBuffer());
      const n = Number(new Headers(init?.headers).get('x-parser-opts-length') ?? 0);
      const opts = JSON.parse(all.subarray(0, n).toString('utf8')) as Record<string, unknown>;
      seen.push({
        id: opts.id,
        draft: opts.draft,
        folder: readdirSync(path.join(mount, '.drafts')),
      });
      const { step } = (await import(path.join(TEMPLATE, 'bun', 'step.ts'))) as {
        step: import('@mantle/files').PipelineStep;
      };
      const { inProcessStepJob } = await import('@mantle/files/pipelines/test-job');
      const result = await step(opts.request as never, inProcessStepJob(all.subarray(n), root));
      return Response.json({ ok: true, result, pictures: [] });
    });
    const result = await ok(OWNER, 'lx9-logger', { fileId: id(41), files: draftFiles() });
    expect(result.status).toBe('ok');
    expect(result.tabs.map((t) => [t.name, t.rows])).toEqual([
      ['Readings', 3],
      ['Header', 2],
    ]);
    // The test's own folder: the id and its word, the word sent to the parser.
    const [one] = seen as { id: string; draft: string; folder: string[] }[];
    expect(one!.id).toBe('lx9-logger');
    expect(one!.draft).toMatch(/^[a-z0-9]{12,32}$/);
    expect(one!.folder).toEqual([`lx9-logger.${one!.draft}`]);
    expect(readdirSync(path.join(mount, '.drafts'))).toEqual([]);
    expect(h.writes).toEqual([]);
    expect(dbFolder()).toEqual(before);

    // Two tests of one id at once: each its own folder, each removed.
    seen.length = 0;
    await Promise.all([
      ok(OWNER, 'lx9-logger', { fileId: id(41), files: draftFiles() }),
      ok(OWNER, 'lx9-logger', { fileId: id(41), files: draftFiles() }),
    ]);
    const words = (seen as { draft: string }[]).map((x) => x.draft);
    expect(new Set(words).size).toBe(2);
    expect(readdirSync(path.join(mount, '.drafts'))).toEqual([]);
  });

  it('a draft whose folder write fails leaves no folder', async () => {
    const mount = path.join(root, 'pipelines');
    mkdirSync(mount, { recursive: true });
    vi.stubEnv('MANTLE_PIPELINES_DIR', mount);
    file(43, 'log.lx9', 'f', Buffer.from('#LX9 2\n'));
    // A file and a folder of the same name: the second write fails.
    const res = await testPipeline(OWNER, 'lx9-logger', {
      fileId: id(43),
      files: { ...draftFiles(), lib: 'x', 'lib/a.ts': 'y' },
    }).catch((err: unknown) => err);
    expect(res).toBeInstanceOf(Error);
    expect(readdirSync(mount).filter((n) => n.startsWith('.tmp-'))).toEqual([]);
    const drafts = path.join(mount, '.drafts');
    expect(existsSync(drafts) ? readdirSync(drafts) : []).toEqual([]);
  }, 20_000);

  it('refuses a draft as an install would, and one that names another id', async () => {
    const mount = path.join(root, 'pipelines');
    mkdirSync(mount, { recursive: true });
    vi.stubEnv('MANTLE_PIPELINES_DIR', mount);
    file(42, 'log.lx9', 'e', Buffer.from('#LX9 2\n'));
    const refusal = async (files: unknown, pid = 'lx9-logger') => {
      const res = await testPipeline(OWNER, pid, { fileId: id(42), files });
      return res.ok ? null : res.error;
    };
    expect(await refusal(draftFiles(), 'other-id')).toMatch(/names lx9-logger/);
    expect(await refusal(draftFiles({ match: { ext: ['csv'] } }))).toMatch(
      /read by the pipeline sheet/,
    );
    expect(await refusal(draftFiles({ id: 'sheet' }), 'sheet')).toMatch(/built-in's/);
    expect(await refusal({ 'step.ts': 'x' })).toMatch(/pipeline\.json/);
    expect(readdirSync(mount)).toEqual([]);
  });
});
