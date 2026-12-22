import { NextResponse } from '@/server/http-compat';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { resolveSingleOwnerId } from '@mantle/db';
import { loadProfilePreferences } from '@mantle/content';
import { getContent } from '@mantle/storage';
import { CACHE_CONTROL } from '@/lib/cache-control';
import { routePolicy } from '@/lib/auth/route-declaration';
import { EDITION_PACK } from '@/lib/system-manifest/manifest';
import { PACK_MARKS, packBrand, packMarks, type PackLogo } from '@/lib/system-manifest/pack';

export const policy = routePolicy({
  GET: { class: 'area', area: 'users', public: true },
});

/**
 * GET /api/appearance/logo — the brand logo bytes, public like the rest of
 * /api/appearance (PUBLIC_PATHS prefix): the same branding any share link
 * already renders. `?variant=dark` serves the dark-mode variant; the default
 * is the base logo. 404 when the addressed variant is not set — the CLIENT
 * owns the dark→base fallback (it knows both versions from /api/shell), so
 * this route never silently substitutes one variant for the other under an
 * immutable cache header.
 *
 * The pointer comes ONLY through the projections (loadProfilePreferences →
 * projectLogoKey/projectLogoType), so a hand-edited row can neither reach an
 * arbitrary storage object nor emit an unlisted Content-Type.
 *
 * SVG defense-in-depth (uploads are already script-rejected): CSP pins every
 * capability off, so even a hostile SVG opened as a top-level document can't
 * run script or fetch (a picture inside the SVG, as a data: URL, still
 * shows); nosniff stops type games. Content is sha-addressed —
 * the key changes when the logo does — so `immutable` caching is safe with
 * the `?v=<sha8>` the clients append.
 *
 * A box with no logo upload of its own (neither variant) serves the settings
 * pack's logo of that variant, when it has one (docs/editions.md); the pack
 * checked the bytes as an upload is checked, at boot.
 *
 * `?variant=product-<mark>` serves one of the pack's product marks
 * (PACK_MARKS), whatever the box uploaded: they name the product, not the
 * box. 404 when the pack has none.
 */
const LOGO_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'";

function packLogo(logo: PackLogo): Response {
  return new Response(new Uint8Array(logo.bytes), {
    headers: {
      'content-type': logo.type,
      'content-length': String(logo.bytes.length),
      'Cache-Control': CACHE_CONTROL.publicImmutable,
      'x-content-type-options': 'nosniff',
      'content-security-policy': LOGO_CSP,
      'content-disposition': 'inline',
    },
  });
}

export async function GET(req: Request) {
  const notFound = new Headers();
  try {
    const variant = new URL(req.url).searchParams.get('variant');
    const mark = PACK_MARKS.find((k) => variant === `product-${k}`);
    if (mark) {
      const art = packMarks(EDITION_PACK)[mark];
      return art ? packLogo(art) : new NextResponse('Not found', { status: 404 });
    }
    const dark = variant === 'dark';
    const ownerId = await resolveSingleOwnerId();
    const prefs = ownerId ? await loadProfilePreferences(ownerId) : null;
    const key = dark ? prefs?.logoDarkKey : prefs?.logoKey;
    const type = dark ? prefs?.logoDarkType : prefs?.logoType;
    if (!key || !type) {
      const pack = packBrand(EDITION_PACK, Boolean(prefs?.logoKey || prefs?.logoDarkKey));
      const logo = dark ? pack.logoDark : pack.logo;
      if (logo) return packLogo(logo);
      return new NextResponse('Not found', { status: 404, headers: notFound });
    }
    const obj = await getContent(key);
    const headers = new Headers({
      'content-type': type,
      'Cache-Control': CACHE_CONTROL.publicImmutable,
      'x-content-type-options': 'nosniff',
      'content-security-policy': LOGO_CSP,
      'content-disposition': 'inline',
    });
    if (obj.contentLength) headers.set('content-length', String(obj.contentLength));
    const webStream = Readable.toWeb(obj.body) as unknown as NodeReadableStream<Uint8Array>;
    return new Response(webStream as unknown as ReadableStream, { headers });
  } catch {
    // Storage unreachable / object gone — a brand asset must never 500 a page.
    return new NextResponse('Not found', { status: 404, headers: notFound });
  }
}
