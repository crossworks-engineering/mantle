/**
 * The plant set, end to end, inside its own scratch database (run.ts starts
 * this as a child process, as it does a haystack):
 *
 *   world    two workspaces, their assistants and members, the documents
 *            and the follow-up chats (world.ts), or a snapshot's copy
 *   ask      for each case, as the login that asks it:
 *              1. the automatic context: loadConversationContext, as a
 *                 workspace assistant's turn calls it
 *              2. the retrieval step: the passage search with the question
 *                 as the query, in the same workspace scope, as the
 *                 search_chunks tool runs it (with the brain's reranker
 *                 when --reranker is set), then the optional rerank module
 *            and, unless --retrieve-only, one answer call and one judge call
 *
 * The context runs first and pays the query embedding, as a real turn does;
 * the search then reads that embedding from the cache, so its time is the
 * search alone.
 */
import { isAbsolute, resolve } from 'node:path';
import { and, eq, sql } from 'drizzle-orm';
import { aiWorkers, db } from '@mantle/db';
import { setApiKey } from '@mantle/api-keys';
import { teamHiddenNodeTypes } from '@mantle/content-core/profile-projections';
import { embed } from '@mantle/embeddings';
import { loadConversationContext, withAgentViewer } from '@mantle/runtime/agent';
import { searchChunksExplained, setRerankerForTests } from '@mantle/search';
import { log } from '@mantle/tracing';
import { renderContext } from '../context';
import {
  analyzeDatabase,
  callModel,
  seedWorker,
  tracedSpendUsd,
  type BenchModels,
  type HaystackResult,
  type QuestionResult,
} from '../haystack';
import { extractFinalAnswer, judgePrompt, parseVerdict, saidMissing } from '../prompts';
import { PLANT_ID, plantCases, toBenchQuestion, type PlantCase } from './cases';
import { plantDocs, type PlantDoc } from './docs';
import {
  goldTitles,
  measureCase,
  norm,
  reorder,
  SEARCH_K,
  type PlantContext,
  type Reranker,
} from './score';
import {
  buildWorld,
  checkWorld,
  loginOf,
  PLANT_MEMORY_CONFIG,
  reuseWorld,
  summarizeThreads,
  type PlantWorld,
} from './world';

/** The answer prompt around the context of a workspace assistant's turn. */
export function plantAnswerPrompt(
  question: string,
  context: string,
): { system: string; user: string } {
  const system = [
    'You answer questions about a plant, using only the memory context below.',
    'Equipment tags and document numbers must match exactly: P-101A is not P-101B.',
    'If the memory does not contain the answer, say so plainly instead of guessing.',
    'End with one line that starts with "Answer:" and gives the short final answer.',
    '',
    '# Memory context',
    context || '(nothing was retrieved)',
  ].join('\n');
  return { system, user: question };
}

/** --rerank=<module>: a file whose default export is a Reranker. */
async function loadReranker(path: string | undefined): Promise<Reranker | null> {
  if (!path) return null;
  const mod = (await import(isAbsolute(path) ? path : resolve(path))) as { default?: unknown };
  if (typeof mod.default !== 'function')
    throw new Error(`--rerank: ${path} has no default export that is a function`);
  return mod.default as Reranker;
}

/** Does a chunk of a gold document hold the needle? False: the case is
 *  broken (the document changed, or the chunker cut the needle). */
async function needleInCorpus(
  ownerId: string,
  c: PlantCase,
  docs: readonly PlantDoc[],
): Promise<boolean | null> {
  if (!c.needle) return null;
  const titles = goldTitles(c, docs).flat();
  const rows = (await db.execute(sql`
    select c.text from content_chunks c join nodes n on n.id = c.node_id
     where n.owner_id = ${ownerId} and n.title in ${titles}`)) as unknown as Array<{
    text: string;
  }>;
  const needle = norm(c.needle);
  return rows.some((r) => norm(r.text).includes(needle));
}

/** The brain's reranker over this run, from the decision traces: calls,
 *  billed USD, and each call's ms (context and search, both). */
const benchRerank = { calls: 0, failed: 0, usd: 0, ms: [] as number[] };

function countRerank(
  r: { ms: number; usd?: number; failed?: string; before?: number[] } | undefined,
): void {
  if (!r || (!r.before && !r.failed)) return;
  benchRerank.calls++;
  if (r.failed) benchRerank.failed++;
  benchRerank.usd += r.usd ?? 0;
  benchRerank.ms.push(r.ms);
}

/**
 * The brain's reranker worker for this run (--reranker=<model>): one enabled
 * row on the bench key, or none. The search and the context then run the
 * shipped rerank step (packages/search rerank.ts) as a brain with the
 * switch on does.
 */
async function setBenchReranker(
  ownerId: string,
  apiKey: string,
  model: string | undefined,
  pool: number,
): Promise<void> {
  await db
    .delete(aiWorkers)
    .where(and(eq(aiWorkers.ownerId, ownerId), eq(aiWorkers.kind, 'reranker')));
  if (model) {
    const key = await setApiKey(ownerId, 'openrouter', 'default', apiKey);
    await seedWorker(ownerId, {
      slug: 'reranker',
      name: 'Reranker',
      kind: 'reranker',
      model,
      apiKeyId: key.id,
      params: { pool, timeout_ms: 1500 },
    });
  }
  // The route is kept 30 s per owner: read the new row now.
  setRerankerForTests(null);
}

async function askCase(o: {
  world: PlantWorld;
  docs: readonly PlantDoc[];
  c: PlantCase;
  models: BenchModels;
  rerank: Reranker | null;
  rerankPool: number;
  retrieveOnly: boolean;
}): Promise<QuestionResult> {
  const { world, c, models } = o;
  const { ownerId } = world;
  const agent = world.agents[c.as === 'buyer' ? 'contracts' : 'plant'];
  const loginId = world.logins[loginOf(c)]!;
  const historyLimit = Number(
    (agent.memoryConfig as { history_limit?: number } | null)?.history_limit ?? 20,
  );

  // 1. The automatic context, with the arguments a workspace assistant's
  // turn gives (run-team-turn.ts): the member's login, no journal, the
  // thread's last turns for a short follow-up.
  const t0 = performance.now();
  const ctx = await loadConversationContext({
    ownerId,
    agent,
    inboundText: c.question,
    includeJournal: false,
    excludeNodeTypes: teamHiddenNodeTypes(false),
    loginId,
    loadHistory: false,
    ...(c.history ? { recentTurnTexts: c.history.slice(-historyLimit) } : {}),
  });
  const ctxMs = Math.round(performance.now() - t0);
  const context: PlantContext = {
    passages: ctx.chunkHits.map((h) => ({ title: h.title, text: h.text })),
    hits: ctx.contentHits.map((h) => h.title),
    facts: ctx.facts.map((f) => f.content),
    map: ctx.corpusMap.entries.map((e) => e.title),
  };

  // 2. The retrieval step: the passage search, as the search_chunks tool
  // runs it, in the same workspace scope.
  const vector = await embed(ownerId, c.question.slice(0, 2000));
  const t1 = performance.now();
  const explained = await withAgentViewer(
    agent,
    () =>
      searchChunksExplained({
        ownerId,
        embedding: vector,
        q: c.question,
        limit: o.rerank ? o.rerankPool : SEARCH_K,
        excludeSystemOrigin: true,
      }),
    { loginId },
  );
  let found = explained.hits;
  const searchMs = Math.round(performance.now() - t1);
  const shipped = explained.search.rerank;
  countRerank(ctx.snapshot.trace?.search?.rerank);
  countRerank(shipped);
  let rerankMs = shipped?.ms ?? 0;
  if (o.rerank) {
    const idOf = (h: (typeof found)[number]) => `${h.nodeId}:${h.ordinal}`;
    const t2 = performance.now();
    const order = await o.rerank({
      query: c.question,
      passages: found.map((h) => ({
        id: idOf(h),
        title: h.nodeTitle,
        heading: h.headingPath,
        text: h.text,
      })),
    });
    rerankMs = Math.round(performance.now() - t2);
    found = reorder(found, idOf, order);
  }
  const search = found.slice(0, SEARCH_K).map((h) => ({ title: h.nodeTitle, text: h.text }));

  const rendered = renderContext(ctx, models.answer);
  const base = {
    query_id: c.id,
    category: c.group,
    question: c.question,
    gold: c.answer,
    context_chars: rendered.length,
    context: rendered,
    evidence_sessions: [],
    evidence_found: 0,
    retrieve_ms: ctxMs,
    plant_found: found
      .slice(0, SEARCH_K)
      .map((h) => `${h.nodeTitle} #${h.ordinal} (${h.distance.toFixed(3)})`),
  };
  const got = {
    search,
    context,
    needleInCorpus: await needleInCorpus(ownerId, c, o.docs),
    searchMs,
    ctxMs,
    reranked: o.rerank !== null || (shipped !== undefined && shipped.before !== undefined),
    rerankMs,
  };
  if (o.retrieveOnly) {
    return {
      ...base,
      response: '',
      answer: '',
      correct: null,
      judge_raw: '',
      said_missing: false,
      answer_usd: 0,
      judge_usd: 0,
      plant: measureCase(c, o.docs, got),
    };
  }
  const prompt = plantAnswerPrompt(c.question, rendered);
  const answered = await callModel(ownerId, models.answer, prompt.system, prompt.user, 4000);
  const answer = extractFinalAnswer(answered.text);
  // The bench's own judge (LongMemEval's checks): a standard check for an
  // answer, the abstention check for `none` and `denied`. No new judge.
  const q = toBenchQuestion(c);
  const judged = await callModel(
    ownerId,
    models.judge,
    'You are a careful grader. Follow the instructions exactly.',
    judgePrompt('plant', q, answered.text),
    2000,
  );
  return {
    ...base,
    response: answered.text,
    answer,
    correct: parseVerdict('plant', judged.text),
    judge_raw: judged.text,
    said_missing: saidMissing(answer),
    answer_usd: answered.usd,
    judge_usd: judged.usd,
    // The plain check reads the final answer, not the reasoning before it.
    plant: measureCase(c, o.docs, { ...got, answer }),
  };
}

export async function runPlant(opts: {
  models: BenchModels;
  apiKey: string;
  maxUsd: number;
  extractConcurrency: number;
  ingestOnly?: boolean;
  memoryConfig?: Record<string, unknown>;
  reuseIngest?: boolean;
  retrieveOnly?: boolean;
  /** Only these case ids (--cases). */
  only?: string[];
  /** A module with a rerank step, and the pool it gets (--rerank). */
  rerank?: string;
  rerankPool?: number;
  /** The brain's own reranker worker on this model (--reranker), with
   *  `rerankPool` as its pool. Unset: the brain has none. */
  reranker?: string;
}): Promise<HaystackResult> {
  const { models } = opts;
  const memoryConfig = { ...PLANT_MEMORY_CONFIG, ...opts.memoryConfig };
  const docs = plantDocs();
  const rerank = await loadReranker(opts.rerank);
  const t0 = performance.now();
  let world: PlantWorld;
  let extracted = docs.length;
  let failed = 0;
  let stopped = false;
  if (opts.reuseIngest) {
    world = await reuseWorld({ models, apiKey: opts.apiKey, memoryConfig });
  } else {
    const built = await buildWorld({
      models,
      apiKey: opts.apiKey,
      memoryConfig,
      extractConcurrency: opts.extractConcurrency,
      maxUsd: opts.maxUsd,
    });
    ({ world, extracted, failed, stopped } = built);
  }
  const ingestMs = Math.round(performance.now() - t0);
  // What this run paid before the first question. A reused ingest was paid
  // for by the run that made the snapshot: count only what is new.
  const before = opts.reuseIngest ? await tracedSpendUsd(world.ownerId) : 0;
  if (!opts.ingestOnly) await summarizeThreads(world);
  // After the last write to the corpus, and on a snapshot's copy too.
  await analyzeDatabase();
  const extractUsd = (await tracedSpendUsd(world.ownerId)) - before;
  const state = await checkWorld(world.ownerId);
  await setBenchReranker(world.ownerId, opts.apiKey, opts.reranker, opts.rerankPool ?? 30);

  let spent = extractUsd;
  const questions: QuestionResult[] = [];
  const cases = plantCases().filter((c) => !opts.only?.length || opts.only.includes(c.id));
  for (const c of opts.ingestOnly ? [] : cases) {
    if (stopped || spent >= opts.maxUsd) {
      stopped = true;
      break;
    }
    try {
      const r = await askCase({
        world,
        docs,
        c,
        models,
        rerank,
        rerankPool: opts.rerankPool ?? 30,
        retrieveOnly: Boolean(opts.retrieveOnly),
      });
      spent += r.answer_usd + r.judge_usd;
      questions.push(r);
    } catch (err) {
      // A case that cannot run is a failed run, never a quiet zero: a
      // missing number would read as a retrieval miss.
      // A failed query carries the database's own reason as its cause.
      const why =
        (err as Error).cause instanceof Error ? `: ${((err as Error).cause as Error).message}` : '';
      throw new Error(`plant set: case ${c.id} failed: ${(err as Error).message}${why}`, {
        cause: err,
      });
    }
  }
  if (benchRerank.calls > 0) {
    const ms = [...benchRerank.ms].sort((a, b) => a - b);
    const at = (q: number) => ms[Math.min(ms.length - 1, Math.floor(q * ms.length))] ?? 0;
    log('bench').info(
      `the brain's reranker: ${benchRerank.calls} calls, ${benchRerank.failed} failed, ` +
        `$${benchRerank.usd.toFixed(5)}, ms median ${at(0.5)} p90 ${at(0.9)} max ${at(1)}`,
    );
    spent += benchRerank.usd;
  }
  return {
    id: PLANT_ID,
    sessions: docs.length,
    extracted,
    extract_failed: failed,
    ingest_ms: ingestMs,
    ingest_loop_delay_ms: { p50: 0, p99: 0, max: 0 },
    extract_usd: extractUsd,
    questions,
    stopped_for_budget: stopped,
    total_usd: spent,
    plant_world: state,
    ...(opts.reuseIngest ? { reused_ingest: true } : {}),
  };
}
