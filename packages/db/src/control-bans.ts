/**
 * The making of a fleet ban (migration 0364, docs/control-center.md): the
 * check of a ban's keys, the insert, and the ask for a run of every box.
 *
 * It is here, in base, for one caller: SCIM (server/web lib/scim/service.ts),
 * whose disable on a Control Center makes sure a ban names the person. SCIM
 * runs on a Control Center only, and a base box is never one (the edition
 * switch `control-center`, docs/editions.md), so on a base box nothing calls
 * this. The rest of the Control Center's store is the edition's.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from './gateway/handles';
import { onFullSystemRoute } from './viewer';
import { controlBans, controlBoxes } from './schema/control';

export type ControlBan = typeof controlBans.$inferSelect;
export type BanKeys = Pick<ControlBan, 'emails' | 'issuer' | 'oid'>;

/** The most emails one ban names. */
export const CONTROL_MAX_BAN_EMAILS = 50;

/** Every write of the Control Center tables, at the full-route spot
 *  control-center: the narrow login only reads them (access-matrix.ts). */
export function controlWrite<T>(fn: () => PromiseLike<T>): Promise<T> {
  return onFullSystemRoute('control-center', fn);
}

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,253}$/;

export type BanInput = {
  kind?: 'disable' | 'archive';
  emails?: string[];
  issuer?: string | null;
  oid?: string | null;
  reason?: string | null;
};

/** A ban's keys, checked: lowercase emails (at least one key), and the
 *  company sign-in issuer and object id both or neither. */
export function checkBan(input: BanInput): Checked<Required<BanInput> & BanKeys> {
  const emails = [...new Set((input.emails ?? []).map((e) => e.trim().toLowerCase()))].filter(
    (e) => e.length > 0,
  );
  if (emails.length > CONTROL_MAX_BAN_EMAILS) {
    return { ok: false, error: `A ban names at most ${CONTROL_MAX_BAN_EMAILS} emails.` };
  }
  const bad = emails.find((e) => !EMAIL.test(e) || e.length > 254);
  if (bad !== undefined) return { ok: false, error: 'Each email must be a valid address.' };
  const issuer = input.issuer?.trim() || null;
  const oid = input.oid?.trim().toLowerCase() || null;
  if ((issuer === null) !== (oid === null)) {
    return { ok: false, error: 'Give the sign-in issuer and object id together, or neither.' };
  }
  if (issuer !== null && (!/^https:\/\/\S+$/.test(issuer) || issuer.length > 300)) {
    return { ok: false, error: 'The sign-in issuer must be an https URL.' };
  }
  if (oid !== null && !/^[A-Za-z0-9._-]{1,128}$/.test(oid)) {
    return { ok: false, error: 'The object id has characters it cannot have.' };
  }
  if (emails.length === 0 && oid === null) {
    return { ok: false, error: 'A ban needs an email, or a sign-in issuer and object id.' };
  }
  const reason = input.reason?.trim().slice(0, 500) || null;
  return { ok: true, value: { kind: input.kind ?? 'disable', emails, issuer, oid, reason } };
}

/** Asks the control service for a run now, of one box or of all. */
export async function requestControlRun(boxId?: string): Promise<void> {
  await controlWrite(() =>
    db
      .update(controlBoxes)
      .set({ runRequestedAt: sql`now()` })
      .where(boxId ? eq(controlBoxes.id, boxId) : sql`true`),
  );
}

export async function makeControlBan(
  ban: { kind: 'disable' | 'archive'; reason: string | null } & BanKeys,
  madeBy: string,
): Promise<ControlBan> {
  const [row] = await controlWrite(() =>
    db
      .insert(controlBans)
      .values({ ...ban, madeBy })
      .returning(),
  );
  await requestControlRun();
  return row!;
}

/**
 * The Entra trigger (plan section 4.1): makes sure an active ban names
 * `email`. Nothing is made when an active ban already holds that email
 * ('held'), else one disable ban with these keys ('made'), and a run of
 * every box is asked for. State, not the edge: the same SCIM disable sent
 * again after a failed write makes the ban then. The read and the insert
 * take no lock: two disables at once can make two bans with the same keys.
 * Harmless (the match is the same); a CC Admin lifts both. Accepted.
 */
export async function ensureControlBan(
  ban: { reason: string | null } & BanKeys,
  madeBy: string,
): Promise<'made' | 'held'> {
  const email = ban.emails[0];
  if (email !== undefined) {
    const [held] = await db
      .select({ id: controlBans.id })
      .from(controlBans)
      .where(
        and(isNull(controlBans.liftedAt), sql`${controlBans.emails} @> array[${email}]::text[]`),
      )
      .limit(1);
    if (held) return 'held';
  }
  await makeControlBan({ kind: 'disable', ...ban }, madeBy);
  return 'made';
}
