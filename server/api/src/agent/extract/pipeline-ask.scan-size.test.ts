/**
 * A book's scanned page whose picture is past the size one Scan reader read
 * may send (./pipeline-ask.ts), with the REAL runScanReader and the real
 * scanPictureFit: only the worker's route, the provider's adapter, the
 * parser's shrink and the trace are stand-ins. The other tests of the ask
 * stand in for the whole read, so none of them sees what a large picture
 * does to a book's run:
 *  - the picture is made a JPEG and read, one call;
 *  - a JPEG still past the size is a final answer with no text (a row,
 *    taken by hash on a run again), so the pages after it are still asked;
 *  - no call went out for it, so it is no step of the day count;
 *  - a shrink that failed in passing is a failed ask, not a final one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ParserError, type PipelineManifest } from '@mantle/files';
import type { AgentAsk } from '@mantle/content/pipeline-agent';
import { PIPELINE_ASK_USE } from '@mantle/content/pipeline-asks';

const h = vi.hoisted(() => ({
  steps: [] as { meta: Record<string, unknown>; skipped?: string; error?: string }[],
  sent: [] as { bytes: Buffer; mimeType: unknown }[],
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
    extract: async (bytes: Buffer, opts: { mimeType?: unknown }) => {
      h.sent.push({ bytes, mimeType: opts.mimeType });
      const rows = Array.from({ length: 12 }, (_, i) => `ROW ${i} | VALVE | 2-${i} | ASTM A105`);
      return {
        text: `${rows.join('\n')}\n[figures: 0]`,
        model: 'made-up-model',
        finishReason: 'stop',
        tokensIn: 3000,
        tokensOut: 400,
      };
    },
  }),
}));

import { SCAN_PICTURE_MAX_BYTES } from '@mantle/runtime/agent';

const PAGES_AGENT = {
  id: 'pdf-page-read',
  version: '1.3.0',
  needs: { weight: 'heavy', workers: { vision: 10 } },
  produces: { tabs: ['Page text'], pages: true },
} as unknown as PipelineManifest;

/** A noisy colour scan of a large page: its picture is past the size. */
const BIG = Buffer.alloc(SCAN_PICTURE_MAX_BYTES + 1);
const pageAsk = (page: number, picture: Buffer, hash: string): AgentAsk => ({
  key: `page-${page}`,
  worker: 'vision',
  fields: [{ name: 'Text' }],
  list: false,
  page,
  picture,
  mime: 'image/png',
  hash,
  pdf: Buffer.from('%PDF-1.4 page'),
  scan: { lines: 12 },
});
const PAGE_40 = pageAsk(40, BIG, 'c'.repeat(64));
const PAGE_41 = pageAsk(41, Buffer.from('a small picture'), 'd'.repeat(64));

describe('a book page whose picture is past the size of one Scan reader read', () => {
  let mod: typeof import('./pipeline-ask');
  let shrunk: number;
  const asker = (shrink: (bytes: Buffer) => Promise<Buffer | null>, more = {}) =>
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
      shrink: async (bytes, mimeType, maxSide) => {
        shrunk += 1;
        expect([mimeType, maxSide]).toEqual(['image/png', 4096]);
        return shrink(bytes);
      },
      ...more,
    });
  const counted = () => h.steps.filter((s) => s.meta.use === PIPELINE_ASK_USE);

  beforeEach(async () => {
    mod = await import('./pipeline-ask');
    h.steps.length = 0;
    h.sent.length = 0;
    shrunk = 0;
  });

  it('is made a JPEG and read: one call with the JPEG, one step of the day count', async () => {
    const jpeg = Buffer.from('the same page as a JPEG');
    const answer = await asker(async () => jpeg)(PAGE_40);
    expect(answer).toMatchObject({ ok: true, output: { model: 'scan_reader:picture' } });
    const text = (answer as { output: { values: { Text: string } } }).output.values.Text;
    expect(text).toContain('ROW 11 | VALVE');
    expect(shrunk).toBe(1);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.bytes).toBe(jpeg);
    expect(h.sent[0]!.mimeType).toBe('image/jpeg');
    expect(counted()).toHaveLength(1);
  });

  it('still past the size as a JPEG: a final answer with no text, no call, and the run goes on', async () => {
    const ask = asker(async () => Buffer.alloc(SCAN_PICTURE_MAX_BYTES + 1));
    // An answer, not a failure: the run stores it as the page's row (by the
    // ask's hash, so a run again takes it) and asks the pages after it.
    expect(await ask(PAGE_40)).toEqual({
      ok: true,
      output: { values: { Text: null }, model: 'scan_reader:too_large' },
    });
    expect(h.sent).toHaveLength(0);
    // No call went out: not one of the day count.
    expect(counted()).toHaveLength(0);
    expect(h.steps[0]!.skipped).toBe('too_large');
    expect(h.steps[0]!.error).toBeUndefined();
    // The page after it is read.
    expect(await ask(PAGE_41)).toMatchObject({
      ok: true,
      output: { model: 'scan_reader:picture' },
    });
    expect(h.sent).toHaveLength(1);
    expect(counted()).toHaveLength(1);
  });

  it('a picture under the size is sent as it is, with no shrink', async () => {
    await asker(async () => null)(PAGE_41);
    expect(shrunk).toBe(0);
    expect(h.sent[0]!.bytes).toBe(PAGE_41.picture);
    expect(h.sent[0]!.mimeType).toBe('image/png');
  });

  it('a shrink that failed in passing, or a busy parser: a failed ask, not final, no call, not counted', async () => {
    const busy = new ParserError('busy', 'busy', { retryable: true, terminal: false });
    const shrinks = [
      async () => null,
      async () => {
        throw busy;
      },
    ];
    for (const shrink of shrinks) {
      h.steps.length = 0;
      expect(await asker(shrink)(PAGE_40)).toEqual({
        ok: false,
        error: 'failed',
        reason: 'scan_reader_failed',
      });
      expect(h.sent).toHaveLength(0);
      expect(counted()).toHaveLength(0);
    }
  });

  it('a page too large is kept as such for a chat turn that shares the reads', async () => {
    const kept: unknown[] = [];
    const ask = asker(async () => Buffer.alloc(SCAN_PICTURE_MAX_BYTES + 1), {
      shared: async () => ({
        hooks: {
          keep: async (pages: unknown[]) => {
            kept.push(...pages);
            return true;
          },
        },
      }),
    });
    await ask(PAGE_40);
    expect(kept).toEqual([{ page: 40, method: 'unread', text: '', why: 'too_large' }]);
  });
});
