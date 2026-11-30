/**
 * Chunk-level retrieval. Where `searchNodes` ranks whole nodes,
 * this finds the most relevant *passage* inside a long page / file / email,
 * joined back to its node for title/type/scope. Caller supplies a precomputed
 * query embedding so this package stays dependency-light (no embeddings dep).
 *
 * Two modes, mirroring `searchNodes`:
 *  - **hybrid** (when `q` is set): weighted RRF of the salience-adjusted
 *    vector pool and an FTS pool over `content_chunks.search_tsv`. Vector is
 *    the spine; FTS is a down-weighted booster that rescues exact-term
 *    queries — the recall audit caught a coined term present verbatim in 6
 *    chunks that pure vector search twice declared absent.
 *  - **vector-only** (no `q`): the original behaviour, unchanged.
 */
import { and, asc, eq, isNotNull, sql, type SQL } from 'drizzle-orm';
import { contentChunks, contentChunkWindows, currentWorkspaceScope, db, nodes } from '@mantle/db';
import { withHnswPool } from './hnsw';
import { distanceOrder, hnswFirst, scopeNodeIds, smallScope } from './scope';
import { grantUnionFilter, pgArrayLiteral } from './pg';
import {
  gateRareTerms,
  keywordSql,
  queryTags,
  resolveKeywordQuery,
  tagPattern,
  tagTsquery,
  withTags,
} from './keyword-query';
import { applyRescueFloor, fuseRrf, mergeIds, oneIdPerText, type MergeOrder } from './rrf';
import type { ChunkArms } from './trace';
import { rerankPassages, rerankRoute } from './rerank';
import type { ContextTrace } from '@mantle/client-types';
import { envNum } from '@mantle/config';

/** Salience down-weight strength (see @mantle/search index). Tunable via env. */
const SALIENCE_LAMBDA = envNum('MANTLE_SALIENCE_LAMBDA');

/** Column names of the keyword arm's sort keys (runChunkSearch). */
const KEY_NAMES = [sql`k0`, sql`k1`, sql`k2`, sql`k3`];

export type ChunkHit = {
  nodeId: string;
  nodeTitle: string;
  nodeType: string;
  ordinal: number;
  headingPath: string | null;
  text: string;
  /** Cosine distance — lower = closer. */
  distance: number;
  /** Set when the parent node is SUPERSEDED (raw edge — the immediate
   *  successor id). Callers resolve the living end of the chain + title via
   *  resolveSupersededTargets and tell the model to prefer it. */
  nodeSupersededBy: string | null;
};

export type ChunkSearchOptions = {
  ownerId: string;
  embedding: number[];
  /**
   * The query TEXT. When set, ranking goes hybrid: weighted RRF of the vector
   * pool and a full-text pool, so an exact rare token (error code, field name,
   * coined term) is findable even when it embeds poorly. Without it the
   * original pure-vector ranking runs — callers that have no query string
   * (federation's embedding-only wire format) keep their behaviour.
   */
  q?: string;
  /** Vector vs FTS weight in the hybrid blend, 0..1. Default 0.7 — vector-led,
   *  same rationale as searchNodes (equal-weight fusion regresses; FTS only
   *  breaks ties / rescues exact-term queries). */
  semanticWeight?: number;
  /** Restrict to an ltree branch prefix (e.g. "pages"). */
  branch?: string;
  limit?: number;
  /** Drop chunks from system-seeded docs (origin='system'). The responder's
   *  auto-context sets this so Mantle's own documentation isn't injected as "your
   *  content"; the explicit search_chunks tool leaves it off (docs are findable). */
  excludeSystemOrigin?: boolean;
  /** Node types to leave out (a team surface's hidden types). Applied in
   *  every arm, so a hidden node can never be ranked in. */
  excludeTypes?: readonly string[];
  /**
   * Hard allowlist of parent node ids — passages are strictly a subset. Used by
   * the federation surface to search exactly the peer's granted set
   * (`peer_shares`). An empty array matches nothing (safe default).
   */
  nodeIds?: string[];
  /**
   * Grant-union allowlist: passages whose parent node satisfies (id ∈ ids) OR
   * (type ∈ types). Carries the peer's explicit node grants plus its standing
   * category grants (`peer_share_scopes`) as one query-time predicate. Both
   * arrays empty ⇒ matches nothing (safe default).
   */
  nodeIdsOrTypes?: { ids: string[]; types: string[] };
  /**
   * Which ranking arms run when `q` is set. `both` (default) is the hybrid
   * every caller uses. `keyword` returns the FTS arm alone, in its own order:
   * a diagnostic for the recall eval (docs/recall-eval.md), so the hybrid
   * score can be read against each arm on its own. Vector alone = omit `q`.
   */
  arms?: 'both' | 'keyword';
  /**
   * Also look for the query's words in the brain's search languages
   * (search-languages.ts): a paid translation on the owner's keys for a
   * new query. Set only where a brain login searches and may spend (the
   * search route, the responder, the search tools outside ownerKeysOff);
   * never for a peer or an eval. Off by default.
   */
  translate?: boolean;
  /**
   * Passage windows (content_chunk_windows; the brain's
   * `embedding_config.chunk_windows`). When set and `q` is set, a window arm
   * searches the vectors INSIDE each chunk and returns their chunks; the
   * result takes the hybrid order and the window order by turns, hybrid
   * first, so each list's head is kept. The caller reads the switch (this
   * package has no embeddings dependency). A brain with no window rows gets
   * the hybrid list unchanged.
   */
  windows?: boolean;
  /** How the window arm merges in (see `mergeIds`): `turns` (default) for a
   *  list cut straight into the prompt, `union` for a pool a judge scores. */
  windowMerge?: MergeOrder;
  /**
   * searchChunksExplained only: may the brain's reranker run (rerank.ts, a
   * paid call on the owner's keys, when the `reranker` worker is on)?
   * Default true. Pass false where the caller may not spend the owner's
   * keys (a key, a peer, a login outside an Admin scope), as `translate`.
   */
  rerank?: boolean;
};

export async function searchChunks(opts: ChunkSearchOptions): Promise<ChunkHit[]> {
  return (await runChunkSearch(opts, false)).hits;
}

/** A passage with the ranks each arm gave it (decision trace). */
export type ExplainedChunkHit = ChunkHit & { arms: ChunkArms };

/**
 * searchChunks plus what the decision trace needs: each hit's rank in the
 * vector and keyword arms (and whether the rescue floor placed it), the pool
 * size of each arm, and the keyword arm's gate. Same queries, same order,
 * same hits: the ranking code is shared, only the bookkeeping is extra.
 *
 * With the brain's reranker on (rerank.ts) and query text, the search is
 * asked for at least the reranker's pool, the model orders that pool, and
 * the first `limit` of the new order are returned. When the rerank fails,
 * the search runs again as asked, so the order is the one it always gave.
 * The responder's auto-context, the `search_chunks` tool and the evals
 * that run that path (`eval:route`) come here; `searchChunks` (peers, the
 * search route, the other evals) never reranks.
 */
export async function searchChunksExplained(
  opts: ChunkSearchOptions,
): Promise<{ hits: ExplainedChunkHit[]; search: NonNullable<ContextTrace['search']> }> {
  const q = opts.q?.trim();
  const route =
    q && opts.arms !== 'keyword' && opts.rerank !== false ? await rerankRoute(opts.ownerId) : null;
  if (!route) {
    const r = await runChunkSearch(opts, true);
    return { hits: r.hits as ExplainedChunkHit[], search: r.search };
  }
  const limit = opts.limit ?? 10;
  const wide = await runChunkSearch({ ...opts, limit: Math.max(limit, route.pool) }, true);
  const hits = wide.hits as ExplainedChunkHit[];
  const rr = await rerankPassages(route, q!, hits, (h) => ({
    title: h.nodeTitle,
    heading: h.headingPath,
    text: h.text,
  }));
  if (rr.ok) {
    return { hits: rr.hits.slice(0, limit), search: { ...wide.search, rerank: rr.trace } };
  }
  // The order the search gives at the asked limit (the rescue floor and the
  // window turns are cut at it): one more search, about 20 ms.
  const plain = limit >= route.pool ? wide : await runChunkSearch(opts, true);
  return {
    hits: plain.hits.slice(0, limit) as ExplainedChunkHit[],
    search: { ...plain.search, rerank: rr.trace },
  };
}

async function runChunkSearch(
  opts: ChunkSearchOptions,
  explain: boolean,
): Promise<{ hits: ChunkHit[]; search: NonNullable<ContextTrace['search']> }> {
  const vec = JSON.stringify(opts.embedding);
  const limit = opts.limit ?? 10;
  // Candidate pool for the salience re-rank, same sizing as searchNodes.
  const pool = Math.min(Math.max(limit * 5, 50), 200);
  // Node-side scope filters shared by both ranking arms. Embedding presence is
  // NOT part of the shared scope: the vector arm requires it, but the FTS arm
  // must still find a chunk whose embed failed (keyword is its only signal).
  const scope: SQL[] = [eq(contentChunks.ownerId, opts.ownerId)];
  if (opts.branch) scope.push(sql`${nodes.path} <@ ${opts.branch}::ltree`);
  if (opts.excludeSystemOrigin)
    scope.push(sql`(${nodes.data}->>'origin') is distinct from 'system'`);
  if (opts.excludeTypes?.length)
    scope.push(sql`${nodes.type}::text <> all(${pgArrayLiteral([...opts.excludeTypes])}::text[])`);
  if (opts.nodeIds)
    scope.push(sql`${contentChunks.nodeId} = any(${pgArrayLiteral(opts.nodeIds)}::uuid[])`);
  if (opts.nodeIdsOrTypes) scope.push(grantUnionFilter(contentChunks.nodeId, opts.nodeIdsOrTypes));
  // A workspace scope with few chunks searches them exactly (scope.ts): the
  // scope's chunks by node id, ordered by their true distance. The vector
  // arms only; the keyword arm keeps its text index.
  // A search that gives the vector arm no weight never needs the count.
  const vectorWeighted = !(opts.q?.trim() && opts.semanticWeight === 0);
  const exact = vectorWeighted ? await smallScope('content_chunks') : false;
  const exactFilter = exact
    ? [sql`${contentChunks.nodeId} = any(${scopeNodeIds(opts.ownerId)})`]
    : [];
  const chunkOrder = distanceOrder(sql`${contentChunks.embedding} <=> ${vec}::vector`, exact);
  const pinHnsw = { hnswFirst: hnswFirst(exact) };
  // Windows are many more rows per item than chunks: their own decision.
  const exactWindows =
    opts.windows && vectorWeighted ? await smallScope('content_chunk_windows') : false;

  const q = opts.q?.trim();

  // ── Vector-only path (no query text): original behaviour, unchanged. ──────
  // Rank by salience-adjusted distance so a bulk/marketing email's passages
  // can't outrank real content; the returned `distance` stays raw cosine. The
  // adjustment is applied by re-ranking an index-eligible bare-distance pool —
  // adjusting the scan's ORDER BY itself would disqualify the HNSW index and
  // full-scan the chunk table at scale (see hnsw.ts). Join filters stay inside
  // the inner query so iterative scan keeps walking until the pool is full.
  if (!q) {
    const conds = [...scope, ...exactFilter, isNotNull(contentChunks.embedding)];
    const rows = (await withHnswPool(
      pool,
      (tx) =>
        tx.execute(sql`
        select node_id, node_title, node_type, ordinal, heading_path, text, superseded_by, dist from (
          select c.*, row_number() over (
                   partition by md5(c.text) order by c.dist + ${SALIENCE_LAMBDA} * (1 - c.salience)
                 ) as copy_rank
          from (
            select ${contentChunks.nodeId} as node_id, ${nodes.title} as node_title,
                   ${nodes.type} as node_type, ${contentChunks.ordinal} as ordinal,
                   ${contentChunks.headingPath} as heading_path, ${contentChunks.text} as text,
                   ${nodes.supersededBy} as superseded_by,
                   ${nodes.salience} as salience,
                   ${contentChunks.embedding} <=> ${vec}::vector as dist
            from ${contentChunks}
            inner join ${nodes} on ${nodes.id} = ${contentChunks.nodeId}
            where ${and(...conds)}
            order by ${chunkOrder}
            limit ${pool}
          ) c
        ) d
        where copy_rank = 1
        order by dist + ${SALIENCE_LAMBDA} * (1 - salience)
        limit ${limit}
      `),
      pinHnsw,
    )) as unknown as RawChunkRow[];
    return {
      hits: rows.map((r, i) =>
        explain ? { ...toChunkHit(r), arms: { vr: i + 1 } } : toChunkHit(r),
      ),
      search: { mode: 'vector', vectorPool: rows.length, keywordPool: 0, keyword: 'off' },
    };
  }

  // ── Hybrid path: fuse the vector pool with an FTS pool via weighted RRF. ──
  // Same recipe/constants as searchNodes (vector spine, FTS booster). Both
  // arms return chunk IDs only; the winners are hydrated once, in fused order.
  const wVec = opts.semanticWeight ?? 0.7;
  const wFts = 1 - wVec;

  const vectorRows =
    opts.arms === 'keyword'
      ? []
      : ((await withHnswPool(
          pool,
          (tx) =>
            tx.execute(sql`
      select id, md5(text) as h from (
        select ${contentChunks.id} as id, ${nodes.salience} as salience,
               ${contentChunks.text} as text,
               ${contentChunks.embedding} <=> ${vec}::vector as dist
        from ${contentChunks}
        inner join ${nodes} on ${nodes.id} = ${contentChunks.nodeId}
        where ${and(...scope, ...exactFilter, isNotNull(contentChunks.embedding))}
        order by ${chunkOrder}
        limit ${pool}
      ) c
      order by dist + ${SALIENCE_LAMBDA} * (1 - salience)
      limit ${pool}
    `),
          pinHnsw,
        )) as unknown as TextKeyed[]);

  // Rarest terms ORed, not every stem ANDed: a whole chat message ANDed
  // matched nothing, so this arm (and the rescue floor) never fired. Gated to
  // rows holding a term no more rows than the pool hold: a question with no
  // rare literal leaves the arm silent instead of fusing in rows that merely
  // share ordinary words (they cost vector-only quality, docs/recall-eval.md).
  // A tag of the query (P-101, DWG-0042-R3) is one term, gated by its own
  // rows: one the scope holds in at most `pool` passages is kept even when
  // the gate dropped its parts, and the rows that hold it rank first
  // (keyword-query.ts, queryTags).
  const [resolved, tags] = await Promise.all([
    resolveKeywordQuery(q, 'content_chunks', opts.translate ? opts.ownerId : undefined),
    rareTags(queryTags(q), scope, pool),
  ]);
  const kq = withTags(resolved ? gateRareTerms(resolved, pool) : null, resolved, tags);
  const kw = kq ? keywordSql(contentChunks.searchTsv, kq, contentChunks.text) : null;
  // Under a big workspace scope the text match runs first, fenced (offset
  // 0), and the node join after it. The planner cannot see how many
  // items the scope holds (a run-time setting) and guesses a handful: for a
  // big scope it then walked the scope's nodes and re-ran the text index
  // once for each (an Admin user's 1,600 items: 130 ms for a common word).
  // For a small scope that walk is the fast plan (a handful of items on a
  // big brain), and on the system pool the planner sees the real counts:
  // the plain join stays for both. The alias keeps the table's name, so
  // `scope` and `kw` read the same columns.
  const fenced = kw !== null && currentWorkspaceScope() !== null && !(await smallScope('nodes'));
  // The keyword arm sorts by its keys inside, cuts at the pool, and sorts the
  // cut again by the same keys outside, where the md5 of the cut rows' text
  // is read (k0, k1, ... are the keys' columns).
  // keywordSql gives at most 3 keys (the tags, the rarity, ts_rank).
  const keys = (kw && kw.keys.length > 0 ? kw.keys : [sql`0`]).slice(0, KEY_NAMES.length);
  const keyCols = sql.join(
    keys.map((k, i) => sql`${k} as ${KEY_NAMES[i]!}`),
    sql`, `,
  );
  const keyOrder = sql.join(
    keys.map((_, i) => sql`${KEY_NAMES[i]!} desc`),
    sql`, `,
  );
  const ftsRows = !kw
    ? []
    : fenced
      ? ((await db.execute(sql`
        select k.id, md5(k.text) as h from (
          select ${contentChunks.id} as id, ${contentChunks.text} as text, ${keyCols} from (
            select ${contentChunks.id}, ${contentChunks.nodeId}, ${contentChunks.ownerId},
                   ${contentChunks.searchTsv}, ${contentChunks.text}
              from ${contentChunks}
             where ${eq(contentChunks.ownerId, opts.ownerId)} and ${kw.match}
            offset 0
          ) as content_chunks
          inner join ${nodes} on ${nodes.id} = ${contentChunks.nodeId}
          where ${and(...scope)}
          order by ${keyOrder}
          limit ${pool}
        ) k
        order by ${keyOrder}
      `)) as unknown as TextKeyed[])
      : ((await db.execute(sql`
        select k.id, md5(k.text) as h from (
          select ${contentChunks.id} as id, ${contentChunks.text} as text, ${keyCols}
            from ${contentChunks}
            inner join ${nodes} on ${nodes.id} = ${contentChunks.nodeId}
           where ${and(...scope, kw.match)}
           order by ${keyOrder}
           limit ${pool}
        ) k
        order by ${keyOrder}
      `)) as unknown as TextKeyed[]);

  // Window arm (passage windows): the vectors inside each chunk, best window
  // per chunk, in the same scope. The salience re-rank matches the vector
  // arm's. A chunk keeps its best (lowest) window distance for the cutoffs.
  const windowRows =
    opts.windows && opts.arms !== 'keyword'
      ? ((await withHnswPool(
          Math.min(pool * 2, 1000),
          (tx) =>
            tx.execute(sql`
      select chunk_id as id, md5(min(text)) as h, min(dist) as dist from (
        select ${contentChunkWindows.chunkId} as chunk_id, ${nodes.salience} as salience,
               ${contentChunks.text} as text,
               ${contentChunkWindows.embedding} <=> ${vec}::halfvec as dist
        from ${contentChunkWindows}
        inner join ${contentChunks} on ${contentChunks.id} = ${contentChunkWindows.chunkId}
        inner join ${nodes} on ${nodes.id} = ${contentChunks.nodeId}
        where ${and(
          eq(contentChunkWindows.ownerId, opts.ownerId),
          ...scope,
          ...(exactWindows
            ? [sql`${contentChunkWindows.nodeId} = any(${scopeNodeIds(opts.ownerId)})`]
            : []),
        )}
        order by ${distanceOrder(sql`${contentChunkWindows.embedding} <=> ${vec}::halfvec`, exactWindows)}
        limit ${Math.min(pool * 2, 1000)}
      ) w
      group by chunk_id
      order by min(dist + ${SALIENCE_LAMBDA} * (1 - salience))
      limit ${pool}
    `),
          { hnswFirst: hnswFirst(exactWindows) },
        )) as unknown as Array<TextKeyed & { dist: number | string }>)
      : [];
  // Exact copies (the same text in two items, or twice in one) take one
  // place: each arm keeps the first of a group, under one id for all arms,
  // so the fusion counts a copy that two arms found as one passage (on the plant
  // set, copies took 2 of the 8 places). Each arm reads the md5
  // of its rows' text with the rows.
  const one = oneIdPerText([...vectorRows, ...ftsRows, ...windowRows]);
  const windowIds = one(windowRows.map((r) => r.id));
  const windowDist = new Map<string, number>();
  for (const r of windowRows) {
    const id = one([r.id])[0]!;
    const d = Number(r.dist);
    const before = windowDist.get(id);
    if (before === undefined || d < before) windowDist.set(id, d);
  }
  const vectorIds = one(vectorRows.map((r) => r.id));
  const ftsIds = one(ftsRows.map((r) => r.id));
  const fused =
    opts.arms === 'keyword'
      ? ftsIds.slice(0, limit)
      : fuseRrf(
          [
            { ids: vectorIds, weight: wVec },
            { ids: ftsIds, weight: wFts },
          ],
          limit,
        );
  // With windows, the hybrid order comes first and the window order joins it
  // (docs/recall-eval.md, "Passage windows"): by turns for a list that is
  // cut into the prompt, as two halves for a pool a judge scores.
  const merged =
    windowIds.length > 0 ? mergeIds(fused, windowIds, limit, opts.windowMerge ?? 'turns') : fused;
  // Down-weighted RRF can't lift an FTS-only hit into a small cut when the
  // vector pool is full (see applyRescueFloor) — guarantee the top keyword
  // matches a tail slot so the exact-term rescue actually happens.
  const topIds = opts.arms === 'keyword' ? merged : applyRescueFloor(merged, ftsIds, limit);
  const search: NonNullable<ContextTrace['search']> = {
    mode: opts.arms === 'keyword' ? 'keyword' : 'hybrid',
    vectorPool: vectorIds.length,
    keywordPool: ftsIds.length,
    ...(opts.windows && opts.arms !== 'keyword' ? { windowPool: windowIds.length } : {}),
    keyword: !kq ? 'silent' : kq.mode === 'and' ? 'and' : 'rare',
    ...(kq && (kq.tags || (kq.mode === 'or' && kq.match))
      ? {
          terms: [...(kq.tags ?? []), ...(kq.mode === 'or' ? (kq.match ?? []) : [])].slice(0, 8),
        }
      : {}),
  };
  if (topIds.length === 0) return { hits: [], search };

  // Hydrate the winners. `distance` stays raw cosine; an FTS-only rescue whose
  // embedding is missing reports 1.0 (the "no vector signal" ceiling) so
  // downstream cutoffs treat it conservatively rather than crashing on null.
  const hydrated = (await db.execute(sql`
    select ${contentChunks.id} as id, ${contentChunks.nodeId} as node_id,
           ${nodes.title} as node_title, ${nodes.type} as node_type,
           ${contentChunks.ordinal} as ordinal,
           ${contentChunks.headingPath} as heading_path, ${contentChunks.text} as text,
           ${nodes.supersededBy} as superseded_by,
           coalesce(${contentChunks.embedding} <=> ${vec}::vector, 1) as dist
    from ${contentChunks}
    inner join ${nodes} on ${nodes.id} = ${contentChunks.nodeId}
    where ${contentChunks.id} = any(${pgArrayLiteral(topIds)}::uuid[])
  `)) as unknown as Array<RawChunkRow & { id: string }>;
  const byId = new Map(hydrated.map((r) => [r.id, r]));
  const rows = topIds
    .map((id) => byId.get(id))
    .filter((r): r is RawChunkRow & { id: string } => Boolean(r))
    // A chunk a window found reports its closest window when that is closer:
    // the cutoffs downstream read `distance`, and a chunk whose one sentence
    // matches must not be cut for the rest of its text.
    .map((r) => {
      const w = windowDist.get(r.id);
      return w !== undefined && w < Number(r.dist) ? { ...r, dist: w } : r;
    });
  if (!explain) return { hits: rows.map(toChunkHit), search };
  const rankIn = (ids: readonly string[]) => new Map(ids.map((id, i) => [id, i + 1]));
  const vRank = rankIn(vectorIds);
  const kRank = rankIn(ftsIds);
  const wRank = rankIn(windowIds);
  const fusedSet = new Set(merged);
  return {
    hits: rows.map((r) => {
      const arms: ChunkArms = {};
      const v = vRank.get(r.id);
      const k = kRank.get(r.id);
      const w = wRank.get(r.id);
      if (v !== undefined) arms.vr = v;
      if (k !== undefined) arms.kr = k;
      if (w !== undefined) arms.wr = w;
      if (!fusedSet.has(r.id)) arms.rescued = true;
      return { ...toChunkHit(r), arms };
    }),
    search,
  };
}

/** Most rows the text index may give a tag for its check. A tag whose
 *  index forms are in more rows (a bare number: `T-101` is `-101` and
 *  `101` in the index, the `T` is a stop word) is left out: checking it
 *  would read every such row. */
const TAG_CANDIDATE_CAP = 2000;

/**
 * The tags that name at least one and at most `pool` passages in the scope,
 * as the gate keeps a term: a tag in more rows carries no signal (`H2S` in
 * a refinery's every report). One capped read a tag, in the caller's scope:
 * the text index gives at most TAG_CANDIDATE_CAP candidate rows (a leakproof
 * condition, so the index serves it under the row rule), and the pattern
 * check counts those that hold the tag. A failed read leaves the tag out
 * on the system pool; in a workspace scope's transaction it fails the
 * search, as a failed keyword lookup does.
 */
async function rareTags(tags: readonly string[], scope: SQL[], pool: number): Promise<string[]> {
  if (tags.length === 0) return [];
  const kept = await Promise.all(
    tags.map(async (t) => {
      try {
        const [r] = (await db.execute(sql`
          select count(*) filter (where x.text ~* ${tagPattern(t)})::int as n,
                 count(*)::int as c
          from (
            select ${contentChunks.text} as text from ${contentChunks}
            inner join ${nodes} on ${nodes.id} = ${contentChunks.nodeId}
            where ${and(...scope, sql`${contentChunks.searchTsv} @@ ${tagTsquery(t)}`)}
            limit ${TAG_CANDIDATE_CAP}
          ) x
        `)) as unknown as Array<{ n: number; c: number }>;
        const n = Number(r?.n ?? 0);
        return n > 0 && n <= pool && Number(r?.c ?? 0) < TAG_CANDIDATE_CAP;
      } catch {
        return false;
      }
    }),
  );
  return tags.filter((_, i) => kept[i]);
}

/**
 * Each listed node's closest passage to the query embedding (one per node,
 * raw cosine). For a node retrieval already trusts (the source of a matching
 * fact) whose text never made the passage cut: its best passage is what the
 * model needs to answer from it. Nodes with no embedded chunk are absent, and
 * so are system-seeded docs when `excludeSystemOrigin` is set (as in
 * searchChunks).
 */
export async function bestChunkPerNode(opts: {
  ownerId: string;
  embedding: number[];
  nodeIds: readonly string[];
  excludeSystemOrigin?: boolean;
}): Promise<ChunkHit[]> {
  if (opts.nodeIds.length === 0) return [];
  const vec = JSON.stringify(opts.embedding);
  const rows = (await db.execute(sql`
    select distinct on (${contentChunks.nodeId})
           ${contentChunks.nodeId} as node_id, ${nodes.title} as node_title,
           ${nodes.type} as node_type, ${contentChunks.ordinal} as ordinal,
           ${contentChunks.headingPath} as heading_path, ${contentChunks.text} as text,
           ${nodes.supersededBy} as superseded_by,
           ${contentChunks.embedding} <=> ${vec}::vector as dist
    from ${contentChunks}
    inner join ${nodes} on ${nodes.id} = ${contentChunks.nodeId}
    where ${contentChunks.ownerId} = ${opts.ownerId}
      and ${contentChunks.nodeId} = any(${pgArrayLiteral([...opts.nodeIds])}::uuid[])
      and ${contentChunks.embedding} is not null
      ${opts.excludeSystemOrigin ? sql`and (${nodes.data}->>'origin') is distinct from 'system'` : sql``}
    order by ${contentChunks.nodeId}, dist
  `)) as unknown as RawChunkRow[];
  return rows.map(toChunkHit);
}

/** A candidate id with the md5 of its text (exact copies share it). */
type TextKeyed = { id: string; h: string };

type RawChunkRow = {
  node_id: string;
  node_title: string;
  node_type: string;
  ordinal: number;
  heading_path: string | null;
  text: string;
  superseded_by: string | null;
  dist: number;
};

const toChunkHit = (r: RawChunkRow): ChunkHit => ({
  nodeId: r.node_id,
  nodeTitle: r.node_title,
  nodeType: r.node_type,
  ordinal: r.ordinal,
  headingPath: r.heading_path,
  text: r.text,
  nodeSupersededBy: r.superseded_by ?? null,
  // postgres-js returns numerics as numbers here, but coalesce(...) can come
  // back as a string on some driver paths — normalize defensively.
  distance: typeof r.dist === 'number' ? r.dist : Number(r.dist),
});

// ─── Section reading (the rung between a passage and the whole file) ──────────
//
// `searchChunks` finds WHERE an answer lives (a few scattered passages);
// `file_read`/`node_read` load the ENTIRE document. The gap between them is the
// expensive one: when the answer turns on a full procedure/clause/table, the
// model — wanting complete, in-order context — has only "the whole file" to
// reach for, which overflows the tool-result ceiling, spills, and gets re-sent
// every loop iteration (the dominant token sink, see docs/recall-eval.md). This
// fills the gap: read one SECTION in full and in order, at section cost. The
// chunk index already carries `ordinal` + `heading_path`, so it's a plain query.
// Selection + assembly are factored out as pure functions so they unit-test
// without a DB (house style: the DB wrapper is verified live).

/** A contiguous run of passages under one heading — the outline a reader uses
 *  to decide what to read next. */
export type SectionRange = {
  heading: string | null;
  fromOrdinal: number;
  toOrdinal: number;
  passages: number;
};

/** Group consecutive same-heading, contiguous-ordinal passages into ranges
 *  (pure). Two non-adjacent runs that happen to share a heading stay separate
 *  ranges — each is independently readable by its ordinal span. */
export function buildSectionOutline(
  chunks: ReadonlyArray<{ ordinal: number; heading: string | null }>,
): SectionRange[] {
  const out: SectionRange[] = [];
  for (const c of chunks) {
    const last = out[out.length - 1];
    if (last && last.heading === c.heading && c.ordinal === last.toOrdinal + 1) {
      last.toOrdinal = c.ordinal;
      last.passages += 1;
    } else {
      out.push({ heading: c.heading, fromOrdinal: c.ordinal, toOrdinal: c.ordinal, passages: 1 });
    }
  }
  return out;
}

/** Pick the passages a section request selects (pure): by `heading` substring
 *  (case-insensitive) OR by an ordinal range. Returns them in ordinal order, or
 *  an error string when the selector matches nothing / is absent. */
export function selectSectionChunks<T extends { ordinal: number; heading: string | null }>(
  chunks: ReadonlyArray<T>,
  sel: { heading?: string; fromOrdinal?: number; toOrdinal?: number },
): T[] | { error: string } {
  const heading = sel.heading?.trim();
  if (heading) {
    const needle = heading.toLowerCase();
    const hits = chunks.filter((c) => (c.heading ?? '').toLowerCase().includes(needle));
    if (hits.length === 0)
      return {
        error: `no passage under a heading matching "${heading}" — call read_section with only node_id to see the outline of available headings`,
      };
    return [...hits].sort((a, b) => a.ordinal - b.ordinal);
  }
  const hasRange = typeof sel.fromOrdinal === 'number' || typeof sel.toOrdinal === 'number';
  if (hasRange) {
    const a0 = typeof sel.fromOrdinal === 'number' ? sel.fromOrdinal : (sel.toOrdinal as number);
    const b0 = typeof sel.toOrdinal === 'number' ? sel.toOrdinal : (sel.fromOrdinal as number);
    const [lo, hi] = a0 <= b0 ? [a0, b0] : [b0, a0];
    const hits = chunks.filter((c) => c.ordinal >= lo && c.ordinal <= hi);
    if (hits.length === 0)
      return {
        error: `no passages in ordinal range ${lo}..${hi} — call read_section with only node_id to see valid ordinals`,
      };
    return [...hits].sort((a, b) => a.ordinal - b.ordinal);
  }
  return {
    error:
      'no selector — pass heading or from_ordinal/to_ordinal, or call with only node_id for the outline',
  };
}

/** Assemble selected passages into one heading-delimited string, capped on a
 *  character budget so a section read can't recreate a whole-file dump (pure).
 *  Reports `nextOrdinal` to continue from when the cap truncates. */
export function assembleSection<
  T extends { ordinal: number; heading: string | null; text: string },
>(
  selected: ReadonlyArray<T>,
  maxChars: number,
): {
  text: string;
  taken: T[];
  truncated: boolean;
  nextOrdinal: number | null;
} {
  const cap = Math.max(2000, Math.min(maxChars, 60000));
  const taken: T[] = [];
  let used = 0;
  let truncated = false;
  for (const c of selected) {
    if (taken.length > 0 && used + c.text.length > cap) {
      truncated = true;
      break;
    }
    taken.push(c);
    used += c.text.length;
  }
  const parts: string[] = [];
  let prevHeading: string | null | undefined;
  for (const c of taken) {
    if (c.heading && c.heading !== prevHeading) parts.push(`## ${c.heading}`);
    parts.push(c.text);
    prevHeading = c.heading;
  }
  const nextOrdinal = truncated ? (selected[taken.length]?.ordinal ?? null) : null;
  return { text: parts.join('\n\n'), taken, truncated, nextOrdinal };
}

export type ReadSectionOptions = {
  ownerId: string;
  nodeId: string;
  heading?: string;
  fromOrdinal?: number;
  toOrdinal?: number;
  maxChars?: number;
  /** Node types the caller may not read; such a node reads as not found. */
  excludeTypes?: readonly string[];
};

export type ReadSectionResult =
  | {
      mode: 'outline';
      node: { id: string; title: string; type: string };
      totalPassages: number;
      totalChars: number;
      sections: SectionRange[];
    }
  | {
      mode: 'section';
      node: { id: string; title: string; type: string };
      heading: string | null;
      ordinals: [number, number];
      passages: number;
      text: string;
      truncated: boolean;
      nextOrdinal: number | null;
    }
  | { error: string };

/** Default character cap for a section read — matches the ~22k-char auto-inject
 *  budget (8 chunks) so a section is comparable, not a back-door whole-file dump. */
const SECTION_DEFAULT_MAX_CHARS = 24000;

/**
 * Read one section of a chunked document. With no selector returns the OUTLINE
 * (heading ranges) so the caller can navigate; with `heading` or an ordinal
 * range returns that section assembled in order, capped. Owner-scoped.
 */
export async function readSection(opts: ReadSectionOptions): Promise<ReadSectionResult> {
  const [node] = await db
    .select({ id: nodes.id, title: nodes.title, type: sql<string>`${nodes.type}` })
    .from(nodes)
    .where(and(eq(nodes.id, opts.nodeId), eq(nodes.ownerId, opts.ownerId)))
    .limit(1);
  if (!node || opts.excludeTypes?.includes(node.type)) return { error: 'node not found' };

  const all = await db
    .select({
      ordinal: contentChunks.ordinal,
      heading: contentChunks.headingPath,
      text: contentChunks.text,
    })
    .from(contentChunks)
    .where(and(eq(contentChunks.nodeId, opts.nodeId), eq(contentChunks.ownerId, opts.ownerId)))
    .orderBy(asc(contentChunks.ordinal));
  if (all.length === 0)
    return {
      error:
        'no indexed passages for this node — it may be short or not yet extracted; use file_read/node_read for the full text',
    };

  const hasSelector =
    !!opts.heading?.trim() ||
    typeof opts.fromOrdinal === 'number' ||
    typeof opts.toOrdinal === 'number';
  if (!hasSelector) {
    return {
      mode: 'outline',
      node,
      totalPassages: all.length,
      totalChars: all.reduce((n, c) => n + c.text.length, 0),
      sections: buildSectionOutline(all),
    };
  }

  const sel = selectSectionChunks(all, {
    heading: opts.heading,
    fromOrdinal: opts.fromOrdinal,
    toOrdinal: opts.toOrdinal,
  });
  if ('error' in sel) return sel;
  const asm = assembleSection(sel, opts.maxChars ?? SECTION_DEFAULT_MAX_CHARS);
  const first = asm.taken[0];
  const last = asm.taken[asm.taken.length - 1];
  // assembleSection always takes ≥1 of a non-empty selection; this guard is for
  // the type-checker (and degrades cleanly if that invariant ever changes).
  if (!first || !last) return { error: 'no passages selected' };
  return {
    mode: 'section',
    node,
    heading: opts.heading?.trim() || null,
    ordinals: [first.ordinal, last.ordinal],
    passages: asm.taken.length,
    text: asm.text,
    truncated: asm.truncated,
    nextOrdinal: asm.nextOrdinal,
  };
}
