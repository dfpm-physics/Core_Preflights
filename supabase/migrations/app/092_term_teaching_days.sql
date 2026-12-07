-- PREP v2 -- the M-days and T-days of a term, held by the term
-- =====================================================================================
-- Run as `prep_app_owner`. Depends on 001_core_model.sql only. Design: docs/decisions/V2-DATA-MODEL.md, the 092 row.
-- (089 and 090 are taken by the feedback-triage work and 091 by the faculty course-setup work; this file depends on
-- none of them.)
--
-- WHY
--   Which calendar dates are M-days and which are T-days belongs to the academy calendar, not to a course, and it
--   cannot be derived (cancelled days, uneven gaps). Until now the database did not hold it at all: it lived only in
--   site/data/academic-calendar.json, built from the published academy calendar by
--   scripts/calendar/build_academic_calendar.py. The course director's decision (2026-12-04): when a term is made,
--   it copies its M-days and T-days from that file, so every course in the term knows them.
--
-- WHAT IT ADDS
--   terms.teaching_days   jsonb, NULL by default. NULL means "not loaded yet", never "no teaching days".
--                         Shape, copied from the term's entry in the calendar file:
--                           { "source":    "academic-calendar.json",
--                             "copied_at": "<ISO timestamp>",
--                             "days":      [ { "date": "2027-01-06", "track": "M", "n": 1, "soc": null }, ... ],
--                             "cancelled": [ { "date": "...", "track": "M", "n": 7, "summary": "..." }, ... ] }
--                         `n` is the academy's lesson number for that track; `soc` is the verbatim modified
--                         schedule-of-calls text or null. A date not in `days` is not a teaching day.
--
-- WHAT IT DOES NOT DO
--   It does not change any deadline, release, report or policy. terms_write still admits administrators only, so
--   only an administrator can load or replace a term's days. Every signed-in user can already read terms.
--   It does not check the dates against anything: the page copies them from the file, and the file is built
--   from the published calendar.
--
-- COST
--   A nullable column with no default: adding it rewrites no row and fires no trigger.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = app, public;

ALTER TABLE terms
  ADD COLUMN teaching_days jsonb;

ALTER TABLE terms
  ADD CONSTRAINT terms_teaching_days_ck
  CHECK (teaching_days IS NULL
         OR (jsonb_typeof(teaching_days) = 'object'
             AND coalesce(jsonb_typeof(teaching_days -> 'days'), '') = 'array'));   -- coalesce: a missing key gives NULL, which a CHECK would pass

COMMENT ON COLUMN terms.teaching_days IS
  'The term''s M-days and T-days, copied from the academy calendar file when the term was made or reloaded: '
  '{source, copied_at, days: [{date, track, n, soc}], cancelled: [...]}. NULL means not loaded yet.';

COMMIT;
