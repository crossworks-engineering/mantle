/**
 * The `.dclg` of a mixed PDF is a hidden part of the PDF (docs/pipelines.md,
 * "The DocLang writer"; docs/workspaces.md, "Parts of a file"), on a real
 * migrated Postgres and a real files root:
 *
 *  - the first read writes it in the PDF's parts folder, named after the
 *    PDF, with `data.sourceFileId` (the Library leaves it out), and with
 *    the PDF's rows: its home, its grants, the login it is private to;
 *  - a read again of the same pages writes no new version;
 *  - each read gives it the PDF's rows again: a grant added to the PDF
 *    reaches it at the next read;
 *  - a PDF that is no mixed book gets none;
 *  - the delete of the PDF counts it with the other nodes, not as an
 *    image, and the reap of the PDF's parts deletes it.
 *
 * A made-up book, no client data.
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test server/api/src/agent/extract/dclg-part.db.test.ts
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureTestAnchor } from '@mantle/db/test-support';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

describe.skipIf(!URL)('the .dclg of a mixed PDF: a hidden part of the PDF', () => {
  let m: typeof import('@mantle/db');
  let f: typeof import('@mantle/files');
  let after: typeof import('./doclang-after').doclangAfterRead;
  let sqlTag: typeof import('drizzle-orm').sql;
  let scratch: { url: string; drop: () => Promise<void> } | undefined;
  let anchor: string;
  const team = randomUUID();
  const other = randomUUID();
  const FOLDER = 'files.dclgpart';
  const root = mkdtempSync(path.join(tmpdir(), 'mantle-dclg-part-'));

  const su = async (q: ReturnType<typeof sqlTag>) =>
    (await import('@mantle/db/test-support')).superuserExec(scratch!.url, q);
  const x = async <T>(q: ReturnType<typeof sqlTag>): Promise<T[]> =>
    (await m.systemDb.execute(q)) as unknown as T[];
  const extract = <T>(fn: () => Promise<T>) => m.runAsSystem('queue:extract', fn) as Promise<T>;
  const partsOf = (pdf: string) =>
    x<{ id: string; path: string; login_id: string | null; data: Record<string, unknown> }>(
      sqlTag`select id, path::text as path, login_id, data from nodes
              where type = 'file' and data->>'sourceFileId' = ${pdf}`,
    );
  const grantsOf = async (id: string) =>
    (
      await x<{ ws: string; write: boolean; home: boolean; excluded: boolean }>(
        sqlTag`select workspace_id::text as ws, write, is_home as home, excluded
                 from item_grants where node_id = ${id} order by workspace_id`,
      )
    ).filter((g) => !g.excluded);

  /** A PDF uploaded to the team folder, with a database whose pages are
   *  typed and scanned (a mixed book), or typed only. */
  const pdf = async (mixed: boolean) => {
    const bytes = Buffer.from(`made-up book ${randomUUID()}`);
    const sha = createHash('sha256').update(bytes).digest('hex');
    const row = await m.withCreateHome({ createWs: team, privateWs: null }, () =>
      f.upsertFile({
        ownerId: anchor,
        parentPath: FOLDER,
        filename: `Pump book ${sha.slice(0, 6)}.pdf`,
        bytes,
      }),
    );
    const { writeFileDatabaseDoc } = await import('@mantle/content/table-broker');
    const { tabsOfSheets } = await import('@mantle/content/file-database');
    const { ensureWorkbookDoc } = await import('@mantle/content-core/table-model');
    const reader = f.BUILTIN_PIPELINES.find((p) => p.id === 'pdf-pages')!;
    const sqlite = f.fileDbPaths(row.id, sha)!.sqlite;
    mkdirSync(path.dirname(sqlite), { recursive: true });
    writeFileDatabaseDoc(
      sqlite,
      ensureWorkbookDoc({
        tabs: tabsOfSheets([
          {
            name: 'File',
            columns: [
              { name: 'Kind', type: 'text' },
              { name: 'Rules kind', type: 'text' },
            ],
            rows: [['book', 'book']],
          },
          {
            name: 'Pages',
            columns: [
              { name: 'Page', type: 'number' },
              { name: 'Method', type: 'text' },
              { name: 'Why', type: 'text' },
              { name: 'Text', type: 'text' },
            ],
            rows: [
              [1, 'text', null, 'Pump List\nP-101 4 kW'],
              mixed ? [2, 'vision', 'scan', ''] : [2, 'text', null, 'More words'],
            ],
          },
        ]),
      }),
      { fileId: row.id, ownerId: anchor, stamp: f.pipelineStampOf(reader as never, []) },
    );
    return { id: row.id, sha, filename: row.filename };
  };

  beforeAll(async () => {
    scratch = await (await import('@mantle/db/test-support')).createMigratedScratchDatabase(URL!);
    process.env.DATABASE_URL = scratch.url;
    process.env.TABLE_DB_DIR = path.join(root, 'tables');
    process.env.MANTLE_FILES_ROOT = path.join(root, 'files');
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    mkdirSync(process.env.MANTLE_FILES_ROOT, { recursive: true });
    m = await import('@mantle/db');
    f = await import('@mantle/files');
    ({ doclangAfterRead: after } = await import('./doclang-after'));
    sqlTag = (await import('drizzle-orm')).sql;
    const admin = (m.systemDb as unknown as { $client: Parameters<typeof m.ensureViewerRoles>[0] })
      .$client;
    anchor = await ensureTestAnchor(admin);
    for (const [id, name] of [
      [team, 'team'],
      [other, 'other'],
    ] as const) {
      await su(sqlTag`insert into workspaces (id, owner_id, name)
        values (${id}, ${anchor}, ${`${name} ${id.slice(0, 8)}`})`);
    }
    await su(sqlTag`insert into workspaces (owner_id, name, is_admin)
      select ${anchor}::uuid, 'Admin', true where mantle_ws_admin_id(${anchor}::uuid) is null`);
    await x(sqlTag`insert into nodes (owner_id, type, title, slug, path)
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

  it('a mixed book: a part in its parts folder, with its rows, one version a set of pages', async () => {
    const book = await pdf(true);
    const file = { id: book.id, ext: 'pdf', sha256: book.sha };
    expect(await extract(() => after(anchor, file))).toBe('written');

    const [part, ...more] = await partsOf(book.id);
    expect(more).toHaveLength(0);
    expect(part!.data).toMatchObject({
      source: 'doclang',
      sourceFileId: book.id,
      sourceSha256: book.sha,
      filename: `${book.filename.slice(0, -4)}.dclg`,
    });
    expect(f.isDoclangOwnNode(part!.data)).toBe(true);
    // In the PDF's parts folder, the folder its pictures go to: not beside it.
    expect(part!.path.startsWith(`${f.autoFiledSourcePath('extracted-images')}.`)).toBe(true);
    expect(part!.path.startsWith(FOLDER)).toBe(false);
    // The PDF's rows.
    expect(await grantsOf(part!.id)).toEqual(await grantsOf(book.id));

    // The same pages again: no new version.
    const before = part!.data.sha256;
    expect(await extract(() => after(anchor, file))).toBe('same');
    const [again] = await partsOf(book.id);
    expect(again!.id).toBe(part!.id);
    expect(again!.data.sha256).toBe(before);

    // A grant added to the PDF reaches the part at the next read.
    await su(sqlTag`insert into item_grants (node_id, workspace_id, write, is_home)
      values (${book.id}, ${other}, false, false)`);
    expect((await grantsOf(part!.id)).some((g) => g.ws === other)).toBe(false);
    expect(await extract(() => after(anchor, file))).toBe('same');
    expect(await grantsOf(part!.id)).toEqual(await grantsOf(book.id));
    expect((await grantsOf(part!.id)).some((g) => g.ws === other)).toBe(true);
  });

  it('a PDF that is no mixed book gets none', async () => {
    const typed = await pdf(false);
    expect(
      await extract(() => after(anchor, { id: typed.id, ext: 'pdf', sha256: typed.sha })),
    ).toBe(null);
    expect(await partsOf(typed.id)).toHaveLength(0);
  });

  it('the delete of the PDF counts it as an other node, and the reap deletes it', async () => {
    const book = await pdf(true);
    expect(await extract(() => after(anchor, { id: book.id, ext: 'pdf', sha256: book.sha }))).toBe(
      'written',
    );
    const refused = await extract(() => f.deleteFileById({ ownerId: anchor, fileId: book.id }));
    expect(refused).toMatchObject({
      ok: false,
      reason: 'has_derived',
      derived: { images: 0, other: 1, total: 1 },
    });
    const { reapDerivedFromFile } = await import('@mantle/content');
    const reaped = await extract(() => reapDerivedFromFile(anchor, book.id));
    expect(reaped.reaped).toMatchObject({ images: 0, other: 1, total: 1 });
    expect(await partsOf(book.id)).toHaveLength(0);
  });
});
