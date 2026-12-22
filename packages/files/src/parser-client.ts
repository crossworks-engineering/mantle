/**
 * The ONE client for the parser service (server/parser): the container that
 * reads every untrusted file the brain receives. Documents (text, pictures,
 * grids, PDF pages), CAD drawings (./ee/parser-cad.ts builds on this module),
 * images for thumbnails and vision, and audio out of uploaded video all go
 * through here; nothing in api/web opens such a file itself.
 *
 * The parser runs with an OS memory limit, a job time limit and no network
 * route out. A document that blows up kills a job (or the whole parser,
 * which restarts), never a brain process. What the brain sees is a typed
 * error ({@link ParserError}, codes in ./parser-wire.ts):
 *
 *  - `busy` and `unavailable` are about the parser, not the document: always
 *    retryable, never counted against the bytes.
 *  - `too_large`, `timeout` and `crashed` count against the bytes in that
 *    job: the first is retryable (a loaded box can be slow once; a restart
 *    can drop one connection), the second is terminal. A refusal the
 *    parser marks `final` (a fixed cap: the body, a zip part, the cells,
 *    the pixels, the answer) is terminal the first time: the same bytes
 *    fail the same way every time. A job already
 *    terminal for these bytes is refused at once, without asking the parser
 *    again. Counted per job, a document that fails only one job (the
 *    pictures of a 100-sheet drawing set run out of time) still has its text
 *    read. Where the count lives is the caller's: the extractor keeps it on
 *    the node (`data.parser_failures`, see {@link withParserScope}), so it
 *    survives a restart or a roll and a bomb is terminal after two real
 *    failures whatever happens in between; anything else counts in this
 *    process's memory.
 *  - `failed`, `unsupported` and `bad_request` are verdicts on the request:
 *    neither retried nor terminal here; each caller decides (the extractor
 *    records document_unreadable, a PDF going on to OCR first; a chat turn
 *    says the file could not be read).
 *
 * A small concurrency cap per process (PARSER_CLIENT_CONCURRENCY, default 2)
 * keeps one busy brain process from filling the parser's queue alone. The
 * parser's own slot and queue are the real bound. An interactive exchange
 * (a person is waiting, {@link withParserScope}) asks the parser for the
 * head of its queue (PRIORITY_HEADER) and takes its `busy` after a short
 * wait there as the answer, never retried. Only a chat turn's attachment
 * also skips this process's cap (`uncapped`): a thumbnail takes its turn
 * under it, so a gallery of them cannot starve the background extracts.
 *
 * A box may run more parser copies (PARSER_EXTRA_COPIES, compose
 * `parser_more`): each its own container, one job at a time. Then the
 * PARSER_URL host stands for every copy, each attempt goes to the copy with
 * the fewest of this process's exchanges, and the cap is at least the number
 * of copies, so a process sends one job to each copy before a second to any.
 * Without extra copies nothing changes: no lookup, the URL as it is. With
 * them a process may hold one answer per copy at once (up to
 * PARSER_ANSWER_MAX_BYTES each): mind API_MEM_LIMIT and WEB_MEM_LIMIT.
 *
 * Never sends a byte anywhere but PARSER_URL, the service on the stack's
 * internal network.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { mkdir, open, rm } from 'node:fs/promises';
import path from 'node:path';
import { env, envNum } from '@mantle/config';
import { TtlCache, errorMessage, timeoutSignal, withRetry } from '@mantle/std';
import {
  META_HEADER,
  OPTS_LENGTH_HEADER,
  ROWS_LENGTH_HEADER,
  PARSER_ANSWER_MAX_BYTES,
  PARSER_COUNTED_CODES,
  PARSER_DEFAULT_PORT,
  PARSER_ERROR_CODES,
  PARSER_ROUTES,
  PRIORITY_HEADER,
  PRIORITY_INTERACTIVE,
  parserClientTimeoutMs,
  type ParserErrorCode,
  type ParserJob,
} from './parser-wire';
import type { PdfDrawing, PdfDrawingPage } from './pdf-drawing';
import {
  SKETCH_BATCH_PAGES,
  SKETCH_MAX_PICTURES,
  SKETCH_MAX_PIECES,
  type SketchPagePieces,
  type SketchPiece,
} from './pdf-sketch';
import { PAGE_KINDS, PDF_KINDS, type PdfKind } from './pdf-kind';
import { TITLE_BLOCK_MM, type TitleBlockMm } from './pdf-rows';
import { noteReadCuts } from './read-cut-sink';

export type { ParserErrorCode } from './parser-wire';

/** A password-protected PDF's read with one candidate password (the shape
 *  of packages/files/src/pdf-password.ts, the parser's reader). */
export type PdfPasswordResult =
  | { ok: true; text: string; numPages: number }
  | { ok: false; reason: 'password' | 'no_text' | 'error'; message?: string };

/** A typed failure of a parser exchange (see the module note). */
export class ParserError extends Error {
  readonly code: ParserErrorCode;
  /** Worth trying again later (the job, or the caller's retry). */
  readonly retryable: boolean;
  /** The second counted failure for the same bytes: stop trying. */
  readonly terminal: boolean;
  constructor(
    code: ParserErrorCode,
    message: string,
    opts: { retryable: boolean; terminal: boolean },
  ) {
    super(message);
    this.name = 'ParserError';
    this.code = code;
    this.retryable = opts.retryable;
    this.terminal = opts.terminal;
  }
}

/** The parser itself could not take the job (busy, restarting, not
 *  reachable): never a verdict on the document. A side pass fails the job
 *  for this (pg-boss retries it) and logs anything else. */
export function isParserUnavailable(err: unknown): boolean {
  return isParserError(err) && (err.code === 'busy' || err.code === 'unavailable');
}

/** True for a {@link ParserError}, also one loaded twice. */
export function isParserError(err: unknown): err is ParserError {
  return (
    err instanceof ParserError ||
    (err instanceof Error &&
      err.name === 'ParserError' &&
      typeof (err as { code?: unknown }).code === 'string')
  );
}

/** A result instead of a throw, for the callers that branch on the code
 *  (the CAD tier, video_ingest). */
export type ParserResult<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      code: ParserErrorCode;
      message: string;
      retryable: boolean;
      terminal: boolean;
    };

function config(): { url: string; token: string } {
  const url = env('PARSER_URL') || `http://127.0.0.1:${PARSER_DEFAULT_PORT}`;
  return { url: url.replace(/\/+$/, ''), token: env('PARSER_TOKEN') ?? '' };
}

// ── the bytes' failure count ────────────────────────────────────────────────

/** A counted failure as it is kept: how many, and the last code. */
export type ParserFailureCount = { n: number; code: ParserErrorCode };

/**
 * Where the count of a file's counted failures lives, per `<job>:<sha256>`
 * key. The extractor's is the node (server/api/src/agent/extract/
 * parser-failures.ts); the default is this process's memory.
 */
export type ParserFailureLedger = {
  get(key: string): Promise<ParserFailureCount | null>;
  /** Count one more failure; the count after it. `final`: the failure is
   *  the bytes' for good, so the count goes straight to terminal (2). */
  add(key: string, code: ParserErrorCode, opts?: { final?: boolean }): Promise<number>;
};

/** The count after one more failure: terminal (2) at once when final. */
export function nextFailureCount(prior: number, final: boolean): number {
  return final ? Math.max(prior + 1, 2) : prior + 1;
}

/** What a caller says about its exchanges, for everything under it. */
export type ParserScope = {
  /** Where the failures are counted (the process's memory without one). */
  failures?: ParserFailureLedger;
  /** A person is waiting (a chat turn, a thumbnail): the parser puts the
   *  exchange at the head of its queue and answers `busy` after a short
   *  wait (about 10 s), and that `busy` is the answer, never retried. */
  interactive?: boolean;
  /** A chat turn's attachment: one per turn, so it also skips this
   *  process's cap. Nothing else does (a thumbnail does not: a gallery
   *  would take every slot from the background extracts). */
  uncapped?: boolean;
};

const scope = new AsyncLocalStorage<ParserScope>();

/** Run `fn` with every parser exchange under it in `s` (nested scopes
 *  merge, the inner one winning). */
export function withParserScope<T>(s: ParserScope, fn: () => Promise<T>): Promise<T> {
  return scope.run({ ...scope.getStore(), ...s }, fn);
}

/** The scope the current exchange runs in, if any: an identity a memo can
 *  key on (packages/files/src/dwg.ts keeps a failed render for the rest of
 *  one extract). */
export function currentParserScope(): ParserScope | undefined {
  return scope.getStore();
}

const FAILURES_MAX = 512;
const memoryFailures = new Map<string, ParserFailureCount>();

/** The default ledger: this process's memory, a bounded LRU. A restart in
 *  between gives the bytes one more try, never a loop. */
const memoryLedger: ParserFailureLedger = {
  get: (key) => Promise.resolve(memoryFailures.get(key) ?? null),
  add: (key, code, opts) => {
    const n = nextFailureCount(memoryFailures.get(key)?.n ?? 0, opts?.final === true);
    memoryFailures.delete(key);
    memoryFailures.set(key, { n, code });
    if (memoryFailures.size > FAILURES_MAX) {
      const oldest = memoryFailures.keys().next().value;
      if (oldest !== undefined) memoryFailures.delete(oldest);
    }
    return Promise.resolve(n);
  },
};

function bytesKey(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The ledger key of one job on these bytes. `part`: the pipeline's
 *  `<id>@<version>` for `pipelineRun`, so two pipelines on the same bytes
 *  count apart, and a new version of a pipeline gets its own tries.
 *  `bytes` may be the sha256 itself: a pipeline step names its file's
 *  (parserPipelineRun). */
export function parserFailureKey(job: ParserJob, bytes: Buffer | string, part?: string): string {
  const sha = typeof bytes === 'string' ? bytes : bytesKey(bytes);
  return part ? `${job}:${part}:${sha}` : `${job}:${sha}`;
}

/** Tests only: forget every count kept in memory. */
export function resetParserFailures(): void {
  memoryFailures.clear();
}

// ── the copies ──────────────────────────────────────────────────────────────

/** How long one lookup of the copies holds. A copy restarted after a dirty
 *  job usually keeps its address, and a copy that cannot be reached drops
 *  the list at once (attempt); a short hold is enough. */
const COPIES_HOLD_MS = 5_000;
/** The copies of a base URL, as last looked up. */
const copiesSeen = new TtlCache<string, string[]>({ ttlMs: COPIES_HOLD_MS, maxEntries: 4 });
/** This process's exchanges in flight, per copy (its base URL). */
const onCopy = new Map<string, number>();
/** Where the pick starts: random per process, so processes with no jobs in
 *  flight do not all pick the same copy first. */
let turn = Math.floor(Math.random() * 1024);

/** The parser copies in all: mantle_parser and its extra copies. */
export function parserCopies(): number {
  return 1 + envNum('PARSER_EXTRA_COPIES');
}

/**
 * The base URL of every copy behind `base`: one per IPv4 address its host
 * resolves to (on the parser network every copy answers to `parser`). With
 * no extra copies, a host that is an address, one address, or a failed
 * lookup, it is `[base]`, the URL as it is.
 */
async function copiesOf(base: string): Promise<string[]> {
  if (parserCopies() < 2) return [base];
  const seen = copiesSeen.get(base);
  if (seen) return seen;
  let list = [base];
  try {
    const url = new URL(base);
    // http only: an https URL must keep its name (TLS checks it).
    if (url.protocol === 'http:' && !isIP(url.hostname)) {
      const found = await lookup(url.hostname, { all: true, family: 4 });
      const addresses = [...new Set(found.map((a) => a.address))].sort();
      if (addresses.length > 1) {
        list = addresses.map((address) => {
          url.hostname = address;
          return url.toString().replace(/\/+$/, '');
        });
      }
    }
  } catch {
    /* the URL as it is: the parser's own answer says the rest */
  }
  copiesSeen.set(base, list);
  return list;
}

/** The copy with the fewest of this process's exchanges (ties take turns),
 *  counted until {@link leaveCopy}. */
function takeCopy(list: string[]): string {
  let best = list[0]!;
  let least = Infinity;
  for (let i = 0; i < list.length; i++) {
    const copy = list[(turn + i) % list.length]!;
    const n = onCopy.get(copy) ?? 0;
    if (n < least) {
      best = copy;
      least = n;
    }
  }
  turn = (turn + 1) % list.length;
  onCopy.set(best, least + 1);
  return best;
}

function leaveCopy(copy: string): void {
  const n = (onCopy.get(copy) ?? 1) - 1;
  if (n > 0) onCopy.set(copy, n);
  else onCopy.delete(copy);
}

// ── the per-process slots ───────────────────────────────────────────────────

let active = 0;
const waiting: Array<() => void> = [];

async function acquire(): Promise<void> {
  // At least one per copy, so every copy can have a job of this process.
  const max = Math.max(1, envNum('PARSER_CLIENT_CONCURRENCY'), parserCopies());
  if (active < max) {
    active++;
    return;
  }
  await new Promise<void>((resolve) => waiting.push(resolve));
  active++;
}

function release(): void {
  active--;
  waiting.shift()?.();
}

// ── one exchange ────────────────────────────────────────────────────────────

/** How the exchange failed below HTTP: a connection that never opened is
 *  `unavailable`, one that dropped mid-exchange is `crashed`, our deadline is
 *  `timeout`. */
function transportCode(err: unknown): ParserErrorCode {
  const name = (err as { name?: string } | null)?.name;
  if (name === 'TimeoutError' || name === 'AbortError') return 'timeout';
  const codes: string[] = [];
  for (let e: unknown = err, i = 0; e && i < 5; i++) {
    const c = (e as { code?: unknown }).code;
    if (typeof c === 'string') codes.push(c);
    e = (e as { cause?: unknown }).cause;
  }
  if (codes.some((c) => ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH'].includes(c))) {
    return 'unavailable';
  }
  return 'crashed';
}

/** The body: the options, then the file's bytes, streamed (no copy of a
 *  large file). A fresh stream per attempt. */
function bodyOf(head: Buffer, bytes: Buffer): ReadableStream<Uint8Array> {
  const parts = [head, bytes];
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = parts[i++];
      if (next) controller.enqueue(next);
      else controller.close();
    },
  });
}

/** The answer past the caller's cap: the same bytes give the same answer,
 *  so it is final. */
class AnswerTooLarge extends ParserError {
  readonly final = true;
}

async function readCapped(res: Response, maxBytes: number): Promise<Buffer> {
  const tooLarge = () =>
    new AnswerTooLarge('too_large', `the parser's answer was past ${maxBytes} bytes`, {
      retryable: false,
      terminal: false,
    });
  const declared = Number(res.headers.get('content-length') ?? NaN);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  const reader = res.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  // The parser always says the length: one buffer of that size, filled as
  // the answer streams in, instead of a list of chunks copied once more.
  const known = Number.isFinite(declared) && declared >= 0;
  const out = known ? Buffer.allocUnsafe(declared) : null;
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total + value.byteLength > (out ? out.length : maxBytes)) {
      await reader.cancel().catch(() => {});
      if (out) {
        throw new ParserError('crashed', 'the parser sent more than the length it declared', {
          retryable: false,
          terminal: false,
        });
      }
      throw tooLarge();
    }
    if (out) out.set(value, total);
    else chunks.push(Buffer.from(value));
    total += value.byteLength;
  }
  if (out) return total === out.length ? out : out.subarray(0, total);
  return Buffer.concat(chunks);
}

/** `rows`: the file the answer's spilled rows were written to (a
 *  `pipelineRun` with a rows file, readWithRows). */
type Answer = { body: Buffer; headers: Headers; rows?: string };

/**
 * An answer whose JSON is followed by a step's spilled rows
 * (ROWS_LENGTH_HEADER): the JSON into memory, under the cap, and the rows
 * straight to the file `rowsTo`, a chunk at a time, so the rows are never
 * held. A short or long body is `crashed`, as in readCapped. On any throw
 * the file is removed.
 */
async function readWithRows(
  res: Response,
  maxJsonBytes: number,
  rowsBytes: number,
  rowsTo: string,
): Promise<Answer> {
  const declared = Number(res.headers.get('content-length') ?? NaN);
  const jsonBytes = declared - rowsBytes;
  const short = () =>
    new ParserError('crashed', 'the parser sent another length than it declared', {
      retryable: false,
      terminal: false,
    });
  if (
    !Number.isFinite(declared) ||
    !Number.isInteger(rowsBytes) ||
    rowsBytes < 0 ||
    jsonBytes < 0
  ) {
    await res.body?.cancel().catch(() => {});
    throw short();
  }
  if (jsonBytes > maxJsonBytes) {
    await res.body?.cancel().catch(() => {});
    throw new AnswerTooLarge('too_large', `the parser's answer was past ${maxJsonBytes} bytes`, {
      retryable: false,
      terminal: false,
    });
  }
  const json = Buffer.allocUnsafe(jsonBytes);
  const reader = res.body?.getReader();
  await mkdir(path.dirname(rowsTo), { recursive: true });
  const file = await open(rowsTo, 'w');
  let at = 0;
  try {
    for (;;) {
      const r = reader ? await reader.read() : { done: true as const, value: undefined };
      if (r.done) break;
      let chunk = Buffer.from(r.value.buffer, r.value.byteOffset, r.value.byteLength);
      if (at + chunk.length > declared) throw short();
      if (at < jsonBytes) {
        const head = chunk.subarray(0, jsonBytes - at);
        json.set(head, at);
        at += head.length;
        chunk = chunk.subarray(head.length);
      }
      if (chunk.length > 0) {
        await file.write(chunk);
        at += chunk.length;
      }
    }
    if (at !== declared) throw short();
    await file.close();
    return { body: json, headers: res.headers, rows: rowsTo };
  } catch (err) {
    await reader?.cancel().catch(() => {});
    await file.close().catch(() => {});
    await rm(rowsTo, { force: true }).catch(() => {});
    throw err;
  }
}

/** Busy answers are retried this many times, after these waits. */
const BUSY_WAITS_MS = [2_000, 5_000, 10_000];

/** One attempt's outcome: the answer, or the typed failure. */
type Attempt =
  | { ok: true; answer: Answer }
  | { ok: false; code: ParserErrorCode; message: string; final?: boolean };

/** One request: never throws, every failure typed. */
async function attempt(
  job: ParserJob,
  bytes: Buffer,
  head: Buffer,
  maxAnswerBytes: number,
  interactive: boolean,
  waitMs: number,
  rowsTo?: string,
): Promise<Attempt> {
  const cfg = config();
  const copy = takeCopy(await copiesOf(cfg.url));
  try {
    const res = await fetch(`${copy}${PARSER_ROUTES[job]}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        // A connection per job. On a reused one, a refusal sent right after
        // the answer before it can reach fetch as a reset, which reads as
        // `crashed` and counts against the file.
        connection: 'close',
        [OPTS_LENGTH_HEADER]: String(head.length),
        ...(interactive ? { [PRIORITY_HEADER]: PRIORITY_INTERACTIVE } : {}),
        ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}),
      },
      body: bodyOf(head, bytes),
      duplex: 'half',
      signal: timeoutSignal(waitMs),
    } as RequestInit);
    if (res.ok) {
      const rows = res.headers.get(ROWS_LENGTH_HEADER);
      if (rows !== null) {
        // Rows only for a caller that gave them a file (parserPipelineRun).
        if (!rowsTo) {
          await res.body?.cancel().catch(() => {});
          throw new ParserError('failed', 'the parser sent spilled rows that were not asked for', {
            retryable: false,
            terminal: false,
          });
        }
        return { ok: true, answer: await readWithRows(res, maxAnswerBytes, Number(rows), rowsTo) };
      }
      return {
        ok: true,
        answer: { body: await readCapped(res, maxAnswerBytes), headers: res.headers },
      };
    }
    return { ok: false, ...(await envelopeOf(res)) };
  } catch (err) {
    if (isParserError(err)) {
      return {
        ok: false,
        code: err.code,
        message: err.message,
        final: err instanceof AnswerTooLarge,
      };
    }
    const code = transportCode(err);
    // A copy that cannot be reached (restarting, gone): look the copies up
    // again next time, so new attempts do not keep picking it.
    if (code === 'unavailable') copiesSeen.delete(cfg.url);
    return {
      ok: false,
      code,
      message:
        code === 'unavailable'
          ? `the parser service could not be reached (${errorMessage(err)})`
          : code === 'timeout'
            ? `the parser did not answer within ${Math.round(waitMs / 1000)} s`
            : `the connection to the parser dropped mid-job (${errorMessage(err)}): the parser most likely ran out of memory and restarted`,
    };
  } finally {
    leaveCopy(copy);
  }
}

/**
 * One job: the request (retried while the parser answers `busy`, unless a
 * person is waiting), every failure typed, the bytes' count kept. Throws a
 * {@link ParserError}; never anything else.
 */
async function exchange(
  job: ParserJob,
  bytes: Buffer,
  opts: Record<string, unknown>,
  maxAnswerBytes: number,
  keyPart?: string,
  keySha?: string,
  rowsTo?: string,
): Promise<Answer> {
  const current = scope.getStore();
  const ledger = current?.failures ?? memoryLedger;
  // Counted per job: the pictures pass failing on a document never makes its
  // text read terminal, nor the other way round.
  const jobKey = parserFailureKey(job, keySha ?? bytes, keyPart);
  const known = await ledger.get(jobKey);
  if (known && known.n >= 2) {
    throw new ParserError(
      known.code,
      `the parser refused this file twice (${known.code}); it is not sent again until the file changes`,
      { retryable: false, terminal: true },
    );
  }
  const head = Buffer.from(JSON.stringify(opts), 'utf8');
  // A person waiting skips the busy retries: the parser's short interactive
  // wait is the only one. Only a chat turn's attachment skips this
  // process's cap as well.
  const interactive = current?.interactive === true;
  const capped = current?.uncapped !== true;
  const busyWaits = interactive ? [] : BUSY_WAITS_MS;
  if (capped) await acquire();
  let result: Attempt;
  try {
    const waitMs = parserClientTimeoutMs(job, interactive);
    result = await withRetry(
      () => attempt(job, bytes, head, maxAnswerBytes, interactive, waitMs, rowsTo),
      {
        retries: busyWaits.length,
        isFailure: (r) => !r.ok && r.code === 'busy',
        delayMs: (retry) => busyWaits[retry - 1] ?? null,
      },
    );
  } finally {
    if (capped) release();
  }
  if (result.ok) return result.answer;
  const { code, message } = result;
  if (PARSER_COUNTED_CODES.has(code)) {
    const terminal = (await ledger.add(jobKey, code, { final: result.final === true })) >= 2;
    throw new ParserError(code, message, { retryable: !terminal, terminal });
  }
  throw new ParserError(code, message, {
    retryable: code === 'busy' || code === 'unavailable',
    terminal: false,
  });
}

/** The code an answer without the parser's envelope stands for, by its
 *  status: a proxy or a stand-in in front of the parser answers like this. */
function statusCode(status: number): ParserErrorCode {
  if (status === 401 || status === 502 || status === 503) return 'unavailable';
  if (status === 429) return 'busy';
  if (status === 413) return 'too_large';
  if (status === 504) return 'timeout';
  return 'failed';
}

async function envelopeOf(
  res: Response,
): Promise<{ code: ParserErrorCode; message: string; final: boolean }> {
  let code = statusCode(res.status);
  let message =
    code === 'unavailable'
      ? `the parser service is not available (parser, HTTP ${res.status})`
      : `the parser answered HTTP ${res.status}`;
  let final = false;
  try {
    const body = (await res.json()) as {
      error?: { code?: string; message?: string; final?: unknown };
    };
    const c = body?.error?.code;
    if (c && (PARSER_ERROR_CODES as readonly string[]).includes(c)) code = c as ParserErrorCode;
    if (body?.error?.message) message = body.error.message;
    final = body?.error?.final === true;
  } catch {
    /* keep the status-line fallback */
  }
  return { code, message, final };
}

function jsonOf(answer: Answer): Record<string, unknown> {
  try {
    return JSON.parse(answer.body.toString('utf8')) as Record<string, unknown>;
  } catch {
    throw new ParserError('failed', 'the parser answered something that is not JSON', {
      retryable: false,
      terminal: false,
    });
  }
}

function metaOf(answer: Answer): Record<string, unknown> {
  const raw = answer.headers.get(META_HEADER);
  if (!raw) return {};
  try {
    return JSON.parse(decodeURIComponent(raw)) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * The exchange as a {@link ParserResult}: for callers that branch. An exchange
 * throws a {@link ParserError} and nothing else, so any other throw is a fault
 * beside the document (the failure ledger on a database blip): it says nothing
 * about the file and is retryable, or a good drawing would earn a lasting word.
 * Returned, not thrown: fetchCadRun (./dwg.ts) keeps this promise, and only a
 * result can carry its `failed` flag.
 */
export async function asResult<T>(run: () => Promise<T>): Promise<ParserResult<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (err) {
    const e = isParserError(err)
      ? err
      : new ParserError('failed', errorMessage(err), { retryable: true, terminal: false });
    return {
      ok: false,
      code: e.code,
      message: e.message,
      retryable: e.retryable,
      terminal: e.terminal,
    };
  }
}

/** For ./ee/parser-cad.ts: one JSON job. */
export async function parserJson(
  job: ParserJob,
  bytes: Buffer,
  opts: Record<string, unknown>,
  maxAnswerBytes: number,
): Promise<Record<string, unknown>> {
  return jsonOf(await exchange(job, bytes, opts, maxAnswerBytes));
}

// ── documents ───────────────────────────────────────────────────────────────

/** Document → plain text ('' when it holds none). Throws a ParserError. */
export async function parserText(bytes: Buffer, ext: string): Promise<string> {
  const body = jsonOf(await exchange('text', bytes, { ext }, PARSER_ANSWER_MAX_BYTES));
  // What the reader left out, said again in the caller's sink (an
  // extract's: ./read-cut-sink.ts).
  noteReadCuts(body.cuts);
  return typeof body.text === 'string' ? body.text : '';
}

/** A document's embedded pictures, gated and capped in the parser. */
export async function parserImages(
  bytes: Buffer,
  ext: string,
  opts: { maxImages: number; dpi?: number; notScan?: true },
): Promise<import('./embedded-images').ExtractEmbeddedImagesResult> {
  const body = jsonOf(
    await exchange(
      'images',
      bytes,
      {
        ext,
        maxImages: opts.maxImages,
        ...(opts.dpi ? { dpi: opts.dpi } : {}),
        ...(opts.notScan ? { notScan: true } : {}),
      },
      PARSER_ANSWER_MAX_BYTES,
    ),
  );
  const { describeImageBytes } = await import('./embedded-images');
  // Pictures a reader skipped before its gate (a Visio part past its size).
  noteReadCuts(body.cuts);
  const images: import('./embedded-images').EmbeddedImage[] = [];
  for (const raw of Array.isArray(body.images) ? body.images : []) {
    const o = raw as Record<string, unknown>;
    if (typeof o.bytes_base64 !== 'string') continue;
    const data = Buffer.from(o.bytes_base64, 'base64');
    if (data.length === 0) continue;
    const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
    const loc = (o.location ?? {}) as Record<string, unknown>;
    const location = {
      ...(typeof loc.page === 'number' ? { page: loc.page } : {}),
      ...(typeof loc.slide === 'number' ? { slide: loc.slide } : {}),
      ...(str(loc.sheet) ? { sheet: str(loc.sheet) } : {}),
    };
    images.push({
      // The digest and the sniff are taken here, from the bytes we hold.
      ...describeImageBytes(data, str(o.ext) ?? 'bin'),
      bytes: data,
      ordinal: images.length + 1,
      ...(Object.keys(location).length ? { location } : {}),
      ...(str(o.altText) ? { altText: str(o.altText) } : {}),
      ...(str(o.caption) ? { caption: str(o.caption) } : {}),
      ...(str(o.heading) ? { heading: str(o.heading) } : {}),
      ...(o.essential === true ? { essential: true } : {}),
      ...(o.provenance === 'sidecar_render' || o.provenance === 'embedded_thumbnail'
        ? { provenance: o.provenance }
        : {}),
      ...(typeof o.pageCover === 'number' && o.pageCover >= 0 && o.pageCover <= 1
        ? { pageCover: o.pageCover }
        : {}),
    });
  }
  const rejected: Record<string, number> = {};
  if (body.rejected && typeof body.rejected === 'object') {
    for (const [k, v] of Object.entries(body.rejected as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v)) rejected[k] = v;
    }
  }
  const pdf = (body.pdf ?? null) as Record<string, unknown> | null;
  const count = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
  const pagesTotal = count(pdf?.pagesTotal);
  const pagesScanned = count(pdf?.pagesScanned);
  return {
    images,
    rejected,
    candidates: typeof body.candidates === 'number' ? body.candidates : images.length,
    ...(pagesTotal !== null && pagesScanned !== null
      ? {
          pdf: {
            pagesTotal,
            pagesScanned,
            ...(pdf?.countCut === true ? { countCut: true as const } : {}),
          },
        }
      : {}),
  };
}

/** What a grid read gives: the sheets. */
export type ParserGrid = { sheets: import('./sheet-to-grid').ParsedSheet[] };

/** Workbook (.xlsx/.xlsm/.xls/.xlsb) → grids. A Microsoft Project plan and
 *  a DWF plot set are the packages `plan-mspdi` and `plot-dwf` (the job
 *  `pipelineRun`), not this job. Throws a ParserError. */
export async function parserGrid(bytes: Buffer, ext: string): Promise<ParserGrid> {
  const body = jsonOf(await exchange('grid', bytes, { ext }, PARSER_ANSWER_MAX_BYTES));
  return {
    sheets: Array.isArray(body.sheets)
      ? (body.sheets as import('./sheet-to-grid').ParsedSheet[])
      : [],
  };
}

// ── packaged pipelines ──────────────────────────────────────────────────────

/** What one step of a packaged pipeline gave: its result, checked again
 *  here (checkStepResult), and the bytes of the pictures its write call
 *  names, by file name. */
export type ParserPipelineStep = {
  result: import('./pipelines/contract').PipelineStepResult;
  pictures: ReadonlyMap<string, Buffer>;
  /** The file the step's spilled rows were written to (`rowsTo`), when
   *  its write names some. The caller removes it. */
  rows?: string;
};

/**
 * One step of a packaged pipeline (the parser job `pipelineRun`), named
 * by its id (and for an own pipeline its version, or `draft`, the word of a
 * test's draft folder). `body`: the file's bytes, or the tabs input of an `after`
 * pipeline. A failure is counted against the pipeline at its version and
 * the file the request names, or the body when it names none (an `after`
 * pipeline): parserFailureKey, `pipelineRun:<id>@<version>:<sha256>`. So a
 * Reader's job on the router's page facts, a new body on every read, counts
 * on its file as the job on the file's bytes does. A result that fails the
 * check is `failed`. Throws a ParserError.
 *
 * `rowsTo`: with `request.spill`, the file a step's spilled rows are
 * written to (the write's `spilled`; the caller removes it). A run without
 * it takes no rows file.
 */
export async function parserPipelineRun(
  body: Buffer,
  pipeline: Pick<import('./pipelines/contract').PipelineManifest, 'id' | 'version'> & {
    source?: import('./pipelines/contract').PipelineSource;
    draft?: string;
  },
  request: import('./pipelines/contract').PipelineStepRequest,
  rowsTo?: string,
): Promise<ParserPipelineStep> {
  const { id, version } = pipeline;
  // An own pipeline is read from the parser's mount by its id and version,
  // a test's draft by its id and the word of its folder (docs/pipelines.md,
  // "Own pipelines"). A built-in sends its id only, as before.
  const named =
    pipeline.draft !== undefined
      ? { id, draft: pipeline.draft, request }
      : pipeline.source === 'own'
        ? { id, version, request }
        : { id, request };
  const sent = await exchange(
    'pipelineRun',
    body,
    named,
    PARSER_ANSWER_MAX_BYTES,
    // A window counts on its own (its first page), so one bad window
    // never makes the next one terminal.
    request.pageFrom !== undefined ? `${id}@${version}#p${request.pageFrom}` : `${id}@${version}`,
    request.file?.sha256,
    request.spill === true ? rowsTo : undefined,
  );
  try {
    return await pipelineStepOf(sent);
  } catch (err) {
    if (sent.rows) await rm(sent.rows, { force: true }).catch(() => {});
    throw err;
  }
}

/** The checked step of a `pipelineRun` answer, its pictures, and the file
 *  of its spilled rows only for a write that names them. */
async function pipelineStepOf(sent: Answer): Promise<ParserPipelineStep> {
  const answer = jsonOf(sent);
  const { checkStepResult } = await import('./pipelines/step-check');
  const checked = checkStepResult(answer.result);
  if (!checked.ok) {
    throw new ParserError('failed', `the step's result was refused: ${checked.why}`, {
      retryable: false,
      terminal: false,
    });
  }
  // A Map, so no file name is a key of an object's prototype.
  const pictures = new Map<string, Buffer>();
  for (const raw of Array.isArray(answer.pictures) ? answer.pictures : []) {
    const o = (raw ?? {}) as Record<string, unknown>;
    if (typeof o.file === 'string' && typeof o.bytes_base64 === 'string') {
      pictures.set(o.file, Buffer.from(o.bytes_base64, 'base64'));
    }
  }
  const { writeSpills } = await import('./pipelines/contract');
  const spills = writeSpills(checked.result.calls);
  if (spills !== (sent.rows !== undefined)) {
    throw new ParserError('failed', "the step's spilled rows and its write do not match", {
      retryable: false,
      terminal: false,
    });
  }
  return { result: checked.result, pictures, ...(sent.rows ? { rows: sent.rows } : {}) };
}

// ── PDF ─────────────────────────────────────────────────────────────────────

/** PDF → page images for OCR, at most `maxPages`, PNG (JPEG for a page
 *  whose PNG would be very large: `mime`). Throws a ParserError; a
 *  password-protected PDF is `failed` with "password" in the message. */
export async function parserRasterizePdf(
  bytes: Buffer,
  opts: { maxPages: number },
): Promise<Array<{ pageNumber: number; png: Buffer; mime: 'image/png' | 'image/jpeg' }>> {
  const body = jsonOf(
    await exchange('pdfRasterize', bytes, { maxPages: opts.maxPages }, PARSER_ANSWER_MAX_BYTES),
  );
  const out: Array<{ pageNumber: number; png: Buffer; mime: 'image/png' | 'image/jpeg' }> = [];
  for (const raw of Array.isArray(body.pages) ? body.pages : []) {
    const o = raw as Record<string, unknown>;
    if (typeof o.pageNumber !== 'number' || typeof o.png_base64 !== 'string') continue;
    out.push({
      pageNumber: o.pageNumber,
      png: Buffer.from(o.png_base64, 'base64'),
      mime: o.mime === 'image/jpeg' ? 'image/jpeg' : 'image/png',
    });
  }
  return out;
}

/** One page window of a PDF (docs/pipelines.md, "Page windows"). */
export type PdfWindow = {
  bytes: Buffer;
  /** The pages of the original file the window holds, 1-based, both in. */
  pageFrom: number;
  pageTo: number;
  /** The pages of the original file. */
  pagesTotal: number;
  /** A one-page window asked with `fitMb` that was past it, or held an
   *  image past the pixel limit: drawn again under both at this many dots
   *  an inch (server/parser/src/pdf-split.ts `fitPage`), from a cut of
   *  `fromBytes` bytes. */
  drawnDpi?: number;
  fromBytes?: number;
};

/**
 * One page window of a PDF, cut by qpdf in the parser (the job
 * `pdfSplit`): the pages from `from` on, at most `pages` of them and at
 * most `mb` MB (a single page past `mb` is a window of its own). Any size
 * the parser takes: qpdf decodes no page. Counted per window (the failure
 * ledger's part is the window's first page), so one bad window never makes
 * the next one terminal. With `fitMb`, a one-page window past it, or that
 * holds an image past the rasterizer's pixel limit, is drawn again under
 * both (a large scanned drawing for the Scan reader: `drawnDpi` says so).
 * Throws a ParserError.
 */
export async function parserPdfSplit(
  bytes: Buffer,
  opts: {
    from: number;
    pages: number;
    mb: number;
    fitMb?: number;
    sha256?: string;
  },
): Promise<PdfWindow> {
  const answer = await exchange(
    'pdfSplit',
    bytes,
    {
      from: opts.from,
      pages: opts.pages,
      mb: opts.mb,
      ...(opts.fitMb !== undefined ? { fitMb: opts.fitMb } : {}),
    },
    // A window is never more than the file sent: a single page past the
    // answer cap (a huge scan) is still taken (server/parser/src/answer.ts).
    Math.max(PARSER_ANSWER_MAX_BYTES, bytes.length),
    `from-${opts.from}`,
    opts.sha256,
  );
  const meta = metaOf(answer);
  const whole = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 1 ? v : 0);
  const pageFrom = whole(meta.pageFrom);
  const pageTo = whole(meta.pageTo);
  const pagesTotal = whole(meta.pagesTotal);
  if (
    pageFrom !== opts.from ||
    pageTo < pageFrom ||
    pagesTotal < pageTo ||
    answer.body.length === 0
  ) {
    throw new ParserError('failed', 'the parser cut a window that is not the one asked for', {
      retryable: false,
      terminal: false,
    });
  }
  const drawnDpi = typeof meta.drawnDpi === 'number' && meta.drawnDpi > 0 ? meta.drawnDpi : null;
  return {
    bytes: answer.body,
    pageFrom,
    pageTo,
    pagesTotal,
    ...(drawnDpi !== null ? { drawnDpi, fromBytes: whole(meta.fromBytes) } : {}),
  };
}

/** A PDF's page count, or null when it cannot be read. */
export async function parserPdfPageCount(bytes: Buffer): Promise<number | null> {
  const body = jsonOf(await exchange('pdfInfo', bytes, {}, 64 * 1024));
  return typeof body.pages === 'number' ? body.pages : null;
}

const isBox = (v: unknown): v is [number, number, number, number] =>
  Array.isArray(v) &&
  v.length === 4 &&
  v.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1);

/**
 * The text of a PDF's scan pages, cut into numbered pieces and packed into
 * a few pictures for a vision model (./pdf-sketch.ts), with no model. One
 * entry for each page asked for, in that order; a page with no pieces says
 * why in its status. Throws a ParserError. What a vision model will be
 * shown is checked here: a page's entry that is not the agreed shape (a
 * piece that names no picture of its page, too many pictures or pieces) is
 * `refused`, never half taken. One batch: at most SKETCH_BATCH_PAGES pages
 * (the parser job's own cap); the caller cuts a file batch by batch.
 */
export async function parserPdfPieces(
  bytes: Buffer,
  pages: readonly number[],
): Promise<SketchPagePieces[]> {
  const asked = pages.slice(0, SKETCH_BATCH_PAGES);
  const body = jsonOf(
    // Counted a batch: a batch that fails twice never stops the others.
    await exchange(
      'pdfPieces',
      bytes,
      { pages: asked },
      PARSER_ANSWER_MAX_BYTES,
      `p${asked[0] ?? 0}`,
    ),
  );
  const got = new Map<number, Record<string, unknown>>();
  for (const raw of Array.isArray(body.pages) ? body.pages : []) {
    const o = raw as Record<string, unknown> | null;
    if (o && typeof o.page === 'number') got.set(o.page, o);
  }
  return asked.map((page): SketchPagePieces => {
    const none = (status: SketchPagePieces['status']): SketchPagePieces => ({
      page,
      status,
      dpi: 0,
      pieces: [],
      notSent: [],
      pictures: [],
    });
    const o = got.get(page);
    if (!o) return none('no_picture');
    if (o.status !== 'ok') {
      return none(o.status === 'refused' || o.status === 'over_budget' ? o.status : 'no_picture');
    }
    const pictures = (Array.isArray(o.pictures) ? o.pictures : []).map((p) =>
      typeof p === 'string' ? Buffer.from(p, 'base64') : null,
    );
    const pieces = Array.isArray(o.pieces) ? (o.pieces as Record<string, unknown>[]) : null;
    const notSent = Array.isArray(o.notSent) ? o.notSent : null;
    if (
      !pieces ||
      !notSent ||
      pictures.length > SKETCH_MAX_PICTURES ||
      pictures.some((p) => !p || p.length === 0) ||
      pieces.length > SKETCH_MAX_PIECES ||
      !notSent.every(isBox) ||
      !pieces.every(
        (p) =>
          p &&
          isBox(p.box) &&
          Number.isInteger(p.picture) &&
          (p.picture as number) >= 0 &&
          (p.picture as number) < pictures.length,
      )
    ) {
      return none('refused');
    }
    return {
      page,
      status: 'ok',
      dpi: typeof o.dpi === 'number' && Number.isFinite(o.dpi) ? o.dpi : 0,
      pieces: pieces.map((p): SketchPiece => ({
        box: p.box as SketchPiece['box'],
        picture: p.picture as number,
        scale: typeof p.scale === 'number' && p.scale > 0 && p.scale <= 1 ? p.scale : 1,
      })),
      notSent: notSent as SketchPagePieces['notSent'],
      pictures: pictures as Buffer[],
    };
  });
}

/**
 * A PDF as a drawing, with no model: every page's facts, a kind a page and
 * one kind for the file (./pdf-drawing.ts, read in the parser). Throws a
 * ParserError; an answer that is not the agreed shape is `failed`, never a
 * half-read kind.
 *
 * `titleBlock`: the box in force (titleBlockOf the reader's options). A
 * side of it goes to the parser only when it is not the default, so a box
 * with the defaults sends `{}`, as before there were options, and an older
 * parser during a roll is never asked what it does not know.
 */
export async function parserPdfDrawing(
  bytes: Buffer,
  titleBlock: TitleBlockMm = TITLE_BLOCK_MM,
): Promise<PdfDrawing> {
  const opts = {
    ...(titleBlock.width !== TITLE_BLOCK_MM.width
      ? { title_block_width_mm: titleBlock.width }
      : {}),
    ...(titleBlock.height !== TITLE_BLOCK_MM.height
      ? { title_block_height_mm: titleBlock.height }
      : {}),
  };
  const body = jsonOf(await exchange('pdfDrawing', bytes, opts, PARSER_ANSWER_MAX_BYTES));
  const pages = body.pages;
  if (
    typeof body.numPages !== 'number' ||
    !(PDF_KINDS as readonly unknown[]).includes(body.kind) ||
    !Array.isArray(pages) ||
    !pages.every(
      (p) =>
        p &&
        typeof p === 'object' &&
        typeof (p as { page?: unknown }).page === 'number' &&
        (PAGE_KINDS as readonly unknown[]).includes((p as { kind?: unknown }).kind),
    )
  ) {
    // As an answer that is not JSON (jsonOf).
    throw new ParserError('failed', 'the parser answered a PDF drawing read in an unknown shape', {
      retryable: false,
      terminal: false,
    });
  }
  return {
    numPages: body.numPages,
    pageCountMayBeShort: body.pageCountMayBeShort === true,
    kind: body.kind as PdfKind,
    pages: pages as PdfDrawingPage[],
    sample: typeof body.sample === 'string' ? body.sample : '',
    allRead: body.allRead === true,
    largeImageNotRead: body.largeImageNotRead === true,
  };
}

/** A password-protected PDF's text with one candidate password. The
 *  password travels in the request body to the parser on the internal
 *  network, never in a header or a log. */
export async function parserPdfUnlock(bytes: Buffer, password: string): Promise<PdfPasswordResult> {
  const body = jsonOf(await exchange('pdfUnlock', bytes, { password }, PARSER_ANSWER_MAX_BYTES));
  if (body.ok === true && typeof body.text === 'string') {
    return {
      ok: true,
      text: body.text,
      numPages: typeof body.numPages === 'number' ? body.numPages : 0,
    };
  }
  const reason = body.reason === 'password' || body.reason === 'no_text' ? body.reason : 'error';
  return {
    ok: false,
    reason,
    ...(typeof body.message === 'string' ? { message: body.message } : {}),
  };
}

// ── images ──────────────────────────────────────────────────────────────────

/** Image → a JPEG (or a WebP: `format`) of at most `maxDim` on the long
 *  edge, or null when the image cannot be decoded (the caller shows the
 *  type icon). A parser from before `format` answers a JPEG: a reader of
 *  the bytes tells them apart by their magic (imageTypeOf, ./thumbnail.ts). */
export async function parserThumbnail(
  bytes: Buffer,
  mimeType: string,
  maxDim: number,
  format: 'jpeg' | 'webp' = 'jpeg',
): Promise<Buffer | null> {
  try {
    const answer = await exchange(
      'thumbnail',
      bytes,
      { mimeType, maxDim, ...(format === 'webp' ? { format } : {}) },
      16 * 1024 * 1024,
    );
    return answer.body.length > 0 ? answer.body : null;
  } catch (err) {
    if (isParserError(err) && (err.code === 'failed' || err.code === 'unsupported')) return null;
    throw err;
  }
}

/** Image → bytes a vision model reads: HEIC/HEIF converted to JPEG, other
 *  formats passed back as they are (never sent). */
export async function parserImageForVision(
  bytes: Buffer,
  mimeType: string,
): Promise<{ bytes: Buffer; mimeType: string }> {
  const answer = await exchange('visionImage', bytes, { mimeType }, 64 * 1024 * 1024);
  const meta = metaOf(answer);
  return {
    bytes: answer.body,
    mimeType: typeof meta.mimeType === 'string' ? meta.mimeType : 'image/jpeg',
  };
}

// ── audio ───────────────────────────────────────────────────────────────────

/** Audio out of an uploaded video (or audio) file, as mp3, with its
 *  duration. Refused past `maxDurationSeconds` (`too_large`) before any
 *  transcode, and past `maxAudioBytes` after it. */
export async function parserExtractAudio(
  video: Buffer,
  opts: { maxDurationSeconds: number; maxAudioBytes: number },
): Promise<ParserResult<{ bytes: Buffer; durationSeconds: number | null }>> {
  return asResult(async () => {
    const answer = await exchange(
      'extractAudio',
      video,
      { maxDurationSeconds: opts.maxDurationSeconds, maxAudioBytes: opts.maxAudioBytes },
      opts.maxAudioBytes + 1024,
    );
    const meta = metaOf(answer);
    return {
      bytes: answer.body,
      durationSeconds:
        typeof meta.durationSeconds === 'number' && Number.isFinite(meta.durationSeconds)
          ? meta.durationSeconds
          : null,
    };
  });
}

// ── health ──────────────────────────────────────────────────────────────────

export type ParserHealth = {
  up: boolean;
  /** Reader and tool versions the parser reports (bun, anydoc, python,
   *  ezdxf, ezdwf, ezdwg, ezdwg_reader, ffmpeg); empty when down. */
  versions: Record<string, string>;
  /** Jobs running and waiting right now. */
  running: number | null;
  queued: number | null;
};

/** GET /healthz, with this process's token. Never throws. Up means the
 *  parser answers AND takes this process's token: a parser that wants a
 *  token this process lacks or has wrong (every job refused), or that
 *  asks none though this process has one (a parser not recreated with the
 *  token), is reported down. */
export async function parserHealth(timeoutMs: number): Promise<ParserHealth> {
  const down: ParserHealth = { up: false, versions: {}, running: null, queued: null };
  try {
    const cfg = config();
    const res = await fetch(`${cfg.url}/healthz`, {
      signal: timeoutSignal(timeoutMs),
      ...(cfg.token ? { headers: { authorization: `Bearer ${cfg.token}` } } : {}),
    });
    if (!res.ok) return down;
    const body = (await res.json()) as Record<string, unknown>;
    const versions: Record<string, string> = {};
    if (body.versions && typeof body.versions === 'object') {
      for (const [k, v] of Object.entries(body.versions as Record<string, unknown>)) {
        if (typeof v === 'string' && v) versions[k] = v;
      }
    }
    // A parser from before these fields says neither: taken as it was.
    const tokenOk = body.authorized !== false && !(cfg.token && body.auth === 'none');
    return {
      up: body.ok === true && tokenOk,
      versions,
      running: typeof body.running === 'number' ? body.running : null,
      queued: typeof body.queued === 'number' ? body.queued : null,
    };
  } catch {
    return down;
  }
}
