/**
 * One Telegram turn, from transcription to a persisted outbound row.
 *
 * This was the 252-line callback passed to `startTrace` inside
 * handleTelegramMessage — the deepest code in the file, at indent 6, and the
 * only part of the turn with no name of its own. handleTelegramMessage keeps
 * what it is actually about: load the row, decide the message is actionable,
 * claim it exactly once, resolve the responder, and open the trace.
 *
 * Body moved verbatim (dedented by one level). Every step name, trace kind,
 * meta field and log line is unchanged, which is what the 15 tests in
 * telegram-turn.test.ts assert.
 */

import { eq } from 'drizzle-orm';
import { db, agents, type Agent } from '@mantle/db';
import { accountById } from '@mantle/telegram';
import {
  isTeamPrivateReadsEnabled,
  loadProfilePreferences,
  noteInboundChannel,
  teamHiddenNodeTypes,
} from '@mantle/content';
import { getChatAdapter, type ProviderCredential } from '@mantle/voice';
import { getAgentTtsWorker } from '@mantle/db';
import { runDurableStep, step } from '@mantle/tracing';
import {
  buildChatMessages,
  loadConversationContext,
  recordTurn,
  type ConversationContext,
  type UserImage,
} from '@mantle/runtime/agent';
import {
  assembleResponderTurn,
  runResponderLoop,
  runWithImageFallback,
} from '@mantle/runtime/assistant';
import { log } from '@mantle/tracing';
import type { ToolSurface } from '@mantle/tools/surface';
import {
  audioTagInstructionsFor,
  longVoiceNote,
  transcribeInboundVoice,
  voiceWaitApology,
} from './voice';
import { buildResponderInput } from './responder-input';
import { deliverReply } from './deliver';
import { persistOutbound } from './persist';
import { parseVoiceMarker, sendApology, toConversationAttachments } from './helpers';
import type { AttachmentContext, InboundRow } from './types';

/** Same scope string as runtime.ts, so every line this turn emits reads
 *  `[agent] ...` exactly as it did before the move. */
const logger = log('agent');

export async function runTelegramTurn(args: {
  row: InboundRow;
  agent: Agent;
  /** The agent's key as its lookup returned it (resolveChatKey). */
  credential: ProviderCredential;
  ownerId: string;
  /** The login the chat is paired to: the turn answers it,
   *  in its own thread, in the workspace of the assistant. */
  loginId: string;
  /** An assistant of a workspace other than Admin: text in, text
   *  out, as its web chat. */
  textOnly?: boolean;
  wasVoice: boolean;
  voiceFileId: string | null;
  attachmentContext: AttachmentContext | null;
}): Promise<void> {
  const { row, agent, credential, ownerId, loginId, wasVoice, voiceFileId, attachmentContext } =
    args;
  // ── 0. Transcribe voice (if any) BEFORE anything downstream reads
  // `row.text`. Failure downgrades the turn to a text apology rather
  // than crashing the trace. See telegram/voice.ts.
  if (voiceFileId) {
    const voice = await transcribeInboundVoice({ ownerId, row, voiceFileId });
    if (!voice.ok) {
      // The provider's "not now" is said as such (no credit, busy); any
      // other failure keeps the old apology.
      await sendApology(
        row,
        voice.wait
          ? voiceWaitApology(voice.wait)
          : "Sorry love — I couldn't pick up that voice clip. Could you try again, or type it out?",
      );
      return;
    }
    // A long note is read in full (L5): the responder hears that it is long.
    if (voice.long) row.text = `${longVoiceNote(voice.durationSeconds)}\n\n${row.text}`;
  }

  // Record the inbound turn into the unified per-(owner, agent)
  // conversation stream (assistant_messages, channel='telegram') — the
  // single source of truth the responder reads history from and the
  // summarizer rolls up. telegram_messages stays the transport/brain
  // record. Done HERE (not at poll time) because the responder agent is
  // only resolved now; the atomic processed-claim above guarantees this
  // runs exactly once per inbound. See docs/conversation.md.
  // Journaled (like the web /assistant path) so a crash-resume doesn't
  // insert a duplicate inbound conversation row.
  const convInbound = await runDurableStep('record_inbound', () =>
    recordTurn({
      ownerId,
      agentId: agent.id,
      // The chat's own login: its thread, never another's.
      loginId,
      direction: 'inbound',
      text: row.text,
      channel: 'telegram',
      attachments: toConversationAttachments(row.attachments, attachmentContext?.nodeId ?? null),
      externalRef: {
        accountId: row.accountId,
        chatId: row.telegramChatId,
        ...(row.telegramMessageId ? { messageId: row.telegramMessageId } : {}),
      },
    }),
  );
  // Telegram is reminder-capable, so messaging a bot makes Telegram the
  // reminder and approval destination of THIS login (until it next messages
  // from the app; per login). Best-effort, must never break the
  // inbound. See reminder-delivery-routing.md.
  void noteInboundChannel(loginId, 'telegram');

  // Shared responder-turn assembly (audit #5c): identity + skills
  // prompt (+ the audio-tag suffix), volatile context (time line +
  // open-heartbeat awareness), tool allowlist + heartbeat affordance,
  // thinking budget, per-agent loop overrides. Same strings, same
  // gating as the web /assistant path — one implementation, no drift.
  const audioTagInstructions = args.textOnly ? '' : await audioTagInstructionsFor(ownerId, agent);
  const prefs = await loadProfilePreferences(ownerId);
  // An assistant of a workspace other than Admin runs as its web chat does
  // (runTeamTurn): no identity or Journal block, no persona notes, no
  // owner thinking budget, no delegation, the private reads behind the
  // owner's switch (default off), and a team surface, so an owner-only tool
  // refuses. The reply still goes back to this chat:
  // delivery below is keyed off the chat row, never the surface kind.
  const workspaceTurn = args.textOnly === true;
  const privateReads = workspaceTurn && isTeamPrivateReadsEnabled(prefs);
  // Surface lets worker-delegation tools (synthesize_speech,
  // etc.) target the right Telegram chat. The replyTo is the
  // message that triggered this turn so the bot's outbound
  // threads under it. A workspace turn is a team surface (M1): not
  // the owner's, so owner-only and send tools refuse there. The app
  // tools (`loginTurns`) do run there, for the chat's login in its
  // workspace, when the owner grants the assistant `apps`: the turn's
  // scope and the database decide, as on the login's web chat and MCP
  // connection (they spend nothing on the owner's keys).
  // The team surface carries the chat, so a run planned here
  // reports back to it; no send tool reads it.
  const surface: ToolSurface = workspaceTurn
    ? { kind: 'team', loginId, privateReads, originTelegramChatId: row.telegramChatId }
    : {
        kind: 'telegram',
        telegramChatId: row.telegramChatId,
        accountId: row.accountId,
        loginId,
        ...(row.telegramMessageId ? { replyToTelegramMessageId: row.telegramMessageId } : {}),
      };
  const assembled = await assembleResponderTurn({
    ownerId,
    agent,
    // The chat's login: the assistant answers it in its workspace;
    // a helper (no workspace) in that login's turn scope of Admin.
    loginId,
    prefs,
    logPrefix: '[agent]',
    surface,
    systemPromptSuffix: audioTagInstructions,
    ...(workspaceTurn
      ? {
          includeIdentity: false,
          withThinking: false,
          // No delegation here yet, unlike the web workspace turn: this
          // turn's member ledger slot gets no tokens settled, so a
          // delegated child's spend would pass the member's token budget
          // unseen. The workspace delegates come with that settle.
          allowDelegation: false,
          excludePrivateCorpus: !privateReads,
          volatileExtras: [
            `Workspace user: ${row.fromName ?? 'unknown name'} (user ${loginId}), on Telegram. You are serving this person, not the memory core's owner.`,
          ],
        }
      : {
          heartbeatSurface: { kind: 'telegram' as const, chatId: row.telegramChatId },
          // Decider delegation hint (see assemble-turn). No previous-turn
          // context on this surface yet; skipped for short messages anyway.
          inboundText: row.text,
        }),
  });
  // Replay the open-heartbeats check as a step so /traces keeps its
  // "influenced by heartbeat X" pivot (meta.related_slugs) — the query
  // itself now runs inside the shared assembly. (Audit P-trace-5.)
  await step(
    {
      name: 'open_heartbeats_check',
      kind: 'db_read',
      input: { surface: 'telegram', chat_id: row.telegramChatId },
    },
    async (h) => {
      h.setMeta({
        count: assembled.relatedHeartbeatSlugs.length,
        related_slugs: assembled.relatedHeartbeatSlugs,
      });
    },
  );

  // What the responder is asked (transcript-default; raw pixels only
  // when the model can see and there is no transcript). See
  // telegram/responder-input.ts.
  const input = buildResponderInput({
    rowText: row.text,
    model: agent.model,
    attachmentContext,
  });

  // Resolve the chat adapter for this agent's provider. The
  // agents table grew a `provider` column in migration 0048
  // (defaulted to 'openrouter' for existing rows, equivalent to
  // the pre-3c hard-wired routing).
  const chatAdapter = getChatAdapter(agent.provider);
  if (!chatAdapter) {
    throw new Error(
      `responder: no chat adapter registered for provider '${agent.provider}' (agent ${agent.slug})`,
    );
  }

  // Retrieval context loads ONCE (memoized) inside the shared core's
  // load_context step; the image-retry path reuses the same context
  // rather than re-paying retrieval.
  let ctxPromise: Promise<ConversationContext> | null = null;
  const loadContext = () =>
    (ctxPromise ??= loadConversationContext({
      ownerId,
      agent,
      loginId, // the chat's login, as above
      inboundText: row.text,
      // A workspace turn reads as its web chat does: no Journal, and the
      // private corpus hidden unless the owner's switch is on.
      ...(workspaceTurn
        ? { includeJournal: false, excludeNodeTypes: teamHiddenNodeTypes(privateReads) }
        : {}),
      // Exclude the inbound we just recorded; only look before it.
      excludeMessageId: convInbound.id,
      // `new Date(...)` because on a crash-resume replay the journaled
      // record_inbound row deserializes createdAt to an ISO string.
      before: new Date(convInbound.createdAt),
    }).then((ctx) => {
      logger.info(
        `→ ${row.fromName ?? 'unknown'} via ${chatAdapter.adapterName}:${agent.model} (${row.text.length}c, ${ctx.history.length} turns, ${ctx.digests.length} digests, ${ctx.facts.length} facts, ${ctx.contentHits.length} content)`,
      );
      return ctx;
    }));

  // The shared loop core (audit #5c stage 2): load_context step + tool
  // loop + post-loop bookkeeping (empty-reply fallback b3, thought
  // trail b4, tool-outcome ledger b5) — one implementation with the web
  // /assistant and Team Chat paths. Runs inside this turn's single
  // responder_turn trace; delivery + persistence below stay Telegram's.
  const runCore = (image: UserImage | undefined, userText: string) =>
    runResponderLoop({
      ownerId,
      agent,
      adapter: chatAdapter,
      credential,
      prefs,
      logPrefix: '[agent]',
      assembled,
      loadContext,
      buildMessages: (ctx) =>
        step({ name: 'build_messages', kind: 'compute' }, async (h) => {
          const m = buildChatMessages({
            model: agent.model,
            provider: agent.provider,
            systemPrompt: assembled.effectiveSystemPrompt,
            volatileContext: assembled.volatileContext,
            // A workspace turn: no owner persona notes or Journal (as runTeamTurn).
            personaNotes: workspaceTurn ? [] : ctx.personaNotes,
            journalBlock: workspaceTurn ? '' : assembled.journalBlock,
            journalRelevant: workspaceTurn ? undefined : ctx.journalRelevant,
            facts: ctx.facts,
            digests: ctx.digests,
            corpusMap: ctx.corpusMap,
            contentHits: ctx.contentHits,
            chunkHits: ctx.chunkHits,
            relations: ctx.relations,
            retrievalFailed: ctx.retrievalFailed,
            history: ctx.history,
            newUserText: userText,
            userImage: image,
          });
          h.setMeta({
            blockCount: m.length,
            skillCount: assembled.attachedSkills.length,
            hasImage: !!image,
          });
          return m;
        }),
      surface,
    });

  // Run via the shared image-fallback wrapper: if the responder errors
  // with the raw image attached, retry once text-only, grounded in the
  // transcript marker (parity drift b2, audit #5c — the web path grew
  // this after Bedrock's opaque "Could not process image" failures).
  // Both attempts run inside this turn's single responder_turn trace
  // (the web path traces per-attempt); the retry shows up as a second
  // load_context (memoized) + build_messages step pair.
  const outcome = await runWithImageFallback({
    canSeeImage: input.canSeeImage,
    logPrefix: '[agent]',
    withImage: () => runCore(input.userImage, input.imagePrimaryText),
    textOnly: () => runCore(undefined, input.responderUserText),
  });
  const loopOutcome = outcome.loop;
  // The core substitutes the shared fallback when the model returns
  // empty twice (b3 — the old Telegram copy went silent instead), so
  // this guard is now defensive only.
  if (!outcome.reply) {
    logger.error('empty reply from model — not sending');
    return;
  }
  const { reply, requestedVoice } = parseVoiceMarker(outcome.reply);
  if (!reply) {
    // She emitted ONLY the marker — treat as empty reply.
    logger.error('reply was only the [VOICE] marker; not sending');
    return;
  }
  if (loopOutcome.toolCalls.length > 0) {
    logger.info(
      `tool loop: ${loopOutcome.iterations} round(s), ` +
        `tool calls: ${loopOutcome.toolCalls.map((c) => c.slug).join(', ')}`,
    );
  }

  const account = await accountById(row.accountId);
  if (!account) {
    logger.error('no enabled telegram account for chat', row.telegramChatId);
    return;
  }

  // Voice in → voice out. Drives off the default `kind='tts'`
  // ai_workers row. If none exists or its key is missing, we
  // fall through to text rather than crash the reply.
  // `wasVoice` (user voice-messaged) OR `requestedVoice` (LLM
  // emitted `[VOICE]` marker) opt in. Enable/disable happens by
  // enabling/disabling the TTS worker row. Per-agent voice: the TTS
  // worker this agent pins (agent.ttsWorkerId), else the owner's default.
  const replyAsVoice = !args.textOnly && (wasVoice || requestedVoice);
  const ttsWorker = replyAsVoice ? await getAgentTtsWorker(ownerId, agent.ttsWorkerId) : null;

  const delivery = await deliverReply({
    ownerId,
    account,
    row,
    reply,
    replyAsVoice,
    ttsWorker,
  });
  await persistOutbound({ ownerId, loginId, row, account, agent, reply, delivery, outcome });

  // Bump agent usage outside the trace's hot path — best-effort.
  void db
    .update(agents)
    .set({
      lastUsedAt: new Date(),
      usageCount: (agent.usageCount ?? 0) + 1,
      updatedAt: new Date(),
    })
    .where(eq(agents.id, agent.id))
    .catch(() => {});

  if (delivery.delivered) {
    logger.info(`✓ replied (${reply.length}c)`);
  } else {
    logger.warn(`reply saved but Telegram send failed: ${delivery.sendError}`);
    // The reply is already persisted above (undelivered); fail the trace
    // here so the delivery failure surfaces without losing the reply.
    throw new Error(`reply generated + saved but Telegram send failed: ${delivery.sendError}`);
  }
}
