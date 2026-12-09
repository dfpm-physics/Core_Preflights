-- Rollback for 094_case_study_done_elsewhere.sql. Run as `prep_app_owner`.
--
-- Puts the case_study row back on the values 026 seeded (typed_response / human_graded), so a case study again gets the
-- preflight cards. Only a row that still holds what 094 wrote is changed; a row edited since is left alone and named in
-- a NOTICE. No assignment changes, and nothing is lost, so this needs no snapshot and no loss flag.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = app, public;

DO $$
DECLARE
  n int;
BEGIN
  UPDATE assignment_kinds
     SET default_delivery = 'typed_response', default_grading = 'human_graded'
   WHERE id = 'case_study'
     AND default_delivery = 'elsewhere' AND default_grading = 'imported';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN
    RAISE NOTICE 'rollback of 094: case_study does not hold elsewhere / imported, so it was left as it is.';
  END IF;
END $$;

COMMIT;
