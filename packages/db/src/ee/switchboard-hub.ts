/**
 * What the Switchboard's hub service reads and writes (migration 0422,
 * docs/switchboard.md): who may connect, and what waits for each box. Only
 * the hub (system work, outside every scope) calls it.
 */
import { and, asc, eq, gt, lt, ne, notInArray, sql, type SQL } from 'drizzle-orm';
import { db } from '../gateway/handles';
import {
  switchboardBoxes,
  switchboardQueue,
  type SwitchboardKind,
  type SwitchboardPayload,
  type SwitchboardPerson,
} from '../schema';
import { linked, switchboardOn } from './switchboard';

/** How long a line waits for a box that is not there. */
export const SWITCHBOARD_HOLD_DAYS = 30;
/** The most lines, and the most bytes of files, that wait for one box from
 *  one other box: a box that floods another holds up nobody else's lines. */
export const SWITCHBOARD_WAITING_MAX = 1000;
export const SWITCHBOARD_WAITING_BYTES = 1024 ** 3;

export type SwitchboardMember = { boxId: string; name: string; people: SwitchboardPerson[] };
export type SwitchboardItem = typeof switchboardQueue.$inferSelect;

/** The boxes that may connect now, by the hash of each one's token. Empty
 *  while the company switch is off. */
export async function switchboardMembers(): Promise<Map<string, SwitchboardMember>> {
  if (!(await switchboardOn())) return new Map();
  const rows = await db
    .select()
    .from(switchboardBoxes)
    .where(and(eq(switchboardBoxes.state, 'in'), linked()));
  return new Map(
    rows.map((r) => [r.tokenHash!, { boxId: r.boxId, name: r.name, people: r.people }]),
  );
}

export async function saveSwitchboardPeople(
  boxId: string,
  people: SwitchboardPerson[],
): Promise<void> {
  await db.update(switchboardBoxes).set({ people }).where(eq(switchboardBoxes.boxId, boxId));
}

export async function markSwitchboardSeen(boxId: string): Promise<void> {
  await db
    .update(switchboardBoxes)
    .set({ lastSeenAt: sql`now()` })
    .where(eq(switchboardBoxes.boxId, boxId));
}

/** Put one line, edit or delete in a box's queue; false when too much of the
 *  sender's waits there. Edits and deletes get ten times the room: a line
 *  that went should not keep its old text because the box is busy. */
export async function queueSwitchboardItem(i: {
  toBox: string;
  fromBox: string;
  kind: SwitchboardKind;
  messageId: string;
  payload: SwitchboardPayload;
  bytes: number;
}): Promise<boolean> {
  const [w] = await db
    .select({
      n: sql<number>`count(*)`.mapWith(Number),
      bytes: sql<number>`coalesce(sum(${switchboardQueue.bytes}), 0)`.mapWith(Number),
    })
    .from(switchboardQueue)
    .where(and(eq(switchboardQueue.toBox, i.toBox), eq(switchboardQueue.fromBox, i.fromBox)));
  const most = SWITCHBOARD_WAITING_MAX * (i.kind === 'line' ? 1 : 10);
  if (w!.n >= most || w!.bytes + i.bytes > SWITCHBOARD_WAITING_BYTES) return false;
  await db.insert(switchboardQueue).values(i);
  return true;
}

/** Whether this line waits for its box already. */
export async function lineWaits(
  toBox: string,
  fromBox: string,
  messageId: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: switchboardQueue.id })
    .from(switchboardQueue)
    .where(
      and(
        eq(switchboardQueue.toBox, toBox),
        eq(switchboardQueue.fromBox, fromBox),
        eq(switchboardQueue.kind, 'line'),
        eq(switchboardQueue.messageId, messageId),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** What waits for a box, oldest first, less what it was given already
 *  (`open`). Never "after the last one": two boxes can write at the same
 *  moment, and a lower id can show up later. */
export async function waitingSwitchboardItems(
  toBox: string,
  open: readonly number[],
  limit: number,
): Promise<SwitchboardItem[]> {
  return db
    .select()
    .from(switchboardQueue)
    .where(and(eq(switchboardQueue.toBox, toBox), notInArray(switchboardQueue.id, [...open])))
    .orderBy(asc(switchboardQueue.id))
    .limit(limit);
}

/** Take the items `which` names off the queue, and tell the sender of each
 *  line how it ended, in one transaction. Answers the items taken. */
function settle(
  which: SQL | undefined,
  end: { status: 'delivered' | 'failed'; reason?: string },
): Promise<SwitchboardItem[]> {
  return db.transaction(async (tx) => {
    const taken = await tx.delete(switchboardQueue).where(which).returning();
    const lines = taken.filter((i) => i.kind === 'line');
    if (lines.length > 0) {
      await tx.insert(switchboardQueue).values(
        lines.map((i) => ({
          toBox: i.fromBox,
          fromBox: i.toBox,
          kind: 'status' as const,
          messageId: i.messageId,
          payload: { to: i.payload.from.login, from: { login: i.payload.to }, ...end },
        })),
      );
    }
    return taken;
  });
}

/** The box took item `id` (or cannot: `failed`, and why). */
export async function settleSwitchboardItem(
  toBox: string,
  id: number,
  failed?: string,
): Promise<SwitchboardItem | null> {
  const [taken] = await settle(
    and(eq(switchboardQueue.id, id), eq(switchboardQueue.toBox, toBox)),
    failed ? { status: 'failed', reason: failed } : { status: 'delivered' },
  );
  return taken ?? null;
}

/** The lines older than the hold. Their senders hear so. */
export async function expireSwitchboardItems(): Promise<number> {
  const late = await settle(
    lt(switchboardQueue.createdAt, sql`now() - make_interval(days => ${SWITCHBOARD_HOLD_DAYS})`),
    {
      status: 'failed',
      reason: `The other box was not reachable for ${SWITCHBOARD_HOLD_DAYS} days.`,
    },
  );
  return late.length;
}

/** The lines for a box that is not in the network any more. Their senders
 *  hear so. */
export async function failGoneSwitchboardItems(): Promise<number> {
  // A status waits for a box that is only away for a while; a line does not.
  const gone = await settle(
    and(
      ne(switchboardQueue.kind, 'status'),
      notInArray(
        switchboardQueue.toBox,
        db
          .select({ id: switchboardBoxes.boxId })
          .from(switchboardBoxes)
          .where(and(eq(switchboardBoxes.state, 'in'), linked())),
      ),
    ),
    { status: 'failed', reason: 'The other box left the Switchboard.' },
  );
  return gone.length;
}

/** The files that still wait: `<to>/<from>/<message>`, one per queued line. */
export async function switchboardFileFolders(): Promise<Set<string>> {
  const rows = await db
    .select({
      to: switchboardQueue.toBox,
      from: switchboardQueue.fromBox,
      id: switchboardQueue.messageId,
    })
    .from(switchboardQueue)
    .where(and(eq(switchboardQueue.kind, 'line'), gt(switchboardQueue.bytes, 0)));
  return new Set(rows.map((r) => `${r.to}/${r.from}/${r.id}`));
}
