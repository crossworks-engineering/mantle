/**
 * Builds the CANVAS runtime: the vendored, pinned, offline library set a
 * Present canvas imports (docs/proposals/canvas-files.md section 6.1). Served
 * by the brain from `/canvas-runtime/`, never from a CDN: some boxes block
 * egress, a CDN would widen the frame CSP to third-party script hosts, and
 * versions would drift.
 *
 * Each library becomes ONE content-hashed ESM file (`<entry>-<hash>.js`), so a
 * canvas frame's import map is an address book only: the browser fetches a
 * library when the canvas imports it, then caches it for good. Three.js addons
 * import `three` through the same map, so a scene and its controls share one
 * Three. Plotly ships only a classic browser build: it is copied as is, and a
 * canvas loads it with a `<script src>`. reveal.js brings its stylesheet and
 * themes. KaTeX's stylesheet and fonts already ride `/share-runtime/katex/`.
 *
 * Output: the files plus `manifest.json` ({ imports, exports, libs, assets }).
 * The canvas frame route reads `imports` for its import map; `libs` names each
 * library's pinned version (release notes, the save check of a later phase).
 * Mini apps read a subset of the same files (app-libraries.ts): the app
 * runtime build copies those `imports` into the app import map and their
 * `exports` into the app import check, so there is one vendored copy.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const REAL_DIR = path.dirname(fileURLToPath(import.meta.url));
const ENTRY_NS = 'canvas-entry';
const require = createRequire(import.meta.url);

/** One importable library: the bare specifier a canvas writes, the entry
 *  source that re-exports it, the npm package whose version it pins, and the
 *  specifiers left to the import map (a Three addon imports `three`). */
type CanvasModule = {
  specifier: string;
  entry: string;
  source: string;
  pkg: string;
  external?: string[];
  /** Resolved from the APP that serves the runtime (server/web), not from
   *  this package: a private workspace package this published one must not
   *  name as a dependency (scripts/publish-contract.mjs refuses that). */
  fromApp?: true;
};

/** The import map's modules, by bare specifier. A canvas writes exactly
 *  these names; anything else is not in the set. */
export const CANVAS_MODULES: readonly CanvasModule[] = [
  { specifier: 'echarts', entry: 'echarts', pkg: 'echarts', source: "export * from 'echarts';" },
  { specifier: 'd3', entry: 'd3', pkg: 'd3', source: "export * from 'd3';" },
  {
    specifier: 'konva',
    entry: 'konva',
    pkg: 'konva',
    source: "import Konva from 'konva';\nexport default Konva;",
  },
  {
    specifier: 'paper',
    entry: 'paper',
    pkg: 'paper',
    // paper-core, not the package's main: that one is paper-full, with
    // PaperScript, which compiles code with `new Function` (the app frame
    // has no 'unsafe-eval'; the app-library browser test scans this file).
    //
    // `importSVG` holds the SVG in a helper iframe of its own while it reads
    // it. A canvas frame and an app frame are `sandbox="allow-scripts"`, so
    // the browser gives that iframe another origin and its document is out
    // of reach: the call fails with a TypeError about `createElement`. This
    // says so and names the way that works. `exportSVG` and JSON are as they
    // were.
    source: [
      "import paper from 'paper/dist/paper-core';",
      'const off = function () {',
      '  throw new Error("importSVG is off here (it needs a helper iframe the frame\'s sandbox does not give). Build paths from path data: new paper.Path(d) for one path, paper.PathItem.create(d) for several subpaths. For an SVG text, read each path\'s d with DOMParser first. exportSVG and importJSON work.");',
      '};',
      'paper.Item.prototype.importSVG = off;',
      'paper.Project.prototype.importSVG = off;',
      'export default paper;',
    ].join('\n'),
  },
  { specifier: 'three', entry: 'three', pkg: 'three', source: "export * from 'three';" },
  {
    specifier: 'three/addons/controls/OrbitControls.js',
    entry: 'three-orbit-controls',
    pkg: 'three',
    source: "export * from 'three/addons/controls/OrbitControls.js';",
    external: ['three'],
  },
  { specifier: 'motion', entry: 'motion', pkg: 'motion', source: "export * from 'motion';" },
  {
    specifier: 'reveal.js',
    entry: 'reveal',
    pkg: 'reveal.js',
    source: "import Reveal from 'reveal.js';\nexport default Reveal;",
  },
  {
    specifier: 'katex',
    entry: 'katex',
    pkg: 'katex',
    source: "import katex from 'katex';\nexport default katex;",
  },
  // The diagram templates' browser runtime (@mantle/diagram-templates): a
  // template canvas imports `mount` from here instead of carrying the
  // runtime inline, so it is its data and a few lines.
  {
    specifier: '@mantle/diagram-templates/browser',
    entry: 'diagram-templates',
    pkg: '@mantle/diagram-templates',
    source: "export * from '@mantle/diagram-templates/browser';",
    fromApp: true,
  },
  {
    specifier: 'alpinejs',
    entry: 'alpine',
    pkg: 'alpinejs',
    source: "import Alpine from 'alpinejs';\nexport default Alpine;",
  }, // The mini-app kit (app-libraries.ts): plain libraries with no React, so
  // one vendored file each, here, as the canvas set. Each loads only when
  // imported; none reaches the network or compiles code at run time (the
  // app-library browser test watches the frame).
  { specifier: 'mathjs', entry: 'mathjs', pkg: 'mathjs', source: "export * from 'mathjs';" },
  {
    specifier: 'date-fns',
    entry: 'date-fns',
    pkg: 'date-fns',
    source: "export * from 'date-fns';",
  },
  {
    specifier: 'zod',
    entry: 'zod',
    pkg: 'zod',
    // Zod 4 compiles object parsers with `new Function` when it may, and
    // probes for that on first use. The frame has no 'unsafe-eval': the
    // probe would fail (caught) and log a CSP violation. jitless skips the
    // probe and the object compile, so parsing never asks. What jitless does
    // not cover is code that asks itself: `z.compile()` (it tries, is
    // refused, and falls back or throws) or a `config({ jitless: false })`.
    // The CSP refuses both; the zod guide says not to.
    source: "import { config } from 'zod';\nconfig({ jitless: true });\nexport * from 'zod';",
  },
  {
    specifier: 'fuse.js',
    entry: 'fuse',
    pkg: 'fuse.js',
    source: "import Fuse from 'fuse.js';\nexport default Fuse;",
  },
  {
    specifier: 'papaparse',
    entry: 'papaparse',
    pkg: 'papaparse',
    // Papa Parse can fetch a URL (`download`, by XHR) and start a worker
    // from a blob (`worker`). A canvas or an app parses text or a File it
    // already holds; this says so, rather than leave the frame's CSP to
    // refuse the request with a less helpful error.
    source: [
      "import Papa from 'papaparse';",
      'const parse = Papa.parse;',
      'Papa.parse = function (input, config) {',
      '  if (config && (config.download || config.worker)) {',
      "    throw new Error(\"Papa.parse: 'download' and 'worker' are off here (no network, no workers). Pass the CSV text or a File.\");",
      '  }',
      '  return parse.call(Papa, input, config);',
      '};',
      'export default Papa;',
    ].join('\n'),
  },
  { specifier: 'pdf-lib', entry: 'pdf-lib', pkg: 'pdf-lib', source: "export * from 'pdf-lib';" },
  {
    specifier: 'qrcode',
    entry: 'qrcode',
    pkg: 'qrcode',
    source: "import QRCode from 'qrcode';\nexport default QRCode;",
  },
  {
    specifier: 'markdown-it',
    entry: 'markdown-it',
    pkg: 'markdown-it',
    source: "import MarkdownIt from 'markdown-it';\nexport default MarkdownIt;",
  },
  {
    specifier: 'dompurify',
    entry: 'dompurify',
    pkg: 'dompurify',
    source: "import DOMPurify from 'dompurify';\nexport default DOMPurify;",
  },
];

/** Libraries with a classic browser build only, loaded with `<script src>`
 *  (the path is stable, so the authoring skill can name it). */
const CLASSIC_SCRIPTS: readonly { pkg: string; from: string; to: string }[] = [
  { pkg: 'plotly.js-dist-min', from: 'plotly.min.js', to: 'plotly/plotly.min.js' },
];

/** Stylesheets copied beside the modules, at stable paths. */
const STYLE_ASSETS: readonly { pkg: string; from: string; to: string }[] = [
  { pkg: 'reveal.js', from: 'dist/reveal.css', to: 'reveal/reveal.css' },
  { pkg: 'reveal.js', from: 'dist/theme', to: 'reveal/theme' },
];

export type CanvasRuntimeManifest = {
  /** Bare specifier → hashed URL under the prefix (the import map). */
  imports: Record<string, string>;
  /** Bare specifier → the names its module exports ('default' included when
   *  it has one), from esbuild's metafile. The mini-app import check reads
   *  it (a wrong name fails the app at link time, past any error boundary). */
  exports: Record<string, string[]>;
  /** npm package → the version this runtime pins. */
  libs: Record<string, string>;
  /** The stable non-module paths (classic scripts, stylesheets). */
  assets: string[];
  builtAt: string;
};

/** A package's install directory. Not `require.resolve('<pkg>/package.json')`:
 *  a package whose `exports` omits it (reveal.js) refuses that. */
function packageDir(pkg: string, from: NodeJS.Require = require): string {
  for (const base of from.resolve.paths(pkg) ?? []) {
    const dir = path.join(base, pkg);
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
  }
  throw new Error(`canvas runtime: package '${pkg}' is not installed`);
}

function packageVersion(pkg: string, from: NodeJS.Require = require): string {
  const json = JSON.parse(
    fs.readFileSync(path.join(packageDir(pkg, from), 'package.json'), 'utf8'),
  ) as {
    version: string;
  };
  return json.version;
}

function entryPlugin(appDir: string): esbuild.Plugin {
  const byEntry = new Map(CANVAS_MODULES.map((m) => [m.entry, m]));
  return {
    name: 'canvas-runtime',
    setup(build) {
      build.onResolve({ filter: /^entry:/ }, (args) => ({
        path: args.path.slice('entry:'.length),
        namespace: ENTRY_NS,
      }));
      build.onLoad({ filter: /.*/, namespace: ENTRY_NS }, (args) => ({
        contents: byEntry.get(args.path)?.source ?? '',
        loader: 'js',
        resolveDir: byEntry.get(args.path)?.fromApp ? appDir : REAL_DIR,
      }));
    },
  };
}

/** Leave exactly these specifiers to the import map. Not esbuild's
 *  `external`, which also takes every subpath (`three` would take the addon
 *  being built, `three/addons/...`, and bundle nothing). */
function exactExternals(names: readonly string[]): esbuild.Plugin {
  return {
    name: 'canvas-exact-externals',
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) =>
        names.includes(args.path) ? { path: args.path, external: true } : undefined,
      );
    },
  };
}

/** The canvas runtime's import map JSON for a manifest (imports only). */
export function canvasImportMapJson(manifest: Pick<CanvasRuntimeManifest, 'imports'>): string {
  return JSON.stringify({ imports: manifest.imports });
}

/** Files another build writes into the canvas runtime folder, which a
 *  rebuild keeps: frame-look.js, the present frame's drawer for `look`
 *  (server/web/scripts/build-share-runtime.ts copies it in). Kept so
 *  `bun run canvas-runtime` on its own leaves presents able to draw
 *  themselves, whatever the build order. */
export const CANVAS_RUNTIME_KEEP: readonly string[] = ['frame-look.js'];

/** Empty `outDir` for a rebuild, all but CANVAS_RUNTIME_KEEP. */
export function clearCanvasRuntime(outDir: string): void {
  fs.mkdirSync(outDir, { recursive: true });
  for (const name of fs.readdirSync(outDir)) {
    if (CANVAS_RUNTIME_KEEP.includes(name)) continue;
    fs.rmSync(path.join(outDir, name), { recursive: true, force: true });
  }
}

/**
 * Build the canvas runtime into `outDir` (server/web/public/canvas-runtime)
 * and return its manifest. `urlPrefix` is the public path it is served at;
 * `appDir` is the app that serves it (a `fromApp` module resolves there).
 */
export async function buildCanvasRuntime(
  outDir: string,
  urlPrefix = '/canvas-runtime/',
  appDir = path.resolve(outDir, '..', '..'),
): Promise<CanvasRuntimeManifest> {
  const appRequire = createRequire(path.join(appDir, 'package.json'));
  clearCanvasRuntime(outDir);

  const imports: Record<string, string> = {};
  const exports: Record<string, string[]> = {};
  // One build per module: each is self-contained, except the externals it
  // names, which the import map resolves at run time.
  for (const m of CANVAS_MODULES) {
    const result = await esbuild.build({
      entryPoints: [{ in: `entry:${m.entry}`, out: m.entry }],
      bundle: true,
      format: 'esm',
      platform: 'browser',
      target: 'es2020',
      minify: true,
      legalComments: 'none',
      define: { 'process.env.NODE_ENV': '"production"' },
      outdir: outDir,
      entryNames: '[name]-[hash]',
      write: true,
      metafile: true,
      logLevel: 'silent',
      plugins: [entryPlugin(appDir), exactExternals(m.external ?? [])],
    });
    const out = Object.keys(result.metafile.outputs).find((p) => p.endsWith('.js'));
    if (!out) throw new Error(`canvas runtime: no output for '${m.specifier}'`);
    imports[m.specifier] = urlPrefix + path.basename(out);
    exports[m.specifier] = result.metafile.outputs[out]!.exports ?? [];
  }

  const assets: string[] = [];
  for (const a of [...CLASSIC_SCRIPTS, ...STYLE_ASSETS]) {
    const from = path.join(packageDir(a.pkg), a.from);
    const to = path.join(outDir, a.to);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.cpSync(from, to, { recursive: true });
    assets.push(urlPrefix + a.to);
  }

  const libs: Record<string, string> = {};
  for (const m of CANVAS_MODULES) {
    libs[m.pkg] = packageVersion(m.pkg, m.fromApp ? appRequire : require);
  }
  for (const s of CLASSIC_SCRIPTS) libs[s.pkg] = packageVersion(s.pkg);

  const manifest: CanvasRuntimeManifest = {
    imports,
    exports,
    libs,
    assets,
    builtAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

/** The bare specifiers a canvas may import (the import map's keys). */
export const CANVAS_MODULE_SPECIFIERS: readonly string[] = CANVAS_MODULES.map((m) => m.specifier);
