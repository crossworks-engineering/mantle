/**
 * The job `pipelineRun` checks and sends the JSON form of a step's result
 * (./pipeline-job.ts), as the old path's out.json was JSON: a number cell
 * that is not finite, and a cell that is undefined, is null, and the result
 * stands. A result JSON cannot hold is a refused result, `failed`. A result
 * over the answer cap is `too_large`, final, before its text is parsed.
 * The step is the test-only package (pkg/test-echo), run in this process.
 * The CAD tier's children get the time left to the handle's deadline, not
 * the whole job time (the CAD tier is faked here: no Python).
 * The pictures of an answer (picturesOf): those a write names and the one
 * of each vision ask, each one time, from the job's folder only, inside the
 * answer's budget.
 */
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PARSER_PICTURES_BUDGET_BYTES } from '@mantle/files/parser-wire';
import { FILE_TABS_WRITE, PIPELINE_API, VISION_WORKER } from '@mantle/files/pipelines/contract';
import { JobFailure } from './job-failure';
import { jobPaths } from './jobs';
import { jobHandle, jsonOf, picturesOf, runPipelineJob } from './pipeline-job';
import { PICTURES_RESERVE_MS } from './pictures';

/** The time each faked child of the CAD tier was given. */
const given = vi.hoisted(() => ({
  dwg: [] as number[],
  dwf: [] as number[],
  sheet: [] as number[],
}));
vi.mock('./cad', async (importOriginal) => {
  const { promises: fsp } = await import('node:fs');
  return {
    ...(await importOriginal<typeof import('./cad')>()),
    dwgRender: async (_in: string, _o: unknown, _dir: string, out: string, ms: number) => {
      given.dwg.push(ms);
      await fsp.writeFile(out, '{}');
    },
    dwfRenderer: (_dir: string, ms: number) => async () => {
      given.dwf.push(ms);
      return { ok: false, code: 'faked', message: 'faked' };
    },
    sheetPictures: async (_in: string, _spec: unknown, _dir: string, ms: number) => {
      given.sheet.push(ms);
      return null;
    },
  };
});

const root = mkdtempSync(path.join(os.tmpdir(), 'pipeline-job-test-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => vi.stubEnv('PARSER_TEST_PIPELINES', '1'));
afterEach(() => vi.unstubAllEnvs());

describe('the job sends the JSON form of a result', () => {
  it('NaN, Infinity, -Infinity and undefined cells are null, and the tab keeps its row', async () => {
    const p = jobPaths(mkdtempSync(path.join(root, 'job-')));
    writeFileSync(p.input, 'x');
    await runPipelineJob(
      { id: 'test-echo', request: { api: PIPELINE_API, step: 1, options: { mode: 'odd' } } },
      p,
    );
    const out = JSON.parse(readFileSync(p.outJson, 'utf8')) as {
      ok: boolean;
      result: { status: string; calls: { input: { tabs: { rows: unknown[][] }[] } }[] };
    };
    expect(out.ok).toBe(true);
    expect(out.result.status).toBe('ok');
    expect(out.result.calls[0]!.input.tabs[0]!.rows).toEqual([[null, null, null, null, 1]]);
  });

  it('a result JSON cannot hold is refused: failed', () => {
    const cycle: Record<string, unknown> = { status: 'ok' };
    cycle.self = cycle;
    for (const raw of [cycle, undefined, { status: 'ok', n: 1n }]) {
      let err: unknown;
      try {
        jsonOf(raw);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(JobFailure);
      expect((err as JobFailure).code).toBe('failed');
    }
  });

  it('a result over the answer cap is too_large, final: the job throws it before it parses the text', () => {
    const raw = { status: 'ok', calls: [], warnings: ['x'.repeat(200)] };
    const size = Buffer.byteLength(JSON.stringify(raw), 'utf8');
    expect(jsonOf(raw, size)).toBe(JSON.stringify(raw));
    let err: unknown;
    try {
      jsonOf(raw, size - 1);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(JobFailure);
    expect((err as JobFailure).code).toBe('too_large');
    expect((err as JobFailure).final).toBe(true);
  });
});

describe('the CAD tier gets the time left, not the whole job time', () => {
  it('cadRender, dwfRender and sheetPictures get the time to the handle deadline, at the call', async () => {
    const p = jobPaths(mkdtempSync(path.join(root, 'job-')));
    writeFileSync(p.input, 'x');
    const left = 60_000;
    const job = jobHandle(p, Date.now() + PICTURES_RESERVE_MS + left);
    expect(await job.cadRender({})).toEqual({});
    await job.dwfRender(Buffer.from('x'), { dpi: 100 });
    expect(await job.sheetPictures({ ext: 'tif', pictures: [] })).toBeNull();
    for (const ms of [...given.dwg, ...given.dwf, ...given.sheet]) {
      expect(ms).toBeLessThanOrEqual(left);
      expect(ms).toBeGreaterThan(left - 5_000);
    }
    expect([given.dwg.length, given.dwf.length, given.sheet.length]).toEqual([1, 1, 1]);
  });
});

describe("the handle's cut of a scanned page (pdfPageCut, pdfPage)", () => {
  // Stand-ins, as in ./pdf-split.test.ts: a qpdf on the PATH whose cut is
  // the text of cut.txt, and a Python (PARSER_PYTHON) whose fit writes a
  // file pdfjs cannot draw. The pictures child is the real one.
  const tools = mkdtempSync(path.join(root, 'tools-'));
  const cutFile = path.join(tools, 'cut.txt');
  const SMALL_CUT = '%PDF-1.7 a one-page cut, under the limits';
  const DRAWN = '%PDF-1.7 drawn';
  // A0 at 300 dpi in one image: 139,489,119 pixels, past the book's cap.
  const PAST_CAP =
    '%PDF-1.7\n4 0 obj\n<< /Type /XObject /Subtype /Image /Width 9933 /Height 14043 ' +
    '/ColorSpace /DeviceGray /BitsPerComponent 1 /Length 4 >>\nstream\nscan\nendstream\nendobj\n';
  const window = {
    pageNumber: 1,
    scale: 200 / 72,
    maxSide: 4000,
    maxBytes: 4 * 1024 * 1024,
    largeImages: true,
  };
  const paths = () => {
    const p = jobPaths(mkdtempSync(path.join(root, 'job-')));
    writeFileSync(p.input, '%PDF-1.7 body');
    return p;
  };
  beforeEach(() => {
    const qpdf = path.join(tools, 'qpdf');
    writeFileSync(qpdf, `#!/bin/sh\nfor a; do last="$a"; done\ncat '${cutFile}' > "$last"\n`);
    chmodSync(qpdf, 0o755);
    const python = path.join(tools, 'python');
    writeFileSync(
      python,
      `#!/bin/sh\nprintf '%%PDF-1.7 drawn' > "$3"; echo '{"dpi": 216.7, "bytes": 14}'\n`,
    );
    chmodSync(python, 0o755);
    vi.stubEnv('PATH', `${tools}:${process.env.PATH ?? ''}`);
    vi.stubEnv('PARSER_PYTHON', python);
  });

  it('a cut with no image past the cap: its size, and no picture', async () => {
    writeFileSync(cutFile, SMALL_CUT);
    const p = paths();
    const job = jobHandle(p, Date.now() + 120_000);
    expect(await job.pdfPageCut(1, 'page-1.pdf', window)).toEqual({ bytes: SMALL_CUT.length });
    expect(await job.pdfPage(1, 'page-1.pdf')).toBe(SMALL_CUT.length);
    expect(readFileSync(path.join(p.dir, 'page-1.pdf'), 'utf8')).toBe(SMALL_CUT);
  });

  it('a cut drawn again under the cap whose picture cannot be drawn is no cut; pdfPage gives its size', async () => {
    writeFileSync(cutFile, PAST_CAP);
    // No time left for the pictures child: none is started.
    const lp = paths();
    const late = jobHandle(lp, Date.now() + PICTURES_RESERVE_MS + 2_000);
    expect(await late.pdfPageCut(1, 'page-2.pdf', window)).toBeNull();
    // The cut was drawn again in that time: the null is from the picture.
    expect(readFileSync(path.join(lp.dir, 'page-2.pdf'), 'utf8')).toBe(DRAWN);
    // With time: the child runs, and cannot draw the stand-in's file.
    const p = paths();
    const job = jobHandle(p, Date.now() + 120_000);
    expect(await job.pdfPageCut(1, 'page-2.pdf', window)).toBeNull();
    // The wrapper has no picture to give: the size of the cut drawn again.
    expect(await job.pdfPage(1, 'page-2.pdf')).toBe(DRAWN.length);
    expect(readFileSync(path.join(p.dir, 'page-2.pdf'), 'utf8')).toBe(DRAWN);
  }, 60_000);
});

describe('the pictures of an answer', () => {
  const ask = (picture: unknown, worker = VISION_WORKER) => ({
    call: 'worker',
    worker,
    key: 'k',
    input: { picture, fields: [{ name: 'Revision' }] },
  });
  const write = (...files: string[]) => ({
    call: 'tool',
    tool: FILE_TABS_WRITE,
    input: { tabs: [], pictures: files.map((file) => ({ file, mime: 'image/png' })) },
  });
  const folder = () => {
    const dir = mkdtempSync(path.join(root, 'pics-'));
    writeFileSync(path.join(dir, 'sheet.png'), 'sheet');
    writeFileSync(path.join(dir, 'right-side.png'), 'right');
    return dir;
  };
  const b64 = (text: string) => Buffer.from(text).toString('base64');

  it('sends the picture of each vision ask, and those of a write, in the order of the calls', async () => {
    const dir = folder();
    expect(await picturesOf(dir, [ask('sheet.png'), ask('right-side.png')])).toEqual([
      { file: 'sheet.png', bytes_base64: b64('sheet') },
      { file: 'right-side.png', bytes_base64: b64('right') },
    ]);
    expect(await picturesOf(dir, [write('right-side.png'), ask('sheet.png')])).toEqual([
      { file: 'right-side.png', bytes_base64: b64('right') },
      { file: 'sheet.png', bytes_base64: b64('sheet') },
    ]);
  });

  it("sends the picture of a router's page ask too (the decider, M3 page types)", async () => {
    const dir = folder();
    expect(await picturesOf(dir, [ask('sheet.png', 'decider')])).toEqual([
      { file: 'sheet.png', bytes_base64: b64('sheet') },
    ]);
  });

  it('sends each file one time, however many calls name it', async () => {
    const dir = folder();
    const sent = await picturesOf(dir, [
      ask('sheet.png'),
      ask('sheet.png'),
      write('sheet.png', 'right-side.png', 'right-side.png'),
    ]);
    expect(sent.map((p) => p.file)).toEqual(['sheet.png', 'right-side.png']);
  });

  it('sends nothing for an ask of another worker, an ask with no picture name, or a file that is not there', async () => {
    const dir = folder();
    expect(
      await picturesOf(dir, [
        ask('sheet.png', 'search'),
        ask(undefined),
        ask(7),
        ask('not-there.png'),
        { call: 'worker', worker: VISION_WORKER },
        { call: 'tool', tool: 'other_tool', input: { pictures: [{ file: 'sheet.png' }] } },
      ]),
    ).toEqual([]);
  });

  it('reads a name in the job folder only, never a path out of it', async () => {
    const outer = mkdtempSync(path.join(root, 'outer-'));
    const dir = path.join(outer, 'job');
    mkdirSync(dir);
    writeFileSync(path.join(outer, 'secret.png'), 'secret');
    writeFileSync(path.join(dir, 'sheet.png'), 'sheet');
    // A path out of the folder reads nothing: there is no file of that
    // name inside it.
    expect(
      await picturesOf(dir, [ask('../secret.png'), ask(path.join(outer, 'secret.png'))]),
    ).toEqual([]);
    // With a file of the same name inside, the one inside is sent.
    writeFileSync(path.join(dir, 'secret.png'), 'inside');
    expect(await picturesOf(dir, [ask('../secret.png')])).toEqual([
      { file: '../secret.png', bytes_base64: b64('inside') },
    ]);
  });

  it('stops at the budget: a picture past it is left out and never read, a smaller one after it is sent', async () => {
    const dir = folder();
    // A file of one byte more than the budget, with no bytes on disk.
    writeFileSync(path.join(dir, 'huge.png'), '');
    truncateSync(path.join(dir, 'huge.png'), PARSER_PICTURES_BUDGET_BYTES + 1);
    const sent = await picturesOf(dir, [ask('sheet.png'), ask('huge.png'), ask('right-side.png')]);
    expect(sent.map((p) => p.file)).toEqual(['sheet.png', 'right-side.png']);
  });

  it("sends a page ask's one-page PDF after every picture, so it never takes a picture's place", async () => {
    const dir = folder();
    writeFileSync(path.join(dir, 'page-1.pdf'), '%PDF-1.4 one');
    // Just under the budget less the two pictures: the PDF does not fit.
    writeFileSync(path.join(dir, 'page-2.pdf'), '');
    truncateSync(path.join(dir, 'page-2.pdf'), PARSER_PICTURES_BUDGET_BYTES - 5);
    const withPdf = (picture: string, pdf: string) => ({
      ...ask(picture),
      input: { picture, pdf, fields: [{ name: 'Text' }] },
    });
    const sent = await picturesOf(dir, [
      withPdf('sheet.png', 'page-2.pdf'),
      withPdf('right-side.png', 'page-1.pdf'),
    ]);
    expect(sent.map((p) => p.file)).toEqual(['sheet.png', 'right-side.png', 'page-1.pdf']);
    // A PDF named by another worker's ask, or a path out of the folder, is not sent.
    const other = await picturesOf(dir, [
      { ...withPdf('sheet.png', 'page-1.pdf'), worker: 'decider' },
      withPdf('sheet.png', '../../etc/passwd'),
    ]);
    expect(other.map((p) => p.file)).toEqual(['sheet.png']);
  });
});
