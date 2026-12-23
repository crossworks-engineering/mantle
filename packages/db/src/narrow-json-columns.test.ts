/**
 * Every JSON column the narrow login may write (access-matrix.ts
 * NARROW_WRITES: an UPDATE column, or any JSON column of a table it may
 * INSERT into), each with its decision (the narrow login part b2, round 13b,
 * item C: a prompt-bearing or limit key in a narrow-writable JSON column
 * is either held by a row rule or the column leaves the narrow list).
 * A new JSON column on the list fails here until it is decided.
 */
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { NARROW_WRITES } from './access-matrix';
import * as schema from './schema';

/** column -> its decision. */
const DECIDED: Readonly<Record<string, string>> = {
  'public.agents.avatar':
    'update: the avatar style, seed and parts (a picture), no prompt and no limit key',
  'public.assistant_messages.data':
    "insert and update: 0323's guard: a pending row is the turn's own until it settles; a settled row gains only the follow-up suggestion (suggestion, suggestedAt), every other key kept",
  'public.assistant_messages.attachments':
    "insert only: the media of the turn's own new row (0323: its assistant, workspace and login checked); never rewritten once settled",
  'public.assistant_messages.external_ref':
    "insert only: the transport's ids of the turn's own new row (reply threading), no prompt",
  'public.app_access_log.detail': 'insert only: an access log line, read by no model',
  'public.messenger_conversations.last_preview':
    "insert and update: a chat's last line (author name, 140 characters), shown to its participants, read by no model in V1",
  'public.messenger_conversations.remote':
    "insert only (0422): the person on another box the chat is with (two ids and two names from the hub's people list), no prompt and no limit key; a rename is the connector's (system work)",
  'public.switchboard_outbox.payload':
    "insert only (0422): the caller's own line, edit or delete on its way to another box, written with the message; read by the connector, by no model, and the hub sets the sender's name",
  'public.messenger_messages.attachments':
    'insert and update: attachment ids of a message (Phase 4), no prompt and no limit key',
  'public.messenger_messages.mentions':
    'insert and update: the login and agent ids a message mentions, no prompt and no limit key; a mention starts no turn in V1 Phase 1',
  'public.messenger_messages.event':
    'insert only (0342): what a system line marks (a call started, ended or cut at the cap: a type, the call id, seconds, a head count), set with the line by messenger-calls, never rewritten; read by no model',
  'public.audit_log.detail': 'insert only: an audit line, read by no model',
  'public.mcp_calls.args':
    "insert only (Journal v3 J8): an MCP call's arguments, secrets redacted and capped, written after the call; read by no model in J8 (a later step reads it as data, never as a prompt)",
  'public.team_access_log.detail': 'insert only: a member access log line, read by no model',
  'public.calendar_accounts.sync_state':
    "insert only: a new feed's sync cursor (the owner's feed, NARROW_REINSERT_HELD), no prompt",
  'public.heartbeat_fires.state_before': "insert only: a fire's log row, after the fire",
  'public.heartbeat_fires.state_after': "insert only: a fire's log row, after the fire",
  'public.heartbeat_fires.reply_surface_ref': "insert only: a fire's log row, after the fire",
  'public.pending_tool_calls.result':
    "update: a decided call's outcome (status, result: round 8); the narrow login holds no INSERT of a call nor a write of its tool or arguments",
  'public.trace_steps.input': "insert only: a trace's step log (observability), read by no turn",
  'public.trace_steps.output': "insert and update: a trace's step log, read by no turn",
  'public.trace_steps.meta': "insert and update: a trace's step log, read by no turn",
  'public.traces.data': "insert and update: a trace's summary (observability), read by no turn",
  'public.ui_calls.args':
    "insert only (0363, docs/agent-ui.md): always {} since the members audit round (the arguments reach the window on the turn's stream event only), never a prompt",
  'public.ui_calls.result':
    "update (0363): the window's answer to the call, written once by the login's own request (the UPDATE holds it to the row's login, turn and window, pending and unexpired), and cleared to null when the turn ends (clearTurnUiCalls); the waiting tool hands it to its turn's model as that tool's result, as any tool result, never as instructions, and no limit key is read from it",
  'public.pipeline_state.options':
    "insert and update (0373, docs/pipelines.md): a pipeline's options, numbers, yes or no and word lists only (no pattern type), each checked by checkOptions before the write and read only through effectiveOptions; steers how a file's tags are read, never a prompt and no limit key",
  'public.pipeline_state.package':
    'insert in name only (0376, docs/pipelines.md, "Own pipelines"): the table\'s INSERT is table-wide, but no narrow statement names the column (countPipelineRun and setPipelineState insert without it), and no UPDATE of it is on the list; the install and the remove of an Admin with the settings area write it at the full-route spot pipeline-package. It is code that runs in the parser jail, never a prompt and no limit key; a write by hand from a trusted login is the trust rule\'s accepted risk',
  'public.turn_stream_buffer.event':
    "insert only (round 13b, item G): a turn's live stream event, replayed to the browser of the turn's owner, never a prompt",
};

/** Taken off the narrow list in round 13b (their edits run at skill-text):
 *  nearly every key is a prompt or a limit, and a kept-key list would leave
 *  a new key open. */
const OFF_THE_LIST = [
  'public.agents.memory_config',
  'public.agents.params',
  'public.ai_workers.params',
];

function narrowJsonColumns(): string[] {
  const tables = new Map<string, ReturnType<typeof getTableConfig>>();
  for (const v of Object.values(schema)) {
    try {
      const c = getTableConfig(v as PgTable);
      tables.set(`${c.schema ?? 'public'}.${c.name}`, c);
    } catch {
      // not a table
    }
  }
  const out: string[] = [];
  for (const [t, w] of Object.entries(NARROW_WRITES)) {
    const c = tables.get(t);
    if (!c) continue;
    for (const col of c.columns) {
      if (!/json/i.test(col.getSQLType())) continue;
      const up = Array.isArray(w.update) && w.update.includes(col.name);
      if (up || w.insert) out.push(`${t}.${col.name}`);
    }
  }
  return out.sort();
}

describe('the narrow login`s JSON columns (round 13b, item C)', () => {
  it('every one the narrow login may write is decided, and none more', () => {
    expect(narrowJsonColumns()).toEqual(Object.keys(DECIDED).sort());
  });

  it('the limit and prompt columns are off the list', () => {
    const cols = new Set(narrowJsonColumns());
    for (const c of OFF_THE_LIST) expect(cols.has(c), c).toBe(false);
  });
});
