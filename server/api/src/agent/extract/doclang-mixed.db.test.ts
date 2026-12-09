/**
 * The DocLang writer's file node and D6 (docs/pipelines.md, "The DocLang
 * writer"), on a real migrated Postgres and a real files root. The tabs of
 * the run are given (the run itself is pdf-doclang-read's, tested in its
 * step and in pipeline-agent-doclang.test.ts); no model is asked, the
 * embedder is made up, and the .dclg's own read is the real Reader in this
 * process (inProcessPipelineFetch).
 *
 *  - The first write: `<base>.dclg` beside the PDF, linked by its own key
 *    data.doclangOf (no sourceFileId); the PDF's live database moves to
 *    pre-doclang/ (kept);
 *    fileDbOf gives the kept copy; the PDF keeps one pointer as its text
 *    (its Agent text goes); its extract reads the pointer; its database is
 *    not built again.
 *  - The .dclg's ingest: the Reader `doclang` reads the writer's file: its
 *    pages, the form fields and the tags.
 *  - A read again on the kept copy with the same answers: no new version,
 *    nothing moves. New answers: a new version of the same file node.
 *  - M2: the first write never writes over a file: a PDF renamed, and a new
 *    PDF of the old name, gets a second .dclg under a free name; the first
 *    is as it was. A base of 180 characters too: the free name is the name
 *    written (sanitizeFilename), so the write gives no 409.
 *  - M3: a new .dclg takes the PDF's rights once: a hand grant to another
 *    workspace (a member of it reads the .dclg) and the login the PDF is
 *    private to.
 *  - M4: the .dclg is no part made from the PDF: the PDF's delete keeps it
 *    (no has_derived refusal), the member Library lists it, and no node
 *    names the PDF in sourceFileId (the image pass counts those).
 *  - M5: one condition (doclangHolds): the .dclg deleted, the PDF is read
 *    and built again (no pointer, no `doclang` skip).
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
  /** Another workspace, and a member login of it (M3, M4). */
  const other = randomUUID();
  const member = randomUUID();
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
    // ONE key for every viewer DB test: roles are cluster-wide (28P01).
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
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
    await (
      await import('@mantle/db/test-support')
    ).ensureTestViewerRoles(URL!, process.env.MANTLE_MASTER_KEY!);
    anchor = await ensureTestAnchor(admin);
    await su(sqlTag`insert into workspaces (id, owner_id, name)
      values (${team}, ${anchor}, ${`team ${team.slice(0, 8)}`}),
             (${other}, ${anchor}, ${`other ${other.slice(0, 8)}`})`);
    await m.systemDb.execute(sqlTag`insert into auth.users (id, email, password_hash, role)
      values (${member}, ${`dclg-${member.slice(0, 8)}@example.invalid`}, 'x', 'member')`);
    await su(
      sqlTag`insert into workspace_users (workspace_id, login_id) values (${other}, ${member}), (${team}, ${member})`,
    );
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
      // The parser's text read of a PDF: a made-up text (no parser here).
      if (String(input).endsWith('/text')) {
        jobs.push('text');
        return Response.json({ text: 'Made-up text of the PDF, read again.' });
      }
      jobs.push((JSON.parse(body.subarray(0, n).toString('utf8')) as { id: string }).id);
      return run(input, { ...init, body });
    });
    return () => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    };
  });

  /** A PDF with a live database (a made-up run's), and the writer's first
   *  write of its .dclg. */
  const mixedPdf = async (name: string, beforeWrite?: (id: string) => Promise<unknown>) => {
    const bytes = Buffer.from(`%PDF-1.4\n% a made-up mixed book ${randomUUID()}\n`);
    const pdf = await upload(name, bytes);
    const sha = String((await dataOf(pdf.id)).sha256);
    const live = f.fileDbPaths(pdf.id, sha)!.sqlite;
    mkdirSync(path.dirname(live), { recursive: true });
    writeFileSync(live, 'the run database');
    await beforeWrite?.(pdf.id);
    const wrote = await writeDoclangFile({
      ownerId: anchor,
      pdfId: pdf.id,
      sha256: sha,
      sqlite: live,
      pre: false,
      groups: GROUPS,
      leftOut: [],
      tabOf: (n) => tabsOf('Made-up Cover')[n] ?? null,
    });
    return { pdf, sha, bytes, dclg: wrote.file };
  };
  const asMember = <T>(fn: () => Promise<T>) => m.withViewer({ login: member }, fn);
  const memberSees = async (id: string) =>
    asMember(async () => {
      const { eq } = await import('drizzle-orm');
      return (await m.db.select({ id: m.nodes.id }).from(m.nodes).where(eq(m.nodes.id, id))).length;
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
    expect(dclg.data).toMatchObject({ source: 'doclang', doclangOf: pdf.id, sourceSha256: sha });
    expect(dclg.data).not.toHaveProperty('sourceFileId');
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

  it('M2: the first write never writes over a file; a renamed PDF keeps its .dclg', async () => {
    const stem = `name-${randomUUID().slice(0, 8)}`;
    const a = await mixedPdf(`${stem}.pdf`);
    expect(a.dclg.filename).toBe(`${stem}.dclg`);
    const before = await nodeRow(a.dclg.id);
    // The PDF renamed: its .dclg keeps its name and its link.
    await f.renameFileById({ ownerId: anchor, fileId: a.pdf.id, newStem: `${stem}-b` });
    // A new PDF of the old name: a second .dclg under a free name.
    const b = await mixedPdf(`${stem}.pdf`);
    expect(b.dclg.id).not.toBe(a.dclg.id);
    expect(b.dclg.filename).toBe(`${stem}-2.dclg`);
    const after = await nodeRow(a.dclg.id);
    expect(after.data).toEqual(before.data);
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect((await f.doclangFileOf(anchor, a.pdf.id, a.sha))?.file.id).toBe(a.dclg.id);
    expect((await f.doclangFileOf(anchor, b.pdf.id, b.sha))?.file.id).toBe(b.dclg.id);
  }, 120_000);

  it('M2: a base of 180 characters with its .dclg there: the second .dclg gets a free name, no 409', async () => {
    const id8 = randomUUID().slice(0, 8);
    const stem = `long-${id8}-`.padEnd(180, 'x');
    const a = await mixedPdf(`${stem}.pdf`);
    expect(a.dclg.filename).toBe(`${stem}.dclg`);
    await f.renameFileById({ ownerId: anchor, fileId: a.pdf.id, newStem: `long-${id8}-b` });
    const b = await mixedPdf(`${stem}.pdf`);
    expect(b.dclg.id).not.toBe(a.dclg.id);
    expect(b.dclg.filename).toBe(`${stem.slice(0, 170)}-2.dclg`);
  }, 120_000);

  it("M3: a new .dclg takes the PDF's rights once: a hand grant, and the login it is private to", async () => {
    const shared = await mixedPdf(`shared-${randomUUID().slice(0, 8)}.pdf`, (id) =>
      m.withSubtreeHeads(id, [], (tx) =>
        tx.execute(
          sqlTag`insert into item_grants (node_id, workspace_id) values (${id}, ${other})`,
        ),
      ),
    );
    const grants = await m.systemDb.execute(sqlTag`select workspace_id::text as ws, is_home
      from item_grants where node_id = ${shared.dclg.id} and not excluded order by is_home desc`);
    expect(grants).toEqual([
      { ws: team, is_home: true },
      { ws: other, is_home: false },
    ]);
    // A member of the other workspace alone reads it, as it reads the PDF.
    await su(
      sqlTag`delete from workspace_users where workspace_id = ${team} and login_id = ${member}`,
    );
    try {
      expect(await memberSees(shared.pdf.id)).toBe(1);
      expect(await memberSees(shared.dclg.id)).toBe(1);
      const plain = await mixedPdf(`plain-${randomUUID().slice(0, 8)}.pdf`);
      expect(await memberSees(plain.dclg.id)).toBe(0);
    } finally {
      await su(
        sqlTag`insert into workspace_users (workspace_id, login_id) values (${team}, ${member})`,
      );
    }
    // A PDF private to one login: its .dclg is private to that login.
    const own = await mixedPdf(`own-${randomUUID().slice(0, 8)}.pdf`, (id) =>
      su(sqlTag`update nodes set login_id = ${member} where id = ${id}`).then(() => undefined),
    );
    expect((await nodeRow(own.dclg.id)).loginId).toBe(member);
  }, 120_000);

  it('M4: the .dclg is no part of the PDF: kept on its delete, listed in the Library, not counted as a picture', async () => {
    const stem = `own-key-${randomUUID().slice(0, 8)}`;
    const { pdf, dclg } = await mixedPdf(`${stem}.pdf`);
    // The image pass counts the files that name the PDF in sourceFileId.
    const named = await m.systemDb.execute(sqlTag`select count(*)::int as n from nodes
      where data->>'sourceFileId' = ${pdf.id}`);
    expect(named).toEqual([{ n: 0 }]);
    // The member Library lists it (it leaves out the parts made from a file).
    const lib = await import('@mantle/content');
    const { items } = await asMember(() => lib.listLibrary(anchor, { q: stem }));
    expect(items.map((i) => i.id)).toContain(dclg.id);
    // The PDF's delete: no has_derived refusal, and the .dclg stays.
    expect(await f.deleteFileById({ ownerId: anchor, fileId: pdf.id })).toMatchObject({ ok: true });
    expect((await nodeRow(dclg.id)).id).toBe(dclg.id);
  }, 120_000);

  it('M5: one condition; the .dclg deleted, the PDF is read and built again', async () => {
    const { pdf, sha, bytes, dclg } = await mixedPdf(`held-${randomUUID().slice(0, 8)}.pdf`);
    expect((await f.doclangHolds(anchor, pdf.id, sha))?.id).toBe(dclg.id);
    expect(await f.deleteFileById({ ownerId: anchor, fileId: dclg.id })).toMatchObject({
      ok: true,
    });
    expect(await f.doclangHolds(anchor, pdf.id, sha)).toBeNull();
    // The kept copy is still there (never deleted), but it holds no more.
    expect(await f.fileDbOf(pdf.id, sha)).toMatchObject({ pre: true });
    const got = await extract(pdf.id);
    // The stale pointer is dropped: the extract reads the PDF again.
    expect(got.ok && got.rawBody).not.toContain('read into its DocLang file');
    expect(jobs).toContain('text');
    const built = await buildFileDatabase({
      fileId: pdf.id,
      ownerId: anchor,
      sha256: sha,
      bytes,
      filename: String((await dataOf(pdf.id)).filename),
    } as Parameters<typeof buildFileDatabase>[0]);
    expect(built).not.toEqual({ status: 'skipped', reason: 'doclang' });
  }, 120_000);
});
