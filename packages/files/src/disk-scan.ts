/**
 * The boot scan of the files watcher. The watcher starts
 * with `ignoreInitial` (no event for each file already on disk), so a file
 * copied in while the worker was down was never seen: it sat on disk with no
 * node, unread and out of search.
 *
 * The scan compares names, never bytes. It lists the directories under the
 * files root and reads one column pair of the file rows (folder path and
 * name) in one query. A file on disk with no row of its folder and name, in
 * any case, is missing; only those go to the watcher's normal sync. It opens
 * no file it compares, so a file the brain holds is never hashed or read
 * again, and it starts no work of its own: a missing file gets the same read
 * as a file copied in while the worker runs.
 *
 * It deletes nothing. A row whose file is gone from disk stays (a files root
 * that is not mounted would look like a brain with no files).
 */
import { promises as fs, type Dirent } from 'node:fs';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { db } from '@mantle/db';
import { isDiskChaff } from './disk';
import {
  FILES_MAX_FOLDER_DEPTH,
  FILES_ROOT_LABEL,
  filesFolderDepth,
  filesRoot,
  isSafeDiskBasename,
  ltreeForDiskPath,
} from './paths';

/** The key of a file by where it sits: its folder's ltree path and its name
 *  trimmed and in lower case (a file is one per folder and name, any case;
 *  the sync trims the name it stores). */
const keyOf = (parentPath: string, filename: string) =>
  `${parentPath}/${filename.trim().toLowerCase()}`;

/** A folder path the tree can hold: ltree labels of letters, digits and
 *  `_` (ltreeForDiskPath turns `-` into `_`). A directory named otherwise on
 *  disk (`Project Docs`) makes no folder: its files fail the sync each time. */
const TREE_PATH = /^[A-Za-z0-9_]{1,1000}(\.[A-Za-z0-9_]{1,1000})*$/;

export type DiskScan = {
  /** Files on disk the watcher would take (no chaff, no folder too deep). */
  onDisk: number;
  /** Absolute paths of those with no row, in path order. */
  missing: string[];
  /** Files left as they are, in a folder too deep for the tree or with a
   *  name the tree cannot hold: the sync refuses them, so they are not
   *  tried at each start. Counted, so the log says they are there. */
  unfit: number;
};

/** Every real file under `dir`, as absolute paths. Chaff is passed over, the
 *  directories too (a `.git` folder), as the watcher's `ignored` does. A
 *  directory that goes away while it is read is passed over. */
async function filesUnder(dir: string, out: string[]): Promise<void> {
  let entries: Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return;
    throw err;
  }
  for (const e of entries) {
    if (isDiskChaff(e.name)) continue;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) await filesUnder(abs, out);
    else if (e.isFile()) out.push(abs);
  }
}

/**
 * The files on disk under the files root that have no row. Reads the
 * directories and one query of names; opens no file. A file the sync would
 * refuse anyway (in a folder deeper than the tree allows or named as no
 * folder can be, or a name that is no safe basename) is not returned, so it
 * is not read and refused again at each start: it is counted in `unfit`.
 */
export async function scanDiskForMissingFiles(): Promise<DiskScan> {
  const found: string[] = [];
  await filesUnder(filesRoot(), found);
  const candidates: { abs: string; key: string }[] = [];
  let unfit = 0;
  for (const abs of found) {
    const loc = ltreeForDiskPath(abs);
    if (
      !loc ||
      !isSafeDiskBasename(loc.filename) ||
      !TREE_PATH.test(loc.parentPath) ||
      filesFolderDepth(loc.parentPath) > FILES_MAX_FOLDER_DEPTH
    ) {
      unfit += 1;
      continue;
    }
    candidates.push({ abs, key: keyOf(loc.parentPath, loc.filename) });
  }
  if (candidates.length === 0) return { onDisk: 0, missing: [], unfit };
  // Every owner's rows: a file another login holds at this path is there,
  // and the sync (which looks in the owner's rows) must not make a second.
  // Folded member files too: their bytes are elsewhere, but a disk file of
  // their name is one the sync skips anyway. A file's slug is its name
  // (upsertFile, syncFileFromDisk and a rename set both), so the name is
  // read from the slug, and `data` (with the file's whole text) is read only
  // for a row with none. A row whose slug is not its name costs one hash at
  // the start: the sync finds it by name and its same bytes are a no-op.
  const rows = (await db.execute(sql`
    select path::text as path, coalesce(slug, data->>'filename') as filename
      from nodes
     where type = 'file' and path <@ ${FILES_ROOT_LABEL}::ltree`)) as unknown as {
    path: string;
    filename: string | null;
  }[];
  const known = new Set<string>();
  for (const r of rows) if (r.filename) known.add(keyOf(r.path, r.filename));
  const missing = candidates
    .filter((c) => !known.has(c.key))
    .map((c) => c.abs)
    .sort();
  return { onDisk: candidates.length, missing, unfit };
}
