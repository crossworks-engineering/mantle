/**
 * The `pipeline-reread` task on a real migrated Postgres and a real files root.
 * CSV files are read in this process, so a run needs no parser: every fetch is
 * counted, and a run over them must make none. That is the proof of "no model
 * call": a model is only reached over the network. Site tags is a package,
 * one parser job a patch: the faked fetch runs its real step in this
 * process (pipelineRunAnswer), and that is the only job. The proof of "no extract
 * job": an extract starts from a `node_ingested` notice, and a listener on it
 * hears none during a run; the file's row (its summary, its data) and its
 * passages are the same after the run as before; and the count of pg-boss
 * jobs is the same (a real pg-boss schema is made in the scratch database,
 * as audit-read-only.db.test.ts makes one).
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test server/web/lib/maintenance/pipeline-reread.db.test.ts
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureTestAnchor } from '@mantle/db/test-support';
import { pipelineRunAnswer } from '@mantle/files/pipelines/test-job';

// The drawing readers and tools are Enterprise Edition code (switch `cad`,
// LICENSE-EE.md): on for this file, before any module reads the switch.
vi.hoisted(() => {
  process.env.MANTLE_EDITION_FEATURES = 'cad=on';
});

const URL = process.env.MANTLE_TEST_DATABASE_URL;

const h = vi.hoisted(() => ({
  /** The arguments of every buildFileDatabase call the task makes. */
  builds: [] as Record<string, unknown>[],
}));

vi.mock('@mantle/content/file-database', async (orig) => {
  const actual = await orig<typeof import('@mantle/content/file-database')>();
  return {
    ...actual,
    buildFileDatabase: (args: Parameters<typeof actual.buildFileDatabase>[0]) => {
      h.builds.push({ ...args });
      return actual.buildFileDatabase(args);
    },
  };
});

const STAMP_KEYS = ['pipeline_id', 'pipeline_version', 'pipeline_api', 'shapes'];

describe.skipIf(!URL)('pipeline-reread', () => {
  type Db = typeof import('@mantle/db');
  let m: Db;
  let f: typeof import('@mantle/files');
  let fd: typeof import('@mantle/content/file-database');
  let r: typeof import('./pipeline-reread');
  let sqlTag: typeof import('drizzle-orm').sql;
  let scratch: { url: string; drop: () => Promise<void> } | undefined;
  let listener: ReturnType<typeof postgres> | undefined;
  let anchor: string;
  const team = randomUUID();
  const FOLDER = 'files.reread';
  const root = mkdtempSync(path.join(tmpdir(), 'mantle-reread-'));
  const fetches: string[] = [];
  const heard: string[] = [];

  const su = async (q: ReturnType<typeof sqlTag>) =>
    (await import('@mantle/db/test-support')).superuserExec(scratch!.url, q);
  const x = async <T>(q: ReturnType<typeof sqlTag>): Promise<T[]> =>
    (await m.systemDb.execute(q)) as unknown as T[];
  const unique = (ext: string) => `${randomUUID().slice(0, 8)}.${ext}`;
  const sha256 = (bytes: string) => createHash('sha256').update(bytes).digest('hex');

  const upload = (name: string, bytes: string) =>
    m.withCreateHome({ createWs: team, privateWs: null }, () =>
      f.upsertFile({
        ownerId: anchor,
        parentPath: FOLDER,
        filename: name,
        bytes: Buffer.from(bytes),
      }),
    );
  /** A CSV file with a database, built as an extract builds it (stamped). */
  const built = async (bytes: string) => {
    const file = await upload(unique('csv'), bytes);
    const out = await fd.buildFileDatabase({
      fileId: file.id,
      ownerId: anchor,
      sha256: sha256(bytes),
      bytes: Buffer.from(bytes),
      filename: file.filename,
    });
    expect(out.status).toBe('built');
    return { id: file.id, sha: sha256(bytes) };
  };
  const dbPath = (file: { id: string; sha: string }) => f.fileDbPaths(file.id, file.sha)!.sqlite;
  /** Write the database's `_meta` by hand: a stamp from an older build. */
  const editMeta = (file: { id: string; sha: string }, sqlText: string) => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const db = new DatabaseSync(dbPath(file));
    db.exec(sqlText);
    db.close();
  };
  const unstamped = async (bytes: string) => {
    const file = await built(bytes);
    editMeta(file, `DELETE FROM _meta WHERE k IN (${STAMP_KEYS.map((k) => `'${k}'`).join(', ')})`);
    expect(await fd.readFileDbStamp(file.id, file.sha)).toBeNull();
    return file;
  };
  const stampOf = (file: { id: string; sha: string }) => fd.readFileDbStamp(file.id, file.sha);
  /** A run of the task, as its script runs it. */
  const run = async (...argv: string[]) => {
    const lines: string[] = [];
    h.builds.length = 0;
    const { boxPipelines } = await import('@mantle/content/pipeline-registry');
    const code = await r.runPipelineReread(
      argv,
      (line) => lines.push(line),
      () => boxPipelines(anchor),
    );
    // A notice a run sent arrives after the run: give it the time.
    await new Promise((ok) => setTimeout(ok, 300));
    return { code, lines, text: lines.join('\n') };
  };
  const scoped = (...files: { id: string }[]) => `--file=${files.map((x) => x.id).join(',')}`;
  /** The count of pg-boss jobs. */
  const jobCount = async () =>
    ((await su(sqlTag`select count(*)::int as n from pgboss.job`)) as { n: number }[])[0]!.n;
  /** The file's row and its passages, as text: what an extract would change. */
  const indexOf = async (id: string) => {
    const [row] = await x<{ row: string; passages: number }>(sqlTag`
      select to_jsonb(n)::text as row,
        (select count(*)::int from content_chunks c where c.node_id = n.id) as passages
      from nodes n where n.id = ${id}`);
    return row;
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
    fd = await import('@mantle/content/file-database');
    sqlTag = (await import('drizzle-orm')).sql;
    r = await import('./pipeline-reread');
    // A real pg-boss schema, so a job the run sent would be a row.
    const { PgBoss } = await import('pg-boss');
    const boss = new PgBoss({ connectionString: scratch.url, schema: 'pgboss' });
    await boss.start();
    await boss.stop({ graceful: false, timeout: 5_000 });
    const admin = (m.systemDb as unknown as { $client: Parameters<Db['ensureViewerRoles']>[0] })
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
    listener = postgres(scratch.url, { max: 1, prepare: false, onnotice: () => {} });
    await listener.listen('node_ingested', (id) => heard.push(id));
  }, 180_000);

  afterAll(async () => {
    await listener?.end();
    await m?.closeDb();
    await scratch?.drop();
    rmSync(root, { recursive: true, force: true });
  });

  beforeEach(() => {
    fetches.length = 0;
    vi.stubEnv('PARSER_URL', 'http://parser.test:8095');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown, init?: RequestInit) => {
        fetches.push(String(url));
        // A package (Site tags, and a spreadsheet's `sheet`): its real step in
        // this process.
        if (String(url).endsWith('/pipeline/run')) return pipelineRunAnswer(init);
        return Response.json({ ok: false, error: { code: 'unavailable' } }, { status: 503 });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('needs a pipeline by id', async () => {
    expect((await run()).code).toBe(2);
    const bad = await run('--pipeline=nope', '--apply');
    expect(bad.code).toBe(2);
    expect(bad.text).toContain('one of: sheet');
    expect((await run('--pipeline=sheet', '--file=not-an-id')).code).toBe(2);
  });

  it('a dry run lists the unstamped file and writes nothing', async () => {
    const file = await unstamped('tag,size\nP-101,50\n');
    const before = statSync(dbPath(file)).mtimeMs;
    const { code, text } = await run('--pipeline=sheet', scoped(file));
    expect(code).toBe(0);
    expect(text).toContain(`${file.id}: would read`);
    expect(text).toContain('DRY RUN: 1 to read');
    expect(h.builds).toEqual([]);
    expect(statSync(dbPath(file)).mtimeMs).toBe(before);
    expect(await stampOf(file)).toBeNull();
  });

  it('--apply stamps a file that had no stamp, with no model call and no extract job', async () => {
    const file = await unstamped('tag,size\nP-201,80\n');
    await x(sqlTag`update nodes set data = data || '{"summary":"kept as it was"}'::jsonb
      where id = ${file.id}`);
    const index = await indexOf(file.id);
    const jobs = await jobCount();
    // The control: the listener hears a notice when one is sent.
    const control = randomUUID();
    await x(sqlTag`select pg_notify('node_ingested', ${control}::text)`);
    await vi.waitFor(() => expect(heard).toContain(control));
    heard.length = 0;
    // The file's first build was a parser job too; count the re-read's only.
    fetches.length = 0;
    const { code, text } = await run('--pipeline=sheet', scoped(file), '--apply');
    expect(code).toBe(0);
    expect(text).toContain(`${file.id}: built (1 tabs, 1 rows)`);
    const csv = f.readerFor(f.BUILTIN_PIPELINES, 'csv')!;
    expect(await stampOf(file)).toEqual({
      pipeline_id: csv.id,
      pipeline_version: csv.version,
      pipeline_api: String(csv.api),
      shapes: '',
    });
    // No parse result and no decider went in: the read asks no model.
    expect(h.builds).toHaveLength(1);
    expect(Object.keys(h.builds[0]!).sort()).toEqual([
      'bytes',
      'fileId',
      'filename',
      'ownerId',
      // The box's pipelines the task holds (one read of the registry).
      'pipelines',
      'sha256',
    ]);
    // The CSV's read is the package `sheet`: one parser job, and no other.
    expect(fetches).toEqual(['http://parser.test:8095/pipeline/run']);
    expect(heard).toEqual([]);
    expect(await indexOf(file.id)).toEqual(index);
    expect(await jobCount()).toBe(jobs);
  });

  it('takes a lower version, and leaves a file at the current one', async () => {
    const older = await built('tag,size\nP-301,10\n');
    editMeta(older, `UPDATE _meta SET v = '0.9.0' WHERE k = 'pipeline_version'`);
    const current = await built('tag,size\nP-302,20\n');
    const before = statSync(dbPath(current)).mtimeMs;
    const { text } = await run('--pipeline=sheet', scoped(older, current), '--apply');
    expect(text).toContain(`${older.id}: built`);
    expect(text).toContain('1 current');
    expect(text).not.toContain(`${current.id}: reading`);
    expect((await stampOf(older))?.pipeline_version).toBe(
      f.readerFor(f.BUILTIN_PIPELINES, 'csv')!.version,
    );
    expect(statSync(dbPath(current)).mtimeMs).toBe(before);
    expect(h.builds).toHaveLength(1);
  });

  it('a file with no database is counted and left; another pipeline is not a candidate', async () => {
    const bare = await upload(unique('csv'), 'tag,size\nP-401,1\n');
    const plan = await upload(unique('xml'), '<Project></Project>');
    const { text } = await run('--pipeline=sheet', `--file=${bare.id},${plan.id}`, '--apply');
    expect(text).toContain('1 no database');
    expect(text).toContain(`${plan.id}: skipped: not-a-candidate`);
    expect(h.builds).toEqual([]);
    expect(await f.fileDbSqlitePath(bare.id, sha256('tag,size\nP-401,1\n'))).toBeNull();
  });

  it('a file named only .csv: a skip with its word, no build and no failure', async () => {
    const file = await unstamped('tag,size\nP-451,1\n');
    await x(sqlTag`update nodes set data = data || '{"filename":".csv"}'::jsonb
      where id = ${file.id}`);
    const { text } = await run('--pipeline=sheet', scoped(file), '--apply');
    expect(text).toContain(`${file.id}: skipped: no-reader`);
    expect(text).not.toContain('nothing written');
    expect(h.builds).toEqual([]);
  });

  it('the cap holds, and --after goes on', async () => {
    const files = [
      await unstamped('tag,size\nP-501,1\n'),
      await unstamped('tag,size\nP-502,2\n'),
      await unstamped('tag,size\nP-503,3\n'),
    ].sort((a, b) => (a.id < b.id ? -1 : 1));
    const first = await run('--pipeline=sheet', scoped(...files), '--limit=2', '--apply');
    expect(first.text).toContain(`cut at --limit=2; go on with --after=${files[1]!.id}`);
    expect(h.builds).toHaveLength(2);
    expect(await stampOf(files[0]!)).not.toBeNull();
    expect(await stampOf(files[1]!)).not.toBeNull();
    expect(await stampOf(files[2]!)).toBeNull();

    // The dry run is capped the same way.
    const dry = await run('--pipeline=sheet', scoped(...files), '--limit=1');
    expect(dry.text).toContain('2 current');
    expect(dry.text).toContain(`${files[2]!.id}: would read`);

    const next = await run(
      '--pipeline=sheet',
      scoped(...files),
      `--after=${files[1]!.id}`,
      '--apply',
    );
    expect(next.text).toContain(`${files[2]!.id}: built`);
    expect(await stampOf(files[2]!)).not.toBeNull();
  });

  it('drawing-pdf: the dry run lists a PDF with a sketch read, and the run skips it (sketch) before any read', async () => {
    const bytes = '%PDF-1.7 a made-up scan with a sketch read';
    const pdf = await upload(unique('pdf'), bytes);
    const file = { id: pdf.id, sha: sha256(bytes) };
    const { ensureWorkbookDoc } = await import('@mantle/content-core/table-model');
    const { writeFileDatabaseDoc } = await import('@mantle/content/table-broker');
    mkdirSync(f.fileDbsDir(), { recursive: true });
    writeFileDatabaseDoc(
      dbPath(file),
      ensureWorkbookDoc({
        tabs: fd.tabsOfSheets([
          {
            name: 'File',
            columns: [
              { name: 'Kind', type: 'text' },
              { name: 'Rules kind', type: 'text' },
              { name: 'Vision read', type: 'checkbox' },
            ],
            rows: [['scan', 'scan', true]],
          },
        ]),
      }),
      { fileId: file.id, ownerId: anchor, description: 'Built before stamps.' },
    );
    const before = statSync(dbPath(file)).mtimeMs;
    const dry = await run('--pipeline=drawing-pdf', scoped(file));
    expect(dry.code).toBe(0);
    expect(dry.text).toContain(`${file.id}: would read`);
    const apply = await run('--pipeline=drawing-pdf', scoped(file), '--apply');
    expect(apply.code).toBe(0);
    expect(apply.text).toContain(`${file.id}: skipped: sketch`);
    expect(fetches).toEqual([]);
    expect(statSync(dbPath(file)).mtimeMs).toBe(before);
  });

  it('prints no file name and no cell', async () => {
    const name = unique('csv');
    const bytes = 'tag,size\nSECRET-CELL,9\n';
    const file = await upload(name, bytes);
    await fd.buildFileDatabase({
      fileId: file.id,
      ownerId: anchor,
      sha256: sha256(bytes),
      bytes: Buffer.from(bytes),
      filename: name,
    });
    editMeta({ id: file.id, sha: sha256(bytes) }, `DELETE FROM _meta WHERE k = 'pipeline_id'`);
    const { text } = await run('--pipeline=sheet', scoped(file), '--apply');
    expect(text).toContain('built');
    for (const word of ['SECRET-CELL', name]) expect(text).not.toContain(word);
  });

  describe('an after pipeline: --pipeline=site-tags', () => {
    /** A made-up DXF with a database of a Texts tab, built as an extract
     *  builds it. Site tags is switched off in the files' workspace, so the
     *  build adds no tab and no entry: such a file was never patched. */
    const drawing = async (text: string) => {
      const name = unique('dxf');
      const bytes = `999\n${randomUUID()}\n0\nSECTION\n0\nEOF\n`;
      const file = await upload(name, bytes);
      const out = await fd.buildFileDatabase({
        fileId: file.id,
        ownerId: anchor,
        sha256: sha256(bytes),
        bytes: Buffer.from(bytes),
        filename: name,
        parsed: {
          kind: 'sheets',
          sheets: [
            {
              name: 'Texts',
              columns: [
                { name: 'Text', type: 'text' },
                { name: 'Layer', type: 'text' },
              ],
              rows: [[text, 'L']],
            },
          ],
        },
      });
      expect(out.status).toBe('built');
      return { id: file.id, sha: sha256(bytes) };
    };
    const afterOf = (file: { id: string; sha: string }) =>
      fd.readFileDbAfter(file.id, file.sha).then((a) => a?.pipelines_after);
    const site = () => f.BUILTIN_PIPELINES.find((p) => p.id === 'site-tags')!;
    beforeAll(async () => {
      const ps = await import('@mantle/content/pipeline-state');
      expect((await ps.setPipelineState(anchor, null, site(), { offIn: [team] })).ok).toBe(true);
    });
    afterAll(async () => {
      const ps = await import('@mantle/content/pipeline-state');
      await ps.setPipelineState(anchor, null, site(), { offIn: [] });
    });

    it('takes only files Site tags already patched: a file with no entry is not taken, an older entry is, a current one is left, and an option change takes it again', async () => {
      const fresh = await drawing('FIC-101');
      const patched = await drawing('EA-101');
      // The CSV and the drawings' own builds were parser jobs; count from here.
      fetches.length = 0;
      // A patch as a run on demand writes it (the task's own patch call):
      // its entry is current.
      expect(
        (
          await fd.patchFileDatabase({
            fileId: patched.id,
            ownerId: anchor,
            sha256: patched.sha,
            pipeline: site(),
          })
        ).status,
      ).toBe('patched');
      expect(await afterOf(patched)).toBe(`site-tags@${site().version}`);
      expect(await afterOf(fresh)).toBeUndefined();

      // The same set as the tool pipeline_reread: a file never patched is
      // not older, so it is counted and left, in the dry run and the run.
      const dry = await run('--pipeline=site-tags', scoped(fresh, patched));
      expect(dry.code).toBe(0);
      expect(dry.text).toContain('1 never patched');
      expect(dry.text).toContain('1 current');
      expect(dry.text).not.toContain('would read');
      const none = await run('--pipeline=site-tags', scoped(fresh, patched), '--apply');
      expect(none.text).not.toContain('patched (');
      expect(await afterOf(fresh)).toBeUndefined();

      // An entry of a lower version is older: taken and patched again.
      editMeta(patched, `UPDATE _meta SET v = 'site-tags@0.9.0' WHERE k = 'pipelines_after'`);
      const two = await run('--pipeline=site-tags', scoped(fresh, patched), '--apply');
      expect(two.text).toContain(`${patched.id}: patched (1 tabs, 1 rows)`);
      expect(two.text).toContain('1 never patched');
      expect(await afterOf(patched)).toBe(`site-tags@${site().version}`);
      // The reader's stamp is as it was; the patch built nothing.
      expect((await stampOf(patched))?.pipeline_id).toBe('drawing-cad');
      expect(h.builds).toEqual([]);
      // One job for each patch: the first, then the older one.
      expect(fetches).toEqual([
        'http://parser.test:8095/pipeline/run',
        'http://parser.test:8095/pipeline/run',
      ]);

      // An option changed: the patched file is taken again, with the hash.
      const ps = await import('@mantle/content/pipeline-state');
      expect(
        (await ps.setPipelineState(anchor, null, site(), { options: { equipment_types: ['EA'] } }))
          .ok,
      ).toBe(true);
      const hash = (await ps.pipelineStateOf(anchor, site())).optionsHash;
      const three = await run('--pipeline=site-tags', scoped(fresh, patched), '--apply');
      expect(three.text).toContain(`${patched.id}: patched`);
      expect(three.text).toContain('1 never patched');
      expect(await afterOf(patched)).toBe(`site-tags@${site().version}#${hash}`);
      await ps.setPipelineState(anchor, null, site(), { options: { equipment_types: [] } });
    });

    it('pipeline_run is the way for a file never patched: it skips it where Site tags is off, and takes it where on', async () => {
      const fresh = await drawing('FIC-201');
      const { runPipelines } = await import('@mantle/tools');
      const ps = await import('@mantle/content/pipeline-state');
      const off = await runPipelines(anchor, { file_id: fresh.id, pipeline: 'site-tags' });
      expect(off.ok && off.answer).toMatchObject({
        queued: 0,
        skipped: { 'not-attached': 1 },
        choices: [expect.objectContaining({ pipeline: 'site-tags', files: 0 })],
      });
      expect((await ps.setPipelineState(anchor, null, site(), { offIn: [] })).ok).toBe(true);
      try {
        const on = await runPipelines(anchor, { file_id: fresh.id, pipeline: 'site-tags' });
        expect(on.ok && on.answer).toMatchObject({
          queued: 0,
          skipped: {},
          choices: [expect.objectContaining({ pipeline: 'site-tags', files: 1 })],
        });
      } finally {
        await ps.setPipelineState(anchor, null, site(), { offIn: [team] });
      }
    });
  });
});
