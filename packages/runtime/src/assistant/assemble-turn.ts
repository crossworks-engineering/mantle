/**
 * Shared responder-turn ASSEMBLY — the prompt/tool/budget preparation every
 * conversational surface (web /assistant, Telegram, Team Chat) runs before its
 * tool loop. One copy, so a fix to the drift-prone middle lands once:
 *
 *   - identity block (Journal user lane, memory_config.inject_journal-gated)
 *   - working-notes block (Journal agent lane, inject_working_notes-gated)
 *   - skills → system prompt (+ an optional surface suffix, e.g. Telegram's
 *     audio-tag instructions)
 *   - volatile context: time line + surface extras + open-heartbeat awareness
 *   - tool allowlist from granted tool GROUPS + the per-turn heartbeat
 *     continuity-tool affordance
 *   - per-user adaptive thinking budget
 *   - per-agent tool-loop overrides (max_iterations clamp + tool-volume caps)
 *   - delegation allowlist + result-handling config
 *
 * Surfaces keep their own I/O (persistence, delivery, tracing shape) — this is
 * deliberately assembly only. See run-team-turn.ts's header for why the
 * surfaces stay siblings.
 *
 * Also home to the shared image-routing pair (`decideImageRouting` +
 * `runWithImageFallback`): transcript-default vision gating and the
 * retry-without-the-image fallback the web path grew after Bedrock's opaque
 * "Could not process image" failures (the Telegram copy had missed both — the
 * b1/b2 parity drift this extraction resolves).
 */

import type { Agent } from '@mantle/db';
// The guard's leaf module: no tool registry loads with the assembly.
import { turnDelegates } from '@mantle/tools/invoke-agent-guards';
import { delegationTurnOf } from '@mantle/tools/outside-admin';
import { sharedWorkspacesBlock } from '@mantle/tools/shared-search';
import type { ToolSurface } from '@mantle/tools/surface';
import {
  delegationHintLine,
  loadDelegates,
  suggestDelegate,
  type DelegationHint,
} from '@mantle/decisions';
import {
  builtinPolicy,
  composeSystemPromptWithSkills,
  effectiveToolSlugs,
  isBuiltinReadOnly,
  resolveAgentSkills,
  resolveAgentToolGroups,
  resolveAgentTools,
  type SkillForRuntime,
} from '../agent';
import {
  buildIdentityContext,
  buildJournalTier1,
  buildWorkingNotesContext,
  journalTiersOf,
  buildTimeContextLine,
  profileThinking,
  resolveAgentThinking,
  type ProfilePreferences,
  type ThinkingEffort as ContentThinkingEffort,
} from '@mantle/content';
import type { ThinkingEffort } from '@mantle/voice';

/**
 * Pin the two ThinkingEffort vocabularies together.
 *
 * `@mantle/content` owns the stored preference tiers and `@mantle/voice` owns the
 * wire contract, and voice deliberately does NOT depend on content (it is the
 * low-level adapter layer and would drag in db/files/search for five string
 * literals). This package already imports both, so it is the one place the two
 * can be compared — a mutual-assignability check that costs nothing at runtime
 * and fails the build the moment one list gains a tier the other lacks.
 */
type _EffortVocabulariesMatch = [
  ContentThinkingEffort extends ThinkingEffort ? true : never,
  ThinkingEffort extends ContentThinkingEffort ? true : never,
];
import {
  buildOpenHeartbeatContext,
  HEARTBEAT_RESPONDER_TOOLS,
  hasActiveHeartbeatsOnSurface,
  openHeartbeatsForSurface,
} from '../heartbeats';
import { maxImageBytesFor, modelSupportsVision, refreshModelCatalog } from '@mantle/tracing';
import { turnInAnchorThread, withAgentViewer } from '../agent/agent-viewer';
import { agentUiToolSlugsFor } from '../agent-ui/slugs';

/** Where a turn's open-heartbeat awareness is scoped. Mirrors the surface
 *  union `openHeartbeatsForSurface` takes (Team Chat has no heartbeats, so
 *  team turns simply omit it). */
export type HeartbeatSurface = { kind: 'telegram'; chatId: string } | { kind: 'web' };

/** Per-agent tool-loop overrides from memory_config, pre-clamped where the
 *  runtime owns the clamp. Spread straight into `runToolLoop(...)`. */
export type ResponderLoopOverrides = {
  maxIterations?: number;
  maxToolCallsPerTurn?: number;
  maxCallsPerToolPerTurn?: number;
};

export type AssembleResponderTurnOptions = {
  ownerId: string;
  agent: Agent;
  /** The login the turn answers: its scope's login. */
  loginId?: string | null;
  /** The owner surface's signed-in login: whom the Admin assistant
   *  answers when `loginId` is not set. */
  ownerLoginId?: string | null;
  /** Pre-loaded profile preferences. Loaded by the caller because the web
   *  path may have just auto-switched the timezone (applyAutoTimezone) and
   *  the time line below must reflect the updated prefs. */
  prefs: ProfilePreferences;
  /** Log prefix for the best-effort skip warnings ('[assistant]', '[agent]',
   *  '[team-turn]') so operator logs keep their per-surface identity. */
  logPrefix: string;
  /** Inject the Journal-derived identity block (still gated per-agent by
   *  memory_config.inject_journal). Team turns pass false — owner-personal
   *  context must never reach an external member (hard isolation). */
  includeIdentity?: boolean;
  /** Appended verbatim after the skills prompt inside the CACHED prefix —
   *  stable-per-turn surface decoration (Telegram's audio-tag instructions).
   *  Anything that churns per turn belongs in `volatileExtras` instead. */
  systemPromptSuffix?: string;
  /** Extra volatile lines between the time line and the heartbeat block
   *  (web: device location + timezone-switch note; team: the member-identity
   *  line). Falsy entries are dropped. */
  volatileExtras?: Array<string | null | undefined>;
  /** Where open heartbeats are checked for the awareness block + the
   *  continuity-tool affordance. Omit to skip heartbeats entirely (team). */
  heartbeatSurface?: HeartbeatSurface;
  /** Resolve the per-user adaptive thinking budget (web + Telegram). Team
   *  turns pass false — no owner thinking budget for an external member. */
  withThinking?: boolean;
  /** Honour memory_config.delegate_to (default true). A workspace turn
   *  (delegationTurnOf of `surface`, in this scope) gets the workspace
   *  delegates of it only (turnDelegates, WORKSPACE_DELEGATE_SLUGS),
   *  whatever the caller passes: the same rule the delegation gateway
   *  enforces at the call. False: no delegation at all (a Telegram
   *  workspace turn and a workspace run, whose member turn ledger slot has
   *  no tokens settled yet). */
  allowDelegation?: boolean;
  /** The surface the turn's tool loop runs on (its loop's `surface`).
   *  Required, so every caller says it: with the turn's scope it decides
   *  whether this is a workspace turn (delegationTurnOf, the gateway's one
   *  definition). A missing surface reads as a workspace turn (fail
   *  closed). */
  surface: ToolSurface | undefined;
  /** The user's message for this turn (plus the previous user message as
   *  context). Enables the decider's `delegation_hint` use: one typed
   *  decision picks which delegate (or none) the message looks like, and in
   *  live mode a hint line joins the volatile context. Omit on surfaces that
   *  cannot delegate; the hint is skipped when `delegateTo` is empty. */
  inboundText?: string;
  previousUserText?: string | null;
  /** Slugs removed AFTER group resolution (an MCP simulation's
   *  exclude_tools). */
  excludeToolSlugs?: readonly string[];
  /** Drop the tools that read the owner's private corpus (their policy's
   *  `privateCorpus`: mail, the Journal) AFTER group resolution: the team
   *  private-reads gate (read off the policy). Enforced here at tool resolution so a
   *  manifest change that re-adds them to a group can't bypass the switch. */
  excludePrivateCorpus?: boolean;
  /** Read-only turn: keep ONLY tools the registry marks safe (mutate nothing,
   *  send nothing outward). Applied LAST, after every other add — including
   *  the heartbeat affordance — so nothing can slip a write tool back in.
   *  Default-deny, so an unmarked or user-defined tool is dropped. Used by
   *  the MCP `read_only` preset; see `isBuiltinReadOnly`. */
  readOnly?: boolean;
  /** Offer the agent UI tools (ui_*, docs/agent-ui.md): a per-turn
   *  affordance like the heartbeat continuity tools, never a stored grant.
   *  Set only by a turn that named its window, whose login turned the agent
   *  UI setting on, and that streams (run-turn.ts, run-team-turn.ts); its
   *  loop's surface carries the window (`uiWindowId`). */
  agentUiTools?: boolean;
};

export type AssembledResponderTurn = {
  attachedSkills: SkillForRuntime[];
  /** Cached prefix (breakpoint 1): identity + persona + skills + suffix —
   *  stable across turns. */
  effectiveSystemPrompt: string;
  /** Journal tier 1 (purpose + identity/goal/preference) for the cached
   *  notes block, when memory_config.journal_tiers is `live`; '' otherwise
   *  (the old blocks are then inside effectiveSystemPrompt). */
  journalBlock: string;
  /** Uncached volatile slot: time line + surface extras + heartbeat block. */
  volatileContext: string;
  /** Slugs of open (expecting-reply) heartbeats that influenced this turn —
   *  callers thread this into their trace so /traces can pivot on "influenced
   *  by heartbeat X". Empty when none / no surface. */
  relatedHeartbeatSlugs: string[];
  allowedTools: Awaited<ReturnType<typeof resolveAgentTools>>;
  thinkingBudget: number | undefined;
  thinkingEffort: ThinkingEffort | undefined;
  /** The budget a delegated agent on inherit receives: the person's profile
   *  budget, NOT this agent's own effort (see `inheritThinkingBudget` on
   *  runToolLoop). */
  inheritThinkingBudget: number | undefined;
  delegateTo: string[];
  /** The decider's delegation hint for this turn (null = use off / short
   *  message / no delegates / failed). Callers put its compact form into the
   *  turn's trace `data` (`delegationHintTraceData`) so shadow mode leaves a
   *  record even though the assembly ran before the trace opened. */
  delegationHint: DelegationHint | null;
  resultHandling: NonNullable<Agent['memoryConfig']>['result_handling'] | null;
  loopOverrides: ResponderLoopOverrides;
};

/**
 * Assemble the shared middle of one responder turn. Pure preparation — no
 * trace, no persistence, no delivery; the caller owns those. Best-effort
 * context (identity, heartbeats) soft-fails with a warning, never sinks the
 * turn.
 */
/** Assemble at the agent's level: the prompt derives context from the brain
 *  too. */
export function assembleResponderTurn(
  opts: AssembleResponderTurnOptions,
): Promise<AssembledResponderTurn> {
  return withAgentViewer(opts.agent, () => assembleResponderTurnAtLevel(opts), {
    loginId: opts.loginId ?? null,
    ownerLoginId: opts.ownerLoginId ?? null,
  });
}

async function assembleResponderTurnAtLevel(
  opts: AssembleResponderTurnOptions,
): Promise<AssembledResponderTurn> {
  const { ownerId, agent, prefs, logPrefix } = opts;
  const memoryConfig = (agent.memoryConfig ?? {}) as {
    inject_journal?: boolean;
    inject_working_notes?: boolean;
    journal_tiers?: 'off' | 'shadow' | 'live';
    delegate_to?: string[];
    max_iterations?: number;
    max_tool_calls?: number;
    max_calls_per_tool?: number;
  };

  // Own skills + the usage skill of every granted integration group (the
  // know-how travels with the grant — see resolveAgentSkills).
  const attachedSkills = await resolveAgentSkills(ownerId, agent.skillSlugs ?? [], {
    toolGroupSlugs: agent.toolGroupSlugs ?? [],
  });
  // One-line "current time + timezone + locale" so the agent can resolve
  // relative references like "tomorrow at 3pm" into a UTC ISO when calling
  // event_create. It carries a per-turn millisecond timestamp, so it MUST
  // ride in the uncached volatile block — prepending it to the system prompt
  // would put it inside cache breakpoint 1 and make the persona prefix miss
  // on every turn.
  const timeContextLine = buildTimeContextLine(prefs);
  const promptWithSkills = composeSystemPromptWithSkills(agent.systemPrompt, attachedSkills, {
    agentName: agent.name,
    houseStyle: prefs.houseStyle,
  });

  // Open-heartbeat awareness: if the user has heartbeats on this surface that
  // are currently waiting on a reply (state.expecting_reply truthy), append a
  // small awareness block so the agent knows it's mid-conversation with one of
  // its own proactive tasks and should call heartbeat_update_state after
  // acting on the user's reply. Best-effort; a DB blip here shouldn't kill the
  // turn.
  let openHeartbeatBlock = '';
  let relatedHeartbeatSlugs: string[] = [];
  if (opts.heartbeatSurface) {
    try {
      const open = await openHeartbeatsForSurface(ownerId, opts.heartbeatSurface);
      relatedHeartbeatSlugs = open.map((o) => o.slug);
      const block = buildOpenHeartbeatContext(open);
      if (block) openHeartbeatBlock = `\n\n${block}`;
    } catch (err) {
      console.error(
        `${logPrefix} open-heartbeat context skipped:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  // Always-on identity context — the "who you are" block distilled from the
  // user's Journal (deterministic, no LLM; empty when there are none). Opt
  // out per-agent with memory_config.inject_journal=false. Prepended so it
  // reads as durable user-truth at the top of the (cached) system block.
  // With the tiers live (memory_config.journal_tiers = 'live', implied by
  // notes_target = 'journal') neither block goes here: tier 1 rides the
  // cached notes block (after the persona prompt, so a Journal write no
  // longer re-bills the whole prefix) and tiers 2/3 come per turn from
  // loadConversationContext. Every block is scoped to this agent: an entry
  // another agent learned is not ours. docs/journal.md "Tiers".
  //
  // The learned lanes (tier 1, the identity block, working notes) are
  // learned from the anchor's own thread and ride only a turn in it:
  // another user's turn gets none of them. The Journal
  // entries themselves are left as they are.
  const journalLive = journalTiersOf(memoryConfig) === 'live';
  const learnedLanes =
    (opts.includeIdentity ?? true) &&
    turnInAnchorThread(ownerId, opts.loginId ?? opts.ownerLoginId ?? null);
  let journalBlock = '';
  if (journalLive && learnedLanes && memoryConfig.inject_journal !== false) {
    try {
      journalBlock = await buildJournalTier1(ownerId, agent.slug);
    } catch (err) {
      console.error(
        `${logPrefix} journal tier 1 skipped:`,
        err instanceof Error ? err.message : err,
      );
    }
  }
  let identityBlock = '';
  if (!journalLive && learnedLanes && memoryConfig.inject_journal !== false) {
    try {
      const block = await buildIdentityContext(ownerId, agent.slug);
      if (block) identityBlock = `${block}\n\n`;
    } catch (err) {
      console.error(
        `${logPrefix} identity context skipped:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  // Per-agent "# Working notes" — the agent lane of the Journal (lessons,
  // expectations, open gap questions). Shares the includeIdentity gate: it is
  // owner-internal context and must never reach an external team member. Opt
  // out per-agent with memory_config.inject_working_notes=false. Deterministic
  // and cached, same posture as the identity block.
  let workingNotesBlock = '';
  if (!journalLive && learnedLanes && memoryConfig.inject_working_notes !== false) {
    try {
      const block = await buildWorkingNotesContext(ownerId, agent.slug);
      if (block) workingNotesBlock = `${block}\n\n`;
    } catch (err) {
      console.error(
        `${logPrefix} working-notes context skipped:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  // Cached prefix (breakpoint 1): identity + persona + skills + suffix — all
  // stable across turns. The time line, per-turn surface extras, and the
  // heartbeat block ("asked Nmin ago" churns) go to the uncached volatile
  // slot instead.
  const effectiveSystemPrompt =
    identityBlock + workingNotesBlock + promptWithSkills + (opts.systemPromptSuffix ?? '');

  // Decider, use `delegation_hint` (experimental, owner-switched): which
  // delegate does this message look like work for. Null (off / short
  // message / no delegates / failed) = no line. In shadow the answer only
  // lands in the trace; in live one hint line rides in the volatile slot —
  // a hint, never a route: the tool loop's allowlist is what delegation is
  // checked against. Best-effort like the blocks above.
  //
  // A workspace turn (delegationTurnOf: its surface is not the owner's, or
  // its scope does not hold the Admin workspace) is shown the workspace
  // delegates of its list only (turnDelegates): the rule the delegation
  // gateway (invoke_agent) enforces at the call, read here by the same
  // function from the same scope and surface, so the enum, the roster and
  // the hint never offer what the call refuses.
  const listed = (opts.allowDelegation ?? true) ? (memoryConfig.delegate_to ?? []) : [];
  const workspaceTurn = listed.length > 0 && (await delegationTurnOf(opts.surface)).workspaceTurn;
  const delegateTo = turnDelegates(listed, { workspaceTurn });
  let delegationHint: DelegationHint | null = null;
  let delegationHintText: string | null = null;
  if (opts.inboundText && delegateTo.length > 0) {
    try {
      delegationHint = await suggestDelegate({
        ownerId,
        message: opts.inboundText,
        previousUserMessage: opts.previousUserText ?? null,
        delegates: await loadDelegates(ownerId, delegateTo),
      });
      delegationHintText = delegationHintLine(delegationHint);
    } catch (err) {
      console.error(
        `${logPrefix} delegation hint skipped:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  const volatileContext = [
    timeContextLine,
    ...(opts.volatileExtras ?? []),
    // The workspaces linked boxes share with this turn's scope, by name
    // ('' for most): so the model searches them when the subject is theirs.
    await sharedWorkspacesBlock({ ownerId, surface: opts.surface }),
    delegationHintText,
    openHeartbeatBlock.trim(),
  ]
    .filter(Boolean)
    .join('\n\n');

  // Resolve the agent's tool allowlist from its granted tool groups (groups
  // are the sole grant). Empty result → tool-loop sends no `tools`.
  //
  // Heartbeat continuity tools (update_state / complete / snooze) are a
  // per-turn AFFORDANCE, not a stored grant: inject them only when
  // there's an active heartbeat on this surface for the model to act on.
  // No runtime magic the rest of the time. See docs/heartbeats.md §4
  // "Permission model & runtime hygiene".
  const groupTools = await resolveAgentToolGroups(ownerId, agent.toolGroupSlugs ?? []);
  let allowedToolSlugs = effectiveToolSlugs(groupTools);
  if (opts.excludeToolSlugs?.length) {
    const gated = new Set(opts.excludeToolSlugs);
    allowedToolSlugs = allowedToolSlugs.filter((s) => !gated.has(s));
  }
  if (opts.excludePrivateCorpus) {
    allowedToolSlugs = allowedToolSlugs.filter((s) => builtinPolicy(s)?.privateCorpus !== true);
  }
  if (opts.heartbeatSurface) {
    const hasHeartbeats = await hasActiveHeartbeatsOnSurface(ownerId, opts.heartbeatSurface).catch(
      () => false,
    );
    if (hasHeartbeats) {
      allowedToolSlugs = [
        ...allowedToolSlugs,
        ...HEARTBEAT_RESPONDER_TOOLS.filter((s) => !allowedToolSlugs.includes(s)),
      ];
    }
  }
  if (opts.agentUiTools) {
    // ui_look answers with a picture: offered only to a model that sees
    // images (the same check the tool loop's pictures use).
    allowedToolSlugs = [
      ...allowedToolSlugs,
      ...agentUiToolSlugsFor(modelSupportsVision(agent.model)).filter(
        (s) => !allowedToolSlugs.includes(s),
      ),
    ];
  }
  // Read-only preset, applied LAST so it also strips anything the heartbeat
  // affordance just added. Default-deny: only registry-marked reads survive,
  // so a new write builtin — or any user-defined API/recipe tool — is out
  // without this file ever being touched again.
  if (opts.readOnly) {
    allowedToolSlugs = allowedToolSlugs.filter((s) => isBuiltinReadOnly(s));
  }
  // The grant. What the one gate lets the turn call of it is decided where
  // every loop lists its tools, in the loop's own scope (loopToolRows in
  // agent/tool-loop.ts), not here.
  const allowedTools = await resolveAgentTools(ownerId, allowedToolSlugs);

  // Honor the agent's per-turn iteration override for the TOP-LEVEL responder
  // turn (not just delegated children). A heavy gather-then-author task needs
  // more than the runtime default of 6 rounds or the loop force_finals
  // mid-read and never authors. Clamp matches invoke-agent: positive ints
  // only, hard-capped at 30. The tool-volume overrides (max_tool_calls /
  // max_calls_per_tool) travel raw — runToolLoop validates + clamps them.
  const requested = memoryConfig.max_iterations;
  const loopOverrides: ResponderLoopOverrides = {
    ...(typeof requested === 'number' && requested > 0
      ? { maxIterations: Math.min(30, Math.floor(requested)) }
      : {}),
    ...(typeof memoryConfig.max_tool_calls === 'number'
      ? { maxToolCallsPerTurn: memoryConfig.max_tool_calls }
      : {}),
    ...(typeof memoryConfig.max_calls_per_tool === 'number'
      ? { maxCallsPerToolPerTurn: memoryConfig.max_calls_per_tool }
      : {}),
  };

  return {
    attachedSkills,
    effectiveSystemPrompt,
    journalBlock,
    volatileContext,
    relatedHeartbeatSlugs,
    allowedTools,
    // The agent's own effort when set, else the person's profile (gated by
    // the live-thinking switch AND a positive budget). 0 ⇒ no thinking
    // (runToolLoop treats 0/unset the same); an undefined effort omits the
    // field so mandatory-reasoning models don't see a rejected `none`.
    ...turnThinking(agent, prefs, opts.withThinking ?? true),
    delegateTo,
    delegationHint,
    resultHandling: agent.memoryConfig?.result_handling ?? null,
    loopOverrides,
  };
}

/** The turn's thinking fields. `withThinking: false` (team and client turns)
 *  drops the PROFILE part only: the profile is the owner's, not the caller's.
 *  An agent's own effort still applies there, because it was set on that
 *  agent (the team or client responder) on purpose. Inherit + withThinking
 *  false stays no thinking, as before per-agent effort existed. */
function turnThinking(
  agent: Pick<Agent, 'thinkingEffort'>,
  prefs: AssembleResponderTurnOptions['prefs'],
  withThinking: boolean,
): Pick<AssembledResponderTurn, 'thinkingBudget' | 'thinkingEffort' | 'inheritThinkingBudget'> {
  const own = resolveAgentThinking(agent, withThinking ? prefs : null);
  return {
    thinkingBudget: withThinking || own.budget > 0 ? own.budget : undefined,
    thinkingEffort: own.effort,
    inheritThinkingBudget: withThinking ? profileThinking(prefs).budget : undefined,
  };
}

/** Decoded byte size of a base64 string (tolerates a leading data-URL
 *  prefix). Used to size-check an inline image before sending it to a
 *  vision responder, without allocating a Buffer. */
export function base64Bytes(b64: string): number {
  const clean = b64.includes(',') ? b64.slice(b64.indexOf(',') + 1) : b64;
  const len = clean.length;
  if (len === 0) return 0;
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.floor((len * 3) / 4) - padding;
}

/**
 * Transcript-default image routing — should the responder see the RAW pixels?
 *
 * The vision worker already described (and, when the user asked a question,
 * answered) the image at ingest, so prefer its cheap, cacheable transcript as
 * text. Only show the responder the raw image when there's NO usable
 * transcript (worker failed or unconfigured) — and only if the model is
 * vision-capable and the file is within that provider's per-image limit.
 * (Anthropic via OpenRouter → Bedrock rejects oversized images with an opaque
 * "Could not process image" the SDK masks as a validation error; the size
 * guard avoids it.)
 *
 * Also warms the live model catalog so the vision check reads authoritative
 * capability (architecture.input_modalities) rather than the heuristic.
 * Fire-and-forget + TTL-gated; the static fallback covers the cold path.
 */
export function decideImageRouting(opts: {
  model: string;
  /** An image attachment is present on this turn. */
  hasImage: boolean;
  /** Decoded image size in bytes (0 = none/unknown). */
  imageBytes: number;
  hasTranscript: boolean;
  logPrefix: string;
}): boolean {
  if (!opts.hasImage) return false;
  void refreshModelCatalog();
  if (opts.hasTranscript) return false;
  if (!modelSupportsVision(opts.model)) return false;
  const limit = maxImageBytesFor(opts.model);
  if (opts.imageBytes > 0 && opts.imageBytes <= limit) return true;
  console.warn(
    `${opts.logPrefix} no transcript and image ${opts.imageBytes}B exceeds ${opts.model} limit ` +
      `(${limit}B) — answering from the saved file node only`,
  );
  return false;
}

/**
 * Run the turn's loop, retrying once WITHOUT the image on failure. When a
 * raw image is attached and the responder errors — e.g. Bedrock's "Could not
 * process image" surfacing as the SDK's ResponseValidationError — retry
 * text-only, grounded in the vision-worker transcript instead, so a turn
 * never hard-fails on a picture. How the two attempts relate to traces is the
 * caller's choice: the web path wraps each thunk in its own trace (failed
 * attempt + fresh `image_retry_after_error` trace); Telegram runs both inside
 * its single whole-turn trace.
 */
export async function runWithImageFallback<T>(opts: {
  canSeeImage: boolean;
  logPrefix: string;
  withImage: () => Promise<T>;
  /** `retryAfterImageError` is true only on the post-failure fallback run. */
  textOnly: (retryAfterImageError: boolean) => Promise<T>;
}): Promise<T> {
  if (!opts.canSeeImage) return opts.textOnly(false);
  try {
    return await opts.withImage();
  } catch (err) {
    console.warn(
      `${opts.logPrefix} responder failed with image attached; retrying text-only:`,
      err instanceof Error ? err.message : err,
    );
    return opts.textOnly(true);
  }
}
