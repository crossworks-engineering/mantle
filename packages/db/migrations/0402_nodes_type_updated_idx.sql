-- "The newest of a type" (product audit T4): the Recent files list
-- (listRecentFiles), the file lists by read state, and the newest notes,
-- pages and tasks order one type by updated_at desc and take a few rows.
-- With only nodes_type_idx, Postgres reads every row of the type and sorts
-- them. Measured on a throwaway Postgres 18 with 45,000 file rows and
-- 60,000 rows of other types (the median of 15 runs): the newest 50 files
-- 23.7 ms before, 0.32 ms with this index; the newest 50 notes 12.6 ms
-- before, 0.34 ms. The index is about 3 MB for 105,000 rows.
--
-- nodes_type_idx stays: dropping it is a second change with no measure.
--
-- Lock cost: a plain CREATE INDEX (a migration runs in a transaction, so not
-- CONCURRENTLY) takes a SHARE lock on nodes for the build: reads go on,
-- writes to nodes wait while one pass over the table runs (as 0246, 0385).
-- The lock wait is capped at 5 s; on a timeout the migration fails and is
-- re-runnable (IF NOT EXISTS). No trigger, no notify, nothing that starts
-- work. An older image reads and writes as before with the index there, so
-- there is no rollback file.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "nodes_type_updated_idx"
  ON "public"."nodes" ("type", "updated_at" DESC);
