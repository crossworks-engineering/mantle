-- The MCP call log outlives its login (audit of the trail, 2026-12-21;
-- owner's word the same day). Until now a login's delete took every row
-- of its MCP calls with it (0345: ON DELETE CASCADE), so the record of
-- what a person who left did over MCP went the moment the login went.
-- audit_log already does it the other way: SET NULL, the email kept.
--
--  - mcp_calls.login_id: ON DELETE SET NULL (was CASCADE). A row whose
--    login is gone no longer meets the row rule of 0345 (login_id =
--    mantle_login_id()), so no login reads it in its own scope; the Admin
--    trail (audit_list, users area, on the system pool) still does.
--  - mcp_calls.login_email: the login's email when the row was written, so
--    the row still names who after the login is gone. The writer
--    (@mantle/db mcp-call-log.ts) reads it in the insert itself; rows
--    already there are filled from auth.users here. NULL: no login (a
--    stdio row with none, or a login already gone).
--
-- Grants come from the access matrix (applyViewerGrants), never from here.
-- Re-runnable. Revert: packages/db/rollback/0416_mcp_calls_keep.revert.sql.
SET LOCAL lock_timeout = '30s';
--> statement-breakpoint
ALTER TABLE "public"."mcp_calls" ADD COLUMN IF NOT EXISTS "login_email" text;
--> statement-breakpoint
UPDATE "public"."mcp_calls" c
   SET "login_email" = u."email"
  FROM "auth"."users" u
 WHERE u."id" = c."login_id" AND c."login_email" IS NULL;
--> statement-breakpoint
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT con.conname
      FROM pg_constraint con
      JOIN pg_attribute a
        ON a.attrelid = con.conrelid AND a.attnum = ANY (con.conkey)
     WHERE con.conrelid = 'public.mcp_calls'::regclass
       AND con.contype = 'f'
       AND a.attname = 'login_id'
  LOOP
    EXECUTE format('ALTER TABLE "public"."mcp_calls" DROP CONSTRAINT %I', r.conname);
  END LOOP;
END
$$;
--> statement-breakpoint
-- The key is checked over the rows already there in this transaction (the
-- runner gives each migration one): a few seconds at about 13 MB a month.
ALTER TABLE "public"."mcp_calls"
  ADD CONSTRAINT "mcp_calls_login_id_fkey"
  FOREIGN KEY ("login_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;
