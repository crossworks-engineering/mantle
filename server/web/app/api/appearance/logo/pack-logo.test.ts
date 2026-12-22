/**
 * The settings pack's logo, end to end on the brain (docs/editions.md, "The
 * settings pack"): a box with no logo upload of its own answers the pack's
 * logo versions on /api/appearance (the login screen) and serves the pack's
 * bytes on /api/appearance/logo, both variants. The order: the box's upload,
 * then the pack, then base. A WebP pack logo serves as image/webp. /api/shell
 * reads the same packBrand (shell-parts.test.ts pins its shape).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NO_PACK,
  readEditionPack,
  type EditionPackState,
  type PackLogo,
} from '@/lib/system-manifest/pack';

const SAMPLE = path.join(__dirname, '../../../../lib/system-manifest/__fixtures__/sample-pack');

const h = vi.hoisted(() => ({
  pack: null as unknown as EditionPackState,
  prefs: {} as Record<string, string | undefined>,
}));

vi.mock('@/lib/system-manifest/manifest', () => ({
  get EDITION_PACK() {
    return h.pack;
  },
}));
vi.mock('@mantle/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mantle/db')>()),
  resolveSingleOwnerId: async () => 'owner-1',
}));
vi.mock('@mantle/content', () => ({
  loadProfilePreferences: async () => h.prefs,
  logoVersion: (key: string | undefined) => (key ? 'abcd1234' : null),
}));
vi.mock('@mantle/storage', () => ({
  getContent: async () => {
    const { Readable } = await import('node:stream');
    return { body: Readable.from([Buffer.from('<svg/>')]), contentLength: 6 };
  },
}));

/** The sample pack, loaded, with its brand as read from the folder. */
function loaded(brand: EditionPackState['brand']): EditionPackState {
  const read = readEditionPack(SAMPLE, '0.803.21');
  if (read.state !== 'read') throw new Error('the sample pack must read');
  return { ...NO_PACK, state: 'loaded', info: read.info, brand };
}
const sampleBrand = () => {
  const read = readEditionPack(SAMPLE, '0.803.21');
  if (read.state !== 'read') throw new Error('the sample pack must read');
  return read.brand;
};
const WEBP: PackLogo = {
  type: 'image/webp',
  bytes: Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]),
  version: 'p0badc0de',
};

const appearance = async () => {
  const { GET } = await import('../route');
  return (await (await GET()).json()) as Record<string, unknown>;
};
const variantOf = async (variant: string) => {
  const { GET } = await import('./route');
  return GET(new Request(`http://brain.example.invalid/api/appearance/logo${variant}`));
};
const logo = (dark = false) => variantOf(dark ? '?variant=dark' : '');

beforeEach(() => {
  h.prefs = {};
  h.pack = loaded(sampleBrand());
});

describe("the settings pack's logo", () => {
  it('fills both versions and serves both variants when the box has no upload', async () => {
    const brand = sampleBrand();
    const a = await appearance();
    expect(a.productName).toBe('Sample OS');
    expect(a.logoVersion).toBe(brand.logo!.version);
    expect(a.logoDarkVersion).toBe(brand.logoDark!.version);
    const light = await logo();
    expect(light.status).toBe(200);
    expect(light.headers.get('content-type')).toBe('image/svg+xml');
    expect(light.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(Buffer.from(await light.arrayBuffer())).toEqual(
      readFileSync(path.join(SAMPLE, 'brand', 'logo-light.svg')),
    );
    const dark = await logo(true);
    expect(dark.status).toBe(200);
    expect(Buffer.from(await dark.arrayBuffer())).toEqual(
      readFileSync(path.join(SAMPLE, 'brand', 'logo-dark.svg')),
    );
  });

  it('serves a WebP pack logo as image/webp, and a missing dark variant as 404', async () => {
    h.pack = loaded({ logo: WEBP, logoDark: null, marks: {} });
    expect((await appearance()).logoVersion).toBe('p0badc0de');
    const light = await logo();
    expect(light.headers.get('content-type')).toBe('image/webp');
    expect(Buffer.from(await light.arrayBuffer())).toEqual(WEBP.bytes);
    // The client falls back to the light logo (it knows both versions).
    expect((await logo(true)).status).toBe(404);
  });

  it("puts the box's own upload first, and never mixes it with the pack's", async () => {
    h.prefs = { logoKey: 'logos/abc', logoType: 'image/svg+xml' };
    const a = await appearance();
    expect(a.logoVersion).toBe('abcd1234');
    expect(a.logoDarkVersion).toBeNull();
    expect((await logo()).status).toBe(200);
    // The box has a light upload only: no pack dark logo beside it.
    expect((await logo(true)).status).toBe(404);
  });

  it('serves the product marks, whatever logo the box uploaded', async () => {
    h.prefs = { logoKey: 'logos/abc', logoType: 'image/svg+xml' };
    const { marks } = sampleBrand();
    expect((await appearance()).productMarks).toEqual({
      light: marks.light!.version,
      dark: marks.dark!.version,
      square: marks.square!.version,
      icon: marks.icon!.version,
    });
    const square = await variantOf('?variant=product-square');
    expect(square.headers.get('content-type')).toBe('image/svg+xml');
    // Shut, but for a picture inside the SVG itself.
    expect(square.headers.get('content-security-policy')).toBe(
      "default-src 'none'; img-src data:; style-src 'unsafe-inline'",
    );
    expect(Buffer.from(await square.arrayBuffer())).toEqual(marks.square!.bytes);
    // Not in the pack: never another picture in its place.
    expect((await variantOf('?variant=product-square-dark')).status).toBe(404);
  });

  it('is base with no pack', async () => {
    h.pack = NO_PACK;
    const a = await appearance();
    expect(a.productMarks).toBeNull();
    expect((await variantOf('?variant=product-icon')).status).toBe(404);
    expect(a.productName).toBeNull();
    expect(a.logoVersion).toBeNull();
    expect((await logo()).status).toBe(404);
  });
});
