-- Rollback of 0426_control_alerts: what an operator MAY run before pinning the
-- image one release back (plan v3.2 rule 2, a one-image rollback). Not a
-- migration: nothing runs it on its own.
--
-- Leaving 0426 in place is safe for an older image: nothing there reads or
-- writes the column. This revert FORGETS which rules are red (after the next
-- roll forward, each rule that is still red is told once more) and takes
-- 0426 off the ledger, so the next roll forward runs it again.
--
-- Run it while the newer image is still up, as the superuser, in one
-- transaction:
--   docker exec mantle_web cat /app/packages/db/rollback/0426_control_alerts.revert.sql \
--     | docker exec -i mantle_pg psql -U postgres -d postgres -v ON_ERROR_STOP=1 -1
-- then pin the older image straight away (docs/update-prod.md "Rollback").
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
ALTER TABLE "public"."control_boxes" DROP COLUMN IF EXISTS "alerts";
--> statement-breakpoint
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1793750400000;
