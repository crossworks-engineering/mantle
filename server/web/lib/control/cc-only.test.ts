/**
 * CC code is never loaded off a Control Center (owner decision B,
 * 2026-11-09; docs/control-center.md). A base box is never one: the check
 * is the edition switch `control-center`, which base does not register. So
 * here, with no switch:
 *
 *  - every SCIM route answers the plain 404, and so does the setup screen's
 *    SCIM-token route; GET /api/users/scim answers `{ on: false }`; none of
 *    them loads SCIM's code;
 *  - SCIM's own readers say off whatever the .env holds.
 *
 * And a scan: no module outside the CC-only set imports a CC-only module
 * at top level (a type-only import loads nothing). The Fleet routes, the
 * control_* tools, the CC's store and the control service are an edition's
 * (docs/editions.md); its own test pins them.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CONTROL_CENTER_SWITCH } from '@mantle/config';
import { EDITION_SWITCHES } from '../../../../packages/config/src/edition';

const h = vi.hoisted(() => {
  const loaded: string[] = [];
  return {
    loaded,
    flag: (name: string) => () => {
      loaded.push(name);
      return {};
    },
  };
});
vi.mock('@/lib/scim/service', () => h.flag('scim/service')());
vi.mock('@/lib/scim/settings', () => h.flag('scim/settings')());
vi.mock('@/lib/scim/store', () => h.flag('scim/store')());
vi.mock('@/lib/scim/discovery', () => h.flag('scim/discovery')());
vi.mock('@mantle/db/control-bans', () => h.flag('db/control-bans')());
vi.mock('@/lib/auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth')>()),
  ownerCaller: () => ({ id: 'x', email: 'x', actor: { id: 'x', email: 'x' } }),
}));

beforeAll(() => {
  // In base the box's own line says on, and the switch stays off: base
  // registers none. An edition that registers it (EDITION_SWITCHES) runs
  // this test with the line off.
  vi.stubEnv(
    'MANTLE_EDITION_FEATURES',
    Object.hasOwn(EDITION_SWITCHES, CONTROL_CENTER_SWITCH)
      ? 'control-center=off'
      : 'control-center=on',
  );
  vi.stubEnv('MANTLE_SCIM_TOKEN_HASH', 'ab'.repeat(32));
  vi.stubEnv('MANTLE_OIDC_MODE', 'setup');
});
afterAll(() => vi.unstubAllEnvs());

const req = (path: string, method = 'GET') =>
  new Request(`https://box.example.invalid${path}`, {
    method,
    headers: { authorization: 'Bearer anything' },
  });
const ctx = { params: Promise.resolve({ id: '00000000-0000-4000-8000-000000000001' }) };

describe('off a Control Center', () => {
  it('every SCIM route answers the plain 404', async () => {
    const answers: Response[] = [];
    for (const mod of [
      await import('../../app/scim/v2/ResourceTypes/route'),
      await import('../../app/scim/v2/Schemas/route'),
      await import('../../app/scim/v2/ServiceProviderConfig/route'),
    ]) {
      answers.push(await mod.GET(req('/scim/v2/Schemas')));
    }
    const users = await import('../../app/scim/v2/Users/route');
    answers.push(await users.GET(req('/scim/v2/Users')), await users.POST(req('/scim/v2/Users')));
    const one = await import('../../app/scim/v2/Users/[id]/route');
    for (const m of ['GET', 'PATCH', 'PUT', 'DELETE'] as const) {
      answers.push(await one[m](req('/scim/v2/Users/x', m), ctx));
    }
    for (const r of answers) {
      expect(r.status).toBe(404);
      expect(await r.json()).toEqual({ error: 'not found' });
    }
  });

  it('the SCIM-token route answers 404, and the users area says SCIM is off', async () => {
    const token = await import('../../app/api/users/sso-setup/scim-token/route');
    expect((await token.POST(req('/api/users/sso-setup/scim-token', 'POST'))).status).toBe(404);
    const scim = await import('../../app/api/users/scim/route');
    expect(await (await scim.GET()).json()).toEqual({ on: false });
  });

  it('the SCIM boot check and the leaver report stay off', async () => {
    const { scimBootCheck } = await import('../oidc/boot');
    await scimBootCheck();
    vi.stubEnv('MANTLE_OIDC_MODE', 'off');
    const left = await import('../../app/api/users/[id]/left-behind/route');
    expect((await left.GET(req('/x'), ctx)).status).toBe(404);
    vi.stubEnv('MANTLE_OIDC_MODE', 'setup');
  });

  it('none of it loaded any CC code', () => {
    expect(h.loaded).toEqual([]);
  });
});

// --- The scan ---------------------------------------------------------------

const WEB = join(__dirname, '../..');
const REPO = join(WEB, '../..');

/** The CC-only modules, by their path in the repo (no extension). */
const CC_ONLY = [/^server\/web\/lib\/scim\//, /^packages\/db\/src\/control-bans$/];

/** Where an import in `file` points, as a repo path, or null for a
 *  package this scan does not follow. */
function target(file: string, spec: string): string | null {
  if (spec === '@mantle/db/control-bans') return 'packages/db/src/control-bans';
  if (spec.startsWith('@/')) return `server/web/${spec.slice(2)}`;
  if (spec.startsWith('.')) return relative(REPO, resolve(dirname(file), spec));
  return null;
}

/** The files that are CC code themselves, or a script an operator runs by
 *  hand: they may import it at top level. */
const CC_FILES = [
  /^server\/web\/lib\/scim\//,
  /^server\/web\/scripts\/scim-token\.ts$/,
  // The Control Center's EE modules (LICENSE-EE.md): CC code themselves.
  // Their own scan is server/web/lib/ee/control/cc-only-fleet.test.ts.
  /^packages\/db\/src\/ee\/control-center\.ts$/,
];

function files(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile() && /\.tsx?$/.test(d.name) && !/\.test\.tsx?$/.test(d.name))
    .map((d) => join(d.parentPath, d.name))
    .filter((f) => !f.includes('node_modules') && !f.includes('/.next/'));
}

describe('the scan', () => {
  it('no shared module imports CC code at top level', () => {
    const found: string[] = [];
    const inCcCode: string[] = [];
    for (const root of [
      'server/web/app',
      'server/web/lib',
      'server/web/server',
      'server/web/workers',
      'server/api/src',
      'server/mcp',
      'packages/tools/src',
      'packages/mcp-core/src',
      'packages/runtime/src',
      'packages/db/src',
    ]) {
      for (const f of files(join(REPO, root))) {
        const rel = relative(REPO, f);
        const own = CC_FILES.some((r) => r.test(rel));
        const text = readFileSync(f, 'utf8');
        // A static import or re-export, a side-effect import, or a top-level
        // (not indented) await import: each loads the module at once.
        for (const m of text.matchAll(
          /^(?:(?:import|export)\s+(?!type\b)[^;]*?from\s+|import\s+|\S[^\n]*\bawait import\()'([^']+)'/gm,
        )) {
          const to = target(f, m[1]!);
          if (to && CC_ONLY.some((r) => r.test(to)))
            (own ? inCcCode : found).push(`${rel}: ${m[1]}`);
        }
      }
    }
    expect(found).toEqual([]);
    // The scan does see an import: CC code imports CC code.
    expect(inCcCode).toContain('server/web/lib/scim/service.ts: ./settings');
  });
});
