/**
 * Which files are an edition's own (docs/editions.md, "Base tests count
 * base"), by path alone, so a base pin that lists files can leave them out
 * and a merged tree passes it:
 *
 *  - a stub of scripts/edition-stubs.txt (base ships it empty; an edition
 *    build replaces it);
 *  - a file under a folder named `edition` (packages/db/src/edition/,
 *    packages/tools/src/edition/): base has no such file.
 *
 * The edition brings its own tests for these files.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The stubs of scripts/edition-stubs.txt, repo-relative. */
export function editionStubs(root) {
  return readFileSync(join(root, 'scripts/edition-stubs.txt'), 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
}

/** Whether `path` (repo-relative) is an edition's own file. */
export function isEditionPath(path, stubs) {
  return stubs.includes(path) || /(^|\/)edition\//.test(path);
}
