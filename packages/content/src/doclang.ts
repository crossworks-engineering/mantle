/**
 * DocLang to rows (docs/pipelines.md, "The DocLang Agent"): pure, no I/O, no
 * dependency. DocLang is the XML markup IBM Granite Docling V2 writes for
 * one page (spec 0.11, doclang.ai): elements in reading order, each with an
 * optional box of `<location value="N"/>` elements on a 512 grid from the
 * top left, tables in OTSL cell tokens.
 *
 * The answer is the model's, so it may be cut or not well formed. The read
 * is forgiving: a tag that is not closed is closed at the end, a close tag
 * with no open one is left out, a `<|special|>` token is no text, and text
 * outside any element is still text. The raw answer is always kept by the
 * caller (the tab DocLang), so a better parse later costs no model call.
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
 *    what follows its token.
 * An element this file does not know is an item too, by its tag: nothing
 * the model wrote is left out.
 */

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
};

export type DoclangRead = {
  items: DoclangItem[];
  /** The page's text in reading order, one line an item (a table as its
   *  rows); no cell twice. */
  text: string;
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

type Node = { tag: string; attrs: Record<string, string>; children: (Node | string)[] };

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
const TAG = /<(\/?)([A-Za-z_][\w.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y;
const ATTR = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
/** A model's special token: `<|end_of_text|>`. No text. */
const SPECIAL = /<\|[^<>|]{0,64}\|>/y;

/** The tree of a DocLang answer, forgiving (see the file's head). */
export function doclangTree(src: string): Node {
  const root: Node = { tag: '#root', attrs: {}, children: [] };
  const stack: Node[] = [root];
  const top = () => stack[stack.length - 1]!;
  let text = '';
  const flush = () => {
    if (text) top().children.push(decode(text));
    text = '';
  };
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt < 0) {
      text += src.slice(i);
      break;
    }
    text += src.slice(i, lt);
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
    const tag = name!.toLowerCase();
    i = lt + whole.length;
    if (close) {
      // Close the nearest open element of this tag, and every one inside
      // it; a close with no open element of its tag is left out.
      const at = stack.map((n) => n.tag).lastIndexOf(tag);
      if (at > 0) stack.length = at;
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const a of (attrText ?? '').matchAll(ATTR)) {
      attrs[a[1]!.toLowerCase()] = decode(a[2] ?? a[3] ?? '');
    }
    const node: Node = { tag, attrs, children: [] };
    top().children.push(node);
    if (!self && !VOID.has(tag) && stack.length < DOCLANG_MAX_DEPTH) stack.push(node);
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

function levelOf(n: Node): number | null {
  const raw = n.attrs.level?.trim();
  const l = Number(raw);
  return raw ? (Number.isInteger(l) ? l : null) : null;
}

/** Read one DocLang answer into its items and its text. Never throws. */
export function doclangRead(src: string): DoclangRead {
  const items: DoclangItem[] = [];
  const lines: string[] = [];
  let tables = 0;
  const add = (it: Omit<DoclangItem, 'item'>, line = true) => {
    items.push({ item: items.length + 1, ...it });
    if (line && it.text !== '') lines.push(it.text);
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
    add({ ...plain, kind: n.tag, text, box: boxOf(n), class: classOf(n), table: no }, false);
    for (const h of head) element(h, 0, no);
    if (text !== '') lines.push(text);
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

  walk(doclangTree(src).children, 0, null);
  return { items, text: lines.join('\n') };
}
