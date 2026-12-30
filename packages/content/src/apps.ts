/**
 * Apps surface. An app is a `nodes` row with type='app' plus an `apps` sidecar
 * holding the source virtual file tree, the manifest, and build-artifact
 * pointers:
 *
 *   nodes.title           display name
 *   nodes.data.icon       optional emoji or `lucide:<name>` (projectAppIcon)
 *   nodes.data.color      optional tile tint key (APP_TINTS)
 *   nodes.data.guideId    optional Page or Present that explains the app (AppGuide)
 *   nodes.data.summary    the summary the extractor indexes: the published
 *                         summary (@mantle/db published-summary.ts), set by
 *                         publishApp or the app's extract job
 *   apps.source           { entry, files } — built + run
 *   apps.source_text      derived plaintext (concatenated source; FTS reads this)
 *   apps.manifest         { toolSlugs, sqlite, description }
 *   apps.draft_*          autosaved working copy + its last preview build
 *
 * All under the `apps` ltree root, lazy-created on first write. Draft/publish
 * discipline mirrors pages: drafts autosave and never render/index; `publishApp`
 * promotes the draft (source + build) into the published columns.
 */
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import {
  assertItemRight,
  db,
  nodeReadByWorkspace,
  oneRow,
  nodes,
  nodeSnapshots,
  apps,
  appDatabases,
  shares,
  workspaces,
  markContentChanged,
  resignalNode,
  summaryHash,
  writePublishedSummary,
  type Node,
  type PublishedSummary,
  type AppSource,
  type AppManifest,
  type AppAuthorLevel,
  type AppOrigin,
  type BuildRef,
  withDeadlockRetry,
  withNodeDeleteHeads,
  withNodeInsertHeads,
  withWriterHeads,
  draftAllowed,
  draftColumn,
  liveWorkspace,
  appHeldBeyondAdmin,
  buildMeetsRules,
  auditAct,
} from '@mantle/db';
import { loginFaces } from './people';
import { defineDomainError, UUID_RE } from '@mantle/std';
import { notifyAppNavChanged } from './app-nav';
import { appLoginNow, codeHash, envMbBytes, insertNodeSnapshot } from './node-snapshot-rows';
import { lockAppHistory } from './app-history-lock';
import { log } from '@mantle/tracing';
import type { AppRow, AppDetail, AppGuide, AppTint, HistoryActor } from '@mantle/client-types';
import { projectAppIcon, projectAppTint } from '@mantle/content-core/app-nav';
import { asKindRootRepair } from './kind-root';
import { dedupeTags } from './tags';
import { assertManagesNewItemHome } from './tree/visibility';
export type { AppRow, AppDetail };

export const APPS_ROOT_LABEL = 'apps';

/** A fresh app: one entry file with a trivial component. */
export const DEFAULT_ENTRY = 'App.tsx';
export function emptySource(): AppSource {
  return {
    entry: DEFAULT_ENTRY,
    files: {
      [DEFAULT_ENTRY]:
        'export default function App() {\n  return <div className="p-4 text-foreground">New app</div>;\n}\n',
    },
  };
}

/** Source-tree limits. Enforced in the content layer so BOTH the web autosave
 *  route and the agent's app_file_write share one ceiling (the agent path used
 *  to be uncapped). The web route's zod schema references these too. */
export const MAX_APP_FILES = 50;
export const MAX_APP_FILE_BYTES = 256 * 1024;
export const MAX_APP_PATH_LEN = 256;

export class AppSourceLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AppSourceLimitError';
  }
}

// The one error answer (@mantle/std domain-errors.ts).
defineDomainError(AppSourceLimitError, {
  reason:
    'the source tree passes a ceiling the caller can see (files, size, path); the message says which',
  status: 400,
});

/** The item given as an app's guide is no Page or Present the caller reads. */
export class AppGuideError extends Error {
  constructor() {
    super('No such Page or Present among yours. Give the id of one that you can read.');
    this.name = 'AppGuideError';
  }
}

defineDomainError(AppGuideError, {
  reason: 'the message names no item: it is the same for one the caller may not read',
  status: 400,
});

/** Throw AppSourceLimitError if a source tree exceeds the file-count, per-file
 *  size, or path-length ceilings. Covers a single-file write too (build `next`
 *  then validate). */
export function assertSourceWithinLimits(source: AppSource): void {
  const paths = Object.keys(source.files);
  if (paths.length > MAX_APP_FILES) {
    throw new AppSourceLimitError(`too many files (${paths.length}; max ${MAX_APP_FILES})`);
  }
  for (const p of paths) {
    if (p.length > MAX_APP_PATH_LEN) {
      throw new AppSourceLimitError(
        `file path too long (max ${MAX_APP_PATH_LEN} chars): ${p.slice(0, 80)}`,
      );
    }
    const bytes = Buffer.byteLength(source.files[p] ?? '', 'utf8');
    if (bytes > MAX_APP_FILE_BYTES) {
      throw new AppSourceLimitError(
        `file '${p}' too large (${bytes} bytes; max ${MAX_APP_FILE_BYTES})`,
      );
    }
  }
}

type SidecarCols = {
  source: AppSource;
  draftSource: AppSource | null;
  /** Set by listApps, which reads `draft_source IS NOT NULL` rather than the
   *  draft itself; wins over `draftSource` for `hasDraft`. */
  hasDraft?: boolean;
  manifest: AppManifest;
  draftBuild: BuildRef | null;
  publishedBuild: BuildRef | null;
  /** settings of the node's ACTIVE share, null when unshared/revoked. */
  shareSettings: Record<string, unknown> | null;
  /** That share's expiry (null: none). */
  shareExpiresAt?: Date | null;
  /** The home apps of the workspaces the reader sees (landingAppIds),
   *  read once per query, compared per row. */
  hubAppIds: ReadonlySet<string>;
  /** apps.data_read_only: informational (client logins C6). */
  dataReadOnly: boolean;
  /** apps.mcp_access: MCP may reach the app's data (0234). */
  mcpAccess?: boolean;
  /** apps.author_level: the author ceiling (0235). */
  authorLevel?: AppAuthorLevel;
  /** apps.author_ceiling_seen (0236): it ever ran at the ceiling. */
  authorCeilingSeen?: boolean;
  /** apps.cover_at (0418): when the header picture was set. */
  coverAt?: Date | null;
  /** apps.draft_updated_at: detail only (the editor's save check). */
  draftUpdatedAt?: Date | null;
  /** apps.draft_updated_by (0406) and that login's shown name: detail only
   *  (the editor's publish confirm). */
  draftUpdatedBy?: string | null;
  draftUpdatedByName?: string | null;
  /** apps.version, preview_at, adopted_*: detail only. */
  version?: number;
  previewAt?: Date | null;
  adoptedFrom?: AppOrigin | null;
  adoptedNextVersion?: number | null;
  /** The Page or Present of nodes.data.guideId, when the reader reads it. */
  guide?: AppGuide | null;
};

/** The home apps of the brain's live workspaces (workspaces.landing_app_id):
 *  an app's `isHub`. In a login's scope the row rule keeps it to that login's
 *  workspaces. */
async function landingAppIds(ownerId: string): Promise<Set<string>> {
  const rows = await db
    .select({ id: workspaces.landingAppId })
    .from(workspaces)
    .where(
      and(eq(workspaces.ownerId, ownerId), liveWorkspace(), isNotNull(workspaces.landingAppId)),
    );
  return new Set(rows.flatMap((r) => (r.id ? [r.id] : [])));
}

/** The node columns an app row shows (listApps reads only these). */
type RowNode = Pick<Node, 'id' | 'title' | 'data' | 'tags' | 'createdAt' | 'updatedAt'>;

function rowOf(n: RowNode, s: Partial<SidecarCols> = {}): AppRow {
  const d = (n.data ?? {}) as Record<string, unknown>;
  const manifest = (s.manifest ?? {}) as AppManifest;
  return {
    id: n.id,
    title: n.title,
    // Stored icons predate validation; project on read so a client only ever
    // sees a shape it can render.
    icon: projectAppIcon(d.icon) ?? null,
    color: projectAppTint(d.color) ?? null,
    coverAt: s.coverAt?.toISOString() ?? null,
    tags: n.tags ?? [],
    summary: typeof d.summary === 'string' ? d.summary : null,
    description: typeof manifest.description === 'string' ? manifest.description : null,
    toolCount: manifest.toolSlugs?.length ?? 0,
    hasBuild: !!s.publishedBuild?.ok,
    hasDraft: s.hasDraft ?? s.draftSource != null,
    // Every live link is open: team links are retired (migration 0176).
    shareMode: s.shareSettings ? 'public' : null,
    isHub: s.hubAppIds?.has(n.id) === true,
    // A live open link: not revoked (the join), not expired.
    hasLink: s.shareSettings != null && !(s.shareExpiresAt && s.shareExpiresAt <= new Date()),
    dataReadOnly: s.dataReadOnly === true,
    mcpAccess: s.mcpAccess === true,
    authorLevel: s.authorLevel === 'team' ? 'team' : 'admin',
    authorCeilingSeen: s.authorCeilingSeen === true || s.authorLevel === 'team',
    createdAt: n.createdAt.toISOString(),
    updatedAt: n.updatedAt.toISOString(),
  };
}

function detailOf(n: Node, s: SidecarCols): AppDetail {
  return {
    ...rowOf(n, s),
    source: s.source,
    draft: s.draftSource,
    manifest: s.manifest,
    draftBuild: s.draftBuild,
    publishedBuild: s.publishedBuild,
    draftUpdatedAt: s.draftUpdatedAt?.toISOString() ?? null,
    draftUpdatedBy: s.draftUpdatedBy ?? null,
    draftUpdatedByName: s.draftUpdatedByName ?? null,
    version: s.version ?? 1,
    previewAt: s.previewAt?.toISOString() ?? null,
    adoptedFrom: s.adoptedFrom ?? null,
    adoptedNextVersion: s.adoptedNextVersion ?? null,
    guide: s.guide ?? null,
  };
}

/** Beside the history insert that reads it too (node-snapshot-rows.ts). */
export { appLoginNow };

/** The shown name of a draft's writer as the current login may see that
 *  person (people.ts loginFaces, the one gate of a person read), or null:
 *  no writer, no login reads, or one it may not see. */
async function draftWriterName(ownerId: string, writer: string | null): Promise<string | null> {
  const reader = appLoginNow();
  if (!writer || !reader) return null;
  const faces = await loginFaces({ ownerId, loginId: reader }, [writer]);
  return faces.get(writer)?.name ?? null;
}

/**
 * The writer a draft change records (apps.draft_updated_by): this login
 * when the draft is new or holds only its own work, else null (no single
 * writer: another login, or no recorded one, wrote part of it). So a touch
 * after another person's changes never hides them: the publish still asks
 * (one check, publishApp). A write that replaces the whole draft (a
 * restore, an install) records appLoginNow() itself.
 */
function draftWriterAfter(app: { draft: AppSource | null; draftUpdatedBy: string | null }) {
  const me = appLoginNow();
  return !app.draft || app.draftUpdatedBy === me ? me : null;
}

/** Concatenate a source tree into one plaintext blob for FTS / the extractor. */
export function sourceToText(src: AppSource): string {
  const paths = Object.keys(src.files).sort();
  return paths.map((p) => `// ${p}\n${src.files[p] ?? ''}`).join('\n\n');
}

/** What an app's published summary is made from (Journal v3 J9): its code
 *  and its manifest (tools, schema, description). Equal before and after a
 *  rebuild-only publish, so that one makes no second summarizer call. */
export function appSummaryHash(source: AppSource, manifest: AppManifest): string {
  return summaryHash(sourceToText(source), JSON.stringify(manifest ?? {}));
}

/** The Apps root branch of a brain (idempotent). Exported for the accept of
 *  a member's app (member-space-apps.ts). */
export async function ensureAppsRoot(ownerId: string): Promise<void> {
  return ensureRoot(ownerId);
}

/** The kind's root folder, made as system(repair:kind-root) (kind-root.ts). */
async function ensureRoot(ownerId: string): Promise<void> {
  await asKindRootRepair(() => ensureRootNow(ownerId));
}

async function ensureRootNow(ownerId: string): Promise<void> {
  await withDeadlockRetry(() =>
    withNodeInsertHeads(ownerId, [{ type: 'branch', path: APPS_ROOT_LABEL }], (tx) =>
      tx
        .insert(nodes)
        .values({
          ownerId,
          type: 'branch',
          title: 'Apps',
          slug: APPS_ROOT_LABEL,
          path: APPS_ROOT_LABEL,
          data: { description: 'Mini apps (TSX) the Appsmith agent builds and runs in a sandbox.' },
        })
        .onConflictDoNothing({
          target: [nodes.ownerId, nodes.path],
          where: sql`${nodes.type} = 'branch'`,
        }),
    ),
  );
}

export type AppSort = 'edited' | 'newest' | 'oldest' | 'title';

type ListAppsOpts = {
  query?: string;
  tag?: string;
  sort?: AppSort;
  /** Only the apps this workspace holds (its id is in the app's read_ws). */
  ws?: string;
};

function appOrderBy(sort?: AppSort) {
  switch (sort) {
    case 'newest':
      return desc(nodes.createdAt);
    case 'oldest':
      return asc(nodes.createdAt);
    case 'title':
      return asc(nodes.title);
    case 'edited':
    default:
      return desc(nodes.updatedAt);
  }
}

function appConds(ownerId: string, opts: ListAppsOpts) {
  const conds = [eq(nodes.ownerId, ownerId), eq(nodes.type, 'app')];
  if (opts.query?.trim()) {
    const q = `%${opts.query.trim()}%`;
    const c = or(
      ilike(nodes.title, q),
      sql`${apps.sourceText} ilike ${q}`,
      sql`${nodes.data}->>'summary' ilike ${q}`,
    );
    if (c) conds.push(c);
  }
  if (opts.tag) conds.push(sql`${opts.tag} = ANY(${nodes.tags})`);
  if (opts.ws) conds.push(nodeReadByWorkspace(opts.ws));
  return conds;
}

export async function listApps(
  ownerId: string,
  opts: ListAppsOpts & { limit?: number; offset?: number } = {},
): Promise<AppRow[]> {
  // The active share (unique per node) + the hub designation give each row its
  // exposure badge: Hub ⊃ Team ⊃ Public ⊃ owner-only.
  //
  // Only the columns a row shows: the whole node row carries the embedding,
  // and the draft column the whole draft source tree (up to 50 × 256 KB per
  // app, up to 500 apps), only to answer "is there a draft".
  const [rows, hubAppIds] = await Promise.all([
    db
      .select({
        node: {
          id: nodes.id,
          title: nodes.title,
          data: nodes.data,
          tags: nodes.tags,
          createdAt: nodes.createdAt,
          updatedAt: nodes.updatedAt,
        },
        manifest: apps.manifest,
        hasDraft: sql<boolean>`(${draftAllowed()} and ${apps.draftSource} is not null)`,
        publishedBuild: apps.publishedBuild,
        dataReadOnly: apps.dataReadOnly,
        mcpAccess: apps.mcpAccess,
        authorLevel: apps.authorLevel,
        authorCeilingSeen: apps.authorCeilingSeen,
        coverAt: apps.coverAt,
        shareSettings: shares.settings,
        shareExpiresAt: shares.expiresAt,
      })
      .from(nodes)
      .leftJoin(apps, eq(apps.nodeId, nodes.id))
      .leftJoin(shares, and(eq(shares.nodeId, nodes.id), isNull(shares.revokedAt)))
      .where(and(...appConds(ownerId, opts)))
      .orderBy(appOrderBy(opts.sort))
      .limit(opts.limit ?? 500)
      .offset(opts.offset ?? 0),
    landingAppIds(ownerId),
  ]);
  return rows.map((r) =>
    rowOf(r.node, {
      manifest: r.manifest ?? {},
      hasDraft: r.hasDraft === true,
      publishedBuild: r.publishedBuild ?? null,
      shareSettings: r.shareSettings ?? null,
      shareExpiresAt: r.shareExpiresAt ?? null,
      hubAppIds,
      dataReadOnly: r.dataReadOnly === true,
      mcpAccess: r.mcpAccess === true,
      authorLevel: r.authorLevel === 'team' ? 'team' : 'admin',
      authorCeilingSeen: r.authorCeilingSeen === true,
      coverAt: r.coverAt ?? null,
    }),
  );
}

export async function countApps(ownerId: string, opts: ListAppsOpts = {}): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(nodes)
    .leftJoin(apps, eq(apps.nodeId, nodes.id))
    .where(and(...appConds(ownerId, opts)));
  return row?.n ?? 0;
}

export async function listAppTags(ownerId: string): Promise<{ tag: string; count: number }[]> {
  const rows = await db
    .select({ tags: nodes.tags })
    .from(nodes)
    .where(and(eq(nodes.ownerId, ownerId), eq(nodes.type, 'app')));
  const counts = new Map<string, number>();
  for (const r of rows) for (const t of r.tags ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/** The Page or Present `guideId` names, as this scope reads it: null for one
 *  the reader does not read, one in the trash, or an id that names neither. */
async function readGuide(ownerId: string, guideId: unknown): Promise<AppGuide | null> {
  if (typeof guideId !== 'string' || !UUID_RE.test(guideId)) return null;
  const [row] = await db
    .select({ id: nodes.id, title: nodes.title, type: nodes.type })
    .from(nodes)
    .where(
      and(
        eq(nodes.id, guideId),
        eq(nodes.ownerId, ownerId),
        inArray(nodes.type, ['page', 'present']),
      ),
    )
    .limit(1);
  return row ? { id: row.id, title: row.title, kind: row.type as AppGuide['kind'] } : null;
}

async function loadDetail(ownerId: string, id: string): Promise<AppDetail | null> {
  const [[row], hubAppIds] = await Promise.all([
    db
      .select({
        node: nodes,
        source: apps.source,
        draftSource: draftColumn<AppSource>(apps.draftSource),
        manifest: apps.manifest,
        draftBuild: draftColumn<BuildRef>(apps.draftBuild),
        publishedBuild: apps.publishedBuild,
        dataReadOnly: apps.dataReadOnly,
        mcpAccess: apps.mcpAccess,
        authorLevel: apps.authorLevel,
        authorCeilingSeen: apps.authorCeilingSeen,
        coverAt: apps.coverAt,
        draftUpdatedAt: draftColumn<Date>(apps.draftUpdatedAt),
        draftUpdatedBy: draftColumn<string>(apps.draftUpdatedBy),
        version: apps.version,
        previewAt: apps.previewAt,
        adoptedFrom: apps.adoptedFrom,
        adoptedNextVersion: draftColumn<number>(apps.adoptedNextVersion),
        shareSettings: shares.settings,
        shareExpiresAt: shares.expiresAt,
      })
      .from(nodes)
      .leftJoin(apps, eq(apps.nodeId, nodes.id))
      .leftJoin(shares, and(eq(shares.nodeId, nodes.id), isNull(shares.revokedAt)))
      .where(and(eq(nodes.id, id), eq(nodes.ownerId, ownerId), eq(nodes.type, 'app')))
      .limit(1),
    landingAppIds(ownerId),
  ]);
  if (!row) return null;
  return detailOf(row.node, {
    source: row.source ?? emptySource(),
    draftSource: row.draftSource ?? null,
    manifest: row.manifest ?? {},
    draftBuild: row.draftBuild ?? null,
    publishedBuild: row.publishedBuild ?? null,
    shareSettings: row.shareSettings ?? null,
    shareExpiresAt: row.shareExpiresAt ?? null,
    hubAppIds,
    dataReadOnly: row.dataReadOnly === true,
    mcpAccess: row.mcpAccess === true,
    authorLevel: row.authorLevel === 'team' ? 'team' : 'admin',
    authorCeilingSeen: row.authorCeilingSeen === true,
    coverAt: row.coverAt ?? null,
    draftUpdatedAt: row.draftUpdatedAt ?? null,
    draftUpdatedBy: row.draftUpdatedBy ?? null,
    draftUpdatedByName: await draftWriterName(ownerId, row.draftUpdatedBy ?? null),
    version: row.version ?? 1,
    previewAt: row.previewAt ?? null,
    adoptedFrom: row.adoptedFrom ?? null,
    adoptedNextVersion: row.adoptedNextVersion ?? null,
    guide: await readGuide(ownerId, row.node.data?.guideId),
  });
}

export async function getApp(ownerId: string, id: string): Promise<AppDetail | null> {
  return loadDetail(ownerId, id);
}

/** The rules an app's holders allow its tools: 'admin' when the
 *  Admin workspace alone holds it (or nothing does), 'team' when any other
 *  workspace holds it. The tool brokers decide by it (app-tool-level.ts). */
export type AppToolRules = 'admin' | 'team';

// Whether a workspace other than Admin holds the app is read with
// appHeldBeyondAdmin (@mantle/db), on the admin pool: in an Admin user's
// request scope that leaves the holder out, the grant row is not visible,
// and read here the app would run at admin rules.

/** What RUNNING an app needs: who holds it, its manifest and builds. */
export type AppRuntime = {
  id: string;
  title: string;
  /** What its holders allow its tools. */
  toolRules: AppToolRules;
  manifest: AppManifest;
  draftBuild: BuildRef | null;
  publishedBuild: BuildRef | null;
  dataReadOnly: boolean;
  /** The author ceiling (0235): the app's tools run at
   *  most at this level, whoever runs it. */
  authorLevel: AppAuthorLevel;
};

/**
 * The slim read for the brokers and frames: one row, the columns that
 * running the app needs, nothing else. getApp would load the whole app for
 * every `host.db.query` and tool call: the published AND draft source (up to
 * 50 × 256 KB each), the open share and the owner's preferences, only to
 * read the manifest.
 */
export async function getAppRuntime(ownerId: string, id: string): Promise<AppRuntime | null> {
  const [row] = await db
    .select({
      title: nodes.title,
      manifest: apps.manifest,
      draftBuild: draftColumn<BuildRef>(apps.draftBuild),
      publishedBuild: apps.publishedBuild,
      dataReadOnly: apps.dataReadOnly,
      authorLevel: apps.authorLevel,
    })
    .from(nodes)
    .innerJoin(apps, eq(apps.nodeId, nodes.id))
    .where(and(eq(nodes.id, id), eq(nodes.ownerId, ownerId), eq(nodes.type, 'app')))
    .limit(1);
  if (!row) return null;
  return {
    id,
    title: row.title,
    toolRules: (await appHeldBeyondAdmin(ownerId, id)) ? 'team' : 'admin',
    manifest: row.manifest ?? {},
    draftBuild: row.draftBuild ?? null,
    publishedBuild: row.publishedBuild ?? null,
    dataReadOnly: row.dataReadOnly === true,
    authorLevel: row.authorLevel === 'team' ? 'team' : 'admin',
  };
}

/** The working tree the editor + build operate on: draft if present, else published. */
export function workingSource(app: AppDetail): AppSource {
  return app.draft ?? app.source;
}

export type CreateAppInput = {
  /** Only to bring a deleted app back with its old id (app-trash.ts). */
  id?: string;
  title: string;
  icon?: string;
  color?: AppTint;
  description?: string;
  tags?: string[];
  source?: AppSource;
  /** A member's app in their personal space: no Apps
   *  root branch is made there (a space holds workspace kinds only, and its
   *  tree shows none). */
  inSpace?: boolean;
  /** The author ceiling to start at: 'team' for code an
   *  admin did not write here (an import, a copy of a member's app, an
   *  undelete of a member-era app). Default 'admin'. */
  authorLevel?: AppAuthorLevel;
  /** The member or client login that made it (apps.author_login_id): a
   *  non-Admin login's create. */
  authorLoginId?: string;
  /** The app on a linked box it is a copy of (app_adopt). */
  adoptedFrom?: AppOrigin;
  /** To bring a deleted app back (app-trash.ts): the MCP access switch it had,
   *  on from its first row. */
  switches?: { mcpAccess?: boolean };
};

/**
 * Asked before a NEW app is made whose code the same call then writes (an
 * import's draft, a package's build): that write asks
 * manage of the app (lockAppRow), so the caller must manage the create
 * home the app lands in. Throws the edit check's 403 (item-workspace)
 * before anything is made, rather than leaving a half-made app. Widens
 * nothing: a login that may create there but not manage still makes no
 * app's code. System work is not checked.
 */
export async function assertNewAppCodeRight(ownerId: string): Promise<void> {
  await assertManagesNewItemHome(ownerId, 'app', APPS_ROOT_LABEL);
}

/** The node insert's transaction, for a check that must hold where the
 *  app is made (createApp's `inTx`). */
export type CreateAppTx = Parameters<Parameters<typeof withNodeInsertHeads>[2]>[0];

export async function createApp(
  ownerId: string,
  input: CreateAppInput,
  opts: {
    /** Run in the insert's transaction, after the rows are written; a throw
     *  rolls the app back (a restore's re-check, app-trash.ts). */
    inTx?: (tx: CreateAppTx) => Promise<void>;
  } = {},
): Promise<AppDetail> {
  if (!input.inSpace) await ensureRoot(ownerId);
  const source = input.source ?? emptySource();
  const manifest: AppManifest = input.description ? { description: input.description } : {};
  const id = input.id ?? randomUUID();
  const mcpAccess = input.switches?.mcpAccess === true;

  // Heads first: the folder the app lands in.
  return withDeadlockRetry(() =>
    withNodeInsertHeads(ownerId, [{ type: 'app', path: APPS_ROOT_LABEL }], async (tx) => {
      const [node] = await tx
        .insert(nodes)
        .values({
          id,
          ownerId,
          type: 'app',
          title: input.title.trim().slice(0, 200) || 'Untitled app',
          path: APPS_ROOT_LABEL,
          data: {
            ...(projectAppIcon(input.icon) ? { icon: projectAppIcon(input.icon) } : {}),
            ...(projectAppTint(input.color) ? { color: input.color } : {}),
          },
          tags: dedupeTags(input.tags ?? []),
        })
        .returning();
      if (!node) throw new Error('createApp: insert returned no row');
      await tx.insert(apps).values({
        nodeId: node.id,
        source,
        sourceText: sourceToText(source),
        manifest,
        ...(input.authorLevel ? { authorLevel: input.authorLevel } : {}),
        ...(input.authorLoginId ? { authorLoginId: input.authorLoginId } : {}),
        ...(input.adoptedFrom ? { adoptedFrom: input.adoptedFrom } : {}),
        mcpAccess,
      });
      if (opts.inTx) await opts.inTx(tx);
      return detailOf(node, {
        source,
        draftSource: null,
        manifest,
        draftBuild: null,
        publishedBuild: null,
        // A just-created app has no share and is no workspace's home app.
        shareSettings: null,
        hubAppIds: new Set(),
        dataReadOnly: false,
        mcpAccess,
        authorLevel: input.authorLevel ?? 'admin',
      });
    }),
  );
}

/**
 * Set an app's author ceiling: 'admin' = an admin read
 * its declared tools and trusts them ("trust its tools"); 'team' = its
 * tools run at team rules for every runner. Only the owner's app update
 * route writes it, from an admin's own click: no tool and no agent lifts a
 * ceiling. An admin's code edits (app_update, app_source_set, a publish)
 * never lift it either.
 */
export async function setAppAuthorLevel(
  ownerId: string,
  id: string,
  level: AppAuthorLevel,
): Promise<boolean> {
  const changed = await db
    .update(apps)
    .set({ authorLevel: level, updatedAt: new Date() })
    .where(
      and(
        eq(apps.nodeId, id),
        inArray(
          apps.nodeId,
          db
            .select({ id: nodes.id })
            .from(nodes)
            .where(and(eq(nodes.id, id), eq(nodes.ownerId, ownerId), eq(nodes.type, 'app'))),
        ),
      ),
    )
    .returning({ id: apps.nodeId });
  return changed.length > 0;
}

/** The lower of two author ceilings: a copy never runs above its source. */
export function lowerAuthorLevel(a: AppAuthorLevel, b: AppAuthorLevel): AppAuthorLevel {
  return a === 'team' || b === 'team' ? 'team' : 'admin';
}

export type UpdateAppInput = Partial<{
  title: string;
  /** '' clears back to the default tile. */
  icon: string;
  /** null clears back to the neutral tint. */
  color: AppTint | null;
  tags: string[];
  /** The description (kept on the manifest); '' clears it. */
  description: string;
  /** The Page or Present that explains the app; null clears it. */
  guideId: string | null;
  /** Informational (client logins C6): members and clients only read the
   *  app's data. The owner's app update route is its one writer. It changes
   *  no grant: the member write rule reads it as an AND (memberWritesSql),
   *  so while it is on nobody beyond Admin writes the data, whatever the
   *  grants' Write says; off, the grants' Write decides. */
  dataReadOnly: boolean;
  /** MCP access (0234): a member's or client's MCP connection reaches the
   *  app's data. The owner's app update route is its one writer. */
  mcpAccess: boolean;
}>;

/** The header picture of an app (0418): a logo, a screenshot of the app or a
 *  drawn image. `preview` is the separate picture of the app that 0421 had:
 *  none is made any more, and one made before shows on a linked box until the
 *  app gets a new header picture. */
export type AppPicture = 'cover' | 'preview';

/** The most a stored picture weighs (a WebP of at most 1280 px). */
export const APP_PICTURE_MAX_BYTES = 200_000;

/**
 * Set an app's header picture (a small WebP), or clear it with null. An edit
 * of the app, as its icon is; not a code change, so no draft, version or
 * index work. False: no such app.
 */
export async function setAppPicture(
  ownerId: string,
  id: string,
  webp: Buffer | null,
): Promise<boolean> {
  if (webp && webp.length > APP_PICTURE_MAX_BYTES) throw new Error('the picture is too large');
  await assertItemRight(id, 'edit', { changes: true });
  const [node] = await db
    .select({ id: nodes.id })
    .from(nodes)
    .where(and(eq(nodes.id, id), eq(nodes.ownerId, ownerId), eq(nodes.type, 'app')))
    .limit(1);
  if (!node) return false;
  const written = await db
    .update(apps)
    .set({ cover: webp, coverAt: webp ? new Date() : null, preview: null, previewAt: null })
    .where(eq(apps.nodeId, id))
    .returning({ id: apps.nodeId });
  return written.length > 0;
}

/** One of an app's pictures as the reader's scope reads the app, or null. */
export async function getAppPicture(
  ownerId: string,
  id: string,
  which: AppPicture,
): Promise<{ webp: Buffer; at: string } | null> {
  const [row] = await db
    .select(
      which === 'cover'
        ? { webp: apps.cover, at: apps.coverAt }
        : { webp: apps.preview, at: apps.previewAt },
    )
    .from(apps)
    .innerJoin(nodes, eq(nodes.id, apps.nodeId))
    .where(and(eq(apps.nodeId, id), eq(nodes.ownerId, ownerId), eq(nodes.type, 'app')))
    .limit(1);
  return row?.webp && row.at ? { webp: row.webp, at: row.at.toISOString() } : null;
}

export async function updateAppMeta(
  ownerId: string,
  id: string,
  input: UpdateAppInput,
): Promise<AppDetail | null> {
  // The item check first: an edit of the app's node, manage when the
  // description changes too (it lives on the manifest, the app's code, whose
  // door lockAppRow asks manage), before anything below is written (no name
  // changed with a description refused). It changes the app: a read-only
  // copy is refused in the copy's words in the same read (changes), the one
  // check of the path.
  await assertItemRight(id, input.description !== undefined ? 'manage' : 'edit', {
    changes: true,
  });
  const [node] = await db
    .select()
    .from(nodes)
    .where(and(eq(nodes.id, id), eq(nodes.ownerId, ownerId), eq(nodes.type, 'app')))
    .limit(1);
  if (!node) return null;
  const newData = { ...((node.data ?? {}) as Record<string, unknown>) };
  if (input.guideId) {
    // Named by someone who reads it. Who sees it then is its own access.
    const guide = await readGuide(ownerId, input.guideId);
    if (!guide) throw new AppGuideError();
    newData.guideId = guide.id;
  } else if (input.guideId === null) delete newData.guideId;
  if (input.icon !== undefined) {
    const icon = projectAppIcon(input.icon);
    if (icon) newData.icon = icon;
    else delete newData.icon;
  }
  if (input.color !== undefined) {
    const color = projectAppTint(input.color);
    if (color) newData.color = color;
    else delete newData.color;
  }
  await db
    .update(nodes)
    .set({
      ...(input.title !== undefined
        ? { title: input.title.trim().slice(0, 200) || 'Untitled app' }
        : {}),
      ...(input.tags !== undefined ? { tags: dedupeTags(input.tags) } : {}),
      data: newData,
      updatedAt: new Date(),
    })
    .where(eq(nodes.id, id));
  if (input.dataReadOnly !== undefined || input.mcpAccess !== undefined) {
    // The flags alone: the informational switch writes no grant (the member
    // write rule ANDs it in). Under the app's head all the same.
    const write = (q: Pick<typeof db, 'update'>) =>
      q
        .update(apps)
        .set({
          ...(input.dataReadOnly !== undefined ? { dataReadOnly: input.dataReadOnly } : {}),
          ...(input.mcpAccess !== undefined ? { mcpAccess: input.mcpAccess } : {}),
          updatedAt: new Date(),
        })
        .where(eq(apps.nodeId, id));
    if (input.dataReadOnly !== undefined) await withWriterHeads([id], (tx) => write(tx));
    else await write(db);
  }
  if (input.description !== undefined) {
    // On the manifest, under the row lock like every manifest write.
    const description = input.description.trim().slice(0, 2000);
    await db.transaction(async (tx) => {
      const app = await lockAppRow(tx, ownerId, id);
      if (!app) return;
      const manifest: AppManifest = { ...app.manifest };
      if (description) manifest.description = description;
      else delete manifest.description;
      await tx.update(apps).set({ manifest, updatedAt: new Date() }).where(eq(apps.nodeId, id));
    });
  }
  return loadDetail(ownerId, id);
}

// INVARIANT: `draft_build` is a build OF `draft_source`, so every writer below
// clears it. Without that, a green build outlives the source it came from and
// `publishApp` promotes the pair — shipping NEW source with an OLD bundle. The
// app then serves code that provably isn't in its own source, which reads to
// everyone (including the agent, which inspects source) as "the edit silently
// did nothing": the source is correct, the served bundle is not, and no cache
// clear or rebuild-less republish can converge them.

// CONCURRENCY: the editor's autosave, the agent's
// file writes, the manifest setters and publish all read-modify-write one
// `apps` row, from two processes. Each takes the row lock first (lockAppRow),
// so two writes in flight cannot each keep only their own change, and a
// publish cannot clear a draft that changed after it read it.

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * The app's sidecar row, locked FOR UPDATE until the transaction ends;
 * null when the app is missing or not this owner's.
 *
 * The one door of a write to an app's code: every
 * writer of the code columns (APP_CODE_COLUMNS: the draft, the manifest,
 * a build, a publish) locks the row here, and the caller's manage of the
 * app is asked first, in its scope (assertItemRight: the edit check's
 * refusal, the 404 or the 403 item-workspace), so an editor who does not
 * manage the app writes no code on any path (a route, a tool, MCP), as the
 * database refuses it in on. `newApp`: the code of an app this call just
 * made (installAppCode: a duplicate, an import), whose create home rule
 * decided it.
 */
async function lockAppRow(tx: DbTx, ownerId: string, id: string, opts: { newApp?: true } = {}) {
  if (!opts.newApp) await assertItemRight(id, 'manage');
  const [row] = await tx
    .select({
      source: apps.source,
      draft: draftColumn<AppSource>(apps.draftSource),
      manifest: apps.manifest,
      draftBuild: draftColumn<BuildRef>(apps.draftBuild),
      draftUpdatedAt: draftColumn<Date>(apps.draftUpdatedAt),
      draftUpdatedBy: draftColumn<string>(apps.draftUpdatedBy),
      publishedBuild: apps.publishedBuild,
      restoredFromSeq: apps.restoredFromSeq,
      authorLevel: apps.authorLevel,
    })
    .from(apps)
    .innerJoin(nodes, eq(nodes.id, apps.nodeId))
    .where(and(eq(apps.nodeId, id), eq(nodes.ownerId, ownerId), eq(nodes.type, 'app')))
    .for('update', { of: apps });
  if (!row) return null;
  return {
    source: row.source ?? emptySource(),
    draft: row.draft ?? null,
    manifest: row.manifest ?? {},
    draftBuild: row.draftBuild ?? null,
    draftUpdatedAt: row.draftUpdatedAt ?? null,
    draftUpdatedBy: row.draftUpdatedBy ?? null,
    publishedBuild: row.publishedBuild ?? null,
    restoredFromSeq: row.restoredFromSeq ?? null,
    authorLevel: row.authorLevel === 'team' ? ('team' as const) : ('admin' as const),
  };
}

/** The draft changed since the editor last read it: an
 *  agent or another tab wrote it. Saving would silently drop that work. */
export class AppDraftConflictError extends Error {
  constructor() {
    super(
      'the draft changed since you opened it (the assistant or another window edited it). Reload to see the latest, then make your change again.',
    );
    this.name = 'AppDraftConflictError';
  }
}

defineDomainError(AppDraftConflictError, {
  reason: 'the draft changed since the caller read it; the message says to reload',
  status: 409,
  body: (e) => ({ error: e.message, reason: 'conflict' }),
});

/**
 * Replace the entire draft source tree (autosave). Returns false if missing,
 * else the draft's new `draftUpdatedAt`. With `baseDraftUpdatedAt` (the
 * value the editor last read, null for "no draft"), a draft changed since
 * then throws AppDraftConflictError and nothing is written. Without it the
 * write goes through as before (an older editor). `replaces`: the tree comes
 * whole from elsewhere (an import) and replaces the draft, so this login is
 * its one writer (draft_updated_by), as a restore's is; the editor's save
 * builds on the draft it read and records draftWriterAfter.
 */
export async function saveDraftSource(
  ownerId: string,
  id: string,
  source: AppSource,
  opts: { baseDraftUpdatedAt?: string | null; replaces?: boolean } = {},
): Promise<false | { draftUpdatedAt: string }> {
  assertSourceWithinLimits(source);
  return db.transaction(async (tx) => {
    const app = await lockAppRow(tx, ownerId, id);
    if (!app) return false;
    if (
      opts.baseDraftUpdatedAt !== undefined &&
      (app.draftUpdatedAt?.toISOString() ?? null) !== opts.baseDraftUpdatedAt
    ) {
      throw new AppDraftConflictError();
    }
    const draftUpdatedAt = new Date();
    await tx
      .update(apps)
      .set({
        draftSource: source,
        draftUpdatedAt,
        draftUpdatedBy: opts.replaces ? appLoginNow() : draftWriterAfter(app),
        draftBuild: null,
      })
      .where(eq(apps.nodeId, id));
    return { draftUpdatedAt: draftUpdatedAt.toISOString() };
  });
}

/** Write/replace one file in the draft (creating the draft from published if
 *  none exists yet). Returns the updated working tree, or null if missing. */
export async function writeDraftFile(
  ownerId: string,
  id: string,
  path: string,
  content: string,
): Promise<AppSource | null> {
  return db.transaction(async (tx) => {
    const app = await lockAppRow(tx, ownerId, id);
    if (!app) return null;
    const base = app.draft ?? app.source;
    const next: AppSource = { entry: base.entry, files: { ...base.files, [path]: content } };
    assertSourceWithinLimits(next);
    await tx
      .update(apps)
      .set({
        draftSource: next,
        draftUpdatedAt: new Date(),
        draftUpdatedBy: draftWriterAfter(app),
        draftBuild: null,
      })
      .where(eq(apps.nodeId, id));
    return next;
  });
}

// ── The code tools' draft writes (packages/tools/src/code/) ─────────────────

/** The `node_snapshots.trigger` of the row each code-tool write records
 *  (0351): what the write changed, so code_undo can take it back. The row's
 *  id is the write's `edit_id`. */
export const CODE_EDIT_TRIGGER = 'pre_code_edit';
/** The rows kept per app; of those only as many as fit in
 *  APP_CODE_EDIT_MAX_MB of kept text (default 64, the newest always stays). */
export const APP_CODE_EDIT_KEEP = 20;

/**
 * The revision of a working tree (the draft, else the published tree): a
 * short hash of its entry and its files in path order (jsonb keeps its own
 * key order, so the object's order is never hashed). The code tools hand it
 * out and take it back as `base_rev`: a write over a tree that changed since
 * the caller read it is refused, not merged over.
 */
export function sourceRev(source: AppSource): string {
  const files = Object.keys(source.files)
    .sort()
    .map((p) => [p, source.files[p]]);
  return codeHash({ entry: source.entry, files }).slice(0, 16);
}

/** A file's text as a write's row marks it: a short hash, null when the
 *  file is not there. */
function fileHash(text: string | undefined): string | null {
  return text === undefined ? null : codeHash(text).slice(0, 16);
}

/** The tree changed since the `base_rev` the caller read. */
export class AppDraftRevError extends Error {
  constructor(
    readonly baseRev: string,
    readonly currentRev: string,
  ) {
    super(
      `the app's code changed since rev ${baseRev}: it is rev ${currentRev} now (another agent, the editor or a restore wrote it). Read the file again with code_view, then make the change on the current text with base_rev ${currentRev}`,
    );
    this.name = 'AppDraftRevError';
  }
}

defineDomainError(AppDraftRevError, {
  reason: 'the code changed since the revision the caller read; the message says the current one',
  status: 409,
  body: (e) => ({ error: e.message, reason: 'conflict' }),
});

/** The live code is not the tree a bundle import checked its base against
 *  (a publish or a restore came between). */
export class AppLiveRevError extends Error {
  constructor() {
    super(
      "the app's live code changed while the bundle was read (a publish or a restore): export it again (app_export format git), merge your work on it, and import the new bundle",
    );
    this.name = 'AppLiveRevError';
  }
}

defineDomainError(AppLiveRevError, {
  reason: 'the live code changed since the import checked its base',
  status: 409,
  body: (e) => ({ error: e.message, reason: 'conflict' }),
});

/** code_undo found no write to take back. */
export class AppUndoEmptyError extends Error {
  constructor(what: { editId: string } | { path: string }) {
    super(
      'editId' in what
        ? `no kept write ${what.editId} on this app: the code tools keep an app's recent writes, and this one is older or of another app. Put back a whole version with app_snapshot_restore (mode 'code') instead`
        : `no kept write changed '${what.path}': the code tools keep an app's recent writes. Put back a whole version with app_snapshot_restore (mode 'code') instead`,
    );
    this.name = 'AppUndoEmptyError';
  }
}

defineDomainError(AppUndoEmptyError, {
  reason: 'there is no kept write to take back; the message says what to use',
  status: 409,
});

/** A file the write changed is no longer as that write left it. */
export class AppUndoStaleError extends Error {
  constructor(readonly path: string) {
    super(
      `'${path}' changed after that write (another write, the editor, an import or a restore), so the undo would replace that work. Read it with code_view, then change it with code_edit or code_write`,
    );
    this.name = 'AppUndoStaleError';
  }
}

defineDomainError(AppUndoStaleError, {
  reason: 'a file changed after the write the undo takes back; the message says what to use',
  status: 409,
  body: (e) => ({ error: e.message, reason: 'conflict' }),
});

/** code_undo would remove the entry file (the write created it), or the
 *  write moved the entry, which an undo does not move back. */
export class AppUndoEntryError extends Error {
  constructor(path: string, moved = false) {
    super(
      moved
        ? `that write made '${path}' the app's entry file, and an undo does not move the entry back. Send the tree you want with app_source_set instead`
        : `undo would remove '${path}', the app's entry file (that write created it). Write the text you want with code_write instead`,
    );
    this.name = 'AppUndoEntryError';
  }
}

defineDomainError(AppUndoEntryError, {
  reason: 'the undo would remove the entry file; the message says what to use',
  status: 409,
});

/** What a draft change did. */
export type DraftChange = {
  /** The working tree before, and after (the same tree on a dry run). */
  before: AppSource;
  after: AppSource;
  beforeRev: string;
  /** The tree's revision now (after a dry run: what it would be). */
  rev: string;
  /** Whether the draft was written (false: a dry run, or nothing changed). */
  written: boolean;
  /** The write's history row, what code_undo takes (null when nothing was
   *  written). */
  editId: string | null;
};

type CodeEditOpts = {
  actor: AppHistoryActor;
  /** The login the call acts as, when it names one. */
  actorLoginId?: string | null;
  /** On the history row: what the write was, e.g. 'code_edit App.tsx'. */
  note?: string;
};

type LockedApp = NonNullable<Awaited<ReturnType<typeof lockAppRow>>>;

/**
 * Record what a write changes, as the row its `edit_id` names, inside the
 * write's transaction after the row lock (as a publish appends its
 * version): each file it changes, as it was before (`source.files`; a file
 * it creates is absent there) and the hash of what it leaves (`changed`,
 * null for a file it removes). The author ceiling at the time rides along:
 * code taken while the app ran at team rules brings them back when an undo
 * restores it. Null when the write changes no file.
 */
async function recordCodeEdit(
  tx: DbTx,
  ownerId: string,
  id: string,
  app: LockedApp,
  before: AppSource,
  after: AppSource,
  opts: CodeEditOpts & { undoOf?: string },
): Promise<string> {
  const was: Record<string, string> = {};
  const changed: Record<string, string | null> = {};
  for (const p of new Set([...Object.keys(before.files), ...Object.keys(after.files)])) {
    const a = Object.hasOwn(before.files, p) ? before.files[p] : undefined;
    const b = Object.hasOwn(after.files, p) ? after.files[p] : undefined;
    if (a === b) continue;
    changed[p] = fileHash(b);
    if (a !== undefined) was[p] = a;
  }
  const row = await insertNodeSnapshot(tx, {
    ownerId,
    nodeId: id,
    nodeKind: 'app',
    trigger: CODE_EDIT_TRIGGER,
    note: opts.note?.slice(0, 500) || null,
    actor: opts.actor,
    actorLoginId: opts.actorLoginId ?? null,
    code: {
      source: { entry: before.entry, files: was },
      draft: null,
      manifest: app.manifest,
      publishedBuild: null,
      codeEdit: {
        changed,
        ...(before.entry !== after.entry ? { entryWas: before.entry } : {}),
        ...(app.authorLevel === 'team' ? { authorLevel: 'team' as const } : {}),
        ...(opts.undoOf ? { undoOf: opts.undoOf } : {}),
      },
    },
    sourceHash: codeHash(was),
  });
  return row.id;
}

/**
 * Keep the app's newest APP_CODE_EDIT_KEEP code-tool rows, within
 * APP_CODE_EDIT_MAX_MB of kept text (the newest always stays), in one
 * ranked statement under the app's history lock, after the write has
 * committed: a failure is logged, never the call's error (the write stands).
 */
async function pruneCodeEdits(id: string): Promise<void> {
  try {
    const maxBytes = envMbBytes('APP_CODE_EDIT_MAX_MB');
    await db.transaction(async (tx) => {
      await lockAppHistory(tx, id);
      await tx.delete(nodeSnapshots).where(
        sql`${nodeSnapshots.id} in (
          select id from (
            select id,
                   row_number() over w as rn,
                   sum(coalesce(source_bytes, 0)) over w as cum
              from node_snapshots
             where node_id = ${id} and trigger = ${CODE_EDIT_TRIGGER}
            window w as (order by seq desc rows between unbounded preceding and current row)
          ) ranked
          where rn > ${APP_CODE_EDIT_KEEP} or (rn > 1 and cum > ${maxBytes})
        )`,
      );
    });
  } catch (err) {
    // The logger at the call, not at import: a module that mocks
    // @mantle/tracing without `log` still loads this one.
    log('apps').error(`app ${id}: pruning the code edit history failed:`, err);
  }
}

/** The base revision check, under the row lock. */
function assertBaseRev(baseRev: string | null | undefined, current: string): void {
  if (baseRev && baseRev !== current) throw new AppDraftRevError(baseRev, current);
}

/** Write the draft, under the row lock the caller holds. */
async function writeDraftTree(
  tx: DbTx,
  id: string,
  after: AppSource,
  app: Parameters<typeof draftWriterAfter>[0],
): Promise<void> {
  await tx
    .update(apps)
    .set({
      draftSource: after,
      draftUpdatedAt: new Date(),
      draftUpdatedBy: draftWriterAfter(app),
      draftBuild: null,
    })
    .where(eq(apps.nodeId, id));
}

/**
 * Change the draft through `change` (the working tree in, the new tree
 * out), under the row lock: the one write of the code tools, app_file_write,
 * app_file_delete and app_source_set. With `baseRev`, a tree whose revision
 * is another throws AppDraftRevError and nothing is written. `change` may
 * throw: its error is the call's, and nothing is written. A real write
 * records what it changed first (its `editId`). A dry run, or a change that
 * changes nothing, writes nothing. Null when the app is missing or not
 * this owner's.
 */
export async function changeDraftSource(
  ownerId: string,
  id: string,
  change: (tree: AppSource) => AppSource,
  opts: CodeEditOpts & {
    baseRev?: string | null;
    dryRun?: boolean;
    /** The live tree's rev the caller checked against (a bundle import's
     *  base): another live tree fails with AppLiveRevError. */
    liveRev?: string;
  },
): Promise<DraftChange | null> {
  const res = await db.transaction(async (tx) => {
    const app = await lockAppRow(tx, ownerId, id);
    if (!app) return null;
    if (opts.liveRev !== undefined && sourceRev(app.source) !== opts.liveRev) {
      throw new AppLiveRevError();
    }
    const before = app.draft ?? app.source;
    const beforeRev = sourceRev(before);
    assertBaseRev(opts.baseRev, beforeRev);
    const after = change(before);
    assertSourceWithinLimits(after);
    const rev = sourceRev(after);
    if (opts.dryRun || rev === beforeRev) {
      return { before, after, beforeRev, rev, written: false, editId: null };
    }
    const editId = await recordCodeEdit(tx, ownerId, id, app, before, after, opts);
    await writeDraftTree(tx, id, after, app);
    return { before, after, beforeRev, rev, written: true, editId };
  });
  if (res?.written) await pruneCodeEdits(id);
  return res;
}

/**
 * Take back one code-tool write: `editId` names it, or, with only `path`,
 * the newest kept write that changed that file. Every file it changed (only
 * `path` when both are given) goes back to its text before the write,
 * removed when the write created it, and only if each is still exactly as
 * that write left it (its hash): else AppUndoStaleError and nothing is
 * written, so later work (another write, the editor, an import, a restore)
 * is never replaced. The undo is a write too, with its own `editId`:
 * undoing it puts the change back. Code taken while the app ran at team
 * rules brings the author ceiling back to team, as a snapshot restore does.
 * Null when the app is missing or not this owner's.
 */
export async function undoCodeEdit(
  ownerId: string,
  id: string,
  opts: CodeEditOpts & { editId?: string | null; path?: string | null; baseRev?: string | null },
): Promise<(DraftChange & { undid: string; files: string[]; teamRules: boolean }) | null> {
  const res = await db.transaction(async (tx) => {
    const app = await lockAppRow(tx, ownerId, id);
    if (!app) return null;
    const before = app.draft ?? app.source;
    const beforeRev = sourceRev(before);
    assertBaseRev(opts.baseRev, beforeRev);
    const code = nodeSnapshots.code;
    const path = opts.path ?? null;
    const [row] = await tx
      .select({ id: nodeSnapshots.id, code: nodeSnapshots.code })
      .from(nodeSnapshots)
      .where(
        and(
          eq(nodeSnapshots.nodeId, id),
          eq(nodeSnapshots.ownerId, ownerId),
          eq(nodeSnapshots.trigger, CODE_EDIT_TRIGGER),
          opts.editId
            ? eq(nodeSnapshots.id, opts.editId)
            : sql`jsonb_exists(${code}->'codeEdit'->'changed', ${path ?? ''})`,
        ),
      )
      .orderBy(desc(nodeSnapshots.seq))
      .limit(1);
    const changed = row?.code?.codeEdit?.changed;
    if (!row || !changed) {
      throw new AppUndoEmptyError(opts.editId ? { editId: opts.editId } : { path: path ?? '' });
    }
    if (row.code!.codeEdit!.entryWas !== undefined) {
      throw new AppUndoEntryError(before.entry, true);
    }
    if (path !== null && !Object.hasOwn(changed, path)) {
      throw new AppUndoEmptyError({ path });
    }
    const files = path !== null ? [path] : Object.keys(changed).sort();
    const was = row.code!.source.files;
    const next = { ...before.files };
    for (const p of files) {
      const now = Object.hasOwn(before.files, p) ? before.files[p] : undefined;
      if (fileHash(now) !== changed[p]) throw new AppUndoStaleError(p);
      if (Object.hasOwn(was, p)) next[p] = was[p]!;
      else {
        if (p === before.entry) throw new AppUndoEntryError(p);
        delete next[p];
      }
    }
    const after: AppSource = { entry: before.entry, files: next };
    assertSourceWithinLimits(after);
    // A write that changed no file (nothing to take back): no write here.
    if (sourceRev(after) === beforeRev) {
      throw new AppUndoEmptyError(opts.editId ? { editId: opts.editId } : { path: path ?? '' });
    }
    const editId = await recordCodeEdit(tx, ownerId, id, app, before, after, {
      ...opts,
      note: `code_undo ${row.id}`,
      undoOf: row.id,
    });
    // The author ceiling first, in the same transaction (restoreAppSnapshot's
    // rule): only an admin's own "trust its tools" lifts it again.
    const teamRules = row.code?.codeEdit?.authorLevel === 'team';
    if (teamRules && app.authorLevel !== 'team') {
      await tx
        .update(apps)
        .set({ authorLevel: 'team', updatedAt: new Date() })
        .where(eq(apps.nodeId, id));
    }
    await writeDraftTree(tx, id, after, app);
    return {
      before,
      after,
      beforeRev,
      rev: sourceRev(after),
      written: true,
      editId,
      undid: row.id,
      files,
      teamRules,
    };
  });
  if (res) await pruneCodeEdits(id);
  return res;
}

export class CannotDeleteEntryError extends Error {
  constructor() {
    super('writeDraftFile: cannot delete the entry file');
    this.name = 'CannotDeleteEntryError';
  }
}

export async function deleteDraftFile(
  ownerId: string,
  id: string,
  path: string,
): Promise<AppSource | null> {
  return db.transaction(async (tx) => {
    const app = await lockAppRow(tx, ownerId, id);
    if (!app) return null;
    const base = app.draft ?? app.source;
    if (path === base.entry) throw new CannotDeleteEntryError();
    const files = { ...base.files };
    delete files[path];
    const next: AppSource = { entry: base.entry, files };
    await tx
      .update(apps)
      .set({
        draftSource: next,
        draftUpdatedAt: new Date(),
        draftUpdatedBy: draftWriterAfter(app),
        draftBuild: null,
      })
      .where(eq(apps.nodeId, id));
    return next;
  });
}

/** Shallow-merge a manifest patch (e.g. toolSlugs, sqlite, description). */
export async function setManifest(
  ownerId: string,
  id: string,
  patch: Partial<AppManifest>,
): Promise<AppManifest | null> {
  return db.transaction(async (tx) => {
    const app = await lockAppRow(tx, ownerId, id);
    if (!app) return null;
    const next: AppManifest = { ...app.manifest, ...patch };
    await tx.update(apps).set({ manifest: next, updatedAt: new Date() }).where(eq(apps.nodeId, id));
    return next;
  });
}

/**
 * Declare a new schema for an app's database: the script and the next
 * version. Returns that version, or null when the app is not this owner's.
 *
 * The next version is one past BOTH the manifest's and the database's own
 * They drift apart: a data restore puts the snapshot's version on the
 * database, an undelete of a never-published app keeps the old one. A
 * schema at manifest + 1 that is not above the database's would be skipped
 * without a word, since a version applies only when it is newer than the
 * database's. Under the app row lock, so two declares
 * at once take two versions.
 */
export async function declareAppSchema(
  ownerId: string,
  id: string,
  schemaSql: string,
): Promise<number | null> {
  return db.transaction(async (tx) => {
    const app = await lockAppRow(tx, ownerId, id);
    if (!app) return null;
    const [reg] = await tx
      .select({ schemaVersion: appDatabases.schemaVersion })
      .from(appDatabases)
      .where(eq(appDatabases.appNodeId, id))
      .limit(1);
    const schemaVersion =
      Math.max(app.manifest.sqlite?.schemaVersion ?? 0, reg?.schemaVersion ?? 0) + 1;
    const next: AppManifest = { ...app.manifest, sqlite: { schemaSql, schemaVersion } };
    await tx.update(apps).set({ manifest: next, updatedAt: new Date() }).where(eq(apps.nodeId, id));
    return schemaVersion;
  });
}

/** Record a build of the draft (preview). A failed build still updates the ref
 *  so the agent sees the errors, but callers should keep the last green ref for
 *  rendering — they pass the ref to render; this only persists the latest.
 *
 *  `builtFrom`: the source the build compiled. Under the app row lock, a
 *  build of source that is no longer the working source is NOT recorded
 *  ('stale'): an autosave during the build cleared the build, and recording
 *  the old one after it would pair new source with an old bundle, which the
 *  next publish would ship. */
export async function setDraftBuild(
  ownerId: string,
  id: string,
  build: BuildRef,
  opts: {
    builtFrom?: AppSource;
    /** Store the bundle (the app build broker, packages/tools
     *  app-build-stage.ts): the stage, run BEFORE the row's one short
     *  transaction. The bundle is content-addressed
     *  and named by the ref: until the row points at it no reader asks for
     *  it, and a refused or stale build leaves an object nothing points at. */
    store?: () => Promise<void>;
  } = {},
): Promise<boolean | 'stale'> {
  // The code's door asked before the stage too: a
  // refused build stores no bundle (lockAppRow asks it again under the lock).
  await assertItemRight(id, 'manage');
  if (opts.store) await opts.store();
  const done = await db.transaction(async (tx) => {
    const app = await lockAppRow(tx, ownerId, id);
    if (!app) return false;
    if (opts.builtFrom && codeHash(app.draft ?? app.source) !== codeHash(opts.builtFrom)) {
      return 'stale' as const;
    }
    // The flip (a store broker): the app's code row, as the caller,
    // exactly one row, pointed at the staged bundle.
    oneRow(
      'appbuild',
      await tx
        .update(apps)
        .set({ draftBuild: build, updatedAt: new Date() })
        .where(eq(apps.nodeId, id))
        .returning({ id: apps.nodeId }),
      'app',
    );
    return true as const;
  });
  // The app list shows whether each app can be previewed.
  if (done === true) void notifyAppNavChanged(ownerId);
  return done;
}

export async function discardDraft(ownerId: string, id: string): Promise<boolean> {
  if (!(await ownsApp(ownerId, id))) return false;
  // The code's door (lockAppRow: manage of the app).
  const done = await db.transaction(async (tx) => {
    if (!(await lockAppRow(tx, ownerId, id))) return false;
    await tx
      .update(apps)
      .set({
        draftSource: null,
        draftUpdatedAt: null,
        draftUpdatedBy: null,
        draftBuild: null,
        restoredFromSeq: null,
        adoptedNextVersion: null,
      })
      .where(eq(apps.nodeId, id));
    return true;
  });
  if (done) void notifyAppNavChanged(ownerId);
  return done;
}

export class NoGreenBuildError extends Error {
  constructor() {
    super(
      'publishApp: draft has no successful build to publish — every source edit ' +
        'clears the build, so run a build after your last edit and before publishing',
    );
    this.name = 'NoGreenBuildError';
  }
}

/** A NoGreenBuildError for a draft build made before today's bundler rules
 *  (buildMeetsRules): it goes live only after a build under them. */
export class StaleBuildError extends NoGreenBuildError {
  constructor() {
    super();
    this.message =
      "publishApp: the draft's build was made before the app checks it would meet " +
      'today, so it cannot go live: run a build again, then publish';
    this.name = 'StaleBuildError';
  }
}

defineDomainError(NoGreenBuildError, {
  reason: 'the draft has no successful build to publish; the message says to build first',
  status: 409,
});

/**
 * Publish: promote `draft_source` → `source`, `draft_build` → `published_build`,
 * recompute `source_text`, clear the draft, bump version, fire the extractor.
 * Refuses if the draft hasn't been built green (NoGreenBuildError). Returns
 * the app's detail (unchanged when there was nothing to publish), or null if
 * the app doesn't exist.
 *
 * It ships the staged draft — or, when nothing is staged, a REBUILD of what is
 * already published.
 *
 * That second case is not a nicety. `app_build` compiles `draft ?? source`, so
 * building an app with no draft produces a green build OF THE PUBLISHED SOURCE.
 * Gating publish on the draft SOURCE left that build unpromotable: an app whose
 * code has not changed but whose BUNDLE is stale had no path to a fresh one
 * short of rewriting its own source back over itself.
 *
 * An example: a bundle built before builds emitted a CSS sidecar has none,
 * the frame serves `appCss` from that sidecar, and so the app renders with
 * NO STYLESHEET until it is rebuilt. The repair is a rebuild, which must be
 * publishable. Any change
 * to what a build EMITS — a source map, a second sidecar — strands every
 * existing app the same way, so the gate belongs on the build, not the source.
 *
 * Safe because the two cases write different things: with a draft, source and
 * bundle are promoted TOGETHER (they were built as a pair); without one, only
 * the bundle moves and the source it was built from is already published. The
 * pairing invariant that `apps-build-staleness.test.ts` guards — never ship new
 * source beside an old bundle — is untouched in both.
 */
/** Who published, and why (the version row's actor and note). */
export type PublishAppOpts = {
  note?: string | null;
  actor?: AppHistoryActor;
  /** The member a 'member' row names. */
  actorLoginId?: string | null;
  /** The summary this publish gives the app: the author's
   *  (@mantle/tools publish-summary.ts). Written in the publish's
   *  transaction, so the index the publish announces reads it. An author's
   *  summary is written even when there is nothing to publish (the item is
   *  looked at again). Without one, the app's extract job writes one. */
  summary?: PublishedSummary | null;
  /** The person has seen that another login wrote the draft last, or that
   *  no writer is recorded (AppDraftOtherAuthorError): publish it anyway. */
  confirmOtherAuthor?: boolean;
};

/**
 * The publish guard (owner, 2026-11-30): the draft's last writer
 * (apps.draft_updated_by) is not the login that publishes, or no writer is
 * recorded, and the call did not confirm. Nothing went live. One check, in
 * publishApp, under the row lock, so the web route and app_publish (every
 * surface) meet the same one. Not a rights rule: whoever may publish still
 * may, once they have seen whose draft it is.
 */
export class AppDraftOtherAuthorError extends Error {
  constructor(
    readonly draftUpdatedBy: string | null,
    readonly draftUpdatedByName: string | null,
    readonly draftUpdatedAt: string | null,
  ) {
    super(
      `${draftWriterText(draftUpdatedBy, draftUpdatedByName, draftUpdatedAt)} Publishing puts those changes live. ` +
        'Look at the draft first; to publish it anyway, publish again with confirmOtherAuthor: true.',
    );
    this.name = 'AppDraftOtherAuthorError';
  }
}

/** Who wrote the draft, in one sentence of the refusal. */
function draftWriterText(by: string | null, name: string | null, at: string | null): string {
  const when = at ? ` at ${at}` : '';
  if (!by) {
    return `This app's draft has no single recorded writer (changed${when}): more than one person changed it, or it was written before writers were recorded, or by a script or an assistant with no user, so it may hold another person's changes.`;
  }
  return `This app's draft was last changed by ${name ?? 'another login'} (login ${by})${when}, not by you.`;
}

defineDomainError(AppDraftOtherAuthorError, {
  reason:
    "the draft is another login's (or its writer is unknown) and the publish did not confirm; the message names the writer and how to confirm",
  status: 409,
  body: (e) => ({
    error: e.message,
    reason: 'draft_other_author',
    draftUpdatedBy: e.draftUpdatedBy,
    draftUpdatedByName: e.draftUpdatedByName,
    draftUpdatedAt: e.draftUpdatedAt,
  }),
  toolText: (e) =>
    `${draftWriterText(e.draftUpdatedBy, e.draftUpdatedByName, e.draftUpdatedAt)} Publishing puts those changes live. ` +
    'Tell the user whose draft it is (code_diff shows it against the live app). Only when the user says to publish it anyway, call app_publish again with confirm_other_author: true.',
});

/** Who a history row names: HISTORY_ACTORS (@mantle/client-types/role-names).
 *  'member' is a member author's own act; the row then
 *  names the login too. */
export type AppHistoryActor = HistoryActor;

export async function publishApp(
  ownerId: string,
  id: string,
  opts: PublishAppOpts = {},
): Promise<AppDetail | null> {
  // Under the row lock: an autosave that lands while this
  // runs waits for it and becomes the next draft, and one that landed before
  // is what is read here (and it cleared the build, so the publish refuses
  // rather than shipping the old build as the new source).
  const publisher = appLoginNow();
  let otherAuthor: { by: string | null; at: Date | null } | null = null;
  const published = await db.transaction(async (tx) => {
    const app = await lockAppRow(tx, ownerId, id);
    if (!app) return null;
    // The publish guard: the one check (AppDraftOtherAuthorError). Only a
    // draft carries another person's changes; a rebuild of the published
    // source does not.
    if (app.draft && app.draftUpdatedBy !== publisher) {
      otherAuthor = { by: app.draftUpdatedBy, at: app.draftUpdatedAt };
      if (!opts.confirmOtherAuthor) return 'other-author' as const;
    }
    // Nothing staged and no rebuild waiting: already published. A new
    // summary of the author's still lands: the extractor is asked to look
    // again once this commits (the code did not change, so no reset).
    if (!app.draft && !app.draftBuild && opts.summary?.source === 'author') {
      await writePublishedSummary(tx, id, opts.summary);
      return 'summary' as const;
    }
    if (!app.draft && !app.draftBuild) return false;
    if (!app.draftBuild?.ok) throw new NoGreenBuildError();
    if (!buildMeetsRules(app.draftBuild)) throw new StaleBuildError();
    await promote(tx, id, app.draft, app.draftBuild);
    if (opts.summary) await writePublishedSummary(tx, id, opts.summary);
    // The version this publish makes: the code
    // that just went live, appended in the same transaction.
    const code = {
      source: app.draft ?? app.source,
      draft: null,
      manifest: app.manifest,
      publishedBuild: app.draftBuild,
    };
    await insertNodeSnapshot(tx, {
      ownerId,
      nodeId: id,
      nodeKind: 'app',
      trigger: 'publish',
      note: opts.note?.trim().slice(0, 500) || null,
      actor: opts.actor ?? 'owner',
      actorLoginId: opts.actorLoginId ?? null,
      code,
      sourceHash: codeHash(code.source),
      restoredFrom: app.restoredFromSeq,
    });
    return true;
  });
  if (published === null) return null;
  const other = otherAuthor as { by: string | null; at: Date | null } | null;
  if (published === 'other-author' && other) {
    throw new AppDraftOtherAuthorError(
      other.by,
      await draftWriterName(ownerId, other.by),
      other.at?.toISOString() ?? null,
    );
  }
  if (published === 'summary') await resignalNode(id);
  else if (published) void notifyAppNavChanged(ownerId);
  // A confirmed publish of another login's draft: on the trail, on every
  // surface (who published, whose draft).
  if (published === true && other) {
    auditAct({
      loginId: publisher,
      action: 'app.publish_other_author',
      detail: {
        appId: id,
        draftUpdatedBy: other.by,
        draftUpdatedAt: other.at?.toISOString() ?? null,
      },
    });
  }
  return loadDetail(ownerId, id);
}

/**
 * An author's summary alone (Journal v3 J9), with nothing promoted: the
 * publish route's commit when no draft is staged, which never promotes a
 * staged rebuild. The summary is appAuthorSummary's (@mantle/tools
 * publish-summary.ts), as app_publish's is. Under the row lock, as a
 * publish; the extractor is asked to look again once it commits. Null when
 * the app is not found.
 */
export async function setAppAuthorSummary(
  ownerId: string,
  id: string,
  summary: PublishedSummary,
): Promise<AppDetail | null> {
  const found = await db.transaction(async (tx) => {
    if (!(await lockAppRow(tx, ownerId, id))) return false;
    await writePublishedSummary(tx, id, summary);
    return true;
  });
  if (!found) return null;
  await resignalNode(id);
  return loadDetail(ownerId, id);
}

/** The publish write itself: the staged draft (when there is one) and the
 *  build validated from it, promoted together. */
async function promote(
  tx: DbTx,
  id: string,
  published: AppSource | null,
  build: BuildRef,
): Promise<void> {
  // Only when a draft is actually staged. A build-only publish must not touch
  // the source — it was built from what is already there. Hoisted out of the
  // `.set({…})` rather than spread inline: the staleness tripwire parses those
  // payloads with a non-greedy match, and a nested `})` truncates what it sees.
  const sourceFields = published ? { source: published, sourceText: sourceToText(published) } : {};
  await tx
    .update(apps)
    .set({
      ...sourceFields,
      publishedBuild: build,
      draftSource: null,
      draftUpdatedAt: null,
      draftUpdatedBy: null,
      draftBuild: null,
      restoredFromSeq: null,
      // The draft was an update from the app's source box: live now.
      adoptedFrom: sql`case when ${apps.adoptedNextVersion} is null then ${apps.adoptedFrom}
        else ${apps.adoptedFrom} || jsonb_build_object('version', ${apps.adoptedNextVersion}, 'at', ${new Date().toISOString()}::text) end`,
      adoptedNextVersion: null,
      version: sql`${apps.version} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(apps.nodeId, id));
  await tx.update(nodes).set({ updatedAt: new Date() }).where(eq(nodes.id, id));
  // New live code: the index again (the kind registry's `indexed`),
  // announced when this transaction commits.
  await markContentChanged(tx, { id, type: 'app' }, ['source']);
}

/** The draft holds unpublished work, and a restore into it would drop that
 *  work: the caller must say to discard it. */
export class AppRestoreDraftError extends Error {
  constructor() {
    super(
      'the app has an unpublished draft, and this would replace it: pass discard_draft (or confirm in the editor) to drop the draft, or commit it first',
    );
    this.name = 'AppRestoreDraftError';
  }
}

defineDomainError(AppRestoreDraftError, {
  reason: 'a restore would replace unpublished work; the message says how to confirm',
  status: 409,
  body: (e) => ({ error: e.message, reason: 'draft' }),
});

/** A snapshot's code, as restore takes it. */
type RestorableCode = {
  source: AppSource;
  draft: AppSource | null;
  manifest: AppManifest;
  publishedBuild: BuildRef | null;
};

/**
 * The source box's newer code into an adopted app's DRAFT (app_adopt with
 * `update_app_id`): seen and published by a person as any draft is. Its code
 * was not written here, so the app's tools run at team rules again until an
 * Admin user trusts them, as an import's do; the allowlist does not change.
 * Refuses a draft already there unless `discardDraft`. The caller takes the
 * backup first. False: no such app, or one that was not adopted.
 */
export async function stageAdoptedUpdate(
  ownerId: string,
  id: string,
  source: AppSource,
  version: number,
  opts: { discardDraft?: boolean } = {},
): Promise<boolean> {
  assertSourceWithinLimits(source);
  return db.transaction(async (tx) => {
    const app = await lockAppRow(tx, ownerId, id);
    if (!app) return false;
    if (app.draft && !opts.discardDraft) throw new AppRestoreDraftError();
    const written = await tx
      .update(apps)
      .set({
        ...(app.authorLevel === 'team' ? {} : { authorLevel: 'team' as const }),
        draftSource: source,
        draftUpdatedAt: new Date(),
        draftUpdatedBy: appLoginNow(),
        draftBuild: null,
        restoredFromSeq: null,
        adoptedNextVersion: version,
        updatedAt: new Date(),
      })
      .where(and(eq(apps.nodeId, id), isNotNull(apps.adoptedFrom)))
      .returning({ id: apps.nodeId });
    return written.length > 0;
  });
}

/**
 * Code-only restore: the snapshot's code goes into
 * the DRAFT, never straight to live. The editor then previews and commits it
 * as usual, and that publish becomes a new version "restored from v{seq}".
 * The manifest does not change: the app has ONE allowlist, the live app's,
 * so restoring the old tools with the draft would grant them to the live app
 * at once. The caller names them instead; the
 * owner grants them with app_tools_set. The declared SQLite schema stays too
 * (it belongs to the live data).
 */
export async function restoreAppDraft(
  ownerId: string,
  id: string,
  code: RestorableCode,
  seq: number,
  opts: { discardDraft?: boolean } = {},
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const app = await lockAppRow(tx, ownerId, id);
    if (!app) return false;
    if (app.draft && !opts.discardDraft) throw new AppRestoreDraftError();
    await tx
      .update(apps)
      .set({
        draftSource: code.draft ?? code.source,
        draftUpdatedAt: new Date(),
        draftUpdatedBy: appLoginNow(),
        draftBuild: null,
        restoredFromSeq: seq,
        adoptedNextVersion: null,
        updatedAt: new Date(),
      })
      .where(eq(apps.nodeId, id));
    return true;
  });
}

/**
 * Full rollback: the snapshot's code goes LIVE with
 * the build it ran on, together with its declared schema, because that code
 * and the data restored beside it were known to work together. A draft the
 * snapshot held comes back as the draft (no build: build it to preview).
 * Appends the version "restored from v{seq}". The data half is
 * restoreAppDatabaseFile's.
 */
export async function restoreAppLive(
  ownerId: string,
  id: string,
  code: RestorableCode & { publishedBuild: BuildRef },
  seq: number,
  opts: { discardDraft?: boolean; actor?: AppHistoryActor; actorLoginId?: string | null } = {},
): Promise<boolean> {
  const done = await db.transaction(async (tx) => {
    const app = await lockAppRow(tx, ownerId, id);
    if (!app) return false;
    if (app.draft && !opts.discardDraft) throw new AppRestoreDraftError();
    await tx
      .update(apps)
      .set({
        source: code.source,
        sourceText: sourceToText(code.source),
        publishedBuild: code.publishedBuild,
        manifest: code.manifest,
        draftSource: code.draft,
        draftUpdatedAt: code.draft ? new Date() : null,
        draftUpdatedBy: code.draft ? appLoginNow() : null,
        draftBuild: null,
        restoredFromSeq: null,
        adoptedNextVersion: null,
        version: sql`${apps.version} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(apps.nodeId, id));
    await tx.update(nodes).set({ updatedAt: new Date() }).where(eq(nodes.id, id));
    await markContentChanged(tx, { id, type: 'app' }, ['source']);
    const live = {
      source: code.source,
      draft: null,
      manifest: code.manifest,
      publishedBuild: code.publishedBuild,
    };
    await insertNodeSnapshot(tx, {
      ownerId,
      nodeId: id,
      nodeKind: 'app',
      trigger: 'publish',
      note: `restored v${seq}`,
      actor: opts.actor ?? 'owner',
      actorLoginId: opts.actorLoginId ?? null,
      code: live,
      sourceHash: codeHash(code.source),
      restoredFrom: seq,
    });
    return true;
  });
  if (done) void notifyAppNavChanged(ownerId);
  return done;
}

/** The code a duplicate carries over: both trees, each with its build. */
export type InstallableAppCode = RestorableCode & { draftBuild: BuildRef | null };

/**
 * Give a just-created app another app's code (a duplicate, app-package.ts):
 * the published source with the build it runs on, the draft with its preview
 * build, and the manifest. Builds are content-addressed objects in this
 * brain's store, so a pair that was valid there is valid here. A published
 * build becomes the copy's first version, noted `opts.note`. A build made
 * before today's bundler rules (buildMeetsRules) is not carried over: a stale
 * published build leaves the copy's code in the draft, to be built again.
 */
export async function installAppCode(
  ownerId: string,
  id: string,
  code: InstallableAppCode,
  opts: { note: string; actor?: AppHistoryActor },
): Promise<boolean> {
  const pub = code.publishedBuild?.ok ? code.publishedBuild : null;
  const live = pub && buildMeetsRules(pub) ? pub : null;
  const draft = pub && !live ? (code.draft ?? code.source) : code.draft;
  const keptDraftBuild =
    code.draftBuild?.ok && !buildMeetsRules(code.draftBuild) ? null : code.draftBuild;
  const done = await db.transaction(async (tx) => {
    const app = await lockAppRow(tx, ownerId, id, { newApp: true });
    if (!app) return false;
    await tx
      .update(apps)
      .set({
        source: code.source,
        sourceText: sourceToText(code.source),
        publishedBuild: live,
        manifest: code.manifest,
        draftSource: draft,
        draftUpdatedAt: draft ? new Date() : null,
        draftUpdatedBy: draft ? appLoginNow() : null,
        draftBuild: keptDraftBuild,
        updatedAt: new Date(),
      })
      .where(eq(apps.nodeId, id));
    if (live) {
      // Live code it did not have: the index again, announced at commit.
      await markContentChanged(tx, { id, type: 'app' }, ['source']);
      await insertNodeSnapshot(tx, {
        ownerId,
        nodeId: id,
        nodeKind: 'app',
        trigger: 'publish',
        note: opts.note.slice(0, 500),
        actor: opts.actor ?? 'owner',
        code: { source: code.source, draft: null, manifest: code.manifest, publishedBuild: live },
        sourceHash: codeHash(code.source),
      });
    }
    return true;
  });
  return done;
}

/**
 * Delete an app. A `pre_delete` snapshot comes first (the code, the name and
 * look, and a copy of the database), and the app's history outlives it, so
 * for 30 days the app can come back from Recently deleted (app-trash.ts).
 * When that snapshot cannot be taken the app is NOT deleted. An app whose
 * database file was already lost keeps a code-only snapshot.
 */
export async function deleteApp(
  ownerId: string,
  id: string,
  opts: {
    actor?: AppHistoryActor;
    /** Who deletes it: a login other than the brain's owner, or a caller
     *  that names no login (loginId null), leaves it in the trash until the
     *  owner purges it
     *  (pre_delete meta.keepForOwner). Absent: the owner's own delete (the
     *  owner's routes and the system). */
    deletedBy?: { loginId: string | null; owner: boolean };
  } = {},
): Promise<boolean> {
  // A delete manages the app, asked first (once per path): the pre_delete
  // snapshot copies its database on disk and commits its row and
  // keepForOwner mark before the node's checked DELETE (0266 asks only at
  // the delete itself),
  // so a caller that may not delete the app leaves no history entry behind.
  await assertItemRight(id, 'manage');
  if (!(await ownsApp(ownerId, id))) return false;
  // Dynamic imports keep the server-only modules (node:fs, sqlite) out of the
  // content index / edge bundles.
  const broker = await import('./app-broker');
  const { createAppSnapshot } = await import('./app-snapshots');
  const keep = {
    trigger: 'pre_delete' as const,
    actor: opts.actor ?? 'owner',
    note: 'before delete',
  };
  const snap = await createAppSnapshot(ownerId, id, { ...keep, codeOnlyWhenLost: true });
  if (snap && opts.deletedBy && !opts.deletedBy.owner) {
    // In a scope (the Admin MCP surface) a typed write leaves the scope's
    // read pool, as every write does.
    await db
      .update(nodeSnapshots)
      .set({
        code: sql`jsonb_set(coalesce(code, '{}'::jsonb), '{meta}',
                     coalesce(code->'meta', '{}'::jsonb)
                     || jsonb_build_object('keepForOwner', true,
                                           'deletedBy', ${opts.deletedBy.loginId ?? null}::text))`,
      })
      .where(eq(nodeSnapshots.id, snap.id));
  }
  // The node goes first, then the live database file. Its
  // path is read now: the `app_databases` row cascades away with the node.
  // The snapshot files stay, with the history rows, for the trash.
  const dbPath = await broker.appDatabasePath(ownerId, id);
  // `apps` + `app_databases` cascade.
  await withDeadlockRetry(() =>
    withNodeDeleteHeads([id], (tx) => tx.delete(nodes).where(eq(nodes.id, id))),
  );
  if (dbPath) {
    try {
      await broker.removeAppDatabaseFiles(dbPath);
    } catch (err) {
      // The app is gone either way; a stray file is only disk.
      console.error(`[apps] app ${id} deleted, but its database file stayed:`, err);
    }
  }
  return true;
}

async function ownsApp(ownerId: string, id: string): Promise<boolean> {
  const [row] = await db
    .select({ id: nodes.id })
    .from(nodes)
    .where(and(eq(nodes.id, id), eq(nodes.ownerId, ownerId), eq(nodes.type, 'app')))
    .limit(1);
  return !!row;
}
