/**
 * One haystack, end to end, inside its own scratch database (run.ts starts
 * this as a child process with DATABASE_URL pointing at that database):
 *
 *   seed    a brain owner with its Admin workspace, the OpenRouter key, an
 *           extractor worker, the embedding config and a responder that is
 *           the Admin workspace's assistant (no decider: retrieval stays
 *           deterministic)
 *   ingest  each session as a dated note, then extractNode on each, the
 *           same code the extract queue runs (summary, facts, entities,
 *           relations, passages, embeddings)
 *   answer  loadConversationContext for the question, rendered as the
 *           responder would see it, then one answer call and one judge call
 *
 * Spend: extraction cost is read back from the scratch database's traces;
 * answer and judge cost come from OpenRouter's reported usage. The child
 * stops answering once it passes its cap.
 */
import { randomUUID } from 'node:crypto';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { and, eq, sql } from 'drizzle-orm';
import postgres from 'postgres';
import { envDynamic } from '@mantle/config';
import {
  agents,
  aiWorkers,
  db,
  embeddingConfig,
  ensureViewerRoles,
  nodes,
  type Agent,
} from '@mantle/db';
import { ensureRuntimeRoles } from '@mantle/db/runtime-role';
import {
  asSuperuser,
  ensureAdminUsers,
  ensureTestAnchor,
  ensureWorkspace,
} from '@mantle/db/test-support';
import { setApiKey } from '@mantle/api-keys';
import { createNote } from '@mantle/content';
import { clearEmbeddingModelCache } from '@mantle/embeddings';
import { loadConversationContext, resolveRouteAdapter } from '@mantle/runtime/agent';
import { credentialOf } from '@mantle/voice';
import { extractNode } from '../agent/extractor';
import { renderContext } from './context';
import type { BenchQuestion, DatasetName, Haystack } from './datasets';
import type { PlantMeasure } from './plant/score';
import type { AnswerStyle } from './prompts';
import {
  answerPrompt,
  evidenceFound,
  extractFinalAnswer,
  judgePrompt,
  parseVerdict,
  saidMissing,
  sessionToNote,
} from './prompts';

export type BenchModels = {
  answer: string;
  judge: string;
  extractor: string;
  embedding: string;
};

export type QuestionResult = {
  query_id: string;
  category: string;
  question: string;
  gold: string;
  response: string;
  answer: string;
  correct: boolean | null;
  judge_raw: string;
  context_chars: number;
  /** The exact memory context the answer model was given. */
  context: string;
  /** Sessions (0-based) the dataset says hold the answer. */
  evidence_sessions: number[];
  /** How many of them reached the context (a lower bound: see evidenceFound). */
  evidence_found: number;
  /** The answer said the memory lacks it. */
  said_missing: boolean;
  retrieve_ms: number;
  answer_usd: number;
  judge_usd: number;
  error?: string;
  /** The plant set's measures for this case (--dataset=plant). */
  plant?: PlantMeasure;
  /** The plant set: what the search step found (its top results, with the
   *  passage's number in its item and its distance), to read a miss. */
  plant_found?: string[];
};

export type HaystackResult = {
  id: string;
  sessions: number;
  extracted: number;
  extract_failed: number;
  ingest_ms: number;
  /** Event-loop delay during ingest, ms (p50 / p99 / max). A high value means
   *  the process itself, not the provider, held calls up. */
  ingest_loop_delay_ms: { p50: number; p99: number; max: number };
  extract_usd: number;
  questions: QuestionResult[];
  stopped_for_budget: boolean;
  total_usd: number;
  /** The ingest came from a snapshot (--snapshot): no extraction this run. */
  reused_ingest?: boolean;
  /** The plant set: its items, their passages, and how many passages are an
   *  exact copy of another one. */
  plant_world?: { docs: number; chunks: number; copies: number };
};

/**
 * The roles a workspace read runs on. A retrieval inside a workspace scope
 * logs in as `mantle_view_user`, and the read of the assistant's workspace
 * row logs in as the narrow system role. Their passwords come from this
 * run's master key: set them before the first scoped read, on a fresh brain
 * and on a snapshot's copy alike. The roles belong to the whole Postgres
 * server, so two runs at once on one server must not differ in their master
 * key (one run's children share one key).
 */
type Superuser = ReturnType<typeof postgres>;

export async function withSuperuser<T>(fn: (su: Superuser) => Promise<T>): Promise<T> {
  const url = envDynamic('DATABASE_URL');
  if (!url) throw new Error('bench: DATABASE_URL is not set');
  const su = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    return await fn(su);
  } finally {
    await su.end();
  }
}

/**
 * Bring the table statistics up to date. The keyword side of the search
 * reads which words are rare from the statistics that ANALYZE keeps. On a
 * box, autovacuum keeps them current. A bench database is asked seconds
 * after its ingest, and a copy of a snapshot is never analyzed again: without
 * this, the search results depend on the moment the snapshot was made.
 */
export async function analyzeDatabase(): Promise<void> {
  await withSuperuser(async (su) => {
    await su`analyze`;
  });
}

async function ensureRoles(su: Superuser): Promise<void> {
  const masterKey = envDynamic('MANTLE_MASTER_KEY') ?? null;
  await ensureViewerRoles(su, masterKey);
  await ensureRuntimeRoles(su, masterKey, { login: true });
}

/**
 * The brain's owner, its Admin workspace, the OpenRouter key, the extractor
 * worker and the embedding config. No assistant yet: seedAssistant adds one.
 */
export async function seedOwner(
  models: BenchModels,
  apiKey: string,
): Promise<{ ownerId: string; adminWs: string }> {
  const { ownerId, adminWs } = await withSuperuser(async (su) => {
    const owner = await ensureTestAnchor(su);
    await ensureRoles(su);
    return { ownerId: owner, adminWs: await ensureAdminUsers(su, []) };
  });
  await setApiKey(ownerId, 'openrouter', 'default', apiKey);
  await seedWorker(ownerId, {
    slug: 'extractor',
    name: 'Extractor',
    kind: 'extractor',
    model: models.extractor,
    params: { extract_facts: true },
  });
  await db.insert(embeddingConfig).values({
    ownerId,
    model: models.embedding,
    dimensions: 768,
    primaryProvider: 'openrouter',
  });
  clearEmbeddingModelCache(ownerId);
  return { ownerId, adminWs };
}

/** A default AI worker of the scratch brain, on OpenRouter. */
export async function seedWorker(
  ownerId: string,
  o: Pick<typeof aiWorkers.$inferInsert, 'slug' | 'name' | 'kind' | 'model' | 'params'> & {
    /** The worker's own key, for a worker resolved by its key (the reranker). */
    apiKeyId?: string;
  },
): Promise<void> {
  await db.insert(aiWorkers).values({ ownerId, provider: 'openrouter', isDefault: true, ...o });
}

/** The name of the brain's Admin workspace, as ensureAdminUsers makes it. */
const ADMIN_WORKSPACE = 'Admin';

/**
 * A responder that is the assistant of the workspace named `workspace`
 * (made when missing). An assistant answers in its workspace and reads what
 * that workspace reads: one in no workspace has nothing to answer in, and
 * the context loader refuses it.
 */
export async function seedAssistant(
  ownerId: string,
  workspace: string,
  o: { slug: string; name: string; model: string; memoryConfig: Record<string, unknown> },
): Promise<{ agent: Agent; wsId: string }> {
  const [made] = await db
    .insert(agents)
    .values({
      ownerId,
      slug: o.slug,
      name: o.name,
      role: 'responder',
      provider: 'openrouter',
      model: o.model,
      systemPrompt: '',
      // Empty = the code defaults, which match what onboarding seeds. A run can
      // set the retrieval limits a real brain's agent carries (chunk_limit,
      // content_hit_limit, fact_limit, ...).
      memoryConfig: o.memoryConfig,
    })
    .returning();
  if (!made) throw new Error('bench: agent insert returned no row');
  const wsId = await withSuperuser((su) =>
    ensureWorkspace(su, workspace, { assistantId: made.id }),
  );
  const [agent] = await db.select().from(agents).where(eq(agents.id, made.id));
  if (agent?.workspaceId !== wsId) throw new Error(`bench: assistant ${o.slug} got no workspace`);
  return { agent, wsId };
}

/** A member login that is a user of one workspace, and of no other. */
export async function seedMember(email: string, workspace: string): Promise<string> {
  const id = randomUUID();
  await asSuperuser()`insert into auth.users (id, email, password_hash, role) values (${id}, ${email}, 'x', 'member')`;
  await withSuperuser((su) => ensureWorkspace(su, workspace, { logins: [id] }));
  return id;
}

async function seedBrain(
  models: BenchModels,
  apiKey: string,
  memoryConfig: Record<string, unknown>,
): Promise<{ ownerId: string; agent: Agent }> {
  const { ownerId } = await seedOwner(models, apiKey);
  const { agent } = await seedAssistant(ownerId, ADMIN_WORKSPACE, {
    slug: 'assistant',
    name: 'Assistant',
    model: models.answer,
    memoryConfig,
  });
  return { ownerId, agent };
}

/**
 * A snapshot's brain, made ready for this run (--snapshot reuse): the owner
 * and the responder it was seeded with. The API key is sealed again (the
 * master key is new each run) and the agent takes this run's answer model and
 * memory_config.
 */
/** A snapshot's owner, with the key sealed again and the read roles set
 *  for this run's master key. */
export async function reuseOwner(apiKey: string): Promise<string> {
  const owners = (await db.execute(
    sql`select id from auth.users where is_owner limit 1`,
  )) as unknown as Array<{ id: string }>;
  const ownerId = owners[0]?.id;
  if (!ownerId) throw new Error('bench: the snapshot has no owner');
  await withSuperuser(ensureRoles);
  await setApiKey(ownerId, 'openrouter', 'default', apiKey);
  clearEmbeddingModelCache(ownerId);
  return ownerId;
}

/** A snapshot's assistant, with this run's answer model and memory_config. */
export async function reuseAssistant(
  ownerId: string,
  slug: string,
  model: string,
  memoryConfig: Record<string, unknown>,
): Promise<Agent> {
  const [agent] = await db
    .update(agents)
    .set({ model, memoryConfig })
    .where(and(eq(agents.ownerId, ownerId), eq(agents.slug, slug)))
    .returning();
  if (!agent) throw new Error(`bench: the snapshot has no assistant ${slug}`);
  return agent;
}

async function reuseBrain(
  models: BenchModels,
  apiKey: string,
  memoryConfig: Record<string, unknown>,
): Promise<{ ownerId: string; agent: Agent; extracted: number }> {
  const ownerId = await reuseOwner(apiKey);
  const agent = await reuseAssistant(ownerId, 'assistant', models.answer, memoryConfig);
  const counted = (await db.execute(
    sql`select count(*)::int as n from ${nodes}
        where ${nodes.ownerId} = ${ownerId} and ${nodes.tags} @> ARRAY['bench-session']::text[]
          and (${nodes.data}->>'summary') is not null`,
  )) as unknown as Array<{ n: number }>;
  return { ownerId, agent, extracted: Number(counted[0]?.n ?? 0) };
}

async function ingest(
  ownerId: string,
  haystack: Haystack,
  concurrency: number,
  maxUsd: number,
): Promise<{ extracted: number; failed: number; stopped: boolean }> {
  const ids: string[] = [];
  for (const [i, session] of haystack.sessions.entries()) {
    const note = await createNote(ownerId, {
      ...sessionToNote(session, i),
      tags: ['bench-session'],
    });
    // Date the node when the session happened: recency ranking reads it.
    if (session.date) {
      await db
        .update(nodes)
        .set({ createdAt: session.date, updatedAt: session.date })
        .where(eq(nodes.id, note.id));
    }
    ids.push(note.id);
  }
  return extractAll(ownerId, ids, concurrency, maxUsd);
}

/** extractNode on each item, a few at a time, as the extract queue does. */
export async function extractAll(
  ownerId: string,
  ids: readonly string[],
  concurrency: number,
  maxUsd: number,
): Promise<{ extracted: number; failed: number; stopped: boolean }> {
  let extracted = 0;
  let failed = 0;
  let next = 0;
  let stopped = false;
  const worker = async () => {
    while (next < ids.length && !stopped) {
      // The spend cap holds during ingest too: check it every few items.
      if (next > 0 && next % 5 === 0 && (await tracedSpendUsd(ownerId)) >= maxUsd) {
        stopped = true;
        break;
      }
      const id = ids[next++]!;
      try {
        await extractNode(id, ownerId);
        extracted++;
      } catch (err) {
        failed++;
        console.error(`[bench] extract failed for ${id}: ${(err as Error).message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  return { extracted, failed, stopped };
}

export async function tracedSpendUsd(ownerId: string): Promise<number> {
  const rows = (await db.execute(
    sql`select coalesce(sum(cost_micro_usd), 0)::bigint as micro from traces where owner_id = ${ownerId}`,
  )) as unknown as Array<{ micro: string | number }>;
  return Number(rows[0]?.micro ?? 0) / 1e6;
}

type Call = { text: string; usd: number };

export async function callModel(
  ownerId: string,
  model: string,
  system: string,
  user: string,
  maxTokens: number,
): Promise<Call> {
  const route = await resolveRouteAdapter(ownerId, {
    provider: 'openrouter',
    model,
    apiKeyId: null,
    baseUrl: null,
    viaTailnet: false,
    configuredBy: null,
  });
  const res = await route.adapter.chat({
    ...credentialOf(route),
    model: route.model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    temperature: 0,
    maxTokens,
    maxRetries: 3,
  });
  return { text: res.text ?? '', usd: res.reportedCostUsd ?? 0 };
}

async function askOne(
  dataset: DatasetName,
  ownerId: string,
  agent: Agent,
  models: BenchModels,
  q: BenchQuestion,
  style: AnswerStyle,
  retrieveOnly = false,
): Promise<QuestionResult> {
  const base = {
    query_id: q.id,
    category: q.category,
    question: q.question,
    gold: q.answer,
  };
  const t0 = performance.now();
  const ctx = await loadConversationContext({ ownerId, agent, inboundText: q.question });
  const context = renderContext(ctx, models.answer);
  // Evidence is checked on the retrieved blocks only, never the corpus map.
  const retrieved = renderContext(ctx, models.answer, { withCorpusMap: false });
  const retrieveMs = Math.round(performance.now() - t0);
  if (retrieveOnly) {
    // Reach only: what the context holds, no answer and no judge.
    return {
      ...base,
      response: '',
      answer: '',
      correct: null,
      judge_raw: '',
      context_chars: context.length,
      context,
      evidence_sessions: q.evidence,
      evidence_found: evidenceFound(retrieved, q.evidence),
      said_missing: false,
      retrieve_ms: retrieveMs,
      answer_usd: 0,
      judge_usd: 0,
    };
  }
  const prompt = answerPrompt(q, context, style);
  const answered = await callModel(ownerId, models.answer, prompt.system, prompt.user, 8000);
  const answer = extractFinalAnswer(answered.text);
  // The judge grades the final answer, as the published harnesses do. Its
  // reply can stop short of the label (7 of 762 in the first infer run cut
  // off at "The generated answer correctly"): allow a long reply, and ask once
  // more when no verdict can be read. Both calls are paid for.
  const judge = () =>
    callModel(
      ownerId,
      models.judge,
      'You are a careful grader. Follow the instructions exactly.',
      judgePrompt(dataset, q, answer),
      2000,
    );
  let judged = await judge();
  let verdict = parseVerdict(dataset, judged.text);
  let judgeUsd = judged.usd;
  if (verdict === null) {
    judged = await judge();
    verdict = parseVerdict(dataset, judged.text);
    judgeUsd += judged.usd;
  }
  return {
    ...base,
    response: answered.text,
    answer,
    correct: verdict,
    judge_raw: judged.text,
    context_chars: context.length,
    context,
    evidence_sessions: q.evidence,
    evidence_found: evidenceFound(retrieved, q.evidence),
    said_missing: saidMissing(answer),
    retrieve_ms: retrieveMs,
    answer_usd: answered.usd,
    judge_usd: judgeUsd,
  };
}

export async function runHaystack(opts: {
  dataset: DatasetName;
  haystack: Haystack;
  models: BenchModels;
  apiKey: string;
  maxUsd: number;
  extractConcurrency: number;
  /** Ingest and extract, ask nothing: a cheap run for extraction checks. */
  ingestOnly?: boolean;
  /** The responder agent's memory_config (retrieval limits). Default {}. */
  memoryConfig?: Record<string, unknown>;
  answerStyle?: AnswerStyle;
  /** The database is a snapshot's copy, already ingested: skip seed and
   *  ingest (--snapshot). */
  reuseIngest?: boolean;
  /** Retrieve and record the context; no answer or judge call. */
  retrieveOnly?: boolean;
}): Promise<HaystackResult> {
  const { dataset, haystack, models } = opts;
  const reused = opts.reuseIngest
    ? await reuseBrain(models, opts.apiKey, opts.memoryConfig ?? {})
    : null;
  const { ownerId, agent } =
    reused ?? (await seedBrain(models, opts.apiKey, opts.memoryConfig ?? {}));
  const t0 = performance.now();
  const loop = monitorEventLoopDelay({ resolution: 20 });
  loop.enable();
  const ingested = reused
    ? {
        extracted: reused.extracted,
        failed: haystack.sessions.length - reused.extracted,
        stopped: false,
      }
    : await ingest(ownerId, haystack, opts.extractConcurrency, opts.maxUsd);
  loop.disable();
  const ms = (ns: number) => Math.round(ns / 1e6);
  const loopDelay = {
    p50: ms(loop.percentile(50)),
    p99: ms(loop.percentile(99)),
    max: ms(loop.max),
  };
  const { extracted, failed } = ingested;
  const ingestMs = Math.round(performance.now() - t0);
  // A reused ingest was paid for by the run that made the snapshot.
  const extractUsd = reused ? 0 : await tracedSpendUsd(ownerId);
  let spent = extractUsd;
  const questions: QuestionResult[] = [];
  let stopped = ingested.stopped;
  for (const q of opts.ingestOnly ? [] : haystack.questions) {
    if (stopped || spent >= opts.maxUsd) {
      stopped = true;
      break;
    }
    try {
      const r = await askOne(
        dataset,
        ownerId,
        agent,
        models,
        q,
        opts.answerStyle ?? 'infer',
        opts.retrieveOnly,
      );
      spent += r.answer_usd + r.judge_usd;
      questions.push(r);
    } catch (err) {
      questions.push({
        query_id: q.id,
        category: q.category,
        question: q.question,
        gold: q.answer,
        response: '',
        answer: '',
        correct: null,
        judge_raw: '',
        context_chars: 0,
        context: '',
        evidence_sessions: q.evidence,
        evidence_found: 0,
        said_missing: false,
        retrieve_ms: 0,
        answer_usd: 0,
        judge_usd: 0,
        error: (err as Error).message,
      });
    }
  }
  return {
    id: haystack.id,
    sessions: haystack.sessions.length,
    extracted,
    extract_failed: failed,
    ingest_ms: ingestMs,
    ingest_loop_delay_ms: loopDelay,
    extract_usd: extractUsd,
    questions,
    stopped_for_budget: stopped,
    total_usd: spent,
    ...(reused ? { reused_ingest: true } : {}),
  };
}
