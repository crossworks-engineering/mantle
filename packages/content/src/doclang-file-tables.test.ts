/**
 * The DocLang writer on a book of many tables (./doclang-file.ts
 * doclangXmlAt), from a made-up book database written as a build writes one:
 * the tab Pages, the tab Tables and one tab a table.
 *
 * The fault this pins (2026-12-23): the writer read each table's tab through
 * textTabAt, which opened the file and described the whole workbook for each
 * read. An open reads the whole schema and a description reads every tab, so
 * a book of N tables cost N times N. A real book of 472 tables held the api
 * runner's event loop for 108 s in one piece, its heartbeat went stale and
 * the autoheal sidecar restarted the runner in a loop. The writer now opens
 * the file once and describes its tabs once (withTextTabs).
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { ensureWorkbookDoc } from '@mantle/content-core/table-model';
import { pipelineStampOf } from '@mantle/files';
import { pdfGroupsAt } from './book-pages';
import { doclangXmlAt } from './doclang-file';
import { tabsOfSheets, textTabAt } from './file-database';
import { writeFileDatabaseDoc } from './table-broker';

/** The opens of a database the content package asks for, and the whole
 *  descriptions of its tabs. */
const seen = vi.hoisted(() => ({ opens: 0, described: 0 }));
vi.mock('@mantle/tabledb', async (orig) => {
  const real = await orig<typeof import('@mantle/tabledb')>();
  const withTabScanner: typeof real.withTabScanner = (abs, fn) => {
    seen.opens += 1;
    return real.withTabScanner(abs, (scan) =>
      fn({
        ...scan,
        describe: (names) => {
          seen.described += 1;
          return scan.describe(names);
        },
      }),
    );
  };
  return {
    ...real,
    withTabScanner,
    scanTabColumns: ((abs, tab, columns, opts, onRow) =>
      withTabScanner(abs, (scan) =>
        scan.rows(tab, columns, opts, onRow),
      )) as typeof real.scanTabColumns,
    describeWorkbook: (abs: string) => {
      seen.opens += 1;
      seen.described += 1;
      return real.describeWorkbook(abs);
    },
  };
});

const dir = mkdtempSync(path.join(os.tmpdir(), 'doclang-file-tables-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const READER = {
  id: 'made-up-book',
  version: '1.0.0',
  produces: { text: true, pages: true },
  match: { ext: ['pdf'], kind: ['book'] },
};
const text = (name: string) => ({ name, type: 'text' as const });
const number = (name: string) => ({ name, type: 'number' as const });

/** A mixed book of `tables` pages, each typed page with one table of two
 *  rows in a tab of its own, and one scanned page at the end. */
function book(tables: number): string {
  const file = path.join(dir, `${randomUUID()}.sqlite`);
  const pages: (string | number | null)[][] = [];
  const index: (string | number | null)[][] = [];
  const tabs = [];
  for (let n = 1; n <= tables; n += 1) {
    pages.push([n, 'text', null, `Made-up page ${n}\nTag ${n} | Size ${n}\nXV-${n} | 2 in`]);
    index.push([`Table ${n}`, `Made-up table ${n}`, String(n)]);
    tabs.push({
      name: `Table ${n}`,
      columns: [number('Page'), text('Tag'), text('Size')],
      rows: [
        [n, `Tag ${n}`, `Size ${n}`],
        [n, `XV-${n}`, '2 in'],
      ],
    });
  }
  pages.push([tables + 1, 'vision', 'scan', '']);
  const sheets = [
    {
      name: 'Pages',
      columns: [number('Page'), text('Method'), text('Why'), text('Text')],
      rows: pages,
    },
    { name: 'Tables', columns: [text('Tab'), text('Title'), text('Pages')], rows: index },
    ...tabs,
  ];
  writeFileDatabaseDoc(file, ensureWorkbookDoc({ tabs: tabsOfSheets(sheets as never) }), {
    fileId: randomUUID(),
    ownerId: randomUUID(),
    stamp: pipelineStampOf(READER as never, []),
  });
  return file;
}

describe('the DocLang writer on a book of many tables', () => {
  it('opens the database once and describes it once, however many tables the book has', () => {
    const TABLES = 60;
    const sqlite = book(TABLES);
    const groups = pdfGroupsAt(sqlite, 'book');
    expect(groups.mixed).toBe(true);
    seen.opens = 0;
    seen.described = 0;
    const xml = doclangXmlAt(sqlite, groups);
    // Every table is in the file, read from its own tab.
    expect(xml.match(/<table>/g)).toHaveLength(TABLES);
    expect(xml).toContain('XV-60');
    // One open and one description for the whole book, not one of each for
    // each tab read (that was 2 opens and 1 description a tab: 132 and 66).
    expect(seen).toEqual({ opens: 1, described: 1 });
  });

  it('a single tab read still gives the tab, and null for a tab that is not there', () => {
    const sqlite = book(2);
    expect(textTabAt(sqlite, 'Table 2')?.rows).toEqual([
      [2, 'Tag 2', 'Size 2'],
      [2, 'XV-2', '2 in'],
    ]);
    expect(textTabAt(sqlite, 'Table 3')).toBeNull();
    expect(textTabAt(path.join(dir, 'none.sqlite'), 'Pages')).toBeNull();
  });
});
