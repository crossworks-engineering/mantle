/**
 * The time a picture read may take. Each vision adapter gives its own 60
 * seconds to the provider call, and a caller's `timeoutMs` takes its place
 * (the Scan reader's read sets 120 seconds: a full page of text at the answer
 * cap needs more than 60).
 *
 * The provider call is a stand-in that records its deadline and then fails,
 * so no adapter reads an answer here.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PROVIDER_TIMEOUTS } from '@mantle/std';

const seen = vi.hoisted(() => ({ deadlines: [] as unknown[] }));

vi.mock('./provider-fetch', async (original) => ({
  ...(await original<typeof import('./provider-fetch')>()),
  providerFetch: async (_input: unknown, _init: unknown, opts: unknown) => {
    seen.deadlines.push(opts);
    throw new Error('stand-in: no provider here');
  },
}));

import { anthropicVisionAdapter } from './anthropic-vision';
import { googleVisionAdapter } from './google-vision';
import { openAiVisionAdapter } from './openai-vision';
import { openrouterVisionAdapter } from './openrouter-vision';
import { xaiVisionAdapter } from './xai-vision';

const ADAPTERS = {
  openrouter: openrouterVisionAdapter,
  anthropic: anthropicVisionAdapter,
  openai: openAiVisionAdapter,
  google: googleVisionAdapter,
  xai: xaiVisionAdapter,
};

beforeEach(() => {
  seen.deadlines = [];
});

describe.each(Object.entries(ADAPTERS))(
  '%s vision: the time of a picture read',
  (_name, adapter) => {
    const read = (timeoutMs?: number) =>
      adapter
        .extract(Buffer.from('made-up'), {
          apiKey: 'made-up-key',
          mimeType: 'image/png',
          prompt: 'read it',
          model: 'made/up-model',
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
        })
        .catch(() => undefined);

    it("a caller's `timeoutMs` is the deadline of the provider call", async () => {
      await read(120_000);
      expect(seen.deadlines).toEqual([{ timeoutMs: 120_000 }]);
    });

    it("with none, the call keeps the adapter's own 60 seconds", async () => {
      await read();
      expect(seen.deadlines).toEqual([{ timeoutMs: PROVIDER_TIMEOUTS.vision }]);
    });
  },
);
