/**
 * `fitPage` (./pdf-split.ts): a one-page cut past what one call may send is
 * drawn again in place by cad/pdf_fit.py, or left as cut. The drawing itself
 * is tested in Python (cad/tests/test_pdf_fit.py, on a made-up A0 scan);
 * here a stand-in Python (PARSER_PYTHON) gives each answer the script can
 * give, so what the job takes from it is pinned with no venv. `pdfSplit`'s
 * `redraw` is pinned the same way, with a stand-in qpdf on the PATH.
 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fitPage, runPdfSplitJob } from './pdf-split';

let dir: string;
let saved: string | undefined;
const page = () => path.join(dir, 'page.pdf');
const CUT = '%PDF-1.7 the page as cut, past the limit';

/** A stand-in for the venv's Python: argv is pdf_fit.py, in, out, max. */
function python(body: string): void {
  const file = path.join(dir, 'python');
  writeFileSync(file, `#!/bin/sh\nIN="$2"; OUT="$3"; MAX="$4"\n${body}\n`);
  chmodSync(file, 0o755);
  process.env.PARSER_PYTHON = file;
}

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'pdf-fit-'));
  saved = process.env.PARSER_PYTHON;
});

afterAll(() => {
  if (saved === undefined) delete process.env.PARSER_PYTHON;
  else process.env.PARSER_PYTHON = saved;
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => writeFileSync(page(), CUT));

describe('fitPage', () => {
  it('takes the page drawn again and says its dpi', async () => {
    python(`printf '%%PDF-1.7 small' > "$OUT"; echo '{"dpi": 194.4, "bytes": 15}'`);
    expect(await fitPage(page(), 100, dir, 10_000)).toBe(194.4);
    expect(readFileSync(page(), 'utf8')).toBe('%PDF-1.7 small');
    expect(existsSync(`${page()}.fit.pdf`)).toBe(false);
  });

  it('a page that does not fit stays as cut', async () => {
    python(`echo '{"dpi": null}'`);
    expect(await fitPage(page(), 100, dir, 10_000)).toBeNull();
    expect(readFileSync(page(), 'utf8')).toBe(CUT);
  });

  it('a drawing past the limit all the same is not taken, and is removed', async () => {
    python(`head -c 500 /dev/zero > "$OUT"; echo '{"dpi": 72}'`);
    expect(await fitPage(page(), 100, dir, 10_000)).toBeNull();
    expect(readFileSync(page(), 'utf8')).toBe(CUT);
    expect(existsSync(`${page()}.fit.pdf`)).toBe(false);
  });

  it('a script that fails or says nothing is no fit', async () => {
    python(`echo boom >&2; exit 1`);
    expect(await fitPage(page(), 100, dir, 10_000)).toBeNull();
    python(`echo not json`);
    expect(await fitPage(page(), 100, dir, 10_000)).toBeNull();
    expect(readFileSync(page(), 'utf8')).toBe(CUT);
  });
});

describe('pdfSplit: redraw (a page the Scan reader refused, drawn again under fitMb)', () => {
  const SMALL_CUT = '%PDF-1.7 a one-page cut, under the limit';
  let savedPath: string | undefined;
  const files = () => ({
    input: path.join(dir, 'body.pdf'),
    dir,
    outBin: path.join(dir, 'out.bin'),
    meta: path.join(dir, 'meta.json'),
  });
  const meta = () => JSON.parse(readFileSync(files().meta, 'utf8')) as Record<string, unknown>;
  const job = (opts: Record<string, unknown>) =>
    runPdfSplitJob({ from: 1, pages: 1, mb: 64, ...opts }, files(), Date.now() + 10_000);

  beforeAll(() => {
    // A stand-in qpdf: a one-page body, and a cut that writes SMALL_CUT.
    const qpdf = path.join(dir, 'qpdf');
    writeFileSync(
      qpdf,
      [
        '#!/bin/sh',
        'if [ "$1" = "--show-npages" ]; then echo 1; exit 0; fi',
        'for a; do last="$a"; done',
        `printf '%s' '${SMALL_CUT}' > "$last"`,
      ].join('\n'),
    );
    chmodSync(qpdf, 0o755);
    savedPath = process.env.PATH;
    process.env.PATH = `${dir}:${process.env.PATH ?? ''}`;
    writeFileSync(path.join(dir, 'body.pdf'), '%PDF-1.7 body');
  });
  afterAll(() => {
    process.env.PATH = savedPath;
  });
  beforeEach(() =>
    python(`printf '%%PDF-1.7 drawn' > "$OUT"; echo '{"dpi": 230.4, "bytes": 13}'`),
  );

  it('a cut under fitMb is sent as cut', async () => {
    await job({ fitMb: 10 });
    expect(readFileSync(files().outBin, 'utf8')).toBe(SMALL_CUT);
    expect(meta()).not.toHaveProperty('drawnDpi');
  });

  it('with redraw, the same cut is drawn again, and the answer says so', async () => {
    await job({ fitMb: 10, redraw: true });
    expect(readFileSync(files().outBin, 'utf8')).toBe('%PDF-1.7 drawn');
    expect(meta()).toMatchObject({
      pageFrom: 1,
      pageTo: 1,
      drawnDpi: 230.4,
      fromBytes: SMALL_CUT.length,
      bytes: '%PDF-1.7 drawn'.length,
    });
  });

  it('redraw with no fitMb, or not a boolean, is a bad request', async () => {
    await expect(job({ redraw: true })).rejects.toMatchObject({ code: 'bad_request' });
    await expect(job({ fitMb: 10, redraw: 'yes' })).rejects.toMatchObject({
      code: 'bad_request',
    });
  });
});
