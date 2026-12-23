import {
  bigint,
  boolean,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { agents } from './agents';
import { workspaces } from './workspaces';

/**
 * The messenger (migration 0335): direct
 * chats and groups between the logins of one brain. Row security keys every
 * read on the participant row (mantle_messenger_seq_cap); every write goes
 * through @mantle/content/messenger on the system pool. The FKs into
 * `auth.users` are declared in the SQL migration (cross-schema).
 */

/** The last line of a conversation, kept in its row by the send. */
export type MessengerPreviewJson = {
  authorName: string | null;
  text: string;
  authorKind: MessengerAuthorKind;
};

/** Who wrote a line; `remote`: a person on another box of the company, over
 *  the Switchboard (0422). */
export type MessengerAuthorKind = 'login' | 'agent' | 'system' | 'remote';

/** The other person of a direct chat that crosses boxes (0422): the box's
 *  id at the hub, the login there, and both names as last heard. */
export type MessengerRemoteJson = {
  site: string;
  login: string;
  name: string;
  siteName: string;
};

/** How far my line to another box got (0422). */
export type MessengerDelivery = 'sending' | 'sent' | 'delivered' | 'failed';

/** A mention in a message: a login or an agent; or a handle (0394): a
 *  group on this box named by its handle, `seq` the copy line the send
 *  wrote there. */
export type MessengerMentionJson =
  | { kind: 'login' | 'agent'; id: string }
  | { kind: 'handle'; id: string; handle?: string; seq?: number }
  /** An IT desk (fleet chat M3): `id` its kind, `taskId` the Send to IT
   *  task the send made; `status` is filled on read, never stored. */
  | {
      kind: 'desk';
      id: 'bug' | 'feature' | 'request';
      taskId?: string;
      status?: 'sent' | 'received' | 'answered';
    };

/** What a system line marks: a call started, ended,
 *  or cut at the cap. The client tells them apart by `type`. */
export type MessengerEventJson =
  | { type: 'call_started'; callId: string }
  | { type: 'call_ended'; callId: string; seconds: number; participants: number }
  | { type: 'call_cap'; callId: string; seconds: number; participants: number }
  /** A copy line in a handle's group (0394): the message `seq` of
   *  `conversationId` named the handle; `by` is the sender's login. */
  | { type: 'intake'; from: { conversationId: string; seq: number }; by: string | null }
  /** The line back in the first chat: a Reply on the copy line, message
   *  `seq` of the handle's group `conversationId`. */
  | {
      type: 'intake_answer';
      group: { conversationId: string; handle: string; seq: number };
      by: string | null;
    }
  /** The group says the sender left the first chat, so the answer stays. */
  | { type: 'intake_sender_left'; seq: number }
  /** The first line of my own thread to a handle (a group of one, "To
   *  @qa"): the send finds the thread again by it. */
  | { type: 'to_thread'; to: { conversationId: string } | { desk: 'bug' | 'feature' | 'request' } }
  /** On a box: the IT desk's answer to a report (fleet chat M3). */
  | { type: 'desk_answer'; desk: 'bug' | 'feature' | 'request'; taskId: string }
  /** On a Control Center: a report from a box; `taskId` is the CC's copy. */
  | { type: 'desk_copy'; taskId: string; box: { id: string; name: string } }
  /** On a box: a Control Center broadcast in the Announcements group
   *  (0395); `broadcastId` makes a second call write nothing. */
  | { type: 'announcement'; broadcastId: string; title: string | null };

export type MessengerCallEndedReason =
  'finished' | 'cap_reached' | 'closed_by_admin' | 'service_off' | 'reconciled';

export const messengerConversations = pgTable('messenger_conversations', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: uuid('owner_id').notNull(),
  kind: text('kind').$type<'direct' | 'group'>().notNull(),
  title: text('title'),
  pictureAttachmentId: uuid('picture_attachment_id'),
  /** A group's icon, an emoji (0341); null for a direct chat. */
  icon: text('icon'),
  /** A group's colour, an app tint key (APP_TINTS, 0341); null for a direct chat. */
  color: text('color'),
  /** A group's info (0343): what it is for and its rules, at most 2000
   *  characters, written by its admins; null for a direct chat. Text the
   *  brain shows and never runs. */
  info: text('info'),
  /** A group's handle (0394): its address on the box, shown as @qa; 2 to
   *  30 lowercase letters, digits and dashes, unique on the box; null for a
   *  direct chat and a group without one. Every login on the box may post
   *  to it; a message that names it writes a copy line in the group. */
  handle: text('handle'),
  /** A group's intake form (0394): bug, feature or request (the Send to IT
   *  kinds), or null. The forms are fixed in @mantle/client-types. */
  intake: text('intake').$type<'bug' | 'feature' | 'request'>(),
  /** The box's one Announcements group (0395): only the system posts in it
   *  (the Control Center's broadcast); its members send nothing there. */
  announcements: boolean('announcements').default(false).notNull(),
  workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'set null' }),
  agentId: uuid('agent_id').references(() => agents.id, { onDelete: 'set null' }),
  /** A direct chat's two login ids, sorted and joined; null for a group. */
  directKey: text('direct_key'),
  /** The other person, when they are on another box (0422): the chat then
   *  holds one participant row, mine. Null for every other chat. */
  remote: jsonb('remote').$type<MessengerRemoteJson>(),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  lastSeq: bigint('last_seq', { mode: 'number' }).default(0).notNull(),
  lastMessageAt: timestamp('last_message_at', { withTimezone: true }),
  lastPreview: jsonb('last_preview').$type<MessengerPreviewJson>(),
  /** The group's agent answers with a voice note too. Stored (0342);
   *  nothing reads it yet. */
  voiceReplies: boolean('voice_replies').default(false).notNull(),
});

export const messengerParticipants = pgTable('messenger_participants', {
  id: uuid('id').primaryKey().defaultRandom(),
  conversationId: uuid('conversation_id')
    .notNull()
    .references(() => messengerConversations.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<'login' | 'agent'>().notNull(),
  loginId: uuid('login_id'),
  agentId: uuid('agent_id').references(() => agents.id, { onDelete: 'cascade' }),
  /** A group admin (the creator first); a direct chat has none. */
  admin: boolean('admin').default(false).notNull(),
  joinedAt: timestamp('joined_at', { withTimezone: true }).defaultNow().notNull(),
  addedBy: uuid('added_by'),
  leftAt: timestamp('left_at', { withTimezone: true }),
  /** Set with left_at: the participant reads up to here and nothing after. */
  leftSeq: bigint('left_seq', { mode: 'number' }),
  lastReadSeq: bigint('last_read_seq', { mode: 'number' }).default(0).notNull(),
  mentionSeq: bigint('mention_seq', { mode: 'number' }).default(0).notNull(),
  clearedBeforeSeq: bigint('cleared_before_seq', { mode: 'number' }).default(0).notNull(),
  /** A login added later reads only the seqs above this (its add line on). */
  fromSeq: bigint('from_seq', { mode: 'number' }).default(0).notNull(),
  muted: boolean('muted').default(false).notNull(),
});

export const messengerMessages = pgTable('messenger_messages', {
  id: uuid('id').primaryKey().defaultRandom(),
  conversationId: uuid('conversation_id')
    .notNull()
    .references(() => messengerConversations.id, { onDelete: 'cascade' }),
  seq: bigint('seq', { mode: 'number' }).notNull(),
  authorKind: text('author_kind').$type<MessengerAuthorKind>().notNull(),
  authorLoginId: uuid('author_login_id'),
  authorAgentId: uuid('author_agent_id').references(() => agents.id, { onDelete: 'set null' }),
  authorName: text('author_name'),
  /** The label shown: an OAuth client name, a key label, a peer name. */
  via: text('via'),
  /** The credential: oauth:<client id>, key:<key id>, peer:<peer id>. */
  viaRef: text('via_ref'),
  body: text('body').default('').notNull(),
  attachments: jsonb('attachments').$type<string[]>().default([]).notNull(),
  mentions: jsonb('mentions').$type<MessengerMentionJson[]>().default([]).notNull(),
  replyToSeq: bigint('reply_to_seq', { mode: 'number' }),
  clientMsgId: text('client_msg_id'),
  status: text('status').$type<'complete' | 'pending' | 'failed'>().default('complete').notNull(),
  turnId: uuid('turn_id'),
  error: text('error'),
  /** A system line that marks a call (0342): {type, callId, ...}; null on
   *  an ordinary row. */
  event: jsonb('event').$type<MessengerEventJson>(),
  /** A remote line's id on its own box (0422): stored once, found by an edit. */
  remoteId: uuid('remote_id'),
  /** My line in a chat with another box: how far it got; `error` says why it
   *  failed. Null on every other row. */
  delivery: text('delivery').$type<MessengerDelivery>(),
  editedAt: timestamp('edited_at', { withTimezone: true }),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const messengerAttachments = pgTable('messenger_attachments', {
  id: uuid('id').primaryKey().defaultRandom(),
  conversationId: uuid('conversation_id')
    .notNull()
    .references(() => messengerConversations.id, { onDelete: 'cascade' }),
  messageId: uuid('message_id').references(() => messengerMessages.id, { onDelete: 'cascade' }),
  uploaderLoginId: uuid('uploader_login_id'),
  kind: text('kind').$type<'image' | 'file' | 'voice' | 'audio' | 'video'>().notNull(),
  name: text('name').notNull(),
  mime: text('mime').notNull(),
  bytes: bigint('bytes', { mode: 'number' }).notNull(),
  sha256: text('sha256').notNull(),
  path: text('path').notNull(),
  durationMs: integer('duration_ms'),
  width: integer('width'),
  height: integer('height'),
  thumbPath: text('thumb_path'),
  transcript: text('transcript'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const messengerReactions = pgTable(
  'messenger_reactions',
  {
    messageId: uuid('message_id')
      .notNull()
      .references(() => messengerMessages.id, { onDelete: 'cascade' }),
    loginId: uuid('login_id').notNull(),
    emoji: text('emoji').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.loginId, t.emoji] })],
);

/** The pins of the one list: a conversation, or an agent thread. */
export const messengerFavourites = pgTable(
  'messenger_favourites',
  {
    loginId: uuid('login_id').notNull(),
    kind: text('kind').$type<'conversation' | 'agent'>().notNull(),
    refId: uuid('ref_id').notNull(),
    rank: integer('rank').default(0).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.loginId, t.kind, t.refId] })],
);

/** "Online": the messenger stream's heartbeat, at most once a minute. */
export const loginPresence = pgTable('login_presence', {
  loginId: uuid('login_id').primaryKey(),
  lastActiveAt: timestamp('last_active_at', { withTimezone: true }).defaultNow().notNull(),
});

/**
 * A call (0342): a LiveKit room named after the
 * conversation, opened by a participant's tap and closed by the webhook,
 * the reconciler, an admin or the service switch. started_seq is the seq of
 * its "call started" line: row security answers the row as it answers
 * that line. Written only by @mantle/content/messenger-calls.
 */
export const messengerCalls = pgTable('messenger_calls', {
  id: uuid('id').primaryKey().defaultRandom(),
  conversationId: uuid('conversation_id')
    .notNull()
    .references(() => messengerConversations.id, { onDelete: 'cascade' }),
  roomName: text('room_name').notNull(),
  kind: text('kind').$type<'audio' | 'video'>().default('audio').notNull(),
  startedBy: uuid('started_by'),
  startedSeq: bigint('started_seq', { mode: 'number' }).notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  endedReason: text('ended_reason').$type<MessengerCallEndedReason>(),
  durationS: integer('duration_s'),
  maxParticipants: integer('max_participants').default(0).notNull(),
  agentId: uuid('agent_id').references(() => agents.id, { onDelete: 'set null' }),
  agentSeconds: integer('agent_seconds').default(0).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

/** One stay in a call (0342): written by the webhook handler, corrected by
 *  the reconciler. A login that leaves and joins again has two rows. */
export const messengerCallParticipants = pgTable('messenger_call_participants', {
  id: uuid('id').primaryKey().defaultRandom(),
  callId: uuid('call_id')
    .notNull()
    .references(() => messengerCalls.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<'login' | 'agent'>().notNull(),
  loginId: uuid('login_id'),
  agentId: uuid('agent_id').references(() => agents.id, { onDelete: 'cascade' }),
  joinedAt: timestamp('joined_at', { withTimezone: true }).defaultNow().notNull(),
  leftAt: timestamp('left_at', { withTimezone: true }),
  /** What the client said it is (web, desktop, phone). */
  device: text('device'),
});

/** The LiveKit webhook's replay guard (0342): one row per event id. */
export const messengerCallWebhooks = pgTable('messenger_call_webhooks', {
  eventId: text('event_id').primaryKey(),
  event: text('event').notNull(),
  roomName: text('room_name'),
  receivedAt: timestamp('received_at', { withTimezone: true }).defaultNow().notNull(),
});

export type MessengerConversationRow = typeof messengerConversations.$inferSelect;
export type MessengerCallRow = typeof messengerCalls.$inferSelect;
export type MessengerCallParticipantRow = typeof messengerCallParticipants.$inferSelect;
export type MessengerParticipantRow = typeof messengerParticipants.$inferSelect;
export type MessengerMessageRow = typeof messengerMessages.$inferSelect;
