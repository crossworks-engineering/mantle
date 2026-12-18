-- The keys area is every Admin user's (owner's word, 2026-12-18; dev-brain
-- task 481f1179). It was a System area since 0391.
--
--  - mantle_area_rule(login, area) (0391's body, one line changed): the
--    Admin seat as before (enabled, the area not turned off on the Admin
--    row), AND the area is 'users' or 'keys', or the login is a user of the
--    live System workspace. Settings, assistants and connectors stay
--    System's.
--  - Every area reader (mantle_scope_has_area, mantle_login_areas,
--    mantle_scope_admin_facts, mantle_login_area) goes through this one
--    rule, so the routes, the MCP gate and the client menu follow with no
--    other change.
--  - An Admin row's limits still switch the area off for that login.
--
-- No table change, no row change, no trigger, no LLM work. Re-runnable.
-- Revert: packages/db/rollback/0413_keys_area_admin.revert.sql.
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
       AND (area IN ('users', 'keys')
            OR EXISTS (SELECT 1 FROM "public"."workspaces" w
                         JOIN "public"."workspace_users" u
                           ON u."workspace_id" = w."id" AND u."login_id" = login
                        WHERE w."owner_id" = "public"."mantle_brain_id"()
                          AND w."bridge_key" = 'system' AND w."archived_at" IS NULL)))
$$;
