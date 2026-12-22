import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LANES,
  filesRunNoTest,
  filesWithoutTests,
  laneFiles,
  skippedFilesLine,
} from '../scripts/test-lanes';

/** The test lanes (scripts/test.ts): the files each one takes, and the line at
 *  the end of a run that says how many test files ran no test. */
const ROOT = join(import.meta.dirname, '..');

describe('the test lanes', () => {
  it('each lane has files, and none holds an installed package', () => {
    for (const [name, lane] of Object.entries(LANES)) {
      const files = laneFiles(lane, ROOT, []);
      expect(files.length, name).toBeGreaterThan(0);
      expect(files.filter((f) => f.includes('node_modules'))).toEqual([]);
    }
  });

  it('each file a lane names is there: a renamed test must not leave its lane in silence', () => {
    for (const name of ['actor-off', 'actor-on', 'edit-on']) {
      const lane = LANES[name]!;
      for (const pattern of lane.include) {
        const files = laneFiles({ ...lane, include: [pattern] }, ROOT, []);
        expect(files.length, `${name}: ${pattern}`).toBeGreaterThan(0);
      }
    }
  });

  it('the matrix and serial files run in their own lane only', () => {
    const own = [...laneFiles(LANES.matrix!, ROOT, []), ...laneFiles(LANES.serial!, ROOT, [])];
    for (const name of ['full', 'actor-off', 'actor-on', 'edit-on', 'runtime-role']) {
      const files = new Set(laneFiles(LANES[name]!, ROOT, []));
      expect(
        own.filter((f) => files.has(f)),
        name,
      ).toEqual([]);
    }
  });

  it('a part of a path keeps the files whose path holds it', () => {
    const files = laneFiles(LANES.full!, ROOT, ['eslint-rules/test-lanes', 'eslint-rules/bun-v']);
    expect(files).toEqual(['eslint-rules/bun-version.test.ts', 'eslint-rules/test-lanes.test.ts']);
  });
});

describe('the skipped test files line', () => {
  it('counts the files whose tests were all skipped', () => {
    const report = [
      '<testsuites name="bun test" tests="9" skipped="6">',
      '<testsuite name="a" file="a" tests="4" assertions="0" failures="0" skipped="4" time="0">',
      '<testsuite name="b" file="b" tests="3" assertions="1" failures="0" skipped="2" time="0">',
      '<testsuite name="c" file="c" tests="2" assertions="1" failures="1" skipped="0" time="0">',
    ].join('\n');
    expect(filesRunNoTest(report)).toBe(1);
    expect(filesWithoutTests(report)).toEqual([]);
  });

  it('names a file that holds no test: an empty list must not pass in silence', () => {
    const report =
      '<testsuite name="d" file="x/d.test.ts" tests="0" assertions="0" failures="0" skipped="0" time="0">';
    expect(filesWithoutTests(report)).toEqual(['x/d.test.ts']);
  });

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
});
