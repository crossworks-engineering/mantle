/**
 * Test one pipeline on one file (docs/pipelines.md, "Test on one file"):
 * the one function of POST /api/pipelines/:id/test and `pipeline_test`.
 * Nothing is written: no database, no row, no stamp, no word. The result is
 * in memory only, and gives the first rows of each tab.
 *
 *  - A reader: the file's bytes, read in the caller's scope, then
 *    parseFileSheets with no decider. So a PDF the rules leave unsure is
 *    `unsure`, and no model is asked (the rule of the re-read of phase 1:
 *    no caller without a decider starts a model call).
 *  - An `after` pipeline: the file's database at its own bytes, opened read
 *    only; the match rule on its real tabs; then its code. It never reads
 *    the file. A test reads no off list: an Admin tests on a file of his
 *    pick, also where the pipeline is off.
 *  - An Agent: the file's bytes, then its one step, which cuts the pictures
 *    and gives its asks (agentStep), and the core's check of them
 *    (checkAsks), as a real run makes it. No ask is sent: the result shows
 *    each ask it would make (`asks`), and no tab. As a real run, it takes
 *    only a file with a database, where its tab would live.
 *
 * `options` are checked by checkOptions, then used over the saved ones, so
 * an Admin tries a value before the save.
 *
 * The parser has one slot. A test waits for it as an interactive call (a
 * person is waiting) and gives `busy` when it does not get it. `busy` is no
 * failure, and a test counts no failure against the bytes: its parser
 * exchanges use a ledger that keeps nothing.
 *
 * No rights check here, by design: the route's policy and the tool's scope
 * (area `settings`) are the check, and the file row is read in the
 * caller's scope on both doors (the route enters the login's scope with
 * withViewer; the tool runs in it). Not a person-only act: it writes
 * nothing and asks no model.
 */
import { pdfPageUseOf } from '@mantle/decisions';
import {
  afterSheetsOf,
  agentInputOf,
  formLaneMaxOf,
  headOfSheets,
  parseFileSheets,
} from '@mantle/content/file-database';
import { AgentAskError, checkAsks } from '@mantle/content/pipeline-agent';
import { agentStep, stepFileOf } from '@mantle/content/pipeline-runner';
import {
  boxPipelines,
  pipelinesOf,
  type BoxPipeline,
  type BoxPipelines,
} from '@mantle/content/pipeline-registry';
import { ownManifests, pipelineStateOf } from '@mantle/content/pipeline-state';
import {
  diskAnswer,
  draftWord,
  removeDraftFolder,
  writePackageFolder,
} from '@mantle/content/pipeline-folder';
import { readerGivesText } from '@mantle/content/reader-passes';
import {
  afterMatches,
  checkOptions,
  effectiveOptions,
  fileDataExt,
  fileDataRefusal,
  fileDataRow,
  fileDbSqlitePath,
  fileSha256Of,
  isAfterPipeline,
  isAgent,
  isParserError,
  isRouter,
  pdfFileTabOf,
  readFileNodeBytes,
  shapesOf,
  withParserScope,
  type ParserFailureLedger,
} from '@mantle/files';
import { databaseCutOf, type ParsedSheet } from '@mantle/files/sheet-to-grid';
import { describeWorkbook, importMaxRows } from '@mantle/tabledb';
import type { PipelineTestResult } from '@mantle/client-types';
import { FILE_ID_PRE } from './builtins-common';
import { FILES_SCHEMA, ownCheck } from './pipeline-install';
import { ROUTER_REFUSED } from './pipeline-run';
import type { BuiltinToolDef } from './types';

/** The rows of each tab a test gives. */
export const PIPELINE_TEST_FIRST_ROWS = 5;
/** A cell of those rows is cut here: a drawing's row can hold its SVG. */
export const PIPELINE_TEST_CELL_MAX = 200;
/** A tab name and a column name are cut here. */
export const PIPELINE_TEST_NAME_MAX = 100;
/** The most tabs a test gives. */
export const PIPELINE_TEST_TABS_MAX = 20;
/** The most columns of a tab a test gives, with their cells. */
export const PIPELINE_TEST_COLUMNS_MAX = 100;

/** A failure ledger that keeps nothing: a test counts no failure against
 *  the bytes, so it never changes what a later read of the file does. */
const NO_LEDGER: ParserFailureLedger = {
  get: () => Promise.resolve(null),
  add: () => Promise.resolve(0),
};

/** `files`: a draft package to test in place of the installed one
 *  (docs/pipelines.md, "Own pipelines"). */
export type PipelineTestInput = { fileId: string; options?: unknown; files?: unknown };

export type PipelineTestAnswer =
  | { ok: true; result: PipelineTestResult }
  | { ok: false; error: string; missing?: 'pipeline' | 'file' };

const cut = (v: unknown) =>
  typeof v === 'string' && v.length > PIPELINE_TEST_CELL_MAX
    ? v.slice(0, PIPELINE_TEST_CELL_MAX)
    : v;

/** The tabs a write would make of these sheets (the rule of tabsOfSheets:
 *  a sheet with no column or no row makes no tab), each with its first rows.
 *  The answer is bounded: at most PIPELINE_TEST_TABS_MAX tabs and
 *  PIPELINE_TEST_COLUMNS_MAX columns a tab, with one warning each when cut. */
function tabsOf(sheets: readonly ParsedSheet[]): {
  tabs: PipelineTestResult['tabs'];
  warnings: string[];
} {
  const all = sheets
    .map((sheet, i) => ({ sheet, name: sheet.name || `Sheet${i + 1}` }))
    .filter(({ sheet }) => sheet.columns.length > 0 && sheet.rows.length > 0);
  const warnings: string[] = [];
  if (all.length > PIPELINE_TEST_TABS_MAX) {
    warnings.push(`Only the first ${PIPELINE_TEST_TABS_MAX} of ${all.length} tabs are shown.`);
  }
  let wide = false;
  const tabs = all.slice(0, PIPELINE_TEST_TABS_MAX).map(({ sheet, name }) => {
    if (sheet.columns.length > PIPELINE_TEST_COLUMNS_MAX) wide = true;
    const columns = sheet.columns.slice(0, PIPELINE_TEST_COLUMNS_MAX);
    return {
      name: name.slice(0, PIPELINE_TEST_NAME_MAX),
      rows: sheet.rows.length,
      columns: columns.map((c) => c.name.slice(0, PIPELINE_TEST_NAME_MAX)),
      first: sheet.rows
        .slice(0, PIPELINE_TEST_FIRST_ROWS)
        .map((row) => row.slice(0, columns.length).map(cut)),
    };
  });
  if (wide) {
    warnings.push(`Only the first ${PIPELINE_TEST_COLUMNS_MAX} columns of a tab are shown.`);
  }
  return { tabs, warnings };
}

/** Whether a PDF drawing's sheets say the rules left its kind unsure. */
function pdfUnsure(sheets: readonly ParsedSheet[]): boolean {
  const file = sheets.find((s) => s.name === 'File');
  const row = file?.rows[0];
  if (!file || !row) return false;
  return (
    pdfFileTabOf(
      file.columns.map((c) => c.name),
      row,
    )?.kind === 'unsure'
  );
}

/**
 * Test pipeline `id` on file `fileId`, with `options` over the saved ones.
 * A refusal (no such pipeline, no such file in the caller's scope, a bad
 * option) is a plain sentence; anything else is a PipelineTestResult.
 */
export async function testPipeline(
  ownerId: string,
  id: string,
  input: PipelineTestInput,
): Promise<PipelineTestAnswer> {
  if (input.files === undefined) {
    return testWith(ownerId, id, input, await boxPipelines(ownerId, undefined, await diskAnswer()));
  }
  // A draft: checked as an install is, written to its draft folder, run in
  // place of the row of its id for this test only, and its folder removed
  // when the test ends. The registry of the box never sees it.
  const own = await ownCheck({ files: input.files }, await boxPipelines(ownerId));
  if (!own.ok) return own;
  const { manifest, bytes } = own.checked;
  if (manifest.id !== id) {
    return {
      ok: false,
      error: `The draft's pipeline.json names ${manifest.id}: test it as ${manifest.id}.`,
    };
  }
  // The test's own draft folder: two tests of one id never share one.
  const word = draftWord();
  const draft: BoxPipeline = { ...manifest, source: 'own', draft: word };
  try {
    await writePackageFolder(id, manifest.version, bytes, word);
    return await testWith(ownerId, id, input, pipelinesOf(await ownManifests(ownerId), draft));
  } finally {
    await removeDraftFolder(id, word);
  }
}

async function testWith(
  ownerId: string,
  id: string,
  input: PipelineTestInput,
  pipelines: BoxPipelines,
): Promise<PipelineTestAnswer> {
  const p: BoxPipeline | null = pipelines.byId(id);
  if (!p) {
    return {
      ok: false,
      error: `There is no pipeline "${id.slice(0, 40)}". Find the id with pipeline_list.`,
      missing: 'pipeline',
    };
  }
  if (isRouter(p)) return { ok: false, error: ROUTER_REFUSED };
  // An own row that does not run (the registry's problem): nothing to test
  // but a draft of it.
  const problem = p.source === 'own' ? pipelines.problems.get(p.id) : undefined;
  if (problem) return { ok: false, error: `${problem} To try a fix, send it as files.` };
  let given: Record<string, unknown> = {};
  if (input.options !== undefined) {
    const checked = checkOptions(p, input.options);
    if (!checked.ok) return { ok: false, error: checked.error };
    given = checked.values;
  }
  const row = await fileDataRow(ownerId, input.fileId);
  if (!row) return { ok: false, error: 'There is no file with that id.', missing: 'file' };

  const t0 = Date.now();
  const result = (
    status: PipelineTestResult['status'],
    more: Partial<
      Pick<PipelineTestResult, 'tabs' | 'warnings' | 'word' | 'textLength' | 'asks'>
    > = {},
  ): PipelineTestAnswer => {
    const tabs = more.tabs ?? [];
    return {
      ok: true,
      result: {
        status,
        pipeline: p.id,
        version: p.version,
        ms: Date.now() - t0,
        tabs,
        shapes: shapesOf(tabs),
        warnings: more.warnings ?? [],
        writes: tabs.length > 0 ? ['file_tabs_write'] : [],
        word: more.word ?? null,
        ...(more.textLength !== undefined ? { textLength: more.textLength } : {}),
        ...(more.asks !== undefined ? { asks: more.asks } : {}),
      },
    };
  };

  const ext = fileDataExt(row);
  if (!p.match.ext.includes(ext)) return result('not_mine', { word: 'no-match' });
  // The refusal file_sql gives (fileDataRefusal, one of four: not a table
  // type, no checksum, an email attachment seen below Admin, a private
  // file): a real build skips the file, so the test reads nothing of it.
  const refused = await fileDataRefusal(ownerId, row, pipelines.dbExts);
  if (refused) return result('not_mine', { word: refused.code });
  const saved = p.options ? (await pipelineStateOf(ownerId, p)).options : {};
  const options = effectiveOptions(p, { ...saved, ...given });

  if (isAgent(p)) {
    // As a real run: the Agent's tab lives in the database a Reader made.
    const sqlite = await fileDbSqlitePath(row.id, fileSha256Of(row));
    if (!sqlite) return result('not_mine', { word: 'no-database' });
    const loaded = await readFileNodeBytes(row);
    if (!loaded) return result('failed', { word: 'unreadable' });
    try {
      // The kind and the Reader's options, as a real run gives them.
      // As a real run: on a live box a page of unsure type is read too.
      const live = (await pdfPageUseOf(ownerId).catch(() => null))?.live === true;
      // As a real run: the form pages the form Agent reads (formLaneMaxOf).
      const formMax = ext === 'pdf' ? await formLaneMaxOf(ownerId, row.id, pipelines) : 0;
      const from = await agentInputOf(ownerId, ext, pipelines, sqlite, p, live, formMax);
      // The one step, in one parser job. No ask is sent, so nothing is paid.
      const step = await withParserScope({ interactive: true, failures: NO_LEDGER }, () =>
        agentStep(p, loaded.bytes, stepFileOf(loaded.bytes, ext), options, from),
      );
      if (step.status === 'not_mine') return result('not_mine', { word: 'no-match' });
      const asks = checkAsks(p, step.asks, step.pictures).map((a) => ({
        key: a.key.slice(0, PIPELINE_TEST_NAME_MAX),
        worker: a.worker,
        fields: a.fields.map((f) => f.name),
        bytes: a.picture.length,
        mime: a.mime,
        ...(a.list ? { list: true as const } : {}),
        ...(a.form ? { form: true as const } : {}),
        ...(a.page !== null ? { page: a.page } : {}),
      }));
      return result('ok', { warnings: step.warnings, asks });
    } catch (err) {
      if (isParserError(err) && err.code === 'busy') return result('busy');
      // The asks broke a rule (checkAsks): a real run would ask nothing.
      const why =
        err instanceof AgentAskError
          ? err.message
          : isParserError(err)
            ? `The parser answered ${err.code}.`
            : 'The read failed.';
      return result('failed', { warnings: [why] });
    }
  }

  if (isAfterPipeline(p)) {
    const abs = await fileDbSqlitePath(row.id, fileSha256Of(row));
    if (!abs) return result('not_mine', { word: 'no-database' });
    const tabs = describeWorkbook(abs).map((t) => ({
      name: t.name,
      columns: t.columns.map((c) => c.name),
    }));
    if (!afterMatches(p, ext, tabs)) return result('not_mine', { word: 'no-match' });
    let ran: Awaited<ReturnType<typeof afterSheetsOf>>;
    try {
      // A package: one parser job, as a reader's read below, and no ledger.
      ran = await withParserScope({ interactive: true, failures: NO_LEDGER }, () =>
        afterSheetsOf(p, abs, options),
      );
    } catch (err) {
      if (isParserError(err) && err.code === 'busy') return result('busy');
      return result('failed', {
        warnings: [isParserError(err) ? `The parser answered ${err.code}.` : 'The read failed.'],
      });
    }
    const { sheets, warnings } = ran;
    const shown = tabsOf(sheets);
    return result('ok', { tabs: shown.tabs, warnings: [...warnings, ...shown.warnings] });
  }

  const loaded = await readFileNodeBytes(row);
  if (!loaded) return result('failed', { word: 'unreadable' });
  let parsed: Awaited<ReturnType<typeof parseFileSheets>>;
  try {
    // No decider: a PDF the rules leave unsure asks no model.
    parsed = await withParserScope({ interactive: true, failures: NO_LEDGER }, () =>
      parseFileSheets(loaded.bytes, ext, { pipelines, ...(p.options ? { options } : {}) }),
    );
  } catch (err) {
    if (isParserError(err) && err.code === 'busy') return result('busy');
    return result('failed', {
      warnings: [isParserError(err) ? `The parser answered ${err.code}.` : 'The read failed.'],
    });
  }
  if (parsed.kind === 'not-plan' || parsed.kind === 'not-drawing') return result('not_mine');
  if (parsed.kind === 'none') return result('failed', { word: parsed.word });
  // A long read keeps its first rows, as the real build does (headOfSheets).
  const rows = parsed.sheets.reduce((n, s) => n + (s.columns.length > 0 ? s.rows.length : 0), 0);
  const max = importMaxRows();
  const { tabs, warnings } = tabsOf(rows > max ? headOfSheets(parsed.sheets, max) : parsed.sheets);
  const dbCut = databaseCutOf(parsed.readCuts);
  const cut = dbCut?.database_rows ?? dbCut?.database_size ?? dbCut?.database_time;
  if (cut) {
    const of = `${cut.atLeast ? 'at least ' : ''}${cut.total}`;
    warnings.push(`The database keeps ${cut.read} of ${of} rows; the cut is said on the file.`);
  } else if (rows > max) warnings.push(`The database keeps the first ${max} of ${rows} rows.`);
  // A Reader whose text is the file's (readerGivesText): the length of the
  // text its run gave. With no tabs that text is its whole result.
  const textLength = readerGivesText(p, ext) ? (parsed.readerText ?? 0) : undefined;
  if (tabs.length === 0) {
    if (parsed.readerText) return result('ok', { warnings, textLength: parsed.readerText });
    return result('failed', { word: 'no-rows' });
  }
  return result(p.id === 'drawing-pdf' && pdfUnsure(parsed.sheets) ? 'unsure' : 'ok', {
    tabs,
    warnings,
    ...(textLength !== undefined ? { textLength } : {}),
  });
}

export const pipeline_test: BuiltinToolDef = {
  slug: 'pipeline_test',
  // An Admin user's own client tests with it; no agent is granted it (no
  // tool group holds it in phase 2).
  mcpOnly: true,
  policy: {
    // The file is read in the caller's scope; a pipeline is no item.
    matrix: { action: 'read', param: 'file_id', kinds: ['file'] },
    effect: 'read',
    spends: 'none',
    // The route's area (POST /api/pipelines/:id/test). Not systemWhole: it
    // reads the file in the caller's scope, as pipeline_list reads in it.
    scope: { area: 'settings' },
    recipe: { step: 'forbidden' },
  },
  preconditions: FILE_ID_PRE,
  name: 'Test a pipeline',
  description:
    "Test one pipeline on one file: `status`, each tab with its row count, columns and first 5 rows, the shapes, warnings, and the calls it would make. **Nothing is written, and no model is asked.** `options` are tried in place of the saved ones, before `pipeline_set` saves them. A reader reads the file's bytes: a PDF the rules leave unsure gives `unsure`. A Transformer reads the file's database. An Agent runs its one step and gives `asks`, what it would ask a model: each ask's key, worker, fields, and its picture's size and type. `busy`: the parser was busy, try again. For the pipelines and their ids use `pipeline_list`; for all the rows of a file use `file_sql`.",
  inputSchema: {
    type: 'object',
    properties: {
      id: {
        type: 'string',
        // The id form of pipeline_set: an own pipeline's id, or a draft's,
        // is no id of the image.
        pattern: '^[a-z0-9][a-z0-9-]{0,39}$',
        description: "The pipeline's id, e.g. 'site-tags'.",
      },
      file_id: {
        type: 'string',
        format: 'uuid',
        description: 'The file to test it on, from `file_list` or `search`.',
      },
      options: {
        type: 'object',
        // The names are the pipeline's own: checkOptions refuses one it
        // does not declare.
        additionalProperties: true,
        description:
          'Option values to try in place of the saved ones, e.g. {"not_tags": ["NOTE"]}.',
      },
      files: {
        ...FILES_SCHEMA,
        description:
          'A draft package to test in place of the installed one (its id may be one not installed); the same form as pipeline_install takes.',
      },
    },
    required: ['id', 'file_id'],
  },
  handler: async (input, ctx) => {
    const res = await testPipeline(ctx.ownerId, String(input.id ?? ''), {
      fileId: String(input.file_id ?? ''),
      options: input.options,
      files: input.files,
    });
    if (res.ok) return { ok: true, output: res.result };
    return {
      ok: false,
      error:
        res.missing === 'file'
          ? `There is no file "${String(input.file_id ?? '').slice(0, 40)}" you can read. Find its id with file_list.`
          : res.error,
    };
  },
};
