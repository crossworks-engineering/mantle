/**
 * The Scan reader has one read: its worker's model reads the page picture
 * (owner decision 2026-12-12). The PDF parser engine path it had before is
 * gone, with what served only that path. This test reads the source: the
 * Scan reader's own files call no `parsePdf`, and no file of the repo names
 * an export that went with the old path.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..', '..', '..');

/** What went with the PDF parser engine path. */
const GONE = [
  'SCAN_READER_ENGINE',
  'SCAN_READER_ENGINE_MAX_TOKENS',
  'cleanParsedText',
  'parsedPictureCount',
  'refusedAsUnparseable',
  'redrawScanPage',
];

/** The folders that hold the product's and the tools' source. */
const TREES = ['packages', 'server', 'scripts', 'eslint-rules'];
const SKIP = new Set(['node_modules', 'dist', '.next', '.turbo', 'coverage', '__pycache__']);
const SOURCE = /\.(ts|tsx|mts|mjs|js|py)$/;

function* sourceFiles(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name) || name.startsWith('.')) continue;
    const at = join(dir, name);
    const st = statSync(at, { throwIfNoEntry: false });
    if (!st) continue;
    if (st.isDirectory()) yield* sourceFiles(at);
    else if (SOURCE.test(name)) yield at;
  }
}

describe('the Scan reader has one read, the page picture', () => {
  it('its own files call no PDF parser engine (`parsePdf`), and no page is drawn a second time', () => {
    for (const f of ['scan-reader.ts', 'scan-pdf.ts']) {
      const text = readFileSync(join(__dirname, f), 'utf8');
      expect(text, f).not.toMatch(/parsePdf/);
      expect(text, f).not.toMatch(/file-parser/);
    }
    // No second parser trip for a page: a cut whose image is past the
    // rasterizer's pixel limit is drawn again by the parser in the cut's own
    // trip (pdfSplit `fitMb`), so neither file has a `redraw`.
    for (const f of ['scan-reader.ts', 'scan-pdf.ts']) {
      expect(readFileSync(join(__dirname, f), 'utf8'), f).not.toMatch(/redraw\s*[:(]/);
    }
  });

  it('no source file names an export that went with the old path', () => {
    const self = relative(ROOT, __filename);
    const word = new RegExp(`\\b(${GONE.join('|')})\\b`);
    const found: string[] = [];
    let read = 0;
    for (const tree of TREES) {
      for (const file of sourceFiles(join(ROOT, tree))) {
        const rel = relative(ROOT, file);
        if (rel === self) continue;
        read += 1;
        const m = word.exec(readFileSync(file, 'utf8'));
        if (m) found.push(`${rel}: ${m[1]}`);
      }
    }
    // The walk saw the repo (not an empty folder).
    expect(read).toBeGreaterThan(1000);
    expect(found).toEqual([]);
  });
});
