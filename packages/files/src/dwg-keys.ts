/**
 * A drawing's data keys and the small pure rules on them. Their own module,
 * with no drawing reader import, as the privacy strip (indexing.ts), the base
 * readers and dwg-reindex need them and not the parser that `./dwg` brings
 * (Enterprise Edition code, switch `cad`).
 */
import { createHash } from 'node:crypto';

/** File node data key: the image check's answers (circuit_verify), sealed
 *  under the file's id (packages/tools/src/ee/cad/circuit-trace/checks-store.ts). */
export const DWG_ANSWERS_KEY = 'drawingChecks';
/** File node data key: the circuit_verify calls claimed on the drawing. */
export const DWG_VERIFY_RUNS_KEY = 'dwgVerifyRuns';

/** `data` without the image check's bookkeeping: a reader that hands `data`
 *  to a model leaves it out, as a drawing's answers can add 256 KB. Here and
 *  not in ./dwg, so a base reader does not load the drawing reader. */
export function withoutDwgAnswers<T extends object>(data: T): T {
  const {
    [DWG_ANSWERS_KEY]: _a,
    [DWG_VERIFY_RUNS_KEY]: _r,
    ...rest
  } = data as Record<string, unknown>;
  return rest as T;
}

/** The tab the image check used to add to a drawing's table. Nothing reads
 *  it as answers now (DWG_ANSWERS_KEY); dwg-reindex's table mode keeps a tab
 *  by this name through a rebuild, as it keeps any person's data, and its
 *  `--count` leaves it out. */
export const DWG_CHECKS_TAB = 'Checks';
/** Table node data key: the version an image-check commit made on a table
 *  that was unedited before it, so dwg-reindex does not count it an edit. */
export const DWG_CHECKED_VERSION_KEY = 'dwgCheckedVersion';
/** Table node data key: the table version the last dwg-reindex committed. */
export const DWG_REINDEXED_VERSION_KEY = 'dwgReindexedVersion';
/** Table node data key: the sha256 of the drawing bytes the table's tabs
 *  were built from (the import, then each dwg-reindex). The image check
 *  files its answers under this revision, and refuses a sheet whose file
 *  now holds other bytes (replaced in place) until it is re-indexed. */
export const DWG_SOURCE_SHA_KEY = 'sourceSha256';

/** The sha256 of a drawing's bytes, as DWG_SOURCE_SHA_KEY holds it. */
export function dwgSourceSha(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Whether a drawing's table was edited by someone since its import, its
 *  last re-index or its last image-check commit (neither of which is an
 *  edit): its version moved past all three. The one rule dwg-reindex and
 *  the image check's store both read. */
export function dwgTableEdited(t: {
  version: number;
  reindexedVersion: number | null;
  checkedVersion?: number | null;
}): boolean {
  return t.version > Math.max(t.reindexedVersion ?? 1, t.checkedVersion ?? 0);
}
