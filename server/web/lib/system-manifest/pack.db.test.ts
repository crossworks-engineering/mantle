/**
 * Every list of a settings pack reaches the brain (pack.ts, docs/editions.md
 * "The settings pack"), on one migrated scratch database, with the public
 * sample pack (__fixtures__/sample-pack) and, added here, the Bun template
 * of docs/pipeline-template as its own pipeline:
 *  - the onboarding seed (seedToolCapabilities, applyManifest,
 *    seedManifestWorkers, seedManifestRecallMaps, installEditionPipelines)
 *    writes its HTTP tool, tool group, skill, agent, worker, Recall map and
 *    pipeline;
 *  - the boot reconcile (reconcileOwner) writes them again after they are
 *    gone (the Recall map once per brain, as a base map).
 * The tests run in order: each starts from what the one before left.
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test server/web/lib/system-manifest/pack.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { cpSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

const SAMPLE = path.join(__dirname, '__fixtures__', 'sample-pack');
const TEMPLATE = path.resolve(__dirname, '../../../../docs/pipeline-template/bun');

describe.skipIf(!URL)('a settings pack reaches the seed and the reconcile', () => {
  type Ts = typeof import('@mantle/db/test-support');
  let scratch: Awaited<ReturnType<Ts['createMigratedScratchDatabase']>> | undefined;
  let m: typeof import('@mantle/db');
  let seed: typeof import('./seed');
  let dir = '';
  const owner = randomUUID();
  const tag = `pck${randomUUID().slice(0, 6)}`;

  const x = async <T>(q: ReturnType<typeof sql>): Promise<T[]> =>
    (await m.systemDb.execute(q)) as unknown as T[];

  /** What of the pack the brain holds, list by list. */
  const held = async () => {
    const one = async (q: ReturnType<typeof sql>) => (await x<{ n: number }>(q))[0]?.n ?? 0;
    return {
      httpTool: await one(
        sql`select count(*)::int as n from tools where owner_id = ${owner} and slug = 'sample_pack_lookup'`,
      ),
      toolGroup: await one(
        sql`select count(*)::int as n from tool_groups where owner_id = ${owner} and slug = 'sample-pack-lookup'`,
      ),
      skill: await one(
        sql`select count(*)::int as n from skills where owner_id = ${owner} and slug = 'sample-pack-skill'`,
      ),
      agent: await one(
        sql`select count(*)::int as n from agents where owner_id = ${owner} and slug = 'sample-pack-agent'`,
      ),
      worker: await one(
        sql`select count(*)::int as n from ai_workers where owner_id = ${owner} and kind = 'embedding' and name = 'Sample pack embedder'`,
      ),
      recallMap: await one(
        sql`select count(*)::int as n from recall_maps where owner_id = ${owner} and title = 'Sample pack map'`,
      ),
      pipeline: await one(
        sql`select count(*)::int as n from pipeline_state where owner_id = ${owner} and pipeline_id = 'lx9-logger' and package is not null`,
      ),
    };
  };
  const ALL = {
    httpTool: 1,
    toolGroup: 1,
    skill: 1,
    agent: 1,
    worker: 1,
    recallMap: 1,
    pipeline: 1,
  };

  beforeAll(async () => {
    ts = await import('@mantle/db/test-support');
    scratch = await ts.createMigratedScratchDatabase(URL!);
    dir = await mkdtemp(path.join(tmpdir(), 'pack-db-'));
    // The sample pack, with the pipeline template as its own pipeline.
    const pack = path.join(dir, 'edition-pack');
    cpSync(SAMPLE, pack, { recursive: true });
    const files = Object.fromEntries(
      readdirSync(TEMPLATE).map((n) => [n, readFileSync(path.join(TEMPLATE, n), 'utf8')]),
    );
    writeFileSync(path.join(pack, 'manifest', 'pipelines.json'), JSON.stringify([{ files }]));
    const mount = path.join(dir, 'pipelines');
    await mkdir(mount, { recursive: true });
    process.env.MANTLE_EDITION_PACK_DIR = pack;
    process.env.MANTLE_PIPELINES_DIR = mount;
    process.env.DATABASE_URL = scratch.url;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    delete process.env.MANTLE_PIPELINES;
    m = await import('@mantle/db');
    seed = await import('./seed');
    const { EDITION_PACK } = await import('./manifest');
    expect(EDITION_PACK.errors).toEqual([]);
    expect(EDITION_PACK.counts.pipelines).toBe(1);
    await x(sql`insert into auth.users (id, email, password_hash, is_owner, role, display_name)
      values (${owner}, ${`${tag}-o@example.invalid`}, 'x', true, 'admin', 'Owner')`);
    await x(sql`insert into spaces (id, kind, login_id) values (${owner}, 'brain', ${owner})
      on conflict (id) do nothing`);
    // The key a provisioned brain has (the workers and specialists route on it).
    await x(sql`insert into api_keys (id, user_id, service, label, key_enc)
      values (${randomUUID()}, ${owner}, 'openrouter', 'default', '\\x00'::bytea)`);
    await ts.runWorkspacesSwitch();
  }, 240_000);
  let ts: Ts;

  afterAll(async () => {
    delete process.env.MANTLE_EDITION_PACK_DIR;
    await m?.closeDb();
    await scratch?.drop();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('the onboarding seed writes every list', async () => {
    await seed.seedToolCapabilities(owner, 'gap-fill');
    await seed.applyManifest(owner);
    await seed.seedManifestWorkers(owner);
    expect(await seed.seedManifestRecallMaps(owner)).toContain('sample-pack-map');
    expect(await seed.installEditionPipelines(owner)).toEqual(['lx9-logger']);
    expect(await held()).toEqual(ALL);
  }, 240_000);

  it('the boot reconcile writes them again', async () => {
    await x(sql`delete from tools where owner_id = ${owner} and slug = 'sample_pack_lookup'`);
    await x(sql`delete from tool_groups where owner_id = ${owner} and slug = 'sample-pack-lookup'`);
    await x(sql`delete from agents where owner_id = ${owner} and slug = 'sample-pack-agent'`);
    await x(sql`delete from skills where owner_id = ${owner} and slug = 'sample-pack-skill'`);
    await x(sql`delete from ai_workers where owner_id = ${owner} and kind = 'embedding'`);
    await x(
      sql`delete from pipeline_state where owner_id = ${owner} and pipeline_id = 'lx9-logger'`,
    );
    expect(await held()).toEqual({
      ...ALL,
      httpTool: 0,
      toolGroup: 0,
      skill: 0,
      agent: 0,
      worker: 0,
      pipeline: 0,
    });
    const { reconcileOwner } = await import('./reconcile');
    const out = await reconcileOwner(owner);
    expect(out.provisioned).toContain('sample-pack-agent');
    expect(out.editionPipelines).toEqual(['lx9-logger']);
    expect(await held()).toEqual(ALL);
  }, 240_000);
});
