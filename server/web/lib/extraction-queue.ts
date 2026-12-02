/**
 * The extractor's queue at a glance, as counts: what runs, waits and
 * retries now, what finished in the last ten minutes, and what is
 * dead-lettered (the integrity audit's `extract_dead_letter` rows: a node
 * whose extraction used up its retries). Shared by GET
 * /api/embedding/extraction and box_status (box-status.ts). Numbers only.
 *
 * The one read of pg-boss's job table is `extractionQueueCounts` in
 * @mantle/db (packages/db/src/provider-alerts.ts), beside the busy rule
 * `pipeline_run` asks (EXTRACT_BUSY_JOBS, the same number as
 * scripts/box-maintain.sh). This file does not write the SQL again.
 *
 * `activityQueue` is the same counts for the Activity column (GET
 * /api/activity, lib/journey.ts getLiveActivity), with the busy rule's
 * answer. That route is polled from every open screen, so one read is
 * shared for ACTIVITY_QUEUE_TTL_MS in this process: many tabs cost one
 * query each ten seconds. Derived at the read, never stored.
 */
import { extractQueueBusyOf, extractionQueueCounts, type ExtractionQueueCounts } from '@mantle/db';
import { NET_TIMEOUTS, TtlCache, withTimeout } from '@mantle/std';
import type { ActivityQueue } from '@mantle/client-types/journey-format';

export {
  extractionQueueCounts,
  extractionQueueCountsOrNull,
  type ExtractionQueueCounts,
} from '@mantle/db';

/** How long one read of the counts is served to every Activity poll. */
export const ACTIVITY_QUEUE_TTL_MS = 10_000;

/** The Activity column's reader over `read`: its answer is shared for the
 *  TTL, and one read runs at a time. A read that fails (no pg-boss schema
 *  yet) or that does not answer within the health timeout (as box_status
 *  holds it) gives null, shared as long: the column shows no queue, and the
 *  Activity lists are neither failed nor held up by a count. A read that is
 *  still running when the next TTL starts is waited for again, not started
 *  again: a slow database gets one count query, not one more each ten
 *  seconds. */
export function makeActivityQueueCache(
  read: () => Promise<ExtractionQueueCounts>,
  now: () => number = Date.now,
): () => Promise<ActivityQueue | null> {
  const cache = new TtlCache<'queue', Promise<ActivityQueue | null>>({
    ttlMs: ACTIVITY_QUEUE_TTL_MS,
    now,
  });
  let running: Promise<ExtractionQueueCounts> | null = null;
  const theRead = (): Promise<ExtractionQueueCounts> => {
    running ??= Promise.resolve()
      .then(read)
      .finally(() => {
        running = null;
      });
    return running;
  };
  return () => {
    const hit = cache.get('queue');
    if (hit) return hit;
    const pending = withTimeout(theRead(), NET_TIMEOUTS.healthVital, 'activity queue')
      .then((c): ActivityQueue | null => ({ ...c, busy: extractQueueBusyOf(c) }))
      .catch(() => null);
    cache.set('queue', pending);
    return pending;
  };
}

/** The extract queue's counts for the Activity column. */
export const activityQueue = makeActivityQueueCache(() => extractionQueueCounts());
