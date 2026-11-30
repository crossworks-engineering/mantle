-- Rollback of 0406_app_draft_updated_by: what an operator MAY run before
-- pinning the image one release back (plan v3.2 rule 2, a one-image
-- rollback). Not a migration: nothing runs it on its own.
--
-- An older image never reads or writes apps.draft_updated_by and works with
-- 0406 in place: leaving the column is safe. This revert drops it (the
-- edit check's trigger names it; the migrate of the older image makes that
-- trigger again from its own matrix, so it is dropped first here) and takes
-- 0406 off the ledger, so the next roll forward runs it again (0406 is
-- re-runnable). A draft then has no writer until it is written again: the
-- newer image's publish asks the confirm for it.
--
-- Run it while the newer image is still up, as the superuser, in one
-- transaction:
--   docker exec mantle_web cat /app/packages/db/rollback/0406_app_draft_updated_by.revert.sql \
--     | docker exec -i mantle_pg psql -U postgres -d postgres -v ON_ERROR_STOP=1 -1
-- then pin the older image straight away (docs/update-prod.md "Rollback").
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
DROP TRIGGER IF EXISTS "mantle_edit_check_cols_manage" ON "public"."apps";
--> statement-breakpoint
ALTER TABLE "public"."apps" DROP COLUMN IF EXISTS "draft_updated_by";
--> statement-breakpoint
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1792400001000;
