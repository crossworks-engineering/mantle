/**
 * Migration scan_reader_picture_model, on a real migrated Postgres: a Scan
 * reader route still on the old shipped default moves to the model that
 * reads the page picture, a model picked by hand is kept, the backup route
 * moves on its own, another kind and another provider are never touched,
 * params stay; the pool's template row moves, a row edited by hand (its
 * note, or only its name) is kept, and where the new row is there already
 * the old one goes; a second run changes nothing; the rollback file puts a
 * moved box back as it was. Everything runs inside ONE transaction that is
 * rolled back.
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test packages/db/src/scan-reader-picture-model-migration.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { superuserClient } from './test-support';

const URL = process.env.MANTLE_TEST_DATABASE_URL;
const OLD = 'openai/gpt-6-luna';
const NEW = 'anthropic/claude-haiku-5.5';
const OLD_NAME = 'OpenAI: GPT-6 Luna';
const NEW_NAME = 'Anthropic: Claude Haiku 5.5';
const routes = (model: string) => JSON.stringify([{ provider: 'openrouter', model }]);
/** The old template row's note, as migration 0397 and the seed wrote it. */
const SHIPPED =
  "the shipped default: the chat model behind the mistral-ocr PDF parser (params.engine), which bills $2 per 1,000 pages; it answers 16 tokens, the text is the parser's; a closed lab model, served only by OpenAI, Azure or Amazon Bedrock";

type Row = Record<string, unknown>;
type Sql = ((strings: TemplateStringsArray, ...v: unknown[]) => Promise<Row[]>) &
  ((list: readonly string[]) => unknown) & {
    unsafe: (q: string) => Promise<Row[]>;
    begin: <T>(fn: (tx: Sql) => Promise<T>) => Promise<T>;
  };

function statementsOf(dir: string, ends: string): string[] {
  const at = join(__dirname, '..', dir);
  const name = readdirSync(at).find((f) => f.endsWith(ends))!;
  return readFileSync(join(at, name), 'utf8').split('--> statement-breakpoint');
}

class Rollback extends Error {}

async function inRollback(admin: Sql, fn: (tx: Sql) => Promise<void>): Promise<void> {
  try {
    await admin.begin(async (tx) => {
      await tx`select set_config('mantle.actor', 'system:migration', true),
                      set_config('mantle.write_mode', 'rw', true)`;
      await fn(tx);
      throw new Rollback();
    });
  } catch (err) {
    if (!(err instanceof Rollback)) throw err;
  }
}

async function migrate(tx: Sql): Promise<void> {
  for (const stmt of statementsOf('migrations', '_scan_reader_picture_model.sql')) {
    await tx.unsafe(stmt);
  }
}

async function revert(tx: Sql): Promise<void> {
  for (const stmt of statementsOf('rollback', '_scan_reader_picture_model.revert.sql')) {
    await tx.unsafe(stmt);
  }
}

async function newOwner(tx: Sql): Promise<string> {
  const id = randomUUID();
  await tx`insert into auth.users (id, email, password_hash, role)
           values (${id}, ${`${id.slice(0, 8)}@example.invalid`}, 'x', 'admin')`;
  return id;
}

describe.skipIf(!URL)('migration scan_reader_picture_model', () => {
  let admin: Sql;

  beforeAll(() => {
    admin = superuserClient(URL!) as unknown as Sql;
  });
  afterAll(async () => {
    await (admin as unknown as { end: () => Promise<void> }).end();
  });

  const addWorker = async (
    tx: Sql,
    owner: string,
    slug: string,
    kind: string,
    model: string,
    more: { backup?: string; provider?: string; params?: Record<string, unknown> } = {},
  ): Promise<void> => {
    await tx`insert into ai_workers (owner_id, slug, name, kind, provider, model,
                                     backup_provider, backup_model, params)
             values (${owner}, ${slug}, ${slug}, ${kind}::ai_worker_kind,
                     ${more.provider ?? 'openrouter'}, ${model},
                     ${more.backup ? 'openrouter' : null}, ${more.backup ?? null},
                     ${JSON.stringify(more.params ?? {})}::text::jsonb)`;
  };
  const workers = async (tx: Sql, owner: string) =>
    await tx`select slug, provider, model, backup_model, params from ai_workers
             where owner_id = ${owner} order by slug`;

  it('moves only a route still on the old shipped default, and no params', async () => {
    await inRollback(admin, async (tx) => {
      const owner = await newOwner(tx);
      // As every box of the fleet on 2026-12-12: no backup, empty params.
      await addWorker(tx, owner, 'scan-default', 'scan_reader', OLD);
      await addWorker(tx, owner, 'scan-both', 'scan_reader', OLD, {
        backup: OLD,
        params: { note: 'kept' },
      });
      await addWorker(tx, owner, 'scan-by-hand', 'scan_reader', 'google/gemini-3.8-flash', {
        backup: OLD,
      });
      await addWorker(tx, owner, 'scan-own-backup', 'scan_reader', OLD, {
        backup: 'google/gemini-3.8-flash',
      });
      // The same model id on another provider is somebody's own route.
      await addWorker(tx, owner, 'scan-other-provider', 'scan_reader', OLD, {
        provider: 'openai',
      });
      // Another kind on the same model (the fact workers' model): never.
      await addWorker(tx, owner, 'summarizer-luna', 'summarizer', OLD, { backup: OLD });

      await migrate(tx);

      expect(await workers(tx, owner)).toEqual([
        {
          slug: 'scan-both',
          provider: 'openrouter',
          model: NEW,
          backup_model: NEW,
          params: { note: 'kept' },
        },
        {
          slug: 'scan-by-hand',
          provider: 'openrouter',
          model: 'google/gemini-3.8-flash',
          backup_model: NEW,
          params: {},
        },
        {
          slug: 'scan-default',
          provider: 'openrouter',
          model: NEW,
          backup_model: null,
          params: {},
        },
        {
          slug: 'scan-other-provider',
          provider: 'openai',
          model: OLD,
          backup_model: null,
          params: {},
        },
        {
          slug: 'scan-own-backup',
          provider: 'openrouter',
          model: NEW,
          backup_model: 'google/gemini-3.8-flash',
          params: {},
        },
        {
          slug: 'summarizer-luna',
          provider: 'openrouter',
          model: OLD,
          backup_model: OLD,
          params: {},
        },
      ]);

      // A second run finds nothing: not even `updated_at` moves.
      const stamps = async () =>
        await tx`select slug, model, backup_model, updated_at from ai_workers
                 where owner_id = ${owner} order by slug`;
      const before = await stamps();
      await migrate(tx);
      expect(await stamps()).toEqual(before);
    });
  });

  it('moves only the pool row still the shipped template', async () => {
    await inRollback(admin, async (tx) => {
      const owners = {
        plain: await newOwner(tx),
        edited: await newOwner(tx),
        renamed: await newOwner(tx),
        rerouted: await newOwner(tx),
        both: await newOwner(tx),
      };
      const add = async (owner: string, name: string, r: string, note: string) => {
        await tx`insert into curated_models (owner_id, pool, position, name, vendor, routes, note)
                 values (${owner}, 'scan_reader', 0, ${name}, 'OpenAI', ${r}::text::jsonb, ${note})`;
      };
      await add(owners.plain, OLD_NAME, routes(OLD), SHIPPED);
      await add(owners.edited, OLD_NAME, routes(OLD), 'my own pick');
      // Renamed by hand, routes and note left alone: kept.
      await add(owners.renamed, 'Luna, our cheap one', routes(OLD), SHIPPED);
      // A second route added by hand: kept.
      await add(
        owners.rerouted,
        OLD_NAME,
        JSON.stringify([
          { provider: 'openrouter', model: OLD },
          { provider: 'openai', model: 'gpt-6-luna' },
        ]),
        SHIPPED,
      );
      await add(owners.both, OLD_NAME, routes(OLD), SHIPPED);
      await add(owners.both, NEW_NAME, routes(NEW), 'added by hand');
      // The same model in another pool is that pool's own row.
      await tx`insert into curated_models (owner_id, pool, position, name, vendor, routes, note)
               values (${owners.plain}, 'extractor', 0, ${OLD_NAME}, 'OpenAI',
                       ${routes(OLD)}::text::jsonb, ${SHIPPED})`;

      await migrate(tx);

      const rows = async (owner: string) =>
        await tx`select pool, name, vendor, routes, note from curated_models
                 where owner_id = ${owner} order by pool, name`;
      const plain = await rows(owners.plain);
      expect(plain).toHaveLength(2);
      expect(plain[0]).toMatchObject({ pool: 'extractor', name: OLD_NAME, note: SHIPPED });
      expect(plain[1]).toMatchObject({
        pool: 'scan_reader',
        name: NEW_NAME,
        vendor: 'Anthropic',
        routes: [{ provider: 'openrouter', model: NEW }],
      });
      expect(String(plain[1]!['note'])).toMatch(/^the shipped default: it reads the picture/);
      expect(await rows(owners.edited)).toEqual([
        {
          pool: 'scan_reader',
          name: OLD_NAME,
          vendor: 'OpenAI',
          routes: [{ provider: 'openrouter', model: OLD }],
          note: 'my own pick',
        },
      ]);
      expect(await rows(owners.renamed)).toEqual([
        {
          pool: 'scan_reader',
          name: 'Luna, our cheap one',
          vendor: 'OpenAI',
          routes: [{ provider: 'openrouter', model: OLD }],
          note: SHIPPED,
        },
      ]);
      expect((await rows(owners.rerouted))[0]).toMatchObject({ name: OLD_NAME, note: SHIPPED });
      expect(await rows(owners.both)).toEqual([
        {
          pool: 'scan_reader',
          name: NEW_NAME,
          vendor: 'OpenAI',
          routes: [{ provider: 'openrouter', model: NEW }],
          note: 'added by hand',
        },
      ]);

      const all = async () =>
        await tx`select owner_id, pool, name, routes, note, updated_at from curated_models
                 where owner_id in ${tx(Object.values(owners))} order by owner_id, pool, name`;
      const before = await all();
      await migrate(tx);
      expect(await all()).toEqual(before);
    });
  });

  it('the rollback file puts a moved box back as it was, and takes the migration off the ledger', async () => {
    await inRollback(admin, async (tx) => {
      const owner = await newOwner(tx);
      await addWorker(tx, owner, 'scan-default', 'scan_reader', OLD, { backup: OLD });
      await addWorker(tx, owner, 'scan-by-hand', 'scan_reader', 'google/gemini-3.8-flash');
      await addWorker(tx, owner, 'summarizer-haiku', 'summarizer', NEW);
      // The pool row as the seed and migration 0397 left it on a box.
      const PRICING = JSON.stringify({
        inputPerM: 0.1,
        outputPerM: 0.5,
        currency: 'USD',
        capturedAt: '2026-11-24T09:00:00.000Z',
        source: 'openrouter',
      });
      await tx`insert into curated_models (owner_id, pool, position, name, vendor, routes,
                                           pricing, rating, note)
               values (${owner}, 'scan_reader', 0, ${OLD_NAME}, 'OpenAI',
                       ${routes(OLD)}::text::jsonb, ${PRICING}::text::jsonb, 5, ${SHIPPED})`;
      const state = async () => ({
        workers: await tx`select slug, model, backup_model from ai_workers
                          where owner_id = ${owner} order by slug`,
        pool: await tx`select name, vendor, routes, pricing, rating, note from curated_models
                       where owner_id = ${owner} order by name`,
      });
      const before = await state();

      await migrate(tx);
      const moved = await state();
      expect(moved.workers[1]).toEqual({ slug: 'scan-default', model: NEW, backup_model: NEW });
      expect(moved.pool[0]).toMatchObject({ name: NEW_NAME });

      const ledger = async () =>
        await tx`select 1 from drizzle.__drizzle_migrations where created_at = 1792497600000`;
      // The test database ran every migration: this one is on the ledger.
      expect(await ledger()).toHaveLength(1);
      await revert(tx);
      expect(await state()).toEqual(before);
      expect(await ledger()).toHaveLength(0);

      // Forward again after the rollback: the same end.
      await migrate(tx);
      expect(await state()).toEqual(moved);
    });
  });
});
