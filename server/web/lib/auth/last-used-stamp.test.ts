/**
 * The one throttle of a credential's "last used" stamp (last-used-stamp.ts),
 * and the device token's stamp on it (login-row.ts touchBearerToken): the
 * client sends its bearer on each call, and a request must not run an
 * UPDATE each time.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const updates = vi.hoisted(() => ({ ids: [] as string[], fail: null as Error | null }));
vi.mock('@mantle/db', () => ({
  authUsers: {},
  mobileTokens: { id: 'mobile_tokens.id' },
  loginScopeColumns: {},
  seedLoginScope: () => undefined,
  isWriteRefused: (err: unknown) => (err as { refused?: boolean }).refused === true,
  db: {
    update: () => ({
      set: () => ({
        where: async (cond: { id: string }) => {
          if (updates.fail) throw updates.fail;
          updates.ids.push(cond.id);
        },
      }),
    }),
  },
}));
vi.mock('drizzle-orm', () => ({ eq: (_col: unknown, id: string) => ({ id }) }));
vi.mock('./admin-seat', () => ({ loginIsAdmin: () => ({}) }));
vi.mock('./password-rule', () => ({ passwordRuleColumns: {} }));

import { stampDue, stampNotWritten } from './last-used-stamp';
import { touchBearerToken } from './login-row';

describe('stampDue: at most one stamp a minute per credential', () => {
  it('the first use is due, the next uses inside the minute are not, then it is due again', () => {
    const t0 = 1_800_000_000_000;
    expect(stampDue('bearer:a', t0)).toBe(true);
    expect(stampDue('bearer:a', t0 + 1)).toBe(false);
    expect(stampDue('bearer:a', t0 + 59_999)).toBe(false);
    expect(stampDue('bearer:a', t0 + 60_000)).toBe(true);
    expect(stampDue('bearer:a', t0 + 60_001)).toBe(false);
  });

  it('each credential has its own minute, and a kind never shadows another', () => {
    const t0 = 1_800_000_100_000;
    expect(stampDue('bearer:b', t0)).toBe(true);
    expect(stampDue('bearer:c', t0)).toBe(true);
    expect(stampDue('key:b', t0)).toBe(true);
    expect(stampDue('bearer:b', t0 + 10)).toBe(false);
  });

  it('a stamp that was not written is due again at once', () => {
    const t0 = 1_800_000_200_000;
    expect(stampDue('bearer:d', t0)).toBe(true);
    stampNotWritten('bearer:d');
    expect(stampDue('bearer:d', t0 + 1)).toBe(true);
  });

  it('the memory is bounded: past its size it starts over, and a stamp is only written once more', () => {
    const t0 = 1_800_000_300_000;
    for (let i = 0; i < 10_050; i += 1) expect(stampDue(`key:many-${i}`, t0)).toBe(true);
    // Started over since: an early one is due once more, then not.
    expect(stampDue('key:many-0', t0 + 1)).toBe(true);
    expect(stampDue('key:many-0', t0 + 2)).toBe(false);
  });
});

describe('touchBearerToken: one UPDATE a minute per device token, not one a request', () => {
  beforeEach(() => {
    updates.ids = [];
    updates.fail = null;
    vi.useRealTimers();
  });

  it('twenty requests in a row with one token write its stamp once', async () => {
    for (let i = 0; i < 20; i += 1) await touchBearerToken('jti-burst');
    expect(updates.ids).toEqual(['jti-burst']);
  });

  it('a second token is stamped on its own first use, and the first again a minute later', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_800_001_000_000);
    await touchBearerToken('jti-1');
    await touchBearerToken('jti-2');
    await touchBearerToken('jti-1');
    expect(updates.ids).toEqual(['jti-1', 'jti-2']);
    vi.setSystemTime(1_800_001_000_000 + 61_000);
    await touchBearerToken('jti-1');
    expect(updates.ids).toEqual(['jti-1', 'jti-2', 'jti-1']);
  });

  it('a refused write (a read-only memory core) does not fail the request', async () => {
    updates.fail = Object.assign(new Error('read-only'), { refused: true });
    await expect(touchBearerToken('jti-ro')).resolves.toBeUndefined();
  });

  it('a stamp that failed is tried again on the next request, not a minute later', async () => {
    updates.fail = new Error('connection lost');
    await expect(touchBearerToken('jti-lost')).rejects.toThrow('connection lost');
    updates.fail = null;
    await touchBearerToken('jti-lost');
    expect(updates.ids).toEqual(['jti-lost']);
  });
});
