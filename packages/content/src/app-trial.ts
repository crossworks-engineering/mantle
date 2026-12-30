/**
 * A trial run of a linked box's app before anyone installs it
 * (docs/federation.md, "Preview it first"): its build, and one empty SQLite
 * file that lives as long as the trial. The file is the app's database only
 * when its own box does not let this one read the app's data (`sourceWs`). Nothing of it is kept: no app, no
 * registry row, no stored bundle. It is held in this process's memory, so a
 * restart ends it, and the screen starts another.
 *
 * One per login and app; a new start replaces the last. An idle one ends
 * after APP_TRIAL_IDLE_MS, and the oldest goes when APP_TRIALS_MAX are held.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AppViewer } from '@mantle/client-types/app-viewer';
import { appDbFiles, assertSafe, assertSafeScript } from './app-broker';
import { runAppDataBatch, runAppSql, type AppSqlBatchStatement } from './app-sql-runner';
import { bindViewerParams } from './app-viewer';

export const APP_TRIAL_IDLE_MS = 30 * 60_000;
export const APP_TRIALS_MAX = 20;
/** The most a trial's database holds: the code is not checked by a person. */
const TRIAL_DB_BYTES = 32 * 1024 * 1024;

/** Whom the app sees: nobody real. Its code is another box's, and no one here
 *  has read it yet. */
export const APP_TRIAL_VIEWER: AppViewer = { id: 'u_preview', name: 'Preview', kind: 'member' };

export type AppTrialBuild = {
  code: string;
  css: string;
  schemaSql: string;
  /** The app shows the data on its own box, read only, from this shared
   *  workspace of it ('': the whole box). Null: an empty database here. */
  sourceWs: string | null;
};
export type AppTrial = AppTrialBuild & {
  file: string;
  callerKey: string;
  timer: ReturnType<typeof setTimeout>;
};

/** By login and app, the longest unused first. */
const trials = new Map<string, AppTrial>();
const keyOf = (loginId: string, appKey: string) => `${loginId} ${appKey}`;

function end(key: string): void {
  const trial = trials.get(key);
  if (!trial) return;
  trials.delete(key);
  clearTimeout(trial.timer);
  dropFile(trial);
}

function dropFile({ file }: AppTrial): void {
  for (const f of appDbFiles(file)) void rm(f, { force: true }).catch(() => {});
}

function keep(key: string, trial: AppTrial): void {
  clearTimeout(trial.timer);
  trial.timer = setTimeout(() => end(key), APP_TRIAL_IDLE_MS);
  trial.timer.unref();
  trials.delete(key);
  trials.set(key, trial);
}

const DIR = path.join(tmpdir(), 'mantle-app-trials');
/** Once: the folder, without what a process before this one left there. */
let ready: Promise<void> | null = null;
async function freshDir(): Promise<void> {
  await rm(DIR, { recursive: true, force: true });
  await mkdir(DIR, { recursive: true });
}

/** Start one with an empty database. Throws the schema's own AppSqlError. */
export async function startAppTrial(
  loginId: string,
  appKey: string,
  build: AppTrialBuild,
): Promise<void> {
  const key = keyOf(loginId, appKey);
  await (ready ??= freshDir());
  const file = path.join(DIR, `${randomUUID()}.sqlite`);
  const callerKey = `trial:${loginId}`;
  try {
    await writeFile(file, '');
    if (build.schemaSql && build.sourceWs === null) {
      assertSafeScript(build.schemaSql);
      await runAppSql(file, {
        sql: build.schemaSql,
        mode: 'script',
        readOnly: false,
        maxDbBytes: TRIAL_DB_BYTES,
        callerKey,
      });
    }
  } catch (err) {
    await Promise.all(appDbFiles(file).map((f) => rm(f, { force: true })));
    throw err;
  }
  end(key);
  for (const old of trials.keys()) {
    if (trials.size < APP_TRIALS_MAX) break;
    end(old);
  }
  keep(key, {
    ...build,
    file,
    callerKey,
    timer: setTimeout(() => {}, 0),
  });
}

/** The login's trial of that app, or null when it has ended. */
export function appTrial(loginId: string, appKey: string): AppTrial | null {
  const key = keyOf(loginId, appKey);
  const trial = trials.get(key);
  if (!trial) return null;
  keep(key, trial);
  return trial;
}

type TrialStatement =
  | { op: 'query' | 'exec'; sql: string; params: unknown[] }
  | { op: 'batch'; statements: AppSqlBatchStatement[]; guard?: AppSqlBatchStatement };

/** host.db of a trial, on its own file alone. */
export async function appTrialSql(trial: AppTrial, body: TrialStatement): Promise<unknown> {
  try {
    return await runOn(trial, body);
  } finally {
    // It ended while this waited its turn: a write makes the file anew.
    if (![...trials.values()].includes(trial)) dropFile(trial);
  }
}

async function runOn(trial: AppTrial, body: TrialStatement): Promise<unknown> {
  const bound = async (st: AppSqlBatchStatement): Promise<AppSqlBatchStatement> => {
    assertSafe(st.sql);
    return {
      sql: st.sql,
      params: await bindViewerParams(st.sql, st.params, async () => APP_TRIAL_VIEWER),
    };
  };
  const { file, callerKey } = trial;
  if (body.op === 'batch') {
    const guard = body.guard ? await bound(body.guard) : undefined;
    const statements: AppSqlBatchStatement[] = [];
    for (const st of body.statements) statements.push(await bound(st));
    const changes = await runAppDataBatch(file, statements, {
      callerKey,
      maxDbBytes: TRIAL_DB_BYTES,
      ...(guard ? { guard } : {}),
    });
    return { changes };
  }
  return runAppSql(file, {
    ...(await bound(body)),
    mode: body.op === 'query' ? 'all' : 'run',
    readOnly: body.op === 'query',
    maxDbBytes: TRIAL_DB_BYTES,
    callerKey,
  });
}
