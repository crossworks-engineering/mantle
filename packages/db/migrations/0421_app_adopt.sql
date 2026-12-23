-- Adopt an app of a shared workspace, and its preview picture (brain task
-- f06dfc45, phase 3; owner's word, 2026-12-22):
--  - apps.preview, apps.preview_at: one small WebP of the app itself, made on
--    its author's click. Kept and served as apps.cover is (0418).
--  - apps.adopted_from: the linked box, the app there and the version this
--    app's code is a copy of. Null for an app made here.
--  - apps.adopted_next_version: the source's version the draft holds, until a
--    publish makes it live.
--
-- The two adopted_* columns are code columns (manage of the app,
-- packages/db/src/access-matrix.ts); the picture needs edit, as the icon.
-- Additive, nullable, no default, no trigger, no change to existing rows.
-- Re-runnable. Revert: packages/db/rollback/0421_app_adopt.revert.sql.
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
ALTER TABLE "public"."apps" ADD COLUMN IF NOT EXISTS "preview" bytea;
--> statement-breakpoint
ALTER TABLE "public"."apps" ADD COLUMN IF NOT EXISTS "preview_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "public"."apps" ADD COLUMN IF NOT EXISTS "adopted_from" jsonb;
--> statement-breakpoint
ALTER TABLE "public"."apps" ADD COLUMN IF NOT EXISTS "adopted_next_version" integer;
