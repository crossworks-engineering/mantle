/**
 * The test lanes (scripts/test.ts runs them): which files each one runs, and
 * with which settings.
 */
import { Glob } from 'bun';

export type Lane = {
  include: string[];
  exclude?: string[];
  /** Settings of the run, over the shared ones (scripts/test.ts). */
  env?: Record<string, string>;
  /** Each file needs one MANTLE_MASTER_KEY, the same as the setup's. */
  masterKey?: boolean;
  /** One file at a time. */
  serial?: boolean;
};

const ON: string[] = [
  'server/web/server/w6b-*.db.test.ts',
  'server/web/server/a2b2b-write-gateway.db.test.ts',
  'server/web/lib/grants.db.test.ts',
  // The grant tools over MCP beside the routes: the same actor.
  'server/web/server/grants-mcp.db.test.ts',
  'server/web/server/a6-grant-sweep.db.test.ts',
  'server/web/server/a6b-exit-sweep.db.test.ts',
  'packages/db/src/workspaces*.db.test.ts',
  'packages/db/src/write-role.db.test.ts',
  'packages/db/src/matrix/**/*.test.ts',
  'server/web/server/app-draft-scope.db.test.ts',
  // The Admin login is role AND membership, warn (the full run) and on.
  'server/web/lib/auth/admin-membership.db.test.ts',
  // The Login and adminFacts, scoped and unscoped, warn and on.
  'server/web/lib/auth/admin-facts.db.test.ts',
  // The handlers that ask adminFacts of the Login, beside the legacy kind.
  'server/web/lib/auth/admin-facts-handlers.db.test.ts',
  // The area check in the gate's step 5, warn and on.
  'server/web/lib/auth/s9-area-fold.db.test.ts',
  // The folders above what a login reads, as structure (0311), off, warn and on.
  'server/web/server/s13-folder-trail-sweep.db.test.ts',
  'packages/db/src/folder-trail-0311.db.test.ts',
  // A fresh install's first sign-up and the first owner's exit (on).
  'server/web/server/ws-fresh-signup.db.test.ts',
];

export const LANES: Record<string, Lane> = {
  // Everything, but the two lanes that run on their own.
  full: {
    include: [
      'packages/**/src/**/*.test.ts',
      'server/**/*.test.ts',
      'eslint-rules/**/*.test.ts',
      'infra/**/*.test.ts',
    ],
    exclude: ['**/*.matrix.test.ts', '**/*.serial.db.test.ts'],
  },
  // The suite with the actor check off: the plain production path, where
  // nothing is checked and no setting is sent. The db package and the route
  // sweeps run here as they do on a box whose check is off. test-setup.ts
  // still fails a test on a miss, and with the check off none is recorded.
  'actor-off': {
    include: [
      'packages/db/src/**/*.test.ts',
      'server/web/server/*sweep*.test.ts',
      // A login's locked draft read on the plain system pool (the default).
      'server/web/server/app-draft-scope.db.test.ts',
    ],
    exclude: ['**/*.matrix.test.ts', '**/*.serial.db.test.ts'],
    env: { MANTLE_ACTOR_CHECK: 'off' },
  },
  // The write-path cells with the actor check on: a scoped login write runs on
  // the write role and the database refuses what its checks refuse, as on a
  // box whose check is on (dev). The member write cells, the workspaces cells,
  // the write role's cells and the gateway's, and the grant sweep (its
  // recorded answers, in check on).
  'actor-on': {
    include: ON,
    exclude: ['**/*.matrix.test.ts', '**/*.serial.db.test.ts'],
    env: { MANTLE_ACTOR_CHECK: 'on' },
  },
  // The same cells with both checks on: each scratch database is switched by
  // MANTLE_TEST_EDIT_CHECK (test-support.ts) as an operator switches a box
  // (mantle_set_edit_check). The folder edit cells too.
  'edit-on': {
    include: [
      ...ON,
      'packages/db/src/edit-check*.test.ts',
      'packages/db/src/a2b-nested-tx.db.test.ts',
      'server/web/server/a3a-folders.db.test.ts',
      // The store brokers (it sets both checks on itself, too).
      'server/web/server/a3b-store-brokers.db.test.ts',
      // The files and snapshot stores.
      'server/web/server/a3b2-store-brokers.db.test.ts',
      // The A8 findings' cells with both checks on.
      'server/web/server/a8-findings.db.test.ts',
      // The runs worker, the stdio MCP server and the Telegram poller on the
      // write role.
      'server/web/server/worker-write-role.db.test.ts',
      // An Admin user's write request on the write role.
      'server/web/server/f4-admin-write-role.db.test.ts',
      // The owner's management flows on the write role.
      'server/web/server/f4-owner-flows.db.test.ts',
      // The fail-closed branches with both checks on.
      'packages/db/src/fail-closed.db.test.ts',
      // The parser keys the extractor keeps on a file node (the failure
      // count, the native PDF read that found nothing), both checks on.
      'server/api/src/agent/extract/parser-node-keys.db.test.ts',
    ],
    exclude: ['**/*.matrix.test.ts', '**/*.serial.db.test.ts'],
    env: { MANTLE_ACTOR_CHECK: 'on', MANTLE_TEST_EDIT_CHECK: 'on' },
  },
  // The database suites with the app's pools on the runtime role
  // (docs/runtime-role.md): the system pool and the LISTEN connections log in
  // as mantle_runtime, while each test's own fixtures keep the superuser URL.
  // What a box runs after its roll.
  'runtime-role': {
    include: ['packages/**/src/**/*.db.test.ts', 'server/**/*.db.test.ts'],
    exclude: ['**/*.matrix.test.ts', '**/*.serial.db.test.ts'],
    env: { MANTLE_DB_RUNTIME_ROLE: '1' },
    masterKey: true,
  },
  // The A8 matrix: the SQL grid and the surface cells (docs/actors.md, "Proof").
  matrix: {
    include: ['packages/**/src/**/*.matrix.test.ts', 'server/**/*.matrix.test.ts'],
  },
  // The files that change something the whole cluster shares (a role's
  // password: narrow-password.serial.db.test.ts): one file at a time, and no
  // other run beside it on the same database server.
  serial: {
    include: ['packages/**/src/**/*.serial.db.test.ts', 'server/**/*.serial.db.test.ts'],
    serial: true,
  },
};

/** The lane's test files, sorted, as paths from `root`: those whose path holds
 *  one of `parts`, or all of them when there are none. */
export function laneFiles(lane: Lane, root: string, parts: readonly string[]): string[] {
  const out = new Set<string>();
  const left = (lane.exclude ?? []).map((g) => new Glob(g));
  for (const pattern of lane.include) {
    // The files on disk, never through a link: node_modules holds the
    // workspace packages a second time.
    for (const file of new Glob(pattern).scanSync({ cwd: root })) {
      if (/(^|\/)(node_modules|dist)\//.test(file)) continue;
      if (left.some((g) => g.match(file))) continue;
      if (parts.length > 0 && !parts.some((p) => file.includes(p))) continue;
      out.add(file);
    }
  }
  return [...out].sort();
}

/** The files in a flat JUnit report of `bun test`, with their counts. */
function reportedFiles(junit: string): { file: string; tests: number; skipped: number }[] {
  return [...junit.matchAll(/<testsuite [^>]*>/g)].map(([suite]) => {
    const attr = (name: string) => suite.match(new RegExp(` ${name}="([^"]*)"`))?.[1] ?? '';
    return { file: attr('file'), tests: Number(attr('tests')), skipped: Number(attr('skipped')) };
  });
}

/** How many files ran no test: each test in them was skipped. */
export function filesRunNoTest(junit: string): number {
  return reportedFiles(junit).filter((f) => f.tests === f.skipped).length;
}

/** The files that hold no test at all, as when the list a sweep makes its
 *  tests from is empty. `bun test` passes such a file, so the runner fails it. */
export function filesWithoutTests(junit: string): string[] {
  return reportedFiles(junit)
    .filter((f) => f.tests === 0)
    .map((f) => f.file);
}

/**
 * The line for a run in which `skipped` test files ran no test, or null when
 * each file ran one. About 500 test files need a database and skip when
 * MANTLE_TEST_DATABASE_URL is not set (`describe.skipIf(!URL)`): such a run is
 * green, so it must say that it does not prove them.
 */
export function skippedFilesLine(skipped: number, hasDatabase: boolean): string | null {
  if (skipped <= 0) return null;
  const files = skipped === 1 ? '1 test file' : `${skipped} test files`;
  return hasDatabase
    ? `NOT RUN: ${files} ran no test (each test in them was skipped).`
    : `DATABASE TESTS NOT RUN: ${files} ran no test. MANTLE_TEST_DATABASE_URL is not set, so this run does not prove the files that need a database.`;
}
