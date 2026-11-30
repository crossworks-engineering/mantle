import { asSystem, currentWorkspaceScope, db, nodes, type Node, readsInScopeSql } from '@mantle/db';
import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { withHnswPool } from './hnsw';
import { distanceOrder, hnswFirst, smallScope } from './scope';
import { grantUnionFilter, pgArrayLiteral } from './pg';
import { keywordSql, resolveKeywordQuery } from './keyword-query';
import { envNum } from '@mantle/config';

export { withHnswPool } from './hnsw';
export {
  distanceOrder,
  hnswFirst,
  scopeExactMaxRows,
  scopeNodeIds,
  smallScope,
  type ScopeTable,
} from './scope';
export { grantUnionFilter, peerPerLoginRow, pgArrayLiteral } from './pg';
export {
  SEARCH_LANGUAGES_KEY,
  SEARCH_LANGUAGES_MAX,
  loadSearchLanguages,
  normalizeSearchLanguages,
  parseSearchLanguages,
} from './search-languages';

export {
  goldRank,
  parseEvalCases,
  scoreRanks,
  type RecallEvalCase,
  type RecallScores,
} from './eval';
export {
  GOLD_BODY_KEY,
  GOLD_TITLE_KEY,
  goldNodeKeys,
  matchGoldKeys,
  resolveGold,
  type GoldKey,
  type GoldKeyRow,
  type GoldSpec,
} from './gold-keys';

export {
  searchEntities,
  entityNeighbors,
  entityFacts,
  entityMentions,
  entityRelationsFor,
  graphPath,
  type RelationTriple,
  type EntitySearchOptions,
  type EntityHit,
  type NeighborOptions,
  type Neighbor,
  type FactsOptions,
  type MentionsOptions,
  type EntityMention,
  type GraphPathOptions,
  type GraphHop,
  type GraphPathResult,
  visibleFactSource,
} from './entities';

export {
  RERANK_POOL,
  RERANK_TIMEOUT_MS,
  applyRerank,
  rerankDocument,
  rerankPassages,
  rerankRoute,
  rerankSettings,
  setRerankerForTests,
  type RerankCall,
  type RerankPassage,
  type RerankRoute,
  type RerankTrace,
} from './rerank';

export { resolveSupersededTargets, terminalSuccessors, type SupersededTarget } from './supersede';

export {
  searchChunks,
  searchChunksExplained,
  readSection,
  bestChunkPerNode,
  buildSectionOutline,
  selectSectionChunks,
  assembleSection,
  type ChunkHit,
  type ExplainedChunkHit,
  type ChunkSearchOptions,
  type SectionRange,
  type ReadSectionOptions,
  type ReadSectionResult,
} from './chunks';

export {
  ContextTraceBuilder,
  TRACE_ROW_CAP,
  armFields,
  armOf,
  judgeWhy,
  type ChunkArms,
} from './trace';
export {
  chunkPairSimilarities,
  MAX_CHUNK_PAIR_KEYS,
  type ChunkKey,
  type ChunkPairSimilarity,
} from './chunk-pairs';

export interface SearchOptions {
  ownerId: string;
  q?: string;
  /** Restrict to a branch (ltree prefix, e.g. "printers.suppliers"). */
  branch?: string;
  type?: Node['type'];
  /** Restrict to these node types (plural OR). Composable with `type`. */
  types?: string[];
  /** Node types to leave out (a team surface's hidden types). Applied in
   *  every arm, so a hidden node can never be ranked in. */
  excludeTypes?: readonly string[];
  tags?: string[];
  since?: Date;
  limit?: number;
  /**
   * Hard allowlist of node ids — results are strictly a subset. Used by the
   * federation surface to run hybrid search over exactly the peer's granted
   * set (`peer_shares`), preserving the "no unscoped variant" invariant.
   */
  ids?: string[];
  /**
   * Grant-union allowlist: results must satisfy (id ∈ ids) OR (type ∈ types).
   * The federation surface passes the peer's explicit node grants
   * (`peer_shares`) plus its standing category grants (`peer_share_scopes`)
   * here, so category grants stay a query-time predicate — never materialized
   * into id lists. Both arrays empty ⇒ matches nothing (safe default). The
   * peer-requested `types` filter above remains a separate AND.
   */
  idsOrTypes?: { ids: string[]; types: string[] };
  /**
   * When provided, rank **semantically**: a weighted blend of vector similarity
   * (primary) and full-text rank (a booster for exact-term hits). Without it,
   * `searchNodes` keeps its legacy behaviour — FTS as a hard filter, or recency
   * when there's no `q`. The recall eval (docs/recall-eval.md) measured the
   * legacy FTS-only path at R@1 8% vs vector at 90%, which is why the tool
   * surfaces now pass an embedding.
   */
  queryEmbedding?: number[];
  /**
   * Vector vs FTS weight in the hybrid blend, 0..1. Default 0.7 — vector-led,
   * because the eval showed equal-weight fusion *regresses* against pure vector
   * (the weak FTS arm drags it down). FTS only breaks ties / rescues exact-term
   * queries here; it can't filter a semantically-relevant node out.
   */
  semanticWeight?: number;
  /**
   * Also look for the query's words in the brain's search languages
   * (search-languages.ts): a paid translation on the owner's keys for a
   * new query. Set only where a brain login searches and may spend (the
   * search route, the responder, the search tools outside ownerKeysOff);
   * never for a peer or an eval. Off by default.
   */
  translate?: boolean;
}

const RRF_K = 60;

/** Salience down-weight strength: effective distance = cosine + λ·(1 − salience),
 *  so bulk/marketing mail can't crowd out real content. Non-email nodes are 1.0
 *  (no change). Keep in sync with @mantle/runtime/agent; tunable via env. */
const SALIENCE_LAMBDA = envNum('MANTLE_SALIENCE_LAMBDA');

/**
 * Node search. Two modes:
 *  - **hybrid** (when `queryEmbedding` is set): weighted Reciprocal-Rank Fusion
 *    of a vector-ranked pool and an FTS-ranked pool. Vector is the spine; FTS is
 *    a down-weighted booster. This is what the `search` / `search_nodes` tools
 *    use now.
 *  - **legacy** (no embedding): FTS-as-filter, or recency with no `q`. Kept for
 *    back-compat with callers that don't (yet) embed the query.
 */
export async function searchNodes(opts: SearchOptions): Promise<Node[]> {
  const filters: SQL[] = [eq(nodes.ownerId, opts.ownerId)];
  if (opts.type) filters.push(eq(nodes.type, opts.type));
  if (opts.types?.length)
    filters.push(sql`${nodes.type}::text = any(${pgArrayLiteral(opts.types)}::text[])`);
  if (opts.excludeTypes?.length)
    filters.push(
      sql`${nodes.type}::text <> all(${pgArrayLiteral([...opts.excludeTypes])}::text[])`,
    );
  if (opts.branch) filters.push(sql`${nodes.path} <@ ${opts.branch}::ltree`);
  // Array param via pgArrayLiteral — a raw JS array binds as a plain string
  // under postgres-js and the ::text[] cast throws (see pgArrayLiteral's doc).
  if (opts.tags?.length) filters.push(sql`${nodes.tags} && ${pgArrayLiteral(opts.tags)}::text[]`);
  if (opts.since) filters.push(sql`${nodes.createdAt} >= ${opts.since}`);
  // One array-literal param (`= any`) rather than inArray's one-param-per-id —
  // the federation allowlist can be thousands of granted ids.
  if (opts.ids) filters.push(sql`${nodes.id} = any(${pgArrayLiteral(opts.ids)}::uuid[])`);
  if (opts.idsOrTypes) filters.push(grantUnionFilter(nodes.id, opts.idsOrTypes));
  const limit = opts.limit ?? 50;

  // ── Legacy path: no query vector → FTS hard filter, or recency. ──────────
  if (!opts.queryEmbedding) {
    const conds = [...filters];
    const orderBy = opts.q
      ? sql`ts_rank(${nodes.searchTsv}, plainto_tsquery('english', ${opts.q})) desc`
      : desc(nodes.updatedAt);
    if (opts.q) conds.push(sql`${nodes.searchTsv} @@ plainto_tsquery('english', ${opts.q})`);
    return db
      .select()
      .from(nodes)
      .where(and(...conds))
      .orderBy(orderBy)
      .limit(limit);
  }

  // ── Hybrid path: fuse a vector pool with an FTS pool via weighted RRF. ────
  const pool = Math.min(Math.max(limit * 5, 50), 200);
  const vec = JSON.stringify(opts.queryEmbedding);
  const wVec = opts.semanticWeight ?? 0.7;
  const wFts = 1 - wVec;

  // Salience-adjusted: demote bulk/marketing mail in the vector arm (the
  // dominant RRF contributor) so it falls in rank. The adjustment lives in the
  // OUTER re-rank, not the scan's ORDER BY — an adjusted ORDER BY is not
  // HNSW-eligible and forces a full scan + sort at scale (see hnsw.ts).
  // A workspace scope that holds few items searches exactly (scope.ts): its
  // items by the GIN index on read_ws, ordered by their true distance.
  const exact = await smallScope('nodes');
  const vectorRows = (await withHnswPool(
    pool,
    (tx) =>
      tx.execute(sql`
      select id from (
        select ${nodes.id} as id, ${nodes.salience} as salience,
               ${nodes.embedding} <=> ${vec}::vector as dist
        from ${nodes}
        where ${and(
          ...filters,
          sql`${nodes.embedding} is not null`,
          ...(exact ? [readsInScopeSql()] : []),
        )}
        order by ${distanceOrder(sql`${nodes.embedding} <=> ${vec}::vector`, exact)}
        limit ${pool}
      ) c
      order by dist + ${SALIENCE_LAMBDA} * (1 - salience)
      limit ${pool}
    `),
    { hnswFirst: hnswFirst(exact) },
  )) as unknown as { id: string }[];

  let ftsRows: { id: string }[] = [];
  // Rarest terms ORed (see keyword-query.ts): a long query ANDed matched nothing.
  const kq = opts.q?.trim()
    ? await resolveKeywordQuery(opts.q.trim(), 'nodes', opts.translate ? opts.ownerId : undefined)
    : null;
  if (kq) {
    const kw = keywordSql(nodes.searchTsv, kq);
    const ranked = (n: number) =>
      db
        .select({ id: nodes.id })
        .from(nodes)
        .where(and(...filters, kw.match))
        .orderBy(...kw.order)
        .limit(n);
    if (currentWorkspaceScope() && !exact) {
      // A big workspace scope: the text match is not leakproof, so
      // under the row rule Postgres may not use the text index; it walked
      // every item of the scope and matched each (30 to 40 ms on a large
      // brain copy for one search). The ranked match runs on the narrow
      // system route for ids only (a read), and only the ids the scope reads
      // are kept, re-read in the scope by id, in the match's order. Nothing
      // outside the scope is returned or used.
      // Residual signal (accepted): the candidate pool is cut
      // at pool * 4 on the system pool, so items outside the scope that match
      // the same terms better can push the scope's own matches out of it.
      // How many FTS hits a query gets therefore depends, faintly, on what
      // other workspaces hold (an existence signal by count, never a row).
      const candidates = await asSystem(() => ranked(pool * 4), 'keyword-candidates');
      const ids = candidates.map((r) => r.id);
      const seen = ids.length
        ? new Set(
            (await db.select({ id: nodes.id }).from(nodes).where(inArray(nodes.id, ids))).map(
              (r) => r.id,
            ),
          )
        : new Set<string>();
      ftsRows = candidates.filter((r) => seen.has(r.id)).slice(0, pool);
    } else {
      ftsRows = await ranked(pool);
    }
  }

  const score = new Map<string, number>();
  vectorRows.forEach((r, i) => score.set(r.id, (score.get(r.id) ?? 0) + wVec / (RRF_K + i + 1)));
  ftsRows.forEach((r, i) => score.set(r.id, (score.get(r.id) ?? 0) + wFts / (RRF_K + i + 1)));

  const topIds = [...score.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([id]) => id);
  if (topIds.length === 0) return [];

  const rows = await db
    .select()
    .from(nodes)
    .where(and(eq(nodes.ownerId, opts.ownerId), inArray(nodes.id, topIds)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return topIds.map((id) => byId.get(id)).filter((r): r is Node => Boolean(r));
}
