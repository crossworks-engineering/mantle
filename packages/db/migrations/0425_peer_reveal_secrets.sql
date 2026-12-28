-- Whether a linked box may show the secrets of a workspace shared with it, and
-- reveal one by hand (docs/federation.md, "Secrets of a shared workspace";
-- owner's choice, 2026-12-28). Off for every link that exists: an Admin user
-- turns it on for one box, on Settings > Peers.
--
-- One column with a constant default: no table rewrite, no backfill, no
-- change to existing rows. Re-runnable.
-- Revert: packages/db/rollback/0425_peer_reveal_secrets.revert.sql.
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
ALTER TABLE "public"."mantle_peers"
  ADD COLUMN IF NOT EXISTS "reveal_secrets" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
-- The one rule for a box that may not: its scope says so (mantle.no_secrets,
-- packages/db/src/gateway/scope.ts), and the read rule of an item (0242) then
-- shows it nothing under Secrets, whatever tool asks. The tables that follow
-- an item (a fact learned from one too) follow this. Any other scope reads as
-- before. (The setting holds an id, the login's, since the one reader of a
-- scope's settings answers an id: 0322.)
ALTER POLICY "nodes_user_read" ON "public"."nodes"
  USING ("read_ws" && (SELECT "public"."mantle_scope_ws"())
         AND ("login_id" IS NULL OR "login_id" = (SELECT "public"."mantle_login_id"()))
         AND ((SELECT "public"."mantle_setting_uuid"('mantle.no_secrets')) IS NULL
              OR NOT ("type" = 'secret' OR "path" <@ 'secrets')));
