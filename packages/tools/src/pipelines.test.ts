/**
 * The pipelines list and `pipeline_list`: the rows are the built-ins, the
 * counts come from the folder of file databases and each stamp, numbers
 * only. On a temporary files root with small made-up databases; the file
 * rows (the whole box's, on the system pool) are a stand-in, so no
 * Postgres. That a file outside the caller's workspaces counts is proven
 * on Postgres (server/web/app/api/pipelines/pipelines-route.db.test.ts).
 * The state of each pipeline is a stand-in too: the defaults of the code
 * (the set and its read are in pipelines-set.test.ts and on Postgres).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_PIPELINES,
  PIPELINE_ASK_PAGE_MAX,
  fileDbPaths,
  fileDbsDir,
  isAgent,
} from '@mantle/files';
import { writeDocFile } from '@mantle/tabledb/write';
import type { ToolHandlerContext } from './types';

// The drawing readers and tools are Enterprise Edition code (switch `cad`,
// LICENSE-EE.md): on for this file, before any module reads the switch.
vi.hoisted(() => {
  process.env.MANTLE_EDITION_FEATURES = 'cad=on';
});

type Row = { id: string; path: string; title: string; data: Record<string, unknown> };
const h = vi.hoisted(() => ({
  rows: new Map<string, Row>(),
  asked: [] as string[][],
  hash: new Map<string, string>(),
  runs: new Map<string, number>(),
  /** The reads of the day's asks: one for a list, whatever its length. */
  asksReads: 0,
}));

// The day's asks are a count of trace steps on Postgres: a stand-in.
vi.mock('@mantle/content/pipeline-asks', () => ({
  pipelineAsksToday: vi.fn(async () => {
    h.asksReads += 1;
    return 7;
  }),
  pipelineAsksDayCap: () => 500,
}));

vi.mock('@mantle/files', async (importOriginal) => {
  const real = await importOriginal<typeof import('@mantle/files')>();
  return {
    ...real,
    fileDataRows: vi.fn(async (_owner: string, ids: readonly string[]) => {
      h.asked.push([...ids]);
      return ids.flatMap((id) => (h.rows.has(id) ? [h.rows.get(id)!] : []));
    }),
    fileDataRow: vi.fn(async (_owner: string, id: string) => h.rows.get(id) ?? null),
  };
});

vi.mock('@mantle/content/pipeline-state', async () => {
  const f = await import('@mantle/files');
  return {
    // No own pipeline on this box (the registry's one read of them).
    ownManifests: async () => [],
    pipelineStateOf: vi.fn(async (_owner: string, m: import('@mantle/files').PipelineManifest) => ({
      offIn: f.defaultState().offIn,
      options: f.effectiveOptions(m, {}),
      optionsHash: h.hash.get(m.id) ?? '',
      runs: h.runs.get(m.id) ?? 0,
      lastRunAt: h.runs.has(m.id) ? new Date('2026-11-14T08:00:00.000Z') : null,
    })),
    setPipelineState: vi.fn(),
  };
});

const { PIPELINE_COUNTS_TTL_MS, listPipelines, fileReadBy, pipeline_list, resetPipelineCounts } =
  await import('./pipelines');

const OWNER = '00000000-0000-4000-8000-000000000000';
const id = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const sha = (c: string) => c.repeat(64);

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'mantle-pipelines-'));
  vi.stubEnv('MANTLE_FILES_ROOT', root);
  h.rows.clear();
  h.asked = [];
  h.hash.clear();
  h.runs.clear();
  h.asksReads = 0;
  resetPipelineCounts();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const DOC = {
  columns: [{ id: 'c1', name: 'Tag', type: 'text' as const }],
  rows: [{ id: 'r1', cells: { c1: 'P-101' } }],
};

/** A file row, and its database at these bytes with this stamp (none: a
 *  database built before stamps). */
function file(
  n: number,
  filename: string,
  c: string,
  stamp?: { id: string; version: string; options?: string; after?: string },
  after?: string,
) {
  h.rows.set(id(n), {
    id: id(n),
    path: 'files',
    title: filename,
    data: { filename, sha256: sha(c) },
  });
  mkdirSync(fileDbsDir(), { recursive: true });
  writeDocFile(fileDbPaths(id(n), sha(c))!.sqlite, DOC, {
    nodeId: id(n),
    ownerId: OWNER,
    ...(stamp
      ? {
          extraMeta: {
            pipeline_id: stamp.id,
            pipeline_version: stamp.version,
            pipeline_api: '1',
            shapes: '',
            ...(stamp.options ? { pipeline_options: stamp.options } : {}),
            ...(stamp.after ? { pipelines_after: stamp.after } : {}),
          },
        }
      : after
        ? { extraMeta: { pipelines_after: after } }
        : {}),
  });
}

const countsOf = (list: Awaited<ReturnType<typeof listPipelines>>) =>
  Object.fromEntries(list.pipelines.map((p) => [p.id, [p.files, p.older]]));

/** Site tags at the version of the code: its entry is current. */
const SITE_V = BUILTIN_PIPELINES.find((p) => p.id === 'site-tags')!.version;
/** The current version of `sheet`: a file read at it is not older. */
const SHEET_V = BUILTIN_PIPELINES.find((p) => p.id === 'sheet')!.version;
const CAD_V = BUILTIN_PIPELINES.find((p) => p.id === 'drawing-cad')!.version;

describe('listPipelines', () => {
  it('lists the built-ins, with zero counts on an empty folder', async () => {
    const list = await listPipelines(OWNER);
    expect(list.api).toBe(1);
    expect(list.countsPartial).toBe(false);
    expect(list.pipelines.map((p) => p.id)).toEqual(BUILTIN_PIPELINES.map((p) => p.id));
    expect(list.pipelines.find((p) => p.id === 'drawing-cad')).toEqual({
      id: 'drawing-cad',
      name: 'CAD drawing',
      description: BUILTIN_PIPELINES.find((p) => p.id === 'drawing-cad')!.description,
      version: '1.1.0',
      source: 'builtin',
      problem: null,
      // P3-2: the problem's fixed word, an addition (null for a built-in).
      problemCode: null,
      start: 'upload',
      kind: 'reader',
      reads: ['dwg', 'dxf', 'dgn'],
      names: [],
      claims: [],
      weight: 'heavy',
      shapes: ['drawing-v1', 'circuit-v1'],
      workers: [],
      asks: [],
      asksToday: null,
      dayCap: null,
      tools: [],
      workspaces: 'all',
      offIn: [],
      after: null,
      tabs: [],
      options: [],
      files: 0,
      older: 0,
      versions: [],
      runs: 0,
      lastRunAt: null,
    });
  });

  it('the router row: its kinds, its ask and its runs; no counts, no options, no workspace list', async () => {
    h.runs.set('pdf-router', 7);
    // A PDF database read by drawing-pdf at its version: counted for the
    // reader only.
    const pdfV = BUILTIN_PIPELINES.find((p) => p.id === 'drawing-pdf')!.version;
    file(1, 'a.pdf', 'a', { id: 'drawing-pdf', version: pdfV });
    const list = await listPipelines(OWNER);
    const router = list.pipelines.find((p) => p.id === 'pdf-router')!;
    expect(router).toEqual({
      id: 'pdf-router',
      name: 'PDF router',
      description: BUILTIN_PIPELINES.find((p) => p.id === 'pdf-router')!.description,
      version: BUILTIN_PIPELINES.find((p) => p.id === 'pdf-router')!.version,
      source: 'builtin',
      problem: null,
      // P3-2: the problem's fixed word, an addition (null for a built-in).
      problemCode: null,
      start: 'upload',
      kind: 'router',
      reads: ['pdf'],
      names: [
        { kind: 'pid', decider: false },
        { kind: 'pfd', decider: true },
        { kind: 'isometric', decider: false },
        { kind: 'equipment_drawing', decider: true },
        { kind: 'datasheet', decider: true },
        { kind: 'table', decider: true },
        { kind: 'scan', decider: false },
        { kind: 'other_drawing', decider: false },
        { kind: 'document', decider: false },
        { kind: 'unsure', decider: false },
        { kind: 'book', decider: false },
      ],
      claims: [],
      weight: 'light',
      shapes: [],
      workers: ['decider'],
      // What it may ask for one file: one ask a page of its page types (M3),
      // to the page cap; the day's count is an Agent's only.
      asks: [{ worker: 'decider', max: PIPELINE_ASK_PAGE_MAX }],
      asksToday: null,
      dayCap: null,
      tools: [],
      workspaces: 'all',
      offIn: [],
      after: null,
      tabs: [],
      options: [],
      files: null,
      older: null,
      versions: [],
      runs: 7,
      lastRunAt: '2026-11-14T08:00:00.000Z',
    });
    const reader = list.pipelines.find((p) => p.id === 'drawing-pdf')!;
    expect(reader.kind).toBe('reader');
    expect(reader.names).toEqual([]);
    expect(reader.claims).toEqual(
      router.names.map((n) => n.kind).filter((k) => k !== 'document' && k !== 'book'),
    );
    expect([reader.files, reader.older]).toEqual([1, 0]);
  });

  it("the Agent row: its kind, the most asks for a file, the day's asks and the cap, from one read", async () => {
    const agent = BUILTIN_PIPELINES.find(isAgent)!;
    const workers: Readonly<Record<string, number>> = agent.needs.workers ?? {};
    expect(Object.keys(workers).length).toBeGreaterThan(0);
    // A database with the Agent's entry counts for it, as for a Transformer.
    file(1, 'a.tif', 'a', undefined, `${agent.id}@${agent.version}`);
    const list = await listPipelines(OWNER);
    const row = list.pipelines.find((p) => p.id === agent.id)!;
    expect(row).toMatchObject({
      kind: 'agent',
      start: 'upload',
      after: null,
      tabs: agent.produces.tabs,
      workers: Object.keys(workers),
      asks: Object.entries(workers).map(([worker, max]) => ({ worker, max })),
      asksToday: 7,
      dayCap: 500,
      files: 1,
      older: 0,
    });
    // One read for the whole list, and no other row carries the count.
    expect(h.asksReads).toBe(1);
    for (const p of list.pipelines.filter((r) => r.kind !== 'agent')) {
      expect([p.asksToday, p.dayCap], p.id).toEqual([null, null]);
    }
  });

  it('gives each pipeline its description, and its runs from the state, read on every call', async () => {
    h.runs.set('site-tags', 3);
    const list = await listPipelines(OWNER);
    for (const p of list.pipelines) {
      expect(p.description.length).toBeGreaterThan(0);
    }
    const tags = list.pipelines.find((p) => p.id === 'site-tags')!;
    expect([tags.runs, tags.lastRunAt]).toEqual([3, '2026-11-14T08:00:00.000Z']);
    expect(list.pipelines.find((p) => p.id === 'sheet')!.runs).toBe(0);
    // The runs are not in the 30 seconds of the counts.
    h.runs.set('site-tags', 4);
    const again = await listPipelines(OWNER);
    expect(again.pipelines.find((p) => p.id === 'site-tags')!.runs).toBe(4);
    expect(h.asked).toHaveLength(1);
  });

  it('gives the files by version, highest first, before stamps last, from the same look', async () => {
    file(1, 'a.csv', 'a', { id: 'sheet', version: '1.10.0' });
    file(2, 'b.csv', 'b', { id: 'sheet', version: '1.9.0' });
    file(3, 'c.csv', 'c', { id: 'sheet', version: '1.10.0', options: '0a1b2c3d' });
    file(4, 'd.csv', 'd');
    file(5, 'e.dwg', 'e', { id: 'drawing-cad', version: '1.0.0', after: `site-tags@${SITE_V}` });
    file(6, 'f.dxf', 'f', undefined, 'site-tags@0.9.0');
    const list = await listPipelines(OWNER);
    const row = (pid: string) => list.pipelines.find((p) => p.id === pid)!;
    expect(row('sheet').versions).toEqual([
      { version: '1.10.0', files: 2 },
      { version: '1.9.0', files: 1 },
      { version: null, files: 1 },
    ]);
    // 1.10.0 with other options, and the one before stamps: not current; a
    // version above the code's is not older.
    expect([row('sheet').files, row('sheet').older]).toEqual([4, 2]);
    expect(row('drawing-cad').versions).toEqual([
      { version: '1.0.0', files: 1 },
      { version: null, files: 1 },
    ]);
    expect(row('site-tags').versions).toEqual([
      { version: SITE_V, files: 1 },
      { version: '0.9.0', files: 1 },
    ]);
    expect([row('site-tags').files, row('site-tags').older]).toEqual([2, 1]);
    expect(row('plan-mspdi').versions).toEqual([]);
    expect(h.asked).toHaveLength(1);
  });

  it('counts by the stamp, an unstamped database by its extension, and only names at the bytes of a row it reads', async () => {
    file(1, 'a.csv', 'a', { id: 'sheet', version: SHEET_V });
    file(2, 'b.xlsx', 'b', { id: 'sheet', version: '0.9.0' });
    file(3, 'c.dwg', 'c');
    // A database of older bytes only: the row now has other bytes.
    file(4, 'd.pdf', 'd', { id: 'drawing-pdf', version: '1.0.0' });
    h.rows.get(id(4))!.data.sha256 = sha('e');
    // A database with no row the caller reads.
    file(5, 'e.csv', 'f', { id: 'sheet', version: SHEET_V });
    h.rows.delete(id(5));
    // A word only: no database.
    writeFileSync(fileDbPaths(id(6), sha('6'))!.none, 'no-rows\n');
    h.rows.set(id(6), { id: id(6), path: 'files', title: 'f.xml', data: { sha256: sha('6') } });

    const list = await listPipelines(OWNER);
    expect(countsOf(list)).toEqual({
      sheet: [2, 1],
      'plan-mspdi': [0, 0],
      // A router has no database of its own: not counted.
      'pdf-router': [null, null],
      'drawing-pdf': [0, 0],
      'plot-dwf': [0, 0],
      'drawing-cad': [1, 1],
      'drawing-raster': [0, 0],
      mail: [0, 0],
      access: [0, 0],
      doclang: [0, 0],
      // No database here has an entry of Site tags.
      'site-tags': [0, 0],
      links: [0, 0],
      // Nor of the Agents, which count by their entry too.
      'iso-title-block': [0, 0],
      'pdf-sheet-read': [0, 0],
      'pdf-pages': [0, 0],
      'pdf-page-read': [0, 0],
      'pdf-form-read': [0, 0],
    });
    expect(list.countsPartial).toBe(false);
    // Numbers only: no file name, no id.
    const text = JSON.stringify(list);
    for (const n of [1, 2, 3, 4, 5, 6]) expect(text).not.toContain(id(n));
    for (const name of ['a.csv', 'b.xlsx', 'c.dwg', 'P-101']) expect(text).not.toContain(name);
  });

  it('counts with the options in force: a file read with other options is older, and the count follows a set at once', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    file(1, 'a.csv', 'a', { id: 'sheet', version: SHEET_V, options: '0a1b2c3d' });
    file(2, 'b.csv', 'b', { id: 'sheet', version: SHEET_V, options: '0a1b2c3d' });
    file(3, 'c.dwg', 'c', {
      id: 'drawing-cad',
      version: CAD_V,
      after: `site-tags@${SITE_V}#0a1b2c3d`,
    });
    file(4, 'd.dwg', 'd', {
      id: 'drawing-cad',
      version: CAD_V,
      after: `other@1.0.0,site-tags@${SITE_V}#0a1b2c3d`,
    });
    // A database built before stamps that Site tags patched (pipeline-reread).
    file(5, 'e.dxf', 'e', undefined, 'site-tags@0.9.0');
    // A drawing Site tags never patched: not counted for it.
    file(6, 'f.dwg', 'f', { id: 'drawing-cad', version: CAD_V });

    let counts = countsOf(await listPipelines(OWNER));
    expect(counts.sheet).toEqual([2, 2]);
    expect(counts['drawing-cad']).toEqual([4, 1]);
    expect(counts['site-tags']).toEqual([3, 3]);
    // A set of Site tags' options: inside the window the look is kept, the
    // compare is not.
    h.hash.set('site-tags', '0a1b2c3d');
    h.hash.set('sheet', '0a1b2c3d');
    counts = countsOf(await listPipelines(OWNER));
    expect(h.asked).toHaveLength(1);
    expect(counts.sheet).toEqual([2, 0]);
    expect(counts['site-tags']).toEqual([3, 1]);
    expect(counts['drawing-cad']).toEqual([4, 1]);
  });

  it('stops at its cap and says so', async () => {
    file(1, 'a.csv', 'a', { id: 'sheet', version: SHEET_V });
    file(2, 'b.csv', 'b', { id: 'sheet', version: SHEET_V });
    file(3, 'c.csv', 'c', { id: 'sheet', version: SHEET_V });
    const list = await listPipelines(OWNER, { max: 2 });
    expect(list.countsPartial).toBe(true);
    expect(countsOf(list).sheet).toEqual([2, 0]);
    expect(h.asked).toEqual([[id(1), id(2)]]);
  });

  it('keeps its counts for a while: a second call inside the window does not look again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = Date.now();
    file(1, 'a.csv', 'a', { id: 'sheet', version: SHEET_V });
    const first = await listPipelines(OWNER);
    file(2, 'b.csv', 'b', { id: 'sheet', version: SHEET_V });
    vi.setSystemTime(t0 + PIPELINE_COUNTS_TTL_MS - 1);
    expect(await listPipelines(OWNER)).toEqual(first);
    expect(h.asked).toHaveLength(1);
    // Past the window it looks again, and sees the new file.
    vi.setSystemTime(t0 + PIPELINE_COUNTS_TTL_MS + 1);
    expect(countsOf(await listPipelines(OWNER)).sheet).toEqual([2, 0]);
    expect(h.asked).toHaveLength(2);
    // A test can forget the kept counts.
    resetPipelineCounts();
    await listPipelines(OWNER);
    expect(h.asked).toHaveLength(3);
  });

  it('gives no counts in a process with no files mount', async () => {
    vi.stubEnv('MANTLE_FILES_ROOT', path.join(root, 'not-there'));
    const list = await listPipelines(OWNER);
    expect(list.pipelines.every((p) => p.files === null && p.older === null)).toBe(true);
    expect(list.countsPartial).toBe(false);
  });
});

describe('pipeline_list', () => {
  it('reads with no input, MCP only, in the settings area, not systemWhole', () => {
    expect(pipeline_list.mcpOnly).toBe(true);
    expect(pipeline_list.policy).toMatchObject({
      effect: 'read',
      spends: 'none',
      scope: { area: 'settings' },
    });
    expect(pipeline_list.policy.scope).toEqual({ area: 'settings' });
    expect(pipeline_list.inputSchema).toEqual({ type: 'object', properties: {} });
  });

  it('gives the same list as listPipelines', async () => {
    file(1, 'a.csv', 'a', { id: 'sheet', version: SHEET_V });
    file(3, 'c.dxf', 'c');
    const out = await pipeline_list.handler({}, { ownerId: OWNER } as ToolHandlerContext);
    expect(out).toEqual({ ok: true, output: await listPipelines(OWNER) });
  });
});

describe('fileReadBy', () => {
  it("gives the stamp's pipeline and version, and null before stamps or with no database", async () => {
    file(1, 'a.csv', 'a', { id: 'sheet', version: SHEET_V });
    file(2, 'b.dwg', 'b');
    expect(await fileReadBy(OWNER, id(1))).toEqual({ pipeline: 'sheet', version: SHEET_V });
    expect(await fileReadBy(OWNER, id(2))).toBeNull();
    expect(await fileReadBy(OWNER, id(9))).toBeNull();
  });
});
