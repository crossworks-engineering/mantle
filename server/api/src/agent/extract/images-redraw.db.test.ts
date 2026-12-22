/**
 * A drawing's stored render is drawn again on a person's read again
 * (images.ts maybeExtractEmbeddedImages, `redraw`), on a migrated scratch
 * database with both checks on, run as the extract queue runs it:
 *
 *  - a DWG, DXF or DGN whose render was saved BEFORE a person's read again is
 *    opened again; one saved after it, one with no read again, and a file
 *    that is no drawing are not (no parser work, no vision work);
 *  - a render that is the same picture changes nothing;
 *  - another picture goes into the node of the render kept: same folder,
 *    same name, that node only (`expectId`), with overwrite, so the write is
 *    a version of it and the file never has two renders.
 *
 * A DGN reader fix (2026-12-02) took false lines out of the line data, and
 * every stored render kept them: a full read again never drew a render again.
 *
 * The byte load, the parser's pictures and the file write are stubbed.
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test server/api/src/agent/extract/images-redraw.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderIsOlderThan } from './images';

// The drawing readers and tools are Enterprise Edition code (switch `cad`,
// LICENSE-EE.md): on for this file, before any module reads the switch.
vi.hoisted(() => {
  process.env.MANTLE_EDITION_FEATURES = 'cad=on';
});

const URL = process.env.MANTLE_TEST_DATABASE_URL;
const h = vi.hoisted(() => ({
  opened: [] as string[],
  writes: [] as Array<Record<string, unknown>>,
  renderSha: '',
}));

vi.mock('./file-bytes', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./file-bytes')>();
  return {
    ...actual,
    loadFileBytes: async (node: { id: string; data: { filename: string } }) => {
      h.opened.push(node.id);
      const filename = node.data.filename;
      return { bytes: Buffer.from('made-up drawing'), ext: filename.split('.').pop()!, filename };
    },
  };
});
vi.mock('./trace', () => ({
  stepInOwnTrace: async (
    _o: unknown,
    _n: unknown,
    _i: unknown,
    fn: (x: { setMeta(): void; setError(): void }) => unknown,
  ) => fn({ setMeta() {}, setError() {} }),
}));
vi.mock('@mantle/files/embedded-images', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mantle/files/embedded-images')>();
  return {
    ...actual,
    // The parser's one render of the drawing, with the sha256 the test names.
    extractEmbeddedImages: async () => ({
      images: [
        {
          bytes: Buffer.from(`render ${h.renderSha}`),
          ext: 'png',
          ordinal: 1,
          sha256: h.renderSha,
          essential: true,
          provenance: 'sidecar_render',
        },
      ],
      rejected: 0,
      candidates: 1,
    }),
  };
});
vi.mock('@mantle/files', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mantle/files')>();
  return {
    ...actual,
    upsertFile: async (args: Record<string, unknown>) => {
      h.writes.push(args);
      return { id: args.expectId ?? randomUUID() };
    },
  };
});

describe('the rule: a render older than a read again', () => {
  const at = new Date('2026-12-02T09:00:00Z');
  it('is drawn again only when it was saved before the read again', () => {
    expect(renderIsOlderThan(at, new Date('2026-12-02T08:00:00Z'))).toBe(true);
    expect(renderIsOlderThan(at, '2026-12-01T08:00:00Z')).toBe(true);
    expect(renderIsOlderThan(at, new Date('2026-12-02T09:00:01Z'))).toBe(false);
    expect(renderIsOlderThan(at, at)).toBe(false);
  });
  it('no read again, no render or a time that does not parse: never', () => {
    expect(renderIsOlderThan(null, new Date())).toBe(false);
    expect(renderIsOlderThan(at, null)).toBe(false);
    expect(renderIsOlderThan(at, 'not a time')).toBe(false);
  });
});

describe.skipIf(!URL)("a drawing's render after a person's read again", () => {
  type Ts = typeof import('@mantle/db/test-support');
  let scratch: Awaited<ReturnType<Ts['createMigratedScratchDatabase']>> | undefined;
  let m: typeof import('@mantle/db');
  let maybeExtractEmbeddedImages: typeof import('./images').maybeExtractEmbeddedImages;
  const owner = randomUUID();
  const tag = `imrd${randomUUID().slice(0, 6)}`;
  const BYTES = 'c'.repeat(64);
  const OLD = 'd'.repeat(64);
  const NEW = 'e'.repeat(64);
  const HOUR = 3_600_000;
  const extract = <T>(fn: () => Promise<T>) => m.runAsSystem('queue:extract', fn) as Promise<T>;
  const x = async <T>(q: ReturnType<typeof sql>): Promise<T[]> =>
    (await m.systemDb.execute(q)) as unknown as T[];

  /** A file of `ext` with one stored render (sha256 OLD) of its bytes, and a
   *  read again `readAgainMs` from now (null: none). */
  const drawing = async (ext: string, readAgainMs: number | null) => {
    const id = randomUUID();
    const image = randomUUID();
    const filename = `${tag}-${id.slice(0, 8)}.${ext}`;
    const data = {
      filename,
      sha256: BYTES,
      ...(readAgainMs === null ? {} : { read_again: Date.now() + readAgainMs }),
    };
    await x(sql`insert into nodes (id, owner_id, type, title, path, data) values
      (${id}, ${owner}, 'file', ${filename}, 'files', ${JSON.stringify(data)}::jsonb)`);
    await x(sql`insert into nodes (id, owner_id, type, title, path, data, tags) values
      (${image}, ${owner}, 'file', ${`${filename} render`}, 'files',
       ${JSON.stringify({
         filename: `${image}.png`,
         sha256: OLD,
         sourceFileId: id,
         sourceSha256: BYTES,
         sourceOrdinal: 1,
         provenance: 'sidecar_render',
       })}::jsonb,
       array['file', 'extracted-image'])`);
    const node = {
      id,
      ownerId: owner,
      type: 'file',
      title: filename,
      path: 'files',
      loginId: null,
      data,
    } as unknown as typeof import('@mantle/db').nodes.$inferSelect;
    return { node, image };
  };

  beforeAll(async () => {
    process.env.MANTLE_ACTOR_CHECK = 'on';
    process.env.MANTLE_TEST_EDIT_CHECK = 'on';
    const ts: Ts = await import('@mantle/db/test-support');
    scratch = await ts.createMigratedScratchDatabase(URL!);
    process.env.DATABASE_URL = scratch.url;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    m = await import('@mantle/db');
    ({ maybeExtractEmbeddedImages } = await import('./images'));
    await x(sql`insert into auth.users (id, email, password_hash, is_owner, role, display_name)
      values (${owner}, ${`${tag}-o@example.invalid`}, 'x', true, 'admin', 'Owner')`);
    await x(sql`insert into spaces (id, kind, login_id) values (${owner}, 'brain', ${owner})
      on conflict (id) do nothing`);
    await ts.runWorkspacesSwitch();
  }, 240_000);

  afterAll(async () => {
    process.env.MANTLE_ACTOR_CHECK = 'warn';
    delete process.env.MANTLE_TEST_EDIT_CHECK;
    await m?.closeDb();
    await scratch?.drop();
  });

  beforeEach(() => {
    h.opened.length = 0;
    h.writes.length = 0;
    h.renderSha = NEW;
  });

  it('no read again, or one before the render was saved: the drawing is not opened', async () => {
    for (const readAgain of [null, -HOUR]) {
      const { node } = await drawing('dgn', readAgain);
      await extract(() => maybeExtractEmbeddedImages(node, owner, 10));
      expect(h.opened, String(readAgain)).toEqual([]);
      expect(h.writes, String(readAgain)).toEqual([]);
      h.opened.length = 0;
    }
  });

  it('a file that is no drawing is not opened by a read again', async () => {
    const { node } = await drawing('docx', HOUR);
    await extract(() => maybeExtractEmbeddedImages(node, owner, 10));
    expect(h.opened).toEqual([]);
    expect(h.writes).toEqual([]);
  });

  it('a read again after the render: another picture goes into the render’s own node', async () => {
    for (const ext of ['dgn', 'dwg', 'dxf']) {
      h.opened.length = 0;
      h.writes.length = 0;
      const { node, image } = await drawing(ext, HOUR);
      await extract(() => maybeExtractEmbeddedImages(node, owner, 10));
      expect(h.opened, ext).toEqual([node.id]);
      expect(h.writes, ext).toHaveLength(1);
      expect(h.writes[0], ext).toMatchObject({
        ownerId: owner,
        parentPath: 'files',
        filename: `${image}.png`,
        overwrite: true,
        expectId: image,
      });
      expect(Buffer.isBuffer(h.writes[0]!.bytes), ext).toBe(true);
    }
  });

  it('a read again after the render: the same picture changes nothing', async () => {
    h.renderSha = OLD;
    const { node } = await drawing('dgn', HOUR);
    await extract(() => maybeExtractEmbeddedImages(node, owner, 10));
    expect(h.opened).toEqual([node.id]);
    expect(h.writes).toEqual([]);
  });
});
