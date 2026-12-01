import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Cross-artifact invariants: rules that live in TWO files which must agree,
 * where nothing else in the pipeline notices when they stop agreeing.
 *
 * The motivating failure (v0.202.1 → v0.206.2): the Dockerfile installed
 * postgresql-client-18 while `resolvePgDump` still looked for 17, the operator
 * error strings told people to install 17, and docs/backups.md documented 17.
 * `pg_dump` REFUSES a server newer than itself, so a client older than
 * POSTGRES_IMAGE_TAG aborts every dump — in the backup path, the last place a
 * silent half-fix is affordable. It went undetected for two days because each
 * file is individually correct-looking; only the PAIR is wrong.
 *
 * Typecheck, lint and the test suite were all green throughout. This file is
 * the guard. Precedent: packages/app-build/src/kit.test.ts, the @host kit ↔
 * bridge protocol mirror tripwire.
 */

const REPO_ROOT = join(__dirname, '..', '..', '..');
const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), 'utf8');

const DOCKERFILE = 'Dockerfile';
const COMPOSE = 'docker-compose.yml';
const COMPOSE_DEV = 'docker-compose.dev.yml';
const COMPOSE_CORE = 'docker-compose.core.yml';
const BACKUP = 'packages/content/src/backup.ts';

/** Service names declared under a compose file's top-level `services:` key. */
function composeServices(rel: string): string[] {
  const lines = read(rel).split('\n');
  const start = lines.findIndex((l) => l === 'services:');
  if (start < 0) throw new Error(`no top-level services: key in ${rel}`);
  const names: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break; // next top-level key
    const m = line.match(/^ {2}([a-z][a-z0-9_]*):\s*$/);
    if (m) names.push(m[1]!);
  }
  return names;
}

/** Service names in `rel` that carry a `profiles:` key (i.e. do NOT start on a
 *  bare `docker compose up -d`). Indentation-based, same discipline as
 *  composeServices above. */
function profiledServices(rel: string): string[] {
  const lines = read(rel).split('\n');
  const names: string[] = [];
  let current: string | null = null;
  let inServices = false;
  for (const line of lines) {
    if (line === 'services:') {
      inServices = true;
      continue;
    }
    if (/^\S/.test(line)) inServices = false;
    if (!inServices) continue;
    const svc = line.match(/^ {2}([a-z][a-z0-9_]*):\s*$/);
    if (svc) current = svc[1]!;
    if (current && /^ {4}profiles:/.test(line)) names.push(current);
  }
  return names;
}

/** Major version of the Postgres client apt-installed into the server image. */
function dockerfileClientMajor(): number {
  const m = read(DOCKERFILE).match(/postgresql-client-(\d+)/);
  if (!m) throw new Error(`no postgresql-client-<major> found in ${DOCKERFILE}`);
  return Number(m[1]);
}

/** Major version of the Postgres SERVER a compose file defaults to, read from
 *  the `${POSTGRES_IMAGE_TAG:-pgNN}` fallback (the value a box gets when it
 *  sets nothing — which is the case that has to be safe out of the box). */
function composeServerMajor(rel: string): number {
  const m = read(rel).match(/POSTGRES_IMAGE_TAG:-pg(\d+)/);
  if (!m) throw new Error(`no \${POSTGRES_IMAGE_TAG:-pg<major>} default found in ${rel}`);
  return Number(m[1]);
}

/** The literal candidate list inside resolvePgDump(), in order. */
function pgDumpCandidates(): string[] {
  const src = read(BACKUP);
  const block = src.match(/const candidates = \[([\s\S]*?)\];/);
  if (!block) throw new Error(`could not find the candidates array in ${BACKUP}`);
  return [...block[1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
}

describe('core-only override ↔ main compose', () => {
  // docker-compose.core.yml shrinks the stack by adding `profiles: ["full"]`
  // to services the main file defines. Compose treats an override entry for an
  // UNKNOWN service as a definition, not an error — so a service renamed in
  // docker-compose.yml would silently escape the core gate and start on every
  // 4 GB core box at its next update. Only the pair is checkable.
  it(`every service ${COMPOSE_CORE} gates exists in ${COMPOSE}`, () => {
    const main = composeServices(COMPOSE);
    for (const svc of composeServices(COMPOSE_CORE)) {
      expect(
        main,
        `${COMPOSE_CORE} gates '${svc}' but ${COMPOSE} defines no such service — ` +
          `renamed or removed? Update the core override in the same change.`,
      ).toContain(svc);
    }
  });

  it(`${COMPOSE_CORE} only ever ADDS profile gates (never redefines a service)`, () => {
    const body = read(COMPOSE_CORE)
      .split('\n')
      .filter((l) => !/^\s*#/.test(l) && l.trim() !== '')
      .filter((l) => !/^services:$/.test(l));
    for (const line of body) {
      expect(
        /^ {2}[a-z][a-z0-9_]*:$/.test(line) ||
          /^ {4}profiles: \["full"(, "helpers")?\]$/.test(line),
        `${COMPOSE_CORE} must stay a pure profile gate; unexpected line: ${JSON.stringify(line)}. ` +
          `Real overrides belong in docker-compose.yml (full) or a box's docker-compose.override.yml.`,
      ).toBe(true);
    }
  });

  it(`the doc helper (browser) carries the helpers profile, channel workers don't`, () => {
    // install.sh --helpers re-enables exactly the stateless render helper on
    // a core box (the parser is core on every shape: it reads every upload). A channel worker slipping into the helpers profile would
    // come back with them — this pins the split.
    const src = read(COMPOSE_CORE);
    const gates = new Map(
      [...src.matchAll(/^ {2}([a-z][a-z0-9_]*):\n {4}profiles: (\[[^\]]*\])$/gm)].map((m) => [
        m[1]!,
        m[2]!,
      ]),
    );
    for (const [svc, profiles] of gates) {
      const wantHelpers = svc === 'browser';
      expect(
        profiles,
        `${COMPOSE_CORE}: '${svc}' has profiles ${profiles} — ` +
          (wantHelpers
            ? `the doc helper must be ["full", "helpers"] so --helpers brings it back.`
            : `only browser may carry "helpers"; everything else is full-shape only.`),
      ).toBe(wantHelpers ? '["full", "helpers"]' : '["full"]');
    }
  });

  // The back-compat contract of the split + P4: a bare `docker compose up -d`
  // on an existing box must start EXACTLY the set it always has. A `profiles:`
  // key added to any of these in docker-compose.yml would silently stop that
  // service on every deployed box at its next update — compose gives no
  // warning. Removing a name from this list is therefore a fleet-visible act;
  // do it only alongside the deploy note that announces it.
  it(`${COMPOSE}'s default (profile-less) service set is exactly the fleet shape`, () => {
    const DEFAULT_SERVICES = [
      'postgres',
      'objectstore_init',
      'objectstore',
      'parser',
      // The parser's extra copies: profile-less, but zero containers unless
      // a box sets PARSER_EXTRA_COPIES (deploy.replicas, default 0).
      'parser_more',
      // The service gateway (docs/gateway.md, Data sources 1a): always on,
      // tiny; a box's own services reach the brain only through it.
      'gateway',
      'browser',
      'tailscale',
      'migrate',
      'web',
      'caddy',
      'updater',
      'autoheal',
      'api',
      'worker_telegram',
      'worker_files',
      'worker_docs',
      'worker_events',
      'worker_maintenance',
      'worker_runs',
      'worker_push',
    ];
    const profiled = new Set(profiledServices(COMPOSE));
    const defaults = composeServices(COMPOSE).filter((s) => !profiled.has(s));
    expect(
      defaults.sort(),
      `${COMPOSE}'s profile-less services changed. A service gaining a profiles: key ` +
        `silently stops on every existing box; a brand-new default service starts ` +
        `everywhere. Both are deliberate fleet decisions — update this pin in the same ` +
        `change, with a deploy note.`,
    ).toEqual([...DEFAULT_SERVICES].sort());
  });

  // The parser's copies share ONE block (x-parser): the container is the
  // safety wall for untrusted files (docs/parser.md), so a key added under
  // `parser:` or `parser_more:` alone would give the copies different walls.
  it(`${COMPOSE}'s parser copies take every setting from the one x-parser block`, () => {
    const text = read(COMPOSE);
    const body = (name: string) => {
      const start = text.indexOf(`\n  ${name}:\n`, text.indexOf('\nservices:\n'));
      expect(start, name).toBeGreaterThan(0);
      const next = text.slice(start + 1).search(/\n {2}[a-z][a-z0-9_]*:\s*\n/);
      return text
        .slice(start + 1, next < 0 ? undefined : start + 1 + next)
        .split('\n')
        .slice(1)
        .filter((l) => l.trim() !== '' && !l.trim().startsWith('#'));
    };
    expect(body('parser')).toEqual([
      '    <<: *parser-service',
      '    container_name: mantle_parser',
    ]);
    expect(body('parser_more')).toEqual([
      '    <<: *parser-service',
      '    deploy:',
      '      replicas: ${PARSER_EXTRA_COPIES:-0}',
      '    networks:',
      '      parser:',
      '        aliases: [parser]',
    ]);
    const block = text.slice(
      text.indexOf('x-parser: &parser-service'),
      text.indexOf('\nservices:\n'),
    );
    for (const line of [
      '  mem_limit: ${PARSER_MEM_LIMIT:-3g}',
      '  memswap_limit: ${PARSER_MEM_LIMIT:-3g}',
      "  cap_drop: ['ALL']",
      '  read_only: true',
      '  dns: 0.0.0.0',
      "  labels: ['autoheal=true']",
    ]) {
      expect(block, line).toContain(`\n${line}\n`);
    }
  });

  // objectstore_init copies a box's MinIO data to RustFS once. The script is
  // inlined in BOTH compose files (the updater refreshes compose files, not
  // infra/, so a separate script file would never reach deployed boxes). The
  // two copies must stay identical, or dev would test a migration prod does
  // not run.
  it(`objectstore_init runs the same copy script in ${COMPOSE} and docker-compose.dev.yml`, () => {
    const script = (rel: string) => {
      const text = read(rel);
      const start = text.indexOf('  objectstore_init:');
      const body = text.slice(start, text.indexOf('\n    volumes:', start));
      return body.slice(body.indexOf('      - |')).trim();
    };
    const prod = script(COMPOSE);
    expect(prod).toContain('rustfs.partial');
    expect(prod).toContain('chown 10001:10001');
    expect(script('docker-compose.dev.yml')).toBe(prod);
  });

  // The nightly store-sweep (arch A3b) reads the table and app database
  // folders through the same mounts the web and api write: an app-dbs folder
  // missing here is an empty folder in the container (A3b fix round 1, M3).
  it(`worker_maintenance mounts every store folder the store-sweep walks`, () => {
    const text = read(COMPOSE);
    const start = text.indexOf('\n  worker_maintenance:\n');
    expect(start).toBeGreaterThan(0);
    const next = text.slice(start + 1).search(/\n {2}[a-z][a-z0-9_]*:\s*\n/);
    const body = text.slice(start, next < 0 ? undefined : start + 1 + next);
    for (const dir of ['table-dbs', 'app-dbs']) {
      expect(body, dir).toContain(`\${MANTLE_DATA_DIR:-./data}/${dir}:/data/${dir}`);
    }
  });

  // The app timers' box status collector runs in worker_maintenance
  // (docs/federation.md, "The two tools"): its parser probe needs the
  // parser's network, and its disk number the files mount the web reads.
  it(`worker_maintenance joins the parser's network and mounts the files folder`, () => {
    const text = read(COMPOSE);
    const start = text.indexOf('\n  worker_maintenance:\n');
    expect(start).toBeGreaterThan(0);
    const next = text.slice(start + 1).search(/\n {2}[a-z][a-z0-9_]*:\s*\n/);
    const body = text.slice(start, next < 0 ? undefined : start + 1 + next);
    expect(body).toContain('    networks: *app-networks\n');
    expect(body).toContain(`\${MANTLE_DATA_DIR:-./data}/files:/data/files`);
  });

  it(`${COMPOSE_CORE} gates exactly the doc helper + the three channel workers`, () => {
    // The core shape's OFF list is as load-bearing as the main file's ON list:
    // gating a data-spine service (postgres, web, migrate…) here would brick
    // every core box, and quietly UN-gating a channel worker would put LLM-
    // spending workers back on 4 GB boxes.
    const GATED = ['browser', 'worker_telegram', 'worker_push', 'worker_runs'];
    expect(
      composeServices(COMPOSE_CORE).sort(),
      `${COMPOSE_CORE} must gate exactly the doc helper (browser) and the three ` +
        `channel workers — nothing from the data spine, nothing more, nothing less. ` +
        `Changing the core shape is a deliberate decision; update this pin with it.`,
    ).toEqual([...GATED].sort());
  });
});

describe('pg client ↔ server major', () => {
  it(`${DOCKERFILE}'s client is at least as new as ${COMPOSE}'s default server`, () => {
    const client = dockerfileClientMajor();
    const server = composeServerMajor(COMPOSE);
    expect(
      client,
      `${DOCKERFILE} installs postgresql-client-${client} but ${COMPOSE} defaults ` +
        `POSTGRES_IMAGE_TAG to pg${server}. pg_dump refuses a server newer than itself, ` +
        `so EVERY backup would abort. Bump postgresql-client-N in ${DOCKERFILE} to >= ${server} ` +
        `and add /usr/lib/postgresql/${server}/bin/pg_dump to resolvePgDump in ${BACKUP}.`,
    ).toBeGreaterThanOrEqual(server);
  });

  it(`${DOCKERFILE}'s client is at least as new as ${COMPOSE_DEV}'s default server`, () => {
    const client = dockerfileClientMajor();
    const server = composeServerMajor(COMPOSE_DEV);
    expect(
      client,
      `${DOCKERFILE} installs postgresql-client-${client} but ${COMPOSE_DEV} defaults to ` +
        `pg${server}. The dev stack would fail to back up. Keep the two composes in step.`,
    ).toBeGreaterThanOrEqual(server);
  });
});

describe('resolvePgDump candidate ordering', () => {
  it('offers an explicit pgdg path for the major the image actually installs', () => {
    const client = dockerfileClientMajor();
    const wanted = `/usr/lib/postgresql/${client}/bin/pg_dump`;
    expect(
      pgDumpCandidates(),
      `${DOCKERFILE} installs postgresql-client-${client}, so ${BACKUP} must list ` +
        `${wanted} among its candidates — otherwise the image ships a client the ` +
        `resolver never reaches.`,
    ).toContain(wanted);
  });

  it('checks the newest pgdg path BEFORE the bare PATH name', () => {
    const candidates = pgDumpCandidates();
    const client = dockerfileClientMajor();
    const newest = candidates.indexOf(`/usr/lib/postgresql/${client}/bin/pg_dump`);
    const bare = candidates.indexOf('pg_dump');
    expect(bare, `${BACKUP} must keep a bare 'pg_dump' PATH candidate`).toBeGreaterThanOrEqual(0);
    // Ordering IS the fix. canRun() only probes `--version`, which an OLDER
    // client passes happily before aborting on a newer server — so a host with
    // both clients installed silently picks wrong unless the newest explicit
    // path is checked first.
    expect(
      newest,
      `${BACKUP}: /usr/lib/postgresql/${client}/bin/pg_dump must come BEFORE the bare ` +
        `'pg_dump' PATH entry. canRun() only probes --version, which an older client ` +
        `passes before aborting on a pg${client} server, so PATH-first resolves wrong ` +
        `on any host carrying two clients.`,
    ).toBeLessThan(bare);
  });

  it('orders every explicit pgdg path newest-first', () => {
    const majors = pgDumpCandidates()
      .map((c) => c.match(/\/usr\/lib\/postgresql\/(\d+)\/bin\/pg_dump/)?.[1])
      .filter((m): m is string => Boolean(m))
      .map(Number);
    expect(
      majors,
      `${BACKUP}: explicit /usr/lib/postgresql/<major>/ candidates must be newest-first — ` +
        `the highest installed client is the only always-safe pick.`,
    ).toEqual([...majors].sort((a, b) => b - a));
  });
});

describe('operator-facing backup errors', () => {
  it('never hardcodes a Postgres major', () => {
    // These strings tell an operator how to fix a failed dump. Naming a major
    // makes them go stale the moment the image or compose default moves — which
    // is exactly what happened: they said "install 17" for two days after the
    // image had already moved to 18.
    const src = read(BACKUP);
    const mentions = src.match(/Install a Postgres client/g) ?? [];
    const versionless = src.match(/Install a Postgres client at least as new as the server/g) ?? [];
    expect(mentions.length, `expected the pg_dump advice strings in ${BACKUP}`).toBeGreaterThan(0);
    expect(
      versionless.length,
      `${BACKUP}: every "Install a Postgres client" must continue "at least as new as the ` +
        `server". Naming a major dates the advice — ${mentions.length} mention(s), only ` +
        `${versionless.length} version-agnostic.`,
    ).toBe(mentions.length);
  });

  it('keeps the resolver comment in step with the image it describes', () => {
    // resolvePgDump's doc comment explains WHY the order is what it is, and to
    // do that it names the client the image ships and the server compose
    // defaults to. That makes it a THIRD copy of the same two numbers — useful
    // prose, and one more thing that can quietly go stale. So pin it rather
    // than ban it: the comment may name a major, but only the right one.
    const src = read(BACKUP);
    for (const [, major] of src.matchAll(/postgresql-client-(\d+)/g)) {
      expect(
        Number(major),
        `${BACKUP} describes postgresql-client-${major}, but ${DOCKERFILE} installs ` +
          `postgresql-client-${dockerfileClientMajor()}. Update the comment.`,
      ).toBe(dockerfileClientMajor());
    }
    for (const [, major] of src.matchAll(/POSTGRES_IMAGE_TAG=pg(\d+)/g)) {
      expect(
        Number(major),
        `${BACKUP} describes POSTGRES_IMAGE_TAG=pg${major}, but ${COMPOSE} defaults to ` +
          `pg${composeServerMajor(COMPOSE)}. Update the comment.`,
      ).toBe(composeServerMajor(COMPOSE));
    }
  });
});
