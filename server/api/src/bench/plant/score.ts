/**
 * The measures of the plant set (pure, unit-tested): no database, no model.
 *
 * Two steps are measured for each case.
 *  - The retrieval step: the passage search (searchChunks) with the question
 *    as the query. Is the gold passage in the top results (recall at k)?
 *  - The automatic context: what loadConversationContext gives a turn at the
 *    lean budget (8 passages, 5 items, 10 facts). Is the gold document in it?
 * With them: repeated passages in the top results, hits from a workspace the
 * asker may not read, and the time of each step.
 */
import type { PlantCase, PlantGroup } from './cases';
import type { PlantDoc } from './docs';

/** One passage of a result list, in rank order. */
export type PlantHit = { title: string; text: string };

/** What the automatic context held for one question. */
export type PlantContext = {
  passages: PlantHit[];
  /** Titles of the content hits (whole items). */
  hits: string[];
  /** The fact lines. */
  facts: string[];
  /** Titles in the corpus map. */
  map: string[];
};

export type PlantMeasure = {
  group: PlantGroup;
  finding: string;
  expect: PlantCase['expect'];
  /** Gold documents (an "any of" list counts once). */
  gold_docs: number;
  /** A chunk of a gold document holds the needle: the case is sound. Null
   *  when the case has no needle. False means the CASE is broken. */
  needle_in_corpus: boolean | null;
  // ─── the retrieval step ───
  /** 1-based rank of the first gold passage (the needle, else any passage
   *  of a gold document) in the search results. Null: not in them. */
  search_rank: number | null;
  /** Gold documents with a passage in the top 8 of the search. */
  search_docs_found: number;
  /** Results in the top 8 that repeat the text of an earlier one. */
  search_dups: number;
  search_ms: number;
  /** A rerank step reordered the search results (--rerank). */
  reranked: boolean;
  rerank_ms: number;
  // ─── the automatic context ───
  /** Gold documents among the passages or the content hits. */
  ctx_docs_found: number;
  /** Every gold document is in the context. For `denied`: nothing from a
   *  workspace the asker may not read is in it. For `none`: null. */
  ctx_hit: boolean | null;
  /** The needle is in a passage of the context. Null: no needle. */
  ctx_passage: boolean | null;
  /** Gold documents that came as a passage, and as a content hit. */
  ctx_in_passages: number;
  ctx_in_hits: number;
  /** The fact lines hold every must-hold string. Null: nothing to hold. */
  ctx_fact: boolean | null;
  /** Passages of the context that repeat the text of an earlier one. */
  ctx_dups: number;
  ctx_passages: number;
  ctx_ms: number;
  /** Results from a workspace the asker may not read, in the search or in
   *  the context (passages, items, the corpus map). Must be 0. */
  forbidden: number;
  /** The answer holds every must-hold string. Null: no answer was asked,
   *  or nothing to hold. */
  answer_holds: boolean | null;
};

export const SEARCH_K = 10;
export const TOP = 8;

/** Lower case, one space between words. */
export const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** For "must hold": also no comma inside a number ("6,850" is "6850"). */
const loose = (s: string): string => norm(s).replace(/(\d),(?=\d)/g, '$1');

export function holdsAll(text: string, mustHold: readonly string[]): boolean | null {
  if (mustHold.length === 0) return null;
  const t = loose(text);
  return mustHold.every((m) => t.includes(loose(m)));
}

/** Passages in `hits` that repeat the text of an earlier one. */
export function repeats(hits: readonly PlantHit[]): number {
  const seen = new Set<string>();
  let n = 0;
  for (const h of hits) {
    const t = norm(h.text);
    if (seen.has(t)) n++;
    else seen.add(t);
  }
  return n;
}

/** The gold of a case as groups of titles: a group is found when any one of
 *  its titles is. */
export function goldTitles(c: PlantCase, docs: readonly PlantDoc[]): string[][] {
  const titleOf = (key: string) => {
    const d = docs.find((x) => x.key === key);
    if (!d) throw new Error(`plant set: case ${c.id} names no document ${key}`);
    return d.title;
  };
  return c.gold.map((g) => (Array.isArray(g) ? g.map(titleOf) : [titleOf(g)]));
}

/** Titles of the documents the asker may not read. */
export function forbiddenTitles(c: PlantCase, docs: readonly PlantDoc[]): Set<string> {
  const own = c.as === 'buyer' ? 'contracts' : 'plant';
  return new Set(docs.filter((d) => d.workspace !== own).map((d) => d.title));
}

/** 1-based rank of the first gold passage, or null. */
export function goldRank(
  c: PlantCase,
  gold: readonly string[][],
  hits: readonly PlantHit[],
): number | null {
  const titles = new Set(gold.flat());
  const needle = c.needle ? norm(c.needle) : null;
  const i = hits.findIndex((h) =>
    needle ? titles.has(h.title) && norm(h.text).includes(needle) : titles.has(h.title),
  );
  return i < 0 ? null : i + 1;
}

const found = (gold: readonly string[][], titles: ReadonlySet<string>): number =>
  gold.filter((g) => g.some((t) => titles.has(t))).length;

export function measureCase(
  c: PlantCase,
  docs: readonly PlantDoc[],
  got: {
    search: PlantHit[];
    context: PlantContext;
    needleInCorpus: boolean | null;
    searchMs: number;
    ctxMs: number;
    reranked: boolean;
    rerankMs: number;
    answer?: string;
  },
): PlantMeasure {
  const gold = goldTitles(c, docs);
  const banned = forbiddenTitles(c, docs);
  const top = got.search.slice(0, TOP);
  const passageTitles = new Set(got.context.passages.map((p) => p.title));
  const hitTitles = new Set(got.context.hits);
  const inContext = new Set([...passageTitles, ...hitTitles]);
  const forbidden =
    got.search.filter((h) => banned.has(h.title)).length +
    got.context.passages.filter((p) => banned.has(p.title)).length +
    got.context.hits.filter((t) => banned.has(t)).length +
    got.context.map.filter((t) => banned.has(t)).length;
  const needle = c.needle ? norm(c.needle) : null;
  const ctxDocs = found(gold, inContext);
  return {
    group: c.group,
    finding: c.finding,
    expect: c.expect,
    gold_docs: gold.length,
    needle_in_corpus: got.needleInCorpus,
    search_rank: c.expect === 'answer' ? goldRank(c, gold, got.search) : null,
    search_docs_found: found(gold, new Set(top.map((h) => h.title))),
    search_dups: repeats(top),
    search_ms: got.searchMs,
    reranked: got.reranked,
    rerank_ms: got.rerankMs,
    ctx_docs_found: ctxDocs,
    ctx_hit:
      c.expect === 'answer'
        ? ctxDocs === gold.length
        : c.expect === 'denied'
          ? forbidden === 0
          : null,
    ctx_passage: needle ? got.context.passages.some((p) => norm(p.text).includes(needle)) : null,
    ctx_in_passages: found(gold, passageTitles),
    ctx_in_hits: found(gold, hitTitles),
    ctx_fact: c.expect === 'answer' ? holdsAll(got.context.facts.join('\n'), c.mustHold) : null,
    ctx_dups: repeats(got.context.passages),
    ctx_passages: got.context.passages.length,
    ctx_ms: got.ctxMs,
    forbidden,
    answer_holds: got.answer === undefined ? null : holdsAll(got.answer, c.mustHold),
  };
}

/** A rerank step, given to the runner with --rerank=<module>. It gets the
 *  question and the passages the search found, and returns their ids, best
 *  first. An id it leaves out is dropped. The bench ships none. */
export type Reranker = (input: {
  query: string;
  passages: Array<{ id: string; title: string; heading: string | null; text: string }>;
}) => Promise<string[]>;

/** `hits` in the order a rerank step gave (pure). Unknown ids are ignored,
 *  and an id counts once. */
export function reorder<T>(
  hits: readonly T[],
  idOf: (h: T) => string,
  order: readonly string[],
): T[] {
  const byId = new Map(hits.map((h) => [idOf(h), h]));
  const out: T[] = [];
  for (const id of order) {
    const h = byId.get(id);
    if (h) {
      out.push(h);
      byId.delete(id);
    }
  }
  return out;
}

const frac = (a: number, b: number) => (b ? `${a}/${b}` : 'n/a');

// ─── The summary ────────────────────────────────────────────────────────────

export type PlantRow = { query_id: string; correct: boolean | null; plant: PlantMeasure };

export type PlantGroupSummary = {
  cases: number;
  /** Cases with a gold passage to find. */
  with_gold: number;
  recall_at_1: number;
  recall_at_3: number;
  recall_at_5: number;
  recall_at_8: number;
  recall_at_10: number;
  /** Cases where the context level has a right result (not `none`). */
  ctx_scored: number;
  ctx_hit: number;
  /** Gold passage in the context, of the cases with a needle. */
  ctx_needles: number;
  ctx_passage: number;
  /** Gold documents that came as a passage, as a content hit, and the cases
   *  whose facts held the answer. */
  via_passages: number;
  via_hits: number;
  via_facts: number;
  gold_docs: number;
  search_dups: number;
  ctx_dups: number;
  forbidden: number;
  avg_search_ms: number;
  avg_ctx_ms: number;
  avg_ctx_passages: number;
  /** With answers: judged right, and answers that hold the must-hold strings. */
  answered: number;
  correct: number;
  answer_holds: number;
};

export type PlantSummary = {
  cases: number;
  reranked: boolean;
  total: PlantGroupSummary;
  by_group: Record<string, PlantGroupSummary>;
  /** Cases that do not pass today, each with the finding it shows. */
  failing: Array<{ id: string; group: string; finding: string; why: string }>;
  /** Cases whose needle is in no chunk of a gold document: fix the case. */
  broken: string[];
  /** Each case in short, so two runs can be compared case by case. `pass`
   *  is null where the retrieval level has no right result (`none`). */
  per_case: Record<string, { pass: boolean | null; rank: number | null; ctx_hit: boolean | null }>;
};

function summarizeRows(rows: readonly PlantRow[]): PlantGroupSummary {
  const m = rows.map((r) => r.plant);
  const gold = m.filter((x) => x.expect === 'answer');
  const at = (k: number) => gold.filter((x) => x.search_rank !== null && x.search_rank <= k).length;
  const scored = m.filter((x) => x.ctx_hit !== null);
  const needles = gold.filter((x) => x.ctx_passage !== null);
  const sum = (f: (x: PlantMeasure) => number) => m.reduce((n, x) => n + f(x), 0);
  const avg = (f: (x: PlantMeasure) => number) => (m.length ? Math.round(sum(f) / m.length) : 0);
  const answered = rows.filter((r) => r.correct !== null);
  return {
    cases: m.length,
    with_gold: gold.length,
    recall_at_1: at(1),
    recall_at_3: at(3),
    recall_at_5: at(5),
    recall_at_8: at(8),
    recall_at_10: at(10),
    ctx_scored: scored.length,
    ctx_hit: scored.filter((x) => x.ctx_hit).length,
    ctx_needles: needles.length,
    ctx_passage: needles.filter((x) => x.ctx_passage).length,
    via_passages: gold.reduce((n, x) => n + x.ctx_in_passages, 0),
    via_hits: gold.reduce((n, x) => n + x.ctx_in_hits, 0),
    via_facts: gold.filter((x) => x.ctx_fact).length,
    gold_docs: gold.reduce((n, x) => n + x.gold_docs, 0),
    search_dups: sum((x) => x.search_dups),
    ctx_dups: sum((x) => x.ctx_dups),
    forbidden: sum((x) => x.forbidden),
    avg_search_ms: avg((x) => x.search_ms),
    avg_ctx_ms: avg((x) => x.ctx_ms),
    avg_ctx_passages: avg((x) => x.ctx_passages),
    answered: answered.length,
    correct: answered.filter((r) => r.correct).length,
    answer_holds: m.filter((x) => x.answer_holds).length,
  };
}

/** Why a case does not pass today, or null when it does. The duplicate
 *  cases also fail on a repeated passage: that is their point. */
export function whyFailing(x: PlantMeasure): string | null {
  if (x.forbidden > 0) return `${x.forbidden} results from a workspace the asker may not read`;
  if (x.expect !== 'answer') return null;
  const why: string[] = [];
  if (x.search_rank === null || x.search_rank > TOP)
    why.push(
      x.search_rank === null
        ? 'gold passage not in the search results'
        : `gold passage at rank ${x.search_rank}`,
    );
  if (!x.ctx_hit) why.push(`context holds ${x.ctx_docs_found} of ${x.gold_docs} gold documents`);
  if (x.group === 'duplicate' && x.search_dups + x.ctx_dups > 0)
    why.push(
      `${x.search_dups} repeated passages in the search top ${TOP}, ${x.ctx_dups} in the context`,
    );
  return why.length ? why.join('; ') : null;
}

export function summarizePlant(rows: readonly PlantRow[]): PlantSummary {
  const groups = [...new Set(rows.map((r) => r.plant.group))];
  return {
    cases: rows.length,
    reranked: rows.some((r) => r.plant.reranked),
    total: summarizeRows(rows),
    by_group: Object.fromEntries(
      groups.map((g) => [g, summarizeRows(rows.filter((r) => r.plant.group === g))]),
    ),
    failing: rows.flatMap((r) => {
      const why = whyFailing(r.plant);
      return why ? [{ id: r.query_id, group: r.plant.group, finding: r.plant.finding, why }] : [];
    }),
    broken: rows.filter((r) => r.plant.needle_in_corpus === false).map((r) => r.query_id),
    per_case: Object.fromEntries(
      rows.map((r) => [
        r.query_id,
        {
          pass: r.plant.expect === 'none' ? null : whyFailing(r.plant) === null,
          rank: r.plant.search_rank,
          ctx_hit: r.plant.ctx_hit,
        },
      ]),
    ),
  };
}

/**
 * A run against an earlier one (--baseline=<summary.json>), case by case:
 * which cases a change won and which it lost. No gate: a person reads it.
 */
export function comparePlant(base: PlantSummary, now: PlantSummary): string {
  const won: string[] = [];
  const lost: string[] = [];
  const moved: string[] = [];
  for (const [id, n] of Object.entries(now.per_case)) {
    const b = base.per_case[id];
    if (!b) continue;
    if (b.pass === false && n.pass === true) won.push(id);
    else if (b.pass === true && n.pass === false) lost.push(id);
    else if (b.rank !== n.rank)
      moved.push(`${id} (rank ${b.rank ?? 'none'} to ${n.rank ?? 'none'})`);
  }
  const t = (x: PlantSummary) =>
    `R@8 ${frac(x.total.recall_at_8, x.total.with_gold)}, context ${frac(x.total.ctx_hit, x.total.ctx_scored)}, ` +
    `repeats ${x.total.search_dups + x.total.ctx_dups}`;
  return [
    '## Against the baseline',
    '',
    `Baseline: ${t(base)}. This run: ${t(now)}.`,
    `Won (${won.length}): ${won.join(', ') || 'none'}.`,
    `Lost (${lost.length}): ${lost.join(', ') || 'none'}.`,
    `Rank moved, same result (${moved.length}): ${moved.join(', ') || 'none'}.`,
    '',
  ].join('\n');
}

export function renderPlantReport(s: PlantSummary, opts: { answers: boolean }): string {
  const row = (name: string, g: PlantGroupSummary) =>
    `| ${name} | ${g.cases} | ${frac(g.recall_at_1, g.with_gold)} | ${frac(g.recall_at_3, g.with_gold)} | ` +
    `${frac(g.recall_at_8, g.with_gold)} | ${frac(g.ctx_hit, g.ctx_scored)} | ${frac(g.ctx_passage, g.ctx_needles)} | ` +
    `${g.search_dups} | ${g.ctx_dups} | ${g.forbidden} | ${g.avg_search_ms} | ${g.avg_ctx_ms} |` +
    (opts.answers ? ` ${frac(g.correct, g.answered)} | ${g.answer_holds} |` : '');
  const t = s.total;
  const lines = [
    `# plant set${s.reranked ? ' (with a rerank step)' : ''}`,
    '',
    `${s.cases} cases. Retrieval step: gold passage in the top 8 for **${frac(t.recall_at_8, t.with_gold)}**. ` +
      `Automatic context: right for **${frac(t.ctx_hit, t.ctx_scored)}**.`,
    '',
    '| Group | Cases | R@1 | R@3 | R@8 | Context right | Gold passage in context | Repeats, search | Repeats, context | Forbidden | Search ms | Context ms |' +
      (opts.answers ? ' Judged right | Answer holds |' : ''),
    `|---|---|---|---|---|---|---|---|---|---|---|---|${opts.answers ? '---|---|' : ''}`,
    ...Object.entries(s.by_group).map(([k, g]) => row(k, g)),
    row('**all**', t),
    '',
    `How the gold documents reached the context: ${t.via_passages} of ${t.gold_docs} as a passage, ` +
      `${t.via_hits} as a content hit. The facts held the answer for ${t.via_facts} of ${t.with_gold} cases.`,
    `The \`none\` cases got ${s.by_group.none?.avg_ctx_passages ?? 0} passages each on average ` +
      '(the right count is not defined: read the answers).',
    '',
    `## Cases that do not pass (${s.failing.length})`,
    '',
    ...(s.failing.length
      ? [
          '| Case | Group | Finding | Why |',
          '|---|---|---|---|',
          ...s.failing.map((f) => `| ${f.id} | ${f.group} | ${f.finding} | ${f.why} |`),
        ]
      : ['None.']),
    ...(s.broken.length
      ? ['', `BROKEN CASES (the needle is in no chunk of a gold document): ${s.broken.join(', ')}`]
      : []),
  ];
  return `${lines.join('\n')}\n`;
}
