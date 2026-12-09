/**
 * A mixed book's DocLang run through the entry a person uses (DocLang phase
 * 2; docs/pipelines.md, "The DocLang writer"), on a real migrated Postgres
 * and a real files root: `runPipelines` (the Run button and `pipeline_run`:
 * its rights check, skipOf, the notify), then the job the notify starts
 * (`runPipelineJob`). Three stand-ins only: the parser's window cut (the
 * whole made-up PDF is one window), the page pictures (made-up PNGs, the
 * same each run) and the paid ask (counted). The step is the real one, run
 * in this process (inProcessPipelineFetch).
 *
 *  - Run 1 on the live database: one ask a page, the .dclg written, the
 *    database moved to pre-doclang/.
 *  - Run 2: the same entry queues the DocLang Agent on the PDF whose
 *    database is the kept copy (skipOf, fileDbOf); its job asks 0 times and
 *    makes no new version. Any other Agent of a PDF skips it (`no-database`).
 *   MANTLE_TEST_DATABASE_URL=postgres://… pnpm test server/api/src/agent/extract/doclang-run.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureTestAnchor } from '@mantle/db/test-support';
import { inProcessPipelineFetch } from '@mantle/files/pipelines/test-job';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

const h = vi.hoisted(() => ({
  /** The keys of the paid asks, in order. */
  asks: [] as string[],
}));

vi.mock('@mantle/embeddings', async (orig) => ({
  ...(await orig<typeof import('@mantle/embeddings')>()),
  embedBatch: async (_owner: string, texts: string[]) => texts.map(() => new Array(768).fill(0)),
  chunkWindowsEnabled: async () => false,
}));

// The parser's window cut (qpdf): the made-up PDF is one window.
vi.mock('@mantle/files', async (orig) => {
  const actual = await orig<typeof import('@mantle/files')>();
  return {
    ...actual,
    parserPdfSplit: vi.fn(async (bytes: Buffer, opts: { from: number }) => ({
      bytes,
      pageFrom: opts.from,
      pageTo: 2,
      pagesTotal: 2,
    })),
  };
});

// The one paid ask: counted, with a made-up DocLang answer.
vi.mock('./pipeline-ask.js', () => ({
  pipelineAskOf: () => async (a: { key: string; page: number | null }) => {
    h.asks.push(a.key);
    return {
      ok: true,
      output: { doclang: `<text>Made-up page ${a.page}</text>`, model: 'm-made-up' },
    };
  },
}));

/** A made-up PNG of page `n`: the same bytes each run (the ask's hash). */
const PNG = (n: number) =>
  Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(`made-up page ${n}`)]);

/** A made-up PDF of two pages: no page is drawn from it (the pictures
 *  and the window cut are stand-ins), so its two page objects are enough. */
const twoPages = () =>
  Buffer.from(
    `%PDF-1.4\n% ${randomUUID()}\n1 0 obj << /Type /Page >> endobj\n` +
      '2 0 obj << /Type /Page >> endobj\n%%EOF\n',
    'latin1',
  );

describe.skipIf(!URL)('a mixed book through the Run button: the .dclg, and a run again', () => {
  let m: typeof import('@mantle/db');
  let f: typeof import('@mantle/files');
  let sqlTag: typeof import('drizzle-orm').sql;
  let runPipelines: typeof import('@mantle/tools').runPipelines;
  let runPipelineJob: typeof import('./pipeline-run').runPipelineJob;
  let writeSheetsAt: typeof import('@mantle/content/file-database').writeSheetsAt;
  let scratch: { url: string; drop: () => Promise<void> } | undefined;
  let anchor: string;
  const team = randomUUID();
  const FOLDER = 'files.mixedrun';
  const root = mkdtempSync(path.join(tmpdir(), 'mantle-dclg-run-'));

  const su = async (q: ReturnType<typeof sqlTag>) =>
    (await import('@mantle/db/test-support')).superuserExec(scratch!.url, q);
  const dataOf = async (id: string) => {
    const { eq } = await import('drizzle-orm');
    const [row] = await m.db.select().from(m.nodes).where(eq(m.nodes.id, id)).limit(1);
    return (row?.data ?? {}) as Record<string, unknown>;
  };

  beforeAll(async () => {
    scratch = await (await import('@mantle/db/test-support')).createMigratedScratchDatabase(URL!);
    process.env.DATABASE_URL = scratch.url;
    process.env.TABLE_DB_DIR = path.join(root, 'tables');
    process.env.MANTLE_FILES_ROOT = path.join(root, 'files');
    const { mkdirSync } = await import('node:fs');
    mkdirSync(process.env.MANTLE_FILES_ROOT, { recursive: true });
    m = await import('@mantle/db');
    f = await import('@mantle/files');
    sqlTag = (await import('drizzle-orm')).sql;
    ({ runPipelines } = await import('@mantle/tools'));
    ({ runPipelineJob } = await import('./pipeline-run'));
    ({ writeSheetsAt } = await import('@mantle/content/file-database'));
    const admin = (m.systemDb as unknown as { $client: Parameters<typeof m.ensureViewerRoles>[0] })
      .$client;
    anchor = await ensureTestAnchor(admin);
    await su(sqlTag`insert into workspaces (id, owner_id, name)
      values (${team}, ${anchor}, ${`team ${team.slice(0, 8)}`})`);
    await su(sqlTag`insert into workspaces (owner_id, name, is_admin)
      select ${anchor}::uuid, 'Admin', true where mantle_ws_admin_id(${anchor}::uuid) is null`);
    await m.systemDb.execute(sqlTag`insert into nodes (owner_id, type, title, slug, path)
      values (${anchor}, 'branch', 'files', 'files', 'files') on conflict do nothing`);
    await m.withCreateHome({ createWs: team, privateWs: null }, () =>
      m.withNodeInsertHeads(anchor, [{ type: 'branch', path: FOLDER }], (tx) =>
        tx.execute(sqlTag`insert into nodes (id, owner_id, type, title, path)
          values (${randomUUID()}, ${anchor}, 'branch', ${FOLDER}, ${FOLDER}::ltree)`),
      ),
    );
  }, 180_000);

  afterAll(async () => {
    await m?.closeDb();
    await scratch?.drop();
    rmSync(root, { recursive: true, force: true });
  });

  beforeEach(() => {
    h.asks.length = 0;
    vi.stubEnv('PARSER_URL', 'http://parser.test:8095');
    vi.stubGlobal(
      'fetch',
      inProcessPipelineFetch(undefined, {
        pdfPictures: async (windows) =>
          windows.map((w) => ({
            png: PNG(w.pageNumber),
            widthPx: 100,
            heightPx: 100,
            scale: 2,
            widthMm: 70,
            heightMm: 70,
            blank: false,
          })) as never,
      }),
    );
    return () => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    };
  });

  it('run 1 writes the .dclg and moves the database; run 2, from the same entry, asks 0 times and makes no version', async () => {
    const base = `run-${randomUUID().slice(0, 8)}`;
    const pdf = await m.withCreateHome({ createWs: team, privateWs: null }, () =>
      f.upsertFile({
        ownerId: anchor,
        parentPath: FOLDER,
        filename: `${base}.pdf`,
        bytes: twoPages(),
        overwrite: true,
      }),
    );
    const sha = String((await dataOf(pdf.id)).sha256);
    // The book Reader's database: a book of a typed page and a scanned page.
    const live = f.fileDbPaths(pdf.id, sha)!.sqlite;
    const text = (name: string) => ({ name, type: 'text' as const });
    const built = await writeSheetsAt(
      live,
      {
        kind: 'sheets',
        sheets: [
          { name: 'File', columns: [text('Kind'), text('Rules kind')], rows: [['book', 'book']] },
          {
            name: 'Pages',
            columns: [{ name: 'Page', type: 'number' }, text('Method'), text('Why')],
            rows: [
              [1, 'text', null],
              [2, 'vision', 'scan'],
            ],
          },
        ],
      },
      { fileId: pdf.id, ownerId: anchor, agentTabs: [] },
    );
    expect(built).toMatchObject({ tabs: 2 });

    const run = async () => {
      const queued = await runPipelines(anchor, {
        file_id: pdf.id,
        pipeline: 'pdf-doclang-read',
        apply: true,
      });
      expect(queued).toMatchObject({ ok: true, answer: { queued: 1, skipped: {} } });
      return runPipelineJob(anchor, pdf.id, 'pdf-doclang-read');
    };

    // Run 1: one ask a page, the .dclg, the database kept in pre-doclang/.
    const first = await run();
    expect(first).toMatchObject({ status: 'asked', made: 2 });
    expect(h.asks).toEqual(['page-1', 'page-2']);
    expect(existsSync(live)).toBe(false);
    const kept = await f.fileDbOf(pdf.id, sha);
    expect(kept).toMatchObject({ pre: true });
    const dclg = await f.doclangHolds(anchor, pdf.id, sha);
    expect(dclg?.filename).toBe(`${base}.dclg`);
    const version = String((await dataOf(dclg!.id)).sha256);

    // Any other Agent of a PDF: no database.
    for (const id of ['pdf-form-read', 'pdf-page-read']) {
      const other = await runPipelines(anchor, { file_id: pdf.id, pipeline: id });
      expect(other, id).toMatchObject({ ok: true, answer: { skipped: { 'no-database': 1 } } });
    }

    // Run 2, from the same entry: on the kept copy, 0 asks, no new version.
    h.asks.length = 0;
    const second = await run();
    expect(second).toMatchObject({ status: 'asked', made: 0, reused: 2 });
    expect(h.asks).toEqual([]);
    expect(String((await dataOf(dclg!.id)).sha256)).toBe(version);
    expect(second.status === 'asked' && second.warnings).toContain(
      `The DocLang file ${base}.dclg is as it was (the same bytes).`,
    );
    // Nothing moved again: the one kept copy.
    expect(await f.fileDbOf(pdf.id, sha)).toEqual(kept);
  }, 120_000);
});
