-- Page history (owner's word 2026-12-21; docs/pages.md,
-- "History").
--
-- A page joins the numbered history line apps, tables and files have
-- (node_snapshots, node_kind 'page'). When a commit publishes a new doc,
-- the doc it replaces is kept as a 'commit' row: the ProseMirror JSON in
-- the new column `doc`, the page's version it was in `schema_version`.
-- No file on disk (db_path stays NULL), so no store and no tombstone. The
-- newest PAGE_HISTORY_KEEP rows stay per page (packages/content/src/pages/
-- history.ts). A restore writes a version into the page's DRAFT only; the
-- commit after it keeps the doc it replaces, so a restore is undone the
-- same way.
--
--  - node_snapshots.doc: the page doc a row keeps (NULL for every other
--    kind).
--  - node_snapshots_kind_ck takes 'page'.
--
-- Rows only, no new table, no trigger that runs work, no LLM work. An old
-- version is never indexed: only pages.doc is. Rights are the existing
-- ones (the access matrix): a row is read where its page is read and
-- written with edit of its page.
-- Revert: packages/db/rollback/0417_page_history.revert.sql.
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
ALTER TABLE "public"."node_snapshots" ADD COLUMN IF NOT EXISTS "doc" jsonb;
--> statement-breakpoint
ALTER TABLE "public"."node_snapshots" DROP CONSTRAINT IF EXISTS "node_snapshots_kind_ck";
--> statement-breakpoint
ALTER TABLE "public"."node_snapshots" ADD CONSTRAINT "node_snapshots_kind_ck"
  CHECK ("node_kind" IN ('app', 'table', 'file', 'page'));
