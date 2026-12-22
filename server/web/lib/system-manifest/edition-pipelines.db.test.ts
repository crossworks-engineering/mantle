/**
 * An edition's own pipelines install by themselves (installEditionPipelines,
 * docs/editions.md), on one migrated scratch database with a made-up mount
 * folder (MANTLE_PIPELINES_DIR) and a public sample edition: a package
 * whose read throws, one on a built-in's id, and the Bun template of
 * docs/pipeline-template.
 *  - the first run installs the template (its row, its folder), sends no
 *    request and asks for no file work (nothing on the channels the
 *    extractor listens to); the package that throws and the one on a
 *    built-in's id are logged, and the one after them still installs;
 *  - a second run writes nothing;
 *  - a higher version an Admin installed is kept;
 *  - a curated box installs none;
 *  - the boot reconcile (reconcileOwner) runs the install.
 * The tests run in order: each starts from what the one before left.
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test server/web/lib/system-manifest/edition-pipelines.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

const TEMPLATE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../docs/pipeline-template/bun',
);
const FILES: Record<string, string> = Object.fromEntries(
  readdirSync(TEMPLATE).map((n) => [n, readFileSync(path.join(TEMPLATE, n), 'utf8')]),
);
/** The template with other manifest fields. */
const withManifest = (patch: Record<string, unknown>) => ({
  files: {
    ...FILES,
    'pipeline.json': JSON.stringify({
      ...(JSON.parse(FILES['pipeline.json']!) as object),
      ...patch,
    }),
  },
});
/** A package whose install throws (checkPackage reads `files`). */
const BROKEN = {
  get files(): never {
    throw new Error('sample edition: a broken package');
  },
};
/** The sample edition: the two packages that fail first, then the template. */
const SAMPLE = [BROKEN, withManifest({ id: 'sheet' }), { files: FILES }];
/** The channels a request asks for file work on (content-changed.ts). */
const WORK_CHANNELS = ['node_ingested', 'pipeline_run', 'archive_extract'];

describe.skipIf(!URL)("an edition's own pipelines install by themselves", () => {
  type Ts = typeof import('@mantle/db/test-support');
  let scratch: Awaited<ReturnType<Ts['createMigratedScratchDatabase']>> | undefined;
  let ts: Ts;
  let m: typeof import('@mantle/db');
  let seed: typeof import('./seed');
  let dir = '';
  let mount = '';
  const owner = randomUUID();
  const tag = `edp${randomUUID().slice(0, 6)}`;

  const x = async <T>(q: ReturnType<typeof sql>): Promise<T[]> =>
    (await m.systemDb.execute(q)) as unknown as T[];
  /** The own packages of the box: id, version, and when the row was written. */
  const stored = () =>
    x<{ id: string; version: string; at: string }>(sql`
      select pipeline_id as id,
             (package->'files'->>'pipeline.json')::jsonb->>'version' as version,
             updated_at::text as at
        from pipeline_state
       where owner_id = ${owner} and package is not null order by pipeline_id`);
  const heard: string[] = [];
  let unlisten: () => Promise<void> = async () => {};
  const client = () =>
    (m.systemDb as unknown as { $client: Parameters<Ts['notifyBarrier']>[0] }).$client;
  /** What reached the work channels since the last call (the barriers' own
   *  sentinels left out): every notification committed before this call. */
  const asked = async () => {
    const mine = new Set<string>();
    for (const channel of WORK_CHANNELS) {
      await ts.notifyBarrier(client(), channel, {
        seen: (sentinel) => {
          mine.add(sentinel);
          return heard.includes(sentinel);
        },
      });
    }
    return heard.splice(0).filter((p) => !mine.has(p));
  };
  const folder = (version: string) => path.join(mount, 'lx9-logger', version, 'pipeline.json');

  beforeAll(async () => {
    ts = await import('@mantle/db/test-support');
    scratch = await ts.createMigratedScratchDatabase(URL!);
    dir = await mkdtemp(path.join(tmpdir(), 'edition-pipelines-'));
    mount = path.join(dir, 'pipelines');
    await mkdir(mount, { recursive: true });
    process.env.MANTLE_PIPELINES_DIR = mount;
    process.env.DATABASE_URL = scratch.url;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    delete process.env.MANTLE_PIPELINES;
    vi.doMock('./edition', () => ({
      EDITION_MANIFEST: {
        skills: [],
        toolGroups: [],
        agents: [],
        workers: [],
        httpTools: [],
        recallMaps: [],
        pipelines: SAMPLE,
      },
    }));
    m = await import('@mantle/db');
    seed = await import('./seed');
    await x(sql`insert into auth.users (id, email, password_hash, is_owner, role, display_name)
      values (${owner}, ${`${tag}-o@example.invalid`}, 'x', true, 'admin', 'Owner')`);
    await x(sql`insert into spaces (id, kind, login_id) values (${owner}, 'brain', ${owner})
      on conflict (id) do nothing`);
    // The key a provisioned brain has (reconcileOwner provisions specialists).
    await x(sql`insert into api_keys (id, user_id, service, label, key_enc)
      values (${randomUUID()}, ${owner}, 'openrouter', 'default', '\\x00'::bytea)`);
    await ts.runWorkspacesSwitch();
    const subs = await Promise.all(
      WORK_CHANNELS.map((channel) => client().listen(channel, (p: string) => heard.push(p))),
    );
    unlisten = async () => {
      await Promise.all(subs.map((sub) => sub.unlisten()));
    };
  }, 240_000);

  afterAll(async () => {
    vi.doUnmock('./edition');
    await unlisten();
    await m?.closeDb();
    await scratch?.drop();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('installs the package, asks for no file work, and goes on past a failed package', async () => {
    // No request leaves the process (the proof POST /api/pipelines has in
    // its own test), and nothing asks the extractor for a read.
    await asked();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    expect(await seed.installEditionPipelines(owner)).toEqual(['lx9-logger']);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    expect(await asked()).toEqual([]);
    // The built-in keeps its code: no package was stored on its id.
    expect((await stored()).map((r) => [r.id, r.version])).toEqual([['lx9-logger', '1.0.0']]);
    expect(existsSync(folder('1.0.0'))).toBe(true);
    expect(existsSync(path.join(mount, 'sheet'))).toBe(false);
  });

  it('writes nothing on a second run', async () => {
    const was = await stored();
    expect(await seed.installEditionPipelines(owner)).toEqual(['lx9-logger']);
    expect(await stored()).toEqual(was);
    expect(await asked()).toEqual([]);
  });

  it('keeps a higher version an Admin installed', async () => {
    const { installPipeline } = await import('@mantle/tools');
    const byHand = await installPipeline(owner, owner, withManifest({ version: '2.0.0' }));
    expect(byHand.ok).toBe(true);
    expect(await seed.installEditionPipelines(owner)).toEqual([]);
    expect((await stored()).map((r) => [r.id, r.version])).toEqual([['lx9-logger', '2.0.0']]);
    expect(existsSync(folder('2.0.0'))).toBe(true);
  });

  it('installs none on a curated box', async () => {
    const { removePipeline } = await import('@mantle/tools');
    expect((await removePipeline(owner, 'lx9-logger')).ok).toBe(true);
    process.env.MANTLE_PIPELINES = 'curated';
    try {
      expect(await seed.installEditionPipelines(owner)).toEqual([]);
      expect(await stored()).toEqual([]);
    } finally {
      delete process.env.MANTLE_PIPELINES;
    }
  });

  it('is a step of the boot reconcile', async () => {
    const { reconcileOwner } = await import('./reconcile');
    const out = await reconcileOwner(owner);
    expect(out.editionPipelines).toEqual(['lx9-logger']);
    expect((await stored()).map((r) => [r.id, r.version])).toEqual([['lx9-logger', '1.0.0']]);
  }, 240_000);
});
