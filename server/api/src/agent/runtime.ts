/**
 * Mantle agent runtime — absorbed into server/api (was the standalone server/api
 * service). Listens on Postgres for `telegram_message_inserted` notifies and
 * replies via OpenRouter, plus the summarize/extract/heartbeat listeners and the
 * reflector/heartbeat/extract-sweep ticks. `startAgentRuntime()` wires it all up
 * in the runner process; the process is kept alive by DBOS.
 *
 *   pg_notify (from migration 0009 trigger; only inbound rows now)
 *      ↓
 *   enqueueTelegramTurn(messageId)  → durable DBOS workflow (telegram-turn.ts)
 *      ↓
 *   handleTelegramMessage(messageId)  — runs under withDurableSteps
 *      ↓
 *   resolve responder agent from `agents` (highest-priority enabled row)
 *      ↓
 *   load conversation history (last N turns, inbound + outbound, chronological)
 *      ↓
 *   buildChatMessages — system prompt with cache_control for anthropic/* models
 *      ↓
 *   OpenRouter call → send reply → persist outbound row + node → mark inbound processed
 *
 * Agent config (model, persona, API key, memory depth) lives in the DB now —
 * `AGENT_MODEL` / `AGENT_PERSONA` env vars are dead. Configure via
 * `/settings/agents` in the web app.
 */

import postgres from 'postgres';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import {
  db,
  agents,
  MCP_SESSION_DUE_CHANNEL,
  toolGroups,
  nodes,
  telegramMessages,
  telegramChats,
  telegramAccounts,
  unextractedNodeConds,
  noExtractSinceWriteSql,
  extractJobsFor,
  waitForOwner,
  loginHoldsAdmin,
  actorCheckMode,
  runAsActor,
  runAsSystem,
  systemActor,
  systemDatabaseUrl,
  ARCHIVE_EXTRACT_CHANNEL,
  archiveExtractOfPayload,
  PIPELINE_RUN_CHANNEL,
  pipelineRunOfPayload,
  type Actor,
  type Agent,
} from '@mantle/db';
import { claimMemberTurn, memberDailyLimits } from '@mantle/content';
import {
  accountById,
  chatLoginRefusal,
  TELEGRAM_PASSWORD_HOLD_REPLY,
  TELEGRAM_UNPAIRED_REPLY,
  unpairRefusedChat,
  botAgentIdSql,
  chatAnsweringAgentId,
} from '@mantle/telegram';

import { sweepLegacyTables } from '@mantle/content/table-storage';
import { flushDuePresentIndex } from '@mantle/content/presents';

import { resolveEmbeddingConfig } from '@mantle/embeddings';
import {
  closeStaleTraces,
  leftByRestartSql,
  RESTART_ERROR,
  runDurableStep,
  startTrace,
  type TraceKind,
} from '@mantle/tracing';
import {
  ChatArchiveBusyError,
  agentWorkspaceKind,
  archiveAgentChat,
  invokeAgent,
  resolveChatKey,
} from '@mantle/runtime/agent';
import { registerAgentInvoker, seedBuiltinTools } from '@mantle/tools';
import { startTicker } from './ticker';
import { log } from '@mantle/tracing';
import {
  HEARTBEAT_DUE_CHANNEL,
  registerHeartbeatTools,
  tickHeartbeats,
} from '@mantle/runtime/heartbeats';
import { registerAgentUiTools } from '@mantle/runtime/agent-ui';

// Register the cross-package bridge so the `invoke_agent` builtin (in
// @mantle/tools) can synchronously delegate to another agent through
// the runtime here. Idempotent; safe to call once at boot.
registerAgentInvoker(invokeAgent);

// Register the 5 heartbeat-control builtins (heartbeat_complete,
// heartbeat_snooze, heartbeat_update_state, heartbeat_list,
// heartbeat_fire). These live in @mantle/runtime/heartbeats rather than
// @mantle/tools to avoid an import cycle (heartbeats already depends
// on tools). Must run BEFORE seedBuiltinTools() — the seed reads
// from the in-memory registry. Idempotent.
registerHeartbeatTools();

// The agent UI tools (ui_*, docs/agent-ui.md): a per-turn affordance of an
// owner-engine turn that named its window, never a stored grant. Registered
// here only, before seedBuiltinTools() for the same reason, so no other
// process (the MCP surface, the web server) ever lists them. Idempotent.
registerAgentUiTools();
import { summarizeAgentConversation } from './summarizer.js';
import { digestPreviousMcpSession } from './mcp-session-digest.js';
import {
  enqueueExtract,
  enqueueArchiveExtract,
  enqueuePipelineRun,
  requestProviderRecovery,
  startExtractQueue,
  stopExtractQueue,
} from './extract-queue.js';
import { reflect } from './reflector.js';
import { computeFloorGroupAdditions } from './core-tools.js';
import { ingestTelegramAttachment } from './telegram/ingest-attachment';
import { isNewChatCommand, newChatReply, sendApology, startTyping } from './telegram/helpers';
import type { AttachmentContext, FileAttachment, InboundRow } from './telegram/types';
import { runTelegramTurn } from './telegram/turn';
import { loginActorNow } from '../workflows/login-actor';
import { env, envNum, telegramAllowed } from '@mantle/config';
import { errorMessage } from '@mantle/std';

// The owner id is resolved ONCE in startAgentRuntime (waitForOwner: either
// ALLOWED_USER_ID or the sole auth.users row) and handed to every stage
// explicitly. `runtimeOwner` is the one slot the durable Telegram workflow
// reads, because DBOS invokes handleTelegramMessage(messageId) without a way
// to thread the owner through the workflow input. Seeded from the env so a
// direct call (the test harness, a one-off script) works without a boot;
// startAgentRuntime overwrites it with the resolved owner.
/** Scoped logger. Emits `[agent] …` exactly as the console calls it
 *  replaced did, and routes through the sink server/api registers at boot
 *  (DBOS.logger), so a line written inside a workflow carries its id. */
const logger = log('agent');

/** A workspace assistant's chat on Telegram takes text only. */
const TELEGRAM_TEXT_ONLY_REPLY =
  'This assistant takes typed messages only here. Please send your message as text.';

/** A login past its daily turn cap (the member turn ledger). */
const TELEGRAM_DAILY_CAP_REPLY = 'Daily message limit reached for this chat. Try again tomorrow.';

/** Midnight UTC today: where the daily cap's window starts. */
function startOfUtcDay(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

let runtimeOwner: string | undefined = env('ALLOWED_USER_ID');
const DATABASE_URL = env('DATABASE_URL');

if (!DATABASE_URL) {
  logger.error('DATABASE_URL must be set');
  process.exit(1);
}

/** Per-chat in-flight tracker. Prevents two replies racing for the same chat. */
const inflight = new Map<string, Promise<void>>();

/** Fetch the agent for an inbound chat message: the chat's pinned agent,
 *  the per-chat override (`telegram_chats.responder_agent_id`), else the
 *  inbound channel's `agent_id` (docs/comms-channels.md §6). Only that agent
 *  answers (access matrix M8). When it is disabled or gone, or the chat has
 *  no pin left (a deleted override is SET NULL, a deleted channel agent takes
 *  the channel with it), the chat gets no agent: never the next pin and never
 *  a priority fallback, which is normally the owner's own persona and would
 *  hand a teammate owner context and tools. Every enabled account has a
 *  channel since migration 0078, so a chat with no pin is one whose agent
 *  was deleted. */
async function resolveResponderAgent(
  ownerId: string,
  overrideAgentId: string | null,
  channelAgentId?: string | null,
): Promise<Agent | null> {
  const pinnedId = chatAnsweringAgentId(overrideAgentId, channelAgentId);
  if (!pinnedId) return null;
  const [pinned] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.id, pinnedId), eq(agents.ownerId, ownerId), eq(agents.enabled, true)))
    .limit(1);
  return pinned ?? null;
}

/**
 * Who the Telegram turn for `messageId` runs as. The login its chat
 * is paired to, as it is now (the owner's own chat as login(owner)); a chat
 * with no login is refused by the turn, which runs as system until then. A
 * lookup that fails runs the turn as system too, so the turn's own handling
 * meets the error itself. With the check off
 * there is no lookup: system(workflow:telegram-turn).
 */
export async function telegramTurnActor(messageId: string): Promise<Actor> {
  const entry = 'workflow:telegram-turn';
  // The check off: nothing is checked or set, so no query decides the actor
  // (the owner's rule: no new query on a hot path with the check off).
  if (actorCheckMode() === 'off') return systemActor(entry);
  let loginId: string | null;
  try {
    // The actor's own lookup, tagged (/* mantle:actor */: the round-trip
    // test proves the check off sends none).
    const [row] = (await runAsSystem(entry, () =>
      db.execute(sql`/* mantle:actor */
        select c.login_id::text as login_id
          from telegram_messages m join telegram_chats c on c.id = m.chat_id
         where m.id = ${messageId}::uuid
         limit 1`),
    )) as unknown as { login_id: string | null }[];
    loginId = row?.login_id ?? null;
  } catch (err) {
    console.warn(
      `[${entry}] actor lookup for ${messageId} failed, running as system: ${errorMessage(err)}`,
    );
    return systemActor(entry);
  }
  if (!loginId) return systemActor(entry);
  const owner = !!runtimeOwner && loginId.toLowerCase() === runtimeOwner.toLowerCase();
  return loginActorNow(loginId, entry, owner ? 'owner' : 'rw');
}

/**
 * Run one Telegram responder turn for an inbound message. Exported so the
 * durable runner (server/api/src/workflows/telegram-turn.ts) can execute it as a
 * DBOS workflow under `withDurableSteps`: every @mantle/tracing `step()` here
 * (download/extract, transcribe, the tool loop, send_telegram, persist_outbound)
 * plus the two `runDurableStep` boundaries below (the atomic claim + the inbound
 * recordTurn) becomes a journaled step, so a crash mid-turn resumes from the
 * last completed step — no re-sent Telegram message, no duplicate rows. Outside
 * a workflow (e.g. a direct call), step()/runDurableStep are pure passthrough.
 */
export async function handleTelegramMessage(messageId: string): Promise<void> {
  // The box policy switches Telegram off (docs/policy.md): a message stored
  // before the switch (or a workflow recovered at boot) runs no turn; its
  // reply could not be sent. The row stays.
  if (!telegramAllowed()) {
    logger.info(`telegram turn skipped, Telegram is off by policy: ${messageId}`);
    return;
  }
  const [selected] = await db
    .select({
      id: telegramMessages.id,
      processed: telegramMessages.processed,
      direction: telegramMessages.direction,
      chatPk: telegramMessages.chatId,
      text: telegramMessages.text,
      sentAt: telegramMessages.sentAt,
      telegramChatId: telegramChats.telegramChatId,
      telegramMessageId: telegramMessages.telegramMessageId,
      fromName: telegramMessages.fromName,
      accountId: telegramMessages.accountId,
      responderAgentId: telegramChats.responderAgentId,
      // The bot's assistant (one place: @mantle/telegram chat-assistant.ts);
      // null when the account's channel was deleted with its agent.
      channelAgentId: sql<string | null>`(${botAgentIdSql(telegramMessages.accountId)})`,
      chatLoginId: telegramChats.loginId,
      allowlistStatus: telegramChats.allowlistStatus,
      attachments: telegramMessages.attachments,
    })
    .from(telegramMessages)
    .innerJoin(telegramChats, eq(telegramMessages.chatId, telegramChats.id))
    .innerJoin(telegramAccounts, eq(telegramMessages.accountId, telegramAccounts.id))
    // An account whose channel was deleted (with its agent) keeps its
    // queued messages (channelAgentId null): resolveResponderAgent refuses
    // them.
    .where(eq(telegramMessages.id, messageId))
    .limit(1);

  if (!selected) return;
  const row: InboundRow = selected;
  if (row.processed) return;
  // Defensive — the trigger only fires for inbound but a manual INSERT could
  // get past it. We never reply to our own outbound row.
  if (row.direction !== 'inbound') return;
  // A chat turned off after this message was queued (the owner denied it,
  // or deleted the agent it was pinned to: access matrix M8) gets no reply,
  // as the gate drops its new messages. Marked processed so it is not retried.
  if (row.allowlistStatus !== undefined && row.allowlistStatus !== 'allowed') {
    await db
      .update(telegramMessages)
      .set({ processed: true, processedAt: new Date() })
      .where(eq(telegramMessages.id, row.id));
    return;
  }

  // Find a voice attachment if any. Telegram syncs voice notes with a
  // placeholder `text='(voice message)'` and the file_id on attachments.
  // We transcribe before the early-return below so the rest of the
  // pipeline sees real text. `wasVoice` flips the reply path to
  // sendVoice as well — voice-in → voice-out, configurable per agent.
  const voiceAttachment = (row.attachments ?? []).find(
    (a): a is FileAttachment => a.kind === 'voice' && typeof a.file_id === 'string',
  );
  const wasVoice = !!voiceAttachment;
  const voiceFileId: string | null = voiceAttachment?.file_id ?? null;

  // Attachment branch — a photo OR a document. Save the bytes to /files, then
  // FALL THROUGH to the responder so it can answer about it (parity with the
  // web /assistant). See telegram/ingest-attachment.ts.
  const fileAttachment = (row.attachments ?? []).find(
    (a): a is FileAttachment =>
      (a.kind === 'photo' || a.kind === 'document') && typeof a.file_id === 'string',
  );

  // Nothing actionable: no text, no voice, no attachment (sticker/etc.). Mark
  // processed and bail before any trace/claim overhead.
  const textIsEmpty = !row.text || !row.text.trim() || row.text === '(voice message)';
  if (textIsEmpty && !wasVoice && !fileAttachment) {
    await db
      .update(telegramMessages)
      .set({ processed: true, processedAt: new Date() })
      .where(eq(telegramMessages.id, row.id));
    return;
  }

  // Single atomic claim up front — covers text, voice, AND attachment paths.
  // Flip processed=true BEFORE any work; if the row was already claimed (a
  // prior invocation that crashed mid-reply, or a racing notify in another
  // process), the UPDATE returns 0 rows and we exit silently. Tradeoff: a
  // crash between this UPDATE and the Telegram send means the user gets no
  // reply — but no duplicate either, the friendlier failure on a chat
  // surface. Hot-reload-driven duplicates were the original symptom. Doing
  // it here (before the download) also stops a duplicate notify from
  // double-ingesting the attachment.
  // Journaled so a crash-resume doesn't re-run the claim and short-circuit:
  // on replay this returns the original `true` (the row is now processed, so a
  // bare re-run would see 0 rows and wrongly abandon the turn mid-flight).
  const claimed = await runDurableStep('claim_message', async () => {
    const claim = await db
      .update(telegramMessages)
      .set({ processed: true, processedAt: new Date() })
      .where(and(eq(telegramMessages.id, row.id), eq(telegramMessages.processed, false)))
      .returning({ id: telegramMessages.id });
    return claim.length > 0;
  });
  if (!claimed) return;

  // The owner is resolved once at boot (startAgentRuntime); every stage below
  // receives it explicitly rather than reading the module-level slot.
  const ownerId = runtimeOwner;
  if (!ownerId) {
    throw new Error(
      '[agent] handleTelegramMessage ran before startAgentRuntime resolved the owner',
    );
  }

  // Resolve the responder + key BEFORE opening a trace, and before an
  // attachment is ingested (its inline extraction can spend). Failure modes
  // here (no agent, no key) don't generate traces: there's nothing useful
  // to record about "the system was misconfigured."
  const agent = await resolveResponderAgent(ownerId, row.responderAgentId, row.channelAgentId);
  if (!agent) {
    logger.error(
      `no enabled responder agent for this chat, skipping ${messageId}. Turn its agent on, or attach the bot to another, at /settings/agents.`,
    );
    // The message is claimed, so it is not retried: say so instead of going
    // silent. No model runs.
    await sendApology(row, 'This chat is turned off for now. Ask the owner to turn it on.');
    return;
  }
  // The chat's user: a turn runs as the login the chat is
  // paired to, in the workspace of its assistant. Any workspace's assistant
  // answers, for a user of that workspace only: a chat with no login, or
  // whose login is gone, disabled or no longer a user of the workspace of
  // the bot's assistant (and of its responder override), is refused, read
  // now, so a user removed from the workspace loses the bot at once. Before
  // the key, the attachment ingest and `/new`: no model, no tool, nothing
  // stored.
  const loginId = row.chatLoginId ?? null;
  const loginRefused = await chatLoginRefusal({
    ownerId,
    loginId,
    accountId: row.accountId,
    responderAgentId: row.responderAgentId,
  });
  if (loginRefused === 'password_hold') {
    // The box password rule holds the login (docs/policy.md): refused, but
    // the chat stays paired; it works again once the person signs in or
    // changes the password in the app.
    logger.info(`telegram chat held by the password rule: ${messageId}`);
    await sendApology(row, TELEGRAM_PASSWORD_HOLD_REPLY);
    return;
  }
  if (loginRefused || !loginId) {
    logger.error(
      `telegram chat refused (${loginRefused ?? 'no_login'}): ${messageId}. The chat's user pairs it again with a new code.`,
    );
    // Back to pending: the next message gets a fresh
    // code, so the person can pair it again; until then nothing is stored.
    if (loginRefused !== 'no_assistant') {
      await unpairRefusedChat({ ownerId, chatId: row.chatPk, loginId }).catch((err: unknown) =>
        logger.error('could not send the refused chat back to pending:', errorMessage(err)),
      );
    }
    await sendApology(row, TELEGRAM_UNPAIRED_REPLY);
    return;
  }
  // An assistant of a workspace other than Admin takes text only, as on the
  // web (the workspace turn engine): nothing is saved into the brain,
  // no voice is transcribed or spoken.
  const workspaceAssistant = (await agentWorkspaceKind(agent)) === 'workspace';
  if (workspaceAssistant && (wasVoice || fileAttachment)) {
    await sendApology(row, TELEGRAM_TEXT_ONLY_REPLY);
    return;
  }
  // A login that is not an Admin user takes a slot of its daily turn cap, as
  // its web chat does (the member turn ledger). The turn id is the message's,
  // so a resumed turn is the same slot.
  if (!(await loginHoldsAdmin(loginId))) {
    const claim = await runDurableStep('claim_member_turn', () =>
      claimMemberTurn({
        ownerId,
        loginId,
        turnId: `tg-${row.id}`,
        since: startOfUtcDay(),
        limits: memberDailyLimits(),
      }),
    );
    if (!claim.ok) {
      await sendApology(row, TELEGRAM_DAILY_CAP_REPLY);
      return;
    }
  }
  // Resolve the responder's chat key via the shared resolver (keyless `local`
  // → 'local' sentinel; cloud → pinned/service key, else skip). Same single
  // source of truth the worker pre-flights + the dispatch path use.
  const keyCheck = await resolveChatKey(ownerId, agent);
  if (!keyCheck.ok) {
    logger.error(
      `responder agent '${agent.slug}' ${keyCheck.detail} — skipping. Edit it at /settings/agents.`,
    );
    return;
  }
  const credential = keyCheck.credential;

  // Ingest the attachment (if any) into a file node + inline extraction BEFORE
  // the responder runs. The save fires the extractor (durable metadata); this
  // inline pass is for the live reply only.
  let attachmentContext: AttachmentContext | null = null;
  if (fileAttachment) {
    attachmentContext = await ingestTelegramAttachment({
      ownerId,
      loginId,
      row,
      fileAttachment,
    });
    // Couldn't fetch / ingest the attachment (no account, or a transient
    // download failure). The row is already claimed so we won't retry — at
    // least tell the user instead of going silent.
    if (!attachmentContext) {
      await sendApology(row, "Sorry — I couldn't fetch that file. Could you send it again?");
      return;
    }
  }

  const lockKey = row.telegramChatId;
  const prev = inflight.get(lockKey);
  let release: () => void = () => {};
  const lockPromise = new Promise<void>((res) => {
    release = res;
  });
  if (prev) await prev;
  inflight.set(lockKey, lockPromise);

  // Show the native "typing…" indicator for the whole think+generate
  // window. Telegram auto-clears it when the reply lands; the keep-alive
  // re-pokes every 4s until we stop it in the finally below.
  let stopTyping: () => void = () => {};

  try {
    // `/new`: start a new chat (chat archive, docs/conversation.md §6c).
    // Inside the per-chat lock, so a reply still running for this chat lands
    // in the old thread first. The command is not a turn: it is never
    // recorded and never reaches the model. The archive writes the old
    // thread's one summary note right here.
    if (!voiceFileId && !fileAttachment && isNewChatCommand(row.text)) {
      try {
        const r = await archiveAgentChat({ ownerId, agentId: agent.id, loginId });
        await sendApology(row, newChatReply(r.archived?.title ?? null, !!r.archived));
      } catch (err) {
        if (!(err instanceof ChatArchiveBusyError)) logger.error('/new failed:', errorMessage(err));
        await sendApology(
          row,
          err instanceof ChatArchiveBusyError
            ? err.message
            : 'Sorry, I could not start a new chat. Please try again.',
        );
      }
      return;
    }
    const typingAccount = await accountById(row.accountId).catch(() => null);
    if (typingAccount) stopTyping = startTyping(typingAccount, row.telegramChatId);
    await startTrace(
      {
        kind: 'responder_turn',
        ownerId,
        subjectId: row.id,
        subjectKind: 'telegram_message',
        agentId: agent.id,
        // The chat's login: its trace is listed to that login only.
        loginId,
        data: {
          telegramChatId: row.telegramChatId,
          model: agent.model,
          wasVoice,
          wasAttachment: !!attachmentContext,
          attachmentKind: attachmentContext?.kind ?? null,
        },
      },
      () =>
        runTelegramTurn({
          row,
          agent,
          credential,
          ownerId,
          loginId,
          textOnly: workspaceAssistant,
          wasVoice,
          voiceFileId,
          attachmentContext,
        }),
    );
  } catch (err) {
    logger.error('handle failed:', errorMessage(err));
  } finally {
    stopTyping();
    release();
    if (inflight.get(lockKey) === lockPromise) {
      inflight.delete(lockKey);
    }
  }
}

/**
 * Self-heal: inbound rows that already have an outbound reply but were
 * never marked processed (typically because a previous run crashed or was
 * hot-reloaded between sending Telegram and the final DB UPDATE). Flips
 * them to processed instead of generating a duplicate reply; answers how
 * many. Exported for its cells (telegram-heal.db.test.ts).
 */
export async function healRepliedTelegramMessages(): Promise<number> {
  // The subquery's `telegram_messages r` hides the table's own name, so
  // the qualified columns name the row being updated.
  const healed = await db
    .update(telegramMessages)
    .set({
      processed: true,
      processedAt: sql`coalesce(${telegramMessages.processedAt}, now())`,
    })
    .where(
      sql`${telegramMessages.processed} = false
       and ${telegramMessages.direction} = 'inbound'
       and exists (
         select 1 from telegram_messages r
          where r.reply_to_id = ${telegramMessages.id}
            and r.direction = 'outbound'
       )`,
    )
    .returning({ id: telegramMessages.id });
  return healed.length;
}

async function drainPending(
  enqueueTelegramTurn: (messageId: string) => Promise<unknown>,
): Promise<void> {
  const healedCount = await healRepliedTelegramMessages();
  if (healedCount > 0) {
    logger.info(`drain: healed ${healedCount} previously-replied message(s)`);
  }

  // Now the genuinely-pending set: unprocessed, inbound, no reply yet.
  const rows = await db
    .select({ id: telegramMessages.id })
    .from(telegramMessages)
    .where(and(eq(telegramMessages.processed, false), eq(telegramMessages.direction, 'inbound')))
    .orderBy(asc(telegramMessages.sentAt));
  if (rows.length === 0) {
    logger.info('drain: queue empty');
    return;
  }
  logger.info(`drain: ${rows.length} pending message(s)`);
  // Enqueue durable workflows (idempotent on message id) rather than running
  // inline; the queue's concurrency cap throttles the backlog.
  for (const r of rows) {
    await enqueueTelegramTurn(r.id);
  }
}

/**
 * Boot-time recovery for the extractor queue (also run by the provider
 * circuit when a provider works again, provider-circuit.ts). The extract jobs themselves are
 * durable (pg-boss), so a crash no longer loses queued work — but a node
 * inserted while the agent (and its boss) was DOWN fired `pg_notify` into the
 * void with no listener, so no job was ever enqueued. This catches that case by
 * scanning for recently-written nodes (inserted or changed, `updated_at`) of an
 * extractable type that still have no embedding, and enqueueing them through the same `enqueueExtract` path as a
 * fresh `pg_notify('node_ingested')`.
 *
 * Window + cap are configurable (MANTLE_EXTRACT_DRAIN_WINDOW_HOURS, default 7d;
 * MANTLE_EXTRACT_DRAIN_LIMIT, default 1000) so a longer outage can still
 * self-heal without re-extracting years of history on an old DB. The cap is
 * NOT optional: each drained node is an extraction (LLM calls), so an unbounded
 * sweep over a large backlog would be a cost burst. A truncated drain is logged
 * loudly so a partial self-heal is visible, not silent — re-run or raise the
 * cap to catch up. The extractor's own per-agent / per-type guards take it from
 * there. A node with a live job is left to it (enqueueUnlessLive).
 */
export async function drainUnextractedNodes(ownerId: string): Promise<void> {
  const windowHours = envNum('MANTLE_EXTRACT_DRAIN_WINDOW_HOURS');
  const limit = envNum('MANTLE_EXTRACT_DRAIN_LIMIT');
  const since = new Date(Date.now() - windowHours * 60 * 60 * 1000);
  // Exempt nodes (the Forum archive, @mantle/db extract-exempt.ts) are left
  // out: they have no embedding by design and must never be queued. So are
  // nodes with a current terminal skip (`data.extract_skipped`: nothing to
  // read in them); without that, a file no parser reads was re-queued on
  // every restart and every provider recovery, forever.
  const conds = unextractedNodeConds(ownerId, since);
  const countRows = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(nodes)
    .where(conds);
  const total = countRows[0]?.total ?? 0;
  if (!total) {
    logger.info('drain extractor: queue empty');
    return;
  }
  const rows = await db
    .select({ id: nodes.id })
    .from(nodes)
    .where(conds)
    .orderBy(asc(nodes.createdAt))
    .limit(limit);
  if (total > rows.length) {
    logger.warn(
      `drain extractor: ${total} unextracted node(s) in last ${windowHours}h; queueing the oldest ${rows.length} (capped by MANTLE_EXTRACT_DRAIN_LIMIT=${limit} to avoid an extraction cost burst — re-run or raise the cap to catch up).`,
    );
  } else {
    logger.info(
      `drain extractor: queueing ${rows.length} unextracted node(s) from last ${windowHours}h`,
    );
  }
  await enqueueUnlessLive(rows.map((r) => r.id));
}

/**
 * Queue an extract of each node that has no live read (created, retry or
 * active, any lane: a read waiting for the provider, one in its retries, one
 * running): a recovery never makes a second job of the same work, and a
 * fresh job's waits never start their gaps over beside the old one. An
 * Agent's run or deferred facts are no read: a node with only those is
 * queued.
 */
async function enqueueUnlessLive(ids: readonly string[]): Promise<void> {
  const live = await extractJobsFor(ids, { reads: true });
  for (const id of ids) if (!live.has(id)) await enqueueExtract(id);
}

/**
 * Periodic safety net for the fire-and-forget gap. `pg_notify('node_ingested')`
 * is delivered only if the agent's LISTEN is alive at that instant — a dropped
 * listener (Postgres blip) or a wedged extraction silently loses the event, and
 * the node is then never extracted with no retry until a *restart's* boot-drain.
 * This closes that gap on a timer, with no restart needed.
 *
 * Predicate is a strict SUBSET of the boot-drain (`embedding IS NULL`, written
 * in the window) PLUS "no extractor_run finished since the node's last write"
 * (`noExtractSinceWriteSql`), i.e. the current version was never processed
 * (the missed-event signature). That covers a brand-new node AND an old node
 * whose content changed (a docs sync on a roll, while the agent was down).
 * The extra clause makes it **loop-safe**: a node that was processed-and-
 * skipped (an SVG, a telegram message, a conversation digest) HAS a run that
 * finished after its last write, so it's excluded; the boot-drain's bare
 * `embedding IS NULL` would re-churn those every sweep. Once a swept node is
 * processed it drops out until its next write. Capped so a large miss catches
 * up over a few sweeps rather than a burst. Quiet unless it actually re-queues
 * something.
 *
 * The clause sees only a run that left an `extractor_run` trace. A read that
 * threw before the extract opened one (a busy parser) is sent again here
 * after its job spent its retries: that reads the file once the parser
 * answers. A failure that must rest after its retries leaves a trace of
 * that kind first (extract/trace.ts failExtractInTrace). Exported for its
 * test.
 */
export async function sweepMissedExtractions(ownerId: string): Promise<void> {
  const windowHours = envNum('MANTLE_EXTRACT_DRAIN_WINDOW_HOURS');
  const limit = envNum('MANTLE_EXTRACT_SWEEP_LIMIT');
  const since = new Date(Date.now() - windowHours * 60 * 60 * 1000);
  const rows = await db
    .select({ id: nodes.id })
    .from(nodes)
    .where(and(unextractedNodeConds(ownerId, since), noExtractSinceWriteSql()))
    .orderBy(asc(nodes.createdAt))
    .limit(limit);
  if (rows.length === 0) return;
  logger.info(
    `extract sweep: re-queueing ${rows.length} node(s) with no extractor_run (missed node_ingested)`,
  );
  await enqueueUnlessLive(rows.map((r) => r.id));
}

/**
 * Boot-time log of the active embedder. Since migration 0061 there is exactly
 * ONE embedder (the `embedding_config` row) — no per-agent or per-worker
 * override exists any more, so the write-side and query-side models can't
 * diverge by construction. We just surface what's configured. The remaining
 * sharp edge — a backup route serving a different dimension than the column —
 * is caught live by `/settings/embedding`'s per-route dim probe, not re-probed
 * here at boot (that would add a network call to every start).
 */
async function assertEmbeddingModelConsistency(ownerId: string): Promise<void> {
  try {
    const config = await resolveEmbeddingConfig(ownerId);
    const backup = config.backup
      ? ` · backup via ${config.backup.provider}${config.backup.label ? ` (${config.backup.label})` : ''}`
      : ' · no backup';
    logger.info(
      `embedder: ${config.model} @ ${config.dimensions}d via ${config.primary.provider}${backup}`,
    );
  } catch (err) {
    logger.error('embedding config check failed:', err instanceof Error ? err.message : err);
  }
}

/** Debounce window for summarize_due — collapses a burst of inserts for the
 *  same agent (a user turn + the reply within the same second) into one
 *  summarization check. Since migration 0072, summarize_due fires with an
 *  AGENT id (AFTER INSERT on assistant_messages, ALL channels), so one
 *  debounced pass covers web + Telegram + any future channel for that agent.
 *  The check itself is cheap (one indexed COUNT). */
const SUMMARIZE_DEBOUNCE_MS = 2000;
const summarizePending = new Set<string>(); // agent ids
let summarizeTimer: NodeJS.Timeout | null = null;

// Per-agent in-flight guard. The debounce only collapses a 2s burst, but a
// summarize run holds a 10-60s LLM call — a notify landing mid-run used to
// start a SECOND run over the same undigested batch (duplicate digests,
// orphaned nodes). One run per agent at a time; a notify during a run sets
// the rerun flag so the fresh state is checked once the run finishes (the
// threshold count makes that re-check cheap). The summarizer's own
// transactional batch claim is the DB-level backstop for anything this
// in-process guard can't see.
const summarizeInflight = new Set<string>();
const summarizeRerun = new Set<string>();

function runSummarize(ownerId: string, agentId: string): void {
  if (summarizeInflight.has(agentId)) {
    summarizeRerun.add(agentId);
    return;
  }
  summarizeInflight.add(agentId);
  summarizeAgentConversation(ownerId, agentId)
    .catch((err) => logger.error('summarize error:', err instanceof Error ? err.message : err))
    .finally(() => {
      summarizeInflight.delete(agentId);
      if (summarizeRerun.delete(agentId)) runSummarize(ownerId, agentId);
    });
}

function scheduleSummarize(ownerId: string, agentId: string): void {
  summarizePending.add(agentId);
  if (summarizeTimer) return;
  // The summarizer is the runner's own work.
  summarizeTimer = setTimeout(() => {
    summarizeTimer = null;
    const batch = [...summarizePending];
    summarizePending.clear();
    runAsSystem('timer:summarize', () => {
      for (const id of batch) runSummarize(ownerId, id);
    });
  }, SUMMARIZE_DEBOUNCE_MS);
}

/**
 * Ensure every enabled conversational agent (responder + assistant) holds the
 * core capability floor, granted as tool GROUPS. Returns the slugs of agents
 * that were updated. Idempotent.
 *
 * P6 — groups are the sole grant: the floor is a set of GROUP slugs, and we add
 * any floor group the agent neither already holds nor has fully covered by its
 * other granted groups. Direct `tool_slugs` are deliberately NOT counted as
 * coverage (they're being removed in P6b) — so an operator persona that still
 * holds floor tools flat is migrated onto the equivalent groups here.
 */
async function ensureCoreToolsOnConversationalAgents(ownerId: string): Promise<string[]> {
  const groupRows = await db
    .select({ slug: toolGroups.slug, toolSlugs: toolGroups.toolSlugs })
    .from(toolGroups)
    .where(and(eq(toolGroups.ownerId, ownerId), eq(toolGroups.enabled, true)));
  const groupTools = new Map(groupRows.map((g) => [g.slug, g.toolSlugs ?? []]));
  const rows = await db
    .select({ id: agents.id, slug: agents.slug, toolGroupSlugs: agents.toolGroupSlugs })
    .from(agents)
    .where(
      and(
        eq(agents.ownerId, ownerId),
        eq(agents.enabled, true),
        inArray(agents.role, ['responder', 'assistant']),
      ),
    );
  const updated: string[] = [];
  for (const row of rows) {
    const have = new Set<string>(row.toolGroupSlugs ?? []);
    // Add any floor group the agent neither already holds nor has fully covered
    // by its other granted groups (pure logic in core-tools.ts so it's tested).
    const toAdd = computeFloorGroupAdditions(have, groupTools);
    if (toAdd.length === 0) continue;
    await db
      .update(agents)
      .set({ toolGroupSlugs: [...(row.toolGroupSlugs ?? []), ...toAdd], updatedAt: new Date() })
      .where(eq(agents.id, row.id));
    updated.push(row.slug);
  }
  return updated;
}

/** Options for the absorbed agent runtime. `enqueueTelegramTurn` is injected by
 *  server/api (it owns the DBOS workflow registration) to avoid an import cycle
 *  between this module and the workflow that wraps `handleTelegramMessage`. */
export interface AgentRuntimeOptions {
  enqueueTelegramTurn: (messageId: string) => Promise<unknown>;
}

/**
 * A LISTEN handler for `reason`. A notification arrives on the
 * listen connection's own socket, with no actor, so each one runs `handler`
 * as system(reason) (listen:telegram-message …); what it starts carries it.
 */
export function listenAs(
  reason: string,
  handler: (payload: string) => unknown,
): (payload: string) => void {
  const actor = systemActor(reason);
  return (payload) => {
    runAsActor(actor, () => handler(payload));
  };
}

/** The trace kinds only this process writes: the extract queue's runs (an
 *  extract, a run on demand, a picture read inside them) and the reflector.
 *  A kind another process may write too (a turn, a summary) is not here: a
 *  boot must never close another live process's row. */
export const API_ONLY_TRACE_KINDS: readonly TraceKind[] = [
  'extractor_run',
  'pipeline_run',
  'photo_ingest',
  'reflector_run',
];

/** The boot runs as system(boot:agent-runtime); each listener and
 *  tick binds its own reason. */
export function startAgentRuntime(opts: AgentRuntimeOptions) {
  return runAsSystem('boot:agent-runtime', () => bootAgentRuntime(opts));
}

async function bootAgentRuntime(opts: AgentRuntimeOptions) {
  // The LISTEN connections: the app's own login (the runtime role with
  // MANTLE_DB_RUNTIME_ROLE on). pg-boss keeps DATABASE_URL: it makes
  // partitions at run time (docs/runtime-role.md).
  const pg = postgres(systemDatabaseUrl(), { max: 2 });
  logger.info('starting — config from agents table');

  // Resolve the owner before any owner-scoped work. On a fresh install this
  // blocks until the first account is created in the web app (signup), then
  // proceeds — no ALLOWED_USER_ID env edit, no restart.
  const owner = await waitForOwner({ label: 'agent' });
  runtimeOwner = owner;

  // Seed / refresh built-in tool definitions for this owner. Idempotent —
  // updates name/description/schema on each boot so registry edits in
  // packages/tools/src/builtins.ts propagate without manual DB work.
  try {
    const seedResult = await seedBuiltinTools(owner);
    logger.info(`tools: ${seedResult.inserted} inserted, ${seedResult.updated} updated`);
  } catch (err) {
    logger.error('tool seed failed:', err instanceof Error ? err.message : err);
  }

  // Grant the core capability FLOOR (persona self-edit + task CRUD etc., as
  // tool GROUPS) to the conversational agents so "be more professional" / "add
  // a task" work without manual /settings/tools setup. Idempotent.
  try {
    const granted = await ensureCoreToolsOnConversationalAgents(owner);
    if (granted.length > 0) {
      logger.info(`core tools granted to: ${granted.join(', ')}`);
    }
  } catch (err) {
    logger.error('core tool grant failed:', err instanceof Error ? err.message : err);
  }

  await pg.listen(
    'telegram_message_inserted',
    listenAs('listen:telegram-message', (payload) => {
      if (!payload) return;
      // Enqueue a durable DBOS workflow (workflowID = message id → idempotent: a
      // duplicate notify dedups to the same run) instead of running the turn
      // inline, so it survives a process restart via DBOS auto-recovery.
      return opts
        .enqueueTelegramTurn(payload)
        .catch((err) =>
          logger.error('enqueue telegram turn error:', err instanceof Error ? err.message : err),
        );
    }),
  );
  logger.info('LISTENing on telegram_message_inserted');

  // summarize_due now carries an AGENT id (migration 0072: AFTER INSERT on
  // assistant_messages, every channel), so one handler drives summarization
  // for web + Telegram + any future channel. The retired summarize_web_due
  // channel is no longer listened on.
  await pg.listen(
    'summarize_due',
    listenAs('listen:summarize-due', (payload) => {
      if (payload) scheduleSummarize(owner, payload);
    }),
  );
  logger.info('LISTENing on summarize_due (per-agent)');

  // A login's call opened a new MCP work session (the call log insert
  // raises it, payload the new session's id): digest the session before it,
  // once (plan 8a2019f2, P2). Started by a person's own call, never a timer.
  await pg.listen(
    MCP_SESSION_DUE_CHANNEL,
    listenAs('listen:mcp-session-due', (payload) => {
      if (payload) void digestPreviousMcpSession(owner, payload);
    }),
  );
  logger.info('LISTENing on mcp_session_due');

  // A restart left these rows `running`: the process that opened them is gone,
  // so they never finish, and the Activity view showed them as active for
  // hours. This process is the one writer of these kinds (one api per box), so
  // a row of them that started before this boot is a dead one
  // (@mantle/tracing leftByRestartSql). pg-boss runs a job again when it has a
  // retry left.
  const closedAtBoot = await closeStaleTraces(
    leftByRestartSql(API_ONLY_TRACE_KINDS, new Date(performance.timeOrigin)),
    RESTART_ERROR,
  );
  if (closedAtBoot > 0) logger.info(`closed ${closedAtBoot} trace(s) a restart left running`);

  // Durable, concurrency-capped extractor queue. Must start BEFORE the
  // node_ingested listener (so enqueues land) and before the boot drain below.
  await startExtractQueue(DATABASE_URL!, owner, {
    sweepUnextracted: () => drainUnextractedNodes(owner),
  });

  // An admin saved provider settings or pressed "Try again" (web raises
  // provider_recover with the owner id): probe and recover now, no restart.
  // Bounded by the circuit (provider-circuit.ts): one tiny probe call, and a
  // recovery at most once per 2 min on these.
  await pg.listen(
    'provider_recover',
    listenAs('listen:provider-recover', (payload) => {
      if (payload === owner) requestProviderRecovery('admin');
    }),
  );
  logger.info('LISTENing on provider_recover');

  await pg.listen(
    'node_ingested',
    listenAs('listen:node-ingested', (payload) => {
      if (!payload) return;
      return enqueueExtract(payload).catch((err) =>
        logger.error('enqueue extract error:', err instanceof Error ? err.message : err),
      );
    }),
  );
  logger.info('LISTENing on node_ingested');

  // A run on demand (pipeline_run and its two routes notify, after the gate's
  // edit check and the busy check, `pipeline_reread` and its route (never
  // an Agent), the upload's `after` chain, once, when
  // the parser was busy or unavailable (model-free), and an upload's build for
  // each Agent of the file type): one job for each notify,
  // and only for a notify. No sweep at boot takes a run; a notify lost while
  // the agent was down is not sent again (the stamp shows what ran).
  await pg.listen(
    PIPELINE_RUN_CHANNEL,
    listenAs('listen:pipeline-run', (payload) => {
      const run = pipelineRunOfPayload(payload);
      if (!run) return;
      return enqueuePipelineRun(run.nodeId, run.pipelineId, run.pages).catch((err) =>
        logger.error('enqueue pipeline run error:', errorMessage(err)),
      );
    }),
  );
  logger.info(`LISTENing on ${PIPELINE_RUN_CHANNEL}`);

  // An archive's "Extract contents" (docs/files.md, "Archives"): one job for
  // each notify, sent only by a person's ask after its rights check. No
  // sweep at boot takes one; a notify lost while the agent was down is not
  // sent again (the stamp stays queued, and the person may ask again).
  await pg.listen(
    ARCHIVE_EXTRACT_CHANNEL,
    listenAs('listen:archive-extract', (payload) => {
      const id = archiveExtractOfPayload(payload);
      if (!id) return;
      return enqueueArchiveExtract(id).catch((err) =>
        logger.error('enqueue archive extract error:', errorMessage(err)),
      );
    }),
  );
  logger.info(`LISTENing on ${ARCHIVE_EXTRACT_CHANNEL}`);

  // NEW-7: low-latency heartbeat wake. createHeartbeat + force-fire
  // paths fire pg_notify('heartbeat_due', ownerId). When we get one,
  // call tickHeartbeats(owner) immediately — same code path as the
  // 60s setInterval, just kicked early so an operator's "Create
  // heartbeat" click reflects in the trace within a couple seconds.
  //
  // Errors swallowed (notify is fire-and-forget at the producer
  // side too): worst case is a missed wake, which the next regular
  // tick recovers from within 60s. Same soft-fail discipline as the
  // reflector tick.
  await pg.listen(
    HEARTBEAT_DUE_CHANNEL,
    listenAs('listen:heartbeat-due', (payload) => {
      if (!payload) return;
      // The payload is the owner id. In single-user mode that's
      // always the owner; we still pass it through for cleanliness.
      return tickHeartbeats(payload).catch((err) =>
        logger.error(`heartbeat_due wake error:`, err instanceof Error ? err.message : err),
      );
    }),
  );
  logger.info(`LISTENing on ${HEARTBEAT_DUE_CHANNEL}`);

  // Reflector: slow background pass every REFLECTOR_INTERVAL_MS that
  // checks for new outbound activity and appends to persona_notes when
  // something notable surfaces. No-op if no reflector agent is enabled.
  //
  // Backoff: a failing tick (embeddings down, OpenRouter flapping)
  // used to retry every 10 minutes forever. Now we double the wait
  // on each failure up to 1h, and reset on the first success.
  const REFLECTOR_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes
  const REFLECTOR_BACKOFF_CAP_MS = 60 * 60 * 1000;
  startTicker({
    name: 'reflector',
    everyMs: REFLECTOR_INTERVAL_MS,
    backoffCapMs: REFLECTOR_BACKOFF_CAP_MS,
    run: () => reflect(owner),
  });
  logger.info(
    `reflector tick every ${REFLECTOR_INTERVAL_MS / 1000}s (with failure backoff up to 1h)`,
  );

  // Heartbeat tick: every minute, look for active heartbeats whose
  // next_fire_at has passed, gate-check each, fire if all gates pass.
  // Mirrors the reflector backoff so a flaky DB / OpenRouter doesn't
  // tight-loop the loop. See packages/heartbeats/src/tick.ts.
  const HEARTBEAT_TICK_MS = 60 * 1000;
  const HEARTBEAT_BACKOFF_CAP_MS = 30 * 60 * 1000;
  // The counts line is reported through onSuccess, which receives THIS tick's
  // report — so the ticker keeps owning the backoff and this keeps owning what
  // a heartbeat pass has to say, with no shared variable between them.
  startTicker({
    name: 'heartbeat tick',
    everyMs: HEARTBEAT_TICK_MS,
    backoffCapMs: HEARTBEAT_BACKOFF_CAP_MS,
    run: () => tickHeartbeats(owner),
    onSuccess: (report) => {
      if (report.considered > 0) {
        logger.info(
          `heartbeat tick: considered=${report.considered} fired=${report.fired} skipped=${report.skipped} errored=${report.errored}`,
        );
      }
    },
  });
  logger.info(
    `heartbeat tick every ${HEARTBEAT_TICK_MS / 1000}s (with failure backoff up to 30min)`,
  );

  // Extract sweep: periodically re-queue any node that never got an
  // extractor_run (a node_ingested notify lost to a dropped listener / wedged
  // extraction), so a missed file self-heals in minutes instead of waiting for
  // a restart's boot-drain. Loop-safe + bounded (see sweepMissedExtractions).
  const SWEEP_INTERVAL_MS = envNum('MANTLE_EXTRACT_SWEEP_MS');
  startTicker({
    name: 'extract sweep',
    everyMs: SWEEP_INTERVAL_MS,
    run: () => sweepMissedExtractions(owner),
  });
  logger.info(`extract sweep every ${SWEEP_INTERVAL_MS / 1000}s (missed-event safety net)`);

  // Tables v2 migration sweep (plan §9): convert the long tail of legacy
  // JSONB tables to sqlite files, a few per tick, each under the same
  // registry lock every writer takes (so a sweep step can never fork against
  // a concurrent edit). Lazy migration (first op/commit) handles hot tables;
  // this catches the rest. No-op once storage_path is set everywhere.
  const TABLE_MIGRATE_SWEEP_MS = envNum('MANTLE_TABLE_MIGRATE_SWEEP_MS');
  const TABLE_MIGRATE_BATCH = 5;
  startTicker({
    name: 'table migration sweep',
    everyMs: TABLE_MIGRATE_SWEEP_MS,
    run: async () => {
      await sweepLegacyTables(TABLE_MIGRATE_BATCH);
    },
  });
  logger.info(
    `table migration sweep every ${TABLE_MIGRATE_SWEEP_MS / 1000}s (${TABLE_MIGRATE_BATCH}/tick)`,
  );

  // Present canvases (docs/proposals/canvas-files.md section 4.3): a save
  // never announces itself; it marks the canvas due a quiet period ahead,
  // and this re-indexes each one once that period passes. Never one
  // extractor pass per save.
  startTicker({
    name: 'present index flush',
    everyMs: 60_000,
    // A database that keeps failing is asked less often, up to every 30 min.
    backoffCapMs: 30 * 60_000,
    run: () => flushDuePresentIndex(),
    onSuccess: (n) => {
      if (n > 0) logger.info(`present index flush: ${n} canvas(es) re-indexed after quiet period`);
    },
  });

  await assertEmbeddingModelConsistency(owner);
  await drainPending(opts.enqueueTelegramTurn);
  await drainUnextractedNodes(owner);

  // Listeners + timers are now live; return so the host process (server/api)
  // stays alive via DBOS. Graceful extractor-queue shutdown is wired through
  // stopAgentRuntime() below, called from server/api's signal handler.
}

/**
 * Graceful stop for the absorbed agent runtime — drains the extractor queue so
 * in-flight pg-boss jobs finish (instead of being left `active` until the
 * maintenance reaper expires them). server/api's shutdown calls this alongside
 * DBOS.shutdown(). Idempotent via stopExtractQueue.
 */
export async function stopAgentRuntime(): Promise<void> {
  logger.info('stopping extract queue');
  await stopExtractQueue();
}
