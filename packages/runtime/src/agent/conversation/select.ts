/**
 * The pure half of loadConversationContext: everything it decides ONCE the rows
 * are in hand.
 *
 * These transforms carry the retrieval judgement — the 0.85 fact mismatch
 * guard, the 0.6 salience-adjusted content cutoff, the chunk cutoff, which
 * entities become graph anchors, what the /debug/context snapshot shows as sent
 * versus dropped, how a superseded hit is re-pointed or dropped, and how a
 * history row is rebuilt with its media and tool-record read-backs.
 *
 * They lived inline in a 544-line function that made a dozen SQL calls, so none
 * of them had a test: reaching any one meant standing up a database. They are
 * pure functions over rows now, and select.test.ts covers them directly.
 *
 * Bodies moved verbatim (dedented). The names the bodies use are preserved as
 * the local declarations and parameters here, so the code inside is unchanged.
 */

import type { SnapshotItem } from '@mantle/client-types';
import type {
  ChunkContextHit,
  ContentHit,
  CorpusMapEntry,
  Digest,
  FactSnippet,
  HistoryTurn,
} from '../messages';
import { formatMediaRecordSuffix, formatToolRecordSuffix } from './format';

/** Snapshot text is snipped and near-miss lists capped so a snapshot stays well
 *  under the tracing layer's 64KB truncation ceiling. */
export const SNAP_SNIP = 240;
export const SNAP_DROPPED_CAP = 5;
export const snip = (s: string | null | undefined, n = SNAP_SNIP): string => {
  const t = (s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
export const round3 = (n: number | null | undefined): number | null =>
  typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 1000) / 1000 : null;

/** Entity-anchored expansion: how many of the top facts' entities to expand. */
export const RELATION_ANCHOR_LIMIT = 5;

/** Cosine cutoff for a section-level passage to be worth its tokens. */
export const CHUNK_CUTOFF = 0.65;

/** How many of the top facts' source notes get a passage (promotePassages). */
export const FACT_PASSAGES = 3;

/** A promoted passage must still be this close to the question. Looser than
 *  CHUNK_CUTOFF: the note is already vouched for by a matching fact, and a
 *  2.7k-char chunk sits further from a short question than the one sentence
 *  inside it that answers. Not open: it keeps a small-talk turn, whose facts
 *  match only loosely, from pulling in whole passages. */
export const PROMOTED_PASSAGE_CUTOFF = 0.75;

export type FactRow = {
  /** The fact's id (decision trace key). */
  id?: string;
  content: string;
  kind: string;
  entityId: string | null;
  entityName: string | null;
  /** The node the fact was extracted from (a Journal entry, a page, …). */
  sourceNodeId?: string | null;
  dist: number | null;
  /** The distance the row was ranked by (cosine + kind-aware age penalty). */
  rankDist?: number | null;
};

export type ContentRow = {
  nodeId: string;
  title: string;
  type: string;
  data: unknown;
  supersededBy: string | null;
  /** Salience-adjusted distance: the 0.6 cutoff applies to this. */
  dist: number | null;
  /** Raw cosine distance (decision trace). */
  rawDist?: number | null;
  /** The distance the row was ranked by (salience + mild recency). */
  rankDist?: number | null;
};

export type ChunkSearchHit = {
  /** The search arms' 1-based ranks (searchChunksExplained); `kr` set =
   *  the keyword arm found it. */
  arms?: { vr?: number; kr?: number; rescued?: boolean };
  nodeId: string;
  nodeTitle: string;
  nodeType: string;
  nodeSupersededBy?: string | null;
  ordinal?: number;
  headingPath: string | null;
  text: string;
  distance: number;
};

export type CorpusRow = {
  id: string;
  type: string;
  title: string;
  path: string | null;
  data: unknown;
};

export type HistoryRow = {
  direction: string;
  text: string;
  data: unknown;
  attachments: unknown;
};

/** Facts admitted this turn, the snapshot split, and the graph anchors. */
export function selectFacts(rows: FactRow[]): {
  facts: FactSnippet[];
  sent: SnapshotItem[];
  dropped: SnapshotItem[];
  anchorEntityIds: string[];
} {
  const factRows = rows
    // Mismatch guard: if the query vector and stored fact vectors live in
    // different embedding-model spaces, cosine distances cluster near 1.0.
    // Drop those so a mismatch degrades to "no facts" (visible) rather than
    // surfacing garbage-space rows. Loose by design (0.85) — legitimate facts
    // still pass even when only loosely related.
    .filter((r) => (r.dist ?? 1) < 0.85)
    .map((r) => ({
      content: r.content,
      kind: r.kind as string,
      entityName: r.entityName,
      sourceNodeId: r.sourceNodeId ?? null,
    }));
  const toSnapItem = (r: (typeof rows)[number]): SnapshotItem => ({
    text: snip(r.content),
    dist: round3(r.dist),
    kind: r.kind as string,
    entity: r.entityName,
  });
  const factsSentSnap = rows.filter((r) => (r.dist ?? 1) < 0.85).map(toSnapItem);
  const factsDroppedSnap = rows
    .filter((r) => (r.dist ?? 1) >= 0.85)
    .slice(0, SNAP_DROPPED_CAP)
    .map(toSnapItem);
  // Anchor entities = the entities of the top matching facts (rank order,
  // distinct), the seeds for graph expansion below.
  const ranked: string[] = [];
  for (const r of rows) {
    if ((r.dist ?? 1) >= 0.85 || !r.entityId) continue;
    if (!ranked.includes(r.entityId)) ranked.push(r.entityId);
    if (ranked.length >= RELATION_ANCHOR_LIMIT) break;
  }
  const anchorEntityIds = ranked;

  return { facts: factRows, sent: factsSentSnap, dropped: factsDroppedSnap, anchorEntityIds };
}

/** Preferences ride in every turn's prefix; prepend the ones the vector search
 *  did not already return. */
export function mergePreferences(
  factRows: FactSnippet[],
  factsSentSnap: SnapshotItem[],
  prefRows: Array<{
    content: string;
    kind: string;
    entityName: string | null;
    sourceNodeId?: string | null;
  }>,
): { facts: FactSnippet[]; sent: SnapshotItem[] } {
  const seen = new Set(factRows.map((f) => f.content));
  const prefs = prefRows
    .filter((p) => !seen.has(p.content))
    .map((p) => ({
      content: p.content,
      kind: p.kind as string,
      entityName: p.entityName,
      sourceNodeId: p.sourceNodeId ?? null,
    }));
  if (prefs.length) {
    factRows = [...prefs, ...factRows];
    factsSentSnap = [
      ...prefs.map((p) => ({
        text: snip(p.content),
        dist: null, // always-injected, not vector-ranked
        kind: p.kind,
        entity: p.entityName,
      })),
      ...factsSentSnap,
    ];
  }

  return { facts: factRows, sent: factsSentSnap };
}

/** Content hits past the salience-adjusted cutoff, plus the snapshot split. */
export function selectContentHits(rows: ContentRow[]): {
  hits: ContentHit[];
  sent: SnapshotItem[];
  dropped: SnapshotItem[];
} {
  const contentHits = rows
    .filter((r) => (r.dist ?? 1) < 0.6) // salience-adjusted cutoff — drop non-matches + demoted bulk
    .map((r) => {
      const data = (r.data ?? {}) as Record<string, unknown>;
      // `mime_type` is the stored key (snake), not `mimeType`. An extracted
      // document image lands here as a plain `file` node, so the mime is the
      // only thing that says "this hit is a picture, and showing it is a
      // possible answer" — see ContentHit.inlineRef for why the finished
      // marker travels with it.
      const mime = typeof data.mime_type === 'string' ? data.mime_type : '';
      const isImage = mime.startsWith('image/');
      return {
        nodeId: r.nodeId,
        title: r.title,
        type: r.type as string,
        summary: typeof data.summary === 'string' ? data.summary : null,
        ...(isImage ? { inlineRef: `![${r.title}](media:${r.nodeId})` } : {}),
        ...(r.supersededBy ? { supersededBy: { id: r.supersededBy, title: '' } } : {}),
      };
    });
  const toSnapItem = (r: (typeof rows)[number]): SnapshotItem => {
    const data = (r.data ?? {}) as Record<string, unknown>;
    return {
      text: snip(typeof data.summary === 'string' ? data.summary : ''),
      dist: round3(r.dist),
      kind: r.type as string,
      nodeId: r.nodeId,
      title: r.title,
    };
  };
  const contentSentSnap = rows.filter((r) => (r.dist ?? 1) < 0.6).map(toSnapItem);
  const contentDroppedSnap = rows
    .filter((r) => (r.dist ?? 1) >= 0.6)
    .slice(0, SNAP_DROPPED_CAP)
    .map(toSnapItem);

  return { hits: contentHits, sent: contentSentSnap, dropped: contentDroppedSnap };
}

/**
 * The T2 rule for passages the keyword arm found (a rare literal: a code, a
 * reference, a coined word). The 0.65 cosine cutoff is corpus-blind, and a
 * literal match that embeds poorly sits past it: the keyword arm (and the
 * rescue floor) found it, then the cutoff threw it away (docs/recall-eval.md,
 * "eval:route"). Gated by `eval:route` before it became the default.
 *  - `off`: the cutoff applies to every passage.
 *  - `exempt`: a keyword-found passage skips the cosine cutoff; the order
 *    and the chunk_limit cut are unchanged.
 *  - `slots`: `exempt`, plus up to KEYWORD_SLOTS keyword-found passages past
 *    the cut take the tail of it from the weakest other passages.
 */
export type KeywordPassageRule = 'off' | 'exempt' | 'slots';
export const KEYWORD_PASSAGE_RULE: KeywordPassageRule = 'exempt';
export const KEYWORD_SLOTS = 2;

/** How selectChunkHits treats keyword-found passages: the rule, and how to
 *  tell one (the search's per-hit keyword rank). */
export type KeywordPassages = {
  rule: KeywordPassageRule;
  isKeyword: (h: ChunkSearchHit) => boolean;
};

/** The rule as the responder runs it: a passage with a keyword-arm rank is
 *  keyword-found. */
export const keywordPassages = (
  rule: KeywordPassageRule = KEYWORD_PASSAGE_RULE,
): KeywordPassages => ({
  rule,
  isKeyword: (h) => h.arms?.kr !== undefined,
});

/** A passage's decision-trace key. */
export const chunkTraceKey = (h: { nodeId: string; ordinal?: number }): string =>
  `${h.nodeId}:${h.ordinal ?? ''}`;

/**
 * The budget cut before promotion (pure): telegram turns are filtered,
 * passages at or past CHUNK_CUTOFF too (unless the keyword rule exempts
 * them), the first `chunkLimit` of the rest are the cut, and under `slots`
 * keyword passages past the cut take its tail. `why` names each pool
 * passage's reason: a drop code, or for a kept passage the rule that kept it.
 */
function cutChunks(
  hits: readonly ChunkSearchHit[],
  chunkLimit: number,
  keyword?: KeywordPassages,
): { cut: ChunkSearchHit[]; why: Map<string, string> } {
  const why = new Map<string, string>();
  const rule = keyword?.rule ?? 'off';
  const isKw = (h: ChunkSearchHit) => rule !== 'off' && keyword!.isKeyword(h);
  const passed: ChunkSearchHit[] = [];
  for (const h of hits) {
    const key = chunkTraceKey(h);
    if (why.has(key)) continue;
    if (h.nodeType === 'telegram_message') why.set(key, `type:${h.nodeType}`);
    else if (h.distance >= CHUNK_CUTOFF && !isKw(h)) why.set(key, `cut:${CHUNK_CUTOFF}`);
    else passed.push(h);
  }
  let cut = passed.slice(0, chunkLimit);
  if (rule === 'slots') {
    const late = passed
      .slice(chunkLimit)
      .filter(isKw)
      .slice(0, Math.min(KEYWORD_SLOTS, chunkLimit));
    if (late.length > 0) {
      // Give up the weakest non-keyword passages at the tail, never a
      // keyword one: the head order stays as search ranked it.
      const out = new Set<ChunkSearchHit>();
      for (let i = cut.length - 1; i >= 0 && out.size < late.length; i--) {
        if (!isKw(cut[i]!)) out.add(cut[i]!);
      }
      const room = Math.max(0, chunkLimit - (cut.length - out.size));
      const take = late.slice(0, room);
      for (const h of out) why.set(chunkTraceKey(h), 'room:keyword');
      for (const h of take) why.set(chunkTraceKey(h), 'slot:keyword');
      cut = [...cut.filter((h) => !out.has(h)), ...take];
    }
  }
  const inCut = new Set(cut);
  for (const h of passed) {
    const key = chunkTraceKey(h);
    if (why.has(key)) continue;
    if (!inCut.has(h)) why.set(key, `limit:${chunkLimit}`);
    else if (h.distance >= CHUNK_CUTOFF) why.set(key, 'exempt:keyword');
  }
  return { cut, why };
}

/**
 * The content hits that reach the prompt: best first, at most `limit`, and
 * none of an item that a passage already brings. Such a hit adds only the
 * item's summary beside its own text, and it took a place that another item
 * could hold. On the plant set every content hit of "what do we have on the
 * P-101 pumps" was a datasheet that a passage also held, so the 13 places
 * named 9 items. An image keeps its hit: only the hit carries the marker
 * that shows it. The caller asks the search for `limit` more hits
 * than it keeps, so the places left go to the next items. Pure.
 */
export function distinctFromPassages<T extends { nodeId: string; inlineRef?: string }>(
  hits: readonly T[],
  passageNodeIds: ReadonlySet<string>,
  limit: number,
): { kept: T[]; dropped: { hit: T; why: string }[] } {
  const kept: T[] = [];
  const dropped: { hit: T; why: string }[] = [];
  for (const hit of hits) {
    // An image's hit carries the marker that shows it, which no passage has.
    if (passageNodeIds.has(hit.nodeId) && !hit.inlineRef) {
      dropped.push({ hit, why: 'dup:passage' });
    } else if (kept.length >= limit) dropped.push({ hit, why: `limit:${limit}` });
    else kept.push(hit);
  }
  return { kept, dropped };
}

/** Section-level passages worth their tokens, plus the snapshot split.
 *  `promote` (see promotePassages) gives trusted notes their text inside the
 *  same chunk_limit; `keyword` applies the T2 rule (KeywordPassageRule). */
export function selectChunkHits(
  hits: ChunkSearchHit[],
  chunkLimit: number,
  promote?: {
    sources: ReadonlyArray<{ nodeIds: readonly string[]; max: number }>;
    best: readonly ChunkSearchHit[];
  },
  keyword?: KeywordPassages,
): { hits: ChunkContextHit[]; sent: SnapshotItem[]; dropped: SnapshotItem[] } {
  const { cut } = cutChunks(hits, chunkLimit, keyword);
  const selected = promote ? promotePassages(cut, promote.sources, promote.best, chunkLimit) : cut;
  const chunkHits = selected.map((h) => ({
    nodeId: h.nodeId,
    title: h.nodeTitle,
    heading: h.headingPath,
    text: h.text,
    ...(h.ordinal !== undefined ? { ordinal: h.ordinal } : {}),
    ...(h.nodeSupersededBy ? { supersededBy: { id: h.nodeSupersededBy, title: '' } } : {}),
  }));
  const toSnapItem = (h: (typeof hits)[number]): SnapshotItem => ({
    text: snip(h.text),
    dist: round3(h.distance),
    nodeId: h.nodeId,
    title: h.nodeTitle,
    heading: h.headingPath,
  });
  const chunkSentSnap = selected.map(toSnapItem);
  const chunkDroppedSnap = hits
    .filter((h) => !selected.includes(h))
    .slice(0, SNAP_DROPPED_CAP)
    .map(toSnapItem);

  return { hits: chunkHits, sent: chunkSentSnap, dropped: chunkDroppedSnap };
}

/**
 * Why each passage in the pool did or did not reach the prompt (decision
 * trace). Runs the same cut as selectChunkHits (cutChunks); promotePassages
 * may then give a cut passage's slot to a fact's source note (`room:promote`).
 * `selected` is what selectChunkHits returned. `kept` holds the reason a kept
 * passage needed a rule (`exempt:keyword`, `slot:keyword`). Pure.
 */
export function explainChunkSelection(
  pool: readonly ChunkSearchHit[],
  chunkLimit: number,
  selected: ReadonlyArray<{ nodeId: string; ordinal?: number }>,
  keyword?: KeywordPassages,
): { dropped: Map<string, string>; kept: Map<string, string>; promoted: Set<string> } {
  const chosen = new Set(selected.map(chunkTraceKey));
  const { cut, why } = cutChunks(pool, chunkLimit, keyword);
  const cutKeys = new Set(cut.map(chunkTraceKey));
  const dropped = new Map<string, string>();
  const kept = new Map<string, string>();
  for (const h of pool) {
    const key = chunkTraceKey(h);
    if (dropped.has(key) || kept.has(key)) continue;
    const reason = why.get(key);
    if (chosen.has(key)) {
      if (reason === 'exempt:keyword' || reason === 'slot:keyword') kept.set(key, reason);
    } else {
      dropped.set(key, cutKeys.has(key) ? 'room:promote' : (reason ?? `limit:${chunkLimit}`));
    }
  }
  const promoted = new Set([...chosen].filter((k) => !cutKeys.has(k)));
  return { dropped, kept, promoted };
}

/**
 * Give the notes retrieval already trusts their text. `sources` lists node
 * ids best first, each with its own cap (the notes the top facts came from);
 * for each such node with no passage in `selected`, its closest passage
 * (`best`, one per node) joins the cut if it clears PROMOTED_PASSAGE_CUTOFF.
 * The budget holds: free slots go first, then the weakest selected passages
 * make room.
 *
 * Why: a fact is one sentence and matches a question far better than a
 * 2.7k-char passage does, so the facts point at the right notes when the
 * passages do not. LoCoMo at the lean budget: 71 of 1,540 questions got no
 * passage at all and 430 fewer than 8 (the 0.65 cutoff), while the facts
 * named the note holding the answer; giving the top 3 facts' notes a passage
 * raised evidence reach from 77.5% to 84.3% (multi-hop 43% to 56%).
 */
export function promotePassages(
  selected: readonly ChunkSearchHit[],
  sources: ReadonlyArray<{ nodeIds: readonly string[]; max: number }>,
  best: readonly ChunkSearchHit[],
  limit: number,
  cutoff = PROMOTED_PASSAGE_CUTOFF,
): ChunkSearchHit[] {
  const have = new Set(selected.map((h) => h.nodeId));
  const byNode = new Map(best.map((b) => [b.nodeId, b]));
  const promoted: ChunkSearchHit[] = [];
  for (const src of sources) {
    let taken = 0;
    for (const id of src.nodeIds) {
      if (taken >= src.max || promoted.length >= limit) break;
      const b = byNode.get(id);
      if (!b || have.has(id) || b.distance >= cutoff || b.nodeType === 'telegram_message') continue;
      have.add(id);
      promoted.push(b);
      taken++;
    }
  }
  const keep = Math.max(0, Math.min(selected.length, limit - promoted.length));
  return [...selected.slice(0, keep), ...promoted];
}

/** Node ids of hits that point at a superseded node, so one batched query can
 *  resolve them all. Empty means no query at all. */
export function staleNodeIds(contentHits: ContentHit[], chunkHits: ChunkContextHit[]): string[] {
  const staleIds = [
    ...contentHits.filter((h) => h.supersededBy).map((h) => h.nodeId),
    ...chunkHits.filter((h) => h.supersededBy).map((h) => h.nodeId),
  ];
  return staleIds;
}

/** Re-point a superseded hit at its living successor. A dangling edge (the
 *  successor was deleted) DROPS the annotation rather than pointing the model
 *  at a ghost. */
export function patchSuperseded<
  T extends { nodeId: string; supersededBy?: { id: string; title: string } },
>(hits: T[], successors: Map<string, { id: string; title: string }>): T[] {
  const patch = <T extends { nodeId: string; supersededBy?: { id: string; title: string } }>(
    h: T,
  ): T => {
    if (!h.supersededBy) return h;
    const succ = successors.get(h.nodeId);
    // A dangling edge (successor deleted) drops the annotation rather
    // than pointing the model at a ghost.
    return succ
      ? { ...h, supersededBy: { id: succ.id, title: succ.title } }
      : { ...h, supersededBy: undefined };
  };
  return hits.map(patch);
}

/** The "what exists" map, capped. `rows` is fetched with limit+1 so one extra
 *  row is what proves truncation. */
export function buildCorpusMap(
  rows: CorpusRow[],
  corpusMapLimit: number,
): { entries: CorpusMapEntry[]; truncated: boolean } {
  const truncated = rows.length > corpusMapLimit;
  const corpusMap = {
    entries: rows.slice(0, corpusMapLimit).map((r) => {
      const data = (r.data ?? {}) as Record<string, unknown>;
      const wantSummary = r.type === 'page' || r.type === 'table';
      return {
        nodeId: r.id,
        type: r.type as string,
        title: r.title,
        branch: String(r.path ?? '').split('.')[0] || 'content',
        summary: wantSummary && typeof data.summary === 'string' ? (data.summary as string) : null,
        // Tables carry a one-line schema digest (tab names + shape + leading
        // columns, written by the extractor) so the model knows what's
        // queryable via table_schema/table_sql without a tool call.
        schema:
          r.type === 'table' && typeof data.schemaDigest === 'string'
            ? (data.schemaDigest as string)
            : null,
      };
    }),
    truncated,
  };

  return corpusMap;
}

/** Digest notes, oldest first, dropping any with no summary text. */
export function buildDigests(digestRows: Array<{ data: unknown }>): Digest[] {
  const digests: Digest[] = digestRows
    .reverse()
    .map((d) => {
      const data = d.data as Record<string, unknown>;
      const topic = typeof data.topic === 'string' && data.topic.trim() ? data.topic.trim() : null;
      return {
        summary: String(data.summary ?? ''),
        periodStart: String(data.period_start ?? ''),
        periodEnd: String(data.period_end ?? ''),
        topic,
      };
    })
    .filter((d) => d.summary.length > 0);

  return digests;
}

/** Recent turns as prompt history, oldest first, with the media and
 *  tool-outcome read-backs appended. The counters feed the snapshot. */
export function buildHistory(rows: HistoryRow[]): {
  history: HistoryTurn[];
  toolRecords: number;
  mediaRecords: number;
} {
  let historyToolRecords = 0;
  let historyMediaRecords = 0;
  const history: HistoryTurn[] = rows.reverse().map((r) => {
    // Media read-back runs on BOTH directions: a picture the user uploaded is
    // as re-referenceable as one a tool produced.
    const media = formatMediaRecordSuffix(r.attachments);
    if (media) historyMediaRecords++;
    const withMedia = (text: string) => (media ? `${text}\n${media}` : text);
    if (r.direction !== 'outbound') return { role: 'user', text: withMedia(r.text) };
    // Tool-outcome read-back (context-transfer audit, dev-brain task
    // 64170cb0): the ledger of what an assistant turn actually DID — failures,
    // approval-queued calls, artifacts written — is otherwise invisible to the
    // next turn unless the reply prose restated it, which is exactly what
    // failed in the field ("Where did you update it?"). Appended only when the
    // record says something the text may not, so chat-only and read-only turns
    // cost nothing extra.
    const suffix = formatToolRecordSuffix(r.data);
    if (suffix) historyToolRecords++;
    return { role: 'assistant', text: withMedia(suffix ? `${r.text}\n${suffix}` : r.text) };
  });

  return { history, toolRecords: historyToolRecords, mediaRecords: historyMediaRecords };
}

// ─── history_recall helpers (pure) ──────────────────────────────────────────

/** An exchange as the decider reads it: `USER: …` / `ASSISTANT: …` lines. */
export const exchangeText = (turns: readonly HistoryTurn[]): string =>
  turns.map((t) => `${t.role === 'user' ? 'USER' : 'ASSISTANT'}: ${t.text}`).join('\n');

/** Group oldest-first turns into exchanges: each user turn opens one; a
 *  leading reply with no user turn before it forms its own. `start` is the
 *  index of the exchange's first turn. */
export function groupExchanges(
  turns: readonly HistoryTurn[],
): Array<{ start: number; turns: HistoryTurn[] }> {
  const out: Array<{ start: number; turns: HistoryTurn[] }> = [];
  turns.forEach((t, i) => {
    if (t.role === 'user' || out.length === 0) out.push({ start: i, turns: [] });
    out[out.length - 1]!.turns.push(t);
  });
  return out;
}

/** Join consecutive same-role turns: strict-alternation providers reject
 *  two user (or two assistant) messages in a row. */
function mergeSameRole(turns: readonly HistoryTurn[]): HistoryTurn[] {
  const out: HistoryTurn[] = [];
  for (const t of turns) {
    const last = out[out.length - 1];
    if (last && last.role === t.role)
      out[out.length - 1] = { ...last, text: `${last.text}\n\n${t.text}` };
    else out.push(t);
  }
  return out;
}

/** Put recalled older exchanges (time order) in front of the recent history.
 *  The first turn of each carries a marker, so the model knows it was picked
 *  from further back and that the messages between are not shown.
 *
 *  `bridge`: the turns just before the recent part, unmarked. The recent part
 *  is cut by row count, so it can open on a reply whose question sits in the
 *  older rows; recalling other exchanges in front of that orphan would show
 *  two replies in a row and hide the question the reply answers. The caller
 *  passes the orphan's own exchange here. Same-role neighbours in the
 *  recalled part and at the seam are joined, never the recent part itself. */
export function withRecalledExchanges(
  history: readonly HistoryTurn[],
  recalled: ReadonlyArray<{ turns: HistoryTurn[]; back: number }>,
  bridge: readonly HistoryTurn[] = [],
): HistoryTurn[] {
  if (recalled.length === 0) return [...history];
  const marked = recalled.flatMap((e) =>
    e.turns.map((t, i) =>
      i === 0
        ? {
            ...t,
            text: `[Recalled from earlier in this conversation, ${e.back} messages back, because it bears on the new message. The messages between are not shown.]\n${t.text}`,
          }
        : t,
    ),
  );
  const head = mergeSameRole([...marked, ...bridge, ...history.slice(0, 1)]);
  return [...head, ...history.slice(1)];
}
