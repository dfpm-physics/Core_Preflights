-- 093_staff_guards.sql
-- Run as `prep_app_owner`. Staging first. Production only when the course director says so.
-- Depends on 001_core_model.sql, 002_rls.sql and 049_grade_audit.sql. Written after 091 and 092; depends on neither.
--
-- TWO GUARDS ON STAFF ROWS, AND TWO MORE KINDS OF ENTRY IN THE CREDENTIAL LOG
--
-- Since 091 any faculty member can set up a course and direct it, so what a director may do to the staff of a course
-- matters more than it did. The policy staff_write lets a director write any staff row of an offering they direct. Two
-- things it allowed were never meant:
--
-- WHAT IT DOES
--   1. staff_assignments_role_guard()   The role 'grader' was retired on 2026-07-27 (it gave exactly what 'instructor'
--      gives) and no page offers it, but the CHECK on staff_assignments.role still admits it, so a request could write it.
--      Now a request may write 'grader' only for a person who already holds a 'grader' row in that offering (so the
--      rows that exist keep working, and a section can still be added for that person). A grader row cannot be given to
--      another person or moved to another offering. The CHECK is not changed. The page code that adds a person to a
--      section (addStaffSection, setStaffSections) now writes 'instructor' for a grader, which gives the same rights,
--      so a grader whose last section was removed can still be given one.
--   2. staff_assignments_keep_director()   A request by somebody who is not a site administrator may not leave an
--      offering with no director: deleting, demoting or moving the last director row is refused, also when two
--      directors try to remove each other at the same moment. The edge function remove-instructor makes the same check
--      itself, because it runs on the service key.
--   3. credential_events   Two more kinds of event: 'staff_login_created' (create-instructor) and
--      'student_login_created' (provision-students), so the log shows who made each login as well as who reset it.
--
-- WHAT IT DOES NOT CHANGE
--   * The policies, and every row that exists today (a 'grader' row stays 'grader').
--   * Server-side roles and SECURITY DEFINER functions pass both guards, as in 043 and 091. Deleting an offering
--     (administrators only) still removes its staff rows.
--   * Who may read credential_events (049).
--
-- DEPLOY ORDER: this file before the new create-instructor and provision-students. Deployed first, they still work:
-- they do not wait on the log, and say in the function log when a row could not be written.
--
-- Rollback: rollback/093_staff_guards_ROLLBACK.sql drops both guards and puts back the 049 list of events (NOT VALID
-- only if rows were already written with the new events, which stay). It changes no row.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = app, public;

-- 1. ---------------------------------------------------------------------------------------------------------------
CREATE FUNCTION staff_assignments_role_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = app, pg_temp AS $$
BEGIN
  -- Server-side roles are trusted; only requests made AS the API roles are checked.
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;

  -- A row that was 'grader' may stay 'grader' only while it is the same person in the same offering: changing who
  -- or where would make a grader nobody was before.
  IF NEW.role = 'grader'
     AND NOT (TG_OP = 'UPDATE' AND OLD.role = 'grader'
              AND NEW.instructor_id = OLD.instructor_id AND NEW.course_offering_id = OLD.course_offering_id)
     AND NOT EXISTS (SELECT 1 FROM staff_assignments sa
                      WHERE sa.instructor_id = NEW.instructor_id
                        AND sa.course_offering_id = NEW.course_offering_id
                        AND sa.role = 'grader'
                        AND sa.id <> NEW.id) THEN
    RAISE EXCEPTION 'the grader role is retired; choose instructor or director'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END; $$;

COMMENT ON FUNCTION staff_assignments_role_guard() IS
  'Refuses, for the API roles, a new ''grader'' staff role, unless that person already holds one in that offering. '
  'Migration 093.';

CREATE TRIGGER staff_assignments_role_guard
  BEFORE INSERT OR UPDATE OF role, instructor_id, course_offering_id ON staff_assignments
  FOR EACH ROW EXECUTE FUNCTION staff_assignments_role_guard();

-- 2. ---------------------------------------------------------------------------------------------------------------
-- An AFTER ROW trigger runs once the whole statement is done, so it sees every row the statement changed: demoting two
-- directors in one statement is judged by what is left, not row by row.
--
-- The lookup is a SECURITY DEFINER helper, like director_offerings() in 002. The trigger runs as the caller, and RLS
-- hides an offering from a director who has just deleted their own rows in it, so a plain query would find no offering
-- and let the change through. The trigger itself stays SECURITY INVOKER, because its first test is who the caller is.
--
-- The helper first locks the offering's row. Two directors who remove each other at the same moment would otherwise
-- each still see the other's row and both pass. With the lock, the second waits for the first to finish, then looks
-- again (a new statement in READ COMMITTED sees the first one's change) and is refused. FOR NO KEY UPDATE does not
-- block rows that only refer to the offering (sections, enrollments).
CREATE FUNCTION offering_left_without_director(p_offering uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, pg_temp AS $$
BEGIN
  PERFORM 1 FROM course_offerings WHERE id = p_offering FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN false;   -- the offering itself is being deleted
  END IF;
  RETURN NOT EXISTS (SELECT 1 FROM staff_assignments WHERE course_offering_id = p_offering AND role = 'director');
END; $$;

COMMENT ON FUNCTION offering_left_without_director(uuid) IS
  'Locks the offering row, then: true when it exists and no staff row of it is a director. For '
  'staff_assignments_keep_director. Migration 093.';

REVOKE ALL ON FUNCTION offering_left_without_director(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION offering_left_without_director(uuid) TO authenticated;

CREATE FUNCTION staff_assignments_keep_director() RETURNS trigger
  LANGUAGE plpgsql SET search_path = app, pg_temp AS $$
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NULL;
  END IF;

  -- Nested, so the lock in the helper is taken only for a non-admin change to a director row.
  IF OLD.role = 'director' AND NOT is_admin() THEN
    IF offering_left_without_director(OLD.course_offering_id) THEN
      RAISE EXCEPTION 'this would leave the course with no director; add another director first, or ask a site administrator'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NULL;
END; $$;

COMMENT ON FUNCTION staff_assignments_keep_director() IS
  'Refuses, for the API roles and anybody but a global admin, a change that leaves an offering with no director. '
  'Migration 093.';

CREATE TRIGGER staff_assignments_keep_director
  AFTER DELETE OR UPDATE OF role, course_offering_id ON staff_assignments
  FOR EACH ROW EXECUTE FUNCTION staff_assignments_keep_director();

REVOKE ALL ON FUNCTION staff_assignments_role_guard(), staff_assignments_keep_director()
  FROM PUBLIC, anon, authenticated, service_role, prep_app_dml, prep_app_read;

-- 3. ---------------------------------------------------------------------------------------------------------------
ALTER TABLE credential_events DROP CONSTRAINT credential_events_event_ck;
ALTER TABLE credential_events ADD CONSTRAINT credential_events_event_ck
  CHECK (event IN ('student_reset_requested', 'student_reset_done',
                   'staff_reset_requested', 'staff_reset_done',
                   'staff_login_created', 'student_login_created'));

COMMIT;

-- Verify (read-only): expect 2, 1, 1.
--
--   SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
--    WHERE n.nspname = 'app' AND c.relname = 'staff_assignments'
--      AND t.tgname IN ('staff_assignments_role_guard', 'staff_assignments_keep_director');
--   SELECT count(*) FROM pg_constraint WHERE conname = 'credential_events_event_ck'
--      AND pg_get_constraintdef(oid) LIKE '%student_login_created%';
--   SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--    WHERE n.nspname = 'app' AND p.proname = 'offering_left_without_director';
--
-- The behaviour is proved by scripts/staging/test_staff_guards_scratch.py, on a throwaway database.
