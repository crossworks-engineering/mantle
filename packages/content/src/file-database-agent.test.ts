/**
 * An Agent's run on a real file database on disk (runAgentOnFile,
 * ./file-database.ts), with three stand-ins: the parser job (the Agent's one
 * step: its asks and pictures, counted), the paid ask (counted), and the
 * file's row. No Postgres and no model.
 *
 * The money rules, each pinned here:
 *  - a first run makes one paid call for each ask, and writes the tab and
 *    the stamp entry;
 *  - a second run of the same file makes ZERO paid calls;
 *  - ONE parser job a run, and it ends before the first paid call: no code
 *    of the pipeline runs after a paid call;
 *  - a failed ask keeps the older rows and takes the stamp entry out;
 *  - a stop before any paid call leaves the older rows exactly as they are;
 *  - the Reader's tabs are the same rows after a run;
 *  - a Reader's new read of the same bytes keeps the paid tab, and the run
 *    after it pays nothing;
 *  - a step that asks more than its manifest allows pays nothing;
 *  - an Agent with a list tab writes both tabs in the one patch, a second
 *    run pays nothing for either, and a Reader's new read keeps both;
 *  - the step gets the kind stored in the database and the Reader's options;
 *  - the run gives the text of its tabs for the file's text;
 *  - a form answer that was cut is kept, never asked again, and every run
 *    after it says the page is read in part and is not complete;
 *  - formLaneMaxOf: the form pages the form Agent reads, 0 when it is off
 *    where the file lives, the file is past its size, or the box has none.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PipelineCallAnswer, PipelineManifest } from '@mantle/files';
import type { AgentAsk } from './pipeline-agent';
import type { BoxPipeline, BoxPipelines } from './pipeline-registry';

const PNG = (tail: string) =>
  Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(tail)]);

const h = vi.hoisted(() => ({
  /** What happened, in order: `step` (the parser job) and `ask:<key>`. */
  events: [] as string[],
  /** The pictures the step's answer carries, by file name. */
  pictures: new Map<string, Buffer>(),
  /** The calls the step returns. */
  calls: [] as unknown[],
  /** A step that draws its asks in parts (`state.askPart`). */
  inParts: false,
  /** The parser job that throws, by its number in a test (from 1). */
  failAt: 0,
  /** The requests the step got, in order. */
  requests: [] as Record<string, unknown>[],
  row: {
    sha256: '',
    indexing: 'full',
    home: null as string | null,
    filename: 'sheet.csv',
  } as Record<string, unknown>,
  /** The options in force of the pipeline (pipelineStateOf). */
  options: {} as Record<string, unknown>,
  /** The runs a build queued (notifyPipelineRun), `<pipeline>:<file>`. */
  notified: [] as string[],
  notifyThrows: false,
  /** The workspaces the Agent is off in. */
  offIn: [] as string[],
}));

vi.mock('@mantle/files', async (orig) => ({
  ...(await orig<typeof import('@mantle/files')>()),
  // The Agent's one step, as the parser would answer it.
  parserPipelineRun: vi.fn(
    async (_body: unknown, _p: unknown, request: Record<string, unknown>) => {
      h.events.push('step');
      h.requests.push(request);
      if (h.failAt === h.requests.length) throw new Error('a made-up failure of the job');
      const part = (request.state as { askPart?: { after?: string; max: number } }).askPart;
      if (h.inParts && part) {
        const keys = (h.calls as { key: string }[]).map((c) => c.key);
        const from = part.after === undefined ? 0 : keys.indexOf(part.after) + 1;
        const unknown = part.after !== undefined && from === 0;
        const calls = unknown ? [] : h.calls.slice(from, from + part.max);
        const next = !unknown && from + part.max < keys.length ? keys[from + part.max - 1]! : null;
        const askPart = { next, ...(unknown ? { unknown: true } : {}) };
        return { result: { status: 'ok', calls, state: { askPart } }, pictures: h.pictures };
      }
      return { result: { status: 'ok', calls: h.calls }, pictures: h.pictures };
    },
  ),
}));

// The file's row, as the row checks read it.
vi.mock('@mantle/db', async (orig) => ({
  ...(await orig<typeof import('@mantle/db')>()),
  notifyPipelineRun: vi.fn(async (nodeId: string, pipelineId: string) => {
    if (h.notifyThrows) throw new Error('a made-up failure of the notify');
    h.notified.push(`${pipelineId}:${nodeId}`);
  }),
  db: {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => [{ path: 'files', ...h.row }] }) }),
    }),
  },
}));

vi.mock('./pipeline-state', async (orig) => ({
  ...(await orig<typeof import('./pipeline-state')>()),
  pipelineStateOf: vi.fn(async () => ({
    options: h.options,
    optionsHash: '',
    offIn: h.offIn,
    runs: 0,
    lastRunAt: null,
  })),
  countPipelineRun: vi.fn(async () => {}),
}));

const AGENT: BoxPipeline = {
  id: 'made-up-agent',
  name: 'Made-up agent',
  description: 'A made-up Agent of a test.',
  version: '1.0.0',
  api: 1,
  runtime: 'bun',
  entry: 'step.ts',
  start: 'upload',
  input: 'file',
  match: { ext: ['csv'] },
  produces: { tabs: ['Title block'] },
  needs: { weight: 'light', workers: { vision: 2 } },
  source: 'builtin',
};
const READER = { id: 'sheet', version: '1.0.0', api: 1, produces: {} } as PipelineManifest;

/** The box's pipelines, made up: one Reader of .csv and the one Agent. */
const pipelines = {
  all: [AGENT],
  byId: (id: string) => (id === AGENT.id ? AGENT : null),
  readerFor: () => READER as BoxPipeline,
  routerFor: () => null,
  after: [],
  agents: [AGENT],
  acted: [AGENT],
  dbExts: new Set(['csv']),
  problems: new Map(),
  problemCodes: new Map(),
} as unknown as BoxPipelines;

const FIELDS = [{ name: 'Line number' }, { name: 'Revision' }];
const ask = (key: string, picture: string) => ({
  call: 'worker',
  worker: 'vision',
  key,
  input: { picture, fields: FIELDS },
});

const root = mkdtempSync(path.join(tmpdir(), 'mantle-agent-'));
process.env.MANTLE_FILES_ROOT = path.join(root, 'files');
mkdirSync(process.env.MANTLE_FILES_ROOT, { recursive: true });
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('an Agent run on a file database', () => {
  let fd: typeof import('./file-database');
  let tdb: typeof import('@mantle/tabledb');
  let f: typeof import('@mantle/files');
  const ownerId = randomUUID();
  let fileId: string;
  let bytes: Buffer;
  let sha256: string;
  let fail: ((a: AgentAsk) => PipelineCallAnswer | null) | undefined;

  /** The paid ask: counted, and answered from the ask's key and picture. */
  const paid = async (a: AgentAsk): Promise<PipelineCallAnswer> => {
    h.events.push(`ask:${a.key}`);
    const no = fail?.(a);
    if (no) return no;
    return {
      ok: true,
      output: {
        values: { 'Line number': `L-${a.key}-${a.picture.length}`, Revision: 'A' },
        model: 'made-up-model',
      },
    };
  };
  const asksMade = () => h.events.filter((e) => e.startsWith('ask:'));

  const run = () =>
    fd.runAgentOnFile({
      fileId,
      ownerId,
      sha256,
      bytes,
      filename: 'sheet.csv',
      pipeline: AGENT,
      pipelines,
      ask: paid,
    });

  /** The Reader's write of the file's database, with these rows. */
  const read = (rows: string[][], upload = false) =>
    fd.buildFileDatabase({
      ...(upload ? { upload: true as const } : {}),
      fileId,
      ownerId,
      sha256,
      bytes,
      filename: 'sheet.csv',
      pipelines,
      parsed: {
        kind: 'sheets',
        sheets: [
          {
            name: 'Drawing',
            columns: [
              { name: 'Key', type: 'text' },
              { name: 'Value', type: 'text' },
            ],
            rows,
          },
        ],
      },
    });

  const sqlite = () => f.fileDbPaths(fileId, sha256)!.sqlite;
  const rowsOf = (tab: string): unknown[][] => {
    const t = tdb.describeWorkbook(sqlite()).find((x) => x.name === tab);
    if (!t) return [];
    const cols = t.columns.map((c) => c.name);
    const out: unknown[][] = [];
    tdb.scanTabColumns(sqlite(), tab, cols, { maxRows: 100, cellMaxChars: 5000 }, (r) => {
      out.push(cols.map((c) => r[c]));
      return true;
    });
    return out;
  };
  const entry = () => tdb.readDocMeta(sqlite(), ['pipelines_after'])?.pipelines_after ?? '';

  beforeEach(async () => {
    fd = await import('./file-database');
    tdb = await import('@mantle/tabledb');
    f = await import('@mantle/files');
    fileId = randomUUID();
    bytes = Buffer.from(`made-up,${fileId}\n`);
    sha256 = createHash('sha256').update(bytes).digest('hex');
    h.row = { sha256, indexing: 'full', home: null, filename: 'sheet.csv' };
    h.events.length = 0;
    h.pictures = new Map([
      ['sheet.png', PNG('whole')],
      ['side.png', PNG('side')],
    ]);
    h.calls = [ask('sheet', 'sheet.png'), ask('right-side', 'side.png')];
    fail = undefined;
    h.notifyThrows = false;
    h.offIn = [];
    h.options = {};
    h.inParts = false;
    h.failAt = 0;
    h.requests.length = 0;
    expect(await read([['Format', 'made-up']])).toMatchObject({ status: 'built' });
    h.notified.length = 0;
  });

  describe('at upload: the build of an upload queues the Agent run', () => {
    it('ONE run for the Agent of the file type, and the build itself runs no step and asks nothing', async () => {
      h.events.length = 0;
      expect(await read([['Format', 'made-up, new']], true)).toMatchObject({ status: 'built' });
      expect(h.notified).toEqual([`made-up-agent:${fileId}`]);
      expect(h.events).toEqual([]);
    });

    it('off in the home workspace of the file: no run is queued', async () => {
      h.row = { ...h.row, home: 'ws-off' };
      h.offIn = ['ws-off'];
      expect(await read([['Format', 'made-up, new']], true)).toMatchObject({ status: 'built' });
      expect(h.notified).toEqual([]);
    });

    it('a file type no Agent reads: no run is queued', async () => {
      h.row = { ...h.row, filename: 'sheet.xlsx' };
      const built = await fd.buildFileDatabase({
        fileId,
        ownerId,
        sha256,
        bytes,
        filename: 'sheet.xlsx',
        pipelines,
        upload: true,
        parsed: {
          kind: 'sheets',
          sheets: [{ name: 'S', columns: [{ name: 'A', type: 'text' }], rows: [['1']] }],
        },
      });
      expect(built).toMatchObject({ status: 'built' });
      expect(h.notified).toEqual([]);
    });

    it('a read that ends in a word, with no database: no run is queued', async () => {
      const word = await fd.buildFileDatabase({
        fileId,
        ownerId,
        sha256,
        bytes,
        filename: 'sheet.csv',
        pipelines,
        upload: true,
        parsed: { kind: 'none', word: 'unreadable' },
      });
      expect(word).toMatchObject({ status: 'none' });
      expect(h.notified).toEqual([]);
    });

    it('a notify that fails never fails the build: the file is read, and a run on demand fills the tab', async () => {
      h.notifyThrows = true;
      expect(await read([['Format', 'made-up, new']], true)).toMatchObject({ status: 'built' });
      expect(h.notified).toEqual([]);
    });

    it('a build that is no upload (a run on demand, a read again) queues none', async () => {
      expect(await read([['Format', 'made-up, read again']])).toMatchObject({ status: 'built' });
      expect(h.notified).toEqual([]);
    });

    it("the Agent's run queues nothing: no loop", async () => {
      expect(await run()).toMatchObject({ status: 'asked', made: 2 });
      expect(await run()).toMatchObject({ status: 'asked', made: 0, reused: 2 });
      expect(h.notified).toEqual([]);
    });

    it('at the day cap the file is still read: the run stops, with no tab and no retry', async () => {
      expect(await read([['Format', 'made-up, new']])).toMatchObject({ status: 'built' });
      fail = () => ({ ok: false, error: 'not_available', reason: 'day_cap' });
      h.notified.length = 0;
      expect(await run()).toMatchObject({ status: 'asked', made: 0, stopped: 'day_cap' });
      expect(rowsOf('Drawing')).toEqual([['Format', 'made-up, new']]);
      expect(rowsOf('Title block')).toEqual([]);
      expect(h.notified).toEqual([]);
    });
  });

  describe('a look (a desktop agent): the asks in parts', () => {
    /** Look from `after` on for `want` asks: what the caller was given. */
    const look = async (want: number, lookPart?: { after?: string; max: number }) => {
      const given: string[] = [];
      const parts: boolean[] = [];
      const out = await fd.runAgentOnFile({
        fileId,
        ownerId,
        sha256,
        bytes,
        filename: 'sheet.csv',
        pipeline: { ...AGENT, needs: { weight: 'light', workers: { vision: 9 } } },
        pipelines: {
          ...pipelines,
          agents: [{ ...AGENT, needs: { weight: 'light', workers: { vision: 9 } } }],
        } as BoxPipelines,
        ask: paid,
        look: (asks, stored, part) => {
          parts.push(part === true);
          given.push(...asks.filter((a) => !stored.has(a.hash)).map((a) => a.key));
          return given.length >= want ? 'enough' : 'more';
        },
        ...(lookPart ? { lookPart } : {}),
      });
      return { out, given, parts };
    };
    const partsAsked = () =>
      h.requests.map((r) => (r.state as { askPart?: { after?: string; max: number } }).askPart);

    it('one part when it gives enough; `next` says where to go on, and nothing is written', async () => {
      h.inParts = true;
      const a = await look(1, { max: 1 });
      expect(a).toMatchObject({ out: { status: 'looked', next: 'sheet' }, given: ['sheet'] });
      const b = await look(1, { max: 1, after: 'sheet' });
      expect(b.given).toEqual(['right-side']);
      expect(b.out).toEqual({ status: 'looked', warnings: [] });
      expect(partsAsked()).toEqual([
        { max: 1, ms: expect.any(Number) },
        { max: 1, after: 'sheet', ms: expect.any(Number) },
      ]);
      expect(asksMade()).toEqual([]);
      expect(rowsOf('Title block')).toEqual([]);
    });

    it('answered asks: it goes on by itself, each part two times as large', async () => {
      await run();
      h.requests.length = 0;
      h.inParts = true;
      h.calls = [...h.calls, ask('c', 'c.png'), ask('d', 'd.png')];
      h.pictures = new Map([...h.pictures, ['c.png', PNG('ccc')], ['d.png', PNG('dddd')]]);
      const a = await look(2, { max: 1 });
      expect(a).toMatchObject({ given: ['c', 'd'], parts: [true, true, true] });
      expect(a.out).toEqual({ status: 'looked', warnings: [] });
      expect(partsAsked().map((p) => p?.max)).toEqual([1, 2, 4]);
    });

    it('a job that fails after a part: the part stands; the first one fails the look', async () => {
      h.inParts = true;
      h.failAt = 2;
      expect(await look(2, { max: 1 })).toMatchObject({
        out: { status: 'looked', next: 'sheet' },
        given: ['sheet'],
      });
      h.failAt = 3;
      await expect(look(2, { max: 1, after: 'sheet' })).rejects.toThrow('a made-up failure');
    });

    it('a step that knows no parts, and a look with none, give every ask at once', async () => {
      expect(await look(1, { max: 1 })).toMatchObject({
        out: { status: 'looked' },
        given: ['sheet', 'right-side'],
        parts: [false],
      });
      expect((await look(1)).parts).toEqual([false]);
      expect(partsAsked()[1]).toBeUndefined();
      h.inParts = true;
      expect(await look(1, { max: 1, after: 'none' })).toMatchObject({
        given: [],
        parts: [false],
      });
    });
  });

  it('a first run: one parser job, then one paid call for each ask, the tab and the stamp entry', async () => {
    const before = rowsOf('Drawing');
    expect(await run()).toMatchObject({ status: 'asked', rows: 2, made: 2, reused: 0 });
    // The one parser job ends before the first paid call, and none runs after.
    expect(h.events).toEqual(['step', 'ask:sheet', 'ask:right-side']);
    expect(rowsOf('Title block').map((r) => r.slice(0, 4))).toEqual([
      ['sheet', 'L-sheet-13', 'A', 'made-up-model'],
      ['right-side', 'L-right-side-12', 'A', 'made-up-model'],
    ]);
    expect(entry()).toBe('made-up-agent@1.0.0');
    // The Reader's rows are the same.
    expect(rowsOf('Drawing')).toEqual(before);
  });

  it("a long answer (a page's text) is not cut by a Reader's new read or a run again (M3)", async () => {
    const long = 'MADE-UP-PAGE-TEXT.'.repeat(600);
    const cellOf = () => {
      let got = '';
      tdb.scanTabColumns(
        sqlite(),
        'Title block',
        ['Key', 'Line number'],
        { maxRows: 10, cellMaxChars: 50_000 },
        (r) => {
          if (r.Key === 'sheet') got = String(r['Line number']);
          return true;
        },
      );
      return got;
    };
    fail = (a) =>
      a.key === 'sheet'
        ? { ok: true, output: { values: { 'Line number': long, Revision: 'A' }, model: 'm' } }
        : null;
    expect(await run()).toMatchObject({ status: 'asked', made: 2 });
    expect(cellOf()).toBe(long);
    expect(long.length).toBeGreaterThan(4096);
    expect(await read([['Format', 'made-up, read again']])).toMatchObject({ status: 'built' });
    expect(cellOf()).toBe(long);
    fail = undefined;
    expect(await run()).toMatchObject({ status: 'asked', made: 0, reused: 2 });
    expect(cellOf()).toBe(long);
  });

  it('a second run of the same file makes ZERO paid calls and leaves the tab equal', async () => {
    await run();
    const first = rowsOf('Title block');
    h.events.length = 0;
    expect(await run()).toMatchObject({ status: 'asked', rows: 2, made: 0, reused: 2 });
    expect(asksMade()).toEqual([]);
    expect(h.events).toEqual(['step']);
    expect(rowsOf('Title block')).toEqual(first);
    expect(entry()).toBe('made-up-agent@1.0.0');
  });

  it('a failed ask keeps the older rows, writes what was paid for and takes the entry out', async () => {
    await run();
    const first = rowsOf('Title block');
    // Both pictures are new, so both asks need a call. The second one fails.
    h.pictures = new Map([
      ['sheet.png', PNG('whole-2')],
      ['side.png', PNG('side-2')],
    ]);
    h.events.length = 0;
    fail = (a) =>
      a.key === 'right-side' ? { ok: false, error: 'failed', reason: 'no_json' } : null;
    expect(await run()).toMatchObject({ status: 'asked', made: 1, reused: 0, stopped: 'no_json' });
    const now = rowsOf('Title block');
    expect(now[0]!.slice(0, 2)).toEqual(['sheet', 'L-sheet-15']);
    // The older row of the failed ask is still there, as it was.
    expect(now[1]).toEqual(first[1]);
    expect(entry()).toBe('');
    // A run again pays only for the one that is missing.
    fail = undefined;
    h.events.length = 0;
    expect(await run()).toMatchObject({ made: 1, reused: 1 });
    expect(asksMade()).toEqual(['ask:right-side']);
    expect(entry()).toBe('made-up-agent@1.0.0');
  });

  it('at a cap before any call: zero paid answers, and the database is byte for byte as it was', async () => {
    const before = createHash('sha256').update(readFileSync(sqlite())).digest('hex');
    fail = () => ({ ok: false, error: 'not_available', reason: 'day_cap' });
    expect(await run()).toEqual({
      status: 'asked',
      rows: 0,
      made: 0,
      reused: 0,
      stopped: 'day_cap',
      warnings: [],
    });
    // The ask function said no one time, and the run asked nothing after it.
    expect(asksMade()).toEqual(['ask:sheet']);
    expect(createHash('sha256').update(readFileSync(sqlite())).digest('hex')).toBe(before);
  });

  it('at a cap before any call, after a full run: the rows are as they were and the entry is out', async () => {
    await run();
    const first = rowsOf('Title block');
    expect(entry()).toBe('made-up-agent@1.0.0');
    // Both pictures are new, so both asks need a call. The first one is refused.
    h.pictures = new Map([
      ['sheet.png', PNG('whole-2')],
      ['side.png', PNG('side-2')],
    ]);
    h.events.length = 0;
    fail = () => ({ ok: false, error: 'not_available', reason: 'day_cap' });
    expect(await run()).toMatchObject({ status: 'asked', made: 0, reused: 0, stopped: 'day_cap' });
    expect(asksMade()).toEqual(['ask:sheet']);
    expect(rowsOf('Title block')).toEqual(first);
    expect(rowsOf('Drawing')).toEqual([['Format', 'made-up']]);
    expect(entry()).toBe('');
  });

  it("a Reader's new read of the same bytes keeps the paid tab, and the run after it pays nothing", async () => {
    await run();
    const paidRows = rowsOf('Title block');
    h.events.length = 0;
    expect(await read([['Format', 'made-up, read again']])).toMatchObject({
      status: 'built',
      tabs: 1,
      rows: 1,
    });
    // The Reader's build itself made no ask and ran no Agent step.
    expect(h.events).toEqual([]);
    expect(rowsOf('Drawing')).toEqual([['Format', 'made-up, read again']]);
    expect(rowsOf('Title block')).toEqual(paidRows);
    // The new database has no entry: the file shows as not done for the Agent.
    expect(entry()).toBe('');
    expect(await run()).toMatchObject({ made: 0, reused: 2 });
    expect(asksMade()).toEqual([]);
    expect(entry()).toBe('made-up-agent@1.0.0');
  });

  it('a step that asks more than its manifest allows pays nothing and writes nothing', async () => {
    h.calls = [ask('a', 'sheet.png'), ask('b', 'side.png'), ask('c', 'side.png')];
    await expect(run()).rejects.toThrow(/more asks/);
    expect(asksMade()).toEqual([]);
    expect(rowsOf('Title block')).toEqual([]);
  });

  it('a step that returns a write call is a failure: an Agent writes nothing itself', async () => {
    h.calls = [{ call: 'tool', tool: 'file_tabs_write', input: { tabs: [] } }];
    await expect(run()).rejects.toThrow(/writes nothing/);
    expect(asksMade()).toEqual([]);
  });

  it('an Agent that ended with a new answer queues the Transformers of its tabs, no other run does', async () => {
    const after = (id: string, shape: 'texts-v1' | 'pages-v1') =>
      ({ ...AGENT, id, match: { ext: ['csv'], after: shape } }) as PipelineManifest;
    const all = [after('tags', 'texts-v1'), after('links', 'pages-v1')];
    const sheetRead = { ...AGENT, produces: { tabs: ['Title block', 'Sheet list'] } };
    const file = { fileId, ownerId, filename: 'sheet.csv' };
    const queued = async (run: { made: number; given?: number; stopped?: string }) => {
      h.notified.length = 0;
      await fd.queueAfterAgent(file, sheetRead, all, run);
      return [...h.notified];
    };
    expect(await queued({ made: 1 })).toEqual([`tags:${fileId}`]);
    expect(await queued({ made: 0, given: 1 })).toEqual([`tags:${fileId}`]);
    // Nothing new, or answers still to come.
    expect(await queued({ made: 0 })).toEqual([]);
    expect(await queued({ made: 1, stopped: 'desktop' })).toEqual([]);
    // An Agent whose tab no Transformer reads.
    h.notified.length = 0;
    await fd.queueAfterAgent(file, AGENT, all, { made: 1 });
    expect(h.notified).toEqual([]);
  });

  it('skips with no call: a file with no database, another extension, a private file, older bytes', async () => {
    const other = randomUUID();
    const none = await fd.runAgentOnFile({
      fileId: other,
      ownerId,
      sha256,
      bytes,
      filename: 'sheet.csv',
      pipeline: AGENT,
      pipelines,
      ask: paid,
    });
    expect(none).toEqual({ status: 'skipped', reason: 'no-database' });
    const ext = await fd.runAgentOnFile({
      fileId,
      ownerId,
      sha256,
      bytes,
      filename: 'sheet.xlsx',
      pipeline: AGENT,
      pipelines,
      ask: paid,
    });
    expect(ext).toEqual({ status: 'skipped', reason: 'no-match' });
    h.row = { ...h.row, indexing: 'metadata' };
    expect(await run()).toEqual({ status: 'skipped', reason: 'private' });
    h.row = { ...h.row, indexing: 'full', sha256: 'c'.repeat(64) };
    expect(await run()).toEqual({ status: 'skipped', reason: 'stale' });
    expect(h.events).toEqual([]);
  });

  describe('an Agent with a list tab (pdf-sheet-read is one)', () => {
    const LISTER: BoxPipeline = {
      ...AGENT,
      id: 'made-up-lister',
      produces: { tabs: ['Title block', 'Sheet list'] },
      needs: { weight: 'light', workers: { vision: 3 } },
    };
    const ROUTER = { id: 'made-up-router', router: true } as unknown as BoxPipeline;
    const listers = (router: boolean) =>
      ({
        ...pipelines,
        all: [LISTER],
        byId: (id: string) => (id === LISTER.id ? LISTER : null),
        routerFor: () => (router ? ROUTER : null),
        agents: [LISTER],
        acted: [LISTER],
      }) as unknown as BoxPipelines;
    const listAsk = (key: string, picture: string, page: number) => ({
      call: 'worker',
      worker: 'vision',
      key,
      input: { picture, fields: FIELDS, list: true, page },
    });
    const runList = (router = false) =>
      fd.runAgentOnFile({
        fileId,
        ownerId,
        sha256,
        bytes,
        filename: 'sheet.csv',
        pipeline: LISTER,
        pipelines: listers(router),
        ask: async (a) => {
          h.events.push(`ask:${a.key}`);
          const no = fail?.(a);
          if (no) return no;
          return {
            ok: true,
            output: {
              values: { 'Line number': `L-${a.key}`, Revision: 'A' },
              ...(a.list
                ? {
                    list: [
                      { text: `P-${a.page}01`, class: 'tag' },
                      { text: '6-P-1001', class: 'line number' },
                    ],
                  }
                : {}),
              model: 'made-up-model',
            },
          };
        },
      });

    beforeEach(() => {
      h.calls = [listAsk('page-1', 'sheet.png', 1), ask('corner', 'side.png')];
      h.requests.length = 0;
    });

    it('one run writes both tabs in one patch, with the list rows of each list ask', async () => {
      const out = await runList();
      expect(out).toMatchObject({ status: 'asked', rows: 2, listRows: 2, made: 2 });
      expect(rowsOf('Sheet list').map((r) => r.slice(0, 4))).toEqual([
        ['page-1', 1, 'P-101', 'tag'],
        ['page-1', 1, '6-P-1001', 'line number'],
      ]);
      expect(rowsOf('Title block')).toHaveLength(2);
      expect(entry()).toBe('made-up-lister@1.0.0');
      // The text of the tabs, for the file's text.
      expect(out.status === 'asked' && out.text).toBe(
        'Title block\nLine number: L-page-1; Revision: A\nLine number: L-corner; Revision: A' +
          '\n\nSheet list\nText: P-101; Class: tag\nText: 6-P-1001; Class: line number',
      );
    });

    it('a second run pays nothing and leaves both tabs equal', async () => {
      await runList();
      const first = [rowsOf('Title block'), rowsOf('Sheet list')];
      h.events.length = 0;
      expect(await runList()).toMatchObject({ made: 0, reused: 2, listRows: 2 });
      expect(asksMade()).toEqual([]);
      expect([rowsOf('Title block'), rowsOf('Sheet list')]).toEqual(first);
    });

    it("a Reader's new read keeps both tabs, and the run after it pays nothing", async () => {
      await runList();
      const first = [rowsOf('Title block'), rowsOf('Sheet list')];
      // The build of the Reader keeps the tabs of the box's Agents of the type.
      expect(
        await fd.buildFileDatabase({
          fileId,
          ownerId,
          sha256,
          bytes,
          filename: 'sheet.csv',
          pipelines: listers(false),
          parsed: {
            kind: 'sheets',
            sheets: [
              {
                name: 'Drawing',
                columns: [
                  { name: 'Key', type: 'text' },
                  { name: 'Value', type: 'text' },
                ],
                rows: [['Format', 'read again']],
              },
            ],
          },
        }),
      ).toMatchObject({ status: 'built' });
      expect([rowsOf('Title block'), rowsOf('Sheet list')]).toEqual(first);
      h.events.length = 0;
      expect(await runList()).toMatchObject({ made: 0, reused: 2 });
      expect(asksMade()).toEqual([]);
    });

    it('a list ask from an Agent with one tab pays nothing', async () => {
      h.calls = [listAsk('page-1', 'sheet.png', 1)];
      await expect(run()).rejects.toThrow(/second tab/);
      expect(asksMade()).toEqual([]);
    });

    it('the step gets the kind stored in the File tab, where the file type has a router, and the options of the Reader', async () => {
      // A database with a File tab, as the PDF Reader writes it.
      await fd.buildFileDatabase({
        fileId,
        ownerId,
        sha256,
        bytes,
        filename: 'sheet.csv',
        pipelines: listers(true),
        parsed: {
          kind: 'sheets',
          sheets: [
            {
              name: 'File',
              columns: [
                { name: 'Kind', type: 'text' },
                { name: 'Rules kind', type: 'text' },
              ],
              rows: [['isometric', 'isometric']],
            },
          ],
        },
      });
      await runList(true);
      expect(h.requests.at(-1)).toMatchObject({
        kind: 'isometric',
        state: { readerOptions: {} },
      });
      // With no router of the file type, the step gets no kind.
      await runList(false);
      expect(h.requests.at(-1)!.kind).toBeUndefined();
    });

    it('a step that says not_mine: no call, nothing written', async () => {
      const files = await import('@mantle/files');
      vi.mocked(files.parserPipelineRun).mockImplementationOnce(async () => {
        h.events.push('step');
        return { result: { status: 'not_mine' }, pictures: new Map() } as never;
      });
      const before = createHash('sha256').update(readFileSync(sqlite())).digest('hex');
      expect(await runList()).toEqual({ status: 'skipped', reason: 'no-match' });
      expect(asksMade()).toEqual([]);
      expect(createHash('sha256').update(readFileSync(sqlite())).digest('hex')).toBe(before);
    });
  });
  describe('a form Agent (pdf-form-read is one): a page read in part', () => {
    const FORMER: BoxPipeline = {
      ...AGENT,
      id: 'made-up-form-reader',
      produces: { tabs: ['Form fields'], form: true },
    };
    const formers = { ...pipelines, all: [FORMER], agents: [FORMER] } as unknown as BoxPipelines;
    const formAsk = (page: number, picture: string) => ({
      call: 'worker',
      worker: 'vision',
      key: `page-${page}`,
      input: { picture, fields: [], page },
    });
    /** The paid form ask: page 2's answer was cut by the token cap. */
    const runForm = () =>
      fd.runAgentOnFile({
        fileId,
        ownerId,
        sha256,
        bytes,
        filename: 'sheet.csv',
        pipeline: FORMER,
        pipelines: formers,
        ask: async (a) => {
          h.events.push(`ask:${a.key}`);
          return {
            ok: true,
            output: {
              values: {},
              form: [
                {
                  section: null,
                  label: `Field of ${a.key}`,
                  value: 'x',
                  kind: 'text',
                  sure: 'yes',
                },
              ],
              ...(a.page === 2 ? { cut: true as const } : {}),
              model: 'made-up-model',
            },
          };
        },
      });

    beforeEach(() => {
      h.calls = [formAsk(1, 'sheet.png'), formAsk(2, 'side.png')];
    });

    it('a cut answer is kept and marked, the run is not complete, and a run again pays nothing and says it again', async () => {
      const first = await runForm();
      expect(first).toMatchObject({ status: 'asked', made: 2 });
      expect(first.status === 'asked' && first.warnings).toEqual([
        'Form pages read in part (the answer was cut, so some fields may be missing): 2. The run is not complete.',
      ]);
      // The rows of the cut page are kept, their Model marked.
      expect(rowsOf('Form fields').map((r) => [r[0], r[2], r[6]])).toEqual([
        [1, 'Field of page-1', 'made-up-model'],
        [2, 'Field of page-2', 'made-up-model (answer cut)'],
      ]);
      // Not complete: no stamp entry, so the file shows the Agent not done.
      expect(entry()).toBe('');
      // The money rule: a cut answer is never asked again.
      h.events.length = 0;
      const again = await runForm();
      expect(again).toMatchObject({ made: 0, reused: 2 });
      expect(asksMade()).toEqual([]);
      expect(again.status === 'asked' && again.warnings).toHaveLength(1);
      expect(entry()).toBe('');
    });

    it('no page cut: the run is complete', async () => {
      h.calls = [formAsk(1, 'sheet.png')];
      expect(await runForm()).toMatchObject({ status: 'asked', made: 1, warnings: [] });
      expect(entry()).toBe('made-up-form-reader@1.0.0');
    });
  });

  describe('formLaneMaxOf: how many form pages the form Agent reads', () => {
    const FORM_AGENT = {
      ...AGENT,
      id: 'made-up-form-reader',
      match: { ext: ['pdf'] },
      produces: { tabs: ['Form fields'], form: true },
    } as BoxPipeline;
    const box = (agents: BoxPipeline[]) => ({ ...pipelines, agents }) as unknown as BoxPipelines;

    it('its option pages (40 at most) when it is on and the file within its size', async () => {
      expect(await fd.formLaneMaxOf(ownerId, fileId, box([FORM_AGENT]))).toBe(40);
      h.options = { pages: 5 };
      expect(await fd.formLaneMaxOf(ownerId, fileId, box([FORM_AGENT]))).toBe(5);
      h.options = { pages: 400 };
      expect(await fd.formLaneMaxOf(ownerId, fileId, box([FORM_AGENT]))).toBe(40);
    });

    it('0: no form Agent, off where the file lives, or the file past the size it opens', async () => {
      expect(await fd.formLaneMaxOf(ownerId, fileId, box([AGENT]))).toBe(0);
      h.row = { ...h.row, home: 'ws-off' };
      h.offIn = ['ws-off'];
      expect(await fd.formLaneMaxOf(ownerId, fileId, box([FORM_AGENT]))).toBe(0);
      h.offIn = [];
      expect(await fd.formLaneMaxOf(ownerId, fileId, box([FORM_AGENT]))).toBe(40);
      h.row = { ...h.row, size: String(f.PDF_MAX_BYTES + 1) };
      expect(await fd.formLaneMaxOf(ownerId, fileId, box([FORM_AGENT]))).toBe(0);
    });
  });
});
