/**
 * A file whose read stops the runner goes on hold by itself (owner's word,
 * 2026-12-23: no pipeline may put the runner in a restart loop).
 *
 * What happened: the read of one long PDF stalled the api runner's event
 * loop, the autoheal sidecar restarted the runner, and the read began
 * again: pg-boss retried it, each start re-drove it from the dead letters
 * and the drains queued it once more. 354 restarts in 33 hours, until a
 * person held the file by hand.
 *
 * The rule, whatever the cause (a stalled loop, an out-of-memory kill, a
 * crash), in two checks:
 *
 *  1. Each read of a file's bytes is counted when it begins and taken out
 *     when it ends with the process alive (extract/parser-failures.ts:
 *     readBegins, readEnds). So the count is the reads the process died in.
 *     At READ_STOPS_MAX the file is on hold: no read of these bytes starts,
 *     its status says why (READ_STOPPED_RUNNER, a read failure: the admins'
 *     phones hear of it), and the drains leave it alone. New bytes or a
 *     person's reindex give it a fresh count.
 *  2. A read that was cut off before runs with no other such read beside
 *     it (`line`, one at a time). A file that was only in flight when
 *     another file's read stopped the runner then ends its next read and
 *     loses its count, and only the file that stops the runner alone
 *     reaches the hold.
 *
 * A stop for a roll counts too: three stops inside one read that never
 * ended are needed, and a book's read goes on from the page windows it kept.
 */
import type { ExtractCeiling } from './extract-lanes.js';

/** The reads of the same bytes the process may die in before the file is
 *  put on hold. */
export const READ_STOPS_MAX = 3;

/** The disposition of the hold: a terminal skip and a read failure
 *  (@mantle/db extract-exempt.ts, @mantle/files extraction-status.ts). */
export const READ_STOPPED_RUNNER = 'read_stopped_runner';

/** What a held read gives in place of its work's result. */
export const READ_HELD = 'held' as const;

export type ReadStopDeps = {
  /** The reads of the file's bytes that did not end; null for a node with
   *  no count (no file, no bytes): its read runs as before. */
  stopsOf(nodeId: string): Promise<number | null>;
  begins(nodeId: string): Promise<void>;
  ends(nodeId: string): Promise<void>;
  /** Say the hold: the trace, the node's stamp, the admins' notice. */
  hold(nodeId: string, stops: number): Promise<void>;
  log(msg: string): void;
};

/**
 * One read of a node under the rule above. `under`: the lane's ceiling;
 * `line`: the line of reads cut off before. The count is written inside
 * both, so a read that only waits for its place is never counted.
 */
export async function guardRead<T>(
  nodeId: string,
  places: { under: ExtractCeiling; line: ExtractCeiling },
  deps: ReadStopDeps,
  work: () => Promise<T>,
): Promise<T | typeof READ_HELD> {
  const stops = await deps.stopsOf(nodeId);
  if (stops === null) return places.under.run(work);
  if (stops >= READ_STOPS_MAX) {
    await deps.hold(nodeId, stops);
    deps.log(
      `node ${nodeId}: its read stopped the runner ${stops} times; on hold until its bytes change or a person reads it again`,
    );
    return READ_HELD;
  }
  const counted = () =>
    places.under.run(async () => {
      await deps.begins(nodeId);
      try {
        return await work();
      } finally {
        // A count left behind is one stop too many for this file, never a
        // read lost: say it and go on.
        await deps
          .ends(nodeId)
          .catch(() => deps.log(`node ${nodeId}: the count of its read was not taken out`));
      }
    });
  return stops > 0 ? places.line.run(counted) : counted();
}
