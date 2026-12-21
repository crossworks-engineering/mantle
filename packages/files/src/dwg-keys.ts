/**
 * The file row's data keys that hold a drawing's image-check answers. Their own
 * module, with no imports, as the privacy strip (indexing.ts) and the base
 * readers need them and not the parser that `./dwg` brings.
 */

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
