-- Rollback of 0423_workspace_kb: what an operator MAY run before pinning the
-- image one release back (plan v3.2 rule 2, a one-image rollback). Not a
-- migration: nothing runs it on its own.
--
-- Leaving 0423 in place is safe for an older image: nothing there reads the
-- column. This revert DROPS every workspace's knowledge base layout (never an
-- item) and takes 0423 off the ledger, so the next roll forward runs it again.
--
-- Run it while the newer image is still up, as the superuser, in one
-- transaction:
--   docker exec mantle_web cat /app/packages/db/rollback/0423_workspace_kb.revert.sql \
--     | docker exec -i mantle_pg psql -U postgres -d postgres -v ON_ERROR_STOP=1 -1
-- then pin the older image straight away (docs/update-prod.md "Rollback").
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
DROP FUNCTION IF EXISTS "public"."mantle_ws_set_kb"(uuid, uuid, jsonb);
--> statement-breakpoint
ALTER TABLE "public"."workspaces" DROP COLUMN IF EXISTS "kb";
--> statement-breakpoint
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1793491200000;
