/**
 * DocLang to rows (docs/pipelines.md, "The DocLang file reader"): pure, no
 * I/O, no dependency. DocLang is the XML page markup of doclang.ai (spec
 * 0.11): elements in reading order, each with an optional box of
 * `<location value="N"/>` elements on a 512 grid from the top left, tables
 * in OTSL cell tokens. Our writer writes it (./doclang-write.ts); a person
 * may upload one written by any tool or model.
 *
 * A file not ours may be cut or not well formed. The read is forgiving: a
 * tag that is not closed is closed at the end, a close tag with no open one
 * is left out, a `<|special|>` token is no text, and text outside any
 * element is still text.
 *
 * One rule makes the items: every element is an item (one row of the tab
 * DocLang items), in document order, but for
 *  - the parts of an element (`location`, `label`, `thread`, `xref`, `href`,
 *    `layer`, `src`, `custom`, `head`): read for the item's box and class,
 *    never items;
 *  - the inline marks (`bold`, `italic`, ..., `content`, `description`,
 *    `summary`): their text is the text of the item they are in;
 *  - a list: one item `list_item` a `<ldiv>` (its marker before its text),
 *    its level the depth of the list (1 at the top);
 *  - a table (`table`, a chart's `tabular`): one item for the table, its
 *    text the rows (cells split by ` | `), and one item `cell` a cell token,
 *    with its Table, Row and Col from 1, its token as its class (`ched`,
 *    `fcel`, `ecel`, `rhed`, `corn`, `srow`, and the span tokens `lcel`,
 *    `ucel`, `xcel`, which hold no text). A cell's text is all the text of
 *    what follows its token. A table's `<thread thread_id>` (a table that
 *    runs on over pages) is its item's `thread`.
 * An element this file does not know is an item too, by its tag: nothing
 * the model wrote is left out.
 *
 * A whole DocLang file (a `.dclg`, docs/pipelines.md "The DocLang file
 * reader") is read by the same rules (doclangPages): its pages are split by
 * `<page_break/>`, which the spec puts only in the root, so a page break
 * closes every element still open in its page (a page the model cut ends
 * there). The root may carry the DocLang namespace (any version,
 * isDoclangNs) or none. A tag with a prefix is read by its namespace: the
 * DocLang namespace is the tag itself, another is kept as `prefix:name`.
 * `<head>` is never read for items. A comment, a `<?...?>` and a
 * `<!DOCTYPE>` are no text; a CDATA section is text.
 *
 * Our own data in a file (the tags and title block of a drawing page, the
 * kind of a form field) is a `<custom>` element in our namespace,
 * DOCLANG_MANTLE_NS: its one shape is here (DoclangCustom, doclangCustomXml
 * to write it, doclangCustomOf to read it).
 */

/** The namespace of a valid DocLang file's root, as our writer writes it.
 *  The model leaves it out. */
export const DOCLANG_NS = 'https://www.doclang.ai/ns/v0';
/** The DocLang namespace family: `https://www.doclang.ai/ns/v<N>`. */
const DOCLANG_NS_FAMILY = /^https:\/\/www\.doclang\.ai\/ns\/v\d+$/;
/** Whether a namespace is DocLang's, of any version (v0, v1, ...). The one
 *  place the reader matches it. */
export function isDoclangNs(ns: string | undefined): boolean {
  return ns !== undefined && DOCLANG_NS_FAMILY.test(ns);
}
/** Our namespace in a DocLang file: the head stamp and our `<custom>` data. */
export const DOCLANG_MANTLE_NS = 'urn:mantle:doclang:0';

/** One item of a page, as the tab DocLang items keeps it. */
export type DoclangItem = {
  /** 1, 2, ... in reading order, within the answer. */
  item: number;
  /** The element's tag (`text`, `heading`, `picture`, ...), `list_item`, or
   *  `cell`. */
  kind: string;
  /** A heading's level, a list item's depth; null for the rest. */
  level: number | null;
  text: string;
  /** The box on the 512 grid: x0, y0, x1, y1 (an 8-value shape as the box
   *  around it); null with none. */
  box: readonly [number, number, number, number] | null;
  /** A picture's class (and its sub-label: `chart/bar_chart`), a code's
   *  language, a checkbox's or a value's class, a cell's token. */
  class: string | null;
  /** The table of a table, its cells and its caption: 1, 2, ... */
  table: number | null;
  row: number | null;
  col: number | null;
  /** The layer: the element's own `<layer value>` (`body` with no value),
   *  else the layer of the element it is in; a `page_header` and a
   *  `page_footer` with none are `furniture`. `body` at the top. */
  layer: string;
  /** A table's `<thread thread_id>`: the parts of one table that runs on
   *  over pages share it (the spec's "Page break with continuation"). Set
   *  on a table item that has one only. */
  thread?: number;
};

export type DoclangRead = {
  items: DoclangItem[];
  /** The page's text in reading order, one line an item (a table as its
   *  rows); no cell twice. */
  text: string;
  /** The same with no line of the furniture layer (running heads, page
   *  numbers): the text a search reads. */
  body: string;
};

/** The parts of an element: no item, no text. */
const PARTS: ReadonlySet<string> = new Set([
  'location',
  'label',
  'thread',
  'xref',
  'href',
  'layer',
  'src',
  'custom',
  'head',
  'default_resolution',
]);
/** The inline marks and the text holders: their text is their item's. */
const INLINE: ReadonlySet<string> = new Set([
  'bold',
  'italic',
  'underline',
  'strikethrough',
  'superscript',
  'subscript',
  'handwriting',
  'rtl',
  'content',
  'description',
  'summary',
]);
/** The OTSL cell tokens. */
const CELLS: ReadonlySet<string> = new Set([
  'ched',
  'fcel',
  'ecel',
  'rhed',
  'corn',
  'srow',
  'lcel',
  'ucel',
  'xcel',
]);
/** The tags that never hold content, written with a `/` or not: the
 *  cells and the row end, a box value, a label, a page break. */
const VOID: ReadonlySet<string> = new Set([...CELLS, 'nl', 'location', 'label', 'page_break']);
/** The deepest an element may sit. A deeper open tag is left out (its text
 *  stays with the element it is in), so a hostile or looping answer cannot
 *  make the walk too deep to read. */
export const DOCLANG_MAX_DEPTH = 64;
/** The elements read as a table. */
const TABLES: ReadonlySet<string> = new Set(['table', 'tabular']);
/** The elements whose text is kept as written (no run of spaces made one). */
const RAW_TEXT: ReadonlySet<string> = new Set(['code', 'formula']);

/** One element of the tree. `ns`: its namespace, when it has a prefix or a
 *  default namespace is declared over it ('' with neither). */
export type DoclangNode = {
  tag: string;
  attrs: Record<string, string>;
  children: (DoclangNode | string)[];
  ns?: string;
};
type Node = DoclangNode;

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      // A lone surrogate is no character: kept as written.
      const char = Number.isInteger(n) && n > 0 && n <= 0x10ffff && (n < 0xd800 || n > 0xdfff);
      return char ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** A tag at the place it is tried (sticky): `<name attr="v" ...>`,
 *  `</name>`, `<name/>`. */
const TAG =
  /<(\/?)([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y;
const ATTR = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
/** A model's special token: `<|end_of_text|>`. No text. */
const SPECIAL = /<\|[^<>|]{0,64}\|>/y;
/** The markup that is no element: a comment, a `<?...?>` and a
 *  `<!DOCTYPE ...>` give no text; a CDATA section gives its text. Any
 *  other `<!` is text. Read so in a whole file only (doclangPages): in a
 *  model's answer all of it is text, as a page of code holds `<?php` or
 *  `<!--` as written. */
const MARKUP: readonly { open: string; close: string; text: boolean }[] = [
  { open: '<!--', close: '-->', text: false },
  { open: '<![CDATA[', close: ']]>', text: true },
  { open: '<?', close: '?>', text: false },
  { open: '<!DOCTYPE', close: '>', text: false },
  { open: '<!doctype', close: '>', text: false },
];

/** The namespaces declared over an element: its own `xmlns` and
 *  `xmlns:prefix` attributes, then those of the scope it is in. */
type Scope = { decl: Readonly<Record<string, string>>; up: Scope | null };

function nsIn(scope: Scope | null, key: string): string | undefined {
  for (let s = scope; s; s = s.up) if (key in s.decl) return s.decl[key];
  return undefined;
}

/** The tree of a DocLang answer or file, forgiving (see the file's head).
 *  `markup`: read comments, `<?...?>`, DOCTYPE and CDATA as markup (a file),
 *  not as text (an answer). */
export function doclangTree(src: string, markup = false): Node {
  const root: Node = { tag: '#root', attrs: {}, children: [] };
  const stack: Node[] = [root];
  const scopes: (Scope | null)[] = [null];
  const top = () => stack[stack.length - 1]!;
  let text = '';
  const flush = () => {
    if (text) top().children.push(decode(text));
    text = '';
  };
  /** A tag's name in the tree, and its namespace: a prefix of the DocLang
   *  namespace is left out; another stays (`mantle:tag`). */
  const nameOf = (raw: string, scope: Scope | null): { tag: string; ns: string | undefined } => {
    const name = raw.toLowerCase();
    const colon = name.indexOf(':');
    if (colon < 0) return { tag: name, ns: nsIn(scope, 'xmlns') };
    const ns = nsIn(scope, `xmlns:${name.slice(0, colon)}`) ?? '';
    return { tag: isDoclangNs(ns) ? name.slice(colon + 1) : name, ns };
  };
  const absent = new Set<string>();
  let i = 0;
  scan: while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt < 0) {
      text += src.slice(i);
      break;
    }
    text += src.slice(i, lt);
    for (const k of markup ? MARKUP : []) {
      if (!src.startsWith(k.open, lt)) continue;
      // Not closed: no markup, so its `<` is text below (nothing is lost).
      // A close not found once is not looked for again (a linear read).
      const end = absent.has(k.close) ? -1 : src.indexOf(k.close, lt + k.open.length);
      if (end < 0) {
        absent.add(k.close);
        break;
      }
      // Its text is kept as written: decode() leaves an `&amp;` an `&`.
      if (k.text) text += src.slice(lt + k.open.length, end).replace(/&/g, '&amp;');
      i = end + k.close.length;
      continue scan;
    }
    SPECIAL.lastIndex = lt;
    const special = SPECIAL.exec(src);
    if (special) {
      i = lt + special[0].length;
      continue;
    }
    TAG.lastIndex = lt;
    const m = TAG.exec(src);
    if (!m) {
      // A `<` that opens no tag (a cut tag, a less-than sign): text.
      text += '<';
      i = lt + 1;
      continue;
    }
    flush();
    const [whole, close, name, attrText, self] = m;
    i = lt + whole.length;
    if (close) {
      // Close the nearest open element of this tag, and every one inside
      // it; a close with no open element of its tag is left out.
      const { tag } = nameOf(name!, scopes[scopes.length - 1]!);
      const at = stack.map((n) => n.tag).lastIndexOf(tag);
      if (at > 0) {
        stack.length = at;
        scopes.length = at;
      }
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const a of (attrText ?? '').matchAll(ATTR)) {
      attrs[a[1]!.toLowerCase()] = decode(a[2] ?? a[3] ?? '');
    }
    const decl = Object.fromEntries(
      Object.entries(attrs).filter(([k]) => k === 'xmlns' || k.startsWith('xmlns:')),
    );
    const up = scopes[scopes.length - 1]!;
    const scope = Object.keys(decl).length > 0 ? { decl, up } : up;
    const { tag, ns } = nameOf(name!, scope);
    if (tag === 'page_break') {
      // The spec puts a page break in the root only: every element still
      // open in the page ends here (a page the model cut).
      const at = stack.map((n) => n.tag).lastIndexOf('doclang');
      stack.length = Math.max(1, at + 1);
      scopes.length = stack.length;
    }
    const node: Node = { tag, attrs, children: [], ...(ns !== undefined ? { ns } : {}) };
    top().children.push(node);
    if (!self && !VOID.has(tag) && stack.length < DOCLANG_MAX_DEPTH) {
      stack.push(node);
      scopes.push(scope);
    }
  }
  flush();
  return root;
}

const isNode = (c: Node | string): c is Node => typeof c !== 'string';

/** All the text of `n` (its parts left out), as written. */
function allText(n: Node): string {
  let out = '';
  for (const c of n.children) {
    if (!isNode(c)) out += c;
    else if (!PARTS.has(c.tag)) out += ` ${allText(c)} `;
  }
  return out;
}

const squeeze = (s: string) => s.replace(/\s+/g, ' ').trim();

/** The box of an element: its own `location` children, 4 values or 8. */
function boxOf(n: Node): DoclangItem['box'] {
  const v: number[] = [];
  for (const c of n.children) {
    if (!isNode(c) || c.tag !== 'location') continue;
    const x = Number(c.attrs.value);
    if (c.attrs.value === undefined || c.attrs.value === '' || !Number.isFinite(x)) return null;
    v.push(x);
  }
  if (v.length === 4) return [v[0]!, v[1]!, v[2]!, v[3]!];
  if (v.length === 8) {
    const xs = [v[0]!, v[2]!, v[4]!, v[6]!];
    const ys = [v[1]!, v[3]!, v[5]!, v[7]!];
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
  return null;
}

/** The class of an element: its `class`, with its `label` value after a
 *  `/` (a picture's `chart/bar_chart`; a code's language alone). */
function classOf(n: Node): string | null {
  const label = n.children.find((c): c is Node => isNode(c) && c.tag === 'label')?.attrs.value;
  const parts = [n.attrs.class, label].filter((x): x is string => !!x && x.trim() !== '');
  return parts.length > 0 ? parts.join('/') : null;
}

/** An element's `<thread thread_id>`, a whole number 1 or more; else null. */
function threadOf(n: Node): number | null {
  const t = n.children.find((c): c is Node => isNode(c) && c.tag === 'thread');
  const id = Number(t?.attrs.thread_id);
  return Number.isInteger(id) && id >= 1 ? id : null;
}

function levelOf(n: Node): number | null {
  const raw = n.attrs.level?.trim();
  const l = Number(raw);
  return raw ? (Number.isInteger(l) ? l : null) : null;
}

/** The layer an element sets: its own `<layer value>` (`body` with no
 *  value); with none, `furniture` for a page header or footer; else null,
 *  the layer of the element it is in. */
function layerOf(n: Node): string | null {
  const own = n.children.find((c): c is Node => isNode(c) && c.tag === 'layer');
  if (own) return own.attrs.value?.trim().toLowerCase() || 'body';
  return n.tag === 'page_header' || n.tag === 'page_footer' ? 'furniture' : null;
}

/** The layer whose lines are not in `body`. */
const FURNITURE = 'furniture';

/** All the text of an element (its parts left out), on one line. */
export function doclangText(n: Node): string {
  return squeeze(allText(n));
}

/** Read one DocLang answer into its items and its text. Never throws. */
export function doclangRead(src: string): DoclangRead {
  return doclangReadNodes(doclangTree(src).children);
}

/** Read a run of elements (an answer's, or one page of a file's) into its
 *  items and its text. Never throws. */
export function doclangReadNodes(nodes: readonly (Node | string)[]): DoclangRead {
  const items: DoclangItem[] = [];
  const lines: { text: string; layer: string }[] = [];
  let tables = 0;
  /** The layer of the element in hand (layerOf, held down the walk). */
  let layer = 'body';
  const line = (text: string) => {
    if (text !== '') lines.push({ text, layer });
  };
  const add = (it: Omit<DoclangItem, 'item' | 'layer'>, isLine = true) => {
    items.push({ item: items.length + 1, ...it, layer });
    if (isLine) line(it.text);
  };
  const plain = { level: null, class: null, table: null, row: null, col: null } as const;

  /** The children of a node that are items, walked in order. */
  const walk = (nodes: readonly (Node | string)[], depth: number, table: number | null) => {
    for (const c of nodes) {
      if (!isNode(c)) {
        // Text outside any element: kept as a text item.
        const t = squeeze(c);
        if (t) add({ ...plain, kind: 'text', text: t, box: null });
        continue;
      }
      element(c, depth, table);
    }
  };

  /** The text of `n` that is its own: its parts and its child items out. */
  const ownText = (n: Node): string => {
    let out = '';
    for (const c of n.children) {
      if (!isNode(c)) out += c;
      else if (INLINE.has(c.tag)) out += ` ${allText(c)} `;
    }
    return RAW_TEXT.has(n.tag) ? out.trim() : squeeze(out);
  };

  const element = (n: Node, depth: number, table: number | null) => {
    const own = PARTS.has(n.tag) ? null : layerOf(n);
    if (own === null) return elementIn(n, depth, table);
    const was = layer;
    layer = own;
    try {
      elementIn(n, depth, table);
    } finally {
      layer = was;
    }
  };

  const elementIn = (n: Node, depth: number, table: number | null) => {
    if (PARTS.has(n.tag)) return;
    if (n.tag === 'doclang') return walk(n.children, depth, table);
    if (INLINE.has(n.tag)) {
      const t = squeeze(allText(n));
      if (t) add({ ...plain, kind: 'text', text: t, box: null });
      return;
    }
    if (n.tag === 'list') return list(n, depth + 1);
    if (TABLES.has(n.tag)) return tableOf(n);
    if (CELLS.has(n.tag) || n.tag === 'nl' || n.tag === 'ldiv') {
      // A cell token or a list mark out of its place: kept as what it is.
      add({ ...plain, kind: n.tag, text: '', box: null });
      return;
    }
    add({
      kind: n.tag,
      level: levelOf(n),
      text: ownText(n),
      box: boxOf(n),
      class: classOf(n),
      table,
      row: null,
      col: null,
    });
    // Its child items after it (a picture's caption, a form's keys).
    walk(
      n.children.filter((c): c is Node => isNode(c) && !INLINE.has(c.tag)),
      depth,
      table,
    );
  };

  /** A list: one item a `<ldiv>`, its marker first; a list in an item is
   *  one level deeper. Content before the first `<ldiv>` is an item too. */
  const list = (n: Node, level: number) => {
    const box = boxOf(n);
    add({ ...plain, kind: 'list', level, text: '', box, class: n.attrs.class ?? null }, false);
    let marker = '';
    let markBox: DoclangItem['box'] = null;
    let parts: (Node | string)[] = [];
    let started = false;
    const close = () => {
      // Before the first `<ldiv>`: an item only when it holds something.
      if (!started && !parts.some((c) => isNode(c) || squeeze(c) !== '')) return;
      const nested = parts.filter((c): c is Node => isNode(c) && c.tag === 'list');
      const own = parts.filter((c) => !isNode(c) || (c.tag !== 'list' && !PARTS.has(c.tag)));
      const text = squeeze(`${marker} ${own.map((c) => (isNode(c) ? allText(c) : c)).join(' ')}`);
      const first = own.find(isNode);
      add({
        ...plain,
        kind: 'list_item',
        level,
        text,
        box: markBox ?? (first ? boxOf(first) : null),
        class: null,
      });
      for (const l of nested) list(l, level + 1);
    };
    for (const c of n.children) {
      if (isNode(c) && c.tag === 'ldiv') {
        close();
        started = true;
        const m = c.children.find((x): x is Node => isNode(x) && x.tag === 'marker');
        marker = m ? squeeze(allText(m)) : '';
        markBox = boxOf(c);
        // The text in the `<ldiv>` past its marker is the item's too.
        parts = c.children.filter(
          (x) => !isNode(x) || (x.tag !== 'marker' && x.tag !== 'checkbox' && !PARTS.has(x.tag)),
        );
        // A checkbox in the marker is an item of its own.
        for (const box of m?.children.filter((x): x is Node => isNode(x) && x.tag === 'checkbox') ??
          []) {
          add({ ...plain, kind: 'checkbox', text: '', box: boxOf(box), class: classOf(box) });
        }
        continue;
      }
      if (isNode(c) && PARTS.has(c.tag)) continue;
      parts.push(c);
    }
    close();
  };

  /** A table: the table item (its text the rows), its caption and other
   *  head elements, then one item a cell token. */
  const tableOf = (n: Node) => {
    tables += 1;
    const no = tables;
    type Cell = { token: string; row: number; col: number; parts: (Node | string)[] };
    const cells: Cell[] = [];
    const head: Node[] = [];
    let row = 1;
    let col = 0;
    let open: Cell | null = null;
    for (const c of n.children) {
      if (isNode(c) && CELLS.has(c.tag)) {
        col += 1;
        open = { token: c.tag, row, col, parts: [] };
        cells.push(open);
        continue;
      }
      if (isNode(c) && c.tag === 'nl') {
        open = null;
        row += 1;
        col = 0;
        continue;
      }
      if (isNode(c) && PARTS.has(c.tag)) continue;
      if (open) open.parts.push(c);
      else if (isNode(c)) head.push(c);
      else if (squeeze(c)) head.push({ tag: 'text', attrs: {}, children: [c] });
    }
    const textOf = (cell: Cell) =>
      squeeze(cell.parts.map((c) => (isNode(c) ? allText(c) : c)).join(' '));
    const rows = new Map<number, string[]>();
    for (const cell of cells) {
      const row = rows.get(cell.row);
      if (row) row.push(textOf(cell));
      else rows.set(cell.row, [textOf(cell)]);
    }
    const text = [...rows.values()]
      .filter((r) => r.some((t) => t !== ''))
      .map((r) => r.join(' | '))
      .join('\n');
    // The caption (and any head element) reads before the rows in the text.
    const thread = threadOf(n);
    add(
      {
        ...plain,
        kind: n.tag,
        text,
        box: boxOf(n),
        class: classOf(n),
        table: no,
        ...(thread !== null ? { thread } : {}),
      },
      false,
    );
    for (const h of head) element(h, 0, no);
    line(text);
    for (const cell of cells) {
      add(
        {
          ...plain,
          kind: 'cell',
          text: textOf(cell),
          box: null,
          class: cell.token,
          table: no,
          row: cell.row,
          col: cell.col,
        },
        false,
      );
    }
  };

  walk(nodes, 0, null);
  return {
    items,
    text: lines.map((l) => l.text).join('\n'),
    body: lines
      .filter((l) => l.layer !== FURNITURE)
      .map((l) => l.text)
      .join('\n'),
  };
}

// ─── a whole file ──────────────────────────────────────────────────────

/** One page of a DocLang file: its elements and what they read as. */
export type DoclangPage = { page: number; nodes: (Node | string)[]; read: DoclangRead };

/** A DocLang file, read: its pages in order (a blank page has no item), and
 *  what its root says. */
export type DoclangFile = {
  pages: DoclangPage[];
  /** The root's `version`, or null (the model writes none). */
  version: string | null;
  /** The root is in the DocLang namespace (a valid file; the model leaves
   *  it out). */
  namespaced: boolean;
};

/** Read a whole DocLang file (a `.dclg`) by page: one tree, split at each
 *  `<page_break/>` of the root (a page break closes every element open in
 *  its page, doclangTree). Text outside the root is read as part of the
 *  page it sits by. `<head>` gives no item. Never throws. `markup` false:
 *  a model's answer (comments and `<?` are text), as the writer reads one. */
export function doclangPages(src: string, markup = true): DoclangFile {
  const tree = doclangTree(src, markup);
  let version: string | null = null;
  let namespaced = false;
  // The elements that hold a root at any depth (one pass of the tree).
  const holders = new Set<Node>();
  const mark = (n: Node): boolean => {
    let has = false;
    for (const k of n.children) if (isNode(k) && (mark(k) || k.tag === 'doclang')) has = true;
    if (has) holders.add(n);
    return has;
  };
  mark(tree);
  const flat: (Node | string)[] = [];
  // The root's children, and those of a root in a root (a second `<doclang>`
  // not closed) or in an element that wraps it: the page breaks are there.
  const walk = (kids: readonly (Node | string)[]) => {
    for (const c of kids) {
      if (isNode(c) && c.tag === 'doclang') {
        version ??= c.attrs.version?.trim() || null;
        namespaced ||= isDoclangNs(c.ns);
        walk(c.children);
      } else if (isNode(c) && holders.has(c)) {
        walk(c.children);
      } else flat.push(c);
    }
  };
  walk(tree.children);
  const parts: (Node | string)[][] = [[]];
  for (const c of flat) {
    if (isNode(c) && c.tag === 'page_break') parts.push([]);
    else parts[parts.length - 1]!.push(c);
  }
  return {
    pages: parts.map((nodes, i) => ({ page: i + 1, nodes, read: doclangReadNodes(nodes) })),
    version,
    namespaced,
  };
}

// ─── our own data: <custom> in DOCLANG_MANTLE_NS ──────────────────────────

/**
 * Our data in a DocLang file, the one shape (docs/pipelines.md, "The
 * DocLang file reader"). The writer puts it in a `<custom>` element (the
 * spec allows one in the head of any element: a `<group>` that holds only
 * it is fine), each entry an empty element in DOCLANG_MANTLE_NS with its
 * values as attributes (doclangCustomXml). The reader takes it from any
 * `<custom>` of a page, but `<head>` (doclangCustomOf):
 *  - `tag`: a tag, line number or other code read on a drawing page: a row
 *    of the tab Tags (Page, Tag, Type, Region);
 *  - `title`: one field of a drawing's title block: a row of the tab Title
 *    block (Page, Field, Value);
 *  - `form`: in the `<custom>` of a `<field_item>` only, the kind of that
 *    form field (text, date, number, check, choice, signature) and how sure
 *    the read was: its Kind and Sure in the tab Form fields.
 * An entry with no `value` (tag) or no `name` (title) is no entry; an
 * element of another name or namespace is left out.
 */
export type DoclangCustom =
  | { el: 'tag'; value: string; type?: string; region?: string }
  | { el: 'title'; name: string; value?: string }
  | { el: 'form'; kind?: string; sure?: string };

/** The attributes of each entry, in the order they are written. */
const CUSTOM_ATTRS = {
  tag: ['value', 'type', 'region'],
  title: ['name', 'value'],
  form: ['kind', 'sure'],
} as const satisfies Record<DoclangCustom['el'], readonly string[]>;
/** The prefix the writer gives our namespace. A reader goes by the
 *  namespace, never the prefix. */
const MANTLE_PREFIX = 'mantle';

// ─── the tree as XML (the writer, ./doclang-write.ts) ─────────────────────

/** An XML name with at most one prefix. */
const XML_NAME = /^[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?$/;

/** Text as XML content: escaped, with no character XML 1.0 has no place
 *  for. */
export function xmlText(v: string): string {
  return (
    v
      // eslint-disable-next-line no-control-regex -- XML 1.0 has no place for these
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
  );
}

/**
 * Elements of a tree (doclangTree) as well-formed XML: what the parser read,
 * written again, so a file read gives the same items. Text and values are
 * escaped; a tag of the DocLang namespace has no prefix (it is the file's
 * default namespace); a prefix is declared on the element that needs it
 * (`xmlns:p`, from the element's namespace), and a prefix with no namespace
 * becomes part of the name (`p_name`). An attribute with a prefix other than
 * `xml` is left out (its namespace may not be declared). An element with no
 * child is written empty (`<nl/>`). Never throws.
 */
export function doclangXml(
  nodes: readonly (Node | string)[],
  declared: ReadonlySet<string> = new Set(),
): string {
  let out = '';
  for (const c of nodes) {
    if (!isNode(c)) {
      out += xmlText(c);
      continue;
    }
    let tag = c.tag;
    const colon = tag.indexOf(':');
    const decl = new Set(declared);
    const attrs: string[] = [];
    if (colon > 0) {
      const prefix = tag.slice(0, colon);
      if (!c.ns) tag = tag.replace(':', '_');
      else if (!decl.has(prefix)) {
        attrs.push(` xmlns:${prefix}="${attrValue(c.ns)}"`);
        decl.add(prefix);
      }
    }
    if (!XML_NAME.test(tag)) continue;
    for (const [k, v] of Object.entries(c.attrs)) {
      if (!XML_NAME.test(k)) continue;
      const kc = k.indexOf(':');
      const kp = kc > 0 ? k.slice(0, kc) : '';
      // A default namespace of DocLang is the file's own; another stays,
      // and so does a prefix declared here.
      if (k === 'xmlns' && (v === '' || isDoclangNs(v))) continue;
      if (kp === 'xmlns') decl.add(k.slice(kc + 1));
      else if (kp !== '' && kp !== 'xml') continue;
      if (attrs.some((a) => a.startsWith(` ${k}=`))) continue;
      attrs.push(` ${k}="${attrValue(v)}"`);
    }
    const inner = doclangXml(c.children, decl);
    out += inner ? `<${tag}${attrs.join('')}>${inner}</${tag}>` : `<${tag}${attrs.join('')}/>`;
  }
  return out;
}

/** A value as an XML attribute: escaped, with no character XML 1.0 has no
 *  place for. */
function attrValue(v: string): string {
  return (
    v
      // eslint-disable-next-line no-control-regex -- XML 1.0 has no place for these
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
  );
}

/** The `<custom>` element of these entries, as the writer puts it in a
 *  file ('' for none). */
export function doclangCustomXml(entries: readonly DoclangCustom[]): string {
  if (entries.length === 0) return '';
  const inner = entries
    .map((e) => {
      const values = e as Readonly<Record<string, string | undefined>>;
      const attrs = CUSTOM_ATTRS[e.el]
        .filter((a) => values[a] !== undefined)
        .map((a) => ` ${a}="${attrValue(values[a]!)}"`)
        .join('');
      return `<${MANTLE_PREFIX}:${e.el}${attrs}/>`;
    })
    .join('');
  return `<custom xmlns:${MANTLE_PREFIX}="${DOCLANG_MANTLE_NS}">${inner}</custom>`;
}

/** The entries of one `<custom>` element (see DoclangCustom). */
export function doclangCustomOf(custom: Node): DoclangCustom[] {
  const out: DoclangCustom[] = [];
  for (const c of custom.children) {
    if (!isNode(c) || c.ns !== DOCLANG_MANTLE_NS) continue;
    const el = c.tag.slice(c.tag.indexOf(':') + 1);
    const a = (k: string) => {
      const v = c.attrs[k]?.trim();
      return v ? v : undefined;
    };
    const keep = <T extends object>(o: T) =>
      Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
    if (el === 'tag' && a('value')) {
      out.push(keep({ el: 'tag', value: a('value')!, type: a('type'), region: a('region') }));
    } else if (el === 'title' && a('name')) {
      out.push(keep({ el: 'title', name: a('name')!, value: a('value') }));
    } else if (el === 'form') {
      out.push(keep({ el: 'form', kind: a('kind'), sure: a('sure') }));
    }
  }
  return out;
}
