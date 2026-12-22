/**
 * The route-to-tool bridge on the AI workers (docs/route-tool-bridge.md),
 * against a real, migrated Postgres: the /api/ai-workers routes and the MCP
 * tools ai_worker_list, ai_worker_set and ai_worker_delete call the same
 * saves (@mantle/tools ai-workers.ts), so a make, a change, a default, a
 * delete, a slug taken and a key id that names no key answer the same at
 * both doors. The keys area for a key paired with a host is asked through
 * the save's writer, and the row records the writer's login. Only the owner
 * check is stubbed. Seeds its own owner and rows and removes them.
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test ai-workers-bridge.db.test
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { asSuperuser } from '@mantle/db/test-support';
import { domainErrorAnswer } from '@mantle/std';

const URL = process.env.MANTLE_TEST_DATABASE_URL;
const h = vi.hoisted(() => ({ owner: '' }));

// The anchor login: its actor is the owner itself, so it always may pair a
// key with a host and the row records no configurer.
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ownerCaller: vi.fn(() => ({ id: h.owner, actor: { id: h.owner } })),
}));

type Worker = { id: string; slug: string; model: string; isDefault: boolean; priority: number };
type Out = { ok: boolean; error?: string; output?: Record<string, unknown> };

describe.skipIf(!URL)('the AI workers: one save behind the routes and the tools', () => {
  let m: typeof import('@mantle/db');
  let list: typeof import('./route');
  let one: typeof import('./[id]/route');
  let dflt: typeof import('./[id]/default/route');
  let tools: typeof import('@mantle/tools');
  let saves: typeof import('@mantle/tools/ai-workers');
  const su = asSuperuser(URL);
  const owner = randomUUID();
  h.owner = owner;
  const ctx = { ownerId: owner } as never;
  const tag = owner.slice(0, 8);

  const req = (method: string, body?: unknown) =>
    new Request('http://brain.test/api/ai-workers', {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  const params = (id: string) => ({ params: Promise.resolve({ id }) });
  // A route throws a domain error, and app.onError answers it by the one
  // table; called direct here, the test reads the same table.
  const answer = (p: Promise<Response>) =>
    p.then(
      async (r) => ({ status: r.status, body: (await r.json()) as { error?: string } }),
      (err: unknown) => {
        const a = domainErrorAnswer(err);
        if (!a) throw err;
        return { status: a.status, body: a.body as { error?: string } };
      },
    );
  const tool = (slug: string) => tools.AI_WORKER_TOOLS.find((t) => t.slug === slug)!;
  const call = async (slug: string, input: Record<string, unknown>) =>
    (await tool(slug).handler(input, ctx)) as Out;
  const row = async (id: string) =>
    (
      (await su`select model, priority, is_default as "isDefault", configured_by as "configuredBy",
                       base_url as "baseUrl"
                  from ai_workers where id = ${id}`) as unknown as Array<{
        model: string;
        priority: number;
        isDefault: boolean;
        configuredBy: string | null;
        baseUrl: string | null;
      }>
    )[0];
  // A provider the live catalog check skips (only openrouter is looked up),
  // so no test reaches the network.
  const base = { kind: 'summarizer', provider: 'openai', model: 'gpt-x-mini' };

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    m = await import('@mantle/db');
    list = await import('./route');
    one = await import('./[id]/route');
    dflt = await import('./[id]/default/route');
    tools = await import('@mantle/tools');
    saves = await import('@mantle/tools/ai-workers');
    await su`insert into auth.users (id, email, password_hash, role)
             values (${owner}, ${`aw-${tag}@example.invalid`}, 'x', 'admin')`;
    await su`insert into spaces (id, kind, login_id) values (${owner}, 'brain', ${owner})`;
  }, 60_000);

  afterAll(async () => {
    await su`delete from ai_workers where owner_id = ${owner}`;
    await su`delete from spaces where id = ${owner}`;
    await su`delete from auth.users where id = ${owner}`;
    await m?.closeDb();
  });

  let byRoute: Worker;
  let byTool: Worker;

  it('makes a worker at each door, and each door reads the other one', async () => {
    const res = await list.POST(req('POST', { ...base, name: 'Route made', slug: `r-${tag}` }));
    expect(res.status).toBe(200);
    byRoute = (await res.json()).worker;

    const made = await call('ai_worker_set', { ...base, name: 'Tool made', slug: `t-${tag}` });
    expect(made).toMatchObject({ ok: true, output: { made: true } });
    byTool = made.output!.worker as Worker;

    const listed = await call('ai_worker_list', {});
    const slugs = (listed.output!.workers as Worker[]).map((w) => w.slug);
    expect(slugs).toEqual(expect.arrayContaining([`r-${tag}`, `t-${tag}`]));
    const got = await one.GET(req('GET'), params(byTool.id));
    expect((await got.json()).worker).toEqual(byTool);
    expect(await call('ai_worker_list', { id: byRoute.id })).toMatchObject({
      ok: true,
      output: { worker: { id: byRoute.id, slug: `r-${tag}` } },
    });
  });

  it('a slug taken and a key id that names no key answer the same text at both doors', async () => {
    const taken = await answer(
      list.POST(req('POST', { ...base, name: 'Again', slug: `r-${tag}` })),
    );
    expect(taken.status).toBe(409);
    const takenText = taken.body.error;
    expect(takenText).toBe('A worker with that slug already exists.');
    expect(await call('ai_worker_set', { ...base, name: 'Again', slug: `r-${tag}` })).toEqual({
      ok: false,
      error: takenText,
      code: 'conflict',
    });

    const noKey = randomUUID();
    const missing = await answer(one.PATCH(req('PATCH', { apiKeyId: noKey }), params(byRoute.id)));
    expect(missing.status).toBe(400);
    const missingText = missing.body.error;
    expect(missingText).toBe('apiKeyId names no key in the vault.');
    expect(await call('ai_worker_set', { id: byRoute.id, api_key_id: noKey })).toEqual({
      ok: false,
      error: missingText,
      code: 'bad_input',
    });
  });

  it('changes a worker at each door, and a change at one shows at the other', async () => {
    const res = await one.PATCH(req('PATCH', { model: 'gpt-y' }), params(byTool.id));
    expect(res.status).toBe(200);
    expect(await call('ai_worker_set', { id: byRoute.id, priority: 7 })).toMatchObject({
      ok: true,
      output: { worker: { id: byRoute.id, priority: 7 } },
    });
    expect(await row(byTool.id)).toMatchObject({ model: 'gpt-y' });
    expect((await (await one.GET(req('GET'), params(byRoute.id))).json()).worker.priority).toBe(7);
  });

  it('one default per kind, set at either door', async () => {
    expect((await dflt.POST(req('POST'), params(byRoute.id))).status).toBe(200);
    expect((await row(byRoute.id))?.isDefault).toBe(true);
    expect(await call('ai_worker_set', { id: byTool.id, is_default: true })).toMatchObject({
      ok: true,
      output: { worker: { id: byTool.id, isDefault: true } },
    });
    expect((await row(byRoute.id))?.isDefault).toBe(false);
    expect((await row(byTool.id))?.isDefault).toBe(true);
  });

  it("asks the writer before a key is paired with a host, and records the writer's login", async () => {
    const login = randomUUID();
    const refused = await saves.saveAiWorkerPatch(
      owner,
      { maker: login, vaultPairRefusal: async () => 'needs the keys area' },
      byRoute.id,
      { baseUrl: 'https://models.example.invalid/v1' },
    );
    expect(refused).toEqual({
      ok: false,
      status: 403,
      error: 'needs the keys area',
      code: 'forbidden',
    });
    expect(await row(byRoute.id)).toMatchObject({ baseUrl: null, configuredBy: null });

    const asked = vi.fn(async () => null);
    const saved = await saves.saveAiWorkerPatch(
      owner,
      { maker: login, vaultPairRefusal: asked },
      byRoute.id,
      { baseUrl: 'https://models.example.invalid/v1' },
    );
    expect(saved.ok).toBe(true);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(await row(byRoute.id)).toMatchObject({
      baseUrl: 'https://models.example.invalid/v1',
      configuredBy: login,
    });

    // A change that pairs nothing asks nothing, and the configurer stays.
    const quiet = vi.fn(async () => 'never asked');
    const renamed = await saves.saveAiWorkerPatch(
      owner,
      { maker: null, vaultPairRefusal: quiet },
      byRoute.id,
      { name: 'Renamed' },
    );
    expect(renamed.ok).toBe(true);
    expect(quiet).not.toHaveBeenCalled();
    expect((await row(byRoute.id))?.configuredBy).toBe(login);
  });

  it('deletes at either door, and a worker gone is not found at both', async () => {
    expect(await call('ai_worker_delete', { id: byTool.id })).toMatchObject({
      ok: true,
      output: { deleted: true, id: byTool.id },
    });
    expect((await one.DELETE(req('DELETE'), params(byTool.id))).status).toBe(404);
    expect((await one.DELETE(req('DELETE'), params(byRoute.id))).status).toBe(200);
    const gone = await call('ai_worker_delete', { id: byRoute.id });
    expect(gone.ok).toBe(false);
    expect(gone.error).toMatch(/not found .*Find the right id with `ai_worker_list`/);
    expect((await one.PATCH(req('PATCH', { name: 'x' }), params(byRoute.id))).status).toBe(404);
    expect((await call('ai_worker_set', { id: byRoute.id, name: 'x' })).error).toMatch(/not found/);
  });
});
