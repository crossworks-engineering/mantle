/**
 * Builds public/share-runtime/ — everything the server-rendered surfaces
 * (/s share pages, /print) need at the browser end, replacing what Next's
 * build used to produce:
 *
 *   styles.css        Tailwind v4 compile of app/globals.css (theme tokens,
 *                     ~40 palettes, editor/prose CSS, utilities used by the
 *                     presenters + web-ui components).
 *   islands.js        esbuild bundle of server/islands/entry.tsx (the three
 *                     interactive share presenters, React included).
 *   katex/            katex.min.css + its woff2 font files (math nodes).
 *   frame-look.js     a mini app frame's own picture for ui_look and the
 *                     area capture (loaded by the frame document on
 *                     request, never in an app). Copied to
 *                     public/canvas-runtime/frame-look.js for the present
 *                     frame, whose script-src allows only /canvas-runtime/.
 *
 * Wired into predev/prebuild alongside app-runtime generation. Output is
 * gitignored; served by server/static.ts: a content-hashed chunk is
 * immutable, a file with a fixed name is revalidated by the hash of its
 * bytes, and KaTeX's faces keep the browser's own lifetime.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(webRoot, 'public/share-runtime');
const require = createRequire(import.meta.url);

mkdirSync(outDir, { recursive: true });

// ── 1. Tailwind: globals.css → styles.css ────────────────────────────────────
// The CLI auto-detects sources from cwd (server/web); web-ui lives outside it,
// so app/globals.css carries an explicit @source for it. Resolved via the bin
// shim (the package exports no JS entry point).
const tailwind = join(webRoot, 'node_modules/.bin/tailwindcss');
execFileSync(
  tailwind,
  ['-i', join(webRoot, 'app/globals.css'), '-o', join(outDir, 'styles.css'), '--minify'],
  { cwd: webRoot, stdio: ['ignore', 'ignore', 'inherit'] },
);

// ── 2. Islands bundle ────────────────────────────────────────────────────────
await esbuild.build({
  entryPoints: [join(webRoot, 'server/islands/entry.tsx')],
  outfile: join(outDir, 'islands.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  jsx: 'automatic',
  minify: true,
  sourcemap: false,
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'warning',
});

// ── 2b. Share-page chrome (mode toggle + Drift backdrop) ─────────────────────
// Separate from islands.js on purpose: this loads on EVERY shelled /s page,
// so it must not drag React along. `splitting` keeps the Drift WebGL engine in a
// lazy chunk that is only fetched when a brain actually saved a background.
await esbuild.build({
  entryPoints: { 'share-page': join(webRoot, 'server/share-page/entry.ts') },
  outdir: outDir,
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'browser',
  minify: true,
  sourcemap: false,
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'warning',
});

// ── 2c. A mini app frame's own picture (ui_look) ─────────────────────────────
// Imported by the app frame document only when the agent looks at a window
// that shows an app (server/share-page/frame-look.ts): never in an app bundle.
await esbuild.build({
  entryPoints: { 'frame-look': join(webRoot, 'server/share-page/frame-look.ts') },
  outdir: outDir,
  bundle: true,
  format: 'esm',
  platform: 'browser',
  minify: true,
  sourcemap: false,
  logLevel: 'warning',
});
// The present frame loads the same drawer from /canvas-runtime/ (its
// script-src allows that path only; canvas-frame-html.ts CANVAS_LOOK_DRAWER).
// A canvas runtime rebuild keeps it (app-build canvas-runtime.ts
// CANVAS_RUNTIME_KEEP), so the build order does not matter.
const canvasRuntime = join(webRoot, 'public/canvas-runtime');
mkdirSync(canvasRuntime, { recursive: true });
cpSync(join(outDir, 'frame-look.js'), join(canvasRuntime, 'frame-look.js'));

// ── 3. KaTeX css + fonts ─────────────────────────────────────────────────────
const katexCss = require.resolve('katex/dist/katex.min.css');
const katexDist = dirname(katexCss);
rmSync(join(outDir, 'katex'), { recursive: true, force: true });
mkdirSync(join(outDir, 'katex'), { recursive: true });
cpSync(katexCss, join(outDir, 'katex/katex.min.css'));
// woff2 only. KaTeX ships every face three times (woff2 + woff + ttf, ~1.1M);
// patches/katex@0.18.1.patch drops the legacy `src` entries from the stylesheet,
// so copying them here would just be 840K nothing can ask for. Every browser
// that can render the rest of these pages has had woff2 since 2016 — Tailwind 4
// alone needs far newer than that.
cpSync(join(katexDist, 'fonts'), join(outDir, 'katex/fonts'), {
  recursive: true,
  filter: (src) => statSync(src).isDirectory() || src.endsWith('.woff2'),
});

// ── 4. Draw render island (draw snapshots inside the browser sidecar) ────────
// Excalidraw is browser-only (text layout needs real font metrics), so a
// missing draw snapshot is regenerated by having the sidecar's Chromium run
// the real renderer — a self-hosted browser-side bundle. Imports only
// restore + exportToSvg, so the editor UI and React are tree-shaken out.
// See docs/draw-render-fallback-plan.md.
// splitting:true matters here: the package pulls its ~30 i18n locale bundles
// through dynamic imports, and without splitting esbuild inlines every one of
// them into a single ~8 MB file. Split, the entry stays small and the sidecar
// fetches only the chunks the export path actually touches.
await esbuild.build({
  entryPoints: [join(webRoot, 'server/islands/draw-render.ts')],
  outdir: outDir,
  entryNames: 'draw-render',
  chunkNames: 'draw-render-[hash]',
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'browser',
  minify: true,
  sourcemap: false,
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'warning',
});

console.log(
  `share-runtime: styles.css + islands.js + frame-look + katex + draw-render → ${outDir}`,
);
