import { describe, expect, it } from 'vitest';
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

describe('appCoverPrompt', () => {
  it('uses the description, else the summary, and asks for no text', () => {
    const p = appCoverPrompt({ title: 'Permits', description: null, summary: 'Live permits.' });
    expect(p).toContain('"Permits"');
    expect(p).toContain('Live permits.');
    expect(p).toContain('No text');
  });
});
