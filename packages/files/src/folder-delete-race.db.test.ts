/**
 * A folder delete racing an upload into a folder of the same name, from
 * another request. The delete's directory goes aside and then away; an
 * upload that made the folder again and put its file in must keep its
 * bytes. Before the fix the directory moved aside only after the delete
 * had committed: an upload that landed in that gap put its bytes in the
 * old directory, and the delete took them with it (a row with no bytes).
 *
 * The gap is made sure here: setFolderAside first lets the other request
 * run (for up to two seconds), then does its work.
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test packages/files/src/folder-delete-race.db.test.ts
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { asSuperuser } from '@mantle/db/test-support';

/** Another request, started by the test (so it runs outside the delete's
 *  own transaction context) and let go just before a folder's directory
 *  goes aside: `open` lets it start, `done` is its end. */
const gap: { open: (() => void) | null; done: Promise<unknown> | null } = {
  open: null,
  done: null,
};

vi.mock('./disk', async (importOriginal) => {
  const disk = await importOriginal<typeof import('./disk')>();
  return {
    ...disk,
    setFolderAside: async (ltreePath: string) => {
      const open = gap.open;
      gap.open = null;
      if (open) {
        open();
        // Not awaited to the end: under the fixed delete this request waits
        // on the delete's lock, and the delete must go on.
        await Promise.race([gap.done, new Promise((r) => setTimeout(r, 2000))]);
      }
      return disk.setFolderAside(ltreePath);
    },
  };
});

const URL = process.env.MANTLE_TEST_DATABASE_URL;

describe.skipIf(!URL)('a folder delete never takes the bytes of an upload into its name', () => {
  type Db = typeof import('@mantle/db');
  type Files = typeof import('./index');
  let m: Db;
  let files: Files;
  let sqlTag: typeof import('drizzle-orm').sql;
  let root: string;
  let prevRoot: string | undefined;
  const owner = randomUUID();
  const tag = `folder-race-${owner.slice(0, 8)}`;
  const top = `files.${tag.replace(/-/g, '_')}`;
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

  const folderId = async (p: string) =>
    (
      (await m.db.execute(sqlTag`
        select id::text as id from nodes
         where owner_id = ${owner} and type = 'branch' and path = ${p}::ltree`)) as unknown as {
        id: string;
      }[]
    )[0]?.id ?? null;
  const filesIn = async (p: string) =>
    (await m.db.execute(sqlTag`
      select data->>'filename' as name, data->>'sha256' as sha from nodes
       where owner_id = ${owner} and type = 'file' and path = ${p}::ltree
       order by 1`)) as unknown as { name: string; sha: string }[];

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    prevRoot = process.env.MANTLE_FILES_ROOT;
    root = await mkdtemp(path.join(tmpdir(), 'mantle-folder-race-'));
    process.env.MANTLE_FILES_ROOT = root;
    m = await import('@mantle/db');
    files = await import('./index');
    sqlTag = (await import('drizzle-orm')).sql;
    await asSuperuser()(sqlTag`
      insert into auth.users (id, email, password_hash, role)
      values (${owner}, ${`${tag}@example.invalid`}, 'x', 'admin')`);
    await m.db.execute(sqlTag`
      insert into spaces (id, kind, login_id) values (${owner}, 'brain', ${owner})`);
    await files.ensureFilesRootBranch(owner);
    await files.createFolder({ ownerId: owner, parentPath: 'files', slug: tag });
  }, 60_000);

  afterAll(async () => {
    gap.open = null;
    await m.db.execute(sqlTag`delete from nodes where owner_id = ${owner}`);
    await m.db.execute(sqlTag`delete from spaces where id = ${owner} or login_id = ${owner}`);
    await m.db.execute(sqlTag`delete from auth.users where id = ${owner}`);
    if (prevRoot === undefined) delete process.env.MANTLE_FILES_ROOT;
    else process.env.MANTLE_FILES_ROOT = prevRoot;
    await rm(root, { recursive: true, force: true });
  });

  it('an upload that makes the folder again and files into it keeps its bytes', async () => {
    const sub = `${top}.box`;
    // The folder as a member left it: its files deleted, the folder empty.
    await files.createFolder({ ownerId: owner, parentPath: top, slug: 'box' });
    const old = await files.upsertFile({
      ownerId: owner,
      parentPath: sub,
      filename: 'a.txt',
      bytes: Buffer.from('the same bytes'),
    });
    expect(await files.deleteFileById({ ownerId: owner, fileId: old.id })).toMatchObject({
      ok: true,
    });
    const id = await folderId(sub);
    expect(id).not.toBeNull();

    // The other request: the member uploads the folder again, the same
    // name, the same file.
    const bytes = Buffer.from('the same bytes');
    const opened = new Promise<void>((r) => (gap.open = r));
    const upload = (async () => {
      await opened;
      await files.ensureFolderPath({ ownerId: owner, path: sub });
      return files.upsertFile({ ownerId: owner, parentPath: sub, filename: 'a.txt', bytes });
    })().catch((e: unknown) => e);
    gap.done = upload;

    expect(await files.deleteFolder({ ownerId: owner, folderId: id! })).toEqual({ ok: true });
    expect(gap.open, 'the delete let the other request go').toBeNull();
    const done = await upload;

    // Whatever order the two landed in: a file row there has its bytes.
    const rows = await filesIn(sub);
    if (done instanceof Error) {
      // An upload refused cleanly is fine: no row was left behind.
      expect(rows).toEqual([]);
    } else {
      expect(rows).toEqual([{ name: 'a.txt', sha: sha(bytes) }]);
      expect(await folderId(sub)).not.toBeNull();
      const onDisk = await readFile(files.diskPathForFile(sub, 'a.txt')!).catch(() => null);
      expect(onDisk, 'the new file row has its bytes on disk').not.toBeNull();
      expect(sha(onDisk!)).toBe(sha(bytes));
    }
  }, 30_000);

  it('deletes and uploads of one folder running free: every file row has its bytes', async () => {
    for (let round = 0; round < 8; round++) {
      const slug = `free-${round}`;
      const sub = `${top}.free_${round}`;
      await files.createFolder({ ownerId: owner, parentPath: top, slug });
      const id = await folderId(sub);
      const bytes = Buffer.from(`round ${round}`);
      const [, upload] = await Promise.allSettled([
        files.deleteFolder({ ownerId: owner, folderId: id! }),
        (async () => {
          await new Promise((r) => setTimeout(r, round * 3));
          await files.ensureFolderPath({ ownerId: owner, path: sub });
          return files.upsertFile({ ownerId: owner, parentPath: sub, filename: 'b.txt', bytes });
        })(),
      ]);
      const rows = await filesIn(sub);
      if (upload.status === 'rejected') {
        expect(rows, `round ${round}`).toEqual([]);
        continue;
      }
      expect(rows, `round ${round}`).toEqual([{ name: 'b.txt', sha: sha(bytes) }]);
      const onDisk = await readFile(files.diskPathForFile(sub, 'b.txt')!).catch(() => null);
      expect(onDisk, `round ${round}: the file row has its bytes on disk`).not.toBeNull();
    }
  }, 60_000);
});
