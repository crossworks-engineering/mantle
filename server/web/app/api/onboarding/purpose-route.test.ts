/**
 * POST /api/onboarding { action: 'purpose' } without a database. An over-long
 * purpose is REFUSED with a 400 and a message naming the limit; it is never
 * trimmed and saved. On 2026-09-28 a silent slice dropped 3,288 characters of
 * a pasted persona prompt.
 *
 * The purpose and the persona step are the brain's own prompt text: a login
 * other than the brain owner is refused with a 403 and nothing is saved (W7
 * integration fix 4).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { warmWorkspacesMock } from '../../../lib/test-support/workspaces-mock';
import { PURPOSE_MAX_CHARS } from '@mantle/client-types/purpose-limits';
import { runRoute } from '@/server/run-route';
import { standInLogin } from '@/server/run-route-stand-ins';

const OWNER = '33333333-3333-4333-8333-333333333333';
const OTHER = '44444444-4444-4444-8444-444444444444';

const h = vi.hoisted(() => ({
  saved: [] as Array<Record<string, unknown>>,
  personas: [] as Array<Record<string, unknown>>,
  actor: '',
}));

// Through the full pipeline (runRoute, A4 step 3a): the gate finds the
// stood-in login's session and the guard reads it. Both logins hold the
// settings area (the route's).
vi.mock(
  '@/lib/auth/login-row',
  async () => (await import('@/server/run-route-stand-ins')).loginRowStandIn,
);
vi.mock('@/lib/workspaces', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/workspaces')>()),
  requireArea: async () => true,
}));
// The mocked area module resolved alone, before any request (S9 part 3
// round 2: two first imports in flight at once can get the real module).
beforeAll(warmWorkspacesMock);

vi.mock('@/lib/onboarding-provision', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  savePersonaAgent: vi.fn(async (_id: string, input: Record<string, unknown>) => {
    h.personas.push(input);
    return true;
  }),
}));

vi.mock('@mantle/content', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mantle/content')>()),
  savePreferencesFor: vi.fn(async (_id: string, p: Record<string, unknown>) => {
    h.saved.push(p);
    return {};
  }),
}));

beforeAll(() => {
  standInLogin({ id: OWNER, role: 'admin', adminMember: true, isOwner: true });
  standInLogin({ id: OTHER, role: 'admin', adminMember: true });
});

beforeEach(() => {
  h.saved = [];
  h.personas = [];
  h.actor = OWNER;
});

const send = (body: Record<string, unknown>) => runRoute(h.actor, 'POST', '/api/onboarding', body);
const post = (purpose: string) => send({ action: 'purpose', archetype: 'personal', purpose });
const persona = {
  action: 'persona',
  presetKey: 'warm',
  assistantName: 'Ada',
  gender: 'female',
  temperature: 0.7,
};

describe('onboarding purpose step', () => {
  it('saves a purpose at the limit verbatim (trimmed only)', async () => {
    const text = 'a'.repeat(PURPOSE_MAX_CHARS);
    const res = await post(`  ${text}  `);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(h.saved).toEqual([
      { purpose: text, purposeArchetype: 'personal', onboardingStep: 'personality' },
    ]);
  });

  it('refuses a purpose over the limit with a 400 and saves nothing', async () => {
    const res = await post(`You are Saskia.\n\n## Tone\n${'x'.repeat(3863)}`);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { ok: boolean; error: string };
    expect(body.ok).toBe(false);
    expect(body.error).toContain('3,888');
    expect(body.error).toContain('600');
    expect(h.saved).toEqual([]);
  });

  it('still answers a blank purpose with ok:false (200), as before', async () => {
    const res = await post('   ');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: false,
      error: 'Describe what this memory core is for.',
    });
    expect(h.saved).toEqual([]);
  });
});

describe("the purpose and the persona step are the memory core owner's only (W7 integration fix 4)", () => {
  it('refuses another login the purpose with a 403 and saves nothing', async () => {
    h.actor = OTHER;
    const res = await post('A memory core for the team.');
    expect(res.status).toBe(403);
    const body = (await res.json()) as { ok: boolean; error: string };
    expect(body.ok).toBe(false);
    expect(body.error).toMatch(/memory core owner only/);
    expect(h.saved).toEqual([]);
  });

  it("refuses another login the persona step with a 403; the assistant's prompt and name stay", async () => {
    h.actor = OTHER;
    const res = await send(persona);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toMatch(/memory core owner only/);
    expect(h.personas).toEqual([]);
    expect(h.saved).toEqual([]);
  });

  it('the memory core owner saves both', async () => {
    expect((await post('A memory core for the team.')).status).toBe(200);
    const res = await send(persona);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(h.personas).toEqual([
      { presetKey: 'warm', assistantName: 'Ada', gender: 'female', temperature: 0.7 },
    ]);
  });
});
