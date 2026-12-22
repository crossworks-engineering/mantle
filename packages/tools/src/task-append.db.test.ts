/**
 * `appendBody` of task_update, on a real, migrated Postgres with the actor
 * check and the edit check on (a scratch database of its own), through the
 * one gate (dispatchTool) as a member's turn: two writers of one thread
 * never overwrite each other.
 *
 *  - two appends that both read the task before either wrote: both entries
 *    stay, after the body that was there (held apart by a row lock, so the
 *    order of the steps is the test's, not the clock's);
 *  - an append and an edit of another field close together keep each other;
 *  - many appends at once: every entry is there once;
 *  - rights are the task's own, as for any edit (no check of the append's
 *    own): a member with Write appends, a member with read only is refused,
 *    a task of another workspace is not found. Nothing is written on a
 *    refusal;
 *  - `body` with `appendBody` in one call is refused, and so is an empty
 *    text;
 *  - the entry names the acting login and how the call came in.
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test packages/tools/src/task-append.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import type { Tool } from '@mantle/db';
import type { TaskRow } from '@mantle/client-types';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

describe.skipIf(!URL)('task appendBody, both checks on', () => {
  type Ts = typeof import('@mantle/db/test-support');
  let ts: Ts;
  let scratch: Awaited<ReturnType<Ts['createMigratedScratchDatabase']>> | undefined;
  let m: typeof import('@mantle/db');
  let content: typeof import('@mantle/content');
  let tools: typeof import('./index');
  /** The superuser, on two connections: one holds a row, one looks. */
  let root: ReturnType<Ts['superuserClient']> | undefined;
  const owner = randomUUID();
  const member = randomUUID();
  const tag = `ta${member.slice(0, 6)}`;
  const ws = { team: '', other: '' };
  const task = { mine: '', race: '', mixed: '', many: '', empty: '', read: '', other: '' };
  const START = 'It breaks';

  const su = async <T>(q: ReturnType<typeof sql>): Promise<T[]> =>
    ts.superuserExec<T>(scratch!.url, q);
  const sys = <T>(fn: () => Promise<T>) => m.runAsSystem('test:task-append', fn) as Promise<T>;

  const taskUpdate = {
    slug: 'task_update',
    name: 'task_update',
    description: 'task_update',
    handler: { kind: 'builtin', ref: 'task_update' },
    inputSchema: { type: 'object', properties: {} },
    requiresConfirm: false,
    externalAccess: null,
  } as unknown as Tool;
  /** task_update as the member's turn, through the gate. */
  const update = (input: Record<string, unknown>) =>
    m.withTurnScope(
      { kind: 'user', loginId: member, ws: [ws.team], modWs: [] },
      () => tools.dispatchTool(taskUpdate, input, { ownerId: owner, caller: tools.turnCaller() }),
      { writes: true },
    );
  type Reply = Awaited<ReturnType<typeof update>>;
  const append = (id: string, text: string) => update({ id, appendBody: text });
  const rowOf = (res: Reply): TaskRow => {
    if (!res.ok) throw new Error(`refused: ${res.error}`);
    return res.output as TaskRow;
  };
  const codeOf = (res: Reply): string => (res.ok ? 'ok' : String((res as { code?: string }).code));
  const dataOf = async (id: string) => {
    const [row] = await su<{ data: Record<string, string> }>(
      sql`select data from nodes where id = ${id}`,
    );
    return row!.data;
  };
  const bodyOf = async (id: string) => (await dataOf(id)).body ?? '';

  /**
   * Run `writes` while another transaction holds the task's row: each one
   * reads the task, then waits at its UPDATE. Only when all of them wait is
   * the row let go, so every write read the body BEFORE any other wrote.
   */
  const whileRowHeld = async (id: string, writes: (() => Promise<Reply>)[]) => {
    let letGo!: () => void;
    const held = new Promise<void>((resolve) => (letGo = resolve));
    let holding!: () => void;
    const isHeld = new Promise<void>((resolve) => (holding = resolve));
    const lock = root!.begin(async (tx) => {
      await tx`select id from nodes where id = ${id} for update`;
      holding();
      await held;
    });
    await isHeld;
    const running = writes.map((w) => w());
    const deadline = Date.now() + 15_000;
    for (;;) {
      const [row] = (await root!`select count(*)::int as n from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'
          and query ilike '%update%nodes%'`) as unknown as { n: number }[];
      if ((row?.n ?? 0) >= writes.length) break;
      if (Date.now() > deadline) {
        letGo();
        await lock;
        await Promise.allSettled(running);
        throw new Error(`only ${row?.n ?? 0} of ${writes.length} writes reached the row lock`);
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    letGo();
    await lock;
    return Promise.all(running);
  };

  beforeAll(async () => {
    process.env.MANTLE_ACTOR_CHECK = 'on';
    process.env.MANTLE_TEST_EDIT_CHECK = 'on';
    ts = await import('@mantle/db/test-support');
    scratch = await ts.createMigratedScratchDatabase(URL!);
    process.env.DATABASE_URL = scratch.url;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    delete process.env.MANTLE_DETACHED_DEV;
    m = await import('@mantle/db');
    content = await import('@mantle/content');
    tools = await import('./index');
    root = ts.superuserClient(scratch.url, 2);
    await su(sql`insert into auth.users (id, email, password_hash, is_owner, role, display_name) values
      (${owner}, ${`${tag}-o@example.invalid`}, 'x', true, 'admin', 'Owner'),
      (${member}, ${`${tag}-m@example.invalid`}, 'x', false, 'member', 'Sam')`);
    await su(sql`insert into spaces (id, kind, login_id) values (${owner}, 'brain', ${owner})
      on conflict (id) do nothing`);
    await ts.runWorkspacesSwitch();
    for (const key of ['team', 'other'] as const) {
      const [row] = await su<{ id: string }>(sql`
        insert into workspaces (owner_id, name) values (${owner}, ${`${tag} ${key}`})
        returning id::text as id`);
      ws[key] = row!.id;
    }
    await su(sql`delete from workspace_users where login_id = ${member}`);
    await su(sql`insert into workspace_users (workspace_id, login_id, moderator)
                values (${ws.team}, ${member}, false)`);
    for (const key of Object.keys(task) as (keyof typeof task)[]) {
      const made = await sys(() =>
        content.createTask(owner, { title: `${tag} ${key}`, body: key === 'empty' ? '' : START }),
      );
      task[key] = made.id;
      // Its home: the member's workspace with Write, with read only (`read`),
      // or a workspace the member is not in (`other`).
      await sys(() =>
        m.withHeads([made.id], 'update', async (tx) => {
          await tx.execute(sql`delete from item_grants where node_id = ${made.id}`);
          await tx.execute(sql`insert into item_grants (node_id, workspace_id, write, is_home)
            values (${made.id}, ${key === 'other' ? ws.other : ws.team}, ${key !== 'read'}, true)`);
        }),
      );
    }
  }, 240_000);

  afterEach(() => {
    // A refused write is this file's subject: its note is not a miss.
    m.takeActorMisses();
  });

  afterAll(async () => {
    process.env.MANTLE_ACTOR_CHECK = 'warn';
    await root?.end();
    await m?.closeDb();
    await scratch?.drop();
  });

  it('adds one stamped entry to the end; the body before it stays', async () => {
    // Who and how are the call's: the member's name, a turn.
    const row = rowOf(await append(task.mine, '  Tests pass on the branch.  '));
    expect(row.body).toMatch(
      /^It breaks\n\n\[\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\] Sam \(turn\):\nTests pass on the branch\.$/,
    );
    expect(await bodyOf(task.mine)).toBe(row.body);
    // An empty body takes the entry with nothing before it.
    const first = rowOf(await append(task.empty, 'First.'));
    expect(first.body).toMatch(/^\[[^\]]+\] Sam \(turn\):\nFirst\.$/);
  });

  it('two appends that both read before either wrote: both stay', async () => {
    const done = await whileRowHeld(task.race, [
      () => append(task.race, 'Reply of the first side.'),
      () => append(task.race, 'Reply of the second side.'),
    ]);
    expect(done.map(codeOf)).toEqual(['ok', 'ok']);
    const body = await bodyOf(task.race);
    expect(body.startsWith(`${START}\n\n[`)).toBe(true);
    expect(body).toContain('Sam (turn):\nReply of the first side.');
    expect(body).toContain('Sam (turn):\nReply of the second side.');
    expect(body.match(/^\[/gm)).toHaveLength(2);
  });

  it('an append and an edit of another field close together keep each other', async () => {
    const done = await whileRowHeld(task.mixed, [
      () => append(task.mixed, 'Done on my side.'),
      () => update({ id: task.mixed, status: 'done', priority: 'high' }),
    ]);
    expect(done.map(codeOf)).toEqual(['ok', 'ok']);
    const data = await dataOf(task.mixed);
    expect(data.status).toBe('done');
    expect(data.priority).toBe('high');
    expect(data.status_before_done).toBe('open');
    expect(data.body).toContain('Done on my side.');
    expect(data.body!.startsWith(START)).toBe(true);
  });

  it('many appends at once: every entry is there once', async () => {
    const texts = Array.from({ length: 12 }, (_, i) => `Entry number ${i + 1}.`);
    const done = await Promise.all(texts.map((text) => append(task.many, text)));
    expect(done.map(codeOf)).toEqual(texts.map(() => 'ok'));
    const body = await bodyOf(task.many);
    expect(body.startsWith(START)).toBe(true);
    for (const text of texts) expect(body.split(text)).toHaveLength(2);
    expect(body.match(/^\[/gm)).toHaveLength(texts.length);
  });

  it("rights are the task's own: read only is refused, another workspace is not found", async () => {
    const readOnly = await append(task.read, 'Not mine to write.');
    expect(codeOf(readOnly)).toBe('forbidden');
    expect(readOnly.ok ? '' : readOnly.error).toMatch(/cannot change this item/);
    expect(await bodyOf(task.read)).toBe(START);
    // A plain edit of the same task has the same answer: no rule of the
    // append's own.
    expect(codeOf(await update({ id: task.read, status: 'done' }))).toBe(codeOf(readOnly));
    const elsewhere = await append(task.other, 'Not mine to read.');
    expect(elsewhere.ok ? '' : elsewhere.error).toMatch(/not found/);
    expect(await bodyOf(task.other)).toBe(START);
    // The same member with Write appends, as it edits the task by hand.
    expect(codeOf(await append(task.mine, 'Again.'))).toBe('ok');
  });

  it('`body` with `appendBody` is refused, and so is an empty text; nothing is written', async () => {
    const before = await bodyOf(task.mine);
    const both = await update({ id: task.mine, body: 'All new', appendBody: 'And more' });
    expect(codeOf(both)).toBe('bad_input');
    expect(both.ok ? '' : both.error).toMatch(/`body`.*or `appendBody`.*not both/);
    expect(codeOf(await append(task.mine, '   '))).toBe('bad_input');
    expect(await bodyOf(task.mine)).toBe(before);
  });

  it('a replace of the body still replaces all of it', async () => {
    expect(rowOf(await update({ id: task.mine, body: 'All new' })).body).toBe('All new');
    expect(rowOf(await update({ id: task.mine, body: '' })).body).toBe('');
  });
});
