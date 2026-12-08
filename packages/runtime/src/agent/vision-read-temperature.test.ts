/**
 * Every call of the vision worker is a read, at the one low temperature
 * (`VISION_READ_TEMPERATURE`, @mantle/std): the form ask of a form page and
 * the drawing ask of a drawing sheet (the two Agent asks of
 * server/api pipeline-ask.ts, whose `vision` is `runVisionWorker`) hand it
 * to the adapter. A made-up worker and adapter; no provider, no database.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ seen: [] as Record<string, unknown>[] }));

vi.mock('@mantle/db', () => ({ bumpWorkerUsage: vi.fn(), getDefaultWorker: vi.fn() }));
vi.mock('@mantle/db/answer-cache', () => ({
  answerKey: (...parts: unknown[]) => JSON.stringify(parts),
  bytesKey: () => 'bytes',
  keepAnswer: vi.fn(async () => {}),
  keptAnswer: vi.fn(async () => null),
}));
vi.mock('@mantle/api-keys', () => ({
  getApiKeyById: vi.fn(),
  resolveDefaultWorker: vi.fn(async () => ({
    ok: true,
    worker: { id: 'w-1', provider: 'made-up', model: 'made-up-model', params: {} },
    credential: { apiKey: 'k' },
  })),
}));
vi.mock('@mantle/voice', () => ({
  DEFAULT_VISION_DESCRIBE_PROMPT: 'describe',
  getVisionAdapter: () => ({
    adapterName: 'made-up',
    extract: async (_bytes: Buffer, opts: Record<string, unknown>) => {
      h.seen.push(opts);
      return { text: '{}' };
    },
  }),
}));
vi.mock('@mantle/files', async (orig) => ({
  ...(await orig<typeof import('@mantle/files')>()),
  transcodeImageForVision: async (bytes: Buffer, mimeType: string) => ({ bytes, mimeType }),
}));

import { VISION_READ_TEMPERATURE } from '@mantle/std';
import {
  ASK_FORM_QUESTION,
  ASK_FORM_SYSTEM_TEXT,
  ASK_SYSTEM_TEXT,
  askQuestionOf,
} from '@mantle/content/pipeline-agent';
import { runVisionWorker } from './attachments';

const read = (systemPrompt: string, prompt: string) =>
  runVisionWorker({
    ownerId: 'o-1',
    bytes: Buffer.from('made-up picture'),
    mimeType: 'image/png',
    systemPrompt,
    prompt,
    leastThinking: true,
  });

describe('vision read temperature', () => {
  beforeEach(() => {
    h.seen = [];
  });

  it('is one low number, 0 to 0.3', () => {
    expect(VISION_READ_TEMPERATURE).toBeGreaterThanOrEqual(0);
    expect(VISION_READ_TEMPERATURE).toBeLessThanOrEqual(0.3);
  });

  it('the form ask of a form page hands it to the adapter', async () => {
    await read(ASK_FORM_SYSTEM_TEXT, ASK_FORM_QUESTION);
    expect(h.seen).toHaveLength(1);
    expect(h.seen[0]).toMatchObject({ temperature: VISION_READ_TEMPERATURE });
  });

  it('the drawing ask of a drawing sheet hands it to the adapter', async () => {
    await read(ASK_SYSTEM_TEXT, askQuestionOf([{ name: 'Drawing number' }], true));
    expect(h.seen).toHaveLength(1);
    expect(h.seen[0]).toMatchObject({ temperature: VISION_READ_TEMPERATURE });
  });
});
