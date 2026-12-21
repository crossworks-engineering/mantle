/**
 * The page HTML of a Bulletin item, made safe to show inside this box.
 *
 * The source box renders a shared page to sanitized HTML (renderPageDoc), and
 * its asset links are relative to that box (`/s/<token>/a/<id>`). The board
 * shows that HTML inside the app, on this box's origin, so it is cleaned again
 * here, by an allow list, and never trusted as it arrives:
 *
 *  - only the elements a page renders to are kept (text, lists, tables,
 *    figures, callouts, KaTeX); `script`, `style`, frames, forms, media and
 *    anything else that can act are removed with their content; an unknown
 *    element is dropped and its content kept;
 *  - every `on*` attribute is removed, and so is a `style` that loads
 *    anything;
 *  - every link and picture is made absolute on the source box, and must be
 *    http(s) (a link may also be `mailto:` or `#name`); any other is removed.
 *    A link opens in a new tab.
 *
 * Bun's HTMLRewriter does the parsing (a real HTML parser, built into the
 * runtime). The text of the result and its first picture come with it, for
 * the card's summary and picture.
 */

type RewriterElement = {
  readonly tagName: string;
  readonly attributes: Iterable<[string, string]>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  remove(): void;
  removeAndKeepContent(): void;
};
type RewriterText = { readonly text: string };
type RewriterComment = { remove(): void };
type HTMLRewriterLike = {
  on(selector: string, handlers: { element?(el: RewriterElement): void }): HTMLRewriterLike;
  onDocument(handlers: {
    text?(t: RewriterText): void;
    comments?(c: RewriterComment): void;
  }): HTMLRewriterLike;
  transform(res: Response): Response;
};

function rewriter(): HTMLRewriterLike {
  const Ctor = (globalThis as unknown as { HTMLRewriter?: new () => HTMLRewriterLike })
    .HTMLRewriter;
  if (!Ctor) throw new Error('the Bulletin board needs the Bun runtime (HTMLRewriter)');
  return new Ctor();
}

/** Kept, with their content. */
const KEEP = new Set(
  [
    'p br hr h1 h2 h3 h4 h5 h6 strong b em i u s del ins mark sub sup small code pre kbd',
    'blockquote ul ol li a img figure figcaption table thead tbody tfoot tr th td colgroup col',
    'caption div span details summary section aside article header footer label input',
    // KaTeX: MathML, and the SVG it draws some marks with.
    'math semantics annotation mrow mi mo mn ms mtext mspace msup msub msubsup mfrac msqrt',
    'mroot mtable mtr mtd mover munder munderover mstyle mpadded menclose mphantom',
    'svg g path line rect circle ellipse polyline polygon',
  ]
    .join(' ')
    .split(' '),
);

/** Removed with their content: whatever can run, load, ask or embed. */
const DROP = new Set(
  (
    'script style link meta base title iframe frame frameset object embed applet form button ' +
    'select option textarea template noscript video audio source track canvas foreignobject ' +
    'use image dialog portal'
  ).split(' '),
);

const URL_ATTRS = new Set(['href', 'src', 'poster', 'cite', 'action', 'background']);
const DROP_ATTRS = new Set([
  'srcset',
  'srcdoc',
  'formaction',
  'ping',
  'xlink:href',
  'dynsrc',
  'lowsrc',
]);

/** A `style` that could load something or escape: dropped whole. */
const UNSAFE_STYLE = /url\s*\(|expression|@import|\\|javascript:|behavior/i;

export type CleanedPage = {
  html: string;
  /** The page's text, spaces folded. */
  text: string;
  /** The first picture's absolute URL, or null. */
  image: string | null;
};

function absoluteOn(value: string, origin: string, kind: 'link' | 'src'): string | null {
  const v = value.trim();
  if (kind === 'link' && v.startsWith('#')) return v;
  if (kind === 'link' && /^mailto:/i.test(v)) return v;
  let u: URL;
  try {
    u = new URL(v, `${origin}/`);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password) return null;
  return u.href;
}

function cleanElement(el: RewriterElement, origin: string, firstImage: { url: string | null }) {
  const tag = el.tagName.toLowerCase();
  if (DROP.has(tag)) {
    el.remove();
    return;
  }
  if (!KEEP.has(tag)) {
    el.removeAndKeepContent();
    return;
  }
  if (tag === 'input' && (el.getAttribute('type') ?? '').toLowerCase() !== 'checkbox') {
    el.remove();
    return;
  }
  for (const [rawName, value] of [...el.attributes]) {
    const name = rawName.toLowerCase();
    if (name.startsWith('on') || DROP_ATTRS.has(name) || name.includes(':href')) {
      el.removeAttribute(rawName);
    } else if (name === 'style' && UNSAFE_STYLE.test(value)) {
      el.removeAttribute(rawName);
    } else if (URL_ATTRS.has(name)) {
      const kept =
        (tag === 'a' && name === 'href') || (tag === 'img' && name === 'src')
          ? absoluteOn(value, origin, name === 'href' ? 'link' : 'src')
          : null;
      if (kept === null) el.removeAttribute(rawName);
      else if (kept !== value) el.setAttribute(rawName, kept);
    }
  }
  if (tag === 'input') el.setAttribute('disabled', '');
  if (tag === 'a') {
    const href = el.getAttribute('href');
    if (href && !href.startsWith('#')) {
      el.setAttribute('target', '_blank');
      el.setAttribute('rel', 'noopener noreferrer');
    }
  }
  if (tag === 'img') {
    el.setAttribute('loading', 'lazy');
    el.setAttribute('referrerpolicy', 'no-referrer');
    const src = el.getAttribute('src');
    if (src && firstImage.url === null) firstImage.url = src;
  }
}

/** HTML text as the characters it shows (the entities a renderer writes). */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code =
        e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    const named: Record<string, string> = {
      amp: '&',
      lt: '<',
      gt: '>',
      quot: '"',
      apos: "'",
      nbsp: ' ',
    };
    return named[e.toLowerCase()] ?? m;
  });
}

/** `html` of a page served by `origin`, cleaned (above), with its text and
 *  first picture. */
export async function cleanPageHtml(html: string, origin: string): Promise<CleanedPage> {
  const firstImage: { url: string | null } = { url: null };
  const cleaned = await rewriter()
    .onDocument({ comments: (c) => c.remove() })
    .on('*', { element: (el) => cleanElement(el, origin, firstImage) })
    .transform(new Response(html))
    .text();
  // The text is read from the cleaned HTML, so nothing removed above shows.
  const parts: string[] = [];
  await rewriter()
    .onDocument({ text: (t) => void parts.push(t.text) })
    .transform(new Response(cleaned.replace(/<(br|\/p|\/li|\/h[1-6]|\/td|\/div)\b/gi, ' $&')))
    .text();
  const text = decodeEntities(parts.join('')).replace(/\s+/g, ' ').trim();
  return { html: cleaned, text, image: firstImage.url };
}
