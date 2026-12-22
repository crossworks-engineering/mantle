/**
 * The watcher's boot scan: a file copied in while the
 * worker was down has no row, and the scan finds it by name alone. Against a
 * real, migrated Postgres:
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test packages/files/src/disk-scan.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asSuperuser } from '@mantle/db/test-support';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

describe.skipIf(!URL)('scanDiskForMissingFiles', () => {
  type Db = typeof import('@mantle/db');
  let m: Db;
  let scan: typeof import('./disk-scan').scanDiskForMissingFiles;
  let sync: typeof import('./ops').syncFileFromDisk;
  let sqlTag: typeof import('drizzle-orm').sql;
  let root: string;
  let prevRoot: string | undefined;
  const owner = randomUUID();
  const other = randomUUID();
  const tag = `scan-${owner.slice(0, 8)}`;
  const label = tag.replace(/-/g, '_');
  const top = `files.${label}`;

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    prevRoot = process.env.MANTLE_FILES_ROOT;
    root = await mkdtemp(path.join(tmpdir(), 'mantle-scan-'));
    process.env.MANTLE_FILES_ROOT = root;
    m = await import('@mantle/db');
    scan = (await import('./disk-scan')).scanDiskForMissingFiles;
    sync = (await import('./ops')).syncFileFromDisk;
    sqlTag = (await import('drizzle-orm')).sql;
    for (const id of [owner, other]) {
      await asSuperuser()(sqlTag`
        insert into auth.users (id, email, password_hash, role)
        values (${id}, ${`${id.slice(0, 8)}@example.invalid`}, 'x', 'admin')`);
      await m.db.execute(
        sqlTag`insert into spaces (id, kind, login_id) values (${id}, 'brain', ${id})`,
      );
    }
    await m.db.execute(sqlTag`
      insert into nodes (owner_id, type, title, slug, path) values
        (${owner}, 'branch', 'files', 'files', 'files'),
        (${owner}, 'branch', ${tag}, ${tag}, ${top}::ltree)
      on conflict do nothing`);
    // Rows the brain holds: one by the owner, one by another login, one
    // whose name differs from the disk name in case only.
    await m.db.execute(sqlTag`
      insert into nodes (owner_id, type, title, slug, path, data) values
        (${owner}, 'file', 'known.txt', 'known.txt', ${top}::ltree, '{"filename":"known.txt"}'::jsonb),
        (${other}, 'file', 'theirs.txt', 'theirs.txt', ${top}::ltree, '{"filename":"theirs.txt"}'::jsonb),
        (${owner}, 'file', 'Plan.PDF', 'Plan.PDF', ${top}::ltree, '{"filename":"Plan.PDF"}'::jsonb),
        (${owner}, 'file', 'old.txt', null, ${top}::ltree, '{"filename":"old.txt"}'::jsonb)`);
    const dir = path.join(root, tag);
    await mkdir(path.join(dir, 'new-sub', 'b', 'c', 'd', 'e'), { recursive: true });
    await mkdir(path.join(dir, '.git'), { recursive: true });
    await writeFile(path.join(dir, 'known.txt'), 'held');
    // An older row with no slug: its name is read from its data.
    await writeFile(path.join(dir, 'old.txt'), 'held, no slug');
    // A directory named as no folder can be: the sync refuses its files.
    await mkdir(path.join(dir, 'Project Docs'), { recursive: true });
    await writeFile(path.join(dir, 'Project Docs', 'spec.txt'), 'refused');
    await writeFile(path.join(dir, 'theirs.txt'), 'held by another login');
    await writeFile(path.join(dir, 'plan.pdf'), 'held, other case');
    await writeFile(path.join(dir, 'landed.txt'), 'copied in while down');
    await writeFile(path.join(dir, 'new-sub', 'deep.md'), 'in a folder with no row');
    await writeFile(path.join(dir, '.DS_Store'), 'chaff');
    await writeFile(path.join(dir, 'notes.txt~'), 'chaff');
    await writeFile(path.join(dir, '.git', 'HEAD'), 'chaff folder');
    // Five folders below files (the test's own folder is the first): the
    // deepest the tree allows, so the scan takes it.
    await writeFile(path.join(dir, 'new-sub', 'b', 'c', 'd', 'level-five.txt'), 'taken');
    // Six folders below files: the tree allows five, the sync refuses it.
    await writeFile(path.join(dir, 'new-sub', 'b', 'c', 'd', 'e', 'too-deep.txt'), 'refused');
  }, 60_000);

  afterAll(async () => {
    await m.db.execute(sqlTag`delete from nodes where owner_id in (${owner}, ${other})`);
    await m.db.execute(
      sqlTag`delete from spaces where id in (${owner}, ${other}) or login_id in (${owner}, ${other})`,
    );
    await asSuperuser()(sqlTag`delete from auth.users where id in (${owner}, ${other})`);
    if (prevRoot === undefined) delete process.env.MANTLE_FILES_ROOT;
    else process.env.MANTLE_FILES_ROOT = prevRoot;
    await rm(root, { recursive: true, force: true });
  });

  it('returns only the files with no row, by folder and name in any case', async () => {
    const res = await scan();
    const mine = res.missing.filter((p) => p.startsWith(path.join(root, tag) + path.sep));
    expect(mine).toEqual([
      path.join(root, tag, 'landed.txt'),
      path.join(root, tag, 'new-sub', 'b', 'c', 'd', 'level-five.txt'),
      path.join(root, tag, 'new-sub', 'deep.md'),
    ]);
    // The too-deep file and the one in `Project Docs` are counted, not tried.
    expect(res.unfit).toBe(2);
    expect(res.onDisk).toBe(7);
  });

  it('opens no file it compares: a held file that cannot be read is not missing', async () => {
    // A read of known.txt would fail now. The scan reads names only.
    await chmod(path.join(root, tag, 'known.txt'), 0o000);
    try {
      const res = await scan();
      expect(res.missing).not.toContain(path.join(root, tag, 'known.txt'));
    } finally {
      await chmod(path.join(root, tag, 'known.txt'), 0o644);
    }
  });

  it('a missing file synced once is not missing at the next start', async () => {
    const res = await scan();
    for (const abs of res.missing.filter((p) => p.includes(tag))) {
      const rel = path.relative(root, abs).split(path.sep);
      const filename = rel.pop()!;
      await sync({
        ownerId: owner,
        parentPath: ['files', ...rel.map((s) => s.replace(/-/g, '_'))].join('.'),
        filename,
        bytes: Buffer.from('x'),
        diskPath: abs,
      });
    }
    const again = await scan();
    expect(again.missing.filter((p) => p.includes(tag))).toEqual([]);
  });
});
