-- An app's header picture on the Gallery (brain task f06dfc45; owner's word,
-- 2026-12-22: the app's icon by default, a picture made on request):
--  - apps.cover: a small WebP (at most 200 KB), beside the app as a canvas
--    keeps its poster (0332). Never read by a list: GET /api/apps/:id/cover
--    serves it.
--  - apps.cover_at: when it was set, the picture's version for a list and a
--    browser's cache. Null with no picture.
--
-- Neither is a code column: an UPDATE needs edit of the app, as its icon.
-- Additive, nullable, no default, no trigger, no change to existing rows.
-- Re-runnable. Revert: packages/db/rollback/0418_app_cover.revert.sql.
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
ALTER TABLE "public"."apps" ADD COLUMN IF NOT EXISTS "cover" bytea;
--> statement-breakpoint
ALTER TABLE "public"."apps" ADD COLUMN IF NOT EXISTS "cover_at" timestamp with time zone;
