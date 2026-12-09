-- PREP v2 -- a case study starts as work done elsewhere, like a group project
-- =====================================================================================
-- Run as `prep_app_owner`. Depends on 026_assignment_kinds_seed.sql only. Design: docs/decisions/V2-DATA-MODEL.md, the
-- 094 row. (093 is taken by the staff-guards work; this file depends on none of 089 to 093.)
--
-- WHY
--   The Assignments page picks the cards under "How cadets do this work" from the kind's own default_delivery
--   (site/js/faculty-items.js, chooserFor). The case_study row said typed_response / human_graded, so a case study got
--   the preflight cards (AI-graded questions, Instructor-graded questions, Interactive tutor, Both). The course
--   director's decision (2026-12-07): a case study gets the same cards as a group project, and starts on the same card.
--
-- WHAT IT DOES
--   One lookup row: case_study becomes default_delivery 'elsewhere', default_grading 'imported', the values the
--   group_project row has. Then its form offers In class, Auto-graded questions (grayed, as for every kind that is not
--   homework) and Done elsewhere, and a new case study starts on Done elsewhere.
--   The row is changed only while it still holds the values 026 seeded. A row someone already edited is left alone and
--   named in a NOTICE, so this file never overwrites a later decision.
--
-- WHAT IT DOES NOT DO
--   No assignment changes. The two columns are a prefill for the form only; a saved case study keeps its own paths and
--   opens showing its real setting (as "Current setting" when that is not one of the new cards). No policy changes.
--   CAUTION: 026 ends in ON CONFLICT (id) DO UPDATE of these two columns, so running 026 again after this file puts
--   case_study back to typed_response / human_graded. Re-run 094 after any re-run of 026.
--
-- COST
--   One UPDATE of one row of a seven-row lookup table. No trigger is on assignment_kinds.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = app, public;

DO $$
DECLARE
  n int;
  cur record;
BEGIN
  UPDATE assignment_kinds
     SET default_delivery = 'elsewhere', default_grading = 'imported'
   WHERE id = 'case_study'
     AND default_delivery = 'typed_response' AND default_grading = 'human_graded';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN
    SELECT default_delivery, default_grading INTO cur FROM assignment_kinds WHERE id = 'case_study';
    IF NOT FOUND THEN
      RAISE NOTICE '094: there is no case_study kind, so nothing was changed.';
    ELSE
      RAISE NOTICE '094: case_study already holds % / %, not the seeded typed_response / human_graded, so it was left as it is.',
        cur.default_delivery, cur.default_grading;
    END IF;
  END IF;
END $$;

COMMIT;

-- =====================================================================================
-- VERIFY (read-only; run after applying)
-- =====================================================================================
--   -- case_study and group_project hold the same two defaults
--   SELECT id, default_delivery, default_grading FROM app.assignment_kinds
--    WHERE id IN ('case_study', 'group_project') ORDER BY id;
