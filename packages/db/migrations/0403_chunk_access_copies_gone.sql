-- The chunk and window access copies go (T14 step M1, plan page d24c8060).
--
-- 0249 stopped using content_chunks.read_ws, login_id and
-- content_chunk_windows.read_ws, login_id: a chunk and a window follow their
-- node (their row rule is EXISTS on nodes), and no code, function, rule or
-- index has read them since. 0249 kept them one release, for the code before
-- it; every image since names neither column (the Drizzle schema has not
-- listed them since), so this drop changes nothing an older image does and
-- there is no rollback file.
--
-- A column drop only marks the column dropped (no table rewrite), but it
-- takes the table's ACCESS EXCLUSIVE lock: these are the two vector tables,
-- so the wait is capped at 5 s, as 0249 did, and both are taken in one
-- statement. On a timeout the migration
-- fails and is safe to run again (IF EXISTS). No trigger, no notify,
-- nothing that starts work.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
-- Both locks in one statement. A writer that takes them the other way (a
-- window insert that reads its chunk) meets a deadlock at worst: one side
-- fails and is safe to run again.
LOCK TABLE "public"."content_chunks", "public"."content_chunk_windows" IN ACCESS EXCLUSIVE MODE;
--> statement-breakpoint
ALTER TABLE "public"."content_chunks" DROP COLUMN IF EXISTS "read_ws", DROP COLUMN IF EXISTS "login_id";
--> statement-breakpoint
ALTER TABLE "public"."content_chunk_windows" DROP COLUMN IF EXISTS "read_ws", DROP COLUMN IF EXISTS "login_id";
