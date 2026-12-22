/**
 * The test lanes, on `bun test`:
 *
 *   bun --no-env-file scripts/test.ts [--lane=<name>] [part of a path ...] [bun test flags ...]
 *
 * `bun run test` is the full lane; `bun run test:<name>` the others. A path part
 * keeps the lane's files whose path holds it. From the first flag on, each
 * argument goes to `bun test` as it is (`-t <name>`, `-u`, `--bail`).
 *
 * `bun test` has no global setup, no include list and no line for the files
 * that ran no test. This script does those three, and nothing else: how a test
 * behaves is in test-setup.ts.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LANES,
  filesRunNoTest,
  filesWithoutTests,
  laneFiles,
  skippedFilesLine,
} from './test-lanes';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const args = process.argv.slice(2);
const laneArg = args[0]?.startsWith('--lane=') ? args.shift()!.slice('--lane='.length) : 'full';
const lane = LANES[laneArg];
if (!lane) {
  console.error(`No test lane ${laneArg}. The lanes: ${Object.keys(LANES).join(', ')}.`);
  process.exit(2);
}
const firstFlag = args.findIndex((a) => a.startsWith('-'));
const given = firstFlag < 0 ? args : args.slice(0, firstFlag);
const flags = firstFlag < 0 ? [] : args.slice(firstFlag);

// A path on disk, however it is written, names itself; anything else is a part
// of a path (`/ws-`).
const parts = given.map((p) => (existsSync(p) ? relative(ROOT, resolve(p)) : p));
const files = laneFiles(lane, ROOT, parts);
if (files.length === 0) {
  console.error(`No test file of the ${laneArg} lane matches ${given.join(' ') || 'its list'}.`);
  process.exit(1);
}

Object.assign(process.env, { NODE_ENV: 'test', MANTLE_ACTOR_CHECK: 'warn' }, lane.env);
// The runtime role's password comes from this key, so the setup below and each
// test file need the same one. A file that seals with the vault keeps it.
if (lane.masterKey) process.env.MANTLE_MASTER_KEY ??= Buffer.alloc(32, 9).toString('base64');

const { default: globalSetup } = await import('./test-global-setup');
await globalSetup();

const tmp = mkdtempSync(join(tmpdir(), 'mantle-test-'));
const list = join(tmp, 'files.txt');
const report = join(tmp, 'junit.xml');
let status: number;
try {
  writeFileSync(list, `${files.join('\n')}\n`);
  const workers = lane.serial ? 1 : availableParallelism();
  const run = spawnSync(
    process.execPath,
    [
      '--no-env-file',
      'test',
      '--isolate=modules',
      `--parallel=${workers}`,
      '--timeout=15000',
      '--only-failures',
      `--files-from=${list}`,
      '--reporter=junit',
      `--reporter-outfile=${report}`,
      '--reporter-junit-suites=flat',
      ...flags,
    ],
    { cwd: ROOT, stdio: 'inherit' },
  );
  status = run.status ?? 1;
  const junit = readFileSync(report, 'utf8');
  // `-t <name>` leaves files without a test on purpose.
  const byName = flags.some((f) => /^(-t|--test-name-pattern)(=|$)/.test(f));
  const empty = byName ? [] : filesWithoutTests(junit);
  if (empty.length > 0) {
    console.error(`\n No test found in: ${empty.join(', ')}`);
    status ||= 1;
  }
  const skipped = filesRunNoTest(junit);
  const line = skippedFilesLine(skipped, !!process.env.MANTLE_TEST_DATABASE_URL);
  if (line) console.log(`\n ${line}\n`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(status);
