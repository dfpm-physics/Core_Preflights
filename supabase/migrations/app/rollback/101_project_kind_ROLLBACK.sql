-- Rollback for 101_project_kind.sql. Run as `prep_app_owner`.
--
-- Removes the 'project' kind, but only while no assignment uses it (assignments.kind_id refers to it, so a used kind
-- cannot go without first changing those assignments, which is a decision and not a rollback). Nothing else changes.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = app, public;

DO $$
DECLARE
  used int;
BEGIN
  SELECT count(*) INTO used FROM assignments WHERE kind_id = 'project';
  IF used > 0 THEN
    RAISE NOTICE 'rollback of 101: % assignment(s) use the project kind, so it was left as it is.', used;
  ELSE
    DELETE FROM assignment_kinds WHERE id = 'project';
  END IF;
END $$;

COMMIT;
