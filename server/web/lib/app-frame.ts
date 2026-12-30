/**
 * Server-side renderer for the mini-app sandbox FRAME document (see
 * @mantle/share-ui/app-frame-html for the document itself and why it exists).
 * Shared by the owner route (/api/apps/[id]/frame, draft build allowed) and
 * the share route (/s/[token]/frame, published build only). Auth happens in
 * the routes (frame ticket verification); this module only loads and renders.
 */
import { readFile } from 'node:fs/promises';
import { NextResponse } from '@/server/http-compat';
import { getContent } from '@mantle/storage';
import {
  appLibraryScripts,
  buildAppFrameCsp,
  buildAppFrameHtml,
} from '@mantle/share-ui/app-frame-html';
import { decodeDriftSpec, encodeDriftSpec } from '@mantle/content-core/drift-spec';
import { loadProfilePreferences } from '@mantle/content';
import { appViewerFor, type AppViewer, type AppViewerSubject } from '@mantle/content/app-broker';
import { resolveSingleOwnerId } from '@mantle/db';
import { requestOrigin } from '@/lib/auth-constants';
import type { Readable } from 'node:stream';
import { feature } from '@mantle/config';
import { BundleTextCache } from './bundle-text-cache';
import { CACHE_CONTROL } from './cache-control';

/** Bundle and CSS text by content-addressed key: one read
 *  from object storage per build per process, not one per frame load. */
const bundleText = new BundleTextCache();
const loadText = (key: string) =>
  bundleText.get(key, () => getContent(key).then(({ body }) => streamToString(body)));

/** The shared-runtime import map, read once from the generated public/ asset
 *  (cwd is server/web in dev and in the image — same relative convention as
 *  the other on-disk reads), with the library files it names (the frame CSP
 *  allows those and no other /canvas-runtime/ file). Cached for the process:
 *  the file only changes on deploy. */
type ImportMap = { json: string; libraryScripts: string[] };
let importMapJsonPromise: Promise<ImportMap> | null = null;
function loadImportMapJson(): Promise<ImportMap> {
  if (!importMapJsonPromise) {
    importMapJsonPromise = readFile('public/app-runtime/manifest.json', 'utf8')
      .then((raw) => {
        const m = JSON.parse(raw) as { imports: Record<string, string> };
        return {
          json: JSON.stringify({ imports: m.imports }),
          libraryScripts: appLibraryScripts(m.imports),
        };
      })
      .catch((e: unknown) => {
        importMapJsonPromise = null; // let the next request retry
        throw e;
      });
  }
  return importMapJsonPromise;
}

async function streamToString(body: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of body) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks).toString('utf8');
}

/** A build as the routes hand it over — the JS key plus the optional CSS
 *  sidecar (absent on builds that predate per-app CSS). */
export type FrameBuild = { storageKey: string; css?: { storageKey: string } | null };
/** A build that is stored nowhere (a trial run: @mantle/content app-trial.ts). */
type HeldBuild = { code: string; css: string };

/** The brain's saved background spec (Drift) for a frame document, resolved from the anchor
 *  prefs (the same source /api/appearance serves). Shared frames additionally
 *  honour the shareNeat switch — OFF keeps shared apps on the plain themed
 *  ground. Fail-soft: an unreadable prefs row means no backdrop, never a
 *  failed frame. */
async function resolveFrameNeat(shared: boolean): Promise<string | null> {
  try {
    const ownerId = await resolveSingleOwnerId();
    if (!ownerId) return null;
    const prefs = await loadProfilePreferences(ownerId);
    if (shared && !feature('shareNeat', { prefs })) return null;
    const spec = decodeDriftSpec(prefs.neatBackground);
    return spec ? encodeDriftSpec(spec) : null;
  } catch {
    return null;
  }
}

/** Who runs the app, as the frame route's ticket says (app identity). */
export type FrameViewer = { ownerId: string; appId: string; subject: AppViewerSubject };

/** What host.me() answers in this frame. Fail-soft: an unreadable viewer
 *  bakes nothing, and host.me() rejects, rather than failing the frame. */
async function resolveFrameViewer(viewer: FrameViewer | undefined): Promise<AppViewer | null> {
  if (!viewer) return null;
  try {
    return await appViewerFor(viewer.ownerId, viewer.appId, viewer.subject);
  } catch (err) {
    console.error('[app-frame] could not resolve the app viewer:', err);
    return null;
  }
}

/**
 * Render the frame document for an already-authorized build. Query params
 * carry PRESENTATION only (theme class/attr + frame mode) — they are baked
 * into the document but grant nothing, so they ride the URL unverified. The
 * Neat backdrop is deliberately NOT a param: it resolves server-side from the
 * prefs, so a hand-edited frame URL can change how the page looks but never
 * what the brain has chosen to show. `viewer` is who runs the app (from the
 * verified ticket, never the URL): host.me() answers it inside the frame.
 */
export async function renderAppFrame(
  req: Request,
  build: FrameBuild | HeldBuild,
  opts: {
    shared?: boolean;
    viewer?: FrameViewer;
    /** host.me() already resolved (an admin's test run of a member's app:
     *  resolving through `viewer` would provision the real app's registry). */
    resolvedViewer?: AppViewer | null;
  } = {},
): Promise<Response> {
  const url = new URL(req.url);
  const [bundleCode, appCss, importMap, neatSpec, viewer] = await Promise.all([
    'code' in build ? build.code : loadText(build.storageKey),
    'code' in build ? build.css : build.css ? loadText(build.css.storageKey).catch(() => '') : '',
    loadImportMapJson(),
    resolveFrameNeat(opts.shared === true),
    opts.resolvedViewer !== undefined
      ? Promise.resolve(opts.resolvedViewer)
      : resolveFrameViewer(opts.viewer),
  ]);
  const html = buildAppFrameHtml({
    bundleCode,
    appCss,
    importMapJson: importMap.json,
    cls: url.searchParams.get('cls') ?? '',
    colorTheme: url.searchParams.get('ct'),
    viewport: url.searchParams.get('vp') === '1',
    neatSpec,
    viewer,
  });
  return new NextResponse(html, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      // The strict sandbox policy, as a HEADER — stronger than the old
      // srcdoc <meta> tag and applied before any parsing.
      'content-security-policy': buildAppFrameCsp(requestOrigin(req), importMap.libraryScripts),
      // The ticket in the URL is single-purpose and seconds-lived, but keep
      // the document itself out of shared caches.
      'Cache-Control': CACHE_CONTROL.privateNone,
    },
  });
}
