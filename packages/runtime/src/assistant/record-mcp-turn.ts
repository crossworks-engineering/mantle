/**
 * Write a turn an MCP client answered AS a responder into that responder's
 * conversation, so it shows in the Assistant window like any turn.
 *
 * The other half of turn-input.ts (`responder_turn_input`): there the client
 * gets the exact input of one turn and answers it with its own model; here it
 * hands back the user's message and its reply, and both land in
 * assistant_messages through `recordTurn`, the writer a real web turn uses. So
 * the history window, the digests, replay and the Assistant window all see it.
 *
 * Opt-in by construction: nothing calls this but the `responder_turn_record`
 * MCP tool, and `ask_responder` still writes nothing.
 *
 * `recordMcpChatTurn` is the same writer for `chat_record` (plan 8a2019f2,
 * P0): any login records a question and a short answer into its OWN thread
 * with its default assistant (mcpChatAgent), never another login's and
 * never as a chosen agent.
 *
 * What marks the rows apart from a real turn:
 *   - channel 'mcp' (the Assistant window shows it as a badge);
 *   - the outbound row's `model` is the CLIENT's model, and `data.authored_by`
 *     says which client and model wrote it;
 *   - one trace per recorded turn (surface 'mcp_turn_record', subject the
 *     inbound row, like a real turn's), carrying the same authorship.
 *
 * What it deliberately does NOT do (a real turn does some of these):
 *   - no tool-outcome ledger (`toolStats`): the runtime ran no tool, so a
 *     ledger would be the client's claim. `data.mcp_tools` keeps the claim,
 *     labelled as one;
 *   - no reminder-channel update (noteInboundChannel), no follow-up
 *     suggestion, no agent usage bump: the agent did not answer;
 *   - no phone push: the push worker skips channel 'mcp';
 *   - no persona notes: the reflector skips channel 'mcp' in its activity
 *     check and in what it reads (REFLECTOR_SKIPPED_CHANNEL, server/api).
 * The existing triggers on assistant_messages still fire, as for every turn:
 * the live window refresh and the summarizer (digests, which the extractor
 * never reads into facts). Conversation turns are not nodes, so nothing here
 * reaches fact extraction.
 *
 * Chat threads: when the chat archive lands, the open thread id belongs on
 * these two rows the same way a web turn gets it.
 */

import { and, eq } from 'drizzle-orm';
import { adminOrSystemScope, agents, db, loginHoldsAdmin, type Agent } from '@mantle/db';
import { defaultWorkspaceAssistant } from '@mantle/content';
import { startTrace, currentTrace } from '@mantle/tracing';
import { recordTurn } from '../agent';
import { CLIENT_RESPONDER_SLUG, TEAM_RESPONDER_SLUG } from '../slugs';
import { resolveSimAgent } from './run-sim-turn';
import { assertOwnerTurnAgent } from './turn-input';

/** The conversation channel of a recorded MCP turn. */
export const MCP_TURN_CHANNEL = 'mcp' as const;

/** Caps: the user message matches the sim's (8000); a reply may be long, but
 *  not longer than a real reply at the default output ceiling could be. */
export const MCP_TURN_MAX_MESSAGE = 8000;
export const MCP_TURN_MAX_REPLY = 64_000;
const MAX_NAME = 200;
const MAX_TOOLS_LISTED = 100;

export type RecordMcpResponderTurnOptions = {
  /** Which responder's conversation. Omit → the web-default responder. */
  agentSlug?: string;
  /** The user's message, as asked. */
  message: string;
  /** The reply the client's model gave as the agent. */
  reply: string;
  /** The model that wrote the reply (e.g. 'claude-haiku-4-5'). Required: a
   *  turn with no author would read as the agent's own. */
  model: string;
  /** Which client wrote it (e.g. 'claude-code'). Defaults to 'mcp'. */
  client?: string;
  /** The `responder_turn_input` trace the answer was built from, if any. */
  inputTraceId?: string;
  /** Tools the client says it called. Stored as its claim. */
  toolsUsed?: string[];
  /** The login the turn serves: stamped on both rows and the trace. The MCP
   *  surface passes the connection's login (the anchor's only on its own
   *  stdio). */
  loginId?: string | null;
};

export type RecordMcpResponderTurnResult = {
  agent: { slug: string; name: string };
  inboundId: string;
  outboundId: string;
  traceId: string | null;
};

/**
 * Record one MCP-authored turn into the responder's conversation. Throws on
 * an empty or over-long field, a missing agent, or a team/client responder,
 * before anything is written.
 */
export async function recordMcpResponderTurn(
  ownerId: string,
  opts: RecordMcpResponderTurnOptions,
): Promise<RecordMcpResponderTurnResult> {
  const message = opts.message.trim();
  const reply = opts.reply.trim();
  const model = opts.model.trim();
  const client = opts.client?.trim() || 'mcp';
  if (!message) throw new Error('recordMcpResponderTurn: empty message');
  if (!reply) throw new Error('recordMcpResponderTurn: empty reply');
  if (!model) throw new Error('recordMcpResponderTurn: say which model wrote the reply');
  if (message.length > MCP_TURN_MAX_MESSAGE) {
    throw new Error(`message is ${message.length} chars (max ${MCP_TURN_MAX_MESSAGE})`);
  }
  if (reply.length > MCP_TURN_MAX_REPLY) {
    throw new Error(`reply is ${reply.length} chars (max ${MCP_TURN_MAX_REPLY})`);
  }
  if (model.length > MAX_NAME || client.length > MAX_NAME) {
    throw new Error(`model and client are names, at most ${MAX_NAME} chars`);
  }
  const toolsUsed = (opts.toolsUsed ?? []).slice(0, MAX_TOOLS_LISTED);

  const agent = await resolveSimAgent(ownerId, opts.agentSlug);
  assertOwnerTurnAgent(agent);

  const written = await writeMcpTurnPair(ownerId, agent, {
    message,
    reply,
    model,
    authoredBy: { model, client },
    surface: 'mcp_turn_record',
    data: {
      ...(opts.inputTraceId ? { input_trace_id: opts.inputTraceId } : {}),
      ...(toolsUsed.length ? { mcp_tools: toolsUsed } : {}),
    },
    loginId: opts.loginId ?? null,
  });

  return { agent: { slug: agent.slug, name: agent.name }, ...written };
}

/** The two rows and the trace of one MCP-authored turn in `agent`'s
 *  conversation: the writer of both record tools. */
async function writeMcpTurnPair(
  ownerId: string,
  agent: { id: string; slug: string; model: string | null },
  o: {
    message: string;
    reply: string;
    /** The outbound row's model: the client's, when it said. */
    model: string | null;
    authoredBy: { model?: string; client: string };
    /** The trace's surface: which tool wrote the turn. */
    surface: 'mcp_turn_record' | 'mcp_chat_record';
    /** What both rows and the trace carry besides `via` and the author. */
    data: Record<string, unknown>;
    loginId: string | null;
  },
): Promise<{ inboundId: string; outboundId: string; traceId: string | null }> {
  // Two writes, in order, as a real turn makes them: each its own statement,
  // so the outbound row is strictly newer and the history reads in order.
  const inbound = await recordTurn({
    ownerId,
    agentId: agent.id,
    direction: 'inbound',
    text: o.message,
    channel: MCP_TURN_CHANNEL,
    data: { via: 'mcp', ...pickLink(o.data) },
    ...(o.loginId ? { loginId: o.loginId } : {}),
  });
  const outbound = await recordTurn({
    ownerId,
    agentId: agent.id,
    direction: 'outbound',
    text: o.reply,
    channel: MCP_TURN_CHANNEL,
    model: o.model,
    data: { via: 'mcp', authored_by: o.authoredBy, ...o.data },
    ...(o.loginId ? { loginId: o.loginId } : {}),
  });

  // Who answered, on /traces: subject the inbound row, as a real turn's trace.
  let traceId: string | null = null;
  await startTrace(
    {
      kind: 'manual',
      ownerId,
      loginId: o.loginId,
      subjectKind: 'assistant_message',
      subjectId: inbound.id,
      agentId: agent.id,
      data: {
        surface: o.surface,
        agent_slug: agent.slug,
        agent_model: agent.model,
        authored_by: o.authoredBy,
        outbound_id: outbound.id,
        ...o.data,
      },
    },
    async () => {
      traceId = currentTrace()?.id ?? null;
    },
  );
  return { inboundId: inbound.id, outboundId: outbound.id, traceId };
}

/** The inbound row keeps only the link to the input trace, as before. */
function pickLink(data: Record<string, unknown>): Record<string, unknown> {
  return data.input_trace_id ? { input_trace_id: data.input_trace_id } : {};
}

/** The longest answer `chat_record` keeps: a short answer, not the reply. */
export const MCP_CHAT_MAX_ANSWER = 2000;
/** Item ids a recorded answer may name. */
export const MCP_CHAT_MAX_ITEMS = 50;

/**
 * The assistant whose thread a login's MCP talk joins: the one its web chat
 * opens by default. An Admin user (the scope holds Admin): the brain's web
 * default responder, as `responder_turn_record` and the web chat. Any other
 * login: its default workspace assistant (defaultWorkspaceAssistant, the
 * member chat's default). Null when the login has none to chat with.
 *
 * Runs in the caller's scope: the MCP call's login, so the pick is never
 * another login's assistant.
 */
export async function mcpChatAgent(ownerId: string, loginId: string): Promise<Agent | null> {
  if (await adminOrSystemScope()) {
    const agent = await resolveSimAgent(ownerId).catch(() => null);
    // Never the team or client responder: those answer other logins.
    return agent && agent.slug !== TEAM_RESPONDER_SLUG && agent.slug !== CLIENT_RESPONDER_SLUG
      ? agent
      : null;
  }
  const pick = await defaultWorkspaceAssistant(ownerId, loginId);
  if (!pick) return null;
  const [row] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.id, pick.id), eq(agents.ownerId, ownerId), eq(agents.enabled, true)))
    .limit(1);
  return row ?? null;
}

/**
 * mcpChatAgent for system work, which has no scope to ask: the session
 * digest (server/api mcp-session-digest.ts) names the login. An Admin user
 * is a user of the Admin workspace (loginHoldsAdmin); the rest is the same
 * pick.
 */
export async function mcpChatAgentOf(ownerId: string, loginId: string): Promise<Agent | null> {
  if (await loginHoldsAdmin(loginId)) {
    const agent = await resolveSimAgent(ownerId).catch(() => null);
    return agent && agent.slug !== TEAM_RESPONDER_SLUG && agent.slug !== CLIENT_RESPONDER_SLUG
      ? agent
      : null;
  }
  const pick = await defaultWorkspaceAssistant(ownerId, loginId);
  if (!pick) return null;
  const [row] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.id, pick.id), eq(agents.ownerId, ownerId), eq(agents.enabled, true)))
    .limit(1);
  return row ?? null;
}

export type RecordMcpChatTurnOptions = {
  /** The login whose own thread the turn joins: the MCP connection's. */
  loginId: string;
  question: string;
  /** A short answer, not the full reply (MCP_CHAT_MAX_ANSWER). */
  answer: string;
  /** The client's model, when it says. */
  model?: string;
  /** Which client wrote it. Defaults to 'mcp'. */
  client?: string;
  /** Items the answer used. */
  itemIds?: string[];
};

export type RecordMcpChatTurnResult = {
  agent: { slug: string; name: string };
  inboundId: string;
  outboundId: string;
  traceId: string | null;
};

/**
 * Record a question a login asked its MCP client, and the client's short
 * answer, in that login's OWN thread with its default assistant
 * (mcpChatAgent): the `chat_record` MCP tool. The same rows and trace as
 * `responder_turn_record` (channel 'mcp', the client as author), so the
 * history window, the digests and replay read it. Throws on an empty or
 * over-long field, or when the login has no assistant to chat with, before
 * anything is written.
 */
export async function recordMcpChatTurn(
  ownerId: string,
  opts: RecordMcpChatTurnOptions,
): Promise<RecordMcpChatTurnResult> {
  const question = opts.question.trim();
  const answer = opts.answer.trim();
  const model = opts.model?.trim() || undefined;
  const client = opts.client?.trim() || 'mcp';
  if (!question || !answer) throw new Error('give both the question and a short answer');
  if (question.length > MCP_TURN_MAX_MESSAGE) {
    throw new Error(`question is ${question.length} chars (max ${MCP_TURN_MAX_MESSAGE})`);
  }
  if (answer.length > MCP_CHAT_MAX_ANSWER) {
    throw new Error(
      `answer is ${answer.length} chars (max ${MCP_CHAT_MAX_ANSWER}): keep a short answer, not the full reply`,
    );
  }
  if ((model?.length ?? 0) > MAX_NAME || client.length > MAX_NAME) {
    throw new Error(`model and client are names, at most ${MAX_NAME} chars`);
  }
  const agent = await mcpChatAgent(ownerId, opts.loginId);
  if (!agent) {
    throw new Error(
      'this login has no assistant to chat with, so it has no chat thread to record into',
    );
  }
  const itemIds = (opts.itemIds ?? []).slice(0, MCP_CHAT_MAX_ITEMS);
  const written = await writeMcpTurnPair(ownerId, agent, {
    message: question,
    reply: answer,
    model: model ?? null,
    authoredBy: { ...(model ? { model } : {}), client },
    surface: 'mcp_chat_record',
    data: itemIds.length ? { item_ids: itemIds } : {},
    loginId: opts.loginId,
  });
  return { agent: { slug: agent.slug, name: agent.name }, ...written };
}
