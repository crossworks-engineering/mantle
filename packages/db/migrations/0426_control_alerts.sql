-- Box alerts of the Control Center (docs/control-center.md, "Box alerts";
-- owner's choice, 2026-12-31): the control service checks four rules for
-- each linked box at each run, and tells the Admin users of the Control
-- Center once when a rule turns red and once when it clears.
--
-- On the CC only (control_boxes has rows there alone):
--  - alerts: the rules of the box that are red now, each with the time it
--    turned red. Null or empty: none. A rule's key and a time, nothing of
--    the box's own text.
--
-- Written only through the CC store's one gateway, at the full-route spot
-- control-center, as every other column of the table. One nullable column:
-- no table rewrite, no backfill. Re-runnable.
-- Revert: packages/db/rollback/0426_control_alerts.revert.sql.
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
ALTER TABLE "public"."control_boxes" ADD COLUMN IF NOT EXISTS "alerts" jsonb;
