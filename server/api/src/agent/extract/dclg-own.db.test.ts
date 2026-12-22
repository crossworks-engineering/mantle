/**
 * The ingest of a `.dclg` our writer made from a PDF (docs/pipelines.md,
 * "The DocLang writer"), on a real migrated Postgres and a real files root:
 * the extract gate gives it its page map as its text and passages, on the
 * embedder alone. No model call of any kind (the chat key is never asked,
 * no parser job runs, no picture is read), and no database of its own: its
 * rows are the PDF's (the word `no-rows`). A made-up file, no client data.
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test server/api/src/agent/extract/dclg-own.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ensureTestAnchor } from '@mantle/db/test-support';

const h = vi.hoisted(() => ({
  resolveChatKey: vi.fn(),
  autoTable: vi.fn(),
  embeddedImages: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock('@mantle/embeddings', async (orig) => ({
  ...(await orig<typeof import('@mantle/embeddings')>()),
  embed: async () => new Array(768).fill(0),
  embedBatch: async (_owner: string, texts: string[]) => texts.map(() => new Array(768).fill(0)),
  chunkWindowsEnabled: async () => false,
}));
vi.mock('./model', () => ({
  resolveExtractor: async () => ({
    id: 'w1',
    slug: 'extractor',
    params: { target_types: ['*'] },
    apiKeyId: null,
  }),
}));
vi.mock('@mantle/runtime/agent', async (orig) => ({
  ...(await orig<typeof import('@mantle/runtime/agent')>()),
  resolveChatKey: h.resolveChatKey,
}));
vi.mock('./auto-table', () => ({ maybeAutoTableSpreadsheet: h.autoTable }));
vi.mock('./images', async (orig) => ({
  ...(await orig<typeof import('./images')>()),
  maybeExtractEmbeddedImages: h.embeddedImages,
}));

const URL = process.env.MANTLE_TEST_DATABASE_URL;

/** A made-up `.dclg` as our writer writes it: three pages, a table with a
 *  heading, a blank page, a form field and a tag. */
const DCLG = Buffer.from(
  '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<doclang version="0.11" xmlns="https://www.doclang.ai/ns/v0"><head>' +
    '<default_resolution width="512" height="512"/></head>' +
    '<heading level="1">Valve Register</heading><text>The made-up valves of unit 9.</text>' +
    '<table><ched/>Tag<ched/>Size<nl/><fcel/>XV-901<fcel/>2 in<nl/><fcel/>XV-902<fcel/>4 in<nl/></table>' +
    '<page_break/><page_break/>' +
    '<field_region><field_item><key>Checked by</key><value>A. Person</value></field_item></field_region>' +
    '<group><custom xmlns:mantle="urn:mantle:doclang:0"><mantle:tag value="FT-903" type="instrument"/>' +
    '</custom></group></doclang>\n',
);

describe.skipIf(!URL)('a .dclg written from a PDF: its ingest', () => {
  let m: typeof import('@mantle/db');
  let f: typeof import('@mantle/files');
  let sqlTag: typeof import('drizzle-orm').sql;
  let admitForExtraction: typeof import('./gates').admitForExtraction;
  let scratch: { url: string; drop: () => Promise<void> } | undefined;
  let anchor: string;
  const team = randomUUID();
  const pdfId = randomUUID();
  const FOLDER = 'files.dclgown';
  const root = mkdtempSync(path.join(tmpdir(), 'mantle-dclg-own-'));

  const su = async (q: ReturnType<typeof sqlTag>) =>
    (await import('@mantle/db/test-support')).superuserExec(scratch!.url, q);

  beforeAll(async () => {
    scratch = await (await import('@mantle/db/test-support')).createMigratedScratchDatabase(URL!);
    process.env.DATABASE_URL = scratch.url;
    process.env.TABLE_DB_DIR = path.join(root, 'tables');
    process.env.MANTLE_FILES_ROOT = path.join(root, 'files');
    mkdirSync(process.env.MANTLE_FILES_ROOT, { recursive: true });
    m = await import('@mantle/db');
    f = await import('@mantle/files');
    sqlTag = (await import('drizzle-orm')).sql;
    ({ admitForExtraction } = await import('./gates'));
    h.resolveChatKey.mockRejectedValue(new Error('no model call on a .dclg'));
    h.autoTable.mockRejectedValue(new Error('no database on a .dclg'));
    h.embeddedImages.mockRejectedValue(new Error('no picture read on a .dclg'));
    h.fetch.mockRejectedValue(new Error('no parser job and no provider on a .dclg'));
    vi.stubGlobal('fetch', h.fetch);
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
    vi.unstubAllGlobals();
    await m?.closeDb();
    await scratch?.drop();
    rmSync(root, { recursive: true, force: true });
  });

  it('its page map is its text and passages; no model call, no database', async () => {
    const file = await m.withCreateHome({ createWs: team, privateWs: null }, () =>
      f.upsertFile({
        ownerId: anchor,
        parentPath: FOLDER,
        filename: 'register.dclg',
        bytes: DCLG,
        data: { source: 'doclang', sourceFileId: pdfId, sourceSha256: 'a'.repeat(64) },
      }),
    );
    const r = await m.runAsSystem('queue:extract', () => admitForExtraction(file.id, anchor));
    expect(r.proceed).toBe(false);
    // No model of any kind, no parser job, no picture, no database build.
    expect(h.resolveChatKey).not.toHaveBeenCalled();
    expect(h.fetch).not.toHaveBeenCalled();
    expect(h.embeddedImages).not.toHaveBeenCalled();
    expect(h.autoTable).not.toHaveBeenCalled();

    const { eq } = await import('drizzle-orm');
    const [node] = await m.db.select().from(m.nodes).where(eq(m.nodes.id, file.id));
    const data = (node!.data ?? {}) as Record<string, unknown>;
    expect(data.summary).toBeUndefined();
    expect(data.extract_completed_at).toBeTypeOf('string');
    expect(data.indexing_applied).toBe('local');
    const text = String(data.text);
    expect(text.startsWith(`The DocLang file of the PDF with file id ${pdfId}`)).toBe(true);
    expect(text).toContain(
      '## Page 1\nHeadings: Valve Register\nTables: Valve Register (Tag, Size)\nNumbers: XV-901; XV-902',
    );
    expect(text).toContain('## Page 3\nFields: Checked by\nTags: FT-903');
    // A phrase only in the body text is not in the map (the PDF holds it).
    expect(text).not.toContain('made-up valves');

    // No database of its own: the word no-rows stands for it.
    const sha = data.sha256 as string;
    expect(existsSync(f.fileDbPaths(file.id, sha)!.sqlite)).toBe(false);
    expect(await f.readFileDbNone(file.id, sha)).toBe('no-rows');

    const chunks = (await m.systemDb.execute(
      sqlTag`select text from content_chunks where node_id = ${file.id} order by ordinal`,
    )) as unknown as { text: string }[];
    expect(chunks.map((c) => c.text).join('\n')).toContain('Headings: Valve Register');
  });
});
