/**
 * A workspace's Bulletin (docs/bulletin.md): the front page its Moderators
 * make of the pages, notes, files and presents it holds.
 *
 * One column of the workspace's row keeps it (migration 0420): the settings,
 * and a card for each item with the item's id. The title, the summary and
 * the picture are read from the item itself, in the reader's own scope and
 * only while the workspace holds the item, so a card shows nobody an item
 * they could not open, and an item taken off the workspace leaves the board.
 *
 * A linked box reads the same board over MCP as any user of the workspace
 * (docs/federation.md, "Shared workspaces"); a box is never a Moderator, so
 * it hears no draft and no settings.
 */
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import {
  advisoryXactLock,
  db,
  heldBySql,
  liveWorkspace,
  nodes,
  pages,
  workspaces,
} from '@mantle/db';
import { markdownPreview } from '@mantle/content-core/markdown-to-text';
import { currentWorkspaceScope } from '@mantle/db/viewer';
import { InputError, UUID_RE } from '@mantle/std';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** What a card may be called. A short list, so a board reads as one. */
export const BULLETIN_LABELS = [
  'News',
  'Training',
  'Update',
  'Presentation',
  'Procedure',
  'Lesson',
] as const;
export type BulletinLabel = (typeof BULLETIN_LABELS)[number];

/** The items a card may name. */
export const BULLETIN_KINDS = ['page', 'note', 'file', 'present'] as const;
export type BulletinKind = (typeof BULLETIN_KINDS)[number];

/** How long a card stays, in days; 0: until it is taken off. */
export const BULLETIN_DAYS = [30, 90, 365, 0] as const;

/** The most cards a board shows. A full board takes no other card. */
export const BULLETIN_MAX = 60;
/** How much of an item's body is looked through for a picture. */
const BODY_CHARS = 200_000;
const SUMMARY_CHARS = 280;

export type BulletinSettings = {
  /** Off, only a Moderator sees the board. */
  on: boolean;
  /** '' is the workspace's own name. */
  title: string;
  intro: string;
  /** The labels left off the board. */
  hidden: BulletinLabel[];
  order: 'pinned' | 'newest';
  /** The item that leads; null: the first of the order. */
  lead: string | null;
  days: (typeof BULLETIN_DAYS)[number];
};

type StoredCard = {
  /** The item. */
  id: string;
  label: BulletinLabel | null;
  /** The card's own words; '' takes the item's summary. */
  summary: string;
  pinned: boolean;
  /** Only a Moderator sees it. */
  draft: boolean;
  /** When it was put up (ISO): the date the order and `days` go by. */
  at: string;
};
type Stored = BulletinSettings & { cards: StoredCard[] };

export type BulletinCard = StoredCard & {
  kind: BulletinKind;
  title: string;
  /** A picture: an image file the workspace holds too. */
  cover: string | null;
  /** The file's type, for a file. */
  mime: string | null;
};

export type BulletinBoard = {
  workspace: { id: string; name: string };
  /** False: no board to show (none made yet, off, or nothing on it). */
  on: boolean;
  title: string;
  intro: string;
  moderator: boolean;
  /** The lead first, then in order. */
  cards: BulletinCard[];
  /** A Moderator's: the settings as kept. */
  settings?: BulletinSettings;
};

/** A workspace whose board this login may open, for the picker. */
export type BulletinEntry = {
  id: string;
  name: string;
  on: boolean;
  moderator: boolean;
  /** How many cards this login sees on it. */
  cards: number;
};

/** A board nobody has turned on yet. */
const NEW: Stored = {
  on: false,
  title: '',
  intro: '',
  hidden: [],
  order: 'pinned',
  lead: null,
  days: 0,
  cards: [],
};

/** The column as a board: what is missing takes its default. */
const storedOf = (v: Record<string, unknown> | null): Stored => ({ ...NEW, ...v }) as Stored;

/** The workspaces of the scope, with their column. */
async function scopeBoards(ownerId: string, only?: string) {
  const scope = currentWorkspaceScope();
  if (!scope || scope.ws.length === 0) return [];
  const mod = new Set(scope.modWs);
  const rows = await db
    .select({ id: workspaces.id, name: workspaces.name, bulletin: workspaces.bulletin })
    .from(workspaces)
    .where(
      and(
        eq(workspaces.ownerId, ownerId),
        inArray(workspaces.id, only ? scope.ws.filter((w) => w === only) : [...scope.ws]),
        liveWorkspace(),
      ),
    )
    .orderBy(asc(workspaces.name));
  return rows.map((r) => ({ ...r, moderator: mod.has(r.id) }));
}

/** The boards this login may open: every one that is on, and one for each
 *  workspace it moderates. */
export async function bulletinList(ownerId: string, now = new Date()): Promise<BulletinEntry[]> {
  const boards = (await scopeBoards(ownerId))
    .map((w) => ({ ...w, stored: storedOf(w.bulletin) }))
    .map((w) => ({ ...w, on: w.bulletin !== null && w.stored.on }))
    .filter((w) => w.on || w.moderator);
  return Promise.all(
    boards.map(async ({ id, name, on, moderator, stored }) => {
      const items = await itemsOf(id, shownCards(stored, moderator, now));
      return { id, name, on, moderator, cards: items.length };
    }),
  );
}

/** One workspace's board, as this login sees it. Null: not one of its
 *  workspaces. */
export async function bulletinBoard(
  ownerId: string,
  workspaceId: string,
  now = new Date(),
): Promise<BulletinBoard | null> {
  const [w] = await scopeBoards(ownerId, workspaceId.toLowerCase());
  if (!w) return null;
  const s = storedOf(w.bulletin);
  const { cards: _kept, ...settings } = s;
  const seen = w.moderator || s.on;
  const cards = seen ? await dressed(w.id, shownCards(s, w.moderator, now)) : [];
  return {
    workspace: { id: w.id, name: w.name },
    on: w.bulletin !== null && s.on,
    title: seen ? s.title : '',
    intro: seen ? s.intro : '',
    moderator: w.moderator,
    cards: leadFirst(cards, s.lead),
    ...(w.moderator ? { settings } : {}),
  };
}

/** The cards that are not too old for the board. */
function staying(s: Stored, now: Date): StoredCard[] {
  const oldest = s.days === 0 ? '' : new Date(now.getTime() - s.days * 86_400_000).toISOString();
  return s.cards.filter((c) => c.pinned || c.id === s.lead || c.at >= oldest);
}

/** The cards a reader may see, in the board's order. */
export function shownCards(s: Stored, moderator: boolean, now: Date): StoredCard[] {
  return staying(s, now)
    .filter((c) => moderator || !c.draft)
    .filter((c) => c.label === null || !s.hidden.includes(c.label))
    .sort(
      (a, b) =>
        (s.order === 'pinned' ? Number(b.pinned) - Number(a.pinned) : 0) ||
        b.at.localeCompare(a.at) ||
        a.id.localeCompare(b.id),
    );
}

function leadFirst(cards: BulletinCard[], lead: string | null): BulletinCard[] {
  const at = cards.findIndex((c) => c.id === lead);
  return at > 0 ? [cards[at]!, ...cards.slice(0, at), ...cards.slice(at + 1)] : cards;
}

/** An item the workspace holds, read in the caller's scope. */
const heldBy = (ws: string) => heldBySql(undefined, sql`${ws}::uuid`);

/** Which of the cards have an item to show: one the workspace still holds. */
const cardItems = (ws: string, cards: StoredCard[]) =>
  and(
    inArray(
      nodes.id,
      cards.map((c) => c.id),
    ),
    inArray(nodes.type, [...BULLETIN_KINDS]),
    heldBy(ws),
  );

/** Their ids alone, for a count: no body and no picture is read. */
async function itemsOf(ws: string, cards: StoredCard[]): Promise<{ id: string }[]> {
  if (cards.length === 0) return [];
  return db.select({ id: nodes.id }).from(nodes).where(cardItems(ws, cards));
}

/** Pictures a page or a note names, in its order: their stored path, or a
 *  note's `media:` reference. */
const PICTURE = '(?:/api/files/files/|media:)([0-9a-f-]{36})';

/** The cards with what their items say today; one whose item is gone, or
 *  that the workspace no longer holds, is left out. */
async function dressed(
  ws: string,
  cards: StoredCard[],
  on: Pick<Tx, 'select'> = db,
): Promise<BulletinCard[]> {
  if (cards.length === 0) return [];
  const body = sql`left(coalesce(${pages.doc}::text, ${nodes.data}->>'content', ''), ${BODY_CHARS}::int)`;
  const rows = await on
    .select({
      id: nodes.id,
      kind: nodes.type,
      title: nodes.title,
      summary: sql<string | null>`${nodes.data}->>'summary'`,
      text: sql<string | null>`left(coalesce(${pages.docText}, ${nodes.data}->>'content'), 1000)`,
      mime: sql<string | null>`${nodes.data}->>'mime_type'`,
      pictures: sql<string[]>`array(
        select m[1] from regexp_matches(${body}, ${PICTURE}, 'g') as m limit 5)`,
    })
    .from(nodes)
    .leftJoin(pages, eq(pages.nodeId, nodes.id))
    .where(cardItems(ws, cards));
  const items = new Map(rows.map((r) => [r.id, r]));
  const isImage = (mime: string | null) => !!mime && mime.startsWith('image/');
  const named = [...new Set(rows.flatMap((r) => r.pictures))].filter((id) => UUID_RE.test(id));
  const pictures = new Set(
    named.length === 0
      ? []
      : (
          await on
            .select({ id: nodes.id })
            .from(nodes)
            .where(
              and(
                inArray(nodes.id, named),
                eq(nodes.type, 'file'),
                sql`${nodes.data}->>'mime_type' like 'image/%'`,
                heldBy(ws),
              ),
            )
        ).map((r) => r.id),
  );
  return cards.flatMap((c) => {
    const item = items.get(c.id);
    if (!item) return [];
    return {
      ...c,
      kind: item.kind as BulletinKind,
      title: item.title,
      summary: c.summary || firstWords(item.summary || item.text),
      cover: isImage(item.mime) ? item.id : (item.pictures.find((p) => pictures.has(p)) ?? null),
      mime: item.kind === 'file' ? item.mime : null,
    };
  });
}

/** The first words of an item, for a card that has no summary: plain text,
 *  with no picture and no mark of an embedded item. */
const firstWords = (text: string | null) =>
  markdownPreview(
    (text ?? '').replace(/!\[[^\]]*\]\([^)]*\)|\[embedded \w+\]/g, ' '),
    SUMMARY_CHARS,
  );

/** What a change may name: any of the settings, and one card. */
export type BulletinChange = Partial<BulletinSettings> & {
  card?: {
    id: string;
    remove?: boolean;
  } & Partial<Pick<StoredCard, 'label' | 'summary' | 'pinned' | 'draft'>>;
};

/** Change a workspace's board. It stays off until `on` says so. The Moderator's
 *  right is the definer's (mantle_ws_set_bulletin). */
export async function changeBulletin(
  ownerId: string,
  workspaceId: string,
  change: BulletinChange,
  now = new Date(),
): Promise<BulletinBoard> {
  const ws = workspaceId.toLowerCase();
  await db.transaction(async (tx) => {
    // One change at a time per board: a change reads the whole column.
    await advisoryXactLock(tx, `workspace-bulletin:${ws}`, 'hashtextextended');
    const [row] = await tx
      .select({ bulletin: workspaces.bulletin })
      .from(workspaces)
      .where(eq(workspaces.id, ws))
      .limit(1);
    if (!row) throw new InputError('No such workspace among yours: see workspaces_list.');
    const { card, ...settings } = change;
    const next = { ...storedOf(row.bulletin), ...settings };
    if (card) next.cards = await withCard(tx, ws, next, card, now);
    try {
      // A savepoint, so a refusal is the caller's and not a dead transaction.
      await tx.transaction((sp) =>
        sp.execute(
          sql`select "public"."mantle_ws_set_bulletin"(${ownerId}::uuid, ${ws}::uuid, ${JSON.stringify(next)}::jsonb)`,
        ),
      );
    } catch (err) {
      throw refusal(err) ?? err;
    }
  });
  const board = await bulletinBoard(ownerId, ws, now);
  if (!board) throw new InputError('No such workspace among yours: see workspaces_list.');
  return board;
}

/** The cards with one put up, changed or taken off. A card too old for the
 *  board is kept and not shown; put up again, it is new. */
async function withCard(
  tx: Tx,
  ws: string,
  s: Stored,
  { id: raw, remove, ...patch }: NonNullable<BulletinChange['card']>,
  now: Date,
): Promise<StoredCard[]> {
  const id = raw.toLowerCase();
  const rest = s.cards.filter((c) => c.id !== id);
  if (remove) return rest;
  if (staying(s, now).some((c) => c.id === id)) {
    return s.cards.map((c) => (c.id === id ? { ...c, ...patch } : c));
  }
  const [item] = await tx
    .select({ id: nodes.id })
    .from(nodes)
    .where(and(eq(nodes.id, id), inArray(nodes.type, [...BULLETIN_KINDS]), heldBy(ws)))
    .limit(1);
  if (!item) {
    throw new InputError(
      'The workspace holds no such page, note, file or present. Share the item with the workspace first.',
    );
  }
  if ((await dressed(ws, shownCards(s, true, now), tx)).length >= BULLETIN_MAX) {
    throw new InputError(`The board is full: ${BULLETIN_MAX} cards. Take a card off first.`);
  }
  const old = s.cards.find((c) => c.id === id);
  const card = { label: null, summary: '', pinned: false, draft: false, ...old, ...patch };
  return [...rest, { ...card, id, at: now.toISOString() }];
}

/** The definer's refusals, in plain words. */
function refusal(err: unknown): InputError | null {
  const text = `${String(err)} ${String((err as { cause?: unknown })?.cause ?? '')}`;
  if (text.includes('mantle_ws:bulletin_forbidden')) {
    return new InputError('Only a Moderator of this workspace can change its Bulletin.');
  }
  if (text.includes('mantle_ws:bulletin_invalid')) {
    return new InputError(
      'This Bulletin keeps too many cards. Show the old ones (days: 0, "Until removed") and take some off.',
    );
  }
  if (text.includes('mantle_ws:archived')) {
    return new InputError('This workspace is archived and cannot be changed.');
  }
  return null;
}
