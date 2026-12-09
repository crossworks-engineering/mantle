/**
 * The run on demand (docs/pipelines.md, "Run on demand"): a member picks a
 * file or a folder and a built-in pipeline, and the api runs it on each
 * file. The tool `pipeline_run` and the two routes POST
 * /api/files/files/:id/run and POST /api/files/folders/:id/run call one
 * function, `runPipelines`.
 *
 *  - The dry run is the default, for one file too: the pipelines that can
 *    run on the files, each with the count it would take. Nothing is sent.
 *  - With `apply` and a `pipeline`: one `pipeline_run` notify for each file
 *    it takes (notifyPipelineRun, @mantle/db). The api sends one job for each
 *    on the extract queue, and the job builds or patches the file's database
 *    and does nothing else (server/api/src/agent/extract/pipeline-run.ts).
 *
 * A reader's run builds the file's database again from its bytes, with no
 * model; the `after` chain then runs as at upload. One case asks: a
 * reader's run of ONE PDF (`file_id`, not a folder) is sent with the page
 * mark (notifyPipelineRun's `pages`), so its job may ask the page types
 * of a PDF's pages with none stored (Q2), behind that job's two checks
 * (pdfPageDeciderOf) and the caps, the day cap among them. An `after` pipeline's run
 * is the patch. An Agent's run is the one run that asks a model
 * (docs/pipelines.md, "Agents"): its step cuts pictures from the file's
 * bytes, the core answers each ask from the Agent's tab or with one paid
 * call, and the core writes the tab. It takes a file of its extensions that
 * has a database (the tab lives in the database a Reader made), with no
 * shape to match. None takes a file whose home workspace the pipeline is
 * off in (`not-attached`, pipelineOffHere): the Admin decided where it is
 * off, and a member runs it where it is on. A PDF drawing is read again with its stored kind and asks no
 * model. The run skips one whose database holds a sketch read (`sketch`),
 * one whose word is the decider's `no-rows` (`not-drawing`), and one it
 * would make poorer or that changed meanwhile (`kept`): buildFileDatabase,
 * one read and one conditional write. The dry run does not look into the
 * database, so it can count a file the run then skips.
 *
 * Two checks, and no third. Rights: the edit of the named file or folder,
 * asked once, here, before anything (assertItemRight), for the routes and
 * the tool alike. Neither a route's item policy nor a tool's itemArgs is a
 * check at run time (docs/actors.md, sections 10 and 11): a write asks it
 * itself before its side effect, as process_extraction does. A member who
 * may put new bytes into the folder by hand may run its reader again.
 * Cost: the busy check (extractQueueBusy, the
 * rule of scripts/box-maintain.sh) before any notify, and the cap: one call
 * looks at most `limit` files (100, at most 1000), in id order, and `next`
 * is where the next call goes on. A Reader's run and a Transformer's run
 * spend on no model: no run passes a decider.
 *
 * An Agent's run spends, and this function makes no model call and no
 * check of the spend: it only queues. The checks are in the one place a
 * pipeline's ask becomes a paid call
 * (server/api/src/agent/extract/pipeline-ask.ts), at the time of the spend:
 * the off list again, model work allowed for the file, and the box's day
 * cap (MANTLE_PIPELINE_ASKS_PER_DAY). The manifest caps the asks of one
 * file (`needs.workers`), and an ask whose answer is in the tab is not paid
 * again. So the dry run of one Agent says the most a run can ask
 * (`asksMax`: the files it takes times the file's cap), before `apply`.
 *
 * D7 and an agent: an agent may start a run, an Agent's too (the owner's
 * word). It is no person-only act: the dry run comes first, and
 * the day cap bounds what all runs of a day can spend.
 *
 * This function notifies only when a person or an agent called it with
 * `apply`. An upload's build sends the same notify for an Agent of the file
 * type (queueAgentRuns, packages/content/src/file-database.ts). The files of a folder are read
 * in the caller's scope, so a file the caller cannot see is not there.
 */
import { assertItemRight, extractQueueBusy, notifyPipelineRun } from '@mantle/db';
import {
  afterMatches,
  fileDataExt,
  fileDataRows,
  fileDataRowsIn,
  fileDbOf,
  asksMaxOf,
  fileSha256Of,
  folderById,
  isFileSha256,
  isRouter,
  roleOf,
  type FileDataRow,
  type PipelineManifest,
} from '@mantle/files';
import { readFileRowNow } from '@mantle/content/file-database';
import { boxPipelines, type BoxPipelines } from '@mantle/content/pipeline-registry';
import { diskAnswer } from '@mantle/content/pipeline-folder';
import {
  pipelineOffHere,
  pipelineStateOf,
  type PipelineState,
} from '@mantle/content/pipeline-state';
import { describeWorkbook } from '@mantle/tabledb';
import { UUID_RE } from '@mantle/std';
import type { PipelineRunAnswer, PipelineRunSkip } from '@mantle/client-types';
import { FILE_ID_PRE, FOLDER_ID_PRE } from './builtins-common';
import { CS } from './client-sourced-rule';
import type { BuiltinToolDef } from './types';

/** The files one call looks at, by default and at most: the rebuild's
 *  (REBUILD_DEFAULT_LIMIT and REBUILD_MAX_LIMIT,
 *  server/web/lib/maintenance/dwg-reindex.ts). */
export const RUN_DEFAULT_LIMIT = 100;
export const RUN_MAX_LIMIT = 1000;

/** The one refusal of a router by set, run, re-read and test: one check
 *  in each, on the manifest (isRouter). A router names the kind of a file
 *  in the read of its reader; it runs nothing by itself. */
export const ROUTER_REFUSED =
  'A router names the kind of a file: it has no options, no run, no re-read and no test of its own.';

/** The one refusal of an Agent by the re-read of the whole box: one check
 *  on the role. Each file of an Agent can ask a model, so a walk over the
 *  whole box is the largest way to spend, and it is not built. The tool
 *  pipeline_reread answers with it, and the tasks that walk the whole box
 *  print it (server/web/lib/maintenance/pipeline-reread.ts). */
export const AGENT_REREAD_REFUSED =
  'An Agent asks a model for each file, so it is not read again over the whole box: run it on a folder with pipeline_run, whose dry run gives the most it can ask.';

export type PipelineRunInput = {
  file_id?: unknown;
  folder_id?: unknown;
  pipeline?: unknown;
  apply?: unknown;
  limit?: unknown;
  after?: unknown;
};

type Page = { rows: FileDataRow[]; next: string | null };

/** The files of the call, in the caller's scope: the one file, or a page of
 *  the folder and its sub-folders by id. */
async function filesOf(
  ownerId: string,
  input: { fileId?: string; folderId?: string; after?: string; limit: number },
): Promise<Page | { error: string }> {
  if (input.fileId) {
    const rows = await fileDataRows(ownerId, [input.fileId], { full: false });
    return rows.length ? { rows, next: null } : { error: 'No file has that id.' };
  }
  const folder = await folderById({ ownerId, folderId: input.folderId! });
  if (!folder) return { error: 'No folder has that id.' };
  const got = await fileDataRowsIn(ownerId, folder.path, {
    below: true,
    ...(input.after ? { after: input.after } : {}),
    limit: input.limit,
  });
  const total = got[0]?.total ?? 0;
  return { rows: got, next: total > got.length ? got[got.length - 1]!.id : null };
}

/** The tabs of a file's database, and whether that database is the kept
 *  pre-doclang copy of a mixed PDF (`pre`; fileDbOf). */
type LookTabs = { tabs: { name: string; columns: string[] }[]; pre: boolean };

/** One file, looked at once for every pipeline: its row as it stands now,
 *  and the tabs of its database. */
type Look = {
  now: () => ReturnType<typeof readFileRowNow>;
  tabs: () => Promise<LookTabs | null>;
};

function lookAt(ownerId: string, row: FileDataRow): Look {
  let now: ReturnType<typeof readFileRowNow> | undefined;
  let tabs: Promise<LookTabs | null> | undefined;
  return {
    now: () => (now ??= readFileRowNow(row.id, ownerId)),
    tabs: () =>
      (tabs ??= (async () => {
        // The one rule of where a file's database is (fileDbOf): the live
        // one, else the kept pre-doclang copy of a mixed PDF.
        const found = await fileDbOf(row.id, fileSha256Of(row));
        if (!found) return null;
        try {
          return {
            tabs: describeWorkbook(found.sqlite).map((t) => ({
              name: t.name,
              columns: t.columns.map((c) => c.name),
            })),
            pre: found.pre,
          };
        } catch {
          return null;
        }
      })()),
  };
}

/** Why this pipeline does not take this file, or null when it does. */
async function skipOf(
  p: PipelineManifest,
  state: Pick<PipelineState, 'offIn'>,
  row: FileDataRow,
  look: Look,
  pipelines: BoxPipelines,
): Promise<PipelineRunSkip | null> {
  const ext = fileDataExt(row);
  const role = roleOf(p);
  // A Transformer and an Agent work on a database a Reader made, for the
  // extensions they name. A Reader takes the files it is the box's reader of.
  const onDatabase = role === 'after' || role === 'agent';
  if (onDatabase ? !p.match.ext.includes(ext) : pipelines.readerFor(ext)?.id !== p.id) {
    return 'no-match';
  }
  if (!isFileSha256(fileSha256Of(row))) return 'no-sha';
  const now = await look.now();
  if (!now) return 'no-sha';
  if (now.isPrivate) return 'private';
  if (pipelineOffHere(state, now.home)) return 'not-attached';
  if (!onDatabase) return null;
  const db = await look.tabs();
  // A kept pre-doclang copy is the DocLang Agent's only (its run again of a
  // mixed PDF, in place): for any other pipeline the PDF has no database.
  if (!db || (db.pre && p.produces.doclang !== true)) return 'no-database';
  // An Agent reads the file's bytes, so it has no shape to match.
  return role === 'agent' || afterMatches(p, ext, db.tabs) ? null : 'no-match';
}

/**
 * The dry run, or with `apply` the run, of the pipelines on one file or a
 * folder. The one rights check is the first thing it does: the edit of the
 * file or folder (a refusal throws, and the one mapper words it). The busy
 * check and the cap are the cost checks.
 */
export async function runPipelines(
  ownerId: string,
  input: PipelineRunInput,
): Promise<{ ok: true; answer: PipelineRunAnswer } | { ok: false; error: string }> {
  const fileId = typeof input.file_id === 'string' ? input.file_id : undefined;
  const folderId = typeof input.folder_id === 'string' ? input.folder_id : undefined;
  if (!fileId === !folderId)
    return {
      ok: false,
      error:
        'Pass one of file_id and folder_id, not both: a file, or a folder and its sub-folders.',
    };
  const id = (fileId ?? folderId)!;
  if (!UUID_RE.test(id)) return { ok: false, error: 'file_id or folder_id must be an id.' };
  // The one rights check: edit of the file or folder, before anything.
  await assertItemRight(id, 'edit');
  const after = typeof input.after === 'string' ? input.after : undefined;
  if (input.after !== undefined && (!after || !UUID_RE.test(after))) {
    return { ok: false, error: 'after must be the file id a cut run gave as `next`.' };
  }
  const limit = input.limit === undefined ? RUN_DEFAULT_LIMIT : input.limit;
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1) {
    return { ok: false, error: `limit must be a whole number from 1 to ${RUN_MAX_LIMIT}.` };
  }
  const apply = input.apply === true;
  const named = typeof input.pipeline === 'string' ? input.pipeline : undefined;
  if (input.pipeline !== undefined && named === undefined) {
    return { ok: false, error: 'pipeline must be a pipeline id.' };
  }
  const pipelines = await boxPipelines(ownerId, undefined, await diskAnswer());
  const one = named === undefined ? null : pipelines.byId(named);
  if (named !== undefined && !one) {
    const ids = pipelines.acted.map((p) => p.id).join(', ');
    return { ok: false, error: `There is no pipeline "${named.slice(0, 40)}": one of ${ids}.` };
  }
  if (one && isRouter(one)) return { ok: false, error: ROUTER_REFUSED };
  // An own row that does not run (the registry's problem): nothing to run.
  const problem = one?.source === 'own' ? pipelines.problems.get(one.id) : undefined;
  if (problem) return { ok: false, error: problem };
  if (apply && !one) {
    return {
      ok: false,
      error: 'apply needs a pipeline: run without apply first, and name one of its choices.',
    };
  }

  const page = await filesOf(ownerId, {
    ...(fileId ? { fileId } : { folderId: folderId! }),
    ...(after ? { after } : {}),
    limit: Math.min(RUN_MAX_LIMIT, limit),
  });
  if ('error' in page) return { ok: false, error: page.error };
  const busy = await extractQueueBusy();
  const looks = page.rows.map((row) => lookAt(ownerId, row));

  const choices: PipelineRunAnswer['choices'] = [];
  let skipped: Record<string, number> = {};
  let take: string[] = [];
  for (const p of one ? [one] : pipelines.all) {
    const state = await pipelineStateOf(ownerId, p);
    const role = roleOf(p);
    const mine: string[] = [];
    const skips: Record<string, number> = {};
    for (const [i, row] of page.rows.entries()) {
      const skip = await skipOf(p, state, row, looks[i]!, pipelines);
      if (skip === null) mine.push(row.id);
      else skips[skip] = (skips[skip] ?? 0) + 1;
    }
    if (one || mine.length > 0 || Object.keys(skips).some((w) => w !== 'no-match')) {
      choices.push({
        pipeline: p.id,
        name: p.name,
        files: mine.length,
        refused: null,
        // The most a run of these files can ask a model: the files times
        // the file's cap. Null: this pipeline asks no model.
        asksMax: role === 'agent' ? mine.length * asksMaxOf(p) : null,
      });
    }
    if (one) {
      skipped = skips;
      take = mine;
    }
  }

  let queued = 0;
  // A Reader's run of ONE file of a type with a router (a PDF; Q2): its
  // job may ask the page types of the pages with none stored (`pages`),
  // behind the job's own two checks and the caps. A folder's run asks none.
  const only = fileId !== undefined && page.rows.length === 1 ? page.rows[0]! : null;
  const pages =
    only !== null &&
    one !== null &&
    roleOf(one) === 'reader' &&
    pipelines.routerFor(fileDataExt(only)) !== null;
  if (apply && one && !busy) {
    for (const fid of take) {
      await notifyPipelineRun(fid, one.id, pages ? { pages: true } : {});
      queued += 1;
    }
  }
  return { ok: true, answer: { apply, busy, choices, queued, skipped, next: page.next } };
}

export const pipeline_run: BuiltinToolDef = {
  slug: 'pipeline_run',
  // A member's own client runs it; no agent is granted it (no tool group
  // holds it in phase 2).
  mcpOnly: true,
  policy: {
    // The owner's rule: building an item's database again is an edit of it,
    // as its itemArgs ask (the form of process_extraction).
    matrix: { action: 'edit', param: 'file_id', kinds: ['file'] },
    effect: 'write',
    // The tool calls no model: it queues. An Agent's job spends on the
    // box's vision worker behind its own guards and the day cap
    // (pipeline-ask.ts), as an upload's job spends behind its own; a
    // Reader's run of one PDF spends on page asks behind the same guards
    // as an upload's (pdfPageDeciderOf) and the same day cap.
    spends: 'none',
    // An Agent's run can spend on the box's vision worker, so an API key or
    // a peer must have this tool named. A member keeps what he may do by hand.
    peerRisky: true,
    scope: 'any',
    // The queue-time check and the audit's targets; the run's check is
    // runPipelines' assertItemRight.
    itemArgs: [{ param: 'file_id' }, { param: 'folder_id' }],
    clientSourced: CS.onNodes('file_id', 'folder_id'),
    recipe: { step: 'forbidden' },
  },
  preconditions: [...FILE_ID_PRE, ...FOLDER_ID_PRE],
  name: 'Run a pipeline',
  description:
    "Run a pipeline again on a file or a folder tree. Without `apply`, a dry run: `choices` lists the pipelines that can run and the files each takes. `apply: true` with one `pipeline` queues each file: a reader rebuilds its database, a Transformer ('site-tags') writes its tabs again; neither asks a model, but a reader's run of one PDF (`file_id`) on a box with page types on may cost one page ask per page with no stored type. An Agent asks at most `asksMax`; a second run pays nothing. Asks stay within the box's day cap. `skipped` counts files left, by word. `busy: true`: nothing was queued. When `next` is set, call again with `after: next`. Read results with `file_sql`.",
  inputSchema: {
    type: 'object',
    properties: {
      file_id: { type: 'string', format: 'uuid', description: 'One file. Or folder_id.' },
      folder_id: {
        type: 'string',
        format: 'uuid',
        description: 'A folder: its files and those of its sub-folders. Or file_id.',
      },
      pipeline: {
        type: 'string',
        pattern: '^[a-z0-9][a-z0-9-]{0,39}$',
        description: "A pipeline id from the dry run's choices. Needed with apply.",
      },
      apply: {
        type: 'boolean',
        default: false,
        description: 'Without it, the dry run: nothing is queued. true: queue the run.',
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: RUN_MAX_LIMIT,
        default: RUN_DEFAULT_LIMIT,
        description: 'The most files this call looks at.',
      },
      after: {
        type: 'string',
        format: 'uuid',
        description: 'Go on after this file id: the `next` of the call before.',
      },
    },
  },
  handler: async (input, ctx) => {
    const res = await runPipelines(ctx.ownerId, input);
    return res.ok ? { ok: true, output: res.answer } : { ok: false, error: res.error };
  },
};
