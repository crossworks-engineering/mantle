/**
 * Datasheets laid out as forms, and two workbooks that did not read
 * (made-up data only).
 *
 * A form (a sheet with a merged cell and at most FORM_CELLS_MAX values)
 * gives its cells once more, in the tab Cells of a file database read: one
 * row a cell with a value, at its real address, a merge once at its first
 * cell with its range. The tabs of the sheets do not change: apps and
 * agents read them by their column names. The text for search gives a
 * merged cell once a row, not in every column it spans.
 *
 * The failures: a workbook whose sheet links its Excel Table from the
 * package root (`/xl/tables/table1.xml`, as the .NET Open XML SDK writes
 * it) threw `table.name` in exceljs; with a prefixed main namespace too, it
 * is the shape of the box's file.
 */
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import {
  datasheetFormBuffer,
  prefixedWorkbookBuffer,
  rootLinkedTableWorkbookBuffer,
  workbookBuffer,
} from './sheet-fixtures.test-helper';
import { CELLS_MAX_SIZE, CELLS_TAB, parseSheetToGrid, readSpreadsheetGrid } from './sheet-grid';
import { FORM_CELLS_MAX, formCellsOf, loadWorkbook, streamWorkbookRows } from './sheet-read';
import { fileDbRowKeeper } from './sheet-to-grid';
import { parseXlsx } from './xlsx';

describe('a datasheet form', () => {
  it('adds the tab Cells, last, and the tabs of the sheets do not change', async () => {
    const buf = await datasheetFormBuffer();
    const before = await parseSheetToGrid(buf, fileDbRowKeeper());
    const after = await parseSheetToGrid(buf, fileDbRowKeeper(), undefined, { cells: true });
    expect(after.slice(0, -1)).toEqual(before);
    expect(before.map((t) => t.name)).toEqual(['Datasheet', 'Data']);
    const cells = after[after.length - 1]!;
    expect(cells.name).toBe(CELLS_TAB);
    expect(cells.columns).toEqual([
      { name: 'Sheet', type: 'text' },
      { name: 'Cell', type: 'text' },
      { name: 'Row', type: 'number' },
      { name: 'Column', type: 'text' },
      { name: 'Value', type: 'text' },
      { name: 'Merged', type: 'text' },
    ]);
    // Row 1 is data, every value once, a merge at its first cell only.
    expect(cells.rows).toEqual([
      ['Datasheet', 'A1', 1, 'A', 'DOC', null],
      ['Datasheet', 'B1', 1, 'B', '1', null],
      ['Datasheet', 'C1', 1, 'C', 'REV', null],
      ['Datasheet', 'D1', 1, 'D', 'ITEM No.:', null],
      ['Datasheet', 'E1', 1, 'E', 'X-100', 'E1:H1'],
      ['Datasheet', 'A3', 3, 'A', 'SERVICE', 'A3:B3'],
      ['Datasheet', 'C3', 3, 'C', 'Cooling water pump', 'C3:H3'],
      ['Datasheet', 'A4', 4, 'A', 'Flow', null],
      ['Datasheet', 'C4', 4, 'C', '120.5', null],
      ['Datasheet', 'D4', 4, 'D', 'm3/h', null],
      ['Datasheet', 'A6', 6, 'A', 'Notes', null],
      ['Datasheet', 'B6', 6, 'B', 'See sheet 2', 'B6:C7'],
    ]);
  });

  it('the sheet tab keeps what it always held: row 1 as names, a merge in each cell', async () => {
    const [form] = await parseSheetToGrid(
      await datasheetFormBuffer(),
      fileDbRowKeeper(),
      undefined,
      {
        cells: true,
      },
    );
    expect(form!.columns.map((c) => c.name)).toEqual([
      'DOC',
      '1',
      'REV',
      'ITEM No.:',
      'X-100',
      'X-100',
      'X-100',
      'X-100',
    ]);
    expect(form!.rows[0]).toEqual([
      'SERVICE',
      'SERVICE',
      'Cooling water pump',
      'Cooling water pump',
      'Cooling water pump',
      'Cooling water pump',
      'Cooling water pump',
      'Cooling water pump',
    ]);
  });

  it('an import (no cells) and the step without a form give no tab Cells', async () => {
    expect((await parseSheetToGrid(await datasheetFormBuffer())).map((t) => t.name)).toEqual([
      'Datasheet',
      'Data',
    ]);
    const plain = await workbookBuffer({ Lines: [['Line'], ['L-1']] });
    const tabs = await readSpreadsheetGrid(plain, 'xlsx', fileDbRowKeeper(), undefined, {
      cells: true,
    });
    expect(tabs.map((t) => t.name)).toEqual(['Lines']);
  });

  it('takes another name when a sheet is named Cells', async () => {
    const tabs = await parseSheetToGrid(
      await datasheetFormBuffer({ extraSheet: 'cells' }),
      fileDbRowKeeper(),
      undefined,
      { cells: true },
    );
    expect(tabs.map((t) => t.name)).toEqual(['Datasheet', 'Data', 'cells', 'Cells 2']);
  });

  it('a sheet with a merge and more than FORM_CELLS_MAX values is a table: no Cells', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Big');
    ws.getCell('A1').value = 'Title';
    ws.mergeCells('A1:B1');
    for (let r = 2; r <= FORM_CELLS_MAX + 1; r++) ws.getCell(r, 1).value = r;
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const tabs = await parseSheetToGrid(buf, fileDbRowKeeper(), undefined, { cells: true });
    expect(tabs.map((t) => t.name)).toEqual(['Big']);
    expect(tabs[0]!.rows).toHaveLength(FORM_CELLS_MAX);
  });

  it('the tab Cells has a size for the whole workbook: a form past it is left out whole', async () => {
    // Three forms, each eight cells of one long shared string (about 8.4 MB
    // a form in the answer): the first fits, the next two do not.
    const long = 'x'.repeat(1024 * 1024);
    const wb = new ExcelJS.Workbook();
    for (const name of ['A', 'B', 'C']) {
      const ws = wb.addWorksheet(name);
      ws.getCell('A1').value = 'Title';
      ws.mergeCells('A1:B1');
      for (let r = 2; r <= 9; r++) ws.getCell(r, 1).value = long;
    }
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const tabs = await parseSheetToGrid(buf, fileDbRowKeeper(), undefined, { cells: true });
    expect(tabs.map((t) => t.name)).toEqual(['A', 'B', 'C', CELLS_TAB]);
    const cells = tabs[3]!;
    expect(new Set(cells.rows.map((r) => r[0]))).toEqual(new Set(['A']));
    expect(cells.rows).toHaveLength(9);
    expect(9 * long.length).toBeLessThan(CELLS_MAX_SIZE);
    // Every value is still in its sheet's own tab.
    expect(tabs[1]!.rows).toHaveLength(8);
    expect(tabs[2]!.rows).toHaveLength(8);
    // The room of one form: past it, no cells.
    const one = (await loadWorkbook(buf)).worksheets[0]!;
    expect(formCellsOf(one, 1000)).toBeNull();
    expect(formCellsOf(one)!.cells).toHaveLength(9);
  });

  it('the text gives a merged cell once a row, in its first column', async () => {
    const text = await parseXlsx(await datasheetFormBuffer());
    expect(text.split('\n\n# Sheet: Data')[0]).toBe(
      [
        '# Sheet: Datasheet',
        'DOC,1,REV,ITEM No.:,X-100',
        'SERVICE,,Cooling water pump',
        'Flow,,120.5,m3/h',
        'Notes,See sheet 2',
        ',See sheet 2',
      ].join('\n'),
    );
    expect(text).toContain('# Sheet: Data\nTag,Size\nT-1,50');
  });
});

describe('a sheet that links its Excel Table from the package root', () => {
  it('reads with the whole reader, the text and the grid', async () => {
    const buf = await rootLinkedTableWorkbookBuffer();
    const wb = await loadWorkbook(buf);
    expect(wb.worksheets.map((ws) => ws.name)).toEqual(['Register']);
    expect(await parseXlsx(buf)).toBe('# Sheet: Register\nTag,Size\nT-1,50\nT-2,80');
    const [tab] = await parseSheetToGrid(buf, fileDbRowKeeper());
    expect(tab!.rows).toEqual([
      ['T-1', 50],
      ['T-2', 80],
    ]);
  });

  it('reads when the link is in single quotes', async () => {
    const buf = await rootLinkedTableWorkbookBuffer({ singleQuote: true });
    expect(await parseXlsx(buf)).toBe('# Sheet: Register\nTag,Size\nT-1,50\nT-2,80');
  });

  it('reads with a prefixed main namespace too (both at once)', async () => {
    const buf = await prefixedWorkbookBuffer({ table: true });
    const wb = await loadWorkbook(buf);
    expect(wb.worksheets.map((ws) => ws.name)).toEqual(['Alpha', 'Beta']);
    const text = await parseXlsx(buf);
    expect(text).toContain('widget,42,2026-01-02');
    expect(text).toContain('# Sheet: Beta');
    const names: string[] = [];
    await streamWorkbookRows(buf, (name) => {
      names.push(name);
      return true;
    });
    expect([...new Set(names)]).toEqual(['Alpha', 'Beta']);
  });
});
