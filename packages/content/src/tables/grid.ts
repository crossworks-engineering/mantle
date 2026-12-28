/**
 * Tables · the published grid as it is stored, for a screen that draws it:
 * the columns with their formats and options, the cells as values. A linked
 * box reads a shared table this way (docs/federation.md). Never a draft.
 */
import { queryRowsWindow } from '@mantle/tabledb';
import { tableSqlSurface } from '../table-storage';
import { getTable } from './read';

/** The most rows a page of the grid holds. */
const GRID_PAGE = 1000;

/** One page of one tab (`tab`: its id; the first one when it is not there).
 *  Null: no such table for this reader. */
export async function publishedGrid(
  ownerId: string,
  id: string,
  opts: { tab?: string; offset?: number; limit?: number } = {},
) {
  const table = await getTable(ownerId, id, {
    tabId: opts.tab,
    unknownTabIsFirst: true,
    publishedOnly: true,
  });
  if (!table) return null;
  const offset = Math.max(0, Math.floor(opts.offset ?? 0));
  const limit = Math.max(1, Math.min(Math.floor(opts.limit ?? GRID_PAGE), GRID_PAGE));
  let rows = table.data.rows.slice(offset, offset + limit);
  let total = table.data.rows.length;
  if (table.docClipped) {
    // Past the materialize window the document is a leading slice: the file
    // has them all.
    const surface = await tableSqlSurface(ownerId, id);
    const page =
      surface &&
      queryRowsWindow(surface.abs, {
        offset,
        limit,
        ...(table.tabId ? { tabId: table.tabId } : {}),
      });
    if (page) ({ rows, total } = page);
  }
  return {
    id: table.id,
    title: table.title,
    icon: table.icon,
    tags: table.tags,
    summary: table.summary,
    updated_at: table.updatedAt,
    tabs: table.tabs ?? [],
    tab_id: table.tabId ?? null,
    columns: table.data.columns,
    aggregates: table.data.aggregates ?? {},
    rows,
    total_rows: total,
  };
}
