-- PREP v2 -- a Project kind, for a project that is not a group project
-- =====================================================================================
-- Run as `prep_app_owner`. Depends on 026_assignment_kinds_seed.sql only.
--
-- WHY
--   The course director (2026-12-29): "We need another assignment type for projects. Not all projects will be group
--   projects." The kinds are a lookup table, so a new kind is one row (001: "adding a type later is an INSERT").
--
-- WHAT IT DOES
--   Adds one kind: id 'project', label 'Project', sort_order 35 (after Case study, before Group project), report code
--   'PR', and the same form defaults as a group project: default_delivery 'elsewhere', default_grading 'imported'. So the
--   Assignments page offers it the In class / Auto-graded questions (grayed) / Offsite cards and starts on Offsite.
--   A row that already exists with that id is left as it is and named in a NOTICE, so this never overwrites a later edit.
--
-- WHAT IT DOES NOT DO
--   No assignment changes; no existing kind changes; no policy, grant or column changes. Kind carries no behaviour: the
--   page branches on delivery and grading, never on the kind id.
--
-- COST
--   One INSERT into an eight-row lookup table. No trigger is on assignment_kinds.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = app, public;

DO $$
DECLARE
  n int;
BEGIN
  INSERT INTO assignment_kinds (id, label, sort_order, report_code, default_delivery, default_grading)
  VALUES ('project', 'Project', 35, 'PR', 'elsewhere', 'imported')
  ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN
    RAISE NOTICE '101: a project kind already exists, so it was left as it is.';
  END IF;
END $$;

COMMIT;

-- =====================================================================================
-- VERIFY (read-only; run after applying)
-- =====================================================================================
--   SELECT id, label, sort_order, report_code, default_delivery, default_grading
--     FROM app.assignment_kinds ORDER BY sort_order;
--   -- expect 8 rows, with project at 35 holding elsewhere / imported, the same as group_project
