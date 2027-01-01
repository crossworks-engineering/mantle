/**
 * One command for the records a new tool or a new route moves:
 *
 *   bun run pins:update
 *
 * It runs, in order, what was one step a file before: the route manifest,
 * then the record tests with `-u`. Then it runs the scoreboard's check and
 * lists the records that changed. Read each diff before you commit: the
 * diff is the review.
 *
 * It only adds. It writes no record that holds a decision:
 *
 *  - A baseline recorded on main before a move (each `*_RECORD` switch of a
 *    test) is never recorded again. The body sweep, the rate sweep and the
 *    risk classes get the lines they do not hold yet (MANTLE_PINS_UPDATE=1),
 *    and keep every line they hold.
 *  - A test that still fails under `-u` holds a row to an older answer. The
 *    test says which; that change is yours to name.
 *  - scripts/arch-scoreboard.pins.json is not written. `--pin` also moves
 *    the numbers that may grow (the route counts), so two branches that
 *    each add a route would change the same lines. Lower a pin that went
 *    down, and raise one with its reason in `_notes`, by hand.
 *  - server/web/lib/auth/route-mcp-ledger.json is written by hand: the tool
 *    of a route, or the reason it has none.
 *
 * A record test joins RECORDS when its file is one a new tool or route
 * moves. docs/scripts.md, "`bun run pins:update`".
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const DB_RECORD = 'packages/db/src/access-snapshot.db.test.ts';

/** The record tests, each with what it holds. */
const RECORDS = [
  // tools/list of each connection, and the surface's decisions per name.
  'packages/mcp-core/src/mcp-surface-snapshot.test.ts',
  // Each MCP call, byte for byte.
  'packages/mcp-core/src/mcp-call-snapshot.test.ts',
  // One hash per tool.
  'packages/tools/src/dispatch-parity.test.ts',
  // Each tool's risk class (adds only).
  'packages/runtime/src/risk-class-snapshot.test.ts',
  // The policy row of each route and method.
  'server/web/lib/auth/route-policy-declarations.test.ts',
  // The rows a caller reaches with no rate limit.
  'server/web/lib/route-limits.test.ts',
  // What each guard answers, per route, method and credential.
  'server/web/server/a4-guard-sweep.test.ts',
  // Every write route and body, every route limit (add only).
  'server/web/server/a10-body-sweep.test.ts',
  'server/web/server/a10-rate-sweep.test.ts',
  // Who reads and writes each table. It needs a database: without
  // MANTLE_TEST_DATABASE_URL it skips, and scripts/test.ts says so.
  DB_RECORD,
];

/** Where the records are, for the list at the end. */
const RECORD_PATHS = [
  ':(glob)**/__snapshots__/**',
  'packages/runtime/src/risk-class-snapshot.json',
];

const missing = RECORDS.filter((f) => !existsSync(join(ROOT, f)));
if (missing.length > 0) {
  console.error(`pins:update names a test file that is gone: ${missing.join(', ')}`);
  process.exit(2);
}

const run = (args: string[], env: Record<string, string> = {}) =>
  spawnSync(process.execPath, args, {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, ...env },
  }).status ?? 1;

const step = (n: number, text: string) => console.log(`\n[pins:update ${n}/3] ${text}`);
const byHand: string[] = [];

step(1, 'the route manifest');
if (run(['run', '--cwd', 'server/web', 'route-manifest']) !== 0) process.exit(1);

step(2, `${RECORDS.length} record tests, with -u`);
if (
  run(['--no-env-file', 'scripts/test.ts', ...RECORDS, '-u'], { MANTLE_PINS_UPDATE: '1' }) !== 0
) {
  byHand.push(
    'A record test failed (its name is above, after "(fail)"). It holds a row to an older answer, or a row is gone: name that change in the test.',
  );
}

step(3, 'the architecture scoreboard (checked, not written)');
if (run(['run', 'arch:check']) !== 0) {
  byHand.push(
    'The scoreboard check failed (above): a number went up, or it found a problem. Remove the new site, or raise that pin by hand with its reason in _notes.',
  );
}
/** A step found a change that only a person may make. */
const needsHand = byHand.length > 0;

const git = (args: string[]) =>
  spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean);
const changed = git(['diff', '--numstat', 'HEAD', '--', ...RECORD_PATHS]).map((line) => {
  const [plus, minus, file] = line.split('\t');
  return `  +${plus} -${minus}  ${file}`;
});
const fresh = git(['ls-files', '--others', '--exclude-standard', '--', ...RECORD_PATHS]).map(
  (file) => `  new  ${file}`,
);

console.log('\n[pins:update] Records that differ from the last commit:');
console.log([...changed, ...fresh].join('\n') || '  none');
console.log(
  '\nRead each diff before you commit. A new tool or route adds lines. A line that changed or went (a minus above) is a changed answer: check that you meant it.',
);
console.log('\nBy hand, as before:');
for (const line of [
  ...byHand,
  'server/web/lib/auth/route-mcp-ledger.json: one line for each new route (its tool, or why it has none).',
  'scripts/arch-scoreboard.pins.json: lower a pin the check says went down; a raise (a8Exempt too) needs its reason in _notes.',
  'A dated line that pins:update wrote in a10-body-sweep.txt or a10-rate-sweep.txt: say there what added the cells.',
  `${DB_RECORD} needs MANTLE_TEST_DATABASE_URL. If the run above says DATABASE TESTS NOT RUN, that record was not written again: a change to who reads or writes a table moves it.`,
]) {
  console.log(`  - ${line}`);
}
console.log('\nThen run bun run verify.');
process.exit(needsHand ? 1 : 0);
