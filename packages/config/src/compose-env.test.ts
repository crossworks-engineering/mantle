/**
 * The box-level feature flags reach the containers. Compose passes the app
 * services an explicit list of names (the `x-app-env` anchor), so a flag an
 * operator sets in the host `.env` does nothing unless it is on that list.
 * A member-logins flag once shipped without its line (v0.232.259 to .261):
 * setting it in `.env` changed nothing. That flag is gone (members are always
 * on), but the rule holds for every flag still listed here.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const compose = readFileSync(join(repoRoot, 'docker-compose.yml'), 'utf8');
const anchor = compose.slice(
  compose.indexOf('x-app-env: &app-env'),
  compose.indexOf('\n\n', compose.indexOf('x-app-env: &app-env')),
);

/** Flags a box turns on in its `.env`; each must pass through the anchor. */
const BOX_FLAGS = [
  'MANTLE_RUNS',
  'MANTLE_MCP_TERMINAL',
  'MANTLE_MCP_TOOL_MAP',
  'MANTLE_APP_TIMERS',
  'MANTLE_DB_RUNTIME_ROLE',
  // No auto Tables (docs/configuration.md): set by hand on a box when its count
  // of apps holding a Table tool reaches 0.
  'MANTLE_NO_AUTO_TABLES',
  // Own pipelines (docs/pipelines.md): =curated on a managed box.
  'MANTLE_PIPELINES',
  // The day cap of paid Agent pipeline asks (docs/configuration.md).
  'MANTLE_PIPELINE_ASKS_PER_DAY',
  // Calls (plan page 886126b4): the agent worker's flag, the calls host and
  // the key pair the brain signs tokens with (the profile decides what runs).
  'MANTLE_CALLS_AGENT',
  'MANTLE_CALLS_HOST',
  'MANTLE_LIVEKIT_API_KEY',
  'MANTLE_LIVEKIT_API_SECRET',
  // Microsoft Foundry chat routes (docs/foundry.md).
  'MANTLE_FOUNDRY_ENDPOINT',
  'MANTLE_FOUNDRY_API_KEY',
  'MANTLE_FOUNDRY_API_VERSION',
  // The box policy (docs/policy.md): the operator's rules, host .env only.
  'MANTLE_POLICY_TELEGRAM',
  'MANTLE_POLICY_EMAIL_SEND',
  'MANTLE_POLICY_MODEL_DENY',
  'MANTLE_POLICY_PROVIDER_ALLOW',
  'MANTLE_POLICY_PASSWORD_MIN',
  'MANTLE_POLICY_ENDPOINT_ALLOW',
  'MANTLE_POLICY_SIGNIN_COUNTRIES',
  'MANTLE_POLICY_SIGNIN_COUNTRIES_WATCH',
  'MANTLE_POLICY_SIGNIN_COUNTRIES_URL',
  'MANTLE_POLICY_SIGNIN_COUNTRIES_KEY',
  // Company sign-in (docs/oidc-sign-in.md): without its lines a mode set in
  // the host .env would never reach the app, and required would apply nothing.
  'MANTLE_OIDC_MODE',
  'MANTLE_OIDC_ISSUER',
  'MANTLE_OIDC_CLIENT_ID',
  'MANTLE_OIDC_CLIENT_SECRET',
  'MANTLE_OIDC_LABEL',
  'MANTLE_OIDC_SESSION_HOURS',
  'MANTLE_OIDC_OUTSIDE',
  // SCIM (docs/scim.md): without it the provider's calls answer 404 and a
  // person blocked in the provider keeps Mantle access.
  'MANTLE_SCIM_TOKEN_HASH',
  'MANTLE_SCIM_AUTO_LINK',
  // Control Center (docs/control-center.md): without them a subject box
  // refuses every control call.
  'MANTLE_CONTROL_CENTER',
  'MANTLE_CONTROL_CENTER_KEY',
  'MANTLE_CONTROL_CENTER_LABEL',
  'MANTLE_CONTROL_CENTER_SCOPE',
  // The edition switches (docs/editions.md): without it a box cannot turn a
  // pack's switch back.
  'MANTLE_EDITION_FEATURES',
];

describe('compose passes the box flags to the app services', () => {
  for (const name of BOX_FLAGS) {
    it(name, () => {
      expect(anchor).toMatch(new RegExp(`^\\s+${name}: \\$\\{${name}:-\\}$`, 'm'));
    });
  }
  // The checks' floor at migrate (0301): raise unless the box says keep,
  // with its reason (docs/update-prod.md, "Keep one box below on").
  it('MANTLE_CHECK_FLOOR', () => {
    expect(anchor).toMatch(/^\s+MANTLE_CHECK_FLOOR: \$\{MANTLE_CHECK_FLOOR:-raise\}$/m);
    expect(anchor).toMatch(/^\s+MANTLE_CHECK_FLOOR_REASON: \$\{MANTLE_CHECK_FLOOR_REASON:-\}$/m);
  });
});

/**
 * The tailscale sidecar is always up, and tailscaled starts its log upload at
 * boot, logged in or not. The opt-out is on by default so a box that never
 * activated a tailnet sends Tailscale nothing (docs/tailscale.md, Client logs).
 * It has to be the env form while the entrypoint is tailscaled itself:
 * TS_TAILSCALED_EXTRA_ARGS is read by containerboot, which this service skips.
 */
describe('the tailscale sidecar sends no client logs', () => {
  const services = compose.slice(compose.indexOf('\nservices:\n'));
  const svc = services.split(/\n(?= {2}[a-z_]+:\n)/).find((b) => b.startsWith('  tailscale:\n'));

  it('defaults the opt-out on, with a box-level way back', () => {
    expect(svc).toMatch(/^\s+TS_NO_LOGS_NO_SUPPORT: \$\{TS_NO_LOGS_NO_SUPPORT:-true\}$/m);
  });

  it('runs tailscaled directly, so that env is what tailscaled reads', () => {
    expect(svc).toMatch(/^\s+entrypoint:\n\s+- tailscaled$/m);
    expect(svc).not.toContain('TS_TAILSCALED_EXTRA_ARGS');
  });
});

/**
 * Optional services (@mantle/config services): a dashboard switch starts or
 * stops ONE container, so the app containers' env does not change with it.
 * Each one learns the live state from the updater's services.json, which it
 * can only read when the signal dir is mounted. Web mounts it read-write (it
 * writes update requests); every other app service read-only.
 */
describe('every app service can read the live optional-service state', () => {
  const services = compose.slice(compose.indexOf('\nservices:\n'));
  const blocks = services.split(/\n(?= {2}[a-z_]+:\n)/).slice(1);
  const appServices = blocks.filter((b) => b.includes('<<: *app-env'));
  const name = (b: string) => b.slice(2, b.indexOf(':'));

  // Compose checks a `${X:?}` guard on every command, profile on or off: the
  // calls service's guards stopped every roll on a box without calls
  // (v0.400.23). An optional service checks its values when it starts.
  it('no service behind a profile requires a variable', () => {
    for (const b of blocks.filter((x) => /^\s+profiles:/m.test(x))) {
      expect(b, name(b)).not.toMatch(/\$\{[A-Z_]+:\?/);
    }
  });

  it('the anchor passes the box profiles', () => {
    expect(anchor).toMatch(/^\s+MANTLE_COMPOSE_PROFILES: \$\{COMPOSE_PROFILES:-\}$/m);
  });

  // The documents engine (profile `documents`): its address by service name
  // and the password the box generated, inert until the profile is on.
  it('the anchor wires the documents engine', () => {
    expect(anchor).toMatch(/^\s+GOTENBERG_URL: http:\/\/gotenberg:3000$/m);
    expect(anchor).toMatch(/^\s+GOTENBERG_PASSWORD: \$\{GOTENBERG_PASSWORD:-\}$/m);
    const svc = compose.slice(compose.indexOf('\n  gotenberg:\n'));
    expect(svc).toMatch(/^\s+profiles: \['documents'\]$/m);
    // No outbound fetch at all, one opening: the print origin, anchored,
    // and the engine's own upload dir.
    expect(svc).toMatch(/CHROMIUM_DENY_PRIVATE_IPS: 'true'/);
    expect(svc).toMatch(/CHROMIUM_DENY_PUBLIC_IPS: 'true'/);
    // The print origin, and on it only the paths a print loads: the print
    // and render surfaces, the share runtime, the fonts, the byte routes
    // of images, drawings and canvas posters (lib/auth-constants.ts
    // RENDER_ASSET_RE); a caller's HTML reaches no other route.
    expect(svc).toMatch(
      /CHROMIUM_ALLOW_LIST: '\^http:\/\/web:3000\/\(print\|render\|share-runtime\|excalidraw-assets\|Inter\|fonts\|api\/files\/files\|api\/draws\|api\/presents\)\/\|\^http:\/\/web:3000\/\(favicon\\\.ico\|icon\\\.svg\|apple-icon\\\.png\)\$\$\|\^file:\/\/\/tmp\/'/,
    );
    // The engine's default file rule kept, and no folder listed: a caller's
    // HTML never finds another job's files in /tmp.
    expect(svc).toContain("CHROMIUM_DENY_LIST: '^file:(?!//\\/tmp/).*|^file:.*/$$'");
    expect(svc).toMatch(/API_DISABLE_DOWNLOAD_FROM: 'true'/);
    expect(svc).toMatch(/WEBHOOK_DISABLE: 'true'/);
  });

  it('finds the app services', () => {
    expect(appServices.map(name)).toEqual(expect.arrayContaining(['web', 'api', 'worker_files']));
  });

  for (const b of appServices) {
    const n = name(b);
    if (n === 'migrate') continue; // a one-shot gate: it calls no optional service
    it(n, () => {
      const mount = n === 'web' ? /update-signal:\/signal$/m : /update-signal:\/signal:ro$/m;
      expect(b).toMatch(mount);
    });
  }
});

/**
 * A stop waits for the process's own exit deadline (@mantle/std/shutdown,
 * A10 #15 fix round 1 L3): Docker sends SIGKILL after stop_grace_period
 * (10 s when unset), so a service whose teardown may take longer names a
 * grace period past its deadline. The API drains pg-boss and DBOS (45 s),
 * the workers' runner allows 15 s, the web server 5 s.
 */
describe('a stop waits for the exit deadline', () => {
  const services = compose.slice(compose.indexOf('\nservices:\n'));
  const blocks = services.split(/\n(?= {2}[a-z_]+:\n)/).slice(1);
  const name = (b: string) => b.slice(2, b.indexOf(':'));
  const graceMs = (b: string) => {
    const m = /^ {4}stop_grace_period: (\d+)s$/m.exec(b);
    return m ? Number(m[1]) * 1000 : 10_000;
  };
  const deadline = (file: string, constName: string) => {
    const text = readFileSync(join(repoRoot, file), 'utf8');
    const m = new RegExp(`const ${constName} = ([\\d_]+);`).exec(text);
    if (!m) throw new Error(`${constName} not found in ${file}`);
    return Number(m[1]!.replace(/_/g, ''));
  };
  const api = deadline('server/api/src/main.ts', 'API_EXIT_DEADLINE_MS');
  const worker = deadline('server/web/workers/_runner.ts', 'EXIT_DEADLINE_MS');

  it('the API', () => {
    const b = blocks.find((x) => name(x) === 'api')!;
    expect(graceMs(b)).toBeGreaterThan(api);
  });

  it('every worker', () => {
    const workers = blocks.filter((b) => name(b).startsWith('worker_'));
    // 8 since worker_email, worker_microsoft and worker_calendar left with
    // the old sync (Sync M4).
    expect(workers.length).toBeGreaterThanOrEqual(8);
    for (const b of workers) expect([name(b), graceMs(b) > worker]).toEqual([name(b), true]);
  });

  it('the web server (5 s, inside the default)', () => {
    const b = blocks.find((x) => name(x) === 'web')!;
    expect(graceMs(b)).toBeGreaterThan(5_000);
  });
});
