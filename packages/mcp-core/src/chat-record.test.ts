/**
 * `chat_record` (plan 8a2019f2, P0): the body's own rules.
 *  - The question and answer go to the CONNECTION's own login, never one an
 *    argument names (there is no such argument).
 *  - `facts` become one note through `note_create`, run as a nested builtin
 *    (callBuiltin: dispatch and the one gate), tagged `learned`; the
 *    question never goes into it (the team reads the note).
 *  - A question with no answer, or nothing at all, is refused with the fix.
 *  - A connection with no login has no thread.
 *  - A database error is the one mapper's words, never the SQL.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@mantle/runtime/assistant', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordMcpChatTurn: vi.fn(),
}));

import {
  MCP_CHAT_MAX_ANSWER,
  MCP_CHAT_MAX_ITEMS,
  MCP_TURN_MAX_MESSAGE,
  recordMcpChatTurn,
} from '@mantle/runtime/assistant';
import { DATABASE_ERROR_PUBLIC } from '@mantle/std';
import { CHAT_RECORD_CAPS, mcpDefinition } from './mcp-defs';
import type { McpRegisterContext } from './register/context';

type Reply = { content: Array<{ type: string; text: string }>; isError?: boolean };

const builtinCalls: Array<{ slug: string; args: Record<string, unknown> }> = [];
let builtinReply: Reply = { content: [{ type: 'text', text: '{"id":"note-1"}' }] };

/** The body of `chat_record` for a connection of `loginId` over `transport`. */
function body(
  loginId: string | undefined,
  transport: 'http' | 'stdio' = 'http',
): (args: Record<string, unknown>) => Promise<Reply> {
  let fn: ((args: Record<string, unknown>) => Promise<unknown>) | null = null;
  const ctx = {
    ownerId: 'owner-1',
    loginId,
    transport,
    jsonReply: (v: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(v) }] }),
    callBuiltin: async (def: { slug: string }, args: Record<string, unknown>) => {
      builtinCalls.push({ slug: def.slug, args });
      return builtinReply;
    },
    registerDefinition: (
      _slug: string,
      _description: string,
      _shape: unknown,
      run: (args: Record<string, unknown>) => Promise<unknown>,
    ) => {
      fn = run;
    },
  } as unknown as McpRegisterContext;
  mcpDefinition('chat_record')!.register(ctx);
  return fn! as (args: Record<string, unknown>) => Promise<Reply>;
}

const json = (r: Reply) => JSON.parse(r.content[0]!.text) as Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
  builtinCalls.length = 0;
  builtinReply = { content: [{ type: 'text', text: '{"id":"note-1"}' }] };
  vi.mocked(recordMcpChatTurn).mockResolvedValue({
    agent: { slug: 'assistant', name: 'Rea' },
    inboundId: 'in-1',
    outboundId: 'out-1',
    traceId: 't-1',
  });
});

describe('chat_record', () => {
  it("states the runtime's caps in its schema", () => {
    expect(CHAT_RECORD_CAPS).toEqual({
      question: MCP_TURN_MAX_MESSAGE,
      answer: MCP_CHAT_MAX_ANSWER,
      items: MCP_CHAT_MAX_ITEMS,
    });
  });

  it("records into the connection's own login, and saves no note without facts", async () => {
    const reply = await body('member-1')({ question: ' q ', answer: ' a ', model: 'm' });
    expect(reply.isError).toBeUndefined();
    expect(recordMcpChatTurn).toHaveBeenCalledWith('owner-1', {
      loginId: 'member-1',
      question: 'q',
      answer: 'a',
      model: 'm',
    });
    expect(builtinCalls).toHaveLength(0);
    expect(json(reply)).toMatchObject({ saved: true, thread: { inbound_id: 'in-1' } });
  });

  it('saves facts as one learned note through note_create', async () => {
    const reply = await body('member-1')({
      question: 'Which pumps failed?',
      answer: 'P-301.',
      facts: [' P-301 seals fail every 4 months ', 'P-302 is a spare'],
      item_ids: ['11111111-1111-4111-8111-111111111111'],
    });
    expect(builtinCalls).toEqual([
      {
        slug: 'note_create',
        args: {
          title: 'Learned: P-301 seals fail every 4 months',
          content:
            '- P-301 seals fail every 4 months\n- P-302 is a spare\n\nItems used: 11111111-1111-4111-8111-111111111111',
          tags: ['learned'],
        },
      },
    ]);
    expect(json(reply)).toMatchObject({ saved: true, note: { id: 'note-1' } });
  });

  it('facts alone save a note and no turn', async () => {
    await body('member-1')({ facts: ['The flare header is DN600'] });
    expect(recordMcpChatTurn).not.toHaveBeenCalled();
    expect(builtinCalls[0]!.args.title).toBe('Learned: The flare header is DN600');
  });

  it('refuses a question with no answer, and nothing at all, before any write', async () => {
    for (const args of [{ question: 'q' }, { answer: 'a', facts: ['f'] }, {}, { facts: [' '] }]) {
      const reply = await body('member-1')(args);
      expect(reply.isError, JSON.stringify(args)).toBe(true);
      expect(reply.content[0]!.text).toMatch(/^Error: chat_record: /);
    }
    expect(recordMcpChatTurn).not.toHaveBeenCalled();
    expect(builtinCalls).toHaveLength(0);
  });

  it('a connection with no login has no thread (stdio is the anchor)', async () => {
    const none = await body(undefined, 'http')({ question: 'q', answer: 'a' });
    expect(none.isError).toBe(true);
    expect(none.content[0]!.text).toMatch(/no chat thread of its own/);
    await body(undefined, 'stdio')({ question: 'q', answer: 'a' });
    expect(vi.mocked(recordMcpChatTurn).mock.calls[0]![1].loginId).toBe('owner-1');
  });

  it('keeps the note when the turn fails, and says what was not saved', async () => {
    vi.mocked(recordMcpChatTurn).mockRejectedValue(
      new Error('this login has no assistant to chat with'),
    );
    const reply = await body('member-1')({ question: 'q', answer: 'a', facts: ['f'] });
    expect(reply.isError).toBeUndefined();
    const out = json(reply);
    expect(out.note).toEqual({ id: 'note-1' });
    expect(String((out.not_saved as string[])[0])).toMatch(/no assistant to chat with/);
  });

  it('refuses when nothing was saved, a database error in the one mapper words', async () => {
    const cause = Object.assign(new Error('canceling statement due to lock timeout'), {
      code: '55P03',
      severity: 'ERROR',
    });
    vi.mocked(recordMcpChatTurn).mockRejectedValue(
      Object.assign(new Error('Failed query: insert into "assistant_messages"\nparams: x'), {
        name: 'DrizzleQueryError',
        cause,
      }),
    );
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const reply = await body('member-1')({ question: 'q', answer: 'a' });
    expect(reply.isError).toBe(true);
    expect(reply.content[0]!.text).toContain(DATABASE_ERROR_PUBLIC);
    expect(reply.content[0]!.text).not.toContain('assistant_messages');
  });
});
