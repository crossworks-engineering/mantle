/**
 * The signed country list (docs/policy.md, "One list for many boxes"): what a
 * box takes from a server it does not trust, and what it keeps when that
 * server is away.
 */
import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assertEnvShape,
  policySet,
  resetBoxPolicyForTests,
  signInCountries,
  signInCountriesWatch,
} from '@mantle/config';

const box = vi.hoisted(() => ({
  dbUp: true,
  kept: null as Buffer | null,
  answer: null as (() => Response) | null,
  fetched: [] as string[],
  audited: [] as { action: string; detail?: unknown }[],
}));
vi.mock('@mantle/db', async (original) => ({
  ...(await original<typeof import('@mantle/db')>()),
  getServiceState: async () => {
    if (!box.dbUp) throw new Error('the database is not up');
    return box.kept;
  },
  putServiceState: async (_s: string, _k: string, v: Buffer) => void (box.kept = v),
}));
vi.mock('@mantle/std/egress', async (original) => ({
  ...(await original<typeof import('@mantle/std/egress')>()),
  egressFetch: async (url: string) => {
    box.fetched.push(url);
    if (!box.answer) throw new Error('the server is away');
    return box.answer();
  },
}));
vi.mock('@/lib/audit', async (original) => ({
  ...(await original<typeof import('@/lib/audit')>()),
  auditFireAndForget: (e: (typeof box.audited)[number]) => void box.audited.push(e),
}));

import { publicKeyLine } from '@/lib/control/sign';
import { startCountryList } from './country-list';
import { boxKey, signCountryList, type CountryList } from './country-list-file';

const ours = generateKeyPairSync('ed25519');
const other = generateKeyPairSync('ed25519');
const LIST = 'MANTLE_POLICY_SIGNIN_COUNTRIES';
const LINES = {
  [`${LIST}_URL`]: 'https://lists.example.com/country-list',
  [`${LIST}_KEY`]: publicKeyLine(ours.publicKey),
  MANTLE_PUBLIC_URL: 'https://Brain.example.com',
};
const NAMES = [LIST, `${LIST}_WATCH`, ...Object.keys(LINES)];
const saved = Object.fromEntries(NAMES.map((n) => [n, process.env[n]]));

function setEnv(values: Record<string, string | undefined>): void {
  for (const n of NAMES) {
    if (values[n] === undefined) delete process.env[n];
    else process.env[n] = values[n];
  }
  resetBoxPolicyForTests();
}

const on = (...countries: string[]) => ({ mode: 'on' as const, countries });
const watch = (...countries: string[]) => ({ mode: 'watch' as const, countries });
const list = (number: number, rule: CountryList['default'], boxes: CountryList['boxes'] = {}) =>
  signCountryList({ number, default: rule, boxes }, ours.privateKey);
const serve = (file: string, status = 200) => {
  box.answer = () => new Response(file, { status });
};
const settle = () => vi.advanceTimersByTimeAsync(0);
const tenMinutes = () => vi.advanceTimersByTimeAsync(10 * 60_000);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  Object.assign(box, { dbUp: true, kept: null, answer: null, fetched: [], audited: [] });
  setEnv(LINES);
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  setEnv(saved);
});

describe('the signed country list on a box', () => {
  it('takes the list, writes it down, and follows a change', async () => {
    serve(list(1, watch('US', 'ZA')));
    await startCountryList();
    await settle();
    expect(signInCountriesWatch()).toEqual(['US', 'ZA']);
    expect(signInCountries()).toBeNull();
    expect(policySet()).toBe(false);

    serve(list(2, on('US', 'ZA')));
    await tenMinutes();
    expect(signInCountries()).toEqual(['US', 'ZA']);
    expect(signInCountriesWatch()).toBeNull();
    expect(policySet()).toBe(true);
    await tenMinutes();
    expect(box.audited.map((e) => [e.action, e.detail])).toEqual([
      ['policy.country_list', { number: 1, mode: 'watch', countries: ['US', 'ZA'], own: false }],
      ['policy.country_list', { number: 2, mode: 'on', countries: ['US', 'ZA'], own: false }],
    ]);

    serve(list(3, { mode: 'off', countries: [] }));
    await tenMinutes();
    expect([signInCountries(), signInCountriesWatch()]).toEqual([null, null]);
  });

  it('takes its own rule before the default, by its hostname', async () => {
    serve(list(1, on('US'), { [boxKey('brain.example.com')]: on('ZA') }));
    await startCountryList();
    await settle();
    expect(signInCountries()).toEqual(['ZA']);
  });

  it('starts on the kept list while the server is away', async () => {
    box.kept = Buffer.from(list(7, on('US', 'ZA')));
    await startCountryList();
    expect(signInCountries()).toEqual(['US', 'ZA']);
    await tenMinutes();
    expect(signInCountries()).toEqual(['US', 'ZA']);
    expect(box.fetched).toHaveLength(2);
  });

  it('takes no list before it could read its own: an older one stays out', async () => {
    const kept = Buffer.from(list(10, on('US', 'ZA')));
    Object.assign(box, { dbUp: false, kept });
    serve(list(3, { mode: 'off', countries: [] }));
    await startCountryList();
    await tenMinutes();
    expect(box.fetched).toEqual([]);
    box.dbUp = true;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(signInCountries()).toEqual(['US', 'ZA']);
    await tenMinutes();
    expect(signInCountries()).toEqual(['US', 'ZA']);
    expect(box.kept).toBe(kept);
  });

  const text = JSON.stringify({ number: 9, default: on('FR'), boxes: {} });
  it.each([
    ['signed by somebody else', signCountryList(JSON.parse(text), other.privateKey)],
    ['changed after we signed it', list(9, on('US')).replace('US', 'FR')],
    ['not signed', JSON.stringify({ list: text })],
    ['with an empty signature', JSON.stringify({ list: text, signature: '' })],
    ['older', list(4, on('FR'))],
    ['a list with no country', list(9, on())],
    ['a list with a code nobody knows', list(9, on('UK'))],
    ['a list with a mode nobody knows', list(9, { mode: 'block', countries: ['FR'] } as never)],
    ['no list at all', '<html>'],
    ['an empty answer', ''],
  ])('keeps its list when the new one is %s', async (_what, file) => {
    const kept = Buffer.from(list(5, on('US', 'ZA')));
    box.kept = kept;
    serve(file);
    await startCountryList();
    await tenMinutes();
    expect(signInCountries()).toEqual(['US', 'ZA']);
    expect(box.kept).toBe(kept);
    expect(box.audited).toEqual([]);
  });

  it('keeps its list when the server answers an error', async () => {
    box.kept = Buffer.from(list(5, on('US')));
    serve(list(6, on('FR')), 500);
    await startCountryList();
    await settle();
    expect(signInCountries()).toEqual(['US']);
  });

  it('a kept list of another key does not count, and the new one does', async () => {
    box.kept = Buffer.from(
      signCountryList({ number: 50, default: on('FR'), boxes: {} }, other.privateKey),
    );
    serve(list(1, on('US')));
    await startCountryList();
    expect(signInCountries()).toBeNull();
    await settle();
    expect(signInCountries()).toEqual(['US']);
  });

  it.each([
    [{ ...LINES, [LIST]: 'ZA' }, ['ZA'], null],
    [{ ...LINES, [`${LIST}_WATCH`]: 'ZA' }, null, ['ZA']],
    [{ MANTLE_PUBLIC_URL: LINES.MANTLE_PUBLIC_URL }, null, null],
  ])('the .env wins, and no line fetches nothing (%#)', async (env, real, trial) => {
    setEnv(env);
    box.kept = Buffer.from(list(5, on('US')));
    await startCountryList();
    await tenMinutes();
    expect(box.fetched).toEqual([]);
    expect([signInCountries(), signInCountriesWatch()]).toEqual([real, trial]);
  });

  it.each([
    { [`${LIST}_URL`]: LINES[`${LIST}_URL`] },
    { [`${LIST}_KEY`]: LINES[`${LIST}_KEY`] },
    { ...LINES, [`${LIST}_URL`]: 'http://lists.example.com/country-list' },
    { ...LINES, [`${LIST}_KEY`]: 'ed25519:short' },
  ])('half or wrong lines stop the box (%#)', (env) => {
    setEnv(env);
    expect(() => assertEnvShape()).toThrow(/SIGNIN_COUNTRIES_URL/);
  });
});
