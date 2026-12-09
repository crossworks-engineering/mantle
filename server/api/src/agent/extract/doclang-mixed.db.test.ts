/**
 * The DocLang writer's file node and D6 (docs/pipelines.md, "The DocLang
 * writer"), on a real migrated Postgres and a real files root. The tabs of
 * the run are given (the run itself is pdf-doclang-read's, tested in its
 * step and in pipeline-agent-doclang.test.ts); no model is asked, the
 * embedder is made up, and the .dclg's own read is the real Reader in this
 * process (inProcessPipelineFetch).
 *
 *  - The first write: `<base>.dclg` beside the PDF, linked by
 *    data.sourceFileId; the PDF's live database moves to pre-doclang/ (kept);
 *    fileDbOf gives the kept copy; the PDF keeps one pointer as its text
 *    (its Agent text goes); its extract reads the pointer; its database is
 *    not built again.
 *  - The .dclg's ingest: the Reader `doclang` reads the writer's file: its
 *    pages, the form fields and the tags.
 *  - A read again on the kept copy with the same answers: no new version,
 *    nothing moves. New answers: a new version of the same file node.
 *   MANTLE_TEST_DATABASE_URL=postgres://… pnpm test server/api/src/agent/extract/doclang-mixed.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureTestAnchor } from '@mantle/db/test-support';
import { inProcessPipelineFetch } from '@mantle/files/pipelines/test-job';
import type { ParsedSheet } from '@mantle/files/sheet-to-grid';

vi.mock('@mantle/embeddings', async (orig) => ({
  ...(await orig<typeof import('@mantle/embeddings')>()),
  embedBatch: async (_owner: string, texts: string[]) => texts.map(() => new Array(768).fill(0)),
  chunkWindowsEnabled: async () => false,
}));

const URL = process.env.MANTLE_TEST_DATABASE_URL;

const tab = (name: string, cols: string[], rows: (string | number | null)[][]): ParsedSheet => ({
  name,
  columns: cols.map((c) => ({ name: c, type: 'text' })),
  rows,
});
/** The tabs a run of a made-up mixed book of 4 pages wrote (page 3 blank). */
const tabsOf = (cover: string): Record<string, ParsedSheet> => ({
  DocLang: tab(
    'DocLang',
    ['Key', 'Page', 'DocLang', 'Cut', 'Model'],
    [
      ['page-1', 1, `<doclang><heading level="1">${cover}</heading></doclang>`, 'no', 'm-made-up'],
      ['page-2', 2, '<text>Made-up inspection form</text>', 'no', 'm-made-up'],
      ['page-4', 4, '<text>Made-up plan</text>', 'no', 'm-made-up'],
    ],
  ),
  'Form fields': tab(
    'Form fields',
    ['Page', 'Section', 'Label', 'Value', 'Kind', 'Sure'],
    [[2, 'Check', 'Checked by', 'A. Person', 'text', 'high']],
  ),
  'Sheet list': tab(
    'Sheet list',
    ['Key', 'Page', 'Text', 'Class'],
    [['page-4', 4, 'XV-901', 'valve']],
  ),
});
const GROUPS = {
  mixed: true,
  pages: [1, 2, 4],
  last: 4,
  typed: [1],
  scan: [],
  form: [2],
  drawing: [4],
};

describe.skipIf(!URL)('the DocLang writer: the .dclg beside a mixed PDF, and D6', () => {
  let m: typeof import('@mantle/db');
  let f: typeof import('@mantle/files');
  let sqlTag: typeof import('drizzle-orm').sql;
  let loadExtractableBody: typeof import('./load-body').loadExtractableBody;
  let maybeAutoTableSpreadsheet: typeof import('./auto-table').maybeAutoTableSpreadsheet;
  let writeDoclangFile: typeof import('@mantle/content/doclang-file').writeDoclangFile;
  let buildFileDatabase: typeof import('@mantle/content/file-database').buildFileDatabase;
  let scratch: { url: string; drop: () => Promise<void> } | undefined;
  let anchor: string;
  const team = randomUUID();
  const FOLDER = 'files.mixed';
  const root = mkdtempSync(path.join(tmpdir(), 'mantle-dclg-mixed-'));
  const jobs: string[] = [];

  const su = async (q: ReturnType<typeof sqlTag>) =>
    (await import('@mantle/db/test-support')).superuserExec(scratch!.url, q);
  const upload = async (name: string, bytes: Buffer) =>
    m.withCreateHome({ createWs: team, privateWs: null }, () =>
      f.upsertFile({ ownerId: anchor, parentPath: FOLDER, filename: name, bytes, overwrite: true }),
    );
  const nodeRow = async (id: string) => {
    const { eq } = await import('drizzle-orm');
    const [row] = await m.db.select().from(m.nodes).where(eq(m.nodes.id, id)).limit(1);
    return row!;
  };
  const dataOf = async (id: string) => (await nodeRow(id)).data as Record<string, unknown>;
  const extract = async (id: string) => {
    await maybeAutoTableSpreadsheet(await nodeRow(id), anchor);
    const node = await nodeRow(id);
    return loadExtractableBody(
      node,
      anchor,
      { slug: 'test-extractor' } as never,
      (node.data ?? {}) as Record<string, unknown>,
    );
  };

  beforeAll(async () => {
    scratch = await (await import('@mantle/db/test-support')).createMigratedScratchDatabase(URL!);
    process.env.DATABASE_URL = scratch.url;
    process.env.TABLE_DB_DIR = path.join(root, 'tables');
    process.env.MANTLE_FILES_ROOT = path.join(root, 'files');
    mkdirSync(process.env.MANTLE_FILES_ROOT, { recursive: true });
    m = await import('@mantle/db');
    f = await import('@mantle/files');
    sqlTag = (await import('drizzle-orm')).sql;
    ({ loadExtractableBody } = await import('./load-body'));
    ({ maybeAutoTableSpreadsheet } = await import('./auto-table'));
    ({ writeDoclangFile } = await import('@mantle/content/doclang-file'));
    ({ buildFileDatabase } = await import('@mantle/content/file-database'));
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
    jobs.length = 0;
    f.resetParserFailures();
    vi.stubEnv('PARSER_URL', 'http://parser.test:8095');
    const run = inProcessPipelineFetch();
    vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
      const n = Number(new Headers(init?.headers).get('x-parser-opts-length') ?? 0);
      const body = Buffer.from(await new Response(init?.body ?? null).arrayBuffer());
      jobs.push((JSON.parse(body.subarray(0, n).toString('utf8')) as { id: string }).id);
      return run(input, { ...init, body });
    });
    return () => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    };
  });

  it('writes the .dclg, keeps the database, leaves the PDF a pointer; a read again makes no version', async () => {
    const base = `book-${randomUUID().slice(0, 8)}`;
    const bytes = Buffer.from('%PDF-1.4\n% a made-up mixed book\n');
    const pdf = await upload(`${base}.pdf`, bytes);
    const sha = String((await dataOf(pdf.id)).sha256);
    await su(sqlTag`update nodes set data = data || '{"agent_text":{"pdf-page-read":"old"}}'::jsonb
      where id = ${pdf.id}`);
    const live = f.fileDbPaths(pdf.id, sha)!.sqlite;
    mkdirSync(path.dirname(live), { recursive: true });
    writeFileSync(live, 'the run database');
    expect(await f.fileDbOf(pdf.id, sha)).toEqual({ sqlite: live, pre: false });

    const write = (tabs: Record<string, ParsedSheet>, sqlite: string, pre: boolean) =>
      writeDoclangFile({
        ownerId: anchor,
        pdfId: pdf.id,
        sha256: sha,
        sqlite,
        pre,
        groups: GROUPS,
        leftOut: [],
        tabOf: (name) => tabs[name] ?? null,
      });

    const first = await write(tabsOf('Made-up Cover'), live, false);
    expect(first.written).toBe(true);
    expect(first.file.filename).toBe(`${base}.dclg`);
    expect(first.moved).toBe(path.join(f.preDoclangDir(), path.basename(live)));
    expect(existsSync(live)).toBe(false);
    const kept = await f.fileDbOf(pdf.id, sha);
    expect(kept).toEqual({ sqlite: first.moved, pre: true });

    const dclg = await nodeRow(first.file.id);
    // Beside the PDF: the same folder.
    const parentOf = (p: unknown) => String(p).split('.').slice(0, -1).join('.');
    expect(parentOf(dclg.path)).toBe(parentOf((await nodeRow(pdf.id)).path));
    expect(dclg.data).toMatchObject({ source: 'doclang', sourceFileId: pdf.id, sourceSha256: sha });
    expect(await f.doclangFileOf(anchor, pdf.id, sha)).toMatchObject({ current: true });

    // The PDF: metadata and one pointer; its extract reads the pointer, and
    // its database is not built again.
    const pdfData = await dataOf(pdf.id);
    expect(pdfData.agent_text).toBeUndefined();
    expect(pdfData.text).toContain(`${base}.dclg`);
    const got = await extract(pdf.id);
    expect(got.ok && got.rawBody).toBe(pdfData.text);
    expect(jobs).toEqual([]);
    const built = await buildFileDatabase({
      fileId: pdf.id,
      ownerId: anchor,
      sha256: sha,
      bytes,
      filename: `${base}.pdf`,
    } as Parameters<typeof buildFileDatabase>[0]);
    expect(built).toEqual({ status: 'skipped', reason: 'doclang' });

    // The .dclg's own ingest: the Reader reads the writer's file.
    const read = await extract(first.file.id);
    expect(jobs).toEqual(['doclang', 'links']);
    const body = read.ok ? read.rawBody : '';
    expect(body).toContain('Made-up Cover');
    expect(body).toContain('Checked by');
    expect(body).toContain('A. Person');
    const dclgSha = String((await dataOf(first.file.id)).sha256);
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const sdb = new DatabaseSync(f.fileDbPaths(first.file.id, dclgSha)!.sqlite, { readOnly: true });
    try {
      expect(sdb.prepare(`SELECT "Page", "Tag" FROM "Tags"`).all()).toEqual([
        { Page: 4, Tag: 'XV-901' },
      ]);
      expect(sdb.prepare(`SELECT count(*) AS n FROM "Pages"`).get()).toEqual({ n: 4 });
    } finally {
      sdb.close();
    }

    // A read again runs on the kept copy: the same answers write nothing.
    const again = await write(tabsOf('Made-up Cover'), kept!.sqlite, true);
    expect(again).toEqual({ file: first.file, written: false, moved: null });
    expect(readdirSync(f.preDoclangDir())).toEqual([path.basename(live)]);
    // New answers: a new version of the same node.
    const changed = await write(tabsOf('Made-up Cover, second read'), kept!.sqlite, true);
    expect(changed.written).toBe(true);
    expect(changed.file.id).toBe(first.file.id);
    expect(String((await dataOf(first.file.id)).sha256)).not.toBe(dclgSha);
  }, 120_000);
});
