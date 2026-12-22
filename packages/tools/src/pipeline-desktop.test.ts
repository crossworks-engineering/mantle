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
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_HASH_COLUMN, AGENT_KEY_COLUMN } from '@mantle/content/pipeline-agent';

const h = vi.hoisted(() => ({
  /** What the tool kept. */
  kept: [] as { hash: string; answer: { text: string; model: string; correct?: true } }[],
  /** The hashes of the asks whose rows the Agent's tab holds. */
  stored: [] as string[],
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
}));

vi.mock('@mantle/files', async (orig) => ({
  ...(await orig<typeof import('@mantle/files')>()),
  fileDataRow: vi.fn(async (_owner: string, id: string) => ({
    id,
    path: 'files',
    title: 'sheet.pdf',
    data: { filename: 'sheet.pdf', sha256: 'a'.repeat(64) },
  })),
  fileDbSqlitePath: vi.fn(async () => '/no/such/file.sqlite'),
}));

vi.mock('@mantle/content/file-database', async (orig) => ({
  ...(await orig<typeof import('@mantle/content/file-database')>()),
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

// The dry run takes the file; the real run queues one job.
vi.mock('./pipeline-run', async (orig) => ({
  ...(await orig<typeof import('./pipeline-run')>()),
  runPipelines: vi.fn(async (_owner: string, input: { apply?: boolean }) => ({
    ok: true,
    answer: { skipped: {}, queued: input.apply === true ? 1 : 0, busy: false },
  })),
}));

const { pipelineAnswer } = await import('./pipeline-desktop');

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
