-- Rollback of 0409_scan_reader_picture_model: what an operator MAY run before
-- pinning the image one release back (plan v3.2 rule 2, a one-image
-- rollback). Not a migration: nothing runs it on its own.
--
-- The older image reads a scanned page with OpenRouter's PDF parser engine,
-- and the Scan reader's model only carries that call. It runs with
-- anthropic/claude-haiku-5.5 as the carrier too (a model id is data to it),
-- so this is optional. Run it to have the box as it was: it moves a Scan
-- reader route that is on the new shipped default back to the old one
-- (openai/gpt-6-luna), primary and backup each on their own, and the pool's
-- template row with it, then takes 0409 off the ledger, so the next roll
-- forward applies it again.
--
-- It cannot tell a route 0409 moved from one somebody set to
-- anthropic/claude-haiku-5.5 by hand: both go back. On 2026-12-12 no box of
-- the fleet had such a row. A pool row edited by hand (its name, routes or
-- note) is kept, as in 0409.
--
-- Plain data: no page is read again because of it.
--
-- Run it while the newer image is still up, as the superuser, in one
-- transaction:
--   docker exec mantle_web cat /app/packages/db/rollback/0409_scan_reader_picture_model.revert.sql \
--     | docker exec -i mantle_pg psql -U postgres -d postgres -v ON_ERROR_STOP=1 -1
-- then pin the older image straight away (docs/update-prod.md "Rollback").
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
UPDATE "public"."ai_workers"
SET "model" = 'openai/gpt-6-luna', "updated_at" = now()
WHERE "kind" = 'scan_reader'
  AND "provider" = 'openrouter'
  AND "model" = 'anthropic/claude-haiku-5.5';
--> statement-breakpoint
UPDATE "public"."ai_workers"
SET "backup_model" = 'openai/gpt-6-luna', "updated_at" = now()
WHERE "kind" = 'scan_reader'
  AND "backup_provider" = 'openrouter'
  AND "backup_model" = 'anthropic/claude-haiku-5.5';
--> statement-breakpoint
DELETE FROM "public"."curated_models" AS "new"
WHERE "new"."pool" = 'scan_reader'
  AND "new"."name" = 'Anthropic: Claude Haiku 5.5'
  AND "new"."routes" = '[{"provider":"openrouter","model":"anthropic/claude-haiku-5.5"}]'::jsonb
  AND "new"."note" LIKE 'the shipped default%'
  AND EXISTS (
    SELECT 1 FROM "public"."curated_models" AS "old"
    WHERE "old"."owner_id" = "new"."owner_id"
      AND "old"."pool" = 'scan_reader'
      AND "old"."name" = 'OpenAI: GPT-6 Luna'
  );
--> statement-breakpoint
UPDATE "public"."curated_models"
SET "name" = 'OpenAI: GPT-6 Luna',
    "vendor" = 'OpenAI',
    "routes" = '[{"provider":"openrouter","model":"openai/gpt-6-luna"}]'::jsonb,
    "pricing" = '{"inputPerM":0.1,"outputPerM":0.5,"currency":"USD","capturedAt":"2026-11-24T09:00:00.000Z","source":"openrouter"}'::jsonb,
    "rating" = 5,
    "note" = 'the shipped default: the chat model behind the mistral-ocr PDF parser (params.engine), which bills $2 per 1,000 pages; it answers 16 tokens, the text is the parser''s; a closed lab model, served only by OpenAI, Azure or Amazon Bedrock',
    "updated_at" = now()
WHERE "pool" = 'scan_reader'
  AND "name" = 'Anthropic: Claude Haiku 5.5'
  AND "routes" = '[{"provider":"openrouter","model":"anthropic/claude-haiku-5.5"}]'::jsonb
  AND "note" LIKE 'the shipped default%';
--> statement-breakpoint
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1792497600000;
