/**
 * The parser job `pipelineRun`: one step of a packaged pipeline, run in this
 * job process (docs/pipelines.md, "The runner"). One job is one process, so
 * the step needs no child of its own; the server kills the group at the
 * deadline, as for every job.
 *
 * The options are `{ id, request }`. The id is looked up in the package
 * index (@mantle/files/pipelines/pkg); an id that is not a key is a
 * `bad_request`, and no path is built from the request. The step gets the
 * job handle (StepJob), its result is checked (checkStepResult) and written
 * to `out.json` as `{ ok: true, result, pictures }`.
 *
 * The time of a pipeline is not this job's to keep: a step may be
 * synchronous, and no timer here could fire before it ends. The server kills
 * the job's group at the pipeline's deadline (parserJobTimeoutMs: its
 * `needs.timeMs` when under the job's 240 s), and answers `timeout`. The job
 * handle's `deadline` is built on the same number. A throw is a JobFailure
 * by failureOf, as for every job; a step that returns `failed` is a
 * JobFailure('failed').
 *
 * The index is ./pipeline-index.ts (the test-only package only when
 * PARSER_TEST_PIPELINES is 1). An id the index does not hold is an own
 * pipeline's (docs/pipelines.md, "Own pipelines"): the options carry its
 * `version` (or `draft`, the word of a test's draft folder), and its folder on the read-only
 * mount is built from those checked words only (ownPipelineOf). A Bun step
 * is imported from there and called in this process, as a built-in's; a
 * Python step runs as a child of this job (pythonStep). One job, one
 * result check, one failure count for both. A Python built-in (`drawing-raster`)
 * runs its file of the CAD tier the same way (builtinPythonEntry).
 */
import { createReadStream, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { env } from '@mantle/config';
import {
  FILE_TABS_WRITE,
  PICTURE_WORKERS,
  PIPELINE_ROWS_FILE,
  writeSpills,
  VISION_WORKER,
  type PipelineManifest,
  type PipelineStep,
  type PipelineStepRequest,
  type StepJob,
} from '@mantle/files/pipelines/contract';
import {
  PARSER_ANSWER_MAX_BYTES,
  PARSER_PICTURES_BUDGET_BYTES,
  parserJobTimeoutMs,
} from '@mantle/files/parser-wire';
import { stepLoaderOf } from '@mantle/files/pipelines/pkg';
import { checkStepResult } from '@mantle/files/pipelines/step-check';
import { tabRowsOf } from '@mantle/files/pipelines/tabs-body';
import {
  CAD_DIR,
  CAD_EE_DIR,
  childFailure,
  dwfRenderer,
  dwgRender,
  pdfEye,
  pdfPagePieces,
  pythonOf,
  sheetPictures,
} from './cad';
import { JobFailure } from './job-failure';
import { mppToMspdi } from './mpp';
import type { JobPaths } from './jobs';
import { shrinkLargeImages } from './pdf-shrink';
import { qpdfPage, qpdfPageCount, qpdfThere } from './pdf-split';
import { PICTURES_RESERVE_MS, jobEndOf, pdfPictures } from './pictures';
import { ownPipelineOf, pipelineIndex } from './pipeline-index';
import { childEnv, runChild } from './proc';

/** The job handle of this job. Each child of the CAD tier gets the time
 *  left to `end`, as `pdfEye` does, so the step keeps time to build its
 *  write after the child. */
export function jobHandle(p: JobPaths, jobEnd: number): StepJob {
  const end = jobEnd - PICTURES_RESERVE_MS;
  const pageCut = (page: number, file: string) =>
    qpdfPage(p.input, page, path.join(p.dir, path.basename(file)), p.dir, end - Date.now());
  return {
    bytes: () => fs.readFile(p.input),
    tabRows: (tab) =>
      tabRowsOf(createInterface({ input: createReadStream(p.input), crlfDelay: Infinity }), tab),
    dir: p.dir,
    deadline: end,
    pdfEye: pdfEye(p.dir, end),
    pdfPictures: pdfPictures(p.input, p.dir, jobEnd),
    pdfPagePieces: (png, widthMm, name) => pdfPagePieces(png, widthMm, p.dir, name, end),
    pdfShrinkImages: (maxPixels, pages) => shrinkLargeImages(p.input, p.dir, end, maxPixels, pages),
    pdfPageCount: () => qpdfPageCount(p.input, p.dir, end - Date.now()),
    pdfPage: async (page, file) => (await pageCut(page, file))?.bytes ?? null,
    pdfPageCut: async (page, file, window) => {
      const cut = await pageCut(page, file);
      if (!cut?.pastCap) return cut && { bytes: cut.bytes };
      // The cut held an image pdfjs left out of the body's picture, and is
      // under the cap now: the page's picture is drawn from it.
      const [picture] = await pdfPictures(
        path.join(p.dir, path.basename(file)),
        p.dir,
        jobEnd,
      )([{ ...window, pageNumber: 1 }], end);
      return picture ? { bytes: cut.bytes, picture } : null;
    },
    cadRender: async (opts) => {
      const out = path.join(p.dir, 'cad-render.json');
      await dwgRender(p.input, { ...opts }, p.dir, out, end - Date.now());
      return JSON.parse(await fs.readFile(out, 'utf8')) as Record<string, unknown>;
    },
    dwfRender: (bytes, opts) => dwfRenderer(p.dir, end - Date.now())(bytes, opts),
    sheetPictures: (spec) => sheetPictures(p.input, spec, p.dir, end - Date.now()),
    mppToMspdi: () => mppToMspdi(p.input, p.dir, end - Date.now()),
  };
}

/** The pictures a step names: those of a write call and the one of each
 *  vision ask of an Agent (docs/pipelines.md, "Agents") or decider ask of a
 *  router's page (PICTURE_WORKERS), files in the job's
 *  folder, in order, each one time, until the answer's budget is spent.
 *  A test with no parser has a copy with no budget
 *  (packages/files/src/pipelines/test-job.ts picturesOf): the parser depends
 *  on that package, so the copy cannot import this one. */
export async function picturesOf(
  dir: string,
  calls: readonly { call: string; tool?: string; worker?: string; input?: unknown }[],
): Promise<{ file: string; bytes_base64: string }[]> {
  const out: { file: string; bytes_base64: string }[] = [];
  const sent = new Set<string>();
  let total = 0;
  for (const c of calls) {
    const input = (c.input ?? {}) as {
      pictures?: readonly { file?: unknown }[];
      picture?: unknown;
    };
    const named =
      c.call === 'tool' && c.tool === FILE_TABS_WRITE
        ? (input.pictures ?? [])
        : c.call === 'worker' && PICTURE_WORKERS.includes(String(c.worker))
          ? [{ file: input.picture }]
          : [];
    for (const pic of named) {
      if (typeof pic.file !== 'string' || sent.has(pic.file)) continue;
      sent.add(pic.file);
      // A name in the job's folder, never a path out of it; its size before
      // its bytes, so a picture past the budget is never read.
      const at = path.join(dir, path.basename(pic.file));
      const size = (await fs.stat(at).catch(() => null))?.size;
      if (size === undefined || total + size > PARSER_PICTURES_BUDGET_BYTES) continue;
      const bytes = await fs.readFile(at).catch(() => null);
      if (!bytes || total + bytes.length > PARSER_PICTURES_BUDGET_BYTES) continue;
      total += bytes.length;
      out.push({ file: pic.file, bytes_base64: bytes.toString('base64') });
    }
  }
  // Then each page ask's one-page PDF (the mark of a scanned page), after
  // EVERY picture, so a PDF never takes a picture's place in the budget:
  // past it, the PDF is the one left out. A guard only: the step keeps its
  // PDFs inside the budget, and does not ask a page whose PDF is past it
  // (the core would read an ask with no PDF by vision).
  for (const c of calls) {
    const pdf = (c.input as { pdf?: unknown } | undefined)?.pdf;
    if (c.call !== 'worker' || c.worker !== VISION_WORKER || typeof pdf !== 'string') continue;
    if (sent.has(pdf)) continue;
    sent.add(pdf);
    const at = path.join(dir, path.basename(pdf));
    const size = (await fs.stat(at).catch(() => null))?.size;
    if (size === undefined || total + size > PARSER_PICTURES_BUDGET_BYTES) continue;
    const bytes = await fs.readFile(at).catch(() => null);
    if (!bytes || total + bytes.length > PARSER_PICTURES_BUDGET_BYTES) continue;
    total += bytes.length;
    out.push({ file: pdf, bytes_base64: bytes.toString('base64') });
  }
  return out;
}

/** The step of the pipeline the options name: a built-in's from the index
 *  (a built-in id always wins), else an own one's from the mount
 *  (ownPipelineOf): its Bun module, or its Python file as a child of this
 *  job (pythonStep). */
export async function stepOf(
  opts: Record<string, unknown>,
): Promise<{ step: PipelineStep; manifest: PipelineManifest }> {
  const id = typeof opts.id === 'string' ? opts.id : '';
  const { loaders, manifests } = await pipelineIndex();
  const load = stepLoaderOf(loaders, id);
  const manifest = manifests.find((m) => m.id === id);
  if (load && manifest) return { step: (await load()).step, manifest };
  // A Python built-in: a file of the CAD tier, by its name only.
  if (manifest?.runtime === 'python' && manifest.entry) {
    return { step: pythonStep(builtinPythonEntry(manifest.entry)), manifest };
  }
  const own = await ownPipelineOf(opts);
  const entry = path.join(own.dir, own.manifest.entry ?? '');
  if (own.manifest.runtime === 'python') {
    return { step: pythonStep(entry), manifest: own.manifest };
  }
  // A load failure (a bad import, a native part of another CPU type) throws
  // here: a `failed` job (failureOf), a verdict on the file, so its read is
  // `unreadable` at once, with the loader's sentence.
  const mod = (await import(entry)) as { step?: unknown };
  if (typeof mod.step !== 'function') {
    throw new JobFailure('failed', `the package ${id} exports no step from ${own.manifest.entry}`);
  }
  return { step: mod.step as PipelineStep, manifest: own.manifest };
}

/** The file of a Python built-in: in the CAD tier's folder (CAD_DIR), by
 *  the base name of its manifest's entry, or in its ee folder for an entry
 *  `ee/<file>` (Enterprise Edition code, LICENSE-EE.md). */
export function builtinPythonEntry(entry: string): string {
  const name = path.basename(entry);
  return entry === `ee/${name}` ? path.join(CAD_EE_DIR, name) : path.join(CAD_DIR, name);
}

/** The boot smoke's check: the file of each Python built-in is there, so a
 *  build that lost one fails the image, not an upload. Where the parser's
 *  Python is named (PARSER_PYTHON: the image), the raster reader also loads
 *  with its libraries and finds libtiff. */
export async function pythonBuiltinsThere(): Promise<number> {
  const { manifests } = await pipelineIndex();
  const python = manifests.filter((m) => m.runtime === 'python' && m.entry);
  for (const m of python) await fs.access(builtinPythonEntry(m.entry!));
  if (env('PARSER_PYTHON')) {
    const tmp = os.tmpdir();
    const ended = await runChild(
      pythonOf(),
      ['-c', 'import drawing_raster; drawing_raster.libtiff()'],
      { timeoutMs: 60_000, cwd: CAD_EE_DIR, env: childEnv(tmp, { PYTHONDONTWRITEBYTECODE: '1' }) },
    );
    if (ended.code !== 0) throw childFailure(ended, 'the raster reader');
  }
  return python.length;
}

/** The boot smoke's check, in the image (PARSER_PYTHON is named there):
 *  qpdf, the cutter of page windows, and Tesseract with its English data,
 *  the local OCR of the CAD tier's Readers (docs/parser.md). Outside the
 *  image (a dev box, the gate) there is nothing to check. */
export async function ocrToolsThere(): Promise<number> {
  if (!env('PARSER_PYTHON')) return 0;
  const tmp = os.tmpdir();
  await qpdfThere(tmp);
  const langs = await runChild('tesseract', ['--list-langs'], {
    timeoutMs: 30_000,
    cwd: tmp,
    env: childEnv(tmp),
    stdout: true,
  });
  if (langs.code !== 0 || !/^eng$/m.test(langs.stdout)) {
    throw childFailure(langs, 'tesseract with its English data');
  }
  const py = await runChild(pythonOf(), ['-c', 'import pdfplumber, pypdfium2'], {
    timeoutMs: 60_000,
    cwd: tmp,
    env: childEnv(tmp, { PYTHONDONTWRITEBYTECODE: '1' }),
  });
  if (py.code !== 0) throw childFailure(py, 'pdfplumber and pypdfium2');
  return 3;
}

/**
 * A Python step, own (docs/pipelines.md, "Own pipelines") or built in
 * ("The raster drawing reader"): the job writes
 * `request.json` in its folder beside `in.bin`, starts the package's entry
 * as a child in the job's own group (runChild, with childEnv: nothing of
 * the parser's), with the job's folder as its one argument and its working
 * folder, and reads `result.json` back. The result is checked as every
 * result. The child gets the time left to the handle's deadline; the
 * server's kill of the group at the job's deadline takes it in any case.
 */
function pythonStep(entry: string): PipelineStep {
  return async (request, job) => {
    await fs.writeFile(path.join(job.dir, 'request.json'), JSON.stringify(request));
    const ended = await runChild(pythonOf(), [entry, job.dir], {
      timeoutMs: Math.max(1_000, job.deadline - Date.now()),
      cwd: job.dir,
      env: childEnv(job.dir, {
        PYTHONDONTWRITEBYTECODE: '1',
        MPLBACKEND: 'Agg',
        MPLCONFIGDIR: path.join(job.dir, '.mpl'),
      }),
    });
    if (ended.code !== 0) throw childFailure(ended, 'the Python step');
    const file = path.join(job.dir, 'result.json');
    // Its size first: a result past the answer cap is `too_large`, as
    // jsonOf answers a Bun step's, and is never read whole.
    const size = await fs.stat(file).then(
      (s) => s.size,
      () => null,
    );
    if (size === null) throw new JobFailure('failed', 'the Python step wrote no result.json');
    tooLarge(size, PARSER_ANSWER_MAX_BYTES);
    try {
      return JSON.parse(await fs.readFile(file, 'utf8')) as never;
    } catch {
      throw new JobFailure('failed', 'the Python step wrote no result.json that is JSON');
    }
  };
}

export async function runPipelineJob(opts: Record<string, unknown>, p: JobPaths): Promise<void> {
  const id = typeof opts.id === 'string' ? opts.id : '';
  const request = opts.request as PipelineStepRequest | undefined;
  const { step, manifest } = await stepOf(opts);
  if (!request || typeof request !== 'object' || typeof request.step !== 'number') {
    throw new JobFailure('bad_request', "'request' is required");
  }
  // The server's kill deadline of this job, for the handle's deadline.
  const timeoutMs = parserJobTimeoutMs('pipelineRun', manifest.needs?.timeMs);
  // The check sees exactly what is sent: the JSON form of the result, as on
  // the old path, where out.json was JSON too. So a number that is not
  // finite is null and an undefined cell is dropped to null, not a refusal.
  // The result object is not kept: only its text lives on into the parse.
  const sent = jsonOf(await step(request, jobHandle(p, jobEndOf(timeoutMs))));
  const checked = checkStepResult(JSON.parse(sent));
  if (!checked.ok) throw new JobFailure('failed', `the step's result was refused: ${checked.why}`);
  const { result } = checked;
  if (result.status === 'failed') {
    throw new JobFailure(
      'failed',
      (result.warnings ?? []).join(' ').slice(0, 2000) || `${id} failed`,
    );
  }
  // Spilled rows (the write's `spilled`) only for a run that takes them,
  // and the file only for a write that names them: the answer sends the
  // file whenever it is there (answer.ts).
  const spilled = writeSpills(result.calls);
  if (spilled && request.spill !== true) {
    throw new JobFailure('failed', "the step's result was refused: it spilled rows unasked");
  }
  const rowsFile = path.join(p.dir, PIPELINE_ROWS_FILE);
  if (!spilled) await fs.rm(rowsFile, { force: true });
  else if (!(await fs.stat(rowsFile).catch(() => null))?.isFile()) {
    throw new JobFailure('failed', "the step's result was refused: its spilled rows are missing");
  }
  const pictures = await picturesOf(p.dir, result.calls ?? []);
  await fs.writeFile(
    p.outJson,
    `{"ok":true,"result":${sent},"pictures":${JSON.stringify(pictures)}}`,
  );
}

/** A step's result as JSON, once. A result JSON cannot hold (a cycle, a
 *  bigint) or none at all is a refused result. A text over the answer cap
 *  is `too_large`, final, the answer the server gives the out.json later
 *  (answer.ts), given here before the text is parsed, so a result too large
 *  to send never costs the parse's memory (a `crashed` job, counted). */
export function jsonOf(raw: unknown, maxBytes = PARSER_ANSWER_MAX_BYTES): string {
  let sent: string | undefined;
  try {
    sent = JSON.stringify(raw);
  } catch {
    sent = undefined;
  }
  if (sent === undefined) {
    throw new JobFailure('failed', "the step's result was refused: it is not JSON");
  }
  tooLarge(Buffer.byteLength(sent, 'utf8'), maxBytes);
  return sent;
}

/** An answer of `size` bytes past `maxBytes`: `too_large`, final. */
function tooLarge(size: number, maxBytes: number): void {
  if (size > maxBytes) {
    throw new JobFailure(
      'too_large',
      `the answer is ${Math.round(size / 1024 / 1024)} MB, past the ${maxBytes / 1024 / 1024} MB an answer may be`,
      { final: true },
    );
  }
}
