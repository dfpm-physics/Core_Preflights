-- 097_put_tutor_bundle.sql
-- Run as `prep_app_owner`. Staging first. Production only when the course director says so.
-- Depends on 041 (directed_activity_ids), 045 (current_uid) and 095 (tutor_bundles, tutor_sessions).
--
-- A COURSE DIRECTOR CAN STORE A TUTOR LESSON FROM THE ASSIGNMENTS PAGE
--
-- Until now only a script with the database password could write app.tutor_bundles (scripts/staging/
-- upload_tutor_bundle.py). This adds ONE function a director may call:
--
--   put_tutor_bundle(p_slug, p_bundle, p_replace_open)
--
-- WHO. A signed-in person who directs the course that owns the interactive activity with that slug (or an
--   administrator). It is the same test the Assignments page's own writes meet (activities_write). A person held at
--   the forced password change has no current_uid(), so they direct nothing.
-- WHAT IT REFUSES
--   * a slug with no tutor activity in a course the caller directs (the answer is the same either way, so it does not
--     say whether the slug exists somewhere else);
--   * an activity whose link is not a course-key tutor page. A row in tutor_bundles turns on the server-report trigger
--     of 095, which removes the effort levels from a report PREP's own server did not hold. Stored for a claude.ai
--     tutor, it would stop that tutor from being graded;
--   * for the same reason, a FIRST bundle for an activity that cadets have already worked on;
--   * a bundle the tutor server could not run: the checks of the upload script, repeated here, because a browser can
--     send anything.
-- WHAT IT ASKS. Replacing the lesson ends the conversations open on the old one (the proxy closes them as
--   "bundle_changed"). When there are any, it stores nothing and answers needs_confirm, with the count. Called again
--   with p_replace_open = true, it stores.
-- WHAT IT RETURNS. {"status": "stored" | "replaced" | "same" | "needs_confirm", "open_conversations": n}. It never
--   returns a bundle: tutor_bundles stays readable by service_role only.
--
-- No table changes and no row moves. Rollback: rollback/097_put_tutor_bundle_ROLLBACK.sql.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = app, public;

CREATE FUNCTION put_tutor_bundle(p_slug text, p_bundle jsonb, p_replace_open boolean DEFAULT false) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
DECLARE
  v_uid    uuid := current_uid();
  v_act    record;
  v_new    jsonb;
  v_old    tutor_bundles%ROWTYPE;
  v_rule   jsonb;
  v_key    text;
  v_n      numeric;
  v_open   integer := 0;
  c_text   constant text[] := ARRAY['lesson', 'model', 'cache_text', 'bundle_sha256', 'identity_template', 'start_text',
    'clock_template', 'clock_prefix', 'turn_reminder', 'app_note_pattern', 'app_note_space', 'app_note_mark', 'joiner',
    'report_marker', 'payload_fence', 'repair_text', 'wrap_up_text', 'report_now_text'];
  c_nums   constant text[] := ARRAY['wrap_up_after_tutor_turns', 'wrap_up_after_wall_min',
    'report_now_after_tutor_turns', 'hard_cap_tutor_turns', 'hard_cap_wall_min'];
BEGIN
  -- Who may. One sentence for "no such tutor" and "not yours".
  SELECT a.id, a.modality, a.content->>'artifact_url' AS url INTO v_act
    FROM activities a WHERE a.slug = p_slug;
  IF v_uid IS NULL OR v_act.id IS NULL OR v_act.id NOT IN (SELECT directed_activity_ids()) THEN
    RAISE EXCEPTION 'you can only store a lesson for a tutor in a course you direct'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_slug !~ '^[a-z0-9-]{3,120}$' THEN
    RAISE EXCEPTION 'the tutor id must be 3 to 120 lowercase letters, numbers and hyphens'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_act.modality <> 'interactive' OR coalesce(v_act.url, '') !~ '/gemini-course/[^/?#]+/[^/?#]+\.html([?#].*)?$' THEN
    RAISE EXCEPTION 'this assignment''s tutor link is not a PREP tutor page, so a lesson cannot be stored for it'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- The bundle. Say which field is wrong; never repeat its text.
  IF p_bundle IS NULL OR jsonb_typeof(p_bundle) <> 'object' THEN
    RAISE EXCEPTION 'the lesson is not a JSON object' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF octet_length(p_bundle::text) > 1000000 THEN
    RAISE EXCEPTION 'the lesson is larger than 1 MB' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_new := p_bundle - 'test_vectors';                 -- the builder's own test data; the tutor never reads it

  FOREACH v_key IN ARRAY c_text LOOP
    IF jsonb_typeof(v_new->v_key) IS DISTINCT FROM 'string' OR v_new->>v_key = '' THEN
      RAISE EXCEPTION 'the lesson has no usable "%"', v_key USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END LOOP;
  IF length(v_new->>'lesson') > 100 THEN             -- it goes into the name of Google's cache
    RAISE EXCEPTION 'the lesson has no usable "lesson"' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF length(v_new->>'cache_text') < 1000 THEN
    RAISE EXCEPTION 'the lesson text is too short to be a lesson' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF encode(sha256(convert_to(v_new->>'cache_text', 'UTF8')), 'hex') <> v_new->>'bundle_sha256' THEN
    RAISE EXCEPTION 'the lesson text does not match its checksum, so the file was changed after it was built'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- The model name goes into the address the server calls.
  IF v_new->>'model' !~ '^gemini-[a-z0-9.-]{1,60}$' THEN
    RAISE EXCEPTION 'the lesson names a model PREP cannot use' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- The pattern runs on the server over what a cadet types. One repeat at most and no repeated group, so it cannot run away.
  IF length(v_new->>'app_note_pattern') > 200 OR v_new->>'app_note_pattern' ~ '\)\s*[*+?{]'
     OR v_new->>'app_note_pattern' ~ '[*+{].*[*+{]' THEN
    RAISE EXCEPTION 'the lesson has no usable "app_note_pattern"' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF position('{active_min}' IN v_new->>'clock_template') = 0 OR position('{name}' IN v_new->>'identity_template') = 0 THEN
    RAISE EXCEPTION 'the lesson''s clock or name line has no place for its value' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF jsonb_typeof(v_new->'generation_config') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'the lesson has no usable "generation_config"' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF jsonb_typeof(v_new->'objective_keys') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'the lesson has no usable "objective_keys"' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF jsonb_array_length(v_new->'objective_keys') NOT BETWEEN 1 AND 20
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_new->'objective_keys') o
                 WHERE coalesce(o->>'key', '') !~ '^[A-Za-z0-9_-]{1,80}$')
     OR (SELECT count(DISTINCT o->>'key') FROM jsonb_array_elements(v_new->'objective_keys') o)
        <> jsonb_array_length(v_new->'objective_keys') THEN
    RAISE EXCEPTION 'the lesson has no usable "objective_keys"' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_rule := v_new->'close_rule';
  IF jsonb_typeof(v_rule) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'the lesson has no usable "close_rule"' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  FOREACH v_key IN ARRAY c_nums LOOP
    CONTINUE WHEN v_rule->v_key IS NULL OR v_rule->v_key = 'null'::jsonb;
    IF jsonb_typeof(v_rule->v_key) <> 'number' THEN
      RAISE EXCEPTION 'close_rule.% must be a positive whole number', v_key USING ERRCODE = 'invalid_parameter_value';
    END IF;
    v_n := (v_rule->>v_key)::numeric;
    IF v_n <= 0 OR v_n <> trunc(v_n) THEN
      RAISE EXCEPTION 'close_rule.% must be a positive whole number', v_key USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END LOOP;
  -- A hard stop at or before the wrap-up or report-now note would end a try before the tutor is told to write the
  -- report. A missing number compares as NULL, which is not a refusal.
  IF (v_rule->>'hard_cap_tutor_turns')::numeric <= (v_rule->>'wrap_up_after_tutor_turns')::numeric
     OR (v_rule->>'hard_cap_tutor_turns')::numeric <= (v_rule->>'report_now_after_tutor_turns')::numeric
     OR (v_rule->>'hard_cap_wall_min')::numeric <= (v_rule->>'wrap_up_after_wall_min')::numeric THEN
    RAISE EXCEPTION 'the lesson stops before the tutor is told to write the report (close_rule)'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- One store at a time for one tutor, the first one included (no row to lock yet).
  PERFORM pg_advisory_xact_lock(hashtextextended('put_tutor_bundle:' || p_slug, 0));
  SELECT * INTO v_old FROM tutor_bundles b WHERE b.activity_slug = p_slug;

  IF v_old.activity_slug IS NULL
     AND EXISTS (SELECT 1 FROM submission_activities sa WHERE sa.activity_id = v_act.id) THEN
    RAISE EXCEPTION 'cadets already have work on this tutor, so its lesson cannot be changed here'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_old.bundle = v_new THEN
    RETURN jsonb_build_object('status', 'same', 'open_conversations', 0);
  END IF;
  -- Only a different lesson text ends a conversation (the proxy compares the checksum). Any other change takes effect on
  -- the next turn of an open one, as it does with the upload script.
  IF v_old.activity_slug IS NOT NULL AND v_old.bundle_sha256 <> v_new->>'bundle_sha256' THEN
    SELECT count(*) INTO v_open FROM tutor_sessions ts WHERE ts.activity_slug = p_slug AND ts.status = 'open';
    IF v_open > 0 AND p_replace_open IS NOT TRUE THEN
      RETURN jsonb_build_object('status', 'needs_confirm', 'open_conversations', v_open);
    END IF;
  END IF;

  INSERT INTO tutor_bundles (activity_slug, lesson, bundle_sha256, bundle)
  VALUES (p_slug, v_new->>'lesson', v_new->>'bundle_sha256', v_new)
  ON CONFLICT (activity_slug) DO UPDATE
    SET lesson = EXCLUDED.lesson, bundle_sha256 = EXCLUDED.bundle_sha256, bundle = EXCLUDED.bundle, uploaded_at = now();
  RETURN jsonb_build_object('status', CASE WHEN v_old.activity_slug IS NULL THEN 'stored' ELSE 'replaced' END,
                            'open_conversations', v_open);
END; $$;
COMMENT ON FUNCTION put_tutor_bundle(text, jsonb, boolean) IS
  'A director of the course that owns this tutor (or an administrator): check and store its lesson bundle. Never '
  'returns a bundle. Answers needs_confirm, and stores nothing, when replacing it would end open conversations. '
  'Migration 097.';
REVOKE ALL ON FUNCTION put_tutor_bundle(text, jsonb, boolean) FROM PUBLIC, anon, service_role, prep_app_dml, prep_app_read;
GRANT EXECUTE ON FUNCTION put_tutor_bundle(text, jsonb, boolean) TO authenticated;

COMMENT ON TABLE tutor_bundles IS
  'The lesson bundle (tutor rules and lesson text) behind each server-held tutor slug. Readable by service role only: '
  'the repository is public, so bundles are never committed. Written by put_tutor_bundle (097) or the upload script. '
  'Migration 095.';

COMMIT;

-- VERIFY (read-only)
--   SELECT pg_get_userbyid(proowner), prosecdef, proconfig FROM pg_proc
--    WHERE oid = 'app.put_tutor_bundle(text,jsonb,boolean)'::regprocedure;
--   SELECT has_function_privilege('authenticated', 'app.put_tutor_bundle(text,jsonb,boolean)', 'EXECUTE') AS must_be_true,
--          has_function_privilege('anon', 'app.put_tutor_bundle(text,jsonb,boolean)', 'EXECUTE') AS must_be_false,
--          has_function_privilege('service_role', 'app.put_tutor_bundle(text,jsonb,boolean)', 'EXECUTE') AS must_be_false_2,
--          has_table_privilege('authenticated', 'app.tutor_bundles', 'SELECT') AS must_be_false_3;
