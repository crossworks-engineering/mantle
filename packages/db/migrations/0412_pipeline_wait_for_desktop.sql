-- An Agent that waits for a desktop agent (docs/pipelines.md, "A desktop
-- agent answers the asks"; owner's word, 2026-12-17).
--
--  - pipeline_state.wait_for_desktop: when true, the box makes no paid call
--    for an ask of this Agent. The asks wait for a person's desktop agent
--    (pipeline_asks, pipeline_answer), and the run writes the answers it
--    gave. False, the default of the code: the box pays for the asks, as
--    before.
--  - The one reader and the one writer stay packages/content/src/
--    pipeline-state.ts. An Admin with the settings area sets it (PATCH
--    /api/pipelines/:id, pipeline_set). Only an Agent takes it.
--  - True only stops a spend, and false is the state of every box before
--    this release. So the column grants no right and starts no work.
--
-- Additive, not null with a default, no trigger, no seed row, no LLM work,
-- no change to an existing row's meaning: every pipeline keeps paying as it
-- did. Re-runnable.
-- Revert: packages/db/rollback/0412_pipeline_wait_for_desktop.revert.sql.
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
ALTER TABLE "public"."pipeline_state"
  ADD COLUMN IF NOT EXISTS "wait_for_desktop" boolean NOT NULL DEFAULT false;
