/**
 * One line at the end of a test run: how many test files ran no test.
 *
 * About 500 test files need a database and skip when
 * MANTLE_TEST_DATABASE_URL is not set (`describe.skipIf(!URL)`). A run with
 * no database is then green with those files not run, and nothing at the
 * end said so. This reporter says it, in each lane (the lane configs spread
 * the base config, which names it).
 */
import type { Reporter, TestModule } from 'vitest/node';

/** The line for a run in which `skipped` test files ran no test, or null
 *  when each file ran a test. `hasDatabase`: MANTLE_TEST_DATABASE_URL is
 *  set. */
export function skippedFilesLine(skipped: number, hasDatabase: boolean): string | null {
  if (skipped <= 0) return null;
  const files = skipped === 1 ? '1 test file' : `${skipped} test files`;
  return hasDatabase
    ? `NOT RUN: ${files} ran no test (each test in them was skipped).`
    : `DATABASE TESTS NOT RUN: ${files} ran no test. MANTLE_TEST_DATABASE_URL is not set, so this run does not prove the files that need a database.`;
}

export default class SkippedFilesReporter implements Reporter {
  /** Where the line goes: the run's own output. A test hands its own. */
  private readonly print: (text: string) => void;

  constructor(print?: (text: string) => void) {
    this.print = typeof print === 'function' ? print : (text) => void process.stdout.write(text);
  }

  onTestRunEnd(testModules: ReadonlyArray<TestModule>): void {
    const skipped = testModules.filter((m) => m.state() === 'skipped').length;
    const line = skippedFilesLine(skipped, !!process.env.MANTLE_TEST_DATABASE_URL);
    if (line) this.print(`\n ${line}\n\n`);
  }
}
