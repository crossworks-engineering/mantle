/**
 * Workspaces (migrations 0241 and 0242).
 *
 * A workspace has users (each with a Moderator tick), at most one assistant
 * and any number of connectors (workspace_resources). An item is shared by a
 * grant to a workspace (item_grants, the ONE truth for sharing), each with
 * its own Write switch; exactly one grant per item is its home. The derived
 * columns that row security reads (nodes.read_ws and the copy on facts) are
 * kept by triggers, never by the app; chunks and windows read their node
 * (migration 0249).
 */
import { ltree } from './_shared';
import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  check,
  customType,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { authUsers } from './auth-users';
import { nodes } from './nodes';
import { spaces } from './spaces';

export const workspaces = pgTable(
  'workspaces',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    /** Information only: who this workspace represents. Never a permission. */
    contactId: uuid('contact_id').references(() => nodes.id, { onDelete: 'set null' }),
    isAdmin: boolean('is_admin').notNull().default(false),
    /** Retired (0286): it marked the old built-in Team workspace, whose
     *  Admin users were kept as Moderators. False on every workspace; no
     *  rule reads it. */
    adminModerated: boolean('admin_moderated').notNull().default(false),
    /** The workspace the login bridge keeps: 'admin' (0250). 'team' named
     *  the old built-in Team workspace until 0286 made it a normal one.
     *  'system' marks the System workspace (0391): a subset of Admin whose
     *  users hold the settings, assistants, connectors and keys areas
     *  (mantle_area_rule, mantle_ws_system_id). */
    bridgeKey: text('bridge_key'),
    /** The workspace's home app (0276): its landing page shows it in place
     *  of the built-in Desk while the workspace holds the app and its
     *  published build is green. NULL = the built-in Desk. */
    landingAppId: uuid('landing_app_id').references(() => nodes.id, { onDelete: 'set null' }),
    /** The workspace's look (0285), set by whoever may rename it: a tint
     *  key of the folder palette and an emoji or `lucide:<name>`. NULL =
     *  the neutral colour and the default icon of its kind. */
    color: text('color'),
    icon: text('icon'),
    /** The workspace's Bulletin (0420, an EE screen, docs/bulletin.md): its
     *  settings and its cards. NULL = none yet. */
    bulletin: jsonb('bulletin').$type<Record<string, unknown>>(),
    /** The workspace's knowledge base (0423, docs/knowledge-base.md): its
     *  settings and its sections. NULL = none yet. */
    kb: jsonb('kb').$type<Record<string, unknown>>(),
    createdBy: uuid('created_by').references(() => authUsers.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('workspaces_one_admin_uq')
      .on(t.ownerId)
      .where(sql`${t.isAdmin}`),
    uniqueIndex('workspaces_bridge_key_uq')
      .on(t.ownerId, t.bridgeKey)
      .where(sql`${t.bridgeKey} is not null`),
    // The Admin and System names are reserved (0255, the System migration;
    // a brain where a workspace was already called System keeps the
    // Admin-only index, said in a NOTICE).
    uniqueIndex('workspaces_reserved_name_uq')
      .on(t.ownerId, sql`lower(btrim(${t.name}))`)
      .where(sql`${t.archivedAt} is null and lower(btrim(${t.name})) in ('admin', 'system')`),
    index('workspaces_landing_app_idx')
      .on(t.landingAppId)
      .where(sql`${t.landingAppId} is not null`),
  ],
);

export const workspaceUsers = pgTable(
  'workspace_users',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    loginId: uuid('login_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    moderator: boolean('moderator').notNull().default(false),
    /** Future per-user area switches (Admin workspace); empty = all on. */
    limits: jsonb('limits')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    addedBy: uuid('added_by').references(() => authUsers.id, { onDelete: 'set null' }),
    addedAt: timestamp('added_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.loginId] }),
    index('workspace_users_login_idx').on(t.loginId),
  ],
);

export const itemGrants = pgTable(
  'item_grants',
  {
    nodeId: uuid('node_id')
      .notNull()
      .references(() => nodes.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    write: boolean('write').notNull().default(false),
    isHome: boolean('is_home').notNull().default(false),
    /** The folder this row is derived from; NULL = set on the item by hand. */
    viaFolderId: uuid('via_folder_id').references(() => nodes.id, { onDelete: 'cascade' }),
    /** "Removed here" against a folder's grant. */
    excluded: boolean('excluded').notNull().default(false),
    /** Written by the level bridge (0250): the bridge rewrites only
     *  rows with this mark. */
    bridge: boolean('bridge').notNull().default(false),
    grantedBy: uuid('granted_by').references(() => authUsers.id, { onDelete: 'set null' }),
    grantedAt: timestamp('granted_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.nodeId, t.workspaceId] }),
    index('item_grants_workspace_idx').on(t.workspaceId, t.nodeId),
    uniqueIndex('item_grants_one_home_uq')
      .on(t.nodeId)
      .where(sql`${t.isHome}`),
    index('item_grants_via_folder_idx')
      .on(t.viaFolderId)
      .where(sql`${t.viaFolderId} is not null`),
  ],
);

/** The resource types a workspace may hold. A new type is one more value
 *  here and in the CHECK of migration 0241 (0415: peer). */
export const WORKSPACE_RESOURCE_TYPES = ['assistant', 'connector', 'peer'] as const;
export type WorkspaceResourceType = (typeof WORKSPACE_RESOURCE_TYPES)[number];

export const workspaceResources = pgTable(
  'workspace_resources',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    type: text('type').$type<WorkspaceResourceType>().notNull(),
    refId: text('ref_id').notNull(),
    write: boolean('write').notNull().default(false),
    settings: jsonb('settings')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    addedBy: uuid('added_by').references(() => authUsers.id, { onDelete: 'set null' }),
    addedAt: timestamp('added_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('workspace_resources_uq').on(t.workspaceId, t.type, t.refId),
    uniqueIndex('workspace_resources_one_assistant_uq')
      .on(t.workspaceId)
      .where(sql`${t.type} = 'assistant'`),
    uniqueIndex('workspace_resources_assistant_home_uq')
      .on(t.refId)
      .where(sql`${t.type} = 'assistant'`),
  ],
);

export const workspaceEvents = pgTable(
  'workspace_events',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'set null' }),
    actorId: uuid('actor_id').references(() => authUsers.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    subject: jsonb('subject')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    at: timestamp('at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('workspace_events_ws_idx').on(t.workspaceId, t.at)],
);

/** One narrow row per node: every writer locks heads FIRST (plan U1). */
export const nodeAclHead = pgTable('node_acl_head', {
  nodeId: uuid('node_id')
    .primaryKey()
    .references(() => nodes.id, { onDelete: 'cascade' }),
  version: bigint('version', { mode: 'number' }).notNull().default(0),
});

/** One row per (transaction, check) that missed its heads in 'warn' mode. */
export const headsCheckMisses = pgTable(
  'heads_check_misses',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    at: timestamp('at', { withTimezone: true }).defaultNow().notNull(),
    checkName: text('check_name').notNull(),
    nodeId: uuid('node_id'),
    detail: text('detail'),
  },
  (t) => [index('heads_check_misses_at_idx').on(t.at)],
);

/**
 * Statements that ran with no actor (migration 0275):
 * 'ts' when the app sent one with no actor bound, 'sql' when an item
 * table's write trigger found no mantle.actor. Written after the statement,
 * on another connection, at most 100 rows an hour per check
 * (mantle_actor_miss_log). No grant to any role.
 */
export const actorCheckMisses = pgTable(
  'actor_check_misses',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    at: timestamp('at', { withTimezone: true }).defaultNow().notNull(),
    source: text('source').notNull(),
    checkName: text('check_name').notNull(),
    actor: text('actor').notNull().default(''),
    detail: text('detail').notNull().default(''),
  },
  (t) => [index('actor_check_misses_check_at_idx').on(t.checkName, t.at)],
);

/**
 * The key the held-heads list is signed with. One row, read only by
 * the security definer functions of 0241: no grant to any role, row security
 * on with no policy. The app never reads or writes it.
 */
export const mantleHeadsKey = pgTable(
  'mantle_heads_key',
  {
    id: boolean('id').primaryKey().default(true),
    k: text('k')
      .notNull()
      .default(sql`(gen_random_uuid()::text || gen_random_uuid()::text)`),
  },
  (t) => [check('mantle_heads_key_id_check', sql`${t.id}`)],
);

const xid8 = customType<{ data: string }>({ dataType: () => 'xid8' });

/**
 * The rows a statement moved, keyed by transaction id: written by the move
 * row trigger, taken by the statement trigger of the same transaction
 * (never a session temp table). Unlogged, empty outside a running
 * statement; definer functions only.
 */
export const mantleMovedNodes = pgTable(
  'mantle_moved_nodes',
  {
    xid: xid8('xid').notNull(),
    id: uuid('id').notNull(),
    /** The owner before the move (0245): a move is exempt from the heads
     *  check only when the row was personal before AND after it. */
    oldOwner: uuid('old_owner'),
    /** The path before the move (0305): the statement check tells a
     *  folder's rename (the same parent) from a move by it. */
    oldPath: ltree('old_path'),
    /** Whether the row was a system folder before the move (0305): its
     *  rename stays manage even when the same write clears the flag. */
    oldSystem: boolean('old_system'),
  },
  (t) => [primaryKey({ columns: [t.xid, t.id] })],
);

/**
 * The nodes whose level changed in the running statement, keyed by
 * transaction id (0250): written by the bridge's row trigger, taken by its
 * statement trigger, so the level bridge runs once per statement. Unlogged,
 * empty outside a running statement; definer functions only. Goes with the
 * bridge.
 */
export const mantleBridgePending = pgTable(
  'mantle_bridge_pending',
  {
    xid: xid8('xid').notNull(),
    id: uuid('id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.xid, t.id] })],
);

export type Workspace = typeof workspaces.$inferSelect;
export type WorkspaceUser = typeof workspaceUsers.$inferSelect;
export type ItemGrant = typeof itemGrants.$inferSelect;
export type WorkspaceResource = typeof workspaceResources.$inferSelect;
