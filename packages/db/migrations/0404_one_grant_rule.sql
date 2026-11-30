-- T14 step M5 (plan page d24c8060): the grant rule written once, and the
-- heads lock filter reads an item as the read rule does.
--
-- 1. mantle_grant_rule: the rule of a grant change (0279, 0383), pure, in
--    one place. mantle_grant_change asks it (its body is 0383's, the CASE
--    replaced by the call); the grants panel's TypeScript asks the same
--    rule (grantRuleAllows, packages/content/src/grants.ts), and
--    one-rule.db.test.ts holds the two equal for every input.
-- 2. mantle_heads_scope_filter (0280): an id the write role's scope reads
--    by its workspaces but not by its login (a per-login item of another
--    login, nodes.login_id) is dropped too, as the nodes read rule (0242)
--    hides it. A tighten: a heads lock only orders writes, and no write of
--    that item passes the row rule anyway.
--
-- No table changes, no lock beyond the function rows, no trigger, nothing
-- that starts work. The image one release back calls both functions by
-- the same signatures, so there is no rollback file.
CREATE OR REPLACE FUNCTION "public"."mantle_grant_rule"(
  op text, manage boolean, moderates boolean, is_home boolean, w boolean)
  RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
           WHEN op IN ('exclude', 'remove') THEN coalesce(manage, false) OR coalesce(moderates, false)
           WHEN op = 'write' AND coalesce(is_home, false) THEN coalesce(manage, false)
           WHEN op = 'write' AND NOT coalesce(w, false) THEN coalesce(manage, false) OR coalesce(moderates, false)
           ELSE coalesce(manage, false) AND coalesce(moderates, false)
         END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."mantle_grant_rule"(text, boolean, boolean, boolean, boolean) FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."mantle_grant_change"(
  op text, node uuid, ws uuid, w boolean, actor uuid)
  RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = "public", pg_temp AS $$
DECLARE
  home uuid;
  rd uuid[];
  row_home boolean;
  manage boolean;
  moderates boolean;
  ok boolean;
  who uuid := coalesce("public"."mantle_login_id"(), actor);
BEGIN
  IF op IS NULL OR op NOT IN ('add', 'exclude', 'hand', 'write', 'remove', 'restore') THEN
    RAISE EXCEPTION 'mantle_grant_change: unknown op %', op USING ERRCODE = '22023';
  END IF;
  SELECT n."home_ws", n."read_ws" INTO home, rd FROM "public"."nodes" n
   WHERE n."id" = node AND n."owner_id" = "public"."mantle_brain_id"();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not allowed to change this item' USING ERRCODE = '42501';
  END IF;
  SELECT g."is_home" INTO row_home FROM "public"."item_grants" g
   WHERE g."node_id" = node AND g."workspace_id" = ws;
  manage := "public"."mantle_may_manage_home"(home, rd);
  moderates := coalesce(ws = ANY ("public"."mantle_scope_mod_ws"()), false);
  ok := "public"."mantle_grant_rule"(op, manage, moderates, row_home, w);
  PERFORM "public"."mantle_grant_refuses"(ok, format('%s on item_grants: no right to change this grant', op),
    CASE WHEN manage THEN 'not allowed to grant to that workspace' ELSE 'not allowed to change this item' END);
  IF op = 'add' THEN
    IF row_home IS NULL THEN
      INSERT INTO "public"."item_grants" ("node_id", "workspace_id", "write", "granted_by")
      VALUES (node, ws, coalesce(w, false), who);
    ELSE
      UPDATE "public"."item_grants"
         SET "excluded" = false, "via_folder_id" = NULL, "write" = coalesce(w, false),
             "granted_by" = who, "granted_at" = now()
       WHERE "node_id" = node AND "workspace_id" = ws;
    END IF;
  ELSIF op = 'exclude' THEN
    UPDATE "public"."item_grants"
       SET "excluded" = true, "write" = false, "via_folder_id" = NULL,
           "granted_by" = who, "granted_at" = now()
     WHERE "node_id" = node AND "workspace_id" = ws;
  ELSIF op = 'hand' THEN
    UPDATE "public"."item_grants"
       SET "via_folder_id" = NULL, "granted_by" = who, "granted_at" = now()
     WHERE "node_id" = node AND "workspace_id" = ws;
  ELSIF op = 'write' THEN
    UPDATE "public"."item_grants" SET "write" = coalesce(w, false)
     WHERE "node_id" = node AND "workspace_id" = ws;
  ELSE
    DELETE FROM "public"."item_grants" WHERE "node_id" = node AND "workspace_id" = ws;
  END IF;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."mantle_heads_scope_filter"(ids uuid[])
  RETURNS uuid[] LANGUAGE plpgsql VOLATILE
  SET search_path = "public", pg_temp AS $$
DECLARE
  dropped uuid[];
BEGIN
  IF ids IS NULL OR cardinality(ids) = 0 OR NOT "public"."mantle_caller_is_write_role"() THEN
    RETURN ids;
  END IF;
  -- The nodes read rule (0242): the scope's workspaces, and a per-login
  -- item only for its own login.
  SELECT coalesce(array_agg(n."id"), '{}'::uuid[]) INTO dropped
    FROM "public"."nodes" n
   WHERE n."id" = ANY (ids)
     AND NOT ("public"."mantle_check_row"(n."home_ws", n."write_ws", n."read_ws", 'read')
              AND (n."login_id" IS NULL OR n."login_id" = "public"."mantle_login_id"()));
  IF cardinality(dropped) = 0 THEN
    RETURN ids;
  END IF;
  IF NOT "public"."mantle_edit_refuses"(format('heads lock: %s id(s) the scope does not read', cardinality(dropped))) THEN
    RETURN ids;
  END IF;
  RETURN ARRAY(SELECT u.x FROM unnest(ids) AS u(x) WHERE NOT (u.x = ANY (dropped)));
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."mantle_heads_scope_filter"(uuid[]) FROM PUBLIC;
