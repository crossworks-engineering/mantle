/**
 * A stored file's bytes as an answer: `?raw=1` the file itself, `?thumb=1`
 * its thumbnail, `?view=1` its view copy; null when the URL asks for none.
 * Read in the scope the caller's route entered: a file it does not read is
 * a 404. One place for the Files route (/api/files/files/:id) and the
 * linked box's (/api/federation/files/:id, docs/federation.md).
 */
import { Readable } from 'node:stream';
import { fileById, openFileById, readFileById } from '@/lib/files';
import { imageTypeOf, thumbnailFor, VIEW_MAX_DIM } from '@mantle/files';
import { safeDownloadHeaders } from '@mantle/client-types/lib/safe-download';
import { CACHE_CONTROL } from '@/lib/cache-control';
import { apiError } from '@/lib/api-error';

/** A file's raw bytes are read in the login's scope: never stored. */
const RAW_CACHE = CACHE_CONTROL.privateNone;
/** A thumbnail is kept privately but revalidated on every use (its etag). */
const THUMB_CACHE = CACHE_CONTROL.privateRevalidate;

export async function fileBytesAnswer(
  req: Request,
  ownerId: string,
  fileId: string,
): Promise<Response | null> {
  const url = new URL(req.url);
  // `?view=1`: a picture's view copy (a WebP of VIEW_MAX_DIM), which a
  // viewer shows at once and swaps the original for when its bytes come.
  const view = url.searchParams.get('view') === '1';
  if (view || url.searchParams.get('thumb') === '1') {
    // Cached image derivative for grid tiles (or a viewer's first paint).
    // 404 = "no thumbnail possible"
    // (not an image, decode failed, oversized) — the client falls back to the
    // type icon (a viewer: to the original); it must never treat this as an
    // error state. Metadata first:
    // a cache hit (disk or browser) must never read the original bytes.
    const meta = await fileById({ ownerId, fileId });
    if (!meta) return apiError('not_found');
    const sha = meta.sha256;
    if (!sha) return apiError('not_found', 'no thumbnail');
    const etag = `"${sha}.${view ? 'view' : 'thumb'}"`;
    if (req.headers.get('if-none-match') === etag) {
      return new Response(null, { status: 304, headers: { etag, 'cache-control': THUMB_CACHE } });
    }
    const thumb = await thumbnailFor({
      sha256: sha,
      mimeType: meta.mimeType,
      // A PDF can be far past the source cap: refused before its bytes are read.
      sizeBytes: meta.sizeBytes,
      ...(view ? { maxDim: VIEW_MAX_DIM, format: 'webp' as const } : {}),
      loadBytes: async () => {
        const res = await readFileById({ ownerId, fileId: meta.id });
        return res ? res.bytes : null;
      },
    });
    if (!thumb) return apiError('not_found', 'no thumbnail');
    return new Response(new Uint8Array(thumb), {
      status: 200,
      headers: {
        'content-type': imageTypeOf(thumb),
        'content-length': String(thumb.byteLength),
        // Keyed by content hash server-side; the URL is stable per file id, so
        // cache privately and revalidate via etag on every use: the etag
        // check above runs after the scoped lookup, so a login that lost the
        // file stops getting it at once.
        etag,
        'cache-control': THUMB_CACHE,
      },
    });
  }
  if (url.searchParams.get('raw') === '1') {
    // Streamed from disk: a large file never sits in memory, for a user or
    // for a linked box that asks for many.
    const res = await openFileById({ ownerId, fileId });
    if (!res) return apiError('not_found');
    const head = req.method === 'HEAD';
    // Not read: closed, and a late failure to open it is nobody's.
    if (head) res.stream.on('error', () => {}).destroy();
    return new Response(head ? null : (Readable.toWeb(res.stream) as unknown as ReadableStream), {
      status: 200,
      headers: {
        ...safeDownloadHeaders(res.row.mimeType, res.row.filename),
        'content-length': String(res.size),
        // Never kept by a shared cache or the browser.
        'cache-control': RAW_CACHE,
      },
    });
  }
  return null;
}
