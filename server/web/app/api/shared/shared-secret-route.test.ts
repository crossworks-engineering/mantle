/**
 * POST /api/shared/:peer/secrets/:id/reveal on the box of the person who asks
 * (docs/federation.md, "Secrets of a shared workspace"): logged before the
 * other box is asked, and of its answer only the value goes on.
 * What the other box decides is in lib/shared-source.db.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const PEER = '11111111-1111-4111-8111-111111111111';
const SECRET = '22222222-2222-4222-8222-222222222222';
const h = { held: true, answer: null as Response | null, steps: [] as string[], by: '' };

vi.mock('@/lib/auth', () => ({
  ownerLoginCaller: vi.fn(() => ({
    brainId: 'brain',
    displayName: 'Rita Reader',
    actor: { id: 'login', email: 'rita@example.invalid' },
  })),
}));
vi.mock('@/lib/audit', () => ({
  logAudit: vi.fn(async (e: unknown) => void h.steps.push(JSON.stringify(e))),
  requestMeta: vi.fn(async () => ({ ip: null, userAgent: null })),
}));
vi.mock('@mantle/tools/shared-read', () => ({
  SHARED_UNREACHABLE: 'did not answer',
  scopeHoldsPeer: vi.fn(async () => h.held),
  sharedSecretReveal: vi.fn(async (_o: string, _p: string, _id: string, o: { by: string }) => {
    h.steps.push('asked');
    h.by = o.by;
    return h.answer;
  }),
}));

const reveal = async () => {
  const { POST } = await import('./[peer]/secrets/[id]/reveal/route');
  const res = await POST(new Request('http://x/reveal', { method: 'POST' }), {
    params: Promise.resolve({ peer: PEER, id: SECRET }),
  });
  return { status: res.status, text: await res.text() };
};
const answer = (body: unknown, status = 200) => {
  h.answer = new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
};

beforeEach(() => Object.assign(h, { held: true, answer: null, steps: [], by: '' }));

describe('a person reveals a secret another box shares', () => {
  const payload = { note: 'n', fields: [{ label: 'PIN', value: 'k7-hush' }] };

  it('logs first, then asks in their name, and passes on the value alone', async () => {
    answer({ payload, extra: 'not ours' });
    const res = await reveal();
    expect(res.status).toBe(200);
    expect(JSON.parse(res.text)).toEqual({ payload });
    expect(h.steps).toHaveLength(2);
    expect(JSON.parse(h.steps[0]!)).toMatchObject({
      action: 'secret.reveal',
      actorId: 'login',
      detail: { secretId: SECRET, peerId: PEER },
    });
    expect(h.steps[1]).toBe('asked');
    expect(h.by).toBe('Rita Reader');
  });

  it('a user no workspace of whom holds the box asks nothing', async () => {
    h.held = false;
    expect(await reveal()).toMatchObject({ status: 404 });
    expect(h.steps).toEqual([]);
  });

  it("answers in this box's own words when the other box gives no value", async () => {
    answer({ error: 'their words' }, 403);
    expect((await reveal()).status).toBe(403);
    answer({ error: 'their words' }, 404);
    expect((await reveal()).status).toBe(404);
    for (const body of ['<html>', { payload: { note: 1 } }, { payload: null }]) {
      answer(body);
      const res = await reveal();
      expect(res.status).toBe(502);
      expect(res.text).not.toContain('their words');
    }
    h.answer = null;
    expect((await reveal()).status).toBe(502);
  });
});
