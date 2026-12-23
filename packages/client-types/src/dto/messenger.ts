/**
 * The messenger (docs/messenger.md): direct chats and groups between the
 * logins of one brain, under /api/messenger/*. The chat with an assistant
 * stays in assistant_messages; the list shows each such thread as a row of
 * kind 'agent' beside the people chats.
 *
 * Every number that orders a chat is a seq: the conversation's last_seq,
 * a message's seq, a participant's read cursor. Clocks never order.
 */

/** A conversation: two logins, or a group. */
export type MessengerConversationKind = 'direct' | 'group';

/** A row of the one list: a people chat, a group, or an agent thread. */
export type MessengerRowKind = MessengerConversationKind | 'agent';

/** `remote`: a person on another box of the company, over the Switchboard
 *  (docs/switchboard.md). */
export type MessengerAuthorKind = 'login' | 'agent' | 'system' | 'remote';

export type MessengerParticipantKind = 'login' | 'agent' | 'remote';

/** How far my line to another box got: `sending` waits on this box, `sent`
 *  waits at the hub, `delivered` is on the other box. */
export type MessengerDelivery = 'sending' | 'sent' | 'delivered' | 'failed';

/** An agent reply's state; a person's message is always 'complete'. */
export type MessengerMessageStatus = 'complete' | 'pending' | 'failed';

/** The last line of a conversation, kept in its row by the send. */
export type MessengerPreview = {
  authorName: string | null;
  /** The first 140 characters of the body ('' for a deleted message). */
  text: string;
  authorKind: MessengerAuthorKind;
};

/** The avatar a login chose in Appearance, or an agent's: its seed and
 *  builder parts, drawn in the brain's one style. The shape GET /api/shell
 *  gives as `avatar` for the caller's own. */
export type MessengerAvatar = { style: string; seed: string; parts: unknown };

export type MessengerParticipant = {
  kind: MessengerParticipantKind;
  /** The login id or the agent id; `<box>/<login>` for a person on another
   *  box. */
  id: string;
  name: string;
  /** A person on another box only: that box's name. */
  site?: string;
  /** A group admin. */
  admin: boolean;
  /** ISO, or null while the participant is in the chat. */
  leftAt: string | null;
  /** A login's from its own Appearance seed; an agent's from its avatar
   *  (its slug when it has no seed). null: initials. */
  avatar?: MessengerAvatar | null;
  /** Logins only: the uploaded photo's version, the `v` of
   *  GET /api/messenger/photo/:loginId?v= (what the shell's
   *  `avatarPhotoVersion` is for the caller). null: no photo. The photo
   *  outranks the avatar. */
  photoVersion?: string | null;
  /** Logins only: who the person is to the team (their card's
   *  description, person-description.ts); null when none is set. */
  description?: string | null;
};

/** One row of GET /api/messenger/conversations. */
export type MessengerListRow = {
  kind: MessengerRowKind;
  /** The conversation id, or the agent id for an agent thread. */
  id: string;
  title: string;
  /** A group's icon (one emoji) and colour (an app tint key, APP_TINTS in
   *  app-nav); null for a direct chat or a group without one; absent on an
   *  agent thread. */
  icon?: string | null;
  color?: string | null;
  /** A group's handle (0394), shown as @qa; null for a direct chat and a
   *  group without one; absent on an agent thread. */
  handle?: string | null;
  /** The box's Announcements group (0395): read-only, only the Control
   *  Center posts. Absent on an agent thread and from an older brain. */
  announcements?: boolean;
  /** null for an agent thread (its order is by time). */
  lastSeq: number | null;
  /** ISO, null when nothing was said yet. */
  lastMessageAt: string | null;
  preview: MessengerPreview | null;
  unread: number;
  /** A message mentions me past my read cursor. */
  mention: boolean;
  muted: boolean;
  favourite: boolean;
  /** People and the group's agent; empty for an agent thread. */
  participants: MessengerParticipant[];
  /** An agent thread's agent slug (it opens today's chat screen). */
  agentSlug?: string;
};

export type MessengerListResponse = { rows: MessengerListRow[] };

/** GET /api/messenger/c/:id. */
export type MessengerConversation = {
  id: string;
  kind: MessengerConversationKind;
  title: string | null;
  /** As on a list row: a group's icon and colour, null for a direct chat. */
  icon?: string | null;
  color?: string | null;
  /** A group's info (0343): what it is for and its rules, plain text (at
   *  most 2000 characters) its admins write; null for a direct chat and a
   *  group without one. Shown, never run. Not on a list row. */
  info: string | null;
  /** A group's handle (0394): its address on the box, shown as @qa.
   *  Every login on the box may post to it; a message that names it writes
   *  a copy line in the group. null for a direct chat and a group without
   *  one. */
  handle?: string | null;
  /** A group's intake form (0394): bug, feature or request
   *  (MESSENGER_INTAKE_FORMS in messenger-intake), or null. */
  intake?: 'bug' | 'feature' | 'request' | null;
  /** The box's Announcements group (0395): read-only (no composer), only
   *  the Control Center posts; a send there is refused. Absent from an
   *  older brain. */
  announcements?: boolean;
  createdBy: string | null;
  createdAt: string;
  archivedAt: string | null;
  lastSeq: number;
  lastMessageAt: string | null;
  /** The bound workspace, or null. */
  workspaceId: string | null;
  /** The group's agent, or null. */
  agentId: string | null;
  participants: MessengerParticipant[];
  /** My own participant row. */
  me: {
    admin: boolean;
    lastReadSeq: number;
    clearedBeforeSeq: number;
    muted: boolean;
    /** Set once I left: I read up to here and nothing after. */
    leftSeq: number | null;
  };
};

/** A mention: a login or an agent of the chat; or a handle (0394): a
 *  group on this box, `id` its conversation id. The send fills `handle`
 *  and `seq` (the copy line in that group); a client sends `id` only. */
export type MessengerMention =
  | { kind: 'login' | 'agent'; id: string }
  | { kind: 'handle'; id: string; handle?: string; seq?: number }
  /** An IT desk (fleet chat M3), on a box linked to a Control Center:
   *  `id` the desk's kind (bug, feature, request). The send makes a Send
   *  to IT task and fills `taskId`; a read fills `status` from it. A
   *  client sends `kind` and `id` only. */
  | { kind: 'desk'; id: MessengerDeskKind; taskId?: string; status?: MessengerDeskStatus };

/** The kind of an IT desk: its Send to IT kind. */
export type MessengerDeskKind = 'bug' | 'feature' | 'request';

/** Where a report to an IT desk stands: sent (waits for the Control
 *  Center), received (the Control Center took it), answered. */
export type MessengerDeskStatus = 'sent' | 'received' | 'answered';

/** What a system line marks (calls plan section 8). The client tells a
 *  call line apart by `type`; `callId` names the call (GET .../calls). */
export type MessengerEvent =
  | { type: 'call_started'; callId: string }
  | { type: 'call_ended'; callId: string; seconds: number; participants: number }
  | { type: 'call_cap'; callId: string; seconds: number; participants: number }
  /** A copy line in a handle's group (0394): message `from.seq` of chat
   *  `from.conversationId` named the handle; `by` the sender's login. A
   *  Reply on this line goes back to the first chat. */
  | { type: 'intake'; from: { conversationId: string; seq: number }; by: string | null }
  /** The line back in the first chat: a Reply on the copy line, message
   *  `group.seq` of the handle's group. */
  | {
      type: 'intake_answer';
      group: { conversationId: string; handle: string; seq: number };
      by: string | null;
    }
  /** In the group: the sender left the first chat, so the answer at `seq`
   *  stays in the group. */
  | { type: 'intake_sender_left'; seq: number }
  /** The first line of my own thread to a handle (a group of one, "To
   *  @qa"): the send finds the thread again by it. */
  | { type: 'to_thread'; to: { conversationId: string } | { desk: MessengerDeskKind } }
  /** On a box: the IT desk's answer to the report at the line this one
   *  replies to (the Control Center's reply on task `taskId`). */
  | { type: 'desk_answer'; desk: MessengerDeskKind; taskId: string }
  /** On the Control Center: a report from a box, in the group whose intake
   *  form is its kind. `taskId` is the CC's copy; a Reply here answers it. */
  | { type: 'desk_copy'; taskId: string; box: { id: string; name: string } }
  /** On a box: a Control Center broadcast in the Announcements group
   *  (0395). The line's author name is who sent it. */
  | { type: 'announcement'; broadcastId: string; title: string | null };

/** A file on a line (fleet chat, plan section 8). */
export type MessengerAttachment = {
  id: string;
  name: string;
  mime: string;
  bytes: number;
  kind: 'image' | 'file';
};

/** POST /api/messenger/c/:id/attachments: the file, for the send's
 *  `attachments`. At most 10 MB (413), 5 on a line, the task file types. */
export type MessengerAttachmentResponse = { attachment: MessengerAttachment };

/** POST /api/messenger/to {handle, site?}: the chat a post to the handle
 *  goes in. An IT desk has no group here: `groupId` null, `desk` its kind. */
export type MessengerOpenToResponse = {
  conversationId: string;
  groupId: string | null;
  member: boolean;
  desk?: MessengerDeskKind;
};

export type MessengerReaction = { emoji: string; count: number; mine: boolean };

export type MessengerMessage = {
  id: string;
  conversationId: string;
  seq: number;
  authorKind: MessengerAuthorKind;
  /** The login or agent id; null for a system line. */
  authorId: string | null;
  /** The author's name when the message was sent. */
  authorName: string | null;
  /** How it was sent: an OAuth client name, a key label, a peer name. */
  via: string | null;
  /** '' once deleted. */
  body: string;
  /** Attachment ids. */
  attachments: string[];
  /** The line's files, in the order sent (fleet chat): open one at GET
   *  /api/messenger/attachments/:id; an image shows inline. Absent from an
   *  older brain. */
  files?: MessengerAttachment[];
  mentions: MessengerMention[];
  replyToSeq: number | null;
  clientMsgId: string | null;
  status: MessengerMessageStatus;
  /** What a system line marks (a call started, ended or cut at the cap;
   *  dto/calls.ts); null on every other row. */
  event: MessengerEvent | null;
  /** My line in a chat with another box: how far it got; `failed` comes with
   *  why (`deliveryError`). null on every other row; absent from an older
   *  brain. */
  delivery?: MessengerDelivery | null;
  deliveryError?: string | null;
  editedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
  reactions: MessengerReaction[];
};

/** GET /api/messenger/c/:id/messages: oldest first in the window, `limit`
 *  (default 20, at most 100) at a time. */
export type MessengerMessagesResponse = {
  messages: MessengerMessage[];
  /** The last seq I may read; with after_seq and `hasMore`, the highest seq
   *  of this page instead (the next after_seq). */
  lastSeq: number;
  /** More messages exist past this page: below the lowest seq returned
   *  (no cursor, or before_seq), or above the highest (after_seq). */
  hasMore: boolean;
};

/** POST /api/messenger/conversations. */
export type MessengerCreateRequest = {
  kind: MessengerConversationKind;
  /** Login ids besides me. A direct chat names exactly one; a group may
   *  name none (a group of one, "message yourself"). A direct chat may name
   *  a person on another box: the directory's `<box>/<login>`. */
  participants: string[];
  title?: string;
  /** A group's icon (one emoji, at most 16 characters) and colour (an app
   *  tint key); a direct chat ignores both. */
  icon?: string | null;
  color?: string | null;
  /** A group's info (at most 2000 characters; whitespace trimmed, blank is
   *  none); a direct chat refuses it (400). */
  info?: string | null;
  /** A group's handle (MESSENGER_HANDLE_RE, not a reserved word, free on
   *  the box: 409 when taken); a direct chat refuses it (400). */
  handle?: string | null;
  /** A group's intake form; a direct chat refuses it (400). */
  intake?: 'bug' | 'feature' | 'request' | null;
};

export type MessengerCreateResponse = {
  conversation: MessengerConversation;
  /** false when a direct chat with that login already existed. */
  created: boolean;
};

/** PATCH /api/messenger/c/:id: at least one field. The title, icon,
 *  colour and info are a group admin's (null or '' clears one; a direct
 *  chat refuses each, 403); `muted` is mine. Answers `{ conversation }`. */
export type MessengerPatchRequest = {
  title?: string | null;
  icon?: string | null;
  color?: string | null;
  /** At most 2000 characters, whitespace trimmed; null clears it. */
  info?: string | null;
  /** A group's handle; null clears it (409 when taken). */
  handle?: string | null;
  /** A group's intake form; null clears it. */
  intake?: 'bug' | 'feature' | 'request' | null;
  muted?: boolean;
};

/** POST /api/messenger/c/:id/messages. */
export type MessengerSendRequest = {
  body: string;
  mentions?: MessengerMention[];
  /** The answers to the intake form of the one handle named (fleet chat). */
  answers?: Record<string, string>;
  /** Files over the cap the sender could not send: the line names each
   *  one by name and size (at most 20). */
  leftOut?: { name: string; bytes: number }[];
  replyToSeq?: number | null;
  clientMsgId?: string | null;
  attachments?: string[];
};

export type MessengerSendResponse = {
  message: MessengerMessage;
  /** false when this clientMsgId was already stored (the same row). */
  created: boolean;
};

/** POST /api/messenger/send (fleet chat, 0394): post to a handle with no
 *  open chat. `answers` fill the group's intake form (by question key,
 *  MESSENGER_INTAKE_FORMS); then `body` may be empty. */
export type MessengerSendToRequest = {
  to: { handle: string };
  body: string;
  answers?: Record<string, string>;
  clientMsgId?: string | null;
};

/** The chat the line went in (the group, for a member; else my own
 *  "To @handle" thread) and the line. */
export type MessengerSendToResponse = MessengerSendResponse & { conversationId: string };

/** One entry of GET /api/messenger/directory: a login, an agent, or a
 *  handle (0394): a group with a handle on this box, which every login may
 *  post to (`id` its conversation id, `name` its title, `member` whether I
 *  am in it). */
export type MessengerDirectoryEntry = {
  kind: MessengerParticipantKind | 'handle' | 'desk';
  id: string;
  name: string;
  /** Active in the last two minutes (logins only). */
  online: boolean;
  /** An agent's slug (agents only). */
  slug?: string;
  /** As on a participant. */
  avatar?: MessengerAvatar | null;
  /** Logins only, as on a participant. */
  photoVersion?: string | null;
  /** Logins only, as on a participant: who the person is to the team. */
  description?: string | null;
  /** Handles only: the handle (shown as @qa), its intake form, and
   *  whether I am in the group. */
  handle?: string;
  intake?: 'bug' | 'feature' | 'request' | null;
  member?: boolean;
  /** A person on another box: that box's name. A desk: the Control
   *  Center's name (shown as `@bugs (IT)`); its `id` is its kind, its
   *  `intake` the same kind. */
  site?: string;
};

export type MessengerDirectoryResponse = { entries: MessengerDirectoryEntry[] };

/** GET /api/messenger/unread: the badge. */
export type MessengerUnreadResponse = {
  total: number;
  /** People chats and groups. */
  messenger: number;
  /** Agent threads (assistant replies after my read cursor). */
  agents: number;
};

export type MessengerFavouriteKind = 'conversation' | 'agent';

/** The events of GET /api/messenger/stream (ids and seq, never text). */
export type MessengerStreamEvent =
  | { type: 'message'; c: string; seq: number; kind: 'new' | 'edit' | 'delete' }
  | { type: 'read'; c: string; seq: number; loginId: string }
  | { type: 'participants'; c: string }
  | { type: 'reaction'; c: string; seq: number }
  | { type: 'typing'; c: string; loginId: string }
  /** A group's history was deleted: load the chat again, a deleted message
   *  raises no message event. No seq: a leaver must not learn how far the
   *  chat went after it left. */
  | { type: 'history'; c: string };
