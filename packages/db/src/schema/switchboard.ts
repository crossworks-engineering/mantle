import {
  bigint,
  boolean,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * The Switchboard (migration 0422, docs/switchboard.md): direct chats between
 * people on two boxes of one company. Every box holds the first three
 * tables; the hub's box alone fills the last two.
 */

/** A file of a line that crosses boxes. Its bytes go beside the line. */
export type SwitchboardFile = { name: string; mime: string; bytes: number; sha256: string };

/** What a line, an edit or a delete carries from box to box. The hub stamps
 *  who sent it (`from.name`, `from.siteName`) from its own lists. */
export type SwitchboardPayload = {
  /** The person on the receiving box. */
  to: string;
  from: { login: string; name?: string; siteName?: string };
  body?: string;
  /** The id of the line it answers, on the box that wrote that line. */
  replyTo?: string | null;
  files?: SwitchboardFile[];
  /** The agent or key that wrote the line on the person's account. */
  via?: string | null;
  /** On a `status`: how the line `message_id` ended, and why it failed. */
  status?: 'delivered' | 'failed';
  reason?: string;
};

export type SwitchboardKind = 'line' | 'edit' | 'delete';

/** A person of another box, as the hub passes it on. `e`: the SHA-256 of the
 *  email in lowercase. */
export type SwitchboardPerson = { id: string; name: string; e: string | null };

/** The hub this box was told to join (one row), and the box's own opt-out. */
export const switchboardLink = pgTable('switchboard_link', {
  id: boolean('id').primaryKey().default(true),
  hubUrl: text('hub_url'),
  /** This box's id and name at the hub. */
  boxId: uuid('box_id'),
  boxName: text('box_name'),
  /** The company switch, as the Control Center last said it. */
  companyOn: boolean('company_on').default(false).notNull(),
  /** This box stays out, whatever the company switch says. */
  closed: boolean('closed').default(false).notNull(),
  /** Since when the connection stands; null: not connected. */
  connectedAt: timestamp('connected_at', { withTimezone: true }),
  error: text('error'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const switchboardPeople = pgTable(
  'switchboard_people',
  {
    siteId: uuid('site_id').notNull(),
    loginId: uuid('login_id').notNull(),
    name: text('name').notNull(),
    siteName: text('site_name').notNull(),
    emailHash: text('email_hash'),
  },
  (t) => [primaryKey({ name: 'switchboard_people_pk', columns: [t.siteId, t.loginId] })],
);

/** What the hub has not taken yet, written with the message. */
export const switchboardOutbox = pgTable('switchboard_outbox', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  toSite: uuid('to_site').notNull(),
  kind: text('kind').$type<SwitchboardKind>().notNull(),
  messageId: uuid('message_id').notNull(),
  payload: jsonb('payload').$type<SwitchboardPayload>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

/** The boxes of the network, on the hub's box. `in`: it may connect. `out`:
 *  the box opted out. `off`: the company switch is off, or it does not
 *  answer the case yet (`reason`). */
export const switchboardBoxes = pgTable('switchboard_boxes', {
  boxId: uuid('box_id').primaryKey(),
  name: text('name').notNull(),
  tokenHash: text('token_hash'),
  state: text('state').$type<'in' | 'out' | 'off'>().notNull(),
  reason: text('reason'),
  people: jsonb('people').$type<SwitchboardPerson[]>().default([]).notNull(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

/** What waits for a box, on the hub's box; deleted when the box took it. */
export const switchboardQueue = pgTable('switchboard_queue', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  toBox: uuid('to_box').notNull(),
  fromBox: uuid('from_box').notNull(),
  kind: text('kind').$type<SwitchboardKind | 'status'>().notNull(),
  messageId: uuid('message_id').notNull(),
  payload: jsonb('payload').$type<SwitchboardPayload>().notNull(),
  bytes: bigint('bytes', { mode: 'number' }).default(0).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});
