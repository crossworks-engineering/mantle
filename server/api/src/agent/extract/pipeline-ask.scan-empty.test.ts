/**
 * A book with a scanned page the Scan reader answers with no content each
 * time (a 200 with no text: a model that says nothing of that page), with
 * the REAL runScanReader, the real ask (./pipeline-ask.ts) and the real run
 * of the asks (agentRows): only the worker's route, the provider's adapter
 * and the trace are stand-ins.
 *  - the first empty answer is asked one time more;
 *  - the second empty answer is the page's answer: a row with no text, so
 *    the run does not stop and the pages after it are read;
 *  - a run again takes that row by its hash: no call for the page.
 * Before, two empty answers were a failed ask (`scan_reader_failed`), which
 * stops the asks after it, on every run, at two paid calls a run.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PipelineManifest } from '@mantle/files';
import { agentRows, type AgentAsk } from '@mantle/content/pipeline-agent';
import { PIPELINE_ASK_USE } from '@mantle/content/pipeline-asks';

const h = vi.hoisted(() => ({
  steps: [] as { meta: Record<string, unknown>; skipped?: string; error?: string }[],
  /** The picture of each provider call, in order. */
  sent: [] as string[],
  /** The pictures the provider answers with no content, each time. */
  empty: new Set<string>(),
  /** How many times more a picture is answered with no content. */
  emptyFirst: new Map<string, number>(),
}));

vi.mock('@mantle/tracing', async (orig) => ({
  ...(await orig<typeof import('@mantle/tracing')>()),
  step: vi.fn(async (_init: unknown, fn: (handle: unknown) => Promise<unknown>) => {
    const entry: (typeof h.steps)[number] = { meta: {} };
    h.steps.push(entry);
    return fn({
      setMeta: (m: Record<string, unknown>) => Object.assign(entry.meta, m),
      setSkipped: (r?: string) => (entry.skipped = r ?? 'skipped'),
      setError: (m: string) => (entry.error = m),
      setOutput: () => {},
    });
  }),
}));
vi.mock('@mantle/db', async (orig) => ({
  ...(await orig<typeof import('@mantle/db')>()),
  bumpWorkerUsage: vi.fn(async () => {}),
}));
vi.mock('@mantle/api-keys', async (orig) => ({
  ...(await orig<typeof import('@mantle/api-keys')>()),
  resolveDefaultWorker: vi.fn(async () => ({
    ok: true,
    worker: {
      id: 'w-1',
      slug: 'scan-reader',
      provider: 'made-up',
      model: 'made-up-model',
      params: {},
    },
    credential: { apiKey: 'k' },
  })),
}));
vi.mock('@mantle/voice', async (orig) => ({
  ...(await orig<typeof import('@mantle/voice')>()),
  getVisionAdapter: () => ({
    adapterName: 'made-up',
    extract: async (bytes: Buffer) => {
      const picture = bytes.toString();
      h.sent.push(picture);
      const base = { model: 'made-up-model', finishReason: 'stop', tokensIn: 3000 };
      const left = h.emptyFirst.get(picture) ?? 0;
      if (left > 0) h.emptyFirst.set(picture, left - 1);
      if (h.empty.has(picture) || left > 0) return { ...base, text: '', tokensOut: 0 };
      const rows = Array.from({ length: 12 }, (_, i) => `ROW ${i} | VALVE | 2-${i} | ${picture}`);
      return { ...base, text: `${rows.join('\n')}\n[figures: 0]`, tokensOut: 400 };
    },
  }),
}));

const PAGES_AGENT = {
  id: 'pdf-page-read',
  version: '1.3.0',
  needs: { weight: 'heavy', workers: { vision: 10 } },
  produces: { tabs: ['Page text'], pages: true },
} as unknown as PipelineManifest;

const pageAsk = (page: number, hash: string): AgentAsk => ({
  key: `page-${page}`,
  worker: 'vision',
  fields: [{ name: 'Text' }],
  list: false,
  page,
  picture: Buffer.from(`picture of page ${page}`),
  mime: 'image/png',
  hash,
  pdf: Buffer.from('%PDF-1.4 page'),
  scan: { lines: 12 },
});
const BOOK = [
  pageAsk(40, 'a'.repeat(64)),
  pageAsk(41, 'b'.repeat(64)),
  pageAsk(42, 'c'.repeat(64)),
];
const EMPTY_PAGE = 'picture of page 41';

describe('a book with a scanned page the Scan reader answers empty each time', () => {
  let mod: typeof import('./pipeline-ask');
  const asker = () =>
    mod.pipelineAskOf('owner', 'node', PAGES_AGENT, {
      offHere: async () => false,
      llmAllowed: async () => true,
      asksToday: async () => 0,
      dayCap: () => 500,
      vision: (async () => {
        throw new Error('no vision call in these tests');
      }) as never,
      check: (async () => null) as never,
      shared: async () => ({ alone: true as const }),
      keep: async () => {},
      keepFigure: async () => true,
      shrink: async () => null,
    });
  /** The rows of a run's tab, as the tab stores them (a run again). */
  const storedOf = (sheet: NonNullable<Awaited<ReturnType<typeof agentRows>>['sheet']>) =>
    sheet.rows.map((r) => Object.fromEntries(sheet.columns.map((c, i) => [c.name, r[i]])));
  const textOf = (out: Awaited<ReturnType<typeof agentRows>>, key: string) => {
    const at = out.sheet!.columns.findIndex((c) => c.name === 'Text');
    return out.sheet!.rows.find((r) => r[0] === key)?.[at];
  };

  beforeEach(async () => {
    mod = await import('./pipeline-ask');
    h.steps.length = 0;
    h.sent.length = 0;
    h.empty.clear();
    h.emptyFirst.clear();
  });

  it('the run finishes: the empty page is a row with no text, and the pages after it are read', async () => {
    h.empty.add(EMPTY_PAGE);
    const out = await agentRows('Page text', BOOK, [], asker());
    // No stop: every ask was answered.
    expect(out.stopped).toBeUndefined();
    expect(out.made).toBe(3);
    expect(out.sheet!.rows.map((r) => r[0])).toEqual(['page-40', 'page-41', 'page-42']);
    expect(textOf(out, 'page-40')).toContain('ROW 11 | VALVE');
    expect(textOf(out, 'page-41')).toBeNull();
    // The page after the empty one is read.
    expect(textOf(out, 'page-42')).toContain('picture of page 42');
    // One call a page, and one more for the first empty answer: 2 at most.
    expect(h.sent).toEqual(['picture of page 40', EMPTY_PAGE, EMPTY_PAGE, 'picture of page 42']);
    // The empty page: an answer the check judged bad, not a failed step.
    const step = h.steps[1]!;
    expect(step.error).toBeUndefined();
    expect(step.meta).toMatchObject({ ran: true, textLength: 0, judged: 'bad' });
    expect(step.meta.quality).toContain('no_text');
    expect(h.steps.filter((s) => s.meta.use === PIPELINE_ASK_USE)).toHaveLength(3);

    // A run again takes every row by its hash, the empty page's too: the
    // page is final, and nothing is paid for it again.
    h.sent.length = 0;
    const again = await agentRows('Page text', BOOK, storedOf(out.sheet!), asker());
    expect(again.stopped).toBeUndefined();
    expect(again.reused).toBe(3);
    expect(again.made).toBe(0);
    expect(h.sent).toEqual([]);
  });

  it('a page answered empty one time is asked one time more, and read', async () => {
    h.emptyFirst.set(EMPTY_PAGE, 1);
    const out = await agentRows('Page text', BOOK, [], asker());
    expect(out.stopped).toBeUndefined();
    expect(textOf(out, 'page-41')).toContain('picture of page 41');
    expect(h.sent.filter((p) => p === EMPTY_PAGE)).toHaveLength(2);
  });
});
