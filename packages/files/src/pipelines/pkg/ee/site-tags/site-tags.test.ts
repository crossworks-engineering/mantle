/**
 * Site tags on made-up texts: a CAD drawing's Texts rows (Text, Layer, X,
 * Y) and a PDF drawing's (Page, Text); the profile; and the bounds: the row
 * cap, the cut of one long text, and the cap of characters of one run.
 * The timing lines say what one run costs on the largest made-up tabs.
 */
import { describe, expect, it } from 'vitest';
import { AFTER_CELL_MAX_CHARS } from '../../../shapes';
import {
  SITE_TAGS_CHARS_MAX,
  SITE_TAGS_ROWS_MAX,
  SITE_TAGS_TAB,
  siteProfileOf,
  siteTagsBuilder,
  siteTagsSheet,
} from './site-tags';
import { step } from './step';

const NONE = siteProfileOf({});
const col = (sheet: { columns: { name: string }[] }, name: string) =>
  sheet.columns.findIndex((c) => c.name === name);

describe('siteTagsSheet', () => {
  it('reads made-up CAD texts: one row a tag, with its layer and place', () => {
    const { sheet, warnings } = siteTagsSheet(
      [
        { Text: 'FIC-101', Layer: 'INSTR', X: 10, Y: 20 },
        { Text: '4"-P-1001-A1A', Layer: 'PIPE', X: 11, Y: 21 },
        { Text: 'PUMP P-12A/B', Layer: 'EQUIP', X: 12, Y: 22 },
        { Text: 'NOTE 3: SEE DWG 12', Layer: 'NOTES', X: 0, Y: 0 },
        { Text: null, Layer: 'EMPTY' },
      ],
      NONE,
    );
    expect(warnings).toEqual([]);
    expect(sheet.name).toBe(SITE_TAGS_TAB);
    expect(sheet.columns.map((c) => c.name)).toEqual([
      'Tag',
      'Key',
      'Raw',
      'Type',
      'Unit',
      'Letters',
      'Number',
      'Page',
      'Layer',
      'X',
      'Y',
    ]);
    expect(sheet.rows).toEqual([
      ['FIC-101', 'FIC101', 'FIC-101', 'instrument', '', 'FIC', '101', null, 'INSTR', 10, 20],
      [
        '4"-P-1001-A1A',
        '4P1001A1A',
        '4"-P-1001-A1A',
        'line',
        '',
        'P',
        '1001',
        null,
        'PIPE',
        11,
        21,
      ],
      ['P-12A', 'P12A', 'P-12A/B', 'equipment', '', 'P', '12A', null, 'EQUIP', 12, 22],
      ['P-12B', 'P12B', 'P-12A/B', 'equipment', '', 'P', '12B', null, 'EQUIP', 12, 22],
    ]);
  });

  it('reads made-up PDF texts: the page, no layer, no place', () => {
    const { sheet } = siteTagsSheet(
      [
        { Text: 'TO 40-PSV-0012 AND EA-101', Page: 2 },
        { Text: 'P-1001-A1A', Page: 3 },
      ],
      NONE,
    );
    const at = (n: string) => col(sheet, n);
    expect(
      sheet.rows.map((r) => [r[at('Tag')], r[at('Type')], r[at('Page')], r[at('Layer')]]),
    ).toEqual([
      ['40-PSV-0012', 'instrument', 2, null],
      ['EA-101', 'instrument', 2, null],
      ['P-1001-A1A', 'equipment', 3, null],
    ]);
  });

  it('a PDF word in a table (Region table) gives no tag but its line number; elsewhere it does', () => {
    const { sheet } = siteTagsSheet(
      [
        { Text: 'TW-43', Page: 1, Region: 'table' },
        { Text: '2"-P-4501-A1A', Page: 1, Region: 'table' },
        { Text: 'TW-43', Page: 1, Region: 'body' },
        { Text: 'FIC-101', Page: 1, Region: 'title_block' },
      ],
      NONE,
    );
    // A line number in a table is still one.
    expect(sheet.rows.map((r) => r[col(sheet, 'Tag')])).toEqual([
      '2"-P-4501-A1A',
      'TW-43',
      'FIC-101',
    ]);
  });

  it('the profile from the options mends the two known wrongs', () => {
    const profile = siteProfileOf({ equipment_types: ['EA'], line_services: ['P'] });
    const { sheet } = siteTagsSheet([{ Text: 'EA-101 P-1001-A1A', Page: 1 }], profile);
    const at = (n: string) => col(sheet, n);
    expect(sheet.rows.map((r) => [r[at('Tag')], r[at('Type')]])).toEqual([
      ['EA-101', 'equipment'],
      ['P-1001-A1A', 'line'],
    ]);
  });

  it('a stored option that is not a word list reads as none', () => {
    expect(siteProfileOf({ not_tags: 'P', equipment_types: [1, 'EA', null] })).toEqual({
      equipmentTypes: ['EA'],
      instrumentCodes: [],
      notTags: [],
      lineServices: [],
    });
  });

  it('cuts the rows at the cap, with a warning', () => {
    const many = Array.from({ length: SITE_TAGS_ROWS_MAX + 10 }, (_, i) => ({
      Text: `FIC-${100 + (i % 9000)}`,
    }));
    const { sheet, warnings } = siteTagsSheet(many, NONE);
    expect(sheet.rows).toHaveLength(SITE_TAGS_ROWS_MAX);
    expect(warnings).toEqual([`More than 100,000 tags; the rows were cut there.`]);
  });

  it('cuts one long text, so a megabyte cell costs one cut text', () => {
    const long = `FIC-101 ${'X'.repeat(1_000_000)} FIC-102`;
    const started = performance.now();
    const { sheet, warnings } = siteTagsSheet([{ Text: long }], NONE);
    const ms = performance.now() - started;
    expect(sheet.rows.map((r) => r[0])).toEqual(['FIC-101']);
    // The cut is said, never silent (FIC-102 is past it and is not read).
    expect(warnings).toEqual([
      '1 text was longer than 4,096 characters; the tags past that length in it were not read.',
    ]);
    expect(ms).toBeLessThan(2_000);
    console.log(`[site-tags timing] one text of 1 MB: ${ms.toFixed(1)} ms`);
    expect(AFTER_CELL_MAX_CHARS).toBe(4_096);
  });

  it('stops at the cap of characters of one run, with a warning', () => {
    const builder = siteTagsBuilder(NONE);
    const text = 'A'.repeat(AFTER_CELL_MAX_CHARS);
    let rows = 0;
    while (builder.add({ Text: text })) rows += 1;
    expect(rows).toBe(Math.floor(SITE_TAGS_CHARS_MAX / AFTER_CELL_MAX_CHARS));
    expect(builder.add({ Text: 'FIC-101' })).toBe(false);
    expect(builder.done().warnings).toEqual([
      'The texts hold more than 16,000,000 characters; the rest was not read.',
    ]);
  });

  it('timing: the largest made-up tabs one run can meet', () => {
    // 500,000 short texts (the most rows read), a tag in each tenth.
    const short = Array.from({ length: 500_000 }, (_, i) =>
      i % 10 === 0
        ? { Text: `40-PT-${1000 + (i % 8000)}`, Layer: 'L', X: i, Y: i }
        : { Text: `NOTE ${i}` },
    );
    let started = performance.now();
    const a = siteTagsSheet(short, NONE);
    const shortMs = performance.now() - started;

    // Texts that fill the cap of characters: a tag-like token every few
    // characters, the worst case for the grammar.
    const dense =
      `${'P-1A/B FIC-101 4"-P-1001-A1A E-1/2 '.repeat(Math.ceil(AFTER_CELL_MAX_CHARS / 36))}`.slice(
        0,
        AFTER_CELL_MAX_CHARS,
      );
    const full = Array.from(
      { length: Math.ceil(SITE_TAGS_CHARS_MAX / AFTER_CELL_MAX_CHARS) + 1 },
      () => ({ Text: dense }),
    );
    started = performance.now();
    const b = siteTagsSheet(full, siteProfileOf({ equipment_types: ['EA'], line_services: ['P'] }));
    const denseMs = performance.now() - started;

    // Texts up to the cap of characters with no tag: every token goes
    // through every trial of the grammar and the list split, and fails.
    const misses = 'NOTE-AB12/CD 15-JAN-2026 X-Y-Z-1-2-3-4-5 1-1/2"-QQ-12 '
      .repeat(Math.ceil(AFTER_CELL_MAX_CHARS / 50))
      .slice(0, AFTER_CELL_MAX_CHARS);
    started = performance.now();
    const c = siteTagsSheet(
      Array.from({ length: Math.ceil(SITE_TAGS_CHARS_MAX / AFTER_CELL_MAX_CHARS) + 1 }, () => ({
        Text: misses,
      })),
      siteProfileOf({ equipment_types: ['EA'], line_services: ['P'], not_tags: ['NOTE'] }),
    );
    const missMs = performance.now() - started;
    console.log(
      `[site-tags timing] 16,000,000 characters with no tag: ${missMs.toFixed(0)} ms, ${c.sheet.rows.length} rows, warnings: ${c.warnings.join(' | ')}`,
    );
    expect(c.warnings).toHaveLength(1);
    console.log(
      `[site-tags timing] 500,000 short texts: ${shortMs.toFixed(0)} ms, ${a.sheet.rows.length} rows; ` +
        `texts up to the cap of characters, dense with tags: ${denseMs.toFixed(0)} ms, ` +
        `${b.sheet.rows.length} rows, warnings: ${b.warnings.join(' | ')}`,
    );
    expect(a.sheet.rows.length).toBe(50_000);
    expect(b.sheet.rows).toHaveLength(SITE_TAGS_ROWS_MAX);
    // A generous bound: the point is that it ends, on any box.
    expect(shortMs + denseMs + missMs).toBeLessThan(60_000);
  });
});

describe('the Sheet list of a scan', () => {
  const listed = (texts: Parameters<typeof siteTagsSheet>[0], list: [string, string, number][]) => {
    const b = siteTagsBuilder(NONE);
    for (const t of texts) b.add(t);
    for (const [Text, Class, Page] of list) b.addListed({ Text, Class, Page });
    const { sheet } = b.done();
    const at = (n: string) => col(sheet, n);
    return sheet.rows.map((r) => [r[at('Tag')], r[at('Raw')], r[at('Type')], r[at('Page')]]);
  };

  it('gives the tags a vision model read, once a page, beside those of the texts', () => {
    expect(
      listed(
        [
          { Text: 'FIC-101', Page: 1 },
          { Text: 'FIC-101', Page: 1 },
        ],
        [
          ['FIC-101', 'tag', 1], // The texts of page 1 have it.
          ['FIC-101', 'tag', 2],
          ['100C-009', 'tag', 1],
          ['100C-009', 'tag', 1], // The half of the same page.
          ['1 1/2"P-1001-A1A', 'line number', 1],
        ],
      ),
    ).toEqual([
      ['FIC-101', 'FIC-101', 'instrument', 1],
      ['FIC-101', 'FIC-101', 'instrument', 1],
      ['FIC-101', 'FIC-101', 'instrument', 2],
      ['100C-009', '100C-009', 'equipment', 1],
      ['1-1/2"-P-1001-A1A', '1 1/2"P-1001-A1A', 'line', 1],
    ]);
  });

  it('reads a tag written with spaces: a bubble, a list, a letter, a unit', () => {
    const tags = (t: string) => listed([], [[t, 'tag', 1]]).map((r) => r[0]);
    expect(tags('TI 0573')).toEqual(['TI-0573']);
    expect(tags('TE-1010 A/B')).toEqual(['TE-1010A', 'TE-1010B']);
    expect(tags('100L-009 A/B')).toEqual(['100L-009A', '100L-009B']);
    expect(tags('100 E-002F')).toEqual(['100-E-002F']);
    expect(tags('100 C - 107')).toEqual(['100-C-107']);
    expect(tags('Reactor 3')).toEqual([]);
  });

  it('the step reads both tabs of its body, and a body with the Sheet list alone', async () => {
    const run = async (tabs: Record<string, unknown[][]>) => {
      const job = {
        async *tabRows(name: string) {
          yield* tabs[name] ?? [];
        },
      } as unknown as Parameters<typeof step>[1];
      const out = await step({ options: {} } as Parameters<typeof step>[0], job);
      const call = 'calls' in out ? out.calls?.[0] : undefined;
      const input = call?.input as { tabs: { rows: unknown[][] }[] };
      return input.tabs[0]!.rows.map((r) => r[0]);
    };
    const list = [['TI 0573', 1, 'tag']];
    expect(await run({ Texts: [['FIC-101', 1]], 'Sheet list': list })).toEqual([
      'FIC-101',
      'TI-0573',
    ]);
    expect(await run({ 'Sheet list': list })).toEqual(['TI-0573']);
  });

  it('a sheet number and another code are no tags, whatever they look like', () => {
    expect(
      listed(
        [],
        [
          ['100C-003', 'sheet', 1],
          ['P-1001', 'other', 1],
        ],
      ),
    ).toEqual([]);
  });
});
