/**
 * The plant set's chat history cases (history-cases.ts), end to end through
 * the real context loader, in a scratch database of their own:
 *
 *   BENCH_PG_ADMIN_URL=postgres://postgres:pw@localhost:55441/postgres \
 *   BENCH_OPENROUTER_API_KEY="$(cat ~/.config/mantle-bench/openrouter.key)" \
 *   bun run --cwd server/api bench:history --out=/tmp/hist1
 *
 * For each case: a login of the Admin workspace, its chat recorded as turns
 * of the Admin assistant (the brain's own recordTurn), then
 * loadConversationContext for the new message, as that login's turn. The
 * brain has one model worker that matters here: the decider (Jev), with
 * `history_recall` live, as a fresh brain ships it. Every other memory block
 * is off (no facts, items, passages, digests or corpus map), so the turn
 * embeds nothing and the context is the history alone.
 *
 * Measured per case: the exchanges a reply needs that the history kept and
 * lost, the other exchanges it kept, the history's size, the decider's calls
 * and wall time. Spend: the decider's calls, read from the scratch database's
 * traces (well under one cent a run).
 *
 * Manual runs only, like run.ts: nothing schedules this.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { envDynamic } from '@mantle/config';
import { createMigratedScratchDatabase } from '@mantle/db/test-support';
import { tsCommand } from '@mantle/std/self-spawn';
import { log } from '@mantle/tracing';
import type { BenchModels } from '../haystack';
import { chatOf, historyCases } from './history-cases';
import {
  measure,
  renderHistoryReport,
  type HistoryCaseResult,
  type HistoryRunResult,
} from './history-score';

const SELF = fileURLToPath(import.meta.url);
const logger = log('history');

/** The seed's workers (no extract runs here; the decider is seeded below).
 *  run.ts's defaults, not imported: run.ts starts a run when loaded. */
const MODELS: BenchModels = {
  answer: 'google/gemini-3.1-pro-preview',
  judge: 'google/gemini-2.5-flash-lite',
  extractor: 'google/gemini-3.5-flash-lite',
  embedding: 'openai/text-embedding-3-large',
};

/** The Admin assistant's memory settings: the history alone. */
const HISTORY_MEMORY_CONFIG = {
  history_limit: 20,
  fact_limit: 0,
  content_hit_limit: 0,
  chunk_limit: 0,
  digest_limit: 0,
  corpus_map_limit: 0,
} as const;

/** The decider as a fresh brain seeds it (system manifest), with only the
 *  use this set measures switched on. */
const DECIDER_PARAMS = {
  zdr: true,
  timeout_ms: 1500,
  defer_below: 0.6,
  act_alone_at: 0.9,
  uses: { history_recall: { enabled: true, mode: 'live' as const, threshold: 1.0 } },
};

async function child(out: string): Promise<void> {
  const { closeDb } = await import('@mantle/db');
  try {
    const result = await runCases(envDynamic('BENCH_OPENROUTER_API_KEY') ?? '');
    writeFileSync(join(out, 'history.json'), JSON.stringify(result, null, 2));
  } finally {
    await closeDb();
  }
}

async function runCases(apiKey: string): Promise<HistoryRunResult> {
  const { seedAssistant, seedMember, seedOwner, seedWorker, tracedSpendUsd } =
    await import('../haystack');
  const { loadConversationContext, recordTurn } = await import('@mantle/runtime/agent');
  const { ownerId } = await seedOwner(MODELS, apiKey);
  await seedWorker(ownerId, {
    slug: 'decider',
    name: 'Decider',
    kind: 'decider',
    model: '~typesafe/jev-latest',
    params: DECIDER_PARAMS,
  });
  const { agent } = await seedAssistant(ownerId, 'Admin', {
    slug: 'assistant',
    name: 'Assistant',
    model: MODELS.answer,
    memoryConfig: { ...HISTORY_MEMORY_CONFIG },
  });

  const cases: HistoryCaseResult[] = [];
  for (const c of historyCases()) {
    const loginId = await seedMember(`history-${c.id}@plant.bench.invalid`, 'Admin');
    const chat = chatOf(c);
    for (const e of chat) {
      for (const [direction, text] of [
        ['inbound', e.user],
        ['outbound', e.reply],
      ] as const) {
        await recordTurn({ ownerId, agentId: agent.id, direction, text, loginId });
      }
    }
    const t0 = performance.now();
    const ctx = await loadConversationContext({
      ownerId,
      agent,
      inboundText: c.message,
      includeJournal: false,
      loginId,
    });
    const ms = Math.round(performance.now() - t0);
    const recall = ctx.snapshot.historyRecall;
    // A chat longer than the history limit must have been scored: if not,
    // the decider did not run and no number from this case means anything.
    if (chat.length * 2 > HISTORY_MEMORY_CONFIG.history_limit && !recall)
      throw new Error(`history case ${c.id}: history_recall did not run`);
    cases.push(measure(c, ctx.history, recall, ms));
  }
  return { cases, usd: await tracedSpendUsd(ownerId) };
}

async function parent(argv: string[]): Promise<void> {
  const outArg = argv.find((a) => a.startsWith('--out='))?.slice('--out='.length);
  if (!outArg) throw new Error('--out=<folder> is required');
  const out = resolve(outArg);
  const adminUrl = envDynamic('BENCH_PG_ADMIN_URL');
  const apiKey = envDynamic('BENCH_OPENROUTER_API_KEY');
  if (!adminUrl)
    throw new Error('BENCH_PG_ADMIN_URL is required (a throwaway Postgres superuser URL)');
  if (!apiKey) throw new Error('BENCH_OPENROUTER_API_KEY is required');
  mkdirSync(out, { recursive: true });
  logger.info('migrating a scratch database…');
  const scratch = await createMigratedScratchDatabase(adminUrl);
  try {
    const code = await new Promise<number | null>((done) => {
      const start = tsCommand(SELF, [`--child=${out}`]);
      const p = spawn(start.command, start.args, {
        env: {
          PATH: envDynamic('PATH'),
          HOME: envDynamic('HOME'),
          DATABASE_URL: scratch.url,
          MANTLE_MASTER_KEY: randomBytes(32).toString('base64'),
          BENCH_OPENROUTER_API_KEY: apiKey,
        },
        stdio: ['ignore', 'inherit', 'inherit'],
      });
      p.on('close', done);
    });
    if (code !== 0) throw new Error(`the child exited ${code}`);
  } finally {
    await scratch.drop();
  }
  const result = JSON.parse(readFileSync(join(out, 'history.json'), 'utf8')) as HistoryRunResult;
  const report = renderHistoryReport(result);
  writeFileSync(join(out, 'history.md'), `${report}\n`);
  logger.info(`\n${report}`);
}

const childArg = process.argv.find((a) => a.startsWith('--child='));
(childArg ? child(childArg.slice('--child='.length)) : parent(process.argv.slice(2)))
  .then(() => process.exit(0))
  .catch((err: Error) => {
    logger.error(err.message);
    process.exit(1);
  });
