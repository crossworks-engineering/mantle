-- The Scan reader's model moves to the model that reads the page picture
-- (2026-12-12).
--
-- Until now the Scan reader sent a scanned page to OpenRouter's PDF parser
-- engine, and its worker's model (SCAN_READER_MODEL, server/web/lib/
-- system-manifest/manifest.ts: openai/gpt-6-luna) only carried the call.
-- Now the worker's model reads the page's picture itself (@mantle/runtime
-- scan-reader.ts), and the shipped model is anthropic/claude-haiku-5.5, the
-- model the read was benched with (docs/ai-workers.md, "The Scan reader").
--
-- The boot reconcile never changes an existing worker's model (an operator's
-- cost choice), so this one data change moves the boxes. It moves a route
-- only while it is still on the old shipped default, exactly: a model
-- someone picked by hand is kept (and reads the page picture from now on).
-- Primary and backup route each on their own. Every other column (provider,
-- key, base URL, params) stays.
--
-- The Scan reader pool's template row (curated_models, seeded from
-- @mantle/client-types model-pools-data.json) moves too, so a model combo
-- cannot put the worker back on the old model: only a row still exactly the
-- shipped one (pool scan_reader, the template's name "OpenAI: GPT-6 Luna",
-- the one-route list, a note that starts "the shipped default"). A row
-- edited by hand (its name, routes or note) is kept. The name is unique per
-- owner and pool, so an owner has at most one such row. Where the box
-- already has a row of that pool with the new name, the old row is deleted
-- instead of renamed.
--
-- Plain data, no trigger, no job: no page is read again because of it (a
-- page is read when its file is read, and a page read before stays as it
-- is). Idempotent: a second run finds nothing. A brain with no Scan reader
-- (no OpenRouter key) has no row: a no-op.
--
-- Rollback: packages/db/rollback/0409_scan_reader_picture_model.revert.sql.
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
UPDATE "public"."ai_workers"
SET "model" = 'anthropic/claude-haiku-5.5', "updated_at" = now()
WHERE "kind" = 'scan_reader'
  AND "provider" = 'openrouter'
  AND "model" = 'openai/gpt-6-luna';
--> statement-breakpoint
UPDATE "public"."ai_workers"
SET "backup_model" = 'anthropic/claude-haiku-5.5', "updated_at" = now()
WHERE "kind" = 'scan_reader'
  AND "backup_provider" = 'openrouter'
  AND "backup_model" = 'openai/gpt-6-luna';
--> statement-breakpoint
DELETE FROM "public"."curated_models" AS "old"
WHERE "old"."pool" = 'scan_reader'
  AND "old"."name" = 'OpenAI: GPT-6 Luna'
  AND "old"."routes" = '[{"provider":"openrouter","model":"openai/gpt-6-luna"}]'::jsonb
  AND "old"."note" LIKE 'the shipped default%'
  AND EXISTS (
    SELECT 1 FROM "public"."curated_models" AS "new"
    WHERE "new"."owner_id" = "old"."owner_id"
      AND "new"."pool" = 'scan_reader'
      AND "new"."name" = 'Anthropic: Claude Haiku 5.5'
  );
--> statement-breakpoint
UPDATE "public"."curated_models"
SET "name" = 'Anthropic: Claude Haiku 5.5',
    "vendor" = 'Anthropic',
    "routes" = '[{"provider":"openrouter","model":"anthropic/claude-haiku-5.5"}]'::jsonb,
    "pricing" = '{"inputPerM":0.1,"outputPerM":0.5,"currency":"USD","capturedAt":"2026-12-12T09:00:00.000Z","source":"openrouter"}'::jsonb,
    "rating" = 5,
    "note" = 'the shipped default: it reads the picture of each scanned page itself, about $0.81 per 1,000 pages on the bench of 2026-12-12; a closed lab model, served only by Anthropic, Amazon Bedrock, Azure or Google Vertex',
    "updated_at" = now()
WHERE "pool" = 'scan_reader'
  AND "name" = 'OpenAI: GPT-6 Luna'
  AND "routes" = '[{"provider":"openrouter","model":"openai/gpt-6-luna"}]'::jsonb
  AND "note" LIKE 'the shipped default%';
