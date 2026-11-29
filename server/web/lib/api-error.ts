/**
 * The error reply of a route, with its code (T15): `{ error, code }` at the
 * code's status (@mantle/std error-codes.ts). The text defaults to the
 * code's own ('not found', 'invalid input'), the words the routes sent
 * before codes; a route passes its own when it says more.
 *
 *   return apiError('not_found');
 *   return apiError('bad_input', firstIssue(parsed.error));
 *
 * A thrown error still goes to the one answer (server/app-error.ts); this
 * is for the replies a route sends itself.
 */
import { ERROR_CODES, errorBody, type ErrorCode } from '@mantle/std';
import { NextResponse } from '@/server/http-compat';

export function apiError(code: ErrorCode, text?: string, status?: number) {
  return NextResponse.json(errorBody(code, text), { status: status ?? ERROR_CODES[code].status });
}
