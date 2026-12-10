-- 096_course_ai_vault_put_no_lock.sql
--
-- WHY
--   The first key saved on staging (2026-12-09) failed with "permission denied for table secrets". The 095 function
--   app._course_ai_vault_put read the Vault row with SELECT ... FOR UPDATE, and a row lock needs the UPDATE right on
--   vault.secrets. On Supabase that table is owned by supabase_admin, and `postgres` may only SELECT and DELETE it
--   (measured on staging 2026-12-09); it changes a secret only through vault.update_secret, a SECURITY DEFINER function.
--   So the read is now a plain SELECT. Nothing was written by the failed call: no key reached Vault.
--
-- IS A LOCK NEEDED?
--   No. Two first saves at the same moment both find no secret and both call vault.create_secret; Vault keeps secret
--   names unique, so the second fails and its transaction rolls back. Two replacements at the same moment both call
--   vault.update_secret; the later one wins, which is what a replacement means.
--
-- WHAT IT CHANGES
--   One function body. CREATE OR REPLACE keeps its owner (postgres), its grants (EXECUTE to prep_app_owner only) and
--   its search_path. Nothing else. 095 is left as applied, so the migration ledger's checksum for it still holds.
--
-- RUN AS postgres (the function is postgres's). Rollback: rollback/096_course_ai_vault_put_no_lock_ROLLBACK.sql.

BEGIN;

DO $$
BEGIN
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION '096 must be run as postgres (it replaces a postgres-owned function). Nothing was changed.';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION app._course_ai_vault_put(p_offering uuid, p_key text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_name text := 'prep-course-ai-key-' || p_offering::text;
  v_sid  uuid;
BEGIN
  IF p_offering IS NULL OR p_key IS NULL THEN
    RAISE EXCEPTION 'no offering or no key';
  END IF;
  -- A plain read: postgres may not lock a Vault row (no UPDATE right on vault.secrets). See the header.
  SELECT s.id INTO v_sid FROM vault.secrets s WHERE s.name = v_name;
  IF v_sid IS NULL THEN
    PERFORM vault.create_secret(p_key, v_name, 'PREP course AI key (gemini) for course offering ' || p_offering::text);
  ELSE
    PERFORM vault.update_secret(v_sid, p_key);
  END IF;
END; $$;

COMMIT;

-- VERIFY (read-only)
--   SELECT pg_get_userbyid(proowner), prosecdef, proconfig, position('FOR UPDATE' in prosrc) AS must_be_0
--     FROM pg_proc WHERE oid = 'app._course_ai_vault_put(uuid,text)'::regprocedure;
--   SELECT has_function_privilege('prep_app_owner', 'app._course_ai_vault_put(uuid,text)', 'EXECUTE') AS must_be_true,
--          has_function_privilege('authenticated', 'app._course_ai_vault_put(uuid,text)', 'EXECUTE') AS must_be_false;
