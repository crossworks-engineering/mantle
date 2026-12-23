/**
 * The Switchboard's rows on the hub's box (migration 0422,
 * docs/switchboard.md): the company switch and the boxes of the network. The
 * Fleet route and tool, the control service (which tells each box to join)
 * and the hub service use it; what waits for each box is in
 * ./switchboard-hub.ts, the hub service's own.
 *
 * The network is the Control Center's own list of linked boxes and the
 * Control Center's box itself (SWITCHBOARD_SELF). A box is in it while its
 * state is `in` and it is still linked: the one check of every connection.
 */
import { asc, eq, inArray, or, sql } from 'drizzle-orm';
import { controlWrite, requestControlRun } from '../control-bans';
import { db } from '../gateway/handles';
import { controlBoxes, controlService, switchboardBoxes } from '../schema';
import { onFullSystemRoute } from '../viewer';

/** The hub's own box in the network: it has no row in the fleet list. */
export const SWITCHBOARD_SELF = '00000000-0000-4000-8000-000000000001';

/** The hub listens here: a switch flipped, or a box's place changed. */
export const SWITCHBOARD_HUB_CHANNEL = 'switchboard_hub';

const wakeHub = () => db.execute(sql`select pg_notify(${SWITCHBOARD_HUB_CHANNEL}, '')`);

/** Whether the company switch is on. */
export async function switchboardOn(): Promise<boolean> {
  const [row] = await db.select({ on: controlService.switchboard }).from(controlService).limit(1);
  return row?.on === true;
}

/** Turn the company switch, and ask for a run of every box now. False while
 *  the control service has not run once (its row holds the switch). */
export async function setSwitchboardOn(on: boolean): Promise<boolean> {
  const done = await controlWrite(() =>
    db
      .update(controlService)
      .set({ switchboard: on, updatedAt: sql`now()` })
      .returning({ id: controlService.id }),
  );
  if (done.length === 0) return false;
  await requestControlRun();
  await wakeHub();
  return true;
}

/** Still in the fleet list, or the hub's own box. */
export const linked = () =>
  or(
    eq(switchboardBoxes.boxId, SWITCHBOARD_SELF),
    inArray(switchboardBoxes.boxId, db.select({ id: controlBoxes.id }).from(controlBoxes)),
  );

/** What a box answered to the join (the control service's run). */
export async function saveSwitchboardBox(b: {
  boxId: string;
  name: string;
  state: 'in' | 'out' | 'off';
  tokenHash: string | null;
  reason: string | null;
}): Promise<void> {
  const { boxId, ...set } = b;
  await controlWrite(async () => {
    const [was] = await db.select().from(switchboardBoxes).where(eq(switchboardBoxes.boxId, boxId));
    if (
      was &&
      was.name === set.name &&
      was.state === set.state &&
      was.tokenHash === set.tokenHash &&
      was.reason === set.reason
    )
      return;
    await db
      .insert(switchboardBoxes)
      .values({ boxId, ...set })
      .onConflictDoUpdate({
        target: switchboardBoxes.boxId,
        set: { ...set, updatedAt: sql`now()` },
      });
    await wakeHub();
  });
}

/** One box's state, for the run that tells it the switch. */
export async function switchboardStateOf(boxId: string): Promise<'in' | 'out' | 'off'> {
  const [row] = await db
    .select({ state: switchboardBoxes.state })
    .from(switchboardBoxes)
    .where(eq(switchboardBoxes.boxId, boxId));
  return row?.state ?? 'off';
}

/** A box on the Fleet screen: numbers and names, no person. */
export type SwitchboardBoxView = {
  id: string;
  name: string;
  state: 'in' | 'out' | 'off';
  reason: string | null;
  people: number;
  waiting: number;
  lastSeenAt: Date | null;
};

/** On the full route: the narrow login may not read the queue, which holds
 *  other boxes' lines. Only their number leaves here. */
export async function listSwitchboardBoxes(): Promise<SwitchboardBoxView[]> {
  return onFullSystemRoute('control-center', () =>
    db
      .select({
        id: switchboardBoxes.boxId,
        name: switchboardBoxes.name,
        state: switchboardBoxes.state,
        reason: switchboardBoxes.reason,
        people: sql<number>`jsonb_array_length(${switchboardBoxes.people})`.mapWith(Number),
        waiting: sql<number>`(select count(*) from switchboard_queue q
                               where q.to_box = "switchboard_boxes"."box_id")`.mapWith(Number),
        lastSeenAt: switchboardBoxes.lastSeenAt,
      })
      .from(switchboardBoxes)
      .where(linked())
      .orderBy(asc(switchboardBoxes.name)),
  );
}
