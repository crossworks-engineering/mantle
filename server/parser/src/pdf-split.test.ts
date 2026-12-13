/**
 * `fitPage` (./pdf-split.ts): a one-page cut past what one call may send is
 * drawn again in place by cad/pdf_fit.py, or left as cut. The drawing itself
 * is tested in Python (cad/tests/test_pdf_fit.py, on a made-up A0 scan);
 * here a stand-in Python (PARSER_PYTHON) gives each answer the script can
 * give, so what the job takes from it is pinned with no venv. `pdfSplit`'s
 * fit of a cut whose image is past the pixel cap is pinned the same way,
 * with a stand-in qpdf on the PATH (the real qpdf, pdfium and pdfjs on such
 * a page: ./pdf-split.cap.test.ts). So is the book's cut (`qpdfPage`), whose
 * cap is the one the book's pictures are drawn with.
 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fitPage, qpdfPage, runPdfSplitJob } from './pdf-split';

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

describe('pdfSplit: a one-page cut with an image past the pixel cap is drawn again in the same job', () => {
  const SMALL_CUT = '%PDF-1.7 a one-page cut, under the limit';
  /** A cut of few bytes that holds one image of `w` x `h` pixels, as a
   *  bitonal sheet does (its dictionary is all the test reads). */
  const cutWithImage = (w: number, h: number) =>
    `%PDF-1.7\n4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} ` +
    `/ColorSpace /DeviceGray /BitsPerComponent 1 /Length 4 >>\nstream\nscan\nendstream\nendobj\n`;
  // A0 at 300 dpi: 139,489,119 pixels, past the cap of 75,000,000.
  const PAST_CAP = cutWithImage(9933, 14043);
  let savedPath: string | undefined;
  const files = () => ({
    input: path.join(dir, 'body.pdf'),
    dir,
    outBin: path.join(dir, 'out.bin'),
    meta: path.join(dir, 'meta.json'),
  });
  const cutFile = () => path.join(dir, 'cut.txt');
  const meta = () => JSON.parse(readFileSync(files().meta, 'utf8')) as Record<string, unknown>;
  const job = (opts: Record<string, unknown>) =>
    runPdfSplitJob({ from: 1, pages: 1, mb: 64, ...opts }, files(), Date.now() + 10_000);

  beforeAll(() => {
    // A stand-in qpdf: a one-page body, and a cut that writes cut.txt.
    const qpdf = path.join(dir, 'qpdf');
    writeFileSync(
      qpdf,
      [
        '#!/bin/sh',
        'if [ "$1" = "--show-npages" ]; then echo 1; exit 0; fi',
        'for a; do last="$a"; done',
        `cat '${cutFile()}' > "$last"`,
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
  beforeEach(() => {
    writeFileSync(cutFile(), SMALL_CUT);
    python(`printf '%%PDF-1.7 drawn' > "$OUT"; echo '{"dpi": 216.7, "bytes": 13}'`);
  });

  it('a cut under fitMb with no such image is sent as cut', async () => {
    await job({ fitMb: 10 });
    expect(readFileSync(files().outBin, 'utf8')).toBe(SMALL_CUT);
    expect(meta()).not.toHaveProperty('drawnDpi');
    // An image at the cap is not past it: pdfjs draws it.
    const atCap = cutWithImage(7500, 10000);
    writeFileSync(cutFile(), atCap);
    await job({ fitMb: 10 });
    expect(readFileSync(files().outBin, 'utf8')).toBe(atCap);
    expect(meta()).not.toHaveProperty('drawnDpi');
  });

  it('a cut under fitMb with an image past the cap is drawn again, and the answer says so', async () => {
    writeFileSync(cutFile(), PAST_CAP);
    await job({ fitMb: 10 });
    expect(readFileSync(files().outBin, 'utf8')).toBe('%PDF-1.7 drawn');
    expect(meta()).toMatchObject({
      pageFrom: 1,
      pageTo: 1,
      drawnDpi: 216.7,
      fromBytes: PAST_CAP.length,
      bytes: '%PDF-1.7 drawn'.length,
    });
  });

  it('such a cut that cannot be drawn again fails the job: it is never sent as cut', async () => {
    writeFileSync(cutFile(), PAST_CAP);
    python(`echo '{"dpi": null}'`);
    await expect(job({ fitMb: 10 })).rejects.toMatchObject({ code: 'failed' });
    python(`echo boom >&2; exit 1`);
    await expect(job({ fitMb: 10 })).rejects.toMatchObject({ code: 'failed' });
  });

  it('a cut past fitMb that cannot be drawn again is sent as cut, whatever it holds: too large, not failed', async () => {
    const big = PAST_CAP + ' '.repeat(1024 * 1024);
    writeFileSync(cutFile(), big);
    python(`echo '{"dpi": null}'`);
    await job({ fitMb: 1 });
    expect(readFileSync(files().outBin, 'utf8')).toBe(big);
    expect(meta()).toMatchObject({ bytes: big.length });
    expect(meta()).not.toHaveProperty('drawnDpi');
    // One that can be drawn again is, as before.
    python(`printf '%%PDF-1.7 drawn' > "$OUT"; echo '{"dpi": 150, "bytes": 13}'`);
    await job({ fitMb: 1 });
    expect(meta()).toMatchObject({ drawnDpi: 150, fromBytes: big.length });
  });

  it('a window asked with no fitMb is sent as cut, whatever it holds', async () => {
    writeFileSync(cutFile(), PAST_CAP);
    await job({});
    expect(readFileSync(files().outBin, 'utf8')).toBe(PAST_CAP);
    expect(meta()).not.toHaveProperty('drawnDpi');
  });

  describe("qpdfPage, the book's cut: the cap is the one of the book's pictures (100,000,000)", () => {
    const out = () => path.join(dir, 'page-7.pdf');
    const cutOf = () => qpdfPage(files().input, 1, out(), dir, 10_000);
    const DRAWN = '%PDF-1.7 drawn';

    it('a cut with an image the book draws is as cut: 90 M pixels, and 100 M to the pixel', async () => {
      // No fit is run for such a cut: a Python that fails changes nothing.
      python(`echo boom >&2; exit 1`);
      for (const [w, h] of [
        [9000, 10000],
        [10000, 10000],
      ] as const) {
        const under = cutWithImage(w, h);
        writeFileSync(cutFile(), under);
        expect(await cutOf()).toEqual({ bytes: under.length, pastCap: false });
        expect(readFileSync(out(), 'utf8')).toBe(under);
      }
      writeFileSync(cutFile(), SMALL_CUT);
      expect(await cutOf()).toEqual({ bytes: SMALL_CUT.length, pastCap: false });
    });

    it('a cut with an image past it is drawn again, whatever its bytes, and says so', async () => {
      writeFileSync(cutFile(), PAST_CAP);
      expect(await cutOf()).toEqual({ bytes: DRAWN.length, pastCap: true });
      expect(readFileSync(out(), 'utf8')).toBe(DRAWN);
      // One pixel row past 100 M is past it.
      writeFileSync(cutFile(), cutWithImage(10000, 10001));
      expect(await cutOf()).toEqual({ bytes: DRAWN.length, pastCap: true });
    });

    it('such a cut that cannot be drawn again is no cut, and no file is left', async () => {
      writeFileSync(cutFile(), PAST_CAP);
      python(`echo '{"dpi": null}'`);
      expect(await cutOf()).toBeNull();
      expect(existsSync(out())).toBe(false);
    });

    it('a cut past the bytes with no such image is drawn again as before, and is not past the cap', async () => {
      const big = SMALL_CUT + ' '.repeat(10 * 1024 * 1024);
      writeFileSync(cutFile(), big);
      expect(await cutOf()).toEqual({ bytes: DRAWN.length, pastCap: false });
      // One that does not fit stays as cut, with its size: the step leaves
      // it out by its bytes.
      python(`echo '{"dpi": null}'`);
      expect(await cutOf()).toEqual({ bytes: big.length, pastCap: false });
    });
  });
});
