/**
 * Error hygiene for tool results.
 *
 * Two concerns live here, both about the string the MODEL ultimately reads:
 *
 *  1. TEACHING SHAPE — `notFound()` standardises the most common handler
 *     error so every miss tells the model how to recover (see the error
 *     style guide in packages/tools/CLAUDE.md: every ok:false answers
 *     "what do I do instead").
 *
 *  2. INJECTION HYGIENE — `sanitizeToolError()` strips instruction-framing
 *     from error text before it re-enters the conversation. Error strings
 *     can embed EXTERNAL content (dispatchHttp quotes the response body; a
 *     recipe step forwards an inner tool's error), and unlike successful
 *     results they historically bypassed the untrusted-content fence. A
 *     hostile endpoint must not be able to fake a fence boundary, a role
 *     tag, or a wall of junk via a crafted error body.
 */

import {
  codeOfStatus,
  domainErrorAnswer,
  errorMessage,
  faultText,
  isBusyShaped,
  isDatabaseError,
  isFault,
  isProviderHttpFailure,
  isRuntimeFault,
  mapAccessError,
  publicErrorMessage,
  publicProviderErrorMessage,
  stripFenceMarkers,
  type StepMeta,
} from '@mantle/std';

/** A failed tool reply with its code (@mantle/std error-codes.ts). */
export type ToolFailure = { ok: false; error: string; code: string };

export type NotFoundResult = { ok: false; error: string; code: 'not_found' };

/**
 * Standard teaching error for an id that resolved to nothing.
 *
 *   notFound('page', pageId, 'page_list / search_nodes')
 *   → "page 1a2b… not found — it may have been deleted or the id mistyped.
 *      Find the right id with page_list / search_nodes, then re-issue."
 */
export function notFound(kind: string, id: string | null, lookup: string): NotFoundResult {
  return {
    ok: false,
    code: 'not_found',
    error:
      `${id ? `${kind} ${id}` : kind} not found — it may have been deleted or the id mistyped. ` +
      `Find the right id with ${lookup}, then re-issue.`,
  };
}

/**
 * The reply of a tool for an error it caught, with its code (T15). `where`
 * names the tool in the log; `lead` goes before the text (a step name, "the
 * page was not created: ") and `tail` after it (what to do next); `step`
 * (the call's trace step) takes a provider failure's detail. By kind,
 * checked in this order:
 *
 *  - a provider's HTTP failure: `upstream`, its fixed sentence;
 *  - a refusal: its code; the gate's text, or the database's own words,
 *    which the surface maps per caller (tool-error-mask.ts);
 *  - a domain error: its row's text, the code of its status;
 *  - a database error, a runtime fault: `internal` (`busy` for a deadlock),
 *    the fixed public text (the detail is logged);
 *  - another write held the rows (BusyError): `busy`, its text;
 *  - a fault (a JavaScript bug, a failed file or network call): `internal`
 *    with a ref; the raw text goes to the log under that ref only;
 *  - anything else is an error our code threw on purpose: `failed`, its
 *    own text, which was written for the reader.
 *
 * A raw caught text never goes to the model unless our own code wrote it.
 */
export function toolError(
  err: unknown,
  where: string,
  lead = '',
  tail = '',
  step?: StepMeta,
): ToolFailure {
  const out = (code: string, text: string): ToolFailure => ({
    ok: false,
    code,
    error: `${lead}${text}${tail}`,
  });
  // Read once through errorMessage, as every catch did: the surface's
  // database watch (db-watch.ts) and the read-only sweep
  // (a5-read-tools-ro.db.test.ts) see each caught error there.
  const raw = errorMessage(err);
  // A provider's HTTP failure first: its fixed sentence, the detail logged
  // (a ProviderHttpError is a domain error too, which would skip the log).
  if (isProviderHttpFailure(err)) {
    return out('upstream', publicProviderErrorMessage(err, where, step));
  }
  const refusal = mapAccessError(err);
  // The database's refusal keeps its words: the surface maps them per
  // caller (tool-error-mask.ts; a hidden item is "not found" to a member).
  if (refusal) return out(refusal.code, refusal.kind === 'database' ? raw : refusal.toolText);
  const domain = domainErrorAnswer(err);
  if (domain) return out(codeOfStatus(domain.status), domain.toolText);
  if (isDatabaseError(err) || isRuntimeFault(err)) {
    return out(isBusyShaped(err) ? 'busy' : 'internal', publicErrorMessage(err, where));
  }
  // BusyError's own text is written for the reader (a pool wait says so).
  if (isBusyShaped(err)) return out('busy', raw);
  if (isFault(err)) return out('internal', faultText(err, where));
  return out('failed', raw);
}

/** Cap for a single error string reaching the model. Long enough for a recipe
 *  chain's context + an HTTP body excerpt; short enough that a hostile
 *  endpoint can't flood the turn through the error path. */
const MAX_ERROR_LEN = 2000;

/** Role/turn-framing tags a crafted error body could use to pose as
 *  conversation structure rather than data. Covers XML-style (`<system>`,
 *  `</assistant>`) and ChatML pipe-style (`<|im_start|>`). */
const ROLE_TAG_RE =
  /<\/?\s*(?:system|user|assistant|tool|human|function_call|system-reminder|im_start|im_end)\b[^>]*>|<\|im_(?:start|end)\|>/gi;

/** Square-bracket role markers. The tool-loop's OWN nudges use a `[system]`
 *  prefix on injected user messages, so an error body carrying `[system] …`
 *  is impersonating the runtime's voice — defang rather than delete, so the
 *  model still sees that the upstream SENT something marker-shaped. */
const BRACKET_MARKER_RE = /\[\s*(?:system|user|assistant|tool|developer)\s*\]/gi;

/**
 * Sanitise one tool-error string for model consumption: defang fence-marker
 * fakes, strip role tags / code-fence runs / CDATA framing, collapse the
 * length. Applied centrally by the tool-loop to every failed call's payload —
 * individual handlers keep writing plain descriptive errors and never need
 * to think about this.
 */
export function sanitizeToolError(msg: string): string {
  if (!msg) return msg;
  let s = msg;
  // The fence's own defang (@mantle/std): one marker pattern.
  s = stripFenceMarkers(s);
  s = s.replace(ROLE_TAG_RE, '');
  s = s.replace(BRACKET_MARKER_RE, '[external marker removed]');
  s = s.replace(/```+/g, '');
  s = s.replace(/<!\[CDATA\[|\]\]>/g, '');
  if (s.length > MAX_ERROR_LEN) s = `${s.slice(0, MAX_ERROR_LEN - 1)}…`;
  return s;
}
