-- Shared workspaces, the receiving box (docs/federation.md, "Shared
-- workspaces: a box is a user"): a linked box (a peer) is a workspace
-- resource, as a connector is. The members of a workspace that holds it read
-- what that box shares with this brain, over the link and live; nothing is
-- copied here. A resource of kind `peer` names the peer by its id; its Write
-- tick stays off (release 2). A box login is never a Moderator (a guard).
--
-- The three resource definers of 0307 take the kind `peer`, with the same
-- seat (mantle_ws_resource_seat: the connectors area) and the same events.
-- Re-runnable: the CHECK is dropped and made again, the definers replaced.
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
ALTER TABLE "public"."workspace_resources" DROP CONSTRAINT IF EXISTS "workspace_resources_type_ck";
--> statement-breakpoint
ALTER TABLE "public"."workspace_resources" ADD CONSTRAINT "workspace_resources_type_ck"
  CHECK ("type" IN ('assistant', 'connector', 'peer'));
--> statement-breakpoint
-- A linked box's login (an address under box.invalid) is never a Moderator:
-- the box is outside the team. One guard on the row, so every path meets
-- it (an add, the tick, a new workspace's maker, the MCP tools).
CREATE OR REPLACE FUNCTION "public"."mantle_ws_box_not_moderator"()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = "public", pg_temp AS $$
BEGIN
  IF NEW."moderator" AND EXISTS (
       SELECT 1 FROM "auth"."users" u
        WHERE u."id" = NEW."login_id" AND lower(u."email") LIKE '%@box.invalid') THEN
    RAISE EXCEPTION 'mantle_ws:box_login %: a linked box is never a Moderator', TG_OP
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."mantle_ws_box_not_moderator"() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "workspace_users_box_not_moderator" ON "public"."workspace_users";
--> statement-breakpoint
CREATE TRIGGER "workspace_users_box_not_moderator"
  BEFORE INSERT OR UPDATE OF "moderator", "login_id" ON "public"."workspace_users"
  FOR EACH ROW EXECUTE FUNCTION "public"."mantle_ws_box_not_moderator"();
--> statement-breakpoint
-- A peer unlinked (its node deleted, mantle_peers cascades) leaves no
-- resource behind: ref_id names many kinds, so no foreign key can, and the
-- roles that delete a peer may not delete a resource row.
CREATE OR REPLACE FUNCTION "public"."mantle_ws_peer_gone"()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = "public", pg_temp AS $$
BEGIN
  DELETE FROM "public"."workspace_resources" r
   WHERE r."type" = 'peer' AND r."ref_id" = OLD."id"::text;
  RETURN OLD;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."mantle_ws_peer_gone"() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "mantle_peers_ws_resource_gone" ON "public"."mantle_peers";
--> statement-breakpoint
CREATE TRIGGER "mantle_peers_ws_resource_gone" AFTER DELETE ON "public"."mantle_peers"
  FOR EACH ROW EXECUTE FUNCTION "public"."mantle_ws_peer_gone"();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."mantle_ws_resource_add"(
  owner uuid, ws uuid, kind text, ref text, write boolean)
  RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = "public", pg_temp AS $$
DECLARE
  fn constant text := 'mantle_ws_resource_add';
  acting uuid;
  slug text;
  tick boolean := coalesce(write, false);
BEGIN
  IF kind IS NULL OR kind NOT IN ('assistant', 'connector', 'peer') THEN
    RAISE EXCEPTION 'mantle_ws:no_kind %: no such resource kind', fn USING ERRCODE = 'P0002';
  END IF;
  acting := "public"."mantle_ws_resource_seat"(fn, owner, ws, kind);
  IF kind = 'assistant' THEN
    IF "public"."mantle_ws_assistant_of"(ws) IS NOT NULL THEN
      RAISE EXCEPTION 'mantle_ws:assistant_exists %: the workspace has an assistant', fn
        USING ERRCODE = '55000';
    END IF;
    IF ref IS NULL OR ref !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'mantle_ws:invalid_id %: not a valid id', fn USING ERRCODE = '22023';
    END IF;
    PERFORM "public"."mantle_ws_put_assistant"(fn, owner, ws, NULL, lower(ref)::uuid, acting, NULL);
    RETURN;
  END IF;
  IF kind = 'peer' THEN
    -- A linked box of this brain (`ref` its id): its members read what the
    -- box shares with us, over the link (docs/federation.md, "Shared
    -- workspaces"). Reads only: the Write tick comes with release 2.
    IF tick THEN
      RAISE EXCEPTION 'mantle_ws:no_write_tick %: a linked box is read only here', fn
        USING ERRCODE = '22023';
    END IF;
    SELECT p."id"::text INTO slug FROM "public"."mantle_peers" p
     WHERE p."owner_id" = owner AND p."id"::text = lower(coalesce(ref, ''));
    IF NOT FOUND THEN
      RAISE EXCEPTION 'mantle_ws:no_peer %: no such linked box', fn USING ERRCODE = '22023';
    END IF;
    INSERT INTO "public"."workspace_resources" ("workspace_id", "type", "ref_id", "write", "added_by")
    VALUES (ws, 'peer', slug, tick, acting)
    ON CONFLICT ("workspace_id", "type", "ref_id") DO NOTHING;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'mantle_ws:peer_exists %: the linked box is on the workspace', fn
        USING ERRCODE = '55000';
    END IF;
    INSERT INTO "public"."workspace_events" ("workspace_id", "actor_id", "action", "subject")
    VALUES (ws, acting, 'resource.add',
            jsonb_build_object('kind', 'peer', 'id', slug, 'write', tick));
    RETURN;
  END IF;
  SELECT g."slug" INTO slug FROM "public"."tool_groups" g
   WHERE g."owner_id" = owner AND g."slug" = ref AND g."integration" IS NOT NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'mantle_ws:no_connector %: no such connector', fn USING ERRCODE = '22023';
  END IF;
  INSERT INTO "public"."workspace_resources" ("workspace_id", "type", "ref_id", "write", "added_by")
  VALUES (ws, 'connector', slug, tick, acting)
  ON CONFLICT ("workspace_id", "type", "ref_id") DO NOTHING;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'mantle_ws:connector_exists %: the connector is on the workspace', fn
      USING ERRCODE = '55000';
  END IF;
  INSERT INTO "public"."workspace_events" ("workspace_id", "actor_id", "action", "subject")
  VALUES (ws, acting, 'resource.add',
          jsonb_build_object('kind', 'connector', 'id', slug, 'write', tick));
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."mantle_ws_resource_add"(uuid, uuid, text, text, boolean) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."mantle_ws_resource_add"(uuid, uuid, text, text, boolean) FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."mantle_ws_resource_set_write"(
  owner uuid, ws uuid, kind text, ref text, write boolean)
  RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = "public", pg_temp AS $$
DECLARE
  fn constant text := 'mantle_ws_resource_set_write';
  acting uuid;
  tick boolean := coalesce(write, false);
BEGIN
  IF kind IS NULL OR kind NOT IN ('assistant', 'connector', 'peer') THEN
    RAISE EXCEPTION 'mantle_ws:no_kind %: no such resource kind', fn USING ERRCODE = 'P0002';
  END IF;
  acting := "public"."mantle_ws_resource_seat"(fn, owner, ws, kind);
  IF kind = 'assistant' OR (kind = 'peer' AND tick) THEN
    RAISE EXCEPTION 'mantle_ws:no_write_tick %: no Write tick here', fn
      USING ERRCODE = '22023';
  END IF;
  UPDATE "public"."workspace_resources" r SET "write" = tick
   WHERE r."workspace_id" = ws AND r."type" = kind AND r."ref_id" = ref;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'mantle_ws:connector_not_on %: the resource is not on the workspace', fn
      USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO "public"."workspace_events" ("workspace_id", "actor_id", "action", "subject")
  VALUES (ws, acting, 'resource.update',
          jsonb_build_object('kind', kind, 'id', ref, 'write', tick));
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."mantle_ws_resource_set_write"(uuid, uuid, text, text, boolean) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."mantle_ws_resource_set_write"(uuid, uuid, text, text, boolean) FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."mantle_ws_resource_remove"(
  owner uuid, ws uuid, kind text, ref text)
  RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = "public", pg_temp AS $$
DECLARE
  fn constant text := 'mantle_ws_resource_remove';
  acting uuid;
  cur uuid;
BEGIN
  IF kind IS NULL OR kind NOT IN ('assistant', 'connector', 'peer') THEN
    RAISE EXCEPTION 'mantle_ws:no_kind %: no such resource kind', fn USING ERRCODE = 'P0002';
  END IF;
  acting := "public"."mantle_ws_resource_seat"(fn, owner, ws, kind);
  IF kind = 'assistant' THEN
    cur := "public"."mantle_ws_assistant_of"(ws);
    IF cur IS NULL OR cur::text <> lower(coalesce(ref, '')) THEN
      RAISE EXCEPTION 'mantle_ws:assistant_not_on %: the assistant is not on the workspace', fn
        USING ERRCODE = 'P0002';
    END IF;
    PERFORM "public"."mantle_ws_put_assistant"(fn, owner, ws, cur, NULL, acting, NULL);
    RETURN;
  END IF;
  DELETE FROM "public"."workspace_resources" r
   WHERE r."workspace_id" = ws AND r."type" = kind AND r."ref_id" = ref;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'mantle_ws:connector_not_on %: the resource is not on the workspace', fn
      USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO "public"."workspace_events" ("workspace_id", "actor_id", "action", "subject")
  VALUES (ws, acting, 'resource.remove', jsonb_build_object('kind', kind, 'id', ref));
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."mantle_ws_resource_remove"(uuid, uuid, text, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."mantle_ws_resource_remove"(uuid, uuid, text, text) FROM PUBLIC;
--> statement-breakpoint
-- 0291's resource rows, with a linked box named by its display name.
CREATE OR REPLACE FUNCTION "public"."mantle_ws_resource_rows"(ws uuid)
  RETURNS TABLE ("type" text, "ref_id" text, "write" boolean, "name" text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = "public", pg_temp AS $$
  SELECT r."type", r."ref_id", r."write", coalesce(a."name", g."name", p."display_name", r."ref_id")
    FROM "public"."workspace_resources" r
    JOIN "public"."workspaces" w ON w."id" = r."workspace_id"
    LEFT JOIN "public"."agents" a ON r."type" = 'assistant' AND a."id"::text = r."ref_id"
    LEFT JOIN "public"."tool_groups" g ON r."type" = 'connector' AND g."slug" = r."ref_id"
                                     AND g."owner_id" = w."owner_id"
    LEFT JOIN "public"."mantle_peers" p ON r."type" = 'peer' AND p."id"::text = r."ref_id"
                                     AND p."owner_id" = w."owner_id"
   WHERE r."workspace_id" = ws AND w."owner_id" = "public"."mantle_brain_id"()
     AND (NOT "public"."mantle_scope_active"()
          OR ws = ANY ("public"."mantle_scope_ws"())
          OR "public"."mantle_scope_has_area"('users'))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."mantle_ws_resource_rows"(uuid) FROM PUBLIC;
