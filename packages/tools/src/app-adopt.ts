/**
 * Adopt an app of a shared workspace (docs/federation.md, "Adopt an app";
 * brain task f06dfc45, phase 3): a copy of its PUBLISHED code becomes an app
 * of this brain. Code only: no data and no tools come with it. It lands as a
 * DRAFT: code from another box runs for no one until a person publishes it. It
 * is read over the link as any shared read is (shared-read.ts: the caller's
 * scope holds the box, and the box decides what it shows), checked as a
 * package file from anywhere is, and made by the one import
 * (app-package-import.ts), so it starts at team rules with no tools.
 *
 * An update is the source's newer code in the copy's DRAFT: a backup first,
 * then a person compares and publishes. Nothing is ever taken on its own.
 */
import { createHash } from 'node:crypto';
import {
  declareAppSchema,
  getApp,
  notifyAppNavChanged,
  setAppPicture,
  stageAdoptedUpdate,
  type AppHistoryActor,
} from '@mantle/content';
import { checkAppSchemaScript } from '@mantle/content/app-broker';
import {
  APP_PACKAGE_FORMAT,
  APP_PACKAGE_VERSION,
  AppPackageError,
  isInt4,
  readPackageJson,
  takeAppImportSlot,
  type AppPackage,
} from '@mantle/content/app-package';
import { snapshotBeforeCodeChange } from '@mantle/content/app-snapshots';
import type { AppTrialBuild } from '@mantle/content/app-trial';
import { buildApp, loadRuntimeExports } from '@mantle/app-build';
import type { AdoptAppResponse, AppGuide, SharedAppPreview } from '@mantle/client-types';
import { projectAppIcon, projectAppTint } from '@mantle/content-core/app-nav';
import { assertItemRight } from '@mantle/db';
import { errorMessage, NET_TIMEOUTS, timeoutSignal, UUID_RE } from '@mantle/std';
import { log } from '@mantle/tracing';
import { buildAndStageApp } from './app-build-stage';
import { appCoverWebp } from './app-cover';
import { importOpenedPackage, sortDeclaredTools } from './app-package-import';
import { SHARED_SCREEN_CAP, sharedBoxes, sharedFile, sharedRead } from './shared-read';

const logger = log('app-adopt');

/** Why nothing was adopted. `draft`: the app has unpublished work, which the
 *  caller may say to replace. `schema`: the new version brings a script for
 *  the database, which the caller reads and answers with its hash. */
export type AdoptRefusal = {
  ok: false;
  error: string;
  reason?: 'draft' | 'schema';
  schema?: { sql: string; hash: string };
};
type Adopted = { ok: true; app: AdoptAppResponse };

/** One app of a linked box, as its app_get answers it. */
type SourceApp = Record<string, unknown> & { version: number };

/** The most of a header picture read from the box (it keeps 200 KB). */
const COVER_READ_MAX = 1024 * 1024;

async function readSourceApp(
  ownerId: string,
  peerId: string,
  appId: string,
  opts: { ws?: string; source?: boolean },
): Promise<{ ok: true; app: SourceApp } | AdoptRefusal> {
  const res = await sharedRead(
    ownerId,
    peerId,
    'app_get',
    { id: appId, ...(opts.source ? { include_source: true, live: true } : {}) },
    { ws: opts.ws, cap: SHARED_SCREEN_CAP },
  );
  if (!res.ok) return { ok: false, error: res.error };
  const app = res.output as SourceApp | null;
  if (!app || typeof app !== 'object') {
    return { ok: false, error: 'The linked box sent something that is not an app.' };
  }
  // Kept in an int4 column when an update is staged.
  if (!isInt4(app.version)) {
    return { ok: false, error: 'The linked box runs an older version. Update that box first.' };
  }
  return { ok: true, app };
}

const isPublished = (app: SourceApp) =>
  (app.publishedBuild as { ok?: unknown } | null | undefined)?.ok === true;

/** The app as a package: the one check of an app that was not made here. */
function packageOf(app: SourceApp): AppPackage {
  return readPackageJson({
    format: APP_PACKAGE_FORMAT,
    version: APP_PACKAGE_VERSION,
    app: {
      title: app.name,
      description: app.description,
      icon: projectAppIcon(app.icon),
      color: projectAppTint(app.color),
      tags: app.tags,
    },
    code: { source: app.source, draft: app.source, published: false },
    manifest: app.manifest,
    data: null,
  });
}

/** The Page or Present that explains the app there, checked: another box
 *  wrote it. */
function guideOf(value: unknown): AppGuide | null {
  const g = value as Partial<AppGuide> | null | undefined;
  return typeof g?.id === 'string' &&
    UUID_RE.test(g.id) &&
    (g.kind === 'page' || g.kind === 'present') &&
    typeof g.title === 'string'
    ? { id: g.id, kind: g.kind, title: g.title.slice(0, 200) }
    : null;
}

/** What the app is and what it needs here. Writes nothing. */
export async function previewSharedApp(
  ownerId: string,
  peerId: string,
  appId: string,
  ws?: string,
): Promise<{ ok: true; preview: SharedAppPreview } | AdoptRefusal> {
  const read = await readSourceApp(ownerId, peerId, appId, { ws });
  if (!read.ok) return read;
  const { app } = read;
  const manifest = (app.manifest ?? {}) as Record<string, unknown>;
  const declared = Array.isArray(manifest.toolSlugs) ? manifest.toolSlugs : [];
  const tools = await sortDeclaredTools(
    ownerId,
    declared.filter((s) => typeof s === 'string').slice(0, 100),
  );
  const text = (v: unknown) => (typeof v === 'string' && v ? v : null);
  return {
    ok: true,
    preview: {
      id: appId,
      title: text(app.name) ?? 'App',
      description: text(app.description),
      icon: projectAppIcon(app.icon) ?? null,
      color: projectAppTint(app.color) ?? null,
      tags: Array.isArray(app.tags) ? app.tags.filter((t) => typeof t === 'string') : [],
      coverAt: text(app.coverAt),
      previewAt: text(app.previewAt),
      guide: guideOf(app.guide),
      published: isPublished(app),
      version: app.version,
      hasData: !!text((manifest.sqlite as { schemaSql?: unknown } | undefined)?.schemaSql),
      tools: { here: tools.requestedToolSlugs, missing: tools.droppedToolSlugs },
    },
  };
}

/** The writing part, and a build, takes a turn of the import limit. Never held while the
 *  other box answers: a slow box would block every import here. */
async function inTurn<T>(run: () => Promise<T>): Promise<T | AdoptRefusal> {
  const release = takeAppImportSlot();
  if (!release) {
    return { ok: false, error: 'Another import is running. Try again when it is done.' };
  }
  try {
    return await run();
  } finally {
    release();
  }
}

/** A bad app is a refusal, not a fault. */
async function refusingBadApps(
  run: () => Promise<Adopted | AdoptRefusal>,
): Promise<Adopted | AdoptRefusal> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof AppPackageError) return { ok: false, error: err.message };
    throw err;
  }
}

/** Read the published app with its code, checked. */
async function readForCopy(
  ownerId: string,
  peerId: string,
  appId: string,
  ws?: string,
): Promise<{ ok: true; pkg: AppPackage; version: number } | AdoptRefusal> {
  const read = await readSourceApp(ownerId, peerId, appId, { ws, source: true });
  if (!read.ok) return read;
  if (!isPublished(read.app)) {
    return { ok: false, error: 'This app is not published there, so there is nothing to adopt.' };
  }
  return { ok: true, pkg: packageOf(read.app), version: read.app.version };
}

/** The published app built here, for a trial run in this box's own sandbox
 *  (@mantle/content app-trial.ts). Nothing is stored. */
export async function buildSharedApp(
  ownerId: string,
  from: { peerId: string; appId: string; ws?: string },
): Promise<{ ok: true; build: AppTrialBuild } | { ok: false; error: string }> {
  try {
    const read = await readForCopy(ownerId, from.peerId, from.appId, from.ws);
    if (!read.ok) return read;
    const { code, manifest } = read.pkg;
    const turn = await inTurn(async () => ({
      ok: true as const,
      res: await buildApp(code.source, { runtimeExports: await loadRuntimeExports() }),
    }));
    if (!turn.ok) return turn;
    const { res } = turn;
    if (!res.ok || !res.code) {
      return { ok: false, error: 'This app does not build on this box, so it cannot be shown.' };
    }
    // Does its box let this one read the app's data? Else it starts empty.
    const source = await readSharedAppData(ownerId, from, { sql: 'SELECT 1', params: [] });
    return {
      ok: true,
      build: {
        sourceWs: source.ok ? (from.ws ?? '') : null,
        code: res.code,
        css: res.css ?? '',
        schemaSql: manifest.sqlite?.schemaSql.trim() ?? '',
      },
    };
  } catch (err) {
    if (err instanceof AppPackageError) return { ok: false, error: err.message };
    throw err;
  }
}

/**
 * The rows of a shared app's own data on its box, for a preview of it. The
 * box decides with its `app_data_query`: read only, one statement, and only an
 * app whose MCP access an Admin user there turned on.
 */
export async function readSharedAppData(
  ownerId: string,
  from: { peerId: string; appId: string; ws?: string },
  stmt: { sql: string; params: unknown[] },
): Promise<{ ok: true; rows: unknown[] } | { ok: false; error: string }> {
  const res = await sharedRead(
    ownerId,
    from.peerId,
    'app_data_query',
    { app_id: from.appId, ...stmt },
    { ws: from.ws, cap: SHARED_SCREEN_CAP },
  );
  if (!res.ok) return { ok: false, error: res.error };
  const rows = (res.output as { rows?: unknown } | null)?.rows;
  return Array.isArray(rows)
    ? { ok: true, rows }
    : { ok: false, error: 'The linked box sent something that is not data.' };
}

/** Make a copy of a shared app here. The caller names where it lands, as
 *  every create does. */
export function adoptSharedApp(
  ownerId: string,
  from: { peerId: string; appId: string; ws?: string },
  opts: { title?: string; actor?: AppHistoryActor; authorLoginId?: string } = {},
): Promise<Adopted | AdoptRefusal> {
  return refusingBadApps(async () => {
    const read = await readForCopy(ownerId, from.peerId, from.appId, from.ws);
    if (!read.ok) return read;
    const peerId = from.peerId.toLowerCase();
    const box = (await sharedBoxes(ownerId)).find((b) => b.id === peerId)?.name ?? 'a linked box';
    const res = await inTurn(async () => ({
      ok: true as const,
      made: await importOpenedPackage(
        ownerId,
        { pkg: read.pkg, extractData: async () => null },
        {
          ...opts,
          withData: false,
          adoptedFrom: {
            peerId,
            box,
            appId: from.appId.toLowerCase(),
            ...(from.ws ? { ws: from.ws } : {}),
            version: read.version,
            at: new Date().toISOString(),
          },
        },
      ),
    }));
    if (!res.ok) return res;
    const { made } = res;
    await copyCover(ownerId, { ...from, peerId }, made.appId);
    return {
      ok: true,
      app: {
        id: made.appId,
        title: made.title,
        buildOk: made.build?.buildOk ?? null,
        heldToolSlugs: [],
        requestedToolSlugs: made.requestedToolSlugs,
        droppedToolSlugs: made.droppedToolSlugs,
      },
    };
  });
}

/** The header picture comes along, made again here. An app without one, or
 *  a picture this box cannot read, shows its icon. */
async function copyCover(
  ownerId: string,
  from: { peerId: string; appId: string; ws?: string },
  localId: string,
): Promise<void> {
  try {
    const res = await sharedFile(ownerId, from.peerId, from.appId, 'cover', {
      ws: from.ws,
      signal: timeoutSignal(NET_TIMEOUTS.adoptCover),
    });
    if (!res?.ok || !res.body) {
      await res?.body?.cancel();
      return;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > COVER_READ_MAX) return;
      chunks.push(chunk);
    }
    const webp = await appCoverWebp(Buffer.concat(chunks));
    if (webp) await setAppPicture(ownerId, localId, webp);
  } catch (err) {
    logger.warn('adopt: the header picture did not come along', err);
  }
}

/**
 * The source's newer code into the draft of an app that was adopted. When the
 * new version brings another schema, that is the other box's SQL on the live
 * data here: it runs only for a caller who saw this exact script
 * (`schemaHash`), after a backup that holds the data too.
 */
export function updateAdoptedApp(
  ownerId: string,
  id: string,
  opts: {
    discardDraft?: boolean;
    schemaHash?: string;
    actor?: AppHistoryActor;
    actorLoginId?: string | null;
  } = {},
): Promise<Adopted | AdoptRefusal> {
  return refusingBadApps(async () => {
    await assertItemRight(id, 'manage');
    const app = await getApp(ownerId, id);
    const from = app?.adoptedFrom;
    if (!app || !from) return { ok: false, error: 'This app is not a copy from a linked box.' };
    if (app.hasDraft && !opts.discardDraft) {
      return {
        ok: false,
        reason: 'draft',
        error: 'This app has an unpublished draft, and the update would replace it.',
      };
    }
    const read = await readForCopy(ownerId, from.peerId, from.appId, from.ws);
    if (!read.ok) return read;
    const { pkg, version } = read;
    if (version === from.version) {
      return { ok: false, error: `This app already has the newest version from ${from.box}.` };
    }
    return inTurn(async (): Promise<Adopted | AdoptRefusal> => {
      const schema = pkg.manifest.sqlite?.schemaSql.trim() ?? '';
      const newSchema = schema !== '' && schema !== app.manifest.sqlite?.schemaSql.trim();
      if (newSchema) {
        try {
          await checkAppSchemaScript(ownerId, id, schema);
        } catch (err) {
          return {
            ok: false,
            error: `The new version's database does not fit the data here, so nothing changed: ${errorMessage(err)}`,
          };
        }
        const hash = createHash('sha256').update(schema).digest('hex');
        if (opts.schemaHash !== hash) {
          return {
            ok: false,
            reason: 'schema',
            error: "The new version changes the app's database. Its script runs on the data here.",
            schema: { sql: schema, hash },
          };
        }
      }
      await snapshotBeforeCodeChange(ownerId, id, {
        trigger: 'pre_import',
        actor: opts.actor ?? 'owner',
        ...(opts.actorLoginId ? { actorLoginId: opts.actorLoginId } : {}),
        note: `before an update from ${from.box}`.slice(0, 500),
        withData: newSchema,
        codeOnlyWhenLost: true,
      });
      const staged = await stageAdoptedUpdate(ownerId, id, pkg.code.source, version, {
        discardDraft: opts.discardDraft,
      });
      if (!staged) return { ok: false, error: 'This app is not a copy from a linked box.' };
      if (newSchema) await declareAppSchema(ownerId, id, schema);
      const build = await buildAndStageApp(ownerId, id);
      void notifyAppNavChanged(ownerId);
      const granted = new Set(app.manifest.toolSlugs ?? []);
      const tools = await sortDeclaredTools(
        ownerId,
        (pkg.manifest.toolSlugs ?? []).filter((s) => !granted.has(s)),
      );
      return {
        ok: true,
        app: {
          id,
          title: app.title,
          buildOk: build?.buildOk ?? null,
          heldToolSlugs: [...granted],
          ...tools,
        },
      };
    });
  });
}
