/**
 * Behavioural tests for task_create and task_update. None had one.
 *
 * Two properties are worth pinning beyond the guard-then-store shape.
 *
 * The `todos` coercion is STRICT on purpose: a checklist item with no `text`
 * fails the whole call instead of being dropped, because `todos` replaces the
 * WHOLE list: a lenient parse would let one mis-named field wipe a
 * checklist and still report success. And on update, `''` and `[]` are
 * deliberate CLEARS (dueAt → null, tags → []) that the shared `strOpt`
 * helpers would have swallowed as "unchanged"; the test pins that the two
 * spellings reach the store differently.
 *
 * Tasks have no comments any more (2026-10-09): task_comment_add and
 * task_comments_list are gone, which the last test pins. A writer adds to
 * the body with `appendBody`: the tool hands the text to the store with who
 * wrote it and how the call came in, both read from the call. That two
 * appends keep each other is the store's, on a real database
 * (packages/content/src/task-append.db.test.ts).
 *
 * The stores are stubbed; the tools' coercion and guards are real.
 */

import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('@mantle/content', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mantle/content')>();
  return {
    ...actual,
    createTask: vi.fn(),
    updateTask: vi.fn(),
    nodeUrl: (id: string) => `https://brain.test/n/${id}`,
  };
});

import { createTask, updateTask } from '@mantle/content';
import { TASK_TOOLS } from './builtins-tasks';
import type { BuiltinToolDef, ToolHandlerContext } from './types';

const ctx: ToolHandlerContext = { ownerId: 'o1' };
const ID = '11111111-2222-4333-8444-555555555555';

const create = TASK_TOOLS.find((t) => t.slug === 'task_create')!;
const update = TASK_TOOLS.find((t) => t.slug === 'task_update')!;

type Result = Awaited<ReturnType<BuiltinToolDef['handler']>>;

function errorOf(res: Result): string {
  if (res.ok) throw new Error(`expected a failure, got ok with ${JSON.stringify(res.output)}`);
  return res.error;
}

function outputOf(res: Result): Record<string, unknown> {
  if (!res.ok) throw new Error(`expected success, got error: ${res.error}`);
  return res.output as Record<string, unknown>;
}

const taskRow = {
  id: ID,
  title: 'Renew passport',
  status: 'open',
  priority: 'normal',
  dueAt: null,
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createTask).mockResolvedValue(taskRow as never);
  vi.mocked(updateTask).mockResolvedValue(taskRow as never);
});

describe('task_create', () => {
  it('refuses a blank title WITHOUT calling the store', async () => {
    expect(errorOf(await create.handler({ title: '  ' }, ctx))).toMatch(/title/);
    expect(createTask).not.toHaveBeenCalled();
  });

  it('refuses a checklist item with no text, naming the fix, and writes nothing', async () => {
    const err = errorOf(
      await create.handler({ title: 'Plan', todos: [{ text: 'ok' }, { title: 'wrong key' }] }, ctx),
    );
    expect(err).toMatch(/todos\[1\]/);
    expect(err).toMatch(/text/);
    // A lenient parse would have stored ['ok'] and reported success.
    expect(createTask).not.toHaveBeenCalled();
  });

  it('creates under the owner with the coerced checklist and a null dueAt when omitted', async () => {
    const res = await create.handler(
      {
        title: ' Renew passport ',
        priority: 'high',
        tags: ['admin'],
        todos: [
          { text: 'Photos', done: true },
          { text: 'Form', done: 'yes' },
        ],
      },
      ctx,
    );

    expect(createTask).toHaveBeenCalledWith('o1', {
      title: 'Renew passport',
      body: undefined,
      status: undefined,
      priority: 'high',
      dueAt: null,
      tags: ['admin'],
      // `done` is only true for a literal true: 'yes' is not a tick.
      todos: [
        { id: undefined, text: 'Photos', done: true },
        { id: undefined, text: 'Form', done: false },
      ],
    });
    expect(outputOf(res)).toMatchObject({ id: ID, title: 'Renew passport' });
  });
});

describe('task_update', () => {
  it('refuses a blank id WITHOUT calling the store', async () => {
    expect(errorOf(await update.handler({ id: '', status: 'done' }, ctx))).toMatch(/id/i);
    expect(updateTask).not.toHaveBeenCalled();
  });

  it('reports a miss as a failure that names task_list', async () => {
    vi.mocked(updateTask).mockResolvedValue(null);
    const err = errorOf(await update.handler({ id: ID, status: 'done' }, ctx));
    expect(err).toMatch(/not found/i);
    expect(err).toMatch(/task_list/);
  });

  it("treats '' and [] as CLEARS but omission as unchanged", async () => {
    await update.handler({ id: ID, dueAt: '', tags: [], body: '' }, ctx);
    expect(updateTask).toHaveBeenCalledWith(
      'o1',
      ID,
      expect.objectContaining({ dueAt: null, tags: [], body: '' }),
    );

    vi.mocked(updateTask).mockClear();
    await update.handler({ id: ID, status: 'done' }, ctx);
    expect(updateTask).toHaveBeenCalledWith(
      'o1',
      ID,
      expect.objectContaining({
        status: 'done',
        dueAt: undefined,
        tags: undefined,
        body: undefined,
      }),
    );
  });

  it('archived:true stamps a server-side archivedAt; archived:false clears it', async () => {
    await update.handler({ id: ID, archived: true }, ctx);
    const patch = vi.mocked(updateTask).mock.calls[0]![2] as { archivedAt?: unknown };
    expect(typeof patch.archivedAt).toBe('string');
    expect(Number.isNaN(Date.parse(patch.archivedAt as string))).toBe(false);

    vi.mocked(updateTask).mockClear();
    await update.handler({ id: ID, archived: false }, ctx);
    expect(updateTask).toHaveBeenCalledWith(
      'o1',
      ID,
      expect.objectContaining({ archivedAt: null }),
    );
  });

  it('passes reopen:true to the store (which restores the old status); never anything else', async () => {
    await update.handler({ id: ID, reopen: true }, ctx);
    expect(updateTask).toHaveBeenCalledWith('o1', ID, expect.objectContaining({ reopen: true }));

    vi.mocked(updateTask).mockClear();
    await update.handler({ id: ID, reopen: 'yes' }, ctx);
    const patch = vi.mocked(updateTask).mock.calls[0]![2] as { reopen?: unknown };
    expect(patch.reopen).toBeUndefined();
  });
});

describe('task_update appendBody', () => {
  const patchOf = () => vi.mocked(updateTask).mock.calls[0]![2] as Record<string, unknown>;

  // No login acts in these calls (no actor is bound), so the name is the
  // system's: "Mantle". A login's own name is pinned on a real database
  // (task-append.db.test.ts).
  it('hands the text to the store with who and how, read from the call', async () => {
    const mcp = { ...ctx, caller: { entry: 'mcp', via: 'key' } } as ToolHandlerContext;
    await update.handler({ id: ID, appendBody: 'Tests pass.' }, mcp);
    expect(patchOf().appendBody).toEqual({ text: 'Tests pass.', by: 'Mantle (mcp-key)' });
    // The body is not sent: the store adds to what the row holds.
    expect(patchOf().body).toBeUndefined();
  });

  it('names the assistant on a turn', async () => {
    const turn = {
      ...ctx,
      caller: { entry: 'turn', via: 'turn' },
      agent: { slug: 'responder', depth: 1, delegateTo: [] },
    } as ToolHandlerContext;
    await update.handler({ id: ID, appendBody: 'Noted.' }, turn);
    expect(patchOf().appendBody).toEqual({ text: 'Noted.', by: 'Mantle (turn: responder)' });
  });

  it('takes no author from the arguments, and sends no append when none is asked', async () => {
    await update.handler({ id: ID, appendBody: 'Mine.', by: 'Somebody else' }, ctx);
    expect(patchOf().appendBody).toEqual({ text: 'Mine.', by: 'Mantle (tool)' });

    vi.mocked(updateTask).mockClear();
    await update.handler({ id: ID, status: 'done' }, ctx);
    expect('appendBody' in patchOf()).toBe(false);
  });

  it('holds the size of one append in the schema, and says a replace is a replace', () => {
    const props = (update.inputSchema as { properties: Record<string, Record<string, unknown>> })
      .properties;
    expect(props.appendBody).toMatchObject({ type: 'string', minLength: 1, maxLength: 10_000 });
    expect(String(props.body!.description)).toMatch(/REPLACES/);
    expect(update.description).toMatch(/`appendBody`/);
  });
});

describe('task comments', () => {
  it('are gone: no task tool reads or writes a comment thread', () => {
    const slugs = TASK_TOOLS.map((t) => t.slug);
    expect(slugs).not.toContain('task_comment_add');
    expect(slugs).not.toContain('task_comments_list');
    // Progress goes in the body instead.
    expect(update.description).toMatch(/no comments/);
  });
});
