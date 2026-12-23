import { describe, expect, it } from 'vitest';
import { APP_PICTURE_MAX_BYTES } from '@mantle/content';
import { appCoverPrompt, appCoverWebp } from './app-cover';

type Img = new (b: Uint8Array) => {
  metadata(): Promise<{ width: number; height: number; format: string }>;
  resize(w: number, h: number, o: object): { png(): { bytes(): Promise<Uint8Array> } };
};
const Image = (globalThis as unknown as { Bun: { Image: Img } }).Bun.Image;
/** A one-pixel PNG, drawn up to the size asked. */
const png = (w: number, h: number) =>
  new Image(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    ),
  )
    .resize(w, h, { fit: 'fill' })
    .png()
    .bytes();

describe('appCoverWebp', () => {
  it('makes a WebP 960 wide, the shape kept', async () => {
    const out = (await appCoverWebp(await png(1920, 1080)))!;
    expect(await new Image(out).metadata()).toMatchObject({
      width: 960,
      height: 540,
      format: 'webp',
    });
  });

  it('never enlarges, and refuses what is no picture', async () => {
    const out = (await appCoverWebp(await png(320, 180)))!;
    expect(await new Image(out).metadata()).toMatchObject({ width: 320, height: 180 });
    expect(await appCoverWebp(Buffer.from('<svg/>'))).toBeNull();
  });
});

/** The worst picture there is, as an uncompressed BMP: noise, square. */
function noiseBmp(side: number): Buffer {
  const row = side * 3 + ((4 - ((side * 3) % 4)) % 4);
  const out = Buffer.alloc(54 + row * side);
  out.write('BM');
  out.writeUInt32LE(out.length, 2);
  out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14);
  out.writeInt32LE(side, 18);
  out.writeInt32LE(side, 22);
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(24, 28);
  let x = 1;
  for (let i = 54; i < out.length; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

describe('a busy picture', () => {
  it('is made smaller until an app may keep it', async () => {
    const out = (await appCoverWebp(noiseBmp(1024)))!;
    expect(out.length).toBeLessThanOrEqual(APP_PICTURE_MAX_BYTES);
    expect((await new Image(out).metadata()).width).toBeLessThan(960);
  });
});

describe('appCoverPrompt', () => {
  it('uses the description, else the summary, and asks for no text', () => {
    const p = appCoverPrompt({ title: 'Permits', description: null, summary: 'Live permits.' });
    expect(p).toContain('"Permits"');
    expect(p).toContain('Live permits.');
    expect(p).toContain('No text');
  });
});
