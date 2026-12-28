/**
 * A workspace's knowledge base (docs/knowledge-base.md): a view of the pages,
 * files and presents it holds, in sections its Moderators put in order.
 *
 * One column of the workspace's row keeps the layout (migration 0423): the
 * settings, and for each section a folder or the picked items, by their ids.
 * A folder is live: what is filed in it is in the section. Titles, summaries
 * and dates are read from the items themselves, in the reader's own scope and
 * only while the workspace holds them, so the view shows nobody an item they
 * could not open. No item moves: it stays in its folder in Pages, Files or
 * Present.
 */
import { randomUUID } from 'node:crypto';
import { and, asc, inArray, sql, type SQL } from 'drizzle-orm';
import { advisoryXactLock, db, heldBySql, liveWorkspace, workspaces } from '@mantle/db';
import { currentWorkspaceScope } from '@mantle/db/viewer';
import { TREE_KIND_SPECS } from '@mantle/client-types/tree';
import { projectAppIcon } from '@mantle/content-core/app-nav';
import { treeItemOrderKey } from '@mantle/content/tree';
import { searchNodes } from '@mantle/search';
import { InputError } from '@mantle/std';

/** The items a section holds: the ones the view has a reader for. */
export const KB_KINDS = ['page', 'file', 'present'] as const;
export type KbKind = (typeof KB_KINDS)[number];

/** The icons a section may have, by what they mean (the client draws them). */
export const KB_ICONS = [
  'checklist',
  'shield',
  'tool',
  'flag',
  'book',
  'lamp',
  'course',
  'form',
] as const;
export type KbIcon = (typeof KB_ICONS)[number];

export const KB_SECTIONS_MAX = 40;
/** Items picked by hand in one section; a folder has no such limit. */
export const KB_PICKED_MAX = 100;
export const KB_START_MAX = 5;
/** Up to this many items, a section says each one's summary. */
export const KB_SUMMARY_MAX = 7;
/** The most items one section read lists. */
const LISTED = 1000;
/** The most items a search looks in. */
const SEARCHED = 20_000;
const HITS = 30;
const TOP = 3;
const CHANGED = 5;
const SUMMARY_CHARS = 280;

export type KbSectionSettings = {
  /** Short, kept for the life of the section: its address. */
  id: string;
  title: string;
  description: string;
  icon: KbIcon;
  /** Shown as a step of the work, in order, above the other sections. */
  step: boolean;
  /** Kept in the layout, shown to nobody. */
  hidden: boolean;
  /** A folder of Pages, Files or Present, with its subfolders; null: `items`. */
  folder: string | null;
  /** Items picked by hand, in this order; empty with a folder. */
  items: string[];
};

export type KbSettings = {
  /** Off, only a Moderator sees the view. */
  on: boolean;
  /** '' is the workspace's own name. */
  title: string;
  intro: string;
  /** Items to read first. */
  start: string[];
  sections: KbSectionSettings[];
};

export type KbItem = {
  id: string;
  kind: KbKind;
  title: string;
  icon: string | null;
  /** A file's type and size. */
  mime: string | null;
  size: number | null;
  updatedAt: string;
  summary: string | null;
  /** The first section that shows it; null: none does. */
  section: string | null;
};

type SectionHead = Pick<KbSectionSettings, 'id' | 'title' | 'description' | 'icon' | 'step'>;

export type KbHome = {
  workspace: { id: string; name: string };
  /** False: no view to show (none made yet, no sections, or off). */
  on: boolean;
  title: string;
  intro: string;
  moderator: boolean;
  start: KbItem[];
  /** The sections with something this login reads. */
  sections: (SectionHead & { count: number; kinds: KbKind[]; top: KbItem[] })[];
  /** The newest changes in the sections. */
  changed: KbItem[];
  /** A Moderator's: the layout as kept, and what its ids name today (an id
   *  that is not in `refs` is gone, or the workspace no longer holds it). */
  settings?: KbSettings;
  refs?: Record<string, { kind: KbKind | 'folder'; title: string; of?: KbKind }>;
};

export type KbSection = {
  workspace: { id: string; name: string };
  section: SectionHead;
  /** How many items it has; more than the groups list when it is very large. */
  count: number;
  /** The items by the folder they are in, the section's own folder first (a
   *  null name); one group for picked items. */
  groups: { name: string | null; items: KbItem[] }[];
};

/** A workspace whose knowledge base this login may open. */
export type KbEntry = {
  id: string;
  name: string;
  title: string;
  on: boolean;
  moderator: boolean;
};

const NEW: KbSettings = { on: true, title: '', intro: '', start: [], sections: [] };

/** The column as settings: what is missing takes its default. */
const settingsOf = (v: Record<string, unknown> | null): KbSettings => ({ ...NEW, ...v });

type KbRow = {
  id: string;
  ownerId: string;
  name: string;
  moderator: boolean;
  settings: KbSettings;
  on: boolean;
};

/** The workspaces of the scope, with their layout. */
async function scopeKbs(only?: string): Promise<KbRow[]> {
  const scope = currentWorkspaceScope();
  if (!scope || scope.ws.length === 0) return [];
  const mod = new Set(scope.modWs);
  const rows = await db
    .select({
      id: workspaces.id,
      ownerId: workspaces.ownerId,
      name: workspaces.name,
      kb: workspaces.kb,
    })
    .from(workspaces)
    .where(
      and(
        inArray(workspaces.id, only ? scope.ws.filter((w) => w === only) : [...scope.ws]),
        liveWorkspace(),
      ),
    )
    .orderBy(asc(workspaces.name));
  return rows.map(({ kb, ...w }) => {
    const settings = settingsOf(kb);
    return {
      ...w,
      moderator: mod.has(w.id),
      settings,
      on: settings.on && settings.sections.some((s) => !s.hidden),
    };
  });
}

/** The knowledge bases this login may open: every one that is on, and one for
 *  each workspace it moderates. */
export async function kbList(): Promise<KbEntry[]> {
  return (await scopeKbs())
    .filter((w) => w.on || w.moderator)
    .map(({ id, name, settings, on, moderator }) => ({
      id,
      name,
      title: settings.title,
      on,
      moderator,
    }));
}

// ── Reads of the items ──────────────────────────────────────────────────────

const kindsSql = sql`any(${`{${KB_KINDS.join(',')}}`}::node_type[])`;
/** An item of the view: the workspace holds it, and (the row rules) the
 *  reader reads it. */
const shownSql = (w: KbRow): SQL =>
  sql`n.owner_id = ${w.ownerId} and ${heldBySql('n', sql`${w.id}::uuid`)}`;

const itemSql = sql`n.id, n.type::text as kind, n.title, n.path::text as path,
  n.data->>'icon' as icon, n.data->>'mime_type' as mime, n.updated_at,
  case when jsonb_typeof(n.data->'size_bytes') = 'number'
       then (n.data->>'size_bytes')::float8 end as size,
  left(n.data->>'summary', ${SUMMARY_CHARS}::int) as summary`;

type ItemRow = {
  id: string;
  kind: KbKind;
  title: string;
  path: string;
  icon: string | null;
  mime: string | null;
  size: number | null;
  updated_at: Date | string;
  summary: string | null;
};

type Folder = { id: string; path: string; title: string; kind: KbKind };

/** The folders of `ids` the view may show: of Pages, Files or Present, below
 *  the root. */
async function foldersOf(w: KbRow, ids: readonly string[]): Promise<Map<string, Folder>> {
  if (ids.length === 0) return new Map();
  const rows = (await db.execute(sql`
    select n.id, n.path::text as path, n.title from nodes n
     where ${shownSql(w)} and n.type = 'branch' and nlevel(n.path) > 1
       and n.id = any(${`{${ids.join(',')}}`}::uuid[])`)) as unknown as Omit<Folder, 'kind'>[];
  return new Map(
    rows.flatMap((r) => {
      const root = r.path.split('.')[0];
      const spec = Object.values(TREE_KIND_SPECS).find((s) => s.root === root);
      const kind = KB_KINDS.find((k) => k === spec?.nodeType);
      return kind ? [[r.id, { ...r, kind }]] : [];
    }),
  );
}

/** The first `limit` items of each folder and its subfolders, with how many
 *  there are: in the tree's order, or the last changed first. */
async function itemsIn(
  w: KbRow,
  folders: readonly Folder[],
  limit: number,
  order: 'tree' | 'changed' = 'tree',
): Promise<Map<string, { total: number; rows: ItemRow[] }>> {
  const out = new Map(folders.map((f) => [f.id, { total: 0, rows: [] as ItemRow[] }]));
  if (folders.length === 0) return out;
  const by =
    order === 'changed'
      ? sql`n.updated_at desc, n.id`
      : sql`nlevel(n.path), n.path, ${treeItemOrderKey('n')}, n.id`;
  const rows = (await db.execute(sql`
    select f.id as folder, i.*
      from jsonb_to_recordset(${JSON.stringify(folders)}::jsonb) as f(id text, path text, kind text)
     cross join lateral (
       select ${itemSql}, count(*) over ()::int as total from nodes n
        where ${shownSql(w)} and n.type = f.kind::node_type and n.path <@ f.path::ltree
        order by ${by} limit ${limit}) i`)) as unknown as (ItemRow & {
    folder: string;
    total: number;
  })[];
  for (const r of rows) {
    const at = out.get(r.folder)!;
    at.total = r.total;
    at.rows.push(r);
  }
  return out;
}

/** The items of `ids` the view may show, by id. */
async function itemsById(w: KbRow, ids: readonly string[]): Promise<Map<string, ItemRow>> {
  if (ids.length === 0) return new Map();
  const rows = (await db.execute(sql`
    select ${itemSql} from nodes n
     where ${shownSql(w)} and n.type = ${kindsSql}
       and n.id = any(${`{${ids.join(',')}}`}::uuid[])`)) as unknown as ItemRow[];
  return new Map(rows.map((r) => [r.id, r]));
}

const pick = (ids: readonly string[], from: ReadonlyMap<string, ItemRow>) =>
  ids.flatMap((id) => from.get(id) ?? []);

/** The sections shown, each with its folder as it is now, and the section an
 *  item is in: the first that has it. */
async function shownSections(w: KbRow) {
  const sections = w.settings.sections.filter((s) => !s.hidden);
  const folders = await foldersOf(
    w,
    sections.flatMap((s) => s.folder ?? []),
  );
  const sectionOf = (i: ItemRow) =>
    sections.find((s) => {
      const f = s.folder ? folders.get(s.folder) : undefined;
      return f
        ? f.kind === i.kind && (i.path === f.path || i.path.startsWith(`${f.path}.`))
        : s.items.includes(i.id);
    })?.id ?? null;
  const item = (i: ItemRow): KbItem => ({
    id: i.id,
    kind: i.kind,
    title: i.title,
    icon: projectAppIcon(i.icon) ?? null,
    mime: i.mime,
    size: i.size,
    updatedAt: new Date(i.updated_at).toISOString(),
    summary: i.summary,
    section: sectionOf(i),
  });
  return { sections, folders, item };
}

const headOf = (s: KbSectionSettings): SectionHead => ({
  id: s.id,
  title: s.title,
  description: s.description,
  icon: s.icon,
  step: s.step,
});

/** The front page, as this login sees it. Null: not one of its workspaces. */
export async function kbHome(workspaceId: string): Promise<KbHome | null> {
  const [w] = await scopeKbs(workspaceId);
  if (!w) return null;
  const { settings, moderator } = w;
  const seen = w.on || moderator;
  const { sections, folders, item } = await shownSections(
    seen ? w : { ...w, settings: { ...settings, sections: [] } },
  );
  const picked = sections.flatMap((s) => s.items);
  const live = [...folders.values()];
  const [top, changed, byId] = await Promise.all([
    itemsIn(w, live, TOP),
    itemsIn(w, live, CHANGED, 'changed'),
    itemsById(w, seen ? [...picked, ...settings.start] : []),
  ]);
  const changes = new Map(
    [...[...changed.values()].flatMap((c) => c.rows), ...pick(picked, byId)].map((r) => [r.id, r]),
  );
  return {
    workspace: { id: w.id, name: w.name },
    on: w.on,
    title: seen ? settings.title : '',
    intro: seen ? settings.intro : '',
    moderator,
    start: seen ? pick(settings.start, byId).map(item) : [],
    sections: sections
      .map((s) => {
        const own = pick(s.items, byId);
        const { total, rows } = (s.folder && top.get(s.folder)) || {
          total: own.length,
          rows: own.slice(0, TOP),
        };
        const kinds = [...new Set((own.length ? own : rows).map((r) => r.kind))];
        return { ...headOf(s), count: total, kinds, top: rows.map(item) };
      })
      .filter((s) => s.count > 0),
    changed: [...changes.values()]
      .map(item)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
      .slice(0, CHANGED),
    ...(moderator ? { settings, refs: await refsOf(w) } : {}),
  };
}

/** What the layout's ids name today, for the editor. */
async function refsOf(w: KbRow): Promise<NonNullable<KbHome['refs']>> {
  const { sections, start } = w.settings;
  const [folders, items] = await Promise.all([
    foldersOf(
      w,
      sections.flatMap((s) => s.folder ?? []),
    ),
    itemsById(w, [...start, ...sections.flatMap((s) => s.items)]),
  ]);
  return Object.fromEntries([
    ...[...folders.values()].map((f) => [f.id, { kind: 'folder', title: f.title, of: f.kind }]),
    ...[...items.values()].map((i) => [i.id, { kind: i.kind, title: i.title }]),
  ]);
}

/** The knowledge base this login may read, or null. */
async function openKb(workspaceId: string): Promise<KbRow | null> {
  const [w] = await scopeKbs(workspaceId);
  return w && (w.on || w.moderator) ? w : null;
}

/** One section with its items. Null: no such section for this login. */
export async function kbSection(workspaceId: string, id: string): Promise<KbSection | null> {
  const w = await openKb(workspaceId);
  if (!w) return null;
  const { sections, folders, item } = await shownSections(w);
  const s = sections.find((x) => x.id === id);
  if (!s) return null;
  const folder = s.folder ? folders.get(s.folder) : undefined;
  let count: number;
  let groups: { name: string | null; rows: ItemRow[] }[];
  if (folder) {
    const { total, rows } = (await itemsIn(w, [folder], LISTED)).get(folder.id)!;
    count = total;
    groups = await byFolder(w, folder, rows);
  } else {
    const rows = pick(s.items, await itemsById(w, s.items));
    count = rows.length;
    groups = rows.length ? [{ name: null, rows }] : [];
  }
  // As on the front page: a section with nothing to see is not there.
  if (count === 0 && !w.moderator) return null;
  return {
    workspace: { id: w.id, name: w.name },
    section: headOf(s),
    count,
    groups: groups.map((g) => ({
      name: g.name,
      items: g.rows.map((r) => ({
        ...item(r),
        section: s.id,
        summary: count <= KB_SUMMARY_MAX ? r.summary : null,
      })),
    })),
  };
}

/** The rows by the folder they are in, in the tree's own order, a deeper
 *  folder named by its way down from the section's. */
async function byFolder(w: KbRow, top: Folder, rows: ItemRow[]) {
  const filed = new Map<string, ItemRow[]>();
  for (const r of rows) filed.set(r.path, [...(filed.get(r.path) ?? []), r]);
  const names = (await db.execute(sql`
    select n.path::text as path, n.title from nodes n
     where ${shownSql(w)} and n.type = 'branch' and n.path <@ ${top.path}::ltree
     order by n.data->>'rank' collate "C" nulls last, lower(n.title), n.id`)) as unknown as {
    path: string;
    title: string;
  }[];
  const out: { name: string | null; rows: ItemRow[] }[] = [];
  const walk = (path: string, name: string | null) => {
    const own = filed.get(path);
    filed.delete(path);
    if (own) out.push({ name, rows: own });
    for (const f of names) {
      if (f.path.slice(0, f.path.lastIndexOf('.')) !== path) continue;
      walk(f.path, name === null ? f.title : `${name} / ${f.title}`);
    }
  };
  walk(top.path, null);
  // An item in a subfolder the workspace does not hold itself.
  const rest = [...filed.values()].flat();
  if (rest.length) out.push({ name: out.length ? 'Other' : null, rows: rest });
  return out;
}

/** The items of the sections that answer `q`, the best first. Null: no
 *  knowledge base here for this login. */
export async function kbSearch(
  workspaceId: string,
  q: string,
  opts: { queryEmbedding?: number[]; translate?: boolean },
): Promise<{ workspace: { id: string; name: string }; hits: KbItem[] } | null> {
  const w = await openKb(workspaceId);
  if (!w) return null;
  const { sections, folders, item } = await shownSections(w);
  const rows = (await db.execute(sql`
    select n.id from nodes n
     where ${shownSql(w)} and n.type = ${kindsSql}
       and (n.id = any(${`{${sections.flatMap((s) => s.items).join(',')}}`}::uuid[])
            or exists (
              select 1 from jsonb_to_recordset(${JSON.stringify([...folders.values()])}::jsonb)
                              as f(path text, kind text)
               where n.type = f.kind::node_type and n.path <@ f.path::ltree))
     order by n.updated_at desc limit ${SEARCHED}`)) as unknown as { id: string }[];
  const ids = rows.map((r) => r.id);
  const found = ids.length
    ? await searchNodes({ ownerId: w.ownerId, q, ids, limit: HITS, ...opts })
    : [];
  const hits = found.map((n) => n.id);
  return {
    workspace: { id: w.id, name: w.name },
    hits: pick(hits, await itemsById(w, hits)).map(item),
  };
}

// ── The change ──────────────────────────────────────────────────────────────

/** What a change may name: any of the settings, a list always whole. A new
 *  section has no id yet. */
export type KbChange = Partial<Omit<KbSettings, 'sections'>> & {
  sections?: (Omit<KbSectionSettings, 'id'> & { id?: string })[];
};

/** Change a workspace's layout. The first change makes it. The Moderator's
 *  right is the definer's (mantle_ws_set_kb). */
export async function changeKb(ownerId: string, ws: string, change: KbChange): Promise<KbHome> {
  await db.transaction(async (tx) => {
    // One change at a time per layout: a change reads the whole column.
    await advisoryXactLock(tx, `workspace-kb:${ws}`, 'hashtextextended');
    const [w] = await scopeKbs(ws);
    if (!w) throw new InputError(NO_WORKSPACE);
    const { sections, ...rest } = change;
    const next: KbSettings = { ...w.settings, ...rest };
    if (sections) next.sections = sections.map((s) => ({ ...s, id: s.id ?? newId() }));
    await checkRefs(w, next);
    try {
      // A savepoint, so a refusal is the caller's and not a dead transaction.
      await tx.transaction((sp) =>
        sp.execute(
          sql`select "public"."mantle_ws_set_kb"(${ownerId}::uuid, ${ws}::uuid, ${JSON.stringify(next)}::jsonb)`,
        ),
      );
    } catch (err) {
      throw refusal(err) ?? err;
    }
  });
  const home = await kbHome(ws);
  if (!home) throw new InputError(NO_WORKSPACE);
  return home;
}

export const NO_WORKSPACE = 'No such workspace among yours: see workspaces_list.';
const newId = () => randomUUID().slice(0, 8);

/** Each folder and item a change adds is one the workspace holds. One that
 *  was in the layout before and is gone since does not stop a change. */
async function checkRefs(w: KbRow, next: KbSettings): Promise<void> {
  const idsOf = (k: KbSettings) => ({
    folders: k.sections.flatMap((s) => s.folder ?? []),
    items: [...k.start, ...k.sections.flatMap((s) => s.items)],
  });
  const [was, now] = [idsOf(w.settings), idsOf(next)];
  const added = (a: string[], b: string[]) => a.filter((id) => !b.includes(id));
  const folders = added(now.folders, was.folders);
  const items = added(now.items, was.items);
  const [heldFolders, heldItems] = await Promise.all([foldersOf(w, folders), itemsById(w, items)]);
  if (folders.some((id) => !heldFolders.has(id))) {
    throw new InputError(
      'The workspace holds no such folder of Pages, Files or Present. Share the folder with the workspace first.',
    );
  }
  if (items.some((id) => !heldItems.has(id))) {
    throw new InputError(
      'The workspace holds no such page, file or present. Share the item with the workspace first.',
    );
  }
}

/** The definer's refusals, in plain words. */
function refusal(err: unknown): InputError | null {
  const text = `${String(err)} ${String((err as { cause?: unknown })?.cause ?? '')}`;
  if (text.includes('mantle_ws:kb_forbidden')) {
    return new InputError('Only a Moderator of this workspace can change its knowledge base.');
  }
  if (text.includes('mantle_ws:kb_invalid')) {
    return new InputError('This knowledge base is too large to keep.');
  }
  if (text.includes('mantle_ws:archived')) {
    return new InputError('This workspace is archived and cannot be changed.');
  }
  return null;
}
