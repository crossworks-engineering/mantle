-- Rollback of 0418_app_cover: what an operator MAY run before pinning the
-- image one release back (plan v3.2 rule 2, a one-image rollback). Not a
-- migration: nothing runs it on its own.
--
-- An older image never reads or writes apps.cover and apps.cover_at and works
-- with 0418 in place: leaving them is safe. This revert drops both (the
-- header pictures are lost, the apps show their icon again) and takes 0418
-- off the ledger, so the next roll forward runs it again.
--
-- Run it while the newer image is still up, as the superuser, in one
-- transaction:
--   docker exec mantle_web cat /app/packages/db/rollback/0418_app_cover.revert.sql \
--     | docker exec -i mantle_pg psql -U postgres -d postgres -v ON_ERROR_STOP=1 -1
-- then pin the older image straight away (docs/update-prod.md "Rollback").
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
ALTER TABLE "public"."apps" DROP COLUMN IF EXISTS "cover_at";
--> statement-breakpoint
ALTER TABLE "public"."apps" DROP COLUMN IF EXISTS "cover";
--> statement-breakpoint
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1793073600000;
