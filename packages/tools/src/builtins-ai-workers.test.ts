/**
 * ai_worker_list, ai_worker_set and ai_worker_delete: the tools map their
 * input to the saves' fields and the saves' answers to a reply, and add no
 * rule of their own (the saves, ai-workers.ts, are stubbed here; the real
 * rows, the routes and the same answers at both doors are
 * server/web/app/api/ai-workers/ai-workers-bridge.db.test.ts).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConflictError } from '@mantle/std';

const h = vi.hoisted(() => ({
  make: vi.fn(),
  patch: vi.fn(),
  dflt: vi.fn(),
  del: vi.fn(),
  get: vi.fn(),
  list: vi.fn(),
}));

vi.mock('./ai-workers', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  saveNewAiWorker: h.make,
  saveAiWorkerPatch: h.patch,
  saveAiWorkerDefault: h.dflt,
  saveAiWorkerDelete: h.del,
  getAiWorker: h.get,
  listAiWorkers: h.list,
}));

import {
  AI_WORKER_TOOLS,
  ai_worker_delete,
  ai_worker_list,
  ai_worker_set,
} from './builtins-ai-workers';

const ctx = { ownerId: 'owner-1' } as never;
const ID = '11111111-1111-4111-8111-111111111111';
const KEY = '22222222-2222-4222-8222-222222222222';
const at = new Date('2026-11-29T10:00:00Z');
const worker = {
  id: ID,
  slug: 'summarizer-fast',
  name: 'Fast',
  kind: 'summarizer',
  provider: 'openai',
  model: 'gpt-x',
  apiKeyId: null,
  systemPrompt: null,
  params: {},
  enabled: true,
  priority: 100,
  isDefault: false,
  backupProvider: null,
  backupModel: null,
  backupApiKeyId: null,
  backupEnabled: false,
  baseUrl: null,
  viaTailnet: false,
  backupBaseUrl: null,
  backupViaTailnet: false,
  usageCount: 0,
  lastUsedAt: null,
  createdAt: at,
  updatedAt: at,
};
const set = (input: Record<string, unknown>) => ai_worker_set.handler(input, ctx);

beforeEach(() => {
  for (const f of Object.values(h)) f.mockReset();
  h.make.mockResolvedValue({ ok: true, worker });
  h.patch.mockResolvedValue({ ok: true, worker });
  h.dflt.mockResolvedValue({ ok: true, worker: { ...worker, isDefault: true } });
  h.del.mockResolvedValue({ ok: true, worker });
});

describe('the AI worker tools', () => {
  it('are MCP only, the settings area, run whole, and spend nothing', () => {
    expect(AI_WORKER_TOOLS.map((t) => t.slug)).toEqual([
      'ai_worker_list',
      'ai_worker_set',
      'ai_worker_delete',
    ]);
    for (const t of AI_WORKER_TOOLS) {
      expect(t.mcpOnly).toBe(true);
      expect(t.policy?.scope).toEqual({ area: 'settings', systemWhole: true });
      expect(t.policy?.spends).toBe('none');
    }
    expect(ai_worker_list.policy?.effect).toBe('read');
    expect(ai_worker_delete.policy?.riskClass).toBe('delete');
  });
});

describe('ai_worker_set: a new worker', () => {
  it("maps the input to the save's fields and passes the caller as the writer", async () => {
    const r = await set({
      kind: 'summarizer',
      name: 'Fast',
      provider: 'openai',
      model: 'gpt-x',
      api_key_id: KEY,
      backup_enabled: true,
      base_url: null,
      is_default: true,
    });
    expect(r).toMatchObject({ ok: true, output: { made: true, worker: { id: ID } } });
    expect(h.make).toHaveBeenCalledWith(
      'owner-1',
      expect.objectContaining({ maker: null, vaultPairRefusal: expect.any(Function) }),
      {
        kind: 'summarizer',
        name: 'Fast',
        provider: 'openai',
        model: 'gpt-x',
        apiKeyId: KEY,
        backupEnabled: true,
        baseUrl: null,
        isDefault: true,
      },
    );
    // An ISO date on the wire, as the route's DTO.
    expect((r as { output: { worker: { createdAt: string } } }).output.worker.createdAt).toBe(
      at.toISOString(),
    );
  });

  it('needs a kind, a name, a provider and a model', async () => {
    expect(await set({ name: 'x', provider: 'p', model: 'm' })).toMatchObject({
      ok: false,
      code: 'bad_input',
      error: expect.stringMatching(/`kind` must be one of: .*summarizer/),
    });
    expect(await set({ kind: 'vision', provider: 'p', model: 'm' })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/`name` is needed/),
    });
    expect(h.make).not.toHaveBeenCalled();
  });

  it('refuses a key id that is no uuid before the save', async () => {
    const r = await set({ kind: 'vision', name: 'x', provider: 'p', model: 'm', api_key_id: 'k' });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/vault key id/) });
    expect(h.make).not.toHaveBeenCalled();
  });

  it("says the save's refusal and a thrown domain error in their own words", async () => {
    h.make.mockResolvedValueOnce({
      ok: false,
      status: 403,
      error: 'blocked',
      code: 'model_policy',
    });
    expect(await set({ kind: 'vision', name: 'x', provider: 'p', model: 'm' })).toEqual({
      ok: false,
      error: 'blocked',
      code: 'model_policy',
    });
    h.make.mockRejectedValueOnce(new ConflictError('A worker with that slug already exists.'));
    expect(await set({ kind: 'vision', name: 'x', provider: 'p', model: 'm' })).toEqual({
      ok: false,
      error: 'A worker with that slug already exists.',
      code: 'conflict',
    });
  });

  it('leaves the name cap to the save: a long name reaches it', async () => {
    const name = 'n'.repeat(121);
    h.make.mockResolvedValueOnce({
      ok: false,
      status: 400,
      error: 'name is at most 120 characters (got 121).',
      code: 'bad_input',
    });
    expect(await set({ kind: 'vision', name, provider: 'p', model: 'm' })).toEqual({
      ok: false,
      error: 'name is at most 120 characters (got 121).',
      code: 'bad_input',
    });
    expect(h.make).toHaveBeenCalledWith(
      'owner-1',
      expect.anything(),
      expect.objectContaining({ name }),
    );
  });
});

describe('ai_worker_set: a change', () => {
  it('changes only the fields given', async () => {
    await set({ id: ID, model: 'gpt-y', system_prompt: null, priority: 3 });
    expect(h.patch).toHaveBeenCalledWith('owner-1', expect.anything(), ID, {
      model: 'gpt-y',
      systemPrompt: null,
      priority: 3,
    });
    expect(h.dflt).not.toHaveBeenCalled();
  });

  it('is_default alone makes the default, and with fields after the change', async () => {
    const r = await set({ id: ID, is_default: true });
    expect(r).toMatchObject({ ok: true, output: { worker: { isDefault: true } } });
    expect(h.patch).not.toHaveBeenCalled();
    expect(h.dflt).toHaveBeenCalledWith('owner-1', ID);
    await set({ id: ID, enabled: false, is_default: true });
    expect(h.patch).toHaveBeenCalledTimes(1);
    expect(h.dflt).toHaveBeenCalledTimes(2);
  });

  it('refuses a kind or slug change, is_default false, and an empty change', async () => {
    for (const input of [
      { id: ID, kind: 'vision' },
      { id: ID, slug: 's' },
      { id: ID, is_default: false },
      { id: ID },
      { id: 'not-a-uuid', name: 'x' },
    ]) {
      expect((await set(input)).ok).toBe(false);
    }
    expect(h.patch).not.toHaveBeenCalled();
    expect(h.dflt).not.toHaveBeenCalled();
  });

  it('a worker not found names the lookup', async () => {
    h.patch.mockResolvedValueOnce({
      ok: false,
      status: 404,
      error: 'not found',
      code: 'not_found',
    });
    expect(await set({ id: ID, name: 'x' })).toMatchObject({
      ok: false,
      code: 'not_found',
      error: expect.stringMatching(/not found .*Find the right id with `ai_worker_list`/),
    });
  });

  it('with fields and is_default: the change first, so a refused change moves no default', async () => {
    h.patch.mockResolvedValueOnce({
      ok: false,
      status: 403,
      error: 'blocked',
      code: 'model_policy',
    });
    expect(await set({ id: ID, model: 'm2', is_default: true })).toEqual({
      ok: false,
      error: 'blocked',
      code: 'model_policy',
    });
    expect(h.dflt).not.toHaveBeenCalled();
    // A worker deleted between the two saves: the reply says the change held.
    h.dflt.mockResolvedValueOnce({ ok: false, status: 404, error: 'not found', code: 'not_found' });
    expect(await set({ id: ID, model: 'm2', is_default: true })).toMatchObject({
      ok: false,
      code: 'not_found',
      error: expect.stringMatching(/^The change was saved, but the default did not move: /),
    });
  });
});

describe('ai_worker_list', () => {
  it('lists every worker, or one by id', async () => {
    h.list.mockResolvedValueOnce([worker]);
    expect(await ai_worker_list.handler({}, ctx)).toMatchObject({
      ok: true,
      output: { workers: [{ id: ID }] },
    });
    h.get.mockResolvedValueOnce(null);
    expect((await ai_worker_list.handler({ id: ID }, ctx)).ok).toBe(false);
  });
});

describe('ai_worker_delete', () => {
  const del = AI_WORKER_TOOLS.find((t) => t.slug === 'ai_worker_delete')!;

  it('deletes by id, and a bad id never reaches the save', async () => {
    expect(del).toBe(ai_worker_delete);
    expect(await del.handler({ id: ID }, ctx)).toMatchObject({
      ok: true,
      output: { deleted: true, id: ID, kind: 'summarizer' },
    });
    expect((await del.handler({ id: 'x' }, ctx)).ok).toBe(false);
    expect(h.del).toHaveBeenCalledTimes(1);
  });

  it('a worker not found deletes nothing and names the lookup', async () => {
    h.del.mockResolvedValueOnce({ ok: false, status: 404, error: 'not found', code: 'not_found' });
    expect(await del.handler({ id: ID }, ctx)).toMatchObject({
      ok: false,
      code: 'not_found',
      error: expect.stringMatching(/Find the right id with `ai_worker_list`/),
    });
  });
});
