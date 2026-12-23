-- Rollback of 0421_app_adopt: what an operator MAY run before pinning the
-- image one release back (plan v3.2 rule 2, a one-image rollback). Not a
-- migration: nothing runs it on its own.
--
-- An older image never reads or writes these columns and works with 0421 in
-- place: leaving them is safe. This revert drops them (the preview pictures
-- are lost, and an adopted app no longer knows where it came from) and takes
-- 0421 off the ledger, so the next roll forward runs it again.
--
-- Run it while the newer image is still up, as the superuser, in one
-- transaction:
--   docker exec mantle_web cat /app/packages/db/rollback/0421_app_adopt.revert.sql \
--     | docker exec -i mantle_pg psql -U postgres -d postgres -v ON_ERROR_STOP=1 -1
-- then pin the older image straight away (docs/update-prod.md "Rollback").
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
ALTER TABLE "public"."apps" DROP COLUMN IF EXISTS "adopted_next_version";
--> statement-breakpoint
ALTER TABLE "public"."apps" DROP COLUMN IF EXISTS "adopted_from";
--> statement-breakpoint
ALTER TABLE "public"."apps" DROP COLUMN IF EXISTS "preview_at";
--> statement-breakpoint
ALTER TABLE "public"."apps" DROP COLUMN IF EXISTS "preview";
--> statement-breakpoint
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1793404800000;
