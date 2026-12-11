-- 098_study_files.sql
-- Run as `prep_app_owner`. Staging first. Production only when the course director says so.
-- Depends on 002 (my_enrollments), 041 (directed_activity_ids), 045 (current_uid) and 095 (tutor_bundles).
--
-- A CADET GETS THE STUDY FILE OF A TUTOR LESSON ONLY AFTER SUBMITTING THE ASSIGNMENT
--
-- A lesson file from the lesson builder can hold a study file: Markdown a cadet may give to any AI to study with. It
-- holds the worked answers. So a cadet must not be able to read it before they submit, and a check in the page is not
-- enough: the page runs on the cadet's computer.
--
-- This adds:
--   study_files              one study file per tutor activity. Nobody reads or writes it through the API. No policy.
--   put_study_file(slug, f)  a director of the course stores the study file of a PREP tutor lesson, or removes it
--                            (f = null). Called by the Assignments page right after put_tutor_bundle (097).
--   get_study_file(offering) the signed-in cadet's study file for one assignment. Returned only when that cadet's
--                            submission for the assignment is committed, by either path (the written questions or the
--                            tutor), AND holds some work on the path it was committed on. Everyone else, staff
--                            included, gets {"status": "not_found"}, the same answer as "no such assignment" and "no
--                            study file".
--
-- WHY PER TUTOR ACTIVITY. The study file comes in the same lesson file as the tutor's lesson (tutor_bundles), so it is
--   stored and replaced with it. An assignment has at most one tutor activity (activities_one_per_modality), so "the
--   study file of an assignment" has one answer.
-- WHY "COMMITTED". submissions.status = 'committed' is what "submitted" means everywhere in PREP, for both paths: the
--   written questions and the tutor report commit the same row. A student cannot write that status (048's guard); only
--   commit_work sets it. A submission an instructor reopens goes back to draft, and the study file is held again until
--   the cadet submits again.
-- WHY "SOME WORK" TOO. commit_work does not check for work, so a cadet could commit a blank submission, give up the
--   grade, and take the answers. So the committed path's work row must hold a report with text (the tutor) or at least
--   one answer with text (the written questions). One word is enough: this stops the empty click, not a cadet who types
--   something and gives up the grade for it.
-- A HIDDEN TUTOR keeps its study file. A director who hides the tutor (and moves the class to the questions) still
--   wants the class to get the study file after submitting, so is_visible and grading_role are not checked.
--
-- No row moves. Rollback: rollback/098_study_files_ROLLBACK.sql (it drops the table and the study files in it).

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = app, public;

CREATE TABLE study_files (
  activity_id uuid PRIMARY KEY REFERENCES activities(id) ON DELETE CASCADE,
  filename    text NOT NULL CONSTRAINT study_files_filename_ok CHECK (filename ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,99}\.md$'),
  markdown    text NOT NULL CONSTRAINT study_files_markdown_size CHECK (octet_length(markdown) BETWEEN 1 AND 500000),
  stored_by   uuid,
  stored_at   timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE study_files IS
  'The study file of a tutor lesson: Markdown with the worked answers, from the lesson file. No policy and no grant: '
  'written by put_study_file (directors), read by get_study_file (a cadet who has submitted). Migration 098.';
COMMENT ON COLUMN study_files.stored_by IS 'The instructor id (auth user) who stored it. No foreign key: a removed account keeps the row.';

REVOKE ALL ON study_files FROM PUBLIC, anon, authenticated, service_role, prep_app_dml, prep_app_read;
ALTER TABLE study_files ENABLE ROW LEVEL SECURITY;


CREATE FUNCTION put_study_file(p_slug text, p_study jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
DECLARE
  v_uid  uuid := current_uid();
  v_act  uuid;
  v_name text;
  v_md   text;
  v_old  study_files%ROWTYPE;
BEGIN
  -- Who may: the same test as put_tutor_bundle. One sentence for "no such tutor" and "not yours".
  SELECT a.id INTO v_act FROM activities a WHERE a.slug = p_slug AND a.modality = 'interactive';
  IF v_uid IS NULL OR v_act IS NULL OR v_act NOT IN (SELECT directed_activity_ids()) THEN
    RAISE EXCEPTION 'you can only store a study file for a tutor in a course you direct'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Only a tutor whose lesson PREP holds. Its lesson is stored first, so its link was checked then (097).
  IF NOT EXISTS (SELECT 1 FROM tutor_bundles b WHERE b.activity_slug = p_slug) THEN
    RAISE EXCEPTION 'this tutor has no PREP lesson, so a study file cannot be stored for it'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('put_study_file:' || p_slug, 0));
  SELECT * INTO v_old FROM study_files s WHERE s.activity_id = v_act;

  -- No study file in the new lesson file: the old one goes, because it belongs to the old lesson.
  IF p_study IS NULL OR p_study = 'null'::jsonb THEN
    IF v_old.activity_id IS NULL THEN RETURN jsonb_build_object('status', 'none'); END IF;
    DELETE FROM study_files s WHERE s.activity_id = v_act;
    RETURN jsonb_build_object('status', 'removed');
  END IF;

  IF jsonb_typeof(p_study) <> 'object'
     OR jsonb_typeof(p_study->'filename') IS DISTINCT FROM 'string'
     OR jsonb_typeof(p_study->'markdown') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'the study file has no usable "filename" or "markdown"' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_name := p_study->>'filename';
  v_md   := p_study->>'markdown';
  IF v_name !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,99}\.md$' THEN
    RAISE EXCEPTION 'the study file''s name must be letters, numbers, hyphens and underscores, ending in .md'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF octet_length(v_md) NOT BETWEEN 1 AND 500000 THEN
    RAISE EXCEPTION 'the study file must hold some text, and at most 500 KB' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_old.filename = v_name AND v_old.markdown = v_md THEN
    RETURN jsonb_build_object('status', 'same');
  END IF;
  INSERT INTO study_files (activity_id, filename, markdown, stored_by)
  VALUES (v_act, v_name, v_md, v_uid)
  ON CONFLICT (activity_id) DO UPDATE
    SET filename = EXCLUDED.filename, markdown = EXCLUDED.markdown, stored_by = EXCLUDED.stored_by, stored_at = now();
  RETURN jsonb_build_object('status', CASE WHEN v_old.activity_id IS NULL THEN 'stored' ELSE 'replaced' END);
END; $$;
COMMENT ON FUNCTION put_study_file(text, jsonb) IS
  'A director of the course that owns this PREP tutor (or an administrator): store its study file, or remove it when '
  'given null. Never returns a study file. Migration 098.';
REVOKE ALL ON FUNCTION put_study_file(text, jsonb) FROM PUBLIC, anon, service_role, prep_app_dml, prep_app_read;
GRANT EXECUTE ON FUNCTION put_study_file(text, jsonb) TO authenticated;


CREATE FUNCTION get_study_file(p_assignment_offering uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, pg_temp AS $$
DECLARE
  v_file study_files%ROWTYPE;
BEGIN
  -- The caller's own committed submission for this assignment, through an active enrollment in its course offering.
  -- my_enrollments() is empty for staff, for a signed-out visitor and for an account held at the forced password change.
  SELECT sf.* INTO v_file
    FROM assignment_offerings ao
    JOIN submissions su ON su.assignment_offering_id = ao.id AND su.status = 'committed'
    JOIN enrollments e ON e.id = su.enrollment_id AND e.status = 'active'
    JOIN sections sc ON sc.id = e.section_id AND sc.course_offering_id = ao.course_offering_id
    JOIN offering_activities oa ON oa.assignment_offering_id = ao.id
    JOIN activities a ON a.id = oa.activity_id AND a.modality = 'interactive'
    JOIN study_files sf ON sf.activity_id = a.id
   WHERE ao.id = p_assignment_offering
     AND su.enrollment_id IN (SELECT my_enrollments())
     -- Some work on the path the submission was committed on: a report with text, or an answer with text.
     AND EXISTS (SELECT 1 FROM submission_activities w
                  WHERE w.submission_id = su.id AND w.activity_id = su.chosen_activity_id
                    AND (coalesce(w.report_markdown, '') ~ '\S'
                         OR jsonb_path_exists(coalesce(w.content, '{}'::jsonb), '$.** ? (@.type() == "string" && @ like_regex "\\S")')))
   LIMIT 1;
  IF v_file.activity_id IS NULL THEN RETURN jsonb_build_object('status', 'not_found'); END IF;
  RETURN jsonb_build_object('status', 'ok', 'filename', v_file.filename, 'markdown', v_file.markdown);
END; $$;
COMMENT ON FUNCTION get_study_file(uuid) IS
  'The signed-in cadet''s study file for one assignment, only once their submission for it is committed (by either '
  'path) with some work in it. Anybody else gets {"status":"not_found"}, which does not say whether a study file exists. '
  'Migration 098.';
REVOKE ALL ON FUNCTION get_study_file(uuid) FROM PUBLIC, anon, service_role, prep_app_dml, prep_app_read;
GRANT EXECUTE ON FUNCTION get_study_file(uuid) TO authenticated;

COMMIT;

-- VERIFY (read-only)
--   SELECT relrowsecurity FROM pg_class WHERE oid = 'app.study_files'::regclass;              -- must be true
--   SELECT count(*) FROM pg_policies WHERE schemaname = 'app' AND tablename = 'study_files';  -- must be 0
--   SELECT has_table_privilege('authenticated', 'app.study_files', 'SELECT') AS must_be_false,
--          has_table_privilege('anon', 'app.study_files', 'SELECT') AS must_be_false_2,
--          has_function_privilege('authenticated', 'app.get_study_file(uuid)', 'EXECUTE') AS must_be_true,
--          has_function_privilege('authenticated', 'app.put_study_file(text,jsonb)', 'EXECUTE') AS must_be_true_2,
--          has_function_privilege('anon', 'app.get_study_file(uuid)', 'EXECUTE') AS must_be_false_3;
