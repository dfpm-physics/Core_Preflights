-- Rollback for 095_course_ai_key.sql. Run as `postgres` (it deletes Vault secrets and drops postgres-owned objects).
-- Deletes the Vault secret of every course AI key, puts back the 019 effort curve, removes the server-report trigger
-- and the tutor grading rule columns, then drops every table and function 095 made.
-- The usage log, the key events, the tutor transcripts and any class grading rule go with them. So it refuses while
-- any of those hold a row, unless the operator has taken a snapshot of them, checked it against live counts, and set
-- this in the SAME session first:  SET prep.rollback_loses_rows = '095';
-- Undeploy (or stop calling) the gemini-course-proxy edge function first, or its calls fail with "function not found".
--
-- NOT UNDONE: a points_possible that set_tutor_grading() changed (each change is listed in course_ai_key_events,
-- event 'grading_set', detail.points_possible_set; read them BEFORE this runs). Grades already written stay as they are.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = app, public;

DO $$
BEGIN
  IF NOT has_table_privilege('vault.secrets', 'DELETE') THEN
    RAISE EXCEPTION 'rollback of 095 must be run as postgres (it deletes Vault secrets). Nothing was changed.';
  END IF;
  IF coalesce(current_setting('prep.rollback_loses_rows', true), '') <> '095'
     AND (EXISTS (SELECT 1 FROM course_ai_usage) OR EXISTS (SELECT 1 FROM course_ai_key_events)
          OR EXISTS (SELECT 1 FROM tutor_sessions)
          OR EXISTS (SELECT 1 FROM course_offering_settings WHERE tutor_reading_points IS NOT NULL)) THEN
    RAISE EXCEPTION 'rollback of 095 would lose usage, key-event, tutor-session or grading-rule rows. Snapshot first, then SET prep.rollback_loses_rows = ''095'' in this session. Nothing was changed.';
  END IF;
END $$;

-- Part 2 (postgres's): the secrets, then the three Vault functions. (The key-row trigger is dropped with its table.)
DELETE FROM vault.secrets WHERE name LIKE 'prep-course-ai-key-%';
DROP FUNCTION app.course_ai_key_value(uuid);
DROP FUNCTION app._course_ai_vault_drop(uuid);
DROP FUNCTION app._course_ai_vault_put(uuid, text);

SET LOCAL ROLE prep_app_owner;

-- The 019 curve, exactly as 019 wrote it (SECURITY INVOKER, search_path pinned by 025).
CREATE OR REPLACE FUNCTION grades_points_from_effort() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = app, pg_temp AS $$
BEGIN
  IF NEW.effort IS NULL THEN
    RETURN NEW;
  END IF;
  NEW.points_earned := CASE
    WHEN NEW.effort >= 3 THEN NEW.points_possible
    WHEN NEW.effort >= 1 THEN LEAST(1::numeric, NEW.points_possible)
    ELSE 0
  END;
  RETURN NEW;
END; $$;
COMMENT ON FUNCTION grades_points_from_effort() IS
  'effort -> points: 3-5 -> points_possible, 1-2 -> one point (clamped to points_possible so a '
  'sub-1-point assignment cannot pay full credit for partial effort), 0 -> zero. Keys on the grade '
  'ROW rather than the offering (014): a row carrying an effort IS effort-graded, whatever '
  'assignment_offerings.grading_mode says. That is what lets one offering grade an interactive '
  'taker by effort and a written taker by question_scores. Never write points_earned directly on a '
  'row that carries an effort; this overwrites it. Five display-side copies of this curve must '
  'agree with it — see 019_effort_partial_credit_flat.sql.';

DROP TRIGGER submission_activities_tutor_server_report ON submission_activities;
DROP FUNCTION tutor_server_report();
DROP FUNCTION remove_course_ai_key(uuid);
DROP FUNCTION set_course_ai_key(uuid, text);
DROP FUNCTION set_tutor_grading(uuid, numeric, integer, numeric, integer);
DROP FUNCTION tutor_category_points(integer, integer, numeric);
DROP FUNCTION course_ai_gate(uuid, text);
DROP FUNCTION set_course_ai_caps(uuid, numeric, numeric, numeric);
DROP FUNCTION course_ai_key_status(uuid);
DROP FUNCTION course_ai_spend(uuid, uuid);

ALTER TABLE course_offering_settings
  DROP CONSTRAINT course_offering_settings_tutor_rule_ck,
  DROP COLUMN tutor_reading_points,
  DROP COLUMN tutor_reading_floor,
  DROP COLUMN tutor_interaction_points,
  DROP COLUMN tutor_interaction_floor;

DROP TABLE course_ai_usage;
DROP TABLE tutor_sessions;
DROP TABLE tutor_caches;
DROP TABLE tutor_bundles;
DROP TABLE course_ai_key_events;
DROP TABLE course_ai_keys;                 -- takes its trigger course_ai_keys_drop_secret with it
DROP FUNCTION course_ai_keys_drop_secret();

RESET ROLE;

COMMIT;
