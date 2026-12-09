/**
 * runDoclangReader: the brain's `doclang_reader` worker reads one page
 * picture into DocLang, with the model card's request (the prompt
 * `<doclang>`, temperature 0, 16,384 tokens, special tokens kept). A
 * made-up worker and adapter; no provider, no database.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  plan: [] as Array<'read' | 'cut' | 'cold' | 'refused' | 'fail' | 'empty'>,
  calls: [] as Array<Record<string, unknown>>,
  kinds: [] as string[],
  route: 'ok' as 'ok' | 'none' | 'no_key' | 'unusable' | 'unreadable_key',
  kept: new Map<string, unknown>(),
  keeps: [] as Array<{ kind: string; accepted: boolean }>,
  baseUrl: 'https://made-up-endpoint.example/v1' as string | null,
}));

const DOC = '<doclang><heading level="1"><location value="10"/>Made-up</heading></doclang>';

const chat = async (opts: Record<string, unknown>) => {
  h.calls.push(opts);
  const next = h.plan.shift() ?? 'fail';
  if (next === 'cold') {
    // A Hugging Face endpoint that scales up from zero answers 503.
    throw Object.assign(new Error('custom chat 503: Service Unavailable'), { status: 503 });
  }
  if (next === 'refused') throw Object.assign(new Error('custom chat 400'), { status: 400 });
  if (next === 'fail') throw new Error('timeout');
  return {
    text: next === 'empty' ? '' : DOC,
    model: 'ibm-granite/granite-docling-v2-500m',
    finishReason: next === 'cut' ? 'length' : 'stop',
    tokensIn: 900,
    tokensOut: 40,
  };
};

vi.mock('@mantle/db', () => ({ bumpWorkerUsage: vi.fn() }));
vi.mock('@mantle/db/answer-cache', () => ({
  answerKey: (kind: string, parts: unknown[]) => JSON.stringify([kind, ...parts]),
  bytesKey: (b: Uint8Array) => `bytes:${b.length}`,
  keptAnswer: async (key: string) => h.kept.get(key) ?? null,
  keepAnswer: async (kind: string, key: string, answer: unknown, accepted: boolean) => {
    h.keeps.push({ kind, accepted });
    h.kept.set(key, answer);
  },
}));
vi.mock('@mantle/std', async (orig) => ({
  ...(await orig<typeof import('@mantle/std')>()),
  publicProviderErrorMessage: () => 'The provider refused the call.',
}));
vi.mock('@mantle/api-keys', () => ({
  resolveDefaultWorker: vi.fn(async (_owner: string, kind: string) => {
    h.kinds.push(kind);
    const worker = {
      id: 'w-1',
      slug: 'doclang-reader',
      provider: 'custom',
      model: 'ibm-granite/granite-docling-v2-500m',
      baseUrl: h.baseUrl,
      viaTailnet: false,
      params: {},
    };
    if (h.route === 'ok') return { ok: true, worker, credential: { apiKey: 'k' } };
    if (h.route === 'none') return { ok: false, why: 'none', worker: null };
    return { ok: false, why: h.route, worker };
  }),
}));
vi.mock('@mantle/voice', () => ({
  getChatAdapter: () => ({ providerId: 'custom', adapterName: 'custom-chat', chat }),
}));

import {
  DOCLANG_MAX_TOKENS,
  DOCLANG_PROMPT,
  DOCLANG_TEMPERATURE,
  runDoclangReader,
} from './doclang-reader';

const png = Buffer.from('89504e470d0a1a0a0000000d', 'hex');
const read = () => runDoclangReader({ ownerId: 'o-1', bytes: png, mimeType: 'image/png' });

beforeEach(() => {
  h.plan = [];
  h.calls = [];
  h.kinds = [];
  h.route = 'ok';
  h.kept = new Map();
  h.keeps = [];
  h.baseUrl = 'https://made-up-endpoint.example/v1';
});

describe('runDoclangReader', () => {
  it("sends the model card's request: the picture, then <doclang>; temperature 0; 16,384 tokens; special tokens kept", async () => {
    h.plan = ['read'];
    const out = await read();
    expect(h.kinds).toEqual(['doclang_reader']);
    expect(h.calls).toHaveLength(1);
    const sent = h.calls[0]!;
    expect(sent).toMatchObject({
      apiKey: 'k',
      model: 'ibm-granite/granite-docling-v2-500m',
      baseUrl: 'https://made-up-endpoint.example/v1',
      temperature: 0,
      maxTokens: 16_384,
      extra: { skip_special_tokens: false },
    });
    expect(DOCLANG_PROMPT).toBe('<doclang>');
    expect(DOCLANG_TEMPERATURE).toBe(0);
    expect(DOCLANG_MAX_TOKENS).toBe(16_384);
    const content = (sent.messages as Array<{ role: string; content: unknown[] }>)[0]!;
    expect(content.role).toBe('user');
    expect(content.content).toEqual([
      { type: 'image_url', imageUrl: { url: `data:image/png;base64,${png.toString('base64')}` } },
      { type: 'text', text: '<doclang>' },
    ]);
    expect(out).toMatchObject({
      ran: true,
      attempted: true,
      text: DOC,
      cut: false,
      model: 'ibm-granite/granite-docling-v2-500m',
      note: null,
      tokensIn: 900,
      tokensOut: 40,
    });
  });

  it('a route with no Base URL sends none (the adapter refuses it, as for any custom route)', async () => {
    h.plan = ['read'];
    h.baseUrl = null;
    await read();
    expect('baseUrl' in h.calls[0]!).toBe(false);
  });

  it('an answer stopped at the cap is kept and says cut', async () => {
    h.plan = ['cut'];
    const out = await read();
    expect(out).toMatchObject({ ran: true, text: DOC, cut: true });
  });

  it('a paid answer is kept before it is returned; a try again takes it and pays nothing', async () => {
    h.plan = ['read'];
    await read();
    expect(h.keeps).toEqual([{ kind: 'doclang_reader', accepted: true }]);
    const again = await read();
    expect(h.calls).toHaveLength(1);
    expect(again).toMatchObject({ ran: true, text: DOC });
  });

  it('an empty answer is kept, not accepted, and says why', async () => {
    h.plan = ['empty'];
    const out = await read();
    expect(out).toMatchObject({ ran: true, text: '', note: 'DocLang reader returned no text.' });
    expect(h.keeps).toEqual([{ kind: 'doclang_reader', accepted: false }]);
  });

  it('a cold endpoint (503) is the provider\'s "not now": no answer, a wait, nothing kept', async () => {
    h.plan = ['cold'];
    const out = await read();
    expect(out).toMatchObject({ ran: false, attempted: true, text: '' });
    expect(out.wait?.reason).toBe('overloaded');
    expect(h.keeps).toEqual([]);
  });

  it('a refusal is a failure with no wait', async () => {
    h.plan = ['refused'];
    const out = await read();
    expect(out).toMatchObject({ ran: false, attempted: true });
    expect(out.wait).toBeUndefined();
    expect(out.note).toBe('DocLang reader failed: The provider refused the call.');
  });

  it('no worker: nothing is called, model null', async () => {
    h.route = 'none';
    const out = await read();
    expect(out).toMatchObject({ ran: false, attempted: false, model: null });
    expect(h.calls).toHaveLength(0);
  });

  it('a worker with no key: nothing is called', async () => {
    h.route = 'no_key';
    const out = await read();
    expect(out).toMatchObject({ ran: false, attempted: false, model: null });
    expect(h.calls).toHaveLength(0);
  });

  it('no picture: nothing is asked', async () => {
    const out = await runDoclangReader({
      ownerId: 'o-1',
      bytes: Buffer.alloc(0),
      mimeType: 'image/png',
    });
    expect(out).toMatchObject({ ran: false, attempted: false });
    expect(h.kinds).toEqual([]);
  });
});
