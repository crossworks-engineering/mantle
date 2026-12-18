-- Rollback of 0413_keys_area_admin: what an operator MAY run before pinning
-- the image one release back (plan v3.2 rule 2, a one-image rollback). Not a
-- migration: nothing runs it on its own.
--
-- An older image works with 0413 in place: it asks the same rule by the
-- same name. Left in place, an Admin user outside System keeps the keys
-- area on the older image too. Run this to give the keys area back to the
-- System users only (mantle_area_rule as 0391 left it). It takes 0413 off
-- the ledger, so the next roll forward applies it again.
--
-- Run it while the newer image is still up, as the superuser, in one
-- transaction:
--   docker exec mantle_web cat /app/packages/db/rollback/0413_keys_area_admin.revert.sql \
--     | docker exec -i mantle_pg psql -U postgres -d postgres -v ON_ERROR_STOP=1 -1
-- then pin the older image straight away (docs/update-prod.md "Rollback").
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."mantle_area_rule"(login uuid, area text)
  RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = "public", pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM "public"."mantle_admin_seat"(login) s
     WHERE s."enabled"
       AND area IN ('settings', 'users', 'assistants', 'connectors', 'keys')
       AND coalesce(s."limits" -> 'areas' ->> area, '') <> 'false'
       AND (area = 'users'
            OR EXISTS (SELECT 1 FROM "public"."workspaces" w
                         JOIN "public"."workspace_users" u
                           ON u."workspace_id" = w."id" AND u."login_id" = login
                        WHERE w."owner_id" = "public"."mantle_brain_id"()
                          AND w."bridge_key" = 'system' AND w."archived_at" IS NULL)))
$$;
--> statement-breakpoint
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1792929600000;
