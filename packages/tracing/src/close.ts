/**
 * The one write of every stale-trace reaper: a trace a stopped process left
 * `running` is closed as `error`, with a text that says why, finished now.
 *
 * Two rules pick the rows:
 *  - Too old (server/web journey.ts abandonedTraceSql): still running past its
 *    lane's time budget plus a buffer. Catches a crash on any process, late.
 *  - Left by a restart (leftByRestartSql, below): at boot, a process closes the
 *    running traces of the kinds only it writes that started before it booted.
 *    The process that opened them is gone, so they can never finish. A roll
 *    leaves no ghost rows in the Activity view.
 *
 * A wrong close heals itself: a live trace's own finish writes its status by
 * id, over this one (store.ts startTrace).
 */

import { and, inArray, lt, sql, type SQL } from 'drizzle-orm';
import { db, traces } from '@mantle/db';
import type { TraceKind } from './store';

/** The error a trace left running by a restart is closed with. */
export const RESTART_ERROR = 'stopped: the process restarted during the run';

/**
 * The traces a process left when it stopped (closeStaleTraces adds `running`):
 * of `kinds` (the kinds only this process writes) and started before
 * `bootedAt` (this process's start). A row of another live process is never
 * picked: no other process writes these kinds, and a row of this process
 * starts after its boot.
 */
export function leftByRestartSql(kinds: readonly TraceKind[], bootedAt: Date): SQL {
  return and(inArray(traces.kind, [...kinds]), lt(traces.startedAt, bootedAt))!;
}

/** Close the `running` traces `where` picks: status `error` with `error`,
 *  finished now. The duration is left null: the process stopped at a moment
 *  nobody recorded, and "now minus the start" would make up a run of hours.
 *  Returns how many it closed. */
export async function closeStaleTraces(where: SQL, error: string): Promise<number> {
  const rows = await db
    .update(traces)
    .set({ status: 'error', error, finishedAt: new Date(), durationMs: null })
    .where(and(sql`${traces.status} = 'running'`, where))
    .returning({ id: traces.id });
  return rows.length;
}
