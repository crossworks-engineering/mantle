-- Rollback of 0420_workspace_bulletin: what an operator MAY run before
-- pinning the image one release back (plan v3.2 rule 2, a one-image
-- rollback). Not a migration: nothing runs it on its own.
--
-- Leaving 0420 in place is safe for an older image: nothing there reads the
-- column. This revert DROPS every workspace's Bulletin settings and cards
-- (never an item) and takes 0420 off the ledger, so the next roll forward
-- runs it again.
--
-- Run it while the newer image is still up, as the superuser, in one
-- transaction:
--   docker exec mantle_web cat /app/packages/db/rollback/0420_workspace_bulletin.revert.sql \
--     | docker exec -i mantle_pg psql -U postgres -d postgres -v ON_ERROR_STOP=1 -1
-- then pin the older image straight away (docs/update-prod.md "Rollback").
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
DROP FUNCTION IF EXISTS "public"."mantle_ws_set_bulletin"(uuid, uuid, jsonb);
--> statement-breakpoint
ALTER TABLE "public"."workspaces" DROP COLUMN IF EXISTS "bulletin";
--> statement-breakpoint
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1793318400000;
