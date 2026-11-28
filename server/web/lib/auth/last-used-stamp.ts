/**
 * The "last used" stamp of a credential (a device token, an access key, an
 * MCP grant): the one throttle. A credential is presented on each request,
 * and its stamp is a convenience a person reads on a settings card, so it is
 * written at most once a minute per credential in this process, never once
 * a request.
 *
 * The first use in a process is always due: a token that was never used
 * gets its stamp at once (the reuse rule of a rotated device token reads
 * "was its successor ever used": lib/auth/session.ts presentRotatedToken).
 */
const STAMP_EVERY_MS = 60_000;
/** The most credentials remembered: past it the memory starts over, and
 *  each credential is stamped once more. */
const MAX_REMEMBERED = 10_000;

const lastStamp = new Map<string, number>();

/**
 * Whether this use of `key` is due its stamp: true at most once a minute
 * per key, and a true counts as stamped now. `key` names the kind and the
 * credential's id (`bearer:<jti>`, `key:<id>`, `grant:<id>`), never a
 * secret.
 */
export function stampDue(key: string, now = Date.now()): boolean {
  if (now - (lastStamp.get(key) ?? 0) < STAMP_EVERY_MS) return false;
  if (lastStamp.size >= MAX_REMEMBERED) lastStamp.clear();
  lastStamp.set(key, now);
  return true;
}

/** The stamp was not written after all: the next use is due again. */
export function stampNotWritten(key: string): void {
  lastStamp.delete(key);
}
