import { INTER_FONT_FACE_CSS, displayFontFaceCss } from '@mantle/client-types/display-fonts';
import {
  appearanceFontAttrs,
  appearanceFontVars,
  type AppearanceAttrs,
} from '@mantle/share-ui/appearance';
import { SHARE_MODE_STORAGE_KEY } from '@mantle/share-ui/share-mode';

/**
 * HTML shells for the server-rendered surfaces (/s, /print, stubs) — the
 * hand-rolled replacement for app/layout.tsx + app/s/layout.tsx now that Next
 * no longer renders here. Styling comes from the prebuild-compiled Tailwind
 * bundle (scripts/build-share-runtime.ts → /share-runtime/styles.css), so
 * these pages keep the exact app theme (tokens, ~40 palettes, editor CSS).
 */

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** JSON safe to embed inside a <script> block or attribute (no `</script>`
 *  breakout, no U+2028/2029 parse errors). */
export function scriptSafeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Replacement for the next/font (client/web/lib/fonts.ts) output: the default
 * interface face declared by hand, wired to `--font-sans` and to
 * `--font-sans-base`.
 *
 * Inter is the only face declared here because it is the only one that is
 * ALWAYS loaded. Every selectable face comes from the shared registry's
 * `@font-face` block below, which is lazy — a file is fetched only when
 * something actually paints in it.
 *
 * `--font-sans-base` must hold Inter unconditionally, even when the brain has
 * chosen another interface font: it is what the "Inter" row in the selection
 * modal previews through, and resolving that row through `--font-sans` (the var
 * the choice overrides) would render it in whatever face is currently selected.
 *
 * A brain's own choices arrive as inline style on `<html>` (see htmlAttrs), and
 * inline style outranks these `:root` rules, so this block is purely the floor.
 */
const FONT_CSS = INTER_FONT_FACE_CSS;

export type PageMeta = {
  title: string;
  description?: string;
  /** OG/Twitter unfurl tags (share surface). */
  og?: { title: string; description: string };
  /** `noindex, nofollow` robots tag (share surface). */
  noindex?: boolean;
  /** Extra raw HTML appended to <head> (surface-specific inline styles). */
  extraHead?: string;
  /** The settings pack's product icon, as a URL: the tab icon in place of
   *  MantleOS's. Absent: MantleOS's. */
  icon?: string | null;
  /** Load /share-runtime/islands.js at the end of <body>. */
  islands?: boolean;
  /**
   * The /s reader's mode + backdrop behaviour. When present, the page:
   *  - stamps the owner's default mode server-side (`.dark` on `<html>` for
   *    'dark'), so a no-JS visitor and a crawler see the owner's choice;
   *  - runs a tiny pre-paint inline script that applies the VISITOR's own
   *    stored toggle choice (localStorage) over that default — before first
   *    paint, so switching never flashes ('system' resolves there too, since
   *    only the browser knows it);
   *  - with `readerChrome` (everything except the full-viewport app kind), loads
   *    /share-runtime/share-page.js — the mode toggle button plus the Drift
   *    background mount — and, when a background is saved, renders the fixed
   *    `-z-10` host div the gradient paints into.
   * Absent (print, stubs) ⇒ none of this: those surfaces stay mode-less.
   */
  share?: {
    defaultMode: 'light' | 'dark' | 'system';
    /** Canonical encoded background spec (Drift), or null/absent for the
     *  plain themed fill. */
    neat?: string | null;
    /** Mode toggle + Drift backdrop (false: mode stamping only — the app kind,
     *  which owns the whole viewport). */
    readerChrome: boolean;
  };
  /**
   * The brain OWNER's appearance, rendered as attributes + inline style on the
   * `<html>` tag (see @mantle/web-ui/appearance). These are BRANDED surfaces:
   * the owner's theme is the only theme — there is no visitor-localStorage
   * layer here — and `data-color-theme-owner` locks the client providers in
   * any mounted island (AppSandbox, table) from re-deriving over it.
   * Omitted (stubs, prefs unreadable) ⇒ default theme + fonts.
   */
  appearance?: AppearanceAttrs;
};

/** The <html> attribute string for a surface's appearance. Values are
 *  registry/projection-validated slugs, but escape anyway — attributes are an
 *  injection surface and this must stay safe by construction. */
function htmlAttrs(a: AppearanceAttrs | undefined): string {
  if (!a) return '';
  const parts: string[] = [];
  if (a.colorTheme) parts.push(`data-color-theme="${escapeHtml(a.colorTheme)}"`);
  // Every font attribute and var comes from the SAME projections the client
  // root layout consumes (appearance.ts) — never a hand-copied list. This
  // renderer's copy used to carry only the two header faces, which meant the
  // interface font never reached /s or /print at all: a share rendered in Inter
  // no matter what the brain had chosen. The prose font makes that gap
  // load-bearing rather than cosmetic, because /print IS the PDF export.
  for (const [attr, value] of Object.entries(appearanceFontAttrs(a))) {
    parts.push(`${attr}="${escapeHtml(value)}"`);
  }
  const vars = Object.entries(appearanceFontVars(a)).map(([name, value]) => `${name}:${value}`);
  if (vars.length) parts.push(`style="${escapeHtml(vars.join(';'))}"`);
  // The lock rides along even when everything is default: an owner surface is
  // owner-branded regardless, and the lock is what stops a mounted island's
  // provider from applying visitor-local state (e.g. the random-theme toggle)
  // over it.
  return [' data-color-theme-owner="1"', ...parts].join(' ');
}

/** Applies the visitor's stored mode (or resolves 'system') before first
 *  paint. Inline and dependency-free on purpose: it must run before the body
 *  exists, and a failed localStorage read (private mode) must fall through to
 *  the server-stamped default, never throw. */
function sharePrePaintScript(): string {
  return (
    `<script>(()=>{try{var d=document.documentElement,` +
    `o=d.getAttribute('data-share-mode-default')||'light',s=null;` +
    `try{s=localStorage.getItem('${SHARE_MODE_STORAGE_KEY}')}catch(e){}` +
    `var m=s==='light'||s==='dark'?s:` +
    `o==='system'?(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):o;` +
    `d.classList.toggle('dark',m==='dark')}catch(e){}})()</script>`
  );
}

export function htmlPage(meta: PageMeta, bodyHtml: string): string {
  const head = [
    `<meta charset="utf-8"/>`,
    `<meta name="viewport" content="width=device-width, initial-scale=1"/>`,
    `<title>${escapeHtml(meta.title)}</title>`,
    meta.description ? `<meta name="description" content="${escapeHtml(meta.description)}"/>` : '',
    meta.noindex ? `<meta name="robots" content="noindex, nofollow"/>` : '',
    meta.og
      ? [
          `<meta property="og:title" content="${escapeHtml(meta.og.title)}"/>`,
          `<meta property="og:description" content="${escapeHtml(meta.og.description)}"/>`,
          `<meta property="og:type" content="article"/>`,
          `<meta name="twitter:card" content="summary"/>`,
          `<meta name="twitter:title" content="${escapeHtml(meta.og.title)}"/>`,
          `<meta name="twitter:description" content="${escapeHtml(meta.og.description)}"/>`,
        ].join('')
      : '',
    ...(meta.icon
      ? [`<link rel="icon" href="${escapeHtml(meta.icon)}"/>`]
      : [
          `<link rel="icon" href="/favicon.ico" sizes="48x48"/>`,
          `<link rel="icon" href="/icon.svg" type="image/svg+xml"/>`,
          `<link rel="apple-touch-icon" href="/apple-icon.png"/>`,
        ]),
    `<link rel="stylesheet" href="/share-runtime/styles.css"/>`,
    `<link rel="stylesheet" href="/share-runtime/katex/katex.min.css"/>`,
    // AFTER the compiled stylesheet: themes.css declares a fallback
    // `--font-sans` on :root, and the self-hosted @font-face override must win
    // the cascade (same specificity ⇒ source order decides).
    `<style>${FONT_CSS}</style>`,
    // Selectable wordmark/title fonts: @font-face declarations (lazy — a file
    // downloads only when a face is actually painted). The CHOSEN faces render
    // as <html> attributes/inline style via meta.appearance, not a script.
    `<style>${displayFontFaceCss()}</style>`,
    meta.extraHead ?? '',
    // After the stylesheets: the class it toggles only matters once the theme
    // rules exist, and running late in <head> still beats first paint.
    meta.share ? sharePrePaintScript() : '',
  ]
    .filter(Boolean)
    .join('\n');

  const share = meta.share;
  const htmlClass = share?.defaultMode === 'dark' ? 'h-full dark' : 'h-full';
  const shareAttr = share ? ` data-share-mode-default="${escapeHtml(share.defaultMode)}"` : '';
  // The background host sits at -z-10: above the html/body background (which paints
  // on the root canvas, beneath everything) and below ALL in-flow content —
  // which is why shareShell drops its own bg when a gradient is active. The
  // reader is a PUBLIC surface (full colour, no legibility floor): safe
  // because shareShell keeps every word of it on an opaque sheet.
  const neatHost =
    share?.readerChrome && share.neat
      ? `<div data-neat-spec="${escapeHtml(share.neat)}" data-drift-surface="public" class="pointer-events-none fixed inset-0 -z-10" aria-hidden="true"></div>\n`
      : '';
  const scripts = [
    share?.readerChrome ? `<script type="module" src="/share-runtime/share-page.js"></script>` : '',
    meta.islands ? `<script type="module" src="/share-runtime/islands.js"></script>` : '',
  ]
    .filter(Boolean)
    .join('\n');
  return `<!DOCTYPE html>
<html lang="en" class="${htmlClass}"${shareAttr}${htmlAttrs(meta.appearance)}>
<head>
${head}
</head>
<body class="h-full font-sans antialiased">
${neatHost}${bodyHtml}
${scripts}
</body>
</html>`;
}

/** The /s share shell (was app/s/layout.tsx): clean centered surface, quiet
 *  footer, its own scroll container (globals.css pins html/body overflow).
 *
 *  With `neat`, the gradient behind paints in FULL colour (the 'public' Drift
 *  surface: no legibility floor), so no text may sit directly on it. The
 *  content goes on an opaque sheet with the gradient as a frame around it,
 *  and the footer's line wears its own opaque pill. The shell's own ground
 *  goes transparent so the fixed -z-10 canvas shows round the sheet; body
 *  already paints bg-background beneath it as the no-WebGL/no-JS fallback.
 *  `overflow-clip`, not hidden, rounds the sheet's corners without making it
 *  a scroll container, so the contact strip inside stays sticky. */
export function shareShell(inner: string, opts?: { neat?: boolean }): string {
  if (opts?.neat) {
    return `<div class="flex h-dvh flex-col overflow-y-auto scrollbar-thin text-foreground">
<main class="flex flex-1 flex-col p-3 sm:p-6"><div data-share-sheet class="mx-auto w-full max-w-7xl flex-1 overflow-clip rounded-xl border border-border/60 bg-background shadow-sm">${inner}</div></main>
<footer class="pb-6 pt-3"><p class="text-center text-xs text-muted-foreground"><span class="rounded-full bg-background px-3 py-1">Shared via <span class="wordmark-brand lowercase">mantle</span></span></p></footer>
</div>`;
  }
  return `<div class="flex h-dvh flex-col overflow-y-auto scrollbar-thin bg-background text-foreground">
<main class="flex-1">${inner}</main>
<footer class="border-t border-border/60 py-6"><p class="text-center text-xs text-muted-foreground">Shared via <span class="wordmark-brand lowercase">mantle</span></p></footer>
</div>`;
}

/** Mount point for a client island (server/islands/entry.tsx mounts these). */
export function islandDiv(kind: string, props: Record<string, unknown>, className = ''): string {
  return `<div data-island="${escapeHtml(kind)}" data-props="${escapeHtml(
    scriptSafeJson(props),
  )}"${className ? ` class="${escapeHtml(className)}"` : ''}></div>`;
}
