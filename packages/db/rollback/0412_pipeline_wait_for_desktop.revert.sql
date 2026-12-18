-- Rollback of 0412_pipeline_wait_for_desktop: what an operator MAY run
-- before pinning the image one release back (plan v3.2 rule 2, a one-image
-- rollback). Not a migration: nothing runs it on its own.
--
-- An older image never reads or writes pipeline_state.wait_for_desktop and
-- works with 0412 in place (the column has a default): leaving it is safe.
-- But the older image PAYS for the asks of an Agent that waited: it does
-- not know the switch. To keep such an Agent from a paid ask on the older
-- image, switch it off in its workspaces first (pipeline_set, `off_in`).
--
-- This revert drops the column and takes 0412 off the ledger, so the next
-- roll forward runs it again (0412 is re-runnable). Every Agent then pays
-- for its asks until an Admin sets the switch again.
--
-- Run it while the newer image is still up, as the superuser, in one
-- transaction:
--   docker exec mantle_web cat /app/packages/db/rollback/0412_pipeline_wait_for_desktop.revert.sql \
--     | docker exec -i mantle_pg psql -U postgres -d postgres -v ON_ERROR_STOP=1 -1
-- then pin the older image straight away (docs/update-prod.md "Rollback").
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
ALTER TABLE "public"."pipeline_state" DROP COLUMN IF EXISTS "wait_for_desktop";
--> statement-breakpoint
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1792843200000;
