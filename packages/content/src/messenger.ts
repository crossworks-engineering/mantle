/**
 * The messenger: direct chats and groups between the logins of one brain.
 *
 * One function per action, each one transaction. The rules that hold for
 * every function:
 *
 *  - Writes run on the system pool (ACCESS_MATRIX writer 'system'), each
 *    checking the actor's participant row in the same transaction. A send
 *    locks the conversation row (SELECT FOR UPDATE), takes last_seq + 1 and
 *    writes last_seq, last_message_at and last_preview with the message, so
 *    writers to one conversation serialise and seq has no gap and no
 *    duplicate.
 *  - Reads of the messenger tables run on `db`, which is the login's scope
 *    inside a request or an MCP call: row security keys every row on the
 *    participant row (mantle_messenger_seq_cap, migration 0335). Each read
 *    also names the login in its own WHERE, so a read that ever ran outside
 *    a scope still answers only the login's rows. Names, presence and agents
 *    are read on the system pool for ids that read returned.
 *  - Not a participant reads as "not found", never "forbidden": a chat's
 *    existence is not told to an outsider. There is no Admin exception.
 *  - Nothing here starts LLM work: a mention is stored and enqueues
 *    nothing, and no trigger spends.
 *  - Every write takes the login's budget here (takeBudget), where the
 *    routes and the MCP tools meet: one bucket per login, whichever path
 *    the call came by.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, isNull, lt, lte, sql, type SQL } from 'drizzle-orm';
import { SWITCHBOARD_SWITCH, editionFeature, envNum } from '@mantle/config';
import {
  advisoryXactLock,
  conflictOnUnique,
  currentWorkspaceScope,
  db,
  loginPresence,
  messengerAttachments,
  messengerCallParticipants,
  messengerConversations,
  messengerFavourites,
  messengerMessages,
  messengerParticipants,
  messengerReactions,
  systemDb,
  type MessengerAuthorKind,
  type MessengerDelivery,
  type MessengerEventJson,
  type MessengerRemoteJson,
} from '@mantle/db';
import { ConflictError, InputError, defineDomainError, errorMessage, isUuid } from '@mantle/std';
import { log } from '@mantle/tracing';
import { callsServiceOn, livekitClient, loginIdentity } from './livekit';
import {
  PEOPLE_ONLINE_MS,
  agentFaces,
  escapeLike,
  loginFaces,
  loginIsAdmin,
  loginVisibleTo,
  peopleVisibleTo,
  roomPeopleSql,
  type PersonAvatarView,
} from './people';
import { APP_TINTS, LUCIDE_ICON_PREFIX, isAppTint } from '@mantle/client-types/app-nav';
import {
  MESSENGER_HANDLE_RESERVED,
  MESSENGER_HANDLES_PER_MESSAGE,
  MESSENGER_INTAKE_ANSWER_MAX,
  MESSENGER_INTAKE_FORMS,
  intakeText,
  normalizeHandle,
  isMessengerIntakeKind,
  type MessengerIntakeKind,
} from '@mantle/client-types/messenger-intake';
import { APP_VERSION } from '@mantle/client-types/version';
import { TASK_FILE_MAX_BYTES, TASK_FILES_MAX } from '@mantle/client-types/task-files';
import { projectAppIcon } from '@mantle/content-core/app-nav';
import { workspaceAssistants } from './team-assistant';
import { SUBMISSION_NOTE_MAX } from '@mantle/client-types/task-submissions';
import {
  checkDeskSite,
  deskEntries,
  deskLabel,
  deskOfHandle,
  deskStatusOf,
  deskTask,
  itDesksOn,
  undoDeskTask,
  type DeskKind,
} from './messenger-desks';
import { replyToSubmission } from './submissions';

export { deskLabel } from './messenger-desks';

// ── Limits ───────────────────────────────────────────────────────────────────

const logger = log('messenger');

export const MESSENGER_BODY_MAX = 8000;
export const MESSENGER_PARTICIPANTS_MAX = 200;
export const MESSENGER_TITLE_MAX = 200;
/** A group's info (0343): what it is for and its rules. */
export const MESSENGER_INFO_MAX = 2000;
export const MESSENGER_PAGE_DEFAULT = 20;
export const MESSENGER_PAGE_MAX = 100;
export const MESSENGER_PREVIEW_CHARS = 140;
export const MESSENGER_CLIENT_MSG_MAX = 100;
export const MESSENGER_EMOJI_MAX = 32;
/** "Online": active within this long (the people module's). */
export const MESSENGER_ONLINE_MS = PEOPLE_ONLINE_MS;
/** Roles that hold a back-and-forth chat (mirrors listAssistantAgents). */
const CHATTABLE_ROLES = ['assistant', 'responder', 'custom'] as const;

/** A login's budget a minute: sends, and every other
 *  write (a create, a read cursor, an edit, membership, pins). The routes'
 *  gate takes its own limits as well (server/web/lib/route-limits.ts,
 *  the same numbers); this one is the bucket an MCP call and a route
 *  share. */
export const MESSENGER_SENDS_PER_MIN = 60;
export const MESSENGER_WRITES_PER_MIN = 120;
const BUDGET_WINDOW_MS = 60_000;

// ── Errors ───────────────────────────────────────────────────────────────────

/** No such conversation or message for this login: also what a
 *  non-participant hears, so an outsider learns nothing. */
export class MessengerNotFoundError extends Error {
  constructor(message = 'Conversation not found (or you are not in it).') {
    super(message);
    this.name = 'MessengerNotFoundError';
  }
}
defineDomainError(MessengerNotFoundError, {
  reason: 'no such conversation or message for this login (an outsider hears the same)',
  status: 404,
});

/** A participant asked for what the chat does not allow it (a non-admin renames
 *  a group, someone edits another's message). */
export class MessengerRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MessengerRefusedError';
  }
}
defineDomainError(MessengerRefusedError, {
  reason: 'a participant asked for what the chat does not allow it; the message says which',
  status: 403,
});

/** A login spent its messenger budget for this minute (sends or writes). */
export class MessengerRateLimitedError extends Error {
  constructor(readonly retryAfterSec: number) {
    super(`Too many messenger writes from this login. Try again in ${retryAfterSec} s.`);
    this.name = 'MessengerRateLimitedError';
  }
}
defineDomainError(MessengerRateLimitedError, {
  reason: 'a login spent its messenger budget for the minute; the message says when to try again',
  status: 429,
});

// ── The budget ───────────────────────────────────────────────────────────────

type BudgetKind = 'send' | 'write';
/** A fixed window per login and kind, in this process (as the routes' own
 *  limiter, server/web/lib/rate-limit.ts). Its keys are login ids, so the
 *  map is bounded by the logins of the brain. */
const budgets = new Map<string, { count: number; start: number }>();
/** The e2e stack's factor (MANTLE_RATE_LIMIT_SCALE), as the routes'. */
const BUDGET_SCALE = envNum('MANTLE_RATE_LIMIT_SCALE');

export function takeBudget(actor: MessengerActor, kind: BudgetKind): void {
  const max = (kind === 'send' ? MESSENGER_SENDS_PER_MIN : MESSENGER_WRITES_PER_MIN) * BUDGET_SCALE;
  const key = `${kind}:${actor.loginId.toLowerCase()}`;
  const now = Date.now();
  let b = budgets.get(key);
  if (!b || now - b.start >= BUDGET_WINDOW_MS) {
    if (budgets.size >= 10_000) {
      for (const [k, v] of budgets) if (now - v.start >= BUDGET_WINDOW_MS) budgets.delete(k);
    }
    b = { count: 0, start: now };
    budgets.set(key, b);
  }
  b.count += 1;
  if (b.count > max) {
    throw new MessengerRateLimitedError(
      Math.max(1, Math.ceil((b.start + BUDGET_WINDOW_MS - now) / 1000)),
    );
  }
}

/** Tests only: start every login's budget again. */
export function resetMessengerBudgetsForTests(): void {
  budgets.clear();
}

// ── Types ────────────────────────────────────────────────────────────────────

/** Who acts: the login, in the brain `ownerId`, and the credential the
 *  call came through (an MCP connection, an API key, a peer), if any. */
export type MessengerActor = {
  ownerId: string;
  loginId: string;
  via?: MessengerVia | null;
};

/** How a message was sent: `label` is shown, `ref` names the credential
 *  (oauth:<client id>, key:<key id>, peer:<peer id>). */
export type MessengerVia = { label: string | null; ref: string };

/** A login or an agent of the chat; or a handle (0394): a group on this
 *  box, `id` its conversation id; the send fills `handle` and `seq` (the
 *  copy line it wrote in that group). */
export type MessengerMention =
  | { kind: 'login' | 'agent'; id: string }
  | { kind: 'handle'; id: string; handle?: string; seq?: number }
  /** An IT desk (fleet chat M3): `id` its kind; `taskId` the Send to IT
   *  task the send made; `status` filled on read. */
  | {
      kind: 'desk';
      id: MessengerIntakeKind;
      taskId?: string;
      status?: 'sent' | 'received' | 'answered';
    };

/** The avatar a login chose in Appearance (its seed and builder parts) or
 *  an agent's, drawn in the brain's one style; the shape GET /api/shell
 *  gives for the caller's own. */
export type MessengerAvatarView = PersonAvatarView;

export type MessengerParticipantView = {
  /** `remote`: a person on another box of the company (the Switchboard,
   *  docs/switchboard.md); `id` is `<box>/<login>`, `site` the box's name. */
  kind: 'login' | 'agent' | 'remote';
  id: string;
  name: string;
  site?: string;
  admin: boolean;
  leftAt: string | null;
  /** null: the client draws initials. */
  avatar?: MessengerAvatarView | null;
  /** A login's uploaded photo (GET /api/messenger/photo/:loginId?v=); null
   *  when it has none. Logins only. */
  photoVersion?: string | null;
  /** Who a login is to the team (its card's description); null when none
   *  is set. Logins only, and on one conversation's view only: a list row
   *  leaves it out. */
  description?: string | null;
};

export type MessengerPreviewView = {
  authorName: string | null;
  text: string;
  authorKind: MessengerAuthorKind;
};

export type MessengerConversationView = {
  id: string;
  kind: 'direct' | 'group';
  title: string | null;
  /** A group's icon (an emoji) and colour (an app tint key); null for a
   *  direct chat and a group that has none (0341). */
  icon?: string | null;
  color?: string | null;
  /** A group's info (0343): plain text its admins wrote, shown and never
   *  run; null for a direct chat and a group that has none. */
  info: string | null;
  /** A group's handle and intake form (0394); null for a direct chat and
   *  a group without one. */
  handle: string | null;
  intake: MessengerIntakeKind | null;
  /** The box's Announcements group (0395): read-only, only the Control
   *  Center posts. False on every other chat. */
  announcements: boolean;
  createdBy: string | null;
  createdAt: string;
  archivedAt: string | null;
  lastSeq: number;
  lastMessageAt: string | null;
  workspaceId: string | null;
  agentId: string | null;
  participants: MessengerParticipantView[];
  me: {
    admin: boolean;
    lastReadSeq: number;
    clearedBeforeSeq: number;
    muted: boolean;
    leftSeq: number | null;
  };
};

export type MessengerMessageView = {
  id: string;
  conversationId: string;
  seq: number;
  authorKind: MessengerAuthorKind;
  authorId: string | null;
  authorName: string | null;
  via: string | null;
  body: string;
  attachments: string[];
  /** The line's files (fleet chat, section 8), in the order sent: what the
   *  reader may open (GET /api/messenger/attachments/:id). */
  files: MessengerAttachmentView[];
  mentions: MessengerMention[];
  replyToSeq: number | null;
  clientMsgId: string | null;
  status: 'complete' | 'pending' | 'failed';
  /** What a system line marks (a call, 0342); null on every other row. */
  event: MessengerEventJson | null;
  /** My line in a chat with another box: how far it got, and why it failed.
   *  Null on every other row. */
  delivery: MessengerDelivery | null;
  deliveryError: string | null;
  editedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
  reactions: { emoji: string; count: number; mine: boolean }[];
};

/** A file on a line (messenger_attachments): an image shows inline. */
export type MessengerAttachmentView = {
  id: string;
  name: string;
  mime: string;
  bytes: number;
  kind: 'image' | 'file';
};

/** A file the sender could not send (over the cap), named on the line. */
export type MessengerLeftOut = { name: string; bytes: number };

/** The most files on one line, and the most bytes of one: the Send to IT
 *  numbers, so a report carries what a line carries (plan section 8). */
export const MESSENGER_ATTACHMENTS_MAX = TASK_FILES_MAX;
export const MESSENGER_ATTACHMENT_MAX_BYTES = TASK_FILE_MAX_BYTES;

export type MessengerListRowView = {
  kind: 'direct' | 'group' | 'agent';
  id: string;
  title: string;
  /** As on the conversation; absent on an agent thread. */
  icon?: string | null;
  color?: string | null;
  /** A group's handle (0394); absent on an agent thread. */
  handle?: string | null;
  /** The box's Announcements group (0395); absent on an agent thread. */
  announcements?: boolean;
  lastSeq: number | null;
  lastMessageAt: string | null;
  preview: MessengerPreviewView | null;
  unread: number;
  mention: boolean;
  muted: boolean;
  favourite: boolean;
  participants: MessengerParticipantView[];
  agentSlug?: string;
};

export type MessengerDirectoryEntryView = {
  /** A login, an agent, a handle (0394): a group on this box with a
   *  handle, which every login may post to; or an IT desk (fleet chat M3,
   *  a linked box only): `id` its kind; or a person on another box of the
   *  company (`remote`, the Switchboard): `id` is `<box>/<login>`. */
  kind: 'login' | 'agent' | 'handle' | 'desk' | 'remote';
  id: string;
  name: string;
  online: boolean;
  slug?: string;
  avatar?: MessengerAvatarView | null;
  /** Logins only, as on a participant. */
  photoVersion?: string | null;
  /** Logins only: who the person is to the team (its card's description),
   *  what an agent matches "the developer" against. */
  description?: string | null;
  /** Handles only: the handle, its intake form, and whether I am in it. */
  handle?: string;
  intake?: MessengerIntakeKind | null;
  member?: boolean;
  /** Desks: the Control Center's name, shown as `@bugs (IT)`. A remote
   *  person: the name of their box. */
  site?: string;
};

// ── Small helpers ────────────────────────────────────────────────────────────

type Exec = { execute: (q: SQL) => Promise<unknown> };

export async function q<T>(on: Exec, query: SQL): Promise<T[]> {
  return (await on.execute(query)) as unknown as T[];
}

/** A bigint from the driver (a string) or a number, as a number. */
export function num(v: unknown): number {
  return typeof v === 'number' ? v : Number(v ?? 0);
}

function numOrNull(v: unknown): number | null {
  return v === null || v === undefined ? null : num(v);
}

function iso(v: unknown): string {
  return v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString();
}

function isoOrNull(v: unknown): string | null {
  return v === null || v === undefined ? null : iso(v);
}

function uuidOr(v: string, what: string): string {
  if (!isUuid(v)) throw new InputError(`${what} must be an id (a uuid).`);
  return v.toLowerCase();
}

function seqOr(v: number, what: string): number {
  if (!Number.isSafeInteger(v) || v < 0)
    throw new InputError(`${what} must be a sequence number (a whole number, 0 or more).`);
  return v;
}

function uuidArray(ids: readonly string[]): SQL {
  return sql`${`{${ids.join(',')}}`}::uuid[]`;
}

/** The two logins of a direct chat, sorted and joined: one key per pair. */
export function directKey(a: string, b: string): string {
  return [a.toLowerCase(), b.toLowerCase()].sort().join(':');
}

function previewOf(body: string): string {
  return body.length > MESSENGER_PREVIEW_CHARS ? body.slice(0, MESSENGER_PREVIEW_CHARS) : body;
}

/** A login's shown name (display name, else the mailbox part), read on the
 *  system pool, or on `on`: inside a write's transaction always its own
 *  connection (a second one, under many concurrent sends, empties the
 *  pool). */
export async function loginNames(
  ids: readonly string[],
  on: Exec = systemDb,
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await q<{ id: string; name: string }>(
    on,
    sql`select id::text as id,
               coalesce(nullif(btrim(display_name), ''), split_part(coalesce(email, ''), '@', 1), 'User') as name
          from auth.users where id = any(${uuidArray(ids)})`,
  );
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** Whether a login is an Admin user (a user of the live Admin workspace). */
export const messengerIsAdmin = loginIsAdmin;

// ── Who may see whom: the people module ─────────────────────────────────────
//
// The one gate of every person-to-person read is packages/content/src/
// people.ts (peopleVisibleTo: the directory, who may start a chat with or
// be added by whom; loginVisibleTo: the whole rule for one login). The
// messenger's lists apply it in their own one query (the directory reads
// peopleVisibleTo, a room's people PEOPLE, whose rule people.ts holds too),
// and their faces are filled only for the logins those return.

export { loginVisibleTo, peopleVisibleTo };

/**
 * The agents a login may chat with: the assistant of
 * each workspace it is a user of; for an Admin user every chat-capable
 * agent except the assistants of non-Admin workspaces it is not in. The
 * rule of server/web/lib/assistant-chat.ts listChatAgents, read here so the
 * MCP tools answer the same.
 */
export async function messengerChatAgents(
  ownerId: string,
  loginId: string,
): Promise<{ id: string; slug: string; name: string }[]> {
  if (await messengerIsAdmin(loginId)) {
    const [all, mine, others] = await Promise.all([
      q<{ id: string; slug: string; name: string }>(
        systemDb,
        sql`select id::text as id, slug, name from agents
             where owner_id = ${ownerId}::uuid and enabled
               and role::text = any(${`{${CHATTABLE_ROLES.join(',')}}`}::text[])
             order by priority desc, name`,
      ),
      workspaceAssistants(ownerId, loginId),
      workspaceAssistants(ownerId),
    ]);
    const otherIds = new Set(others.filter((a) => !a.isAdmin).map((a) => a.id));
    const mineIds = new Set(mine.map((a) => a.id));
    return all.filter((a) => !otherIds.has(a.id) || mineIds.has(a.id));
  }
  return (await workspaceAssistants(ownerId, loginId))
    .filter((a) => !a.isAdmin)
    .map((a) => ({ id: a.id, slug: a.slug, name: a.name }));
}

/** The live groups with a handle on this box (fleet chat, 0394), by ids,
 *  by one handle, or by a search `term` (the handle, an @ in front
 *  dropped, or the title), with whether `actor` is in each. A handle is an
 *  inbox, so its name and title are no secret on the box; what is said in
 *  the group stays with its members. The system's read (`on`: a send's own
 *  transaction). */
async function handleRows(
  actor: MessengerActor,
  by: { ids: readonly string[] } | { handle: string } | { term: string },
  on: Exec = systemDb,
): Promise<
  {
    id: string;
    handle: string;
    title: string | null;
    intake: MessengerIntakeKind | null;
    member: boolean;
  }[]
> {
  const c = messengerConversations;
  let where: SQL;
  if ('ids' in by) where = sql`${c.id} = any(${uuidArray(by.ids)})`;
  else if ('handle' in by) where = sql`${c.handle} = ${by.handle}`;
  else {
    const t = by.term.replace(/^@/, '').toLowerCase();
    const like = '%' + escapeLike(t) + '%';
    where = t
      ? sql`(${c.handle} like ${like} or lower(coalesce(${c.title}, '')) like ${like})`
      : sql`true`;
  }
  return q(
    on,
    sql`select ${c.id}::text as id, ${c.handle} as handle, ${c.title} as title, ${c.intake} as intake,
               exists (select 1 from messenger_participants p
                        where p.conversation_id = ${c.id} and p.kind = 'login'
                          and p.login_id = ${actor.loginId}::uuid and p.left_at is null) as member
          from ${c}
         where ${c.ownerId} = ${actor.ownerId}::uuid and ${c.kind} = 'group'
           and ${c.handle} is not null and ${isNull(c.archivedAt)} and ${where}
         order by ${c.handle}
         limit 200`,
  );
}

/** The handles of the box as directory rows (handleRows). */
async function handleEntries(
  actor: MessengerActor,
  term: string,
): Promise<MessengerDirectoryEntryView[]> {
  const rows = await handleRows(actor, { term });
  return rows.map((r) => ({
    kind: 'handle' as const,
    id: r.id,
    name: r.title ?? `@${r.handle}`,
    online: false,
    handle: r.handle,
    intake: r.intake,
    member: r.member,
  }));
}

/**
 * The Switchboard's side of the messenger (docs/switchboard.md): Enterprise
 * Edition code, loaded only while its switch is on. Null: off, and a chat
 * with another box then only reads.
 */
async function switchboard(): Promise<typeof import('./ee/switchboard') | null> {
  return editionFeature(SWITCHBOARD_SWITCH) ? import('./ee/switchboard') : null;
}

const SWITCHBOARD_OFF = 'The Switchboard is off on this box, so nothing goes to another box.';

/** GET /api/messenger/directory: people sharing a workspace with me (Admin
 *  users: everyone), then the agents I may chat with, with "online", then
 *  the handles of the box (handleEntries), the IT desks, and the people of
 *  the other boxes (the Switchboard). */
export async function messengerDirectory(
  actor: MessengerActor,
  query = '',
): Promise<MessengerDirectoryEntryView[]> {
  const term = query.trim().slice(0, 100);
  const now = Date.now();
  const [people, chatAgents, handles, remote] = await Promise.all([
    peopleVisibleTo(actor, { q: term || undefined }),
    messengerChatAgents(actor.ownerId, actor.loginId),
    handleEntries(actor, term),
    switchboard().then((sb) => sb?.remotePeople(term) ?? []),
  ]);
  const t = term.toLowerCase();
  const agents = chatAgents.filter(
    (a) => !t || a.name.toLowerCase().includes(t) || a.slug.toLowerCase().includes(t),
  );
  const faces = await agentFaces(
    actor.ownerId,
    agents.map((a) => a.id),
  );
  return [
    ...people.map((p) => ({
      kind: 'login' as const,
      id: p.id,
      name: p.name,
      online: !!p.lastActiveAt && now - p.lastActiveAt.getTime() < MESSENGER_ONLINE_MS,
      avatar: p.avatar,
      photoVersion: p.photoVersion,
      description: p.description,
    })),
    ...agents.map((a) => ({
      kind: 'agent' as const,
      id: a.id,
      name: a.name,
      online: false,
      slug: a.slug,
      avatar: faces.get(a.id)?.avatar ?? null,
    })),
    ...handles,
    ...deskEntries(term),
    ...remote,
  ];
}

// ── Participant checks (system pool, inside the write's transaction) ─────────
// lockForActor, lockConversation, appendMessage, loginNames, requireGroupAdmin
// and takeBudget are exported for messenger-calls.ts only: a call is a fact
// of a conversation and takes its seq and its participant rule from here.

export type Tx = Parameters<Parameters<typeof systemDb.transaction>[0]>[0];

export type ParticipantRow = {
  id: string;
  admin: boolean;
  left_at: Date | null;
  left_seq: string | number | null;
  last_read_seq: string | number;
  cleared_before_seq: string | number;
  from_seq: string | number;
  muted: boolean;
};

export type ConversationRow = {
  id: string;
  kind: 'direct' | 'group';
  title: string | null;
  info: string | null;
  handle: string | null;
  intake: MessengerIntakeKind | null;
  /** The box's Announcements group (0395): only an announcement line goes in. */
  announcements: boolean;
  archived_at: Date | null;
  last_seq: string | number;
  workspace_id: string | null;
  agent_id: string | null;
  /** The other person of a direct chat, when they are on another box. */
  remote: MessengerRemoteJson | null;
};

/** Lock the conversation and read the actor's participant row; "not found"
 *  for a login that holds none (or a conversation of another brain). */
export async function lockForActor(
  tx: Tx,
  actor: MessengerActor,
  conversationId: string,
  opts: { live: boolean } = { live: true },
): Promise<{ conv: ConversationRow; me: ParticipantRow }> {
  const c = uuidOr(conversationId, 'The conversation');
  const [conv] = await q<ConversationRow>(
    tx,
    sql`select id::text as id, kind, title, info, handle, intake, announcements, archived_at, last_seq,
               workspace_id::text as workspace_id, agent_id::text as agent_id, remote
          from messenger_conversations
         where id = ${c}::uuid and owner_id = ${actor.ownerId}::uuid
         for update`,
  );
  if (!conv) throw new MessengerNotFoundError();
  const [me] = await q<ParticipantRow>(
    tx,
    sql`select id::text as id, admin, left_at, left_seq, last_read_seq, cleared_before_seq, from_seq, muted
          from messenger_participants
         where conversation_id = ${c}::uuid and kind = 'login' and login_id = ${actor.loginId}::uuid`,
  );
  if (!me) throw new MessengerNotFoundError();
  if (opts.live && me.left_at) throw new MessengerRefusedError('You left this chat.');
  return { conv, me };
}

/** Lock a conversation with no actor (the webhook handler and the
 *  reconciler, which act for the room, not a login); null when it is not
 *  there. */
export async function lockConversation(
  tx: Tx,
  conversationId: string,
): Promise<ConversationRow | null> {
  const [conv] = await q<ConversationRow>(
    tx,
    sql`select id::text as id, kind, title, info, handle, intake, announcements, archived_at, last_seq,
               workspace_id::text as workspace_id, agent_id::text as agent_id, remote
          from messenger_conversations
         where id = ${conversationId}::uuid
         for update`,
  );
  return conv ?? null;
}

export function requireGroupAdmin(conv: ConversationRow, me: ParticipantRow): void {
  if (conv.kind !== 'group') throw new MessengerRefusedError('A direct chat has no admin.');
  if (!me.admin) throw new MessengerRefusedError('Only a group admin may do that.');
}

/** A login that leaves the chat, or is removed from it, is out of the
 *  chat's open call too (the gate holds for the room): its open stay closes here, in the same transaction, and the
 *  caller tells the room after commit (dropFromRoom). Answers the room's
 *  name when the chat has an open call, else null. */
async function dropFromOpenCall(
  tx: Tx,
  conversationId: string,
  loginId: string,
): Promise<string | null> {
  const [call] = await q<{ id: string; room_name: string }>(
    tx,
    sql`select id::text as id, room_name from messenger_calls
         where conversation_id = ${conversationId}::uuid and ended_at is null
         for update`,
  );
  if (!call) return null;
  await tx
    .update(messengerCallParticipants)
    .set({ leftAt: sql`now()` })
    .where(
      and(
        eq(messengerCallParticipants.callId, call.id),
        eq(messengerCallParticipants.kind, 'login'),
        eq(messengerCallParticipants.loginId, loginId),
        isNull(messengerCallParticipants.leftAt),
      ),
    );
  return call.room_name;
}

/** After commit: the room drops the identity (best effort; the reconciler
 *  is the backstop). */
async function dropFromRoom(room: string | null, loginId: string): Promise<void> {
  if (!room || !callsServiceOn()) return;
  await livekitClient()
    .removeParticipant(room, loginIdentity(loginId))
    .catch(() => {});
}

/** Insert one message at last_seq + 1 and move the conversation's
 *  counters, in the caller's transaction (the conversation row is locked).
 *  The one place a seq is taken. */
export async function appendMessage(
  tx: Tx,
  conv: ConversationRow,
  m: AppendInput,
): Promise<number> {
  return (await appendMessageRow(tx, conv, m)).seq;
}

export type AppendInput = {
  authorKind: MessengerAuthorKind;
  authorLoginId: string | null;
  authorName: string | null;
  via: MessengerVia | null;
  body: string;
  mentions: MessengerMention[];
  replyToSeq: number | null;
  clientMsgId: string | null;
  /** What a system line marks (a call event, 0342); null on every
   *  ordinary row. */
  event?: MessengerEventJson | null;
  /** The attachment ids of the line (fleet chat); their rows point at
   *  the line once the caller ties them (tieAttachments). */
  attachments?: string[];
  /** A line from another box: its id there. */
  remoteId?: string;
  /** A line to another box: how far it got. */
  delivery?: MessengerDelivery;
};

/** appendMessage, answering the row's id too (a line with files). */
export async function appendMessageRow(
  tx: Tx,
  conv: ConversationRow,
  m: AppendInput,
): Promise<{ seq: number; id: string }> {
  // The one check of Announcements, where every line takes its seq: only
  // the Control Center's broadcast line goes in (0395).
  if (conv.announcements && m.event?.type !== 'announcement') {
    throw new MessengerRefusedError(ANNOUNCEMENTS_READ_ONLY);
  }
  const seq = num(conv.last_seq) + 1;
  const [row] = await tx
    .insert(messengerMessages)
    .values({
      conversationId: conv.id,
      seq,
      authorKind: m.authorKind,
      authorLoginId: m.authorLoginId,
      authorName: m.authorName,
      via: m.via?.label ?? null,
      viaRef: m.via?.ref ?? null,
      body: m.body,
      mentions: m.mentions,
      replyToSeq: m.replyToSeq,
      clientMsgId: m.clientMsgId,
      event: m.event ?? null,
      attachments: m.attachments ?? [],
      remoteId: m.remoteId ?? null,
      delivery: m.delivery ?? null,
    })
    .returning({ id: messengerMessages.id });
  await tx
    .update(messengerConversations)
    .set({
      lastSeq: seq,
      lastMessageAt: sql`now()`,
      lastPreview: { authorName: m.authorName, text: previewOf(m.body), authorKind: m.authorKind },
    })
    .where(eq(messengerConversations.id, conv.id));
  conv.last_seq = seq;
  return { seq, id: row!.id };
}

async function systemLine(tx: Tx, conv: ConversationRow, body: string): Promise<number> {
  return appendMessage(tx, conv, {
    authorKind: 'system',
    authorLoginId: null,
    authorName: null,
    via: null,
    body,
    mentions: [],
    replyToSeq: null,
    clientMsgId: null,
  });
}

// ── Create ───────────────────────────────────────────────────────────────────

export type MessengerCreateInput = {
  kind: 'direct' | 'group';
  /** Login ids besides the actor. */
  participants: readonly string[];
  title?: string | null;
  /** A group's look (a direct chat ignores both): lookIcon, lookColor. */
  icon?: string | null;
  color?: string | null;
  /** A group's info (infoText); a direct chat refuses it (InputError). */
  info?: string | null;
  /** A group's handle (handleText) and intake form (intakeKind); a direct
   *  chat refuses each (InputError). */
  handle?: string | null;
  intake?: string | null;
};

/** A group's info as given: trimmed, at most MESSENGER_INFO_MAX
 *  characters; null, or blank, clears it; undefined leaves it. Longer is an
 *  InputError. Text only: nothing here reads it as markup or code. */
function infoText(v: string | null | undefined): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== 'string') throw new InputError('info is text.');
  const t = v.trim();
  if (!t) return null;
  if (t.length > MESSENGER_INFO_MAX) {
    throw new InputError(`A group's info is at most ${MESSENGER_INFO_MAX} characters.`);
  }
  return t;
}

/** One emoji of Unicode's recommended set (RGI: a pictograph, a flag, a
 *  skin tone or a joined sequence such as a family), the whole string. A
 *  constructed RegExp: the `v` flag is newer than the compile target. */
const RGI_EMOJI = new RegExp('^\\p{RGI_Emoji}$', 'v');

/** Whether `v` is one emoji (RGI_EMOJI), or one a text-style character
 *  becomes with the emoji presentation selector (a bare heart). Nothing
 *  else: no letter, no second emoji, no joined chain of separate ones, no
 *  hidden tag text, no stacked mark, no control. */
function oneEmoji(v: string): boolean {
  return RGI_EMOJI.test(v) || RGI_EMOJI.test(`${v}\ufe0f`);
}

/** A group's icon as given: one emoji (oneEmoji, within the app-nav emoji
 *  rule: at most 16 characters); null, or '', clears it; undefined leaves
 *  it. Anything else is an InputError. */
function lookIcon(v: string | null | undefined): string | null | undefined {
  if (v === undefined) return undefined;
  const t = (v ?? '').trim();
  if (!t) return null;
  const icon = projectAppIcon(t);
  if (!icon || icon.startsWith(LUCIDE_ICON_PREFIX) || !oneEmoji(icon)) {
    throw new InputError('An icon is one emoji (at most 16 characters).');
  }
  return icon;
}

/** A group's colour as given: an app tint key (APP_TINTS); null, or '',
 *  clears it; undefined leaves it. Anything else is an InputError. */
function lookColor(v: string | null | undefined): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (!isAppTint(v)) throw new InputError(`A colour is one of: ${APP_TINTS.join(', ')}.`);
  return v;
}

/** The words of the system lines a handle or intake change writes (kept
 *  out of the templates: the narrow scan reads template text). */
const HANDLE_SET = "set the group's handle to @";
const HANDLE_CLEARED = "cleared the group's handle";
const INTAKE_SET = "set the group's intake form to ";
const INTAKE_CLEARED = "cleared the group's intake form";

/** The refusal a taken handle answers (409). */
const HANDLE_TAKEN = 'That handle is taken on this box. Pick another one.';

/** A group's handle as given (fleet chat, 0394): trimmed, a leading @
 *  dropped, lowercased; null, or '', clears it; undefined leaves it. It
 *  must match MESSENGER_HANDLE_RE and not be a reserved word (InputError).
 *  The agent slugs and the box's other handles are checked at the write
 *  (handleFree). */
function handleText(v: string | null | undefined): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== 'string') throw new InputError('handle is text.');
  if (!v.trim().replace(/^@/, '')) return null;
  const t = normalizeHandle(v);
  if (t === null) {
    throw new InputError(
      'A handle is 2 to 30 lowercase letters, digits and dashes, with no dash first or last.',
    );
  }
  if (MESSENGER_HANDLE_RESERVED.includes(t)) {
    throw new InputError(`"${t}" is a reserved word. Pick another handle.`);
  }
  return t;
}

/** A group's intake form as given: bug, feature or request; null, or '',
 *  clears it; undefined leaves it. Anything else is an InputError. */
function intakeKind(v: string | null | undefined): MessengerIntakeKind | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (!isMessengerIntakeKind(v)) {
    throw new InputError('An intake form is one of: bug, feature, request.');
  }
  return v;
}

/** The handle is free on the box for group `self` (null: a new group): no
 *  agent of the box has it as its slug (InputError) and no other group
 *  holds it (ConflictError; the unique index is the backstop). */
async function handleFree(
  tx: Tx,
  ownerId: string,
  handle: string,
  self: string | null,
): Promise<void> {
  const [agent] = await q<{ one: number }>(
    tx,
    sql`select 1 as one from agents where owner_id = ${ownerId}::uuid and slug = ${handle} limit 1`,
  );
  if (agent) throw new InputError(`"${handle}" is an agent's name on this box. Pick another one.`);
  const [taken] = await q<{ one: number }>(
    tx,
    sql`select 1 as one from ${messengerConversations}
         where ${messengerConversations.ownerId} = ${ownerId}::uuid
           and ${messengerConversations.handle} = ${handle}
           and ${isNull(messengerConversations.archivedAt)}
           ${self ? sql`and ${messengerConversations.id} <> ${self}::uuid` : sql``}
         limit 1`,
  );
  if (taken) throw new ConflictError(HANDLE_TAKEN);
}

/**
 * Create a conversation (POST /api/messenger/conversations). A direct chat
 * names exactly one other login; the pair has one chat, so a second create
 * answers the existing one (`created: false`). A group names any number of
 * others up to the cap, none included (a group of one: "message yourself",
 * decision 19.3 B). Everyone named must be in the actor's directory. A
 * direct chat may name one person on another box, as `<box>/<login>`.
 */
export async function createMessengerConversation(
  actor: MessengerActor,
  input: MessengerCreateInput,
): Promise<{ conversationId: string; created: boolean }> {
  takeBudget(actor, 'write');
  if (input.kind !== 'direct' && input.kind !== 'group') {
    throw new InputError('kind must be "direct" or "group".');
  }
  const self = actor.loginId.toLowerCase();
  // `<box>/<login>`: a person on another box (the Switchboard).
  const far = input.participants.filter((p) => p.includes('/'));
  if (far.length > 0) {
    if (input.kind !== 'direct' || input.participants.length !== 1) {
      throw new InputError('Only a direct chat reaches another box, with one person there.');
    }
    const sb = await switchboard();
    if (!sb) throw new MessengerRefusedError(SWITCHBOARD_OFF);
    return sb.openRemoteChat(actor, far[0]!);
  }
  const others = [...new Set(input.participants.map((p) => uuidOr(p, 'A participant')))].filter(
    (p) => p !== self,
  );
  if (input.kind === 'direct' && others.length !== 1) {
    throw new InputError('A direct chat must name exactly one other person (one login id).');
  }
  if (others.length + 1 > MESSENGER_PARTICIPANTS_MAX) {
    throw new InputError(`A group holds at most ${MESSENGER_PARTICIPANTS_MAX} people.`);
  }
  const title = input.kind === 'group' ? (input.title ?? '').trim() || null : null;
  if (title && title.length > MESSENGER_TITLE_MAX) {
    throw new InputError(`A title is at most ${MESSENGER_TITLE_MAX} characters.`);
  }
  const icon = input.kind === 'group' ? (lookIcon(input.icon) ?? null) : null;
  const color = input.kind === 'group' ? (lookColor(input.color) ?? null) : null;
  // A direct chat has no info (the table's check holds the same): a create
  // that gives one is refused, not quietly dropped.
  const info = infoText(input.info) ?? null;
  if (info !== null && input.kind !== 'group') {
    throw new InputError('A direct chat has no info; only a group carries one.');
  }
  const handle = handleText(input.handle) ?? null;
  const intake = intakeKind(input.intake) ?? null;
  if ((handle !== null || intake !== null) && input.kind !== 'group') {
    throw new InputError('A direct chat has no handle or intake form; only a group carries one.');
  }
  if (others.length > 0) {
    const reach = await peopleVisibleTo(actor, { only: others, limit: 500 });
    if (reach.length !== others.length) {
      throw new MessengerRefusedError(
        'You can only start a chat with people who share a workspace with you.',
      );
    }
  }

  if (input.kind === 'direct') {
    const other = others[0]!;
    const key = directKey(self, other);
    return systemDb.transaction(async (tx) => {
      const [made] = await tx
        .insert(messengerConversations)
        .values({ ownerId: actor.ownerId, kind: 'direct', directKey: key, createdBy: self })
        .onConflictDoNothing({
          target: messengerConversations.directKey,
          where: sql`${messengerConversations.directKey} is not null`,
        })
        .returning({ id: messengerConversations.id });
      if (!made) {
        const [found] = await q<{ id: string }>(
          tx,
          sql`select id::text as id from messenger_conversations
               where direct_key = ${key} and owner_id = ${actor.ownerId}::uuid`,
        );
        if (!found) throw new MessengerNotFoundError();
        return { conversationId: found.id, created: false };
      }
      await tx.insert(messengerParticipants).values([
        { conversationId: made.id, kind: 'login', loginId: self, addedBy: self },
        { conversationId: made.id, kind: 'login', loginId: other, addedBy: self },
      ]);
      return { conversationId: made.id, created: true };
    });
  }

  return conflictOnUnique(HANDLE_TAKEN, () =>
    systemDb.transaction(async (tx) => {
      if (handle) await handleFree(tx, actor.ownerId, handle, null);
      const id = await insertGroup(
        tx,
        actor.ownerId,
        self,
        { title, icon, color, info, handle, intake },
        others,
      );
      return { conversationId: id, created: true };
    }),
  );
}

/** A new group row and its people: `self` made it and is its admin;
 *  `others` join as members. Answers the group's id. */
async function insertGroup(
  tx: Tx,
  ownerId: string,
  self: string,
  look: {
    title: string | null;
    icon?: string | null;
    color?: string | null;
    info?: string | null;
    handle?: string | null;
    intake?: MessengerIntakeKind | null;
    /** The box's Announcements group (0395): no one is its admin. */
    announcements?: boolean;
  },
  others: readonly string[] = [],
): Promise<string> {
  const [made] = await tx
    .insert(messengerConversations)
    .values({ ownerId, kind: 'group', ...look, createdBy: self })
    .returning({ id: messengerConversations.id });
  await tx.insert(messengerParticipants).values(
    [self, ...others].map((l) => ({
      conversationId: made!.id,
      kind: 'login' as const,
      loginId: l,
      admin: l === self && look.announcements !== true,
      addedBy: self,
    })),
  );
  return made!.id;
}

// ── Send, edit, delete, react ────────────────────────────────────────────────

export type MessengerSendInput = {
  body: string;
  mentions?: readonly MessengerMention[];
  replyToSeq?: number | null;
  clientMsgId?: string | null;
  attachments?: readonly string[];
  /** The answers to the intake form of the one handle the message names
   *  (MESSENGER_INTAKE_FORMS, by question key): the line is the filled form,
   *  then `body` when it has text. */
  answers?: Readonly<Record<string, string>> | null;
  /** Files over the cap the sender could not send: the line names each
   *  one by name and size, so both sides see what was left out. */
  leftOut?: readonly MessengerLeftOut[] | null;
};

const REMOTE_PLAIN =
  'A chat with another box takes no handle and no IT desk: post to those in a chat of this box.';

/** The most left-out files one line names. */
const LEFT_OUT_MAX = 20;

/** The line's note of the files left out, or '' when none. */
function leftOutNote(list: readonly MessengerLeftOut[] | null | undefined): string {
  if (!list || list.length === 0) return '';
  if (list.length > LEFT_OUT_MAX) {
    throw new InputError(`A line names at most ${LEFT_OUT_MAX} files left out.`);
  }
  const names = list.map((f) => {
    if (!f || typeof f.name !== 'string' || !Number.isFinite(f.bytes) || f.bytes < 0) {
      throw new InputError('Each file left out is {name, bytes}.');
    }
    const name =
      f.name
        .replace(/[\r\n]+/g, ' ')
        .trim()
        .slice(0, 200) || 'a file';
    return `${name} (${(f.bytes / 1024 / 1024).toFixed(1)} MB)`;
  });
  return `Not sent (over ${MESSENGER_ATTACHMENT_MAX_BYTES / 1024 / 1024} MB): ${names.join(', ')}.`;
}

/** The ids a send names as its files: each an id, once, at most 5. */
function attachmentIds(list: readonly string[] | undefined): string[] {
  const ids = [...new Set((list ?? []).map((id) => uuidOr(String(id), 'An attachment')))];
  if (ids.length > MESSENGER_ATTACHMENTS_MAX) {
    throw new InputError(`A line carries at most ${MESSENGER_ATTACHMENTS_MAX} files.`);
  }
  return ids;
}

export type AttachmentRow = {
  id: string;
  kind: 'image' | 'file' | 'voice' | 'audio' | 'video';
  name: string;
  mime: string;
  bytes: string | number;
  sha256: string;
  path: string;
  width: number | null;
  height: number | null;
};

/** The files a send claims, in the send's transaction: each one the
 *  sender uploaded to this chat and not sent yet (an InputError else). In
 *  the order given. */
async function claimAttachments(
  tx: Tx,
  conversationId: string,
  self: string,
  ids: readonly string[],
): Promise<AttachmentRow[]> {
  if (ids.length === 0) return [];
  const rows = await q<AttachmentRow>(
    tx,
    sql`select id::text as id, kind, name, mime, bytes, sha256, path, width, height
          from messenger_attachments
         where id = any(${uuidArray(ids)}) and conversation_id = ${conversationId}::uuid
           and message_id is null and uploader_login_id = ${self}::uuid
         for update`,
  );
  if (rows.length !== ids.length) {
    throw new InputError(
      'Each attachment must be one you uploaded to this chat and did not send yet.',
    );
  }
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)!);
}

/** The files of another line, read in the send's transaction (the answer
 *  a line back copies): rows the send already holds. */
async function lineAttachments(tx: Tx, messageId: string): Promise<AttachmentRow[]> {
  return q<AttachmentRow>(
    tx,
    sql`select id::text as id, kind, name, mime, bytes, sha256, path, width, height
          from messenger_attachments where message_id = ${messageId}::uuid
         order by created_at, id`,
  );
}

/** Copy `rows` onto line `messageId` of chat `conversationId` (a copy line,
 *  a line back): new rows on the same stored bytes, so the readers of that
 *  chat open them by its own rule. `ids` are the new rows' ids, as the line
 *  lists them. */
async function copyAttachments(
  tx: Tx,
  rows: readonly AttachmentRow[],
  ids: readonly string[],
  conversationId: string,
  messageId: string,
  uploader: string | null,
): Promise<void> {
  if (rows.length === 0) return;
  await tx.insert(messengerAttachments).values(
    rows.map((r, i) => ({
      id: ids[i]!,
      conversationId,
      messageId,
      uploaderLoginId: uploader,
      kind: r.kind,
      name: r.name,
      mime: r.mime,
      bytes: num(r.bytes),
      sha256: r.sha256,
      path: r.path,
      width: r.width,
      height: r.height,
    })),
  );
}

/**
 * The row of an uploaded file (messenger-attachments.ts holds the bytes
 * and the caps): written for a live participant of the chat only, with no
 * line yet, in one transaction with the participant check. The send
 * claims it (claimAttachments).
 */
export async function addMessengerAttachmentRow(
  actor: MessengerActor,
  conversationId: string,
  file: {
    kind: 'image' | 'file';
    name: string;
    mime: string;
    bytes: number;
    sha256: string;
    path: string;
  },
): Promise<string> {
  return systemDb.transaction(async (tx) => {
    const { conv } = await lockForActor(tx, actor, conversationId);
    if (conv.archived_at) throw new MessengerRefusedError('This chat is archived.');
    const [row] = await tx
      .insert(messengerAttachments)
      .values({ conversationId: conv.id, uploaderLoginId: actor.loginId, ...file })
      .returning({ id: messengerAttachments.id });
    return row!.id;
  });
}

/** A handle's group as a send reads it (the system's read: every login on
 *  the box may post to a handle). */
type HandleGroup = { id: string; handle: string; intake: MessengerIntakeKind | null };

/** The groups the handle mentions name, in the send's transaction: live
 *  groups of this box with a handle. Anything else is an InputError. */
async function handleGroups(
  tx: Tx,
  actor: MessengerActor,
  ids: readonly string[],
): Promise<HandleGroup[]> {
  if (ids.length === 0) return [];
  const rows = await handleRows(actor, { ids }, tx);
  if (rows.length !== ids.length) {
    throw new InputError(
      'A handle must name a group with a handle on this box (messenger_directory).',
    );
  }
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)!);
}

/** The filled intake form of `group` as the line's text, or `body` when
 *  no answers are given. An answer under a key the form lacks, an empty
 *  form, or answers to a group with no form, is an InputError. */
function intakeBody(
  body: string,
  answers: Readonly<Record<string, string>> | null | undefined,
  group: { intake: MessengerIntakeKind | null } | null,
): string {
  if (!answers) return body;
  if (!group?.intake) {
    throw new InputError(
      'answers go with exactly one handle whose group has an intake form, or one IT desk.',
    );
  }
  const form = MESSENGER_INTAKE_FORMS[group.intake];
  const keys = new Set(form.map((f) => f.key));
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(answers)) {
    if (!keys.has(k)) {
      throw new InputError(
        `The ${group.intake} form has no question "${k}". Its keys: ${[...keys].join(', ')}.`,
      );
    }
    if (typeof v !== 'string') throw new InputError('Each answer is text.');
    if (v.length > MESSENGER_INTAKE_ANSWER_MAX) {
      throw new InputError(`An answer is at most ${MESSENGER_INTAKE_ANSWER_MAX} characters.`);
    }
    clean[k] = v;
  }
  // The box adds its own version to each filled form (plan section 11).
  const form1 = intakeText(group.intake, clean, [{ label: 'Box version', value: APP_VERSION }]);
  if (!Object.values(clean).some((v) => v.trim())) {
    throw new InputError('Answer at least one question of the form.');
  }
  return body.trim() ? `${form1}\n\n${body}` : form1;
}

/** `text` held to the body cap, with a note when cut: the whole text stays
 *  in the line it copies. */
function fitBody(text: string, note: string): string {
  if (text.length <= MESSENGER_BODY_MAX) return text;
  const tail = `\n\n(${note})`;
  return text.slice(0, MESSENGER_BODY_MAX - tail.length).replace(/[\uD800-\uDBFF]$/, '') + tail;
}

/** The line a Reply answers, read in the send's transaction before its
 *  locks (an event never changes once written): the first chat when it is
 *  a copy line. */
async function intakeOrigin(
  tx: Tx,
  conversationId: string,
  seq: number | null,
): Promise<{
  origin: { conversationId: string; seq: number; by: string | null } | null;
  deskCopy: string | null;
}> {
  if (seq === null) return { origin: null, deskCopy: null };
  const [row] = await q<{ event: MessengerEventJson | null }>(
    tx,
    sql`select event from messenger_messages
         where conversation_id = ${conversationId}::uuid and seq = ${seq} and author_kind = 'system'`,
  );
  const e = row?.event;
  const origin =
    e && e.type === 'intake' && isUuid(e.from.conversationId)
      ? { conversationId: e.from.conversationId.toLowerCase(), seq: e.from.seq, by: e.by }
      : null;
  // A report from a box on the Control Center: a Reply answers its copy.
  const deskCopy = e && e.type === 'desk_copy' && isUuid(e.taskId) ? e.taskId : null;
  return { origin, deskCopy };
}

/** Lock the conversation rows a send writes, in id order, so two sends
 *  that write the same two chats (a copy one way, a line back the other)
 *  never wait on each other in a circle. */
async function lockInOrder(tx: Tx, ids: readonly string[]): Promise<void> {
  const sorted = [...new Set(ids.map((i) => i.toLowerCase()))].sort();
  if (sorted.length < 2) return;
  await tx.execute(
    sql`select id from messenger_conversations where id = any(${uuidArray(sorted)}) order by id for update`,
  );
}

/**
 * Send a message as the actor (POST /api/messenger/c/:id/messages). The
 * same clientMsgId from the same login in the same conversation stores one
 * row and answers it again (`created: false`). A mention names a live
 * participant; it moves that login's mention_seq and starts nothing
 * (no agent turn). The author's own read cursor moves to the new
 * seq.
 *
 * Fleet chat (0394): a handle mention (at most 3) also writes a copy line
 * in that handle's group, a system line with the `intake` event that
 * points back here; the mention keeps the copy's seq. Every login on the
 * box may post to a handle. A Reply on a copy line also writes the line
 * back in the first chat, while the sender is still in it; else the group
 * hears that the sender left. Copies and lines back start nothing.
 */
export async function sendMessengerMessage(
  actor: MessengerActor,
  conversationId: string,
  input: MessengerSendInput,
): Promise<{ message: MessengerMessageView; created: boolean }> {
  takeBudget(actor, 'send');
  const note = leftOutNote(input.leftOut);
  const typed = typeof input.body === 'string' ? input.body : '';
  const rawBody = note ? (typed.trim() ? `${typed}\n\n${note}` : note) : typed;
  if (rawBody.length > MESSENGER_BODY_MAX) {
    throw new InputError(`A message is at most ${MESSENGER_BODY_MAX} characters.`);
  }
  const fileIds = attachmentIds(input.attachments);
  const clientMsgId = input.clientMsgId ? String(input.clientMsgId) : null;
  if (clientMsgId && clientMsgId.length > MESSENGER_CLIENT_MSG_MAX) {
    throw new InputError(`A client message id is at most ${MESSENGER_CLIENT_MSG_MAX} characters.`);
  }
  const { people: mentions, handles: handleIds, desk } = dedupeMentions(input.mentions ?? []);
  const replyTo = input.replyToSeq == null ? null : seqOr(input.replyToSeq, 'reply_to_seq');
  const self = actor.loginId.toLowerCase();
  const here = uuidOr(conversationId, 'The conversation');
  // A handle to the chat itself writes no copy (the line is there).
  if (input.answers && handleIds.length + (desk ? 1 : 0) !== 1) {
    throw new InputError(
      'answers go with exactly one handle whose group has an intake form, or one IT desk.',
    );
  }
  if (!input.answers && rawBody.trim() === '' && fileIds.length === 0) {
    throw new InputError('A message must have some text or a file.');
  }
  // A retry of a line already stored answers that line, before the handles
  // are read again (a handle's group may be gone since) and before a desk
  // makes a second task. Unlocked: the unique index is the backstop, and
  // the check under the lock below stays.
  if (clientMsgId) {
    const prior = await priorLine(db, here, self, clientMsgId);
    if (prior !== null) return readBack(actor, here, prior, false);
  }
  // A line to an IT desk is a Send to IT task, made first in my own scope
  // (my own task): the line names it. A line that then fails takes it off.
  const deskBody = desk ? intakeBody(rawBody, input.answers, { intake: desk }) : null;
  if (deskBody !== null && deskBody.length > MESSENGER_BODY_MAX) {
    throw new InputError(`A message is at most ${MESSENGER_BODY_MAX} characters.`);
  }
  if (desk) {
    // The send's own rule, read before the task is made: I am in this live
    // chat (the check under the lock below stays the rule of the write).
    const chat = await getMessengerConversation(actor, here);
    if (chat.archivedAt) throw new MessengerRefusedError('This chat is archived.');
    if (chat.me.leftSeq !== null) throw new MessengerRefusedError('You left this chat.');
    if (chat.participants.some((p) => p.kind === 'remote')) throw new InputError(REMOTE_PLAIN);
  }
  const sb = await switchboard();
  let deskTaskId: string | null = null;
  if (desk) {
    try {
      deskTaskId = await deskTask(actor, {
        kind: desk,
        body: deskBody!,
        conversationId: here,
        fileIds,
      });
    } catch (err) {
      // A retry whose first send committed meanwhile (its files are claimed
      // now): answer the stored line, as the early check would have.
      const prior = clientMsgId ? await priorLine(db, here, self, clientMsgId) : null;
      if (prior !== null) return readBack(actor, here, prior, false);
      throw err;
    }
  }

  const out = await systemDb
    .transaction(async (tx) => {
      const named = await handleGroups(tx, actor, handleIds);
      const groups = named.filter((g) => g.id !== here);
      const body = deskBody ?? intakeBody(rawBody, input.answers, named[0] ?? null);
      if (body.length > MESSENGER_BODY_MAX) {
        throw new InputError(`A message is at most ${MESSENGER_BODY_MAX} characters.`);
      }
      const { origin, deskCopy } = await intakeOrigin(tx, here, replyTo);
      await lockInOrder(tx, [
        here,
        ...groups.map((g) => g.id),
        ...(origin ? [origin.conversationId] : []),
      ]);
      const { conv, me } = await lockForActor(tx, actor, here);
      if (conv.archived_at) throw new MessengerRefusedError('This chat is archived.');
      if (conv.remote && handleIds.length > 0) throw new InputError(REMOTE_PLAIN);
      if (clientMsgId) {
        const prior = await priorLine(tx, conv.id, self, clientMsgId);
        if (prior !== null) return { seq: prior, created: false, deskCopy: null, body };
      }
      if (replyTo !== null && (replyTo < 1 || replyTo > num(conv.last_seq))) {
        throw new InputError('reply_to_seq must be the seq of a message in this chat.');
      }
      if (mentions.length > 0) {
        const live = await q<{ kind: 'login' | 'agent'; id: string }>(
          tx,
          sql`select kind, coalesce(login_id, agent_id)::text as id from messenger_participants
             where conversation_id = ${conv.id}::uuid and left_at is null`,
        );
        const ok = new Set(live.map((p) => `${p.kind}:${p.id}`));
        for (const m of mentions) {
          if (!ok.has(`${m.kind}:${m.id}`)) {
            throw new InputError('A mention must name someone in this chat.');
          }
        }
      }
      const files = await claimAttachments(tx, conv.id, self, fileIds);
      const names = await loginNames([self], tx);
      const myName = names.get(self) ?? null;
      // The seq this line takes (the row is locked): the copies point at it.
      const lineSeq = num(conv.last_seq) + 1;
      const handleMentions: MessengerMention[] = [];
      for (const g of groups) {
        const target = await lockConversation(tx, g.id);
        if (!target || target.archived_at || target.handle === null) {
          throw new InputError('A handle must name a group with a handle on this box.');
        }
        const copyFiles = files.map(() => randomUUID());
        const copy = await appendMessageRow(tx, target, {
          authorKind: 'system',
          authorLoginId: null,
          authorName: myName,
          via: actor.via ?? null,
          body,
          mentions: [],
          replyToSeq: null,
          clientMsgId: null,
          event: { type: 'intake', from: { conversationId: conv.id, seq: lineSeq }, by: self },
          attachments: copyFiles,
        });
        await copyAttachments(tx, files, copyFiles, target.id, copy.id, self);
        const copySeq = copy.seq;
        handleMentions.push({ kind: 'handle', id: g.id, handle: target.handle, seq: copySeq });
      }
      // Handles the line names that are this chat itself keep their mention.
      for (const id of handleIds) {
        if (id === conv.id && conv.handle)
          handleMentions.push({ kind: 'handle', id, handle: conv.handle });
      }
      const deskMentions: MessengerMention[] =
        desk && deskTaskId ? [{ kind: 'desk', id: desk, taskId: deskTaskId }] : [];
      const line = await appendMessageRow(tx, conv, {
        authorKind: 'login',
        authorLoginId: self,
        authorName: myName,
        via: actor.via ?? null,
        body,
        mentions: [...mentions, ...handleMentions, ...deskMentions],
        replyToSeq: replyTo,
        clientMsgId,
        attachments: fileIds,
        ...(conv.remote ? { delivery: 'sending' as const } : {}),
      });
      const seq = line.seq;
      if (conv.remote) {
        if (!sb) throw new MessengerRefusedError(SWITCHBOARD_OFF);
        const via = actor.via ?? null;
        await sb.queueLine(tx, conv, self, { id: line.id, body, replyTo, files, via });
      }
      if (fileIds.length > 0) {
        await tx
          .update(messengerAttachments)
          .set({ messageId: line.id })
          .where(inArray(messengerAttachments.id, fileIds));
      }
      const mentioned = mentions
        .filter((m) => m.kind === 'login' && m.id !== self)
        .map((m) => m.id);
      if (mentioned.length > 0) {
        await tx
          .update(messengerParticipants)
          .set({ mentionSeq: seq })
          .where(
            and(
              eq(messengerParticipants.conversationId, conv.id),
              eq(messengerParticipants.kind, 'login'),
              inArray(messengerParticipants.loginId, mentioned),
            ),
          );
      }
      if (origin) {
        await lineBack(tx, conv, origin, {
          seq,
          id: line.id,
          body,
          by: self,
          name: myName,
          via: actor.via ?? null,
        });
      }
      // Read up to the chat's last line: a line the send itself wrote after
      // mine (the group hears the sender left) is read too.
      const readTo = num(conv.last_seq);
      if (num(me.last_read_seq) < readTo)
        await tx
          .update(messengerParticipants)
          .set({ lastReadSeq: readTo })
          .where(eq(messengerParticipants.id, me.id));
      return { seq, created: true, deskCopy, body };
    })
    .catch(async (err: unknown) => {
      if (deskTaskId) await undoDeskTask(actor.ownerId, deskTaskId);
      throw err;
    });
  // A retry at the same moment as the first send found the stored line
  // under the lock: its own task goes again, so IT gets one report.
  if (deskTaskId && !out.created) await undoDeskTask(actor.ownerId, deskTaskId);
  // A Reply on a report from a box (the Control Center): the answer goes on
  // its copy task, and the sweep carries it to the box. After the commit,
  // in my own scope: who may edit the copy answers it.
  if (out.created && out.deskCopy) {
    await answerDeskCopy(actor, here, out.deskCopy, out.body, out.seq);
  }
  return readBack(actor, here, out.seq, out.created);
}

/**
 * The IT desk's answer, on the box (the Control Center's reply case,
 * lib/control/submissions.ts): a system line in the chat the report was
 * sent from, `@bugs (IT), Ann: the note`, a reply to the line that named
 * the desk. Text only. Nothing when the report came from no chat, or the
 * chat is gone or archived (the task holds the answer). The system's work.
 */
export async function deskAnswerLine(
  ownerId: string,
  taskId: string,
  answer: { note: string; by: string },
): Promise<boolean> {
  let kind: MessengerIntakeKind | null = null;
  return writeSystemLine(
    async (tx) => {
      const [task] = await q<{ block: Record<string, unknown> | null }>(
        tx,
        sql`select data -> 'submission' as block from nodes
             where id = ${taskId}::uuid and owner_id = ${ownerId}::uuid and type = 'task'`,
      );
      const chat = task?.block?.chat as { conversationId?: unknown } | undefined;
      const k = task?.block?.kind;
      if (typeof chat?.conversationId !== 'string' || !isMessengerIntakeKind(k)) return null;
      kind = k;
      return chat.conversationId;
    },
    async (tx, conv) => {
      const [line] = await q<{ seq: string | number }>(
        tx,
        sql`select seq from messenger_messages
             where conversation_id = ${conv.id}::uuid
               and mentions @> ${JSON.stringify([{ kind: 'desk', taskId }])}::jsonb
             order by seq limit 1`,
      );
      const desk = kind!;
      return {
        ...SYSTEM_AUTHOR,
        authorName: answer.by,
        body: fitBody(`${deskLabel(desk)}, ${answer.by}: ${answer.note}`, 'cut to fit'),
        replyToSeq: line ? num(line.seq) : null,
        event: { type: 'desk_answer', desk, taskId },
      };
    },
  );
}

/**
 * A report from a box, on the Control Center (the submissions sweep,
 * lib/ee/control/collect.ts): a copy line in the CC's own oldest live group
 * whose intake form is the report's kind. A system line with the sender's
 * name and box, the title and the body, the files (`files`: rows on bytes
 * already in the store), and the event `desk_copy` that names the CC's
 * copy task. False when no group asks for that kind (the copy task is
 * still made). The system's work; it starts no agent turn.
 */
export async function appendDeskCopy(
  ownerId: string,
  args: {
    kind: MessengerIntakeKind;
    authorName: string;
    body: string;
    copyTaskId: string;
    box: { id: string; name: string };
    files: readonly Omit<AttachmentRow, 'id'>[];
  },
): Promise<boolean> {
  const ids = args.files.map(() => randomUUID());
  return writeSystemLine(
    async (tx) => {
      const [group] = await q<{ id: string }>(
        tx,
        sql`select id::text as id from messenger_conversations
             where owner_id = ${ownerId}::uuid and kind = 'group' and intake = ${args.kind}
               and ${isNull(messengerConversations.archivedAt)}
             order by created_at, id limit 1`,
      );
      // No group asks for this kind: the copy task is the record.
      if (!group) logger.info(`no live group with the ${args.kind} intake form for a report`);
      return group?.id ?? null;
    },
    async () => ({
      ...SYSTEM_AUTHOR,
      authorName: args.authorName,
      body: fitBody(args.body, 'cut to fit; the whole report is on its task'),
      event: { type: 'desk_copy', taskId: args.copyTaskId, box: args.box },
      attachments: ids,
    }),
    (tx, conv, line) =>
      copyAttachments(
        tx,
        args.files.map((f, i) => ({ ...f, id: ids[i]! })),
        ids,
        conv.id,
        line.id,
        null,
      ),
  );
}

// ── Announcements (0395) ────────────────────────────────────────────────────

/** The refusal of every line but a broadcast in Announcements. */
export const ANNOUNCEMENTS_READ_ONLY =
  'Announcements is read-only: only the Control Center posts here. You can mute it. To answer, message the sender.';

/** The Announcements group's look, as each box makes it. */
const ANNOUNCEMENTS_LOOK = {
  title: 'Announcements',
  icon: '📣',
  info: 'Messages from IT to every person on the fleet. Read-only: to answer, message the sender.',
  announcements: true,
} as const;

/**
 * Every enabled login with an email (or only `loginId`) that holds no row
 * in the box's live Announcements group joins it as a member, reading it
 * from the start. No group yet: nothing. A login that left stays out (its
 * row is there).
 */
export async function joinAnnouncements(
  on: Tx | typeof systemDb,
  ownerId: string,
  loginId?: string,
): Promise<void> {
  const missing = await q<{ conversation_id: string; login_id: string }>(
    on,
    sql`select messenger_conversations.id::text as conversation_id, u.id::text as login_id
          from messenger_conversations
          join auth.users u on u.email is not null and u.disabled_at is null
               ${loginId ? sql`and u.id = ${loginId}::uuid` : sql``}
         where messenger_conversations.owner_id = ${ownerId}::uuid
           and messenger_conversations.announcements
           and ${isNull(messengerConversations.archivedAt)}
           and not exists (select 1 from messenger_participants p
                            where p.conversation_id = messenger_conversations.id
                              and p.kind = 'login' and p.login_id = u.id)`,
  );
  if (missing.length === 0) return;
  await on
    .insert(messengerParticipants)
    .values(
      missing.map((r) => ({
        conversationId: r.conversation_id,
        kind: 'login' as const,
        loginId: r.login_id,
      })),
    )
    .onConflictDoNothing();
}

/**
 * A Control Center broadcast, on the box (the signed `broadcast` case,
 * server/web lib/control/broadcast-box.ts): a system line in the box's one
 * Announcements group, by `by`, the title on its own first line over the
 * text (a chat line is plain text), with the event `announcement` that
 * names the broadcast. The group is made once
 * (under a lock per box) with no admin, and every live login joins it
 * first. A second call with the same broadcast id writes nothing
 * (`already`), under the group's row lock. The system's work; it starts no
 * agent turn.
 */
export async function announcementLine(
  ownerId: string,
  b: { broadcastId: string; title: string | null; body: string; by: string },
): Promise<{ was: 'new' | 'already'; conversationId: string; seq: number | null }> {
  let conversationId = '';
  let seq: number | null = null;
  let already = false;
  await writeSystemLine(
    async (tx) => {
      await advisoryXactLock(tx, `messenger-announcements:${ownerId}`, 'hashtextextended');
      const [found] = await q<{ id: string }>(
        tx,
        sql`select id::text as id from messenger_conversations
             where owner_id = ${ownerId}::uuid and announcements
               and ${isNull(messengerConversations.archivedAt)}`,
      );
      conversationId = found?.id ?? (await insertGroup(tx, ownerId, ownerId, ANNOUNCEMENTS_LOOK));
      await joinAnnouncements(tx, ownerId);
      return conversationId;
    },
    async (tx, conv) => {
      const [prior] = await q<{ seq: string | number }>(
        tx,
        sql`select seq from messenger_messages
             where conversation_id = ${conv.id}::uuid
               and event ->> 'type' = 'announcement'
               and event ->> 'broadcastId' = ${b.broadcastId}
             limit 1`,
      );
      if (prior) {
        already = true;
        seq = num(prior.seq);
        return null;
      }
      const title = b.title?.trim() || null;
      return {
        ...SYSTEM_AUTHOR,
        authorName: b.by.slice(0, 200) || 'IT',
        body: fitBody(title ? `${title}\n\n${b.body}` : b.body, 'cut to fit'),
        event: { type: 'announcement', broadcastId: b.broadcastId, title },
      };
    },
    async (_tx, _conv, line) => {
      seq = line.seq;
    },
  );
  return { was: already ? 'already' : 'new', conversationId, seq };
}

/** A line I sent, as the send answers it. */
async function readBack(
  actor: MessengerActor,
  conversationId: string,
  seq: number,
  created: boolean,
): Promise<{ message: MessengerMessageView; created: boolean }> {
  const [message] = await readMessagesBySeq(actor, conversationId, [seq]);
  if (!message) throw new MessengerNotFoundError();
  return { message, created };
}

/** The reply of a Reply on a `desk_copy` line: one answer per report. When
 *  the copy has an answer already, or I may not edit it, the group hears so
 *  and my line stays in the group. */
async function answerDeskCopy(
  actor: MessengerActor,
  conversationId: string,
  copyTaskId: string,
  body: string,
  seq: number,
): Promise<void> {
  let refusal: string | null = null;
  try {
    const done = await replyToSubmission(actor.ownerId, copyTaskId, {
      note: body
        .trim()
        .slice(0, SUBMISSION_NOTE_MAX)
        .replace(/[\uD800-\uDBFF]$/, ''),
      version: APP_VERSION,
      byLogin: actor.loginId,
    });
    if (!done) refusal = 'The report is gone, so this answer stays here.';
  } catch (err) {
    if (err instanceof ConflictError) {
      refusal = 'This report has its one answer already, so this line stays here.';
    } else if ((err as { code?: string } | null)?.code === '42501') {
      refusal = 'Only who may edit the report may answer it, so this line stays here.';
    } else if (err instanceof InputError) {
      refusal = `This answer did not go back: ${err.message}`;
    } else {
      // The Reply line is stored: a retry would answer it without a new
      // try, so the group hears it now, and the error is logged.
      logger.warn(`answer on copy ${copyTaskId} failed: ${errorMessage(err)}`);
      refusal = 'This answer did not go back. Reply to the report again.';
    }
  }
  if (!refusal) return;
  const text = refusal;
  await writeSystemLine(
    async () => conversationId,
    async () => ({ ...SYSTEM_AUTHOR, body: text, replyToSeq: seq }),
  );
}

/** A system line's author fields. */
const SYSTEM_AUTHOR = {
  authorKind: 'system',
  authorLoginId: null,
  authorName: null,
  via: null,
  mentions: [],
  replyToSeq: null,
  clientMsgId: null,
} as const satisfies Omit<AppendInput, 'body'>;

/**
 * The one door of the IT desk lines (the system's work, no actor): in one
 * transaction, `pick` names the chat, which must be live; `make` gives the
 * line (null: none); `after` adds to it (its files). False when no line
 * was written.
 */
async function writeSystemLine(
  pick: (tx: Tx) => Promise<string | null>,
  make: (tx: Tx, conv: ConversationRow) => Promise<AppendInput | null>,
  after?: (tx: Tx, conv: ConversationRow, line: { id: string; seq: number }) => Promise<void>,
): Promise<boolean> {
  return systemDb.transaction(async (tx) => {
    const id = await pick(tx);
    if (!id || !isUuid(id)) return false;
    const conv = await lockConversation(tx, id);
    if (!conv || conv.archived_at) return false;
    const input = await make(tx, conv);
    if (!input) return false;
    const line = await appendMessageRow(tx, conv, input);
    if (after) await after(tx, conv, line);
    return true;
  });
}

/** The seq of my line in a chat with this client message id, or null. */
async function priorLine(
  tx: Exec,
  conversationId: string,
  self: string,
  clientMsgId: string,
): Promise<number | null> {
  const [prior] = await q<{ seq: string | number }>(
    tx,
    sql`select seq from messenger_messages
         where conversation_id = ${conversationId}::uuid and author_login_id = ${self}::uuid
           and client_msg_id = ${clientMsgId}`,
  );
  return prior ? num(prior.seq) : null;
}

/** A Reply on a copy line, in the handle's group `group`: the answer goes
 *  back to the first chat as a system line, while the sender is still in
 *  it and it is not archived. Else the answer stays in the group, and the
 *  group hears so. In the send's transaction (both rows are locked). */
async function lineBack(
  tx: Tx,
  group: ConversationRow,
  origin: { conversationId: string; seq: number; by: string | null },
  answer: {
    seq: number;
    id: string;
    body: string;
    by: string;
    name: string | null;
    via: MessengerVia | null;
  },
): Promise<void> {
  const first = await lockConversation(tx, origin.conversationId);
  const [sender] =
    first && origin.by
      ? await q<{ left_at: Date | null }>(
          tx,
          sql`select left_at from messenger_participants
               where conversation_id = ${first.id}::uuid and kind = 'login'
                 and login_id = ${origin.by}::uuid`,
        )
      : [];
  if (!first || first.archived_at || !sender || sender.left_at) {
    await appendMessage(tx, group, {
      authorKind: 'system',
      authorLoginId: null,
      authorName: null,
      via: null,
      body: 'The sender left the first chat, so this answer stays in the group.',
      mentions: [],
      replyToSeq: answer.seq,
      clientMsgId: null,
      event: { type: 'intake_sender_left', seq: answer.seq },
    });
    return;
  }
  const handle = group.handle ?? group.title ?? 'group';
  // The answer's files go back with it, as new rows of the first chat.
  const files = await lineAttachments(tx, answer.id);
  const backFiles = files.map(() => randomUUID());
  const back = await appendMessageRow(tx, first, {
    authorKind: 'system',
    authorLoginId: null,
    authorName: answer.name,
    via: answer.via,
    body: fitBody(
      `@${handle}, ${answer.name ?? 'Someone'}: ${answer.body}`,
      `the rest is in @${handle}`,
    ),
    mentions: [],
    replyToSeq: origin.seq,
    clientMsgId: null,
    event: {
      type: 'intake_answer',
      group: { conversationId: group.id, handle, seq: answer.seq },
      by: answer.by,
    },
    attachments: backFiles,
  });
  await copyAttachments(tx, files, backFiles, first.id, back.id, answer.by);
}

/**
 * Send to a handle with no open chat (POST /api/messenger/send, and
 * messenger_send with `to`). A member of the handle's group posts in the
 * group itself. Anyone else posts in their own thread for that address: a
 * group with just them, titled "To @qa", made once and used again (its
 * first line, a `to_thread` system line, names the handle). The line names
 * the handle, so the copy and the line back work as from any chat.
 */
export async function sendMessengerTo(
  actor: MessengerActor,
  to: { handle: string; site?: string | null },
  input: Omit<MessengerSendInput, 'mentions'> & { mentions?: readonly MessengerMention[] },
): Promise<{ conversationId: string; message: MessengerMessageView; created: boolean }> {
  const chat = await openHandleChat(actor, to.handle, to.site);
  const named: MessengerMention = chat.desk
    ? { kind: 'desk', id: chat.desk }
    : { kind: 'handle', id: chat.groupId! };
  const mentions = [...(input.mentions ?? []), named];
  const out = await sendMessengerMessage(actor, chat.conversationId, { ...input, mentions });
  return { conversationId: chat.conversationId, ...out };
}

/** The chat a post to `handle` goes in (POST /api/messenger/to): the
 *  handle's group for a member, else my own "To @handle" thread, made once.
 *  An IT desk (`bugs`, on a linked box; `site` empty or the Control
 *  Center's name) is always my own "To @bugs (IT)" thread. The app opens
 *  it to add files before the first send. */
export async function openHandleChat(
  actor: MessengerActor,
  handle: string,
  site?: string | null,
): Promise<{ conversationId: string; groupId: string | null; member: boolean; desk?: DeskKind }> {
  const desk = typeof handle === 'string' ? deskOfHandle(handle) : null;
  if (desk) {
    if (!itDesksOn()) {
      throw new InputError('This box has no IT desks: it is not linked to a Control Center.');
    }
    checkDeskSite(site);
    const conversationId = await toThread(actor, { desk: desk.kind }, deskLabel(desk.kind));
    return { conversationId, groupId: null, member: false, desk: desk.kind };
  }
  if (site && site.trim()) {
    throw new InputError('A site goes with an IT desk only (bugs, feature, requests).');
  }
  const h = handleText(handle);
  if (!h) throw new InputError('A handle names a group, e.g. "qa".');
  const group = await findHandleGroup(actor, h);
  const conversationId = group.member
    ? group.id
    : await toThread(actor, { conversationId: group.id }, `@${h}`);
  return { conversationId, groupId: group.id, member: group.member };
}

/** The mention a send with `to` adds in an open chat: an IT desk (`bugs`,
 *  on a linked box), else the live group with that handle. */
export async function handleMention(
  actor: MessengerActor,
  handle: string,
  site?: string | null,
): Promise<MessengerMention> {
  const desk = deskOfHandle(handle);
  if (desk) {
    checkDeskSite(site);
    return { kind: 'desk', id: desk.kind };
  }
  if (site && site.trim()) {
    throw new InputError('A site goes with an IT desk only (bugs, feature, requests).');
  }
  return { kind: 'handle', id: (await findHandleGroup(actor, handle)).id };
}

/** The live group with handle `handle` on this box, and whether I am in
 *  it; an InputError when none has it. */
export async function findHandleGroup(
  actor: MessengerActor,
  handle: string,
): Promise<{ id: string; member: boolean }> {
  const h = handleText(handle);
  if (!h) throw new InputError('A handle names a group, e.g. "qa".');
  const [group] = await handleRows(actor, { handle: h });
  if (!group)
    throw new InputError(`No group on this box has the handle @${h} (messenger_directory).`);
  return { id: group.id, member: group.member };
}

/** My own thread for an address, made once (under a lock for the login and
 *  the address, so two sends at once make one): a handle's group, or an IT
 *  desk. `label` is the address as shown (`@qa`, `@bugs (IT)`). */
async function toThread(
  actor: MessengerActor,
  to: { conversationId: string } | { desk: DeskKind },
  label: string,
): Promise<string> {
  takeBudget(actor, 'write');
  const self = actor.loginId.toLowerCase();
  const key = 'desk' in to ? `desk:${to.desk}` : to.conversationId;
  return systemDb.transaction(async (tx) => {
    await advisoryXactLock(tx, `messenger-to:${self}:${key}`, 'hashtextextended');
    const [found] = await q<{ id: string }>(
      tx,
      sql`select c.id::text as id from messenger_conversations c
            join messenger_messages m on m.conversation_id = c.id and m.seq = 1
            join messenger_participants p on p.conversation_id = c.id and p.kind = 'login'
                 and p.login_id = ${self}::uuid and p.left_at is null
           where c.owner_id = ${actor.ownerId}::uuid and c.kind = 'group'
             and c.created_by = ${self}::uuid
             and m.event @> ${JSON.stringify({ type: 'to_thread', to })}::jsonb
           limit 1`,
    );
    if (found) return found.id;
    const madeId = await insertGroup(tx, actor.ownerId, self, { title: `To ${label}` });
    const conv = await lockConversation(tx, madeId);
    await appendMessage(tx, conv!, {
      authorKind: 'system',
      authorLoginId: null,
      authorName: null,
      via: null,
      body: `Your messages to ${label}. The answers come back here.`,
      mentions: [],
      replyToSeq: null,
      clientMsgId: null,
      event: { type: 'to_thread', to },
    });
    return madeId;
  });
}

/** The mentions of a send, each named once: the people and agents of the
 *  chat, the handles (group ids) and at most one IT desk (its kind); the
 *  handles and the desk at most MESSENGER_HANDLES_PER_MESSAGE together. */
function dedupeMentions(list: readonly MessengerMention[]): {
  people: { kind: 'login' | 'agent'; id: string }[];
  handles: string[];
  desk: DeskKind | null;
} {
  const seen = new Set<string>();
  const people: { kind: 'login' | 'agent'; id: string }[] = [];
  const handles: string[] = [];
  const desks = new Set<DeskKind>();
  for (const m of list) {
    if (m && m.kind === 'desk') {
      if (!isMessengerIntakeKind(m.id)) {
        throw new InputError('A desk mention names a desk kind: bug, feature or request.');
      }
      desks.add(m.id);
      continue;
    }
    if (!m || (m.kind !== 'login' && m.kind !== 'agent' && m.kind !== 'handle')) {
      throw new InputError('A mention must be a login, an agent, a handle or an IT desk.');
    }
    const id = uuidOr(String(m.id), 'A mention');
    const k = `${m.kind}:${id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    if (m.kind === 'handle') handles.push(id);
    else people.push({ kind: m.kind, id });
  }
  if (people.length > MESSENGER_PARTICIPANTS_MAX)
    throw new InputError(`A message must mention at most ${MESSENGER_PARTICIPANTS_MAX} people.`);
  if (desks.size > 1) throw new InputError('A message goes to at most one IT desk.');
  if (handles.length + desks.size > MESSENGER_HANDLES_PER_MESSAGE)
    throw new InputError(`A message names at most ${MESSENGER_HANDLES_PER_MESSAGE} handles.`);
  if (desks.size > 0 && !itDesksOn()) {
    throw new InputError('This box has no IT desks: it is not linked to a Control Center.');
  }
  return { people, handles, desk: [...desks][0] ?? null };
}

type LockedMessage = {
  id: string;
  author_kind: string;
  author_login_id: string | null;
  deleted_at: Date | null;
};

async function lockMessage(tx: Tx, conversationId: string, seq: number): Promise<LockedMessage> {
  const [m] = await q<LockedMessage>(
    tx,
    sql`select id::text as id, author_kind, author_login_id::text as author_login_id, deleted_at
          from messenger_messages where conversation_id = ${conversationId}::uuid and seq = ${seq}
          for update`,
  );
  if (!m) throw new MessengerNotFoundError('Message not found in this chat.');
  return m;
}

/** Keep the conversation's preview right when its last message changes. */
export async function refreshPreviewIfLast(
  tx: Tx,
  conv: ConversationRow,
  seq: number,
): Promise<void> {
  if (seq !== num(conv.last_seq)) return;
  const [m] = await q<{
    author_name: string | null;
    body: string;
    author_kind: MessengerAuthorKind;
    deleted_at: Date | null;
  }>(
    tx,
    sql`select author_name, body, author_kind, deleted_at from messenger_messages
         where conversation_id = ${conv.id}::uuid and seq = ${seq}`,
  );
  if (!m) return;
  await tx
    .update(messengerConversations)
    .set({
      lastPreview: {
        authorName: m.author_name,
        text: m.deleted_at ? '' : previewOf(m.body),
        authorKind: m.author_kind,
      },
    })
    .where(eq(messengerConversations.id, conv.id));
}

/** Edit my own message (PATCH .../messages/:seq): edited_at set. An
 *  agent's message is never edited. */
export async function editMessengerMessage(
  actor: MessengerActor,
  conversationId: string,
  seq: number,
  body: string,
): Promise<MessengerMessageView> {
  takeBudget(actor, 'write');
  const s = seqOr(seq, 'seq');
  if (typeof body !== 'string' || body.trim() === '') {
    throw new InputError('A message must have some text.');
  }
  if (body.length > MESSENGER_BODY_MAX) {
    throw new InputError(`A message is at most ${MESSENGER_BODY_MAX} characters.`);
  }
  const sb = await switchboard();
  await systemDb.transaction(async (tx) => {
    const { conv, me } = await lockForActor(tx, actor, conversationId);
    if (s <= Math.max(num(me.cleared_before_seq), num(me.from_seq)))
      throw new MessengerNotFoundError('Message not found in this chat.');
    const m = await lockMessage(tx, conv.id, s);
    if (m.author_kind !== 'login' || m.author_login_id !== actor.loginId.toLowerCase()) {
      throw new MessengerRefusedError('You can only edit your own messages.');
    }
    if (m.deleted_at) throw new MessengerRefusedError('A deleted message cannot be edited.');
    await tx
      .update(messengerMessages)
      .set({ body, editedAt: sql`now()` })
      .where(eq(messengerMessages.id, m.id));
    if (conv.remote) {
      if (!sb) throw new MessengerRefusedError(SWITCHBOARD_OFF);
      await sb.queueChange(tx, conv, actor.loginId, { id: m.id, kind: 'edit', body });
    }
    await refreshPreviewIfLast(tx, conv, s);
  });
  const [message] = await readMessagesBySeq(actor, conversationId, [s]);
  if (!message) throw new MessengerNotFoundError('Message not found in this chat.');
  return message;
}

/** Delete a message for everyone (soft: body blanked, deleted_at set): the
 *  author, or a group admin for any message of the group. */
export async function deleteMessengerMessage(
  actor: MessengerActor,
  conversationId: string,
  seq: number,
): Promise<void> {
  takeBudget(actor, 'write');
  const s = seqOr(seq, 'seq');
  const sb = await switchboard();
  await systemDb.transaction(async (tx) => {
    const { conv, me } = await lockForActor(tx, actor, conversationId);
    if (s <= Math.max(num(me.cleared_before_seq), num(me.from_seq)))
      throw new MessengerNotFoundError('Message not found in this chat.');
    const m = await lockMessage(tx, conv.id, s);
    if (m.deleted_at) return;
    const mine = m.author_kind === 'login' && m.author_login_id === actor.loginId.toLowerCase();
    const groupAdmin = conv.kind === 'group' && me.admin;
    if (!mine && !groupAdmin) {
      throw new MessengerRefusedError('You can only delete your own messages.');
    }
    await tx
      .update(messengerMessages)
      .set({ body: '', mentions: [], attachments: [], deletedAt: sql`now()` })
      .where(eq(messengerMessages.id, m.id));
    await tx.delete(messengerReactions).where(eq(messengerReactions.messageId, m.id));
    if (conv.remote) {
      if (!sb) throw new MessengerRefusedError(SWITCHBOARD_OFF);
      await sb.queueChange(tx, conv, actor.loginId, { id: m.id, kind: 'delete' });
    }
    await refreshPreviewIfLast(tx, conv, s);
  });
}

/** Toggle one emoji of mine on a message (POST .../messages/:seq/reactions).
 *  Answers whether the reaction is now on. */
export async function toggleMessengerReaction(
  actor: MessengerActor,
  conversationId: string,
  seq: number,
  emoji: string,
): Promise<{ on: boolean }> {
  takeBudget(actor, 'write');
  const s = seqOr(seq, 'seq');
  const e = typeof emoji === 'string' ? emoji.trim() : '';
  if (e === '' || e.length > MESSENGER_EMOJI_MAX || /\s/.test(e)) {
    throw new InputError('A reaction must be one emoji.');
  }
  const self = actor.loginId.toLowerCase();
  return systemDb.transaction(async (tx) => {
    const { conv, me } = await lockForActor(tx, actor, conversationId);
    if (s <= Math.max(num(me.cleared_before_seq), num(me.from_seq)))
      throw new MessengerNotFoundError('Message not found in this chat.');
    const m = await lockMessage(tx, conv.id, s);
    if (m.deleted_at) throw new MessengerRefusedError('A deleted message takes no reaction.');
    if (conv.remote) throw new MessengerRefusedError('A reaction does not reach another box.');
    const gone = await tx
      .delete(messengerReactions)
      .where(
        and(
          eq(messengerReactions.messageId, m.id),
          eq(messengerReactions.loginId, self),
          eq(messengerReactions.emoji, e),
        ),
      )
      .returning({ emoji: messengerReactions.emoji });
    if (gone.length > 0) return { on: false };
    await tx.insert(messengerReactions).values({ messageId: m.id, loginId: self, emoji: e });
    return { on: true };
  });
}

// ── Cursors, clear, mute ─────────────────────────────────────────────────────

/** Move my read cursor forward to `seq` (never back, never past the last
 *  seq I may read). Answers the cursor. One update of my own row with
 *  greatest(): it takes no lock on the conversation, so a read never waits
 *  for the sends. */
export async function markMessengerRead(
  actor: MessengerActor,
  conversationId: string,
  seq: number,
): Promise<{ lastReadSeq: number }> {
  takeBudget(actor, 'write');
  const s = seqOr(seq, 'seq');
  const c = uuidOr(conversationId, 'The conversation');
  const P = messengerParticipants;
  const mine = and(
    eq(P.conversationId, c),
    eq(P.kind, 'login'),
    eq(P.loginId, actor.loginId),
    sql`exists (select 1 from messenger_conversations k
                 where k.id = ${P.conversationId} and k.owner_id = ${actor.ownerId}::uuid)`,
  );
  // The furthest I may read: my leave, else the conversation's last seq.
  const cap = sql`least(${s}::bigint, coalesce(${P.leftSeq},
    (select k.last_seq from messenger_conversations k where k.id = ${P.conversationId})))`;
  // One statement: greatest() keeps the cursor from moving back, and an
  // unchanged cursor raises no event (the trigger compares the values).
  const [row] = await systemDb
    .update(P)
    .set({ lastReadSeq: sql`greatest(${P.lastReadSeq}, ${cap})` })
    .where(mine)
    .returning({ lastReadSeq: P.lastReadSeq });
  if (!row) throw new MessengerNotFoundError();
  return { lastReadSeq: num(row.lastReadSeq) };
}

/** Clear for me: I see nothing up to the last seq;
 *  nobody else is affected; my unread resets. */
export async function clearMessengerForMe(
  actor: MessengerActor,
  conversationId: string,
): Promise<{ clearedBeforeSeq: number }> {
  takeBudget(actor, 'write');
  return systemDb.transaction(async (tx) => {
    const { conv, me } = await lockForActor(tx, actor, conversationId, { live: false });
    const upTo = Math.max(
      me.left_at ? num(me.left_seq) : num(conv.last_seq),
      num(me.cleared_before_seq),
    );
    await tx
      .update(messengerParticipants)
      .set({
        clearedBeforeSeq: upTo,
        lastReadSeq: Math.max(upTo, num(me.last_read_seq)),
      })
      .where(eq(messengerParticipants.id, me.id));
    return { clearedBeforeSeq: upTo };
  });
}

export type MessengerPatchInput = {
  title?: string | null;
  icon?: string | null;
  color?: string | null;
  info?: string | null;
  /** A group's handle and intake form (0394): its admins'. */
  handle?: string | null;
  intake?: string | null;
  muted?: boolean;
};

/** PATCH /api/messenger/c/:id: the title, the icon, the colour and the
 *  info (group admins; a change of any raises the room's participants
 *  event; a title or info change writes a system line too), and my own
 *  mute. The picture, the workspace and the agent are not set here. */
export async function patchMessengerConversation(
  actor: MessengerActor,
  conversationId: string,
  input: MessengerPatchInput,
): Promise<void> {
  takeBudget(actor, 'write');
  const icon = lookIcon(input.icon);
  const color = lookColor(input.color);
  const info = infoText(input.info);
  const handle = handleText(input.handle);
  const intake = intakeKind(input.intake);
  const look = icon !== undefined || color !== undefined;
  await conflictOnUnique(HANDLE_TAKEN, () =>
    systemDb.transaction(async (tx) => {
      const { conv, me } = await lockForActor(tx, actor, conversationId, {
        live:
          input.title !== undefined ||
          info !== undefined ||
          handle !== undefined ||
          intake !== undefined ||
          look,
      });
      if (handle !== undefined) {
        // The same rights and the same record as a rename: a group admin,
        // and a system line in the group when it changes.
        requireGroupAdmin(conv, me);
        if (handle !== conv.handle) {
          if (handle) await handleFree(tx, actor.ownerId, handle, conv.id);
          await tx
            .update(messengerConversations)
            .set({ handle })
            .where(eq(messengerConversations.id, conv.id));
          const names = await loginNames([actor.loginId], tx);
          await systemLine(
            tx,
            conv,
            `${names.get(actor.loginId) ?? 'Someone'} ${handle ? HANDLE_SET + handle : HANDLE_CLEARED}.`,
          );
        }
      }
      if (intake !== undefined) {
        requireGroupAdmin(conv, me);
        if (intake !== conv.intake) {
          await tx
            .update(messengerConversations)
            .set({ intake })
            .where(eq(messengerConversations.id, conv.id));
          const names = await loginNames([actor.loginId], tx);
          await systemLine(
            tx,
            conv,
            `${names.get(actor.loginId) ?? 'Someone'} ${intake ? `${INTAKE_SET}"${intake}"` : INTAKE_CLEARED}.`,
          );
        }
      }
      if (look) {
        requireGroupAdmin(conv, me);
        await tx
          .update(messengerConversations)
          .set({
            ...(icon !== undefined ? { icon } : {}),
            ...(color !== undefined ? { color } : {}),
          })
          .where(eq(messengerConversations.id, conv.id));
      }
      if (input.title !== undefined) {
        requireGroupAdmin(conv, me);
        const title = (input.title ?? '').trim() || null;
        if (title && title.length > MESSENGER_TITLE_MAX) {
          throw new InputError(`A title is at most ${MESSENGER_TITLE_MAX} characters.`);
        }
        if (title !== conv.title) {
          await tx
            .update(messengerConversations)
            .set({ title })
            .where(eq(messengerConversations.id, conv.id));
          const names = await loginNames([actor.loginId], tx);
          await systemLine(
            tx,
            conv,
            `${names.get(actor.loginId) ?? 'Someone'} renamed the group${title ? ` to "${title}"` : ''}.`,
          );
        }
      }
      if (info !== undefined) {
        // The same rights and the same record as a title change: a group
        // admin, and a system line in the group (the audit row) when the
        // text changes. The text itself stays out of the line.
        requireGroupAdmin(conv, me);
        if (info !== conv.info) {
          await tx
            .update(messengerConversations)
            .set({ info })
            .where(eq(messengerConversations.id, conv.id));
          const names = await loginNames([actor.loginId], tx);
          await systemLine(
            tx,
            conv,
            `${names.get(actor.loginId) ?? 'Someone'} ${info ? 'changed' : 'cleared'} the group's info.`,
          );
        }
      }
      if (input.muted !== undefined && input.muted !== me.muted) {
        await tx
          .update(messengerParticipants)
          .set({ muted: input.muted === true })
          .where(eq(messengerParticipants.id, me.id));
      }
    }),
  );
}

/** Delete history for everyone: a group admin removes
 *  every message of the group, or those older than `before`. A system line
 *  records it. A direct chat has no delete-for-everyone in V1.
 *
 *  The deleted part is every seq up to a ceiling (the newest older than
 *  `before`), so what is left is one run of seqs. In the same transaction
 *  every participant's clear moves up to the ceiling (the unread and the
 *  mention count only what is left), and a `history` event tells each
 *  stream to load the chat again: a deleted row raises no message event. */
export async function deleteMessengerHistory(
  actor: MessengerActor,
  conversationId: string,
  before?: Date | null,
): Promise<{ deleted: number }> {
  takeBudget(actor, 'write');
  if (before && Number.isNaN(before.getTime())) throw new InputError('before must be a date.');
  return systemDb.transaction(async (tx) => {
    const { conv, me } = await lockForActor(tx, actor, conversationId);
    requireGroupAdmin(conv, me);
    const [top] = await q<{ ceiling: string | number | null }>(
      tx,
      sql`select max(seq) as ceiling from messenger_messages
           where conversation_id = ${conv.id}::uuid
             ${before ? sql`and created_at < ${before.toISOString()}::timestamptz` : sql``}`,
    );
    const ceiling = numOrNull(top?.ceiling);
    let deleted = 0;
    if (ceiling !== null) {
      const gone = await tx
        .delete(messengerMessages)
        .where(
          and(eq(messengerMessages.conversationId, conv.id), lte(messengerMessages.seq, ceiling)),
        )
        .returning({ id: messengerMessages.id });
      deleted = gone.length;
      await tx
        .update(messengerParticipants)
        .set({ clearedBeforeSeq: ceiling })
        .where(
          and(
            eq(messengerParticipants.conversationId, conv.id),
            lt(messengerParticipants.clearedBeforeSeq, ceiling),
          ),
        );
      await tx.execute(
        sql`select pg_notify('messenger_changed', ${JSON.stringify({ c: conv.id, seq: ceiling, kind: 'history', actor: actor.loginId.toLowerCase() })})`,
      );
    }
    const names = await loginNames([actor.loginId], tx);
    await systemLine(
      tx,
      conv,
      `${names.get(actor.loginId) ?? 'Someone'} deleted the history${
        before ? ` before ${before.toISOString().slice(0, 10)}` : ''
      }.`,
    );
    return { deleted };
  });
}

// ── Membership ───────────────────────────────────────────────────────────────

/** Add logins to a group (a group admin). Each must be in the actor's
 *  directory; one who left comes back (and reads the group again). */
export async function addMessengerParticipants(
  actor: MessengerActor,
  conversationId: string,
  loginIds: readonly string[],
): Promise<{ added: string[] }> {
  takeBudget(actor, 'write');
  const self = actor.loginId.toLowerCase();
  const ids = [...new Set(loginIds.map((l) => uuidOr(l, 'A participant')))].filter(
    (l) => l !== self,
  );
  if (ids.length === 0) throw new InputError('Name at least one login to add (pass logins).');
  const reach = await peopleVisibleTo(actor, { only: ids, limit: 500 });
  if (reach.length !== ids.length) {
    throw new MessengerRefusedError('You can only add people who share a workspace with you.');
  }
  return systemDb.transaction(async (tx) => {
    const { conv, me } = await lockForActor(tx, actor, conversationId);
    requireGroupAdmin(conv, me);
    if (conv.agent_id) {
      // A group with an agent takes only users of its workspace.
      throw new MessengerRefusedError(
        'This group has an agent; adding people arrives with agents in groups.',
      );
    }
    const rows = await q<{ login_id: string; left_at: Date | null }>(
      tx,
      sql`select login_id::text as login_id, left_at from messenger_participants
           where conversation_id = ${conv.id}::uuid and kind = 'login'`,
    );
    const liveCount = rows.filter((p) => !p.left_at).length;
    const byId = new Map(rows.map((p) => [p.login_id, p]));
    const added = ids.filter((id) => !byId.get(id) || byId.get(id)!.left_at);
    if (liveCount + added.length > MESSENGER_PARTICIPANTS_MAX) {
      throw new InputError(`A group holds at most ${MESSENGER_PARTICIPANTS_MAX} people.`);
    }
    if (added.length === 0) return { added: [] };
    const names = await loginNames([self, ...added], tx);
    // An added login reads from this line on (from_seq), never the history
    // before it or the gap while it was out.
    const line = await systemLine(
      tx,
      conv,
      `${names.get(self) ?? 'Someone'} added ${added.map((a) => names.get(a) ?? 'someone').join(', ')}.`,
    );
    await tx
      .insert(messengerParticipants)
      .values(
        added.map((id) => ({
          conversationId: conv.id,
          kind: 'login' as const,
          loginId: id,
          addedBy: self,
          fromSeq: line - 1,
          lastReadSeq: line - 1,
        })),
      )
      .onConflictDoUpdate({
        target: [messengerParticipants.conversationId, messengerParticipants.loginId],
        targetWhere: sql`${messengerParticipants.kind} = 'login'`,
        set: {
          leftAt: null,
          leftSeq: null,
          admin: false,
          joinedAt: sql`now()`,
          addedBy: self,
          fromSeq: line - 1,
          lastReadSeq: line - 1,
        },
      });
    return { added };
  });
}

/** Remove a login from a group (a group admin; not oneself: leave). The
 *  removed login keeps reading up to the line that says it was removed. */
export async function removeMessengerParticipant(
  actor: MessengerActor,
  conversationId: string,
  loginId: string,
): Promise<void> {
  takeBudget(actor, 'write');
  const target = uuidOr(loginId, 'The participant');
  if (target === actor.loginId.toLowerCase()) {
    throw new InputError('To go yourself, leave the chat: you must not remove yourself.');
  }
  const room = await systemDb.transaction(async (tx) => {
    const { conv, me } = await lockForActor(tx, actor, conversationId);
    requireGroupAdmin(conv, me);
    const [p] = await q<{ id: string; left_at: Date | null }>(
      tx,
      sql`select id::text as id, left_at from messenger_participants
           where conversation_id = ${conv.id}::uuid and kind = 'login' and login_id = ${target}::uuid`,
    );
    if (!p || p.left_at) throw new MessengerNotFoundError('Participant not found in this chat.');
    const names = await loginNames([actor.loginId, target], tx);
    const seq = await systemLine(
      tx,
      conv,
      `${names.get(actor.loginId) ?? 'Someone'} removed ${names.get(target) ?? 'someone'}.`,
    );
    await tx
      .update(messengerParticipants)
      .set({ leftAt: sql`now()`, leftSeq: seq, admin: false })
      .where(eq(messengerParticipants.id, p.id));
    return dropFromOpenCall(tx, conv.id, target);
  });
  await dropFromRoom(room, target);
}

/** Leave a group (anyone; a direct chat cannot be left, only cleared). The
 *  last admin who leaves hands admin to the longest-standing member; a
 *  group with no login left is archived. */
export async function leaveMessengerConversation(
  actor: MessengerActor,
  conversationId: string,
): Promise<void> {
  takeBudget(actor, 'write');
  const room = await systemDb.transaction(async (tx) => {
    const { conv, me } = await lockForActor(tx, actor, conversationId);
    if (conv.kind !== 'group') {
      throw new MessengerRefusedError('A direct chat cannot be left; clear it instead.');
    }
    const names = await loginNames([actor.loginId], tx);
    const seq = await systemLine(tx, conv, `${names.get(actor.loginId) ?? 'Someone'} left.`);
    await tx
      .update(messengerParticipants)
      .set({ leftAt: sql`now()`, leftSeq: seq, admin: false })
      .where(eq(messengerParticipants.id, me.id));
    const rest = await q<{ id: string; admin: boolean }>(
      tx,
      sql`select id::text as id, admin from messenger_participants
           where conversation_id = ${conv.id}::uuid and kind = 'login' and left_at is null
           order by joined_at, id`,
    );
    if (rest.length === 0) {
      await tx
        .update(messengerConversations)
        .set({ archivedAt: sql`now()` })
        .where(eq(messengerConversations.id, conv.id));
    } else if (!rest.some((p) => p.admin)) {
      await tx
        .update(messengerParticipants)
        .set({ admin: true })
        .where(eq(messengerParticipants.id, rest[0]!.id));
    }
    return dropFromOpenCall(tx, conv.id, actor.loginId);
  });
  await dropFromRoom(room, actor.loginId);
}

// ── Favourites ───────────────────────────────────────────────────────────────

/** Pin a conversation (I hold a participant row in it) or an agent thread
 *  (an agent I may chat with); "not found" for any other. */
export async function setMessengerFavourite(
  actor: MessengerActor,
  kind: 'conversation' | 'agent',
  refId: string,
  rank = 0,
): Promise<void> {
  takeBudget(actor, 'write');
  const ref = uuidOr(refId, 'The pin');
  if (kind !== 'conversation' && kind !== 'agent') {
    throw new InputError('kind must be "conversation" or "agent".');
  }
  if (!Number.isSafeInteger(rank) || rank < 0 || rank > 1_000_000) {
    throw new InputError('rank must be a whole number from 0 to 1000000.');
  }
  if (kind === 'conversation') {
    const [p] = await q<{ ok: number }>(
      systemDb,
      sql`select 1 as ok from messenger_participants p
            join messenger_conversations c on c.id = p.conversation_id
           where p.conversation_id = ${ref}::uuid and p.kind = 'login'
             and p.login_id = ${actor.loginId}::uuid and c.owner_id = ${actor.ownerId}::uuid`,
    );
    if (!p) throw new MessengerNotFoundError();
  } else {
    const agents = await messengerChatAgents(actor.ownerId, actor.loginId);
    if (!agents.some((a) => a.id === ref))
      throw new MessengerNotFoundError('Agent not found among the agents you may chat with.');
  }
  await systemDb
    .insert(messengerFavourites)
    .values({ loginId: actor.loginId, kind, refId: ref, rank })
    .onConflictDoUpdate({
      target: [messengerFavourites.loginId, messengerFavourites.kind, messengerFavourites.refId],
      set: { rank },
    });
}

export async function removeMessengerFavourite(
  actor: MessengerActor,
  kind: 'conversation' | 'agent',
  refId: string,
): Promise<void> {
  takeBudget(actor, 'write');
  const ref = uuidOr(refId, 'The pin');
  if (kind !== 'conversation' && kind !== 'agent') {
    throw new InputError('kind must be "conversation" or "agent".');
  }
  await systemDb
    .delete(messengerFavourites)
    .where(
      and(
        eq(messengerFavourites.loginId, actor.loginId),
        eq(messengerFavourites.kind, kind),
        eq(messengerFavourites.refId, ref),
      ),
    );
}

// ── Reads (the login's scope: row security, and the login in every WHERE) ───

type MessageRow = {
  id: string;
  conversation_id: string;
  seq: string | number;
  author_kind: MessengerAuthorKind;
  author_login_id: string | null;
  author_agent_id: string | null;
  author_name: string | null;
  via: string | null;
  body: string;
  attachments: string[] | null;
  mentions: MessengerMention[] | null;
  reply_to_seq: string | number | null;
  client_msg_id: string | null;
  status: 'complete' | 'pending' | 'failed';
  event: MessengerEventJson | null;
  delivery: MessengerDelivery | null;
  error: string | null;
  edited_at: Date | null;
  deleted_at: Date | null;
  created_at: Date;
};

/**
 * My participant rows (of one conversation, or all with `c` null), each
 * with the conversation's tail as I may see it: `last_seq` capped at my
 * leave, and for a leaver no `last_message_at` and no `last_preview`. In a
 * scope the workspace role reads neither the tail nor any cursor column
 * (migration 0336): mantle_messenger_mine answers them, for the scope's own
 * login. Outside a scope (the admin pool) the same rows inline. Both name
 * the login again.
 */
function MINE(actor: MessengerActor, c: string | null): SQL {
  const one = c === null ? sql`null::uuid` : sql`${c}::uuid`;
  if (currentWorkspaceScope()) {
    return sql`(select * from mantle_messenger_mine(${one}) x
                 where x.login_id = ${actor.loginId}::uuid)`;
  }
  return sql`(select p.conversation_id, p.login_id, p.admin, p.joined_at, p.left_at, p.left_seq,
                     p.last_read_seq, p.mention_seq, p.cleared_before_seq, p.from_seq, p.muted,
                     case when p.left_at is null then k.last_seq
                          else least(k.last_seq, p.left_seq) end as last_seq,
                     case when p.left_at is null then k.last_message_at end as last_message_at,
                     case when p.left_at is null then k.last_preview end as last_preview
                from messenger_participants p
                join messenger_conversations k on k.id = p.conversation_id
               where p.kind = 'login' and p.login_id = ${actor.loginId}::uuid
                 and (${one} is null or p.conversation_id = ${one}))`;
}

/** The window of seqs a login may see in a conversation: after its clear
 *  and its add line, up to its leave. */
const MY_WINDOW = (actor: MessengerActor, c: string) => sql`
  join ${MINE(actor, c)} me
    on me.conversation_id = m.conversation_id
   and m.seq > me.cleared_before_seq
   and m.seq > me.from_seq
   and (me.left_at is null or m.seq <= me.left_seq)`;

async function decorate(
  actor: MessengerActor,
  rows: MessageRow[],
): Promise<MessengerMessageView[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const reactions = await q<{
    message_id: string;
    emoji: string;
    count: string | number;
    mine: boolean;
  }>(
    db,
    sql`select message_id::text as message_id, emoji, count(*) as count,
               bool_or(login_id = ${actor.loginId}::uuid) as mine
          from messenger_reactions where message_id = any(${uuidArray(ids)})
         group by message_id, emoji order by min(created_at)`,
  );
  const fileIds = [...new Set(rows.flatMap((r) => (r.deleted_at ? [] : (r.attachments ?? []))))];
  const fileRows = fileIds.length
    ? await q<{ id: string; name: string; mime: string; bytes: string | number; kind: string }>(
        db,
        sql`select id::text as id, name, mime, bytes, kind from messenger_attachments
             where id = any(${uuidArray(fileIds)})
               and conversation_id = any(${uuidArray([...new Set(rows.map((r) => r.conversation_id))])})`,
      )
    : [];
  const files = new Map(
    fileRows.map((f) => [
      f.id,
      {
        id: f.id,
        name: f.name,
        mime: f.mime,
        bytes: num(f.bytes),
        kind: (f.kind === 'image' ? 'image' : 'file') as 'image' | 'file',
      },
    ]),
  );
  const statuses = await deskStatuses(actor.ownerId, rows);
  const byMessage = new Map<string, MessengerMessageView['reactions']>();
  for (const r of reactions) {
    const list = byMessage.get(r.message_id) ?? [];
    list.push({ emoji: r.emoji, count: num(r.count), mine: r.mine === true });
    byMessage.set(r.message_id, list);
  }
  return rows.map((r) => ({
    id: r.id,
    conversationId: r.conversation_id,
    seq: num(r.seq),
    authorKind: r.author_kind,
    authorId: r.author_login_id ?? r.author_agent_id ?? null,
    authorName: r.author_name,
    via: r.via,
    body: r.deleted_at ? '' : r.body,
    attachments: r.attachments ?? [],
    files: r.deleted_at
      ? []
      : (r.attachments ?? []).flatMap((id) => {
          const f = files.get(id);
          return f ? [f] : [];
        }),
    mentions: (r.mentions ?? []).map((m) =>
      m.kind === 'desk' && m.taskId
        ? { ...m, status: statuses.get(m.taskId.toLowerCase()) ?? 'sent' }
        : m,
    ),
    replyToSeq: numOrNull(r.reply_to_seq),
    clientMsgId: r.client_msg_id,
    status: r.status,
    event: r.event ?? null,
    delivery: r.delivery ?? null,
    deliveryError: r.delivery === 'failed' ? r.error : null,
    editedAt: isoOrNull(r.edited_at),
    deletedAt: isoOrNull(r.deleted_at),
    createdAt: iso(r.created_at),
    reactions: byMessage.get(r.id) ?? [],
  }));
}

/** Where the reports of desk mentions stand (deskStatusOf), by task id:
 *  the system's read of the tasks' blocks, as every reader of the line
 *  sees the status, not only its sender. */
async function deskStatuses(
  ownerId: string,
  rows: readonly MessageRow[],
): Promise<Map<string, 'sent' | 'received' | 'answered'>> {
  const ids = [
    ...new Set(
      rows.flatMap((r) =>
        (r.mentions ?? []).flatMap((m) =>
          m.kind === 'desk' && m.taskId && isUuid(m.taskId) ? [m.taskId.toLowerCase()] : [],
        ),
      ),
    ),
  ];
  if (ids.length === 0) return new Map();
  const found = await q<{ id: string; block: Record<string, unknown> | null }>(
    systemDb,
    sql`select id::text as id, data -> 'submission' as block from nodes
         where id = any(${uuidArray(ids)}) and owner_id = ${ownerId}::uuid and type = 'task'`,
  );
  return new Map(found.map((f) => [f.id, deskStatusOf(f.block)]));
}

const MESSAGE_COLUMNS = sql`m.id::text as id, m.conversation_id::text as conversation_id, m.seq,
  m.author_kind, m.author_login_id::text as author_login_id, m.author_agent_id::text as author_agent_id,
  m.author_name, m.via, m.body, m.attachments, m.mentions, m.reply_to_seq, m.client_msg_id, m.status,
  m.event, m.delivery, m.error, m.edited_at, m.deleted_at, m.created_at`;

async function readMessagesBySeq(
  actor: MessengerActor,
  conversationId: string,
  seqs: readonly number[],
): Promise<MessengerMessageView[]> {
  const rows = await q<MessageRow>(
    db,
    sql`select ${MESSAGE_COLUMNS} from messenger_messages m ${MY_WINDOW(actor, conversationId)}
         where m.conversation_id = ${conversationId}::uuid
           and m.seq = any(${`{${seqs.join(',')}}`}::bigint[])
         order by m.seq`,
  );
  return decorate(actor, rows);
}

export type MessengerPageInput = {
  beforeSeq?: number | null;
  afterSeq?: number | null;
  limit?: number | null;
  /** Leave out my own messages sent through this credential (a via_ref;
   *  null: those sent with none). Absent: keep them all. messenger_wait. */
  skipOwnVia?: string | null;
};

/**
 * GET /api/messenger/c/:id/messages: oldest first in the window, `limit`
 * (default 20, at most 100) at a time.
 *  - neither cursor: the last `limit`;
 *  - before_seq: the `limit` below it (scrolling up); `hasMore`: there are
 *    older ones;
 *  - after_seq: the `limit` after it (the catch-up). `hasMore`: there are
 *    newer ones, and `lastSeq` is then the highest seq of this page, so the
 *    next after_seq misses nothing; without more, `lastSeq` is the last seq
 *    I may read.
 */
export async function listMessengerMessages(
  actor: MessengerActor,
  conversationId: string,
  input: MessengerPageInput = {},
): Promise<{ messages: MessengerMessageView[]; lastSeq: number; hasMore: boolean }> {
  const c = uuidOr(conversationId, 'The conversation');
  const limit = Math.min(
    Math.max(Math.trunc(input.limit ?? MESSENGER_PAGE_DEFAULT), 1),
    MESSENGER_PAGE_MAX,
  );
  const [conv] = await q<{ last_seq: string | number }>(
    db,
    sql`select me.last_seq
          from messenger_conversations c
          join ${MINE(actor, c)} me on me.conversation_id = c.id
         where c.id = ${c}::uuid and c.owner_id = ${actor.ownerId}::uuid`,
  );
  if (!conv) throw new MessengerNotFoundError();
  let rows: MessageRow[];
  if (input.afterSeq != null) {
    const after = seqOr(input.afterSeq, 'after_seq');
    const skip =
      input.skipOwnVia !== undefined
        ? sql`and not (m.author_kind = 'login' and m.author_login_id = ${actor.loginId}::uuid
                       and m.via_ref is not distinct from ${input.skipOwnVia})`
        : sql``;
    rows = await q<MessageRow>(
      db,
      sql`select ${MESSAGE_COLUMNS} from messenger_messages m ${MY_WINDOW(actor, c)}
           where m.conversation_id = ${c}::uuid and m.seq > ${after} ${skip}
           order by m.seq asc limit ${limit + 1}`,
    );
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    return {
      messages: await decorate(actor, page),
      // A send between the two reads can land in the page: never below it.
      lastSeq: hasMore
        ? num(page[page.length - 1]!.seq)
        : Math.max(num(conv.last_seq), page.length ? num(page[page.length - 1]!.seq) : 0),
      hasMore,
    };
  }
  const before = input.beforeSeq != null ? seqOr(input.beforeSeq, 'before_seq') : null;
  rows = await q<MessageRow>(
    db,
    sql`select ${MESSAGE_COLUMNS} from messenger_messages m ${MY_WINDOW(actor, c)}
         where m.conversation_id = ${c}::uuid ${before !== null ? sql`and m.seq < ${before}` : sql``}
         order by m.seq desc limit ${limit + 1}`,
  );
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit).reverse();
  const top = page.length ? num(page[page.length - 1]!.seq) : 0;
  return {
    messages: await decorate(actor, page),
    lastSeq: Math.max(num(conv.last_seq), top),
    hasMore,
  };
}

type ParticipantReadRow = {
  conversation_id: string;
  kind: 'login' | 'agent';
  id: string;
  admin: boolean;
  left_at: Date | null;
};

/**
 * The people of each conversation as `actor` may see them: never one who
 * left before the actor joined; for a conversation it left, only those
 * added before it left, and a later leave shown as not yet (the title and
 * admin flags are the room's current ones). Judged by seqs. In a scope
 * mantle_messenger_people answers it (the workspace role reads no left_at,
 * 0336); outside one the same rows inline (people.ts roomPeopleSql).
 */
function PEOPLE(actor: MessengerActor, conversationIds: readonly string[]): SQL {
  const cs = uuidArray(conversationIds);
  if (currentWorkspaceScope()) return sql`mantle_messenger_people(${cs})`;
  return roomPeopleSql(actor.loginId, cs);
}

/** The people of each conversation as `actor` may see them (PEOPLE).
 *  `described`: each login with its description too (one conversation's
 *  view; a list's rows leave it out, to stay small). */
async function participantsOf(
  actor: MessengerActor,
  conversationIds: readonly string[],
  opts: { described?: boolean } = {},
): Promise<Map<string, MessengerParticipantView[]>> {
  const out = new Map<string, MessengerParticipantView[]>();
  if (conversationIds.length === 0) return out;
  const rows = await q<ParticipantReadRow>(
    db,
    sql`select x.conversation_id::text as conversation_id, x.kind, x.id::text as id, x.admin,
               x.left_at
          from ${PEOPLE(actor, conversationIds)} x
         order by x.joined_at, x.id`,
  );
  const [ln, an] = await Promise.all([
    loginFaces(actor, [...new Set(rows.filter((r) => r.kind === 'login').map((r) => r.id))]),
    agentFaces(actor.ownerId, [
      ...new Set(rows.filter((r) => r.kind === 'agent').map((r) => r.id)),
    ]),
  ]);
  for (const r of rows) {
    const list = out.get(r.conversation_id) ?? [];
    const base = { kind: r.kind, id: r.id, admin: r.admin, leftAt: isoOrNull(r.left_at) };
    if (r.kind === 'login') {
      const f = ln.get(r.id);
      list.push({
        ...base,
        name: f?.name ?? 'Someone',
        avatar: f?.avatar ?? null,
        photoVersion: f?.photoVersion ?? null,
        ...(opts.described ? { description: f?.description ?? null } : {}),
      });
    } else {
      const f = an.get(r.id);
      list.push({ ...base, name: f?.name ?? 'Someone', avatar: f?.avatar ?? null });
    }
    out.set(r.conversation_id, list);
  }
  return out;
}

/** The other person of a chat with another box, as a participant: they hold
 *  no row here. */
function remoteParticipant(remote: MessengerRemoteJson | null): MessengerParticipantView[] {
  if (!remote) return [];
  return [
    {
      kind: 'remote',
      id: `${remote.site}/${remote.login}`,
      name: remote.name,
      site: remote.siteName,
      admin: false,
      leftAt: null,
      avatar: null,
      photoVersion: null,
    },
  ];
}

/** GET /api/messenger/c/:id: one conversation, its participants and my row. */
export async function getMessengerConversation(
  actor: MessengerActor,
  conversationId: string,
): Promise<MessengerConversationView> {
  const c = uuidOr(conversationId, 'The conversation');
  const [row] = await q<{
    id: string;
    kind: 'direct' | 'group';
    title: string | null;
    icon: string | null;
    color: string | null;
    info: string | null;
    handle: string | null;
    intake: MessengerIntakeKind | null;
    announcements: boolean;
    created_by: string | null;
    created_at: Date;
    archived_at: Date | null;
    last_seq: string | number;
    last_message_at: Date | null;
    workspace_id: string | null;
    agent_id: string | null;
    admin: boolean;
    last_read_seq: string | number;
    cleared_before_seq: string | number;
    muted: boolean;
    left_seq: string | number | null;
    remote: MessengerRemoteJson | null;
  }>(
    db,
    sql`select c.id::text as id, c.kind, c.title, c.icon, c.color, c.info, c.handle, c.intake,
               c.announcements, c.created_by::text as created_by, c.created_at,
               c.archived_at, me.last_seq, me.last_message_at,
               c.workspace_id::text as workspace_id,
               c.agent_id::text as agent_id, me.admin, me.last_read_seq, me.cleared_before_seq, me.muted,
               me.left_seq, c.remote
          from messenger_conversations c
          join ${MINE(actor, c)} me on me.conversation_id = c.id
         where c.id = ${c}::uuid and c.owner_id = ${actor.ownerId}::uuid`,
  );
  if (!row) throw new MessengerNotFoundError();
  const parts = (await participantsOf(actor, [row.id], { described: true })).get(row.id) ?? [];
  return {
    id: row.id,
    kind: row.kind,
    title: row.kind === 'direct' ? null : row.title,
    icon: row.kind === 'direct' ? null : row.icon,
    color: row.kind === 'direct' ? null : row.color,
    info: row.kind === 'direct' ? null : row.info,
    handle: row.kind === 'direct' ? null : row.handle,
    intake: row.kind === 'direct' ? null : row.intake,
    announcements: row.announcements === true,
    createdBy: row.created_by,
    createdAt: iso(row.created_at),
    archivedAt: isoOrNull(row.archived_at),
    lastSeq: num(row.last_seq),
    lastMessageAt: isoOrNull(row.last_message_at),
    workspaceId: row.workspace_id,
    agentId: row.agent_id,
    participants: [...parts, ...remoteParticipant(row.remote)],
    me: {
      admin: row.admin,
      lastReadSeq: num(row.last_read_seq),
      clearedBeforeSeq: num(row.cleared_before_seq),
      muted: row.muted,
      leftSeq: numOrNull(row.left_seq),
    },
  };
}

/** A conversation's shown title: a group's own, else the other people. */
function titleFor(
  kind: 'direct' | 'group',
  title: string | null,
  parts: MessengerParticipantView[],
  loginId: string,
): string {
  if (kind === 'group' && title) return title;
  const others = parts.filter((p) => !(p.kind === 'login' && p.id === loginId) && !p.leftAt);
  if (others.length === 0) return kind === 'group' ? 'Just you' : 'Chat';
  return others.map((p) => p.name).join(', ');
}

type ListRow = {
  id: string;
  kind: 'direct' | 'group';
  title: string | null;
  icon: string | null;
  color: string | null;
  handle: string | null;
  announcements: boolean;
  last_seq: string | number;
  last_message_at: Date | null;
  last_preview: MessengerPreviewView | null;
  muted: boolean;
  unread: string | number;
  mention: boolean;
  favourite: boolean;
  fav_rank: number | null;
  remote: MessengerRemoteJson | null;
};

/** My people chats and groups with their unread arithmetic: last seq I may read minus the greater of my read cursor and my clear,
 *  never below zero. */
async function myConversationRows(actor: MessengerActor, unreadOnly = false): Promise<ListRow[]> {
  return q<ListRow>(
    db,
    sql`select c.id::text as id, c.kind, c.title, c.icon, c.color, c.handle, c.announcements,
               c.remote, me.last_seq, me.last_message_at,
               me.last_preview, me.muted,
               greatest(0, me.last_seq - greatest(me.last_read_seq, me.cleared_before_seq)) as unread,
               me.mention_seq > greatest(me.last_read_seq, me.cleared_before_seq) as mention,
               f.login_id is not null as favourite, f.rank as fav_rank
          from ${MINE(actor, null)} me
          join messenger_conversations c on c.id = me.conversation_id
          left join messenger_favourites f
            on f.login_id = me.login_id and f.kind = 'conversation' and f.ref_id = c.id
         where c.owner_id = ${actor.ownerId}::uuid
           ${unreadOnly ? sql`and me.last_seq > greatest(me.last_read_seq, me.cleared_before_seq)` : sql``}`,
  );
}

type AgentThreadRow = {
  agent_id: string;
  slug: string;
  name: string;
  last_at: Date | null;
  last_text: string | null;
  last_direction: 'inbound' | 'outbound' | null;
  unread: string | number;
  favourite: boolean;
  fav_rank: number | null;
};

/** My agent threads (assistant_messages): each agent I may
 *  chat with that has a thread with me or that I pinned, with the replies
 *  after my read cursor as unread. My own rows only (login_id). */
async function myAgentThreadRows(actor: MessengerActor): Promise<AgentThreadRow[]> {
  const agents = await messengerChatAgents(actor.ownerId, actor.loginId);
  if (agents.length === 0) return [];
  const ids = agents.map((a) => a.id);
  const rows = await q<{
    agent_id: string;
    last_at: Date | null;
    last_text: string | null;
    last_direction: 'inbound' | 'outbound' | null;
    unread: string | number;
  }>(
    systemDb,
    sql`select a.id::text as agent_id, last.created_at as last_at, last.text as last_text,
               last.direction as last_direction,
               (select count(*) from assistant_messages u
                 where u.owner_id = ${actor.ownerId}::uuid and u.agent_id = a.id
                   and u.login_id = ${actor.loginId}::uuid and u.direction = 'outbound'
                   and u.created_at > coalesce(
                     (select r.last_read_at from assistant_read_cursors r
                       where r.owner_id = ${actor.ownerId}::uuid and r.agent_id = a.id
                         and r.login_id = ${actor.loginId}::uuid), 'epoch'::timestamptz)) as unread
          from unnest(${uuidArray(ids)}) as a(id)
          left join lateral (
            select m.created_at, m.text, m.direction from assistant_messages m
             where m.owner_id = ${actor.ownerId}::uuid and m.agent_id = a.id
               and m.login_id = ${actor.loginId}::uuid
             order by m.created_at desc limit 1) last on true`,
  );
  const favs = await q<{ ref_id: string; rank: number }>(
    systemDb,
    sql`select ref_id::text as ref_id, rank from messenger_favourites
         where login_id = ${actor.loginId}::uuid and kind = 'agent'`,
  );
  const fav = new Map(favs.map((f) => [f.ref_id, f.rank]));
  const meta = new Map(agents.map((a) => [a.id, a]));
  return rows
    .filter((r) => r.last_at || fav.has(r.agent_id))
    .map((r) => ({
      ...r,
      slug: meta.get(r.agent_id)!.slug,
      name: meta.get(r.agent_id)!.name,
      favourite: fav.has(r.agent_id),
      fav_rank: fav.get(r.agent_id) ?? null,
    }));
}

/**
 * GET /api/messenger/conversations: one list of people chats, groups and
 * agent threads. Favourites first (by rank), then the newest last message
 * first. `unreadOnly` keeps the rows with something unread.
 */
export async function listMessengerConversations(
  actor: MessengerActor,
  opts: { unreadOnly?: boolean } = {},
): Promise<MessengerListRowView[]> {
  // A login made since the last broadcast joins Announcements here.
  await joinAnnouncements(systemDb, actor.ownerId, actor.loginId);
  const [convs, threads] = await Promise.all([
    myConversationRows(actor, opts.unreadOnly === true),
    myAgentThreadRows(actor),
  ]);
  const parts = await participantsOf(
    actor,
    convs.map((c) => c.id),
  );
  const rows: (MessengerListRowView & { rank: number | null })[] = [
    ...convs.map((c) => {
      const ps = [...(parts.get(c.id) ?? []), ...remoteParticipant(c.remote)];
      return {
        kind: c.kind,
        id: c.id,
        title: titleFor(c.kind, c.title, ps, actor.loginId),
        icon: c.kind === 'direct' ? null : c.icon,
        color: c.kind === 'direct' ? null : c.color,
        handle: c.kind === 'direct' ? null : c.handle,
        announcements: c.announcements === true,
        lastSeq: num(c.last_seq),
        lastMessageAt: isoOrNull(c.last_message_at),
        preview: c.last_preview,
        unread: num(c.unread),
        mention: c.mention === true,
        muted: c.muted,
        favourite: c.favourite === true,
        participants: ps,
        rank: c.fav_rank,
      };
    }),
    ...threads
      .filter((t) => !opts.unreadOnly || num(t.unread) > 0)
      .map((t) => ({
        kind: 'agent' as const,
        id: t.agent_id,
        title: t.name,
        lastSeq: null,
        lastMessageAt: isoOrNull(t.last_at),
        preview: t.last_text
          ? {
              authorName: t.last_direction === 'outbound' ? t.name : null,
              text: previewOf(t.last_text),
              authorKind: (t.last_direction === 'outbound' ? 'agent' : 'login') as
                'agent' | 'login',
            }
          : null,
        unread: num(t.unread),
        mention: false,
        muted: false,
        favourite: t.favourite,
        participants: [],
        agentSlug: t.slug,
        rank: t.fav_rank,
      })),
  ];
  rows.sort((a, b) => {
    if (a.favourite !== b.favourite) return a.favourite ? -1 : 1;
    if (a.favourite && b.favourite && (a.rank ?? 0) !== (b.rank ?? 0))
      return (a.rank ?? 0) - (b.rank ?? 0);
    const at = a.lastMessageAt ? Date.parse(a.lastMessageAt) : 0;
    const bt = b.lastMessageAt ? Date.parse(b.lastMessageAt) : 0;
    return bt - at;
  });
  return rows.map(({ rank: _rank, ...r }) => r);
}

/** GET /api/messenger/unread: the badge. People chats and groups (unmuted
 *  rows count too: muted chats count but never pop) plus
 *  the agent threads' replies after my cursor. */
export async function messengerUnread(
  actor: MessengerActor,
): Promise<{ total: number; messenger: number; agents: number }> {
  const [row] = await q<{ n: string | number | null }>(
    db,
    sql`select sum(greatest(0, me.last_seq - greatest(me.last_read_seq, me.cleared_before_seq))) as n
          from ${MINE(actor, null)} me
          join messenger_conversations c on c.id = me.conversation_id
         where c.owner_id = ${actor.ownerId}::uuid`,
  );
  const messenger = num(row?.n ?? 0);
  const threads = await myAgentThreadRows(actor);
  const agents = threads.reduce((s, t) => s + num(t.unread), 0);
  return { total: messenger + agents, messenger, agents };
}

// ── The stream's fan-out (system pool) ───────────────────────────────────────

/** The logins that hold a participant row in a conversation, with the seq
 *  a left one reads up to (null: live), for the SSE fan-out of section 7
 *  (server/web/lib/realtime.ts filters each event by it). On the system
 *  pool: the stream's listener holds no scope. */
export async function messengerParticipantLogins(
  conversationId: string,
): Promise<{ loginId: string; leftSeq: number | null; fromSeq: number; muted: boolean }[]> {
  if (!isUuid(conversationId)) return [];
  const rows = await q<{
    login_id: string;
    left_seq: string | number | null;
    from_seq: string | number;
    muted: boolean;
  }>(
    systemDb,
    sql`select login_id::text as login_id, left_seq, from_seq, muted from messenger_participants
         where conversation_id = ${conversationId}::uuid and kind = 'login'`,
  );
  return rows.map((r) => ({
    loginId: r.login_id,
    leftSeq: numOrNull(r.left_seq),
    fromSeq: num(r.from_seq),
    muted: r.muted === true,
  }));
}

/** What a phone says about a chat with lines this login has not read: the
 *  newest one, and whether one of them is for this login alone (a direct
 *  chat, or a mention). Null when there is none, the chat is muted, or the
 *  line is old. On the system pool: the push worker has no viewer. */
export async function messengerPushText(
  loginId: string,
  conversationId: string,
): Promise<{ ownerId: string; seq: number; title: string; body: string; forMe: boolean } | null> {
  const [m] = await q<{
    owner_id: string;
    group_title: string | null;
    author: string;
    body: string;
    files: number;
    seq: string | number;
    for_me: boolean;
  }>(
    systemDb,
    sql`select c.owner_id::text as owner_id, m.seq, m.body,
               case when c.kind = 'group' then coalesce(c.title, 'Group') end as group_title,
               coalesce(m.author_name || coalesce(' (' || (c.remote->>'siteName') || ')', ''),
                        'New message') as author,
               jsonb_array_length(m.attachments) as files,
               (c.kind = 'direct' or p.mention_seq > p.last_read_seq) as for_me
          from messenger_participants p
          join messenger_conversations c on c.id = p.conversation_id
          join messenger_messages m on m.conversation_id = c.id
         where p.conversation_id = ${conversationId}::uuid
           and p.login_id = ${loginId}::uuid
           and p.left_at is null and not p.muted
           and m.seq > greatest(p.last_read_seq, p.cleared_before_seq, p.from_seq)
           and m.author_kind in ('login', 'remote')
           and m.author_login_id is distinct from p.login_id
           and m.deleted_at is null
           and m.created_at > now() - interval '30 minutes'
         order by m.seq desc limit 1`,
  );
  if (!m) return null;
  const text = m.body.trim() || (Number(m.files) === 1 ? 'Sent a file' : 'Sent files');
  return {
    ownerId: m.owner_id,
    seq: num(m.seq),
    title: m.group_title ?? m.author,
    body: m.group_title ? `${m.author}: ${text}` : text,
    forMe: m.for_me === true,
  };
}

/** Whether a login may still use the messenger: it exists, has a mailbox
 *  and is not disabled. The stream asks on every heartbeat (a disabled
 *  login's stream closes). On the system pool: a viewer role reads no
 *  auth.users row. */
export async function messengerLoginUsable(loginId: string): Promise<boolean> {
  if (!isUuid(loginId)) return false;
  const [r] = await q<{ ok: boolean }>(
    systemDb,
    sql`select (email is not null and disabled_at is null) as ok from auth.users where id = ${loginId}::uuid`,
  );
  return r?.ok === true;
}

/** Mark a login active for "online" (the stream's heartbeat): at most one
 *  write a minute per login. */
export async function touchLoginPresence(loginId: string): Promise<void> {
  await systemDb
    .insert(loginPresence)
    .values({ loginId })
    .onConflictDoUpdate({
      target: loginPresence.loginId,
      set: { lastActiveAt: sql`now()` },
      setWhere: sql`${loginPresence.lastActiveAt} < now() - interval '1 minute'`,
    });
}

/** Raise a typing event: a NOTIFY, stored nowhere. Only a
 *  live participant's. */
export async function messengerTyping(
  actor: MessengerActor,
  conversationId: string,
): Promise<void> {
  const c = uuidOr(conversationId, 'The conversation');
  const [p] = await q<{ ok: number }>(
    db,
    sql`select 1 as ok from ${MINE(actor, c)} me where me.left_at is null`,
  );
  if (!p) throw new MessengerNotFoundError();
  await systemDb.execute(
    sql`select pg_notify('messenger_changed', ${JSON.stringify({ c, seq: null, kind: 'typing', actor: actor.loginId })})`,
  );
}

/** The hand-run drift check of section 11: conversations whose last_seq is
 *  not the max seq of their messages (history deletes leave max below it,
 *  which is fine; a max ABOVE last_seq is a bug). */
export const MESSENGER_SEQ_DRIFT_SQL = `select c.id, c.last_seq, max(m.seq) as max_seq
  from messenger_conversations c join messenger_messages m on m.conversation_id = c.id
 group by c.id, c.last_seq having max(m.seq) > c.last_seq`;

// ── The via label ────────────────────────────────────────────────────────────

/** The label and ref of the credential an MCP call came through: the OAuth
 *  client's name, the API key's name, the peer's name. Read on the system
 *  pool. Null when the call names no credential (a session). */
export async function messengerViaFor(cred: {
  oauthClientId?: string | null;
  keyId?: string | null;
  peerId?: string | null;
}): Promise<MessengerVia | null> {
  if (cred.keyId && isUuid(cred.keyId)) {
    const [r] = await q<{ name: string | null }>(
      systemDb,
      sql`select name from access_keys where id = ${cred.keyId}::uuid`,
    );
    return { label: r?.name ?? 'API key', ref: `key:${cred.keyId}` };
  }
  if (cred.peerId && isUuid(cred.peerId)) {
    const [r] = await q<{ name: string | null }>(
      systemDb,
      sql`select display_name as name from mantle_peers where id = ${cred.peerId}::uuid`,
    );
    return { label: r?.name ?? 'Peer', ref: `peer:${cred.peerId}` };
  }
  if (cred.oauthClientId) {
    const [r] = await q<{ name: string | null }>(
      systemDb,
      sql`select client_name as name from oauth_clients where id::text = ${cred.oauthClientId}`,
    );
    return { label: r?.name ?? 'MCP', ref: `oauth:${cred.oauthClientId}` };
  }
  return null;
}

// ── Wait (messenger_wait) ────────────────────────────────────────────────────

/** messenger_wait's longest wait. */
export const MESSENGER_WAIT_MAX_MS = 60_000;

type Listener = (payload: { c: string; seq: number | null; kind: string }) => void;
const waitListeners = new Set<Listener>();
let listening: Promise<void> | null = null;
/** One open wait per credential: a new wait from the
 *  same credential ends the older one with nothing. */
const openWaits = new Map<string, () => void>();

/** One LISTEN on messenger_changed per process, made on the first wait. A
 *  failed LISTEN leaves the wait to its poll. */
function ensureWaitListener(): Promise<void> {
  listening ??= (async () => {
    const client = (
      systemDb as unknown as {
        $client: { listen: (ch: string, cb: (p: string) => void) => Promise<unknown> };
      }
    ).$client;
    await client.listen('messenger_changed', (raw) => {
      try {
        const p = JSON.parse(raw) as { c?: string; seq?: number | string | null; kind?: string };
        if (!p.c || !p.kind) return;
        const payload = { c: p.c, seq: p.seq == null ? null : num(p.seq), kind: p.kind };
        for (const l of waitListeners) l(payload);
      } catch {
        /* a malformed payload: drop it */
      }
    });
  })().catch(() => {
    // No LISTEN (a database that refused it): every wait polls every 5 s,
    // and the next wait tries the LISTEN again.
    listening = null;
  });
  return listening;
}

/**
 * Wait for new messages in a conversation after `afterSeq` (messenger_wait).
 * Answers at once when there are some, else on the first new message (a
 * NOTIFY, checked again every 5 s), else empty at the timeout (60 s at
 * most), at most 100 at a time: `hasMore` says there are more, and
 * `lastSeq` is then the highest seq answered (the next after_seq). Messages
 * sent through the caller's own credential (via_ref; a
 * session's own null) are skipped: two clients on one login wait for each
 * other (decision 19.3). Every check runs here, in the caller's own scope:
 * the LISTEN callback only wakes it.
 */
export async function waitForMessengerMessages(
  actor: MessengerActor,
  conversationId: string,
  afterSeq: number,
  timeoutMs: number,
): Promise<{
  messages: MessengerMessageView[];
  lastSeq: number;
  hasMore: boolean;
  timedOut: boolean;
}> {
  const c = uuidOr(conversationId, 'The conversation');
  const after = seqOr(afterSeq, 'after_seq');
  const wait = Math.min(Math.max(Math.trunc(timeoutMs), 0), MESSENGER_WAIT_MAX_MS);
  const check = () =>
    listMessengerMessages(actor, c, {
      afterSeq: after,
      limit: MESSENGER_PAGE_MAX,
      skipOwnVia: actor.via?.ref ?? null,
    });

  const first = await check();
  if (first.messages.length > 0 || wait === 0) {
    return {
      messages: first.messages,
      lastSeq: first.lastSeq,
      hasMore: first.hasMore,
      timedOut: first.messages.length === 0,
    };
  }

  const key = `${actor.loginId}|${actor.via?.ref ?? 'session'}`;
  openWaits.get(key)?.();
  let cancelled = false;
  let wake: (() => void) | null = null;
  const cancel = () => {
    cancelled = true;
    wake?.();
  };
  const onEvent: Listener = (p) => {
    if (p.c === c && (p.kind === 'new' || p.kind === 'edit')) wake?.();
  };
  openWaits.set(key, cancel);
  waitListeners.add(onEvent);
  try {
    await ensureWaitListener();
    const deadline = Date.now() + wait;
    let lastSeq = first.lastSeq;
    while (!cancelled) {
      const left = deadline - Date.now();
      if (left <= 0) break;
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, Math.min(left, 5000));
        wake = () => {
          clearTimeout(t);
          resolve();
        };
      });
      wake = null;
      if (cancelled) break;
      const got = await check();
      lastSeq = got.lastSeq;
      if (got.messages.length > 0)
        return { messages: got.messages, lastSeq, hasMore: got.hasMore, timedOut: false };
    }
    return { messages: [], lastSeq, hasMore: false, timedOut: true };
  } finally {
    waitListeners.delete(onEvent);
    if (openWaits.get(key) === cancel) openWaits.delete(key);
  }
}
