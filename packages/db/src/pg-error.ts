/**
 * Read the Postgres SQLSTATE off a thrown error, wherever it sits.
 *
 * Drizzle wraps every driver error from its query builder in a
 * DrizzleQueryError: the top message is "Failed query: <sql>\nparams: ...",
 * it carries no `code`, and the postgres-js error (with `.code`, `.detail`,
 * `.constraint_name`) is its `.cause`. A raw postgres-js tagged query throws
 * the driver error itself. So a check for `err.code === '23505'`, or for
 * "duplicate key" / a constraint name in the MESSAGE, silently never matches
 * on a drizzle query, and a duplicate turns into a 500.
 *
 * These helpers walk the error and up to three causes below it.
 */
import { ConflictError, InputError, causeChain, findDatabaseError } from '@mantle/std';

/** How deep isBusy looks for a BusyError on the cause chain. */
const MAX_DEPTH = 4;

type PgLike = { code?: unknown; constraint_name?: unknown; cause?: unknown };

/** The first error on the chain that carries a Postgres SQLSTATE: the one
 *  walk, findDatabaseError (@mantle/std), shared with databaseErrorPublic. */
function findPgError(err: unknown): PgLike | null {
  return findDatabaseError(err) as PgLike | null;
}

/** The first Postgres SQLSTATE on the error or its cause chain, else null. */
export function pgErrorCode(err: unknown): string | null {
  return (findPgError(err)?.code as string | undefined) ?? null;
}

/** The constraint or index Postgres named on that same error, else null.
 *  Lets a caller with two unique rules on one table say which one it hit. */
export function pgConstraint(err: unknown): string | null {
  const name = findPgError(err)?.constraint_name;
  return typeof name === 'string' ? name : null;
}

/**
 * A write the workspaces heads check refused (0241): in 'on' mode a
 * writer that did not lock its heads first fails with 40001 "heads not held
 * ...", and a first lock taken after a write with 55000. Not transient: the
 * same code path fails the same way again, so a worker sends the job to its
 * dead letter at once instead of retrying (no LLM work runs twice).
 */
export function isHeadsCheckError(err: unknown): boolean {
  const pg = findPgError(err) as (PgLike & { message?: unknown }) | null;
  if (!pg || (pg.code !== '40001' && pg.code !== '55000')) return false;
  const message = typeof pg.message === 'string' ? pg.message : '';
  return /heads not held|mantle_lock_heads/.test(message);
}

/**
 * The database's refusals, read by THE one mapper (mapAccessError,
 * @mantle/std access-error.ts): a write a workspace check refused
 * (isScopeWriteRefusal), the edit check's detail (editRefusalDetail) and a
 * folder that holds rows the caller cannot read (isHiddenRowsRefusal). One
 * reading of each, there; re-exported here for the callers of @mantle/db.
 */
export {
  editRefusalDetail,
  isHiddenRowsRefusal,
  isScopeWriteRefusal,
  type EditRefusalDetail,
} from '@mantle/std';

/** The words a person sees for a hidden-rows refusal (HTTP and the tools). */
export { HIDDEN_ROWS_PUBLIC as HIDDEN_ROWS_MESSAGE } from '@mantle/std';

/**
 * A privilege the role lacks (42501 "permission denied for ..."): a table,
 * a column, a function, a sequence or a schema it holds no grant on. Never
 * a refusal a check or a row rule decided (those carry their own message).
 * The login write gateway (gateway/role-tx.ts and role-runner.ts) notes
 * every one and runs nothing again: each is a bug, an error.
 */
export function isPermissionGap(err: unknown): boolean {
  return permissionGapOf(err) !== null;
}

/** The "permission denied for ..." message of a privilege gap, else null. */
export function permissionGapOf(err: unknown): string | null {
  const pg = findPgError(err) as (PgLike & { message?: unknown }) | null;
  if (!pg || pg.code !== '42501') return null;
  const message = typeof pg.message === 'string' ? pg.message : '';
  return /^permission denied for /.test(message) ? message.slice(0, 200) : null;
}

/** Any 42501 on the chain, its message: a privilege gap, or a refusal a
 *  row rule, a guard or a definer raised with that code (the narrow role's
 *  refusals are noted whatever their text). Else null. */
export function refusalOf(err: unknown): string | null {
  const pg = findPgError(err) as (PgLike & { message?: unknown }) | null;
  if (!pg || pg.code !== '42501') return null;
  return (typeof pg.message === 'string' ? pg.message : '42501').slice(0, 200);
}

/**
 * Any 42501 insufficient_privilege on the error or its cause chain (drizzle
 * wraps the driver's error in `.cause`): a privilege gap, or a refusal a
 * check, a row rule or a definer raised with that code. The one detector of
 * a refused write for a caller that must rethrow it, never swallow it (a
 * caller that reads `.code` on the wrapper never sees one).
 */
export function isRefusedRight(err: unknown): boolean {
  return pgErrorCode(err) === '42501';
}

/** The rule a workspace definer named in its refusal (`mantle_ws:<rule>`,
 *  0307 and after), read off the database error on the cause chain, else
 *  null: tells a definer's own answer (a login without the area) from a
 *  right the role lacks, both 42501. */
export function wsRuleOf(err: unknown): string | null {
  const message = (findPgError(err) as { message?: unknown } | null)?.message;
  return typeof message === 'string' ? (/^mantle_ws:([a-z_]+)\b/.exec(message)?.[1] ?? null) : null;
}

/** 23505 unique_violation: the write hit a unique index or constraint. */
export function isUniqueViolation(err: unknown): boolean {
  return pgErrorCode(err) === '23505';
}

/**
 * `fn`, with a unique violation (a slug or a name already taken) as a
 * ConflictError saying `message`: 409 `{ error: message }` by its row in the
 * one domain error table. The one place a route says "already exists" for
 * a write that raced or skipped a pre-check.
 */
export async function conflictOnUnique<T>(message: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (isUniqueViolation(err)) throw new ConflictError(message, { cause: err });
    throw err;
  }
}

/** 23503 foreign_key_violation: the write named a row that is not there
 *  (or a delete left a row pointing at one). */
export function isForeignKeyViolation(err: unknown): boolean {
  return pgErrorCode(err) === '23503';
}

/**
 * `fn`, with a violation of one of the foreign keys `refs` names (the body
 * named a row that is not there: a key id) as an InputError saying that
 * key's message: 400 `{ error: message }` by its row in the one domain
 * error table, not an opaque 500. Any other
 * violation is no typo of the caller's and stays a fault. Around a create
 * or an update whose body names other rows.
 */
export async function inputOnMissingRef<T>(
  refs: Readonly<Record<string, string>>,
  fn: () => Promise<T>,
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const name = isForeignKeyViolation(err) ? pgConstraint(err) : null;
    const message = name !== null && Object.hasOwn(refs, name) ? refs[name] : undefined;
    if (message) throw Object.assign(new InputError(message), { cause: err });
    throw err;
  }
}

/** 23514 check_violation: the write broke a CHECK constraint. */
export function isCheckViolation(err: unknown): boolean {
  return pgErrorCode(err) === '23514';
}

/**
 * A value that is no uuid met a uuid column or cast (22P02, "invalid input
 * syntax for type uuid"): an id that names nothing. A route that hands a
 * path id to a query without a check gets this from the database; the
 * app's error answer says it as the one 404 (server/web/server/app-error.ts),
 * where it was the opaque 500. Only the uuid form: a 22P02 of another type
 * (a number, a date, a json) is a fault of the query's own.
 */
export function isUuidCastError(err: unknown): boolean {
  const pg = findPgError(err) as (PgLike & { message?: unknown }) | null;
  if (!pg || pg.code !== '22P02') return false;
  return typeof pg.message === 'string' && pg.message.includes('for type uuid');
}

/** 40P01 deadlock_detected or 55P03 lock_not_available (a lock_timeout):
 *  another write held what this one needed. Safe to retry once; never to
 *  show a person as SQL. */
export function isBusy(err: unknown): boolean {
  // Ours, or one a query builder wrapped (drizzle: the cause).
  if (causeChain(err, MAX_DEPTH).some((e) => e instanceof BusyError)) return true;
  const code = pgErrorCode(err);
  return code === '40P01' || code === '55P03';
}

/** What a person reads when a write met another write on the same rows. */
export const BUSY_MESSAGE = 'Another change to these folders is under way; try again in a moment.';

/** The same for an item save (a page, note or drawing). */
export const SAVE_BUSY_MESSAGE = 'Another change to this item is under way; try again in a moment.';

/** What a person reads when no connection of a pool came within its wait
 *  (PoolBusyError): plain, for a read as for a write, never the folders or
 *  item text (nothing else held those rows). */
export const POOL_BUSY_MESSAGE = 'The server is busy; try again in a moment.';

/** A write that met another on the same rows twice: its message is for
 *  people, never SQL. isBusy() is true for it (the API answers 409). */
export class BusyError extends Error {
  constructor(message: string = SAVE_BUSY_MESSAGE) {
    super(message);
    this.name = 'BusyError';
  }
}

/** No connection of a pool within its bounded wait (reserved.ts
 *  reserveLease; the write pool's own, role-tx.ts WritePoolBusyError).
 *  Busy (isBusy, 409), with POOL_BUSY_MESSAGE. */
export class PoolBusyError extends BusyError {
  constructor() {
    super(POOL_BUSY_MESSAGE);
    this.name = 'PoolBusyError';
  }
}

/**
 * The text a person reads for a busy error (isBusy): POOL_BUSY_MESSAGE when
 * a pool's wait ran out (a PoolBusyError on the error or its cause chain:
 * it reaches a route wrapped by drizzle, a read as well as a write), else
 * `fallback`, the caller's text for another write holding the rows (a
 * deadlock, a lock timeout, a BusyError of its own). Only the pool's case
 * reads differently than before it.
 */
export function busyMessage(err: unknown, fallback: string = BUSY_MESSAGE): string {
  return isPoolBusy(err) ? POOL_BUSY_MESSAGE : fallback;
}

/** A pool's bounded wait ran out (a PoolBusyError on the error or its cause
 *  chain). Never run again on it: the second run would wait the whole bound
 *  again (120 s on the system and user pools), and nothing rolled back that a
 *  second run could get past. */
export function isPoolBusy(err: unknown): boolean {
  return causeChain(err, MAX_DEPTH).some((e) => e instanceof PoolBusyError);
}

/**
 * Run a write once more when another write held its rows (a deadlock broken
 * by Postgres, or a lock timeout): its transaction rolled back whole, so the
 * second run starts clean. Busy again: a BusyError. Item saves take row
 * locks in the embed triggers (migration 0208) that a folder unshare may
 * hold in the other order. A pool's wait run out is not run again
 * (isPoolBusy).
 */
export async function withBusyRetry<T>(
  run: () => Promise<T>,
  message: string = SAVE_BUSY_MESSAGE,
): Promise<T> {
  try {
    return await run();
  } catch (first) {
    if (!isBusy(first)) throw first;
    if (isPoolBusy(first)) throw new BusyError(POOL_BUSY_MESSAGE);
    try {
      return await run();
    } catch (err) {
      // A pool's wait run out says so (busyMessage), never the item text.
      if (isBusy(err)) throw new BusyError(busyMessage(err, message));
      throw err;
    }
  }
}
