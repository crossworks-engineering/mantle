/**
 * Unit tests for the shared responder-loop core (audit #5c stage 2) — the
 * traced middle every conversational surface (web /assistant, Telegram, Team
 * Chat) runs. Pins the core CONTRACT: the load_context step's standardized
 * retrieval snapshot, the assembled→runToolLoop plumbing, the empty-reply
 * fallback (b3), the prefs-gated thought trail (b4), and the tool-outcome
 * ledger (b5).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Agent } from '@mantle/db';
import type { ConversationContext } from '../agent';
import type { AssembledResponderTurn } from './assemble-turn';

const h = vi.hoisted(() => ({
  loopResult: null as any,
  loopCalls: [] as any[],
  steps: [] as Array<{ name: string; input?: unknown; output?: unknown }>,
  thoughtsOn: false,
  /** Conversations marked by an earlier turn (the conversation_taints rows). */
  marked: new Set<string>(),
  loadedKeys: [] as string[],
}));

vi.mock('../agent', () => ({
  runToolLoop: vi.fn(async (args: any) => {
    h.loopCalls.push(args);
    return h.loopResult;
  }),
  // Real-shaped tally so the b5 assertions are meaningful.
  summarizeToolOutcomes: (records: Array<{ slug: string; error: string | null }>) => {
    const failures = records
      .filter((r) => r.error && r.error !== 'queued_for_approval')
      .map((r) => ({ slug: r.slug, error: r.error! }));
    return {
      calls: records.length,
      succeeded: records.filter((r) => !r.error).length,
      failed: failures.length,
      skipped: 0,
      queued: records.filter((r) => r.error === 'queued_for_approval').length,
      failures,
    };
  },
  resolveBackupAdapter: vi.fn(async () => undefined),
}));

// The agent's scope has its own tests (responder-loop.level.test.ts, the
// W7c chat db test): a login's turn with a helper on no workspace looks up
// the login's Admin workspace, which needs a database. This file is about
// the conversation mark, so the loop runs as is.
vi.mock('../agent/agent-viewer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  withAgentViewer: (_agent: unknown, fn: () => Promise<unknown>) => fn(),
}));

vi.mock('@mantle/content', () => ({
  isStreamThoughtsEnabled: () => h.thoughtsOn,
  isPersistThoughtsEnabled: () => h.thoughtsOn,
}));

vi.mock('@mantle/tracing', () => ({
  step: async (init: any, fn: (handle: any) => Promise<unknown>) => {
    const rec: { name: string; input?: unknown; output?: unknown } = {
      name: init.name,
      input: init.input,
    };
    h.steps.push(rec);
    return fn({ setMeta: () => {}, setOutput: (o: unknown) => (rec.output = o) });
  },
}));

// The taint scan (client logins C4): a stand-in that marks the turn when the
// scanned text names the client request below, and a conversation store
// (C5 audit fix I9) keyed like the real one (conversationTaintKey stays
// real). The real queries: packages/tools/src/client-sourced.db.test.ts.
const CLIENT_TASK = '99999999-9999-4999-8999-999999999999';
vi.mock('@mantle/tools/client-sourced', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadConversationTaint: vi.fn(async (ownerId: string, key: string) => {
    h.loadedKeys.push(key);
    return h.marked.has(key)
      ? {
          clientSourced: true,
          via: 'an earlier turn',
          carried: true,
          conversation: { ownerId, key },
        }
      : { clientSourced: false, conversation: { ownerId, key } };
  }),
  taintFromText: vi.fn(
    async (
      taint: { clientSourced: boolean; via?: string },
      _o: string,
      text: string,
      via: string,
    ) => {
      if (text.includes(CLIENT_TASK)) {
        taint.clientSourced = true;
        taint.via = via;
        const t = taint as { carried?: true; conversation?: { key: string } };
        delete t.carried;
        if (t.conversation) h.marked.add(t.conversation.key);
      }
    },
  ),
}));

import {
  BLOCKED_REPLY_FALLBACK,
  EMPTY_REPLY_FALLBACK,
  TRUNCATED_REPLY_NOTE,
  emptyLoopResult,
  runResponderLoop,
} from './responder-loop';

const AGENT = {
  id: 'agent-1',
  slug: 'saskia',
  model: 'anthropic/claude-sonnet-4.5',
  provider: 'openrouter',
  baseUrl: null,
  viaTailnet: false,
  params: { temperature: 0.7 },
} as unknown as Agent;

const ASSEMBLED = {
  attachedSkills: [],
  effectiveSystemPrompt: 'SYSTEM',
  volatileContext: 'TIME',
  relatedHeartbeatSlugs: [],
  allowedTools: [{ slug: 'search_nodes' }],
  thinkingBudget: 1024,
  delegateTo: ['researcher'],
  resultHandling: null,
  loopOverrides: { maxIterations: 12, maxToolCallsPerTurn: 40 },
} as unknown as AssembledResponderTurn;

function ctxFixture(): ConversationContext {
  return {
    personaNotes: [{ note: 'p' }],
    facts: [{ fact: 'f' }, { fact: 'g' }],
    digests: [{ digest: 'd' }],
    corpusMap: { entries: [{ e: 1 }] },
    contentHits: [],
    chunkHits: [{ c: 1 }],
    relations: [],
    history: [{ role: 'user', text: 'earlier' }],
    snapshot: { items: ['snap'] },
  } as unknown as ConversationContext;
}

function baseOpts(overrides: Record<string, unknown> = {}) {
  const ctx = ctxFixture();
  return {
    ownerId: 'owner-1',
    agent: AGENT,
    adapter: { providerId: 'openrouter', adapterName: 'openrouter-chat' } as never,
    credential: { apiKey: 'sk-test' },
    prefs: { timezone: 'UTC', locale: 'en-GB' },
    logPrefix: '[test]',
    assembled: ASSEMBLED,
    loadContext: async () => ctx,
    buildMessages: (c: ConversationContext) => [
      { role: 'system' as const, content: 'SYSTEM' },
      { role: 'user' as const, content: `q (${c.history.length} turns)` },
    ],
    surface: { kind: 'web' as const },
    ...overrides,
  };
}

beforeEach(() => {
  h.loopResult = {
    reply: 'hi there!',
    messages: [],
    iterations: 1,
    toolCalls: [],
    pendingIds: [],
    artifacts: [],
    tokensOut: 7,
  };
  h.loopCalls = [];
  h.steps = [];
  h.thoughtsOn = false;
});

describe('runResponderLoop', () => {
  it('records the standardized retrieval snapshot in the load_context step', async () => {
    await runResponderLoop(baseOpts({ contextStepExtra: { turnCount: 99 } }) as never);

    const step = h.steps.find((s) => s.name === 'load_context')!;
    expect(step.input).toEqual({ agentId: 'agent-1' });
    expect(step.output).toEqual({
      turnCount: 99, // contextStepExtra wins (team overrides with its thread length)
      digestCount: 1,
      factCount: 2,
      contentHitCount: 0,
      chunkHitCount: 1,
      corpusMapCount: 1,
      relationCount: 0,
      personaNoteCount: 1,
      snapshot: { items: ['snap'] },
    });
  });

  it('threads the assembly + built messages into runToolLoop', async () => {
    const r = await runResponderLoop(baseOpts() as never);

    expect(h.loopCalls).toHaveLength(1);
    const args = h.loopCalls[0];
    expect(args).toMatchObject({
      model: AGENT.model,
      params: { temperature: 0.7 },
      agentDepth: 1,
      delegateTo: ['researcher'],
      thinkingBudget: 1024,
      maxIterations: 12,
      maxToolCallsPerTurn: 40,
      surface: { kind: 'web' },
    });
    expect(args.tools).toEqual([{ slug: 'search_nodes' }]);
    // Messages were built from the LOADED context.
    expect(args.initialMessages[1].content).toBe('q (1 turns)');
    expect(r.reply).toBe('hi there!');
    expect(r.emptyReplySubstituted).toBe(false);
    expect(r.loop.tokensOut).toBe(7);
  });

  it('b3: substitutes the shared fallback for a double-empty reply', async () => {
    h.loopResult.reply = '   ';
    const r = await runResponderLoop(baseOpts() as never);
    expect(r.reply).toBe(EMPTY_REPLY_FALLBACK);
    expect(r.emptyReplySubstituted).toBe(true);
  });

  // A provider content block is a different failure from a model fumble, and
  // EMPTY_REPLY_FALLBACK's advice ("ask again, more narrowly") is wrong for it:
  // the same question gets blocked the same way.
  it('substitutes the BLOCKED fallback when the provider withheld the reply', async () => {
    h.loopResult.reply = '';
    h.loopResult.finishReason = 'content_filter';
    const r = await runResponderLoop(baseOpts() as never);
    expect(r.reply).toBe(BLOCKED_REPLY_FALLBACK);
    expect(r.blockedByProvider).toBe(true);
    expect(r.emptyReplySubstituted).toBe(true);
  });

  it('keeps the ordinary empty-reply fallback when no block was reported', async () => {
    h.loopResult.reply = '';
    const r = await runResponderLoop(baseOpts() as never);
    expect(r.reply).toBe(EMPTY_REPLY_FALLBACK);
    expect(r.blockedByProvider).toBe(false);
  });

  // Truncation keeps every word the model produced — the note is appended, the
  // reply is never replaced.
  it('appends the truncation note when the model hit its token ceiling', async () => {
    h.loopResult.reply = 'The three options are, first';
    h.loopResult.finishReason = 'length';
    const r = await runResponderLoop(baseOpts() as never);
    expect(r.truncated).toBe(true);
    expect(r.reply).toBe('The three options are, first' + TRUNCATED_REPLY_NOTE);
    expect(r.emptyReplySubstituted).toBe(false);
  });

  it('does not annotate a reply that finished normally', async () => {
    h.loopResult.reply = 'all done';
    h.loopResult.finishReason = 'stop';
    const r = await runResponderLoop(baseOpts() as never);
    expect(r.truncated).toBe(false);
    expect(r.reply).toBe('all done');
  });

  // A user Stop legitimately ends a turn mid-sentence. Annotating it would
  // blame the model for something the user did.
  it('does not annotate a stopped turn even if the round reported length', async () => {
    h.loopResult.reply = 'partial';
    h.loopResult.finishReason = 'length';
    const controller = new AbortController();
    controller.abort();
    const r = await runResponderLoop(baseOpts({ abortSignal: controller.signal }) as never);
    expect(r.truncated).toBe(false);
    expect(r.reply).toBe('partial');
  });

  it('a stopped (aborted) turn keeps its partial/empty reply — no substitution', async () => {
    h.loopResult.reply = '';
    const controller = new AbortController();
    controller.abort();
    const r = await runResponderLoop(baseOpts({ abortSignal: controller.signal }) as never);
    expect(r.reply).toBe('');
    expect(r.emptyReplySubstituted).toBe(false);
  });

  it('b4: builds the thought trail only when both persistence prefs are on', async () => {
    h.loopResult.toolCalls = [
      { slug: 'note_create', argsJson: '{"title":"Q3 plan"}', durationMs: 42, error: null },
      { slug: 'search_nodes', argsJson: 'not-json', durationMs: 7, error: null },
    ];
    const off = await runResponderLoop(baseOpts() as never);
    expect(off.persistedThoughts).toEqual([]);

    h.thoughtsOn = true;
    const on = await runResponderLoop(baseOpts() as never);
    expect(on.persistedThoughts).toEqual([
      { kind: 'write', label: 'Saving “Q3 plan” to your notes…', elapsedMs: 42 },
      { kind: 'brain', label: 'Searching your memory core…', elapsedMs: 7 },
    ]);
  });

  it('b5: tallies the tool-outcome ledger whenever any tool ran', async () => {
    const none = await runResponderLoop(baseOpts() as never);
    expect(none.toolStats).toBeNull();

    h.loopResult.toolCalls = [
      { slug: 'search_nodes', argsJson: '{}', durationMs: 5, error: null },
      { slug: 'email_send', argsJson: '{}', durationMs: 9, error: 'smtp down' },
    ];
    const some = await runResponderLoop(baseOpts() as never);
    expect(some.toolStats).toEqual({
      calls: 2,
      succeeded: 1,
      failed: 1,
      skipped: 0,
      queued: 0,
      failures: [{ slug: 'email_send', error: 'smtp down' }],
    });
  });
});

describe('emptyLoopResult', () => {
  it('is the zeroed shape the abort paths synthesize', () => {
    expect(emptyLoopResult()).toEqual({
      reply: '',
      messages: [],
      iterations: 0,
      toolCalls: [],
      pendingIds: [],
      artifacts: [],
      tokensOut: 0,
    });
  });
});

describe('runResponderLoop: client-written text in the retrieval context (plan N18)', () => {
  beforeEach(() => {
    h.marked.clear();
    h.loadedKeys = [];
  });
  const conv = { ownerId: 'owner-1', key: 'agent:agent-1' };

  it('a client request among the content hits taints the turn before any tool runs', async () => {
    const ctx = { ...ctxFixture(), contentHits: [{ nodeId: CLIENT_TASK }] } as never;
    await runResponderLoop(baseOpts({ loadContext: async () => ctx }) as never);
    expect(h.loopCalls[0].taint).toEqual({
      clientSourced: true,
      via: 'context',
      conversation: conv,
    });
  });

  it('the NEXT turn of the conversation starts marked, with nothing client-written in it (I9)', async () => {
    const ctx = { ...ctxFixture(), contentHits: [{ nodeId: CLIENT_TASK }] } as never;
    await runResponderLoop(baseOpts({ loadContext: async () => ctx }) as never);
    // Turn 2: "ok, do what they asked": an ordinary context.
    await runResponderLoop(baseOpts() as never);
    expect(h.loopCalls[1].taint).toMatchObject({ clientSourced: true, carried: true });
    // The owner's conversation with the agent: one key across web and
    // Telegram; a login's conversation with the agent is its own.
    await runResponderLoop(
      baseOpts({ surface: { kind: 'telegram', telegramChatId: '1' } }) as never,
    );
    expect(h.loopCalls[2].taint.clientSourced).toBe(true);
    await runResponderLoop(baseOpts({ surface: { kind: 'team', loginId: 'login-1' } }) as never);
    expect(h.loopCalls[3].taint.clientSourced).toBe(false);
    expect(h.loadedKeys).toEqual([
      'agent:agent-1',
      'agent:agent-1',
      'agent:agent-1',
      'login:login-1:agent:agent-1',
    ]);
  });

  it('a simulation neither starts from nor keeps the mark', async () => {
    h.marked.add('agent:agent-1');
    await runResponderLoop(baseOpts({ conversationTaint: false }) as never);
    expect(h.loopCalls[0].taint).toEqual({ clientSourced: false });
    expect(h.loadedKeys).toEqual([]);
  });

  it('a chunk or a fact from one taints it too', async () => {
    const byChunk = { ...ctxFixture(), chunkHits: [{ nodeId: CLIENT_TASK }] } as never;
    await runResponderLoop(baseOpts({ loadContext: async () => byChunk }) as never);
    h.marked.clear(); // each on its own, not carried from the first
    const byFact = {
      ...ctxFixture(),
      facts: [{ fact: 'x', sourceNodeId: CLIENT_TASK }],
    } as never;
    await runResponderLoop(baseOpts({ loadContext: async () => byFact }) as never);
    expect(h.loopCalls.map((c) => c.taint.clientSourced)).toEqual([true, true]);
    expect(h.loopCalls.map((c) => c.taint.carried)).toEqual([undefined, undefined]);
  });

  it('an ordinary context leaves the turn untainted', async () => {
    await runResponderLoop(baseOpts() as never);
    expect(h.loopCalls[0].taint).toEqual({ clientSourced: false, conversation: conv });
  });

  it('a turn whose history holds a ui result starts having seen the window, and only that one', async () => {
    await runResponderLoop(baseOpts({ historySawWindow: true }) as never);
    await runResponderLoop(baseOpts() as never);
    expect(h.loopCalls[0].taint.sawWindow).toBe(true);
    expect(h.loopCalls[1].taint.sawWindow).toBeUndefined();
  });
});
