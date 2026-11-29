/**
 * The one named change T15 makes to a recorded answer (the sweeps that hold
 * every cell to an earlier recording): a reply gains its error code
 * (`,"code":"not_found"`, @mantle/std error-codes.ts), or says "memory core"
 * where it said "brain" (docs/glossary.md). Anything else in the answer must
 * be as recorded.
 */
import { ERROR_CODES } from '@mantle/std';

/** An added code of the T15 table, never a route's own older code. */
const ADDED_CODE = new RegExp(`,"code":"(?:${Object.keys(ERROR_CODES).join('|')})"(?=[,}])`, 'g');

export const T15_CHANGE = 't15 (an error code added, or "memory core" for "brain")';

export function isT15Change(before: string, now: string): boolean {
  return before !== now && t15Back(before, now) === before;
}

/** `now` with the T15 change undone (an added code dropped, the old word
 *  back), for the sweep's other named kinds to read. */
export function t15Back(before: string, now: string): string {
  return now
    .replace(ADDED_CODE, (m) => (before.includes(m) ? m : ''))
    .replace(/memory-core/g, 'brain')
    .replace(/Memory cores/g, 'Brains')
    .replace(/memory cores/g, 'brains')
    .replace(/Memory core/g, 'Brain')
    .replace(/memory core/g, 'brain');
}
