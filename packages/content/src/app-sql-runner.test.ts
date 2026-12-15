/**
 * The app SQL runner (audit 2026-09-27): app SQL runs in a child process with an
 * engine authorizer, a time limit, a row cap and a size cap, so neither a
 * clever statement nor an endless one can escape the file or freeze the
 * server. Real SQLite files in a temp dir; no Postgres.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  APP_SCHEMA_TIMEOUT_MS,
  APP_SQL_DEFAULT_MAX_DB_MB,
  APP_SQL_MAX_CHILDREN,
  APP_SQL_MAX_ROWS,
  APP_SQL_MAX_WAITING_PER_CALLER,
  AppSqlBusyError,
  AppSqlError,
  __setRefusalPaceForTests,
  appSqlChildPids,
  appSqlMaxDbBytes,
  appSqlTimeoutMs,
  copyAppDbFile,
  runAppSql,
  runAppSqlBatch,
} from './app-sql-runner';

describe('runAppSql', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'app-sql-runner-'));
  const file = path.join(dir, 'app.sqlite');
  const run = (sql: string, readOnly = false, timeoutMs?: number) =>
    runAppSql(file, { sql, mode: readOnly ? 'all' : 'run', readOnly, timeoutMs });

  beforeAll(async () => {
    await run('CREATE TABLE t (x INTEGER)');
    await run('INSERT INTO t VALUES (1), (2)');
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('reads and writes the app file', async () => {
    expect(
      await runAppSql(file, { sql: 'SELECT count(*) AS n FROM t', mode: 'all', readOnly: true }),
    ).toEqual([{ n: 2 }]);
    const res = await runAppSql(file, {
      sql: 'INSERT INTO t VALUES (?)',
      params: [3],
      mode: 'run',
      readOnly: false,
    });
    expect(res).toMatchObject({ changes: 1 });
  });

  it('refuses VACUUM INTO and ATTACH at the engine, whatever the text looks like', async () => {
    const out = path.join(dir, 'copy.sqlite');
    for (const sql of [`/**/VACUUM INTO '${out}'`, `VACUUM INTO '${out}'`]) {
      await expect(run(sql)).rejects.toThrow(/authoriz/i);
      await expect(run(sql, true)).rejects.toThrow(/authoriz/i);
    }
    expect(existsSync(out)).toBe(false);
    await expect(run(`ATTACH DATABASE '${path.join(dir, 'other.db')}' AS o`)).rejects.toThrow(
      /authoriz/i,
    );
    expect(existsSync(path.join(dir, 'other.db'))).toBe(false);
  });

  it('refuses every PRAGMA but table_info and table_xinfo', async () => {
    await expect(run('PRAGMA journal_mode = DELETE')).rejects.toThrow(/authoriz/i);
    await expect(run('PRAGMA writable_schema = ON')).rejects.toThrow(/authoriz/i);
    expect(await run('PRAGMA table_info(t)', true)).toEqual([
      expect.objectContaining({ name: 'x' }),
    ]);
    expect(await run("SELECT name FROM pragma_table_xinfo('t')", true)).toEqual([{ name: 'x' }]);
  });

  it('stops an endless statement at the time limit without blocking the event loop', async () => {
    let ticks = 0;
    const tick = setInterval(() => (ticks += 1), 20);
    const started = Date.now();
    await expect(
      run(
        'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c',
        true,
        400,
      ),
    ).rejects.toThrow(/longer than 400 ms/);
    clearInterval(tick);
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(ticks).toBeGreaterThan(5);
    // The file still works after a killed statement.
    expect(await run('SELECT count(*) AS n FROM t', true)).toEqual([{ n: 3 }]);
  });

  it('caps the rows a query returns', async () => {
    await expect(
      run(
        `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c LIMIT ${APP_SQL_MAX_ROWS + 1}) SELECT x FROM c`,
        true,
      ),
    ).rejects.toThrow(/more than 50000 rows/);
  });

  it('caps the size of one string or blob', async () => {
    await expect(run('SELECT length(randomblob(20000000)) AS n', true)).rejects.toThrow(/too big/i);
  });

  const noChildren = async () => {
    for (const pid of appSqlChildPids()) process.kill(pid, 'SIGKILL');
    await vi.waitFor(() => expect(appSqlChildPids()).toEqual([]));
  };

  it.each([
    // Each value is legal, and the row is built before the cap can read it.
    ['SQLite says it: values made while the row is built', 64, ''],
    ['the engine ends the process: values read one by one', 16, ' - n'],
  ])('refuses one wide row at the kernel limit (Linux): %s', async (_how, width, less) => {
    await noChildren();
    const cols = Array.from({ length: width }, (_, i) => `zeroblob(16777216${less}) AS c${i}`).join(
      ', ',
    );
    const from = less ? ' FROM (SELECT 1 AS n UNION ALL SELECT 2)' : '';
    const seen = new Set<number>();
    const watch = setInterval(() => appSqlChildPids().forEach((p) => seen.add(p)), 5);
    // The time limit is for a crash on a slow box: the engine prints its trace.
    await expect(run(`SELECT ${cols}${from}`, true, 10_000)).rejects.toThrow(
      process.platform === 'linux'
        ? /more memory than a SQL process|most likely at the memory limit/
        : /more than 8 MB/,
    );
    clearInterval(watch);
    // A new child's answer is the last: the same statement would end the next.
    expect(seen.size).toBeLessThanOrEqual(1);
    // That child goes, and the next statement gets one whose heap is whole.
    if (process.platform === 'linux') {
      await vi.waitFor(() => expect(appSqlChildPids()).toEqual([]));
    }
    await expect(run('SELECT 1 AS a', true)).resolves.toEqual([{ a: 1 }]);
  });

  const slow = `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 4000000)
    SELECT count(*) AS n FROM c`;

  it('a second try gives its place back: the pool ends at its cap', async () => {
    await noChildren();
    await Promise.all(Array.from({ length: 4 }, () => run('SELECT 1 AS warm', true)));
    const all = Promise.all(Array.from({ length: 8 }, () => run(slow, true, 20_000)));
    // A crash is what a second try answers. These four have served before.
    await vi.waitFor(() => expect(appSqlChildPids()).toHaveLength(4));
    for (const pid of appSqlChildPids()) process.kill(pid, 'SIGABRT');
    let peak = 0;
    const watch = setInterval(() => (peak = Math.max(peak, appSqlChildPids().length)), 1);
    await all;
    clearInterval(watch);
    // One place past the cap at most: four second tries share the fifth.
    expect(peak).toBeLessThanOrEqual(5);
    expect(appSqlChildPids().length).toBeLessThanOrEqual(4);
  });

  it('a write gets no second try: it may have landed', async () => {
    await noChildren();
    await run('SELECT 1 AS warm', true);
    const write = `INSERT INTO t (x) ${slow} RETURNING x`;
    const failed = runAppSql(file, { sql: write, mode: 'all', readOnly: false, timeoutMs: 20_000 });
    for (const pid of appSqlChildPids()) process.kill(pid, 'SIGABRT');
    await expect(failed).rejects.toThrow(AppSqlError);
    expect(appSqlChildPids()).toEqual([]);
  });

  it.runIf(process.platform === 'linux')(
    'a read that fails at the limit on a used child gets one try on a new one',
    async () => {
      await noChildren();
      await run('SELECT 1 AS warm', true);
      const used = appSqlChildPids();
      const cols = Array.from({ length: 64 }, (_, i) => `zeroblob(16777216) AS c${i}`).join(', ');
      const seen = new Set<number>();
      const watch = setInterval(() => appSqlChildPids().forEach((p) => seen.add(p)), 5);
      await expect(run(`SELECT ${cols}`, true, 10_000)).rejects.toThrow(
        /more memory than a SQL process|most likely at the memory limit/,
      );
      clearInterval(watch);
      // The used child, then one new child, whose answer is the last.
      expect(seen).toContain(used[0]);
      expect(seen.size).toBe(2);
    },
  );

  it('a trigger that RAISEs the words "out of memory" is an SQL error, not the limit', async () => {
    // A child the test before met the limit on is listed until it has exited:
    // start from none, so the list below holds the warm child alone.
    await noChildren();
    await run('CREATE TABLE fake_oom (x INTEGER)');
    await run(
      "CREATE TRIGGER fake_oom_t BEFORE INSERT ON fake_oom BEGIN SELECT RAISE(ABORT, 'out of memory'); END",
    );
    await run('SELECT 1 AS warm', true);
    const before = appSqlChildPids();
    let paced = 0;
    __setRefusalPaceForTests(async () => void paced++);
    try {
      await expect(run('INSERT INTO fake_oom VALUES (1)')).rejects.toThrow(/^out of memory$/);
    } finally {
      __setRefusalPaceForTests(async () => {});
    }
    // The child serves on: nothing was killed, and nothing was paced.
    expect(appSqlChildPids()).toEqual(before);
    expect(paced).toBe(0);
  });

  it.runIf(process.platform === 'linux')(
    'each fork that replaces a child killed at the limit waits its turn',
    async () => {
      await noChildren();
      await run('SELECT 1 AS warm', true);
      let paced = 0;
      __setRefusalPaceForTests(async () => void paced++);
      const cols = Array.from({ length: 64 }, (_, i) => `zeroblob(16777216) AS c${i}`).join(', ');
      try {
        await expect(run(`SELECT ${cols}`, true, 10_000)).rejects.toThrow(
          /more memory than a SQL process|most likely at the memory limit/,
        );
        // The second try forks at once.
        expect(paced).toBe(0);
        // The next statement's fork replaces a refused child: it waits its turn.
        await expect(run('SELECT 1 AS a', true)).resolves.toEqual([{ a: 1 }]);
        expect(paced).toBe(1);
        // A statement on a child that is now free owes nothing.
        await run('SELECT 1 AS b', true);
        expect(paced).toBe(1);
      } finally {
        __setRefusalPaceForTests(async () => {});
      }
    },
  );

  it('a child that crashes mid-statement reads as the likely limit, not a failed start', async () => {
    await noChildren();
    await run('SELECT 1 AS warm', true);
    const write = runAppSql(file, {
      sql: `INSERT INTO t (x) ${slow}`,
      mode: 'run',
      readOnly: false,
      timeoutMs: 20_000,
    });
    await vi.waitFor(() => expect(appSqlChildPids()).toHaveLength(1));
    process.kill(appSqlChildPids()[0]!, 'SIGABRT');
    await expect(write).rejects.toThrow(/most likely at the memory limit/);
  });

  it('a child SIGKILLed by someone else says the server may be short of memory', async () => {
    await noChildren();
    await run('SELECT 1 AS warm', true);
    const write = runAppSql(file, {
      sql: `INSERT INTO t (x) ${slow}`,
      mode: 'run',
      readOnly: false,
      timeoutMs: 20_000,
    });
    await vi.waitFor(() => expect(appSqlChildPids()).toHaveLength(1));
    process.kill(appSqlChildPids()[0]!, 'SIGKILL');
    await expect(write).rejects.toThrow(
      /was killed \(SIGKILL\) before it answered; the server may be short of memory/,
    );
  });

  it.runIf(process.platform === 'linux')(
    "a server step at the limit says so in its own words, not 'add a LIMIT'",
    async () => {
      const cols = Array.from({ length: 64 }, (_, i) => `c${i}`).join(', ');
      await run(`CREATE TABLE wide (${cols})`);
      const blobs = Array.from({ length: 64 }, () => 'zeroblob(16777216)').join(', ');
      const step = runAppSqlBatch(file, [{ sql: `INSERT INTO wide SELECT ${blobs}`, params: [] }]);
      await expect(step).rejects.toThrow(/this step needs more memory than a SQL process may use/);
      await expect(step).rejects.not.toThrow(/LIMIT/);
    },
  );
});

/**
 * Mode 'script': an app's declared schema DDL (audit item C). It used to run
 * on the main thread with only the regex guard; now it runs here, under the
 * same authorizer and time limit, in one transaction.
 */
describe('runAppSql dataOnly (an MCP write, team apps Phase 1)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'app-sql-data-only-'));
  const file = path.join(dir, 'app.sqlite');
  const write = (sql: string, params: unknown[] = []) =>
    runAppSql(file, { sql, params, mode: 'run', readOnly: false, dataOnly: true });

  beforeAll(async () => {
    await runAppSql(file, {
      sql: `CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, x TEXT);
        CREATE TABLE log (what TEXT);
        CREATE INDEX t_x_idx ON t (x);
        CREATE TRIGGER t_log AFTER INSERT ON t BEGIN INSERT INTO log VALUES (new.x); END;`,
      mode: 'script',
      readOnly: false,
    });
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('runs INSERT, UPDATE, DELETE, REPLACE, an upsert and a CTE before a write', async () => {
    await expect(write('INSERT INTO t (x) VALUES (?)', ['a'])).resolves.toMatchObject({
      changes: 1,
    });
    await expect(write("UPDATE t SET x = 'b' WHERE x = 'a'")).resolves.toMatchObject({
      changes: 1,
    });
    await expect(write("REPLACE INTO t (id, x) VALUES (1, 'c')")).resolves.toMatchObject({
      changes: 1,
    });
    await expect(
      write("INSERT INTO t (id, x) VALUES (1, 'd') ON CONFLICT(id) DO UPDATE SET x = excluded.x"),
    ).resolves.toMatchObject({ changes: 1 });
    await expect(
      write("WITH n(v) AS (SELECT 'e') INSERT INTO t (x) SELECT v FROM n"),
    ).resolves.toMatchObject({ changes: 1 });
    // The app's own trigger still fires (its body is rows only).
    const log = (await runAppSql(file, {
      sql: 'SELECT count(*) AS n FROM log',
      mode: 'all',
      readOnly: true,
    })) as { n: number }[];
    expect(log[0]!.n).toBeGreaterThan(0);
    await expect(write("DELETE FROM t WHERE x = 'e'")).resolves.toMatchObject({ changes: 1 });
  });

  it('refuses every schema change at the engine', async () => {
    for (const sql of [
      'CREATE TABLE u (x)',
      'DROP TABLE log',
      'ALTER TABLE t ADD COLUMN y TEXT',
      'CREATE INDEX t_x ON t (x)',
      'CREATE VIEW v AS SELECT * FROM t',
      'CREATE TRIGGER t2 AFTER DELETE ON t BEGIN DELETE FROM log; END',
      'DROP TRIGGER t_log',
      'CREATE TEMP TABLE tt (x)',
      'BEGIN',
      'SAVEPOINT s',
      'ANALYZE',
      'REINDEX',
      'PRAGMA table_info(t)',
      'PRAGMA user_version = 9',
      "INSERT INTO sqlite_master (type, name, tbl_name, rootpage, sql) VALUES ('table', 'z', 'z', 0, 'CREATE TABLE z (x)')",
      "UPDATE sqlite_master SET sql = 'x' WHERE name = 't'",
      "DELETE FROM sqlite_schema WHERE name = 't_log'",
    ]) {
      await expect(write(sql), sql).rejects.toThrow(/authoriz|may not be modified/i);
    }
    const objects = (await runAppSql(file, {
      sql: "SELECT name FROM sqlite_master WHERE type IN ('table','view','index','trigger') ORDER BY name",
      mode: 'all',
      readOnly: true,
    })) as { name: string }[];
    expect(objects.map((r) => r.name)).toEqual(['log', 'sqlite_sequence', 't', 't_log', 't_x_idx']);
  });

  // Team apps M3 re-audit (live apps on the fleet run their schema at
  // start): IF NOT EXISTS on an object that already exists is a no-op
  // success, never run; on a missing one it is refused like any create.
  it('answers CREATE ... IF NOT EXISTS on an existing object as a no-op, and creates nothing', async () => {
    const names = async () =>
      (
        (await runAppSql(file, {
          sql: "SELECT name FROM sqlite_master WHERE type IN ('table','view','index','trigger') ORDER BY name",
          mode: 'all',
          readOnly: true,
        })) as { name: string }[]
      ).map((r) => r.name);
    const before = await names();
    for (const sql of [
      'CREATE TABLE IF NOT EXISTS t (id INTEGER PRIMARY KEY, x TEXT)',
      'create table if not exists T (whatever)',
      'CREATE TABLE IF NOT EXISTS "t" (x)',
      'CREATE TABLE IF NOT EXISTS main.t (x)',
      '-- start\n/* schema */ CREATE TABLE IF NOT EXISTS log (what TEXT)',
      'CREATE INDEX IF NOT EXISTS t_x_idx ON t (x)',
      // An existing trigger: SQLite itself stops before the authorizer, so
      // nothing runs and nothing changes (the names check below).
      'CREATE TRIGGER IF NOT EXISTS t_log AFTER INSERT ON t BEGIN DELETE FROM log; END',
    ]) {
      await expect(write(sql), sql).resolves.toMatchObject({ changes: 0 });
    }
    for (const sql of [
      // Missing objects: only the declared schema or an admin creates them.
      'CREATE TABLE IF NOT EXISTS fresh (x)',
      'CREATE TABLE IF NOT EXISTS "t " (x)',
      'CREATE INDEX IF NOT EXISTS t_new_idx ON t (x)',
      'CREATE UNIQUE INDEX IF NOT EXISTS t_u ON t (x)',
      // No IF NOT EXISTS, TEMP, another schema, a view or a trigger.
      'CREATE TABLE t (x)',
      'CREATE TEMP TABLE IF NOT EXISTS t (x)',
      'CREATE TABLE IF NOT EXISTS temp.t (x)',
      'CREATE VIEW IF NOT EXISTS t AS SELECT 1',
      'CREATE TRIGGER IF NOT EXISTS t_new AFTER INSERT ON t BEGIN DELETE FROM log; END',
      'CREATE TABLE IF NOT EXISTS fresh AS SELECT * FROM t',
      'ALTER TABLE t ADD COLUMN y TEXT',
    ]) {
      await expect(write(sql), sql).rejects.toThrow(/authoriz|already exists/i);
    }
    expect(await names()).toEqual(before);
  });

  it('refuses VACUUM and VACUUM INTO at the engine (SQLite reports them as ATTACH)', async () => {
    const out = path.join(dir, 'copy.sqlite');
    for (const sql of ['VACUUM', `VACUUM INTO '${out}'`, `/**/ VACUUM INTO '${out}'`]) {
      await expect(write(sql), sql).rejects.toThrow(/authoriz/i);
    }
    expect(existsSync(out)).toBe(false);
  });

  it('never runs a schema script data only', async () => {
    await expect(
      runAppSql(file, {
        sql: 'CREATE TABLE z (x)',
        mode: 'script',
        readOnly: false,
        dataOnly: true,
      }),
    ).rejects.toThrow(/data only/);
  });
});

describe("runAppSql mode 'script' (schema DDL)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'app-sql-script-'));
  const file = path.join(dir, 'app.sqlite');
  const script = (sql: string, timeoutMs?: number) =>
    runAppSql(file, { sql, mode: 'script', readOnly: false, timeoutMs });
  const tables = async () =>
    (
      (await runAppSql(file, {
        sql: "SELECT name FROM sqlite_master WHERE type IN ('table', 'index', 'view', 'trigger') ORDER BY name",
        mode: 'all',
        readOnly: true,
      })) as { name: string }[]
    ).map((r) => r.name);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('applies the DDL an app schema uses', async () => {
    await script(`
      CREATE TABLE polls (id INTEGER PRIMARY KEY, title TEXT NOT NULL DEFAULT 'a;b');
      CREATE INDEX polls_title ON polls (title);
      CREATE TABLE votes (poll_id INTEGER REFERENCES polls(id), n INTEGER);
      ALTER TABLE votes ADD COLUMN at TEXT;
      CREATE VIEW poll_totals AS SELECT poll_id, sum(n) AS n FROM votes GROUP BY poll_id;
      CREATE TRIGGER polls_touch AFTER INSERT ON polls BEGIN SELECT 1; END;
      PRAGMA table_info(votes);
    `);
    expect(await tables()).toEqual(['poll_totals', 'polls', 'polls_title', 'polls_touch', 'votes']);
  });

  it('refuses ATTACH and PRAGMA at the engine, and keeps nothing of the script', async () => {
    for (const bad of [
      `ATTACH DATABASE '${path.join(dir, 'other.db')}' AS o`,
      'PRAGMA writable_schema = ON',
      'PRAGMA journal_mode = DELETE',
    ]) {
      await expect(script(`CREATE TABLE leftover (x); ${bad};`), bad).rejects.toThrow(/authoriz/i);
    }
    expect(existsSync(path.join(dir, 'other.db'))).toBe(false);
    expect(await tables()).not.toContain('leftover');
  });

  it('never runs VACUUM: refused at the engine, and inside the script transaction anyway', async () => {
    const out = path.join(dir, 'copy.sqlite');
    for (const bad of [`VACUUM INTO '${out}'`, 'VACUUM']) {
      await expect(script(bad), bad).rejects.toThrow(/authoriz|within a transaction/i);
    }
    expect(existsSync(out)).toBe(false);
  });

  it('is all or nothing: a failing statement rolls back the ones before it', async () => {
    await expect(script('CREATE TABLE half (x); CREATE TABLE polls (y);')).rejects.toThrow(
      /already exists/,
    );
    expect(await tables()).not.toContain('half');
  });

  it('stops an endless statement at the time limit without blocking the event loop', async () => {
    let ticks = 0;
    const tick = setInterval(() => (ticks += 1), 20);
    const started = Date.now();
    await expect(
      script(
        'CREATE TABLE early (x); CREATE TABLE big AS WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT x FROM c;',
        400,
      ),
    ).rejects.toThrow(/longer than 400 ms/);
    clearInterval(tick);
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(ticks).toBeGreaterThan(5);
    // The killed transaction left nothing, and the file still reads.
    expect(await tables()).not.toContain('early');
    // Its BEGIN IMMEDIATE lock went with its process: the next script writes
    // at once instead of waiting out busy_timeout into "database is locked".
    const next = Date.now();
    await script('CREATE TABLE after_kill (x);');
    expect(Date.now() - next).toBeLessThan(2_000);
    expect(await tables()).toContain('after_kill');
  });

  it('never runs read-only', async () => {
    await expect(
      runAppSql(file, { sql: 'CREATE TABLE ro (x)', mode: 'script', readOnly: true }),
    ).rejects.toThrow(/writable/);
  });

  // Apps audit D3: the version a script brings the file to is stamped into
  // the file in the same transaction, so a lost registry update cannot make
  // the next run fail on "already exists".
  it('stamps its version into the file, and skips a file already at it', async () => {
    const stamped = path.join(dir, 'stamped.sqlite');
    const run = (sql: string, userVersion: number) =>
      runAppSql(stamped, { sql, mode: 'script', readOnly: false, userVersion });
    expect(await run('CREATE TABLE once (x);', 3)).toEqual({ skipped: false, userVersion: 3 });
    // The same plain CREATE again would fail; at version 3 it is skipped.
    expect(await run('CREATE TABLE once (x);', 3)).toEqual({ skipped: true, userVersion: 3 });
    expect(await run('CREATE TABLE once (x);', 2)).toEqual({ skipped: true, userVersion: 3 });
    // A newer version runs, and a failing one leaves the stamp where it was.
    await expect(run('CREATE TABLE once (x);', 4)).rejects.toThrow(/already exists/);
    expect(await run('CREATE TABLE IF NOT EXISTS once (x); CREATE TABLE twice (y);', 4)).toEqual({
      skipped: false,
      userVersion: 4,
    });
  });

  it('keeps PRAGMA user_version away from the app itself', async () => {
    await expect(script('PRAGMA user_version = 99;')).rejects.toThrow(/authoriz/i);
  });

  it("copyAppDbFile: the server's consistent copy, in a child, never over an existing file", async () => {
    const copy = path.join(dir, 'copy-of-app.sqlite');
    await copyAppDbFile(file, copy);
    const read = (f: string) =>
      runAppSql(f, {
        sql: "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
        mode: 'all',
        readOnly: true,
      });
    expect(await read(copy)).toEqual(await read(file));
    await expect(copyAppDbFile(file, copy)).rejects.toThrow(/exists|output file/i);
    // The destination is a SQL literal inside the child: a quote in it stays a quote.
    const quoted = path.join(dir, "it's a copy.sqlite");
    await copyAppDbFile(file, quoted);
    expect(existsSync(quoted)).toBe(true);
  });

  it('runAppSqlBatch: the server write batch is all or nothing, under the authorizer', async () => {
    const batchFile = path.join(dir, 'batch.sqlite');
    await runAppSql(batchFile, { sql: 'CREATE TABLE b (x);', mode: 'script', readOnly: false });
    expect(
      await runAppSqlBatch(batchFile, [
        { sql: 'INSERT INTO b VALUES (?)', params: [1] },
        { sql: 'INSERT INTO b VALUES (?)', params: [2] },
      ]),
    ).toEqual([1, 1]);
    await expect(
      runAppSqlBatch(batchFile, [
        { sql: 'DELETE FROM b', params: [] },
        { sql: 'INSERT INTO nope VALUES (?)', params: [3] },
      ]),
    ).rejects.toThrow(/no such table/);
    const count = await runAppSql(batchFile, {
      sql: 'SELECT count(*) AS n FROM b',
      mode: 'all',
      readOnly: true,
    });
    expect(count).toEqual([{ n: 2 }]);
    await expect(
      runAppSqlBatch(batchFile, [{ sql: `ATTACH DATABASE '${dir}/x.db' AS x`, params: [] }]),
    ).rejects.toThrow(/authoriz/i);
  });
});

/**
 * The child processes (2026-09-28). A worker thread terminated at the time
 * limit kept its SQLite connection, so a killed WRITE held the app's write
 * lock until the web process restarted. A killed process lets go.
 */
describe('runAppSql child processes', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'app-sql-child-'));
  const file = path.join(dir, 'app.sqlite');
  const write = (sql: string, timeoutMs?: number) =>
    runAppSql(file, { sql, mode: 'run', readOnly: false, timeoutMs });
  const count = async () =>
    (
      (await runAppSql(file, {
        sql: 'SELECT count(*) AS n FROM t',
        mode: 'all',
        readOnly: true,
      })) as { n: number }[]
    )[0]?.n;
  const until = async (cond: () => boolean) => {
    for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
    expect(cond()).toBe(true);
  };

  beforeAll(async () => {
    await write('CREATE TABLE t (x INTEGER)');
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('a write stopped at the time limit lets go of the lock: the next write goes straight through', async () => {
    await write('INSERT INTO t VALUES (1)');
    const before = appSqlChildPids();
    await expect(
      write(
        'INSERT INTO t SELECT x FROM (WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT x FROM c)',
        400,
      ),
    ).rejects.toThrow(/longer than 400 ms/);
    // The child that ran it is gone.
    expect(appSqlChildPids().filter((p) => !before.includes(p))).toEqual([]);
    const started = Date.now();
    await expect(write('INSERT INTO t VALUES (2)')).resolves.toMatchObject({ changes: 1 });
    // Straight through, not after waiting out busy_timeout (5 s).
    expect(Date.now() - started).toBeLessThan(2_000);
    // Nothing of the killed write stayed.
    expect(await count()).toBe(2);
  });

  it('reuses one child for statement after statement', async () => {
    await count();
    const pids = appSqlChildPids();
    expect(pids.length).toBeGreaterThan(0);
    for (let i = 0; i < 5; i++) await count();
    expect(appSqlChildPids()).toEqual(pids);
  });

  it('replaces a child killed from outside, and the next statement works', async () => {
    await count();
    const killed = appSqlChildPids();
    expect(killed.length).toBeGreaterThan(0);
    for (const pid of killed) process.kill(pid, 'SIGKILL');
    await until(() => appSqlChildPids().every((p) => !killed.includes(p)));
    await expect(write('INSERT INTO t VALUES (3)')).resolves.toMatchObject({ changes: 1 });
    expect(await count()).toBe(3);
    const now = appSqlChildPids();
    expect(now.length).toBeGreaterThan(0);
    expect(now.some((p) => killed.includes(p))).toBe(false);
  });

  it('never runs more children than the cap: extra statements wait their turn', async () => {
    let most = 0;
    const read = () =>
      runAppSql(file, {
        sql: 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c LIMIT 200000) SELECT count(*) AS n FROM c',
        mode: 'all',
        readOnly: true,
      }).finally(() => (most = Math.max(most, appSqlChildPids().length)));
    const all = await Promise.all(Array.from({ length: APP_SQL_MAX_CHILDREN * 3 }, read));
    expect(all).toEqual(Array.from({ length: APP_SQL_MAX_CHILDREN * 3 }, () => [{ n: 200000 }]));
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(APP_SQL_MAX_CHILDREN);
  });

  it('answers with the SQL error and keeps the child for the next statement', async () => {
    await count();
    const pids = appSqlChildPids();
    await expect(write('INSERT INTO nope VALUES (1)')).rejects.toThrow(/no such table/);
    expect(appSqlChildPids()).toEqual(pids);
    expect(await count()).toBe(3);
  });
});

/**
 * The parent dies during a statement (a crash, a `tsx watch` restart). The
 * child sits in the native SQLite call with its event loop blocked, so its
 * `disconnect` handler cannot run: only the guard (killWithParent) stops it.
 */
describe('runAppSql when the server dies', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'app-sql-parent-'));
  const file = path.join(dir, 'app.sqlite');
  const runner = fileURLToPath(new URL('./app-sql-runner.ts', import.meta.url));
  const ENDLESS =
    'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) AS n FROM c';
  // A server in small: the first statement brings a child up, so the second
  // reaches it at once and this script can name its pid.
  const SERVER = `
    const { appSqlChildPids, runAppSql } = await import(${JSON.stringify(runner)});
    const file = ${JSON.stringify(file)};
    await runAppSql(file, { sql: 'SELECT 1 AS one', mode: 'all', readOnly: true });
    void runAppSql(file, {
      sql: ${JSON.stringify(ENDLESS)},
      mode: 'all',
      readOnly: true,
      timeoutMs: 120000,
    }).catch(() => {});
    console.log(appSqlChildPids()[0]);
    setInterval(() => {}, 1000);
  `;
  /** Running: not gone, and not a zombie that nothing has reaped yet. */
  const running = (pid: number) => {
    try {
      const stat = execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      return stat !== '' && !stat.startsWith('Z');
    } catch {
      return false;
    }
  };
  beforeAll(async () => {
    await runAppSql(file, { sql: 'CREATE TABLE t (x INTEGER)', mode: 'run', readOnly: false });
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it.each(['SIGKILL', 'SIGTERM'] as const)(
    'a child inside an endless query is gone within seconds of a %s to the server',
    async (signal) => {
      const server = spawn(process.execPath, ['--input-type=module', '-e', SERVER], {
        cwd: path.dirname(runner),
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      const pid = await new Promise<number>((resolve, reject) => {
        server.stdout.once('data', (d) => resolve(Number(String(d))));
        server.once('exit', (code) => reject(new Error(`the server exited (${code})`)));
      });
      try {
        expect(pid).toBeGreaterThan(0);
        // In the statement now, and still running without the server's help.
        await new Promise((r) => setTimeout(r, 300));
        expect(running(pid)).toBe(true);
        const died = new Promise((resolve) => server.once('exit', resolve));
        server.kill(signal);
        await died;
        for (let i = 0; i < 150 && running(pid); i++) await new Promise((r) => setTimeout(r, 20));
        expect(running(pid)).toBe(false);
      } finally {
        // A failed run must not leave a core busy.
        if (running(pid)) process.kill(pid, 'SIGKILL');
        server.kill('SIGKILL');
      }
    },
    30_000,
  );
});

/**
 * Resource limits (client tier audit 2026-09-30, I1): a client or a member
 * writes client- and team-level apps, so one caller must not fill the disk,
 * the web process's memory or the SQL pool.
 */
describe('runAppSql resource limits', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'app-sql-limits-'));
  const file = path.join(dir, 'app.sqlite');
  const MB = 1024 * 1024;
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('refuses a write past the file cap with SQLITE_FULL and keeps the file under it', async () => {
    const write = (sql: string) =>
      runAppSql(file, { sql, mode: 'run', readOnly: false, maxDbBytes: MB });
    await write('CREATE TABLE b (x BLOB)');
    const err = await write(
      'INSERT INTO b SELECT randomblob(400000) FROM (WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c LIMIT 6) SELECT x FROM c)',
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppSqlError);
    expect((err as Error).message).toMatch(/database or disk is full/);
    expect(statSync(file).size).toBeLessThanOrEqual(MB);
    // Rolled back whole, and a write that fits still works.
    await expect(write('INSERT INTO b VALUES (randomblob(1000))')).resolves.toMatchObject({
      changes: 1,
    });
    expect(
      await runAppSql(file, { sql: 'SELECT count(*) AS n FROM b', mode: 'all', readOnly: true }),
    ).toEqual([{ n: 1 }]);
  });

  it('reads the cap from APP_SQL_MAX_DB_MB, and an empty value as the default', () => {
    const saved = process.env.APP_SQL_MAX_DB_MB;
    try {
      delete process.env.APP_SQL_MAX_DB_MB;
      expect(appSqlMaxDbBytes()).toBe(APP_SQL_DEFAULT_MAX_DB_MB * MB);
      process.env.APP_SQL_MAX_DB_MB = '';
      expect(appSqlMaxDbBytes()).toBe(APP_SQL_DEFAULT_MAX_DB_MB * MB);
      process.env.APP_SQL_MAX_DB_MB = '32';
      expect(appSqlMaxDbBytes()).toBe(32 * MB);
    } finally {
      if (saved === undefined) delete process.env.APP_SQL_MAX_DB_MB;
      else process.env.APP_SQL_MAX_DB_MB = saved;
    }
  });

  /** Run `fn` with APP_SQL_TIMEOUT_MS set to `value` (undefined: unset), and
   *  put the old value back. */
  const withTimeLimit = async <T>(value: string | undefined, fn: () => T | Promise<T>) => {
    const saved = process.env.APP_SQL_TIMEOUT_MS;
    try {
      if (value === undefined) delete process.env.APP_SQL_TIMEOUT_MS;
      else process.env.APP_SQL_TIMEOUT_MS = value;
      return await fn();
    } finally {
      if (saved === undefined) delete process.env.APP_SQL_TIMEOUT_MS;
      else process.env.APP_SQL_TIMEOUT_MS = saved;
    }
  };

  it('reads the time limit from APP_SQL_TIMEOUT_MS, held between 1 s and the schema limit', async () => {
    // No line on the box: the limit every box had before the setting.
    expect(await withTimeLimit(undefined, appSqlTimeoutMs)).toBe(5_000);
    expect(await withTimeLimit('', appSqlTimeoutMs)).toBe(5_000);
    expect(await withTimeLimit('not a number', appSqlTimeoutMs)).toBe(5_000);
    expect(await withTimeLimit('15000', appSqlTimeoutMs)).toBe(15_000);
    expect(await withTimeLimit('2500.9', appSqlTimeoutMs)).toBe(2_500);
    // Never so short that a sound statement fails, never off.
    expect(await withTimeLimit('200', appSqlTimeoutMs)).toBe(1_000);
    expect(await withTimeLimit('0', appSqlTimeoutMs)).toBe(1_000);
    expect(await withTimeLimit('-1', appSqlTimeoutMs)).toBe(1_000);
    // Never longer than a schema script may run.
    expect(await withTimeLimit('30000', appSqlTimeoutMs)).toBe(APP_SCHEMA_TIMEOUT_MS);
    expect(await withTimeLimit('99999999', appSqlTimeoutMs)).toBe(APP_SCHEMA_TIMEOUT_MS);
  });

  it('stops a statement at the limit the box set, when the caller gives none', async () => {
    const started = Date.now();
    await withTimeLimit('1000', () =>
      expect(
        runAppSql(file, {
          sql: 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c',
          mode: 'all',
          readOnly: true,
        }),
      ).rejects.toThrow(/the statement ran longer than 1000 ms and was stopped/),
    );
    // At the box's 1 s, not at the 5 s default.
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  it('waits for another writer as long as the limit the box set, and no longer', async () => {
    const locked = path.join(dir, 'locked.sqlite');
    const write = (sql: string, timeoutMs?: number) =>
      runAppSql(locked, { sql, mode: 'run', readOnly: false, timeoutMs });
    await write('CREATE TABLE t (x INTEGER)');
    await withTimeLimit('1000', async () => {
      // An endless write holds the file's write lock for 5 s, then is stopped.
      // It counts and never inserts, so the file does not grow meanwhile.
      const holder = write(
        'INSERT INTO t SELECT count(*) FROM (WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT x FROM c)',
        5_000,
      ).catch((err: unknown) => err);
      await new Promise((r) => setTimeout(r, 300));
      // A second write may run 6 s, but waits for the lock only the box's 1 s:
      // it hears "locked" from SQLite, well before the holder is stopped. At
      // the old fixed 5 s wait it would have outlived the holder and landed.
      const started = Date.now();
      await expect(write('INSERT INTO t VALUES (1)', 6_000)).rejects.toThrow(/database is locked/);
      const waited = Date.now() - started;
      expect(waited).toBeGreaterThanOrEqual(900);
      expect(waited).toBeLessThan(4_000);
      expect(String(await holder)).toMatch(/longer than 5000 ms/);
    });
  });

  it('refuses a query whose reply passes the byte cap, and answers one under it', async () => {
    const blobs = (n: number) =>
      runAppSql(file, {
        sql: `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c LIMIT ${n}) SELECT hex(randomblob(500000)) AS h FROM c`,
        mode: 'all',
        readOnly: true,
      });
    await expect(blobs(12)).rejects.toThrow(/more than 8 MB: add a LIMIT/);
    expect(((await blobs(4)) as unknown[]).length).toBe(4);
  });

  it('runs one statement at a time per caller, while another caller still runs', async () => {
    const done: string[] = [];
    const slow =
      'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c LIMIT 3000000) SELECT count(*) AS n FROM c';
    const q = (name: string, sql: string, callerKey: string) =>
      runAppSql(file, { sql, mode: 'all', readOnly: true, callerKey }).then((r) => {
        done.push(name);
        return r;
      });
    await Promise.all([
      q('a-slow', slow, 'client:a'),
      q('a-quick', 'SELECT 1 AS n', 'client:a'),
      q('b-quick', 'SELECT 2 AS n', 'client:b'),
    ]);
    // b did not wait for a; a's second statement waited for its first.
    expect(done.indexOf('b-quick')).toBeLessThan(done.indexOf('a-slow'));
    expect(done.indexOf('a-quick')).toBeGreaterThan(done.indexOf('a-slow'));
  });

  it('refuses a caller that queues more than its share as busy', async () => {
    const many = Array.from({ length: APP_SQL_MAX_WAITING_PER_CALLER + 3 }, () =>
      runAppSql(file, {
        sql: 'SELECT 1 AS n',
        mode: 'all',
        readOnly: true,
        callerKey: 'client:greedy',
      }).catch((e: unknown) => e),
    );
    const out = await Promise.all(many);
    const busy = out.filter((r) => r instanceof AppSqlBusyError);
    expect(busy.length).toBeGreaterThan(0);
    expect(out.filter((r) => Array.isArray(r)).length).toBe(APP_SQL_MAX_WAITING_PER_CALLER + 1);
  });
});
