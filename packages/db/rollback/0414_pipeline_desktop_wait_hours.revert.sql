-- Rollback of 0414_pipeline_desktop_wait_hours: what an operator MAY run
-- before pinning the image one release back (plan v3.2 rule 2, a one-image
-- rollback). Not a migration: nothing runs it on its own.
--
-- An older image never reads or writes pipeline_state.desktop_wait_hours
-- and works with 0414 in place (the column is nullable): leaving it is
-- safe. On the older image an Agent that waits never pays ("desktop only"),
-- whatever the column says.
--
-- This revert drops the column and takes 0414 off the ledger, so the next
-- roll forward runs it again (0414 is re-runnable). Every Agent that waits
-- then waits for ever until an Admin sets the hours again.
--
-- Run it while the newer image is still up, as the superuser, in one
-- transaction:
--   docker exec mantle_web cat /app/packages/db/rollback/0414_pipeline_desktop_wait_hours.revert.sql \
--     | docker exec -i mantle_pg psql -U postgres -d postgres -v ON_ERROR_STOP=1 -1
-- then pin the older image straight away (docs/update-prod.md "Rollback").
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
ALTER TABLE "public"."pipeline_state" DROP COLUMN IF EXISTS "desktop_wait_hours";
--> statement-breakpoint
DROP INDEX IF EXISTS "public"."ai_answer_cache_desktop_at";
--> statement-breakpoint
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1793016000000;
