/**
 * Runtime implementation of the `invoke_agent` builtin's bridge target.
 *
 * Both `server/api` (Telegram responder) and `server/web` (/assistant)
 * call `registerAgentInvoker(invokeAgent)` at boot, so the
 * `invoke_agent` builtin in @mantle/tools can synchronously hand a
 * one-shot prompt to a different agent and get back its final text.
 *
 * Design properties:
 *   - Child runs as its own trace (kind='manual', subject_kind='child_agent').
 *     The parent's invoke_agent step records `child_trace_id` for
 *     navigation; the child's trace owns its full cost. /debug
 *     aggregates over `traces.cost_micro_usd` keep adding up
 *     correctly — no double-count.
 *   - Child sees a fresh conversation (system prompt + the parent's
 *     prompt as the single user turn). The parent's history is
 *     intentionally NOT forwarded — delegation is one-shot.
 *   - Child inherits the depth+1 the bridge passes in. runToolLoop
 *     refuses to start if that's already over MAX_AGENT_DEPTH —
 *     defence-in-depth in case a caller routes around the dispatch
 *     guard.
 *   - Each child uses its own API key, model, params, skills, and
 *     tool allowlist — exactly what the agent row says, no
 *     inheritance from the parent. That's the whole point of
 *     delegation.
 */

import { and, eq } from 'drizzle-orm';
import {
  db,
  agents,
  bumpAgentUsage,
  type Agent,
  type AgentMemoryConfig,
  type AgentParams,
} from '@mantle/db';
import { currentTrace, startTrace } from '@mantle/tracing';
import type { AgentInvoker, InvokeAgentResult } from '@mantle/tools';
import {
  MAX_AGENT_DEPTH,
  MAX_TERMINAL_EDGE_DEPTH,
  builtinPolicy,
  checkWorkspaceDelegate,
  childMaxIterations,
  delegationTurnOf,
  isOwnerSurface,
  isTerminalDelegateConfig,
  sharedWorkspacesBlock,
  turnDelegates,
  workspaceChildDrop,
} from '@mantle/tools';
import { getChatAdapter, type ThinkingEffort } from '@mantle/voice';
import { applyAgentThinking } from '@mantle/content-core/profile-projections';
import { resolveAgentTools, runToolLoop } from './tool-loop';
import { resolveBackupAdapter, resolveChatKey } from './chat-failover';
import {
  resolveAgentSkills,
  resolveAgentToolGroups,
  composeSystemPromptWithSkills,
  effectiveToolSlugs,
} from './skills';
import type { ChatMessage } from './messages';
import { agentTurnScoped, ownerSurfaceLogin, surfaceLoginId, withAgentScope } from './agent-viewer';
import { currentWorkspaceScope } from '@mantle/db/viewer';

/** A delegated child's thinking loop args. Inherit = the forwarded budget
 *  alone (no effort), which is also what the child hands on to its own
 *  delegates. Exported for the precedence tests. */
export function childThinkingArgs(
  target: { thinkingEffort?: string | null },
  inheritedBudget: number | undefined,
): { thinkingBudget?: number; thinkingEffort?: ThinkingEffort; inheritThinkingBudget?: number } {
  const own = applyAgentThinking(target, { budget: inheritedBudget ?? 0, effort: undefined });
  return {
    ...(own.budget ? { thinkingBudget: own.budget } : {}),
    ...(own.effort ? { thinkingEffort: own.effort } : {}),
    ...(inheritedBudget ? { inheritThinkingBudget: inheritedBudget } : {}),
  };
}

export const invokeAgent: AgentInvoker = async ({
  ownerId,
  agentSlug,
  prompt,
  depth,
  parentTraceId,
  thinkingBudget,
  surface,
  taint,
}): Promise<InvokeAgentResult> => {
  if (depth > MAX_TERMINAL_EDGE_DEPTH) {
    // Defence in depth: the dispatcher already refused, but a caller
    // that constructs InvokeAgentInput by hand could route around
    // the check. Refuse here too rather than start the child.
    return {
      ok: false,
      error: `child depth ${depth} exceeds the delegation depth cap ${MAX_TERMINAL_EDGE_DEPTH}`,
    };
  }

  // Resolve the target agent. Slug must match an enabled row owned by
  // this user — the same scoping every other agent lookup uses.
  const [target] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.ownerId, ownerId), eq(agents.slug, agentSlug), eq(agents.enabled, true)))
    .limit(1);
  if (!target) {
    return {
      ok: false,
      error: `agent '${agentSlug}' not found, not owned by this user, or disabled`,
    };
  }

  // The scope decides what the child reads (no level).
  const openScope = currentWorkspaceScope();

  // The child runs in ITS workspace: an assistant of a
  // workspace other than Admin (the Team assistant) in a turn scope of it; a
  // helper (no workspace) inside a turn scope in the caller's scope. Inside a
  // workspace turn, an assistant of any other workspace (the Admin one
  // included) is refused here, before any trace or LLM work.
  let scoped: boolean;
  try {
    scoped = await agentTurnScoped(target);
  } catch (err) {
    return { ok: false, error: `agent '${agentSlug}': ${(err as Error).message}` };
  }
  if (
    openScope &&
    target.workspaceId &&
    !(openScope.ws.length === 1 && openScope.ws[0] === target.workspaceId)
  ) {
    return {
      ok: false,
      error: `agent '${agentSlug}' answers in another workspace, so it cannot run inside this turn`,
    };
  }
  // The workspace half of the delegation gateway, again (invoke-agent-guards
  // checkWorkspaceDelegate; the handler asked it with the parent's
  // allowlist): in a workspace turn only a workspace delegate, and only for
  // a turn that answers a login. Read from this turn's own scope and
  // surface, as the handler reads them, before any trace or model call.
  const turn = await delegationTurnOf(surface);
  const wsCheck = checkWorkspaceDelegate(agentSlug, turn);
  if (!wsCheck.ok) return { ok: false, error: wsCheck.reason };
  const childWorkspaceId = scoped || openScope ? (target.workspaceId ?? null) : null;
  const childLoginId = surfaceLoginId(surface);
  const inChildScope = <T>(fn: () => Promise<T>): Promise<T> =>
    childWorkspaceId
      ? withAgentScope(target, fn, {
          loginId: childLoginId,
          ownerLoginId: ownerSurfaceLogin(surface),
        })
      : fn();

  // Depths past the base cap are legal ONLY along a declared edge to a
  // TERMINAL specialist (no delegates of its own) — mirrors the dispatch
  // guard in @mantle/tools invoke-agent-guards. Re-checked here so a
  // hand-constructed InvokeAgentInput can't mint a depth-3 child that could
  // itself keep delegating.
  if (depth > MAX_AGENT_DEPTH) {
    const dt = ((target.memoryConfig as AgentMemoryConfig | null) ?? null)?.delegate_to;
    if (!isTerminalDelegateConfig(dt)) {
      return {
        ok: false,
        error:
          `child depth ${depth} exceeds MAX_AGENT_DEPTH ${MAX_AGENT_DEPTH} and ` +
          `agent '${agentSlug}' is not a terminal specialist (it has delegates of its own)`,
      };
    }
  }

  // Shared key resolver: keyless `local` → 'local' sentinel; cloud → pinned/
  // service key, else a structured miss.
  const keyCheck = await resolveChatKey(ownerId, target);
  if (!keyCheck.ok) {
    return {
      ok: false,
      error:
        keyCheck.disposition === 'no_api_key_id'
          ? `agent '${agentSlug}' has no api_key_id configured`
          : keyCheck.disposition === 'api_key_maker_no_keys'
            ? `agent '${agentSlug}': ${keyCheck.detail}`
            : `agent '${agentSlug}' api key could not be decrypted`,
    };
  }
  const credential = keyCheck.credential;

  // Resolve the chat adapter for the child agent's provider. The
  // agents.provider column drives this; rows without an explicit
  // value get 'openrouter' via the column default (migration 0048).
  const childAdapter = getChatAdapter(target.provider);
  if (!childAdapter) {
    return {
      ok: false,
      error: `agent '${agentSlug}' provider '${target.provider}' has no registered chat adapter`,
    };
  }

  // Compose system prompt + tool allowlist exactly the same way the
  // entry-point flow does. The child gets full access to its own
  // configured skills + tools — but its own ones, not the parent's.
  const skills = await resolveAgentSkills(ownerId, (target as Agent).skillSlugs ?? [], {
    toolGroupSlugs: (target as Agent).toolGroupSlugs ?? [],
  });
  // The owner's house style (Settings → Agents, Style tab) applies to the CHILD's prose
  // too — this is the path that authors pages and tables, so a style rule that
  // stopped at the responder would miss the documents it most matters for.
  // Lazy import: @mantle/content pulls the docx/xlsx stack, and this is the
  // only thing agent-runtime needs from it. Soft-fail — a preferences read must
  // never sink a delegated turn.
  let houseStyle: string | undefined;
  try {
    const { loadProfilePreferences } = await import('@mantle/content');
    houseStyle = (await loadProfilePreferences(ownerId)).houseStyle;
  } catch (e) {
    console.warn('[invoke-agent] house style unavailable; composing without it', e);
  }
  const composed = composeSystemPromptWithSkills(target.systemPrompt, skills, {
    agentName: target.name,
    houseStyle,
  });
  // The child sees no turn context, so it is told here of the workspaces
  // linked boxes share: the specialist that writes the page or the deck
  // searches them too.
  const shared = await inChildScope(() => sharedWorkspacesBlock({ ownerId, surface }));
  const systemPrompt = shared ? `${composed}\n\n${shared}` : composed;
  const initialMessages: ChatMessage[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: prompt },
  ];
  // Resolved in the child's scope: a workspace assistant's adminOnly groups
  // drop out there, and its tool rows are read on the workspace role.
  // The owner's private corpus (a policy's `privateCorpus`: mail, the
  // Journal) stays out of a child that runs for anyone but the owner's own
  // surfaces, as its parent's turn (excludePrivateCorpus in assemble-turn):
  // a team surface keeps it only with the owner's private-reads switch,
  // which the surface carries from the parent turn.
  //
  // A workspace turn's child gets nothing its user's own MCP connection
  // outside Admin would not (workspaceChildDrop):
  // no tool that spends on the owner's keys (the spending narrower's one
  // predicate), none that reaches outside the brain, and no item delete.
  const hidePrivate =
    !isOwnerSurface(surface) && !(surface?.kind === 'team' && surface.privateReads === true);
  const allowedTools = await inChildScope(async () => {
    const groupTools = await resolveAgentToolGroups(
      ownerId,
      (target as Agent).toolGroupSlugs ?? [],
    );
    const slugs = effectiveToolSlugs(groupTools).filter((slug) => {
      const policy = builtinPolicy(slug);
      if (hidePrivate && policy?.privateCorpus === true) return false;
      return !turn.workspaceTurn || workspaceChildDrop(policy) === null;
    });
    return resolveAgentTools(ownerId, slugs);
  });

  // Open the child's trace inside a startTrace block so the child's
  // own LLM calls and tool steps roll up here, not into the parent's
  // trace. We tag `data.parent_trace_id` so /traces can render a link.
  //
  // startTrace returns whatever fn returns; the trace context (with
  // running totals) lives in AsyncLocalStorage. We capture it into
  // `childTrace` from inside the closure so we can return its totals
  // to the parent step's meta after the fn settles.
  let childTraceId: string | null = null;
  let childCostMicroUsd = 0;
  let childTokensIn = 0;
  let childTokensOut = 0;
  const reply = await startTrace(
    {
      ownerId,
      kind: 'manual',
      subjectKind: 'child_agent',
      subjectId: target.id,
      agentId: target.id,
      // Attribute the child's live status lines to the specialist by name
      // ("Pages · Editing the page…"). The child's steps stream into the
      // parent turn (turnId inherits, notifyStepObserver); without WHO,
      // anonymous lines interleaved with the parent's own read as one
      // confusing actor during a long delegation.
      streamLabel: target.name,
      data: {
        parent_trace_id: parentTraceId,
        delegated_agent_slug: agentSlug,
        delegation_depth: depth,
        // A workspace delegation says so (its parent is a workspace turn):
        // the surface it runs on and the login it answers. The trace's
        // login is the parent's (startTrace inherits it).
        ...(turn.workspaceTurn
          ? {
              workspace_delegation: true,
              surface: surface?.kind ?? null,
              login_id: turn.loginId,
            }
          : {}),
      },
    },
    async () => {
      // memory_config.max_iterations lets batch-edit agents (Pages) raise
      // the tool-loop ceiling above the default 6 — read N blocks + write
      // N blocks costs N+overhead iterations, which exceeds the default
      // for any non-trivial multi-block edit. Clamped at 30 to keep the
      // worst-case bounded, and in a workspace turn at
      // WORKSPACE_CHILD_MAX_ITERATIONS (childMaxIterations).
      const mc = (target.memoryConfig as AgentMemoryConfig | null) ?? null;
      const maxIterations = childMaxIterations(mc?.max_iterations, turn);

      const result = await runToolLoop({
        adapter: childAdapter,
        ...credential,
        model: target.model,
        baseUrl: target.baseUrl,
        viaTailnet: target.viaTailnet,
        backup: await resolveBackupAdapter(ownerId, target),
        params: (target.params ?? {}) as AgentParams,
        ownerId,
        agentId: target.id,
        agentSlug: target.slug,
        // The loop re-enters the child's workspace (withAgentScope).
        ...(childWorkspaceId ? { agentWorkspaceId: childWorkspaceId } : {}),
        // The child's role: a responder or an assistant on no
        // workspace, delegated to from system work with no login, is
        // refused there, as it is at every other entry point.
        agentRole: target.role,
        agentDepth: depth,
        // Its own delegates, cut to the workspace delegates in a workspace
        // turn (turnDelegates): what its invoke_agent shows, which the
        // gateway enforces again at the call.
        delegateTo: turnDelegates(mc?.delegate_to as readonly string[] | undefined, turn),
        resultHandling: mc?.result_handling ?? null,
        // The child's own thinking effort when set; on inherit, the budget the
        // parent forwarded (the profile's, via the invoke_agent tool-context
        // bridge) with no effort, exactly as before per-agent effort existed.
        // The child loop re-clamps the budget against THIS agent's own
        // max_tokens. Omitted/0 ⇒ no thinking.
        ...childThinkingArgs(target, thinkingBudget),
        // The child runs for the parent's caller (client logins C4): the
        // parent's surface, never an implicit owner.
        ...(surface ? { surface } : {}),
        // The parent's taint, shared: reads here hold the parent back too.
        ...(taint ? { taint } : {}),
        parentTraceId,
        initialMessages,
        tools: allowedTools,
        ...(maxIterations !== undefined ? { maxIterations } : {}),
        // Tool-volume overrides travel raw; runToolLoop validates + clamps.
        ...(typeof mc?.max_tool_calls === 'number'
          ? { maxToolCallsPerTurn: mc.max_tool_calls }
          : {}),
        ...(typeof mc?.max_calls_per_tool === 'number'
          ? { maxCallsPerToolPerTurn: mc.max_calls_per_tool }
          : {}),
      });
      // Snapshot the running totals before startTrace's finally
      // block flushes them to the DB. Reading from currentTrace
      // here is safe — we're still inside its AsyncLocalStorage
      // scope.
      const ctx = currentTrace();
      if (ctx) {
        childTraceId = ctx.id;
        childCostMicroUsd = ctx.costMicroUsd;
        childTokensIn = ctx.tokens.in;
        childTokensOut = ctx.tokens.out;
      }
      return result.reply;
    },
  );

  // Telemetry: a delegated agent has now run. The responder bumps its
  // own agent at the entry points (assistant.ts / main.ts) and the
  // workers bump via bumpWorkerUsage, but delegation targets are reached
  // only here — without this, researcher/remy/coder show "0 runs /
  // never" on /debug/agents despite running. Reached only on success
  // (startTrace rethrows if the child failed). Fire-and-forget +
  // never-throws, like bumpWorkerUsage.
  void bumpAgentUsage(target.id);

  return {
    ok: true,
    text: reply,
    costMicroUsd: childCostMicroUsd,
    tokensIn: childTokensIn,
    tokensOut: childTokensOut,
    childTraceId,
  };
};
