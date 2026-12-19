/**
 * GET and PUT /api/profile/personal: a login's own time zone, locale and
 * avatar, for every login. The save names the login it was made as
 * (`loginId`), as the Desk's and the sounds' do; only the four personal keys
 * pass, so a body that names a memory core key (the site name, the purpose,
 * the avatar style) writes none of it.
 *
 * No database: the login reader and the profile row are stood in.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { domainErrorAnswer, InputError } from '@mantle/std';

const LOGIN = '22222222-2222-4222-8222-222222222222';
const OTHER = '44444444-4444-4444-8444-444444444444';

const h = vi.hoisted(() => ({
  saved: [] as Array<{ loginId: string; patch: Record<string, unknown> }>,
  stored: {} as Record<string, unknown>,
}));

vi.mock('@/lib/auth', () => ({
  anyLoginCaller: () => ({ loginId: LOGIN }),
}));

vi.mock('@mantle/content', () => ({
  loadPreferencesFor: async () => h.stored,
  savePreferencesFor: async (loginId: string, patch: Record<string, unknown>) => {
    // As the real save: a time zone the runtime does not know is refused.
    if (patch.timezone === 'Not/AZone') throw new InputError('timezone is not a known time zone');
    h.saved.push({ loginId, patch });
    return { ...h.stored, ...patch };
  },
}));

const { GET, PUT } = await import('./route');

const put = (body: unknown) =>
  PUT(
    new Request('http://brain.invalid/api/profile/personal', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => {
  h.saved = [];
  h.stored = { timezone: 'UTC', locale: 'en-GB', siteName: 'Brand', purpose: 'p' };
});

describe('GET /api/profile/personal', () => {
  it("answers the login's four keys and its id, never a memory core key", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      timezone: 'UTC',
      locale: 'en-GB',
      avatarSeed: null,
      avatarParts: null,
      userId: LOGIN,
    });
  });
});

describe('PUT /api/profile/personal', () => {
  it('saves the keys sent, on the own login', async () => {
    const res = await put({ timezone: 'Africa/Johannesburg', avatarSeed: 'abc', loginId: LOGIN });
    expect(res.status).toBe(200);
    expect(h.saved).toEqual([
      { loginId: LOGIN, patch: { timezone: 'Africa/Johannesburg', avatarSeed: 'abc' } },
    ]);
    expect(await res.json()).toMatchObject({ timezone: 'Africa/Johannesburg', avatarSeed: 'abc' });
  });

  it('drops a memory core key in the body: only the personal keys are written', async () => {
    const res = await put({
      locale: 'en-ZA',
      siteName: 'Taken over',
      purpose: 'new prompt',
      houseStyle: 'x',
      avatarStyle: 'bottts',
      reminderChannel: 'telegram',
      loginId: LOGIN,
    });
    expect(res.status).toBe(200);
    expect(h.saved).toEqual([{ loginId: LOGIN, patch: { locale: 'en-ZA' } }]);
  });

  it('refuses a save naming another login, or none, and writes nothing', async () => {
    for (const body of [{ timezone: 'UTC', loginId: OTHER }, { timezone: 'UTC' }]) {
      const res = await put(body);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({
        error: 'loginId is not the login of this session',
        code: 'login-mismatch',
      });
    }
    expect(h.saved).toEqual([]);
  });

  it('answers 400 for a bad body, and writes nothing', async () => {
    for (const body of [
      { timezone: 7, loginId: LOGIN },
      { timezone: '', loginId: LOGIN },
    ]) {
      expect((await put(body)).status).toBe(400);
    }
    expect(h.saved).toEqual([]);
  });

  it('refuses a time zone the runtime does not know as a 400, and writes nothing', async () => {
    const err = await put({ timezone: 'Not/AZone', loginId: LOGIN }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InputError);
    expect(domainErrorAnswer(err)?.status).toBe(400);
    expect(h.saved).toEqual([]);
  });
});
