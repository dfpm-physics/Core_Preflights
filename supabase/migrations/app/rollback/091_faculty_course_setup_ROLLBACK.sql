-- Rollback for 091_faculty_course_setup.sql. Run as `prep_app_owner`.
-- Drops create_course_offering and the students sign-in-link guard, and puts back the 043 body of
-- course_offerings_admin_guard (only a site administrator changes is_active, creates an offering active, or deletes one).
-- Changes no row: courses, offerings and director rows made through the function stay, and an offering a director made
-- active stays active.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = app, public;

DROP FUNCTION create_course_offering(uuid, uuid, text, text, text, text[], boolean);

DROP TRIGGER students_login_link_guard ON students;
DROP FUNCTION students_login_link_guard();

CREATE OR REPLACE FUNCTION course_offerings_admin_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = app, pg_temp AS $$
BEGIN
  -- Server-side roles are trusted; only requests made AS the API roles are checked.
  IF current_user NOT IN ('anon', 'authenticated') THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.is_active AND NOT is_admin() THEN
      RAISE EXCEPTION 'only a site administrator may create an offering as active'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.is_active IS DISTINCT FROM OLD.is_active AND NOT is_admin() THEN
      RAISE EXCEPTION 'only a site administrator may change whether an offering is active'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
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
  'Refuses, for the API roles, a change to course_offerings.is_active, a row created active, and any delete, unless the caller is a global admin. Migration 043.';

COMMIT;
