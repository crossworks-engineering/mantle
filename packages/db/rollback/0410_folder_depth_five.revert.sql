-- Rollback of 0410_folder_depth_five: what an operator MAY run before
-- pinning the image one release back (plan v3.2 rule 2, a one-image
-- rollback). Not a migration: nothing runs it on its own.
--
-- It is optional, and leaving 0410 in place is the safer choice. An older
-- image works with it: its writers still refuse a fourth folder level
-- themselves, and its readers have no depth limit, so a folder made at
-- level 4 or 5 by the newer image is still listed and opened.
--
-- This revert puts the check back to three levels (`nlevel("path") <= 4`,
-- the definition of 0332) and takes 0410 off the ledger, so the next roll
-- forward applies it again (0410 is re-runnable). NOT VALID, so it does not
-- fail on a folder that already sits at level 4 or 5. But the check then
-- refuses any later UPDATE of such a folder row (a rename, a new icon, a
-- move that keeps it that deep) until the folder is moved higher up. Count
-- them first:
--   select count(*) from nodes where type = 'branch' and nlevel(path) > 4;
-- With a count above zero, do not run this file: leave 0410 in place.
--
-- Run it while the newer image is still up, as the superuser, in one
-- transaction:
--   docker exec mantle_web cat /app/packages/db/rollback/0410_folder_depth_five.revert.sql \
--     | docker exec -i mantle_pg psql -U postgres -d postgres -v ON_ERROR_STOP=1 -1
-- then pin the older image straight away (docs/update-prod.md "Rollback").
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
ALTER TABLE "public"."nodes" DROP CONSTRAINT IF EXISTS "nodes_tree_folder_depth_ck";
--> statement-breakpoint
ALTER TABLE "public"."nodes"
  ADD CONSTRAINT "nodes_tree_folder_depth_ck" CHECK (
    "type" <> 'branch'
    OR nlevel("path") <= 4
    OR subpath("path", 0, 1)::text NOT IN (
      'files', 'notes', 'pages', 'draw', 'tables', 'formulas',
      'apps', 'tasks', 'events', 'contacts', 'secrets', 'recall', 'present'
    )
  ) NOT VALID;
--> statement-breakpoint
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1792584000000;
