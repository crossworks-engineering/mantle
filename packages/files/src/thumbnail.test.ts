import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  isThumbable,
  imageTypeOf,
  thumbnailFor,
  deleteThumbnailsFor,
  thumbsRoot,
  VIEW_MAX_DIM,
} from './thumbnail';

// The render runs in the parser (POST /image/thumbnail); here its job
// function stands in for the exchange, a refused image answering null as
// the parser's `failed` does.
// Each render records whether it ran as interactive (a person waiting).
const scopes = vi.hoisted(() => [] as Array<boolean | undefined>);
vi.mock('./parser-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./parser-client')>();
  const { thumbnailImage } = await import('./image-read');
  return {
    ...actual,
    parserThumbnail: (
      bytes: Buffer,
      mimeType: string,
      maxDim: number,
      format: 'jpeg' | 'webp' = 'jpeg',
    ) => {
      scopes.push(actual.currentParserScope()?.interactive);
      return thumbnailImage(bytes, mimeType === 'image/heic', maxDim, format).catch(() => null);
    },
  };
});

/**
 * Real renders against a temp root: the parser's render function stands in
 * for the parser exchange, so the whole pipeline (decode, scale, JPEG, disk
 * cache) runs without a database or a server. The cache-hit case is proven by making the second
 * call's loadBytes explode: if it still answers, the bytes came from disk.
 */
let tmpRoot: string;
let prevFilesRoot: string | undefined;

beforeAll(async () => {
  tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'thumb-test-'));
  prevFilesRoot = process.env.MANTLE_FILES_ROOT;
  process.env.MANTLE_FILES_ROOT = path.join(tmpRoot, 'files');
});

afterAll(async () => {
  if (prevFilesRoot === undefined) delete process.env.MANTLE_FILES_ROOT;
  else process.env.MANTLE_FILES_ROOT = prevFilesRoot;
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

async function testPng(width: number, height: number): Promise<Buffer> {
  const { createCanvas } = await import('@napi-rs/canvas');
  const c = createCanvas(width, height);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#3366cc';
  ctx.fillRect(0, 0, width, height);
  return c.toBuffer('image/png');
}

describe('isThumbable', () => {
  it('accepts raster images, with charset noise tolerated', () => {
    for (const m of ['image/png', 'image/jpeg', 'image/webp', 'IMAGE/PNG; charset=binary']) {
      expect(isThumbable(m), m).toBe(true);
    }
  });

  it('accepts a TIFF and a PDF, which the parser draws to a picture first', () => {
    for (const m of ['image/tiff', 'image/tif', 'application/pdf', 'Application/PDF; x=1']) {
      expect(isThumbable(m), m).toBe(true);
    }
  });

  it('refuses svg (scales in the browser), gif (animation), and non-images', () => {
    for (const m of ['image/svg+xml', 'image/gif', 'application/pdfx', 'video/mp4', '']) {
      expect(isThumbable(m), m).toBe(false);
    }
  });
});

describe('thumbnailFor', () => {
  it('renders, bounds the long edge, and caches to disk', async () => {
    const png = await testPng(1600, 800);
    const out = await thumbnailFor({
      sha256: 'a'.repeat(64),
      mimeType: 'image/png',
      loadBytes: async () => png,
    });
    expect(out).not.toBeNull();
    // A person is waiting: the parser exchange runs interactive (the head of
    // the parser's queue, no wait behind background extracts).
    expect(scopes.at(-1)).toBe(true);
    // JPEG magic — the derivative is a real encode, not the input passed back.
    expect(out![0]).toBe(0xff);
    expect(out![1]).toBe(0xd8);
    const cached = await fs.readdir(thumbsRoot());
    expect(cached.some((f) => f.startsWith('a'.repeat(64)))).toBe(true);

    // Second call: loadBytes exploding proves the answer came from the cache.
    const again = await thumbnailFor({
      sha256: 'a'.repeat(64),
      mimeType: 'image/png',
      loadBytes: async () => {
        throw new Error('must not load original on a cache hit');
      },
    });
    expect(again).not.toBeNull();
    expect(again!.equals(out!)).toBe(true);
  });

  it('does not upscale a small image', async () => {
    const png = await testPng(64, 64);
    const out = await thumbnailFor({
      sha256: 'b'.repeat(64),
      mimeType: 'image/png',
      loadBytes: async () => png,
    });
    expect(out).not.toBeNull();
    const { loadImage } = await import('@napi-rs/canvas');
    const img = await loadImage(out!);
    expect(img.width).toBe(64);
    expect(img.height).toBe(64);
  });

  it('answers null (never throws) for unsupported and broken input', async () => {
    expect(
      await thumbnailFor({
        sha256: 'c'.repeat(64),
        mimeType: 'application/pdf',
        loadBytes: async () => Buffer.from('x'),
      }),
    ).toBeNull();
    expect(
      await thumbnailFor({
        sha256: 'd'.repeat(64),
        mimeType: 'image/png',
        loadBytes: async () => Buffer.from('not a png at all'),
      }),
    ).toBeNull();
    expect(
      await thumbnailFor({
        sha256: 'e'.repeat(64),
        mimeType: 'image/png',
        loadBytes: async () => null,
      }),
    ).toBeNull();
  });
});

describe("a picture's view copy", () => {
  /** A drawing-like PNG: a transparent sheet with dark lines. */
  async function drawingPng(width: number, height: number): Promise<Buffer> {
    const { createCanvas } = await import('@napi-rs/canvas');
    const c = createCanvas(width, height);
    const ctx = c.getContext('2d');
    ctx.strokeStyle = '#111111';
    for (let x = 0; x < width; x += 40) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(width - x, height);
      ctx.stroke();
    }
    return c.toBuffer('image/png');
  }

  it('is a WebP of VIEW_MAX_DIM on the long edge, cached apart from the tile', async () => {
    const png = await drawingPng(5400, 3600);
    const sha = '7'.repeat(64);
    const tile = await thumbnailFor({
      sha256: sha,
      mimeType: 'image/png',
      loadBytes: async () => png,
    });
    const view = await thumbnailFor({
      sha256: sha,
      mimeType: 'image/png',
      maxDim: VIEW_MAX_DIM,
      format: 'webp',
      loadBytes: async () => png,
    });
    expect(tile && imageTypeOf(tile)).toBe('image/jpeg');
    expect(view && imageTypeOf(view)).toBe('image/webp');
    const { loadImage } = await import('@napi-rs/canvas');
    const img = await loadImage(view!);
    expect(img.width).toBe(VIEW_MAX_DIM);
    expect(img.height).toBe(Math.round((3600 * VIEW_MAX_DIM) / 5400));
    // Smaller than the PNG it stands for, and the PNG is not touched.
    expect(view!.byteLength).toBeLessThan(png.byteLength);
    const cached = (await fs.readdir(thumbsRoot())).filter((f) => f.startsWith(sha));
    expect(cached.sort()).toEqual([`${sha}.${VIEW_MAX_DIM}.webp`, `${sha}.512.jpg`]);

    // A cache hit: the original is not loaded again.
    const again = await thumbnailFor({
      sha256: sha,
      mimeType: 'image/png',
      maxDim: VIEW_MAX_DIM,
      format: 'webp',
      loadBytes: async () => {
        throw new Error('must not load original on a cache hit');
      },
    });
    expect(again!.equals(view!)).toBe(true);
    // A delete takes both copies.
    await deleteThumbnailsFor(sha);
    expect((await fs.readdir(thumbsRoot())).some((f) => f.startsWith(sha))).toBe(false);
  });

  it('keeps the alpha of a transparent PNG (the tile is on white)', async () => {
    const png = await drawingPng(300, 200);
    const view = await thumbnailFor({
      sha256: '8'.repeat(64),
      mimeType: 'image/png',
      maxDim: VIEW_MAX_DIM,
      format: 'webp',
      loadBytes: async () => png,
    });
    const { createCanvas, loadImage } = await import('@napi-rs/canvas');
    const img = await loadImage(view!);
    expect(img.width).toBe(300); // never upscaled
    const c = createCanvas(img.width, img.height);
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    // The top right corner has no line: see-through, as in the PNG.
    expect(ctx.getImageData(img.width - 2, 1, 1, 1).data[3]).toBe(0);
  });
});

describe('imageTypeOf', () => {
  it('tells a WebP from a JPEG by the magic', () => {
    expect(imageTypeOf(Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1'))).toBe('image/webp');
    expect(imageTypeOf(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(imageTypeOf(Buffer.alloc(0))).toBe('image/jpeg');
  });
});

describe('deleteThumbnailsFor', () => {
  it('removes every dimension for a hash and tolerates absence', async () => {
    await deleteThumbnailsFor('a'.repeat(64));
    const left = await fs.readdir(thumbsRoot());
    expect(left.some((f) => f.startsWith('a'.repeat(64)))).toBe(false);
    await deleteThumbnailsFor(null); // no-op, must not throw
    await deleteThumbnailsFor('f'.repeat(64)); // nothing there, must not throw
  });
});

describe('thumbnailFor under load (audit S1)', () => {
  it('refuses an oversized source by its size, before reading it', async () => {
    let loads = 0;
    const out = await thumbnailFor({
      sha256: '1'.repeat(64),
      mimeType: 'image/png',
      sizeBytes: 99 * 1024 * 1024,
      loadBytes: async () => {
        loads++;
        return Buffer.alloc(1);
      },
    });
    expect(out).toBeNull();
    expect(loads).toBe(0);
  });

  it('remembers a failed render, so a repeat does not load the source again', async () => {
    let loads = 0;
    const args = {
      sha256: '2'.repeat(64),
      mimeType: 'image/png',
      loadBytes: async () => {
        loads++;
        return Buffer.from('not a png at all');
      },
    };
    expect(await thumbnailFor(args)).toBeNull();
    expect(await thumbnailFor(args)).toBeNull();
    expect(loads).toBe(1);
    // A delete clears the marker with the derivatives.
    await deleteThumbnailsFor('2'.repeat(64));
    expect(await thumbnailFor(args)).toBeNull();
    expect(loads).toBe(2);
  });

  it('parallel requests for one image share one load', async () => {
    const png = await testPng(64, 64);
    let loads = 0;
    const args = {
      sha256: '3'.repeat(64),
      mimeType: 'image/png',
      loadBytes: async () => {
        loads++;
        await new Promise((r) => setTimeout(r, 20));
        return png;
      },
    };
    const outs = await Promise.all(Array.from({ length: 8 }, () => thumbnailFor(args)));
    expect(outs.every((o) => o !== null)).toBe(true);
    expect(loads).toBe(1);
  });
});
