/**
 * The Scan reader's test in Settings (testDocument, ai-worker-rpc.ts): a
 * PDF in, its first page drawn by the parser and read by the worker's model
 * with the read's own call (scanReaderCall), so a model that cannot read a
 * picture shows its provider's error there. A made-up worker, adapter and
 * parser; no provider, no database.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  kind: 'scan_reader' as string,
  wired: true,
  pages: [
    { pageNumber: 1, png: Buffer.from('made-up page picture'), mime: 'image/jpeg' },
  ] as Array<{
    pageNumber: number;
    png: Buffer;
    mime: string;
  }>,
  refuse: false,
  extract: [] as Array<{ bytes: Buffer; opts: Record<string, unknown> }>,
  raster: [] as Array<{ bytes: Buffer; opts: Record<string, unknown> }>,
  split: [] as Array<{ bytes: Buffer; opts: Record<string, unknown> }>,
  parsed: 0,
  shrunk: [] as Array<{ bytes: Buffer; mimeType: string; maxSide: number }>,
  jpeg: Buffer.from('the same page as a JPEG') as Buffer | null,
  /** The parser's cut of the first page; null: the made-up CUT. */
  cut: null as Buffer | null,
}));

vi.mock('@/lib/ai-workers', () => ({
  getAiWorker: vi.fn(async () => ({
    id: 'w-1',
    kind: h.kind,
    provider: 'made-up',
    model: 'made-up/picture-model',
    apiKeyId: 'key-1',
    params: {},
    systemPrompt: 'a prompt of the row: the read does not use it',
  })),
}));
vi.mock('@mantle/api-keys', () => ({
  getApiKeyById: vi.fn(async () => ({ apiKey: 'k' })),
}));
vi.mock('@mantle/voice', async (orig) => ({
  ...(await orig<typeof import('@mantle/voice')>()),
  getVisionAdapter: () =>
    h.wired
      ? {
          adapterName: 'made-up-vision',
          extract: async (bytes: Buffer, opts: Record<string, unknown>) => {
            h.extract.push({ bytes, opts });
            if (h.refuse) {
              throw Object.assign(new Error('made-up 400: this model takes no image'), {
                status: 400,
              });
            }
            return {
              text: 'MADE-UP PAGE 1\nVALVE | 2-150 | A105\n[figures: 1]',
              model: 'made-up/picture-model-served',
              tokensIn: 3000,
              tokensOut: 20,
            };
          },
          parsePdf: async () => {
            h.parsed += 1;
            throw new Error('the Scan reader has no PDF parser path');
          },
        }
      : null,
}));
vi.mock('@mantle/files', async (orig) => ({
  ...(await orig<typeof import('@mantle/files')>()),
  parserPdfSplit: vi.fn(async (bytes: Buffer, opts: Record<string, unknown>) => {
    h.split.push({ bytes, opts });
    return { bytes: h.cut ?? CUT, pageFrom: 1, pageTo: 1, pagesTotal: 3 };
  }),
  parserRasterizePdf: vi.fn(async (bytes: Buffer, opts: Record<string, unknown>) => {
    h.raster.push({ bytes, opts });
    return h.pages;
  }),
  parserThumbnail: vi.fn(async (bytes: Buffer, mimeType: string, maxSide: number) => {
    h.shrunk.push({ bytes, mimeType, maxSide });
    return h.jpeg;
  }),
}));

import { PIPELINE_ASK_PICTURE_MAX_BYTES } from '@mantle/files';
import { SCAN_PICTURE_MAX_BYTES, SCAN_READER_SYSTEM } from '@mantle/runtime/agent';
import { testDocument, testVision } from './ai-worker-rpc';

const pdf = Buffer.from('%PDF-1.4 made-up scan');
/** The parser's cut of the first page (drawn again when it must be). */
const CUT = Buffer.from('%PDF-1.4 the first page, cut');
const run = () => testDocument('u-1', 'w-1', pdf.toString('base64'));

beforeEach(() => {
  h.kind = 'scan_reader';
  h.wired = true;
  h.refuse = false;
  h.pages = [{ pageNumber: 1, png: Buffer.from('made-up page picture'), mime: 'image/jpeg' }];
  h.extract = [];
  h.raster = [];
  h.split = [];
  h.parsed = 0;
  h.shrunk = [];
  h.jpeg = Buffer.from('the same page as a JPEG');
  h.cut = null;
});

describe('the Scan reader test in Settings', () => {
  it("draws the PDF's first page and has the worker's model read the picture, as the read does", async () => {
    const out = await run();
    // The first page is cut as the read cuts it (drawn again by the parser
    // past the size or the pixel limit), and the picture is of that cut.
    expect(h.split).toHaveLength(1);
    expect(h.split[0]!.bytes.equals(pdf)).toBe(true);
    expect(h.split[0]!.opts).toEqual({ from: 1, pages: 1, mb: 64, fitMb: 10 });
    expect(h.raster).toHaveLength(1);
    expect(h.raster[0]!.bytes.equals(CUT)).toBe(true);
    expect(h.raster[0]!.opts).toEqual({ maxPages: 1 });
    expect(h.extract).toHaveLength(1);
    expect(h.extract[0]!.bytes.toString()).toBe('made-up page picture');
    expect(h.extract[0]!.opts).toEqual({
      apiKey: 'k',
      mimeType: 'image/jpeg',
      systemPrompt: SCAN_READER_SYSTEM,
      prompt: 'Transcribe this page.',
      model: 'made-up/picture-model',
      maxTokens: 8000,
      temperature: 0,
      leastThinking: true,
      timeoutMs: 120_000,
    });
    expect(h.parsed).toBe(0);
    // A picture under the size of one call goes as it is.
    expect(h.shrunk).toHaveLength(0);
    // The page's text, with the figures line taken off.
    expect(out).toEqual({
      ok: true,
      text: 'MADE-UP PAGE 1\nVALVE | 2-150 | A105',
      model: 'made-up/picture-model-served',
      adapter: 'made-up-vision',
      tokensIn: 3000,
      tokensOut: 20,
    });
  });

  it('a first page whose picture is past the size of one call goes as a JPEG, as in the read', async () => {
    const big = Buffer.alloc(SCAN_PICTURE_MAX_BYTES + 1);
    h.pages = [{ pageNumber: 1, png: big, mime: 'image/png' }];
    await run();
    expect(h.shrunk).toHaveLength(1);
    expect(h.shrunk[0]!.bytes).toBe(big);
    expect([h.shrunk[0]!.mimeType, h.shrunk[0]!.maxSide]).toEqual(['image/png', 4096]);
    expect(h.extract).toHaveLength(1);
    expect(h.extract[0]!.bytes.toString()).toBe('the same page as a JPEG');
    expect(h.extract[0]!.opts.mimeType).toBe('image/jpeg');
    // No JPEG: said, and no call with a picture the provider refuses.
    h.extract = [];
    h.jpeg = null;
    await expect(run()).rejects.toThrow('could not be made smaller');
    expect(h.extract).toHaveLength(0);
  });

  it('a first page still past the size of one call after its cut is too large, as in the read: not drawn, no call', async () => {
    // The parser could not draw it again under the size (pdfSplit sends
    // such a cut as it is): the read says `too_large` before any draw.
    h.cut = Buffer.alloc(PIPELINE_ASK_PICTURE_MAX_BYTES + 1);
    await expect(run()).rejects.toThrow('too large for the Scan reader');
    expect(h.raster).toHaveLength(0);
    expect(h.extract).toHaveLength(0);
    // At the size it is drawn and read.
    h.cut = Buffer.alloc(PIPELINE_ASK_PICTURE_MAX_BYTES);
    await run();
    expect(h.raster).toHaveLength(1);
    expect(h.extract).toHaveLength(1);
  });

  it("a model that cannot read a picture: the provider's error is the test's", async () => {
    h.refuse = true;
    await expect(run()).rejects.toThrow('this model takes no image');
    expect(h.extract).toHaveLength(1);
  });

  it('a provider that is not wired, a PDF with no page to draw, no PDF: said, no call', async () => {
    h.wired = false;
    await expect(run()).rejects.toThrow("isn't wired to read a picture");
    h.wired = true;
    h.pages = [];
    await expect(run()).rejects.toThrow('could not be drawn');
    await expect(testDocument('u-1', 'w-1', '')).rejects.toThrow('empty PDF buffer');
    expect(h.extract).toHaveLength(0);
  });

  it('the picture test of the vision worker sends a Scan reader to the PDF test', async () => {
    await expect(testVision('u-1', 'w-1', 'AAAA', 'image/png')).rejects.toThrow(
      'test it with a PDF',
    );
    expect(h.extract).toHaveLength(0);
  });
});
