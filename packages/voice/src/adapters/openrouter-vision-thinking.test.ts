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

describe('openrouter vision: a 200 that carries a fault', () => {
  const finishOf = async (answer: unknown) => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(answer), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch;
    const r = await openrouterVisionAdapter.extract(Buffer.from('made-up'), {
      apiKey: 'made-up-key',
      mimeType: 'image/png',
      prompt: 'read it',
      model: 'made/up-model',
    });
    return [r.text, r.finishReason];
  };

  it('a top-level error with no choices is the finish reason `error`, not an empty answer', async () => {
    expect(await finishOf({ error: { code: 502, message: 'made-up upstream fault' } })).toEqual([
      '',
      'error',
    ]);
    expect(await finishOf({ error: { code: 502 }, choices: [] })).toEqual(['', 'error']);
  });

  it('an answer keeps its own finish reason; an empty one with no fault names none', async () => {
    expect(
      await finishOf({ choices: [{ message: { content: 'TK-7' }, finish_reason: 'stop' }] }),
    ).toEqual(['TK-7', 'stop']);
    expect(await finishOf({ choices: [{ message: { content: '' } }] })).toEqual(['', undefined]);
    expect(await finishOf({})).toEqual(['', undefined]);
  });
});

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
