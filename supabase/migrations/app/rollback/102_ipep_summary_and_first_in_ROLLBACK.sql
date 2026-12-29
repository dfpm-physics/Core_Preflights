-- ROLLBACK for 102_ipep_summary_and_first_in.sql. Run as `prep_app_owner`.
--
-- Removes the four functions and the setting column, and puts the two CHECKs back. It REFUSES while any row uses the
-- new values ('aggregate' usage rows, 'automatic' runs), because dropping the wider CHECK would fail on them anyway and
-- deleting a cost record or an audit row is a separate, snapshot-gated decision. The summaries the function wrote stay
-- in analysis_reports: they are the same shape /lesson-aggregate writes, and the report page reads them either way.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = app, public;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM course_ai_usage WHERE kind = 'aggregate') THEN
    RAISE EXCEPTION '102 rollback: course_ai_usage has aggregate rows; snapshot and decide about them first';
  END IF;
  IF EXISTS (SELECT 1 FROM analysis_runs WHERE invoked_by = 'automatic') THEN
    RAISE EXCEPTION '102 rollback: analysis_runs has automatic rows; snapshot and decide about them first';
  END IF;
END $$;

DROP FUNCTION IF EXISTS aggregation_fail(uuid, text, jsonb);
DROP FUNCTION IF EXISTS aggregation_save(uuid, jsonb, text, jsonb, text);
DROP FUNCTION IF EXISTS aggregation_start(uuid, uuid, text, text);
DROP FUNCTION IF EXISTS aggregation_inputs(uuid, uuid);

ALTER TABLE course_offering_settings DROP COLUMN IF EXISTS first_in_award;

ALTER TABLE analysis_runs DROP CONSTRAINT IF EXISTS analysis_runs_invoked_ck;
ALTER TABLE analysis_runs ADD CONSTRAINT analysis_runs_invoked_ck CHECK (invoked_by IN ('human', 'scheduled'));

ALTER TABLE course_ai_usage DROP CONSTRAINT IF EXISTS course_ai_usage_kind_check;
ALTER TABLE course_ai_usage ADD CONSTRAINT course_ai_usage_kind_check CHECK (kind IN ('turn', 'repair', 'cache_create'));

COMMIT;
