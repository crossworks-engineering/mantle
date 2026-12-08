/**
 * A workbook whose parts bind the SpreadsheetML main namespace to a prefix
 * (`<x:workbook>`, as the .NET Open XML SDK writes it) reads like any other.
 * Before the fix both readers threw on `workbook.sheets` and the whole file
 * was not read. The stream reader also keeps the sheet names when the
 * workbook links its sheets from the package root. Made-up data only.
 */
import { describe, expect, it } from 'vitest';
import { prefixedWorkbookBuffer } from './sheet-fixtures.test-helper';
import { loadWorkbook, streamWorkbookRows, worksheetToRows, type RawCell } from './sheet-read';
import { parseXlsx } from './xlsx';

describe('a workbook with a prefixed main namespace', () => {
  it('reads to text, every sheet', async () => {
    const text = await parseXlsx(await prefixedWorkbookBuffer());
    expect(text).toContain('# Sheet: Alpha');
    expect(text).toContain('Item');
    expect(text).toContain('widget,42,2026-01-02');
    expect(text).toContain('# Sheet: Beta');
    expect(text).toContain('gadget,7');
  });

  it('reads with the whole-workbook reader', async () => {
    const wb = await loadWorkbook(await prefixedWorkbookBuffer());
    expect(wb.worksheets.map((ws) => ws.name)).toEqual(['Alpha', 'Beta']);
    const { rows } = worksheetToRows(wb.worksheets[0]!, { maxRows: 10, maxCols: 10 });
    expect(rows).toEqual([
      ['Item', null, null],
      ['widget', 42, new Date(Date.UTC(2026, 0, 2))],
    ]);
  });

  it('reads with the stream reader', async () => {
    const seen: Array<[string, RawCell[]]> = [];
    const { sheets } = await streamWorkbookRows(await prefixedWorkbookBuffer(), (name, cells) => {
      seen.push([name, cells]);
      return true;
    });
    expect(sheets).toBe(2);
    expect(seen).toEqual([
      ['Alpha', ['Item']],
      ['Alpha', ['widget', 42, new Date(Date.UTC(2026, 0, 2))]],
      ['Beta', ['gadget', 7]],
    ]);
  });
});
