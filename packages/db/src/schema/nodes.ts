import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  jsonb,
  pgEnum,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { ltree, tsvector, vector } from './_shared';

/**
 * The tree of everything. Every storable thing in Mantle is a node; specialised
 * tables (emails, secrets, …) hang off `node_id`. `path` is materialised so we
 * can climb instantly with ltree's `<@` / `@>` operators.
 */
export const nodeType = pgEnum('node_type', [
  'branch',
  'email',
  'email_thread',
  'file',
  'note',
  'sermon',
  'contact',
  'secret',
  'task',
  'event',
  'printer_project',
  'telegram_message',
  'page',
  'table',
  'mantle_peer',
  'documentation',
  'journal',
  'location',
  'app',
  'formula',
  'draw',
  'recall',
  'present',
]);

export const nodes = pgTable(
  'nodes',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    ownerId: uuid('owner_id').notNull(), // FK to auth.users.id, enforced in SQL migration.
    parentId: uuid('parent_id'), // self-FK, enforced in SQL migration.
    type: nodeType('type').notNull(),
    title: text('title').notNull(),
    slug: text('slug'),
    data: jsonb('data')
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    path: ltree('path').notNull(),
    tags: text('tags')
      .array()
      .default(sql`'{}'::text[]`)
      .notNull(),
    embedding: vector(768)('embedding'),
    // `search_tsv` is a GENERATED ALWAYS column — declared here as a regular
    // tsvector so SELECTs can read it; the actual `GENERATED` clause is in
    // the SQL migration since Drizzle doesn't model that yet.
    searchTsv: tsvector('search_tsv'),
    // Retrieval weight, 0..1 (1 = full personal value). Default 1.0 leaves every
    // node untouched; the email pipeline lowers it for bulk/marketing mail
    // (mapped from emails.delivery_kind) so newsletters can't crowd out real
    // content at retrieval. A down-weight, never a filter. See migration 0073
    // + docs/recall-eval.md. Applied as ORDER BY (dist + λ·(1-salience)).
    salience: real('salience').notNull().default(1),
    /** Lineage: the node that replaced this one (a corrected page built from a
     *  stale file, an explicit correction). Never guessed from file names:
     *  a file's versions are its own history (docs/files.md, "File
     *  history"). Mirrors facts.superseded_by one layer up. Setting it also
     *  drops `salience` (materialized demotion — the existing ranking
     *  expression picks it up with zero query changes); read paths annotate
     *  hits with the successor so the model prefers it. See
     *  packages/content/src/supersede.ts. */
    supersededBy: uuid('superseded_by'),
    // The four tier-level columns of the old access model stay in the
    // database, frozen (0261); Drizzle does not name them, so no code reads or writes them and an insert takes the
    // database's defaults. schema-drift.test.ts allowlists them.

    /** Derived (migration 0241) from item_grants by
     *  triggers, never written by the app. The home workspace, the
     *  workspaces the item is granted to, and those whose grant has Write
     *  on. Row security for the workspace role reads read_ws. */
    homeWs: uuid('home_ws'),
    readWs: uuid('read_ws')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    writeWs: uuid('write_ws')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    /** A per-login row (a chat, a fact learned from one): read only by
     *  this login inside its workspaces. NULL = anyone there. */
    loginId: uuid('login_id'),
    /** Mixed (migration 0247): the summary, entities and facts were
     *  made from text that may hold an embed's words (before always fold).
     *  The old summary sits in node_mixed_summaries (admin only); marked
     *  facts are hidden outside Admin. Cleared when the extractor next
     *  writes a summary from folded text. */
    derivedMixed: boolean('derived_mixed').notNull().default(false),
    /** Why: 'version' (a newer version a person named with content_supersede;
     *  never guessed from file names since v0.709, and the old name pass's
     *  marks are cleared by `bun run maintain name-versions-clear`), 'migrated'
     *  (page built from this source), 'corrected' (explicit mark — demotes
     *  harder). */
    supersededReason: text('superseded_reason').$type<'version' | 'migrated' | 'corrected'>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('nodes_owner_idx').on(t.ownerId),
    index('nodes_parent_idx').on(t.parentId),
    index('nodes_type_idx').on(t.type),
    // The newest of a type (Recent files, the newest notes): migration 0402.
    index('nodes_type_updated_idx').on(t.type, t.updatedAt.desc()),
    // Successor-chain walks + reverse "what supersedes X" lookups; partial so
    // the (vast) non-superseded majority pays nothing.
    index('nodes_superseded_by_idx')
      .on(t.supersededBy)
      .where(sql`${t.supersededBy} is not null`),
    // Parked extractions (0246): the push worker counts them per event.
    index('nodes_extract_parked_idx')
      .on(t.ownerId)
      .where(sql`${t.data} ? 'extract_parked'`),
    // Owner-wide slug uniqueness applies to nodes that are neither folders nor
    // files. Folders (branches) rely on path-uniqueness below — two folders
    // under different parents may share a name (e.g. each upload surface's
    // dated `…/YYYY-MM-DD`). See migration 0032.
    uniqueIndex('nodes_owner_slug_uq')
      .on(t.ownerId, t.slug)
      .where(sql`${t.slug} is not null and ${t.type} not in ('branch', 'file')`),
    // A file's slug is its filename, unique per FOLDER (its path), like on
    // disk: the same name may live in two folders. Migrations 0184/0185.
    uniqueIndex('nodes_file_owner_path_slug_uq')
      .on(t.ownerId, t.path, t.slug)
      .where(sql`${t.slug} is not null and ${t.type} = 'file'`),
    // One branch per (owner, path). Emails and files legitimately share
    // paths so this is a partial index gated on type='branch'.
    uniqueIndex('nodes_branch_owner_path_uq')
      .on(t.ownerId, t.path)
      .where(sql`${t.type} = 'branch'`),
    // GiST on path, GIN on tags + tsvector, and the HNSW index on embedding
    // (partial, WHERE embedding IS NOT NULL — migration 0057) live in the SQL
    // migrations (Drizzle can't emit those operator classes yet).
  ],
);

export type Node = typeof nodes.$inferSelect;
export type NewNode = typeof nodes.$inferInsert;
