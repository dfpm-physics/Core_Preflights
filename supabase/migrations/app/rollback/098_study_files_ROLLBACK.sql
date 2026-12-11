-- Rollback for 098_study_files.sql. Run as `prep_app_owner`.
-- Drops the two functions and the table. THE STUDY FILES STORED IN IT ARE LOST: take a content snapshot first, or be
-- sure every one is still in its lesson file (a director stores it again by dropping the lesson file and saving).
-- After this, the Assignments page says the study file was not saved, and the cadet lessons page shows no study file.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = app, public;

DROP FUNCTION get_study_file(uuid);
DROP FUNCTION put_study_file(text, jsonb);
DROP TABLE study_files;

COMMIT;
