/**
 * History recall — use `history_recall`. The responder's history is the last
 * `history_limit` messages. A message just past that line drops out, even when
 * the new message returns to it. Once per responder turn, this scores the
 * OLDER exchanges (up to HISTORY_RECALL_WINDOW messages back, whole exchange =
 * user message + reply) 0-3 for "does a reply to this message need it"; code
 * brings back the ones at the threshold, in time order, before the recent part.
 *
 * Why (measured on 50 real turns of a work brain): a last-30 window missed a
 * needed exchange on 4 turns, 3 of them a RETURN to a topic after 8 h to 10
 * days, which Jev scored 2.2 to 2.85. The
 * last 20 + Jev at 1.0 missed on 3 turns with 78% of the tokens; 11 of the 18
 * needed exchanges outside the last 20 came back. A walk back to the topic
 * start and chat-model selectors both lost (12 to 18 misses).
 *
 * The same fan-out also scores the exchanges INSIDE the recent part, except
 * the last HISTORY_KEEP_LAST (a reply such as "yes, do it" needs them, so
 * they are never scored). A recent exchange drops only at level 0, "a
 * different topic" (a score below HISTORY_RECENT_DROP_BELOW): a chat that
 * moved on stops carrying the old subject in every turn. An exchange with no
 * score (a failed group, the decider off) stays, so a Jev fault never loses
 * history. A dropped exchange stays in the database and in the trace.
 *
 * Groups of HISTORY_RECALL_GROUP exchanges go out as separate requests in
 * parallel (Jev reads ~32k tokens a call); the caller starts this early so the
 * ~0.5 s overlaps the rest of the context load. A failed group only means its
 * older exchanges stay out and its recent ones stay in, as before.
 */
import { scoreInGroups, type GroupScoring, type ScoredItem } from './group-scoring';

/** How far back the scan reaches, in messages, counted from the newest:
 *  older exchanges past it are not read, recent ones past it (a
 *  history_limit above 50) are not scored and stay. Spike 12: no topic
 *  began further back. */
export const HISTORY_RECALL_WINDOW = 50;

/** Default cut on the 0-3 score. Spike 12: 1.0 kept 11 of 18 needed older
 *  exchanges; 0.5 kept 12 at twice the recalled text. */
export const HISTORY_RECALL_THRESHOLD_DEFAULT = 1.0;

/** The newest exchanges of the recent part, always kept and never scored. */
export const HISTORY_KEEP_LAST = 3;

/** A recent exchange drops below this score: level 0, "a different topic"
 *  (the score is the expected level, so 0.5 is where it rounds to 0). Level
 *  1 ("same topic, not needed") and up stay. */
export const HISTORY_RECENT_DROP_BELOW = 0.5;

/** Exchanges per request. */
export const HISTORY_RECALL_GROUP = 10;

/** Per-exchange text cap inside a request (a long reply keeps its head). */
export const MAX_HISTORY_EXCHANGE_CHARS = 5_000;

/** One exchange: a stable id plus its text as the history renders it. */
export type HistoryExchange = ScoredItem;

export type HistoryRecallScoring = GroupScoring;

const LEVELS = (k: string): string[] => [
  `\`exchanges.${k}\` is about a different topic than \`message\`.`,
  `\`exchanges.${k}\` is on the same topic, but a reply to \`message\` does not need it.`,
  `\`exchanges.${k}\` gives useful background for a reply to \`message\`.`,
  `\`exchanges.${k}\` is needed to reply to \`message\`: \`message\` continues it, refers to it, or relies on something in it.`,
];

/** Score exchanges (older ones and recent ones alike) against `message`. Null = decider off, nothing to
 *  score, or every group failed; the caller then keeps today's history. */
export async function scoreHistoryExchanges(
  ownerId: string,
  message: string,
  previousExchange: string | null,
  exchanges: readonly HistoryExchange[],
): Promise<HistoryRecallScoring | null> {
  return scoreInGroups({
    ownerId,
    use: 'history_recall',
    message,
    previousExchange,
    items: exchanges,
    groupSize: HISTORY_RECALL_GROUP,
    itemsKey: 'exchanges',
    keyPrefix: 'x',
    capChars: MAX_HISTORY_EXCHANGE_CHARS,
    instructions: (k) =>
      `How much does a reply to \`message\` need \`exchanges.${k}\`? Judge only \`exchanges.${k}\`.`,
    levels: LEVELS,
    defaultThreshold: HISTORY_RECALL_THRESHOLD_DEFAULT,
  });
}

/**
 * Pure: which older exchanges come back. Scored at or above the threshold,
 * in their original (time) order; unscored ones stay out.
 */
export function recallExchanges<T>(
  older: readonly T[],
  idOf: (item: T) => string,
  scoring: Pick<HistoryRecallScoring, 'scores' | 'threshold'>,
): { kept: T[]; dropped: T[] } {
  const kept: T[] = [];
  const dropped: T[] = [];
  for (const item of older) {
    const s = scoring.scores.get(idOf(item));
    if (s !== undefined && s >= scoring.threshold) kept.push(item);
    else dropped.push(item);
  }
  return { kept, dropped };
}

/**
 * Pure: which exchanges of the recent part stay. The last HISTORY_KEEP_LAST
 * always; the others unless scored below HISTORY_RECENT_DROP_BELOW. An
 * unscored one stays. Time order is kept.
 */
export function trimRecentExchanges<T>(
  recent: readonly T[],
  idOf: (item: T) => string,
  scores: ReadonlyMap<string, number>,
): { kept: T[]; dropped: T[] } {
  const kept: T[] = [];
  const dropped: T[] = [];
  const lastFrom = recent.length - HISTORY_KEEP_LAST;
  recent.forEach((item, i) => {
    const s = scores.get(idOf(item));
    if (i < lastFrom && s !== undefined && s < HISTORY_RECENT_DROP_BELOW) dropped.push(item);
    else kept.push(item);
  });
  return { kept, dropped };
}
