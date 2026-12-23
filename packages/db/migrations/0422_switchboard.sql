-- The Switchboard, step 1 (docs/switchboard.md): direct chats between people
-- on two boxes of one company. The box messengers stay the store of every
-- chat; the hub, on the company's Control Center box, carries lines between
-- them and holds one only until its box took it.
--
-- On every box, in the messenger:
--  - messenger_conversations.remote: who the other person of a direct chat
--    is, on another box ({site, login, name, siteName}); null for every chat
--    of this box's own people. Such a chat holds one participant row, the
--    person here.
--  - messenger_messages.author_kind takes 'remote': a line the other box
--    wrote, its name in author_name.
--  - messenger_messages.remote_id: that line's id on its own box, so a line
--    sent twice is stored once and an edit finds it.
--  - messenger_messages.delivery: how far my line to another box got
--    (sending, sent, delivered, failed; `error` says why).
--  - the message triggers: a new delivery is an edit event, and a remote
--    line gives a login notice as a local one does.
-- On every box, for the connector:
--  - switchboard_link (one row): the hub this box was told to join, and the
--    box's own opt-out.
--  - switchboard_people: the people of the other boxes. An email is held as
--    a SHA-256 only, to find a person by an address typed in full.
--  - switchboard_outbox: lines, edits and deletes the hub has not taken yet,
--    written with the message in one transaction.
-- On the hub's box only (empty on every other one):
--  - control_service.switchboard: the company switch, off.
--  - switchboard_boxes: the boxes of the network, each with the hash of its
--    own token and its people list.
--  - switchboard_queue: what waits for a box, deleted when the box took it.
--
-- No LLM work, no cron. Grants come from the access matrix
-- (applyViewerGrants), never from here. Additive, no rewrite. Re-runnable.
-- Rollback: packages/db/rollback/0422_switchboard.revert.sql.
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint

-- Every table this migration alters, in one statement before the first
-- change.
LOCK TABLE "public"."messenger_conversations", "public"."messenger_messages",
  "public"."control_service" IN ACCESS EXCLUSIVE MODE;
--> statement-breakpoint

ALTER TABLE "public"."messenger_conversations" ADD COLUMN IF NOT EXISTS "remote" jsonb;
--> statement-breakpoint
ALTER TABLE "public"."messenger_conversations"
  DROP CONSTRAINT IF EXISTS "messenger_conversations_remote_ck";
--> statement-breakpoint
ALTER TABLE "public"."messenger_conversations"
  ADD CONSTRAINT "messenger_conversations_remote_ck"
  CHECK ("remote" IS NULL OR "kind" = 'direct');
--> statement-breakpoint
ALTER TABLE "public"."messenger_messages" ADD COLUMN IF NOT EXISTS "remote_id" uuid;
--> statement-breakpoint
ALTER TABLE "public"."messenger_messages" ADD COLUMN IF NOT EXISTS "delivery" text;
--> statement-breakpoint
ALTER TABLE "public"."messenger_messages"
  DROP CONSTRAINT IF EXISTS "messenger_messages_delivery_ck";
--> statement-breakpoint
ALTER TABLE "public"."messenger_messages"
  ADD CONSTRAINT "messenger_messages_delivery_ck"
  CHECK ("delivery" IS NULL OR "delivery" IN ('sending', 'sent', 'delivered', 'failed')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "public"."messenger_messages"
  DROP CONSTRAINT IF EXISTS "messenger_messages_author_ck";
--> statement-breakpoint
ALTER TABLE "public"."messenger_messages"
  ADD CONSTRAINT "messenger_messages_author_ck"
  CHECK ("author_kind" IN ('login', 'agent', 'system', 'remote')) NOT VALID;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "messenger_messages_remote_uq"
  ON "public"."messenger_messages" ("conversation_id", "remote_id")
  WHERE "remote_id" IS NOT NULL;
--> statement-breakpoint

-- As 0335, and a change of delivery is an edit event too.
CREATE OR REPLACE FUNCTION "public"."mantle_messenger_messages_changed"()
  RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM pg_notify('messenger_changed', json_build_object('c', new."conversation_id", 'seq', new."seq", 'kind', 'new', 'actor', new."author_login_id")::text);
  ELSIF new."deleted_at" IS NOT NULL AND old."deleted_at" IS NULL THEN
    PERFORM pg_notify('messenger_changed', json_build_object('c', new."conversation_id", 'seq', new."seq", 'kind', 'delete', 'actor', NULL)::text);
  ELSIF new."body" IS DISTINCT FROM old."body"
     OR new."status" IS DISTINCT FROM old."status"
     OR new."delivery" IS DISTINCT FROM old."delivery"
     OR new."edited_at" IS DISTINCT FROM old."edited_at" THEN
    PERFORM pg_notify('messenger_changed', json_build_object('c', new."conversation_id", 'seq', new."seq", 'kind', 'edit', 'actor', NULL)::text);
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
-- As 0335, and a line from another box is a person's line too.
CREATE OR REPLACE FUNCTION "public"."mantle_messenger_login_notice"()
  RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p record;
BEGIN
  IF new."author_kind" NOT IN ('login', 'remote') THEN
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
REVOKE EXECUTE ON FUNCTION "public"."mantle_messenger_login_notice"() FROM PUBLIC;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "public"."switchboard_link" (
  "id" boolean PRIMARY KEY DEFAULT true NOT NULL,
  "hub_url" text,
  "box_id" uuid,
  "box_name" text,
  "company_on" boolean DEFAULT false NOT NULL,
  "closed" boolean DEFAULT false NOT NULL,
  "connected_at" timestamp with time zone,
  "error" text,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "switchboard_link_one_ck" CHECK ("id"),
  CONSTRAINT "switchboard_link_on_ck"
    CHECK (NOT "company_on" OR ("hub_url" IS NOT NULL AND "box_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "public"."switchboard_people" (
  "site_id" uuid NOT NULL,
  "login_id" uuid NOT NULL,
  "name" text NOT NULL,
  "site_name" text NOT NULL,
  "email_hash" text,
  CONSTRAINT "switchboard_people_pk" PRIMARY KEY ("site_id", "login_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "public"."switchboard_outbox" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "to_site" uuid NOT NULL,
  "kind" text NOT NULL,
  "message_id" uuid NOT NULL,
  "payload" jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "switchboard_outbox_kind_ck" CHECK ("kind" IN ('line', 'edit', 'delete'))
);
--> statement-breakpoint

ALTER TABLE "public"."control_service"
  ADD COLUMN IF NOT EXISTS "switchboard" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "public"."switchboard_boxes" (
  "box_id" uuid PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "token_hash" text,
  "state" text NOT NULL,
  "reason" text,
  "people" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "last_seen_at" timestamp with time zone,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "switchboard_boxes_state_ck" CHECK ("state" IN ('in', 'out', 'off')),
  CONSTRAINT "switchboard_boxes_in_ck" CHECK ("state" <> 'in' OR "token_hash" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "public"."switchboard_queue" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "to_box" uuid NOT NULL,
  "from_box" uuid NOT NULL,
  "kind" text NOT NULL,
  "message_id" uuid NOT NULL,
  "payload" jsonb NOT NULL,
  "bytes" bigint DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "switchboard_queue_kind_ck" CHECK ("kind" IN ('line', 'edit', 'delete', 'status'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "switchboard_queue_to_idx"
  ON "public"."switchboard_queue" ("to_box", "id");
