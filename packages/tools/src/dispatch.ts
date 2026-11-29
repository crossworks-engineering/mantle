/**
 * Tool-call dispatcher. Takes a `tools` row (or just a slug) and an
 * input object; routes to the right handler kind; returns
 * { ok, output } or { ok: false, error }.
 *
 * `builtin` looks up the registered TS function. `http` issues a fetch
 * (redirects followed manually so secrets never cross origin — see safeFetch).
 * `shell` runs an operator-authored command; agents can't author or edit shell
 * tools. The `requiresConfirm` flag is read before this runs, not here: it holds
 * in-brain agents (the tool loop parks, a run item refuses), the console's Run is
 * the person's own confirm, and an MCP client acts at once.
 */

import {
  asSystem,
  currentActor,
  enterCall,
  type GateCaller,
  type Tool,
  type ToolHandler,
} from '@mantle/db';
import { currentWorkspaceScope, currentScope } from '@mantle/db/viewer';
import { toolService, toolServiceSwitchedOff } from '@mantle/config';
import { connectorGroupRow, connectorToolPolicy, loginConnectorRefused } from './external-access';
import {
  CONNECTOR_STALE_MARK_ERROR,
  connectorScopeFacts,
  connectorScopeRefusal,
} from './connector-scope';
import { NO_RUNTIME_POLICY_ERROR, runtimeToolPolicy } from './runtime-policy';
import { personOnlyRefusal } from './person-only-acts';
import { getApiKey } from '@mantle/api-keys';
import {
  builtinRowSlugError,
  getBuiltinHandler,
  isBuiltinReadOnly,
  isBuiltinSpending,
  isBuiltinTeamDocuments,
  isBuiltinTeamTableRowWrite,
} from './registry';
import { spendTarget, startTrace, step } from '@mantle/tracing';
// The `app-tool` policy source (an app broker's call).
import './member-app-tools';
import {
  applyInputDefaults,
  buildHttpRequest,
  collectOauthRefs,
  collectSecretRefs,
  oauthKey,
  refKey,
  scrubSecrets,
} from './http-template';
import { getClientCredentialsToken } from './oauth2-client-credentials';
import { safeFetch } from './safe-fetch';
import {
  classifyRecipeStepTool,
  MAX_RECIPE_DEPTH,
  recipeVerdictReason,
  resolveTemplateValue,
  type RecipeScope,
} from './recipe';
import { sanitizedEnv } from './sanitized-env';
import { mcpCallRemoteTool } from './mcp-client';
import { isMcpManagedSecretService } from './mcp-oauth';
import { builtinPolicy, policyUntrusted } from './tool-policy';
import type { ToolHandlerContext, ToolHandlerResult } from './types';
import { registerToolDispatcher } from './dispatch-bridge';
import { surfaceGateFacts } from './surface';
import {
  gatewayCallerOf,
  gatewayHttpBinding,
  gatewayToken,
  runAsGatewayCaller,
  withGatewayHeaders,
} from './gateway';
import { runGated } from './admin-gate';
import { builtinToolGatePolicy, builtinToolRef, mcpBuiltinToolRef } from './tool-gate-policy';
import {
  currentToolCaller,
  gateCallerFor,
  mcpVia,
  nestedToolCaller,
  withToolCaller,
  type AppBrokerVerdict,
  type GateCallFacts,
  type ToolCaller,
} from './gate-callers';
import { maskToolDatabaseErrors } from './tool-error-mask';
import {
  mcpPairing,
  providerKeyRefusal,
  secretRefsRunRefusal,
  vaultPairRunRefusal,
} from './secret-ref-gate';

// Same-package callers that must not import this module (it imports the
// registry, which imports every builtin) reach dispatchTool through the bridge.
import { resolveTool, resolveTools } from './resolve';
export { resolveTool, resolveTools };
import {
  errorMessage,
  isBusyShaped,
  isDatabaseError,
  mapAccessError,
  NET_TIMEOUTS,
  timeoutSignal,
} from '@mantle/std';
import { toolError } from './errors';

const HTTP_TIMEOUT_MS_DEFAULT = NET_TIMEOUTS.httpTool;

// The Admin gate's words live in admin-gate.ts (the Admin MCP surface says
// them too).
export { ADMIN_ONLY_ERROR } from './admin-gate';

/** The answer to a call that names no caller: every entry
 *  names one (dispatch-entries.test.ts sweeps them), so none is a bug at
 *  the entry, and the call is refused, as the gate refuses a caller it
 *  cannot resolve (step 1), never run with dispatch's own checks. */
export const NO_TOOL_CALLER_ERROR =
  'This tool call names no caller, so it does not run (a bug at its entry: report it to an admin).';

/** The answer to an app broker's call whose caller and surface disagree:
 *  appBrokerCaller derives `masks` from
 *  the surface the broker passes, so a caller that unmasks (the owner's
 *  own web) on any other surface is a bug at the broker. The call is
 *  refused, never run unmasked. */
export const APP_CALLER_SURFACE_ERROR =
  "This app tool call's caller does not match its surface, so it does not run (a bug at the app broker: report it to an admin).";

let warnedNoCaller = false;

/**
 * The reply for an error a handler threw (T15): toolError's code and safe
 * text, except a database error, whose text goes on as it is with its code:
 * the surface masks it (tool-error-mask.ts: a turn, an MCP connection, an
 * app broker, /api/v1), and the owner's own web reads it, as before
 * (dispatch-broker-mask.test.ts).
 */
function thrownToolReply(err: unknown, slug: string, ctx: ToolHandlerContext): ToolHandlerResult {
  if (isDatabaseError(err)) {
    // A refusal keeps its own code, as toolError gives it to one a handler
    // caught (no_read not_found, read-only, item-workspace forbidden).
    const code = mapAccessError(err)?.code ?? (isBusyShaped(err) ? 'busy' : 'internal');
    return { ok: false, code, error: errorMessage(err) };
  }
  return toolError(err, `tool ${slug}`, '', '', ctx.step);
}

/**
 * Run one tool call. Every entry names its caller (ctx.caller: an assistant
 * turn, a run item, a pending approval, the owner MCP surface, a /api/v1
 * route, an app tool broker, the dev console; gate-callers.ts), and a call
 * nested in one (a recipe's step, a tool a handler dispatches) reuses it:
 * each runs through the one gate (@mantle/db enterCall): the tool's
 * declared policy, the narrowers, the Admin step, the pre-run checks, the
 * create home, then the handler. A call that names none is refused
 * (NO_TOOL_CALLER_ERROR): there is no ungated path.
 */
export async function dispatchTool(
  tool: Tool,
  input: Record<string, unknown>,
  ctx: ToolHandlerContext,
  /** Internal: recipe-in-recipe nesting depth. Callers leave this 0. */
  depth = 0,
): Promise<ToolHandlerResult> {
  const caller = ctx.caller ?? currentToolCaller();
  if (!caller) {
    if (!warnedNoCaller) {
      warnedNoCaller = true;
      console.error(`[tools] a tool call named no caller (${tool.slug}): refused`);
    }
    return { ok: false, error: NO_TOOL_CALLER_ERROR };
  }
  // An app broker's caller unmasks a database error only on the owner's
  // own web (appBrokerCaller reads the surface it is given), and dispatch
  // runs on ctx.surface: the two may never disagree.
  if (caller.entry === 'app' && caller.masks === false && ctx.surface?.kind !== 'web') {
    console.error(
      `[tools] an app broker call unmasked off the owner's web (${tool.slug}, surface ${ctx.surface?.kind ?? 'none'}): refused`,
    );
    return { ok: false, error: APP_CALLER_SURFACE_ERROR };
  }
  // An agent may tighten a gate, never loosen one (person-only-acts.ts).
  const h = tool.handler as ToolHandler;
  if (h.kind === 'builtin') {
    const refused = personOnlyRefusal(h.ref, input, { caller });
    if (refused) return { ok: false, error: refused };
  }
  // What a call nested in this one reuses (a recipe's steps, a tool a
  // handler dispatches): the same caller, less an MCP call's own parts.
  const nested = nestedToolCaller(caller);
  const call = { ...ctx, caller: nested };
  const gated = () => withToolCaller(nested, () => dispatchGated(caller, tool, input, call, depth));
  // An app broker's call, not one nested in a call: its `app-tool` ref first,
  // as a refused call's is asked.
  const run =
    caller.entry === 'app' && currentToolCaller() === null
      ? () => appToolRun(caller, tool, gated)
      : gated;
  // A caller outside the server never reads a database error's text: the
  // one masking (tool-error-mask.ts). An MCP connection by its via; an app
  // tool broker below the owner's own web and a call nested in a /api/v1
  // route call by their caller's `masks`. A turn, a run item and an
  // approved pending call on every surface, the owner's too (a refused
  // write's database or runtime text never reaches the model or the
  // person; the tool loop masks again around the whole call).
  if (mcpVia(caller) || caller.masks === true || MODEL_ENTRIES.has(caller.entry)) {
    return maskToolDatabaseErrors(`${maskLabel(caller)} ${tool.slug}`, run, ctx.step);
  }
  return run();
}

/**
 * A builtin that starts paid model work on the owner's key (spendsOwnerKey), called where no
 * trace is open (an app's broker, an MCP client, a /api/v1 route), runs its
 * handler, once the gate let it through, in a `tool_call` trace of its own
 * with one step: its provider usage lands on
 * that trace, which the cost screen sums, by tool (data.tool) and by login
 * (the row's login). Without it the recorder keeps nothing
 * (docs/spend-recording.md, "No trace, no prelude, no target"). A call
 * inside a turn, a run item or any other trace, or charged to one
 * (chargeTo), is counted there already: unchanged. A free tool: unchanged,
 * so an app's polling writes no rows.
 */
/** A builtin that starts paid model work on the brain owner's provider key
 *  (policy spends `ownerKey`). search_chunks (spends `model`, a cached query
 *  embedding, the most-called MCP tool) is left out: a row per search would
 *  outweigh what it costs. */
function spendsOwnerKey(ref: string): boolean {
  return isBuiltinSpending(ref) && builtinPolicy(ref)?.spends === 'ownerKey';
}

export function withSpendTrace(
  tool: Tool,
  ctx: ToolHandlerContext,
  caller: ToolCaller,
  run: (call: ToolHandlerContext) => Promise<ToolHandlerResult>,
): () => Promise<ToolHandlerResult> {
  const h = tool.handler as ToolHandler;
  if (h.kind !== 'builtin' || !spendsOwnerKey(h.ref) || spendTarget() !== null) {
    return () => run(ctx);
  }
  return () =>
    startTrace(
      {
        kind: 'tool_call',
        ownerId: ctx.ownerId,
        subjectKind: 'tool',
        data: { tool: tool.slug, entry: caller.entry, via: caller.via ?? null },
      },
      () =>
        step({ name: tool.slug, kind: 'llm_call', durable: false }, async (s) => {
          // The handler writes its own meta and a failure's detail on it.
          const result = await run({ ...ctx, step: s });
          if (!result.ok) s.setError(result.error);
          return result;
        }),
    );
}

/**
 * An app broker's call, judged by the one gate on its `app-tool` ref, which
 * carries the broker's own verdict (the caller's `appVerdict`: never one made
 * up here; none refuses) and the rules it was judged at (`facts.appRules`): the
 * member-app narrower refuses a call its verdict refused, in the verdict's
 * words, even where a broker forgot its own pre-check (appToolRefusal on the
 * same ref), and judges the run it lets through by the rule it refuses with.
 * Then the call runs through the gate on its own ref (the tool's policy, the
 * Admin step, the item pre-check). Nothing changes for an allowed call: its
 * verdict allowed it, and the outer caller names no scope, no Admin step and no
 * create home. A throw goes on to the broker, past the outer gate's mapper.
 */
async function appToolRun(
  caller: ToolCaller,
  tool: Tool,
  run: () => Promise<ToolHandlerResult>,
): Promise<ToolHandlerResult> {
  const h = tool.handler as ToolHandler;
  const builtin =
    h.kind === 'builtin'
      ? {
          readOnly: isBuiltinReadOnly(h.ref),
          spends: isBuiltinSpending(h.ref),
          tableRows: isBuiltinTeamTableRowWrite(h.ref),
          documents: isBuiltinTeamDocuments(h.ref),
        }
      : null;
  const ref = Object.freeze({
    kind: 'app-tool',
    name: tool.slug,
    verdict: brokerVerdictFor(caller, tool),
    row: tool,
    ...(builtin ? { builtin: Object.freeze(builtin) } : {}),
  });
  const outer: GateCaller = {
    actor: currentActor(),
    via: caller.via,
    admin: null,
    createHome: null,
    facts: { appRules: caller.appRules ?? 'team' },
  };
  let thrown: { err: unknown } | null = null;
  const res = await enterCall(outer, ref, async (): Promise<ToolHandlerResult | null> => {
    try {
      return await run();
    } catch (err) {
      thrown = { err };
      return null;
    }
  });
  if (thrown) throw (thrown as { err: unknown }).err;
  if (!res.ok) return { ok: false, error: res.refusal.toolText, code: res.refusal.code };
  return res.value ?? { ok: false, error: 'the tool gave no result' };
}

/** Why an app broker's call carries no usable verdict: none at all, or one
 *  for another tool. Refused, never run. */
export const APP_VERDICT_MISSING_ERROR =
  "This app call carries no verdict for the tool it runs, so it doesn't run.";

/** The verdict an app broker's call is judged by on its `app-tool` ref:
 *  the broker's own (`appVerdict`), whatever it said; none, or an allowed
 *  verdict for another tool, refuses (fail closed). */
function brokerVerdictFor(caller: ToolCaller, tool: Tool): AppBrokerVerdict {
  const v = caller.appVerdict;
  if (v && (!v.ok || v.tool.slug === tool.slug)) return v;
  return Object.freeze({ ok: false, status: 403, reason: APP_VERDICT_MISSING_ERROR });
}

/** A turn's or a run item's call asks its Moderator seat again before a
 *  write (gate-prerun.ts). */
function seatContext(caller: ToolCaller): { seat?: true } {
  return caller.entry === 'turn' || caller.entry === 'run' ? { seat: true } : {};
}

/** The entries whose call's text goes to a model (and from it to a
 *  person): an assistant turn, a run item, an approved pending call. */
const MODEL_ENTRIES: ReadonlySet<ToolCaller['entry']> = new Set(['turn', 'run', 'pending']);

/** The masking's log label of a caller's call. */
function maskLabel(caller: ToolCaller): string {
  if (mcpVia(caller)) return 'mcp';
  if (MODEL_ENTRIES.has(caller.entry)) return caller.entry;
  return caller.entry === 'api-v1-nested' ? 'api-v1 nested' : `${caller.entry} broker`;
}

/** Whether `caller` is a key or a peer: it never confirms for the owner. */
function keyOrPeer(caller: ToolCaller): boolean {
  return caller.via === 'key' || caller.via === 'peer';
}

/** What a call tells the gate caller beyond its entry: what
 *  its surface says (surfaceGateFacts: the owner-only narrower) and its
 *  owner (the connector narrower's resource rows). */
function callFacts(ctx: ToolHandlerContext): GateCallFacts & { ownerId: string } {
  return { ...surfaceGateFacts(ctx.surface), ownerId: ctx.ownerId };
}

/**
 * One call through the gate (see dispatchTool). Its answers are pinned word
 * for word (dispatch-parity.test.ts): a refusal of the gate is its tool
 * text, and the item pre-check's own words; a handler that throws is its
 * message.
 */
async function dispatchGated(
  caller: ToolCaller,
  tool: Tool,
  input: Record<string, unknown>,
  ctx: ToolHandlerContext,
  depth: number,
): Promise<ToolHandlerResult> {
  const h = tool.handler as ToolHandler;
  // An MCP call: an error a step or the handler throws goes to the
  // surface, which answers it (a database error in the one mapper's words,
  // any other as the SDK says it), never as text.
  const mcp = caller.entry === 'mcp';
  // So does a /api/v1 route's: app.onError answers it (an edit check
  // refusal its 403 or 404, any other the opaque 500), never a 400 with
  // its text.
  const rethrows = mcp || caller.entry === 'api-v1';
  // A key or a peer acting as the owner never confirms for the owner: a
  // level change a builtin would cause is refused instead of confirmed by
  // its own flag (the owner MCP surface's rule; a connector's row takes
  // the arguments its schema lists).
  let args = input;
  if (h.kind === 'builtin' && keyOrPeer(caller) && 'confirm' in input) {
    args = { ...input };
    delete args.confirm;
  }
  if (h.kind === 'builtin') {
    const fn = getBuiltinHandler(h.ref);
    if (!fn) {
      return {
        ok: false,
        error: `builtin handler '${h.ref}' not registered in this process`,
      };
    }
    // A builtin row named with another builtin's slug runs nothing.
    const clash = builtinRowSlugError(tool.slug, h.ref);
    if (clash) return { ok: false, error: clash };
    // A builtin whose optional service is switched off on this box runs
    // nothing (an MCP session listed before the switch, a row that aliases
    // it): the rule the lists apply, here for the call.
    if (toolServiceSwitchedOff(h.ref)) {
      return {
        ok: false,
        error: `this tool needs the '${toolService(h.ref)}' service, which is switched off on this box: a System user switches it on in Settings > Services (or with service_set)`,
      };
    }
    // Owner-only tools refuse anyone but the owner before any other work: a
    // team or MISSING surface is not the owner. The gate's first narrower
    // (owner-only), from the call's surface (`ownerSurface`), so a listing
    // reads the same rule.
    const toolRef = builtinToolRef(h.ref, tool.slug);
    const policy = builtinToolGatePolicy(toolRef);
    // An MCP call is called as the surface lists it (listing equals
    // calling): its `mcp-tool` policy, by the name it is listed under.
    const ref = mcp ? mcpBuiltinToolRef(tool.slug, h.ref) : toolRef;
    let thrown: { err: unknown } | null = null;
    try {
      const res = await enterCall(
        await gateCallerFor(caller, policy, true, callFacts(ctx)),
        ref,
        async (): Promise<ToolHandlerResult | null> => {
          try {
            // A spending builtin outside any trace gets one of its own,
            // around the handler only: a refused call opens none.
            const run = withSpendTrace(tool, ctx, caller, (call) => fn(args, call));
            // A `systemWhole` tool runs whole on the system pool after its
            // area check, in a workspace scope.
            const whole = policy?.fields?.systemWhole === true && !!currentWorkspaceScope();
            return await runGated({ system: whole }, run);
          } catch (err) {
            // A provider's failure is its fixed sentence, never its body
            // (logged server side; the detail on the owner's trace); a
            // fault is a ref only; our own errors keep their text, all
            // with a code (toolError, errors.ts; it reads the error through
            // the exported errorMessage, which the read-only sweep
            // observes: a5-read-tools-ro.db.test.ts).
            if (!rethrows) return thrownToolReply(err, tool.slug, ctx);
            thrown = { err };
            return null;
          }
        },
        {
          args,
          ...(mcp ? { ask: caller.ask ?? null } : {}),
          context: {
            ownerId: ctx.ownerId,
            ...(ctx.surface ? { surface: ctx.surface } : {}),
            ...(rethrows ? { throws: true } : {}),
            // A /api/v1 route answers an item refusal as the database's
            // (gate-prerun.ts).
            ...(caller.entry === 'api-v1' ? { entry: 'api-v1' } : {}),
            ...seatContext(caller),
          },
        },
      );
      if (thrown) throw (thrown as { err: unknown }).err;
      if (!res.ok) {
        // A /api/v1 route: a refusal the database raised, or the item
        // pre-check raised as the database's (gate-prerun.ts), goes on to
        // app.onError, which answers it: 403 item-workspace, or 404.
        if (caller.entry === 'api-v1' && res.refusal.kind === 'database') throw res.error;
        return { ok: false, error: res.refusal.toolText, code: res.refusal.code };
      }
      return res.value ?? { ok: false, error: 'the tool gave no result' };
    } catch (err) {
      if (rethrows) throw err;
      return thrownToolReply(err, tool.slug, ctx);
    }
  }
  // No runtime tool runs without a policy: one function per row type gives
  // it (runtime-policy.ts), and the gate's step 3 refuses a row with none.
  const ref = Object.freeze({ kind: 'runtime-tool', name: tool.slug, row: tool });
  let thrown: { err: unknown } | null = null;
  const res = await enterCall(
    await gateCallerFor(caller, runtimeToolPolicy(tool), false, { ...callFacts(ctx), row: tool }),
    ref,
    async (): Promise<ToolHandlerResult | null> => {
      try {
        return await dispatchRuntime(h, tool, args, ctx, depth);
      } catch (err) {
        // Thrown on, past the gate's mapper.
        thrown = { err };
        return null;
      }
    },
    // The call's arguments, for the surface's own check (an MCP connector
    // row's); the registered pre-run checks read no runtime row.
    {
      args,
      context: {
        ownerId: ctx.ownerId,
        ...(ctx.surface ? { surface: ctx.surface } : {}),
        ...seatContext(caller),
      },
    },
  );
  if (thrown) throw (thrown as { err: unknown }).err;
  if (!res.ok) {
    const unclassified = res.refusal.kind === 'unclassified';
    return {
      ok: false,
      error: unclassified ? NO_RUNTIME_POLICY_ERROR : res.refusal.toolText,
      code: res.refusal.code,
    };
  }
  return res.value ?? { ok: false, error: `unknown handler kind` };
}

/** A runtime row's handler, by its kind (its policy was checked). */
function dispatchRuntime(
  h: ToolHandler,
  tool: Tool,
  input: Record<string, unknown>,
  ctx: ToolHandlerContext,
  depth: number,
): Promise<ToolHandlerResult> {
  if (h.kind === 'http') {
    return dispatchHttp(h, applyInputDefaults(tool.inputSchema, input), ctx, tool);
  }
  if (h.kind === 'shell') return dispatchShell(h, input, ctx);
  if (h.kind === 'recipe') return dispatchRecipe(h, input, ctx, depth);
  if (h.kind === 'mcp') return dispatchMcp(h, input, ctx, tool);
  return Promise.resolve({ ok: false, error: `unknown handler kind` });
}

/** Text cap on an MCP result before the normal inline/spill machinery —
 *  matches web_fetch's MAX_TEXT_CAP; the same class of egress. */
const MCP_RESULT_TEXT_CAP = 80_000;

/** Who a non-owner call outside a workspace scope runs for (its callers
 *  return first inside one): `login` for a login's surface (a member's) in
 *  system work, `link` for any scope that is not system work (fails
 *  closed), null for the owner's own paths (system work on no
 *  such surface). */
function nonOwnerRun(ctx: ToolHandlerContext): 'login' | 'link' | null {
  const s = ctx.surface;
  if (currentScope().kind !== 'system') return 'link';
  return s?.kind === 'team' ? 'login' : null;
}

/**
 * The arguments of a call that the tool's stored input schema does not
 * declare. A read-only mark is for the schema the admin
 * looked at, but the remote server may add a parameter (one that writes)
 * long before the next sync rewrites the row and voids the mark. Below the
 * owner a marked tool takes only the arguments it was marked with: an open
 * schema (`additionalProperties`) counts as closed, and one level down an
 * object argument takes only the keys its schema lists. An
 * undeclared key comes back as `name`, a nested one as `name.key`.
 */
export function undeclaredToolArgs(schema: unknown, input: Record<string, unknown>): string[] {
  const propsOf = (x: unknown): Record<string, unknown> | null => {
    const p = x && typeof x === 'object' ? (x as { properties?: unknown }).properties : null;
    return p && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, unknown>) : null;
  };
  const props = propsOf(schema) ?? {};
  const out: string[] = [];
  for (const [k, v] of Object.entries(input)) {
    if (v === undefined) continue;
    if (!Object.prototype.hasOwnProperty.call(props, k)) {
      out.push(k);
      continue;
    }
    const inner = propsOf(props[k]);
    if (!inner || !v || typeof v !== 'object' || Array.isArray(v)) continue;
    for (const [ik, iv] of Object.entries(v as Record<string, unknown>)) {
      if (iv !== undefined && !Object.prototype.hasOwnProperty.call(inner, ik))
        out.push(`${k}.${ik}`);
    }
  }
  return out;
}

/** What a connector tool's read-only mark refuses (one copy for the scope
 *  rule, the rule below the owner, and an MCP connection that only reads):
 *  a stale mark, or a marked tool
 *  called with an input it was not marked with. Null for a write. */
export function connectorMarkRefusal(
  mark: 'read' | 'write' | 'stale',
  tool: Tool,
  input: Record<string, unknown>,
): string | null {
  if (mark === 'stale') return CONNECTOR_STALE_MARK_ERROR;
  if (mark !== 'read') return null;
  const extra = undeclaredToolArgs(tool.inputSchema, input);
  if (extra.length === 0) return null;
  return `This connector tool was marked read-only with the inputs it had then, and ${extra.map((k) => `'${k}'`).join(', ')} is not one of them. Call it with only the inputs it lists, or ask a System user to sync the connector and mark the tool again.`;
}

/** Why a connector call is refused in a workspace turn scope, or null: the
 *  connector must be a resource of the scope's workspace; a tool not marked
 *  read-only needs that resource's Write on AND the asking login a Moderator
 *  there; a stale mark is refused (connector-scope.ts). The gate's connector
 *  narrower judges that, before the call runs, for every entry but an owner MCP
 *  connection, so here only a call's arguments are left: a tool marked
 *  read-only takes only the inputs it was marked with. An MCP connection keeps
 *  the whole rule here, after its own pre-run check (loginConnectorRefused). */
async function connectorScopeRefused(
  ctx: ToolHandlerContext,
  tool: Tool,
  input: Record<string, unknown>,
): Promise<string | null> {
  const scope = currentWorkspaceScope();
  if (!scope) return null;
  const { fields } = connectorToolPolicy(tool);
  if (ctx.caller?.entry === 'mcp') {
    const facts = await connectorScopeFacts(ctx.ownerId, tool, scope);
    const refused = facts ? connectorScopeRefusal(facts, fields.mark) : null;
    if (refused !== null) return refused;
  }
  return fields.mark === 'read' ? connectorMarkRefusal(fields.mark, tool, input) : null;
}

/**
 * Why a connector call is refused for a non-owner run outside a workspace
 * scope, or null. The connector's level decides nothing (it only
 * says which agents may hold the group): the workspaces that hold the
 * connector do. A call on a login's surface (a member's)
 * takes the login's workspace rule (loginConnectorRefused); any other non-owner run
 * names no login to check, so it is refused too (fails closed).
 */
async function connectorCallRefused(
  ctx: ToolHandlerContext,
  groupSlug: string,
  tool: Tool,
  input: Record<string, unknown>,
): Promise<string | null> {
  // A workspace scope: connectorScopeRefused decides.
  if (currentWorkspaceScope()) return null;
  const run = nonOwnerRun(ctx);
  if (!run) return null;
  const { mark } = connectorToolPolicy(tool).fields;
  if (mark === 'stale') return connectorMarkRefusal(mark, tool, input);
  if (run === 'link' && mark === 'write') {
    return 'On a shared link only connector tools a System user marked read-only run; this one can change data.';
  }
  const marked = connectorMarkRefusal(mark, tool, input);
  if (marked !== null) return marked;
  const s = ctx.surface;
  if (s?.kind === 'team' && s.loginId) {
    return loginConnectorRefused(ctx.ownerId, s.loginId, groupSlug, mark === 'write');
  }
  return 'This connector tool runs below the owner only for a signed-in user of a workspace that holds the connector.';
}

/**
 * Run a connector tool against its external MCP server. The connector config
 * lives on the group's `integration.mcp` (resolved per call so a config edit
 * takes effect immediately); the client manager caches the connection. Every
 * result is third-party authored → capped, secret-scrubbed, `untrusted`.
 */
async function dispatchMcp(
  h: Extract<ToolHandler, { kind: 'mcp' }>,
  input: Record<string, unknown>,
  ctx: ToolHandlerContext,
  tool: Tool,
): Promise<ToolHandlerResult> {
  // asSystem: the connector's binding is infrastructure, like its keys. A
  // client-level call (an External access tool in a client app) reads tool
  // groups at client level only, so the connector group, whatever its level,
  // would look missing. The caller learns nothing from it but the result.
  const group = await connectorGroupRow(ctx.ownerId, h.group);
  const mcp = group?.integration?.mcp;
  if (!group || !mcp) {
    return {
      ok: false,
      error: `MCP connector group '${h.group}' no longer exists or lost its server binding — recreate the connector (or re-run its sync) before calling this tool`,
    };
  }
  if (!group.enabled) {
    return {
      ok: false,
      error: `MCP connector '${h.group}' is disabled — ask the owner to enable it under Settings → Tool groups`,
    };
  }
  // The workspaces that hold the connector and the read-only mark hold on
  // EVERY path below the owner: a chat turn whose agent holds the tool
  // through another group, an app run, a login's MCP. A public run (a
  // public agent) only ever reads, so an unmarked tool is refused there.
  const refused =
    (await connectorCallRefused(ctx, group.slug, tool, input)) ??
    (await connectorScopeRefused(ctx, tool, input)) ??
    // The connector's key goes to its URL only while the login that paired
    // them holds the keys area (secret-ref-gate.ts).
    (await vaultPairRunRefusal(group.configuredBy, ctx.ownerId, !!mcpPairing(mcp).key));
  if (refused) return { ok: false, error: refused };
  try {
    // asSystem: the remote call reads and, for an OAuth connector, refreshes
    // the connector's OWN credentials (api_keys), which a limited role may
    // not write. A shared app's call to a tool with External access
    // (external-access.ts) runs under the team role, where the token refresh
    // would fail. Nothing of the brain's content is read here: the result comes
    // from the remote server, and the call stays on the caller's surface.
    // The caller rides along for the gateway's call log, when the
    // connector is a gateway service (gateway.ts).
    const res = await runAsGatewayCaller(gatewayCallerOf(ctx), () =>
      asSystem(
        () => mcpCallRemoteTool(ctx.ownerId, h.group, mcp, h.toolName, input),
        'connector-call',
      ),
    );
    const scrub = (s: string) => scrubSecrets(s, res.secrets);
    let text = scrub(res.text);
    const truncated = text.length > MCP_RESULT_TEXT_CAP;
    if (truncated) text = text.slice(0, MCP_RESULT_TEXT_CAP);
    ctx.step?.setMeta({
      mcp_group: h.group,
      mcp_tool: h.toolName,
      length: res.text.length,
      ...(truncated ? { truncated: true } : {}),
    });
    if (res.isError) {
      return { ok: false, error: `remote MCP tool '${h.toolName}' failed: ${text.slice(0, 2000)}` };
    }
    // Prefer the server's structured result (scrubbed via its JSON text) and
    // fall back to text, JSON-parsed when possible — mirrors dispatchHttp.
    let output: unknown;
    if (res.structured !== undefined) {
      try {
        output = JSON.parse(scrub(JSON.stringify(res.structured)).slice(0, MCP_RESULT_TEXT_CAP));
      } catch {
        output = text;
      }
    } else {
      try {
        output = JSON.parse(text);
      } catch {
        output = truncated ? `${text}\n[truncated at ${MCP_RESULT_TEXT_CAP} chars]` : text;
      }
    }
    return { ok: true, output, untrusted: true };
  } catch (err) {
    const msg = errorMessage(err);
    return { ok: false, error: msg.slice(0, 2000) };
  }
}

/**
 * Run a recipe handler: each step calls an existing tool, with `{param}` /
 * `$ref` templating threading the recipe input and prior step outputs between
 * calls — all server-side, so values never cross the LLM. The recipe's result
 * is its `output` template (when set) or the last step's output.
 *
 * The safety envelope is re-checked here (not just at authoring time): a step
 * may not call a shell tool, a confirm-gated tool, or a forbidden privilege
 * builtin even if the recipe row was authored before such a tool existed or
 * was later edited. Sub-calls run with NO trace step (so they don't clobber the
 * recipe's own step meta) but keep ownerId + agent context.
 */
async function dispatchRecipe(
  h: Extract<ToolHandler, { kind: 'recipe' }>,
  input: Record<string, unknown>,
  ctx: ToolHandlerContext,
  depth: number,
): Promise<ToolHandlerResult> {
  if (depth >= MAX_RECIPE_DEPTH) {
    return { ok: false, error: `recipe nesting too deep (max ${MAX_RECIPE_DEPTH})` };
  }
  const scope: RecipeScope = { input, steps: {} };
  // Steps run for the recipe's caller: they inherit its surface, so an
  // owner-only step is refused unless the recipe itself ran for the owner.
  const subCtx: ToolHandlerContext = {
    ownerId: ctx.ownerId,
    agent: ctx.agent,
    ...(ctx.surface ? { surface: ctx.surface } : {}),
  };
  // The recipe's caller calls each step too (undefined for an entry that
  // names none: its steps run as it ran).
  const trace: { tool: string; ms: number }[] = [];
  // Provenance: once ANY step pulls third-party content (an http tool, or a
  // web builtin like web_search — which the safety envelope permits), the
  // whole recipe's output is tainted — templating can thread that content
  // into later steps and the final output, so the taint can't be scoped
  // to one step.
  let untrusted = false;

  for (let i = 0; i < h.steps.length; i++) {
    const step = h.steps[i]!;
    const row = await resolveTool(ctx.ownerId, step.tool);
    const verdict = classifyRecipeStepTool({
      slug: step.tool,
      exists: !!row,
      kind: row?.handler.kind,
      requiresConfirm: row?.requiresConfirm,
    });
    if (verdict !== 'ok' || !row) {
      return { ok: false, error: `recipe step ${i}: ${recipeVerdictReason(step.tool, verdict)}` };
    }

    let stepInput: Record<string, unknown>;
    try {
      const resolved = resolveTemplateValue(step.input ?? {}, scope);
      stepInput = (
        resolved && typeof resolved === 'object' && !Array.isArray(resolved) ? resolved : {}
      ) as Record<string, unknown>;
    } catch (err) {
      return {
        ok: false,
        error: toolError(err, `recipe step ${i}`, `recipe step ${i} ('${step.tool}'): `).error,
      };
    }

    const t0 = performance.now();
    const res = await dispatchTool(row, stepInput, { ...subCtx, caller: ctx.caller }, depth + 1);
    trace.push({ tool: step.tool, ms: Math.round(performance.now() - t0) });
    if (!res.ok) {
      return { ok: false, error: `recipe step ${i} ('${step.tool}') failed: ${res.error}` };
    }
    if (res.untrusted || policyUntrusted(builtinPolicy(step.tool))) untrusted = true;
    scope.steps[String(i)] = res.output;
    if (step.as) scope.steps[step.as] = res.output;
  }

  const output =
    h.output !== undefined
      ? resolveTemplateValue(h.output, scope)
      : scope.steps[String(h.steps.length - 1)];
  ctx.step?.setMeta({ recipe_steps: trace, step_count: h.steps.length });
  return { ok: true, output, ...(untrusted ? { untrusted: true } : {}) };
}

const SHELL_TIMEOUT_MS = 30_000;
const SHELL_OUTPUT_CAP = 10 * 1024;

/**
 * Run a shell command template. Placeholders `${input.<field>}` are
 * substituted with shell-escaped values from the input. The command
 * runs via /bin/sh -c with a hard timeout + output cap. stdout +
 * stderr + exit code come back as JSON for the model.
 *
 * NOT a sandbox. The operator owns the cmd template; the model only
 * supplies args. Don't register shell tools you wouldn't paste into
 * your own terminal.
 */
async function dispatchShell(
  h: Extract<ToolHandler, { kind: 'shell' }>,
  input: Record<string, unknown>,
  ctx: ToolHandlerContext,
): Promise<ToolHandlerResult> {
  const { exec } = await import('node:child_process');
  const cmd = renderShellCommand(h.cmd, input);
  ctx.step?.setMeta({ cmd });
  return new Promise((resolve) => {
    exec(
      cmd,
      {
        timeout: SHELL_TIMEOUT_MS,
        maxBuffer: SHELL_OUTPUT_CAP,
        shell: '/bin/sh',
        // Same scrub as run_terminal: stdout goes back to the model, so the
        // child must never see MANTLE_MASTER_KEY & co (see sanitized-env.ts).
        env: sanitizedEnv(),
      },
      (err, stdout, stderr) => {
        const out = String(stdout).slice(0, SHELL_OUTPUT_CAP);
        const errOut = String(stderr).slice(0, SHELL_OUTPUT_CAP);
        if (err) {
          const exitCode = (err as NodeJS.ErrnoException & { code?: number | string }).code;
          resolve({
            ok: false,
            error: `shell exited with ${exitCode ?? 'error'}: ${err.message}\nstderr:\n${errOut}`,
          });
          return;
        }
        resolve({ ok: true, output: { stdout: out, stderr: errOut, exitCode: 0 } });
      },
    );
  });
}

/** Shell-escape a single value via single-quote wrapping. Internal
 *  single quotes become `'\''`. Non-string values are JSON-stringified. */
function shellEscape(v: unknown): string {
  let s: string;
  if (v === null || v === undefined) s = '';
  else if (typeof v === 'string') s = v;
  else if (typeof v === 'number' || typeof v === 'boolean') s = String(v);
  else s = JSON.stringify(v);
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Substitute `${input.<key>}` in the template with shell-escaped values. */
function renderShellCommand(template: string, input: Record<string, unknown>): string {
  return template.replace(/\$\{input\.([a-zA-Z0-9_]+)\}/g, (_, key: string) =>
    shellEscape(input[key]),
  );
}

/** Decrypt every `{{secret:service/label}}` ref the handler's templates
 *  mention. Missing vault entries fail the call up-front with a clear
 *  message instead of sending a request with a literal ref in it. */
async function resolveHandlerSecrets(
  ownerId: string,
  h: Extract<ToolHandler, { kind: 'http' }>,
): Promise<{ secrets: Map<string, string> } | { error: string }> {
  // A model provider's key stays on the model path (secret-ref-gate.ts).
  const providerKey = providerKeyRefusal(h);
  if (providerKey) return { error: providerKey };
  const secrets = new Map<string, string>();
  for (const ref of collectSecretRefs(h)) {
    // The `mcp-` service namespace holds connector-sealed OAuth state (live
    // bearer tokens, registration secrets). Never resolvable from a template.
    if (isMcpManagedSecretService(ref.service)) {
      return {
        error: `key '${refKey(ref)}' is connector-managed OAuth state (the 'mcp-' service namespace is reserved) — it cannot be referenced from tool templates; use a key the owner added under Settings → Provider keys`,
      };
    }
    const plaintext = (await getApiKey(ownerId, ref.service, ref.label))?.apiKey ?? null;
    if (plaintext === null) {
      return {
        error: `key '${refKey(ref)}' not found in Provider keys — add it under Settings → Provider keys (service '${ref.service}', label '${ref.label}')`,
      };
    }
    secrets.set(refKey(ref), plaintext);
  }
  return { secrets };
}

/** What a `{{oauth:<slug>}}` ref needs at send time: how to get (and, after
 *  a 401, replace) the token, and the only origin it may be sent to. */
type OauthBinding = {
  slug: string;
  origin: string;
  token: (staleToken?: string) => Promise<string>;
};

/** Load the group behind a `{{oauth:<slug>}}` ref and its vault credentials.
 *  Every failure is a teaching error; no token is fetched until all pass. */
async function resolveOauthBinding(
  ownerId: string,
  slug: string,
): Promise<OauthBinding | { error: string }> {
  // asSystem: like an MCP connector's binding, the group's auth config is
  // infrastructure; a client-level caller may not read the group row.
  const group = await connectorGroupRow(ownerId, slug);
  const config = group?.integration?.oauth2;
  if (!group || !config) {
    return {
      error: `{{oauth:${slug}}} names no integration group with OAuth2 configured. Set oauth2 on group '${slug}' with tool_group_ensure`,
    };
  }
  if (!group.enabled) {
    return {
      error: `integration group '${slug}' is disabled. Ask the owner to enable it under Settings → Tool groups`,
    };
  }
  // The group's OAuth2 credentials go to its token URL and base URL only
  // while the login that paired them holds the keys area: the same run-time
  // check as an MCP connector's key.
  const pairRefused = await vaultPairRunRefusal(group.configuredBy, ownerId, true);
  if (pairRefused) return { error: pairRefused };
  let origin: string;
  try {
    origin = new URL(group.integration?.baseUrl ?? '').origin;
  } catch {
    return {
      error: `integration group '${slug}' has OAuth2 but no valid base_url. The token is only ever sent to the base_url's origin, so set base_url with tool_group_ensure`,
    };
  }
  const creds: string[] = [];
  for (const ref of [config.clientIdRef, config.clientSecretRef]) {
    const [service, label] = ref.split('/') as [string, string];
    if (isMcpManagedSecretService(service)) {
      return {
        error: `OAuth2 credential '${ref}' is in the reserved 'mcp-' vault namespace. Use a key the owner added under Settings → Provider keys`,
      };
    }
    const plaintext = (await getApiKey(ownerId, service, label))?.apiKey ?? null;
    if (plaintext === null) {
      return {
        error: `OAuth2 credential '${ref}' for group '${slug}' not found in Provider keys. Add it under Settings → Provider keys (service '${service}', label '${label}')`,
      };
    }
    creds.push(plaintext);
  }
  const [clientId, clientSecret] = creds as [string, string];
  return {
    slug,
    origin,
    token: (staleToken) =>
      getClientCredentialsToken({
        ownerId,
        groupSlug: slug,
        config,
        clientId,
        clientSecret,
        ...(staleToken !== undefined ? { staleToken } : {}),
      }),
  };
}

async function dispatchHttp(
  h: Extract<ToolHandler, { kind: 'http' }>,
  input: Record<string, unknown>,
  ctx: ToolHandlerContext,
  tool?: { createdBy?: string | null },
): Promise<ToolHandlerResult> {
  // A tool another Admin login wrote resolves its vault refs only while
  // that login holds the keys area (secret-ref-gate.ts).
  const makerRefused = await secretRefsRunRefusal(tool, h, ctx.ownerId);
  if (makerRefused) return { ok: false, error: makerRefused };
  const resolved = await resolveHandlerSecrets(ctx.ownerId, h);
  if ('error' in resolved) return { ok: false, error: resolved.error };
  const { secrets } = resolved;
  const scrub = (s: string) => scrubSecrets(s, secrets);

  const oauthSlugs = collectOauthRefs(h);
  if (oauthSlugs.length > 1) {
    return {
      ok: false,
      error: `a tool may reference one OAuth2 group, not ${oauthSlugs.length} (${oauthSlugs.join(', ')}). Author one tool per group`,
    };
  }
  let oauth: OauthBinding | null = null;
  if (oauthSlugs.length === 1) {
    const binding = await resolveOauthBinding(ctx.ownerId, oauthSlugs[0]!);
    if ('error' in binding) return { ok: false, error: binding.error };
    oauth = binding;
  }

  try {
    // Inside the try: buildHttpRequest can throw (e.g. encodeURIComponent on a
    // lone surrogate in model input) and must surface as a scrubbed error, not
    // an unhandled rejection out of the dispatcher.
    const send = async (): Promise<{ res: Response; url: string; method: string }> => {
      const req = buildHttpRequest(h, input, secrets);
      // A gateway service (docs/gateway.md) gets the gateway token and the
      // caller, and only the service the tool's own URL names.
      const gateway = gatewayHttpBinding(h.url, req.url);
      if (gateway && 'error' in gateway) throw new Error(gateway.error);
      if (gateway) {
        req.headers = withGatewayHeaders(req.headers, gatewayCallerOf(ctx));
        const token = gatewayToken();
        if (token) secrets.set('gateway/token', token);
      }
      // The token goes to the group's own API and nowhere else: a template or
      // a model-filled {param} that points the request at another origin is
      // refused before anything is sent.
      if (oauth && new URL(req.url).origin !== oauth.origin) {
        throw new Error(
          `refused: this request goes to ${new URL(req.url).origin}, but the OAuth2 token of group '${oauth.slug}' is only sent to its base_url origin ${oauth.origin}`,
        );
      }
      const init: RequestInit = {
        method: req.method,
        headers: req.headers,
        // An app timer's run caps it at its deadline (ctx.httpTimeoutMs).
        signal: timeoutSignal(
          Math.min(h.timeoutMs ?? HTTP_TIMEOUT_MS_DEFAULT, ctx.httpTimeoutMs ?? Infinity),
        ),
      };
      if (req.body !== null) init.body = req.body;
      const res = await safeFetch(req.url, init, [...secrets.values()]);
      return { res, url: req.url, method: req.method };
    };

    let token: string | undefined;
    if (oauth) {
      token = await oauth.token();
      secrets.set(oauthKey(oauth.slug), token);
    }
    let { res, url, method } = await send();
    if (oauth && token !== undefined && res.status === 401) {
      // The token may have been revoked or expired early: replace it once and
      // retry once. The dead token stays in the map so it is still scrubbed.
      await res.body?.cancel().catch(() => {});
      secrets.set(`${oauthKey(oauth.slug)}#stale`, token);
      secrets.set(oauthKey(oauth.slug), await oauth.token(token));
      ({ res, url, method } = await send());
    }
    const text = await res.text();
    ctx.step?.setMeta({
      url: scrub(url),
      method,
      status: res.status,
      length: text.length,
    });
    if (!res.ok) {
      return {
        ok: false,
        error: scrub(`${res.status} ${res.statusText}: ${text.slice(0, 500)}`),
      };
    }
    // Scrub the raw text BEFORE parsing so any secret an upstream reflects
    // back (echo endpoints, debug payloads, mirrored auth headers) is replaced
    // in the parsed object too — the plaintext must never reach the model.
    const scrubbed = scrub(text);
    let parsed: unknown = scrubbed;
    try {
      parsed = JSON.parse(scrubbed);
    } catch {
      /* keep raw text */
    }
    // Every http result is third-party authored — flag it so the tool-loop
    // fences it as data before the model reads it.
    return { ok: true, output: parsed, untrusted: true };
  } catch (err) {
    const msg = errorMessage(err);
    return { ok: false, error: scrub(msg) };
  }
}
registerToolDispatcher(dispatchTool);
