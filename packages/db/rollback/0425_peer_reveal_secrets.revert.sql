-- Rollback of 0425_peer_reveal_secrets: what an operator MAY run before pinning the
-- image one release back (plan v3.2 rule 2, a one-image rollback). Not a
-- migration: nothing runs it on its own.
--
-- Leaving 0425 in place is safe for an older image: nothing there reads the
-- column, and nothing there sets mantle.no_secrets, so the read rule
-- answers as it did. This revert puts that rule back and FORGETS which
-- linked boxes may reveal secrets (an Admin user turns it on again) and takes
-- 0425 off the ledger, so the next roll forward runs it again.
--
-- Run it while the newer image is still up, as the superuser, in one
-- transaction:
--   docker exec mantle_web cat /app/packages/db/rollback/0425_peer_reveal_secrets.revert.sql \
--     | docker exec -i mantle_pg psql -U postgres -d postgres -v ON_ERROR_STOP=1 -1
-- then pin the older image straight away (docs/update-prod.md "Rollback").
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
ALTER POLICY "nodes_user_read" ON "public"."nodes"
  USING ("read_ws" && (SELECT "public"."mantle_scope_ws"())
         AND ("login_id" IS NULL OR "login_id" = (SELECT "public"."mantle_login_id"())));
--> statement-breakpoint
ALTER TABLE "public"."mantle_peers" DROP COLUMN IF EXISTS "reveal_secrets";
--> statement-breakpoint
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1793664000000;
