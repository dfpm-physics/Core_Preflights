-- Rollback for 092_term_teaching_days.sql. Run as `prep_app_owner`.
--
-- Clean when no term has its days loaded. The days are a copy of site/data/academic-calendar.json, so losing them
-- loses nothing that cannot be loaded again, but a term may have been loaded from an older copy of the file. So it
-- refuses when any term holds days. Take a snapshot of terms first, check it against live counts, then set this in
-- the SAME session before running the file:  SET prep.rollback_loses_rows = '092';

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = app, public;

DO $$
BEGIN
  IF coalesce(current_setting('prep.rollback_loses_rows', true), '') <> '092'
     AND EXISTS (SELECT 1 FROM terms WHERE teaching_days IS NOT NULL) THEN
    RAISE EXCEPTION 'rollback of 092 would lose a term''s loaded teaching days. Snapshot first, then SET prep.rollback_loses_rows = ''092'' in this session. Nothing was changed.';
  END IF;
END $$;

ALTER TABLE terms DROP CONSTRAINT IF EXISTS terms_teaching_days_ck;
ALTER TABLE terms DROP COLUMN IF EXISTS teaching_days;

COMMIT;
