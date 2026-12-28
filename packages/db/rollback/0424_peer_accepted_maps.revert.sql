-- Rollback of 0424_peer_accepted_maps: what an operator MAY run before pinning the
-- image one release back (plan v3.2 rule 2, a one-image rollback). Not a
-- migration: nothing runs it on its own.
--
-- Leaving 0424 in place is safe for an older image: nothing there reads the
-- column. This revert FORGETS which shared Recall maps were accepted (an Admin
-- user accepts them again) and takes 0424 off the ledger, so the next roll
-- forward runs it again.
--
-- Run it while the newer image is still up, as the superuser, in one
-- transaction:
--   docker exec mantle_web cat /app/packages/db/rollback/0424_peer_accepted_maps.revert.sql \
--     | docker exec -i mantle_pg psql -U postgres -d postgres -v ON_ERROR_STOP=1 -1
-- then pin the older image straight away (docs/update-prod.md "Rollback").
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
ALTER TABLE "public"."mantle_peers" DROP COLUMN IF EXISTS "accepted_maps";
--> statement-breakpoint
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1793577600000;
