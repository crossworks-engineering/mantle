/**
 * Run-item execution — the dispatcher's second entry point into the ONE tool
 * executor (`dispatchTool`), mirroring the inline loop's wrapping: central
 * coerce-then-validate, a trace around the call, structured failures, cost
 * attribution. Never fork this into a parallel executor.
 *
 * Slice 1 executes `tool_call` and `note` leaves. `worker_invoke` / `audit` /
 * `ask_human` items fail with a structured `unsupported_kind` record until
 * their slices land — visible in the run view, never silently dropped.
 *
 * Idempotency: `claimItem` (ready→running CAS) makes duplicate wake-ups
 * no-op; `completeItem`'s CAS makes racing the sweep harmless.
 */
import { eq } from 'drizzle-orm';
import {
  db,
  loginActor,
  runAsActor,
  runItems,
  runs as runsTable,
  systemActor,
  type Actor,
  type RunItemFailure,
  type RunItemRow,
  loginActorNow,
} from '@mantle/db';
import { claimItem, completeItem, requeueForRetry, type PostCommitAction } from '@mantle/runs';
import {
  builtinPolicy,
  dispatchTool,
  policyRunItemBanned,
  policyUntrusted,
  runCaller,
  loadAgentGrant,
  NO_AGENT_RUN_SLUG,
  outcomeIsThirdParty,
  resolveTool,
  validateToolArgs,
} from '@mantle/tools';
import { currentTrace, startTrace, step } from '@mantle/tracing';
import { withRunScope } from '@mantle/runtime/agent';

import { executeWorkerInvoke } from './execute-worker';
import { runMakerRefusal } from './run-maker';
import { errorMessage } from '@mantle/std';

/** Cap what lands in `run_items.result.output` — the compiled state wants
 *  one-liners; the full output lives on the item's trace step. */
const RESULT_OUTPUT_MAX_CHARS = 2_000;

function capOutput(output: unknown): { output: unknown; truncated?: boolean } {
  const s = typeof output === 'string' ? output : JSON.stringify(output ?? null);
  if (s == null) return { output: null };
  if (s.length <= RESULT_OUTPUT_MAX_CHARS) return { output };
  return { output: `${s.slice(0, RESULT_OUTPUT_MAX_CHARS)}…`, truncated: true };
}

export type ExecuteItemOutcome = {
  /** false → the wake-up was stale/duplicate (item not ready) — just ack. */
  claimed: boolean;
  /** Worker items only: the per-run concurrency cap deferred this wake-up. */
  capped?: boolean;
  actions: PostCommitAction[];
};

/**
 * Claim and execute one run item, drive it terminal (or requeue a semantic
 * retry), and return the engine's post-commit actions for the caller to
 * enqueue.
 */
export async function executeRunItem(itemId: string): Promise<ExecuteItemOutcome> {
  // Peek the kind BEFORE claiming: worker items claim under the per-run
  // concurrency cap (claimWorkerItem), everything else claims directly.
  const [peek] = await db
    .select({ kind: runItems.kind })
    .from(runItems)
    .where(eq(runItems.id, itemId));
  if (peek?.kind === 'worker_invoke') {
    return executeWorkerInvoke(itemId);
  }
  if (peek?.kind === 'audit' || peek?.kind === 'ask_human') {
    // Resume-driven (audit) / slice-3 (ask_human) — never claim these here; a
    // stray dispatch job must not steal an audit that's waiting on its
    // resume turn.
    return { claimed: false, actions: [] };
  }

  const item = await claimItem(db, itemId);
  if (!item) return { claimed: false, actions: [] };

  try {
    if (item.kind === 'note') {
      const { actions } = await completeItem(db, { itemId: item.id, state: 'done' });
      return { claimed: true, actions };
    }
    if (item.kind !== 'tool_call') {
      const { actions } = await completeItem(db, {
        itemId: item.id,
        state: 'failed',
        failure: {
          type: 'unsupported_kind',
          message: `item kind '${item.kind}' is not executable yet (slice 2/3)`,
          itemId: item.id,
        },
      });
      return { claimed: true, actions };
    }
    return await executeToolCall(item);
  } catch (err) {
    // Backstop: an unexpected throw must still drive the counter — a wedged
    // 'running' item would otherwise wait for the deadline sweep.
    const { actions } = await completeItem(db, {
      itemId: item.id,
      state: 'failed',
      failure: {
        type: 'internal_error',
        message: errorMessage(err),
        itemId: item.id,
      },
    });
    return { claimed: true, actions };
  }
}

async function executeToolCall(item: RunItemRow): Promise<ExecuteItemOutcome> {
  const payload = (item.payload ?? {}) as Record<string, unknown>;
  const slug = typeof payload.tool === 'string' ? payload.tool : '';
  const rawArgs =
    payload.args && typeof payload.args === 'object' && !Array.isArray(payload.args)
      ? (payload.args as Record<string, unknown>)
      : {};

  const fail = async (failure: RunItemFailure) => {
    const { actions } = await completeItem(db, { itemId: item.id, state: 'failed', failure });
    return { claimed: true, actions };
  };

  if (!slug) {
    return fail({ type: 'bad_payload', message: 'tool_call payload has no tool slug' });
  }
  const named = builtinPolicy(slug);
  if (named && policyRunItemBanned(named)) {
    return fail({ type: 'banned_tool', message: `'${slug}' may not run as a queue item` });
  }
  // run_items has no owner column — owner scoping comes from the run row,
  // loaded in runResolved.
  return runResolved(item, slug, rawArgs);
}

async function runResolved(
  item: RunItemRow,
  slug: string,
  rawArgs: Record<string, unknown>,
): Promise<ExecuteItemOutcome> {
  const fail = async (failure: RunItemFailure) => {
    const { actions } = await completeItem(db, { itemId: item.id, state: 'failed', failure });
    return { claimed: true, actions };
  };

  const [run] = await db.select().from(runsTable).where(eq(runsTable.id, item.runId));
  if (!run) return fail({ type: 'internal_error', message: 'run row vanished' });
  // Who made the run, before anything runs on its behalf (run-maker.ts).
  const refused = await runMakerRefusal(run);
  if (refused) return fail(refused);

  // The item runs on the planning agent's behalf, never as the bare owner:
  // it carries that agent's context, so an in-brain agent's parks
  // (agent_grant_tool_group, a change to a group others hold) apply
  // exactly as they would inline, and it may only call what the agent holds
  // (access matrix T1). A run with no agent (an MCP client planned it) still
  // runs as an agent: fail closed, such a change waits in Pending for a
  // person, though the client's own call acts at once. A run whose agent is
  // gone runs nothing. A run item never waits for an act on the list
  // (person-only-acts.ts): dispatch refuses it.
  const grant = run.agentId ? await loadAgentGrant(run.ownerId, { id: run.agentId }) : null;
  if (run.agentId && !grant) {
    return fail({
      type: 'agent_missing',
      message: `the agent that planned this run is gone, so '${slug}' cannot run on its behalf`,
    });
  }
  // A run item runs on the admin pool, so only an admin-level agent's run
  // may run at all: a lower agent's run would read with admin visibility
  // (run_plan refuses a limited turn as well).
  if (grant && !grant.admin) {
    return fail({
      type: 'below_admin',
      message: `agent '${grant.slug}' answers in a workspace other than Admin, so its run cannot run items`,
    });
  }
  if (grant && !grant.toolSlugs.has(slug)) {
    return fail({
      type: 'tool_not_granted',
      message: `tool '${slug}' is not granted to agent '${grant.slug}', so it cannot run as its item`,
    });
  }
  const agent = { slug: grant?.slug ?? NO_AGENT_RUN_SLUG, depth: 1, delegateTo: [] as string[] };

  const tool = await resolveTool(run.ownerId, slug);
  if (!tool) {
    return fail({
      type: 'tool_missing',
      message: `tool '${slug}' is missing or disabled for this memory core`,
    });
  }
  if (tool.requiresConfirm) {
    // Confirm-gated tools never run headless — the queue's consent
    // mechanism is an ask_human step (WP3): gate the phase on the human's
    // answer and let the responder run the gated tool inline at resume.
    return fail({
      type: 'requires_confirm',
      message:
        `tool '${slug}' requires operator approval and cannot run as a queue item — ` +
        `gate the phase with an ask_human step and run the tool inline after the answer`,
    });
  }

  // Central coerce (repair mode): safe repairs applied, violations recorded.
  // A gate param is the one check's, at dispatch (person-only-acts.ts).
  const validation = validateToolArgs(
    (tool.inputSchema as Record<string, unknown> | null) ?? null,
    rawArgs,
    slug,
    { aliases: tool.handler.kind === 'builtin' },
  );
  const input = validation.input;

  // The tool runs as the run's login as it is now, else the owner.
  const itemActor = await runItemActor(run.ownerId, run.loginId);
  const asRunLogin = <T>(fn: () => Promise<T>) =>
    runAsActor(itemActor, () => withRunScope(run, fn));

  // The item's usage is its own trace's: every provider call the
  // tool makes is recorded there by the adapter registry, so the item row
  // reads the trace's totals once the tool returns (docs/spend-recording.md).
  let itemTrace = null as ReturnType<typeof currentTrace>;
  const result = await startTrace(
    {
      ownerId: run.ownerId,
      kind: 'run_item',
      subjectKind: 'run_item',
      subjectId: item.id,
      // The row is the run's login's (the anchor's run: the owner's), as
      // traceListedFor reads it.
      rowLoginId: run.loginId ?? run.ownerId,
    },
    async () => {
      itemTrace = currentTrace();
      return step(
        { name: `tool: ${slug}`, kind: 'compute', input: { slug, args: input, run_id: run.id } },
        async (handle) => {
          // The run's own scope: a run stamped with a workspace other than
          // Admin runs its tool in a turn scope of it (read only unless the
          // run's login moderates there); dispatch refuses owner-only and
          // adminOnly tools there. Admin or no workspace: a turn scope of
          // Admin (the run's login, else the owner).
          const res = await asRunLogin(() =>
            dispatchTool(tool, input, {
              ownerId: run.ownerId,
              // Through the one gate, as a run item.
              caller: runCaller(),
              step: {
                setMeta: (m) => handle.setMeta(m),
                setOutput: (o) => handle.setOutput(o),
              },
              // The planning agent (see above). invoke_agent is banned as an
              // item, so the empty delegation list never matters. The run is
              // owner-side work, so it names the owner surface; it is no
              // delivery channel, so send-to-user tools still
              // refuse cleanly.
              agent,
              // It carries the run's login: a tool that
              // checks the caller (a link) sees that login, not the owner.
              surface: run.loginId
                ? { kind: 'owner', via: 'run', loginId: run.loginId }
                : { kind: 'owner', via: 'run' },
            }),
          );
          if (!res.ok) handle.setError(res.error);
          else handle.setOutput({ result: capOutput(res.output).output });
          return res;
        },
      );
    },
  ).catch((err) => ({
    ok: false as const,
    error: errorMessage(err),
  }));

  const usage = {
    input: itemTrace?.tokens.in ?? 0,
    output: itemTrace?.tokens.out ?? 0,
    cacheRead: itemTrace?.tokens.cacheRead ?? 0,
  };
  const costMicroUsd = itemTrace?.costMicroUsd ?? 0;
  const accounting = {
    ...(usage.input || usage.output || usage.cacheRead ? { usage } : {}),
    ...(costMicroUsd > 0 ? { costMicroUsd } : {}),
    ...(itemTrace ? { traceRef: itemTrace.id } : {}),
  };

  if (result.ok) {
    // Third-party content: a tool whose result the
    // tool loop fences (its policy's `outside.untrusted`, or dispatch's
    // provenance flag on an http, connector or recipe result) is stored
    // with the mark, so a model that later reads the run state reads it
    // fenced (runStateUntrusted).
    const untrusted = outcomeIsThirdParty(
      policyUntrusted(builtinPolicy(slug)),
      (tool.handler as { kind?: unknown } | null)?.kind,
      result,
    );
    const { actions } = await completeItem(db, {
      itemId: item.id,
      state: 'done',
      result: { ...capOutput(result.output), ...(untrusted ? { untrusted: true } : {}) },
      ...accounting,
    });
    return { claimed: true, actions };
  }

  // Semantic retry: policy-driven, never for side-effecting items.
  const maxAttempts = item.retryPolicy?.maxAttempts ?? 1;
  if (!item.sideEffecting && item.attempt + 1 < maxAttempts) {
    const retry = await requeueForRetry(db, item.id);
    if (retry) return { claimed: true, actions: [retry] };
  }
  // A failure that quotes a remote answer (an http or connector row's, a
  // recipe's) reaches the state's outcome line and the
  // resume prompt: stored marked, as a third-party result is.
  const failureUntrusted = outcomeIsThirdParty(
    policyUntrusted(builtinPolicy(slug)),
    (tool.handler as { kind?: unknown } | null)?.kind,
    result,
  );
  const { actions } = await completeItem(db, {
    itemId: item.id,
    state: 'failed',
    failure: { type: 'tool_error', message: result.error, itemId: item.id },
    ...(failureUntrusted ? { result: { untrusted: true } } : {}),
    ...accounting,
  });
  return { claimed: true, actions };
}

/** Who a run item runs as. The run's login, read as it is now (a login
 *  disabled since is bound anyway, nothing is refused here, and logged);
 *  no login: the owner, login(owner). */
async function runItemActor(ownerId: string, loginId: string | null): Promise<Actor> {
  const entry = 'worker:runs';
  try {
    if (!loginId) return loginActor(ownerId, 'owner');
    return await loginActorNow(loginId, entry);
  } catch (err) {
    console.warn(`[runs] could not read login ${loginId ?? ownerId}: ${errorMessage(err)}`);
    return systemActor(entry);
  }
}
