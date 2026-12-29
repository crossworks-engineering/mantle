/**
 * The sketch read's pure part: which pages are read, how an answer is
 * parsed, and what a read gives (rows, tabs, the file's text). Made-up
 * values only.
 */
import { describe, expect, it } from 'vitest';
import type { PdfDrawing, PdfDrawingPage } from './pdf-drawing';
import {
  PDF_KIND_RULES_VERSION,
  pdfDrawingSheets,
  pdfFileTabOf,
  pdfReadPoorer,
} from './pdf-drawing-sheets';
import { SHAPES, shapesOf } from './pipelines/shapes';
import {
  SKETCH_MAX_PAGES,
  parsePieceAnswer,
  sketchMarkdown,
  sketchPageNone,
  sketchPageRead,
  sketchPageRows,
  sketchPagesNotRead,
  sketchPagesOf,
  type SketchPagePieces,
  type SketchRead,
} from './pdf-sketch';

const page = (n: number, over: Partial<PdfDrawingPage> = {}): PdfDrawingPage => ({
  page: n,
  status: 'ok',
  class: 'scan',
  size: 'a4',
  widthMm: 297,
  heightMm: 210,
  rotate: 0,
  chars: 0,
  runs: 0,
  hiddenShare: 0,
  imageCover: 1,
  segments: 0,
  axes: null,
  tagLike: 0,
  instruments: 0,
  lineNumbers: 0,
  markups: 0,
  markupsWithText: 0,
  readMs: 1,
  kind: 'scan',
  kindFrom: 'picture',
  eye: null,
  ...over,
});
const drawing = (pages: PdfDrawingPage[], kind: PdfDrawing['kind'] = 'scan'): PdfDrawing => ({
  numPages: pages.length,
  pageCountMayBeShort: false,
  kind,
  pages,
  sample: '',
  allRead: true,
  largeImageNotRead: false,
});
const box = (x: number, y: number): [number, number, number, number] => [x, y, x + 0.1, y + 0.02];
const pieces = (over: Partial<SketchPagePieces> = {}): SketchPagePieces => ({
  page: 1,
  status: 'ok',
  dpi: 300,
  pieces: [
    { box: box(0.1, 0.1), picture: 0, scale: 1 },
    { box: box(0.1, 0.3), picture: 0, scale: 1 },
    { box: box(0.1, 0.5), picture: 1, scale: 1 },
  ],
  notSent: [],
  pictures: [Buffer.from([1]), Buffer.from([2])],
  ...over,
});

describe('sketchPagesOf', () => {
  it('takes the scan pages of a scan drawing, and no typed page', () => {
    const d = drawing([
      page(1),
      page(2, { class: 'text', kind: 'document' }),
      page(3, { class: 'vector_no_text', kind: 'other_drawing' }),
      page(4, { class: 'scan_hidden_text' }),
      page(5, { class: 'vector_text', kind: 'unsure' }),
      page(6, { status: 'too_large' }),
      // A scan page the pictures named a typed page.
      page(7, { kind: 'document' }),
    ]);
    expect(sketchPagesOf(d)).toEqual({ pages: [1, 3, 4], pastCap: [] });
  });

  it('takes no page of a file whose kind is no sketch kind', () => {
    for (const kind of ['pid', 'unsure', 'document', 'datasheet'] as const) {
      expect(sketchPagesOf(drawing([page(1)], kind)).pages).toEqual([]);
    }
    // The kind the database holds wins over the rules' own (a decider's kind).
    expect(sketchPagesOf(drawing([page(1)], 'unsure'), 'isometric').pages).toEqual([1]);
  });

  it('reads the first pages up to the cap, and states the others', () => {
    const d = drawing(Array.from({ length: SKETCH_MAX_PAGES + 3 }, (_, i) => page(i + 1)));
    const { pages, pastCap } = sketchPagesOf(d);
    expect(pages).toHaveLength(SKETCH_MAX_PAGES);
    expect(pastCap).toEqual([SKETCH_MAX_PAGES + 1, SKETCH_MAX_PAGES + 2, SKETCH_MAX_PAGES + 3]);
  });
});

describe('parsePieceAnswer', () => {
  const all = new Set([1, 2, 3, 4, 5]);

  it('takes one line a piece, and keeps the text as written', () => {
    const got = parsePieceAnswer('1: 4"-P-1001-A1B\n2: FT-101 | NOTE 3\n 3 :  PSV-12 \n', all);
    expect([...got]).toEqual([
      [1, '4"-P-1001-A1B'],
      [2, 'FT-101 | NOTE 3'],
      [3, 'PSV-12'],
    ]);
  });

  it('takes a list item, a word before the number, and another mark after it', () => {
    const got = parsePieceAnswer(
      '- 1: TK-7\n* 2: P-101\nPiece 3: E-12\n4. FIC-101\n5) PT-202\n1.5" is no piece line',
      all,
    );
    expect([...got]).toEqual([
      [1, 'TK-7'],
      [2, 'P-101'],
      [3, 'E-12'],
      [4, 'FIC-101'],
      [5, 'PT-202'],
    ]);
  });

  it('a piece with nothing after its number, or with no line, has no text', () => {
    const got = parsePieceAnswer('1:\n2:   \n4: U2-E-12A', all);
    expect([...got.keys()]).toEqual([4]);
  });

  it('drops a number the picture does not hold, words around the answer, and a second line of a number', () => {
    const got = parsePieceAnswer(
      'Here is the text:\n**1**: TK-7\n9: MADE UP BY THE MODEL\n1: SECOND\n`2`: `U2-V-9`\nDone.',
      new Set([1, 2]),
    );
    expect([...got]).toEqual([
      [1, 'TK-7'],
      [2, 'U2-V-9'],
    ]);
  });

  it('keeps a long text whole and takes control characters out', () => {
    // Once cut at 400 characters with no record.
    const got = parsePieceAnswer(`1: ${'A'.repeat(450)}\n2: A\u0000B\tC`, all);
    expect(got.get(1)).toHaveLength(450);
    expect(got.get(2)).toBe('A B C');
  });
});

describe('sketchPageRead', () => {
  it('puts each answer on its pieces, by the picture a piece is in', () => {
    // Piece 3 is in the second picture: a `3:` in the first answer is not its text.
    const read = sketchPageRead(pieces(), ['1: FT-101\n3: WRONG PICTURE', '3: 4"-P-1001-A1B']);
    expect(read.status).toBe('ok');
    expect(read.pieces.map((p) => [p.text, p.asked])).toEqual([
      ['FT-101', true],
      [null, true],
      ['4"-P-1001-A1B', true],
    ]);
  });

  it('a picture whose call did not run leaves its pieces not asked, and the page not read', () => {
    const read = sketchPageRead(pieces(), ['1: FT-101\n2: TK-7', null]);
    // Read in part: the page is not read whole, and its texts are kept.
    expect(read.status).toBe('not_read');
    expect(read.pieces.map((p) => [p.text, p.asked])).toEqual([
      ['FT-101', true],
      ['TK-7', true],
      [null, false],
    ]);
    // No picture of the page was read: the page says so.
    expect(sketchPageRead(pieces(), [null, null]).status).toBe('not_read');
    // A page with no picture to ask (no text found on it) is read.
    expect(sketchPageRead(pieces({ pieces: [], pictures: [] }), []).status).toBe('ok');
    // A page with no pieces keeps its own status.
    const none = pieces({ status: 'no_picture', pieces: [], pictures: [] });
    expect(sketchPageRead(none, []).status).toBe('no_picture');
  });
});

describe('the pages a read did not read', () => {
  it('counts each page not read whole by its status, and the pages past the cap', () => {
    const ok = sketchPageRead(pieces(), ['1: A-1', '3: B-2']);
    const sketch: SketchRead = {
      model: 'm',
      pages: [
        ok,
        sketchPageRead(pieces({ page: 2 }), ['1: A-1', null]),
        sketchPageNone(3, 'time'),
        sketchPageNone(4, 'time'),
        sketchPageNone(5, 'no_picture'),
      ],
      pagesPastCap: [6, 7],
    };
    expect(sketchPagesNotRead(sketch)).toEqual({
      not_read: 1,
      time: 2,
      no_picture: 1,
      past_page_cap: 2,
    });
    expect(sketchPagesNotRead({ model: 'm', pages: [ok], pagesPastCap: [] })).toEqual({});
    expect(sketchPageNone(3, 'time')).toEqual({
      page: 3,
      status: 'time',
      dpi: 0,
      pictures: 0,
      pieces: [],
      notSent: [],
    });
  });
});

describe('the rows of a read', () => {
  const read = sketchPageRead(pieces({ notSent: [box(0.8, 0.8)] }), [
    '1: FT-101 4"-P-1001-A1B\n2: plain words | U2-P-1A/B',
    null,
  ]);

  it('a word a row with its piece box; tags and line numbers by the grammar; a gap for each piece with no text', () => {
    const rows = sketchPageRows(read, 297, 210);
    expect(rows.words.map((w) => [w.line, w.text])).toEqual([
      [1, 'FT-101'],
      [1, '4"-P-1001-A1B'],
      [2, 'plain'],
      [2, 'words'],
      [2, 'U2-P-1A/B'],
    ]);
    expect(rows.words[0]!.box).toEqual(box(0.1, 0.1));
    expect(rows.tags.map((t) => [t.tag, t.type, t.source, t.confidence])).toEqual([
      ['FT-101', 'instrument', 'ocr', 0.65],
      ['U2-P-1A', 'equipment', 'ocr', 0.6],
      ['U2-P-1B', 'equipment', 'ocr', 0.6],
    ]);
    // Every value a model read is one to check.
    expect(rows.tags.every((t) => t.confidence < 0.8)).toBe(true);
    expect(rows.lines.map((l) => [l.line, l.source])).toEqual([['4"-P-1001-A1B', 'ocr']]);
    expect(rows.gaps).toEqual([
      { box: box(0.1, 0.5), why: 'not_read' },
      { box: box(0.8, 0.8), why: 'not_sent' },
    ]);
  });

  it('a pipe size written with a space is one word of the piece', () => {
    const sized = sketchPageRead(pieces({}), ['1: 1 1/2"-P-1001-A1A\n2: 2 3/4"', null]);
    const rows = sketchPageRows(sized, 297, 210);
    expect(rows.words.map((w) => w.text)).toEqual(['1 1/2"-P-1001-A1A', '2', '3/4"']);
    expect(rows.lines.map((l) => [l.line, l.size])).toEqual([['1-1/2"-P-1001-A1A', '1-1/2"']]);
  });

  it('a piece in a column of a table gives no tag; a lone piece does; a line number always', () => {
    // Made-up: four pieces stacked close at one left edge (a material list
    // read part by part), and one piece away from them.
    const at = (x: number, y: number): [number, number, number, number] => [
      x,
      y,
      x + 0.3,
      y + 0.03,
    ];
    const column = sketchPageRead(
      {
        ...pieces(),
        pieces: [0.2, 0.235, 0.27, 0.305, 0.2].map((y, i) => ({
          box: i < 4 ? at(0.1, y) : at(0.6, y),
          picture: 0,
          scale: 1,
        })),
        pictures: [Buffer.from([1])],
      },
      ['1: ELL 90 TW-43\n2: TEE PI-42\n3: CAP 2"-P-4501-A1A\n4: FE-44 PLUG\n5: FIC-101'],
    );
    const rows = sketchPageRows(column, 297, 210);
    expect(rows.tags.map((t) => t.tag)).toEqual(['FIC-101']);
    expect(rows.lines.map((l) => l.line)).toEqual(['2"-P-4501-A1A']);
    expect(new Set(rows.words.filter((w) => w.line <= 4).map((w) => w.region))).toEqual(
      new Set(['table']),
    );
    expect(rows.words.find((w) => w.text === 'FIC-101')!.region).toBe('body');
  });

  it('Vision text says where the vision text of the file is', () => {
    const d = drawing([page(1)]);
    const cellOf = (sheets: ReturnType<typeof pdfDrawingSheets>) => {
      const file = sheets.sheets.find((t) => t.name === 'File')!;
      return file.rows[0]![file.columns.findIndex((c) => c.name === 'Vision text')];
    };
    const sketch: SketchRead = { model: 'm', pages: [], pagesPastCap: [] };
    expect(cellOf(pdfDrawingSheets(d, null))).toBeNull();
    expect(cellOf(pdfDrawingSheets(d, null, null, undefined, true))).toBe('node text only');
    expect(cellOf(pdfDrawingSheets(d, null, sketch, undefined, true))).toBe('sketch read');
    expect(pdfDrawingSheets(d, null, null, undefined, true).description).toContain(
      'node text only',
    );
  });

  it('a read again is poorer with another kind by the same rules, not by newer rules', () => {
    const v = PDF_KIND_RULES_VERSION;
    const at = (rulesKind: string, rulesVersion: number | undefined, notReadWhole = 0) => ({
      rulesKind,
      notReadWhole,
      ...(rulesVersion === undefined ? {} : { rulesVersion }),
    });
    expect(pdfReadPoorer(at('scan', v), at('unsure', v))).toBe(true);
    expect(pdfReadPoorer(at('scan', v), at('unsure', v - 1))).toBe(false);
    // The sketch read states no version: another kind is always poorer, so
    // a paid read never runs on a database of older rules with another kind.
    expect(pdfReadPoorer(at('scan', undefined), at('unsure', v))).toBe(true);
    expect(pdfReadPoorer(at('scan', undefined), at('unsure', v - 1))).toBe(true);
    expect(pdfReadPoorer(at('scan', undefined), at('scan', v - 1))).toBe(false);
    // More pages not read whole is poorer by any rules.
    expect(pdfReadPoorer(at('scan', v, 1), at('scan', v - 1))).toBe(true);
  });

  it('a word takes its region from the title block box it is passed, the default when none is', () => {
    const regions = (rows: ReturnType<typeof sketchPageRows>) =>
      rows.words.map((w) => [w.line, w.region]);
    expect(regions(sketchPageRows(read, 297, 210))).toEqual([
      [1, 'body'],
      [1, 'body'],
      [2, 'body'],
      [2, 'body'],
      [2, 'body'],
    ]);
    // Wide and high enough for the second piece, not for the first.
    const wider = { width: 260, height: 150 };
    expect(regions(sketchPageRows(read, 297, 210, wider))).toEqual([
      [1, 'body'],
      [1, 'body'],
      [2, 'title_block'],
      [2, 'title_block'],
      [2, 'title_block'],
    ]);
    // The tabs of a sketch read take the box of the read.
    const sheets = (titleBlock?: typeof wider) =>
      pdfDrawingSheets(drawing([page(1)]), null, {
        model: 'm',
        pages: [read],
        pagesPastCap: [],
        ...(titleBlock ? { titleBlock } : {}),
      }).sheets.find((x) => x.name === 'Texts')!;
    const regionCells = (t: ReturnType<typeof sheets>) =>
      t.rows.map((r) => r[t.columns.findIndex((c) => c.name === 'Region')]);
    expect(regionCells(sheets())).toEqual(['body', 'body', 'body', 'body', 'body']);
    expect(regionCells(sheets(wider))).toEqual([
      'body',
      'body',
      'title_block',
      'title_block',
      'title_block',
    ]);
  });

  it('lands in the tabs with Source ocr, and the File and Pages tabs say what was read', () => {
    const d = drawing([page(1), page(2)]);
    const sketch: SketchRead = { model: 'made-up-model', pages: [read], pagesPastCap: [2] };
    const { sheets, description } = pdfDrawingSheets(d, null, sketch);
    const tab = (name: string) => sheets.find((s) => s.name === name)!;
    const cells = (name: string, cols: string[]) => {
      const t = tab(name);
      const at = cols.map((c) => t.columns.findIndex((x) => x.name === c));
      return t.rows.map((r) => at.map((i) => r[i]));
    };
    expect(sheets.map((s) => s.name)).toEqual(['File', 'Pages', 'Texts', 'Tags', 'Lines', 'Gaps']);
    expect(
      cells('File', [
        'Vision read',
        'Vision model',
        'Scan pages read',
        'Scan pages past the cap',
        'Scan pages not read',
        'Scan pages not read why',
      ]),
    ).toEqual([[true, 'made-up-model', 0, 1, 2, 'not_read 1, past_page_cap 1']]);
    expect(
      cells('Pages', [
        'Page',
        'Vision status',
        'Pieces',
        'Pieces read',
        'Pieces not sent',
        'Read DPI',
      ]),
    ).toEqual([
      [1, 'not_read', 3, 2, 1, 300],
      [2, 'past_page_cap', null, null, null, null],
    ]);
    expect(cells('Texts', ['Text', 'Source', 'Confidence', 'Angle'])[0]).toEqual([
      'FT-101',
      'ocr',
      0.6,
      null,
    ]);
    expect(cells('Tags', ['Tag', 'Source', 'Region'])).toEqual([
      ['FT-101', 'ocr', 'body'],
      ['U2-P-1A', 'ocr', 'body'],
      ['U2-P-1B', 'ocr', 'body'],
    ]);
    expect(cells('Gaps', ['Page', 'Why'])).toEqual([
      [1, 'not_read'],
      [1, 'not_sent'],
    ]);
    expect(description).toMatch(/Source ocr: a vision model \(made-up-model\)/);
    expect(description).toContain('2 scan pages were not read');
  });

  it('a read of every scan page states none not read', () => {
    const whole = sketchPageRead(pieces(), ['1: A-1', '3: B-2']);
    const sketch: SketchRead = { model: 'm', pages: [whole], pagesPastCap: [] };
    const { sheets, description } = pdfDrawingSheets(drawing([page(1)]), null, sketch);
    const file = sheets.find((s) => s.name === 'File')!;
    const at = (c: string) => file.rows[0]![file.columns.findIndex((x) => x.name === c)];
    expect([
      at('Scan pages read'),
      at('Scan pages not read'),
      at('Scan pages not read why'),
    ]).toEqual([1, 0, null]);
    expect(description).not.toMatch(/scan pages? (was|were) not read/);
  });

  it('the File tab reads back as it was written: the kinds, the decider answer, the vision mark', () => {
    const d = drawing([page(1, { class: 'vector_text', kind: 'unsure' })], 'unsure');
    const decision = {
      kind: 'isometric',
      confidence: 0.91,
      model: 'made-up',
      mode: 'live',
      used: true,
    } as const;
    const sketch: SketchRead = { model: 'made-up-model', pages: [], pagesPastCap: [] };
    for (const [s, vision] of [
      [null, false],
      [sketch, true],
    ] as const) {
      const file = pdfDrawingSheets(d, decision, s).sheets.find((t) => t.name === 'File')!;
      // A checkbox comes back from SQLite as 1 or 0.
      const row = file.rows[0]!.map((v) => (typeof v === 'boolean' ? Number(v) : v));
      expect(
        pdfFileTabOf(
          file.columns.map((c) => c.name),
          row,
        ),
      ).toEqual({
        kind: 'isometric',
        rulesKind: 'unsure',
        rulesVersion: PDF_KIND_RULES_VERSION,
        decision,
        visionRead: vision,
        scanPagesNotRead: 0,
        scanPagesRead: 0,
        scanPagesLeft: 0,
        notReadWhole: 0,
      });
    }
    expect(pdfFileTabOf(['Tag'], ['P-1'])).toBeNull();
    // A database of before `Scan pages not read`: the pages past the cap.
    const old = ['Kind', 'Rules kind', 'Vision read', 'Scan pages past the cap'];
    expect(pdfFileTabOf(old, ['scan', 'scan', 1, 37])?.scanPagesNotRead).toBe(37);
    expect(
      pdfFileTabOf([...old, 'Scan pages not read'], ['scan', 'scan', 1, 37, 40])?.scanPagesNotRead,
    ).toBe(40);
    // A read again can read the pages past an older cap, not those past this one.
    expect(pdfFileTabOf(old, ['scan', 'scan', 1, 37])?.scanPagesLeft).toBe(37);
    // A newer database: only the reasons a read again can read.
    const now = [...old, 'Scan pages not read', 'Scan pages not read why'];
    expect(
      pdfFileTabOf(now, [
        'scan',
        'scan',
        1,
        2,
        9,
        'time 3, refused 1, no_picture 2, past_page_cap 2, not_read 1',
      ])?.scanPagesLeft,
    ).toBe(6);
    expect(
      pdfFileTabOf(now, ['scan', 'scan', 1, 2, 3, 'over_budget 1, past_page_cap 2'])?.scanPagesLeft,
    ).toBe(0);
    expect(pdfFileTabOf(now, ['scan', 'scan', 1, 0, 0, null])?.scanPagesLeft).toBe(0);
  });

  it('with no sketch read the File tab says so and no vision cell is filled', () => {
    const { sheets, description } = pdfDrawingSheets(drawing([page(1)]), null);
    const file = sheets.find((s) => s.name === 'File')!;
    expect(file.rows[0]![file.columns.findIndex((c) => c.name === 'Vision read')]).toBe(false);
    expect(sheets.map((s) => s.name)).toEqual(['File', 'Pages']);
    expect(description).not.toMatch(/Source ocr/);
  });

  it('gives the text of the scan as markdown: markups first, then the pieces, then what was found', () => {
    const d = drawing([
      page(1, {
        rows: {
          words: [],
          tags: [],
          lines: [],
          markups: [
            {
              kind: 'FreeText',
              text: 'REPLACE  PSV-12',
              author: 'A PERSON',
              box: box(0, 0),
              besideKind: '',
              besideBox: null,
            },
            { kind: 'Line', text: '', author: '', box: box(0, 0), besideKind: '', besideBox: null },
          ],
          account: {
            words: 0,
            tagLike: 0,
            asInstrument: 0,
            asEquipment: 0,
            asLine: 0,
            rejected: 0,
            inTable: 0,
            otherTagTokens: 0,
            fromLists: 0,
            bubbles: 0,
          },
        },
      }),
    ]);
    const text = sketchMarkdown(d, { model: 'm', pages: [read], pagesPastCap: [] });
    expect(text).toBe(
      [
        '## Page 1',
        'Markups:\n- REPLACE PSV-12',
        'Text read from the scan:\nFT-101 4"-P-1001-A1B\nplain words | U2-P-1A/B',
        'Tags: FT-101, U2-P-1A, U2-P-1B',
        'Line numbers: 4"-P-1001-A1B',
      ].join('\n\n'),
    );
    // A read that gave no text is no text.
    const empty = sketchPageRead(pieces(), ['', '']);
    expect(
      sketchMarkdown(drawing([page(1)]), { model: 'm', pages: [empty], pagesPastCap: [] }),
    ).toBe('');
  });
});

describe('the shape the PDF tabs pass', () => {
  it('a drawing database passes pdf-file-v1, with every File column pdfFileTabOf reads', () => {
    const sketch: SketchRead = { model: 'made-up-model', pages: [], pagesPastCap: [] };
    for (const s of [null, sketch]) {
      const tabs = pdfDrawingSheets(drawing([page(1)]), null, s).sheets.map((t) => ({
        name: t.name,
        columns: t.columns.map((c) => c.name),
      }));
      // pages-v1 too: its Pages tab is the input of Links.
      expect(shapesOf(tabs)).toEqual(['pdf-file-v1', 'pages-v1']);
      for (const t of SHAPES['pdf-file-v1'].tabs) {
        expect(tabs.find((w) => w.name === t.name)?.columns).toEqual(
          expect.arrayContaining([...t.columns]),
        );
      }
    }
  });
});
