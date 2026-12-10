-- The decider's `pdf_kind` use goes live where it still runs in shadow
-- (owner, 2026-12-10: the decider enabled on every box). In shadow the
-- page types it gives a PDF are only stored, so a book's form and drawing
-- pages were never read as such. The manifest now ships it live
-- (server/web/lib/system-manifest/manifest.ts), and the boot reconcile adds
-- it to a decider that lacks it (fillDeciderUses); this one update moves
-- the deciders seeded with the old shadow default. A use switched off
-- (`enabled` false) is left as it is. Data only, no column.
UPDATE "ai_workers"
SET "params" = jsonb_set("params", '{uses,pdf_kind,mode}', '"live"'),
    "updated_at" = now()
WHERE "kind" = 'decider'
  AND "params" -> 'uses' -> 'pdf_kind' ->> 'mode' = 'shadow'
  AND "params" -> 'uses' -> 'pdf_kind' ->> 'enabled' = 'true';
