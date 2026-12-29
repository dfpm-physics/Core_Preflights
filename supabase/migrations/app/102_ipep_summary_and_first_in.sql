-- PREP v2 -- the iPREP lesson summary written on the server with the course's AI key, and the First In award
-- =====================================================================================
-- Run as `prep_app_owner`. Depends on 009 (analysis_runs), 035 (course_offering_settings), 038 (_scheduled_core),
-- 095 (course_ai_keys, course_ai_usage) and 100 (the department key, _ai_spend_by_key).
--
-- WHY
--   The course director (2026-12-29): after an iPREP assignment's due date, write the lesson summary with the AI key
--   assigned to the course, the way /lesson-aggregate does it: one summary for each instructor across their sections,
--   a note for a section that needs more detail, a teaching recommendation and three picked reading reflections for
--   each section. And a First In award: the person whose visit to the lesson report starts that summary gets a popup
--   while it is written, and a count on their dashboard. Off unless a course director turns it on.
--
-- WHAT IT DOES
--   1. course_ai_usage.kind also admits 'aggregate' (one row per summary call, charged to the offering).
--   2. analysis_runs.invoked_by also admits 'automatic' (a run a staff member's page visit started).
--   3. course_offering_settings.first_in_award boolean, default false. Written by a director through the existing
--      cos_write_director policy; read by staff through cos_read_staff.
--   4. Four functions for the edge function aggregate-lesson, EXECUTE for service_role only:
--        aggregation_inputs(ao, auth_user)  everything one run reads, in one call (who is asking, the sections and
--                                           their deadlines, the instructors, the iPREP reports, the stored payload,
--                                           which key pays and how much of its caps is spent)
--        aggregation_start(...)             the lock (one run per lesson at a time) and the run row, and the award
--        aggregation_save(run, patch, ...)  merges the new scopes into the stored payload and closes the run
--        aggregation_fail(run, error)       closes a run that did not finish
--
-- WHAT IT DOES NOT DO
--   No new table. The award is a fact on the run row (detail.award, detail.award_key, actor), which only service tiers
--   write, so nobody can grant themselves one; counts are read through the existing analysis_runs_read_staff policy.
--   No change to analysis_reports or its policies. No grant to authenticated. The written (PREP) path is not read.
--
-- COST
--   Two CHECK swaps and one column with a constant default (no table rewrite). Functions only.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = app, public;

-- 1 + 2. The two CHECKs ------------------------------------------------------------------------------------------------
-- The kind CHECK was written inline in 095, so its name is the one Postgres chose. Drop whatever CHECK on the table
-- lists 'cache_create', so a different name cannot leave the old list in force beside the new one.
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
            WHERE conrelid = 'app.course_ai_usage'::regclass AND contype = 'c'
              AND pg_get_constraintdef(oid) LIKE '%cache_create%' LOOP
    EXECUTE format('ALTER TABLE app.course_ai_usage DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE course_ai_usage ADD CONSTRAINT course_ai_usage_kind_check
  CHECK (kind IN ('turn', 'repair', 'cache_create', 'aggregate'));

ALTER TABLE analysis_runs DROP CONSTRAINT IF EXISTS analysis_runs_invoked_ck;
ALTER TABLE analysis_runs ADD CONSTRAINT analysis_runs_invoked_ck
  CHECK (invoked_by IN ('human', 'scheduled', 'automatic'));

-- 3. The setting ---------------------------------------------------------------------------------------------------------
ALTER TABLE course_offering_settings ADD COLUMN IF NOT EXISTS first_in_award boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN course_offering_settings.first_in_award IS
  'The First In award: the staff member whose visit to a lesson report starts its iPREP summary gets a popup and a '
  'count. Off by default; a course director turns it on. Migration 102.';

-- 4a. Inputs --------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION aggregation_inputs(p_ao uuid, p_auth_user uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, pg_temp SET timezone = 'UTC' AS $$
DECLARE
  v_co       uuid;
  v_pp       numeric;
  v_slug     text;
  v_title    text;
  v_act      uuid;
  v_act_slug text;
  v_admin    boolean;
  v_staff    boolean;
  v_dir      boolean;
  d          course_ai_department%ROWTYPE;
  k          course_ai_keys%ROWTYPE;
  dk         department_ai_key%ROWTYPE;
  s          record;
  v_key      jsonb;
BEGIN
  SELECT ao.course_offering_id, ao.points_possible, a.slug, a.title
    INTO v_co, v_pp, v_slug, v_title
    FROM assignment_offerings ao JOIN assignments a ON a.id = ao.assignment_id
   WHERE ao.id = p_ao;
  IF v_co IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  SELECT coalesce(i.is_global_admin, false) INTO v_admin FROM instructors i WHERE i.id = p_auth_user;
  v_admin := coalesce(v_admin, false);
  v_staff := EXISTS (SELECT 1 FROM staff_assignments sa WHERE sa.course_offering_id = v_co AND sa.instructor_id = p_auth_user);
  v_dir   := v_admin OR EXISTS (SELECT 1 FROM staff_assignments sa
                                 WHERE sa.course_offering_id = v_co AND sa.instructor_id = p_auth_user AND sa.role = 'director');
  IF NOT (v_staff OR v_admin) THEN
    RETURN jsonb_build_object('status', 'not_staff');
  END IF;

  -- The interactive activity of this offering (iPREP). The written path is not read here.
  SELECT act.id, act.slug INTO v_act, v_act_slug
    FROM offering_activities oa JOIN activities act ON act.id = oa.activity_id
   WHERE oa.assignment_offering_id = p_ao AND act.modality = 'interactive'
   ORDER BY oa.position NULLS LAST, act.created_at LIMIT 1;

  -- Which key pays. Never a fall back from one key to the other (the rule in 100).
  SELECT * INTO d FROM course_ai_department WHERE course_offering_id = v_co;
  IF coalesce(d.in_use, false) THEN
    SELECT * INTO dk FROM department_ai_key;
    SELECT * INTO s FROM _ai_spend_by_key(v_co, NULL, 'department');
    v_key := jsonb_build_object('source', 'department', 'ready', dk.id IS NOT NULL,
      'offering_month_cap_usd', d.offering_month_cap_usd, 'offering_day_cap_usd', d.offering_day_cap_usd,
      'offering_month_usd', s.offering_month, 'offering_day_usd', s.offering_day,
      'department_month_cap_usd', dk.month_cap_usd, 'department_month_usd', _department_ai_month_spend());
  ELSE
    SELECT * INTO k FROM course_ai_keys WHERE course_offering_id = v_co;
    SELECT * INTO s FROM _ai_spend_by_key(v_co, NULL, 'course');
    v_key := jsonb_build_object('source', 'course', 'ready', k.course_offering_id IS NOT NULL,
      'offering_month_cap_usd', k.offering_month_cap_usd, 'offering_day_cap_usd', k.offering_day_cap_usd,
      'offering_month_usd', s.offering_month, 'offering_day_usd', s.offering_day);
  END IF;

  RETURN jsonb_build_object(
    'status', 'ok',
    'now', now(),
    'assignment_offering_id', p_ao,
    'course_offering_id', v_co,
    'points_possible', v_pp,
    'assignment_slug', v_slug,
    'title', v_title,
    'activity_id', v_act,
    'activity_slug', v_act_slug,
    -- A written or online-questions path as well. The function reads only the iPREP reports, so it does not write a
    -- summary for such a lesson: that would replace a summary of the whole class with one of part of it.
    'has_written', EXISTS (SELECT 1 FROM offering_activities oa JOIN activities act ON act.id = oa.activity_id
                            WHERE oa.assignment_offering_id = p_ao AND act.modality IN ('written', 'questions')),
    'caller', jsonb_build_object('is_staff', v_staff, 'is_director', v_dir, 'is_admin', v_admin),
    'award_enabled', coalesce((SELECT cos.first_in_award FROM course_offering_settings cos
                                WHERE cos.course_offering_id = v_co), false),
    'key', v_key,
    'sections', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', sc.id, 'code', sc.code, 'meeting_days', sc.meeting_days,
                                          'due', (SELECT c.due_at FROM _scheduled_core(p_ao, sc.id) c))
                       ORDER BY sc.code)
        FROM sections sc WHERE sc.course_offering_id = v_co), '[]'::jsonb),
    -- Only section-scoped staff rows are teaching assignments (the rule lesson_aggregate.py and taughtSectionIds use).
    'instructors', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', t.instructor_id, 'name', t.name, 'section_ids', t.section_ids)
                       ORDER BY t.name)
        FROM (SELECT sa.instructor_id, coalesce(nullif(trim(i.name), ''), sa.instructor_id::text) AS name,
                     jsonb_agg(sa.section_id ORDER BY sc.code) AS section_ids
                FROM staff_assignments sa
                JOIN instructors i ON i.id = sa.instructor_id
                JOIN sections sc ON sc.id = sa.section_id
               WHERE sa.course_offering_id = v_co AND sa.section_id IS NOT NULL
               GROUP BY sa.instructor_id, i.name) t), '[]'::jsonb),
    'rows', CASE WHEN v_act IS NULL THEN '[]'::jsonb ELSE coalesce((
      SELECT jsonb_agg(jsonb_build_object('student_id', e.student_id, 'section_id', e.section_id,
                                          'updated_at', sa.updated_at, 'effort', g.effort, 'content', sa.content)
                       ORDER BY e.section_id, e.student_id)
        FROM submissions sub
        JOIN enrollments e ON e.id = sub.enrollment_id
        JOIN submission_activities sa ON sa.submission_id = sub.id AND sa.activity_id = v_act
        LEFT JOIN grades g ON g.enrollment_id = sub.enrollment_id AND g.assignment_offering_id = sub.assignment_offering_id
       WHERE sub.assignment_offering_id = p_ao), '[]'::jsonb) END,
    'existing', (SELECT r.payload FROM analysis_reports r
                  WHERE r.scope = 'assignment_offering' AND r.scope_id = p_ao AND r.audience_id IS NULL
                    AND r.kind = 'readiness'),
    'running', EXISTS (SELECT 1 FROM analysis_runs ar
                        WHERE ar.assignment_offering_id = p_ao AND ar.skill = 'ipep-aggregate' AND ar.status = 'running'
                          AND ar.started_at > now() - interval '10 minutes'),
    -- Every automatic run counts, a failed one too: that is the wait before the next try, so a lesson whose call
    -- keeps failing is not paid for again on every visit.
    'last_auto_at', (SELECT max(ar.started_at) FROM analysis_runs ar
                      WHERE ar.assignment_offering_id = p_ao AND ar.skill = 'ipep-aggregate'
                        AND ar.invoked_by = 'automatic'),
    -- What the last finished run read. The function compares it with what it would read now.
    'last_input_fp', (SELECT ar.detail ->> 'input_fp' FROM analysis_runs ar
                       WHERE ar.assignment_offering_id = p_ao AND ar.skill = 'ipep-aggregate'
                         AND ar.status IN ('success', 'partial')
                       ORDER BY ar.started_at DESC LIMIT 1),
    'awarded_keys', coalesce((SELECT jsonb_agg(DISTINCT ar.detail ->> 'award_key') FROM analysis_runs ar
                               WHERE ar.assignment_offering_id = p_ao AND ar.skill = 'ipep-aggregate'
                                 AND ar.detail ? 'award_key'), '[]'::jsonb));
END; $$;

-- 4b. Start: the lock, the run row, the award ------------------------------------------------------------------------------
-- p_award_key names the day track this run is the first summary after: the meeting days of the sections whose deadline
-- is the newest one passed ('track:M', 'track:T', 'track:M,T'). A track, not a time, so moving a deadline does not make
-- a new award. The award
-- goes to the caller only when ALL of these hold: the run was started by a page visit ('auto'), the course has the
-- award on, the caller is on the course's staff (a system administrator counts only through such a row), and no
-- earlier run of this lesson carried the same key, whatever started it and however it ended.
CREATE OR REPLACE FUNCTION aggregation_start(p_ao uuid, p_auth_user uuid, p_trigger text, p_award_key text)
  RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, pg_temp SET timezone = 'UTC' AS $$
DECLARE
  v_co     uuid;
  v_staff  boolean;
  v_on     boolean;
  v_award  boolean := false;
  v_actor  uuid;
  v_id     uuid;
  v_count  integer := 0;
BEGIN
  IF p_trigger NOT IN ('auto', 'button') THEN
    RAISE EXCEPTION 'trigger must be auto or button' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT ao.course_offering_id INTO v_co FROM assignment_offerings ao WHERE ao.id = p_ao;
  IF v_co IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('ipep-aggregate:' || p_ao::text));
  IF EXISTS (SELECT 1 FROM analysis_runs ar
              WHERE ar.assignment_offering_id = p_ao AND ar.skill = 'ipep-aggregate' AND ar.status = 'running'
                AND ar.started_at > now() - interval '10 minutes') THEN
    RETURN jsonb_build_object('status', 'busy');
  END IF;

  v_staff := EXISTS (SELECT 1 FROM staff_assignments sa WHERE sa.course_offering_id = v_co AND sa.instructor_id = p_auth_user);
  v_on    := coalesce((SELECT cos.first_in_award FROM course_offering_settings cos WHERE cos.course_offering_id = v_co), false);
  v_award := p_trigger = 'auto' AND v_on AND v_staff AND p_award_key IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM analysis_runs ar
                              WHERE ar.assignment_offering_id = p_ao AND ar.skill = 'ipep-aggregate'
                                AND ar.detail ->> 'award_key' = p_award_key);
  SELECT i.id INTO v_actor FROM instructors i WHERE i.id = p_auth_user;

  INSERT INTO analysis_runs (skill, invoked_by, actor, course_offering_id, assignment_offering_id, status, detail)
  VALUES ('ipep-aggregate', CASE WHEN p_trigger = 'auto' THEN 'automatic' ELSE 'human' END, v_actor, v_co, p_ao,
          'running', jsonb_strip_nulls(jsonb_build_object('trigger', p_trigger, 'award', v_award, 'award_key', p_award_key)))
  RETURNING id INTO v_id;

  IF v_award THEN
    SELECT count(*) INTO v_count FROM analysis_runs ar
     WHERE ar.course_offering_id = v_co AND ar.actor = p_auth_user AND ar.skill = 'ipep-aggregate'
       AND ar.detail @> '{"award": true}';
  END IF;
  RETURN jsonb_build_object('status', 'started', 'run_id', v_id, 'award', v_award, 'award_count', v_count);
END; $$;

-- 4c. Save -------------------------------------------------------------------------------------------------------------------
-- Merges, never replaces: a scope this run did not send survives (an earlier day track's sections, a scope another
-- tool wrote). A scope sent as JSON null is removed (an instructor who no longer teaches the course). The aliases and
-- glossary merge key by key, the same as lesson_aggregate.py's writer.
CREATE OR REPLACE FUNCTION aggregation_save(p_run uuid, p_patch jsonb, p_summary text, p_detail jsonb, p_status text)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, pg_temp SET timezone = 'UTC' AS $$
DECLARE
  v_ao  uuid;
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF p_status NOT IN ('success', 'partial') THEN
    RAISE EXCEPTION 'status must be success or partial' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT ar.assignment_offering_id INTO v_ao FROM analysis_runs ar
   WHERE ar.id = p_run AND ar.skill = 'ipep-aggregate' AND ar.status = 'running';
  IF v_ao IS NULL THEN
    RAISE EXCEPTION 'no running summary run %', p_run USING ERRCODE = 'no_data_found';
  END IF;
  SELECT r.payload INTO v_old FROM analysis_reports r
   WHERE r.scope = 'assignment_offering' AND r.scope_id = v_ao AND r.audience_id IS NULL AND r.kind = 'readiness'
   FOR UPDATE;
  v_old := coalesce(v_old, '{}'::jsonb);
  v_new := v_old || (p_patch - 'scopes' - 'misconception_aliases' - 'misconception_glossary')
           || jsonb_build_object(
                'kind', 'readiness',
                'scopes', (SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
                             FROM jsonb_each(coalesce(v_old -> 'scopes', '{}'::jsonb)
                                             || coalesce(p_patch -> 'scopes', '{}'::jsonb)) e
                            WHERE jsonb_typeof(e.value) <> 'null'),
                'misconception_aliases', coalesce(v_old -> 'misconception_aliases', '{}'::jsonb)
                                         || coalesce(p_patch -> 'misconception_aliases', '{}'::jsonb),
                'misconception_glossary', coalesce(v_old -> 'misconception_glossary', '{}'::jsonb)
                                          || coalesce(p_patch -> 'misconception_glossary', '{}'::jsonb));
  INSERT INTO analysis_reports (scope, scope_id, audience_id, kind, payload, generated_at)
  VALUES ('assignment_offering', v_ao, NULL, 'readiness', v_new, now())
  ON CONFLICT ON CONSTRAINT analysis_reports_unique
  DO UPDATE SET payload = EXCLUDED.payload, generated_at = now();

  UPDATE analysis_runs SET status = p_status, finished_at = now(), summary = left(p_summary, 300),
         detail = detail || coalesce(p_detail, '{}'::jsonb)
   WHERE id = p_run;
END; $$;

-- 4d. Fail ---------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION aggregation_fail(p_run uuid, p_error text, p_detail jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, pg_temp SET timezone = 'UTC' AS $$
BEGIN
  UPDATE analysis_runs SET status = 'failed', finished_at = now(),
         summary = 'The iPREP lesson summary was not written.',
         error = left(coalesce(p_error, 'unknown'), 500), detail = detail || coalesce(p_detail, '{}'::jsonb)
   WHERE id = p_run AND skill = 'ipep-aggregate' AND status = 'running';
END; $$;

REVOKE ALL ON FUNCTION aggregation_inputs(uuid, uuid)                    FROM PUBLIC, anon, authenticated, prep_app_dml, prep_app_read;
REVOKE ALL ON FUNCTION aggregation_start(uuid, uuid, text, text)         FROM PUBLIC, anon, authenticated, prep_app_dml, prep_app_read;
REVOKE ALL ON FUNCTION aggregation_save(uuid, jsonb, text, jsonb, text)  FROM PUBLIC, anon, authenticated, prep_app_dml, prep_app_read;
REVOKE ALL ON FUNCTION aggregation_fail(uuid, text, jsonb)               FROM PUBLIC, anon, authenticated, prep_app_dml, prep_app_read;
GRANT EXECUTE ON FUNCTION aggregation_inputs(uuid, uuid)                   TO service_role;
GRANT EXECUTE ON FUNCTION aggregation_start(uuid, uuid, text, text)        TO service_role;
GRANT EXECUTE ON FUNCTION aggregation_save(uuid, jsonb, text, jsonb, text) TO service_role;
GRANT EXECUTE ON FUNCTION aggregation_fail(uuid, text, jsonb)              TO service_role;

COMMIT;

-- =====================================================================================
-- VERIFY (read-only; run after applying)
-- =====================================================================================
--   SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint
--    WHERE conname IN ('course_ai_usage_kind_check', 'analysis_runs_invoked_ck');
--   -- expect 'aggregate' and 'automatic' in the two lists
--   SELECT column_name, column_default FROM information_schema.columns
--    WHERE table_schema = 'app' AND table_name = 'course_offering_settings' AND column_name = 'first_in_award';
--   SELECT p.proname, has_function_privilege('service_role', p.oid, 'EXECUTE') AS svc,
--          has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth
--     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--    WHERE n.nspname = 'app' AND p.proname LIKE 'aggregation\_%';
--   -- expect 4 rows, svc true, auth false
