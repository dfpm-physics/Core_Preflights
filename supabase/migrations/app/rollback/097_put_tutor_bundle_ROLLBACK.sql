-- Rollback for 097_put_tutor_bundle.sql. Run as `prep_app_owner`.
-- Drops the function and puts back the 095 comment on the table. Lessons already stored stay, and keep working: the
-- tutor server reads the table, not this function. The Assignments page then says the database has not been upgraded
-- when a director saves a lesson file.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = app, public;

DROP FUNCTION put_tutor_bundle(text, jsonb, boolean);

COMMENT ON TABLE tutor_bundles IS
  'The lesson bundle (tutor rules and lesson text) behind each server-held tutor slug. Service role only: the '
  'repository is public, so bundles are uploaded by script and never committed. Migration 095.';

COMMIT;
