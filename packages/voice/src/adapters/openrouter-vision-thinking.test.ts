/**
 * `leastThinking` on the OpenRouter image read: the request asks for the
 * least reasoning only when the caller sets it (the sketch read of a scanned
 * drawing, whose answer cap a thinking model would fill), and is unchanged
 * otherwise.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { openrouterVisionAdapter } from './openrouter-vision';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

async function bodyOf(leastThinking?: boolean): Promise<Record<string, unknown>> {
  let sent: Record<string, unknown> = {};
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    sent = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: '1: TK-7' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  await openrouterVisionAdapter.extract(Buffer.from('made-up'), {
    apiKey: 'made-up-key',
    mimeType: 'image/png',
    prompt: 'read it',
    model: 'made/up-model',
    maxTokens: 280,
    ...(leastThinking === undefined ? {} : { leastThinking }),
  });
  return sent;
}

describe('openrouter vision: least thinking', () => {
  it('asks for minimal reasoning when the caller sets it', async () => {
    const body = await bodyOf(true);
    expect(body.reasoning).toEqual({ effort: 'minimal', exclude: true });
    expect(body.max_tokens).toBe(280);
  });

  it('sends no reasoning setting otherwise', async () => {
    expect((await bodyOf()).reasoning).toBeUndefined();
    expect((await bodyOf(false)).reasoning).toBeUndefined();
  });
});

describe("openrouter vision: the call's own time", () => {
  /** A provider that never answers: the call ends only when it is cut. */
  const neverAnswers = () => {
    globalThis.fetch = ((_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error));
      })) as typeof fetch;
  };
  const call = (timeoutMs?: number) =>
    openrouterVisionAdapter.extract(Buffer.from('made-up'), {
      apiKey: 'made-up-key',
      mimeType: 'image/png',
      prompt: 'read it',
      model: 'made/up-model',
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });

  it("a caller's `timeoutMs` is the time of the whole exchange (the Scan reader's read sets it)", async () => {
    neverAnswers();
    const began = Date.now();
    await expect(call(40)).rejects.toThrow(/timed out/);
    expect(Date.now() - began).toBeLessThan(5_000);
  });

  it("with none, the call keeps the adapter's own time, far past a short one", async () => {
    neverAnswers();
    const won = await Promise.race([
      call().then(
        () => 'ended',
        () => 'ended',
      ),
      new Promise<string>((r) => setTimeout(() => r('still open'), 300)),
    ]);
    expect(won).toBe('still open');
  });
});
