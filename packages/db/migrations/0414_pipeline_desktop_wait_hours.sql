-- "Desktop first" for an Agent that waits for a desktop agent (docs/
-- pipelines.md, "A desktop agent answers the asks"; owner's word,
-- 2026-12-19: time is the only check, quiet time, 3 hours by default).
--
--  - pipeline_state.desktop_wait_hours: with wait_for_desktop true, the box
--    pays for the open asks of the Agent once this many hours passed with
--    no desktop answer on the box (the quiet time; each answer of a desktop
--    agent starts it again). NULL: it never pays ("desktop only", the
--    meaning of wait_for_desktop before this column). With wait_for_desktop
--    false it is not read.
--  - The one reader and the one writer stay packages/content/src/
--    pipeline-state.ts. An Admin with the settings area sets it (PATCH
--    /api/pipelines/:id, pipeline_set).
--  - Every row keeps its meaning: NULL is the state of every row now, so an
--    Agent that waits keeps waiting for ever until an Admin sets a number.
--
--  - ai_answer_cache_desktop_at: the quiet time reads the time of the last
--    desktop answer on the box (lastDesktopAnswerAt, @mantle/db
--    answer-cache.ts): a small partial index of the kind `desktop` only.
--
-- Additive, nullable, no default, no trigger, no seed row, no LLM work.
-- Re-runnable.
-- Revert: packages/db/rollback/0414_pipeline_desktop_wait_hours.revert.sql.
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
ALTER TABLE "public"."pipeline_state"
  ADD COLUMN IF NOT EXISTS "desktop_wait_hours" integer;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'pipeline_state_desktop_wait_hours_range'
  ) THEN
    ALTER TABLE "public"."pipeline_state"
      ADD CONSTRAINT "pipeline_state_desktop_wait_hours_range"
      CHECK ("desktop_wait_hours" IS NULL OR "desktop_wait_hours" BETWEEN 1 AND 720);
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_answer_cache_desktop_at"
  ON "public"."ai_answer_cache" ("created_at")
  WHERE "kind" = 'desktop';
