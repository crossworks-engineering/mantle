/**
 * The search reranker: one rerank model orders the top passages a hybrid
 * passage search found, by how well each answers the query
 * (docs/ai-workers.md, "The Reranker").
 *
 * The rules:
 *  - one switch: the brain's `reranker` AI worker, ON by default (a required
 *    manifest worker). A disabled worker, no key, or a provider with no
 *    rerank adapter: no rerank, and the search runs as it always did. Its
 *    model is the worker's model;
 *  - it runs only inside a search with query text (searchChunksExplained:
 *    the responder's auto-context and the `search_chunks` tool). Never a
 *    trigger, a timer or a backfill;
 *  - it fails open: a timeout (the worker's `timeout_ms`, default 1.5 s), an
 *    error or a bad answer keeps the search's own order. After 3 failures in
 *    a row it is skipped for 5 minutes (the shared breaker), so a dead
 *    endpoint costs 3 waits, not one per turn;
 *  - its cost is recorded by the adapter registry, like every provider call
 *    (docs/spend-recording.md); the decision trace gets the model, the time,
 *    the cost and the order change (`search.rerank`).
 */
import { resolveDefaultWorker } from '@mantle/api-keys';
import type { RerankerParams } from '@mantle/db';
import type { ContextTrace } from '@mantle/client-types';
import { CircuitBreaker, errorMessage, TtlCache } from '@mantle/std';
import { log } from '@mantle/tracing';
import { getRerankAdapter } from '@mantle/voice';

/** Passages reranked when the worker sets no `pool`, and its bounds. */
export const RERANK_POOL = 30;
const POOL_MIN = 5;
const POOL_MAX = 100;

/** The call's ceiling when the worker sets no `timeout_ms`, and its bounds. */
export const RERANK_TIMEOUT_MS = 1500;
const TIMEOUT_MIN_MS = 200;
const TIMEOUT_MAX_MS = 3000;

/** A passage's text as the model reads it is cut here (a passage is up to
 *  about 2,750 characters; the model's limit is far above 30 of these). */
const DOC_MAX_CHARS = 4000;

/** What one rerank needs: the worker's route and its two settings. */
export type RerankRoute = {
  provider: string;
  model: string;
  apiKey: string;
  pool: number;
  timeoutMs: number;
};

/** What the decision trace keeps of a rerank. */
export type RerankTrace = NonNullable<NonNullable<ContextTrace['search']>['rerank']>;

/** A passage as the reranker reads it. */
export type RerankPassage = { title: string; heading: string | null; text: string };

/** The order the model gave (indexes into the passages sent, best first),
 *  or why there is none. */
export type RerankCall = (
  route: RerankRoute,
  query: string,
  documents: readonly string[],
) => Promise<{ order: number[]; usd?: number }>;

const ROUTE_TTL_MS = 30_000;
const routes = new TtlCache<string, RerankRoute | null>({ ttlMs: ROUTE_TTL_MS });
const breaker = new CircuitBreaker(3, 5 * 60_000);

const warn = (message: string) => log('search').warn(message);

const clamp = (v: unknown, lo: number, hi: number, dflt: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : dflt;

/** The worker's settings as numbers in bounds (pure). */
export function rerankSettings(params: RerankerParams | null | undefined): {
  pool: number;
  timeoutMs: number;
} {
  return {
    pool: clamp(params?.pool, POOL_MIN, POOL_MAX, RERANK_POOL),
    timeoutMs: clamp(params?.timeout_ms, TIMEOUT_MIN_MS, TIMEOUT_MAX_MS, RERANK_TIMEOUT_MS),
  };
}

/** The owner's enabled reranker, or null (kept 30 s, a miss too, so a brain
 *  with the switch off pays one query per half minute, not one per search). */
async function realRoute(ownerId: string): Promise<RerankRoute | null> {
  const hit = routes.get(ownerId);
  if (hit !== undefined) return hit;
  let route: RerankRoute | null = null;
  try {
    const r = await resolveDefaultWorker(ownerId, 'reranker');
    if (r.ok && getRerankAdapter(r.worker.provider)) {
      route = {
        provider: r.worker.provider,
        model: r.worker.model,
        apiKey: r.credential.apiKey,
        ...rerankSettings(r.worker.params as RerankerParams | null),
      };
    } else if (r.worker) {
      warn(
        `reranker worker ${r.worker.id} is on but cannot run (${r.ok ? 'no rerank adapter' : r.why}): the search keeps its own order`,
      );
    }
  } catch (err) {
    warn(`reranker not read (${errorMessage(err)}): the search keeps its own order`);
  }
  routes.set(ownerId, route);
  return route;
}

/** The real call: the registry's rerank adapter (it records the spend). */
const adapterCall: RerankCall = async (route, query, documents) => {
  const adapter = getRerankAdapter(route.provider);
  if (!adapter) throw new Error(`provider '${route.provider}' has no rerank adapter`);
  const r = await adapter.rerank({
    apiKey: route.apiKey,
    model: route.model,
    query,
    documents,
    timeoutMs: route.timeoutMs,
  });
  return {
    order: r.order.map((o) => o.index),
    ...(r.reportedCostUsd !== undefined ? { usd: r.reportedCostUsd } : {}),
  };
};

let routeOf: (ownerId: string) => Promise<RerankRoute | null> = realRoute;
let call: RerankCall = adapterCall;

/** Tests only: swap the route and the call (null puts the real ones back),
 *  and forget the kept routes and the breaker. */
export function setRerankerForTests(
  fake: { route: RerankRoute | null; call?: RerankCall } | null,
): void {
  routes.clear();
  breaker.clear();
  routeOf = fake ? async () => fake.route : realRoute;
  call = fake?.call ?? adapterCall;
}

/** The owner's reranker route, or null when the switch is off. */
export function rerankRoute(ownerId: string): Promise<RerankRoute | null> {
  return routeOf(ownerId);
}

/** A passage as one document (pure): title, heading, text, cut. */
export function rerankDocument(p: RerankPassage): string {
  const head = [p.title, p.heading].filter((s): s is string => !!s && !!s.trim()).join('\n');
  const doc = head ? `${head}\n\n${p.text}` : p.text;
  return doc.length > DOC_MAX_CHARS ? doc.slice(0, DOC_MAX_CHARS) : doc;
}

/**
 * The hits in the model's order (pure): the first `pool` hits are ordered by
 * `order` (indexes into them, best first); one the model left out follows
 * in search order, and the hits past the pool follow those. Nothing is
 * dropped. `before` is each output hit's 1-based search rank.
 */
export function applyRerank<T>(
  hits: readonly T[],
  pool: number,
  order: readonly number[],
): { hits: T[]; before: number[] } {
  const head = Math.min(pool, hits.length);
  const seen = new Set<number>();
  const idx: number[] = [];
  for (const i of order) {
    if (Number.isInteger(i) && i >= 0 && i < head && !seen.has(i)) {
      seen.add(i);
      idx.push(i);
    }
  }
  for (let i = 0; i < hits.length; i++) if (!seen.has(i)) idx.push(i);
  return { hits: idx.map((i) => hits[i]!), before: idx.map((i) => i + 1) };
}

/** Race a promise against a deadline: its value, or a rejection. */
async function within<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([p, wait]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Rerank the top `route.pool` of `hits` for `query`. Never throws, never
 * waits past the route's timeout. `ok: false` = keep the search's order;
 * the trace says why.
 */
export async function rerankPassages<T>(
  route: RerankRoute,
  query: string,
  hits: readonly T[],
  passageOf: (h: T) => RerankPassage,
): Promise<{ ok: true; hits: T[]; trace: RerankTrace } | { ok: false; trace: RerankTrace }> {
  const pool = Math.min(route.pool, hits.length);
  const base = { model: route.model, pool };
  if (pool < 2) return { ok: false, trace: { ...base, ms: 0, skipped: 'too few passages' } };
  const key = `${route.provider}/${route.model}`;
  if (!breaker.allow(key)) {
    return { ok: false, trace: { ...base, ms: 0, skipped: 'failing, paused 5 min' } };
  }
  const t0 = performance.now();
  try {
    const docs = hits.slice(0, pool).map((h) => rerankDocument(passageOf(h)));
    const got = await within(call(route, query, docs), route.timeoutMs);
    if (got.order.length === 0) throw new Error('the model returned no order');
    breaker.success(key);
    const out = applyRerank(hits, pool, got.order);
    const ms = Math.round(performance.now() - t0);
    const before = out.before.slice(0, pool);
    return {
      ok: true,
      hits: out.hits,
      trace: {
        ...base,
        ms,
        ...(got.usd !== undefined ? { usd: got.usd } : {}),
        moved: before.filter((r, i) => r !== i + 1).length,
        before,
      },
    };
  } catch (err) {
    const ms = Math.round(performance.now() - t0);
    if (breaker.failure(key)) {
      warn(`reranker ${key} failed 3 times in a row: skipped for 5 min`);
    }
    const why = errorMessage(err).slice(0, 200);
    warn(`rerank failed (${why}): the search kept its own order`);
    return { ok: false, trace: { ...base, ms, failed: why } };
  }
}
