/**
 * The built-in Reader `doclang` at upload (docs/pipelines.md, "The DocLang
 * file reader"), on a real migrated Postgres and a real files root. The
 * parser jobs are the real steps run in this process
 * (inProcessPipelineFetch), on a made-up DocLang file. No model is asked:
 * the embedder is made up, and no other provider is reached.
 *
 *  - A `.dclg` with no namespace (as the model writes it): the Reader's job
 *    and Links after it; the file database at `.file-dbs/<id>.<sha16>.sqlite`
 *    with Pages, Tables, a table tab, DocLang items, Form fields and Tags;
 *    the Reader's text is the file's text, with no furniture; the file's
 *    passages are its pages, one section `Page N` a page.
 *  - The same bytes again: the database stands, no parser job runs.
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test server/api/src/agent/extract/dclg-upload.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureTestAnchor } from '@mantle/db/test-support';
import { inProcessPipelineFetch } from '@mantle/files/pipelines/test-job';

vi.mock('@mantle/embeddings', async (orig) => ({
  ...(await orig<typeof import('@mantle/embeddings')>()),
  embedBatch: async (_owner: string, texts: string[]) => texts.map(() => new Array(768).fill(0)),
  chunkWindowsEnabled: async () => false,
}));

const URL = process.env.MANTLE_TEST_DATABASE_URL;

/** A made-up file, as the model writes a page (no namespace, no version),
 *  three pages joined by page breaks, with a table, a form and our tags. */
const DCLG = Buffer.from(
  '<doclang><page_header><layer value="furniture"/>Made-up Running Head</page_header>' +
    '<heading level="1">Valve Register</heading><text>The made-up valves of unit 9.</text>' +
    '<table><caption>Valves</caption><ched/>Tag<ched/>Size<nl/><fcel/>XV-901<fcel/>2 in<nl/>' +
    '<fcel/>XV-902<fcel/>4 in<nl/><fcel/>XV-903<nl/></table><page_break/><page_break/>' +
    '<field_region><field_item><key>Checked by</key><value>A. Person</value></field_item></field_region>' +
    '<group><custom xmlns:mantle="urn:mantle:doclang:0"><mantle:tag value="FT-903" type="instrument"/>' +
    '</custom></group><text>Page three text.</text></doclang>',
);

describe.skipIf(!URL)('the DocLang file reader at upload', () => {
  let m: typeof import('@mantle/db');
  let f: typeof import('@mantle/files');
  let sqlTag: typeof import('drizzle-orm').sql;
  let maybeAutoTableSpreadsheet: typeof import('./auto-table').maybeAutoTableSpreadsheet;
  let loadExtractableBody: typeof import('./load-body').loadExtractableBody;
  let writeRetrievalChunks: typeof import('./index-writes').writeRetrievalChunks;
  let scratch: { url: string; drop: () => Promise<void> } | undefined;
  let anchor: string;
  const team = randomUUID();
  const FOLDER = 'files.dclg';
  const root = mkdtempSync(path.join(tmpdir(), 'mantle-dclg-'));
  /** The parser jobs, by pipeline id. */
  const jobs: string[] = [];

  const x = async <T>(q: ReturnType<typeof sqlTag>): Promise<T[]> =>
    (await m.systemDb.execute(q)) as unknown as T[];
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
  const shaOf = async (id: string) =>
    ((await nodeRow(id)).data as Record<string, unknown>).sha256 as string;
  /** The database and text passes of an extract, in their order (gates.ts). */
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
    ({ maybeAutoTableSpreadsheet } = await import('./auto-table'));
    ({ loadExtractableBody } = await import('./load-body'));
    ({ writeRetrievalChunks } = await import('./index-writes'));
    const admin = (m.systemDb as unknown as { $client: Parameters<typeof m.ensureViewerRoles>[0] })
      .$client;
    anchor = await ensureTestAnchor(admin);
    await su(sqlTag`insert into workspaces (id, owner_id, name)
      values (${team}, ${anchor}, ${`team ${team.slice(0, 8)}`})`);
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

  it('a .dclg: its Reader and Links, its tabs, its text with no furniture, its passages by page', async () => {
    const file = await upload(`${randomUUID().slice(0, 8)}.dclg`, DCLG);
    const got = await extract(file.id);
    expect(jobs).toEqual(['doclang', 'links']);
    expect(got.ok).toBe(true);
    const body = got.ok ? got.rawBody : '';
    expect(body).toContain('## Page 1\n\nValve Register\nThe made-up valves of unit 9.');
    expect(body).toContain('XV-901 | 2 in');
    expect(body).toContain('## Page 3\n\nChecked by\nA. Person');
    expect(body).not.toContain('Made-up Running Head');

    const sha = await shaOf(file.id);
    const at = f.fileDbPaths(file.id, sha)!.sqlite;
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const db = new DatabaseSync(at, { readOnly: true });
    try {
      const tabs = (
        db.prepare(`SELECT name FROM sqlite_master WHERE type = 'view'`).all() as {
          name: string;
        }[]
      ).map((t) => t.name);
      expect(tabs).toEqual(
        expect.arrayContaining([
          'Pages',
          'Tables',
          'Table 1',
          'DocLang items',
          'Form fields',
          'Tags',
          'Links',
        ]),
      );
      expect(db.prepare(`SELECT "Page", "Tag", "Size" FROM "Table 1" ORDER BY _pos`).all()).toEqual(
        [
          { Page: 1, Tag: 'XV-901', Size: '2 in' },
          { Page: 1, Tag: 'XV-902', Size: '4 in' },
          // A short row: its missing cell is empty.
          { Page: 1, Tag: 'XV-903', Size: null },
        ],
      );
      expect(db.prepare(`SELECT "Page", "Label", "Value" FROM "Form fields"`).all()).toEqual([
        { Page: 3, Label: 'Checked by', Value: 'A. Person' },
      ]);
      expect(db.prepare(`SELECT "Page", "Tag", "Type" FROM "Tags"`).all()).toEqual([
        { Page: 3, Tag: 'FT-903', Type: 'instrument' },
      ]);
      expect(db.prepare(`SELECT count(*) AS n FROM "Pages"`).get()).toEqual({ n: 3 });
    } finally {
      db.close();
    }
    const { readFileDbStamp } = await import('@mantle/content/file-database');
    expect(await readFileDbStamp(file.id, sha)).toMatchObject({ pipeline_id: 'doclang' });

    // The passages: the pages, one section `Page N` a page (a blank page none).
    await m.runAsSystem('queue:extract', () =>
      nodeRow(file.id).then((node) => writeRetrievalChunks(node, anchor, body, null)),
    );
    const heads = await x<{ h: string | null; t: string }>(
      sqlTag`select heading_path as h, text as t from content_chunks where node_id = ${file.id} order by ordinal`,
    );
    expect(heads.map((r) => r.h)).toEqual(expect.arrayContaining(['Page 1', 'Page 3']));
    expect(heads.find((r) => r.h === 'Page 3')!.t).toContain('Page three text.');
    expect(heads.some((r) => r.t.includes('Made-up Running Head'))).toBe(false);

    // The same bytes again: the database stands, and no parser job runs.
    jobs.length = 0;
    const again = await extract(file.id);
    expect(again.ok && again.rawBody).toBe(body);
    expect(jobs).toEqual([]);
  });
});
