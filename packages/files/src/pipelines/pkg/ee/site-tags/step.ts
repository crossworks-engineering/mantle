/**
 * The step of `site-tags`, an `after` pipeline: the rows of the `Texts` tab
 * of a drawing's database, then the rows of `Sheet list` when a sheet read
 * made one, to the tab `Site tags` (./site-tags.ts). One step,
 * one write call, with the warnings. It runs in the parser job
 * `pipelineRun`, and it never gets the file: its body is the tabs of the
 * shape `texts-v1` (../../tabs-body.ts), which the core writes from the
 * database with the row cap and the cell cap (afterBodyOf). The core adds
 * the warning of the row cap itself.
 *
 * A row comes in the order of the shape's columns (Text, Page, Layer, X,
 * Y, Region), a missing column as null, and is read by name, as the read in
 * the core gave it before the move.
 */
import { FILE_TABS_WRITE, type PipelineStep } from '../../../contract';
import { SHAPES } from '../../../shapes';
import { siteProfileOf, siteTagsBuilder, type SheetListRow, type TextRow } from './site-tags';

const tabOf = (name: string) => SHAPES['texts-v1'].tabs.find((t) => t.name === name)!;
const TEXTS = tabOf('Texts');
const LIST = tabOf('Sheet list');
const named = (columns: readonly string[], row: readonly unknown[]) =>
  Object.fromEntries(columns.map((c, i) => [c, row[i] ?? null]));

export const step: PipelineStep = async (req, job) => {
  const tags = siteTagsBuilder(siteProfileOf(req.options));
  for await (const row of job.tabRows(TEXTS.name)) {
    if (!tags.add(named(TEXTS.columns, row) as TextRow)) break;
  }
  for await (const row of job.tabRows(LIST.name)) {
    if (!tags.addListed(named(LIST.columns, row) as SheetListRow)) break;
  }
  const { sheet, warnings } = tags.done();
  return {
    status: 'ok',
    calls: [{ call: 'tool', tool: FILE_TABS_WRITE, input: { tabs: [sheet] } }],
    warnings,
  };
};
