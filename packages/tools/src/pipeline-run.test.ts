/**
 * `pipeline_run` and runPipelines (docs/pipelines.md, "Run on demand"), with
 * no Postgres: the file rows, the busy check, the notify, the state and the
 * database's tabs are stand-ins. The gate's edit check is proven on
 * Postgres (server/web/app/api/files/pipeline-run-route.db.test.ts), the
 * job and the queue in server/api.
 *
 *  - The dry run is the default and sends nothing; it gives each pipeline
 *    that can run with its count, and the reader of a PDF drawing refused.
 *  - `apply` with no `pipeline` is refused; with one, one notify per file.
 *  - A busy queue sends nothing, in the dry run and the run.
 *  - The cap: one call looks at `limit` files, and `next` goes on.
 *  - A pipeline, a reader or Site tags, on a file of a workspace it is off
 *    in is skipped as `not-attached`; a file with no home is taken. Site
 *    tags with no database: `no-database`; a private file, `private`.
 *  - The one rights check: runPipelines asks edit of the file or folder
 *    (assertItemRight) before anything, for the routes and the tool; a
 *    refusal sends nothing. It spends nothing, and it is MCP only.
 *  - An Agent: it takes a file of its extensions that has a database, with
 *    no shape to match; its choice says the most asks (`asksMax`); the
 *    tool queues and asks no model itself. A mixed PDF whose database is
 *    its kept pre-doclang copy (fileDbOf) is the DocLang Agent's only.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILTIN_PIPELINES, asksMaxOf, isAgent, type FileDataRow } from '@mantle/files';

const FOLDER = '0f000000-0000-4000-8000-000000000000';
const OWNER = '00000000-0000-4000-8000-000000000000';
const WS_A = 'aa000000-0000-4000-8000-000000000000';
const WS_B = 'bb000000-0000-4000-8000-000000000000';
const SHA = 'a'.repeat(64);

const h = vi.hoisted(() => ({
  own: [] as { id: string; manifest: string | null }[],
  busy: false,
  notified: [] as { nodeId: string; pipelineId: string; pages?: true }[],
  rows: [] as FileDataRow[],
  total: 0,
  limits: [] as number[],
  home: new Map<string, string | null>(),
  privateIds: new Set<string>(),
  withDb: new Set<string>(),
  /** Files whose database is a kept pre-doclang copy (fileDbOf). */
  pre: new Set<string>(),
  /** The off list every pipeline but a router gets. */
  offIn: [] as string[],
  asked: [] as string[],
  refuse: false,
}));

vi.mock('@mantle/db', async (orig) => ({
  ...(await orig<typeof import('@mantle/db')>()),
  extractQueueBusy: vi.fn(async () => h.busy),
  assertItemRight: vi.fn(async (id: string, need: string) => {
    h.asked.push(`${need} ${id}`);
    if (h.refuse) throw new Error('You cannot change this item in your workspaces');
  }),
  notifyPipelineRun: vi.fn(
    async (nodeId: string, pipelineId: string, opts: { pages?: true } = {}) => {
      h.notified.push({ nodeId, pipelineId, ...(opts.pages ? { pages: true as const } : {}) });
    },
  ),
}));

vi.mock('@mantle/files', async (orig) => ({
  ...(await orig<typeof import('@mantle/files')>()),
  fileDataRows: vi.fn(async (_o: string, ids: readonly string[]) =>
    h.rows.filter((r) => ids.includes(r.id)),
  ),
  fileDataRowsIn: vi.fn(async (_o: string, _p: string, opts: { limit: number }) => {
    h.limits.push(opts.limit);
    return h.rows.slice(0, opts.limit).map((r) => ({ ...r, total: h.total || h.rows.length }));
  }),
  folderById: vi.fn(async (args: { folderId: string }) =>
    args.folderId === FOLDER ? { id: FOLDER, path: 'files.drawings' } : null,
  ),
  fileDbOf: vi.fn(async (id: string) =>
    h.withDb.has(id) ? { sqlite: `/made-up/${id}.sqlite`, pre: h.pre.has(id) } : null,
  ),
}));

vi.mock('@mantle/tabledb', async (orig) => ({
  ...(await orig<typeof import('@mantle/tabledb')>()),
  describeWorkbook: vi.fn(() => [{ name: 'Texts', columns: [{ name: 'Text' }] }]),
}));

vi.mock('@mantle/content/file-database', () => ({
  readFileRowNow: vi.fn(async (id: string) => ({
    sha256: SHA,
    isPrivate: h.privateIds.has(id),
    home: h.home.get(id) ?? null,
    filename: '',
  })),
}));

vi.mock('@mantle/content/pipeline-state', async (orig) => {
  const actual = await orig<typeof import('@mantle/content/pipeline-state')>();
  const f = await import('@mantle/files');
  return {
    // No own pipeline on this box (the registry's one read of them).
    ownManifests: async () => h.own,
    // The one test of the list is the real one.
    pipelineOffHere: actual.pipelineOffHere,
    pipelineStateOf: vi.fn(async (_o: string, p: import('@mantle/files').PipelineManifest) => ({
      offIn: f.isRouter(p) ? [] : h.offIn,
      options: {},
      optionsHash: '',
    })),
  };
});

const { runPipelines, pipeline_run, RUN_MAX_LIMIT } = await import('./pipeline-run');
const { PIPELINE_TOOLS } = await import('./pipelines');

let seq = 0;
const file = (name: string, home: string | null = WS_A): FileDataRow => {
  seq += 1;
  const id = `${String(seq).padStart(8, '0')}-0000-4000-8000-000000000000`;
  h.home.set(id, home);
  return { id, path: 'files.drawings', title: name, data: { filename: name, sha256: SHA } };
};

beforeEach(() => {
  h.own = [];
  h.busy = false;
  h.notified = [];
  h.rows = [];
  h.total = 0;
  h.limits = [];
  h.home.clear();
  h.privateIds.clear();
  h.withDb.clear();
  h.pre.clear();
  h.offIn = [];
  h.asked = [];
  h.refuse = false;
});

const run = async (input: Record<string, unknown>) => {
  const res = await runPipelines(OWNER, input);
  if (!res.ok) throw new Error(res.error);
  return res.answer;
};

describe('the dry run', () => {
  it('is the default, sends nothing, and gives each pipeline that can run with its count', async () => {
    h.rows = [file('a.dxf'), file('b.dwg'), file('c.pdf'), file('d.csv'), file('notes.txt')];
    const answer = await run({ folder_id: FOLDER });
    expect(h.notified).toEqual([]);
    expect(answer).toMatchObject({ apply: false, busy: false, queued: 0, skipped: {}, next: null });
    const by = Object.fromEntries(answer.choices.map((c) => [c.pipeline, c]));
    expect(by['drawing-cad']).toMatchObject({ files: 2, refused: null });
    expect(by['sheet']).toMatchObject({ files: 1, refused: null });
    // The reader of a PDF drawing runs (MV5): the run keeps the stored kind,
    // and refuses a file with a sketch read itself (buildFileDatabase).
    expect(by['drawing-pdf']).toMatchObject({ files: 1, refused: null });
    // Site tags: no file here has a database, so it is listed, taking none.
    expect(by['site-tags']).toMatchObject({ files: 0, refused: null });
    // No file of their extensions: not a choice.
    expect(by['plan-mspdi']).toBeUndefined();
    // A router is never a choice: it runs nothing by itself.
    expect(by['pdf-router']).toBeUndefined();
  });

  it('for one file too', async () => {
    const one = file('a.dxf');
    h.rows = [one];
    const answer = await run({ file_id: one.id, pipeline: 'drawing-cad' });
    expect(answer.choices).toEqual([
      { pipeline: 'drawing-cad', name: expect.any(String), files: 1, refused: null, asksMax: null },
    ]);
    expect(h.notified).toEqual([]);
  });
});

describe('the run', () => {
  it('apply with no pipeline is refused, and sends nothing', async () => {
    h.rows = [file('a.dxf')];
    const res = await runPipelines(OWNER, { folder_id: FOLDER, apply: true });
    expect(res).toEqual({ ok: false, error: expect.stringContaining('apply needs a pipeline') });
    expect(h.notified).toEqual([]);
  });

  it('one notify for each file the pipeline takes', async () => {
    h.rows = [file('a.dxf'), file('b.dwg'), file('d.csv')];
    const answer = await run({ folder_id: FOLDER, pipeline: 'drawing-cad', apply: true });
    expect(answer).toMatchObject({ apply: true, queued: 2, skipped: { 'no-match': 1 } });
    expect(h.notified).toEqual([
      { nodeId: h.rows[0]!.id, pipelineId: 'drawing-cad' },
      { nodeId: h.rows[1]!.id, pipelineId: 'drawing-cad' },
    ]);
  });

  it("only a Reader's run of ONE PDF has the page mark (Q2): a folder's run, a Transformer's and an Agent's have none", async () => {
    const pdf = file('c.pdf');
    const tif = file('iso.tif');
    const dxf = file('a.dxf');
    h.rows = [pdf, tif, dxf];
    h.withDb.add(tif.id);
    h.withDb.add(dxf.id);
    // One file, its Reader: the job may ask its untyped pages.
    await run({ file_id: pdf.id, pipeline: 'drawing-pdf', apply: true });
    expect(h.notified).toEqual([{ nodeId: pdf.id, pipelineId: 'drawing-pdf', pages: true }]);
    // The same file in a folder's run: no mark.
    h.notified = [];
    h.rows = [pdf];
    await run({ folder_id: FOLDER, pipeline: 'drawing-pdf', apply: true });
    expect(h.notified).toEqual([{ nodeId: pdf.id, pipelineId: 'drawing-pdf' }]);
    // One file, a Transformer and an Agent: no mark.
    h.notified = [];
    h.rows = [pdf, tif, dxf];
    await run({ file_id: dxf.id, pipeline: 'site-tags', apply: true });
    await run({ file_id: tif.id, pipeline: 'iso-title-block', apply: true });
    expect(h.notified).toEqual([
      { nodeId: dxf.id, pipelineId: 'site-tags' },
      { nodeId: tif.id, pipelineId: 'iso-title-block' },
    ]);
    // One file of a type with no router (a CSV's Reader): no mark.
    h.notified = [];
    const csv = file('d.csv');
    h.rows = [csv];
    await run({ file_id: csv.id, pipeline: 'sheet', apply: true });
    expect(h.notified).toEqual([{ nodeId: csv.id, pipelineId: 'sheet' }]);
    h.rows = [pdf, tif, dxf];
    // The dry run sends nothing.
    h.notified = [];
    await run({ file_id: pdf.id, pipeline: 'drawing-pdf' });
    expect(h.notified).toEqual([]);
    // The tool's sentence says what a run of one PDF may cost.
    expect(pipeline_run.description).toContain('one page ask per page with no stored type');
  });

  it('the reader of a PDF drawing queues its file: the dry run does not look into the database', async () => {
    h.rows = [file('c.pdf')];
    const answer = await run({ folder_id: FOLDER, pipeline: 'drawing-pdf', apply: true });
    expect(answer).toMatchObject({ queued: 1, skipped: {} });
    expect(h.notified).toEqual([{ nodeId: h.rows[0]!.id, pipelineId: 'drawing-pdf' }]);
  });

  it('a router is refused with its one sentence, in the dry run and the run, and sends nothing', async () => {
    const { ROUTER_REFUSED } = await import('./pipeline-run');
    const one = file('c.pdf');
    h.rows = [one];
    for (const input of [
      { folder_id: FOLDER, pipeline: 'pdf-router' },
      { folder_id: FOLDER, pipeline: 'pdf-router', apply: true },
      { file_id: one.id, pipeline: 'pdf-router', apply: true },
    ]) {
      expect(await runPipelines(OWNER, input)).toEqual({ ok: false, error: ROUTER_REFUSED });
    }
    expect(
      await pipeline_run.handler({ file_id: one.id, pipeline: 'pdf-router', apply: true }, {
        ownerId: OWNER,
      } as never),
    ).toEqual({ ok: false, error: ROUTER_REFUSED });
    expect(h.notified).toEqual([]);
  });

  it('an own row that does not run is refused with its sentence, and sends nothing', async () => {
    h.own = [{ id: 'lx9-logger', manifest: '{' }];
    const one = file('a.lx9');
    h.rows = [one];
    for (const input of [
      { folder_id: FOLDER, pipeline: 'lx9-logger' },
      { file_id: one.id, pipeline: 'lx9-logger', apply: true },
    ]) {
      expect(await runPipelines(OWNER, input)).toEqual({
        ok: false,
        error: 'Its pipeline.json is not JSON. Install it again.',
      });
    }
    expect(h.notified).toEqual([]);
  });

  it('a busy queue sends nothing, and the dry run says so too', async () => {
    h.busy = true;
    h.rows = [file('a.dxf')];
    expect(await run({ folder_id: FOLDER, pipeline: 'drawing-cad', apply: true })).toMatchObject({
      busy: true,
      queued: 0,
    });
    expect((await run({ folder_id: FOLDER })).busy).toBe(true);
    expect(h.notified).toEqual([]);
  });

  it('the cap: one call looks at limit files, and next goes on', async () => {
    h.rows = [file('a.dxf'), file('b.dxf'), file('c.dxf')];
    h.total = 3;
    const answer = await run({ folder_id: FOLDER, pipeline: 'drawing-cad', apply: true, limit: 2 });
    expect(answer).toMatchObject({ queued: 2, next: h.rows[1]!.id });
    // Never past the most, whatever is asked.
    await run({ folder_id: FOLDER, limit: 5000 });
    expect(h.limits).toEqual([2, RUN_MAX_LIMIT]);
    // The whole list: no next.
    h.total = 0;
    expect((await run({ folder_id: FOLDER })).next).toBeNull();
  });

  it('refuses a bad input with a sentence that says what to do', async () => {
    expect((await runPipelines(OWNER, {})).ok).toBe(false);
    expect((await runPipelines(OWNER, { file_id: 'x', folder_id: FOLDER })).ok).toBe(false);
    expect((await runPipelines(OWNER, { folder_id: FOLDER, limit: 0 })).ok).toBe(false);
    expect((await runPipelines(OWNER, { folder_id: FOLDER, after: 'nope' })).ok).toBe(false);
    expect(await runPipelines(OWNER, { folder_id: FOLDER, pipeline: 'no-such' })).toEqual({
      ok: false,
      error: expect.stringContaining('There is no pipeline'),
    });
    expect(h.notified).toEqual([]);
  });
});

describe('the off list on demand', () => {
  it('an after pipeline: a file in a workspace it is off in is not-attached; no home is on', async () => {
    h.offIn = [WS_B];
    const inA = file('a.dxf', WS_A);
    const inB = file('b.dxf', WS_B);
    const noHome = file('c.dxf', null);
    h.rows = [inA, inB, noHome];
    for (const r of h.rows) h.withDb.add(r.id);
    const answer = await run({ folder_id: FOLDER, pipeline: 'site-tags', apply: true });
    expect(answer).toMatchObject({ queued: 2, skipped: { 'not-attached': 1 } });
    expect(h.notified).toEqual([
      { nodeId: inA.id, pipelineId: 'site-tags' },
      { nodeId: noHome.id, pipelineId: 'site-tags' },
    ]);
  });

  it('a reader too: a file in a workspace it is off in is not-attached, and the dry run counts it', async () => {
    h.offIn = [WS_B];
    const inA = file('a.dxf', WS_A);
    const inB = file('b.dxf', WS_B);
    h.rows = [inA, inB];
    const dry = await run({ folder_id: FOLDER, pipeline: 'drawing-cad' });
    expect(dry).toMatchObject({ queued: 0, skipped: { 'not-attached': 1 } });
    expect(dry.choices).toEqual([expect.objectContaining({ pipeline: 'drawing-cad', files: 1 })]);
    const answer = await run({ folder_id: FOLDER, pipeline: 'drawing-cad', apply: true });
    expect(answer).toMatchObject({ queued: 1, skipped: { 'not-attached': 1 } });
    expect(h.notified).toEqual([{ nodeId: inA.id, pipelineId: 'drawing-cad' }]);
  });

  it('a drawing Site tags never patched (the task pipeline-reread leaves it): skipped where Site tags is off, taken where on', async () => {
    const never = file('a.dxf', WS_B);
    h.rows = [never];
    h.withDb.add(never.id);
    h.offIn = [WS_B];
    const off = await run({ file_id: never.id, pipeline: 'site-tags', apply: true });
    expect(off).toMatchObject({ queued: 0, skipped: { 'not-attached': 1 } });
    expect(h.notified).toEqual([]);
    h.offIn = [];
    const on = await run({ file_id: never.id, pipeline: 'site-tags', apply: true });
    expect(on).toMatchObject({ queued: 1, skipped: {} });
    expect(h.notified).toEqual([{ nodeId: never.id, pipelineId: 'site-tags' }]);
  });

  it('no database, a private file, and a PDF that runs', async () => {
    const noDb = file('a.dxf');
    const priv = file('b.dxf');
    const pdf = file('c.pdf');
    h.withDb.add(priv.id);
    h.withDb.add(pdf.id);
    h.privateIds.add(priv.id);
    h.rows = [noDb, priv, pdf];
    const answer = await run({ folder_id: FOLDER, pipeline: 'site-tags', apply: true });
    expect(answer).toMatchObject({ queued: 1, skipped: { 'no-database': 1, private: 1 } });
    expect(h.notified).toEqual([{ nodeId: pdf.id, pipelineId: 'site-tags' }]);
  });
});

describe('an Agent', () => {
  // The first built-in Agent, by its role: the test names no id.
  const AGENT = BUILTIN_PIPELINES.find(isAgent)!;
  const EXT = AGENT.match.ext[0]!;

  const files = () => {
    const a = file(`a.${EXT}`);
    const b = file(`b.${EXT}`);
    const noDb = file(`c.${EXT}`);
    const off = file(`d.${EXT}`, WS_B);
    const other = file('e.dxf');
    for (const f of [a, b, off, other]) h.withDb.add(f.id);
    h.offIn = [WS_B];
    h.rows = [a, b, noDb, off, other];
    return { a, b };
  };

  it('the dry run of one Agent says the most asks, and skips by word: no database, off here, another extension', async () => {
    files();
    const dry = await run({ folder_id: FOLDER, pipeline: AGENT.id });
    expect(asksMaxOf(AGENT)).toBeGreaterThan(0);
    expect(dry.choices).toEqual([
      {
        pipeline: AGENT.id,
        name: AGENT.name,
        files: 2,
        refused: null,
        asksMax: 2 * asksMaxOf(AGENT),
      },
    ]);
    expect(dry.skipped).toEqual({ 'no-database': 1, 'not-attached': 1, 'no-match': 1 });
    expect(dry.queued).toBe(0);
    expect(h.notified).toEqual([]);
  });

  it('it has no shape to match: the tabs of the database do not decide', async () => {
    // The stand-in database has the tab Texts only, no tab of a shape.
    const one = file(`a.${EXT}`);
    h.withDb.add(one.id);
    h.rows = [one];
    const dry = await run({ file_id: one.id, pipeline: AGENT.id });
    expect(dry).toMatchObject({ skipped: {}, choices: [{ files: 1, asksMax: asksMaxOf(AGENT) }] });
  });

  it('a mixed PDF whose database is its kept pre-doclang copy: the DocLang Agent takes it, no other pipeline does', async () => {
    const pdf = file('book.pdf');
    h.withDb.add(pdf.id);
    h.pre.add(pdf.id);
    h.rows = [pdf];
    const doclang = BUILTIN_PIPELINES.find((p) => p.produces.doclang === true)!;
    const taken = await run({ file_id: pdf.id, pipeline: doclang.id, apply: true });
    expect(taken).toMatchObject({ skipped: {}, queued: 1 });
    expect(h.notified).toEqual([{ nodeId: pdf.id, pipelineId: doclang.id }]);
    for (const id of ['pdf-form-read', 'pdf-sheet-read', 'pdf-page-read']) {
      const other = await run({ file_id: pdf.id, pipeline: id });
      expect(other.skipped, id).toEqual({ 'no-database': 1 });
    }
    // The live database of the same PDF: every Agent of a PDF takes it.
    h.pre.clear();
    const live = await run({ file_id: pdf.id, pipeline: 'pdf-form-read' });
    expect(live.skipped).toEqual({});
  });

  it('apply queues one notify for each file it takes, and the tool itself asks nothing', async () => {
    const { a, b } = files();
    const answer = await run({ folder_id: FOLDER, pipeline: AGENT.id, apply: true });
    expect(answer.queued).toBe(2);
    // The whole act of the tool: the notifies. The asks are the job's
    // (server/api, pipeline-ask.ts), behind its guards and the day cap.
    expect(h.notified).toEqual([
      { nodeId: a.id, pipelineId: AGENT.id },
      { nodeId: b.id, pipelineId: AGENT.id },
    ]);
  });

  it('a pipeline that asks no model has asksMax null, in the dry run of every pipeline too', async () => {
    files();
    const dry = await run({ folder_id: FOLDER });
    expect(dry.choices.find((c) => c.pipeline === AGENT.id)?.asksMax).toBe(2 * asksMaxOf(AGENT));
    for (const c of dry.choices.filter((x) => x.pipeline !== AGENT.id)) {
      expect(c.asksMax, c.pipeline).toBeNull();
    }
    expect(h.notified).toEqual([]);
  });
});

describe('the policy', () => {
  const ctx = { ownerId: OWNER } as Parameters<typeof pipeline_run.handler>[1];

  it('asks edit of the file or folder it names, before anything, for the routes and the tool', async () => {
    h.rows = [file('a.dxf')];
    await pipeline_run.handler({ folder_id: FOLDER, pipeline: 'drawing-cad', apply: true }, ctx);
    expect(h.asked).toEqual([`edit ${FOLDER}`]);
    expect(h.notified).toHaveLength(1);
    h.asked = [];
    h.notified = [];
    h.refuse = true;
    const one = h.rows[0]!.id;
    await expect(
      runPipelines(OWNER, { file_id: one, pipeline: 'drawing-cad', apply: true }),
    ).rejects.toThrow('You cannot change this item');
    expect(h.asked).toEqual([`edit ${one}`]);
    expect(h.notified).toEqual([]);
  });

  // The tool calls no model: it queues. An Agent's spend is the job's.
  it('it spends nothing itself; MCP only', () => {
    expect(PIPELINE_TOOLS).toContain(pipeline_run);
    expect(pipeline_run.mcpOnly).toBe(true);
    expect(pipeline_run.policy).toMatchObject({
      effect: 'write',
      spends: 'none',
      scope: 'any',
      itemArgs: [{ param: 'file_id' }, { param: 'folder_id' }],
      recipe: { step: 'forbidden' },
    });
    expect(Object.keys(pipeline_run.inputSchema.properties ?? {}).sort()).toEqual([
      'after',
      'apply',
      'file_id',
      'folder_id',
      'limit',
      'pipeline',
    ]);
  });
});
