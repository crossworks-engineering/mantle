import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { HistoryActor } from '@mantle/client-types/role-names';
import type { AppManifest, AppSource, BuildRef } from './apps';

/**
 * Snapshots and versions of an item, one timeline per node (migration
 * 0219). Apps, and tables (`node_kind`; migration 0222), files (0384) and
 * pages (0417).
 *
 * Two kinds of row on one numbered line (`seq`, what the owner sees as v1,
 * v2 …):
 *  - a VERSION (`trigger` 'publish'): written in the publish transaction,
 *    the code that went live (source, manifest, build). No data.
 *  - a SNAPSHOT (`manual`, or `pre_*` taken automatically before a risky
 *    change): the code AND a copy of the app's SQLite database, a file under
 *    APP_DB_DIR/_snapshots (`db_path`, relative to APP_DB_DIR).
 *
 * A TABLE's line holds `commit` rows, the published workbook a
 * commit replaced, and `manual` ones; each a file under
 * TABLE_DB_DIR/_snapshots (`db_path` relative to TABLE_DB_DIR), no code.
 *
 * Append-only: a restore writes a new row (and the publish after it carries
 * `restored_from`); history is never rewritten. Rows outlive a deleted app
 * for 30 days (migration 0220), then the nightly purge removes them.
 */
export const nodeSnapshots = pgTable(
  'node_snapshots',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    ownerId: uuid('owner_id').notNull(),
    /** The item's id. No foreign key since migration 0220: an app's history
     *  outlives the app for 30 days (the trash, app-trash.ts). */
    nodeId: uuid('node_id').notNull(),
    /** 'app' | 'table' | 'file' | 'page'. */
    nodeKind: text('node_kind').notNull(),
    /** 1, 2, 3 … per node. */
    seq: integer('seq').notNull(),
    /** 'publish' | 'commit' (a table) | 'manual' | 'pre_restore' |
     *  'pre_schema' | 'pre_delete' | 'pre_import' | 'nightly' |
     *  'pre_mcp_write' | 'pre_code_edit' (0351: what a code-tool write
     *  changed, for code_undo; left out of the History list). */
    trigger: text('trigger').notNull(),
    note: text('note'),
    /** Who the row names: HISTORY_ACTORS (@mantle/client-types/role-names). */
    actor: text('actor').$type<HistoryActor>().notNull(),
    /** The member a 'member' row names (0235). */
    actorLoginId: uuid('actor_login_id'),
    /** The app's code at the time (null for a table). */
    code: jsonb('code').$type<AppSnapshotCode>(),
    /** A page's doc (ProseMirror JSON) as a commit replaced it (node_kind
     *  'page', 0417); null for every other kind. Never indexed. */
    doc: jsonb('doc').$type<Record<string, unknown>>(),
    /** sha256 of the canonical code JSON. */
    sourceHash: text('source_hash'),
    /** The published code's file count and total size, and whether a draft
     *  was kept, on the row so a History list never reads the code
     *  (migration 0224); null for a table. */
    fileCount: integer('file_count'),
    sourceBytes: bigint('source_bytes', { mode: 'number' }),
    hasDraft: boolean('has_draft'),
    /** The database copy, relative to APP_DB_DIR (a table's: TABLE_DB_DIR);
     *  null for a version. */
    dbPath: text('db_path'),
    dbBytes: bigint('db_bytes', { mode: 'number' }),
    /** app_databases.schema_version when the copy was taken; for a table,
     *  the table's version (tables.version) the copy holds. */
    schemaVersion: integer('schema_version'),
    /** The seq this row's content was restored from, when it was. */
    restoredFrom: integer('restored_from'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('node_snapshots_node_seq_uq').on(t.nodeId, t.seq),
    index('node_snapshots_owner_idx').on(t.ownerId),
  ],
);

/** What an app snapshot or version keeps of the code. */
export type AppSnapshotCode = {
  /** The app's name and look when it was taken (what a deleted app comes
   *  back as). Absent on older rows. */
  meta?: AppSnapshotMeta;
  source: AppSource;
  /** The unpublished draft at the time, when there was one. */
  draft: AppSource | null;
  manifest: AppManifest;
  publishedBuild: BuildRef | null;
  /** On a `pre_code_edit` row (0351, a code-tool write; its id is the
   *  write's edit_id): `source.files` holds only the files the write
   *  changed, as they were before (a file it created is absent). `changed`:
   *  each file it changed with its new text's short hash (null: removed);
   *  the author ceiling when it was taken, only when 'team'; on an undo's
   *  row, the edit it took back. */
  codeEdit?: {
    changed: Record<string, string | null>;
    /** The entry before, when the write moved it (an undo refuses). */
    entryWas?: string;
    authorLevel?: 'team';
    undoOf?: string;
  };
};

export type AppSnapshotMeta = {
  title: string;
  /** The author ceiling when it was taken, only when 'team': restoring this code, or bringing the app back from the
   *  trash, keeps it at team rules. */
  authorLevel?: 'team';
  /** MCP access when it was taken, only when on: bringing the app back from
   *  the trash keeps it. Absent on rows from before it was kept, which read
   *  as off. */
  mcpAccess?: true;
  icon?: string;
  color?: string;
  tags: string[];
  /** The workspace the app was homed in when it was taken: a deleted app's purge and restore are checked against
   *  it (mantle_may_manage). Absent on older snapshots: the Admin
   *  workspace. */
  homeWs?: string;
  /** On a pre_delete snapshot: the app was deleted by a login other than
   *  the brain's owner, or by a caller that named no login, so it stays in the trash until the
   *  owner purges it (the nightly purge skips it). */
  keepForOwner?: true;
  /** Who deleted it, with keepForOwner: null when the caller named no
   *  login. */
  deletedBy?: string | null;
};

export type NodeSnapshot = typeof nodeSnapshots.$inferSelect;
export type NewNodeSnapshot = typeof nodeSnapshots.$inferInsert;
