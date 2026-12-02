import { Hono } from 'hono';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { mountStatic, trailingSlashRedirect } from './static';

describe('trailingSlashRedirect', () => {
  const app = new Hono();
  app.use('*', trailingSlashRedirect());
  app.get('/api/health', (c) => c.json({ ok: true }));
  app.get('/', (c) => c.text('root'));

  it('308-redirects trailing-slash paths, preserving the query (Next parity)', async () => {
    const res = await app.request('/api/health/?q=1');
    expect(res.status).toBe(308);
    expect(res.headers.get('location')).toBe('/api/health?q=1');
    // Multiple slashes collapse too.
    expect((await app.request('/api/health///')).headers.get('location')).toBe('/api/health');
  });

  it('leaves the bare root and slash-less paths alone', async () => {
    expect((await app.request('/')).status).toBe(200);
    expect((await app.request('/api/health')).status).toBe(200);
  });
});

describe('mountStatic /app-runtime', () => {
  // app.request() runs on the platform Response, the same one serve() now
  // leaves in place (overrideGlobalObjects: false). Headers set in serveStatic's
  // onFound hook never reached this Response, which is how the runtime lost
  // ACAO:* on every brain from v0.232.263.
  const dir = mkdtempSync(join(tmpdir(), 'mantle-static-'));
  mkdirSync(join(dir, 'app-runtime'));
  writeFileSync(join(dir, 'app-runtime', 'manifest.json'), '{"imports":{}}');
  writeFileSync(join(dir, 'app-runtime', 'react-abc123.js'), 'export {};');
  const app = new Hono();
  mountStatic(app, dir);
  app.notFound((c) => c.text('nope', 404));

  it('serves the manifest CORS-open and always revalidated', async () => {
    const res = await app.request('/app-runtime/manifest.json', { headers: { Origin: 'null' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('cache-control')).toBe('no-cache');
  });

  it('serves a hashed module CORS-open and immutable', async () => {
    const res = await app.request('/app-runtime/react-abc123.js', { headers: { Origin: 'null' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(res.headers.get('content-type') ?? '').toContain('javascript');
  });

  it('does not mark a miss immutable', async () => {
    const res = await app.request('/app-runtime/missing.js');
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBeNull();
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('mountStatic /excalidraw-assets', () => {
  // The draw render surface points Excalidraw here for the fonts it inlines
  // into a snapshot. Unserved, the renderer fell back to its CDN, which the
  // render sandbox now refuses (audit F01), so the text lost its font.
  const dir = mkdtempSync(join(tmpdir(), 'mantle-static-'));
  mkdirSync(join(dir, 'excalidraw-assets', 'fonts', 'Excalifont'), { recursive: true });
  writeFileSync(
    join(dir, 'excalidraw-assets', 'fonts', 'Excalifont', 'Excalifont-Regular.woff2'),
    'wOF2',
  );
  const app = new Hono();
  mountStatic(app, dir);
  app.notFound((c) => c.text('nope', 404));

  it('serves the drawing fonts before the gate', async () => {
    const res = await app.request('/excalidraw-assets/fonts/Excalifont/Excalifont-Regular.woff2');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('wOF2');
  });
});

describe('mountStatic for sandboxed frames', () => {
  // A Present canvas or mini-app frame has the opaque origin 'null' and sends
  // no cookies: its bundles and fonts load only when served CORS-open before
  // the gate (the same-origin Caddy shape sends these paths here).
  const dir = mkdtempSync(join(tmpdir(), 'mantle-static-'));
  mkdirSync(join(dir, 'canvas-runtime'));
  mkdirSync(join(dir, 'fonts', 'library'), { recursive: true });
  mkdirSync(join(dir, 'Inter'));
  writeFileSync(join(dir, 'canvas-runtime', 'diagram-templates-ABCD1234.js'), 'export {};');
  writeFileSync(join(dir, 'fonts', 'library', 'face.woff2'), 'wOF2');
  writeFileSync(join(dir, 'Inter', 'Inter.woff2'), 'wOF2');
  const app = new Hono();
  mountStatic(app, dir);
  app.notFound((c) => c.text('nope', 404));

  for (const path of [
    '/canvas-runtime/diagram-templates-ABCD1234.js',
    '/fonts/library/face.woff2',
    '/Inter/Inter.woff2',
  ]) {
    it(`serves ${path} CORS-open`, async () => {
      const res = await app.request(path, { headers: { Origin: 'null' } });
      expect(res.status).toBe(200);
      expect(res.headers.get('access-control-allow-origin')).toBe('*');
    });
  }
});

describe('mountStatic fonts carry a validator', () => {
  // A font's URL carries no version, so it is never immutable: the browser
  // keeps it and asks again with the hash of its bytes.
  const tagOf = (bytes: string) =>
    `"${createHash('sha256').update(bytes).digest('base64url').slice(0, 27)}"`;
  const dir = mkdtempSync(join(tmpdir(), 'mantle-static-'));
  mkdirSync(join(dir, 'fonts', 'library'), { recursive: true });
  mkdirSync(join(dir, 'Inter'));
  writeFileSync(join(dir, 'fonts', 'library', 'face.woff2'), 'wOF2 one');
  writeFileSync(join(dir, 'Inter', 'Inter.woff2'), 'wOF2 inter');
  // A face whose name holds a literal `%41`.
  writeFileSync(join(dir, 'fonts', 'library', 'a%41.woff2'), 'wOF2 percent');
  // A file of public/ outside the font folders, and one outside public/.
  writeFileSync(join(dir, 'other.txt'), 'not a font');
  const outside = join(dir, '..', `${basename(dir)}-outside.txt`);
  writeFileSync(outside, 'outside public');
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { force: true });
  });
  const app = new Hono();
  mountStatic(app, dir);
  app.notFound((c) => c.text('nope', 404));

  for (const [path, bytes] of [
    ['/fonts/library/face.woff2', 'wOF2 one'],
    ['/Inter/Inter.woff2', 'wOF2 inter'],
  ] as const) {
    it(`${path}: the hash of its bytes, and 304 for that tag`, async () => {
      const first = await app.request(path, { headers: { Origin: 'null' } });
      expect(first.status).toBe(200);
      const etag = first.headers.get('etag');
      expect(etag).toBe(tagOf(bytes));
      // The browser keeps its own lifetime, as before: no Cache-Control.
      expect(first.headers.get('cache-control')).toBeNull();

      for (const asked of [etag!, `W/${etag}`]) {
        for (const method of ['GET', 'HEAD']) {
          const again = await app.request(path, {
            method,
            headers: { Origin: 'null', 'If-None-Match': asked },
          });
          expect(again.status, `${method} ${asked}`).toBe(304);
          expect(await again.text()).toBe('');
          expect(again.headers.get('etag')).toBe(etag);
          expect(again.headers.get('access-control-allow-origin')).toBe('*');
        }
      }
    });
  }

  it('sends the bytes again once the file changed', async () => {
    const path = '/fonts/library/face.woff2';
    const etag = (await app.request(path)).headers.get('etag')!;
    writeFileSync(join(dir, 'fonts', 'library', 'face.woff2'), 'wOF2 two, longer');
    const res = await app.request(path, { headers: { 'If-None-Match': etag } });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('wOF2 two, longer');
    expect(res.headers.get('etag')).toBe(tagOf('wOF2 two, longer'));
  });

  it('gives a miss no validator', async () => {
    const miss = await app.request('/fonts/library/none.woff2', {
      headers: { 'If-None-Match': '"x"' },
    });
    expect(miss.status).toBe(404);
    expect(miss.headers.get('etag')).toBeNull();
    expect((await app.request('/fonts/library')).headers.get('etag')).toBeNull();
  });

  it('answers no 304 where the file itself would not be served', async () => {
    const inter = tagOf('wOF2 inter');
    const asks: Array<[string, string, string]> = [
      // A `%` left in the path after the router's decode: serveStatic
      // refuses it, also when a file of that literal name is there.
      ['GET', '/fonts/library/a%2541.woff2', tagOf('wOF2 percent')],
      ['GET', '/fonts/..%2FInter%2FInter.woff2', inter],
      // A file of public/ outside the font folders, and one outside public/.
      ['GET', '/fonts/..%2Fother.txt', tagOf('not a font')],
      ['GET', `/fonts/..%2F..%2F${basename(dir)}-outside.txt`, tagOf('outside public')],
      // A double slash, and a method serveStatic passes on.
      ['GET', '/Inter//Inter.woff2', inter],
      ['POST', '/Inter/Inter.woff2', inter],
    ];
    for (const [method, path, tag] of asks) {
      const res = await app.request(path, { method, headers: { 'If-None-Match': tag } });
      expect(res.status, `${method} ${path}`).not.toBe(304);
      expect(res.headers.get('etag'), `${method} ${path}`).toBeNull();
    }
  });
});

describe('mountStatic /share-runtime', () => {
  // The share bundle: hashed modules are kept for good; a file with a fixed
  // name is asked for again on every use, and answers 304 when unchanged.
  const tagOf = (bytes: string) =>
    `"${createHash('sha256').update(bytes).digest('base64url').slice(0, 27)}"`;
  const dir = mkdtempSync(join(tmpdir(), 'mantle-static-'));
  mkdirSync(join(dir, 'share-runtime', 'katex'), { recursive: true });
  writeFileSync(join(dir, 'share-runtime', 'styles.css'), 'body{color:red}');
  writeFileSync(join(dir, 'share-runtime', 'katex', 'katex.min.css'), '.katex{}');
  writeFileSync(join(dir, 'share-runtime', 'chunk-ABCD1234.js'), 'export {};');
  mkdirSync(join(dir, 'share-runtime', 'katex', 'fonts'));
  writeFileSync(join(dir, 'share-runtime', 'katex', 'fonts', 'KaTeX_Main.woff2'), 'wOF2 k');
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const app = new Hono();
  mountStatic(app, dir);
  app.notFound((c) => c.text('nope', 404));

  for (const [path, bytes] of [
    ['/share-runtime/styles.css', 'body{color:red}'],
    ['/share-runtime/katex/katex.min.css', '.katex{}'],
  ] as const) {
    it(`${path}: no-cache, the hash of its bytes, and 304 for that tag`, async () => {
      const first = await app.request(path, { headers: { Origin: 'null' } });
      expect(first.status).toBe(200);
      expect(await first.text()).toBe(bytes);
      expect(first.headers.get('cache-control')).toBe('no-cache');
      expect(first.headers.get('etag')).toBe(tagOf(bytes));
      expect(first.headers.get('access-control-allow-origin')).toBe('*');

      for (const asked of [tagOf(bytes), `W/${tagOf(bytes)}`]) {
        const again = await app.request(path, { headers: { 'If-None-Match': asked } });
        expect(again.status, asked).toBe(304);
        expect(await again.text()).toBe('');
        expect(again.headers.get('etag')).toBe(tagOf(bytes));
        expect(again.headers.get('cache-control')).toBe('no-cache');
        expect(again.headers.get('access-control-allow-origin')).toBe('*');
      }
      const other = await app.request(path, { headers: { 'If-None-Match': '"another"' } });
      expect(other.status).toBe(200);
    });
  }

  it("gives KaTeX's faces a validator and no Cache-Control, as the fonts", async () => {
    const path = '/share-runtime/katex/fonts/KaTeX_Main.woff2';
    const first = await app.request(path, { headers: { Origin: 'null' } });
    expect(first.status).toBe(200);
    expect(first.headers.get('etag')).toBe(tagOf('wOF2 k'));
    expect(first.headers.get('cache-control')).toBeNull();
    const again = await app.request(path, { headers: { 'If-None-Match': tagOf('wOF2 k') } });
    expect(again.status).toBe(304);
    expect(again.headers.get('cache-control')).toBeNull();
    expect(again.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('keeps a hashed module for good, with no validator', async () => {
    const res = await app.request('/share-runtime/chunk-ABCD1234.js', {
      headers: { 'If-None-Match': tagOf('export {};') },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(res.headers.get('etag')).toBeNull();
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('gives a miss no header', async () => {
    for (const path of ['/share-runtime/none.css', '/share-runtime/none-ABCD1234.js']) {
      const miss = await app.request(path, { headers: { 'If-None-Match': '"x"' } });
      expect(miss.status, path).toBe(404);
      expect(miss.headers.get('cache-control'), path).toBeNull();
      expect(miss.headers.get('etag'), path).toBeNull();
    }
  });
});
