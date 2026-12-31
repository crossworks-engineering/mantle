/**
 * The Control Center's own half is never loaded off a Control Center (owner
 * decision B, 2026-11-09; base docs/control-center.md). Base pins the SCIM
 * side (its cc-only.test.ts). This file pins the half the Enterprise
 * Edition brings. With the control-center switch off:
 *
 *  - every Fleet route answers 404 and loads no CC code;
 *  - the control service idles: it loads no key, no run and no CC store.
 *
 * And a scan: no module outside the CC-only set imports a CC-only module
 * at top level (a type-only import loads nothing). The control_* tools'
 * registration is pinned in packages/tools builtins-control.test.ts.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const loaded: string[] = [];
  return {
    loaded,
    flag: (name: string) => () => {
      loaded.push(name);
      return {};
    },
    worker: null as (() => Promise<unknown>) | null,
  };
});
vi.mock('@/lib/ee/control/fleet', () => h.flag('control/fleet')());
vi.mock('@/lib/ee/control/run', () => h.flag('control/run')());
vi.mock('@/lib/ee/control/key', () => h.flag('control/key')());
vi.mock('@/lib/ee/control/service', () => h.flag('control/service')());
vi.mock('@/lib/ee/control/invite-keys', () => h.flag('control/invite-keys')());
vi.mock('@mantle/tools/ee/fleet-secwall', () => h.flag('tools/fleet-secwall')());
vi.mock('@mantle/db/ee/control-center', () => h.flag('db/control-center')());
vi.mock('@mantle/db/ee/switchboard', () => h.flag('db/switchboard')());
vi.mock('@mantle/db/ee/switchboard-hub', () => h.flag('db/switchboard-hub')());
vi.mock('@/lib/ee/switchboard/hub', () => h.flag('switchboard/hub')());
vi.mock('@/lib/auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth')>()),
  ownerCaller: () => ({ id: 'x', email: 'x', actor: { id: 'x', email: 'x' } }),
}));
vi.mock('../../../workers/_runner', () => ({
  runWorker: (_name: string, setup: () => Promise<unknown>) => {
    h.worker = setup;
  },
}));

beforeAll(() => {
  vi.stubEnv('MANTLE_EDITION_FEATURES', 'control-center=off');
});
afterAll(() => vi.unstubAllEnvs());

const req = (path: string, method = 'GET') =>
  new Request(`https://box.example.invalid${path}`, {
    method,
    headers: { authorization: 'Bearer anything' },
  });
const ctx = { params: Promise.resolve({ id: '00000000-0000-4000-8000-000000000001' }) };

describe('off a Control Center', () => {
  it('every Fleet route answers 404', async () => {
    const fleet = await import('../../../app/api/(ee)/fleet/route');
    const bans = await import('../../../app/api/(ee)/fleet/bans/route');
    const lift = await import('../../../app/api/(ee)/fleet/bans/[id]/lift/route');
    const boxes = await import('../../../app/api/(ee)/fleet/boxes/route');
    const box = await import('../../../app/api/(ee)/fleet/boxes/[id]/route');
    const keys = await import('../../../app/api/(ee)/fleet/keys/route');
    const keyTest = await import('../../../app/api/(ee)/fleet/keys/test/route');
    const matrix = await import('../../../app/api/(ee)/fleet/matrix/route');
    const models = await import('../../../app/api/(ee)/fleet/models/route');
    const settings = await import('../../../app/api/(ee)/fleet/settings/route');
    const tool = await import('../../../app/api/(ee)/fleet/tool/route');
    const invite = await import('../../../app/api/(ee)/fleet/invite/route');
    const defaultModel = await import('../../../app/api/(ee)/fleet/default-model/route');
    const secwall = await import('../../../app/api/(ee)/fleet/secwall/route');
    const switchboard = await import('../../../app/api/(ee)/fleet/switchboard/route');
    for (const r of [
      await fleet.GET(),
      await switchboard.GET(),
      await switchboard.PUT(req('/api/fleet/switchboard', 'PUT')),
      await keys.POST(req('/api/fleet/keys', 'POST')),
      await keys.GET(),
      await keyTest.POST(req('/api/fleet/keys/test', 'POST')),
      await models.POST(req('/api/fleet/models', 'POST')),
      await settings.POST(req('/api/fleet/settings', 'POST')),
      await tool.POST(req('/api/fleet/tool', 'POST')),
      await invite.POST(req('/api/fleet/invite', 'POST')),
      await defaultModel.GET(),
      await defaultModel.PUT(req('/api/fleet/default-model', 'PUT')),
      await defaultModel.DELETE(),
      await matrix.GET(req('/api/fleet/matrix')),
      await secwall.GET(req('/api/fleet/secwall')),
      await bans.POST(req('/api/fleet/bans', 'POST')),
      await lift.POST(req('/x', 'POST'), ctx),
      await boxes.POST(req('/api/fleet/boxes', 'POST')),
      await box.DELETE(req('/x', 'DELETE'), ctx),
    ]) {
      expect(r.status).toBe(404);
    }
  });

  it('the control service idles', async () => {
    await import('../../../workers/control');
    expect(h.worker).not.toBeNull();
    expect(await h.worker!()).toBeUndefined();
  });

  it('the Switchboard hub idles, its own switch on or not', async () => {
    vi.stubEnv('MANTLE_EDITION_FEATURES', 'control-center=off,switchboard=on');
    await import('../../../workers/switchboard');
    expect(await h.worker!()).toBeUndefined();
    vi.stubEnv('MANTLE_EDITION_FEATURES', 'control-center=off');
  });

  it('none of it loaded any CC code', () => {
    expect(h.loaded).toEqual([]);
  });
});

// --- The scan ---------------------------------------------------------------

const WEB = join(__dirname, '../../..');
const REPO = join(WEB, '../..');

/** The CC-only modules, by their path in the repo (no extension). */
const CC_ONLY = [
  /^server\/web\/lib\/ee\/control\/(alerts|fleet|run|key|key-lines|collect|tool-calls|invite-keys|service)$/,
  // The Switchboard's hub half (docs/switchboard.md); its box half loads on
  // every box with that switch.
  /^server\/web\/lib\/ee\/switchboard\/hub$/,
  /^packages\/db\/src\/ee\/(control-center|switchboard(-hub)?)$/,
  /^packages\/tools\/src\/ee\/(builtins-control(-tools)?|fleet-secwall|switchboard-control)$/,
];

/** Where an import in `file` points, as a repo path, or null for a
 *  package this scan does not follow. */
function target(file: string, spec: string): string | null {
  const store = /^@mantle\/db\/(ee\/(?:control-center|switchboard(?:-hub)?))$/.exec(spec);
  if (store) return `packages/db/src/${store[1]}`;
  if (spec.startsWith('@/')) return `server/web/${spec.slice(2)}`;
  if (spec.startsWith('.')) return relative(REPO, resolve(dirname(file), spec));
  return null;
}

/** The files that are CC code themselves, or a script an operator runs by
 *  hand: they may import it at top level. */
const CC_FILES = [
  /^server\/web\/lib\/ee\/control\/(alerts|fleet|run|key|key-lines|collect|tool-calls|invite-keys|service)\.ts$/,
  /^server\/web\/lib\/ee\/switchboard\/hub\.ts$/,
  /^packages\/db\/src\/ee\/switchboard-hub\.ts$/,
  /^packages\/tools\/src\/ee\/(builtins-control(-tools)?|fleet-secwall|switchboard-control)\.ts$/,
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
      'server/mcp/src',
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
    expect(inCcCode).toContain('server/web/lib/ee/control/fleet.ts: @mantle/db/ee/control-center');
  });
});
