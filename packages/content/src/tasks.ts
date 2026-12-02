/**
 * Tasks surface. A task is a `nodes` row with type='task':
 *
 *   nodes.title       short imperative
 *   nodes.data.body   freeform notes (extractor reads this)
 *   nodes.data.status 'open' | 'in_progress' | 'blocked' | 'done'
 *   nodes.data.priority 'low' | 'normal' | 'high'
 *   nodes.data.due_at ISO timestamp (optional)
 *   nodes.data.todos  checklist items [{id, text, done}] (optional)
 *   nodes.data.rank   fractional board-order key (optional; see rank.ts)
 *   nodes.data.status_before_done  the status a done task had before it was
 *                     marked done (optional; reopen restores it)
 *
 * Under the `tasks` ltree root. Lazy-created on first write. The
 * extractor's special case in server/api/src/agent/extractor.ts:readNodeBodyRaw
 * surfaces status + priority + due_at + todos into the body it summarises.
 * Tasks have no comments (user-to-user talk goes to the forum; progress
 * goes in the task body). `commentCount` stays on the row, always 0, so an
 * older UI still renders.
 *
 * An edit writes only the keys it names, on the row as the statement finds
 * it (updateTask). So two edits close together keep each other's work, and
 * `appendBody` adds to the end of the body without a read of it first: two
 * writers of one thread never overwrite each other.
 */
import { and, desc, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import {
  TEAM_REQUEST_SOURCE,
  db,
  nodes,
  changedFields,
  markContentChanged,
  type Node,
  withDeadlockRetry,
  withNodeDeleteHeads,
  withNodeInsertHeads,
  nodeReadByWorkspace,
} from '@mantle/db';
import type { TaskRow, TaskStatus, TaskPriority, TaskTodo } from '@mantle/client-types';
import { InputError } from '@mantle/std';
import { isValidRank } from './rank';
import { TASK_STATUSES, statusBeforeDoneOf } from './task-status';
import { asKindRootRepair } from './kind-root';
import { dedupeTags } from './tags';
import { deleteTaskFiles } from './task-files';
import { submissionOf } from './task-submission-shape';
export type { TaskRow, TaskStatus, TaskPriority, TaskTodo };

// ltree root label for the Tasks branch. Existing brains were re-pathed to it by
// migration 0108; queries filter by `type='task'` (below),
// so this label is purely organizational.
export const TASKS_ROOT_LABEL = 'tasks';
// The status vocabulary lives in task-status.ts (no database import) so the
// item tree can share it. `satisfies` pins the priorities to the wire union.
export { TASK_STATUSES, statusBeforeDoneOf };
export const TASK_PRIORITIES = ['low', 'normal', 'high'] as const satisfies readonly TaskPriority[];

export const TASK_TODOS_MAX = 100;
export const TASK_TODO_TEXT_MAX = 500;

/** NOTIFY channel raised by the migration-0148 triggers on task UPDATE/DELETE
 *  (payload: owner id). Fills the two gaps node_ingested leaves: deletes and
 *  rank/tags-only edits. Consumed by server/web/lib/realtime.ts only. */
export const TASKS_CHANGED_CHANNEL = 'tasks_changed';

/** Coerce a stored `data.todos` value (or caller input) to clean items.
 *  Assigns ids to items that lack one so client edits can key on them. */
export function sanitizeTodos(value: unknown): TaskTodo[] {
  if (!Array.isArray(value)) return [];
  const out: TaskTodo[] = [];
  for (const raw of value) {
    if (typeof raw !== 'object' || raw === null) continue;
    const item = raw as Record<string, unknown>;
    const text = typeof item.text === 'string' ? item.text.trim().slice(0, TASK_TODO_TEXT_MAX) : '';
    if (!text) continue;
    out.push({
      id: typeof item.id === 'string' && item.id ? item.id : crypto.randomUUID(),
      text,
      done: item.done === true,
    });
    if (out.length >= TASK_TODOS_MAX) break;
  }
  return out;
}

function rowOf(n: Node): TaskRow {
  const d = (n.data ?? {}) as Record<string, unknown>;
  const status =
    typeof d.status === 'string' && (TASK_STATUSES as readonly string[]).includes(d.status)
      ? (d.status as TaskStatus)
      : 'open';
  const priority =
    typeof d.priority === 'string' && (TASK_PRIORITIES as readonly string[]).includes(d.priority)
      ? (d.priority as TaskPriority)
      : 'normal';
  const submission = submissionOf(d);
  return {
    id: n.id,
    title: n.title,
    body: typeof d.body === 'string' ? d.body : '',
    status,
    priority,
    dueAt: typeof d.due_at === 'string' ? d.due_at : null,
    tags: n.tags ?? [],
    todos: sanitizeTodos(d.todos),
    rank: isValidRank(d.rank) ? d.rank : null,
    commentCount: 0,
    summary: typeof d.summary === 'string' ? d.summary : null,
    archivedAt: typeof d.archived_at === 'string' ? d.archived_at : null,
    statusBeforeDone: status === 'done' ? statusBeforeDoneOf(d) : null,
    ...(submission ? { submission } : {}),
    createdAt: n.createdAt.toISOString(),
    updatedAt: n.updatedAt.toISOString(),
  };
}

/** The kind's root folder, made as system(repair:kind-root) (kind-root.ts). */
async function ensureRoot(ownerId: string): Promise<void> {
  await asKindRootRepair(() => ensureRootNow(ownerId));
}

async function ensureRootNow(ownerId: string): Promise<void> {
  await withDeadlockRetry(() =>
    withNodeInsertHeads(ownerId, [{ type: 'branch', path: TASKS_ROOT_LABEL }], (tx) =>
      tx
        .insert(nodes)
        .values({
          ownerId,
          type: 'branch',
          title: 'Tasks',
          slug: TASKS_ROOT_LABEL,
          path: TASKS_ROOT_LABEL,
          data: { description: 'Tasks.' },
        })
        .onConflictDoNothing({
          target: [nodes.ownerId, nodes.path],
          where: sql`${nodes.type} = 'branch'`,
        }),
    ),
  );
}

/** `active` = every not-done status — the natural default view now that the
 *  lifecycle has four states ('open' alone would hide in_progress/blocked). */
export type TaskStatusFilter = TaskStatus | 'all' | 'active';

type ListTasksOpts = {
  query?: string;
  status?: TaskStatusFilter;
  priority?: TaskPriority | 'all';
  tag?: string;
  /**
   * Archived tasks are excluded by default — omit this and you get live work,
   * which is what every existing caller already means. `'only'` is the archive
   * view; `'all'` is for exports and integrity checks.
   */
  archived?: 'exclude' | 'only' | 'all';
  /** Only the items this workspace reads (`?ws=`, a checked id). */
  ws?: string;
};

/** Shared WHERE conditions for task list/count queries. */
function taskConds(ownerId: string, opts: ListTasksOpts) {
  const conds = [eq(nodes.ownerId, ownerId), eq(nodes.type, 'task')];
  if (opts.ws) conds.push(nodeReadByWorkspace(opts.ws));
  if (opts.query?.trim()) {
    const q = `%${opts.query.trim()}%`;
    const c = or(
      ilike(nodes.title, q),
      sql`${nodes.data}->>'body' ilike ${q}`,
      sql`${nodes.data}->>'summary' ilike ${q}`,
    );
    if (c) conds.push(c);
  }
  if (opts.status === 'active') {
    conds.push(sql`coalesce(${nodes.data}->>'status', 'open') <> 'done'`);
  } else if (opts.status && opts.status !== 'all') {
    conds.push(sql`coalesce(${nodes.data}->>'status', 'open') = ${opts.status}`);
  }
  if (opts.priority && opts.priority !== 'all') {
    conds.push(sql`coalesce(${nodes.data}->>'priority', 'normal') = ${opts.priority}`);
  }
  // Archived tasks are hidden EVERYWHERE unless asked for. This is the single
  // door — every list, count and tool goes through `taskConds`, so a caller
  // cannot forget it. Without a default like this an archive is just a label,
  // and the board still pays to fetch a thousand finished tasks.
  if (opts.archived === 'only') {
    conds.push(sql`${nodes.data}->>'archived_at' is not null`);
  } else if (opts.archived !== 'all') {
    conds.push(sql`${nodes.data}->>'archived_at' is null`);
  }
  if (opts.tag) conds.push(sql`${opts.tag} = ANY(${nodes.tags})`);
  return conds;
}

export async function listTasks(
  ownerId: string,
  opts: ListTasksOpts & { limit?: number; offset?: number } = {},
): Promise<TaskRow[]> {
  // Sort by status (done last), then board rank, then due_at nulls last, then
  // updated_at desc. Rank precedes due date so a hand-ordered board keeps its
  // order in the list too; unranked tasks (rank null) keep the old behavior.
  const rows = await db
    .select({ node: nodes })
    .from(nodes)
    .where(and(...taskConds(ownerId, opts)))
    .orderBy(
      // Direction must precede the null-ordering: `<expr> asc nulls last`.
      // Don't wrap in asc()/desc() — they append the direction AFTER the
      // expression, producing the invalid `<expr> nulls last asc`.
      sql`coalesce(${nodes.data}->>'status', 'open') = 'done' asc`,
      sql`${nodes.data}->>'rank' asc nulls last`,
      sql`mantle_iso_to_ts(${nodes.data}->>'due_at') asc nulls last`,
      desc(nodes.updatedAt),
    )
    .limit(opts.limit ?? 500)
    .offset(opts.offset ?? 0);
  return rows.map((r) => rowOf(r.node));
}

/** Total tasks matching the same filters as `listTasks` (drives pagination). */
export async function countTasks(ownerId: string, opts: ListTasksOpts = {}): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(nodes)
    .where(and(...taskConds(ownerId, opts)));
  return row?.n ?? 0;
}

export async function getTask(ownerId: string, id: string): Promise<TaskRow | null> {
  const [row] = await db
    .select({ node: nodes })
    .from(nodes)
    .where(and(eq(nodes.id, id), eq(nodes.ownerId, ownerId), eq(nodes.type, 'task')))
    .limit(1);
  return row ? rowOf(row.node) : null;
}

/** Caller-supplied checklist item — `id` optional (server assigns). */
export type TaskTodoInput = { id?: string; text: string; done?: boolean };

export type CreateTaskInput = {
  title: string;
  body?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  dueAt?: string | null;
  tags?: string[];
  /** Full checklist (replaces any existing list on update). */
  todos?: TaskTodoInput[];
  /** Board-order key; null clears it. Must match rank.ts's RANK_RE. */
  rank?: string | null;
  /** Extra `data` keys merged UNDER the canonical fields (canonical keys
   *  always win). Used by system callers that must stamp provenance the
   *  model can't forge — e.g. team_request_create's `teamRequest` block. */
  extraData?: Record<string, unknown>;
};

export async function createTask(ownerId: string, input: CreateTaskInput): Promise<TaskRow> {
  await ensureRoot(ownerId);
  const data: Record<string, unknown> = {
    ...(input.extraData ?? {}),
    body: input.body ?? '',
    status: input.status ?? 'open',
    priority: input.priority ?? 'normal',
    ...(input.dueAt ? { due_at: input.dueAt } : {}),
    ...(input.todos?.length ? { todos: sanitizeTodos(input.todos) } : {}),
    ...(isValidRank(input.rank) ? { rank: input.rank } : {}),
  };
  const [row] = await withDeadlockRetry(() =>
    withNodeInsertHeads(ownerId, [{ type: 'task', path: TASKS_ROOT_LABEL }], (tx) =>
      tx
        .insert(nodes)
        .values({
          ownerId,
          type: 'task',
          title: input.title.trim().slice(0, 200) || 'Untitled task',
          path: TASKS_ROOT_LABEL,
          data,
          tags: dedupeTags(input.tags ?? []),
        })
        .returning(),
    ),
  );
  if (!row) throw new Error('createTask: insert returned no row');
  return rowOf(row);
}

export type UpdateTaskInput = Partial<CreateTaskInput> & {
  /**
   * ISO timestamp to archive, `null` to restore. Archiving is METADATA: it
   * deliberately does not appear in `contentChanged` below, so it never clears
   * the summary or the embedding and never queues an extractor pass. Filing a
   * thousand finished tasks away must not cost a thousand LLM calls.
   */
  archivedAt?: string | null;
  /**
   * Take a done task back to the status it had before it was marked done
   * (`open` when the brain does not know it). An explicit `status` in the
   * same input wins, and a task that is not done is left as it is. The brain
   * keeps the old status, not the client, so a reopen after a reload, from
   * the board, an agent or the phone restores it the same way.
   */
  reopen?: boolean;
  /**
   * Text added to the END of the body, as one entry with a server stamp:
   * the time, then `by` (who wrote it and how it connected, which the
   * caller reads from the call, never from a model's arguments). The
   * statement adds it to the body the row holds at that moment, so two
   * appends close together both stay. Never with `body` in one edit
   * (InputError): a replace and an append of the same text have no order.
   */
  appendBody?: { text: string; by: string };
};

/** The most text one append takes (the tool's schema holds it): a longer
 *  text goes in two calls, nothing is cut. */
export const TASK_APPEND_MAX = 10_000;

/** One appended entry: `[time] who (how):`, then the text. The time is to
 *  the second, UTC. */
function bodyEntry(text: string, by: string, at: Date = new Date()): string {
  const stamp = at.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const who = by.replace(/\s+/g, ' ').trim().slice(0, 200) || 'Mantle';
  return `[${stamp}] ${who}:\n${text.trim()}`;
}

/** What separates two entries, and the body from its first entry. */
const ENTRY_GAP = '\n\n';

export async function updateTask(
  ownerId: string,
  id: string,
  input: UpdateTaskInput,
): Promise<TaskRow | null> {
  const [found] = await db
    .select({ node: nodes })
    .from(nodes)
    .where(and(eq(nodes.id, id), eq(nodes.ownerId, ownerId), eq(nodes.type, 'task')))
    .limit(1);
  if (!found) return null;
  const node = found.node;
  const oldData = (node.data ?? {}) as Record<string, unknown>;
  const append = input.appendBody;
  if (append && input.body !== undefined) {
    throw new InputError(
      'send `body` (replaces the whole body) or `appendBody` (adds to its end), not both in one call',
    );
  }
  if (append && !append.text.trim()) throw new InputError('`appendBody` has no text');
  const entry = append ? bodyEntry(append.text, append.by) : null;
  // The edit as a patch: the keys it sets and the keys it removes. The
  // statement applies it to the row's data as it is THEN, so a key this
  // edit does not name keeps what another edit wrote after the read above
  // (the submission block, which is the system's, with them).
  const set: Record<string, unknown> = {};
  const drop: string[] = [];
  if (input.body !== undefined) set.body = input.body;
  const oldStatus = typeof oldData.status === 'string' ? oldData.status : 'open';
  let status = input.status;
  if (status === undefined && input.reopen && oldStatus === 'done') {
    status = statusBeforeDoneOf(oldData) ?? 'open';
  }
  if (status !== undefined) {
    set.status = status;
    // Remember where a task came from when it moves INTO done; forget it when
    // it leaves. Done to done keeps what was remembered.
    if (status === 'done' && oldStatus !== 'done') set.status_before_done = oldStatus;
    else if (status !== 'done') drop.push('status_before_done');
  }
  if (input.priority !== undefined) set.priority = input.priority;
  if (input.archivedAt !== undefined) {
    if (input.archivedAt) set.archived_at = input.archivedAt;
    else drop.push('archived_at');
  }
  if (input.dueAt !== undefined) {
    if (input.dueAt) set.due_at = input.dueAt;
    else drop.push('due_at');
  }
  if (input.todos !== undefined) {
    const todos = sanitizeTodos(input.todos);
    if (todos.length) set.todos = todos;
    else drop.push('todos');
  }
  if (input.rank !== undefined) {
    if (isValidRank(input.rank)) set.rank = input.rank;
    else drop.push('rank');
  }
  // Title/body/priority/due/status/todos all matter for the summary (the
  // kind registry's `indexed`): each is compared by VALUE, never by
  // presence. A board drag PATCHes {status, rank} with the status usually
  // unchanged, and a presence test would queue a model pass per drag. Rank
  // and tags never re-index (cost safety); the tasks_changed trigger still
  // repaints other tabs.
  const newTitle =
    input.title !== undefined ? input.title.trim().slice(0, 200) || 'Untitled task' : node.title;
  // A team request a member filed is extract-exempt until an admin acts on
  // it (extract-exempt.ts). This IS the admin acting: every caller
  // of updateTask is an owner path (the task routes and tools). Stamp it and
  // announce it once, as an ordinary task's insert is announced.
  const becameReviewed = oldData.source === TEAM_REQUEST_SOURCE && !oldData.reviewed_at;
  if (becameReviewed) set.reviewed_at = new Date().toISOString();
  const newData: Record<string, unknown> = { ...oldData, ...set };
  for (const key of drop) delete newData[key];
  const oldBody = typeof oldData.body === 'string' ? oldData.body : '';
  const changed = changedFields({
    title: [node.title, newTitle],
    // An append always changes the body, whatever the row holds by then.
    body: [oldBody, entry ? oldBody + ENTRY_GAP + entry : (newData.body ?? '')],
    status: [oldStatus, status ?? oldStatus],
    priority: [oldData.priority ?? 'normal', newData.priority ?? 'normal'],
    due_at: [oldData.due_at, newData.due_at],
    todos: [oldData.todos, newData.todos],
    reviewed: [false, becameReviewed],
  });
  let data: SQL = sql`${nodes.data}`;
  for (const key of drop) data = sql`${data} - ${key}::text`;
  data = sql`(${data}) || ${JSON.stringify(set)}::jsonb`;
  if (entry) {
    // The body the row holds now, then the entry: the row lock of this
    // UPDATE orders two appends, and the second reads the first's body.
    data = sql`${data} || jsonb_build_object('body', concat_ws(${ENTRY_GAP}::text, nullif(${nodes.data} ->> 'body', ''), ${entry}::text))`;
  }
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(nodes)
      .set({
        ...(input.title !== undefined ? { title: newTitle } : {}),
        ...(input.tags !== undefined ? { tags: dedupeTags(input.tags) } : {}),
        data,
        updatedAt: new Date(),
      })
      .where(eq(nodes.id, id))
      .returning();
    if (!row) return row;
    return (await markContentChanged(tx, { id, type: 'task' }, changed)) ?? row;
  });
  if (!updated) throw new Error('updateTask: update returned no row');
  return rowOf(updated);
}

export async function deleteTask(ownerId: string, id: string): Promise<boolean> {
  const [row] = await db
    .select({ id: nodes.id })
    .from(nodes)
    .where(and(eq(nodes.id, id), eq(nodes.ownerId, ownerId), eq(nodes.type, 'task')))
    .limit(1);
  if (!row) return false;
  // The task's files go with it (files on tasks: the delete dialog names
  // the count). Before the row, so a failure leaves the task, never loose
  // files with no task. The step asks manage of the task, the delete's own
  // right.
  await deleteTaskFiles(ownerId, id);
  await withDeadlockRetry(() =>
    withNodeDeleteHeads([id], (tx) => tx.delete(nodes).where(eq(nodes.id, id))),
  );
  return true;
}
