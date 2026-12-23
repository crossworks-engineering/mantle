/**
 * A job handle for a test that runs a step in its own process (the golden
 * compare of a move, docs/pipelines.md): the body, the folder and the rows
 * of an `after` body, as the parser job gives them. The native helpers are
 * the parser's alone: a step that needs one is tested through a real parser
 * job (packages/content/src/pipeline-runner.test.ts shows how). Here the
 * PDF eye and the PDF pictures answer as on a parser with no OpenCV and no
 * picture: none (a raster page stays as the rules name it, `Kind from:
 * rules`, as on the host lane); a test may give its own (`helpers`).
 *
 * pipelineRunAnswer stands in for the parser's `pipelineRun` job in a test
 * that fakes the parser at the fetch: it runs the real step of the index
 * in this process on the request's body and answers as the job does.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { errorMessage } from '@mantle/std';
import { OPTS_LENGTH_HEADER, PARSER_ROUTES, ROWS_LENGTH_HEADER } from '../parser-wire';
import {
  PICTURE_WORKERS,
  PIPELINE_ROWS_FILE,
  writeSpills,
  VISION_WORKER,
  type PipelineStepRequest,
  type PipelineStepResult,
  type StepJob,
} from './contract';
import { PIPELINE_PACKAGES, stepLoaderOf } from './pkg';
import { tabRowsOf } from './tabs-body';

async function* linesOf(text: string): AsyncGenerator<string> {
  for (const line of text.split('\n')) yield line;
}

/** Fakes of the native helpers a test may give (the CAD tier's reply, the
 *  PDF eye and pictures, the Project converter). */
export type StepHelpers = Partial<
  Pick<
    StepJob,
    | 'cadRender'
    | 'pdfEye'
    | 'pdfPictures'
    | 'sheetPictures'
    | 'pdfShrinkImages'
    | 'pdfPageCount'
    | 'pdfPage'
    | 'pdfPageCut'
    | 'mppToMspdi'
  >
>;

export function inProcessStepJob(body: Buffer, dir: string, helpers: StepHelpers = {}): StepJob {
  const none = (name: string) => () => {
    throw new Error(`${name} runs only in a parser job`);
  };
  return {
    bytes: () => Promise.resolve(body),
    tabRows: (tab) => tabRowsOf(linesOf(body.toString('utf8')), tab),
    dir,
    deadline: Date.now() + 240_000,
    pdfEye: async () => null,
    pdfPictures: async (windows) => windows.map(() => null),
    pdfPagePieces: none('pdfPagePieces'),
    // No qpdf in a test: the body stays as it is.
    pdfShrinkImages: async () => {},
    // No qpdf in a test: the page objects of the body, counted. Good for
    // the plain PDFs a test makes; a test may give its own.
    pdfPageCount: async () => {
      const n = body.toString('latin1').match(/\/Type\s*\/Page(?![a-zA-Z])/g)?.length ?? 0;
      return n > 0 ? n : null;
    },
    // No qpdf in a test: no page is cut (a scanned page is then not asked);
    // a test may give its own.
    pdfPage: async () => null,
    pdfPageCut: async () => null,
    cadRender: helpers.cadRender ?? none('cadRender'),
    dwfRender: none('dwfRender'),
    sheetPictures: none('sheetPictures'),
    // No converter in a test: a test gives the XML it stands for.
    mppToMspdi: none('mppToMspdi'),
    ...helpers,
  };
}

/** The pictures a step's write names, and the one of each vision ask, read
 *  from its folder as the job reads them (server/parser/src/pipeline-job.ts
 *  picturesOf, with no budget). A copy: this package cannot import the
 *  parser's, which depends on it. A change to one goes to the other. */
function picturesOf(
  dir: string,
  result: PipelineStepResult,
): { file: string; bytes_base64: string }[] {
  const out: { file: string; bytes_base64: string }[] = [];
  const sent = new Set<string>();
  for (const c of result.calls ?? []) {
    const input = (c.input ?? {}) as {
      pictures?: { file: string }[];
      picture?: unknown;
    };
    const named =
      c.call === 'tool'
        ? (input.pictures ?? []).map((pic) => pic.file)
        : PICTURE_WORKERS.includes(String(c.worker)) && typeof input.picture === 'string'
          ? [input.picture]
          : [];
    for (const file of named) {
      const at = path.join(dir, path.basename(file));
      if (sent.has(file) || !existsSync(at)) continue;
      sent.add(file);
      out.push({ file, bytes_base64: readFileSync(at).toString('base64') });
    }
  }
  // Then the one-page PDFs of the page asks, after every picture (as the
  // parser sends them).
  for (const c of result.calls ?? []) {
    const pdf = (c.input as { pdf?: unknown } | undefined)?.pdf;
    if (c.call !== 'worker' || c.worker !== VISION_WORKER || typeof pdf !== 'string') continue;
    const at = path.join(dir, path.basename(pdf));
    if (sent.has(pdf) || !existsSync(at)) continue;
    sent.add(pdf);
    out.push({ file: pdf, bytes_base64: readFileSync(at).toString('base64') });
  }
  return out;
}

/** The answer of a step as the job sends it (server/parser/src/answer.ts):
 *  the JSON, then the rows file when the write names spilled rows, with
 *  their length in ROWS_LENGTH_HEADER. */
function answerOf(result: PipelineStepResult, dir: string): Response {
  const json = Buffer.from(JSON.stringify({ ok: true, result, pictures: picturesOf(dir, result) }));
  const spilled = writeSpills(result.calls);
  const rowsAt = path.join(dir, PIPELINE_ROWS_FILE);
  const rows = spilled && existsSync(rowsAt) ? readFileSync(rowsAt) : null;
  return new Response(rows ? Buffer.concat([json, rows]) : json, {
    headers: {
      'content-type': 'application/json',
      'content-length': String(json.length + (rows?.length ?? 0)),
      ...(rows ? { [ROWS_LENGTH_HEADER]: String(rows.length) } : {}),
    },
  });
}

/** The answer of the parser job `pipelineRun` to one request (the `init` a
 *  faked fetch gets), from the real step run in this process. */
export async function pipelineRunAnswer(
  init: RequestInit | undefined,
  helpers: StepHelpers = {},
): Promise<Response> {
  const all = Buffer.from(await new Response(init?.body ?? null).arrayBuffer());
  const headers = new Headers(init?.headers);
  const n = Number(headers.get(OPTS_LENGTH_HEADER) ?? 0);
  const opts = JSON.parse(all.subarray(0, n).toString('utf8')) as {
    id: string;
    request: PipelineStepRequest;
  };
  const load = stepLoaderOf(PIPELINE_PACKAGES, opts.id);
  if (!load) return Response.json({ ok: false, error: { code: 'bad_request' } }, { status: 400 });
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pipeline-run-answer-'));
  try {
    const { step } = await load();
    const result = await step(opts.request, inProcessStepJob(all.subarray(n), dir, helpers));
    return answerOf(result, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * A fetch for a test with no parser (a database test that uploads a CSV or a
 * workbook): it answers the job `pipelineRun` by running the packaged step in
 * this process, with the handle above, as the job would, and sends every
 * other route to `other` (by default a 503, a parser that is not there). A
 * throw of the step is the job's `failed`. The real job is tested through a
 * real parser (packages/content/src/pipeline-runner.test.ts).
 */
export function inProcessPipelineFetch(
  other: (url: string, init?: RequestInit) => Promise<Response> = async () =>
    new Response('no parser', { status: 503 }),
  helpers: StepHelpers = {},
): (input: unknown, init?: RequestInit) => Promise<Response> {
  return async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (new URL(url).pathname !== PARSER_ROUTES.pipelineRun) return other(url, init);
    const all = Buffer.from(await new Response(init?.body ?? null).arrayBuffer());
    const headers = new Headers(init?.headers);
    const headLength = Number(headers.get(OPTS_LENGTH_HEADER));
    const opts = JSON.parse(all.subarray(0, headLength).toString('utf8')) as {
      id: string;
      request: PipelineStepRequest;
    };
    const load = stepLoaderOf(PIPELINE_PACKAGES, opts.id);
    if (!load) {
      return Response.json(
        { ok: false, error: { code: 'bad_request', message: 'no such package' } },
        { status: 400 },
      );
    }
    const dir = mkdtempSync(path.join(os.tmpdir(), 'step-job-'));
    try {
      const { step } = await load();
      const result = await step(
        opts.request,
        inProcessStepJob(all.subarray(headLength), dir, helpers),
      );
      return answerOf(result, dir);
    } catch (err) {
      // A fake helper may throw the job's typed failure (a `code`).
      const code = (err as { code?: unknown } | null)?.code;
      return Response.json(
        {
          ok: false,
          error: { code: typeof code === 'string' ? code : 'failed', message: errorMessage(err) },
        },
        { status: 422 },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}
