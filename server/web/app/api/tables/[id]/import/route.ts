import { NextResponse } from '@/server/http-compat';
import { assertItemRight } from '@mantle/db';
import { ownerCaller } from '@/lib/auth';
import { getTable, saveTableDraft } from '@/lib/tables';
import { parseSpreadsheetToGrid } from '@mantle/files/sheet-to-grid';
import { tableDocFromGrid } from '@mantle/content-core/table-model';
import { errorMessage } from '@mantle/std';
import type { RouteParams } from '@/lib/route-params';
import { routePolicy } from '@/lib/auth/route-declaration';
import { apiError } from '@/lib/api-error';

/** The [id] is a uuid: any other names nothing, the one 404 before the
 *  handler (lib/route-params.ts). */
export const routeParams = { id: 'uuid' } as const satisfies RouteParams;

export const policy = routePolicy({
  POST: {
    class: 'content',
    item: { param: 'id', need: 'edit' },
  },
});

/**
 * Import a spreadsheet into this table (v2.1 P2): the workbook replaces the
 * current DRAFT whole — every sheet becomes a tab, and the user reviews +
 * commits once. Accepts a multipart `file` (.xlsx / .xls / .csv).
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const { id } = await ctx.params;

  const table = await getTable(user.id, id);
  if (!table) return apiError('not_found');
  // The import replaces the draft: the caller's edit first (pre-check
  // removal part 2), after the scoped read above (a table it does not read
  // is the 404 of none), before the upload is read or parsed.
  await assertItemRight(id, 'edit');

  const form = await req.formData().catch(() => null);
  const file = form?.get('file');
  if (!(file instanceof File)) {
    return apiError('bad_input', 'no file uploaded');
  }
  if (!/\.(xlsx|xls|csv)$/i.test(file.name)) {
    return apiError('bad_input', 'expected a .xlsx / .xls / .csv file');
  }

  const buf = Buffer.from(await file.arrayBuffer());
  const ext = file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase();
  let sheets;
  try {
    sheets = await parseSpreadsheetToGrid(buf, ext);
  } catch (err) {
    return apiError('bad_input', `parse failed: ${errorMessage(err)}`);
  }
  if (sheets.length === 0) {
    return apiError('bad_input', 'no tabular data found');
  }

  // One workbook per spreadsheet (v2.1 P2): every sheet becomes a TAB of this
  // table's draft — the user reviews the whole workbook and commits once. No
  // more sibling-table splitting.
  const tabs = sheets.map((sheet, i) => ({
    ...tableDocFromGrid(sheet),
    name: (sheet.name || `Sheet${i + 1}`).slice(0, 100),
  }));
  // `replace`: a parsed-file workbook is a deliberate whole-table
  // replacement — the clipped-grid truncation guard doesn't apply and the
  // ceiling is the import cap, not the 10k grid window (so re-importing into
  // a table over 10k rows works).
  // Over the import cap (TableTooLargeError) answers 400, an app table 409,
  // by the one table; a fault the opaque 500.
  const result = await saveTableDraft(user.id, id, { tabs }, { replace: true });
  if (!result) return apiError('not_found');

  return NextResponse.json({
    ok: true,
    sheets: sheets.length,
    tabs: tabs.map((t) => ({ name: t.name, columns: t.columns.length, rows: t.rows.length })),
  });
}
