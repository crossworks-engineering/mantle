/**
 * The job of a run on demand (pipeline-run.ts), with the build, the patch
 * and the file read as stand-ins:
 *  - a reader's job builds with no parse result and no decider: the PDF
 *    decider and the sketch read are spies that fail when called;
 *  - an `after` job is the patch, and reads no bytes;
 *  - the reader of a PDF drawing builds as every reader does, with no
 *    decider (the stored kind and the sketch refusal are buildFileDatabase's);
 *  - a throw of the patch ("the database changed during the patch") is a
 *    failed run: the job does not throw, so the queue sends nothing again;
 *  - the job starts no extract and changes no summary: it never calls the
 *    re-index doors;
 *  - an Agent's run held by the provider says its wait in its trace, but
 *    not when a paid answer of the run was not kept: the queue then fails
 *    the run once (sendWaiting), and a person runs it again;
 *  - an Agent of page text that paid for a page of a file whose extract
 *    ended `body_too_short` (a one-page scan read before its Agent) says
 *    `extractAgain`, and no other run does.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The drawing readers and tools are Enterprise Edition code (switch `cad`,
// LICENSE-EE.md): on for this file, before any module reads the switch.
vi.hoisted(() => {
  process.env.MANTLE_EDITION_FEATURES = 'cad=on';
});

const h = vi.hoisted(() => ({
  builds: [] as Record<string, unknown>[],
  patches: [] as Record<string, unknown>[],
  agents: [] as Record<string, unknown>[],
  /** The Agent runs whose Transformers were queued, `<agent>:<file>`. */
  after: [] as string[],
  reads: 0,
  patchThrows: false,
  /** The Agent run's stop (the provider's "not now"), or none. */
  agentStop: undefined as string | undefined,
  /** Whether a paid answer of the run was not kept (answerKeepFailed). */
  keepFailed: false,
  metas: [] as Record<string, unknown>[],
  /** The paid calls of the Agent run. */
  made: 2,
  /** The file's extract skip stamp, or none. */
  skip: undefined as string | undefined,
}));

/** The made-up file name of an id, by its first letter. */
const nameOf = vi.hoisted(
  () => (id: string) =>
    id.startsWith('d')
      ? 'P-101.dxf'
      : id.startsWith('p')
        ? 'plan.pdf'
        : id.startsWith('1')
          ? 'iso.tif'
          : 'notes.txt',
);

vi.mock('@mantle/files', async (orig) => ({
  ...(await orig<typeof import('@mantle/files')>()),
  fileDataRow: vi.fn(async (_o: string, id: string) => ({
    id,
    path: 'files',
    title: nameOf(id),
    data: {
      filename: nameOf(id),
      sha256: 'b'.repeat(64),
      ...(h.skip ? { extract_skipped: { reason: h.skip, at: '2026-11-24T00:00:00Z' } } : {}),
    },
  })),
  readFileNodeBytes: vi.fn(async () => {
    h.reads += 1;
    return { bytes: Buffer.from('made-up'), filename: 'P-101.dxf', ext: 'dxf', mime: '' };
  }),
}));

vi.mock('@mantle/content/file-database', () => ({
  buildFileDatabase: vi.fn(async (args: Record<string, unknown>) => {
    h.builds.push(args);
    return { status: 'built', tabs: 2, rows: 10 };
  }),
  patchFileDatabase: vi.fn(async (args: Record<string, unknown>) => {
    h.patches.push(args);
    if (h.patchThrows) throw new Error('the database changed during the patch');
    return { status: 'patched', tabs: 1, rows: 3, warnings: [] };
  }),
  queueAfterAgent: vi.fn(async (file: { fileId: string }, agent: { id: string }) => {
    h.after.push(`${agent.id}:${file.fileId}`);
  }),
  runAgentOnFile: vi.fn(async (args: Record<string, unknown>) => {
    h.agents.push(args);
    return {
      status: 'asked',
      rows: 2,
      made: h.made,
      reused: 0,
      warnings: [],
      ...(h.agentStop ? { stopped: h.agentStop } : {}),
    };
  }),
}));

// No trace store here: the trace and its step run their bodies.
vi.mock('@mantle/tracing', async (orig) => ({
  ...(await orig<typeof import('@mantle/tracing')>()),
  startTrace: vi.fn((_init: unknown, fn: () => Promise<unknown>) => fn()),
  step: vi.fn((_init: unknown, fn: (h: unknown) => Promise<unknown>) =>
    fn({
      setMeta: (meta: Record<string, unknown>) => h.metas.push(meta),
      setError: () => {},
      setOutput: () => {},
      setSkipped: () => {},
    }),
  ),
}));

// A model ask of any kind fails the test.
const spend = vi.hoisted(() => () => {
  throw new Error('a run on demand asked a model');
});
// The box's page mode is read (no model): shadow.
vi.mock('./pdf-kind', () => ({
  askPdfKind: vi.fn(spend),
  pdfPageDeciderOf: vi.fn(spend),
  pdfPageLiveOf: vi.fn(async () => false),
}));
vi.mock('./pdf-sketch', () => ({
  sketchIngestPdfNode: vi.fn(spend),
  sketchPagesLeftOn: vi.fn(async () => false),
}));
vi.mock('../extractor.js', () => ({ extractNode: vi.fn(spend) }));
vi.mock('@mantle/db', async (orig) => ({
  ...(await orig<typeof import('@mantle/db')>()),
  notifyNodeIngested: vi.fn(spend),
  resignalNode: vi.fn(spend),
  markContentChanged: vi.fn(spend),
}));

vi.mock('@mantle/db/answer-cache', async (orig) => ({
  ...(await orig<typeof import('@mantle/db/answer-cache')>()),
  answerKeepFailed: () => h.keepFailed,
}));

// No own pipeline on this box: the registry's one read of the own rows
// needs no database here.
vi.mock('@mantle/content/pipeline-state', async (orig) => ({
  ...(await orig<typeof import('@mantle/content/pipeline-state')>()),
  ownManifests: async () => [],
}));

const { runPipelineJob, isAfterRun, runAsksNoModel } = await import('./pipeline-run');
const { startTrace } = await import('@mantle/tracing');

const OWNER = '00000000-0000-4000-8000-000000000000';
const DXF = 'd0000000-0000-4000-8000-000000000000';
const PDF = 'p0000000-0000-4000-8000-000000000000';

beforeEach(() => {
  h.builds = [];
  h.patches = [];
  h.agents = [];
  h.after = [];
  h.reads = 0;
  h.patchThrows = false;
  h.agentStop = undefined;
  h.keepFailed = false;
  h.metas = [];
  h.made = 2;
  h.skip = undefined;
});

describe('the job of a run on demand', () => {
  it("a reader's job builds with no parse result and no decider", async () => {
    expect(await runPipelineJob(OWNER, DXF, 'drawing-cad')).toEqual({
      status: 'built',
      tabs: 2,
      rows: 10,
    });
    expect(h.builds).toHaveLength(1);
    expect(Object.keys(h.builds[0]!).sort()).toEqual([
      'bytes',
      'fileId',
      'filename',
      'ownerId',
      // The box's pipelines the run holds (one read of the registry).
      'pipelines',
      'sha256',
    ]);
    expect(h.patches).toEqual([]);
    // A run is no extract: its trace has a kind of its own (0374), and
    // `source: 'run'` tells it from an upload's read (auto-table.ts).
    expect(vi.mocked(startTrace).mock.calls.at(-1)?.[0]).toMatchObject({
      kind: 'pipeline_run',
      subjectId: DXF,
      data: { pipeline: 'drawing-cad', source: 'run' },
    });
  });

  it('an Agent job goes to the Agent run with the one guarded ask, and to no build and no patch', async () => {
    const TIF = '10000000-0000-4000-8000-000000000000';
    expect(await runPipelineJob(OWNER, TIF, 'iso-title-block')).toMatchObject({
      status: 'asked',
      made: 2,
    });
    expect(h.agents).toHaveLength(1);
    expect(Object.keys(h.agents[0]!).sort()).toEqual([
      'ask',
      'bytes',
      'fileId',
      'filename',
      'ownerId',
      'pipeline',
      'pipelines',
      'sha256',
    ]);
    expect(typeof h.agents[0]!.ask).toBe('function');
    // The Transformers that read its tabs are looked at once, after it.
    expect(h.after).toEqual([`iso-title-block:${TIF}`]);
    expect(h.builds).toEqual([]);
    expect(h.patches).toEqual([]);
    // An Agent reads the file: its job takes the lane of its file.
    expect(await isAfterRun(OWNER, 'iso-title-block')).toBe(false);
  });

  it('a run that asks no model is a Reader with no page asks, or an after patch (it takes one retry)', async () => {
    expect(await runAsksNoModel(OWNER, 'drawing-cad', false)).toBe(true);
    expect(await runAsksNoModel(OWNER, 'site-tags', false)).toBe(true);
    // A run with page asks may pay; an Agent asks; a pipeline the box does
    // not have is tried once.
    expect(await runAsksNoModel(OWNER, 'drawing-pdf', true)).toBe(false);
    expect(await runAsksNoModel(OWNER, 'iso-title-block', false)).toBe(false);
    expect(await runAsksNoModel(OWNER, 'no-such-pipeline', false)).toBe(false);
  });

  it("an Agent's run held by the provider says its wait, unless a paid answer was not kept", async () => {
    const TIF = '10000000-0000-4000-8000-000000000000';
    h.agentStop = 'provider_rate_limit';
    const held = await runPipelineJob(OWNER, TIF, 'iso-title-block');
    expect(held).toMatchObject({ wait: { for: 'provider', reason: 'rate_limit' } });
    expect(h.metas.at(-1)).toMatchObject({ waiting: { for: 'provider', reason: 'rate_limit' } });
    // A keep that failed: the queue fails the run once on its wait, so the
    // trace says no wait.
    h.keepFailed = true;
    const unkept = await runPipelineJob(OWNER, TIF, 'iso-title-block');
    expect(unkept).toMatchObject({ wait: { for: 'provider', reason: 'rate_limit' } });
    expect(h.metas.at(-1)).toMatchObject({ stopped: 'provider_rate_limit' });
    expect(h.metas.at(-1)).not.toHaveProperty('waiting');
  });

  it('an Agent of page text that paid for a page of a file too short to extract sends the extract once more', async () => {
    h.skip = 'body_too_short';
    const out = await runPipelineJob(OWNER, PDF, 'pdf-page-read');
    expect(out).toMatchObject({ status: 'asked', made: 2, extractAgain: true });
    // Said in the trace too.
    expect(h.metas.at(-1)).toMatchObject({ extractAgain: true });
    // No paid page (every ask answered from the tab): no extract.
    h.made = 0;
    expect(await runPipelineJob(OWNER, PDF, 'pdf-page-read')).not.toHaveProperty('extractAgain');
    // A file whose extract read text, or ended another way: none.
    h.made = 2;
    h.skip = undefined;
    expect(await runPipelineJob(OWNER, PDF, 'pdf-page-read')).not.toHaveProperty('extractAgain');
    h.skip = 'no_text_layer';
    expect(await runPipelineJob(OWNER, PDF, 'pdf-page-read')).not.toHaveProperty('extractAgain');
    // An Agent of fields, not page text: none.
    h.skip = 'body_too_short';
    const TIF = '10000000-0000-4000-8000-000000000000';
    expect(await runPipelineJob(OWNER, TIF, 'iso-title-block')).not.toHaveProperty('extractAgain');
  });

  it('a reader runs only on a file it reads', async () => {
    expect(await runPipelineJob(OWNER, DXF, 'sheet')).toEqual({
      status: 'skipped',
      reason: 'no-reader',
    });
    expect(h.builds).toEqual([]);
  });

  it('an after job is the patch, and reads no bytes', async () => {
    expect(await runPipelineJob(OWNER, DXF, 'site-tags')).toMatchObject({ status: 'patched' });
    expect(h.patches).toHaveLength(1);
    expect(h.reads).toBe(0);
    expect(await isAfterRun(OWNER, 'site-tags')).toBe(true);
    expect(await isAfterRun(OWNER, 'drawing-cad')).toBe(false);
  });

  it('the reader of a PDF drawing builds with no parse result and no decider (MV5)', async () => {
    expect(await runPipelineJob(OWNER, PDF, 'drawing-pdf')).toMatchObject({ status: 'built' });
    expect(h.builds).toHaveLength(1);
    expect(Object.keys(h.builds[0]!).sort()).toEqual([
      'bytes',
      'fileId',
      'filename',
      'ownerId',
      // The box's pipelines the run holds (one read of the registry).
      'pipelines',
      'sha256',
    ]);
    expect(h.patches).toEqual([]);
  });

  it("a person's run of one PDF (`pages`) gives the read the page asks, behind the decider's two checks; no other run does (Q2)", async () => {
    const asks = {
      live: false,
      floor: 0.6,
      room: vi.fn(),
      kept: vi.fn(),
      ask: vi.fn(),
      settle: vi.fn(),
    };
    const asked: string[] = [];
    const pageDecider = vi.fn(async (_o: string, n: string) => {
      asked.push(n);
      return asks;
    });
    // The job's mark: the read gets the page asks.
    await runPipelineJob(OWNER, PDF, 'drawing-pdf', undefined, true, { pageDecider });
    expect(asked).toEqual([PDF]);
    expect(h.builds[0]!.pdfPages).toBe(asks);
    // The two checks say no (the guard off, no `pages` key; no model work
    // for the file): no page asks, the read as every read again.
    h.builds = [];
    const off = vi.fn(async () => null);
    await runPipelineJob(OWNER, PDF, 'drawing-pdf', undefined, true, { pageDecider: off });
    expect(off).toHaveBeenCalledTimes(1);
    expect(h.builds[0]).not.toHaveProperty('pdfPages');
    // A read of the checks that fails is no page ask either.
    h.builds = [];
    const lost = vi.fn(async () => {
      throw new Error('made-up db blip');
    });
    await runPipelineJob(OWNER, PDF, 'drawing-pdf', undefined, true, { pageDecider: lost });
    expect(h.builds[0]).not.toHaveProperty('pdfPages');
    // No mark (pipeline_reread, file_reindex, a folder's run, the `after`
    // chain): the checks are not even read.
    h.builds = [];
    asked.length = 0;
    await runPipelineJob(OWNER, PDF, 'drawing-pdf', undefined, false, { pageDecider });
    await runPipelineJob(OWNER, PDF, 'drawing-pdf');
    expect(asked).toEqual([]);
    expect(h.builds.every((b) => !('pdfPages' in b))).toBe(true);
    // The mark on a file type with no router (not a PDF): nothing to ask.
    await runPipelineJob(OWNER, DXF, 'drawing-cad', undefined, true, { pageDecider });
    expect(asked).toEqual([]);
  });

  it('a throw of the patch is a failed run, and the job does not throw', async () => {
    h.patchThrows = true;
    await expect(runPipelineJob(OWNER, DXF, 'site-tags')).resolves.toEqual({ status: 'failed' });
  });

  it('an unknown pipeline writes nothing', async () => {
    expect(await runPipelineJob(OWNER, DXF, 'no-such')).toEqual({
      status: 'skipped',
      reason: 'unknown-pipeline',
    });
    expect([h.builds, h.patches]).toEqual([[], []]);
  });
});
