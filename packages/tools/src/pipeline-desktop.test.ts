/**
 * `pipeline_answer` (docs/pipelines.md, "A desktop agent answers the asks"),
 * with stand-ins for the file row, its database, the keep and the run, so no
 * Postgres and no parser.
 *
 * The case of 2026-12-22: an agent sent new answers for asks that had their
 * rows, with no `correct` at the tool. The tool kept them, queued the run and
 * said `kept: N, queued: true`; the run let the rows stand (as it must), so
 * nothing changed and nothing said why.
 *
 *  - An answer with no `correct` for an ask that has its rows: the reply
 *    counts it (`stands`) and says how to replace the rows (`hint`).
 *  - A correction, and a first answer: nothing stands, no hint.
 *  - `correct: true` is kept with each answer; left out, it is not.
 *
 * And `next` of `pipeline_asks`, when the look gives the asks in parts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentLookFn } from '@mantle/content/file-database';
import { AGENT_HASH_COLUMN, AGENT_KEY_COLUMN } from '@mantle/content/pipeline-agent';

const h = vi.hoisted(() => ({
  /** What the tool kept. */
  kept: [] as { hash: string; answer: { text: string; model: string; correct?: true } }[],
  /** The hashes of the asks whose rows the Agent's tab holds. */
  stored: [] as string[],
  /** The parts the look gives, each the keys of its asks; `whole`: a step
   *  that knows no parts. `next`: where the look ends. */
  parts: [] as string[][],
  whole: false,
  next: undefined as string | undefined,
  /** The `lookPart` of the last look, and the parts it took. */
  lookPart: undefined as unknown,
  took: 0,
  /** The tabs that were read. */
  tabs: [] as string[],
}));

vi.mock('@mantle/db', async (orig) => ({
  ...(await orig<typeof import('@mantle/db')>()),
  assertItemRight: vi.fn(async () => undefined),
}));

vi.mock('@mantle/db/answer-cache', async (orig) => ({
  ...(await orig<typeof import('@mantle/db/answer-cache')>()),
  keepDesktopAnswers: vi.fn(async (_nodeId: string, answers: typeof h.kept) => {
    h.kept.push(...answers);
  }),
  desktopAnswersOf: vi.fn(async () => new Map()),
}));

vi.mock('@mantle/files', async (orig) => ({
  ...(await orig<typeof import('@mantle/files')>()),
  fileDataRow: vi.fn(async (_owner: string, id: string) => ({
    id,
    path: 'files',
    title: 'sheet.pdf',
    data: { filename: 'sheet.pdf', sha256: 'a'.repeat(64) },
  })),
  fileDataRefusal: vi.fn(async () => null),
  readFileNodeBytes: vi.fn(async () => ({ bytes: Buffer.from('x'), filename: 'sheet.pdf' })),
  fileDbSqlitePath: vi.fn(async () => '/no/such/file.sqlite'),
}));

vi.mock('@mantle/content/file-database', async (orig) => ({
  ...(await orig<typeof import('@mantle/content/file-database')>()),
  readFileRowNow: vi.fn(async () => ({ sha256: 'a'.repeat(64), isPrivate: false, home: null })),
  // The look, part by part, as lookInParts gives it.
  runAgentOnFile: vi.fn(async (args: { look: AgentLookFn; lookPart: unknown }) => {
    h.lookPart = args.lookPart;
    for (const keys of h.parts) {
      h.took += 1;
      const asks = keys.map((key) => ({
        key,
        fields: [],
        list: false,
        page: 1,
        picture: Buffer.from(key),
        mime: 'image/png',
        hash: key.repeat(64),
      }));
      const said = args.look(asks as never, new Set(h.stored), !h.whole);
      if (said === 'enough') break;
    }
    return { status: 'looked', warnings: [], ...(h.next ? { next: h.next } : {}) };
  }),
  textTabAt: vi.fn((_abs: string, name: string) => {
    h.tabs.push(name);
    return {
      name,
      columns: [
        { name: AGENT_KEY_COLUMN, type: 'text' },
        { name: AGENT_HASH_COLUMN, type: 'text' },
      ],
      rows: h.stored.map((hash, i) => [`sheet:${i}`, hash]),
    };
  }),
}));

vi.mock('@mantle/content/pipeline-registry', async (orig) => {
  const f = await import('@mantle/files');
  const agent = f.BUILTIN_PIPELINES.find((p) => p.id === 'pdf-sheet-read')!;
  return {
    ...(await orig<typeof import('@mantle/content/pipeline-registry')>()),
    boxPipelines: vi.fn(async () => ({
      byId: (id: string) => (id === agent.id ? agent : undefined),
      agents: [agent],
    })),
  };
});

vi.mock('@mantle/content/pipeline-folder', async (orig) => ({
  ...(await orig<typeof import('@mantle/content/pipeline-folder')>()),
  diskAnswer: vi.fn(async () => undefined),
}));

vi.mock('@mantle/content/pipeline-state', async (orig) => ({
  ...(await orig<typeof import('@mantle/content/pipeline-state')>()),
  pipelineStateOf: vi.fn(async () => ({ options: {}, offIn: [] })),
}));

// The dry run takes the file; the real run queues one job.
vi.mock('./pipeline-run', async (orig) => ({
  ...(await orig<typeof import('./pipeline-run')>()),
  runPipelines: vi.fn(async (_owner: string, input: { apply?: boolean }) => ({
    ok: true,
    answer: { skipped: {}, queued: input.apply === true ? 1 : 0, busy: false },
  })),
}));

const { pipelineAnswer, pipelineAsks } = await import('./pipeline-desktop');

const OWNER = '00000000-0000-4000-8000-000000000000';
const FILE = '11111111-1111-4111-8111-111111111111';
const hash = (c: string) => c.repeat(64);
const call = (answers: { hash: string; answer: unknown }[], more: Record<string, unknown> = {}) =>
  pipelineAnswer(OWNER, {
    file_id: FILE,
    pipeline: 'pdf-sheet-read',
    model: 'test-model',
    answers,
    ...more,
  });

beforeEach(() => {
  h.kept = [];
  h.stored = [];
  h.tabs = [];
  h.parts = [];
  h.whole = false;
  h.next = undefined;
  h.took = 0;
});

describe('pipeline_asks: the look gives the asks in parts', () => {
  const asks = async (more: Record<string, unknown> = {}) => {
    const res = await pipelineAsks(OWNER, { file_id: FILE, pipeline: 'pdf-sheet-read', ...more });
    return res.ok
      ? { keys: res.answer.asks.map((a) => a.key), next: res.answer.next }
      : { error: res.error };
  };

  it('asks for `limit` asks after `after`, and takes no other part when it has them', async () => {
    h.parts = [['b', 'c'], ['d']];
    h.next = 'c';
    expect(await asks({ after: 'a', limit: 2 })).toEqual({ keys: ['b', 'c'], next: 'c' });
    expect(h.lookPart).toEqual({ after: 'a', max: 2 });
    expect(h.took).toBe(1);
  });

  it('a part with more open asks than the answer takes: `next` is the last one given', async () => {
    h.stored = [hash('a')];
    h.parts = [['a'], ['b', 'c']];
    h.next = 'c';
    expect(await asks({ limit: 1 })).toEqual({ keys: ['b'], next: 'b' });
  });

  it('only answered asks in the time of the call: no ask, and `next` goes on', async () => {
    h.stored = [hash('a'), hash('b')];
    h.parts = [['a'], ['b']];
    h.next = 'b';
    expect(await asks()).toEqual({ keys: [], next: 'b' });
    h.next = undefined;
    expect(await asks()).toEqual({ keys: [], next: null });
  });

  it('a step that knows no parts: the asks after `after` of the whole list, as before', async () => {
    h.whole = true;
    h.parts = [['a', 'b', 'c', 'd']];
    expect(await asks({ after: 'a', limit: 2 })).toEqual({ keys: ['b', 'c'], next: 'c' });
    expect(await asks({ after: 'b', limit: 2 })).toEqual({ keys: ['c', 'd'], next: null });
    expect(await asks({ after: 'x' })).toEqual({
      error: 'after names no ask of this list: start again without it.',
    });
  });
});

describe('pipeline_answer: an answer for an ask that has its rows', () => {
  it('with no `correct`, the reply counts it and says how to replace the rows', async () => {
    h.stored = [hash('a')];
    const res = await call([
      { hash: hash('a'), answer: { 'Line number': 'L-2' } },
      { hash: hash('b'), answer: { 'Line number': 'L-3' } },
    ]);
    expect(res).toMatchObject({
      ok: true,
      answer: { kept: 2, queued: true, busy: false, skipped: null, stands: 1 },
    });
    const hint = res.ok ? res.answer.hint : undefined;
    expect(hint).toContain('1 of the answers');
    expect(hint).toContain('`correct: true`');
    // The rows are read from the Agent's first tab, by the hash of the ask.
    expect(h.tabs).toEqual(['Title block']);
    expect(h.kept.map((k) => k.answer.correct)).toEqual([undefined, undefined]);
  });

  it('with `correct: true`, nothing stands, and each answer is kept as a correction', async () => {
    h.stored = [hash('a')];
    const res = await call([{ hash: hash('a'), answer: { 'Line number': 'L-2' } }], {
      correct: true,
    });
    expect(res).toMatchObject({ ok: true, answer: { kept: 1, queued: true, stands: 0 } });
    expect(res.ok && 'hint' in res.answer).toBe(false);
    expect(h.kept).toEqual([
      {
        hash: hash('a'),
        answer: { text: '{"Line number":"L-2"}', model: 'test-model', correct: true },
      },
    ]);
  });

  it('a first answer (no row of its hash): nothing stands', async () => {
    h.stored = [hash('c')];
    const res = await call([{ hash: hash('a'), answer: '{"Line number":"L-1"}' }]);
    expect(res).toMatchObject({ ok: true, answer: { kept: 1, queued: true, stands: 0 } });
    expect(res.ok && 'hint' in res.answer).toBe(false);
  });
});
