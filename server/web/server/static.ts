import { serveStatic } from '@hono/node-server/serve-static';
import type { Context, Hono, Next } from 'hono';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CACHE_CONTROL, cacheHeaders, type CachePolicy } from '../lib/cache-control';

/**
 * Static layer: serves public/ (fonts, Inter, app-runtime, share-runtime)
 * before the auth gate — these are library assets with no user data, and the
 * sandboxed app iframes + the /s share surface must load them cookie-less.
 *
 * Reproduces next.config's two header rules for the mini-app runtime:
 * content-hashed runtime modules are immutable + CORS-open (opaque-origin
 * iframe fetches send Origin: null), the manifest always revalidates.
 * The canvas runtime and the share bundle follow the same split; a font
 * keeps one URL and carries a validator (see below).
 */

const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The validator of a public file whose URL carries no version (a font, a
 * fixed name of the share bundle): the hash of its bytes, read once per
 * version of the file on disk. A hash, not the file's time: an image build
 * gives every file a new time, and a file that did not change must not be
 * fetched again after each release.
 *
 * Null where serveStatic itself serves nothing, so a tag never answers for
 * a path the file would not be served on: its own refusals (REFUSED), and
 * anything that is not a file.
 */
const etags = new Map<string, { version: string; etag: string }>();

/** What serveStatic (@hono/node-server) refuses in a path: a `%` left after
 *  the router's decode, a dot segment, a double slash, a backslash. */
const REFUSED = /%|(?:^|[/\\])\.{1,2}(?:$|[/\\])|[/\\]{2,}|\\/;

function etagOf(publicDir: string, urlPath: string): string | null {
  if (REFUSED.test(urlPath)) return null;
  const file = join(publicDir, urlPath);
  try {
    const st = statSync(file);
    if (!st.isFile()) return null;
    const version = `${st.mtimeMs}:${st.size}`;
    const known = etags.get(file);
    if (known?.version === version) return known.etag;
    const etag = `"${createHash('sha256').update(readFileSync(file)).digest('base64url').slice(0, 27)}"`;
    etags.set(file, { version, etag });
    return etag;
  } catch {
    return null;
  }
}

/** A content-hashed module of a runtime bundle (`name-ABCD1234.js`). */
const HASHED_MODULE = /\/[\w-]+-[A-Z0-9]{8}\.js$/;

/**
 * For a public file whose URL carries no version: its tag on the answer, and
 * 304 with no body for a browser that sends that tag back. `policy` names
 * the lifetime in CACHE_CONTROL; without it the answer has no Cache-Control,
 * as before.
 */
function revalidated(publicDir: string, policy?: CachePolicy) {
  return async (c: Context, next: Next) => {
    // GET and HEAD only, as serveStatic.
    const read = c.req.method === 'GET' || c.req.method === 'HEAD';
    const etag = read ? etagOf(publicDir, c.req.path) : null;
    // A compressing proxy may hand the tag back as a weak one.
    if (etag && c.req.header('If-None-Match')?.replace(/^W\//, '') === etag) {
      return c.body(null, 304, {
        ETag: etag,
        'Access-Control-Allow-Origin': '*',
        ...(policy ? cacheHeaders(policy) : {}),
      });
    }
    await next();
    if (!c.res.ok || !etag) return;
    c.header('ETag', etag);
    if (policy) c.header('Cache-Control', CACHE_CONTROL[policy]);
  };
}

export function mountStatic(app: Hono, publicDir: string = join(webRoot, 'public')): void {
  // serveStatic resolves `root` relative to the process CWD (which differs
  // between `bun run --cwd server/web dev` and a repo-root launch) — pin it.
  const root = relative(process.cwd(), publicDir) || '.';

  // The headers go on AFTER serveStatic answers, not in its onFound hook.
  // onFound runs once the response is already built, so a c.header() there
  // only reached the wire while @hono/node-server's own Response class (which
  // kept the headers by reference) was the global. serve() stopped swapping
  // it in v0.232.263 (overrideGlobalObjects: false, a security fix), and from
  // then the runtime shipped with no ACAO:* and no Cache-Control, so a
  // sandboxed app frame (Origin: null) could not import it. Only a file that
  // was found gets them: a miss falls through to the 404, which must not be
  // marked immutable.
  app.use('/app-runtime/*', async (c, next) => {
    await next();
    if (!c.res.ok) return;
    c.header('Access-Control-Allow-Origin', '*');
    c.header(
      'Cache-Control',
      c.req.path.endsWith('manifest.json')
        ? CACHE_CONTROL.revalidate
        : CACHE_CONTROL.publicImmutable,
    );
  });
  app.use('/app-runtime/*', serveStatic({ root }));
  // The canvas runtime (Present, packages/app-build canvas-runtime.ts): the
  // same rules for its content-hashed modules. The manifest and the stable
  // paths (Plotly, reveal.js stylesheets) revalidate, so a release that
  // upgrades a library reaches every canvas.
  app.use('/canvas-runtime/*', async (c, next) => {
    await next();
    if (!c.res.ok) return;
    c.header('Access-Control-Allow-Origin', '*');
    c.header(
      'Cache-Control',
      HASHED_MODULE.test(c.req.path) ? CACHE_CONTROL.publicImmutable : CACHE_CONTROL.revalidate,
    );
  });
  app.use('/canvas-runtime/*', serveStatic({ root }));
  // Fonts and the share stylesheet's assets, CORS-open: a font is a CORS
  // fetch, and a sandboxed frame (a canvas, a mini app) has the opaque
  // origin 'null', so without this every face it names failed to load and
  // the frame fell back to system fonts. Library assets, no user data.
  for (const prefix of ['/share-runtime/*', '/fonts/*', '/Inter/*']) {
    app.use(prefix, async (c, next) => {
      await next();
      if (c.res.ok) c.header('Access-Control-Allow-Origin', '*');
    });
  }
  // The fonts keep one URL for ever (`/fonts/library/<face>.woff2`), so they
  // are never immutable. Each carries a validator, the hash of its bytes, and
  // the browser's own tag answers 304 with no body. Before this a browser
  // that asked again got the face in full (the largest is 1.9 MB): there was
  // a Last-Modified and no conditional answer.
  //
  // No Cache-Control, as before: the browser keeps its own lifetime, so
  // most loads ask nothing. `no-cache` would add one round trip a face to
  // every load, and a far user would see the fallback face first each time.
  // That lifetime is the browser's guess (Chrome: a tenth of the age of its
  // copy), so a face replaced under the same name can stay that long in a
  // browser that holds an old copy. An exact lifetime would be a new entry
  // in CACHE_CONTROL.
  for (const prefix of ['/fonts/*', '/Inter/*']) {
    app.use(prefix, revalidated(publicDir));
  }
  // The share bundle (build-share-runtime.ts) changes with a release and
  // had no Cache-Control: a browser used its own guess of a lifetime, and
  // then fetched every file again in full. Its content-hashed modules are
  // immutable, as the canvas runtime's. The files with a fixed name (the
  // stylesheet, the entry scripts, KaTeX) are revalidated on every use, so
  // a release shows at once and an unchanged file answers 304 with no body.
  // A canvas or mini-app frame links the stylesheets too, so each open of
  // one costs a 304 round trip per file and no bytes. To drop that round
  // trip the URL would have to carry a version (then it could be immutable).
  // KaTeX's faces are fonts with a fixed name, so they follow the fonts
  // above: a validator and the browser's own lifetime. They block their
  // text while they load, and `no-cache` would hide the math for one round
  // trip on every view.
  const shareFile = revalidated(publicDir, 'revalidate');
  const shareFont = revalidated(publicDir);
  app.use('/share-runtime/*', async (c, next) => {
    if (!HASHED_MODULE.test(c.req.path)) {
      return (c.req.path.endsWith('.woff2') ? shareFont : shareFile)(c, next);
    }
    await next();
    if (c.res.ok) c.header('Cache-Control', CACHE_CONTROL.publicImmutable);
  });
  // Explicit prefixes only: a catch-all serveStatic would stat the filesystem
  // on every API request. share-runtime/ is the /s island bundle.
  // excalidraw-assets/ is the drawing fonts the draw render surface
  // (/render/draws) inlines into a snapshot; `generate` copies them in.
  // Without them a render falls back to the Excalidraw CDN, which the render
  // surface's CSP and the sidecar's request interception refuse, and a
  // snapshot's text loses its font.
  for (const prefix of ['/share-runtime/*', '/fonts/*', '/Inter/*', '/excalidraw-assets/*']) {
    app.use(prefix, serveStatic({ root }));
  }
  for (const file of ['/favicon.ico', '/apple-icon.png', '/icon.svg']) {
    app.use(file, serveStatic({ root }));
  }
}

/** Next (trailingSlash:false) 308-redirected `/api/x/` → `/api/x`; Hono has no
 *  such normalization, so without this external callers with trailing slashes
 *  would 404 (parity fix from the v0.202.0 audit). Mounted before everything. */
export function trailingSlashRedirect() {
  return async (
    c: { req: { url: string; method: string }; redirect: (to: string, s: 308) => Response },
    next: () => Promise<void>,
  ) => {
    const url = new URL(c.req.url);
    if (url.pathname.length > 1 && url.pathname.endsWith('/')) {
      return c.redirect(url.pathname.replace(/\/+$/, '') + url.search, 308);
    }
    await next();
  };
}

/** Legacy screen renames — old bookmarks/deep-links keep working; query params
 *  pass through (ported from next.config redirects(), permanent = 308). */
const REDIRECTS: ReadonlyArray<readonly [string, string]> = [
  ['/lifelog', '/journal'],
  ['/memories', '/journal'],
  ['/todos', '/tasks'],
];

export function mountRedirects(app: Hono): void {
  for (const [source, destination] of REDIRECTS) {
    app.get(source, (c) => {
      const url = new URL(c.req.url);
      return c.redirect(destination + url.search, 308);
    });
  }
}
