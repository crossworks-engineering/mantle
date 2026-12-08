/**
 * `temperature` on the vision reads (VisionExtractOptions, a read's
 * `VISION_READ_TEMPERATURE`): the request body carries it when the caller
 * gives it, and leaves it out when not. Where a model may refuse it, the
 * adapter leaves it out: Anthropic by the chat adapter's list of models
 * with no sampling settings; OpenAI and xAI always (their reasoning models
 * refuse a temperature other than 1). OpenRouter drops a setting a model
 * does not take, so it sends it for every model.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { openrouterExtractImages, openrouterVisionAdapter } from './openrouter-vision';
import { googleVisionAdapter } from './google-vision';
import { anthropicVisionAdapter } from './anthropic-vision';
import { openAiVisionAdapter } from './openai-vision';
import { xaiVisionAdapter } from './xai-vision';
import type { VisionDispatcher, VisionExtractOptions } from './types';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** The body of the one request, with a reply every adapter can read. */
async function bodyOf(run: () => Promise<unknown>): Promise<Record<string, unknown>> {
  let sent: Record<string, unknown> = {};
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    sent = JSON.parse(String(init?.body));
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: 'read' } }],
        content: [{ type: 'text', text: 'read' }],
        candidates: [{ content: { parts: [{ text: 'read' }] } }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;
  await run();
  return sent;
}

const opts = (model: string, temperature?: number): VisionExtractOptions => ({
  apiKey: 'made-up-key',
  mimeType: 'image/png',
  prompt: 'read it',
  model,
  ...(temperature === undefined ? {} : { temperature }),
});

const extract = (a: VisionDispatcher, model: string, temperature?: number) =>
  bodyOf(() => a.extract(Buffer.from('made-up'), opts(model, temperature)));

describe('vision reads: temperature', () => {
  it('OpenRouter: one picture and several pictures carry it when given', async () => {
    expect((await extract(openrouterVisionAdapter, 'made/up-model', 0.1)).temperature).toBe(0.1);
    expect((await extract(openrouterVisionAdapter, 'made/up-model')).temperature).toBeUndefined();
    const images = [{ bytes: Buffer.from('made-up'), mimeType: 'image/png' }];
    const several = (t?: number) =>
      bodyOf(() => openrouterExtractImages(images, opts('made/up-model', t)));
    expect((await several(0.1)).temperature).toBe(0.1);
    expect((await several()).temperature).toBeUndefined();
  });

  it('Google: in the generation settings when given', async () => {
    const config = async (t?: number) =>
      (await extract(googleVisionAdapter, 'gemini-made-up', t)).generationConfig as Record<
        string,
        unknown
      >;
    expect((await config(0.1)).temperature).toBe(0.1);
    expect((await config()).temperature).toBeUndefined();
  });

  it('Anthropic: given to a model that takes it, never to one that refuses it', async () => {
    expect((await extract(anthropicVisionAdapter, 'claude-haiku-4-5', 0.1)).temperature).toBe(0.1);
    expect((await extract(anthropicVisionAdapter, 'claude-haiku-4-5')).temperature).toBeUndefined();
    expect(
      (await extract(anthropicVisionAdapter, 'claude-sonnet-5-20260101', 0.1)).temperature,
    ).toBeUndefined();
  });

  it('OpenAI and xAI: left out (a reasoning model refuses it)', async () => {
    expect((await extract(openAiVisionAdapter, 'gpt-made-up', 0.1)).temperature).toBeUndefined();
    expect((await extract(xaiVisionAdapter, 'grok-made-up', 0.1)).temperature).toBeUndefined();
  });
});
