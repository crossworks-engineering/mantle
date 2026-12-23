-- Rollback of 0422_switchboard: what an operator MAY run before pinning the
-- image one release back (plan v3.2 rule 2, a one-image rollback). Not a
-- migration: nothing runs it on its own.
--
-- An older image shows a chat with a person on another box as a chat with
-- nobody, and it knows no author kind 'remote'. So this makes each remote
-- line a system line (its name and text stay), puts the two trigger
-- functions back as 0335 made them, drops the columns and the Switchboard's
-- tables (lines that still wait for a box are lost; every line a person
-- wrote stays in its own chat), and takes 0422 off the ledger, so the next
-- roll forward applies it again.
--
-- Turn the Switchboard off first (the switch in the fleet screen), and run
-- this while the newer image is still up, as the superuser, in one
-- transaction:
--   docker exec mantle_web cat /app/packages/db/rollback/0422_switchboard.revert.sql \
--     | docker exec -i mantle_pg psql -U postgres -d postgres -v ON_ERROR_STOP=1 -1
-- then pin the older image straight away (docs/update-prod.md "Rollback").
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
LOCK TABLE "public"."messenger_conversations", "public"."messenger_messages",
  "public"."control_service" IN ACCESS EXCLUSIVE MODE;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."mantle_messenger_messages_changed"()
  RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM pg_notify('messenger_changed', json_build_object('c', new."conversation_id", 'seq', new."seq", 'kind', 'new', 'actor', new."author_login_id")::text);
  ELSIF new."deleted_at" IS NOT NULL AND old."deleted_at" IS NULL THEN
    PERFORM pg_notify('messenger_changed', json_build_object('c', new."conversation_id", 'seq', new."seq", 'kind', 'delete', 'actor', NULL)::text);
  ELSIF new."body" IS DISTINCT FROM old."body"
     OR new."status" IS DISTINCT FROM old."status"
     OR new."edited_at" IS DISTINCT FROM old."edited_at" THEN
    PERFORM pg_notify('messenger_changed', json_build_object('c', new."conversation_id", 'seq', new."seq", 'kind', 'edit', 'actor', NULL)::text);
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."mantle_messenger_login_notice"()
  RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p record;
BEGIN
  IF new."author_kind" <> 'login' THEN
    RETURN NULL;
  END IF;
  FOR p IN
    SELECT x."login_id" FROM "public"."messenger_participants" x
     WHERE x."conversation_id" = new."conversation_id"
       AND x."kind" = 'login'
       AND x."left_at" IS NULL
       AND NOT x."muted"
       AND x."login_id" IS DISTINCT FROM new."author_login_id"
  LOOP
    PERFORM pg_notify('login_notice', json_build_object(
      'kind', 'message', 'loginId', p."login_id",
      'c', new."conversation_id", 'seq', new."seq")::text);
  END LOOP;
  RETURN NULL;
END
$$;
--> statement-breakpoint
UPDATE "public"."messenger_messages" SET "author_kind" = 'system' WHERE "author_kind" = 'remote';
--> statement-breakpoint
ALTER TABLE "public"."messenger_messages"
  DROP CONSTRAINT IF EXISTS "messenger_messages_author_ck";
--> statement-breakpoint
ALTER TABLE "public"."messenger_messages"
  ADD CONSTRAINT "messenger_messages_author_ck"
  CHECK ("author_kind" IN ('login', 'agent', 'system'));
--> statement-breakpoint
DROP INDEX IF EXISTS "public"."messenger_messages_remote_uq";
--> statement-breakpoint
ALTER TABLE "public"."messenger_messages"
  DROP CONSTRAINT IF EXISTS "messenger_messages_delivery_ck";
--> statement-breakpoint
ALTER TABLE "public"."messenger_messages" DROP COLUMN IF EXISTS "delivery";
--> statement-breakpoint
ALTER TABLE "public"."messenger_messages" DROP COLUMN IF EXISTS "remote_id";
--> statement-breakpoint
ALTER TABLE "public"."messenger_conversations"
  DROP CONSTRAINT IF EXISTS "messenger_conversations_remote_ck";
--> statement-breakpoint
ALTER TABLE "public"."messenger_conversations" DROP COLUMN IF EXISTS "remote";
--> statement-breakpoint
ALTER TABLE "public"."control_service" DROP COLUMN IF EXISTS "switchboard";
--> statement-breakpoint
DROP TABLE IF EXISTS "public"."switchboard_queue";
--> statement-breakpoint
DROP TABLE IF EXISTS "public"."switchboard_boxes";
--> statement-breakpoint
DROP TABLE IF EXISTS "public"."switchboard_outbox";
--> statement-breakpoint
DROP TABLE IF EXISTS "public"."switchboard_people";
--> statement-breakpoint
DROP TABLE IF EXISTS "public"."switchboard_link";
--> statement-breakpoint
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1793404860000;
