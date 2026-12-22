import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

// Bun leaves out a patch whose version is not in the tree and says nothing, so
// a version bump would drop the patch without a word.
it('every patched version is a version in bun.lock', () => {
  const { patchedDependencies } = JSON.parse(read('package.json')) as {
    patchedDependencies: Record<string, string>;
  };
  const lock = read('bun.lock');
  const packages = lock.slice(lock.indexOf('\n  "packages": {'));
  const patched = Object.keys(patchedDependencies);
  expect(patched.length).toBeGreaterThan(0);
  expect(patched.filter((p) => !packages.includes(`["${p}"`))).toEqual([]);
});
