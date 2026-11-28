/**
 * Pure parser + validators for the extractor's LLM response.
 *
 * Lives in its own module so vitest can exercise the parsing logic
 * without booting the rest of extractor.ts (DB, OpenRouter client,
 * embedder). All side-effect-free except for the `console.error` we
 * emit on a parse failure — distinct log line so silent prompt drift
 * shows up in journalctl.
 */

import { isCadExt } from '@mantle/files/slug';

export type ExtractedFact = {
  content: string;
  kind: 'factual' | 'episodic' | 'semantic' | 'preference';
  confidence: number;
  entities?: { name: string; kind: string }[];
  /** ISO date (YYYY-MM-DD) the event happened — episodic facts only, when the
   *  content states a specific date. Drives `valid_from` (and thus recency), so
   *  an episode from 2 years ago decays by when it HAPPENED, not when ingested. */
  occurredAt?: string;
};

/** Accept a strict YYYY-MM-DD (optionally with a time suffix we ignore) within a
 *  sane year range; reject relative/garbage dates. Returns the date string or
 *  undefined. */
export function parseOccurredAt(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const m = raw.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return undefined;
  const [iso, y, mo, d] = [m[0], +m[1]!, +m[2]!, +m[3]!];
  if (y < 1970 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return undefined;
  const dt = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`);
  return Number.isNaN(dt.getTime()) ? undefined : iso.slice(0, 10);
}

/**
 * A directed relationship between two entities the model found in the same
 * content — e.g. {subject:'Sarah', relation:'works_at', object:'Lister'}.
 * `relation` is a free-text lowercase verb phrase: the taxonomy is emergent,
 * not a fixed vocabulary (the agent names relations as it sees them). Endpoints
 * are entity NAMES; they're resolved to entity ids at write time, and a
 * relation whose endpoints don't resolve is dropped.
 */
export type ExtractedRelation = {
  subject: string;
  relation: string;
  object: string;
  confidence: number;
};

export type ExtractorOutput = {
  summary: string;
  facts: ExtractedFact[];
  entities: { name: string; kind: string }[];
  relations: ExtractedRelation[];
  /** True when no model ran (a table's unchanged summary was reused): an
   *  empty `facts` then says nothing about the document's facts. */
  reused?: boolean;
  /** Windows of a long text whose answer did not parse (extract/model.ts):
   *  their facts are not known, so the read retires none of the old ones. */
  partsFailed?: number;
};

const FACT_KINDS = new Set(['factual', 'episodic', 'semantic', 'preference']);

/** Drop any entity mention whose name/kind is missing or blank. Models
 *  occasionally emit `{name: undefined, kind: 'person'}` or empty
 *  strings, which would crash reconcileEntity downstream on .trim(). */
export function sanitiseFactEntities(f: ExtractedFact): ExtractedFact {
  // Normalise occurred_at (snake_case from the model) → occurredAt, episodic only.
  const rawDate = (f as Record<string, unknown>).occurred_at ?? f.occurredAt;
  const occurredAt = f.kind === 'episodic' ? parseOccurredAt(rawDate) : undefined;
  if (!Array.isArray(f.entities)) return { ...f, occurredAt };
  const clean = f.entities.filter(isValidEntity);
  return { ...f, entities: clean, occurredAt };
}

export function isValidFact(f: unknown): f is ExtractedFact {
  if (!f || typeof f !== 'object') return false;
  const o = f as Record<string, unknown>;
  return (
    typeof o.content === 'string' && o.content.trim().length > 0 && FACT_KINDS.has(String(o.kind))
  );
}

export function isValidEntity(e: unknown): e is { name: string; kind: string } {
  if (!e || typeof e !== 'object') return false;
  const o = e as Record<string, unknown>;
  return (
    typeof o.name === 'string' &&
    o.name.trim().length > 0 &&
    typeof o.kind === 'string' &&
    o.kind.trim().length > 0
  );
}

const RELATION_MAX_LEN = 60;

/**
 * Vacuous verbs that carry no relational meaning (or merely restate
 * `mentioned_in`). A relation that canonicalises to one of these is dropped —
 * "X is Y" / "X related_to Y" pollute the graph without adding a queryable edge.
 */
const VACUOUS_RELATIONS = new Set([
  'is',
  'are',
  'was',
  'were',
  'be',
  'has',
  'have',
  'related_to',
  'associated_with',
  'connected_to',
  'linked_to',
  'mentioned_with',
  'about',
  'of',
]);

/**
 * Canonical synonyms — collapse different verbs for the SAME relation to one
 * stable form, so `graph_path(relations: ['employed_by'])` doesn't miss the
 * `works_at` edges. Deliberately TIGHT: only verbs that are unambiguously the
 * same relation. Senses that genuinely differ (e.g. `provides` a product vs
 * `provides_services_to`) are left distinct — over-merging loses meaning. The
 * taxonomy stays emergent; this only de-duplicates obvious synonyms.
 */
const RELATION_SYNONYMS: Record<string, string> = {
  // employment (X employed_by Y)
  works_at: 'employed_by',
  works_for: 'employed_by',
  employed_at: 'employed_by',
  employee_of: 'employed_by',
  receives_salary_from: 'employed_by',
  salaried_by: 'employed_by',
  // banking (X banks_with Y) — observed drift in stage-1 backfill
  holds_account_at: 'banks_with',
  maintains_account_at: 'banks_with',
  account_at: 'banks_with',
  banks_at: 'banks_with',
  // family / place / ownership
  spouse_of: 'married_to',
  located_at: 'located_in',
  based_in: 'located_in',
  owner_of: 'owns',
  founded: 'founder_of',
};

/** Canonicalise a snake_cased verb: '' if vacuous (caller drops it), else the
 *  synonym's canonical form, else the verb unchanged. Pure + exported for test. */
export function canonicaliseRelation(verb: string): string {
  if (VACUOUS_RELATIONS.has(verb)) return '';
  return RELATION_SYNONYMS[verb] ?? verb;
}

/** A relation is usable iff subject, relation, and object are all non-empty
 *  strings and subject !== object (no self-loops). */
export function isValidRelation(r: unknown): r is ExtractedRelation {
  if (!r || typeof r !== 'object') return false;
  const o = r as Record<string, unknown>;
  return (
    typeof o.subject === 'string' &&
    o.subject.trim().length > 0 &&
    typeof o.relation === 'string' &&
    o.relation.trim().length > 0 &&
    typeof o.object === 'string' &&
    o.object.trim().length > 0 &&
    o.subject.trim().toLowerCase() !== o.object.trim().toLowerCase()
  );
}

/** Normalise a parsed relation: trim endpoints, lowercase + snake_case the
 *  relation verb to a stable form, clamp confidence to [0,1] (default 0.8). */
export function sanitiseRelation(r: ExtractedRelation): ExtractedRelation {
  const relation = r.relation
    .trim()
    .toLowerCase()
    // any run of non-alphanumerics (spaces, hyphens, punctuation) → one "_"
    .replace(/[^a-z0-9]+/g, '_')
    // drop leading/trailing underscores left by edge punctuation
    .replace(/^_+|_+$/g, '')
    .slice(0, RELATION_MAX_LEN);
  // Collapse synonyms / drop vacuous verbs so the graph has a stable, queryable
  // vocabulary. canonicaliseRelation returns '' for vacuous verbs; the
  // parseExtractorOutput filter then drops the relation entirely.
  const canonical = canonicaliseRelation(relation);
  const confidence =
    typeof r.confidence === 'number' && Number.isFinite(r.confidence)
      ? Math.min(1, Math.max(0, r.confidence))
      : 0.8;
  return { subject: r.subject.trim(), relation: canonical, object: r.object.trim(), confidence };
}

/**
 * Extract the first balanced top-level JSON object from a string,
 * ignoring braces inside string literals. Returns the `{…}` substring
 * or null if no complete object is found.
 *
 * Why: smaller models (Haiku on a long document) often emit a valid
 * object then append explanatory prose, a second fenced block, or a
 * stray closing ``` — which makes a whole-string JSON.parse throw
 * "Unexpected non-whitespace character after JSON". Scanning to the
 * matching brace recovers the object the model actually produced. A
 * genuinely truncated response (unbalanced) still returns null and
 * falls through to the empty result.
 */
export function extractFirstJsonObject(text: string): string | null {
  const start = text.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null; // unbalanced — truncated mid-object
}

/** A JSON object: not null, not a list (the extractor's reply is one). */
const isJsonObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The extractor reply's JSON object, as parseExtractorOutput reads it
 *  (undefined: none, or JSON that is no object: null, a list, a number or
 *  a string), and the reply with its fences cut. */
function extractorJsonOf(raw: string): {
  cleaned: string;
  parsed: Record<string, unknown> | undefined;
} {
  // Strip ```json fences if a model adds them.
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  try {
    const parsed: unknown = JSON.parse(cleaned);
    return { cleaned, parsed: isJsonObject(parsed) ? parsed : undefined };
  } catch {
    // Fast path failed — most often the model appended prose or a stray
    // fence after a complete object. Recover the first balanced {…}.
    const candidate = extractFirstJsonObject(cleaned);
    if (candidate) {
      try {
        const parsed: unknown = JSON.parse(candidate);
        return { cleaned, parsed: isJsonObject(parsed) ? parsed : undefined };
      } catch {
        /* no JSON */
      }
    }
    return { cleaned, parsed: undefined };
  }
}

/** Whether an extractor reply parses to a JSON object (the answer cache
 *  marks only such a reply accepted: one that does not is taken only by a
 *  wait's try again). */
export function extractorReplyIsJson(raw: string): boolean {
  return extractorJsonOf(raw).parsed !== undefined;
}

/**
 * Parse the extractor LLM response with sanity defaults. Distinct log
 * lines for "the model returned bad JSON" vs "the model returned valid
 * JSON but no facts" — used to look identical, which made silent
 * prompt drift impossible to spot.
 *
 * The optional `context` is passed to the error log so an operator can
 * grep for "[extractor] LLM returned non-JSON" and find which node /
 * model caused the failure.
 */
export function parseExtractorOutput(
  raw: string,
  context?: { nodeId?: string; model?: string },
): ExtractorOutput {
  const { cleaned, parsed } = extractorJsonOf(raw);
  if (parsed === undefined) {
    console.error('[extractor] LLM returned non-JSON; producing empty result', {
      nodeId: context?.nodeId,
      model: context?.model,
      preview: cleaned.slice(0, 200),
    });
    return { summary: '', facts: [], entities: [], relations: [] };
  }
  const obj = parsed as Partial<ExtractorOutput>;
  return {
    summary: typeof obj.summary === 'string' ? obj.summary.trim() : '',
    facts: Array.isArray(obj.facts) ? obj.facts.filter(isValidFact).map(sanitiseFactEntities) : [],
    entities: Array.isArray(obj.entities) ? obj.entities.filter(isValidEntity) : [],
    relations: Array.isArray(obj.relations)
      ? obj.relations
          .filter(isValidRelation)
          .map(sanitiseRelation)
          // a verb that sanitised down to empty (all punctuation) is unusable
          .filter((r) => r.relation.length > 0)
      : [],
  };
}

/**
 * The hollow-filename-body predicate — THE guard behind the "false success"
 * defect. readNodeBodyRaw falls back to the node TITLE for any file no parser
 * handles; before this predicate existed, the only downstream gate was a
 * ≥20-char length check, so a file with a descriptive name
 * ("standup-recording-2026-08-20.mp4") indexed its own filename as if it were
 * the document, and the trace said success. Pure + exported so the decision is
 * unit-testable without the DB: true means "this body is just the filename and
 * no parser could ever have produced more — record an honest terminal skip".
 *
 * Deliberately narrow: routed formats (pdf/docx/…) are excluded even when the
 * body equals the title, because for THOSE a title-body means a parse failure
 * with its own recovery paths (OCR, passwords) handled elsewhere. Images are
 * excluded because the vision path owns them and records its own skip.
 *
 * The `dwf` route is the exception among routed formats: it has NO recovery
 * path (no OCR tier, no Tika fallback), and its parser returns '' by design
 * for a container with no 2D sheets — a 3D eModel, or a renamed DWFx that
 * fails the sniff. For those a title-body means "nothing was extracted", the
 * same situation as an unrouted file, so it takes the same honest skip
 * instead of indexing its own filename as the document.
 */
export function isHollowFilenameBody(opts: {
  mime: string;
  parserRoute: string;
  rawBody: string;
  title: string;
}): boolean {
  // The CAD routes (dwg, dxf, dgn) join dwf in the carve-out: each returns ''
  // on a sniff miss (a renamed DWFx, a mislabelled non-DWG/DXF/DGN) instead of parsing
  // junk. Checked BEFORE the image-mime exemption: uploaders send
  // `image/vnd.dwg` / `image/vnd.dxf` for these, and a client-supplied mime
  // must not shield a routed CAD sniff-miss from its honest skip (extension
  // routing wins over claimed mime throughout).
  // The legacy sheets too: a .xls/.xlsb anydoc cannot convert reads as ''
  // (legacy-sheet.ts), and the filename must not index as the workbook.
  if (isSniffedRoute(opts.parserRoute)) {
    return opts.rawBody.trim() === opts.title.trim();
  }
  if (opts.parserRoute !== 'none') return false;
  if (opts.mime.startsWith('image/')) return false;
  return opts.rawBody.trim() === opts.title.trim();
}

/**
 * The routes whose reader sniffs its own bytes and gives '' for bytes that
 * are not its format: DWF, DWFx, DWG, DXF, DGN and the legacy sheets. For these an
 * empty read means "not this format" (the `no_parser` skip), so a reader
 * that FAILED on bytes of its format is no sniff miss: the extractor throws
 * its verdict and records `document_unreadable` (failed, with the parser's
 * code), as for every reader but a PDF's first verdict, so this guard sees
 * an empty read of these routes only for a real sniff miss.
 */
export function isSniffedRoute(parserRoute: string): boolean {
  return (
    parserRoute === 'dwf' ||
    parserRoute === 'dwfx' ||
    isCadExt(parserRoute) ||
    parserRoute === 'legacy-sheet'
  );
}
