/**
 * Which files are an edition's own (docs/editions.md, "Base tests count
 * base"), by path alone, so a base pin that lists files can leave them out
 * and a merged tree passes it:
 *
 *  - a stub of scripts/edition-stubs.txt (base ships it empty; an edition
 *    build replaces it);
 *  - an Enterprise Edition file: one in a folder named `ee` or `(ee)`
 *    (LICENSE-EE.md).
 *
 * The EE files have their own tests beside them.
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
  return stubs.includes(path) || /(^|\/)(ee|\(ee\))\//.test(path);
}
