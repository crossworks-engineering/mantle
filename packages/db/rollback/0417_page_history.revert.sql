-- Rollback of 0417_page_history: what an operator MAY run before pinning the
-- image one release back (plan v3.2 rule 2, a one-image rollback). Not a
-- migration: nothing runs it on its own.
--
-- The older image writes no page rows and never reads them. This removes
-- the page rows (no files: a page row keeps its doc in the row), puts back
-- the 0384 kind check, drops the column and takes 0417 off the ledger, so
-- the next roll forward runs it again.
--
-- Run it while the newer image is still up, as the superuser, in one
-- transaction:
--   docker exec mantle_web cat /app/packages/db/rollback/0417_page_history.revert.sql \
--     | docker exec -i mantle_pg psql -U postgres -d postgres -v ON_ERROR_STOP=1 -1
-- then pin the older image straight away (docs/update-prod.md "Rollback").
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
DELETE FROM "public"."node_snapshots" WHERE "node_kind" = 'page';
--> statement-breakpoint
ALTER TABLE "public"."node_snapshots" DROP CONSTRAINT IF EXISTS "node_snapshots_kind_ck";
--> statement-breakpoint
ALTER TABLE "public"."node_snapshots" ADD CONSTRAINT "node_snapshots_kind_ck"
  CHECK ("node_kind" IN ('app', 'table', 'file'));
--> statement-breakpoint
ALTER TABLE "public"."node_snapshots" DROP COLUMN IF EXISTS "doc";
--> statement-breakpoint
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1793059200000;
