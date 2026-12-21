/**
 * One digest per MCP work session, and the team lessons it teaches (plan
 * 8a2019f2, parts D and E; P2 and P3).
 *
 * MCP gives the memory core no copy of what a person asked their client or
 * what it answered: the core sees tool calls only. `chat_record` saves what
 * the client chooses to save; this is the safety net for the rest.
 *
 * Start: a login's call that opens a new session raises `mcp_session_due`
 * with the new session's id (@mantle/db mcp-call-log.ts: a plain notify
 * after the insert, no trigger, no timer). The runtime listens and calls
 * `digestPreviousMcpSession`, which digests the login's session BEFORE it
 * over the same via. So a person's own next call starts the work, once.
 *
 * Input: that session's calls (tool, redacted arguments, errors) and the
 * turns the client recorded in its time window, at most about
 * MCP_SESSION_MAX_CHARS. A session under MCP_SESSION_MIN_CALLS calls is
 * skipped, with no model call.
 *
 * Cost cap: at most MCP_SESSION_DIGESTS_PER_DAY digests for one login in
 * any 24 hours, so an API key that polls cannot pay without end.
 *
 * Work: ONE call to the box's summarizer worker (its model; the prompt
 * here, since the input is a call log, not a chat). It returns the digest
 * and at most three job lessons.
 *
 * Output:
 *  - one note tagged `conversation-digest` and `mcp-session`, the shape of
 *    a chat digest, the login's own row in its assistant's workspace, with
 *    the session id and item ids as its source. The login's assistant
 *    reads it as chat memory and `brain_brief` lists it as recent work.
 *  - the lessons as team lesson notes (@mantle/content team-lessons.ts),
 *    in each workspace of the login that may read every item the log names
 *    for the session. Only for a person's own client (via oauth): a key's
 *    session gets its digest and teaches no team.
 * One check: a session with a digest is not digested again (asked under a
 * lock on the session's id, in the insert's transaction).
 *
 * A model failure leaves the session undigested and is not retried: the
 * next notify is for the next session. The raw log is kept, so nothing is
 * lost. A login that never comes back leaves its last session undigested.
 */
import { and, asc, eq, gte, lte, sql } from 'drizzle-orm';
import {
  db,
  advisoryXactLock,
  assistantMessages,
  bumpWorkerUsage,
  getDefaultWorker,
  mcpCalls,
  nodes,
  withDeadlockRetry,
  withNodeInsertHeads,
  MCP_SESSION_DIGEST_VIAS,
  type AiWorker,
  type McpCallRow,
  type SummarizerParams,
} from '@mantle/db';
import { log, recordSkippedTrace, startTrace, step } from '@mantle/tracing';
import { backgroundFence, errorMessage, UUID_RE } from '@mantle/std';
import {
  cleanTeamLessons,
  listTeamLessons,
  teamLessonWorkspaces,
  writeTeamLessons,
} from '@mantle/content';
import { NOTES_ASSISTANT_PATH, ensureNotesAssistantFolder } from '@mantle/content/tree';
import { digestEmbedText, embedBatch } from '@mantle/embeddings';
import {
  buildChatMessages,
  chatWithFailover,
  flattenChatMessagesForAdapter,
  resolveChatKey,
  resolveChatRoutes,
  withChatNoteHome,
} from '@mantle/runtime/agent';
import { mcpChatAgentOf } from '@mantle/runtime/assistant';

/** A session with fewer calls is not digested. */
export const MCP_SESSION_MIN_CALLS = 3;
/** Digests one login gets in any 24 hours: the cap on the paid calls (one
 *  a digest). A person at work opens fewer sessions than this in a day; an
 *  API key that polls would otherwise start one every half hour, unattended.
 *  Read live from the digests the login has, so it needs no counter. */
export const MCP_SESSION_DIGESTS_PER_DAY = 12;
/** The model's input, at most (characters). */
export const MCP_SESSION_MAX_CHARS = 24_000;
/** The calls of one session read, at most (the newest are left out). */
const MAX_CALLS_READ = 1000;
/** One call's arguments in the input, at most. */
const ARGS_MAX_CHARS = 600;
/** One error or recorded text in the input, at most. */
const TEXT_MAX_CHARS = 400;
/** Item ids a digest names as its source. */
const DIGEST_ITEM_IDS = 50;
/** Known lessons the model is shown, so it does not repeat them. */
const KNOWN_LESSONS_SHOWN = 30;

/** The one via whose sessions teach a team: a person's own client. An API
 *  key's session gets its digest (its login's own row) and no lesson: a key
 *  may be read only or narrowed, and a lesson is a note in a workspace. */
const TEAM_LESSON_VIA = 'oauth';
/** The tag that marks a digest as one of an MCP session. */
export const MCP_SESSION_TAG = 'mcp-session';
/** A turn the client recorded (record-mcp-turn.ts MCP_TURN_CHANNEL). */
const MCP_CHANNEL = 'mcp';

export const MCP_SESSION_DIGEST_PROMPT = `You are a memory compressor for a memory core. You get the log of ONE work session a person did through an outside AI client (for example Claude Desktop): each tool call with its arguments and whether it failed, and any question and short answer the client saved. You do not see the client's replies or the tool results.

Produce:
  - "label": 2-5 words, title case, naming the work (e.g. "Pump Datasheet Review").
  - "summary": 3-6 factual sentences, no headers, no lists: what the person worked on, what was searched and read, what was made or changed, and what failed. Be specific and use the names in the log.
  - "lessons": 0 to 3 job lessons a colleague could reuse on this memory core: how to do this kind of work well here (which tool or order of steps worked, what failed and what fixed it, where a kind of information is kept).

Rules for a lesson:
  - One sentence, at most 200 characters, that stands alone.
  - General: NO names of people, companies, clients, sites or projects; NO numbers, tag numbers, ids, dates or amounts; NO quotes from the log.
  - Only what the log shows worked or failed. Do not guess.
  - Do not repeat a lesson from the "Lessons already known" list.
  - If the session teaches nothing reusable, return an empty list. Most short sessions teach nothing.

Output STRICT JSON, no markdown fences, no commentary:

{ "label": "<2-5 words>", "summary": "<3-6 sentences>", "lessons": ["<sentence>", ...] }`;

const logger = log('mcp-session-digest');

const cut = (s: string, max: number): string =>
  s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`;

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** What the transcript needs of a call. */
export type SessionCall = Pick<McpCallRow, 'tool' | 'args' | 'ok' | 'error' | 'createdAt'>;
/** A turn the client recorded in the session's window. */
export type SessionTurn = { direction: string; text: string; createdAt: Date };

/**
 * The session as the model reads it: its calls and recorded turns in time
 * order, one line each. Over `max` characters, lines are left out of the
 * middle and the gap is said, so the start and the end of the work stay.
 * Pure.
 */
export function buildSessionTranscript(
  calls: readonly SessionCall[],
  turns: readonly SessionTurn[],
  max = MCP_SESSION_MAX_CHARS,
): string {
  const lines = [
    ...calls.map((c) => ({
      at: c.createdAt,
      text:
        `call ${c.tool} ${cut(JSON.stringify(c.args ?? {}), ARGS_MAX_CHARS)}` +
        (c.ok ? '' : ` -> FAILED: ${cut(oneLine(c.error ?? 'error'), TEXT_MAX_CHARS)}`),
    })),
    ...turns.map((t) => ({
      at: t.createdAt,
      text: `${t.direction === 'outbound' ? 'client answered' : 'person asked'}: ${cut(oneLine(t.text), TEXT_MAX_CHARS)}`,
    })),
  ]
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .map((l) => `[${l.at.toISOString()}] ${l.text}`);
  const total = lines.reduce((n, l) => n + l.length + 1, 0);
  if (total <= max) return lines.join('\n');
  // Half the room from the start, half from the end.
  const head: string[] = [];
  const tail: string[] = [];
  let room = max / 2;
  for (const l of lines) {
    if (l.length + 1 > room) break;
    head.push(l);
    room -= l.length + 1;
  }
  room = max / 2;
  for (let i = lines.length - 1; i >= head.length; i--) {
    const l = lines[i]!;
    if (l.length + 1 > room) break;
    tail.unshift(l);
    room -= l.length + 1;
  }
  const left = lines.length - head.length - tail.length;
  return [...head, `(${left} lines left out)`, ...tail].join('\n');
}

/** The model input of one session digest. Pure, so the prompt can be
 *  pinned. The log holds other people's words (arguments, errors): fenced. */
export function buildMcpSessionMessages(
  worker: { model: string; provider: string },
  transcript: string,
  knownLessons: readonly string[],
  fence = backgroundFence(),
): ReturnType<typeof buildChatMessages> {
  const known = knownLessons.length
    ? `Lessons already known:\n${knownLessons.map((l) => `- ${cut(oneLine(l), 240)}`).join('\n')}`
    : 'Lessons already known: none';
  return buildChatMessages({
    model: worker.model,
    provider: worker.provider,
    systemPrompt: MCP_SESSION_DIGEST_PROMPT,
    personaNotes: [],
    facts: [],
    digests: [],
    contentHits: [],
    history: [],
    newUserText: fence.wrap(`${known}\n\nThe session log:\n${transcript}`),
    fence,
  });
}

/** What the model answered, checked. Null when it is not usable. Pure. */
export function parseSessionDigest(
  raw: string,
): { label: string; summary: string; lessons: string[] } | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const o = parsed as Record<string, unknown>;
  const summary = typeof o.summary === 'string' ? o.summary.trim() : '';
  if (!summary) return null;
  const label = typeof o.label === 'string' ? oneLine(o.label).slice(0, 80) : '';
  return {
    label: label || 'Work Session',
    summary: summary.slice(0, 4000),
    lessons: cleanTeamLessons(o.lessons),
  };
}

function slugify(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

/** Sessions being digested in this process: a second notify for one
 *  (two calls opening it at once) does nothing. */
const inFlight = new Set<string>();

/**
 * Digest the session before `newSessionId` of the same login and via, when
 * it is due: the handler of `mcp_session_due`. System work. Never throws.
 */
export async function digestPreviousMcpSession(
  ownerId: string,
  newSessionId: string,
): Promise<void> {
  if (!UUID_RE.test(newSessionId)) return;
  try {
    const [opened] = await db
      .select({
        loginId: mcpCalls.loginId,
        via: mcpCalls.via,
        startedAt: sql<Date>`min(${mcpCalls.createdAt})`.mapWith(mcpCalls.createdAt),
      })
      .from(mcpCalls)
      .where(eq(mcpCalls.sessionId, newSessionId))
      .groupBy(mcpCalls.loginId, mcpCalls.via)
      .limit(1);
    if (!opened?.loginId || !MCP_SESSION_DIGEST_VIAS.includes(opened.via)) return;
    const [before] = await db
      .select({ sessionId: mcpCalls.sessionId })
      .from(mcpCalls)
      .where(
        and(
          eq(mcpCalls.loginId, opened.loginId),
          eq(mcpCalls.via, opened.via),
          sql`${mcpCalls.createdAt} < ${opened.startedAt.toISOString()}::timestamptz`,
          sql`${mcpCalls.sessionId} <> ${newSessionId}::uuid`,
        ),
      )
      .orderBy(sql`${mcpCalls.createdAt} desc`)
      .limit(1);
    if (!before || inFlight.has(before.sessionId)) return;
    inFlight.add(before.sessionId);
    try {
      await digestMcpSession(ownerId, opened.loginId, before.sessionId, {
        lessons: opened.via === TEAM_LESSON_VIA,
      });
    } finally {
      inFlight.delete(before.sessionId);
    }
  } catch (err) {
    logger.error(errorMessage(err));
  }
}

/** Whether `sessionId` has its digest. */
async function hasDigest(
  q: Pick<typeof db, 'select'>,
  ownerId: string,
  sessionId: string,
): Promise<boolean> {
  const [row] = await q
    .select({ id: nodes.id })
    .from(nodes)
    .where(
      and(
        eq(nodes.ownerId, ownerId),
        eq(nodes.type, 'note'),
        sql`${nodes.tags} @> ARRAY[${MCP_SESSION_TAG}]::text[]`,
        sql`${nodes.data}->>'mcp_session_id' = ${sessionId}`,
      ),
    )
    .limit(1);
  return !!row;
}

/** The digests of MCP sessions made for `loginId` in the last 24 hours. */
async function digestsToday(ownerId: string, loginId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(nodes)
    .where(
      and(
        eq(nodes.ownerId, ownerId),
        eq(nodes.type, 'note'),
        eq(nodes.loginId, loginId),
        sql`${nodes.tags} @> ARRAY[${MCP_SESSION_TAG}]::text[]`,
        sql`${nodes.createdAt} > now() - interval '24 hours'`,
      ),
    );
  return row?.n ?? 0;
}

/** Digest one closed session of `loginId`. Throws on a model or database
 *  failure (the caller logs it; the trace holds it). */
export async function digestMcpSession(
  ownerId: string,
  loginId: string,
  sessionId: string,
  o: { lessons: boolean },
): Promise<void> {
  const calls = await db
    .select()
    .from(mcpCalls)
    .where(and(eq(mcpCalls.sessionId, sessionId), eq(mcpCalls.loginId, loginId)))
    .orderBy(asc(mcpCalls.createdAt), asc(mcpCalls.id))
    .limit(MAX_CALLS_READ);
  // The cheap gates first: none of them costs a model call or a trace.
  if (calls.length < MCP_SESSION_MIN_CALLS) return;
  if (await hasDigest(db, ownerId, sessionId)) return;
  // The cost cap: past it the session stays undigested (the log keeps it).
  if ((await digestsToday(ownerId, loginId)) >= MCP_SESSION_DIGESTS_PER_DAY) return;
  const agent = await mcpChatAgentOf(ownerId, loginId);
  // No assistant: no thread for the digest to join, and no workspace of
  // its own to live in. The log keeps the session.
  if (!agent) return;

  const skipped = (disposition: string, details: Record<string, unknown> = {}) =>
    recordSkippedTrace({
      kind: 'summarizer_run',
      ownerId,
      subjectId: sessionId,
      subjectKind: 'mcp_session',
      loginId,
      disposition,
      details: { mcp_session_id: sessionId, ...details },
    });
  const worker: AiWorker | null = await getDefaultWorker(ownerId, 'summarizer');
  if (!worker) {
    await skipped('no_summarizer_worker', {
      hint: 'Set a default summarizer at /settings/ai-workers.',
    });
    return;
  }
  const keyCheck = await resolveChatKey(ownerId, worker);
  if (!keyCheck.ok) {
    await skipped(keyCheck.disposition, { worker_slug: worker.slug });
    return;
  }

  const startedAt = calls[0]!.createdAt;
  const endedAt = calls[calls.length - 1]!.createdAt;
  const itemIds = [...new Set(calls.flatMap((c) => c.itemIds))];
  const params = (worker.params ?? {}) as SummarizerParams;

  await startTrace(
    {
      kind: 'summarizer_run',
      ownerId,
      subjectId: sessionId,
      subjectKind: 'mcp_session',
      rowLoginId: loginId,
      data: {
        worker_slug: worker.slug,
        agent_id: agent.id,
        agent_slug: agent.slug,
        login_id: loginId,
        mcp_session_id: sessionId,
        calls: calls.length,
      },
    },
    async () => {
      const { turns, lessonWorkspaces, knownLessons } = await step(
        { name: 'load_session', kind: 'db_read', input: { calls: calls.length } },
        async (h) => {
          const turns = await db
            .select({
              direction: assistantMessages.direction,
              text: assistantMessages.text,
              createdAt: assistantMessages.createdAt,
            })
            .from(assistantMessages)
            .where(
              and(
                eq(assistantMessages.ownerId, ownerId),
                eq(assistantMessages.loginId, loginId),
                eq(assistantMessages.channel, MCP_CHANNEL),
                // A call's row is stamped after its reply, a recorded turn
                // during the call: a minute of room at each end.
                gte(assistantMessages.createdAt, new Date(startedAt.getTime() - 60_000)),
                lte(assistantMessages.createdAt, new Date(endedAt.getTime() + 60_000)),
              ),
            )
            .orderBy(asc(assistantMessages.createdAt))
            .limit(200);
          // Where a lesson may go, read before the call: the model is
          // shown what those workspaces already know.
          const lessonWorkspaces = o.lessons
            ? await teamLessonWorkspaces(ownerId, loginId, itemIds)
            : [];
          const knownLessons: string[] = [];
          for (const workspaceId of lessonWorkspaces) {
            if (knownLessons.length >= KNOWN_LESSONS_SHOWN) break;
            knownLessons.push(
              ...(await listTeamLessons(ownerId, {
                limit: KNOWN_LESSONS_SHOWN - knownLessons.length,
                workspaceId,
              })),
            );
          }
          h.setOutput({ turns: turns.length, lesson_workspaces: lessonWorkspaces.length });
          return { turns, lessonWorkspaces, knownLessons: [...new Set(knownLessons)] };
        },
      );

      const messages = buildMcpSessionMessages(
        worker,
        buildSessionTranscript(calls, turns),
        knownLessons,
      );
      const routes = resolveChatRoutes(worker);
      const result = await step(
        {
          name: 'llm_summarize',
          kind: 'llm_call',
          input: { model: worker.model, provider: worker.provider },
        },
        async () => {
          const { result: r } = await chatWithFailover(
            ownerId,
            routes,
            {
              messages: flattenChatMessagesForAdapter(messages),
              cacheControl: { systemPrompt: true },
              ...(typeof params.temperature === 'number'
                ? { temperature: params.temperature }
                : {}),
              ...(typeof params.max_tokens === 'number' ? { maxTokens: params.max_tokens } : {}),
              ...(typeof params.top_p === 'number' ? { topP: params.top_p } : {}),
            },
            (m) => logger.warn(m),
          );
          return r;
        },
      );
      const digest = parseSessionDigest(result.text);
      if (!digest) throw new Error('mcp session digest: no usable answer, not persisting');

      // Best effort and before the transaction, as the chat digest's.
      let vec: number[] | null = null;
      try {
        [vec = null] = await embedBatch(ownerId, [digestEmbedText(digest.label, digest.summary)]);
      } catch (err) {
        logger.warn(`embed failed: ${errorMessage(err)}`);
      }

      await ensureNotesAssistantFolder(ownerId);
      const written = await step(
        { name: 'persist_digest', kind: 'db_write', input: { lessons: digest.lessons.length } },
        async (h) => {
          const title = `${digest.label} · ${startedAt.toISOString().slice(0, 10)} (MCP session, ${calls.length} calls)`;
          // In the assistant's workspace, as the login's own note: the
          // home and reader of a chat digest (0269).
          const made = await withChatNoteHome(agent.workspaceId ?? null, () =>
            withDeadlockRetry(() =>
              withNodeInsertHeads(
                ownerId,
                [{ type: 'note', path: NOTES_ASSISTANT_PATH }],
                async (tx) => {
                  // The one check, under a lock on the session: a session
                  // with a digest is not digested again.
                  await advisoryXactLock(tx, `mcp-session:${sessionId}`, 'hashtextextended');
                  if (await hasDigest(tx, ownerId, sessionId)) return false;
                  await tx.insert(nodes).values({
                    ownerId,
                    loginId,
                    type: 'note',
                    title,
                    path: NOTES_ASSISTANT_PATH,
                    ...(vec ? { embedding: vec } : {}),
                    data: {
                      kind: 'conversation_digest',
                      agent_id: agent.id,
                      agent_slug: agent.slug,
                      login_id: loginId,
                      period_start: startedAt.toISOString(),
                      period_end: endedAt.toISOString(),
                      source_turn_count: turns.length,
                      source_call_count: calls.length,
                      mcp_session_id: sessionId,
                      item_ids: itemIds.slice(0, DIGEST_ITEM_IDS),
                      model: worker.model,
                      summarizer_worker: worker.slug,
                      content: digest.summary,
                      summary: digest.summary,
                      topic: digest.label,
                      topic_slug: slugify(digest.label),
                    },
                    tags: [
                      'conversation-digest',
                      MCP_SESSION_TAG,
                      `agent:${slugify(agent.slug)}`,
                      `topic:${slugify(digest.label)}`,
                    ],
                  });
                  return true;
                },
              ),
            ),
          );
          h.setMeta({ digest: made });
          return made;
        },
      );
      if (!written) return;
      void bumpWorkerUsage(worker.id);

      // The lessons, after the digest holds the session: a failure here
      // loses these lessons only, and the session is not billed again.
      if (digest.lessons.length > 0 && lessonWorkspaces.length > 0) {
        await step(
          {
            name: 'write_lessons',
            kind: 'db_write',
            input: { lessons: digest.lessons.length, workspaces: lessonWorkspaces.length },
          },
          async (h) => {
            // Asked again: a workspace archived or left during the model
            // call gets none.
            const still = new Set(await teamLessonWorkspaces(ownerId, loginId, itemIds));
            const made = await writeTeamLessons(ownerId, {
              workspaceIds: lessonWorkspaces.filter((w) => still.has(w)),
              lessons: digest.lessons,
              sessionId,
            });
            h.setOutput({ notes: made });
          },
        );
      }
    },
  );
}
