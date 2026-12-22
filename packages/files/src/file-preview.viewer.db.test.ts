/**
 * A file's preview (./file-preview.ts): the render its Reader drew, named on
 * the file row, read in the caller's scope. On a scratch database migrated
 * to workspaces, with a real member login (withViewer):
 *
 *  - a drawing with a render of its bytes now has a preview: that image file;
 *  - only a render (`sidecar_render`): a picture found in the file is none;
 *  - only of the bytes now: a render of older bytes is none, and a render
 *    from before the sha256 stamp counts until the bytes are replaced;
 *  - a DWF's first sheet (the lowest ordinal);
 *  - a file that is no drawing is not asked for, and one call asks for one
 *    page of drawings at most;
 *  - a member who reads the drawing and not the render gets no preview: the
 *    caller's scope decides, though the renders' ids are found by the named
 *    system step (the index of data.sourceFileId is not used in a scope);
 *  - a drawing the caller does not read is not asked for;
 *  - the file rows of a list carry it (withFileStatus).
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test packages/files/src/file-preview.viewer.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { superuserExec, teamWorkspaceSql } from '@mantle/db/test-support';

// The drawing readers and tools are Enterprise Edition code (switch `cad`,
// LICENSE-EE.md): on for this file, before any module reads the switch.
vi.hoisted(() => {
  process.env.MANTLE_EDITION_FEATURES = 'cad=on';
});

const URL = process.env.MANTLE_TEST_DATABASE_URL;

describe.skipIf(!URL)("a file's preview", () => {
  type Db = typeof import('@mantle/db');
  let m: Db;
  let filePreviewsOf: typeof import('./file-preview').filePreviewsOf;
  let withFileStatus: typeof import('./file-db-list').withFileStatus;
  let sqlTag: typeof import('drizzle-orm').sql;
  let scratch: { url: string; drop: () => Promise<void> } | null = null;
  const owner = randomUUID();
  const member = randomUUID();
  const label = `fpv${randomUUID().slice(0, 8)}`;
  /** A folder Team holds, and one nobody holds (Admin's alone). */
  const teamPath = `files.${label}_team`;
  const plainPath = `files.${label}_plain`;
  const A = 'a'.repeat(64);
  const B = 'b'.repeat(64);

  const node = async (path: string, title: string, data: Record<string, unknown>) => {
    const id = randomUUID();
    await m.systemDb.execute(sqlTag`
      insert into nodes (id, owner_id, type, title, path, data, tags)
      values (${id}, ${owner}, 'file', ${title}, ${path}::ltree,
              ${JSON.stringify({ filename: title, ...data })}::jsonb, '{}')`);
    return id;
  };
  /** A file of `filename` whose bytes now are `sha`. */
  const file = (filename: string, sha: string | null, extra: Record<string, unknown> = {}) =>
    node(teamPath, filename, { ...(sha ? { sha256: sha } : {}), ...extra });
  /** A picture made from `fileId`, in `path`. */
  const picture = (fileId: string, data: Record<string, unknown>, path = teamPath) =>
    node(path, `${randomUUID().slice(0, 8)}.png`, { sourceFileId: fileId, ...data });
  const render = { provenance: 'sidecar_render', sourceOrdinal: 1 };

  const previews = (login: string, rows: { id: string; filename: string }[]) =>
    m.withViewer({ login }, () => filePreviewsOf(rows));
  const previewOf = async (login: string, id: string, filename: string) =>
    (await previews(login, [{ id, filename }])).get(id)?.fileId ?? null;

  beforeAll(async () => {
    const ts = await import('@mantle/db/test-support');
    scratch = await ts.createMigratedScratchDatabase(URL!);
    process.env.DATABASE_URL = scratch.url;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    m = await import('@mantle/db');
    ({ filePreviewsOf } = await import('./file-preview'));
    ({ withFileStatus } = await import('./file-db-list'));
    sqlTag = (await import('drizzle-orm')).sql;
    const su = (q: Parameters<typeof superuserExec>[1]) => superuserExec(scratch!.url, q);
    await m.systemDb.execute(sqlTag`
      insert into auth.users (id, email, password_hash, is_owner, role)
      values (${owner}, ${`${label}-owner@example.invalid`}, 'x', true, 'admin')`);
    await m.systemDb.execute(sqlTag`
      insert into spaces (id, kind, login_id) values (${owner}, 'brain', ${owner})
      on conflict (id) do nothing`);
    await ts.runWorkspacesSwitch();
    await su(teamWorkspaceSql(owner));
    const team = (
      (await m.systemDb.execute(sqlTag`
        select id::text as id from workspaces
         where owner_id = ${owner} and name = 'Team' and not is_admin`)) as unknown as {
        id: string;
      }[]
    )[0]!.id;
    await m.systemDb.execute(sqlTag`
      insert into auth.users (id, email, password_hash, role)
      values (${member}, ${`${label}-m@example.invalid`}, 'x', 'member')`);
    await su(sqlTag`
      insert into workspace_users (workspace_id, login_id) values (${team}, ${member})`);
    const teamFolder = randomUUID();
    await m.systemDb.execute(sqlTag`
      insert into nodes (id, owner_id, type, title, path, data, tags) values
        (${randomUUID()}, ${owner}, 'branch', 'Files', 'files', '{}'::jsonb, '{}'),
        (${teamFolder}, ${owner}, 'branch', 'team', ${teamPath}::ltree, '{}'::jsonb, '{}'),
        (${randomUUID()}, ${owner}, 'branch', 'plain', ${plainPath}::ltree, '{}'::jsonb, '{}')
      on conflict do nothing`);
    // Team holds the one folder, and so what is put in it.
    await m.withSubtreeHeads(teamFolder, [], (tx) =>
      tx.execute(sqlTag`insert into item_grants (node_id, workspace_id, write)
                        values (${teamFolder}, ${team}, true) on conflict do nothing`),
    );
  }, 240_000);

  afterAll(async () => {
    await m?.closeDb();
    await scratch?.drop();
  }, 60_000);

  it('a drawing with a render of its bytes now: the render, for the Admin and a member', async () => {
    for (const ext of ['dwg', 'dxf', 'dgn']) {
      const name = `a.${ext}`;
      const id = await file(name, A);
      const img = await picture(id, { ...render, sourceSha256: A });
      expect(await previewOf(owner, id, name), ext).toBe(img);
      expect(await previewOf(member, id, name), ext).toBe(img);
    }
  });

  it('a picture found in the file is no preview: only a render is', async () => {
    const id = await file('b.dwg', A);
    await picture(id, { sourceOrdinal: 1, sourceSha256: A });
    await picture(id, { sourceOrdinal: 2, sourceSha256: A, provenance: 'embedded_thumbnail' });
    expect(await previewOf(owner, id, 'b.dwg')).toBeNull();
  });

  it('a render of older bytes is no preview', async () => {
    const id = await file('c.dgn', B, { replaced_at: new Date().toISOString() });
    await picture(id, { ...render, sourceSha256: A });
    expect(await previewOf(owner, id, 'c.dgn')).toBeNull();
  });

  it('a render from before the sha256 stamp counts until the bytes are replaced', async () => {
    const kept = await file('d.dwg', A);
    const img = await picture(kept, render);
    expect(await previewOf(owner, kept, 'd.dwg')).toBe(img);
    const replaced = await file('e.dwg', B, {
      replaced_at: new Date(Date.now() + 3_600_000).toISOString(),
    });
    await picture(replaced, render);
    expect(await previewOf(owner, replaced, 'e.dwg')).toBeNull();
  });

  it("a DWF's first sheet", async () => {
    const id = await file('f.dwf', A);
    await picture(id, { ...render, sourceOrdinal: 2, sourceSha256: A });
    const first = await picture(id, { ...render, sourceOrdinal: 1, sourceSha256: A });
    await picture(id, { ...render, sourceOrdinal: 10, sourceSha256: A });
    expect(await previewOf(owner, id, 'f.dwf')).toBe(first);
  });

  it('a file that is no drawing is not asked for', async () => {
    const id = await file('g.docx', A);
    await picture(id, { ...render, sourceSha256: A });
    expect(await previewOf(owner, id, 'g.docx')).toBeNull();
  });

  it('one read gives the previews of a whole list', async () => {
    const one = await file('h.dwg', A);
    const two = await file('i.dgn', A);
    const none = await file('j.dxf', A);
    const imgOne = await picture(one, { ...render, sourceSha256: A });
    const imgTwo = await picture(two, { ...render, sourceSha256: A });
    const got = await previews(owner, [
      { id: one, filename: 'h.dwg' },
      { id: two, filename: 'i.dgn' },
      { id: none, filename: 'j.dxf' },
    ]);
    expect(Object.fromEntries(got)).toEqual({
      [one]: { fileId: imgOne },
      [two]: { fileId: imgTwo },
    });
  });

  it('a member who does not read the render gets no preview; the Admin does', async () => {
    const id = await file('k.dwg', A);
    // The render sits in a folder Team does not hold.
    const img = await picture(id, { ...render, sourceSha256: A }, plainPath);
    expect(await previewOf(owner, id, 'k.dwg')).toBe(img);
    expect(await previewOf(member, id, 'k.dwg')).toBeNull();
    // A drawing has one preview, its first render: a second render the
    // member reads does not stand in for it.
    await picture(id, { ...render, sourceOrdinal: 2, sourceSha256: A });
    expect(await previewOf(owner, id, 'k.dwg')).toBe(img);
    expect(await previewOf(member, id, 'k.dwg')).toBeNull();
  });

  it('of two renders of one sheet, the newest', async () => {
    const id = await file('p.dwg', A);
    // Two inserts, so two times: the later one is the newer render.
    await picture(id, { ...render, sourceSha256: A });
    const newer = await picture(id, { ...render, sourceSha256: A });
    expect(await previewOf(owner, id, 'p.dwg')).toBe(newer);
  });

  it('a drawing the caller does not read is not asked for', async () => {
    // A drawing and its render in the folder Team does not hold.
    const id = await node(plainPath, 'l.dwg', { sha256: A });
    const img = await picture(id, { ...render, sourceSha256: A }, plainPath);
    expect(await previewOf(owner, id, 'l.dwg')).toBe(img);
    expect(await previewOf(member, id, 'l.dwg')).toBeNull();
  });

  it('an upper-case extension is a drawing too', async () => {
    const id = await file('M.DWG', A);
    const img = await picture(id, { ...render, sourceSha256: A });
    expect(await previewOf(member, id, 'M.DWG')).toBe(img);
  });

  it('one call asks for one page of drawings at most, in the list order', async () => {
    const { FILE_PREVIEWS_MAX, previewIdsAsked } = await import('./file-preview');
    const { FOLDER_FILES_PAGE_MAX } = await import('./ops/queries');
    expect(FILE_PREVIEWS_MAX).toBe(FOLDER_FILES_PAGE_MAX);
    const rows = Array.from({ length: FILE_PREVIEWS_MAX + 5 }, (_, i) => [
      { id: `d${i}`, filename: `d${i}.dwg` },
      { id: `t${i}`, filename: `t${i}.txt` },
    ]).flat();
    const asked = previewIdsAsked(rows);
    expect(asked).toHaveLength(FILE_PREVIEWS_MAX);
    expect(asked.slice(0, 2)).toEqual(['d0', 'd1']);
    expect(asked.at(-1)).toBe(`d${FILE_PREVIEWS_MAX - 1}`);
    expect(previewIdsAsked([{ id: 'x', filename: 'x.pdf' }])).toEqual([]);
    // A raster or plot drawing is asked for too: its Reader draws its sheet.
    expect(
      previewIdsAsked(
        ['a.tif', 'b.TIFF', 'c.smf', 'd.000', 'e.png', 'f.dwfx'].map((filename) => ({
          id: filename,
          filename,
        })),
      ),
    ).toEqual(['a.tif', 'b.TIFF', 'c.smf', 'd.000']);
  });

  it('the file rows of a list carry it (withFileStatus), in a member scope', async () => {
    const id = await file('n.dxf', A);
    const img = await picture(id, { ...render, sourceSha256: A });
    const plain = await file('o.dxf', A);
    const row = (rowId: string, filename: string) => ({
      id: rowId,
      filename,
      sha256: A,
      extraction: { state: 'pending' as const },
    });
    const rows = await m.withViewer({ login: member }, () =>
      withFileStatus([row(id, 'n.dxf'), row(plain, 'o.dxf')], new Set<string>()),
    );
    expect(rows.map((r) => r.preview)).toEqual([{ fileId: img }, undefined]);
    expect('preview' in rows[1]!).toBe(false);
    // A caller that keeps the status alone asks no preview.
    const bare = await m.withViewer({ login: member }, () =>
      withFileStatus([row(id, 'n.dxf')], new Set<string>(), undefined, { preview: false }),
    );
    expect('preview' in bare[0]!).toBe(false);
    expect(bare[0]!.status).toBeDefined();
  });
});
