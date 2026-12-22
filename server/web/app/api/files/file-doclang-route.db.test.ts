/**
 * The DocLang view of a PDF (docs/pipelines.md, "The DocLang viewer") on a
 * migrated scratch database, through the real app (createApp):
 *
 *  - GET /api/files/files/:id/doclang names the PDF's `.dclg` (found by the
 *    PDF) to a login that reads both, and with `?read=1` gives its pages;
 *  - a login that does not read the PDF gets a 404, as on the file's own
 *    GET;
 *  - a login that reads the PDF but not the `.dclg` gets `none`, as it
 *    would open the files by hand; so does a PDF with no `.dclg`.
 *
 * A made-up file, no client data. No owner session is made: the logins are
 * rows of the scratch database.
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test server/web/app/api/files/file-doclang-route.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asSuperuser, teamWorkspaceSql } from '@mantle/db/test-support';
import type { DoclangAnswer } from '@mantle/files/doclang-view';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

const DCLG =
  '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<doclang version="0.11" xmlns="https://www.doclang.ai/ns/v0">' +
  '<heading level="1">Pump List</heading><text>Made-up pumps.</text>' +
  '<page_break/>' +
  '<table><caption>Pumps</caption><ched/>Tag<ched/>Power<nl/><fcel/>P-101<fcel/>4 kW<nl/></table>' +
  '</doclang>\n';

describe.skipIf(!URL)('the DocLang view of a PDF: read as the files are by hand', () => {
  type Ts = typeof import('@mantle/db/test-support');
  let scratch: Awaited<ReturnType<Ts['createMigratedScratchDatabase']>> | undefined;
  let m: typeof import('@mantle/db');
  let app: import('hono').Hono;
  let cookieOf: (id: string) => string;
  let dir = '';
  const owner = randomUUID();
  const member = randomUUID();
  const reader = randomUUID();
  const tag = `dlv${randomUUID().slice(0, 6)}`;
  let pdfId = '';
  let plainId = '';
  let dclgId = '';

  const x = async <T>(q: ReturnType<typeof sql>): Promise<T[]> =>
    (await m.systemDb.execute(q)) as unknown as T[];
  const su = async <T>(q: ReturnType<typeof sql>): Promise<T[]> =>
    (await import('@mantle/db/test-support')).superuserExec<T>(scratch!.url, q);
  const doclang = async (as: string, id: string, read = false) => {
    const res = await app.request(`/api/files/files/${id}/doclang${read ? '?read=1' : ''}`, {
      headers: { cookie: cookieOf(as) },
    });
    const text = await res.text();
    return { status: res.status, text, body: res.ok ? (JSON.parse(text) as DoclangAnswer) : null };
  };

  beforeAll(async () => {
    const ts: Ts = await import('@mantle/db/test-support');
    scratch = await ts.createMigratedScratchDatabase(URL!);
    dir = await mkdtemp(path.join(tmpdir(), 'file-doclang-route-'));
    process.env.DATABASE_URL = scratch.url;
    process.env.MANTLE_FILES_ROOT = path.join(dir, 'files');
    process.env.TABLE_DB_DIR = path.join(dir, 'tables');
    process.env.APP_DB_DIR = path.join(dir, 'apps');
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    process.env.SESSION_SECRET = 'file-doclang-route-secret-at-least-32-characters!';
    delete process.env.MANTLE_DETACHED_DEV;
    m = await import('@mantle/db');
    await asSuperuser()(sql`insert into auth.users (id, email, password_hash, is_owner, role, display_name) values
      (${owner}, ${`${tag}-o@example.invalid`}, 'x', true, 'admin', 'Owner'),
      (${member}, ${`${tag}-m@example.invalid`}, 'x', false, 'member', 'Member'),
      (${reader}, ${`${tag}-r@example.invalid`}, 'x', false, 'member', 'Reader')`);
    await x(sql`insert into spaces (id, kind, login_id) values (${owner}, 'brain', ${owner})
      on conflict (id) do nothing`);
    await ts.runWorkspacesSwitch();
    await su(sql.raw(teamWorkspaceSql(owner)));
    const ws = await x<{ id: string; key: string | null }>(sql`
      select id::text as id, (case when is_admin then 'admin' when name = 'Team' then 'team' end) as key
        from workspaces where owner_id = ${owner}`);
    const teamWs = ws.find((w) => w.key === 'team')!.id;
    const adminWs = ws.find((w) => w.key === 'admin')!.id;
    await su(
      sql`delete from workspace_users where workspace_id = ${adminWs} and login_id in (${member}, ${reader})`,
    );
    await su(sql`insert into workspace_users (workspace_id, login_id, moderator)
      values (${teamWs}, ${member}, false) on conflict do nothing`);

    // Two folders in Admin: the PDFs, and the parts (where the .dclg goes).
    await x(sql`insert into nodes (owner_id, type, title, slug, path)
      values (${owner}, 'branch', 'files', 'files', 'files') on conflict do nothing`);
    const f = await import('@mantle/files');
    const made = await m.runAsSystem('test:file-doclang-route', () =>
      m.withCreateHome({ createWs: adminWs, privateWs: null, quiet: true }, async () => {
        const books = await f.createFolder({ ownerId: owner, parentPath: 'files', slug: 'books' });
        const parts = await f.createFolder({ ownerId: owner, parentPath: 'files', slug: 'parts' });
        const pdf = await f.upsertFile({
          ownerId: owner,
          parentPath: books.path,
          filename: 'made-up-book.pdf',
          bytes: Buffer.from(`made-up book ${tag}`),
        });
        const plain = await f.upsertFile({
          ownerId: owner,
          parentPath: books.path,
          filename: 'made-up-plain.pdf',
          bytes: Buffer.from(`made-up plain ${tag}`),
        });
        const dclg = await f.upsertFile({
          ownerId: owner,
          parentPath: parts.path,
          filename: 'made-up-book.dclg',
          bytes: Buffer.from(DCLG),
        });
        return { pdf, plain, dclg };
      }),
    );
    pdfId = made.pdf.id;
    plainId = made.plain.id;
    dclgId = made.dclg.id;
    // The .dclg is the PDF's part, made from its bytes now.
    await m.withHeads([dclgId], 'update', async (tx) => {
      await tx.execute(
        sql`update nodes set data = data || ${JSON.stringify({
          source: 'doclang',
          sourceFileId: pdfId,
          sourceSha256: made.pdf.sha256,
        })}::jsonb where id = ${dclgId}`,
      );
    });
    // A workspace holds the PDF (Write off), not the .dclg: the reader.
    const readersWs = randomUUID();
    await su(
      sql`insert into workspaces (id, owner_id, name) values (${readersWs}, ${owner}, ${`${tag} Readers`})`,
    );
    await su(sql`delete from workspace_users where login_id = ${reader}`);
    await su(sql`insert into workspace_users (workspace_id, login_id, moderator)
      values (${readersWs}, ${reader}, false)`);
    await m.withHeads([pdfId], 'update', async (tx) => {
      await tx.execute(sql`insert into item_grants (node_id, workspace_id, write)
        values (${pdfId}, ${readersWs}, false)`);
    });

    const tokens = await import('@/lib/auth/tokens');
    cookieOf = (id) => `mantle_session=${tokens.buildSessionCookie(id).value}`;
    const { createApp } = await import('@/server/app');
    app = await createApp();
  }, 240_000);

  afterAll(async () => {
    await m?.closeDb();
    await scratch?.drop();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('a login that reads both: the .dclg by the PDF, then its pages', async () => {
    const head = await doclang(owner, pdfId);
    expect(head.status, head.text).toBe(200);
    expect(head.body).toEqual({
      kind: 'doclang',
      file: { id: dclgId, filename: 'made-up-book.dclg', sizeBytes: Buffer.byteLength(DCLG) },
      current: true,
    });
    const read = await doclang(owner, pdfId, true);
    expect(read.status, read.text).toBe(200);
    expect(read.body).toMatchObject({
      kind: 'doclang',
      view: {
        version: '0.11',
        pagesLeft: 0,
        pages: [
          {
            page: 1,
            blocks: [
              { el: 'heading', level: 1, text: 'Pump List' },
              { el: 'text', kind: 'text', text: 'Made-up pumps.' },
            ],
          },
          {
            page: 2,
            blocks: [
              {
                el: 'table',
                caption: 'Pumps',
                columns: ['Tag', 'Power'],
                rows: [['P-101', '4 kW']],
              },
            ],
          },
        ],
      },
    });
  });

  it('a PDF with no .dclg: none', async () => {
    const got = await doclang(owner, plainId);
    expect(got.status, got.text).toBe(200);
    expect(got.body).toEqual({ kind: 'none' });
  });

  it('a login that does not read the PDF: 404', async () => {
    expect((await doclang(member, pdfId)).status).toBe(404);
    expect((await doclang(member, pdfId, true)).status).toBe(404);
  });

  it('a login that reads the PDF but not the .dclg: none, as by hand', async () => {
    const got = await doclang(reader, pdfId, true);
    expect(got.status, got.text).toBe(200);
    expect(got.body).toEqual({ kind: 'none' });
  });
});
