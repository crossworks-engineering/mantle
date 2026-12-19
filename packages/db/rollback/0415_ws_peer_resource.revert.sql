-- Rollback of 0415_ws_peer_resource: what an operator MAY run before
-- pinning the image one release back (plan v3.2 rule 2, a one-image
-- rollback). Not a migration: nothing runs it on its own.
--
-- An older image never makes a `peer` resource, and its definers (0307)
-- refuse the kind. Leaving 0415 in place is safe for it, except that a
-- workspace's resource list may show a row of a kind it does not know.
--
-- This revert removes every `peer` resource, the two triggers and their functions,
-- puts the CHECK of 0241 back, and takes 0415 off the ledger, so the next
-- roll forward runs it again (0415 is re-runnable). The three resource
-- definers keep 0415's body: re-run 0307's section 9 to put 0307's back.
--
-- Run it while the newer image is still up, as the superuser, in one
-- transaction:
--   docker exec mantle_web cat /app/packages/db/rollback/0415_ws_peer_resource.revert.sql \
--     | docker exec -i mantle_pg psql -U postgres -d postgres -v ON_ERROR_STOP=1 -1
-- then pin the older image straight away (docs/update-prod.md "Rollback").
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
DELETE FROM "public"."workspace_resources" WHERE "type" = 'peer';
--> statement-breakpoint
DROP TRIGGER IF EXISTS "workspace_users_box_not_moderator" ON "public"."workspace_users";
--> statement-breakpoint
DROP FUNCTION IF EXISTS "public"."mantle_ws_box_not_moderator"();
--> statement-breakpoint
DROP TRIGGER IF EXISTS "mantle_peers_ws_resource_gone" ON "public"."mantle_peers";
--> statement-breakpoint
DROP FUNCTION IF EXISTS "public"."mantle_ws_peer_gone"();
--> statement-breakpoint
ALTER TABLE "public"."workspace_resources" DROP CONSTRAINT IF EXISTS "workspace_resources_type_ck";
--> statement-breakpoint
ALTER TABLE "public"."workspace_resources" ADD CONSTRAINT "workspace_resources_type_ck"
  CHECK ("type" IN ('assistant', 'connector'));
--> statement-breakpoint
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1793030400000;
