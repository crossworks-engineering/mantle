-- Rollback of 0416_mcp_calls_keep: what an operator MAY run before pinning
-- the image one release back (plan v3.2 rule 2, a one-image rollback). Not
-- a migration: nothing runs it on its own.
--
-- Optional: an older image works with 0416 in place. It never reads
-- mcp_calls.login_email (the column is nullable, its insert names the
-- columns it writes), and SET NULL on a login's delete only keeps rows the
-- older image would have dropped.
--
-- This revert puts ON DELETE CASCADE back, drops login_email and takes
-- 0416 off the ledger, so the next roll forward runs it again (0416 is
-- re-runnable). Rows whose login is already gone (login_id NULL) stay.
--
-- Run it while the newer image is still up, as the superuser, in one
-- transaction:
--   docker exec mantle_web cat /app/packages/db/rollback/0416_mcp_calls_keep.revert.sql \
--     | docker exec -i mantle_pg psql -U postgres -d postgres -v ON_ERROR_STOP=1 -1
-- then pin the older image straight away (docs/update-prod.md "Rollback").
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
ALTER TABLE "public"."mcp_calls" DROP CONSTRAINT IF EXISTS "mcp_calls_login_id_fkey";
--> statement-breakpoint
ALTER TABLE "public"."mcp_calls"
  ADD CONSTRAINT "mcp_calls_login_id_fkey"
  FOREIGN KEY ("login_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "public"."mcp_calls" DROP COLUMN IF EXISTS "login_email";
--> statement-breakpoint
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1793044800000;
