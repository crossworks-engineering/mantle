/**
 * The sign-in countries of the box policy (docs/policy.md): which routes ask,
 * who is refused, and that a box with no rule is as before. Each route is
 * driven through the gate with its real row, its handler replaced.
 */
import { Hono } from 'hono';
import { Reader } from 'mmdb-lib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetBoxPolicyForTests } from '@mantle/config';
import { gate } from '@/server/middleware/gate';
import { registerRoutes } from '@/server/route-loader';
import { routeManifest } from '@/server/route-manifest.gen';
import { buildRoutePolicy } from './route-policy';

const audited = vi.hoisted(() => [] as { action: string; path?: string; detail?: unknown }[]);
vi.mock('@/lib/audit', async (original) => ({
  ...(await original<typeof import('@/lib/audit')>()),
  auditFireAndForget: (e: (typeof audited)[number]) => void audited.push(e),
}));

import { addressCountry } from './sign-in-country';

/** Every route that begins a session. A new one is a decision: does the
 *  country rule hold it? (A refresh keeps a session, and is not here.) */
const SIGN_IN_ROUTES = [
  'GET /api/auth/oidc/callback',
  'GET /api/auth/oidc/start',
  'POST /api/auth/device-login',
  'POST /api/auth/invite/accept',
  'POST /api/auth/login',
  'POST /api/auth/mobile-login',
  'POST /api/auth/oidc/exchange',
  'POST /api/auth/pair/claim',
  'POST /api/auth/signup',
  'POST /api/auth/token',
];

const ZA = '196.25.1.1';
const US = '8.8.8.8';
const FR = '80.10.246.2';
const KEY = 'MANTLE_POLICY_SIGNIN_COUNTRIES';
const WATCH = 'MANTLE_POLICY_SIGNIN_COUNTRIES_WATCH';
const saved = [process.env[KEY], process.env[WATCH]] as const;

function rule(value: string | undefined, watch?: string): void {
  for (const [key, v] of [
    [KEY, value],
    [WATCH, watch],
  ] as const) {
    if (v === undefined) delete process.env[key];
    else process.env[key] = v;
  }
  resetBoxPolicyForTests();
}

beforeEach(() => {
  audited.length = 0;
  rule(undefined);
});
afterEach(() => rule(...saved));

/** Call a route through the gate from an address: its real row, and a
 *  handler that only says it ran (200). */
async function call(key: string, forwardedFor: string): Promise<Response> {
  const [method, pattern] = key.split(' ') as [string, string];
  const app = new Hono();
  app.use('*', gate());
  registerRoutes(
    app,
    routeManifest
      .filter((e) => e.pattern === pattern)
      .map((e) => ({ ...e, load: async () => ({ [method]: () => new Response('handler') }) })),
    undefined,
    { standInModules: true },
  );
  return app.request(`https://brain.example.invalid${pattern}`, {
    method,
    headers: { 'x-forwarded-for': forwardedFor, 'content-type': 'application/json' },
    ...(method === 'POST' ? { body: '{}' } : {}),
  });
}

const refusals = () => audited.filter((e) => e.action === 'auth.login_refused');
const watched = () => audited.filter((e) => e.action === 'auth.login_country_watch');

describe('addressCountry', () => {
  it.each([
    [ZA, 'ZA'],
    [US, 'US'],
    [FR, 'FR'],
    [`::ffff:${US}`, 'US'],
    ['2001:4860:4860::8888', 'US'],
  ])('%s is %s', (ip, country) => expect(addressCountry(ip)).toBe(country));

  it.each(['10.1.2.3', '172.20.0.1', '192.168.1.9', '100.70.1.1', '127.0.0.1', '::1', 'fd00::1'])(
    '%s is local',
    (ip) => expect(addressCountry(ip)).toBe('local'),
  );

  it('a call that did not come through the proxy is local', () => {
    expect(addressCountry('unknown')).toBe('local');
  });

  it.each(['192.0.2.1', '240.0.0.1', 'junk', ''])('%s is not known', (ip) => {
    expect(addressCountry(ip)).toBeNull();
  });
});

describe('the routes that ask', () => {
  it('are the ones that begin a session, no other', () => {
    const rows = [...buildRoutePolicy(routeManifest).values()]
      .filter((r) => r.signIn && r.method !== 'HEAD')
      .map((r) => r.key);
    expect(rows.sort()).toEqual(SIGN_IN_ROUTES);
  });
});

describe('a box with a country list', () => {
  it.each(SIGN_IN_ROUTES)('%s: refused from another country', async (key) => {
    rule('US,ZA');
    const res = await call(key, `80.10.246.${10 + SIGN_IN_ROUTES.indexOf(key)}`);
    expect(res.status).toBe(403);
    expect(res.headers.get('set-cookie')).toBeNull();
    const text = await res.text();
    expect(text).toContain(
      'The country of your IP address is France. Sign-in from this country is blocked.',
    );
    if (key.startsWith('POST')) {
      expect(JSON.parse(text).code).toBe('policy_signin_country');
    } else {
      expect(res.headers.get('content-type')).toContain('text/html');
      expect(text).toContain('<h1>Sign-in blocked</h1>');
    }
    expect(refusals()).toEqual([
      expect.objectContaining({
        path: key.split(' ')[1],
        detail: { reason: 'country', country: 'FR' },
      }),
    ]);
  });

  it('one audit row a minute per address, every try refused', async () => {
    rule('US,ZA');
    for (let i = 0; i < 5; i++) {
      expect((await call('GET /api/auth/oidc/start', '80.10.246.100')).status).toBe(403);
    }
    expect(refusals()).toHaveLength(1);
  });

  it.each([ZA, US, '10.1.2.3'])('sign-in goes on from %s', async (ip) => {
    rule('US,ZA');
    expect((await call('POST /api/auth/login', ip)).status).toBe(200);
    expect(refusals()).toEqual([]);
  });

  it('an address the file does not know is refused', async () => {
    rule('US,ZA');
    const res = await call('POST /api/auth/login', '192.0.2.1');
    expect(res.status).toBe(403);
    expect((await res.json()).error).toContain('The country of your IP address is not known');
  });

  it('a made-up X-Forwarded-For in front of the real address changes nothing', async () => {
    rule('US,ZA');
    expect((await call('POST /api/auth/login', `${US}, ${FR}`)).status).toBe(403);
  });

  it.each([
    'POST /api/auth/token/refresh',
    'POST /api/oauth/token',
    'POST /api/oauth/register',
    'GET /api/auth/oidc/config',
  ])('%s is not asked', async (key) => {
    rule('US,ZA');
    expect((await call(key, FR)).status).toBe(200);
    expect(refusals()).toEqual([]);
  });
});

describe('a country list on trial', () => {
  it.each(SIGN_IN_ROUTES)('%s: goes on from another country, and is written down', async (key) => {
    rule(undefined, 'US,ZA');
    const res = await call(key, `80.10.247.${10 + SIGN_IN_ROUTES.indexOf(key)}`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('handler');
    expect(refusals()).toEqual([]);
    expect(watched()).toEqual([
      expect.objectContaining({
        path: key.split(' ')[1],
        detail: { reason: 'country', country: 'FR' },
      }),
    ]);
  });

  it('writes down an address the file does not know', async () => {
    rule(undefined, 'US,ZA');
    expect((await call('POST /api/auth/login', '192.0.2.7')).status).toBe(200);
    expect(watched()).toEqual([
      expect.objectContaining({ detail: { reason: 'country', country: null } }),
    ]);
  });

  it.each([ZA, US, '10.1.2.3'])('nothing to write from %s', async (ip) => {
    rule(undefined, 'US,ZA');
    expect((await call('POST /api/auth/login', ip)).status).toBe(200);
    expect(audited).toEqual([]);
  });

  it('beside a list that refuses: each does its own work', async () => {
    rule('US,ZA,FR', 'US,ZA');
    expect((await call('POST /api/auth/login', '80.10.247.90')).status).toBe(200);
    expect(watched()).toHaveLength(1);
    // India: on neither list.
    expect((await call('POST /api/auth/login', '49.36.0.1')).status).toBe(403);
    expect(refusals()).toHaveLength(1);
    expect(watched()).toHaveLength(1);
  });

  it('a country file that cannot be read stops nobody, and still refuses under a real list', async () => {
    vi.spyOn(Reader.prototype, 'get').mockImplementation(() => {
      throw new Error('cut file');
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      rule(undefined, 'US,ZA');
      expect((await call('POST /api/auth/login', FR)).status).toBe(200);
      rule('US,ZA');
      expect((await call('POST /api/auth/login', US)).status).toBe(500);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('a box with no country list', () => {
  it('sign-in works from everywhere', async () => {
    expect((await call('POST /api/auth/login', FR)).status).toBe(200);
    expect((await call('POST /api/auth/login', '192.0.2.1')).status).toBe(200);
    expect(refusals()).toEqual([]);
  });
});
