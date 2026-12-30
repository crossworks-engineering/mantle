/**
 * An app's header picture (brain task f06dfc45), of its Gallery card and its
 * page on a linked box: a logo, a screenshot or a drawn image in, the small
 * WebP the app keeps out. Bun's own image codec does it (Bun.Image), so a
 * generated picture of a few MB never reaches a card. The shape is left as it
 * is: the card decides how it fits.
 */
import { APP_PICTURE_MAX_BYTES, setAppPicture } from '@mantle/content';

/** The width a card needs at twice the pixels, then smaller tries for a
 *  picture so busy that its WebP passes what an app may keep. */
const COVER_TRIES = [
  { width: 960, quality: 78 },
  { width: 960, quality: 55 },
  { width: 640, quality: 50 },
  { width: 480, quality: 40 },
] as const;
/** A picture past this many pixels is refused before it is decoded. */
const COVER_MAX_PIXELS = 50_000_000;
/** Past this, app_update does not read the file. */
export const APP_COVER_SOURCE_MAX_BYTES = 20 * 1024 * 1024;

export const APP_COVER_UNREADABLE =
  'That file is not a picture this box can read. Use a PNG, JPEG or WebP image.';

type BunImage = {
  metadata(): Promise<{ width: number; height: number }>;
  resize(w: number, h: number, o: { fit: 'inside'; withoutEnlargement: boolean }): BunImage;
  webp(o: { quality: number }): BunImage;
  bytes(): Promise<Uint8Array>;
};
type BunImageClass = new (bytes: Uint8Array) => BunImage;

/** The WebP of `bytes`, or null when it is no picture this box reads. */
export async function appCoverWebp(
  bytes: Uint8Array,
  /** A picture of an app keeps its text readable: one wider try first. */
  first: readonly { width: number; quality: number }[] = [],
): Promise<Buffer | null> {
  const { Image } = (globalThis as unknown as { Bun: { Image: BunImageClass } }).Bun;
  try {
    const { width, height } = await new Image(bytes).metadata();
    if (width * height > COVER_MAX_PIXELS) return null;
    for (const { width: side, quality } of [...first, ...COVER_TRIES]) {
      const out = await new Image(bytes)
        .resize(side, side, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality })
        .bytes();
      if (out.length <= APP_PICTURE_MAX_BYTES) return Buffer.from(out);
    }
    return null;
  } catch {
    return null;
  }
}

/** Give the app this picture. `unreadable`: nothing changed. */
export async function setAppCoverFromImage(
  ownerId: string,
  appId: string,
  bytes: Uint8Array,
): Promise<'set' | 'unreadable' | 'no-app'> {
  const webp = await appCoverWebp(bytes);
  if (!webp) return 'unreadable';
  return (await setAppPicture(ownerId, appId, webp)) ? 'set' : 'no-app';
}

/** What Generate header asks for: the app's own words, in one calm style, so
 *  the cards of a workspace sit well together. */
export function appCoverPrompt(app: {
  title: string;
  description: string | null;
  summary: string | null;
}): string {
  const about = (app.description ?? app.summary ?? '').trim().slice(0, 500);
  return [
    `A calm wide header illustration for a work tool named "${app.title}".`,
    about ? `What the tool does: ${about}` : '',
    'Simple flat shapes, soft muted colours, plenty of empty space, one clear subject in the middle.',
    "No text, no letters, no logos, no people's faces.",
  ]
    .filter(Boolean)
    .join(' ');
}
