/**
 * Runs in every test file (bunfig.toml, preload).
 *
 * The actor check: the suite runs in warn
 * (MANTLE_ACTOR_CHECK, scripts/test.ts: the TypeScript check, and the SQL
 * check raised on every statement the app's pool sends), and a test fails
 * when any statement it caused ran with no actor bound: a process entry that forgot
 * its actor, or work that does not descend from any entry. A test is the
 * process entry of what it runs, as system(test) (runAsTestActor): what it
 * awaits, its timers and its detached promises carry that, as an entry's
 * do in production. A test of an entry runs it in runWithoutActor, so the
 * entry must bind its own. A test that expects a miss takes it with
 * takeActorMisses() before it ends.
 */
import { appendFileSync } from 'node:fs';
import { RuleTester } from 'eslint';
import { afterAll, afterEach, aroundAll, aroundEach, expect, vi } from 'vitest';
import {
  runAsTestActor,
  takeActorMisses,
  takeNarrowDenials,
  takeNarrowUses,
  takeWriteRoleGaps,
} from './packages/db/src/actor';

// The suite runs the login write gateway as web and api do
// (openLoginWritePool in packages/db/src/gateway/pools.ts reads this flag), so
// every scoped login write in a test goes to the write role (in warn).
(globalThis as { __mantleLoginWritePool?: boolean }).__mantleLoginWritePool = true;

// Work a file's last test left running may still throw: wait a moment, or
// `bun test` ends the file and the error is lost. The timer is taken here, before
// a test can fake it.
const realSetTimeout = setTimeout;
afterAll(() => new Promise<void>((resolve) => realSetTimeout(resolve, 20)));

aroundAll((run) => runAsTestActor(run));
aroundEach((run) => runAsTestActor(run));

// A DB suite's afterAll ends its pools and drops its scratch database, which
// can pass a test's 15 s (scripts/test.ts) on a busy machine.
vi.setConfig({ hookTimeout: 60_000 });

// ESLint's RuleTester makes a describe and an it of its own per case. Our rule
// tests call it inside an it, where `bun test` lets no describe start: run the
// case there and then.
Object.assign(RuleTester, {
  describe: (_: string, run: () => void) => run(),
  it: (_: string, run: () => void) => run(),
  itOnly: (_: string, run: () => void) => run(),
});

// MANTLE_NARROW_DUMP=<file> lists the narrow route's uses
// by actor (one JSON line per test file and actor, with the count) and its
// denials: how each reason routed 'narrow' was measured (docs/runtime-role.md,
// "The narrow route").
const narrowDump = process.env.MANTLE_NARROW_DUMP;

afterEach(() => {
  // A right the narrow role does not hold, met on the narrow
  // route (a caught one too). None may: each is a reason to route full with
  // its why (viewer.ts AS_SYSTEM_ROUTE), or a table to grant narrowly.
  const denied = takeNarrowDenials();
  const uses = takeNarrowUses();
  if (narrowDump && (denied.length > 0 || Object.keys(uses).length > 0)) {
    const file = expect.getState().testPath ?? '?';
    const lines = [
      ...Object.entries(uses).map(([actor, n]) => JSON.stringify({ use: actor, n, file })),
      ...denied.map((d) => JSON.stringify({ denied: d.actor, what: d.what, file })),
    ];
    appendFileSync(narrowDump, `${lines.join('\n')}\n`);
  }
  if (denied.length > 0) {
    throw new Error(
      `${denied.length} statement(s) on the narrow route met a right mantle_system_narrow does not hold (plan v3.2 S7a):\n` +
        denied
          .slice(0, 10)
          .map((d) => `  ${d.actor}: ${d.what}`)
          .join('\n'),
    );
  }
});

afterEach(() => {
  // A right the write role does not hold, met by a login write (the
  // gateway notes every one, a caught one too). None may: each is a table
  // to add to the matrix, or a bug.
  const gaps = takeWriteRoleGaps();
  if (gaps.length > 0) {
    throw new Error(
      `${gaps.length} login write(s) met a right the write role does not hold (arch A2b2b):\n` +
        gaps
          .slice(0, 10)
          .map((g) => `  ${g}`)
          .join('\n'),
    );
  }
  const misses = takeActorMisses();
  if (misses.length === 0) return;
  const lines = misses
    .slice(0, 10)
    .map((m) => `  ${m.source} ${m.check}${m.detail ? ` from ${m.detail}` : ''}`);
  throw new Error(
    `${misses.length} statement(s) ran with no actor (arch A2a):\n${lines.join('\n')}\n` +
      'Bind the actor at the process entry (runAsActor or runAsSystem from @mantle/db).',
  );
});
