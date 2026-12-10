-- Rollback for 096_course_ai_vault_put_no_lock.sql. Run as `postgres`.
-- Puts back the 095 body of app._course_ai_vault_put, which locks the Vault row (SELECT ... FOR UPDATE). On Supabase
-- that body fails with "permission denied for table secrets", so this rollback breaks saving a course AI key again.
-- It exists so the chain can be walked back exactly; roll back 095 after it, not instead of it.

BEGIN;

DO $$
BEGIN
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION 'rollback of 096 must be run as postgres. Nothing was changed.';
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
  SELECT s.id INTO v_sid FROM vault.secrets s WHERE s.name = v_name FOR UPDATE;
  IF v_sid IS NULL THEN
    PERFORM vault.create_secret(p_key, v_name, 'PREP course AI key (gemini) for course offering ' || p_offering::text);
  ELSE
    PERFORM vault.update_secret(v_sid, p_key);
  END IF;
END; $$;

COMMIT;
