/**
 * The error codes (T15): one short code per kind of failure, the same on a
 * route reply (`{ error, code }`) and a tool reply (`{ ok: false, error,
 * code }`). A caller reads the code to decide what to do; the text is for a
 * person or the model. The text may change; a code does not.
 *
 * Two rules:
 *  - A reply names a code from this table, a gate refusal's code
 *    (access-error.ts GATE_CODES: forbidden, area, invalid, unclassified,
 *    unauthorized), a database refusal's code (access-error.ts
 *    mapAccessError: hidden_items, read_only, ro_actor), the visibility
 *    check's `confirm` (@mantle/tools visibility-refusal.ts: call again
 *    with confirm: true), or a route's own older code that a client
 *    already reads (such as 'login-mismatch'). Never rename a code that
 *    is out.
 *  - A caught error that is a fault (our bug, or the system under us: a
 *    TypeError, a file or network call that failed) never goes out as its
 *    own text. It goes out as `internal` with a short ref, and the raw text
 *    goes to the server log under that ref (faultText).
 *
 * An error our own code threw on purpose (a plain Error with a teaching
 * text, a domain error) keeps its text: that text was written for the
 * reader. The database, provider and runtime masks of index.ts still run
 * on top (publicErrorText, publicToolError).
 */

/** The codes, with the HTTP status and the default text of each. */
export const ERROR_CODES = {
  /** The id or name points at nothing the caller can read. */
  not_found: { status: 404, text: 'not found' },
  /** The caller sent a value that cannot be used; the text says which. */
  bad_input: { status: 400, text: 'invalid input' },
  /** The caller is not signed in, or the key is not valid. */
  unauthorized: { status: 401, text: 'unauthorized' },
  /** The caller is signed in but may not do this (the gate's code too,
   *  access-error.ts GATE_CODES). */
  forbidden: { status: 403, text: 'forbidden' },
  /** The write meets something already there (a name taken, a newer draft). */
  conflict: { status: 409, text: 'conflict' },
  /** Another write holds the rows; the same call can work in a moment. */
  busy: { status: 409, text: 'busy, try again in a moment' },
  /** The body or the result is over its size limit. */
  too_large: { status: 413, text: 'too large' },
  /** Too many calls in a short time. */
  rate_limited: { status: 429, text: 'too many requests, try again later' },
  /** A service the work needs (a model provider, a peer, the parser) failed. */
  upstream: { status: 502, text: 'a service this needs did not answer' },
  /** The work failed for a reason the text gives (our own words). */
  failed: { status: 422, text: 'the request could not be done' },
  /** A fault on our side; the details are in the server log under the ref. */
  internal: { status: 500, text: 'internal error' },
} as const satisfies Record<string, { status: number; text: string }>;

export type ErrorCode = keyof typeof ERROR_CODES;

/** The reply body for `code`: its default text unless `text` is given. */
export function errorBody(code: ErrorCode, text?: string): { error: string; code: ErrorCode } {
  return { error: text ?? ERROR_CODES[code].text, code };
}

/** The code of an HTTP status, for an answer that has a status only. */
export function codeOfStatus(status: number): ErrorCode {
  switch (status) {
    case 400:
      return 'bad_input';
    case 401:
      return 'unauthorized';
    case 403:
      return 'forbidden';
    case 404:
    case 410:
      return 'not_found';
    case 409:
      return 'conflict';
    case 413:
      return 'too_large';
    case 429:
      return 'rate_limited';
    case 502:
    case 503:
    case 504:
      return 'upstream';
    default:
      return status >= 500 ? 'internal' : 'failed';
  }
}

/** The built-in classes a JavaScript bug throws (never a text for a reader). */
// SyntaxError and URIError are left out: JSON.parse and decodeURIComponent
// throw them for the caller's own text, and their message says what is wrong.
const BUG_CLASSES = [TypeError, RangeError, ReferenceError];

/**
 * Whether `err` is a fault: a JavaScript bug (a TypeError, ReferenceError or
 * RangeError, on the error or up to three causes below it) or a system call
 * that failed (the error itself has a `syscall` or an `errno`, as a file or
 * socket call throws; its text carries paths and hosts). The system call is
 * read on the top error only: an Error our code threw on purpose with
 * `{ cause: fsErr }` keeps its own text, which was written for the reader.
 */
export function isFault(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const sys = err as { syscall?: unknown; errno?: unknown };
  if (typeof sys.syscall === 'string' || typeof sys.errno === 'number') return true;
  let e: unknown = err;
  for (let depth = 0; depth < 4 && e && typeof e === 'object'; depth += 1) {
    if (BUG_CLASSES.some((cls) => e instanceof cls)) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

/** A short ref that ties a reply to its log line (8 hex characters). */
export function faultRef(): string {
  return crypto.randomUUID().slice(0, 8);
}

/**
 * The safe text of a fault: the raw error goes to the server log under
 * `where` and a new ref; the reader gets the ref only.
 */
export function faultText(err: unknown, where: string): string {
  const ref = faultRef();
  console.error(`[${where}] internal error (ref ${ref}):`, err);
  return `internal error (ref ${ref}); the details are in the server log`;
}

/**
 * Whether another write held the rows: a BusyError (or PoolBusyError) of
 * @mantle/db, or a Postgres deadlock or lock timeout (40P01, 55P03), on the
 * error or up to three causes below it. The same test as @mantle/db
 * isBusy, by name and code, as this package cannot import that one.
 */
export function isBusyShaped(err: unknown): boolean {
  let e: unknown = err;
  for (let depth = 0; depth < 4 && e && typeof e === 'object'; depth += 1) {
    const x = e as { name?: unknown; code?: unknown };
    if (x.name === 'BusyError' || x.name === 'PoolBusyError') return true;
    if (x.code === '40P01' || x.code === '55P03') return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}
