-- 091_faculty_course_setup.sql
-- Run as `prep_app_owner`. Staging first. Production only when the course director says so.
-- Depends on 002_rls.sql, 043_offering_admin_guard.sql, 045_forced_password_change.sql and 086_course_meeting_days.sql.
-- (089 and 090 are taken by the feedback-triage branch; this file does not depend on them.)
--
-- EVERY FACULTY MEMBER MAY SET UP A COURSE AND DIRECT IT, WITHOUT BEING A SITE ADMINISTRATOR
--
-- Until now only a site administrator could make a course or an offering, so faculty who only needed to run their own
-- course were made administrators. That also gave them the System page (raw tables), every course, and every password
-- reset. The course director's decision (2026-12-04): any faculty member may make a course, or a new term of an existing
-- course (so somebody can take a course over when its director leaves), and make it active. The person who sets it up
-- becomes its director. Making STAFF accounts stays an administrator's job (the create-instructor edge function).
-- A new term of an EXISTING course is limited (his decision, 2026-12-05): only somebody who already teaches or directs
-- some term of that course, or an administrator. A director edits the course's shared library, which every term uses.
--
-- WHAT IT DOES
--   1. create_course_offering(...)   A new function any signed-in faculty member may call. It makes the course (or uses an
--      existing one that the caller already teaches or directs in some term), makes the offering in an EXISTING term,
--      and makes the caller its director, in one transaction.
--      Terms stay an administrator's to make. The usual rules still refuse a second offering of one course in one term
--      (course_offerings_unique) and a second ACTIVE offering of one course (course_offerings_one_active), so a new
--      term cannot be made active while the old one still is: the old term's director or an administrator makes the old
--      one not active first.
--   2. course_offerings_admin_guard()   Narrowed. A director of an offering may now change whether it is active (the
--      policy offerings_write already limits writes to its directors). DELETING an offering stays a site administrator's
--      action, because its sections, enrollments and grades go with it.
--   3. students_login_link_guard()   New. A cadet's sign-in link (students.auth_user_id) may be set or changed through the
--      API only by a site administrator. Only the provision-students edge function sets it, on the service key, and no
--      page writes it. Without this guard, now that any faculty member can direct a course, a director could enroll any
--      cadet and point that cadet's row at a sign-in of their own, and read the cadet's work across every course with
--      nothing to show it happened. A password reset (still allowed to course staff, because PREP has no e-mail) is
--      logged in credential_events and the cadet notices it at the next sign-in.
--
-- WHAT IT DOES NOT CHANGE
--   * Who may make a term, a course code's catalogue fields after creation, or a staff account: administrators only.
--   * Inside a course, a director still does what a director did, and an instructor still cannot change its settings
--     (sections, roster, staff, assignments, questions, letter scales are director-only in 002 and later files).
--   * The policies. Rows are still written only where they were before; the new function is the one new path, and it
--     always makes the CALLER the director, never somebody else.
--   * Global administrators. Nobody loses the flag here. Removing it from people who only needed it to make courses is
--     a separate, deliberate data change.
--
-- Rollback: rollback/091_faculty_course_setup_ROLLBACK.sql drops the function and the students guard and puts back the
-- 043 guard body. It changes no row: courses, offerings and director rows made through the function stay.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = app, public;

-- 1. ---------------------------------------------------------------------------------------------------------------
CREATE FUNCTION create_course_offering(
  p_term_id      uuid,
  p_course_id    uuid    DEFAULT NULL,
  p_code         text    DEFAULT NULL,
  p_title        text    DEFAULT NULL,
  p_department   text    DEFAULT NULL,
  p_meeting_days text[]  DEFAULT NULL,
  p_active       boolean DEFAULT false
) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
DECLARE
  v_uid      uuid := current_uid();   -- NULL while the caller must still change a default password (045)
  v_course   uuid := p_course_id;
  v_offering uuid;
  v_code     text := lower(btrim(coalesce(p_code, '')));
  v_title    text := btrim(coalesce(p_title, ''));
BEGIN
  IF v_uid IS NULL OR NOT is_staff() THEN
    RAISE EXCEPTION 'only a signed-in faculty member may set up a course' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_term_id IS NULL OR NOT EXISTS (SELECT 1 FROM terms WHERE id = p_term_id) THEN
    RAISE EXCEPTION 'choose a term that already exists; a site administrator makes new terms' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_course IS NULL THEN
    IF v_code !~ '^[a-z0-9][a-z0-9-]{0,39}$' THEN
      RAISE EXCEPTION 'a course code is 1 to 40 lowercase letters, numbers and hyphens, for example phys-310'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF v_title = '' OR length(v_title) > 120 THEN
      RAISE EXCEPTION 'a course title is 1 to 120 characters' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF length(coalesce(p_department, '')) > 80 THEN
      RAISE EXCEPTION 'a department is at most 80 characters' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    INSERT INTO courses (code, title, department, meeting_days)
    VALUES (v_code, v_title, nullif(btrim(coalesce(p_department, '')), ''),
            coalesce(p_meeting_days, ARRAY['M', 'T']::text[]))
    RETURNING id INTO v_course;
  ELSIF NOT EXISTS (SELECT 1 FROM courses WHERE id = v_course) THEN
    RAISE EXCEPTION 'that course does not exist' USING ERRCODE = 'invalid_parameter_value';
  ELSIF NOT is_admin() AND NOT EXISTS (
          SELECT 1 FROM staff_assignments sa JOIN course_offerings o ON o.id = sa.course_offering_id
           WHERE o.course_id = v_course AND sa.instructor_id = v_uid) THEN
    -- A director of any term of a course edits that course's shared assignments, questions and keys, which the live
    -- term uses too. So only somebody who already teaches or directs some term of it may start a new term of it.
    RAISE EXCEPTION 'only somebody who teaches or directs this course, or a site administrator, may start a new term of it'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  INSERT INTO course_offerings (course_id, term_id, is_active)
  VALUES (v_course, p_term_id, coalesce(p_active, false))
  RETURNING id INTO v_offering;

  INSERT INTO staff_assignments (instructor_id, course_offering_id, section_id, role)
  VALUES (v_uid, v_offering, NULL, 'director');

  RETURN v_offering;
END; $$;

COMMENT ON FUNCTION create_course_offering(uuid, uuid, text, text, text, text[], boolean) IS
  'Any signed-in faculty member: make a course (or use an existing one they already teach or direct in some term), make '
  'its offering in an existing term, and become its director, in one transaction. Never names another person as director. '
  'Migration 091.';

REVOKE ALL ON FUNCTION create_course_offering(uuid, uuid, text, text, text, text[], boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION create_course_offering(uuid, uuid, text, text, text, text[], boolean) TO authenticated;

-- 2. ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION course_offerings_admin_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = app, pg_temp AS $$
BEGIN
  -- Server-side roles are trusted; only requests made AS the API roles are checked.
  IF current_user NOT IN ('anon', 'authenticated') THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  -- INSERT and UPDATE, including a change to is_active and a row inserted already active, are left to the policy
  -- offerings_write: a director may change their own offering, and insert one of a course they direct. 091.
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    RETURN NEW;
  END IF;

  -- DELETE
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'only a site administrator may delete an offering'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END; $$;

COMMENT ON FUNCTION course_offerings_admin_guard() IS
  'Refuses, for the API roles, deleting an offering unless the caller is a global admin. Migration 043; since 091 a '
  'director may change whether their offering is active.';

-- 3. ---------------------------------------------------------------------------------------------------------------
CREATE FUNCTION students_login_link_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = app, pg_temp AS $$
BEGIN
  -- Server-side roles are trusted. NOTE: a SECURITY DEFINER function runs as its owner, so it passes here too. None
  -- writes auth_user_id today (checked 2026-12-04); one that ever does must check the caller itself.
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.auth_user_id IS NOT NULL AND NOT is_admin() THEN
      RAISE EXCEPTION 'only a site administrator may link a cadet to a sign-in'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id AND NOT is_admin() THEN
    RAISE EXCEPTION 'only a site administrator may change which sign-in a cadet uses'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN NEW;
END; $$;

COMMENT ON FUNCTION students_login_link_guard() IS
  'Refuses, for the API roles, setting or changing students.auth_user_id unless the caller is a global admin. The '
  'provision-students edge function sets it on the service key. Migration 091.';

REVOKE ALL ON FUNCTION students_login_link_guard() FROM PUBLIC, anon, authenticated, service_role, prep_app_dml, prep_app_read;

CREATE TRIGGER students_login_link_guard
  BEFORE INSERT OR UPDATE ON students
  FOR EACH ROW EXECUTE FUNCTION students_login_link_guard();

COMMIT;

-- Verify (read-only): expect 1, 1, 1.
--
--   SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--    WHERE n.nspname = 'app' AND p.proname = 'create_course_offering';
--   SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
--    WHERE n.nspname = 'app' AND c.relname = 'students' AND t.tgname = 'students_login_link_guard';
--   SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--    WHERE n.nspname = 'app' AND p.proname = 'course_offerings_admin_guard' AND p.prosrc LIKE '%091%';
--
-- The behaviour is proved by scripts/staging/test_faculty_course_setup_scratch.py, on a throwaway database.
