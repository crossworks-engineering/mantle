/**
 * The writer: what one extract writes for a table-type file, a database, a
 * word, a Table, or nothing, on a real migrated Postgres and a real files root.
 * The parser is faked at the fetch and counted; the file's bytes are real.
 *   MANTLE_TEST_DATABASE_URL=postgres://… pnpm vitest run server/api/src/agent/extract/file-database.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureTestAnchor } from '@mantle/db/test-support';
import { inProcessPipelineFetch } from '@mantle/files/pipelines/test-job';
import { withReadCutSink } from '@mantle/files/read-cut-sink';

// The drawing readers and tools are Enterprise Edition code (switch `cad`,
// LICENSE-EE.md): on for this file, before any module reads the switch.
vi.hoisted(() => {
  process.env.MANTLE_EDITION_FEATURES = 'cad=on';
});

const URL = process.env.MANTLE_TEST_DATABASE_URL;

type Reply = (url?: unknown, init?: RequestInit) => Response | Promise<Response>;
const h = vi.hoisted(() => ({
  /** Whole-file reads, by node id. */
  reads: [] as string[],
  /** Runs inside the next parser call, once. */
  duringParser: null as null | (() => Promise<void>),
  /** Runs right after the next word is written, once. */
  afterWord: null as null | (() => Promise<void>),
  /** The decider's answer for an unsure PDF, and the kinds it was asked about. */
  kindAnswer: null as null | Record<string, unknown>,
  kindCalls: [] as string[],
  /** The page facts the PDF page reader gives in a step (the real steps of
   *  pdf-router and drawing-pdf run in this process on them). */
  drawing: null as unknown,
}));

// The page reader of the PDF steps gives the made-up facts of the case:
// the router and the reader steps, the core and the write are real.
vi.mock('@mantle/files/readers/pdf-drawing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mantle/files/readers/pdf-drawing')>();
  return {
    ...actual,
    readPdfDrawingInJob: async () => {
      if (!h.drawing) throw new Error('no made-up drawing');
      return structuredClone(h.drawing);
    },
  };
});

vi.mock('./pdf-kind', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./pdf-kind')>();
  return {
    ...actual,
    // The router asks only about a file its rules left unsure. The fake
    // decider leaves its step as the real one does (decide.ts): a step
    // `decide_pdf_kind` in the trace in context, with the call's usage.
    askPdfKind: async () => {
      h.kindCalls.push('unsure');
      const { recordUsage, step } = await import('@mantle/tracing');
      return step(
        { name: 'decide_pdf_kind', kind: 'llm_call', input: { use: 'pdf_kind', mode: 'live' } },
        async (s) => {
          recordUsage({
            capability: 'decision',
            provider: 'fake',
            model: 'fake-decider',
            inputTokens: 400,
            outputTokens: 5,
            reportedCostUsd: 0.000042,
          });
          s.setMeta({ use: 'pdf_kind', mode: 'live' });
          return h.kindAnswer;
        },
      );
    },
  };
});

vi.mock('./file-bytes', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./file-bytes')>();
  return {
    ...actual,
    loadFileBytes: (node: { id: string }) => {
      h.reads.push(node.id);
      return actual.loadFileBytes(node as never);
    },
  };
});
vi.mock('@mantle/files', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mantle/files')>();
  return {
    ...actual,
    writeFileDbNone: async (...args: Parameters<typeof actual.writeFileDbNone>) => {
      const out = await actual.writeFileDbNone(...args);
      const hook = h.afterWord;
      h.afterWord = null;
      if (hook) await hook();
      return out;
    },
  };
});

const SHEET = {
  name: 'Lines',
  columns: [
    { name: 'Tag', type: 'text' },
    { name: 'Size', type: 'number' },
  ],
  rows: [
    ['P-101', 50],
    ['P-102', 80],
  ],
};
/** The sheets of a spreadsheet: the answer of its pipelineRun job (the
 *  spreadsheet reader is the package `sheet`). */
const grid =
  (sheets: unknown[] = [SHEET]): Reply =>
  () =>
    Response.json({
      ok: true,
      result: {
        status: 'ok',
        calls: [{ call: 'tool', tool: 'file_tabs_write', input: { tabs: sheets } }],
      },
      pictures: [],
    });
/** A pipelineRun answer: the plan reader is the package plan-mspdi. */
const ran =
  (result: unknown): Reply =>
  () =>
    Response.json({ ok: true, result, pictures: [] });
/** A CSV's pipelineRun job runs the real step in this process: these tests
 *  pin the words of a CSV's real bytes, as when the brain read it. A workbook
 *  gets the fake reply. Null: not a CSV's job. */
async function csvRun(url: unknown, init?: RequestInit): Promise<Response | null> {
  const length = new Headers(init?.headers).get('x-parser-opts-length');
  if (!String(url).endsWith('/pipeline/run') || length === null) return null;
  const sent = Buffer.from(await new Response(init?.body ?? null).arrayBuffer());
  const opts = JSON.parse(sent.subarray(0, Number(length)).toString('utf8')) as {
    request?: { file?: { ext?: string } };
  };
  if (opts.request?.file?.ext !== 'csv') return null;
  return inProcessPipelineFetch()(url, { ...init, body: sent });
}
const failing =
  (code: string, status: number, final = false): Reply =>
  () =>
    Response.json({ ok: false, error: { code, message: code, final } }, { status });

describe.skipIf(!URL)('the writer of a file database', () => {
  type Db = typeof import('@mantle/db');
  type Files = typeof import('@mantle/files');
  let m: Db;
  let f: Files;
  let sqlTag: typeof import('drizzle-orm').sql;
  let maybeAutoTableSpreadsheet: typeof import('./auto-table').maybeAutoTableSpreadsheet;
  let scratch: { url: string; drop: () => Promise<void> } | undefined;
  let anchor: string;
  const team = randomUUID();
  const FOLDER = 'files.m1';
  const root = mkdtempSync(path.join(tmpdir(), 'mantle-file-db-'));

  let reply: Reply = grid();
  const parserCalls: string[] = [];

  const su = async (q: ReturnType<typeof sqlTag>) =>
    (await import('@mantle/db/test-support')).superuserExec(scratch!.url, q);
  const x = async <T>(q: ReturnType<typeof sqlTag>): Promise<T[]> =>
    (await m.systemDb.execute(q)) as unknown as T[];

  /** A folder homed in `ws`. Its files take that home. */
  const folderIn = (ws: string, folder: string) =>
    m.withCreateHome({ createWs: ws, privateWs: null }, () =>
      m.withNodeInsertHeads(anchor, [{ type: 'branch', path: folder }], (tx) =>
        tx.execute(sqlTag`insert into nodes (id, owner_id, type, title, path)
          values (${randomUUID()}, ${anchor}, 'branch', ${folder}, ${folder}::ltree)`),
      ),
    );
  /** An upload, or a replace of the same name, in the team's folder. */
  const upload = async (name: string, bytes: Buffer | string, ws = team, folder = FOLDER) =>
    m.withCreateHome({ createWs: ws, privateWs: null }, () =>
      f.upsertFile({
        ownerId: anchor,
        parentPath: folder,
        filename: name,
        bytes: Buffer.from(bytes),
        overwrite: true,
      }),
    );
  const unique = (ext: string) => `${randomUUID().slice(0, 8)}.${ext}`;

  const nodeRow = async (id: string) => {
    const { eq } = await import('drizzle-orm');
    const [row] = await m.db.select().from(m.nodes).where(eq(m.nodes.id, id)).limit(1);
    return row!;
  };
  const shaOf = async (id: string) =>
    ((await nodeRow(id)).data as Record<string, unknown>).sha256 as string;
  const pass = async (id: string) => maybeAutoTableSpreadsheet(await nodeRow(id), anchor);
  const tablesOf = (id: string) =>
    x<{ id: string }>(sqlTag`
      select id from nodes where type = 'table' and data->>'sourceFileId' = ${id}`);
  const namesOf = (id: string) =>
    existsSync(f.fileDbsDir())
      ? readdirSync(f.fileDbsDir())
          .filter((n) => n.startsWith(id))
          .map((n) => n.slice(id.length + 1))
          .sort()
      : [];
  const sqliteName = (sha: string) => `${sha.slice(0, 16)}.sqlite`;
  const noneName = (sha: string) => `${sha.slice(0, 16)}.none`;
  /** The steps of the traces of a file, once each has finished (a step's
   *  end is written after the pass returns). */
  type StepRow = {
    name: string;
    status: string;
    input: Record<string, unknown>;
    meta: Record<string, unknown>;
    trace: string;
    kind: string;
    data: Record<string, unknown>;
  };
  const stepsOf = async (id: string): Promise<StepRow[]> => {
    let rows: StepRow[] = [];
    await vi.waitFor(async () => {
      rows = await x<StepRow>(sqlTag`
        select s.name, s.status::text as status, s.input, s.meta,
               t.id::text as trace, t.kind::text as kind, t.data
          from trace_steps s join traces t on t.id = s.trace_id
         where t.subject_id = ${id} order by s.started_at`);
      expect(rows.every((r) => r.status !== 'running')).toBe(true);
    });
    return rows;
  };
  /** The traces of a file, once each has closed. */
  type TraceRow = {
    id: string;
    kind: string;
    status: string;
    data: Record<string, unknown>;
    cost: number;
  };
  const tracesOf = async (id: string): Promise<TraceRow[]> => {
    let rows: TraceRow[] = [];
    await vi.waitFor(async () => {
      rows = await x<TraceRow>(sqlTag`
        select id::text as id, kind::text as kind, status::text as status, data,
               cost_micro_usd::int as cost
          from traces where subject_id = ${id} order by started_at`);
      expect(rows.every((r) => r.status !== 'running')).toBe(true);
    });
    return rows;
  };
  /** The sweep's own clause (runtime.ts): true while no extract has run for
   *  the file since its last write, so the sweep still queues it. */
  const sweepPicks = async (id: string) => {
    const { and, eq } = await import('drizzle-orm');
    const rows = await m.db
      .select({ id: m.nodes.id })
      .from(m.nodes)
      .where(and(eq(m.nodes.id, id), m.noExtractSinceWriteSql()));
    return rows.length === 1;
  };
  /** The trace of an upload's read: ids and fixed words only. */
  const uploadTrace = (id: string) => ({
    kind: 'pipeline_run',
    data: { fileId: id, source: 'upload', pass: 'file_database' },
  });

  /** Mark a row's extract done, as the extractor leaves it. */
  const completed = (id: string) =>
    x(sqlTag`update nodes set data = data - 'index_work'
      || jsonb_build_object('extract_completed_at', now()::text) where id = ${id}`);

  /** The database's rows and `_meta`, read as a reader would: read-only. */
  const open = (abs: string) => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    return new DatabaseSync(abs, { readOnly: true });
  };

  beforeAll(async () => {
    scratch = await (await import('@mantle/db/test-support')).createMigratedScratchDatabase(URL!);
    process.env.DATABASE_URL = scratch.url;
    process.env.TABLE_DB_DIR = path.join(root, 'tables');
    process.env.MANTLE_FILES_ROOT = path.join(root, 'files');
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    mkdirSync(process.env.MANTLE_FILES_ROOT, { recursive: true });
    m = await import('@mantle/db');
    f = await import('@mantle/files');
    sqlTag = (await import('drizzle-orm')).sql;
    ({ maybeAutoTableSpreadsheet } = await import('./auto-table'));
    const admin = (m.systemDb as unknown as { $client: Parameters<Db['ensureViewerRoles']>[0] })
      .$client;
    anchor = await ensureTestAnchor(admin);
    await su(sqlTag`insert into workspaces (id, owner_id, name)
      values (${team}, ${anchor}, ${`team ${team.slice(0, 8)}`})`);
    // As a brain has it: homes need the Admin workspace.
    await su(sqlTag`insert into workspaces (owner_id, name, is_admin)
      select ${anchor}::uuid, 'Admin', true where mantle_ws_admin_id(${anchor}::uuid) is null`);
    await x(sqlTag`insert into nodes (owner_id, type, title, slug, path)
      values (${anchor}, 'branch', 'files', 'files', 'files') on conflict do nothing`);
    await folderIn(team, FOLDER);
  }, 180_000);

  afterAll(async () => {
    await m?.closeDb();
    await scratch?.drop();
    rmSync(root, { recursive: true, force: true });
  });

  beforeEach(() => {
    reply = grid();
    parserCalls.length = 0;
    h.reads.length = 0;
    h.duringParser = null;
    h.afterWord = null;
    h.kindAnswer = null;
    h.kindCalls.length = 0;
    h.drawing = null;
    f.resetParserFailures();
    vi.stubEnv('PARSER_URL', 'http://parser.test:8095');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown, init?: RequestInit) => {
        parserCalls.push(String(url));
        const hook = h.duringParser;
        h.duringParser = null;
        if (hook) await hook();
        // The body is a stream: read once, so a step run here can read it.
        const body = Buffer.from(await new Response(init?.body ?? null).arrayBuffer());
        const again = { ...init, body };
        return (await csvRun(url, again)) ?? reply(url, again);
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  describe('a new upload', () => {
    it('with no line: the database and the Table, from one parse', async () => {
      const file = await upload(unique('xlsx'), 'workbook one');
      await pass(file.id);
      expect(parserCalls).toHaveLength(1);
      expect(h.reads).toEqual([file.id]);
      expect(await tablesOf(file.id)).toHaveLength(1);
      const sha = await shaOf(file.id);
      expect(namesOf(file.id)).toEqual([sqliteName(sha)]);
      const db = open(f.fileDbPaths(file.id, sha)!.sqlite);
      expect(db.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'delete' });
      expect(db.prepare(`SELECT "Tag", "Size" FROM "Lines" ORDER BY _pos`).all()).toEqual([
        { Tag: 'P-101', Size: 50 },
        { Tag: 'P-102', Size: 80 },
      ]);
      expect(
        db.prepare(`SELECT count(*) AS n FROM t_t1_fts WHERE t_t1_fts MATCH '"P-102"'`).get(),
      ).toEqual({
        n: 1,
      });
      db.close();
    });

    it("an upload's read leaves its file_database step, with no trace open: the pipeline, the result and the time; no file name and no cell", async () => {
      const name = `secret-name-${unique('csv')}`;
      const file = await upload(name, 'tag,size\nCELL-SECRET-9,50\n');
      await pass(file.id);
      const steps = await stepsOf(file.id);
      expect(steps.map((s) => s.name).sort()).toEqual(['auto_table', 'file_database']);
      const db = steps.find((s) => s.name === 'file_database')!;
      expect(db.status).toBe('success');
      expect(db.meta).toMatchObject({ pipeline: 'sheet', status: 'built', tabs: 1, rows: 1 });
      expect(db.meta.readMs).toEqual(expect.any(Number));
      // ONE trace, of the kind a run on demand has, told apart by `source`;
      // both steps are in it.
      const traces = await tracesOf(file.id);
      expect(traces.map(({ kind, data }) => ({ kind, data }))).toEqual([uploadTrace(file.id)]);
      expect(new Set(steps.map((s) => s.trace))).toEqual(new Set([traces[0]!.id]));
      for (const s of steps) {
        const text = JSON.stringify([s.input, s.meta, s.data]);
        expect(text, s.name).not.toContain('secret-name');
        expect(text, s.name).not.toContain('CELL-SECRET');
      }
    });

    it("an upload's read is no extract: no extractor_run, and the sweep still queues the file", async () => {
      const file = await upload(unique('csv'), 'tag,size\nP-101,50\n');
      await pass(file.id);
      expect(namesOf(file.id)).toEqual([sqliteName(await shaOf(file.id))]);
      const traces = await tracesOf(file.id);
      expect(traces.map((t) => t.kind)).toEqual(['pipeline_run']);
      // An extract job that dies after this read is queued again by the
      // sweep: the read's trace does not count as an extract.
      expect(await sweepPicks(file.id)).toBe(true);
      // The same file once an extract has run: the clause lets it go.
      await su(sqlTag`insert into traces (owner_id, kind, subject_id, subject_kind, status,
          started_at, finished_at, created_at)
        values (${anchor}, 'extractor_run', ${file.id}, 'node', 'success', now(), now(), now())`);
      expect(await sweepPicks(file.id)).toBe(false);
    });

    it('a read that fails leaves the step failed, with the code and the time', async () => {
      reply = failing('bad_request', 400);
      const file = await upload(unique('xlsx'), 'workbook failing');
      await expect(pass(file.id)).rejects.toThrow();
      const [db] = (await stepsOf(file.id)).filter((s) => s.name === 'file_database');
      expect(db!.status).toBe('error');
      expect(db!.meta).toMatchObject({
        pipeline: 'sheet',
        status: 'failed',
        reason: 'bad_request',
      });
      expect(db!.meta.readMs).toEqual(expect.any(Number));
    });

    it('with the line: the database and no Table', async () => {
      vi.stubEnv('MANTLE_NO_AUTO_TABLES', '1');
      const file = await upload(unique('xlsx'), 'workbook line');
      await pass(file.id);
      expect(await tablesOf(file.id)).toEqual([]);
      expect(namesOf(file.id)).toEqual([sqliteName(await shaOf(file.id))]);
    });

    it('every sheet with rows is a tab, past the Table cap of 20', async () => {
      const sheets = Array.from({ length: 25 }, (_, i) => ({ ...SHEET, name: `S${i}` }));
      sheets.push({ ...SHEET, name: 'Empty', rows: [] });
      reply = grid(sheets);
      const file = await upload(unique('xlsx'), 'workbook many');
      await pass(file.id);
      const db = open(f.fileDbPaths(file.id, await shaOf(file.id))!.sqlite);
      expect(db.prepare(`SELECT count(*) AS n FROM _tabs`).get()).toEqual({ n: 25 });
      db.close();
      const [t] = await tablesOf(file.id);
      const counts = await x<{ n: number }>(sqlTag`
        select jsonb_array_length(stats->'tabs') as n from tables where node_id = ${t!.id}`);
      expect(counts).toEqual([{ n: 20 }]);
    });

    it('a non-plan XML gets no name and asks no parser', async () => {
      const file = await upload(unique('xml'), '<Invoice><Total>9</Total></Invoice>');
      await pass(file.id);
      expect(namesOf(file.id)).toEqual([]);
      expect(parserCalls).toEqual([]);
    });

    it('an XML with a Project root that is no plan: no-rows, and asks no parser', async () => {
      // The full sniff runs in the core on the bytes in hand (parseFileSheets).
      const file = await upload(unique('xml'), '<Project><Name>x</Name></Project>');
      await pass(file.id);
      const sha = await shaOf(file.id);
      expect(namesOf(file.id)).toEqual([noneName(sha)]);
      expect(await f.readFileDbNone(file.id, sha)).toBe('no-rows');
      expect(parserCalls).toEqual([]);
    });
  });

  describe('the stamp', () => {
    const STAMP = ['pipeline_id', 'pipeline_version', 'pipeline_api', 'shapes'];
    const readStamp = async (id: string, sha: string) =>
      (await import('@mantle/content/file-database')).readFileDbStamp(id, sha);

    it('a database carries the four keys of the pipeline that read it', async () => {
      vi.stubEnv('MANTLE_NO_AUTO_TABLES', '1');
      const file = await upload(unique('csv'), 'tag,size\nP-101,50\n');
      await pass(file.id);
      const sha = await shaOf(file.id);
      const csv = f.readerFor(f.BUILTIN_PIPELINES, 'csv')!;
      const want = {
        pipeline_id: csv.id,
        pipeline_version: csv.version,
        pipeline_api: String(csv.api),
        shapes: '',
      };
      const db = open(f.fileDbPaths(file.id, sha)!.sqlite);
      const rows = db
        .prepare(`SELECT k, v FROM _meta WHERE k IN (${STAMP.map(() => '?').join(', ')})`)
        .all(...STAMP) as { k: string; v: string }[];
      db.close();
      expect(Object.fromEntries(rows.map((r) => [r.k, r.v]))).toEqual(want);
      expect(await readStamp(file.id, sha)).toEqual(want);
      // The node's copy of the stamp (P5): which pipeline read it, at
      // which version, readable with no look into the database.
      expect(((await nodeRow(file.id)).data as Record<string, unknown>).pipeline_read).toEqual({
        id: csv.id,
        name: csv.name,
        version: csv.version,
      });
    });

    it('a packaged reader builds through the same write spot: its rows and its stamp', async () => {
      vi.stubEnv('MANTLE_NO_AUTO_TABLES', '1');
      reply = ran({
        status: 'ok',
        calls: [
          {
            call: 'tool',
            tool: 'file_tabs_write',
            input: { tabs: [SHEET], description: 'A made up plan.' },
          },
        ],
      });
      const file = await upload(unique('xml'), `<Project><Tasks>${randomUUID()}</Tasks></Project>`);
      await pass(file.id);
      expect(parserCalls.map((u) => u.replace(/^https?:\/\/[^/]+/, ''))).toEqual(['/pipeline/run']);
      const sha = await shaOf(file.id);
      const plan = f.readerFor(f.BUILTIN_PIPELINES, 'xml')!;
      expect(await readStamp(file.id, sha)).toEqual({
        pipeline_id: plan.id,
        pipeline_version: plan.version,
        pipeline_api: String(plan.api),
        shapes: '',
      });
      const db = open(f.fileDbPaths(file.id, sha)!.sqlite);
      const meta = db.prepare(`SELECT v FROM _meta WHERE k = 'description'`).get() as { v: string };
      const tabs = db.prepare(`SELECT name FROM _tabs`).all() as { name: string }[];
      db.close();
      expect(meta.v).toBe('A made up plan.');
      expect(tabs.map((t) => t.name)).toEqual(['Lines']);
      // A not_mine of the package: no name, as an XML that is no plan.
      reply = ran({ status: 'not_mine' });
      const other = await upload(
        unique('xml'),
        `<Project><Tasks>${randomUUID()}</Tasks></Project>`,
      );
      await pass(other.id);
      expect(namesOf(other.id)).toEqual([]);
    });

    it('a word has no stamp, and a database from before stamps reads null', async () => {
      const header = await upload(unique('csv'), 'tag,size\n');
      await pass(header.id);
      const sha = await shaOf(header.id);
      expect(await f.readFileDbNone(header.id, sha)).toBe('no-rows');
      expect(await readStamp(header.id, sha)).toBeNull();

      const old = { id: randomUUID(), sha: 'a'.repeat(64) };
      const { writeDocFile } = await import('@mantle/tabledb/write');
      mkdirSync(f.fileDbsDir(), { recursive: true });
      writeDocFile(
        f.fileDbPaths(old.id, old.sha)!.sqlite,
        {
          columns: [{ id: 'c1', name: 'Tag', type: 'text' }],
          rows: [{ id: 'r1', cells: { c1: 'P-101' } }],
        },
        { nodeId: old.id, ownerId: anchor, extraMeta: { description: 'Built before stamps.' } },
      );
      expect(await readStamp(old.id, old.sha)).toBeNull();
      rmSync(f.fileDbPaths(old.id, old.sha)!.sqlite);
    });
  });

  describe('the words', () => {
    const wordOf = async (id: string) => f.readFileDbNone(id, await shaOf(id));

    it('a CSV with a stray quote writes unreadable, and no Table', async () => {
      const file = await upload(unique('csv'), 'tag,size\n"P-101,50\n');
      await pass(file.id);
      expect(await wordOf(file.id)).toBe('unreadable');
      expect(await tablesOf(file.id)).toEqual([]);
    });

    it('no sheets or no rows writes no-rows', async () => {
      const header = await upload(unique('csv'), 'tag,size\n');
      await pass(header.id);
      expect(await wordOf(header.id)).toBe('no-rows');
      reply = grid([]);
      const empty = await upload(unique('xlsx'), 'workbook empty');
      await pass(empty.id);
      expect(await wordOf(empty.id)).toBe('no-rows');
    });

    // Read in part, never refused whole (the ingest program): the
    // database keeps the first rows, the cut is said on the file, and no
    // Table is made of a cut read.
    it('past TABLE_IMPORT_MAX_ROWS the first rows go in, and the cut is said', async () => {
      vi.stubEnv('TABLE_IMPORT_MAX_ROWS', '1');
      const file = await upload(unique('xlsx'), 'workbook rows');
      const { cuts } = await withReadCutSink(() => pass(file.id));
      expect(await wordOf(file.id)).toBeNull();
      expect(namesOf(file.id)).toEqual([sqliteName(await shaOf(file.id))]);
      expect(cuts.database_rows).toEqual({ what: 'rows', read: 1, total: 2, limit: 1 });
      expect(await tablesOf(file.id)).toEqual([]);
    });

    // A long sheet keeps every row (2026-11-24): past the read budget its
    // rows go to a file, never to memory, and the database has them all.
    it('a CSV past the read budget: every row goes in, no cut, no rows file left, no Table', async () => {
      vi.stubEnv('MANTLE_FILE_DB_CSV_MAX_MB', '1');
      const bytes = Buffer.from('tag\n' + 'x\n'.repeat(600_000));
      const file = await upload(unique('csv'), bytes);
      const { cuts } = await withReadCutSink(() => pass(file.id));
      expect(await wordOf(file.id)).toBeNull();
      // Only the database: the rows file is gone.
      const sha = await shaOf(file.id);
      expect(namesOf(file.id)).toEqual([sqliteName(sha)]);
      expect(cuts).toEqual({});
      const { describeWorkbook } = await import('@mantle/tabledb');
      const abs = path.join(f.fileDbsDir(), `${file.id}.${sqliteName(sha)}`);
      expect(describeWorkbook(abs).map((t) => [t.name, t.rowCount])).toEqual([['Sheet1', 600_000]]);
      expect(await tablesOf(file.id)).toEqual([]);
    });

    it('a final too_large writes too-large, and the extract goes on', async () => {
      reply = failing('too_large', 413, true);
      const file = await upload(unique('xlsx'), 'workbook final');
      await pass(file.id);
      expect(await wordOf(file.id)).toBe('too-large');
    });

    it('a second run does nothing: the word holds', async () => {
      const file = await upload(unique('csv'), 'tag,size\n"P-101,50\n');
      await pass(file.id);
      h.reads.length = 0;
      vi.stubEnv('MANTLE_NO_AUTO_TABLES', '1');
      await pass(file.id);
      expect(h.reads).toEqual([]);
    });
  });

  describe('an error that is no verdict', () => {
    it('a workbook timeout throws fatal and writes no name; the retry builds', async () => {
      reply = failing('timeout', 504);
      const file = await upload(unique('xlsx'), 'workbook timeout');
      // A window a run of these bytes kept (window-stage.ts): a read that
      // throws leaves it for the retry, and the build that ends removes it.
      const sha = await shaOf(file.id);
      const stage = `${sha.slice(0, 16)}.stage-0123456789abcdef-1.json`;
      expect(await f.writeWindowStage(file.id, sha, '0123456789abcdef', 1, '{}')).toBe(true);
      await expect(pass(file.id)).rejects.toMatchObject({ fatalToExtract: true, code: 'timeout' });
      expect(namesOf(file.id)).toEqual([stage]);
      reply = grid();
      await pass(file.id);
      expect(namesOf(file.id)).toEqual([sqliteName(await shaOf(file.id))]);
      expect(await tablesOf(file.id)).toHaveLength(1);
    });

    it('a retryable too_large throws fatal; the retry builds', async () => {
      reply = failing('too_large', 413);
      const file = await upload(unique('xlsx'), 'workbook too large');
      await expect(pass(file.id)).rejects.toMatchObject({ fatalToExtract: true });
      expect(namesOf(file.id)).toEqual([]);
      reply = grid();
      await pass(file.id);
      expect(namesOf(file.id)).toEqual([sqliteName(await shaOf(file.id))]);
    });

    it("a second timeout is the file's for good: unreadable", async () => {
      reply = failing('timeout', 504);
      const file = await upload(unique('xlsx'), 'workbook twice');
      await expect(pass(file.id)).rejects.toMatchObject({ fatalToExtract: true });
      await pass(file.id);
      expect(await f.readFileDbNone(file.id, await shaOf(file.id))).toBe('unreadable');
    });

    it('bad_request throws fatal and writes no name', async () => {
      reply = failing('bad_request', 400);
      const file = await upload(unique('xlsx'), 'workbook bad request');
      await expect(pass(file.id)).rejects.toMatchObject({
        fatalToExtract: true,
        code: 'bad_request',
      });
      expect(namesOf(file.id)).toEqual([]);
    });

    it('a parser that is unavailable throws, and writes no name', async () => {
      reply = failing('unavailable', 503);
      const file = await upload(unique('xlsx'), 'workbook down');
      await expect(pass(file.id)).rejects.toMatchObject({ code: 'unavailable' });
      expect(namesOf(file.id)).toEqual([]);
    });

    it('a row with no valid sha256 makes no retry: the Table path, as today', async () => {
      const file = await upload(unique('xlsx'), 'workbook no sha');
      await x(sqlTag`update nodes set data = data - 'sha256' where id = ${file.id}`);
      reply = failing('timeout', 504);
      await expect(pass(file.id)).resolves.toBeUndefined();
      expect(parserCalls).toHaveLength(1);
      expect(namesOf(file.id)).toEqual([]);
      reply = grid();
      await pass(file.id);
      expect(namesOf(file.id)).toEqual([]);
      expect(await tablesOf(file.id)).toHaveLength(1);
    });

    it('a row with no valid sha256, with the line: no read at all', async () => {
      vi.stubEnv('MANTLE_NO_AUTO_TABLES', '1');
      const file = await upload(unique('xlsx'), 'workbook no sha line');
      await x(sqlTag`update nodes set data = data - 'sha256' where id = ${file.id}`);
      await pass(file.id);
      expect(h.reads).toEqual([]);
      expect(parserCalls).toEqual([]);
    });
  });

  describe('an old file', () => {
    it('a title change makes no read and no parser call, with a Table', async () => {
      const file = await upload(unique('xlsx'), 'workbook title');
      await pass(file.id);
      await completed(file.id);
      // An old file: no name of its bytes, only its Table.
      await f.removeFileDbNames(file.id);
      h.reads.length = 0;
      parserCalls.length = 0;
      await x(sqlTag`update nodes set title = 'renamed',
        data = data || '{"index_work":"embed"}'::jsonb where id = ${file.id}`);
      await pass(file.id);
      expect(h.reads).toEqual([]);
      expect(parserCalls).toEqual([]);
      expect(namesOf(file.id)).toEqual([]);
    });

    it('a title change with the line and no Table makes no parser call either', async () => {
      vi.stubEnv('MANTLE_NO_AUTO_TABLES', '1');
      const file = await upload(unique('xlsx'), 'workbook title line');
      await completed(file.id);
      await pass(file.id);
      expect(h.reads).toEqual([]);
      expect(parserCalls).toEqual([]);
    });

    it('a parked or skipped row is not pending', async () => {
      vi.stubEnv('MANTLE_NO_AUTO_TABLES', '1');
      for (const key of ['extract_skipped', 'extract_parked']) {
        const file = await upload(unique('xlsx'), `workbook ${key}`);
        await x(sqlTag`update nodes
          set data = data || jsonb_build_object(${key}::text, 'x') where id = ${file.id}`);
        await pass(file.id);
        expect(h.reads, key).toEqual([]);
      }
    });

    it('a flip back to full: the stamp says pending, with the marker kept', async () => {
      vi.stubEnv('MANTLE_NO_AUTO_TABLES', '1');
      const file = await upload(unique('xlsx'), 'workbook flip back');
      await completed(file.id);
      await x(sqlTag`update nodes set data = data || '{"index_work":"extract"}'::jsonb
        where id = ${file.id}`);
      await pass(file.id);
      expect(namesOf(file.id)).toEqual([sqliteName(await shaOf(file.id))]);
    });
  });

  describe('a replace', () => {
    it('with no line builds the new database, and the Table stays', async () => {
      const name = unique('xlsx');
      const file = await upload(name, 'version one');
      await pass(file.id);
      await completed(file.id);
      const [table] = await tablesOf(file.id);
      const oldSha = await shaOf(file.id);
      const again = await upload(name, 'version two');
      expect(again.id).toBe(file.id);
      const newSha = await shaOf(file.id);
      expect(newSha).not.toBe(oldSha);
      await pass(file.id);
      expect(namesOf(file.id)).toEqual([sqliteName(newSha)]);
      expect((await tablesOf(file.id)).map((t) => t.id)).toEqual([table!.id]);
    });

    it('bytes that changed under the row: no name, and the new extract builds', async () => {
      vi.stubEnv('MANTLE_NO_AUTO_TABLES', '1');
      const name = unique('xlsx');
      const file = await upload(name, 'the old bytes');
      const stale = await nodeRow(file.id);
      await upload(name, 'the new bytes');
      await maybeAutoTableSpreadsheet(stale, anchor);
      expect(namesOf(file.id)).toEqual([]);
      await pass(file.id);
      expect(namesOf(file.id)).toEqual([sqliteName(await shaOf(file.id))]);
    });

    it('during the parse: no name of the old bytes', async () => {
      vi.stubEnv('MANTLE_NO_AUTO_TABLES', '1');
      const name = unique('xlsx');
      const file = await upload(name, 'parsed while replaced');
      h.duringParser = async () => {
        await upload(name, 'replaced while parsed');
      };
      await pass(file.id);
      expect(namesOf(file.id)).toEqual([]);
      await pass(file.id);
      expect(namesOf(file.id)).toEqual([sqliteName(await shaOf(file.id))]);
    });

    it("bytes on disk that are not the row's: no name, with the row unchanged", async () => {
      vi.stubEnv('MANTLE_NO_AUTO_TABLES', '1');
      const name = unique('xlsx');
      const file = await upload(name, 'what the row names');
      writeFileSync(f.diskPathForFile(FOLDER, name)!, 'what the disk holds now');
      await pass(file.id);
      expect(parserCalls).toHaveLength(1);
      expect(namesOf(file.id)).toEqual([]);
    });

    it('during the parse: nothing is written at all, not even for a moment', async () => {
      vi.stubEnv('MANTLE_NO_AUTO_TABLES', '1');
      reply = grid([]);
      const name = unique('xlsx');
      const file = await upload(name, 'word while replaced');
      const wrote = vi.fn(async () => undefined);
      h.afterWord = wrote;
      h.duringParser = async () => {
        await upload(name, 'replaced before the word');
      };
      await pass(file.id);
      expect(wrote).not.toHaveBeenCalled();
    });

    it('during the write: the old name goes, and the new one stays', async () => {
      vi.stubEnv('MANTLE_NO_AUTO_TABLES', '1');
      const name = unique('csv');
      const file = await upload(name, 'tag,size\n"P-101,50\n');
      h.afterWord = async () => {
        await upload(name, 'tag,size\nP-101,50\n');
        await f.writeFileDbNone(file.id, await shaOf(file.id), 'no-rows');
      };
      await pass(file.id);
      expect(namesOf(file.id)).toEqual([noneName(await shaOf(file.id))]);
    });

    it('older names of the file go once a new one lands', async () => {
      vi.stubEnv('MANTLE_NO_AUTO_TABLES', '1');
      const file = await upload(unique('xlsx'), 'older names');
      mkdirSync(f.fileDbsDir(), { recursive: true });
      writeFileSync(path.join(f.fileDbsDir(), `${file.id}.0123456789abcdef.sqlite`), 'old');
      writeFileSync(path.join(f.fileDbsDir(), `${file.id}.fedcba9876543210.none`), 'no-rows');
      await pass(file.id);
      expect(namesOf(file.id)).toEqual([sqliteName(await shaOf(file.id))]);
    });
  });

  describe('a private flip', () => {
    const makePrivate = (id: string) =>
      x(sqlTag`update nodes set data = data || '{"indexing":"metadata"}'::jsonb where id = ${id}`);

    it('during the parse: nothing readable', async () => {
      const file = await upload(unique('xlsx'), 'private while parsed');
      vi.stubEnv('MANTLE_NO_AUTO_TABLES', '1');
      h.duringParser = () => makePrivate(file.id).then(() => undefined);
      await pass(file.id);
      expect(namesOf(file.id)).toEqual([]);
    });

    it('during the parse, on a box with no line: no database and no Table', async () => {
      const file = await upload(unique('xlsx'), 'private while parsed, no line');
      h.duringParser = () => makePrivate(file.id).then(() => undefined);
      await pass(file.id);
      expect(parserCalls).toHaveLength(1);
      expect(namesOf(file.id)).toEqual([]);
      expect(await tablesOf(file.id)).toEqual([]);
    });

    it('during the parse: nothing is written at all, not even for a moment', async () => {
      vi.stubEnv('MANTLE_NO_AUTO_TABLES', '1');
      reply = grid([]);
      const file = await upload(unique('xlsx'), 'private before the word');
      const wrote = vi.fn(async () => undefined);
      h.afterWord = wrote;
      h.duringParser = () => makePrivate(file.id).then(() => undefined);
      await pass(file.id);
      expect(wrote).not.toHaveBeenCalled();
    });

    it('during the write: every name goes', async () => {
      vi.stubEnv('MANTLE_NO_AUTO_TABLES', '1');
      const file = await upload(unique('csv'), 'tag,size\n"P-101,50\n');
      h.afterWord = () => makePrivate(file.id).then(() => undefined);
      await pass(file.id);
      expect(namesOf(file.id)).toEqual([]);
    });

    it("a folder flag counts the same as the file's own", async () => {
      vi.stubEnv('MANTLE_NO_AUTO_TABLES', '1');
      const file = await upload(unique('xlsx'), 'in a flagged folder');
      h.duringParser = async () => {
        await x(sqlTag`update nodes set data = data || '{"indexing":"metadata"}'::jsonb
          where owner_id = ${anchor} and type = 'branch' and path = ${FOLDER}::ltree`);
      };
      try {
        await pass(file.id);
        expect(namesOf(file.id)).toEqual([]);
      } finally {
        await x(sqlTag`update nodes set data = data - 'indexing'
          where owner_id = ${anchor} and type = 'branch' and path = ${FOLDER}::ltree`);
      }
    });

    it('a row deleted during the parse: no name', async () => {
      vi.stubEnv('MANTLE_NO_AUTO_TABLES', '1');
      const file = await upload(unique('xlsx'), 'gone while parsed');
      h.duringParser = async () => {
        await m.withNodeDeleteHeads([file.id], (tx) =>
          tx.execute(sqlTag`delete from nodes where id = ${file.id}`),
        );
      };
      const row = await nodeRow(file.id);
      await maybeAutoTableSpreadsheet(row, anchor);
      expect(namesOf(file.id)).toEqual([]);
    });
  });

  describe('two isolated tries', () => {
    it('a failed database write is logged, and the Table still lands', async () => {
      const blocker = f.fileDbsDir();
      const aside = `${blocker}.aside`;
      const had = existsSync(blocker);
      if (had) (await import('node:fs')).renameSync(blocker, aside);
      writeFileSync(blocker, 'a file where the folder goes');
      const seen = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        const file = await upload(unique('xlsx'), 'database write fails');
        await pass(file.id);
        expect(await tablesOf(file.id)).toHaveLength(1);
        expect(seen.mock.calls.flat().join(' ')).toContain('file database failed');
      } finally {
        seen.mockRestore();
        rmSync(blocker, { force: true });
        if (had) (await import('node:fs')).renameSync(aside, blocker);
      }
    });

    it('a failed Table still leaves the database, and throws to the caller', async () => {
      const dead = randomUUID();
      await su(sqlTag`insert into workspaces (id, owner_id, name)
        values (${dead}, ${anchor}, ${`dead ${dead.slice(0, 8)}`})`);
      const folder = `files.dead_${dead.slice(0, 8)}`;
      await folderIn(dead, folder);
      const file = await upload(unique('xlsx'), 'table fails', dead, folder);
      await su(sqlTag`update workspaces set archived_at = now() where id = ${dead}`);
      // An archived home gives the part no live home: the Table's failure,
      // thrown as today, after the database has landed.
      await expect(pass(file.id)).rejects.toThrow(/live home/);
      expect(namesOf(file.id)).toEqual([sqliteName(await shaOf(file.id))]);
      expect(await tablesOf(file.id)).toEqual([]);
    });
  });

  describe('a delete', () => {
    it('by id removes the names', async () => {
      const file = await upload(unique('xlsx'), 'deleted by id');
      await pass(file.id);
      expect(namesOf(file.id)).toHaveLength(1);
      const res = await f.deleteFileById({ ownerId: anchor, fileId: file.id, deleteDerived: true });
      expect(res.ok).toBe(true);
      expect(namesOf(file.id)).toEqual([]);
    });

    it('by path removes the names', async () => {
      vi.stubEnv('MANTLE_NO_AUTO_TABLES', '1');
      const name = unique('csv');
      const file = await upload(name, 'tag,size\n"P-101,50\n');
      await pass(file.id);
      expect(namesOf(file.id)).toHaveLength(1);
      const res = await f.deleteFileByPath({
        ownerId: anchor,
        parentPath: FOLDER,
        filename: name,
      });
      expect(res.ok).toBe(true);
      expect(namesOf(file.id)).toEqual([]);
    });

    it('inside an outer transaction the names wait for its commit', async () => {
      vi.stubEnv('MANTLE_NO_AUTO_TABLES', '1');
      const file = await upload(unique('xlsx'), 'deleted in a transaction');
      await pass(file.id);
      await expect(
        m.withSystemTx(async () => {
          const res = await f.deleteFileById({ ownerId: anchor, fileId: file.id });
          expect(res.ok).toBe(true);
          expect(namesOf(file.id)).toHaveLength(1);
          throw new Error('the caller failed');
        }),
      ).rejects.toThrow('the caller failed');
      // Rolled back: the row is there, and so are its names.
      expect((await nodeRow(file.id)).id).toBe(file.id);
      expect(namesOf(file.id)).toHaveLength(1);

      await m.withSystemTx(async () => {
        expect((await f.deleteFileById({ ownerId: anchor, fileId: file.id })).ok).toBe(true);
        expect(namesOf(file.id)).toHaveLength(1);
      });
      expect(namesOf(file.id)).toEqual([]);
    });

    it('a refused delete keeps them', async () => {
      const file = await upload(unique('xlsx'), 'keeps its table');
      await pass(file.id);
      const res = await f.deleteFileById({ ownerId: anchor, fileId: file.id });
      expect(res).toMatchObject({ ok: false, reason: 'has_derived' });
      expect(namesOf(file.id)).toHaveLength(1);
    });
  });

  describe('a PDF', () => {
    /** The parser's answer for a one-page PDF of this kind. */
    const PAGE = (kind: string) => ({
      page: 1,
      status: 'ok',
      class: kind === 'document' ? 'text' : 'vector_text',
      size: 'a1',
      widthMm: 841,
      heightMm: 594,
      rotate: 0,
      chars: 4000,
      runs: 700,
      hiddenShare: 0,
      imageCover: 0,
      segments: 20000,
      axes: { h: 0.6, v: 0.3, iso: 0.01, other: 0.09, longMm: 60000 },
      tagLike: 40,
      instruments: 30,
      lineNumbers: 12,
      markups: 0,
      markupsWithText: 0,
      kind,
      eye: null,
    });
    /** The page facts of the case, read by the real steps run in this
     *  process (the parser's pipelineRun job). */
    const drawing = (kind: string, sample = '', allRead = true, rows?: unknown): Reply => {
      h.drawing = {
        numPages: 1,
        pageCountMayBeShort: false,
        largeImageNotRead: false,
        allRead,
        kind,
        sample,
        pages: [{ ...PAGE(kind), ...(rows ? { rows } : {}) }],
      };
      return (url, init) => inProcessPipelineFetch()(url, init);
    };
    const RUN = 'http://parser.test:8095/pipeline/run';
    const fileTab = (id: string, sha: string) => {
      const db = open(f.fileDbPaths(id, sha)!.sqlite);
      const row = db.prepare(`SELECT * FROM "File"`).get() as Record<string, unknown>;
      const pages = db.prepare(`SELECT "Page", "Kind", "Line numbers" FROM "Pages"`).all();
      const meta = db.prepare(`SELECT v FROM _meta WHERE k = 'description'`).get() as { v: string };
      db.close();
      return { row, pages, description: meta.v };
    };

    it('a P&ID by the rules gets its database, and never a Table', async () => {
      reply = drawing('pid');
      const file = await upload(unique('pdf'), 'a made-up drawing');
      await pass(file.id);
      // The router's job, then the reader's, then Links (its Pages tab).
      expect(parserCalls).toEqual([RUN, RUN, RUN]);
      expect(h.kindCalls).toEqual([]);
      // No line set: a workbook would get a Table here. A PDF does not.
      expect(await tablesOf(file.id)).toEqual([]);
      const sha = await shaOf(file.id);
      expect(namesOf(file.id)).toEqual([sqliteName(sha)]);
      const { row, pages, description } = fileTab(file.id, sha);
      expect(row).toMatchObject({ Kind: 'pid', 'Kind source': 'rules', Pages: 1 });
      expect(pages).toEqual([{ Page: 1, Kind: 'pid', 'Line numbers': 12 }]);
      expect(description).toMatch(/piping and instrument diagram/);
    });

    it('the words, tags, line numbers and markups of a page land in four tabs', async () => {
      // One page with the rows the parser sends (packages/files/src/pdf-rows.ts).
      // Made-up values.
      const box = [0.1, 0.2, 0.15, 0.22];
      const rows = {
        words: [
          {
            line: 1,
            text: 'FT-1001',
            box,
            angle: 0,
            sizeMm: 2.5,
            hidden: false,
            spaced: false,
            region: 'body',
          },
          {
            line: 2,
            text: '2"-P-1001',
            box,
            angle: 90,
            sizeMm: 2,
            hidden: true,
            spaced: false,
            region: 'template',
          },
          {
            line: 3,
            text: 'P-101A/B',
            box,
            angle: 0,
            sizeMm: 3,
            hidden: false,
            spaced: true,
            region: 'title_block',
          },
        ],
        tags: [
          {
            tag: 'FT-1001',
            key: 'FT1001',
            raw: 'FT-1001',
            type: 'instrument',
            unit: '',
            letters: 'FT',
            number: '1001',
            source: 'text',
            word: 0,
            confidence: 0.95,
            box,
          },
          {
            tag: 'P-101A',
            key: 'P101A',
            raw: 'P-101A/B',
            type: 'equipment',
            unit: '',
            letters: 'P',
            number: '101A',
            source: 'text',
            word: 2,
            confidence: 0.4,
            box,
          },
          {
            tag: 'P-101B',
            key: 'P101B',
            raw: 'P-101A/B',
            type: 'equipment',
            unit: '',
            letters: 'P',
            number: '101B',
            source: 'text',
            word: 2,
            confidence: 0.4,
            box,
          },
          {
            tag: 'PT-2002',
            key: 'PT2002',
            raw: 'PT-2002',
            type: 'instrument',
            unit: '',
            letters: 'PT',
            number: '2002',
            source: 'markup',
            word: -1,
            confidence: 0.95,
            box,
          },
        ],
        lines: [
          {
            line: '2"-P-1001',
            raw: '2"-P-1001',
            size: '2"',
            serial: '1001',
            source: 'text',
            word: 1,
            confidence: 0.95,
            box,
          },
        ],
        markups: [
          {
            kind: 'FreeText',
            text: 'CHECK PT-2002',
            author: 'A PERSON',
            box,
            besideKind: 'Line',
            besideBox: box,
          },
          { kind: 'Line', text: '', author: '', box, besideKind: '', besideBox: null },
        ],
        account: {
          words: 3,
          tagLike: 3,
          asInstrument: 1,
          asEquipment: 1,
          asLine: 1,
          rejected: 0,
          otherTagTokens: 0,
          fromLists: 1,
          bubbles: 0,
        },
      };
      reply = drawing('pid', '', true, rows);
      const file = await upload(unique('pdf'), 'a made-up drawing with rows');
      await pass(file.id);
      const sha = await shaOf(file.id);
      const db = open(f.fileDbPaths(file.id, sha)!.sqlite);
      const all = (q: string) => db.prepare(q).all() as Record<string, unknown>[];
      try {
        expect(
          all(
            `SELECT "Page", "Line", "Text", "Hidden", "Spaced", "Region", "Source", "Confidence", "X0", "Y1" FROM "Texts" ORDER BY "Line"`,
          ),
        ).toEqual([
          {
            Page: 1,
            Line: 1,
            Text: 'FT-1001',
            Hidden: 0,
            Spaced: 0,
            Region: 'body',
            Source: 'text',
            Confidence: 1,
            X0: 0.1,
            Y1: 0.22,
          },
          {
            Page: 1,
            Line: 2,
            Text: '2"-P-1001',
            Hidden: 1,
            Spaced: 0,
            Region: 'template',
            Source: 'text',
            Confidence: 1,
            X0: 0.1,
            Y1: 0.22,
          },
          {
            Page: 1,
            Line: 3,
            Text: 'P-101A/B',
            Hidden: 0,
            Spaced: 1,
            Region: 'title_block',
            Source: 'text',
            Confidence: 0.75,
            X0: 0.1,
            Y1: 0.22,
          },
        ]);
        // A tag takes the region and the hidden flag of its word; a markup's tag is in the body.
        expect(
          all(
            `SELECT "Tag", "Key", "Type", "Letters", "Number", "Source", "Region", "Hidden", "Confidence" FROM "Tags" ORDER BY "Tag"`,
          ),
        ).toEqual([
          {
            Tag: 'FT-1001',
            Key: 'FT1001',
            Type: 'instrument',
            Letters: 'FT',
            Number: '1001',
            Source: 'text',
            Region: 'body',
            Hidden: 0,
            Confidence: 0.95,
          },
          {
            Tag: 'P-101A',
            Key: 'P101A',
            Type: 'equipment',
            Letters: 'P',
            Number: '101A',
            Source: 'text',
            Region: 'title_block',
            Hidden: 0,
            Confidence: 0.4,
          },
          {
            Tag: 'P-101B',
            Key: 'P101B',
            Type: 'equipment',
            Letters: 'P',
            Number: '101B',
            Source: 'text',
            Region: 'title_block',
            Hidden: 0,
            Confidence: 0.4,
          },
          {
            Tag: 'PT-2002',
            Key: 'PT2002',
            Type: 'instrument',
            Letters: 'PT',
            Number: '2002',
            Source: 'markup',
            Region: 'body',
            Hidden: 0,
            Confidence: 0.95,
          },
        ]);
        expect(
          all(`SELECT "Line number", "Size", "Serial", "Source", "Region", "Hidden" FROM "Lines"`),
        ).toEqual([
          {
            'Line number': '2"-P-1001',
            Size: '2"',
            Serial: '1001',
            Source: 'text',
            Region: 'template',
            Hidden: 1,
          },
        ]);
        expect(
          all(
            `SELECT "Kind", "Text", "Author", "Beside kind", "Beside X0" FROM "Markups" ORDER BY "Kind"`,
          ),
        ).toEqual([
          {
            Kind: 'FreeText',
            Text: 'CHECK PT-2002',
            Author: 'A PERSON',
            'Beside kind': 'Line',
            'Beside X0': 0.1,
          },
          { Kind: 'Line', Text: null, Author: null, 'Beside kind': null, 'Beside X0': null },
        ]);
        // The page's account: the four counts add up to its tag-like tokens.
        const [page] = all(
          `SELECT "Words", "As instrument", "As equipment", "As line number", "Rejected tag-like", "Tags from lists" FROM "Pages"`,
        );
        expect(page).toEqual({
          Words: 3,
          'As instrument': 1,
          'As equipment': 1,
          'As line number': 1,
          'Rejected tag-like': 0,
          'Tags from lists': 1,
        });
        const meta = all(`SELECT v FROM _meta WHERE k = 'description'`)[0] as { v: string };
        expect(meta.v).toMatch(/Texts: a word a row/);
      } finally {
        db.close();
      }
      // No model: the rules named it, and only the parser was called: the
      // router, the reader, and Site tags (on in every workspace) on the
      // Texts tab, and Links on its Pages tab.
      expect(h.kindCalls).toEqual([]);
      expect(parserCalls).toEqual([RUN, RUN, RUN, RUN]);
    });

    it('the same bytes are not read or asked about again', async () => {
      reply = drawing('unsure', 'A MADE UP TITLE OF A MADE UP DRAWING SHEET');
      h.kindAnswer = {
        kind: 'equipment_drawing',
        confidence: 0.9,
        model: 'm',
        mode: 'live',
        used: true,
      };
      const file = await upload(unique('pdf'), 'an unsure drawing');
      await pass(file.id);
      expect(h.kindCalls).toEqual(['unsure']);
      const sha = await shaOf(file.id);
      expect(fileTab(file.id, sha).row).toMatchObject({
        Kind: 'equipment_drawing',
        'Kind source': 'decider',
        'Rules kind': 'unsure',
        'Decider answer': 'equipment_drawing',
      });
      // The extract again, on the same bytes: the database is the record.
      await pass(file.id);
      await pass(file.id);
      // One read: the router's two steps (the second takes the answer) and
      // the reader's job, then Links.
      expect(parserCalls).toEqual([RUN, RUN, RUN, RUN]);
      expect(h.kindCalls).toEqual(['unsure']);
      expect(h.reads).toEqual([file.id]);
    });

    it('a read again keeps the decided kind and the decider columns, with no ask and no router', async () => {
      const { buildFileDatabase } = await import('@mantle/content/file-database');
      reply = drawing('unsure', 'A MADE UP TITLE OF A MADE UP DRAWING SHEET');
      h.kindAnswer = { kind: 'pfd', confidence: 0.91, model: 'm', mode: 'live', used: true };
      const file = await upload(unique('pdf'), 'an unsure drawing, read again');
      await pass(file.id);
      const sha = await shaOf(file.id);
      const first = fileTab(file.id, sha).row;
      expect(first).toMatchObject({ Kind: 'pfd', 'Kind source': 'decider' });
      parserCalls.length = 0;
      const node = await nodeRow(file.id);
      const loaded = (await f.readFileNodeBytes(node as never))!;
      const out = await buildFileDatabase({
        fileId: file.id,
        ownerId: anchor,
        sha256: sha,
        bytes: loaded.bytes,
        filename: loaded.filename,
      });
      expect(out).toMatchObject({ status: 'built' });
      // The reader's job and Links': the router did not run and no model was asked.
      expect(parserCalls).toEqual([RUN, RUN]);
      expect(h.kindCalls).toEqual(['unsure']);
      // The same File tab; only the row id of the new write is new.
      const { _rid: _a, ...again } = fileTab(file.id, sha).row;
      const { _rid: _b, ...kept } = first;
      expect(again).toEqual(kept);
    });

    describe('a read again: one read, one conditional write (ruling B)', () => {
      /** A read again of the file as `pipeline_run` and the re-read make it. */
      const again = async (id: string) => {
        const { buildFileDatabase } = await import('@mantle/content/file-database');
        const loaded = (await f.readFileNodeBytes((await nodeRow(id)) as never))!;
        return buildFileDatabase({
          fileId: id,
          ownerId: anchor,
          sha256: await shaOf(id),
          bytes: loaded.bytes,
          filename: loaded.filename,
        });
      };
      const bytesOf = async (id: string) =>
        readFileSync(f.fileDbPaths(id, await shaOf(id))!.sqlite);

      it("an older read's no-rows (the decider's document): skipped not-drawing, no job, no ask, the word stays", async () => {
        // No read gives the word now (the decider's document is never
        // used); a file an older read gave it to keeps it.
        reply = drawing('unsure', 'A MADE UP TITLE OF A MADE UP LETTER PAGE');
        const file = await upload(unique('pdf'), 'a letter with a border, read again');
        const sha = await shaOf(file.id);
        await f.writeFileDbNone(file.id, sha, 'no-rows');
        expect(namesOf(file.id)).toEqual([noneName(sha)]);
        parserCalls.length = 0;
        expect(await again(file.id)).toEqual({ status: 'skipped', reason: 'not-drawing' });
        expect(parserCalls).toEqual([]);
        expect(h.kindCalls).toEqual([]);
        expect(namesOf(file.id)).toEqual([noneName(sha)]);
      });

      it('a stored state that cannot be read fails closed: skipped kept, no job, the file as it was', async () => {
        reply = drawing('pid');
        const file = await upload(unique('pdf'), 'a drawing whose database is not readable');
        await pass(file.id);
        const abs = f.fileDbPaths(file.id, await shaOf(file.id))!.sqlite;
        writeFileSync(abs, 'not a database');
        parserCalls.length = 0;
        expect(await again(file.id)).toEqual({ status: 'skipped', reason: 'kept' });
        expect(parserCalls).toEqual([]);
        expect(readFileSync(abs, 'utf8')).toBe('not a database');
      });

      it('a poorer read (a page not read whole this time) writes nothing and no word', async () => {
        reply = drawing('pid');
        const file = await upload(unique('pdf'), 'a drawing read poorer the second time');
        await pass(file.id);
        const before = await bytesOf(file.id);
        // The parser was busy: the page ran over its time.
        reply = drawing('pid');
        h.drawing = {
          ...(h.drawing as object),
          allRead: false,
          pages: [{ ...PAGE('pid'), status: 'too_large' }],
        };
        parserCalls.length = 0;
        expect(await again(file.id)).toEqual({ status: 'skipped', reason: 'kept' });
        expect(parserCalls).toEqual([RUN]);
        expect(await bytesOf(file.id)).toEqual(before);
        expect(namesOf(file.id)).toHaveLength(1);
      });

      it('a read again past the import cap (too-large) leaves the database and writes no word', async () => {
        reply = drawing('pid');
        const file = await upload(unique('pdf'), 'a drawing over the cap the second time');
        await pass(file.id);
        const sha = await shaOf(file.id);
        const before = await bytesOf(file.id);
        vi.stubEnv('TABLE_IMPORT_MAX_ROWS', '1');
        reply = drawing('pid');
        expect(await again(file.id)).toEqual({ status: 'skipped', reason: 'kept' });
        expect(await bytesOf(file.id)).toEqual(before);
        expect(namesOf(file.id)).toEqual([sqliteName(sha)]);
      });

      it('a read again that fails leaves the database and writes no word', async () => {
        reply = drawing('pid');
        const file = await upload(unique('pdf'), 'a drawing whose read again fails');
        await pass(file.id);
        const sha = await shaOf(file.id);
        const before = await bytesOf(file.id);
        reply = failing('failed', 422, true);
        expect(await again(file.id)).toEqual({ status: 'skipped', reason: 'kept' });
        expect(await bytesOf(file.id)).toEqual(before);
        expect(namesOf(file.id)).toEqual([sqliteName(sha)]);
      });

      it('a database that changed since the one read is not overwritten', async () => {
        reply = drawing('pid');
        const file = await upload(unique('pdf'), 'a drawing written during its read again');
        await pass(file.id);
        const abs = f.fileDbPaths(file.id, await shaOf(file.id))!.sqlite;
        // Another write lands while the reader's job runs (a sketch read's,
        // say): here the same rows with a new mtime.
        h.duringParser = async () => {
          const later = new Date(Date.now() + 60_000);
          utimesSync(abs, later, later);
        };
        const between = statSync(abs);
        expect(await again(file.id)).toEqual({ status: 'skipped', reason: 'kept' });
        const now = statSync(abs);
        expect([now.ino, now.size]).toEqual([between.ino, between.size]);
        expect(now.mtimeMs).toBeGreaterThan(between.mtimeMs);
        expect(namesOf(file.id)).toHaveLength(1);
      });

      it('a read again with nothing changed and a read as good writes, keeping a decided kind with zero asks', async () => {
        reply = drawing('unsure', 'A MADE UP TITLE OF A MADE UP DRAWING SHEET');
        h.kindAnswer = { kind: 'pfd', confidence: 0.91, model: 'm', mode: 'live', used: true };
        const file = await upload(unique('pdf'), 'an unsure drawing, read again twice');
        await pass(file.id);
        h.kindCalls.length = 0;
        expect(await again(file.id)).toMatchObject({ status: 'built' });
        expect(await again(file.id)).toMatchObject({ status: 'built' });
        expect(h.kindCalls).toEqual([]);
        expect(fileTab(file.id, await shaOf(file.id)).row).toMatchObject({
          Kind: 'pfd',
          'Kind source': 'decider',
          'Decider answer': 'pfd',
        });
      });
    });

    it('a document is a book (rules 4): the decider is not asked, and the book reader reads it', async () => {
      reply = drawing('document');
      const file = await upload(unique('pdf'), 'a letter');
      // The book reader is Python in the parser image, which this stub is
      // not: its first job is refused, and the pass is tried again later.
      await expect(pass(file.id)).rejects.toThrow();
      expect(namesOf(file.id)).toEqual([]);
      expect(h.kindCalls).toEqual([]);
      expect(await tablesOf(file.id)).toEqual([]);
    });

    it('with no answer an unsure file keeps a database that says unsure', async () => {
      reply = drawing('unsure', 'A MADE UP TITLE OF A MADE UP DRAWING SHEET');
      const file = await upload(unique('pdf'), 'unsure, decider off');
      await pass(file.id);
      expect(h.kindCalls).toEqual(['unsure']);
      expect(fileTab(file.id, await shaOf(file.id)).row).toMatchObject({
        Kind: 'unsure',
        'Kind source': 'rules',
        'Decider answer': null,
      });
    });

    it('a shadow answer is kept beside the kind and never used: the kind stays unsure', async () => {
      reply = drawing('unsure', 'A MADE UP TITLE OF A MADE UP DRAWING SHEET');
      h.kindAnswer = { kind: 'pid', confidence: 0.95, model: 'm', mode: 'shadow', used: false };
      const file = await upload(unique('pdf'), 'unsure, decider in shadow');
      await pass(file.id);
      expect(h.kindCalls).toEqual(['unsure']);
      expect(fileTab(file.id, await shaOf(file.id)).row).toMatchObject({
        Kind: 'unsure',
        'Kind source': 'rules',
        'Rules kind': 'unsure',
        'Decider answer': 'pid',
        'Decider mode': 'shadow',
      });
      // The database is the record: these bytes are not asked about again.
      await pass(file.id);
      expect(h.kindCalls).toEqual(['unsure']);
    });

    it.each([
      ['equipment_drawing', 'DRAWING SHEET'],
      ['document', 'LETTER PAGE'],
    ])(
      "the decider's ask (%s) is a step of the upload's trace, with its cost",
      async (answer, page) => {
        reply = drawing('unsure', `A MADE UP TITLE OF A MADE UP ${page}`);
        h.kindAnswer = { kind: answer, confidence: 0.9, model: 'm', mode: 'live', used: true };
        const file = await upload(unique('pdf'), `an unsure file, decided ${answer}`);
        await pass(file.id);
        expect(h.kindCalls).toEqual(['unsure']);
        const sha = await shaOf(file.id);
        // The decider's document is never used: the file keeps its
        // database, with the answer in it, and the trace holds its cost.
        expect(namesOf(file.id)).toEqual([sqliteName(sha)]);
        const traces = await tracesOf(file.id);
        expect(traces.map(({ kind, data }) => ({ kind, data }))).toEqual([uploadTrace(file.id)]);
        const steps = await stepsOf(file.id);
        expect(steps.map((s) => s.name)).toEqual(['decide_pdf_kind', 'file_database']);
        expect(new Set(steps.map((s) => s.trace))).toEqual(new Set([traces[0]!.id]));
        const decided = steps[0]!;
        expect(decided.meta).toMatchObject({
          use: 'pdf_kind',
          model: 'fake-decider',
          provider: 'fake',
          tokens_in: 400,
          tokens_out: 5,
          cost_micro_usd: 42,
        });
        expect(traces[0]!.cost).toBe(42);
        expect(steps[1]!.meta).toMatchObject({ pipeline: 'drawing-pdf' });
      },
    );

    it('a file the decider calls a document keeps its database, and is not asked again', async () => {
      reply = drawing('unsure', 'A MADE UP TITLE OF A MADE UP LETTER PAGE');
      h.kindAnswer = { kind: 'document', confidence: 0.9, model: 'm', mode: 'live', used: true };
      const file = await upload(unique('pdf'), 'a letter with a border');
      await pass(file.id);
      const sha = await shaOf(file.id);
      expect(namesOf(file.id)).toEqual([sqliteName(sha)]);
      expect(fileTab(file.id, sha).row).toMatchObject({
        Kind: 'unsure',
        'Kind source': 'rules',
        'Decider answer': 'document',
        'Decider mode': 'live',
      });
      await pass(file.id);
      expect(h.kindCalls).toEqual(['unsure']);
      // The router's two steps, then the reader and Links, as for any unsure file.
      expect(parserCalls).toEqual([RUN, RUN, RUN, RUN]);
    });

    it("the decider's document on a file with something not read: the database stays", async () => {
      reply = drawing('unsure', 'A MADE UP TITLE OF A MADE UP LETTER PAGE', false);
      h.kindAnswer = { kind: 'document', confidence: 0.9, model: 'm', mode: 'live', used: true };
      const file = await upload(unique('pdf'), 'unsure, a page not read');
      await pass(file.id);
      expect(fileTab(file.id, await shaOf(file.id)).row).toMatchObject({
        Kind: 'unsure',
        'Kind source': 'rules',
        'Decider answer': 'document',
      });
    });

    it('new bytes are read again, and the old name goes', async () => {
      reply = drawing('pid');
      const name = unique('pdf');
      const file = await upload(name, 'revision A');
      await pass(file.id);
      const shaA = await shaOf(file.id);
      await upload(name, 'revision B');
      await pass(file.id);
      const shaB = await shaOf(file.id);
      expect(shaB).not.toBe(shaA);
      expect(namesOf(file.id)).toEqual([sqliteName(shaB)]);
      expect(parserCalls).toHaveLength(6);
    });

    it('a failed read never fails the pass: the text of a PDF does not wait for it', async () => {
      reply = failing('timeout', 504);
      const file = await upload(unique('pdf'), 'a slow drawing');
      await expect(pass(file.id)).resolves.toBeUndefined();
      expect(namesOf(file.id)).toEqual([]);
      // The second counted failure of the same bytes is the parser's verdict.
      await pass(file.id);
      expect(namesOf(file.id)).toEqual([noneName(await shaOf(file.id))]);
    });

    it('a busy parser fails the pass, as for every file: the whole extract is retried', async () => {
      reply = failing('unavailable', 503);
      const file = await upload(unique('pdf'), 'a drawing, parser busy');
      await expect(pass(file.id)).rejects.toMatchObject({ code: 'unavailable' });
      expect(namesOf(file.id)).toEqual([]);
    });

    it('the data files list holds a PDF with a database, and no document by the rules', async () => {
      const folder = `files.pdf_${randomUUID().slice(0, 8)}`;
      await folderIn(team, folder);
      reply = drawing('pid');
      const pid = await upload(unique('pdf'), 'listed drawing', team, folder);
      await pass(pid.id);
      reply = drawing('document');
      const letter = await upload(unique('pdf'), 'unlisted letter', team, folder);
      // A book now (rules 4): its reader is no job of this stub, so it has
      // no database here.
      await expect(pass(letter.id)).rejects.toThrow();
      reply = drawing('unsure', 'A MADE UP TITLE OF A MADE UP LETTER PAGE');
      h.kindAnswer = { kind: 'document', confidence: 0.9, model: 'm', mode: 'live', used: true };
      // The decider's document is never used: the file keeps its database.
      const asked = await upload(unique('pdf'), 'listed, asked once', team, folder);
      await pass(asked.id);
      const { files } = await m.runAsSystem('test:data-files-list', () =>
        f.listDataFiles(anchor, { under: folder, dbExts: f.dbExtsOf(f.BUILTIN_PIPELINES) }),
      );
      expect(
        files
          .map((r) => [r.id, r.extension, r.database.state])
          .sort((a, b) => (a[0]! < b[0]! ? -1 : 1)),
      ).toEqual(
        [
          [pid.id, 'pdf', 'ready'],
          [asked.id, 'pdf', 'ready'],
        ].sort((a, b) => (a[0]! < b[0]! ? -1 : 1)),
      );
    });
  });

  // The off list of a reader (docs/pipelines.md, "Where a pipeline runs"):
  // the upload's read is the one automatic read, and its test comes before
  // the bytes, any parser job and the PDF router.
  describe('a reader that is off in the file home workspace', () => {
    const offWs = randomUUID();
    const OFF_FOLDER = 'files.off';
    const RUN = 'http://parser.test:8095/pipeline/run';
    const setOff = async (id: string, offIn: string[]) => {
      const ps = await import('@mantle/content/pipeline-state');
      const p = f.BUILTIN_PIPELINES.find((x) => x.id === id)!;
      expect((await ps.setPipelineState(anchor, null, p, { offIn })).ok).toBe(true);
    };

    beforeAll(async () => {
      await su(sqlTag`insert into workspaces (id, owner_id, name)
        values (${offWs}, ${anchor}, ${`off ${offWs.slice(0, 8)}`})`);
      await folderIn(offWs, OFF_FOLDER);
    });
    afterEach(async () => {
      await setOff('drawing-pdf', []);
      await setOff('sheet', []);
    });

    it('a PDF the rules leave unsure, uploaded where drawing-pdf is off: no parser call, no decider call, no word; in another workspace it is read', async () => {
      await setOff('drawing-pdf', [offWs]);
      const drawn = {
        numPages: 1,
        pageCountMayBeShort: false,
        largeImageNotRead: false,
        allRead: true,
        kind: 'unsure',
        sample: 'A MADE UP TITLE OF A MADE UP DRAWING SHEET',
        pages: [
          {
            page: 1,
            status: 'ok',
            class: 'vector_text',
            size: 'a1',
            widthMm: 841,
            heightMm: 594,
            rotate: 0,
            chars: 4000,
            runs: 700,
            hiddenShare: 0,
            imageCover: 0,
            segments: 20000,
            axes: { h: 0.6, v: 0.3, iso: 0.01, other: 0.09, longMm: 60000 },
            tagLike: 40,
            instruments: 30,
            lineNumbers: 12,
            markups: 0,
            markupsWithText: 0,
            kind: 'unsure',
            eye: null,
          },
        ],
      };
      h.drawing = drawn;
      reply = (url, init) => inProcessPipelineFetch()(url, init);
      h.kindAnswer = { kind: 'pid', confidence: 0.9, model: 'm', mode: 'live', used: true };

      const off = await upload(unique('pdf'), 'an unsure drawing, reader off', offWs, OFF_FOLDER);
      await pass(off.id);
      expect(parserCalls).toEqual([]);
      expect(h.kindCalls).toEqual([]);
      expect(h.reads).toEqual([]);
      expect(namesOf(off.id)).toEqual([]);
      expect(await tablesOf(off.id)).toEqual([]);
      // The step says why: skipped, the reader off, in the upload's trace.
      const steps = await stepsOf(off.id);
      expect(steps.map((s) => [s.name, s.kind, s.meta])).toEqual([
        [
          'file_database',
          'pipeline_run',
          { pipeline: 'drawing-pdf', status: 'skipped', reason: 'off' },
        ],
      ]);
      // The next extract of the same bytes: still nothing.
      await pass(off.id);
      expect([parserCalls, h.kindCalls, namesOf(off.id)]).toEqual([[], [], []]);

      // The same kind of file in a workspace it is on in: read, and asked.
      const on = await upload(unique('pdf'), 'an unsure drawing, reader on');
      await pass(on.id);
      expect(h.kindCalls).toEqual(['unsure']);
      expect(parserCalls).toEqual([RUN, RUN, RUN, RUN]);
      expect(namesOf(on.id)).toEqual([sqliteName(await shaOf(on.id))]);
    });

    it('a CSV where sheet is off: no parser call, no database, no word, no Table; in another workspace it is read', async () => {
      await setOff('sheet', [offWs]);
      const off = await upload(unique('csv'), 'tag,size\nP-101,50\n', offWs, OFF_FOLDER);
      await pass(off.id);
      expect(parserCalls).toEqual([]);
      expect(h.reads).toEqual([]);
      expect(namesOf(off.id)).toEqual([]);
      expect(await tablesOf(off.id)).toEqual([]);
      // The step says why: skipped, the reader off.
      const steps = await stepsOf(off.id);
      expect(steps.map((s) => [s.name, s.meta])).toEqual([
        ['file_database', { pipeline: 'sheet', status: 'skipped', reason: 'off' }],
      ]);

      const on = await upload(unique('csv'), 'tag,size\nP-102,80\n');
      await pass(on.id);
      expect(parserCalls).toEqual([RUN]);
      expect(namesOf(on.id)).toEqual([sqliteName(await shaOf(on.id))]);
    });

    it('off removes nothing: a database built while on stays when the reader is switched off', async () => {
      const file = await upload(unique('csv'), 'tag,size\nP-103,25\n', offWs, OFF_FOLDER);
      await pass(file.id);
      const name = [sqliteName(await shaOf(file.id))];
      expect(namesOf(file.id)).toEqual(name);
      await setOff('sheet', [offWs]);
      await pass(file.id);
      expect(namesOf(file.id)).toEqual(name);
    });
  });
});
