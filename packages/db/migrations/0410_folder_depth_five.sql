-- Folders nest five levels below a kind's root, not three (owner decision,
-- 2026-12-14; docs/folder-tree.md "Five levels").
--
-- The limit was a product choice of 2026-09-30, not a technical one: paths
-- are ltree, every reader uses ltree operators with no fixed depth, and
-- "nearest folder wins" orders by nlevel. The writers hold the limit
-- (TREE_MAX_DEPTH in @mantle/client-types/tree, FILES_MAX_FOLDER_DEPTH in
-- @mantle/files); this check is the database backstop, and a content test
-- pins the number here to TREE_MAX_DEPTH + 1 (the kind's root is level 1).
--
-- Only the number changes: `nlevel("path") <= 4` becomes `<= 6`. The list of
-- kind roots is the one 0332 set. NOT VALID as before: only new and changed
-- rows are checked, so no table scan and no long lock, and a row older than
-- the check is left alone.
--
-- Plain DDL, no data change, no trigger, no job: no folder or file moves and
-- no file is read again because of it. Content that an earlier upload or
-- archive extraction cut back into a third folder stays where it is.
-- Idempotent: a second run drops the check and makes the same one.
--
-- Rollback: packages/db/rollback/0410_folder_depth_five.revert.sql.
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
ALTER TABLE "public"."nodes" DROP CONSTRAINT IF EXISTS "nodes_tree_folder_depth_ck";
--> statement-breakpoint
ALTER TABLE "public"."nodes"
  ADD CONSTRAINT "nodes_tree_folder_depth_ck" CHECK (
    "type" <> 'branch'
    OR nlevel("path") <= 6
    OR subpath("path", 0, 1)::text NOT IN (
      'files', 'notes', 'pages', 'draw', 'tables', 'formulas',
      'apps', 'tasks', 'events', 'contacts', 'secrets', 'recall', 'present'
    )
  ) NOT VALID;
