/**
 * Box alerts (docs/control-center.md, "Box alerts"; owner's choice,
 * 2026-12-31). At the end of each run of a box the control service checks
 * four rules, from what that run already read (no new call to a box):
 *
 *   silent       the box has not answered a run for 15 minutes;
 *   disk         the disk is more than 85 percent full;
 *   dead-letter  a read job is dead-lettered;
 *   errors       more than 20 errors in 24 hours.
 *
 * One notice when a rule turns red and one when it clears; none while it
 * stays red. The rules that are red are kept in the box's row
 * (control_boxes.alerts), so a restart repeats nothing. The notice is a push
 * to the paired devices of each Admin user of this box (noticeToLogin). Its
 * text holds the box's label and numbers only.
 *
 * CC code: only the control service loads it (./run.ts).
 */
import { and, authUsers, db, isNull, type ControlAlertRule, type ControlAlerts } from '@mantle/db';
import { saveControlAlerts, type ControlBoxRow } from '@mantle/db/ee/control-center';
import type { BoxStatus } from '@mantle/tools/box-status';
import { log } from '@mantle/tracing';
import { noticeToLogin } from '@/lib/access-keys-notify';
import { loginIsAdmin } from '@/lib/auth/admin-seat';
import { loadAnchorId } from '@/lib/auth/login-row';

/** A box that fails one run or two (a restart, a roll) is not told: three
 *  runs, 5 minutes apart, are. */
export const SILENT_AFTER_MS = 15 * 60_000;

/** A rule on one number of the box's status: red above `red`, clear again
 *  at or under `clear`. The gap keeps a number that stays near its limit
 *  from a notice at each run. `read` answers null when the status has no
 *  such number: the rule then stays as it was. */
type NumberRule = {
  rule: ControlAlertRule;
  red: number;
  clear: number;
  read: (s: BoxStatus) => number | null;
  redText: (n: number) => string;
  clearText: (n: number) => string;
};

export const NUMBER_RULES: readonly NumberRule[] = [
  {
    rule: 'disk',
    red: 85,
    clear: 80,
    // A disk of no size is a disk that was not read.
    read: (s) => (s.host.disk && s.host.disk.totalBytes > 0 ? s.host.disk.usedPct : null),
    redText: (n) => `the disk is ${Math.round(n)} percent full`,
    clearText: (n) => `the disk is back to ${Math.round(n)} percent full`,
  },
  {
    rule: 'dead-letter',
    red: 0,
    clear: 0,
    read: (s) => s.extraction?.deadLettered ?? null,
    redText: (n) => (n === 1 ? '1 read job is dead-lettered' : `${n} read jobs are dead-lettered`),
    clearText: () => 'no read job is dead-lettered now',
  },
  {
    rule: 'errors',
    red: 20,
    clear: 10,
    read: (s) => s.spend?.errors24h ?? null,
    redText: (n) => `${n} errors in 24 hours`,
    clearText: (n) => `errors are down to ${n} in 24 hours`,
  },
];

/** What one run saw of a box. */
export type BoxSeen = {
  /** The run's reason code, null when the box answered. */
  reason: string | null;
  /** When the box last answered a run, or when it was linked. */
  okSince: Date;
  /** The status the run read, null when it read none. */
  status: BoxStatus | null;
};

export type BoxNotice = { rule: ControlAlertRule; red: boolean; text: string };

/** The rules after a run, and a notice for each one that turned red or
 *  cleared. Pure. */
export function nextBoxAlerts(
  was: ControlAlerts,
  seen: BoxSeen,
  now: Date,
): { alerts: ControlAlerts; notices: BoxNotice[] } {
  const alerts: ControlAlerts = { ...was };
  const notices: BoxNotice[] = [];
  const turn = (rule: ControlAlertRule, red: boolean, text: string) => {
    if (red) alerts[rule] = now.toISOString();
    else delete alerts[rule];
    notices.push({ rule, red, text });
  };
  if (seen.reason === null) {
    if (was.silent) turn('silent', false, 'answers the Control Center again');
  } else if (!was.silent && now.getTime() - seen.okSince.getTime() >= SILENT_AFTER_MS) {
    turn('silent', true, `does not answer the Control Center (${seen.reason})`);
  }
  if (seen.status) {
    for (const r of NUMBER_RULES) {
      const n = r.read(seen.status);
      if (n === null) continue;
      if (!was[r.rule] && n > r.red) turn(r.rule, true, r.redText(n));
      else if (was[r.rule] && n <= r.clear) turn(r.rule, false, r.clearText(n));
    }
  }
  return { alerts, notices };
}

/** The name of a box in a notice: its label, else its host name. */
function boxName(box: Pick<ControlBoxRow, 'label' | 'url'>): string {
  return (box.label || new URL(box.url).hostname).slice(0, 100);
}

/** One push for each notice, to each Admin user of this box. */
async function sendNotices(box: ControlBoxRow, notices: BoxNotice[]): Promise<void> {
  const ownerId = await loadAnchorId();
  if (!ownerId) return;
  const admins = await db
    .select({ id: authUsers.id })
    .from(authUsers)
    .where(and(loginIsAdmin(authUsers.id), isNull(authUsers.disabledAt)));
  for (const n of notices) {
    for (const admin of admins) {
      await noticeToLogin({
        ownerId,
        loginId: admin.id,
        admin: true,
        text: `Box ${boxName(box)}: ${n.text}.`,
        deepLink: '/admin/fleet/status',
        // A rule's clear takes the place of its own red notice on a device.
        collapseKey: `box-${box.id}-${n.rule}`,
      }).catch((err) => log('control').warn(`box ${box.id}: an alert notice failed:`, err));
    }
  }
}

/** The notices on their way, one box at a time and in order. */
let sending: Promise<void> = Promise.resolve();

/** Settles when every notice asked for so far was sent or has failed. */
export function boxNoticesSent(): Promise<void> {
  return sending;
}

/** Check the rules of one box after its run. The new state is saved before
 *  the notices go, so a failed send is not sent again at each run. The run
 *  does not wait for the notices: a slow push relay holds back no box.
 *  Never throws. */
export async function checkBoxAlerts(
  box: ControlBoxRow,
  seen: Pick<BoxSeen, 'reason' | 'status'>,
): Promise<void> {
  try {
    const { alerts, notices } = nextBoxAlerts(
      box.alerts ?? {},
      { ...seen, okSince: box.lastOkAt ?? box.createdAt },
      new Date(),
    );
    if (notices.length === 0) return;
    await saveControlAlerts(box.id, alerts);
    for (const n of notices) {
      log('control').info(`box ${box.id}: alert ${n.rule} ${n.red ? 'red' : 'clear'}`);
    }
    sending = sending
      .then(() => sendNotices(box, notices))
      .catch((err) => log('control').error(`box ${box.id} alert notices:`, err));
  } catch (err) {
    log('control').error(`box ${box.id} alerts:`, err);
  }
}
