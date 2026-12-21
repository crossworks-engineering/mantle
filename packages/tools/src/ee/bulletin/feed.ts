/**
 * The Bulletin board: cards read from the bulletin feed table on a source
 * box, through its public share link (docs/bulletin.md).
 *
 * Reads only. The feed's rows come from `/s/<token>/rows` (the published
 * table, as any holder of the link reads it), each item's kind and text from
 * its own `/s/<token>/view`. Nothing is stored: a short cache in this process
 * holds the board, so a source box that is down costs one slow read every
 * half minute, and the board shows a notice. Nothing else on this box reads
 * the source box.
 */
import { egressFetch } from '@mantle/std/egress';

import { cleanPageHtml } from './clean-html';
import { absoluteUrl, parseShareLink, type ShareLink } from './link';

export type BulletinKind = 'page' | 'present' | 'link';

export type BulletinCard = {
  /** The feed row's id: the key of GET /api/bulletin/items/<id>. */
  id: string;
  title: string;
  /** The Type column: News, Training, Update, Presentation, or any word. */
  type: string | null;
  /** The Date column as the table stores it (an ISO date). */
  date: string | null;
  summary: string | null;
  /** A picture's absolute URL on the source box (or anywhere https). */
  cover: string | null;
  pinned: boolean;
  /** `page`: read in the app. `present`, `link`: open `url` in a new tab. */
  kind: BulletinKind;
  /** The item's public link. */
  url: string;
};

export type BulletinBoard =
  | { state: 'unset' }
  | { state: 'down'; source: string; reason: string }
  | { state: 'ok'; source: string; cards: BulletinCard[] };

export type BulletinPage = {
  kind: 'page';
  id: string;
  title: string;
  icon: string | null;
  width: 'narrow' | 'wide';
  /** Cleaned HTML (clean-html.ts), safe to show as it is. */
  html: string;
  toc: unknown[];
  text: string;
  url: string;
};

/** The most cards a board shows: the pinned, then the newest. */
export const BULLETIN_MAX_CARDS = 60;
/** The most rows read from the feed (the share rows route's own cap). */
const FEED_ROWS = 500;
const BOARD_TTL_MS = 2 * 60_000;
const DOWN_TTL_MS = 30_000;
const ITEM_TTL_MS = 10 * 60_000;
const ITEM_MISS_TTL_MS = 60_000;
const ITEM_CACHE_MAX = 300;
const FETCH_TIMEOUT_MS = 8_000;
const FETCH_MAX_BYTES = 8 * 1024 * 1024;
const SUMMARY_CHARS = 240;
const ITEM_READS_AT_ONCE = 4;

type Fetcher = (url: string) => Promise<Response>;

const defaultFetch: Fetcher = (url) =>
  egressFetch(
    url,
    { headers: { accept: 'application/json' } },
    {
      timeoutMs: FETCH_TIMEOUT_MS,
      maxBytes: FETCH_MAX_BYTES,
      redirect: 'error',
      // The source box is the Admin's own choice, as a linked brain is: it
      // may sit on a private or tailnet address. Metadata stays refused.
      allowLan: true,
    },
  );

let fetcher: Fetcher = defaultFetch;

type Cached<T> = { until: number; value: Promise<T> };
const boards = new Map<string, Cached<BulletinBoard>>();
const items = new Map<string, Cached<ItemView | null>>();

/** Test seam: replace the network read (undefined: the real one), and
 *  forget every cached board and item. */
export function __setBulletinFetchForTests(f?: Fetcher): void {
  fetcher = f ?? defaultFetch;
  forgetBulletinCache();
}

/** Forget every cached board and item (a new feed link was set). */
export function forgetBulletinCache(): void {
  boards.clear();
  items.clear();
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetcher(url);
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json();
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const str = (v: unknown): string | null => {
  if (typeof v === 'string') return v.trim() === '' ? null : v.trim();
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (Array.isArray(v)) return v.length ? v.map(String).join(', ') : null;
  return null;
};

const truthy = (v: unknown): boolean =>
  v === true ||
  (typeof v === 'string' &&
    ['true', 'yes', 'y', '1', 'x', 'pinned'].includes(v.trim().toLowerCase()));

function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const at = text.lastIndexOf(' ', max);
  return `${text.slice(0, at > max / 2 ? at : max).trimEnd()}...`;
}

// ---------------------------------------------------------------------------
// The feed table
// ---------------------------------------------------------------------------

/** The columns the board reads, found by name (any case). */
const COLUMNS = ['title', 'link', 'type', 'summary', 'date', 'cover', 'pinned'] as const;
type ColumnName = (typeof COLUMNS)[number];

export function feedColumns(
  columns: ReadonlyArray<{ id: string; name: string }>,
): Partial<Record<ColumnName, string>> {
  const out: Partial<Record<ColumnName, string>> = {};
  for (const c of columns) {
    const name = c.name.trim().toLowerCase() as ColumnName;
    if ((COLUMNS as readonly string[]).includes(name) && !out[name]) out[name] = c.id;
  }
  return out;
}

type Draft = Omit<BulletinCard, 'kind'> & { share: ShareLink | null };

/** The feed's rows as cards, before each item is read: a row with no link
 *  of http(s) is left out, and so is a row with neither title nor link. */
export function draftCards(
  rows: ReadonlyArray<{ id: string; cells: Record<string, unknown> }>,
  cols: Partial<Record<ColumnName, string>>,
  origin: string,
): Draft[] {
  const cell = (row: { cells: Record<string, unknown> }, c: ColumnName) =>
    cols[c] === undefined ? undefined : row.cells[cols[c] as string];
  const out: Draft[] = [];
  for (const row of rows) {
    const url = absoluteUrl(cell(row, 'link'), origin);
    if (!url) continue;
    const share = parseShareLink(url);
    out.push({
      id: String(row.id),
      title: str(cell(row, 'title')) ?? '',
      type: str(cell(row, 'type')),
      date: str(cell(row, 'date')),
      summary: str(cell(row, 'summary')),
      cover: absoluteUrl(cell(row, 'cover'), origin),
      pinned: truthy(cell(row, 'pinned')),
      url: share?.url ?? url,
      // Only an item on the source box is read: the board reaches no other.
      share: share && share.origin === origin ? share : null,
    });
  }
  // Pinned first, then the newest date, then the title.
  out.sort(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      (b.date ?? '').localeCompare(a.date ?? '') ||
      a.title.localeCompare(b.title),
  );
  return out.slice(0, BULLETIN_MAX_CARDS);
}

// ---------------------------------------------------------------------------
// One item
// ---------------------------------------------------------------------------

type ItemView =
  | (Omit<BulletinPage, 'id' | 'url'> & { image: string | null })
  | { kind: 'present'; title: string }
  | { kind: 'other'; title: string };

async function readItem(share: ShareLink): Promise<ItemView | null> {
  const body = await getJson(`${share.origin}/s/${share.token}/view`);
  const view = isRecord(body) ? body.view : null;
  if (!isRecord(view)) return null;
  const title = str(view.title) ?? '';
  if (view.kind === 'present') return { kind: 'present', title };
  if (view.kind !== 'page' || typeof view.html !== 'string') return { kind: 'other', title };
  const page = await cleanPageHtml(view.html, share.origin);
  return {
    kind: 'page',
    title,
    icon: str(view.icon),
    width: view.width === 'wide' ? 'wide' : 'narrow',
    html: page.html,
    toc: Array.isArray(view.toc) ? view.toc : [],
    text: page.text,
    image: page.image,
  };
}

/** An item's view, cached: null when the source does not serve it. */
function itemView(share: ShareLink): Promise<ItemView | null> {
  const now = Date.now();
  const hit = items.get(share.url);
  if (hit && hit.until > now) return hit.value;
  const value = readItem(share).catch(() => null);
  const entry: Cached<ItemView | null> = { until: now + ITEM_TTL_MS, value };
  items.set(share.url, entry);
  void value.then((v) => {
    if (v === null) entry.until = Date.now() + ITEM_MISS_TTL_MS;
  });
  while (items.size > ITEM_CACHE_MAX) {
    const oldest = items.keys().next().value;
    if (oldest === undefined) break;
    items.delete(oldest);
  }
  return value;
}

async function inBatches<T, R>(list: readonly T[], size: number, fn: (t: T) => Promise<R>) {
  const out: R[] = [];
  for (let i = 0; i < list.length; i += size) {
    out.push(...(await Promise.all(list.slice(i, i + size).map(fn))));
  }
  return out;
}

async function finishCard(d: Draft): Promise<BulletinCard> {
  const { share, ...card } = d;
  if (!share) return { ...card, title: card.title || card.url, kind: 'link' };
  const view = await itemView(share);
  if (!view) return { ...card, title: card.title || card.url, kind: 'link' };
  const title = card.title || view.title || card.url;
  if (view.kind === 'page') {
    return {
      ...card,
      title,
      kind: 'page',
      summary: card.summary ?? (view.text ? cut(view.text, SUMMARY_CHARS) : null),
      cover: card.cover ?? view.image,
    };
  }
  return { ...card, title, kind: view.kind === 'present' ? 'present' : 'link' };
}

// ---------------------------------------------------------------------------
// The board
// ---------------------------------------------------------------------------

async function readBoard(feed: ShareLink): Promise<BulletinBoard> {
  const source = feed.origin;
  let tableView: unknown;
  try {
    tableView = await getJson(`${feed.origin}/s/${feed.token}/view`);
  } catch {
    return { state: 'down', source, reason: 'The source box did not answer.' };
  }
  const view = isRecord(tableView) ? tableView.view : null;
  const tab =
    isRecord(view) && view.kind === 'table' && Array.isArray(view.tabs) ? view.tabs[0] : null;
  if (!isRecord(tab) || !Array.isArray(tab.columns) || typeof tab.id !== 'string') {
    return { state: 'down', source, reason: 'The feed link is not a shared table.' };
  }
  const cols = feedColumns(
    tab.columns.filter(
      (c): c is { id: string; name: string } =>
        isRecord(c) && typeof c.id === 'string' && typeof c.name === 'string',
    ),
  );
  if (!cols.link) return { state: 'down', source, reason: 'The feed table has no Link column.' };
  let rows: unknown;
  try {
    const q = new URLSearchParams({ tab: tab.id, limit: String(FEED_ROWS) });
    rows = await getJson(`${feed.origin}/s/${feed.token}/rows?${q}`);
  } catch {
    return { state: 'down', source, reason: 'The source box did not send the feed rows.' };
  }
  const list = isRecord(rows) && Array.isArray(rows.rows) ? rows.rows : [];
  const drafts = draftCards(
    list.filter(
      (r): r is { id: string; cells: Record<string, unknown> } =>
        isRecord(r) && (typeof r.id === 'string' || typeof r.id === 'number') && isRecord(r.cells),
    ),
    cols,
    feed.origin,
  );
  return { state: 'ok', source, cards: await inBatches(drafts, ITEM_READS_AT_ONCE, finishCard) };
}

/** The board of the feed link `feed` (null: none set), cached. */
export function bulletinBoard(feed: string | null): Promise<BulletinBoard> {
  const link = parseShareLink(feed);
  if (!link) return Promise.resolve({ state: 'unset' });
  const now = Date.now();
  const hit = boards.get(link.url);
  if (hit && hit.until > now) return hit.value;
  const value = readBoard(link).catch((): BulletinBoard => ({
    state: 'down',
    source: link.origin,
    reason: 'The feed could not be read.',
  }));
  const entry: Cached<BulletinBoard> = { until: now + BOARD_TTL_MS, value };
  boards.set(link.url, entry);
  void value.then((b) => {
    if (b.state !== 'ok') entry.until = Date.now() + DOWN_TTL_MS;
  });
  return value;
}

/** One card of the board and, for a page, its cleaned page. Null when the
 *  board has no card of that id. */
export async function bulletinItem(
  feed: string | null,
  id: string,
): Promise<{ card: BulletinCard; page: BulletinPage | null } | null> {
  const board = await bulletinBoard(feed);
  if (board.state !== 'ok') return null;
  const card = board.cards.find((c) => c.id === id);
  if (!card) return null;
  if (card.kind !== 'page') return { card, page: null };
  const share = parseShareLink(card.url);
  const view = share ? await itemView(share) : null;
  if (!view || view.kind !== 'page') return { card, page: null };
  const { image: _image, ...page } = view;
  return { card, page: { ...page, id: card.id, title: card.title, url: card.url } };
}
