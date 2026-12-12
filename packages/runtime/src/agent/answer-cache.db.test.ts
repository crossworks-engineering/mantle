/**
 * The answer cache at the worker gateway (@mantle/db answer-cache.ts;
 * docs/provider-http.md, "Kept answers"), on a real, migrated Postgres, with
 * a made-up worker and adapter (no provider):
 *  - a kept answer is taken with no paid call; outside the cache's scope
 *    nothing is kept or taken;
 *  - every paid answer is kept; one the caller does not accept (no text by
 *    default) is taken only by a wait's try again of the chain that kept it
 *    (kept since its `from`), and a fresh job asks again and its answer
 *    takes the row; a new chain's try again asks again too;
 *  - a call with the cache off (the extractor's canvas pass) keeps nothing;
 *  - a kept string is well-formed (no NUL, no lone surrogate); each keep
 *    that fails is logged and marks the scope (answerKeepFailed);
 *  - the cache is per node: another node with the same bytes pays once for
 *    its own, a scope with no node uses no cache, and deleting the file
 *    removes its kept answers (the cascade of 0392);
 *  - a person's read again takes only answers kept after it, and its own
 *    try again then takes the answer it paid for;
 *  - a scanned figure page across tries pays its Scan reader read once and
 *    its vision call once, and waits in turn (the Scan reader's, then the
 *    vision call's) never pay twice.
 *   MANTLE_TEST_DATABASE_URL=postgres://… pnpm test packages/runtime/src/agent/answer-cache.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

/** The made-up provider: the answers of each page's Scan reader read and
 *  of the vision call, in turn (`wait`: its "not now"). */
const h = vi.hoisted(() => ({
  scan: new Map<string, ('read' | 'figure' | 'wait' | 'empty')[]>(),
  vision: [] as ('read' | 'wait')[],
  /** The vision call's answer text (null: the pump curve). */
  visionText: null as string | null,
  scanCalls: [] as string[],
  visionCalls: 0,
}));

const ROWS = Array.from({ length: 12 }, (_, i) => `ROW ${i} | VALVE | 2-${i} | ASTM A105`).join(
  '\n',
);

vi.mock('@mantle/db', async (orig) => ({
  ...(await orig<typeof import('@mantle/db')>()),
  bumpWorkerUsage: vi.fn(async () => {}),
}));
vi.mock('@mantle/api-keys', () => ({
  getApiKeyById: vi.fn(),
  resolveDefaultWorker: vi.fn(async (_owner: string, kind: string) => ({
    ok: true,
    worker: {
      id: 'w-1',
      slug: kind,
      provider: 'made-up',
      model: `made-up-${kind}`,
      params: {},
    },
    credential: { apiKey: 'k' },
  })),
}));
vi.mock('@mantle/voice', () => ({
  DEFAULT_VISION_DESCRIBE_PROMPT: 'describe',
  getVisionAdapter: () => ({
    adapterName: 'made-up',
    // One method for both workers, as the real adapter: the Scan reader's
    // read is told by its user text, and its page by the picture's bytes.
    extract: async (bytes: Buffer, opts: { prompt?: string }) => {
      if (opts.prompt === 'Transcribe this page.') {
        const page = bytes.toString();
        h.scanCalls.push(page);
        const next = h.scan.get(page)?.shift() ?? 'read';
        if (next === 'wait') throw Object.assign(new Error('failed: 429'), { status: 429 });
        // A 200 with no content.
        if (next === 'empty') return { text: '', model: 'm', finishReason: 'stop', tokensOut: 0 };
        return {
          text: next === 'figure' ? 'FIG 1\n[figures: 1]' : `${ROWS}\n${page}\n[figures: 0]`,
          model: 'm',
          finishReason: 'stop',
          tokensIn: 3000,
          tokensOut: 900,
          reportedCostUsd: 0.002,
        };
      }
      h.visionCalls += 1;
      const next = h.vision.shift() ?? 'read';
      if (next === 'wait') throw Object.assign(new Error('vision failed: 503'), { status: 503 });
      return {
        text: h.visionText ?? 'A pump curve, flow against head.',
        tokensIn: 900,
        tokensOut: 20,
      };
    },
  }),
}));
vi.mock('@mantle/files', async (orig) => ({
  ...(await orig<typeof import('@mantle/files')>()),
  transcodeImageForVision: async (bytes: Buffer, mimeType: string) => ({ bytes, mimeType }),
}));

describe.skipIf(!URL)('the answer cache at the worker gateway', () => {
  let m: typeof import('@mantle/db');
  let cache: typeof import('@mantle/db/answer-cache');
  let reader: typeof import('./scan-reader');
  let attachments: typeof import('./attachments');
  let scan: typeof import('./scan-pdf');
  type Admin = Parameters<(typeof import('@mantle/db'))['ensureViewerRoles']>[0];
  let admin: Admin;
  let since0 = new Date();
  /** A file of its own each test: its pages are keys of their own. */
  let sha = '';
  /** The node of the file each test (the cache is per node). */
  let node = '';
  let owner = '';
  const newNode = async (): Promise<string> => {
    const id = randomUUID();
    const name = `answer-cache-${id}.pdf`;
    await admin`insert into nodes (id, owner_id, type, title, path, data)
      values (${id}, ${owner}, 'file', ${name}, 'files', jsonb_build_object('filename', ${name}::text))`;
    return id;
  };

  const asSystem = <T>(fn: () => Promise<T>) => m.runAsSystem('test:answer-cache', fn);
  const dbNow = async () => new Date((await admin<{ t: string }[]>`select now()::text as t`)[0]!.t);

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    m = await import('@mantle/db');
    cache = await import('@mantle/db/answer-cache');
    reader = await import('./scan-reader');
    attachments = await import('./attachments');
    scan = await import('./scan-pdf');
    admin = (m.systemDb as unknown as { $client: Admin }).$client;
    owner = await (await import('@mantle/db/test-support')).ensureTestAnchor(admin);
    since0 = await dbNow();
  }, 60_000);

  afterAll(async () => {
    if (admin) {
      await admin`delete from ai_answer_cache where created_at >= ${since0.toISOString()}::timestamptz`;
      await admin`delete from nodes where owner_id = ${owner}::uuid
        and title like 'answer-cache-%.pdf'`;
    }
    await m?.closeDb();
  });

  beforeEach(async () => {
    h.scan.clear();
    h.vision = [];
    h.scanCalls = [];
    h.visionCalls = 0;
    h.visionText = null;
    sha = randomUUID().replace(/-/g, '').padEnd(64, '0');
    node = await newNode();
  });

  const readPage = (input: string) =>
    reader.runScanReader({
      ownerId: 'o-1',
      picture: async () => ({ bytes: Buffer.from('page 1'), mimeType: 'image/png' }),
      input,
    });

  it('a kept answer is taken with no paid call; outside the scope nothing is kept or taken', async () => {
    const input = `${sha}#page-1`;
    const first = await asSystem(() => cache.withAnswerCache(() => readPage(input), null, node));
    const again = await asSystem(() => cache.withAnswerCache(() => readPage(input), null, node));
    expect(h.scanCalls).toEqual(['page 1']);
    expect(again).toEqual(first);
    expect(again.costUsd).toBe(0.002);
    // A vision answer too, by its prompt and its bytes.
    const ask = () =>
      attachments.runVisionWorker({
        ownerId: 'o-1',
        bytes: Buffer.from(sha),
        mimeType: 'image/png',
        prompt: 'what is it?',
      });
    const v1 = await asSystem(() => cache.withAnswerCache(ask, null, node));
    const v2 = await asSystem(() => cache.withAnswerCache(ask, null, node));
    expect(h.visionCalls).toBe(1);
    expect(v2).toEqual(v1);
    // Another prompt is another ask.
    await asSystem(() =>
      cache.withAnswerCache(
        () =>
          attachments.runVisionWorker({
            ownerId: 'o-1',
            bytes: Buffer.from(sha),
            mimeType: 'image/png',
            prompt: 'how many?',
          }),
        null,
        node,
      ),
    );
    expect(h.visionCalls).toBe(2);
    // No scope (a chat turn): paid each time, nothing kept.
    const fresh = `${sha}#page-9`;
    await asSystem(() => readPage(fresh));
    await asSystem(() => readPage(fresh));
    expect(h.scanCalls).toEqual(['page 1', 'page 1', 'page 1']);
    const key = cache.answerKey('scan_reader', [
      'made-up',
      'made-up-scan_reader',
      reader.SCAN_READ_KIND,
      fresh,
    ]);
    expect(await admin`select 1 from ai_answer_cache where key = ${key}`).toHaveLength(0);
  });

  it("a person's read again takes only answers kept after it; its own try again takes what it paid for", async () => {
    const input = `${sha}#page-1`;
    await asSystem(() => cache.withAnswerCache(() => readPage(input), null, node));
    expect(h.scanCalls).toHaveLength(1);
    // The stamp file_reindex writes, read back as the extractor reads it.
    const { sql } = await import('drizzle-orm');
    const [row] = (await asSystem(() =>
      m.db.execute(sql`select ${cache.readAgainStampSql()} as data`),
    )) as unknown as { data: Record<string, unknown> }[];
    const since = cache.readAgainOf(row!.data);
    expect(since).not.toBeNull();
    expect(Math.abs(since!.getTime() - (await dbNow()).getTime())).toBeLessThan(5_000);
    // The read again pays once, then its try again pays nothing.
    await asSystem(() => cache.withAnswerCache(() => readPage(input), since, node));
    expect(h.scanCalls).toHaveLength(2);
    await asSystem(() => cache.withAnswerCache(() => readPage(input), since, node));
    expect(h.scanCalls).toHaveLength(2);
    expect(cache.readAgainOf({})).toBeNull();
    expect(cache.readAgainOf({ read_again: 'x' })).toBeNull();
  });

  it('per node: a try again of the node pays once, another node with the same bytes pays once, no node no cache', async () => {
    const input = `${sha}#page-1`;
    await asSystem(() => cache.withAnswerCache(() => readPage(input), null, node));
    await asSystem(() => cache.withAnswerCache(() => readPage(input), null, node));
    expect(h.scanCalls).toHaveLength(1);
    const other = await newNode();
    await asSystem(() => cache.withAnswerCache(() => readPage(input), null, other));
    await asSystem(() => cache.withAnswerCache(() => readPage(input), null, other));
    expect(h.scanCalls).toHaveLength(2);
    // A scope with no node: paid each time, nothing kept.
    await asSystem(() => cache.withAnswerCache(() => readPage(`${sha}#page-2`), null, null));
    await asSystem(() => cache.withAnswerCache(() => readPage(`${sha}#page-2`), null, null));
    expect(h.scanCalls).toHaveLength(4);
    const rows = await admin<{ node_id: string }[]>`select node_id::text from ai_answer_cache
      where node_id in (${node}::uuid, ${other}::uuid) order by created_at`;
    expect(rows.map((r) => r.node_id)).toEqual([node, other]);
  });

  it('a fresh job takes only an answer the caller accepts: an empty one and a refused one are asked again', async () => {
    const ask = (prompt: string, accept?: (text: string) => boolean) => () =>
      attachments.runVisionWorker({
        ownerId: 'o-1',
        bytes: Buffer.from(sha),
        mimeType: 'image/png',
        prompt,
        ...(accept ? { accept } : {}),
      });
    // No text (the default): not kept, so a try again asks again.
    h.visionText = '';
    await asSystem(() => cache.withAnswerCache(ask('empty?'), null, node));
    await asSystem(() => cache.withAnswerCache(ask('empty?'), null, node));
    expect(h.visionCalls).toBe(2);
    // Text the caller cannot use (no JSON): not kept either.
    h.visionText = 'I cannot read this sheet.';
    const json = (text: string) => text.startsWith('{');
    await asSystem(() => cache.withAnswerCache(ask('json?', json), null, node));
    await asSystem(() => cache.withAnswerCache(ask('json?', json), null, node));
    expect(h.visionCalls).toBe(4);
    // An answer it accepts: kept, paid once.
    h.visionText = '{"Line number":"6-P-101"}';
    await asSystem(() => cache.withAnswerCache(ask('json?', json), null, node));
    await asSystem(() => cache.withAnswerCache(ask('json?', json), null, node));
    expect(h.visionCalls).toBe(5);
  });

  it("an answer not accepted is kept: a wait's try again takes it unpaid, a fresh job asks again", async () => {
    const ask = () =>
      attachments.runVisionWorker({
        ownerId: 'o-1',
        bytes: Buffer.from(sha),
        mimeType: 'image/png',
        prompt: 'figure?',
      });
    const fresh = () => asSystem(() => cache.withAnswerCache(ask, null, node));
    // The chain's first try begins (the queue reads it once).
    const from = await asSystem(() => cache.answerCacheNow());
    expect(from).toBeInstanceOf(Date);
    // The extractor's scope inside the queue's takes its chain's `from`.
    const retry = () =>
      asSystem(() =>
        cache.withAnswerCache(() => cache.withAnswerCache(ask, null, node), null, node, { from }),
      );
    h.visionText = '';
    const first = await fresh();
    expect(first).toMatchObject({ ran: true, text: '', note: 'Vision worker returned no text.' });
    expect(h.visionCalls).toBe(1);
    // A wait's try again: the same answer as the first try, no call.
    expect(await retry()).toEqual(first);
    expect(await retry()).toEqual(first);
    expect(h.visionCalls).toBe(1);
    // A fresh job asks again; its answer, with text, takes the row.
    h.visionText = 'A pump curve.';
    expect(await fresh()).toMatchObject({ text: 'A pump curve.' });
    expect(h.visionCalls).toBe(2);
    expect(await fresh()).toMatchObject({ text: 'A pump curve.' });
    expect(await retry()).toMatchObject({ text: 'A pump curve.' });
    expect(h.visionCalls).toBe(2);
    const rows = await admin<{ accepted: boolean }[]>`select accepted from ai_answer_cache
      where node_id = ${node}::uuid`;
    expect(rows).toEqual([{ accepted: true }]);
  });

  it("a try again takes an answer not accepted only when its own chain kept it, never an older job's", async () => {
    const ask = () =>
      attachments.runVisionWorker({
        ownerId: 'o-1',
        bytes: Buffer.from(sha),
        mimeType: 'image/png',
        prompt: 'chain?',
      });
    const tryAgain = (from: Date | null) =>
      asSystem(() => cache.withAnswerCache(ask, null, node, { from }));
    // An older job pays and keeps an answer it cannot use (no text), a
    // minute before the new chain begins.
    h.visionText = '';
    await asSystem(() => cache.withAnswerCache(ask, null, node));
    expect(h.visionCalls).toBe(1);
    await admin`update ai_answer_cache set created_at = now() - interval '1 minute'
      where node_id = ${node}::uuid`;
    // A new chain begins; its first try waited before this ask. Its try
    // again does not take the older job's answer: it asks again.
    const from = await asSystem(() => cache.answerCacheNow());
    expect(from).toBeInstanceOf(Date);
    expect(await tryAgain(from)).toMatchObject({ ran: true, text: '' });
    expect(h.visionCalls).toBe(2);
    // That answer its own chain kept: the chain's next try again takes it.
    expect(await tryAgain(from)).toMatchObject({ ran: true, text: '' });
    expect(h.visionCalls).toBe(2);
    // A first try (no `from`) takes none not accepted.
    expect(await tryAgain(null)).toMatchObject({ ran: true, text: '' });
    expect(h.visionCalls).toBe(3);
  });

  it('a call with the cache off takes and keeps nothing, in a scope', async () => {
    const ask = () =>
      attachments.runVisionWorker({
        ownerId: 'o-1',
        bytes: Buffer.from(sha),
        mimeType: 'image/png',
        prompt: 'canvas?',
        cache: false,
      });
    await asSystem(() => cache.withAnswerCache(ask, null, node));
    await asSystem(() => cache.withAnswerCache(ask, null, node));
    expect(h.visionCalls).toBe(2);
    const rows = await admin`select 1 from ai_answer_cache where node_id = ${node}::uuid`;
    expect(rows).toHaveLength(0);
  });

  it('a string with a lone surrogate or a NUL is kept well-formed, and taken', async () => {
    const key = cache.answerKey('vision', [sha, 'surrogate']);
    const text = `cut in a pair \ud83d, a NUL ${String.fromCharCode(0)}here, a pair \ud83d\ude00`;
    const got = await asSystem(() =>
      cache.withAnswerCache(
        async () => {
          await cache.keepAnswer('vision', key, { text }, true);
          return { kept: await cache.keptAnswer<{ text: string }>(key) };
        },
        null,
        node,
      ),
    );
    expect(got.kept?.text).toBe('cut in a pair \ufffd, a NUL here, a pair \ud83d\ude00');
  });

  it('each failed keep is logged, and marks its scope and the scope it runs in', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const got = await asSystem(() =>
        cache.withAnswerCache(
          async () => {
            const before = cache.answerKeepFailed();
            // The extractor's own scope inside the queue's: a key the table
            // refuses (its check), twice.
            const inner = await cache.withAnswerCache(
              async () => {
                await cache.keepAnswer('vision', 'not-a-key', { text: 'paid' }, true);
                await cache.keepAnswer('vision', 'not-a-key', { text: 'paid' }, true);
                return cache.answerKeepFailed();
              },
              null,
              node,
            );
            return { before, inner, outer: cache.answerKeepFailed() };
          },
          null,
          node,
        ),
      );
      expect(got).toEqual({ before: false, inner: true, outer: true });
      const logged = error.mock.calls.filter((c) => String(c[0]).includes('[answer-cache]'));
      expect(logged).toHaveLength(2);
      // A new scope (the job's try again) starts unmarked.
      expect(
        await asSystem(() =>
          cache.withAnswerCache(async () => cache.answerKeepFailed(), null, node),
        ),
      ).toBe(false);
    } finally {
      error.mockRestore();
    }
  });

  it('deleting the file removes its kept answers, and only its own', async () => {
    const input = `${sha}#page-1`;
    const other = await newNode();
    await asSystem(() => cache.withAnswerCache(() => readPage(input), null, node));
    await asSystem(() => cache.withAnswerCache(() => readPage(input), null, other));
    const kept = (id: string) =>
      admin<
        { n: number }[]
      >`select count(*)::int as n from ai_answer_cache where node_id = ${id}::uuid`;
    expect((await kept(node))[0]!.n).toBe(1);
    await admin`delete from nodes where id = ${node}::uuid`;
    expect((await kept(node))[0]!.n).toBe(0);
    expect((await kept(other))[0]!.n).toBe(1);
  });

  /** A scanned PDF of `total` pages, each a scanned page, read with the
   *  gateway's own calls (the parser stood in for). */
  const readScan = (total: number, more: Partial<import('./scan-pdf').ScanPdfDeps> = {}) => {
    const deps: Partial<import('./scan-pdf').ScanPdfDeps> = {
      windows: async function* () {
        yield { part: { bytes: Buffer.from('w'), pageFrom: 1, pageTo: total, pagesTotal: total } };
      } as import('./scan-pdf').ScanPdfDeps['windows'],
      marks: async (part) => {
        const out = new Map<number, import('./scan-pdf').PageMark>();
        for (let n = part.pageFrom; n <= part.pageTo; n += 1) {
          out.set(n, { page: n, method: 'vision', why: 'scan', lines: 12, paper: 'A4', text: '' });
        }
        return out;
      },
      cut: async (_part, page) => Buffer.from(`page ${page}`),
      // The picture of a page holds its name, as its cut does.
      draw: async (pdf) => ({ bytes: Buffer.from(pdf.toString()), mimeType: 'image/png' }),
      redraw: async () => null,
      shrink: async () => null,
      check: (async () => null) as import('./scan-pdf').ScanPdfDeps['check'],
      ...more,
    };
    return asSystem(() =>
      cache.withAnswerCache(
        () =>
          scan.readScannedPdf({
            ownerId: 'o-1',
            bytes: Buffer.from('%PDF'),
            sha256: sha,
            filename: 'scan.pdf',
            waitPauses: [],
            deps,
          }),
        null,
        node,
      ),
    );
  };

  it('a figure page across tries pays its Scan reader read once and its vision call once', async () => {
    h.scan.set('page 1', ['figure']);
    h.vision = ['wait'];
    const first = await readScan(2);
    expect(first.wait?.reason).toBe('overloaded');
    expect(first.pages[0]).toMatchObject({ page: 1, method: 'unread', why: 'failed' });
    const again = await readScan(2);
    expect(again.wait).toBeUndefined();
    expect(again.pages[0]).toMatchObject({ page: 1, method: 'vision' });
    expect(again.pages[1]).toMatchObject({ page: 2, method: 'scan_reader' });
    // One Scan reader read a page, in all; the vision call: one refused (no
    // bill), one paid.
    expect(h.scanCalls.sort()).toEqual(['page 1', 'page 2']);
    expect(h.visionCalls).toBe(2);
  });

  it('a page the reader answers empty two times is read badly for good: kept, and not paid again', async () => {
    h.scan.set('page 2', ['empty', 'empty']);
    const first = await readScan(3);
    expect(first.pages.map((p) => [p.method, p.why])).toEqual([
      ['scan_reader', undefined],
      ['unread', 'bad_read'],
      ['scan_reader', undefined],
    ]);
    expect(first.pages.map(scan.scanPageFinal)).toEqual([true, true, true]);
    // Two calls for the empty page, one for each other page.
    expect(h.scanCalls.sort()).toEqual(['page 1', 'page 2', 'page 2', 'page 3']);
    // A read again takes the kept answers, the empty one too: no call.
    const again = await readScan(3);
    expect(again.pages.map((p) => p.why)).toEqual([undefined, 'bad_read', undefined]);
    expect(h.scanCalls).toHaveLength(4);
  });

  it('a parser busy on a draw fails the read; the try again pays for no page twice', async () => {
    const { ParserError } = await import('@mantle/files');
    const busy = new ParserError('busy', 'busy', { retryable: true, terminal: false });
    let busyNow = true;
    const draw: import('./scan-pdf').ScanPdfDeps['draw'] = async (pdf) => {
      if (pdf.toString() === 'page 2' && busyNow) throw busy;
      return { bytes: Buffer.from(pdf.toString()), mimeType: 'image/png' };
    };
    // The job's first try: pages 1 and 3 are read and paid, page 2 has no
    // picture, and the read throws for the queue's retry.
    await expect(readScan(3, { draw })).rejects.toBe(busy);
    expect(h.scanCalls.sort()).toEqual(['page 1', 'page 3']);
    // The retry (no page kept on a node in this test: every page is read
    // again): the two paid answers are taken from the cache, page 2 is paid.
    busyNow = false;
    const again = await readScan(3, { draw });
    expect(again.pages.map((p) => p.method)).toEqual(['scan_reader', 'scan_reader', 'scan_reader']);
    expect(h.scanCalls.sort()).toEqual(['page 1', 'page 2', 'page 3']);
  });

  it('waits in turn never pay twice: the Scan reader waits, then the vision call, then all is read', async () => {
    h.scan.set('page 1', ['figure']);
    h.scan.set('page 2', ['wait']);
    h.vision = ['wait', 'wait'];
    const tries = [];
    for (let i = 0; i < 4; i += 1) {
      const r = await readScan(2);
      tries.push(r.wait?.reason ?? null);
      if (!r.wait) {
        expect(r.pages.map((p) => p.method)).toEqual(['vision', 'scan_reader']);
        break;
      }
    }
    expect(tries.at(-1)).toBeNull();
    // Each page's Scan reader read paid once (page 2's refused call billed
    // nothing); the figure's vision call paid once.
    const paidScans = h.scanCalls.filter((p) => p === 'page 1');
    expect(paidScans).toHaveLength(1);
    expect(h.scanCalls.filter((p) => p === 'page 2')).toHaveLength(2);
    expect(h.visionCalls).toBe(3);
  });
});
