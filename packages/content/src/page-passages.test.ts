/**
 * A file's text by page (P3, docs/pipelines.md "Page windows"): read from a
 * real file database written here. The Reader's `Pages` tab gives each page
 * of the ORIGINAL file; an Agent's `page-<N>` answer stands over the
 * Reader's text of that page; `_meta` gives the pages read; a database of a
 * Reader that does not say `produces.pages` gives none. A Reader's run of
 * page headings and no words (a one-page scan, every page left to its
 * Agent) still stands over the core's PDF read, with the Agent's text of
 * the page when the database holds it, else with no text
 * (standingReaderText). Made-up rows only.
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { ensureWorkbookDoc } from '@mantle/content-core/table-model';
import type * as Files from '@mantle/files';

const dir = mkdtempSync(path.join(os.tmpdir(), 'page-passages-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

vi.mock('@mantle/files', async (orig) => ({
  ...(await orig<typeof Files>()),
  fileDbPaths: (id: string) => ({ sqlite: path.join(dir, `${id}.sqlite`), none: '' }),
}));

const BOOK = {
  id: 'made-up-book',
  version: '1.0.0',
  produces: { text: true, pages: true },
  match: { ext: ['pdf'], kind: ['book'] },
};
const PLAIN = { ...BOOK, id: 'made-up-plain', produces: { text: true } };
const AGENT = { id: 'made-up-page-read', produces: { pages: true, tabs: ['Page text'] } };
const pipelines = {
  byId: (id: string) => [BOOK, PLAIN].find((p) => p.id === id) ?? null,
  agents: [AGENT],
};
vi.mock('./pipeline-registry', () => ({ boxPipelines: async () => pipelines }));
vi.mock('./pipeline-state', async (orig) => ({
  ...(await orig<typeof import('./pipeline-state')>()),
  pipelineStateOf: async () => ({ options: {} }),
}));

const { pipelineStampOf } = await import('@mantle/files');
const { tabsOfSheets } = await import('./file-database');
const { writeFileDatabaseDoc } = await import('./table-broker');
const { filePagesOf, hasPageWords, pagesText } = await import('./page-passages');
const { standingReaderText } = await import('./reader-passes');
const { routedRunKey } = await import('./pipeline-runner');
const { memoReaderRun } = await import('@mantle/files');
const { bookPagePictureSetOf, bookVisionPageCountOf, bookVisionPageSetOf, bookVisionPagesOf } =
  await import('./book-pages');

const SHA = 'b'.repeat(64);

function database(reader: typeof BOOK | typeof PLAIN, withAgent: boolean): string {
  const id = randomUUID();
  const sheets = [
    {
      name: 'Pages',
      columns: [
        { name: 'Page', type: 'number' as const },
        { name: 'Method', type: 'text' as const },
        { name: 'Text', type: 'text' as const },
      ],
      rows: [
        [412, 'ocr', 'SPEC A2 REV 3 corrosion allowance 3 mm'],
        [3, 'text', 'Introduction'],
        [7, 'vision', 'unreadable OCR'],
        [8, 'ocr', ''],
      ],
    },
    ...(withAgent
      ? [
          {
            name: 'Page text',
            columns: ['Key', 'Text', 'Model', 'Input hash'].map((name) => ({
              name,
              type: 'text' as const,
            })),
            rows: [
              ['page-7', 'A drawing of a gate valve, flanged ends', 'm', 'h1'],
              ['page-x', 'not a page key', 'm', 'h2'],
              ['page-3', 'A flow diagram: feed drum to column', 'm', 'h3'],
            ],
          },
        ]
      : []),
  ];
  writeFileDatabaseDoc(
    path.join(dir, `${id}.sqlite`),
    ensureWorkbookDoc({ tabs: tabsOfSheets(sheets) }),
    {
      fileId: id,
      ownerId: randomUUID(),
      stamp: pipelineStampOf(reader as never, []),
      pages: { read: 450, total: 500 },
    },
  );
  return id;
}

describe('filePagesOf', () => {
  it('gives the Reader pages in page order, an Agent page over the Reader, and the pages read', async () => {
    const id = database(BOOK, true);
    const got = await filePagesOf({ id, ownerId: 'o', sha256: SHA });
    expect(got!.pages).toEqual([
      // A page with its own text layer (M4: a kept picture, a drawing page
      // of a book): the Reader's text stays, the Agent's after it.
      { page: 3, text: 'Introduction\n\nA flow diagram: feed drum to column' },
      { page: 7, text: 'A drawing of a gate valve, flanged ends' },
      { page: 412, text: 'SPEC A2 REV 3 corrosion allowance 3 mm' },
    ]);
    expect(got!.read).toEqual({ read: 450, total: 500 });
    expect(pagesText(got!.pages)).toBe(
      '## Page 3\nIntroduction\n\nA flow diagram: feed drum to column\n\n## Page 7\nA drawing of a gate valve, flanged ends\n\n## Page 412\nSPEC A2 REV 3 corrosion allowance 3 mm',
    );
  });

  it('gives none for a Reader that does not say produces.pages, or no database', async () => {
    expect(await filePagesOf({ id: database(PLAIN, false), ownerId: 'o', sha256: SHA })).toBeNull();
    expect(await filePagesOf({ id: randomUUID(), ownerId: 'o', sha256: SHA })).toBeNull();
  });
});

describe("a book's scanned pages and its marked pages", () => {
  it('the core keeps no picture of a page left to vision: those pages, as a set; OCR pages are not among them', async () => {
    const id = database(BOOK, false);
    expect([...(await bookVisionPageSetOf({ id, sha256: SHA }, false, 0))]).toEqual([7]);
    expect((await bookVisionPageSetOf({ id: randomUUID(), sha256: SHA }, false, 0)).size).toBe(0);
  });

  it('the marked pages are those left to vision', async () => {
    const id = database(BOOK, false);
    expect(await bookVisionPageCountOf({ id, sha256: SHA }, false, 0)).toBe(1);
    expect(await bookVisionPageCountOf({ id: randomUUID(), sha256: SHA }, false, 0)).toBe(0);
    expect(await bookVisionPagesOf(path.join(dir, `${id}.sqlite`), false, 0)).toEqual([7]);
  });
});

describe("a book's form pages (the form lane; the audit of the form pipeline)", () => {
  /** A made-up book: pages 1 and 2 scanned forms the decider typed `form`,
   *  page 3 a scanned page of text, page 4 a text page. */
  const formBook = () => {
    const id = randomUUID();
    const used = (kind: string) => [kind, 'decider', 0.9];
    writeFileDatabaseDoc(
      path.join(dir, `${id}.sqlite`),
      ensureWorkbookDoc({
        tabs: tabsOfSheets([
          {
            name: 'Pages',
            columns: ['Page', 'Method', 'Why', 'Kind', 'Kind from', 'Decider confidence'].map(
              (name) => ({
                name,
                type: (['Page', 'Decider confidence'].includes(name) ? 'number' : 'text') as
                  'number' | 'text',
              }),
            ),
            rows: [
              [1, 'vision', 'scan', ...used('form')],
              [2, 'vision', 'scan', ...used('form')],
              [3, 'vision', 'scan', ...used('document')],
              [4, 'text', null, ...used('document')],
            ],
          },
        ]),
      }),
      { fileId: id, ownerId: randomUUID(), stamp: pipelineStampOf(BOOK as never, []) },
    );
    return id;
  };

  it("the core's picture pass leaves out the scans of office and form pages: no form page is paid twice", async () => {
    const id = formBook();
    // The form Agent reads both form pages: the office lane is page 3 only,
    // and the pictures left out are of pages 1, 2 and 3.
    expect([...(await bookVisionPageSetOf({ id, sha256: SHA }, false, 40))]).toEqual([3]);
    expect([...(await bookPagePictureSetOf({ id, sha256: SHA }, false, 40))].sort()).toEqual([
      1, 2, 3,
    ]);
    // The form Agent reads one: page 2 is an office page (its page picture
    // is the office Agent's). The same pages are left out.
    expect([...(await bookVisionPageSetOf({ id, sha256: SHA }, false, 1))]).toEqual([2, 3]);
    expect([...(await bookPagePictureSetOf({ id, sha256: SHA }, false, 1))].sort()).toEqual([
      1, 2, 3,
    ]);
    // The form Agent off: every form page is the office Agent's.
    expect(await bookVisionPageCountOf({ id, sha256: SHA }, false, 0)).toBe(3);
    expect((await bookPagePictureSetOf({ id: randomUUID(), sha256: SHA }, false, 40)).size).toBe(0);
  });
});

describe('a Reader run of page headings and no words', () => {
  it('has no words; a page with text has', () => {
    expect(hasPageWords('## Page 1')).toBe(false);
    expect(hasPageWords('## Page 1\n\n## Page 2\n')).toBe(false);
    expect(hasPageWords('## Page 1\n\nInvoice 42')).toBe(true);
  });

  /** A one-page scan the book reader left to its Agent: its run's text is
   *  the page heading alone (pdf_pages.py), kept for the extract. */
  function scanBook(sha: string, agentText: string | null): string {
    const id = randomUUID();
    const sheets = [
      {
        name: 'Pages',
        columns: [
          { name: 'Page', type: 'number' as const },
          { name: 'Method', type: 'text' as const },
          { name: 'Text', type: 'text' as const },
        ],
        rows: [[1, 'vision', '']],
      },
      ...(agentText
        ? [
            {
              name: 'Page text',
              columns: ['Key', 'Text', 'Model', 'Input hash'].map((name) => ({
                name,
                type: 'text' as const,
              })),
              rows: [['page-1', agentText, 'scan_reader:m', 'h1']],
            },
          ]
        : []),
    ];
    writeFileDatabaseDoc(
      path.join(dir, `${id}.sqlite`),
      ensureWorkbookDoc({ tabs: tabsOfSheets(sheets) }),
      { fileId: id, ownerId: randomUUID(), stamp: pipelineStampOf(BOOK as never, []) },
    );
    void memoReaderRun(routedRunKey(BOOK as never, sha, 'pdf', {}), async () => ({
      status: 'ok',
      write: { text: '## Page 1' },
    }));
    return id;
  }

  it('stands with no text before the Agent read the page: the core reads none of it', async () => {
    const sha = 'c'.repeat(64);
    const id = scanBook(sha, null);
    // Not null (the core's OCR would read the page the Agent reads too),
    // and not the heading as text.
    expect(await standingReaderText('o', { id, sha256: sha }, 'pdf')).toEqual({ text: '' });
  });

  it("takes the Agent's text of the page once the database holds it", async () => {
    const sha = 'd'.repeat(64);
    const id = scanBook(sha, 'Invoice 42 from a made-up supplier, total 300');
    expect(await standingReaderText('o', { id, sha256: sha }, 'pdf')).toEqual({
      text: '## Page 1\nInvoice 42 from a made-up supplier, total 300',
    });
  });
});
