import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { repoRoot } from './repo-root';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');

it('finds the root from a package, a server and the root itself', () => {
  for (const from of [here, path.join(root, 'server/web'), root]) {
    expect(repoRoot(from)).toBe(root);
  }
});

it('is null outside the repo', () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'repo-root-')));
  try {
    expect(repoRoot(dir)).toBeNull();
  } finally {
    rmSync(dir, { recursive: true });
  }
});

// A second marker below the root would move the data folders of every process
// that starts under it.
it('has one marker in the repo, at the root', () => {
  const files = execFileSync('git', ['ls-files', '.bun-version', '**/.bun-version'], {
    cwd: root,
    encoding: 'utf8',
  });
  expect(files.trim().split('\n')).toEqual(['.bun-version']);
});
