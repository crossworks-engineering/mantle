/**
 * `canvas_library`: our own short guide to one library of the canvas
 * runtime, for the exact version the runtime pins (docs/canvas-libraries/).
 *
 * A model knows these libraries from their older versions (ECharts 5, D3 5,
 * framer-motion, reveal.js 4, Konva 9, three.js before colour management),
 * and writes canvases that fail in ways the picture shows only after a
 * save. Each guide says the import, the core API, what changed, the canvas
 * rules (no network, the import map, theme tokens, reduced motion, the
 * render check) and one complete example canvas, which a browser test
 * renders, so an upgrade that breaks it fails the gates
 * (canvas-render/library-examples.test.ts).
 *
 * The guides are files baked into the image (MANTLE_DOCS_ROOT, /app/docs in
 * production), read straight from disk like the diagram guides: no
 * collection, no index, no model call, no database.
 *
 * `for: 'app'` answers a mini-app builder instead: the same libraries as a
 * mini app imports them (app-build app-libraries.ts), from an app guide
 * (docs/canvas-libraries/app/): the import, the React pattern (mount in an
 * effect, clean up, resize, theme tokens) and one complete App.tsx, which a
 * browser test builds and renders (canvas-render/app-library-examples.test.ts).
 * The library's own API sections come from its canvas guide, so they are
 * written once.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { docsRoot } from '@mantle/files';
import {
  APP_CANVAS_LIBRARIES,
  APP_LIBRARIES_LEFT_OUT,
  APP_RUNTIME_LIBRARIES,
  CANVAS_MODULE_SPECIFIERS,
} from '@mantle/app-build';
import type { BuiltinToolDef, ToolHandlerResult } from './types';
import { str } from './coerce';
import { CANVAS_DATA_HOWTO } from '@mantle/content-core/canvas-data';
import {
  CANVAS_ASSETS_META,
  CANVAS_MEDIA_EXAMPLE_IDS,
  CANVAS_MEDIA_HOWTO,
} from '@mantle/content-core/canvas-media';
import { ZOOMABLE_HOWTO } from '@mantle/diagram-templates/zoom-howto';

export const CANVAS_LIBRARY_DIR = 'canvas-libraries';

export type CanvasLibrary = Readonly<{
  /** The name a caller passes, and the guide's file stem. */
  name: string;
  /** The npm package whose pinned version the guide is written for. */
  pkg: string;
  /** One line: what to reach for it for. */
  useFor: string;
  aliases?: readonly string[];
}>;

/** Every library the canvas runtime serves that has a guide. */
export const CANVAS_LIBRARIES: readonly CanvasLibrary[] = [
  {
    name: 'echarts',
    pkg: 'echarts',
    useFor: 'business charts and dashboards',
    aliases: ['apache-echarts'],
  },
  { name: 'd3', pkg: 'd3', useFor: 'custom charts, schematics, force graphs, scales and axes' },
  { name: 'three', pkg: 'three', useFor: '3D scenes', aliases: ['threejs', 'three.js'] },
  { name: 'motion', pkg: 'motion', useFor: 'animation', aliases: ['framer-motion', 'motion-one'] },
  { name: 'reveal.js', pkg: 'reveal.js', useFor: 'slide decks', aliases: ['reveal', 'revealjs'] },
  { name: 'konva', pkg: 'konva', useFor: '2D shapes people drag and click', aliases: ['konvajs'] },
  {
    name: 'paper',
    pkg: 'paper',
    useFor:
      'editing line work: move a line end, split, join, crossings, snap, merge and cut shapes',
    aliases: ['paperjs', 'paper.js'],
  },
  { name: 'katex', pkg: 'katex', useFor: 'typeset formulas', aliases: ['latex', 'math'] },
  {
    name: 'alpinejs',
    pkg: 'alpinejs',
    useFor: 'tabs, toggles, step-throughs',
    aliases: ['alpine'],
  },
];

/**
 * What the frame itself gives a canvas, with no library and no import:
 * `data`, the canvas data store (`mantle.data`), and `media`, files played
 * or shown from Files (`mantle.media`, CANVAS_MEDIA_HOWTO). The data guide is
 * the canvas_authoring skill's own section (CANVAS_DATA_HOWTO, one text for
 * the in-app agents and an MCP client), with its example set in a whole
 * canvas, which the browser test renders as it renders every guide's.
 */
export const CANVAS_FRAME_GUIDES: readonly CanvasLibrary[] = [
  {
    name: 'data',
    pkg: 'mantle.data',
    useFor: 'saving what viewers add: notes, suggestions, votes, marks (`mantle.data`)',
    aliases: ['mantle.data', 'store', 'save', 'storage'],
  },
  {
    name: 'media',
    pkg: 'mantle.media',
    useFor: 'playing sound and showing pictures from Files: narration, clips (`mantle.media`)',
    aliases: ['mantle.media', 'audio', 'sound', 'narration', 'files'],
  },
];

/** The data guide's example snippet as one whole canvas. */
export function canvasDataExample(): string {
  const m = /```html\n([\s\S]*?)\n```/.exec(CANVAS_DATA_HOWTO);
  const body = (m?.[1] ?? '')
    .split('\n')
    .map((l) => `    ${l}`)
    .join('\n');
  return [
    '<!doctype html>',
    '<html>',
    '  <head>',
    '    <title>Meeting notes and ideas</title>',
    '    <meta name="description" content="Shared notes and each viewer\'s ideas, kept with mantle.data." />',
    '    <meta name="canvas:size" content="1280x720" />',
    '  </head>',
    '  <body class="flex flex-col gap-6 bg-background p-16 text-foreground">',
    '    <h1 class="text-5xl font-semibold">Meeting notes and ideas</h1>',
    body,
    '  </body>',
    '</html>',
  ].join('\n');
}

/** The data guide: the shared section, then the whole example canvas. */
export function canvasDataGuide(): string {
  return [
    '# Saving data in a canvas (`mantle.data`)',
    '',
    'Built into the canvas frame: no library, no import, no version.',
    '',
    CANVAS_DATA_HOWTO,
    '',
    '## Example',
    '',
    '```html',
    canvasDataExample(),
    '```',
    '',
  ].join('\n');
}

/** The media guide's example snippet as one whole canvas, its clips
 *  declared in the head. */
export function canvasMediaExample(): string {
  const m = /```html\n([\s\S]*?)\n```/.exec(CANVAS_MEDIA_HOWTO);
  const body = (m?.[1] ?? '')
    .split('\n')
    .map((l) => `    ${l}`)
    .join('\n');
  return [
    '<!doctype html>',
    '<html>',
    '  <head>',
    '    <title>A narrated tour</title>',
    '    <meta name="description" content="Captions and narration clips from Files, played with mantle.media." />',
    '    <meta name="canvas:size" content="1280x720" />',
    `    <meta name="${CANVAS_ASSETS_META}" content="${CANVAS_MEDIA_EXAMPLE_IDS.join(' ')}" />`,
    '  </head>',
    '  <body class="flex flex-col items-center justify-center gap-8 bg-background p-16 text-foreground">',
    body,
    '  </body>',
    '</html>',
  ].join('\n');
}

/** The media guide: the shared section, then the whole example canvas. */
export function canvasMediaGuide(): string {
  return [
    '# Sound and pictures from Files (`mantle.media`)',
    '',
    'Built into the canvas frame: no library, no import, no version.',
    '',
    CANVAS_MEDIA_HOWTO,
    '',
    '## Example',
    '',
    '```html',
    canvasMediaExample(),
    '```',
    '',
  ].join('\n');
}

/** Libraries a mini app imports that a canvas takes another way: a
 *  template canvas is written by `diagram_render` and `present_create`. */
export const APP_ONLY_LIBRARIES: readonly CanvasLibrary[] = [
  {
    name: 'diagram-templates',
    pkg: '@mantle/diagram-templates',
    useFor: 'flow and P&ID diagrams drawn from data',
    aliases: ['diagram', 'diagrams', 'templates', 'flow', 'pid'],
  },
];

/** The mini-app kit: libraries with an app guide only. The plain ones are
 *  served from the canvas runtime, the React ones from the app runtime
 *  (app-build app-libraries.ts). */
export const APP_KIT_LIBRARIES: readonly CanvasLibrary[] = [
  {
    name: 'mathjs',
    pkg: 'mathjs',
    useFor:
      'engineering maths with units (2 inch to mm, bar to kPa), formulas a person types for their own use',
    aliases: ['math.js', 'units', 'unit'],
  },
  {
    name: 'date-fns',
    pkg: 'date-fns',
    useFor: 'dates: format, add, compare, ranges, week days',
    aliases: ['datefns', 'dates', 'date'],
  },
  {
    name: 'zod',
    pkg: 'zod',
    useFor: 'form checks and data shapes, with messages for people',
    aliases: ['validation', 'schema', 'forms'],
  },
  {
    name: 'tanstack-table',
    pkg: '@tanstack/react-table',
    useFor: 'big grids: sort, filter, select, paginate',
    aliases: ['@tanstack/react-table', 'react-table', 'table', 'grid', 'datagrid'],
  },
  {
    name: 'tanstack-virtual',
    pkg: '@tanstack/react-virtual',
    useFor: 'long lists and grids that render only the rows on screen',
    aliases: ['@tanstack/react-virtual', 'react-virtual', 'virtual', 'virtualizer'],
  },
  {
    name: 'dnd-kit',
    pkg: '@dnd-kit/core',
    useFor: 'drag and drop: reorder a list, move cards between columns',
    aliases: ['@dnd-kit/core', '@dnd-kit/sortable', 'dndkit', 'drag', 'sortable'],
  },
  {
    name: 'fuse',
    pkg: 'fuse.js',
    useFor: 'fuzzy search over a list (typos, partial words)',
    aliases: ['fuse.js', 'fusejs', 'fuzzy', 'search'],
  },
  {
    name: 'papaparse',
    pkg: 'papaparse',
    useFor: 'CSV in and out',
    aliases: ['papa', 'csv'],
  },
  {
    name: 'pdf-lib',
    pkg: 'pdf-lib',
    useFor: 'make or fill a PDF in the browser',
    aliases: ['pdflib', 'pdf'],
  },
  {
    name: 'qrcode',
    pkg: 'qrcode',
    useFor: 'QR codes for labels and tags',
    aliases: ['qr', 'qr-code'],
  },
  {
    name: 'markdown',
    pkg: 'markdown-it',
    useFor: 'render markdown safely (markdown-it, then DOMPurify)',
    aliases: ['markdown-it', 'markdownit', 'md', 'dompurify', 'purify', 'sanitize'],
  },
];

/**
 * `zoom`: zoom and pan for any canvas's SVG (`zoomable` from the diagram
 * runtime). Its guide is the canvas_authoring skill's own section
 * (ZOOMABLE_HOWTO, one text for the in-app agents and an MCP client), with
 * its snippet set in a whole canvas.
 */
export const CANVAS_ZOOM_GUIDE: CanvasLibrary = {
  name: 'zoom',
  pkg: '@mantle/diagram-templates',
  useFor: 'zoom and pan for a big SVG (`zoomable`)',
  aliases: ['zoomable', 'pan', 'zoom-pan'],
};

/** The zoom guide: the shared section, then a whole example canvas. */
export function canvasZoomGuide(): string {
  const example = [
    '<!doctype html>',
    '<html>',
    '  <head>',
    '    <title>Floor plan</title>',
    '    <meta name="description" content="A made-up floor plan of forty rooms, with zoom and pan." />',
    '    <meta name="canvas:size" content="fill" />',
    '  </head>',
    '  <body class="bg-background p-4 text-foreground">',
    '    <div id="plan">',
    '      <svg viewBox="0 0 4000 2400" width="4000" height="2400" style="max-width:100%;height:auto"></svg>',
    '    </div>',
    '    <script type="module">',
    "      import { zoomable } from '@mantle/diagram-templates/browser';",
    "      const svg = document.querySelector('#plan svg');",
    "      const ns = 'http://www.w3.org/2000/svg';",
    '      for (let i = 0; i < 40; i++) {',
    '        const x = 100 + (i % 10) * 380, y = 120 + Math.floor(i / 10) * 520;',
    "        const r = document.createElementNS(ns, 'rect');",
    "        for (const [k, v] of Object.entries({ x, y, width: 300, height: 360, rx: 12, fill: 'none', stroke: 'currentColor', 'stroke-width': 3 })) r.setAttribute(k, v);",
    "        const t = document.createElementNS(ns, 'text');",
    "        for (const [k, v] of Object.entries({ x: x + 150, y: y + 190, 'font-size': 12, 'text-anchor': 'middle', fill: 'currentColor' })) t.setAttribute(k, v);",
    '        t.textContent = `Room ${i + 1}`;',
    '        svg.append(r, t);',
    '      }',
    "      zoomable(document.getElementById('plan'), { mode: 'auto' });",
    '    </script>',
    '  </body>',
    '</html>',
  ].join('\n');
  return [
    '# Zoom and pan (`zoomable`)',
    '',
    'Served with the diagram templates: one import, no version to pick.',
    '',
    ZOOMABLE_HOWTO,
    '',
    '## Example',
    '',
    '```html',
    example,
    '```',
    '',
  ].join('\n');
}

export const APP_LIBRARY_DIR = `${CANVAS_LIBRARY_DIR}/app`;

const APP_LIBRARIES = [...APP_CANVAS_LIBRARIES, ...APP_RUNTIME_LIBRARIES];

/** The specifiers an app imports a library by (its app guide's import). */
export function appSpecifiers(lib: CanvasLibrary): string[] {
  return APP_LIBRARIES.filter((l) => l.guide === lib.name).map((l) => l.specifier);
}

/** Every library a mini app may import, by guide. */
export const APP_GUIDE_LIBRARIES: readonly CanvasLibrary[] = [
  ...CANVAS_LIBRARIES,
  ...APP_ONLY_LIBRARIES,
  ...APP_KIT_LIBRARIES,
].filter((l) => appSpecifiers(l).length > 0);

const key = (s: string) => s.toLowerCase().trim().replace(/\s+/g, '');

function find(list: readonly CanvasLibrary[], name: string): CanvasLibrary | null {
  const k = key(name);
  if (!k) return null;
  return list.find((l) => l.name === k || (l.aliases ?? []).includes(k)) ?? null;
}

export function resolveCanvasLibrary(name: string): CanvasLibrary | null {
  return find(CANVAS_LIBRARIES, name);
}

/** The guide's file, by its library name. */
export function guideFile(lib: CanvasLibrary): string {
  return `${lib.name.replace(/\.js$/, '')}.md`;
}

/** Where the guides may be: the docs root first, then the repo's docs/
 *  seen from a process's or a package's cwd. */
function candidateDirs(): string[] {
  const cwd = process.cwd();
  return [
    path.join(docsRoot(), CANVAS_LIBRARY_DIR),
    path.resolve(cwd, 'docs', CANVAS_LIBRARY_DIR),
    path.resolve(cwd, '..', 'docs', CANVAS_LIBRARY_DIR),
    path.resolve(cwd, '..', '..', 'docs', CANVAS_LIBRARY_DIR),
  ];
}

export async function readCanvasLibraryGuide(lib: CanvasLibrary, sub = ''): Promise<string | null> {
  for (const dir of candidateDirs()) {
    try {
      return await readFile(path.join(dir, sub, guideFile(lib)), 'utf8');
    } catch {
      // try the next one
    }
  }
  return null;
}

/** One `## ` section of a guide, heading included, or ''. */
function section(md: string, heading: string): string {
  const start = md.indexOf(`\n## ${heading}`);
  if (start < 0) return '';
  const next = md.indexOf('\n## ', start + 4);
  return md.slice(start + 1, next < 0 ? undefined : next + 1);
}

/** The app reply: the app guide, with the library's own API sections from
 *  its canvas guide set in before the React pattern. */
export function appGuide(appMd: string, canvasMd: string | null): string {
  if (!canvasMd) return appMd;
  const shared = section(canvasMd, 'Core API') + section(canvasMd, 'What changed');
  const at = appMd.indexOf('\n## In a React component');
  if (!shared || at < 0) return appMd;
  return `${appMd.slice(0, at + 1)}${shared}${appMd.slice(at + 1)}`;
}

async function appLibraryHandler(asked: string): Promise<ToolHandlerResult> {
  const lib = find([...CANVAS_LIBRARIES, ...APP_ONLY_LIBRARIES, ...APP_KIT_LIBRARIES], asked);
  const valid = APP_GUIDE_LIBRARIES.map((l) => l.name).join(', ');
  if (!lib) {
    return {
      ok: false,
      error: `No mini-app library '${asked}'. Valid: ${valid}. Anything else: plain React and SVG, or relative files of the app.`,
    };
  }
  const specifiers = appSpecifiers(lib);
  if (!specifiers.length) {
    const why = APP_LIBRARIES_LEFT_OUT[lib.pkg] ?? 'it is not served to apps';
    return {
      ok: false,
      error: `${lib.name} is not available in a mini app: ${why}. Libraries an app can import: ${valid}.`,
    };
  }
  const md = await readCanvasLibraryGuide(lib, 'app');
  if (md === null) {
    return {
      ok: false,
      error: `The ${lib.name} app guide (${APP_LIBRARY_DIR}/${guideFile(lib)}) is not on this server. Check MANTLE_DOCS_ROOT; meanwhile follow the app_authoring skill alone.`,
    };
  }
  const canvasMd = CANVAS_LIBRARIES.includes(lib) ? await readCanvasLibraryGuide(lib) : null;
  return {
    ok: true,
    output: {
      library: lib.name,
      for: 'app',
      import: specifiers,
      version: guideVersion(md, lib.pkg),
      guide: appGuide(md, canvasMd),
    },
  };
}

/** The version a guide says it was written for (its header line). */
export function guideVersion(md: string, pkg: string): string | null {
  const m = new RegExp(`^Version: ${pkg.replace(/[.]/g, '\\.')} (\\S+),`, 'm').exec(md);
  return m?.[1] ?? null;
}

export async function canvasLibraryHandler(
  input: Record<string, unknown>,
): Promise<ToolHandlerResult> {
  const asked = str(input.name);
  if (str(input.for) === 'app') return appLibraryHandler(asked);
  const frameGuide = find(CANVAS_FRAME_GUIDES, asked);
  if (frameGuide?.name === 'media') {
    return { ok: true, output: { library: 'media', version: null, guide: canvasMediaGuide() } };
  }
  if (frameGuide) {
    return { ok: true, output: { library: 'data', version: null, guide: canvasDataGuide() } };
  }
  const lib = resolveCanvasLibrary(asked);
  if (!lib && find(APP_ONLY_LIBRARIES, asked)) {
    return {
      ok: false,
      error: `'${asked}' has no canvas guide: a template canvas is written for you by \`diagram_render\` and \`present_create\` (get the data contract with \`diagram_guide\`). In a mini app, call canvas_library with for: 'app'. For zoom and pan in a canvas ask for 'zoom'.`,
    };
  }
  const kit = lib ? null : find(APP_KIT_LIBRARIES, asked);
  if (kit) {
    // The plain ones are canvas-runtime files a canvas may import too; the
    // React ones live in the app runtime only.
    const inCanvas = appSpecifiers(kit).filter((s) => CANVAS_MODULE_SPECIFIERS.includes(s));
    const canvas = inCanvas.length
      ? `A canvas may import ${inCanvas.join(', ')} too, with no canvas guide`
      : 'It needs React, so it is for apps only; a canvas has no React';
    return {
      ok: false,
      error: `'${asked}' has an app guide only: in a mini app, call canvas_library with name '${kit.name}' and for: 'app'. ${canvas}. The canvas guides are ${CANVAS_LIBRARIES.map((l) => l.name).join(', ')}.`,
    };
  }
  if (!lib && find([CANVAS_ZOOM_GUIDE], asked)) {
    return { ok: true, output: { library: 'zoom', version: null, guide: canvasZoomGuide() } };
  }
  if (!lib) {
    return {
      ok: false,
      error: `No canvas library '${asked}'. Valid: ${[...CANVAS_LIBRARIES, ...CANVAS_FRAME_GUIDES].map((l) => l.name).join(', ')}. Plain SVG and JS need no library; Plotly loads with the script tag the canvas_authoring skill gives.`,
    };
  }
  const md = await readCanvasLibraryGuide(lib);
  if (md === null) {
    return {
      ok: false,
      error: `The ${lib.name} guide (${CANVAS_LIBRARY_DIR}/${guideFile(lib)}) is not on this server. Check MANTLE_DOCS_ROOT; meanwhile follow the canvas_authoring skill alone.`,
    };
  }
  return {
    ok: true,
    output: {
      library: lib.name,
      version: guideVersion(md, lib.pkg),
      guide: md,
    },
  };
}

const canvas_library: BuiltinToolDef = {
  slug: 'canvas_library',
  policy: { effect: 'read', spends: 'none', scope: 'any' },
  name: 'Read a canvas library guide',
  description:
    "Return the guide to one library a Present canvas can import, for the exact version this memory core serves: the import line, the core API, what changed from versions you may know, the canvas rules (no network, theme tokens, reduced motion) and one complete example canvas that renders. Call it before writing a canvas that uses that library; plain SVG and JS need none, and `zoom` gives zoom and pan for a big SVG. For a mini app pass `for: 'app'`: the import as an app writes it, the React pattern (mount in an effect, clean up, resize, theme) and one complete App.tsx; a library apps cannot use says why. Reads only; changes nothing.",
  inputSchema: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description: `The library: ${CANVAS_LIBRARIES.map((l) => l.name).join(', ')}; or 'data' for saving what viewers add (\`mantle.data\`), 'media' for sound and pictures from Files (\`mantle.media\`), both built into the frame; for an app also ${[...APP_ONLY_LIBRARIES, ...APP_KIT_LIBRARIES].map((l) => l.name).join(', ')}.`,
      },
      for: {
        type: 'string',
        enum: ['canvas', 'app'],
        default: 'canvas',
        description: "Who imports it: a Present canvas, or a mini app's React code.",
      },
    },
    required: ['name'],
  },
  handler: (input) => canvasLibraryHandler(input),
};

export const CANVAS_LIBRARY_TOOLS: BuiltinToolDef[] = [canvas_library];
