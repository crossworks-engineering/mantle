/**
 * Image thumbnails — the cached, resized derivative behind `?thumb=1`.
 *
 * A file grid that shows real previews needs small images, not the originals:
 * a folder of 40 phone photos is ~200 MB of JPEG, and handing that to a grid
 * of <img> tags makes "browse my gallery" a bandwidth incident. This module
 * renders a bounded-size JPEG per image and caches it on disk, so each photo
 * pays the decode ONCE per content-version.
 *
 * Engine: the parser service (./image-read.ts: `@napi-rs/canvas`, with HEIC
 * through `heic-convert` first), so a decode bomb (a small file with a huge
 * header) kills a parser job, never the web process. This module keeps the
 * cache and the failure markers.
 *
 * Two sizes, one cache. A grid tile is a JPEG of 512 on the long edge
 * (`?thumb=1`). A picture's view copy (`?view=1`) is a WebP of
 * {@link VIEW_MAX_DIM}: a viewer shows it at once and swaps the original in
 * when its bytes have come (a drawing's render is a PNG of several MB, slow
 * on a far link). Both are made from the original, which is never changed,
 * on the first request: the cache is the web's own (the extract runs in
 * another container, which does not see it), and the viewer asks for the
 * copy and the original at once, so a first view waits no longer than it
 * did before the copy.
 *
 * Cache layout: `<filesRoot>/../file-thumbs/<sha256>.<maxDim>.<jpg|webp>` — a
 * SIBLING of the files root (the retired forum-upload quarantine did the same),
 * deliberately outside the watched `files` tree so the disk-sync watcher
 * never mistakes a derivative for a user file. Keyed by CONTENT hash: an
 * overwritten file gets a new sha and therefore a fresh thumbnail; the stale
 * derivative is unlinked best-effort by the delete path and swept by age for
 * everything that slips through (an orphaned thumb is a few KB, not a
 * correctness problem).
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { filesRoot } from './paths';
import { isHeic } from './transcode';

/** Bound the source we are willing to DECODE. A decode allocates
 *  width×height×4 bytes regardless of file size, so both dimensions are
 *  capped: bytes here, pixels after the header probe. */
export const THUMB_SOURCE_MAX_BYTES = 40 * 1024 * 1024;
/** Longest edge of the derivative. One size keeps the cache simple; 512 is
 *  crisp on a 2x grid tile of ~256 css px. */
export const THUMB_MAX_DIM = 512;
/** The raster formats the canvas can decode, and two the parser draws to a
 *  picture first (server/parser/src/thumbnail-source.ts): a TIFF, which no
 *  browser shows, and a PDF, by its page 1. SVG scales losslessly in the
 *  browser and gif animation would be flattened — both are served raw by the
 *  route instead of thumbnailed here. */
const THUMBABLE_MIME_RE = /^(image\/(png|jpe?g|webp|avif|bmp|heic|heif|tiff?)|application\/pdf)$/i;

/** Longest edge of a picture's view copy: sharp on a viewer pane of up to
 *  about 2000 css px at fit, and about a seventh of the PNG (a dense made-up
 *  sheet of 5400 x 3600 px: 7.2 MB of PNG, 1.05 MB of WebP). Zoomed in, the
 *  viewer shows the original. */
export const VIEW_MAX_DIM = 2048;

/** The content type of a smaller copy, by its magic: a WebP, or a JPEG (a
 *  parser from before the WebP copy answers a JPEG for one). */
export function imageTypeOf(bytes: Buffer): 'image/webp' | 'image/jpeg' {
  return bytes.byteLength >= 12 &&
    bytes.toString('latin1', 0, 4) === 'RIFF' &&
    bytes.toString('latin1', 8, 12) === 'WEBP'
    ? 'image/webp'
    : 'image/jpeg';
}

export function isThumbable(mimeType: string): boolean {
  return THUMBABLE_MIME_RE.test(mimeType.split(';')[0]!.trim());
}

export function thumbsRoot(): string {
  return path.resolve(filesRoot(), '..', 'file-thumbs');
}

type Format = 'jpeg' | 'webp';
const EXT: Record<Format, string> = { jpeg: 'jpg', webp: 'webp' };

function thumbPath(sha256: string, maxDim: number, format: Format, dir = thumbsRoot()): string {
  return path.join(dir, `${sha256}.${maxDim}.${EXT[format]}`);
}

/** A marker for a content hash that could not be thumbnailed (too big, or
 *  the decode failed). Same prefix as the cache file, so deleteThumbnailsFor
 *  removes it too. It stops a repeat request from loading the source again. */
function failPath(sha256: string, maxDim: number, format: Format, dir = thumbsRoot()): string {
  return path.join(dir, `${sha256}.${maxDim}.${EXT[format]}.fail`);
}

/** How long a failure marker holds before a render is tried again. */
const FAIL_TTL_MS = 24 * 60 * 60 * 1000;

async function recentFailure(file: string): Promise<boolean> {
  try {
    return Date.now() - (await fs.stat(file)).mtimeMs < FAIL_TTL_MS;
  } catch {
    return false;
  }
}

async function markFailure(file: string): Promise<void> {
  try {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, '');
  } catch {
    /* best effort: the next request just tries again */
  }
}

/** Renders in progress, by cache file: parallel requests for one image share
 *  one decode instead of each loading the source. */
const inflight = new Map<string, Promise<Buffer | null>>();

/**
 * Return the cached thumbnail for a content hash, rendering it on miss.
 * `null` means "no thumbnail possible" (unsupported format, decode failure,
 * oversized source) — the caller falls back to the type icon, never errors.
 */
export async function thumbnailFor(args: {
  sha256: string;
  mimeType: string;
  /** Loads the ORIGINAL bytes; called only on cache miss. */
  loadBytes: () => Promise<Buffer | null>;
  /** The source's size when the caller knows it: an oversized source is
   *  refused BEFORE loadBytes reads it into memory. */
  sizeBytes?: number | null;
  maxDim?: number;
  /** JPEG (a grid tile, the default) or WebP (a picture's view copy). */
  format?: Format;
  /** Where the derivative is cached; default the brain's shared cache. A
   *  member's private file passes its own space's folder, so the
   *  thumbnail never sits in the shared cache and goes with the file. */
  cacheDir?: string;
}): Promise<Buffer | null> {
  if (!isThumbable(args.mimeType)) return null;
  if (args.sizeBytes != null && args.sizeBytes > THUMB_SOURCE_MAX_BYTES) return null;
  const dim = args.maxDim ?? THUMB_MAX_DIM;
  const format = args.format ?? 'jpeg';
  const file = thumbPath(args.sha256, dim, format, args.cacheDir);
  try {
    return await fs.readFile(file);
  } catch {
    /* miss — render below */
  }
  const failed = failPath(args.sha256, dim, format, args.cacheDir);
  if (await recentFailure(failed)) return null;
  const running = inflight.get(file);
  if (running) return running;
  const render = renderThumbnail(args.loadBytes, args.mimeType, { dim, format }, file, failed);
  inflight.set(file, render);
  try {
    return await render;
  } finally {
    inflight.delete(file);
  }
}

async function renderThumbnail(
  loadBytes: () => Promise<Buffer | null>,
  mimeType: string,
  { dim, format }: { dim: number; format: Format },
  file: string,
  failed: string,
): Promise<Buffer | null> {
  const original = await loadBytes();
  if (!original || original.byteLength === 0) return null;
  if (original.byteLength > THUMB_SOURCE_MAX_BYTES) {
    await markFailure(failed);
    return null;
  }
  try {
    const { parserThumbnail, withParserScope } = await import('./parser-client');
    // A person is waiting for the picture: the head of the parser's queue,
    // and a busy parser is the answer (the type icon now, the picture on the
    // next request). It takes its turn under this process's cap, as a
    // background extract does: a gallery cannot take every slot.
    const out = await withParserScope({ interactive: true }, () =>
      parserThumbnail(original, isHeic(mimeType) ? 'image/heic' : mimeType, dim, format),
    );
    if (!out) {
      await markFailure(failed);
      return null;
    }
    await fs.mkdir(path.dirname(file), { recursive: true });
    // Write-then-rename so a concurrent request never reads a half-written
    // cache file. Collisions are benign (same content ⇒ same output).
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    await fs.writeFile(tmp, out);
    await fs.rename(tmp, file).catch(async () => {
      await fs.unlink(tmp).catch(() => {});
    });
    return out;
  } catch (err) {
    console.warn('[files] thumbnail render failed:', err instanceof Error ? err.message : err);
    // A parser that is busy or restarting is not a verdict on the image: the
    // next request tries again. Anything else holds the marker.
    const { isParserError } = await import('./parser-client');
    if (!(isParserError(err) && err.retryable)) await markFailure(failed);
    return null;
  }
}

/** Best-effort removal of a content hash's derivatives (any dimension).
 *  Called by the file delete path; failure is logged, never thrown. */
export async function deleteThumbnailsFor(sha256: string | null): Promise<void> {
  if (!sha256) return;
  try {
    const entries = await fs.readdir(thumbsRoot());
    await Promise.all(
      entries
        .filter((e) => e.startsWith(`${sha256}.`))
        .map((e) => fs.unlink(path.join(thumbsRoot(), e)).catch(() => {})),
    );
  } catch {
    /* thumbs dir may not exist yet */
  }
}
