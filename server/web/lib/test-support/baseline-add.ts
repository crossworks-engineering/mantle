/**
 * `bun run pins:update` for a baseline that was recorded on main before a
 * move (the body sweep, the rate sweep). Such a file is never written
 * again: a full re-record would drop the proof that each cell answers as it
 * did on main. A route added since has no cell there, so its sweep fails
 * until the route's cells stand at the end of the file.
 *
 * With MANTLE_PINS_UPDATE=1 (scripts/pins-update.ts sets it; the sweep reads
 * it) the sweep adds them: only the cells the file does not hold, under one
 * dated line that names their rows. A cell the file holds stays as recorded, so a changed
 * answer still fails the sweep. A cell that is gone still fails it too: a
 * retired row is named in the sweep, with why.
 */
import { appendFileSync, readFileSync } from 'node:fs';

// Read at load: the sweeps fake the clock while they drive their cells.
const LOADED = new Date();

/** `METHOD /pattern` of a cell (`METHOD /pattern credential ...`). */
const rowOf = (cell: string) => cell.split(' ').slice(0, 2).join(' ');

/**
 * Add the cells of `now` that `before` does not hold to the end of `file`
 * and to `before`. Answers how many it added.
 */
export function addNewCells(
  file: string,
  before: Map<string, string>,
  now: ReadonlyMap<string, string>,
  today: Date = LOADED,
): number {
  const added = [...now].filter(([cell]) => !before.has(cell));
  if (added.length === 0) return 0;
  const rows = [...new Set(added.map(([cell]) => rowOf(cell)))];
  const day = today.toISOString().slice(0, 10);
  const lines = [
    `# ${day} (bun run pins:update; say here what added them): ${rows.join(', ')} had no cell on main; these are the branch's own answers`,
    ...added.map(([cell, answer]) => `${cell} => ${answer}`),
  ];
  const gap = readFileSync(file, 'utf8').endsWith('\n') ? '' : '\n';
  appendFileSync(file, `${gap}${lines.join('\n')}\n`);
  for (const [cell, answer] of added) before.set(cell, answer);
  return added.length;
}
