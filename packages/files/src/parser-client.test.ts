/**
 * The parser client's typed failures and the per-job count (./parser-client.ts),
 * against a stub of the parser on a loopback port. What is pinned:
 *  - too_large / timeout / crashed: retryable the first time for the same
 *    bytes in a job, terminal the second, and a terminal job is not sent
 *    again;
 *  - the count is per job: the pictures pass failing never makes the text
 *    read terminal;
 *  - a refusal the parser marks final (a fixed cap) is terminal the first
 *    time;
 *  - failed is neither retryable nor terminal; unavailable (a refused
 *    connection, a wrong token) is retryable and never counted;
 *  - an interactive exchange asks for the head of the parser's queue; only
 *    a chat turn's attachment (uncapped) skips this process's own cap, a
 *    thumbnail takes its turn under it;
 *  - the client's deadline is never shorter than the parser's worst
 *    legitimate time for the job.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  META_HEADER,
  PARSER_ANSWER_DEADLINE_MS,
  PARSER_ERROR_STATUS,
  PARSER_INTERACTIVE_WAIT_MS,
  PARSER_JOB_TIMEOUT_MS,
  PARSER_QUEUE_WAIT_MS,
  PARSER_SPOOL_DEADLINE_MS,
  parserClientTimeoutMs,
  parserJobTimeoutMs,
  parserSlotHoldMaxMs,
  parserSlotHoldMs,
  type ParserErrorCode,
  type ParserJob,
} from './parser-wire';
import {
  ParserError,
  isParserUnavailable,
  parserFailureKey,
  parserHealth,
  parserImages,
  parserPdfDrawing,
  parserPdfSplit,
  parserPipelineRun,
  parserText,
  resetParserFailures,
  withParserScope,
  type ParserFailureCount,
  type ParserFailureLedger,
} from './parser-client';
import { TITLE_BLOCK_MM } from './pdf-rows';
import { withReadCutSink } from './read-cut-sink';
import { PIPELINE_API } from './pipelines/contract';

type Reply =
  | { code: ParserErrorCode; final?: boolean }
  | { text: string; cuts?: Record<string, unknown> }
  | { status: number }
  | { health: Record<string, unknown> }
  | { raw: { body: Buffer; headers: Record<string, string> } };
let reply: Reply = { text: '' };
const hits: string[] = [];
/** The options each request carried, as sent. */
const heads: string[] = [];
const auths: string[] = [];
const priorities: string[] = [];
/** While set, a request to /images is answered only once it resolves. */
let holdImages: Promise<void> | null = null;
let server: Server;
let saved: { url?: string; token?: string };

beforeAll(async () => {
  server = createServer((req, res) => {
    const body: Buffer[] = [];
    req.on('data', (c: Buffer) => body.push(c));
    req.on('end', async () => {
      hits.push(req.url ?? '');
      const optsLength = Number(req.headers['x-parser-opts-length'] ?? 0);
      heads.push(Buffer.concat(body).subarray(0, optsLength).toString('utf8'));
      auths.push(req.headers.authorization ?? '');
      priorities.push(String(req.headers['x-parser-priority'] ?? ''));
      if (req.url === '/images' && holdImages) await holdImages;
      if ('raw' in reply) {
        res.writeHead(200, reply.raw.headers).end(reply.raw.body);
      } else if ('health' in reply) {
        res
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ ok: true, versions: {}, running: 0, queued: 0, ...reply.health }));
      } else if ('status' in reply) {
        res.writeHead(reply.status).end();
      } else if ('code' in reply) {
        res.writeHead(PARSER_ERROR_STATUS[reply.code], { 'content-type': 'application/json' }).end(
          JSON.stringify({
            ok: false,
            error: {
              code: reply.code,
              message: reply.code,
              ...(reply.final ? { final: true } : {}),
            },
          }),
        );
      } else {
        res.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            text: reply.text,
            images: [],
            candidates: 0,
            rejected: 0,
            ...(reply.cuts ? { cuts: reply.cuts } : {}),
          }),
        );
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  saved = { url: process.env.PARSER_URL, token: process.env.PARSER_TOKEN };
  process.env.PARSER_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  delete process.env.PARSER_TOKEN;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (saved.url === undefined) delete process.env.PARSER_URL;
  else process.env.PARSER_URL = saved.url;
  if (saved.token !== undefined) process.env.PARSER_TOKEN = saved.token;
});

let seq = 0;
function doc(): Buffer {
  seq += 1;
  return Buffer.from(`synthetic document ${seq}`);
}

beforeEach(() => {
  resetParserFailures();
  hits.length = 0;
  heads.length = 0;
  auths.length = 0;
  priorities.length = 0;
  holdImages = null;
  reply = { text: '' };
});

async function failure(p: Promise<unknown>): Promise<ParserError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ParserError);
  return err as ParserError;
}

describe('parser client', () => {
  it('reads the text answer', async () => {
    reply = { text: 'hello' };
    expect(await parserText(doc(), 'docx')).toBe('hello');
    expect(hits).toEqual(['/text']);
  });

  it("says the parser's cuts again in the caller's sink, checked first", async () => {
    reply = {
      text: 'rows',
      cuts: {
        sheet_rows: { what: 'rows', read: 5000, total: 12000, limit: 5000 },
        junk: { read: 'x' },
      },
    };
    const { value, cuts } = await withReadCutSink(() => parserText(doc(), 'xlsx'));
    expect(value).toBe('rows');
    expect(cuts).toEqual({ sheet_rows: { what: 'rows', read: 5000, total: 12000, limit: 5000 } });
    // With no sink, the same answer reads as before.
    expect(await parserText(doc(), 'xlsx')).toBe('rows');
  });

  for (const code of ['too_large', 'timeout', 'crashed'] as const) {
    it(`counts ${code}: retryable once, then terminal, then not sent again`, async () => {
      const bytes = doc();
      reply = { code };
      const first = await failure(parserText(bytes, 'docx'));
      expect(first).toMatchObject({ code, retryable: true, terminal: false });
      const second = await failure(parserText(bytes, 'docx'));
      expect(second).toMatchObject({ code, retryable: false, terminal: true });
      const third = await failure(parserText(bytes, 'docx'));
      expect(third).toMatchObject({ code, terminal: true });
      expect(hits).toHaveLength(2);
    });
  }

  it('counts per job: the pictures timing out twice leave the text read open', async () => {
    const bytes = doc();
    reply = { code: 'timeout' };
    await failure(parserImages(bytes, 'pdf', { maxImages: 4 }));
    const pics = await failure(parserImages(bytes, 'pdf', { maxImages: 4 }));
    expect(pics.terminal).toBe(true);
    reply = { text: 'the body' };
    expect(await parserText(bytes, 'pdf')).toBe('the body');
  });

  it('gives other bytes their own count', async () => {
    reply = { code: 'crashed' };
    await failure(parserText(doc(), 'docx'));
    const other = await failure(parserText(doc(), 'docx'));
    expect(other).toMatchObject({ retryable: true, terminal: false });
  });

  it('answers failed as a verdict: neither retried nor terminal', async () => {
    const bytes = doc();
    reply = { code: 'failed' };
    for (let i = 0; i < 3; i++) {
      const err = await failure(parserText(bytes, 'docx'));
      expect(err).toMatchObject({ code: 'failed', retryable: false, terminal: false });
    }
    expect(hits).toHaveLength(3);
  });

  it('reads a 401 (a wrong token) as unavailable, never counted', async () => {
    const bytes = doc();
    reply = { status: 401 };
    for (let i = 0; i < 3; i++) {
      const err = await failure(parserText(bytes, 'docx'));
      expect(err).toMatchObject({ code: 'unavailable', retryable: true, terminal: false });
      expect(isParserUnavailable(err)).toBe(true);
    }
  });

  it('reads a bare 503 (a stand-in or proxy, no envelope) as unavailable', async () => {
    reply = { status: 503 };
    const err = await failure(parserText(doc(), 'docx'));
    expect(err).toMatchObject({ code: 'unavailable', retryable: true, terminal: false });
    expect(err.message).toContain('(parser, HTTP 503)');
  });

  it('reads a refused connection as unavailable', async () => {
    const url = process.env.PARSER_URL;
    // A port nothing listens on: bind one, take its number, close it.
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const port = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    process.env.PARSER_URL = `http://127.0.0.1:${port}`;
    try {
      const err = await failure(parserText(doc(), 'docx'));
      expect(err).toMatchObject({ code: 'unavailable', retryable: true, terminal: false });
    } finally {
      process.env.PARSER_URL = url;
    }
  });

  it('counts a pipeline run against its id at its version: a new version gets its own tries', async () => {
    const kept = new Map<string, ParserFailureCount>();
    const ledger: ParserFailureLedger = {
      get: (key) => Promise.resolve(kept.get(key) ?? null),
      add: (key, code) => {
        const n = (kept.get(key)?.n ?? 0) + 1;
        kept.set(key, { n, code });
        return Promise.resolve(n);
      },
    };
    const bytes = doc();
    reply = { code: 'timeout' };
    const request = { api: PIPELINE_API, step: 1, options: {} };
    for (const version of ['1.0.0', '1.0.0', '1.0.1']) {
      await failure(
        withParserScope({ failures: ledger }, () =>
          parserPipelineRun(bytes, { id: 'made-up', version }, request),
        ),
      );
    }
    const sha = createHash('sha256').update(bytes).digest('hex');
    expect(parserFailureKey('pipelineRun', bytes, 'made-up@1.0.0')).toBe(
      `pipelineRun:made-up@1.0.0:${sha}`,
    );
    // The second failure of 1.0.0 is its last; 1.0.1 starts at one.
    expect(Object.fromEntries(kept)).toEqual({
      [`pipelineRun:made-up@1.0.0:${sha}`]: { n: 2, code: 'timeout' },
      [`pipelineRun:made-up@1.0.1:${sha}`]: { n: 1, code: 'timeout' },
    });
  });

  it('counts a pipeline step on the file it names, not on its body: a new facts body each read still ends terminal', async () => {
    const kept = new Map<string, ParserFailureCount>();
    const ledger: ParserFailureLedger = {
      get: (key) => Promise.resolve(kept.get(key) ?? null),
      add: (key, code) => {
        const n = (kept.get(key)?.n ?? 0) + 1;
        kept.set(key, { n, code });
        return Promise.resolve(n);
      },
    };
    const bytes = doc();
    const sha = createHash('sha256').update(bytes).digest('hex');
    const file = { name: 'file.pdf', ext: 'pdf', size: bytes.length, sha256: sha };
    const request = { api: PIPELINE_API, step: 1, file, options: {} };
    // The Reader's body is the router's facts, a clock value in them: a
    // new body on every read.
    const facts = (ms: number) => Buffer.from(JSON.stringify({ pages: [{ readMs: ms }] }));
    reply = { code: 'timeout' };
    const reader = { id: 'drawing-pdf', version: '1.0.0' };
    const router = { id: 'pdf-router', version: '1.0.0' };
    const first = await failure(
      withParserScope({ failures: ledger }, () => parserPipelineRun(facts(1), reader, request)),
    );
    expect(first).toMatchObject({ retryable: true, terminal: false });
    // The router's job on the same file counts apart, as before.
    const routed = await failure(
      withParserScope({ failures: ledger }, () => parserPipelineRun(bytes, router, request)),
    );
    expect(routed).toMatchObject({ retryable: true, terminal: false });
    const second = await failure(
      withParserScope({ failures: ledger }, () => parserPipelineRun(facts(2), reader, request)),
    );
    expect(second).toMatchObject({ retryable: false, terminal: true });
    expect(Object.fromEntries(kept)).toEqual({
      [`pipelineRun:drawing-pdf@1.0.0:${sha}`]: { n: 2, code: 'timeout' },
      [`pipelineRun:pdf-router@1.0.0:${sha}`]: { n: 1, code: 'timeout' },
    });
    // Terminal: the third is not sent, whatever its body.
    hits.length = 0;
    const third = await failure(
      withParserScope({ failures: ledger }, () => parserPipelineRun(facts(3), reader, request)),
    );
    expect(third).toMatchObject({ terminal: true });
    expect(hits).toEqual([]);
  });

  it("counts in the scope's ledger, not in memory, and a count of two there is never sent", async () => {
    const kept = new Map<string, ParserFailureCount>();
    const ledger: ParserFailureLedger = {
      get: (key) => Promise.resolve(kept.get(key) ?? null),
      add: (key, code) => {
        const n = (kept.get(key)?.n ?? 0) + 1;
        kept.set(key, { n, code });
        return Promise.resolve(n);
      },
    };
    const bytes = doc();
    reply = { code: 'timeout' };
    const first = await failure(
      withParserScope({ failures: ledger }, () => parserText(bytes, 'docx')),
    );
    expect(first).toMatchObject({ retryable: true, terminal: false });
    expect(kept.get(parserFailureKey('text', bytes))).toEqual({ n: 1, code: 'timeout' });
    // Memory knows nothing of it: a call outside the scope counts afresh.
    const outside = await failure(parserText(bytes, 'docx'));
    expect(outside).toMatchObject({ retryable: true, terminal: false });
    // A restart (a fresh process's memory) changes nothing: the ledger says one.
    resetParserFailures();
    const second = await failure(
      withParserScope({ failures: ledger }, () => parserText(bytes, 'docx')),
    );
    expect(second).toMatchObject({ code: 'timeout', retryable: false, terminal: true });
    hits.length = 0;
    const third = await failure(
      withParserScope({ failures: ledger }, () => parserText(bytes, 'docx')),
    );
    expect(third).toMatchObject({ code: 'timeout', terminal: true });
    expect(hits).toEqual([]);
  });

  it('makes a final refusal (a fixed cap) terminal the first time, and never sends it again', async () => {
    const bytes = doc();
    reply = { code: 'too_large', final: true };
    const first = await failure(parserText(bytes, 'docx'));
    expect(first).toMatchObject({ code: 'too_large', retryable: false, terminal: true });
    hits.length = 0;
    const again = await failure(parserText(bytes, 'docx'));
    expect(again).toMatchObject({ code: 'too_large', terminal: true });
    expect(hits).toEqual([]);
  });

  it('gives a too_large that is not final (a full scratch space) its one retry', async () => {
    const bytes = doc();
    reply = { code: 'too_large' };
    const first = await failure(parserText(bytes, 'docx'));
    expect(first).toMatchObject({ code: 'too_large', retryable: true, terminal: false });
    const second = await failure(parserText(bytes, 'docx'));
    expect(second).toMatchObject({ code: 'too_large', retryable: false, terminal: true });
  });

  it('asks for the head of the queue on the interactive path; only an attachment skips this process’s cap', async () => {
    const saved = process.env.PARSER_CLIENT_CONCURRENCY;
    process.env.PARSER_CLIENT_CONCURRENCY = '1';
    let release!: () => void;
    holdImages = new Promise<void>((resolve) => (release = resolve));
    try {
      // A background job holds this process's only slot.
      const background = parserImages(doc(), 'docx', { maxImages: 1 });
      for (let i = 0; i < 100 && !hits.includes('/images'); i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(hits).toContain('/images');
      reply = { text: 'now' };
      // A chat turn's attachment does not queue behind it.
      const text = await withParserScope({ interactive: true, uncapped: true }, () =>
        parserText(doc(), 'docx'),
      );
      expect(text).toBe('now');
      expect(priorities.at(-1)).toBe('interactive');
      expect(priorities[0]).toBe('');
      // A thumbnail (interactive, capped) takes its turn under the cap: it
      // is not sent while the background job holds the only slot.
      const sentBefore = hits.length;
      let thumbDone = false;
      const thumb = withParserScope({ interactive: true }, () => parserText(doc(), 'docx')).then(
        (t) => {
          thumbDone = true;
          return t;
        },
      );
      await new Promise((r) => setTimeout(r, 200));
      expect(thumbDone).toBe(false);
      expect(hits.length).toBe(sentBefore);
      release();
      await background;
      expect(await thumb).toBe('now');
      expect(priorities.at(-1)).toBe('interactive');
    } finally {
      release?.();
      if (saved === undefined) delete process.env.PARSER_CLIENT_CONCURRENCY;
      else process.env.PARSER_CLIENT_CONCURRENCY = saved;
    }
  });

  it('says busy at once on the interactive path, without waiting it out', async () => {
    reply = { code: 'busy' };
    const started = Date.now();
    const err = await failure(
      withParserScope({ interactive: true }, () => parserText(doc(), 'docx')),
    );
    expect(err).toMatchObject({ code: 'busy', retryable: true, terminal: false });
    expect(hits).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(1_500);
  });

  it("health: up only when the parser takes this process's token", async () => {
    reply = { health: { auth: 'token', authorized: true } };
    expect((await parserHealth(2_000)).up).toBe(true);
    reply = { health: { auth: 'token', authorized: false } };
    expect((await parserHealth(2_000)).up).toBe(false);
    // A parser that asks no token while this process has one: not recreated
    // with the token yet.
    process.env.PARSER_TOKEN = 'a-token';
    try {
      reply = { health: { auth: 'none', authorized: true } };
      expect((await parserHealth(2_000)).up).toBe(false);
      reply = { health: { auth: 'token', authorized: true } };
      expect((await parserHealth(2_000)).up).toBe(true);
      expect(auths.at(-1)).toBe('Bearer a-token');
    } finally {
      delete process.env.PARSER_TOKEN;
    }
    // A parser from before these fields: as it says.
    reply = { health: {} };
    expect((await parserHealth(2_000)).up).toBe(true);
  });
});

describe('the deadlines, one rule on both sides', () => {
  it('the client waits at least the parser’s worst legitimate time for every route', () => {
    for (const job of Object.keys(PARSER_JOB_TIMEOUT_MS) as ParserJob[]) {
      const hold =
        PARSER_SPOOL_DEADLINE_MS + PARSER_JOB_TIMEOUT_MS[job] + PARSER_ANSWER_DEADLINE_MS;
      expect(parserSlotHoldMs(job), job).toBeGreaterThan(hold);
      expect(parserClientTimeoutMs(job), job).toBeGreaterThanOrEqual(
        PARSER_QUEUE_WAIT_MS + parserSlotHoldMs(job),
      );
      expect(parserClientTimeoutMs(job, true), job).toBeGreaterThanOrEqual(
        PARSER_INTERACTIVE_WAIT_MS + parserSlotHoldMs(job),
      );
      // The watchdog never fires on a job inside its own deadlines.
      expect(parserSlotHoldMaxMs()).toBeGreaterThanOrEqual(parserSlotHoldMs(job));
    }
  });

  it("a pipeline's own time is the kill of its job, never past 240 s; the client waits the full job's time", () => {
    expect(parserJobTimeoutMs('pipelineRun')).toBe(240_000);
    expect(parserJobTimeoutMs('pipelineRun', 120_000)).toBe(120_000);
    expect(parserJobTimeoutMs('pipelineRun', 600_000)).toBe(240_000);
    expect(parserJobTimeoutMs('pipelineRun', 0)).toBe(240_000);
    // Another job has no time of a pipeline.
    expect(parserJobTimeoutMs('grid', 1_000)).toBe(PARSER_JOB_TIMEOUT_MS.grid);
    // The kill time is kept in one place, the server. The client waits what
    // the 240 s job waits (420 s), for every pipeline: a pipeline with less
    // time is answered `timeout` by the server long before the client gives
    // up, and a roll that changes a `timeMs` cannot make the two differ.
    expect(parserClientTimeoutMs('pipelineRun')).toBe(
      PARSER_QUEUE_WAIT_MS + parserSlotHoldMs('pipelineRun'),
    );
    expect(parserClientTimeoutMs('pipelineRun')).toBe(420_000);
    expect(parserSlotHoldMs('pipelineRun')).toBeGreaterThan(
      PARSER_SPOOL_DEADLINE_MS + parserJobTimeoutMs('pipelineRun') + PARSER_ANSWER_DEADLINE_MS,
    );
  });
});

describe('the title block box on the wire (parserPdfDrawing)', () => {
  it('a box with the defaults sends the options of before, `{}`; a changed side alone is sent', async () => {
    // The stub's answer is not a drawing: only the request is looked at.
    const send = (box?: { width: number; height: number }) =>
      parserPdfDrawing(doc(), box).catch(() => null);
    await send();
    await send({ ...TITLE_BLOCK_MM });
    await send({ width: 250, height: TITLE_BLOCK_MM.height });
    await send({ width: 250, height: 90 });
    expect(hits).toEqual(['/pdf/drawing', '/pdf/drawing', '/pdf/drawing', '/pdf/drawing']);
    expect(heads).toEqual([
      '{}',
      '{}',
      '{"title_block_width_mm":250}',
      '{"title_block_width_mm":250,"title_block_height_mm":90}',
    ]);
  });
});

describe('a pipelineRun answer with spilled rows (ROWS_LENGTH_HEADER)', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'parser-client-rows-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const request = { api: PIPELINE_API, step: 1, options: {}, spill: true };
  const step = (spilled: boolean) => ({
    ok: true,
    result: {
      status: 'ok',
      calls: [
        {
          call: 'tool',
          tool: 'file_tabs_write',
          input: {
            tabs: [{ name: 'S', columns: [{ name: 'A', type: 'text' }], rows: [] }],
            ...(spilled ? { spilled: [{ tab: 0, rows: 2, keep: [0] }] } : {}),
          },
        },
      ],
    },
    pictures: [],
  });
  const answer = (json: unknown, rows: string, declared?: number) => {
    const head = Buffer.from(JSON.stringify(json));
    const body = Buffer.concat([head, Buffer.from(rows)]);
    reply = {
      raw: {
        body,
        headers: {
          'content-type': 'application/json',
          'content-length': String(body.length),
          'x-parser-rows-length': String(declared ?? Buffer.byteLength(rows)),
        },
      },
    };
  };
  const rowsText = '{"tab":0}\n["a"]\n["b"]\n';

  it('the JSON to memory, the rows to the file the caller named', async () => {
    answer(step(true), rowsText);
    const to = path.join(dir, 'a.rows');
    const out = await parserPipelineRun(doc(), { id: 'sheet', version: '1.0.0' }, request, to);
    expect(out.rows).toBe(to);
    expect(readFileSync(to, 'utf8')).toBe(rowsText);
    expect(out.result.status).toBe('ok');
  });

  it('rows nobody asked for: failed, and no file', async () => {
    answer(step(true), rowsText);
    const err = await failure(
      parserPipelineRun(doc(), { id: 'sheet', version: '1.0.0' }, { ...request, spill: false }),
    );
    expect(err.code).toBe('failed');
  });

  it('a write that names no spilled rows, with rows sent: failed, and the file removed', async () => {
    answer(step(false), rowsText);
    const to = path.join(dir, 'b.rows');
    const err = await failure(
      parserPipelineRun(doc(), { id: 'sheet', version: '1.0.0' }, request, to),
    );
    expect(err.code).toBe('failed');
    expect(existsSync(to)).toBe(false);
  });

  it('a rows length past the body: crashed, and the file removed', async () => {
    answer(step(true), rowsText, 10_000);
    const to = path.join(dir, 'c.rows');
    const err = await failure(
      parserPipelineRun(doc(), { id: 'sheet', version: '1.0.0' }, request, to),
    );
    expect(err.code).toBe('crashed');
    expect(existsSync(to)).toBe(false);
  });
});

describe('parserPdfSplit: a one-page cut drawn again to fit (fitMb)', () => {
  const window = (meta: Record<string, unknown>) => {
    const body = Buffer.from('%PDF-1.7 one page');
    reply = {
      raw: {
        body,
        headers: {
          'content-type': 'application/pdf',
          'content-length': String(body.length),
          [META_HEADER]: encodeURIComponent(JSON.stringify(meta)),
        },
      },
    };
  };

  it('sends fitMb only when asked, and says the dpi the page was drawn at', async () => {
    window({ pageFrom: 3, pageTo: 3, pagesTotal: 9, bytes: 17, drawnDpi: 194.4, fromBytes: 31e6 });
    const out = await parserPdfSplit(doc(), { from: 3, pages: 1, mb: 64, fitMb: 10 });
    expect(JSON.parse(heads.at(-1)!)).toMatchObject({ from: 3, pages: 1, mb: 64, fitMb: 10 });
    expect(out).toMatchObject({ pageFrom: 3, pageTo: 3, pagesTotal: 9, drawnDpi: 194.4 });
    expect(out.fromBytes).toBe(31e6);

    window({ pageFrom: 1, pageTo: 4, pagesTotal: 4, bytes: 17 });
    const plain = await parserPdfSplit(doc(), { from: 1, pages: 20, mb: 32 });
    expect(JSON.parse(heads.at(-1)!)).not.toHaveProperty('fitMb');
    expect(JSON.parse(heads.at(-1)!)).not.toHaveProperty('redraw');
    expect(plain).not.toHaveProperty('drawnDpi');
  });

  it('sends redraw only when asked', async () => {
    window({ pageFrom: 1, pageTo: 1, pagesTotal: 1, bytes: 17, drawnDpi: 230.4, fromBytes: 4e6 });
    const out = await parserPdfSplit(doc(), { from: 1, pages: 1, mb: 64, fitMb: 10, redraw: true });
    expect(JSON.parse(heads.at(-1)!)).toMatchObject({ fitMb: 10, redraw: true });
    expect(out).toMatchObject({ drawnDpi: 230.4, fromBytes: 4e6 });
  });
});
