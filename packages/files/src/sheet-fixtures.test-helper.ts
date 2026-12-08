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
export async function prefixedWorkbookBuffer(): Promise<Buffer> {
  const X = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const PR = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const head = '<?xml version="1.0" encoding="utf-8"?>';
  const sheet = (rows: string) =>
    `${head}<x:worksheet xmlns:x="${X}"><x:sheetData>${rows}</x:sheetData></x:worksheet>`;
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
    ),
  );
  zip.file(
    'xl/worksheets/sheet2.xml',
    sheet(
      '<x:row r="1"><x:c r="A1" t="s"><x:v>2</x:v></x:c><x:c r="B1"><x:v>7</x:v></x:c></x:row>',
    ),
  );
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
