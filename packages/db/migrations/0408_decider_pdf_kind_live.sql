-- The decider's `pdf_kind` use goes live with its page asks on, on every
-- box where it is on (owner, 2026-12-10: the decider enabled on every box,
-- page pictures to the decider on every box). In shadow the page types it
-- gives a PDF are only stored, so a book's form and drawing pages were
-- never read as such; with no `pages` it names a whole file only. The
-- manifest now ships { enabled, live, pages }
-- (server/web/lib/system-manifest/manifest.ts), and the boot reconcile adds
-- the use to a decider that lacks it (fillDeciderUses); this one update
-- moves the deciders that have it. A use switched off (`enabled` false) is
-- left as it is. Data only, no column.
UPDATE "ai_workers"
SET "params" = jsonb_set(
      "params",
      '{uses,pdf_kind}',
      ("params" -> 'uses' -> 'pdf_kind') || '{"mode": "live", "pages": true}'::jsonb
    ),
    "updated_at" = now()
WHERE "kind" = 'decider'
  AND "params" -> 'uses' -> 'pdf_kind' ->> 'enabled' = 'true';
