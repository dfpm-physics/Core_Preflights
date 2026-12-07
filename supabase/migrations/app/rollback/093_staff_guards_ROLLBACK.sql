-- Rollback for 093_staff_guards.sql. Run as `prep_app_owner`.
-- Drops the two staff_assignments guards and puts back the 049 list of credential events. If a row was already written
-- with 'staff_login_created' or 'student_login_created', the list goes back NOT VALID: credential_events is append-only,
-- so that row stays and only new rows are held to the old list. Otherwise it goes back exactly as 049 made it.
-- Changes no row.
-- Put back the earlier create-instructor and provision-students first, or a new login is made but not logged.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = app, public;

DROP TRIGGER staff_assignments_keep_director ON staff_assignments;
DROP FUNCTION staff_assignments_keep_director();
DROP FUNCTION offering_left_without_director(uuid);

DROP TRIGGER staff_assignments_role_guard ON staff_assignments;
DROP FUNCTION staff_assignments_role_guard();

ALTER TABLE credential_events DROP CONSTRAINT credential_events_event_ck;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM credential_events WHERE event IN ('staff_login_created', 'student_login_created')) THEN
    ALTER TABLE credential_events ADD CONSTRAINT credential_events_event_ck
      CHECK (event IN ('student_reset_requested', 'student_reset_done',
                       'staff_reset_requested', 'staff_reset_done')) NOT VALID;
  ELSE
    -- Nothing was written with the new events: the constraint goes back exactly as 049 made it.
    ALTER TABLE credential_events ADD CONSTRAINT credential_events_event_ck
      CHECK (event IN ('student_reset_requested', 'student_reset_done',
                       'staff_reset_requested', 'staff_reset_done'));
  END IF;
END $$;

COMMIT;
