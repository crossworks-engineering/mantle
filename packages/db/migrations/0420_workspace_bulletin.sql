-- A workspace's Bulletin (docs/bulletin.md, an EE screen): its settings and
-- its cards in one column of the workspace's row, as its look (0285) and its
-- landing app (0276) are. NULL = no Bulletin yet. A card names an item by its
-- id: the item's title, summary and picture are read from the item itself, in
-- the reader's own scope, so the column gives nobody anything to read.
--
-- mantle_ws_set_bulletin(owner, ws, doc): a Moderator of the workspace, as
-- mantle_ws_set_landing (0309); archived refused. The values are checked by
-- the caller (packages/tools/src/ee/bulletin/board.ts); here only that it is
-- an object of a sane size. A workspace.bulletin event at each change.
--
-- One nullable column with no default: no table rewrite, no backfill.
-- Re-runnable: ADD IF NOT EXISTS and CREATE OR REPLACE.
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
ALTER TABLE "public"."workspaces" ADD COLUMN IF NOT EXISTS "bulletin" jsonb;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."mantle_ws_set_bulletin"(owner uuid, ws uuid, doc jsonb)
  RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = "public", pg_temp AS $$
DECLARE
  fn constant text := 'mantle_ws_set_bulletin';
  acting uuid := "public"."mantle_ws_acting_login"(fn, owner);
  s record;
BEGIN
  SELECT * INTO s FROM "public"."mantle_ws_user_seat"(fn, owner, ws, acting);
  IF s.archived THEN
    RAISE EXCEPTION 'mantle_ws:archived %: the workspace is archived', fn USING ERRCODE = '55000';
  END IF;
  IF NOT s.moderator THEN
    RAISE EXCEPTION 'mantle_ws:bulletin_forbidden %: only a Moderator changes the Bulletin', fn
      USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(doc) IS DISTINCT FROM 'object' OR octet_length(doc::text) > 262144 THEN
    RAISE EXCEPTION 'mantle_ws:bulletin_invalid %: not a Bulletin', fn USING ERRCODE = '22023';
  END IF;
  UPDATE "public"."workspaces" w SET "bulletin" = doc, "updated_at" = now() WHERE w."id" = ws;
  INSERT INTO "public"."workspace_events" ("workspace_id", "actor_id", "action", "subject")
  VALUES (ws, acting, 'workspace.bulletin',
          jsonb_build_object('on', doc->'on', 'cards', jsonb_array_length(doc->'cards')));
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."mantle_ws_set_bulletin"(uuid, uuid, jsonb) FROM PUBLIC;
