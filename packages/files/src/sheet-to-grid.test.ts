import { describe, expect, it } from 'vitest';
import { parseTextToGrid, readsAsDelimited } from './sheet-to-grid';

describe('parseTextToGrid', () => {
  it('parses a markdown pipe table, dropping the separator row', async () => {
    const md = `
| Item   | Qty | Price |
|--------|----:|-------|
| Widget | 2   | 9.5   |
| Gadget | 3   | 4     |
`;
    const [sheet] = await parseTextToGrid(md);
    expect(sheet!.columns.map((c) => `${c.name}:${c.type}`)).toEqual([
      'Item:text',
      'Qty:number',
      'Price:number',
    ]);
    expect(sheet!.rows).toEqual([
      ['Widget', 2, 9.5],
      ['Gadget', 3, 4],
    ]);
  });

  it('parses TSV', async () => {
    const [sheet] = await parseTextToGrid('Name\tAge\nAda\t36\nGrace\t40');
    expect(sheet!.columns.map((c) => `${c.name}:${c.type}`)).toEqual(['Name:text', 'Age:number']);
    expect(sheet!.rows).toEqual([
      ['Ada', 36],
      ['Grace', 40],
    ]);
  });

  it('parses CSV (quote-aware)', async () => {
    const [sheet] = await parseTextToGrid('City,Pop\n"Cape Town, ZA",433688\nOslo,700000');
    expect(sheet!.columns.map((c) => c.name)).toEqual(['City', 'Pop']);
    expect(sheet!.rows[0]).toEqual(['Cape Town, ZA', 433688]);
  });

  it('keeps a newline embedded in a quoted CSV field', async () => {
    // The case a line-splitting parser gets wrong, and the reason this path
    // uses fast-csv rather than a hand-rolled split.
    const [sheet] = await parseTextToGrid('Name,Note\nAda,"line one\nline two"\n');
    expect(sheet!.rows).toEqual([['Ada', 'line one\nline two']]);
  });

  it('does not let a tab inside a quoted CSV field flip the delimiter', async () => {
    const [sheet] = await parseTextToGrid('Name,Note\nAda,"a\tb"\n');
    expect(sheet!.columns.map((c) => c.name)).toEqual(['Name', 'Note']);
    expect(sheet!.rows).toEqual([['Ada', 'a\tb']]);
  });

  it('reads every row for the type: a late text value in a CSV number column stays', async () => {
    const lines = ['Tag,Size'];
    for (let i = 2; i <= 60; i++) lines.push(`V-${i},${i === 55 ? 'N/A' : i}`);
    const [sheet] = await parseTextToGrid(lines.join('\n'));
    expect(sheet!.columns.map((c) => `${c.name}:${c.type}`)).toEqual(['Tag:text', 'Size:text']);
    expect(sheet!.rows[55 - 2]).toEqual(['V-55', 'N/A']);
  });

  it('a column of blanks is text', async () => {
    const [sheet] = await parseTextToGrid('A,B\n1,\n2,\n');
    expect(sheet!.columns.map((c) => c.type)).toEqual(['number', 'text']);
  });

  // The CSV reader counts each write against its row limit (its default is
  // 4 MiB): a whole text in one write failed above that.
  it("reads text above the CSV reader's default row limit", async () => {
    const [g] = await parseTextToGrid('tag,n\n' + 'abcdefgh,1\n'.repeat(600_000)); // 6.6 MB
    expect(g!.rows).toHaveLength(600_000);
    expect(g!.rows.at(-1)).toEqual(['abcdefgh', 1]);
  });

  it('a quote that never closes fails the read at the row limit, not at the end of the text', async () => {
    const text = 'a,b\n1,"' + 'x'.repeat(40 * 1024 * 1024); // one open cell of 40 MB
    await expect(parseTextToGrid(text)).rejects.toThrow(/maxBufferedBytes/);
  });

  it('returns [] for non-tabular / empty text', async () => {
    expect(await parseTextToGrid('')).toEqual([]);
    expect(await parseTextToGrid('just a sentence with no structure')).toHaveLength(1); // single column, still a (degenerate) table
  });
});

describe('readsAsDelimited: what the grid read takes as text', () => {
  const text = Buffer.from('tag,size\nP-101,50\n');
  const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0]);
  const ole2 = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  it('text under any name but a legacy one', () => {
    expect(readsAsDelimited(text, 'csv')).toBe(true);
    expect(readsAsDelimited(text, 'xlsx')).toBe(true);
    expect(readsAsDelimited(text, 'XLSX')).toBe(true);
    expect(readsAsDelimited(text, 'xls')).toBe(false);
    expect(readsAsDelimited(text, 'xlsb')).toBe(false);
  });
  it('a workbook by its bytes never, whatever its name', () => {
    expect(readsAsDelimited(zip, 'csv')).toBe(false);
    expect(readsAsDelimited(zip, 'xlsx')).toBe(false);
    expect(readsAsDelimited(ole2, 'csv')).toBe(false);
  });
});
