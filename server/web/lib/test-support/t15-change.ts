/**
 * The one named change T15 makes to a recorded answer (the sweeps that hold
 * every cell to an earlier recording): a reply gains its error code
 * (`,"code":"not_found"`, @mantle/std error-codes.ts), or says "memory core"
 * where it said "brain" (docs/glossary.md). Anything else in the answer must
 * be as recorded.
 */
export const T15_CHANGE = 't15 (an error code added, or "memory core" for "brain")';

export function isT15Change(before: string, now: string): boolean {
  if (before === now) return false;
  const back = now
    .replace(/,"code":"[a-z_]+"(?=[,}])/g, (m) => (before.includes(m) ? m : ''))
    .replace(/memory-core/g, 'brain')
    .replace(/Memory cores/g, 'Brains')
    .replace(/memory cores/g, 'brains')
    .replace(/Memory core/g, 'Brain')
    .replace(/memory core/g, 'brain');
  return back === before;
}
