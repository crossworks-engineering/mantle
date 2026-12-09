/**
 * Test-only workbook builders.
 *
 * Fixtures are written with exceljs — the same engine the readers use. That is
 * a deliberate weakness to be aware of: a round trip through one library can
 * hide a bug that only bites on someone else's file. The cases where the
 * PRODUCER matters (a phantom used-range, an odd zip layout) are therefore
 * built by rewriting the package's XML directly, not by asking exceljs for it.
 */
import ExcelJS from 'exceljs';
import JSZip from 'jszip';

/** Build an .xlsx buffer from an array-of-arrays per sheet. `undefined` and
 *  `null` leave a cell genuinely empty, so short and sparse rows stay short. */
export async function workbookBuffer(sheets: Record<string, unknown[][]>): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  for (const [name, rows] of Object.entries(sheets)) {
    const ws = wb.addWorksheet(name);
    rows.forEach((row, r) => {
      const target = ws.getRow(r + 1);
      row.forEach((value, c) => {
        if (value === undefined || value === null) return;
        target.getCell(c + 1).value = value as ExcelJS.CellValue;
      });
      target.commit();
    });
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/**
 * Rewrite a workbook's `<dimension>` to claim the whole grid while leaving the
 * real cells alone — the shape that used to hang ingest for minutes under
 * SheetJS, because it walked the DECLARED range rather than the real one.
 */
export async function withPhantomDimension(buf: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buf);
  const path = Object.keys(zip.files).find((f) => /^xl\/worksheets\/sheet1\.xml$/.test(f));
  if (!path) throw new Error('fixture has no sheet1.xml');
  const xml = await zip.file(path)!.async('string');
  const phantom = '<dimension ref="A1:XFD1048576"/>';
  zip.file(
    path,
    /<dimension[^>]*\/>/.test(xml)
      ? xml.replace(/<dimension[^>]*\/>/, phantom)
      : xml.replace(/(<worksheet[^>]*>)/, `$1${phantom}`),
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

/**
 * A workbook written from scratch the way the .NET Open XML SDK writes one:
 * the SpreadsheetML main namespace bound to the prefix `x` on every part
 * (`<x:workbook>`, `<x:row>`, `<x:c>`), and links written from the package
 * root (`/xl/worksheets/sheet1.xml`). Valid OOXML that Excel opens.
 * Two sheets: `Alpha` with a shared string, a number and a date cell, and
 * `Beta` with one row. Made-up data only.
 */
export async function prefixedWorkbookBuffer(
  opts: {
    /** An Excel Table on `Alpha` (A1:A2), linked from its sheet by a link
     *  from the package root (`/xl/tables/table1.xml`), as the SDK writes it. */
    table?: boolean;
  } = {},
): Promise<Buffer> {
  const X = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const PR = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const head = '<?xml version="1.0" encoding="utf-8"?>';
  const sheet = (rows: string, tail = '') =>
    `${head}<x:worksheet xmlns:r="${R}" xmlns:x="${X}"><x:sheetData>${rows}</x:sheetData>${tail}</x:worksheet>`;
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      (opts.table
        ? '<Override PartName="/xl/tables/table1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml"/>'
        : '') +
      '</Types>',
  );
  zip.file(
    '_rels/.rels',
    `${head}<Relationships xmlns="${PR}">` +
      `<Relationship Type="${R}/officeDocument" Target="/xl/workbook.xml" Id="R1"/></Relationships>`,
  );
  zip.file(
    'xl/workbook.xml',
    `${head}<x:workbook xmlns:r="${R}" xmlns:x="${X}"><x:sheets>` +
      '<x:sheet name="Alpha" sheetId="1" r:id="R2"/><x:sheet name="Beta" sheetId="2" r:id="R3"/>' +
      '</x:sheets></x:workbook>',
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    `${head}<Relationships xmlns="${PR}">` +
      `<Relationship Type="${R}/worksheet" Target="/xl/worksheets/sheet1.xml" Id="R2"/>` +
      `<Relationship Type="${R}/worksheet" Target="/xl/worksheets/sheet2.xml" Id="R3"/>` +
      `<Relationship Type="${R}/sharedStrings" Target="/xl/sharedStrings.xml" Id="R4"/>` +
      `<Relationship Type="${R}/styles" Target="/xl/styles.xml" Id="R5"/></Relationships>`,
  );
  zip.file(
    'xl/sharedStrings.xml',
    `${head}<x:sst xmlns:x="${X}" count="3" uniqueCount="3">` +
      '<x:si><x:t>Item</x:t></x:si><x:si><x:t>widget</x:t></x:si><x:si><x:t>gadget</x:t></x:si></x:sst>',
  );
  zip.file(
    'xl/styles.xml',
    `${head}<x:styleSheet xmlns:x="${X}">` +
      '<x:fonts count="1"><x:font/></x:fonts>' +
      '<x:fills count="1"><x:fill><x:patternFill patternType="none"/></x:fill></x:fills>' +
      '<x:borders count="1"><x:border/></x:borders>' +
      '<x:cellStyleXfs count="1"><x:xf/></x:cellStyleXfs>' +
      '<x:cellXfs count="2"><x:xf/><x:xf numFmtId="14" applyNumberFormat="1"/></x:cellXfs>' +
      '</x:styleSheet>',
  );
  zip.file(
    'xl/worksheets/sheet1.xml',
    sheet(
      '<x:row r="1"><x:c r="A1" t="s"><x:v>0</x:v></x:c></x:row>' +
        '<x:row r="2"><x:c r="A2" t="s"><x:v>1</x:v></x:c><x:c r="B2"><x:v>42</x:v></x:c>' +
        '<x:c r="C2" s="1"><x:v>46024</x:v></x:c></x:row>',
      opts.table ? '<x:tableParts count="1"><x:tablePart r:id="T1"/></x:tableParts>' : '',
    ),
  );
  if (opts.table) {
    zip.file(
      'xl/worksheets/_rels/sheet1.xml.rels',
      `${head}<Relationships xmlns="${PR}">` +
        `<Relationship Type="${R}/table" Target="/xl/tables/table1.xml" Id="T1"/></Relationships>`,
    );
    zip.file(
      'xl/tables/table1.xml',
      `${head}<x:table xmlns:x="${X}" id="1" name="Table1" displayName="Table1" ref="A1:A2" totalsRowShown="0">` +
        '<x:autoFilter ref="A1:A2"/><x:tableColumns count="1"><x:tableColumn id="1" name="Item"/></x:tableColumns>' +
        '<x:tableStyleInfo name="TableStyleMedium2" showFirstColumn="0" showLastColumn="0" showRowStripes="1" showColumnStripes="0"/>' +
        '</x:table>',
    );
  }
  zip.file(
    'xl/worksheets/sheet2.xml',
    sheet(
      '<x:row r="1"><x:c r="A1" t="s"><x:v>2</x:v></x:c><x:c r="B1"><x:v>7</x:v></x:c></x:row>',
    ),
  );
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/**
 * A workbook written by exceljs with an Excel Table on its first sheet, whose
 * sheet then links the table from the package root
 * (`/xl/tables/table1.xml`) instead of `../tables/table1.xml`. Valid OOXML;
 * before the fix exceljs threw on `table.name`. Made-up data only.
 */
export async function rootLinkedTableWorkbookBuffer(
  opts: { singleQuote?: boolean } = {},
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Register');
  ws.addTable({
    name: 'Register',
    ref: 'A1',
    columns: [{ name: 'Tag' }, { name: 'Size' }],
    rows: [
      ['T-1', 50],
      ['T-2', 80],
    ],
  });
  const zip = await JSZip.loadAsync(Buffer.from(await wb.xlsx.writeBuffer()));
  const rels = 'xl/worksheets/_rels/sheet1.xml.rels';
  const xml = await zip.file(rels)!.async('string');
  if (!xml.includes('Target="../tables/')) throw new Error('fixture has no table link');
  zip.file(
    rels,
    opts.singleQuote
      ? xml.replace(/Target="\.\.\/tables\/([^"]+)"/g, "Target='/xl/tables/$1'")
      : xml.replaceAll('Target="../tables/', 'Target="/xl/tables/'),
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

/**
 * A made-up equipment datasheet laid out as a form, the shape a person
 * fills in, with merged cells: the sheet `Datasheet`, and a plain table
 * `Data` with no merge. Row 1 is a title line, not a header.
 *
 *   A1 "DOC" B1 1 C1 "REV" D1 "ITEM No.:" E1:H1 "X-100" (merged)
 *   A3:B3 "SERVICE" (merged)  C3:H3 "Cooling water pump" (merged)
 *   A4 "Flow" C4 120.5 D4 "m3/h"
 *   A6 "Notes" B6:C7 "See sheet 2" (a block, two rows)
 */
export async function datasheetFormBuffer(opts: { extraSheet?: string } = {}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Datasheet');
  ws.getCell('A1').value = 'DOC';
  ws.getCell('B1').value = 1;
  ws.getCell('C1').value = 'REV';
  ws.getCell('D1').value = 'ITEM No.:';
  ws.getCell('E1').value = 'X-100';
  ws.mergeCells('E1:H1');
  ws.getCell('A3').value = 'SERVICE';
  ws.mergeCells('A3:B3');
  ws.getCell('C3').value = 'Cooling water pump';
  ws.mergeCells('C3:H3');
  ws.getCell('A4').value = 'Flow';
  ws.getCell('C4').value = 120.5;
  ws.getCell('D4').value = 'm3/h';
  ws.getCell('A6').value = 'Notes';
  ws.getCell('B6').value = 'See sheet 2';
  ws.mergeCells('B6:C7');
  const data = wb.addWorksheet('Data');
  data.addRow(['Tag', 'Size']);
  data.addRow(['T-1', 50]);
  if (opts.extraSheet) wb.addWorksheet(opts.extraSheet).addRow(['x']);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
