-- A workspace's knowledge base (docs/knowledge-base.md): how the view is laid
-- out, in one column of the workspace's row, as its Bulletin is (0420). NULL =
-- no knowledge base yet. A section names a folder or items by their ids: what
-- they are and say is read from the items themselves, in the reader's own
-- scope, so the column gives nobody anything to read.
--
-- mantle_ws_set_kb(owner, ws, doc): a Moderator of the workspace, as
-- mantle_ws_set_bulletin (0420); archived refused. The values are checked by
-- the caller (packages/tools/src/kb/kb.ts); here only that it is an object of
-- a sane size. A workspace.kb event at each change.
--
-- One nullable column with no default: no table rewrite, no backfill.
-- Re-runnable: ADD IF NOT EXISTS and CREATE OR REPLACE.
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
ALTER TABLE "public"."workspaces" ADD COLUMN IF NOT EXISTS "kb" jsonb;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."mantle_ws_set_kb"(owner uuid, ws uuid, doc jsonb)
  RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = "public", pg_temp AS $$
DECLARE
  fn constant text := 'mantle_ws_set_kb';
  acting uuid := "public"."mantle_ws_acting_login"(fn, owner);
  s record;
BEGIN
  SELECT * INTO s FROM "public"."mantle_ws_user_seat"(fn, owner, ws, acting);
  IF s.archived THEN
    RAISE EXCEPTION 'mantle_ws:archived %: the workspace is archived', fn USING ERRCODE = '55000';
  END IF;
  IF NOT s.moderator THEN
    RAISE EXCEPTION 'mantle_ws:kb_forbidden %: only a Moderator changes the knowledge base', fn
      USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(doc) IS DISTINCT FROM 'object' OR octet_length(doc::text) > 262144 THEN
    RAISE EXCEPTION 'mantle_ws:kb_invalid %: not a knowledge base', fn USING ERRCODE = '22023';
  END IF;
  UPDATE "public"."workspaces" w SET "kb" = doc, "updated_at" = now() WHERE w."id" = ws;
  INSERT INTO "public"."workspace_events" ("workspace_id", "actor_id", "action", "subject")
  VALUES (ws, acting, 'workspace.kb',
          jsonb_build_object('on', doc->'on', 'sections', jsonb_array_length(doc->'sections')));
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."mantle_ws_set_kb"(uuid, uuid, jsonb) FROM PUBLIC;
