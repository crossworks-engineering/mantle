import { describe, expect, it } from 'vitest';
import { configDefaults } from 'vitest/config';
import base from '../vitest.config';
import SkippedFilesReporter, { skippedFilesLine } from '../vitest.skipped-reporter';

/**
 * A test run says how many test files ran no test
 * (vitest.skipped-reporter.ts): a run with no database is green with about
 * 500 files skipped, and it must say so at its end.
 */
describe('the skipped test files line', () => {
  it('with no database, it says the database files were not proven', () => {
    const line = skippedFilesLine(504, false);
    expect(line).toMatch(/^DATABASE TESTS NOT RUN: 504 test files ran no test\./);
    expect(line).toMatch(/MANTLE_TEST_DATABASE_URL is not set/);
  });

  it('with a database, it still counts the files that ran no test', () => {
    expect(skippedFilesLine(3, true)).toBe(
      'NOT RUN: 3 test files ran no test (each test in them was skipped).',
    );
    expect(skippedFilesLine(1, true)).toMatch(/^NOT RUN: 1 test file ran no test/);
  });

  it('says nothing when each file ran a test', () => {
    expect(skippedFilesLine(0, false)).toBeNull();
    expect(skippedFilesLine(0, true)).toBeNull();
  });

  it('the reporter counts the modules whose state is skipped, and prints the line once', () => {
    const printed: string[] = [];
    const mod = (state: string) => ({ state: () => state });
    new SkippedFilesReporter((text) => void printed.push(text)).onTestRunEnd([
      mod('passed'),
      mod('skipped'),
      mod('failed'),
      mod('skipped'),
    ] as never);
    expect(printed).toHaveLength(1);
    expect(printed[0]).toMatch(/2 test files ran no test/);
  });

  it("the base config keeps vitest's own reporters and adds this one, so each lane has it", () => {
    const reporters = (base.test?.reporters ?? []) as unknown[];
    expect(reporters.slice(0, -1)).toEqual([...configDefaults.reporters]);
    expect(reporters.at(-1)).toBe('./vitest.skipped-reporter.ts');
    expect(reporters.length).toBeGreaterThan(1);
  });
});
