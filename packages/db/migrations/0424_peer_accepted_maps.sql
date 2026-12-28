-- The Recall maps of a linked box that an Admin user accepted for the agents
-- here (docs/recall.md, "Maps another box shares"; owner's rule, 2026-12-17:
-- an agent uses a shared map only after a local Admin user accepts it). A list
-- on the link's own row: the map's id on that box and the catalog line the
-- Admin user read. No card is kept.
--
-- One column with a constant default: no table rewrite, no backfill, no
-- change to existing rows. Re-runnable.
-- Revert: packages/db/rollback/0424_peer_accepted_maps.revert.sql.
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
ALTER TABLE "public"."mantle_peers"
  ADD COLUMN IF NOT EXISTS "accepted_maps" jsonb NOT NULL DEFAULT '[]'::jsonb;
