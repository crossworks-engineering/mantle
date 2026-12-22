import { existsSync } from 'node:fs';
import path from 'node:path';

/** The file that marks the root: only the root has one, the images carry it,
 *  and it does not belong to a package manager. */
const ROOT_MARKER = '.bun-version';

/**
 * The root of this repo (in an image: /app), from a folder inside it. Null
 * when no folder above has the marker. The data folders of a bare dev stack
 * (`.table-dbs`, `.app-dbs`, `data/pipelines`) sit in it, so every process
 * must find the same one.
 */
export function repoRoot(from: string): string | null {
  for (let cur = path.resolve(from); ;) {
    if (existsSync(path.join(cur, ROOT_MARKER))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}
