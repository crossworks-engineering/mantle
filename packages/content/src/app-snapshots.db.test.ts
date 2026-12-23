/**
 * App history on Postgres (apps snapshots, Phase 2; migration 0219): publish
 * appends a version; a snapshot keeps the code and a copy of the database;
 * restore puts back the code (draft), the data, or both (live), always after
 * an undo snapshot; a version holds no data and cannot be deleted; the
 * automatic snapshots are pruned, the owner's are not; a restore marker
 * stops the app's SQL while the file is swapped; a deleted app waits in the
 * trash for 30 days and comes back with its id (Phase 3). Seeds its own owner and
 * apps on random ids; removes them.
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test packages/content/src/app-snapshots.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_BUILD_RULES } from '@mantle/db';
import { asSuperuser } from '@mantle/db/test-support';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

describe.skipIf(!URL)('app history on Postgres', () => {
  type Db = typeof import('@mantle/db');
  let m: Db;
  let admin: Parameters<Db['ensureViewerRoles']>[0];
  let apps: typeof import('./apps');
  let broker: typeof import('./app-broker');
  let snaps: typeof import('./app-snapshots');
  let dir = '';
  const owner = randomUUID();
  /** A second brain for the manual budget test: its sums see only its own rows. */
  const budgetOwner = randomUUID();
  /** Two member logins, for the per-member budget (audit B6). */
  const members = [randomUUID(), randomUUID()] as const;
  const tag = owner.slice(0, 8);
  const GREEN = {
    storageKey: 'attachments/aa/bb/test',
    sha256: 'test',
    builtAt: '2026-10-02T00:00:00.000Z',
    esbuildVersion: 'test',
    bytes: 1,
    ok: true,
    rules: APP_BUILD_RULES,
  };
  /** A build from before the bundler's checks it would meet today. */
  const OLD = { ...GREEN, rules: undefined };
  const schema = {
    schemaSql: 'CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, name TEXT);',
    schemaVersion: 1,
  };
  /** The store sweep over the app history folder, a grace period on (A3b
   *  part 2: a deleted, pruned or purged snapshot's file goes there, by its
   *  tombstone). */
  const sweepHistory = async () => {
    const { snapshotSweepSpecs } = await import('./store-sweep');
    const spec = snapshotSweepSpecs().find((x) => x.label === 'appsnap')!;
    return m.sweepOrphans(spec, {
      now: Date.now() + m.STORE_TOMBSTONE_GRACE_MS + m.STORE_SWEEP_GRACE_MS,
      allowMany: true,
    });
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    dir = await mkdtemp(path.join(tmpdir(), 'app-snapshots-db-'));
    process.env.APP_DB_DIR = dir;
    m = await import('@mantle/db');
    admin = (m.systemDb as unknown as { $client: typeof admin }).$client;
    apps = await import('./apps');
    broker = await import('./app-broker');
    snaps = await import('./app-snapshots');
    await asSuperuser()`insert into auth.users (id, email, password_hash, role) values
      (${owner}, ${`as-${tag}@example.invalid`}, 'x', 'admin')`;
    await admin`insert into spaces (id, kind, login_id) values (${owner}, 'brain', ${owner})`;
    await asSuperuser()`insert into auth.users (id, email, password_hash, role) values
      (${budgetOwner}, ${`asb-${tag}@example.invalid`}, 'x', 'admin')`;
    await admin`insert into spaces (id, kind, login_id)
                values (${budgetOwner}, 'brain', ${budgetOwner})`;
    for (const [i, id] of members.entries()) {
      await asSuperuser()`insert into auth.users (id, email, password_hash, role) values
        (${id}, ${`asm${i}-${tag}@example.invalid`}, 'x', 'member')`;
    }
  }, 60_000);

  afterAll(async () => {
    if (!admin) return;
    await admin`delete from nodes where owner_id in ${admin([owner, budgetOwner])}`;
    await admin`delete from spaces where login_id in ${admin([owner, budgetOwner])}`;
    await admin`delete from auth.users where id in ${admin([owner, budgetOwner, ...members])}`;
    await m.closeDb();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  /** An app with v1 published ("one") and one row in its database. */
  async function publishedApp(title: string) {
    const app = await apps.createApp(owner, { title: `${tag} ${title}` });
    await apps.writeDraftFile(owner, app.id, 'App.tsx', 'export default () => "one";');
    await apps.setManifest(owner, app.id, { sqlite: schema });
    await apps.setDraftBuild(owner, app.id, GREEN);
    await apps.publishApp(owner, app.id, { note: 'first', actor: 'owner' });
    await broker.appDbExec(owner, app.id, "INSERT INTO items (name) VALUES ('a')", [], schema);
    return app.id;
  }
  /** The live build made before today's bundler rules: what a box holds
   *  from before a rules bump (a publish refuses to make one now). */
  async function ageLiveBuild(id: string) {
    await admin`update apps set published_build = ${JSON.stringify(OLD)}::jsonb
                 where node_id = ${id}`;
  }
  const names = async (id: string) =>
    (await broker.appDbQuery(owner, id, 'SELECT name FROM items ORDER BY id', [], schema)).map(
      (r) => r.name,
    );

  it("keeps an app's header picture beside it, and takes it off again (migration 0418)", async () => {
    const id = await publishedApp('cover');
    const webp = Buffer.from('RIFF-a-small-webp');
    expect((await apps.getApp(owner, id))?.coverAt ?? null).toBeNull();
    expect(await apps.getAppPicture(owner, id, 'cover')).toBeNull();

    expect(await apps.setAppPicture(owner, id, 'cover', webp)).toBe(true);
    const kept = await apps.getAppPicture(owner, id, 'cover');
    expect(kept?.webp.equals(webp)).toBe(true);
    // The row names the picture by its time, never its bytes.
    const listed = (await apps.listApps(owner)).find((a) => a.id === id)!;
    expect(listed.coverAt).toBe(kept!.at);
    expect(listed).not.toHaveProperty('cover');
    expect(await apps.getApp(owner, id)).not.toHaveProperty('cover');

    // Another brain's id reads and writes nothing.
    expect(await apps.getAppPicture(budgetOwner, id, 'cover')).toBeNull();
    expect(await apps.setAppPicture(budgetOwner, id, 'cover', null)).toBe(false);
    await expect(
      apps.setAppPicture(owner, id, 'cover', Buffer.alloc(apps.APP_PICTURE_MAX_BYTES + 1)),
    ).rejects.toThrow(/too large/);
    expect((await apps.getAppPicture(owner, id, 'cover'))?.webp.equals(webp)).toBe(true);

    expect(await apps.setAppPicture(owner, id, 'cover', null)).toBe(true);
    expect(await apps.getAppPicture(owner, id, 'cover')).toBeNull();
  });

  it('publish appends a version; a snapshot keeps the code and the data', async () => {
    const id = await publishedApp('timeline');
    const snap = await snaps.createAppSnapshot(owner, id, { note: 'safe point' });
    expect(snap).toMatchObject({ seq: 2, kind: 'snapshot', hasData: true, note: 'safe point' });
    const list = await snaps.listAppSnapshots(owner, id);
    expect(list.map((e) => [e.seq, e.kind, e.trigger])).toEqual([
      [2, 'snapshot', 'manual'],
      [1, 'version', 'publish'],
    ]);
    expect(list[1]).toMatchObject({ note: 'first', hasData: false, fileCount: 1 });
    const file = await snaps.appSnapshotFile(owner, id, snap!.id);
    expect(file && existsSync(file.path)).toBe(true);
  });

  it('reads the line for an audit: row fields, a published tree by seq, the versions in order (code_diff, app_log, git export)', async () => {
    const id = await publishedApp('audit');
    // A code-tool write (an undo row, not an entry), a snapshot that keeps
    // the draft, then a second version.
    await apps.changeDraftSource(
      owner,
      id,
      (t) => ({ entry: t.entry, files: { ...t.files, 'App.tsx': 'export default () => "two";' } }),
      { actor: 'mcp', note: 'code_write App.tsx' },
    );
    await snaps.createAppSnapshot(owner, id, { note: 'keeps the draft' });
    await apps.setDraftBuild(owner, id, GREEN);
    await apps.publishApp(owner, id, { note: 'second', actor: 'owner' });

    const { lines, more } = await snaps.appHistoryLine(owner, id, { limit: 10 });
    expect(more).toBe(false);
    expect(lines.map((l) => [l.seq, l.kind, l.trigger, l.note])).toEqual([
      [lines[0]!.seq, 'version', 'publish', 'second'],
      [lines[1]!.seq, 'snapshot', 'manual', 'keeps the draft'],
      [1, 'version', 'publish', 'first'],
    ]);
    expect(lines.every((l) => l.trigger !== 'pre_code_edit')).toBe(true);
    expect(lines[2]).toMatchObject({ actor: 'owner', fileCount: 1, hasData: false });
    const page = await snaps.appHistoryLine(owner, id, {
      limit: 1,
      beforeSeq: lines[0]!.seq,
      versionsOnly: true,
    });
    expect(page).toMatchObject({ lines: [{ seq: 1 }], more: false });

    // The snapshot's published tree, never the draft it kept beside it.
    const snapSeq = lines[1]!.seq;
    const entry = await snaps.appHistorySource(owner, id, snapSeq);
    expect(entry?.source?.files['App.tsx']).toBe('export default () => "one";');
    expect(entry && 'draft' in entry).toBe(false);
    // A code-tool row is no entry.
    const [undo] = await admin<{ seq: number }[]>`select seq from node_snapshots
      where node_id = ${id} and trigger = 'pre_code_edit'`;
    expect(undo).toBeDefined();
    expect(await snaps.appHistorySource(owner, id, undo!.seq)).toBeNull();
    expect(await snaps.appHistorySource(randomUUID(), id, 1)).toBeNull();

    const versions = [];
    for await (const v of snaps.appVersionSources(owner, id)) versions.push(v);
    expect(versions.map((v) => [v.seq, v.note, v.source?.files['App.tsx']])).toEqual([
      [1, 'first', 'export default () => "one";'],
      [lines[0]!.seq, 'second', 'export default () => "two";'],
    ]);
  });

  it("a publish writes its summary with the code; an author's alone, with nothing to publish, lands too (J9)", async () => {
    const key = 'published' + '_summary';
    const app = await apps.createApp(owner, { title: `${tag} summary` });
    await apps.writeDraftFile(owner, app.id, 'App.tsx', 'export default () => "s";');
    await apps.setDraftBuild(owner, app.id, GREEN);
    const made = m.newPublishedSummary('Logs items.', 'publish', 'h1', 'cheap-model')!;
    await apps.publishApp(owner, app.id, { actor: 'owner', summary: made });
    const read = async () =>
      (
        await admin<{ s: { text: string; source: string } | null; work: string | null }[]>`
          select data->${key} as s, data->>'index_work' as work from nodes where id = ${app.id}`
      )[0]!;
    // In the publish's transaction, beside the 'extract' reset it survives.
    expect(await read()).toMatchObject({
      s: { text: 'Logs items.', source: 'publish' },
      work: 'extract',
    });

    // Nothing staged: an author's summary still lands; a generated one does not.
    const mine = m.newPublishedSummary('Mine.', 'author', 'h1')!;
    expect(await apps.publishApp(owner, app.id, { actor: 'owner', summary: mine })).not.toBeNull();
    expect((await read()).s).toMatchObject({ text: 'Mine.', source: 'author' });
    const late = m.newPublishedSummary('Late.', 'publish', 'h2', 'cheap-model')!;
    await apps.publishApp(owner, app.id, { actor: 'owner', summary: late });
    expect((await read()).s).toMatchObject({ text: 'Mine.', source: 'author' });

    // A later publish's generated summary never lands over the author's.
    await apps.writeDraftFile(owner, app.id, 'App.tsx', 'export default () => "t";');
    await apps.setDraftBuild(owner, app.id, GREEN);
    await apps.publishApp(owner, app.id, { actor: 'owner', summary: late });
    expect((await read()).s).toMatchObject({ text: 'Mine.', source: 'author' });
  });

  it("an author's summary alone (the publish route with no draft) never promotes a staged rebuild (J9 L2)", async () => {
    const key = 'published' + '_summary';
    const app = await apps.createApp(owner, { title: `${tag} summary only` });
    await apps.writeDraftFile(owner, app.id, 'App.tsx', 'export default () => "s";');
    await apps.setDraftBuild(owner, app.id, GREEN);
    await apps.publishApp(owner, app.id, { actor: 'owner' });
    // A rebuild of the published source, staged and not published.
    await apps.setDraftBuild(owner, app.id, {
      ...GREEN,
      storageKey: `${GREEN.storageKey}-rebuild`,
    });
    const before = (await apps.getApp(owner, app.id))!;
    expect(before.draftBuild).not.toBeNull();

    const mine = m.newPublishedSummary('Mine alone.', 'author', 'h1')!;
    expect(await apps.setAppAuthorSummary(owner, app.id, mine)).not.toBeNull();
    const after = (await apps.getApp(owner, app.id))!;
    expect(after.draftBuild).toEqual(before.draftBuild);
    expect(after.publishedBuild).toEqual(before.publishedBuild);
    const [r] = await admin<{ s: { text: string; source: string } | null }[]>`
      select data->${key} as s from nodes where id = ${app.id}`;
    expect(r!.s).toMatchObject({ text: 'Mine alone.', source: 'author' });
    const [v] = await admin<{ n: number }[]>`
      select count(*)::int as n from node_snapshots where node_id = ${app.id}`;
    expect(v!.n).toBe(1);
  });

  it('restores the data, after an undo snapshot that can restore it back', async () => {
    const id = await publishedApp('data');
    const before = await snaps.createAppSnapshot(owner, id);
    await broker.appDbExec(owner, id, "INSERT INTO items (name) VALUES ('b')", [], schema);
    expect(await names(id)).toEqual(['a', 'b']);

    const res = await snaps.restoreAppSnapshot(owner, id, before!.id, { mode: 'data', drainMs: 0 });
    expect(res).toMatchObject({ mode: 'data', code: null });
    expect(await names(id)).toEqual(['a']);

    // The undo snapshot holds the 'b' row: restoring it brings it back.
    await snaps.restoreAppSnapshot(owner, id, res!.undo!.id, { mode: 'data', drainMs: 0 });
    expect(await names(id)).toEqual(['a', 'b']);
  });

  it('restores the data when the live file is lost; the undo keeps the code (audit item 4)', async () => {
    const id = await publishedApp('lost');
    const before = await snaps.createAppSnapshot(owner, id);
    const live = (await broker.appDatabasePath(owner, id))!;
    await broker.removeAppDatabaseFiles(live);
    const quiet = console.error;
    console.error = () => {};
    try {
      const res = await snaps.restoreAppSnapshot(owner, id, before!.id, {
        mode: 'data',
        drainMs: 0,
      });
      expect(res?.undo).toMatchObject({ trigger: 'pre_restore', hasData: false });
      expect(res?.undo?.note).toMatch(/code only/);
    } finally {
      console.error = quiet;
    }
    expect(await names(id)).toEqual(['a']);
  });

  // Team apps follow-up: file side effects follow the transaction they
  // belong to (withSystemTx, a member's app change).
  it('withSystemTx runs afterCommit after the commit and afterRollback on a rollback', async () => {
    const seen: string[] = [];
    await m.withSystemTx(async () => {
      await m.afterCommit(() => seen.push('commit'));
      m.afterRollback(() => seen.push('rollback'));
      seen.push('inside');
    });
    expect(seen).toEqual(['inside', 'commit']);
    seen.length = 0;
    await expect(
      m.withSystemTx(async () => {
        await m.afterCommit(() => seen.push('commit'));
        m.afterRollback(() => seen.push('rollback'));
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(seen).toEqual(['rollback']);
  });

  it('a code restore that rolls back with its transaction leaves no pre_restore copy', async () => {
    const { readdirSync } = await import('node:fs');
    const id = await publishedApp('restore-undo');
    const v1 = (await snaps.listAppSnapshots(owner, id)).find((e) => e.trigger === 'publish');
    const dirOf = path.join(dir, '_snapshots', owner, id);
    const before = existsSync(dirOf) ? readdirSync(dirOf).length : 0;
    await expect(
      m.withSystemTx(async () => {
        await snaps.restoreAppSnapshot(owner, id, v1!.id, { mode: 'code', discardDraft: true });
        throw new Error('the caller failed after the restore');
      }),
    ).rejects.toThrow(/after the restore/);
    // The pre_restore row rolled back, and its database copy with it.
    expect(existsSync(dirOf) ? readdirSync(dirOf).length : 0).toBe(before);
    // Outside a transaction the copy stays: it is the way back.
    const res = await snaps.restoreAppSnapshot(owner, id, v1!.id, {
      mode: 'code',
      discardDraft: true,
    });
    expect(res?.undo?.hasData).toBe(true);
    expect(readdirSync(dirOf).length).toBe(before + 1);
  });

  it('a snapshot taken in a transaction that rolls back leaves no copy', async () => {
    const id = await publishedApp('copy-undo');
    let file: string | null = null;
    await expect(
      m.withSystemTx(async () => {
        const snap = await snaps.createAppSnapshot(owner, id, { note: 'gone' });
        file = (await snaps.appSnapshotFile(owner, id, snap!.id))!.path;
        expect(existsSync(file)).toBe(true);
        throw new Error('rolled back');
      }),
    ).rejects.toThrow('rolled back');
    expect(file && existsSync(file)).toBe(false);
  });

  it('a code restore goes to the draft, and the next publish says where it came from', async () => {
    const id = await publishedApp('code');
    await apps.writeDraftFile(owner, id, 'App.tsx', 'export default () => "two";');
    await apps.setDraftBuild(owner, id, GREEN);
    await apps.publishApp(owner, id);
    const v1 = (await snaps.listAppSnapshots(owner, id)).find((e) => e.seq === 1)!;

    await apps.writeDraftFile(owner, id, 'App.tsx', 'export default () => "wip";');
    await expect(
      snaps.restoreAppSnapshot(owner, id, v1.id, { mode: 'code', drainMs: 0 }),
    ).rejects.toBeInstanceOf(apps.AppRestoreDraftError);

    const res = await snaps.restoreAppSnapshot(owner, id, v1.id, {
      mode: 'code',
      discardDraft: true,
      drainMs: 0,
    });
    expect(res?.code).toBe('draft');
    const detail = await apps.getApp(owner, id);
    expect(detail?.draft?.files['App.tsx']).toContain('"one"');
    expect(detail?.source.files['App.tsx']).toContain('"two"');

    await apps.setDraftBuild(owner, id, GREEN);
    await apps.publishApp(owner, id);
    const top = (await snaps.listAppSnapshots(owner, id))[0]!;
    expect(top).toMatchObject({ kind: 'version', restoredFrom: 1 });
  });

  it('a code restore leaves the live tools alone and names the old ones (audit item 9)', async () => {
    const id = await publishedApp('tools');
    await apps.setManifest(owner, id, { toolSlugs: ['web_fetch'] });
    const old = await snaps.createAppSnapshot(owner, id);
    await apps.setManifest(owner, id, { toolSlugs: [] });
    const res = await snaps.restoreAppSnapshot(owner, id, old!.id, { mode: 'code', drainMs: 0 });
    expect(res).toMatchObject({ code: 'draft', declaredTools: ['web_fetch'] });
    expect((await apps.getAppRuntime(owner, id))?.manifest.toolSlugs).toEqual([]);
  });

  it('a full restore brings back the draft the snapshot held (audit, low)', async () => {
    const id = await publishedApp('full-draft');
    await apps.writeDraftFile(owner, id, 'App.tsx', 'export default () => "wip";');
    const snap = await snaps.createAppSnapshot(owner, id);
    await apps.discardDraft(owner, id);
    const res = await snaps.restoreAppSnapshot(owner, id, snap!.id, { mode: 'full', drainMs: 0 });
    expect(res?.code).toBe('live');
    const detail = await apps.getApp(owner, id);
    expect(detail?.source.files['App.tsx']).toContain('"one"');
    expect(detail?.draft?.files['App.tsx']).toContain('"wip"');
  });

  it('a full restore puts the code live with the data, as a new version', async () => {
    const id = await publishedApp('full');
    const snap = await snaps.createAppSnapshot(owner, id);
    await apps.writeDraftFile(owner, id, 'App.tsx', 'export default () => "two";');
    await apps.setDraftBuild(owner, id, GREEN);
    await apps.publishApp(owner, id);
    await broker.appDbExec(owner, id, "INSERT INTO items (name) VALUES ('c')", [], schema);

    const res = await snaps.restoreAppSnapshot(owner, id, snap!.id, { mode: 'full', drainMs: 0 });
    expect(res?.code).toBe('live');
    expect((await apps.getApp(owner, id))?.source.files['App.tsx']).toContain('"one"');
    expect(await names(id)).toEqual(['a']);
    const top = (await snaps.listAppSnapshots(owner, id))[0]!;
    expect(top).toMatchObject({
      kind: 'version',
      restoredFrom: snap!.seq,
      note: `restored v${snap!.seq}`,
    });
  });

  it("a full restore with a build from before today's app checks puts the code in the draft", async () => {
    const app = await apps.createApp(owner, { title: `${tag} stale` });
    await apps.writeDraftFile(owner, app.id, 'App.tsx', 'export default () => "old";');
    await apps.setManifest(owner, app.id, { sqlite: schema });
    await apps.setDraftBuild(owner, app.id, GREEN);
    await apps.publishApp(owner, app.id, { note: 'first', actor: 'owner' });
    await ageLiveBuild(app.id);
    await broker.appDbExec(owner, app.id, "INSERT INTO items (name) VALUES ('a')", [], schema);
    const snap = await snaps.createAppSnapshot(owner, app.id);
    await apps.writeDraftFile(owner, app.id, 'App.tsx', 'export default () => "new";');
    await apps.setDraftBuild(owner, app.id, GREEN);
    await apps.publishApp(owner, app.id);
    await broker.appDbExec(owner, app.id, "INSERT INTO items (name) VALUES ('b')", [], schema);

    const res = await snaps.restoreAppSnapshot(owner, app.id, snap!.id, {
      mode: 'full',
      drainMs: 0,
    });
    expect(res).toMatchObject({ code: 'draft', staleBuild: true });
    // The data is back; the live code is still today's build, the old code
    // waits in the draft to be built again.
    expect(await names(app.id)).toEqual(['a']);
    const detail = await apps.getApp(owner, app.id);
    expect(detail?.source.files['App.tsx']).toContain('"new"');
    expect(detail?.draft?.files['App.tsx']).toContain('"old"');
  });

  it("a publish refuses a draft build from before today's app checks", async () => {
    const app = await apps.createApp(owner, { title: `${tag} stale publish` });
    await apps.writeDraftFile(owner, app.id, 'App.tsx', 'export default () => "x";');
    await apps.setDraftBuild(owner, app.id, OLD);
    await expect(apps.publishApp(owner, app.id)).rejects.toBeInstanceOf(apps.StaleBuildError);
    await expect(apps.publishApp(owner, app.id)).rejects.toBeInstanceOf(apps.NoGreenBuildError);
    expect((await apps.getApp(owner, app.id))?.publishedBuild ?? null).toBeNull();
    await apps.setDraftBuild(owner, app.id, GREEN);
    expect(await apps.publishApp(owner, app.id)).not.toBeNull();
  });

  it("a copy of an app whose build is from before today's app checks gets its code in the draft", async () => {
    const pkg = await import('./app-package');
    const id = await publishedApp('stale copy');
    await ageLiveBuild(id);
    const copy = await pkg.duplicateApp(owner, id, { withData: false });
    const detail = await apps.getApp(owner, copy!.id);
    expect(detail?.publishedBuild ?? null).toBeNull();
    expect(detail?.draft?.files['App.tsx']).toContain('"one"');
    expect(detail?.draftBuild ?? null).toBeNull();
    // A copy of a current build stays live; an old draft build is left out.
    const freshId = await publishedApp('fresh copy');
    await apps.writeDraftFile(owner, freshId, 'App.tsx', 'export default () => "two";');
    await apps.setDraftBuild(owner, freshId, OLD);
    const fresh = await pkg.duplicateApp(owner, freshId, { withData: false });
    const copied = await apps.getApp(owner, fresh!.id);
    expect(copied?.publishedBuild?.ok).toBe(true);
    expect(copied?.draft?.files['App.tsx']).toContain('"two"');
    expect(copied?.draftBuild ?? null).toBeNull();
  });

  it('refuses a data restore from a version, and deleting a version', async () => {
    const id = await publishedApp('refusals');
    const v1 = (await snaps.listAppSnapshots(owner, id))[0]!;
    await expect(
      snaps.restoreAppSnapshot(owner, id, v1.id, { mode: 'data', drainMs: 0 }),
    ).rejects.toThrow(/holds no data/);
    await expect(snaps.deleteAppSnapshot(owner, id, v1.id)).rejects.toThrow(/stays/);
    const snap = await snaps.createAppSnapshot(owner, id);
    const file = (await snaps.appSnapshotFile(owner, id, snap!.id))!.path;
    expect(await snaps.deleteAppSnapshot(owner, id, snap!.id)).toBe(true);
    // The row goes now, the file with the store sweep (A3b part 2).
    expect(existsSync(file)).toBe(true);
    await sweepHistory();
    expect(existsSync(file)).toBe(false);
  });

  it('keeps the newest automatic snapshots only; the owner’s stay', async () => {
    const id = await publishedApp('prune');
    const mine = await snaps.createAppSnapshot(owner, id, { note: 'mine' });
    for (let i = 0; i < snaps.APP_SNAPSHOT_AUTO_KEEP + 2; i++) {
      await snaps.createAppSnapshot(owner, id, { trigger: 'pre_schema', actor: 'agent' });
    }
    const list = await snaps.listAppSnapshots(owner, id, { limit: 500 });
    expect(list.filter((e) => e.trigger === 'pre_schema')).toHaveLength(
      snaps.APP_SNAPSHOT_AUTO_KEEP,
    );
    expect(list.some((e) => e.id === mine!.id)).toBe(true);
    // requireData: an app with no database file yet takes no automatic one.
    const empty = await apps.createApp(owner, { title: `${tag} empty` });
    expect(
      await snaps.createAppSnapshot(owner, empty.id, { trigger: 'pre_schema', requireData: true }),
    ).toBeNull();
  });

  it('a prune never removes a snapshot taken while it runs (audit item 3)', async () => {
    const id = await publishedApp('prune-race');
    for (let i = 0; i < snaps.APP_SNAPSHOT_AUTO_KEEP; i++) {
      await snaps.createAppSnapshot(owner, id, { trigger: 'pre_schema', actor: 'agent' });
    }
    // Several at once, each pruning after itself; the pre_delete among them
    // (what the trash restores from) must survive every prune.
    const made = await Promise.all([
      ...Array.from({ length: 5 }, () =>
        snaps.createAppSnapshot(owner, id, { trigger: 'pre_schema', actor: 'agent' }),
      ),
      snaps.createAppSnapshot(owner, id, { trigger: 'pre_delete', actor: 'owner' }),
    ]);
    const list = await snaps.listAppSnapshots(owner, id, { limit: 500 });
    const auto = list.filter((e) => e.trigger !== 'publish');
    expect(auto).toHaveLength(snaps.APP_SNAPSHOT_AUTO_KEEP);
    for (const s of made)
      expect(
        auto.some((e) => e.id === s!.id),
        s!.trigger,
      ).toBe(true);
    // Every kept row has its file; no removed row left one behind once the
    // store sweep has run (A3b part 2: a pruned row's file goes there).
    await sweepHistory();
    const { readdirSync } = await import('node:fs');
    expect(readdirSync(path.join(dir, '_snapshots', owner, id))).toHaveLength(auto.length);
  });

  it('pre_mcp_write snapshots are their own line: they never push out the others (M1 audit, medium 2)', async () => {
    const id = await publishedApp('mcp line');
    const nightly = await snaps.createAppSnapshot(owner, id, {
      trigger: 'nightly',
      actor: 'system',
    });
    const schemaOne = await snaps.createAppSnapshot(owner, id, {
      trigger: 'pre_schema',
      actor: 'agent',
    });
    for (let i = 0; i < snaps.APP_SNAPSHOT_MCP_KEEP + 6; i++) {
      await snaps.createAppSnapshot(owner, id, { trigger: 'pre_mcp_write', actor: 'mcp' });
    }
    const list = await snaps.listAppSnapshots(owner, id, { limit: 500 });
    expect(list.filter((e) => e.trigger === 'pre_mcp_write')).toHaveLength(
      snaps.APP_SNAPSHOT_MCP_KEEP,
    );
    expect(list.some((e) => e.id === nightly!.id)).toBe(true);
    expect(list.some((e) => e.id === schemaOne!.id)).toBe(true);
    // And the hourly rule: one per window, checked under the lock.
    const since = new Date(Date.now() - 60_000);
    const again = await snaps.createAppSnapshot(owner, id, {
      trigger: 'pre_mcp_write',
      actor: 'mcp',
      onlyIfNoneSince: since,
    });
    expect(again).toBeNull();
  });

  it('automatic snapshots stay within APP_SNAPSHOT_AUTO_MAX_MB; the newest always stays (audit item 11)', async () => {
    const id = await publishedApp('budget');
    await broker.appDbExec(
      owner,
      id,
      'INSERT INTO items (name) VALUES (?)',
      ['x'.repeat(400_000)],
      schema,
    );
    process.env.APP_SNAPSHOT_AUTO_MAX_MB = '1';
    try {
      for (let i = 0; i < 4; i++) {
        await snaps.createAppSnapshot(owner, id, { trigger: 'pre_schema', actor: 'agent' });
      }
    } finally {
      delete process.env.APP_SNAPSHOT_AUTO_MAX_MB;
    }
    const auto = (await snaps.listAppSnapshots(owner, id)).filter(
      (e) => e.trigger === 'pre_schema',
    );
    expect(auto).toHaveLength(2);
    expect(auto.reduce((n, e) => n + (e.dbBytes ?? 0), 0)).toBeLessThanOrEqual(1024 * 1024);
  });

  it('the manual budget counts the owner’s own manual snapshots only (L22, N7)', async () => {
    const o = budgetOwner;
    const app = await apps.createApp(o, { title: `${tag} manual budget` });
    await apps.writeDraftFile(o, app.id, 'App.tsx', 'export default () => "one";');
    await apps.setManifest(o, app.id, { sqlite: schema });
    await apps.setDraftBuild(o, app.id, GREEN);
    await apps.publishApp(o, app.id, { actor: 'owner' });
    // A copy of this database is over 1 MB: one copy fills a 1 MB budget.
    await broker.appDbExec(
      o,
      app.id,
      'INSERT INTO items (name) VALUES (?)',
      ['x'.repeat(1_200_000)],
      schema,
    );
    process.env.APP_SNAPSHOT_MAX_MB = '1';
    try {
      // A member-era manual snapshot (an Accept moves these in with the
      // app), an automatic one before a schema change and an MCP undo one.
      await snaps.createAppSnapshot(o, app.id, { actor: 'member', note: 'member era' });
      await snaps.createAppSnapshot(o, app.id, { trigger: 'pre_schema', actor: 'agent' });
      await snaps.createAppSnapshot(o, app.id, { trigger: 'pre_mcp_write', actor: 'mcp' });
      // None of them counts against the admin's Take snapshot.
      const own = await snaps.createAppSnapshot(o, app.id, { note: 'admin' });
      expect(own).toMatchObject({ trigger: 'manual', hasData: true });
      // The admin's own copies still do.
      await expect(snaps.createAppSnapshot(o, app.id)).rejects.toBeInstanceOf(
        snaps.AppSnapshotBudgetError,
      );
      // A member's budget counts members' copies, and says what frees it:
      // their own delete (access matrix N6).
      await expect(snaps.createAppSnapshot(o, app.id, { actor: 'member' })).rejects.toThrow(
        /my_app_snapshot_delete/,
      );
      // Per member login (audit B6): one member's copies never fill another's.
      const [first, second] = members;
      await snaps.createAppSnapshot(o, app.id, { actor: 'member', actorLoginId: first });
      await expect(
        snaps.createAppSnapshot(o, app.id, { actor: 'member', actorLoginId: first }),
      ).rejects.toThrow(/my_app_snapshot_delete/);
      const other = await snaps.createAppSnapshot(o, app.id, {
        actor: 'member',
        actorLoginId: second,
      });
      expect(other).toMatchObject({ trigger: 'manual' });
    } finally {
      delete process.env.APP_SNAPSHOT_MAX_MB;
    }
  });

  it('each row names the login that made it, and the list shows the name', async () => {
    const id = await publishedApp('who');
    // A login acts (a web request, an MCP call): its row names it, though
    // the caller passed no actorLoginId (the app history panel's "who").
    const snap = (await m.runAsActor(m.loginActor(owner, 'owner'), () =>
      snaps.createAppSnapshot(owner, id, { note: 'by hand' }),
    ))!;
    expect(snap.actorLoginId).toBe(owner);
    const list = await m.runAsActor(m.loginActor(owner, 'owner'), () =>
      snaps.listAppSnapshots(owner, id),
    );
    const row = list.find((s) => s.id === snap.id)!;
    expect(row.actorLoginId).toBe(owner);
    expect(row.actorName).toEqual(expect.any(String));
    // MantleOS's own rows (nightly) name nobody, a login bound or not.
    const nightly = (await m.runAsActor(m.loginActor(owner, 'owner'), () =>
      snaps.createAppSnapshot(owner, id, { trigger: 'nightly', actor: 'system' }),
    ))!;
    expect(nightly.actorLoginId).toBeNull();
    // No login reads: the list names nobody.
    const bare = await snaps.listAppSnapshots(owner, id);
    expect(bare.find((s) => s.id === snap.id)!.actorName).toBeNull();
  });

  it('a fresh restore marker stops the app’s SQL; a stale one is ignored', async () => {
    const id = await publishedApp('marker');
    const live = (await broker.appDatabasePath(owner, id))!;
    await writeFile(`${live}.restoring`, 'x');
    await expect(broker.appDbQuery(owner, id, 'SELECT 1', [], schema)).rejects.toBeInstanceOf(
      broker.AppDbRestoringError,
    );
    const { utimes } = await import('node:fs/promises');
    const old = new Date(Date.now() - 10 * 60_000);
    await utimes(`${live}.restoring`, old, old);
    expect(await names(id)).toEqual(['a']);
    expect(existsSync(`${live}.restoring`)).toBe(false);
  });

  it('a deleted app waits in the trash and comes back with its id, code and data (Phase 3)', async () => {
    const trash = await import('./app-trash');
    const id = await publishedApp('trash');
    const snap = await snaps.createAppSnapshot(owner, id);
    const kept = (await snaps.appSnapshotFile(owner, id, snap!.id))!.path;
    await apps.deleteApp(owner, id);
    expect(await apps.getApp(owner, id)).toBeNull();
    // The history and its files outlive the app.
    expect(existsSync(kept)).toBe(true);
    const listed = (await trash.listDeletedApps(owner)).find((d) => d.id === id);
    expect(listed).toMatchObject({ title: `${tag} trash`, hasData: true });

    const back = await trash.restoreDeletedApp(owner, id);
    expect(back).toEqual({ id, title: `${tag} trash` });
    expect((await apps.getApp(owner, id))?.source.files['App.tsx']).toContain('"one"');
    expect(await names(id)).toEqual(['a']);
    expect((await trash.listDeletedApps(owner)).some((d) => d.id === id)).toBe(false);
    // The history line carries on: the restore is its newest version.
    expect((await snaps.listAppSnapshots(owner, id))[0]).toMatchObject({ kind: 'version' });
    await expect(trash.restoreDeletedApp(owner, id)).rejects.toThrow(/not deleted/);
  });

  it("a deleted app whose build is from before today's app checks comes back in the draft", async () => {
    const trash = await import('./app-trash');
    const id = await publishedApp('stale trash');
    await ageLiveBuild(id);
    await apps.deleteApp(owner, id);
    const back = await trash.restoreDeletedApp(owner, id);
    expect(back).toEqual({ id, title: `${tag} stale trash`, staleBuild: true });
    const detail = await apps.getApp(owner, id);
    expect(detail?.publishedBuild ?? null).toBeNull();
    expect(detail?.draft?.files['App.tsx']).toContain('"one"');
    expect(await names(id)).toEqual(['a']);
  });

  it('purges a deleted app for good: now on request, or after the 30 days', async () => {
    const trash = await import('./app-trash');
    const a = await publishedApp('purge-now');
    const b = await publishedApp('purge-later');
    await apps.deleteApp(owner, a);
    await apps.deleteApp(owner, b);
    const { purgeDeletedApp } = await import('./test-support/app-trash');
    expect(await purgeDeletedApp(owner, a)).toBe(true);
    expect(await snaps.listAppSnapshots(owner, a)).toEqual([]);
    await sweepHistory();
    expect(existsSync(path.join(dir, '_snapshots', owner, a))).toBe(false);

    const later = new Date(Date.now() + (trash.APP_TRASH_DAYS + 1) * 86_400_000);
    expect(
      (await trash.purgeExpiredDeletedApps({ dryRun: true, now: later })).apps,
    ).toBeGreaterThan(0);
    await trash.purgeExpiredDeletedApps({ now: later });
    expect(await snaps.listAppSnapshots(owner, b)).toEqual([]);
    expect(await trash.restoreDeletedApp(owner, b)).toBeNull();
  });
});
