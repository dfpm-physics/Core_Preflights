-- 095_course_ai_key.sql
-- Run as `postgres`, NOT as `prep_app_owner`. Staging first. Production only when the course director says so.
-- Depends on 001, 002, 015, 019, 035, 045 (current_uid) and 070 (_release_core). Written after 093; uses nothing in it.
--
-- ONE AI KEY PER COURSE OFFERING, KEPT IN SUPABASE VAULT; THE TABLES THE GRADED GEMINI TUTOR NEEDS; AND A CLASS RULE
-- THAT GRADES ITS REPORT IN TWO PARTS
--
-- Until now a cadet using the Gemini build (site/gemini/) pasted their own free Gemini key, and the free tier allows
-- one or two tutor sessions a day per model. This lets a course director put ONE paid key on ONE offering. The edge
-- function gemini-course-proxy then holds the conversation for enrolled cadets and staff of that offering only, calls
-- Google with that key, and stops at a cap per person and per offering. The browser never sees the key.
--
-- WHO OWNS WHAT, AND WHY POSTGRES RUNS THIS FILE
--   On Supabase only `postgres` and `service_role` may use Vault (vault.create_secret, vault.update_secret,
--   vault.decrypted_secrets). `prep_app_owner` may not, measured on staging 2026-12-09, and this file does not give it
--   that right: anybody holding that role's password could then read every secret in Vault. So:
--     * Parts 1 and 3 run under SET ROLE prep_app_owner, so the tables, the checks and the event log belong to the
--       model's owner like every other object in `app`.
--     * Part 2 is made as `postgres` and stays owned by it: three functions and NO table. Each finds the course's
--       secret by its Vault name ('prep-course-ai-key-<offering uuid>') and touches only Vault and pg_catalog, with
--       search_path = pg_catalog, pg_temp. They never call or read an object in schema `app`: prep_app_owner owns
--       that schema, and the owner of a schema may drop and recreate ANY object in it, even one it does not own. A
--       table of postgres's in `app` (the first version had one) could be swapped for one with a trigger, which would
--       then run as postgres inside these functions and could read all of Vault (security review, 2026-12-09). The
--       functions themselves live in `app`, because the edge function calls the key value over the REST API, so
--       prep_app_owner may drop them too: that breaks the tutor, and gives nothing, because a function it made in
--       their place runs with its own rights, which have no Vault access. Two of them (put, drop) may be called by
--       prep_app_owner only, from the checked wrappers in Part 3; the third (the key value) by service_role only.
--   A restored copy of production has the same `postgres` role with the same Vault grants, so this file carries
--   forward under the v2 cutover plan unchanged (apply it there as `postgres`, like here).
--
-- WHAT IT ADDS
--   course_ai_keys        one row per offering: provider, the LAST 4 characters, the caps. No key text, no secret id.
--                         Deleting the row (also by a cascade from its offering) deletes the Vault secret.
--   course_ai_key_events  append-only: who set, replaced or removed a key, changed a cap or the grading rule (last 4).
--   course_ai_usage       one row per paid Google call: tokens, an ESTIMATED cost in USD, who caused it. No
--                         conversation text. Directors of the offering may read it.
--   tutor_bundles         the lesson bundle for each tutor slug (the tutor's rules and the lesson text). Readable by
--                         service_role only. It is NOT kept in git: the repository is public and Pages serves it.
--   tutor_caches          Google's explicit cache name per offering, bundle and model, with its expiry.
--   tutor_sessions        the conversation, kept on the server so a cadet cannot edit what the tutor said, and the
--                         report and payload the server parsed at the end. Service role only.
--   course_offering_settings + 4 columns: the class's tutor grading rule (reading points and floor, interaction points
--                         and floor). All four or none.
--
--   For an authenticated caller (a director of that offering, or a site administrator):
--     set_course_ai_key(offering, key)   add or replace the key. Returns the last 4 only.
--     remove_course_ai_key(offering)     delete the row and its Vault secret.
--     set_course_ai_caps(offering, person_month, offering_month, offering_day)
--     set_tutor_grading(offering, reading_pts, reading_floor, interaction_pts, interaction_floor)   all four, or all
--                                        NULL to clear. Also sets points_possible on the class's server-held tutor
--                                        assignments that have no grade yet, and lists the ones it left alone.
--     course_ai_key_status(offering)     any staff member of the offering, or an administrator: present?, last 4,
--                                        caps, this month's estimated spend, the grading rule. Never the key.
--   For service_role only (the edge function):
--     course_ai_gate(auth_user, slug)    is this person an enrolled cadet or a staff member (or an administrator) of
--                                        an offering that uses this slug and has a key? Returns the offering, the
--                                        role, the name the tutor may use, the caps and the spend so far.
--     course_ai_key_value(offering)      the key itself. Owned by postgres.
--
-- WHAT IT CHANGES THAT ALREADY EXISTS (no stored row moves)
--   * grades_points_from_effort() (the 019 curve). For a grade row whose diagnostic carries BOTH reading_effort and
--     interaction_effort (integers 0-5), in a class that HAS a grading rule, points are
--       (reading_effort >= reading floor ? reading points : 0) + (interaction_effort >= interaction floor ? its points : 0)
--     clamped to points_possible. Each part is all or nothing: one isolated function, tutor_category_points(). The
--     reading-reflection cap applies to reading_effort as it does to effort (not meaningful -> at most 2). Every other
--     row keeps the 019 curve exactly. No tutor before this one sends the two levels, so no existing grade qualifies.
--     The function is now SECURITY DEFINER, so it reads the staff-only settings table the same under every writer.
--   * A new BEFORE trigger on submission_activities. For an activity whose slug has a tutor_bundles row (a
--     server-held tutor), the report and payload saved are the ones the SERVER parsed (tutor_sessions), not the ones
--     in the URL hash: a cadet who edits the hash changes nothing. The transport marker (`v`) the receiver adds is
--     kept. With no reported session for that cadet, the effort fields are removed, so nothing is graded. The submit
--     URL and the r/d contract are unchanged. Every other slug is untouched.
--
-- THE KEY TEXT
--   It enters through set_course_ai_key() as a function argument over HTTPS, goes straight into Vault, and is never
--   stored, logged or returned anywhere else. Error messages never repeat it. Only course_ai_key_value() reads it back,
--   and only the service role may call that. Statement logging: Supabase logs no statement text by default. Do not turn
--   on log_statement = 'all' while a key is being set, or the call (with its argument) reaches the database log.
--
-- Rollback: rollback/095_course_ai_key_ROLLBACK.sql, also as `postgres`. It deletes the Vault secrets this file made,
-- puts back the 019 curve, then drops everything here. It refuses while usage, session, event or grading-rule rows
-- exist unless the operator sets prep.rollback_loses_rows = '095' in the same session (snapshot first).

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = app, public;

DO $$
BEGIN
  IF NOT has_function_privilege('vault.create_secret(text, text, text, uuid)', 'EXECUTE')
     OR NOT has_table_privilege('vault.decrypted_secrets', 'SELECT') THEN
    RAISE EXCEPTION '095 must be run as postgres (it needs Vault rights). Nothing was changed.';
  END IF;
END $$;

-- ═══ Part 1: tables and ordinary functions, owned by prep_app_owner ══════════════════════════════════════════════════
SET LOCAL ROLE prep_app_owner;

CREATE TABLE course_ai_keys (
  course_offering_id      uuid PRIMARY KEY REFERENCES course_offerings(id) ON DELETE CASCADE,
  provider                text NOT NULL DEFAULT 'gemini' CHECK (provider IN ('gemini')),
  last4                   text NOT NULL CHECK (length(last4) = 4),
  person_month_cap_usd    numeric(8,2) NOT NULL DEFAULT 1.00  CHECK (person_month_cap_usd   >= 0),
  offering_month_cap_usd  numeric(8,2) NOT NULL DEFAULT 30.00 CHECK (offering_month_cap_usd >= 0),
  offering_day_cap_usd    numeric(8,2)          DEFAULT 5.00  CHECK (offering_day_cap_usd   >= 0),   -- NULL: no day cap
  set_by                  uuid NOT NULL,
  set_at                  timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE course_ai_keys IS
  'One AI key per course offering. The key itself is in Vault, under the name prep-course-ai-key-<offering uuid>; '
  'this row holds the last 4 characters and the caps in USD. Migration 095.';

CREATE TABLE course_ai_key_events (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  course_offering_id  uuid NOT NULL,                  -- no foreign key: the log outlives the offering
  event               text NOT NULL CHECK (event IN ('key_set', 'key_replaced', 'key_removed', 'caps_set', 'grading_set')),
  last4               text,
  detail              jsonb,
  actor               uuid NOT NULL,
  at                  timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE course_ai_key_events IS
  'Append-only: who set, replaced or removed a course AI key, or changed its caps or the tutor grading rule. Last 4 '
  'characters only. Migration 095.';

CREATE TABLE tutor_bundles (
  activity_slug   text PRIMARY KEY,
  lesson          text NOT NULL,
  bundle_sha256   text NOT NULL CHECK (bundle_sha256 ~ '^[0-9a-f]{64}$'),
  bundle          jsonb NOT NULL,
  uploaded_at     timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE tutor_bundles IS
  'The lesson bundle (tutor rules and lesson text) behind each server-held tutor slug. Service role only: the '
  'repository is public, so bundles are uploaded by script and never committed. Migration 095.';

CREATE TABLE tutor_caches (
  course_offering_id  uuid NOT NULL REFERENCES course_offerings(id) ON DELETE CASCADE,
  bundle_sha256       text NOT NULL,
  model               text NOT NULL,
  cache_name          text NOT NULL,
  expire_time         timestamptz NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  is_dead             boolean NOT NULL DEFAULT false,
  PRIMARY KEY (course_offering_id, bundle_sha256, model)
);
COMMENT ON TABLE tutor_caches IS
  'Google explicit-cache name for one offering (one key), bundle and model. A cache belongs to the key that made it. '
  'Migration 095.';

CREATE TABLE tutor_sessions (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_offering_id    uuid NOT NULL REFERENCES course_offerings(id) ON DELETE CASCADE,
  assignment_offering_id uuid REFERENCES assignment_offerings(id) ON DELETE SET NULL,
  activity_slug         text NOT NULL,
  auth_user_id          uuid NOT NULL,
  caller_role           text NOT NULL CHECK (caller_role IN ('student', 'staff')),
  student_id            bigint,
  bundle_sha256         text NOT NULL,
  model                 text NOT NULL,
  identity_name         text NOT NULL,
  local_time            text NOT NULL,
  started_at            timestamptz NOT NULL DEFAULT now(),
  last_turn_at          timestamptz NOT NULL DEFAULT now(),
  busy_until            timestamptz,               -- a turn in flight holds the session; a second send is refused
  active_sec            numeric(10,1) NOT NULL DEFAULT 0 CHECK (active_sec >= 0),
  tutor_turns           integer NOT NULL DEFAULT 0,
  turns                 jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(turns) = 'array'),
  flags                 jsonb NOT NULL DEFAULT '{}'::jsonb,
  status                text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reported', 'closed')),
  report_markdown       text,
  payload               jsonb,
  reported_at           timestamptz
);
CREATE UNIQUE INDEX tutor_sessions_one_open
  ON tutor_sessions (auth_user_id, course_offering_id, activity_slug) WHERE status = 'open';
CREATE INDEX tutor_sessions_offering ON tutor_sessions (course_offering_id, started_at);
COMMENT ON TABLE tutor_sessions IS
  'A server-held tutor conversation and the report it ended with. Cadet text with an identity: the same class of '
  'data as a submitted report. Service role only. Migration 095.';

CREATE TABLE course_ai_usage (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at                  timestamptz NOT NULL DEFAULT now(),
  course_offering_id  uuid NOT NULL REFERENCES course_offerings(id) ON DELETE CASCADE,
  auth_user_id        uuid,                       -- NULL for a cost charged to the offering only
  session_id          uuid,
  activity_slug       text,
  kind                text NOT NULL CHECK (kind IN ('turn', 'repair', 'cache_create')),
  charged_to          text NOT NULL CHECK (charged_to IN ('person', 'offering')),
  model               text NOT NULL,
  model_version       text,
  http_status         integer NOT NULL,
  prompt_tokens       integer,                    -- NULL when Google did not report it; never read as 0
  cached_tokens       integer,
  output_tokens       integer,
  thoughts_tokens     integer,
  cache_ttl_sec       integer,                    -- cache_create rows: the storage time paid for
  est_cost_usd        numeric(12,6) NOT NULL CHECK (est_cost_usd >= 0)
);
CREATE INDEX course_ai_usage_offering_at ON course_ai_usage (course_offering_id, at);
CREATE INDEX course_ai_usage_person_at   ON course_ai_usage (course_offering_id, auth_user_id, at);
COMMENT ON TABLE course_ai_usage IS
  'One row per paid AI call made with a course key: tokens and an estimated cost. No conversation text. Migration 095.';

-- Nobody reads or writes these through the API except as granted below.
REVOKE ALL ON course_ai_keys, course_ai_key_events, tutor_bundles, tutor_caches, tutor_sessions, course_ai_usage
  FROM PUBLIC, anon, authenticated, service_role, prep_app_dml, prep_app_read;

ALTER TABLE course_ai_keys        ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_ai_key_events  ENABLE ROW LEVEL SECURITY;
ALTER TABLE tutor_bundles         ENABLE ROW LEVEL SECURITY;
ALTER TABLE tutor_caches          ENABLE ROW LEVEL SECURITY;
ALTER TABLE tutor_sessions        ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_ai_usage       ENABLE ROW LEVEL SECURITY;

-- The edge function (service_role bypasses RLS; these are the table rights it needs).
GRANT SELECT                         ON course_ai_keys  TO service_role;
GRANT SELECT                         ON tutor_bundles   TO service_role;
GRANT SELECT, INSERT, UPDATE         ON tutor_caches    TO service_role;
GRANT SELECT, INSERT, UPDATE         ON tutor_sessions  TO service_role;
GRANT INSERT                         ON course_ai_usage TO service_role;

-- A director of the offering (or an administrator) may read its usage rows and its key events.
GRANT SELECT ON course_ai_usage, course_ai_key_events TO authenticated;
CREATE POLICY course_ai_usage_director_read ON course_ai_usage
  FOR SELECT TO authenticated USING (course_offering_id IN (SELECT director_offerings()));
CREATE POLICY course_ai_key_events_director_read ON course_ai_key_events
  FOR SELECT TO authenticated USING (course_offering_id IN (SELECT director_offerings()));

-- The read-only audit role sees everything except the transcripts and the bundles.
GRANT SELECT ON course_ai_keys, course_ai_key_events, course_ai_usage, tutor_caches TO prep_app_read;

-- ─── The class's tutor grading rule ──────────────────────────────────────────────────────────────────────────────────
ALTER TABLE course_offering_settings
  ADD COLUMN tutor_reading_points      numeric(6,2),
  ADD COLUMN tutor_reading_floor       smallint,
  ADD COLUMN tutor_interaction_points  numeric(6,2),
  ADD COLUMN tutor_interaction_floor   smallint,
  ADD CONSTRAINT course_offering_settings_tutor_rule_ck CHECK (
    (tutor_reading_points IS NULL AND tutor_reading_floor IS NULL
     AND tutor_interaction_points IS NULL AND tutor_interaction_floor IS NULL)
    OR (tutor_reading_points IS NOT NULL AND tutor_reading_floor IS NOT NULL
        AND tutor_interaction_points IS NOT NULL AND tutor_interaction_floor IS NOT NULL
        AND tutor_reading_points BETWEEN 0 AND 100 AND tutor_interaction_points BETWEEN 0 AND 100
        AND tutor_reading_floor BETWEEN 0 AND 5 AND tutor_interaction_floor BETWEEN 0 AND 5
        AND tutor_reading_points + tutor_interaction_points > 0));
COMMENT ON COLUMN course_offering_settings.tutor_reading_points IS
  'Tutor grading rule (095), with tutor_reading_floor, tutor_interaction_points, tutor_interaction_floor: a report '
  'carrying reading_effort and interaction_effort earns each part''s points when its level reaches the floor, else 0. '
  'All four or none. None: the 019 effort curve.';

-- Estimated spend so far. Months and days are UTC.
CREATE FUNCTION course_ai_spend(p_offering uuid, p_auth_user uuid)
RETURNS TABLE (person_month numeric, offering_month numeric, offering_day numeric)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, pg_temp SET timezone = 'UTC' AS $$
  SELECT
    coalesce(sum(u.est_cost_usd) FILTER (WHERE u.auth_user_id = p_auth_user AND u.charged_to = 'person'
                                           AND u.at >= date_trunc('month', now())), 0),
    coalesce(sum(u.est_cost_usd) FILTER (WHERE u.at >= date_trunc('month', now())), 0),
    coalesce(sum(u.est_cost_usd) FILTER (WHERE u.at >= date_trunc('day', now())), 0)
  FROM course_ai_usage u
  WHERE u.course_offering_id = p_offering AND u.at >= date_trunc('month', now()) - interval '1 day';
$$;
REVOKE ALL ON FUNCTION course_ai_spend(uuid, uuid) FROM PUBLIC, anon, authenticated, prep_app_dml, prep_app_read;
GRANT EXECUTE ON FUNCTION course_ai_spend(uuid, uuid) TO service_role;

-- Status for the faculty page: any staff member of the offering, or an administrator. Never the key or its secret id.
CREATE FUNCTION course_ai_key_status(p_offering uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, pg_temp SET timezone = 'UTC' AS $$
DECLARE
  v_uid uuid := current_uid();
  k     course_ai_keys%ROWTYPE;
  s     record;
  g     course_offering_settings%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT (is_admin() OR EXISTS (
       SELECT 1 FROM staff_assignments sa WHERE sa.course_offering_id = p_offering AND sa.instructor_id = v_uid)) THEN
    RAISE EXCEPTION 'only staff of this course may see its AI key status' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO k FROM course_ai_keys WHERE course_offering_id = p_offering;
  SELECT * INTO s FROM course_ai_spend(p_offering, v_uid);
  SELECT * INTO g FROM course_offering_settings WHERE course_offering_id = p_offering;
  RETURN jsonb_build_object(
    'present', k.course_offering_id IS NOT NULL,
    'provider', k.provider,
    'last4', k.last4,
    'person_month_cap_usd', k.person_month_cap_usd,
    'offering_month_cap_usd', k.offering_month_cap_usd,
    'offering_day_cap_usd', k.offering_day_cap_usd,
    'set_at', k.set_at,
    'updated_at', k.updated_at,
    'offering_month_usd', round(s.offering_month, 4),
    'offering_day_usd', round(s.offering_day, 4),
    'tutor_rule', CASE WHEN g.tutor_reading_points IS NULL THEN NULL ELSE jsonb_build_object(
        'reading_points', g.tutor_reading_points, 'reading_floor', g.tutor_reading_floor,
        'interaction_points', g.tutor_interaction_points, 'interaction_floor', g.tutor_interaction_floor) END,
    'may_manage', p_offering IN (SELECT director_offerings()));
END; $$;
REVOKE ALL ON FUNCTION course_ai_key_status(uuid) FROM PUBLIC, anon, service_role, prep_app_dml, prep_app_read;
GRANT EXECUTE ON FUNCTION course_ai_key_status(uuid) TO authenticated;

CREATE FUNCTION set_course_ai_caps(p_offering uuid, p_person_month numeric, p_offering_month numeric,
                                   p_offering_day numeric) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
DECLARE
  v_uid uuid := current_uid();
BEGIN
  IF v_uid IS NULL OR p_offering IS NULL OR p_offering NOT IN (SELECT director_offerings()) THEN
    RAISE EXCEPTION 'only a director of this course may change its AI caps' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_person_month IS NULL OR p_offering_month IS NULL
     OR p_person_month < 0 OR p_offering_month < 0 OR coalesce(p_offering_day, 0) < 0
     OR p_person_month > 1000 OR p_offering_month > 10000 OR coalesce(p_offering_day, 0) > 10000 THEN
    RAISE EXCEPTION 'caps are dollar amounts from 0 to 10000 (the per-person cap at most 1000)'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  UPDATE course_ai_keys
     SET person_month_cap_usd = p_person_month, offering_month_cap_usd = p_offering_month,
         offering_day_cap_usd = p_offering_day, updated_at = now()
   WHERE course_offering_id = p_offering;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'this course has no AI key yet; add the key first' USING ERRCODE = 'no_data_found';
  END IF;
  INSERT INTO course_ai_key_events (course_offering_id, event, detail, actor)
  VALUES (p_offering, 'caps_set', jsonb_build_object('person_month', p_person_month,
            'offering_month', p_offering_month, 'offering_day', p_offering_day), v_uid);
  RETURN course_ai_key_status(p_offering);
END; $$;
REVOKE ALL ON FUNCTION set_course_ai_caps(uuid, numeric, numeric, numeric)
  FROM PUBLIC, anon, service_role, prep_app_dml, prep_app_read;
GRANT EXECUTE ON FUNCTION set_course_ai_caps(uuid, numeric, numeric, numeric) TO authenticated;

-- The proxy's gate. Takes the auth user the edge function verified from the caller's token.
CREATE FUNCTION course_ai_gate(p_auth_user uuid, p_slug text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, pg_temp SET timezone = 'UTC' AS $$
DECLARE
  v_student   bigint;
  v_sname     text;
  v_iname     text;
  v_admin     boolean;
  v_opens     timestamptz;
  r           record;
  v_member    boolean := false;
  k           course_ai_keys%ROWTYPE;
  s           record;
BEGIN
  IF p_auth_user IS NULL OR p_slug IS NULL THEN
    RETURN jsonb_build_object('status', 'not_signed_in');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM tutor_bundles b WHERE b.activity_slug = p_slug) THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  SELECT st.student_id, st.name INTO v_student, v_sname FROM students st WHERE st.auth_user_id = p_auth_user;
  SELECT i.name, i.is_global_admin INTO v_iname, v_admin FROM instructors i WHERE i.id = p_auth_user;
  v_admin := coalesce(v_admin, false);

  -- Every offering that delivers this slug. Staff (or an administrator) first, then an active enrollment in a
  -- released, published, visible item. The first one that has a key wins.
  FOR r IN
    SELECT ao.course_offering_id, ao.id AS ao_id, ao.is_published, oa.is_visible,
           v_admin OR EXISTS (SELECT 1 FROM staff_assignments sa
                    WHERE sa.course_offering_id = ao.course_offering_id AND sa.instructor_id = p_auth_user) AS is_staff,
           (SELECT e.section_id FROM enrollments e JOIN sections sc ON sc.id = e.section_id
             WHERE e.student_id = v_student AND sc.course_offering_id = ao.course_offering_id AND e.status = 'active'
             ORDER BY e.enrolled_at DESC LIMIT 1) AS section_id
      FROM activities a
      JOIN offering_activities oa ON oa.activity_id = a.id
      JOIN assignment_offerings ao ON ao.id = oa.assignment_offering_id
     WHERE a.slug = p_slug
     ORDER BY ao.created_at
  LOOP
    IF NOT r.is_staff THEN
      IF r.section_id IS NULL OR NOT r.is_published OR NOT r.is_visible THEN
        CONTINUE;
      END IF;
      -- _release_core, not release_at: release_at checks its caller, and under service_role there is none.
      v_opens := _release_core(r.ao_id, r.section_id);
      IF v_opens IS NOT NULL AND now() < v_opens THEN
        CONTINUE;
      END IF;
    END IF;
    v_member := true;
    SELECT * INTO k FROM course_ai_keys WHERE course_offering_id = r.course_offering_id;
    IF k.course_offering_id IS NULL THEN
      CONTINUE;
    END IF;
    SELECT * INTO s FROM course_ai_spend(r.course_offering_id, p_auth_user);
    RETURN jsonb_build_object(
      'status', 'ok',
      'course_offering_id', r.course_offering_id,
      'assignment_offering_id', r.ao_id,
      'role', CASE WHEN r.is_staff THEN 'staff' ELSE 'student' END,
      'student_id', CASE WHEN r.is_staff THEN NULL ELSE v_student END,
      'name', CASE WHEN r.is_staff THEN coalesce(v_iname, v_sname) ELSE v_sname END,
      'provider', k.provider,
      'person_month_cap_usd', k.person_month_cap_usd,
      'offering_month_cap_usd', k.offering_month_cap_usd,
      'offering_day_cap_usd', k.offering_day_cap_usd,
      'person_month_usd', s.person_month,
      'offering_month_usd', s.offering_month,
      'offering_day_usd', s.offering_day);
  END LOOP;
  RETURN jsonb_build_object('status', CASE WHEN v_member THEN 'no_key' ELSE 'not_member' END);
END; $$;
REVOKE ALL ON FUNCTION course_ai_gate(uuid, text) FROM PUBLIC, anon, authenticated, prep_app_dml, prep_app_read;
GRANT EXECUTE ON FUNCTION course_ai_gate(uuid, text) TO service_role;

-- ONE PART OF THE RULE, AND NOTHING ELSE. All or nothing: the level reaches the floor, or the part earns 0. Change the
-- shape of a part (partial credit, a second step) here and only here, and in its display copies.
CREATE FUNCTION tutor_category_points(p_level integer, p_floor integer, p_points numeric) RETURNS numeric
  LANGUAGE sql IMMUTABLE SET search_path = app, pg_temp AS $$
  SELECT (CASE WHEN p_level IS NOT NULL AND p_floor IS NOT NULL AND p_level >= p_floor THEN coalesce(p_points, 0)
               ELSE 0 END)::numeric;
$$;
COMMENT ON FUNCTION tutor_category_points(integer, integer, numeric) IS
  'One part of the tutor grading rule: points when level >= floor, else 0. All or nothing. Display copies: '
  'categoryPoints() in site/js/schema.js, category_points() in supabase/admin/interaction_reports.py and '
  'supabase/admin/lesson_aggregate.py. Migration 095.';
REVOKE ALL ON FUNCTION tutor_category_points(integer, integer, numeric) FROM PUBLIC, anon, prep_app_dml, prep_app_read;
GRANT EXECUTE ON FUNCTION tutor_category_points(integer, integer, numeric) TO authenticated, service_role;

-- The 019 curve, plus the rule. SECURITY DEFINER (new in 095): it reads course_offering_settings, which only staff
-- may read, and it must work the same under every writer (the auto-grade trigger, an instructor, a script).
CREATE OR REPLACE FUNCTION grades_points_from_effort() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
DECLARE
  g     record;
  v_re  integer;
  v_ie  integer;
BEGIN
  -- No effort on this row => it is not effort-graded => points_earned is somebody else's to set. Unchanged from 014.
  IF NEW.effort IS NULL THEN
    RETURN NEW;
  END IF;

  -- 095: the class's two-part rule, only when this report carries BOTH levels as one digit 0-5 (a JSON number).
  IF jsonb_typeof(NEW.diagnostic->'reading_effort') = 'number' AND (NEW.diagnostic->>'reading_effort') ~ '^[0-5]$'
     AND jsonb_typeof(NEW.diagnostic->'interaction_effort') = 'number'
     AND (NEW.diagnostic->>'interaction_effort') ~ '^[0-5]$' THEN
    -- These points depend on the class rule, which a director may change later. An update that leaves the effort, the
    -- payload and the total alone (publishing, finalizing) keeps the points the row already has, so a rule change
    -- never moves a grade that was given before it (correctness review, 2026-12-09). The 019 curve needs no such
    -- guard: it depends on the row alone.
    IF TG_OP = 'UPDATE' AND OLD.points_earned IS NOT NULL AND OLD.effort IS NOT DISTINCT FROM NEW.effort
       AND OLD.diagnostic IS NOT DISTINCT FROM NEW.diagnostic
       AND OLD.points_possible IS NOT DISTINCT FROM NEW.points_possible THEN
      NEW.points_earned := OLD.points_earned;
      RETURN NEW;
    END IF;
    SELECT cos.tutor_reading_points AS rp, cos.tutor_reading_floor AS rf,
           cos.tutor_interaction_points AS ip, cos.tutor_interaction_floor AS i_f
      INTO g
      FROM assignment_offerings ao
      JOIN course_offering_settings cos ON cos.course_offering_id = ao.course_offering_id
     WHERE ao.id = NEW.assignment_offering_id;
    IF g.rp IS NOT NULL THEN
      v_re := (NEW.diagnostic->>'reading_effort')::integer;
      v_ie := (NEW.diagnostic->>'interaction_effort')::integer;
      IF (NEW.diagnostic #>> '{reading_reflection,meaningful}') = 'false' THEN
        v_re := LEAST(v_re, 2);                       -- the contract §5.2 cap, on the reading part
      END IF;
      NEW.points_earned := LEAST(NEW.points_possible,
        tutor_category_points(v_re, g.rf, g.rp) + tutor_category_points(v_ie, g.i_f, g.ip));
      RETURN NEW;
    END IF;
  END IF;

  -- The 019 curve, unchanged.
  NEW.points_earned := CASE
    WHEN NEW.effort >= 3 THEN NEW.points_possible
    WHEN NEW.effort >= 1 THEN LEAST(1::numeric, NEW.points_possible)
    ELSE 0
  END;
  RETURN NEW;
END; $$;
COMMENT ON FUNCTION grades_points_from_effort() IS
  'effort -> points. A row whose diagnostic has reading_effort and interaction_effort (0-5), in a class with a tutor '
  'grading rule (course_offering_settings, 095): the two-part rule, clamped to points_possible. Every other row: the '
  '019 curve (3-5 -> points_possible, 1-2 -> one point, 0 -> zero). A two-level row keeps its points on an update that '
  'changes none of effort, diagnostic and points_possible, so a later rule change does not move it. Never write '
  'points_earned directly on a row that carries an effort; this overwrites it. Display copies must agree: see 019 and 095.';
REVOKE ALL ON FUNCTION grades_points_from_effort() FROM PUBLIC, anon, authenticated, service_role, prep_app_dml, prep_app_read;

CREATE FUNCTION set_tutor_grading(p_offering uuid, p_reading_points numeric, p_reading_floor integer,
                                  p_interaction_points numeric, p_interaction_floor integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
DECLARE
  v_uid      uuid := current_uid();
  v_clear    boolean := p_reading_points IS NULL AND p_reading_floor IS NULL
                        AND p_interaction_points IS NULL AND p_interaction_floor IS NULL;
  v_total    numeric;
  v_updated  jsonb := '[]'::jsonb;
  v_skipped  jsonb := '[]'::jsonb;
  r          record;
BEGIN
  IF v_uid IS NULL OR p_offering IS NULL OR p_offering NOT IN (SELECT director_offerings()) THEN
    RAISE EXCEPTION 'only a director of this course may change its tutor grading' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT v_clear AND (p_reading_points IS NULL OR p_reading_floor IS NULL OR p_interaction_points IS NULL
       OR p_interaction_floor IS NULL OR p_reading_points < 0 OR p_reading_points > 100
       OR p_interaction_points < 0 OR p_interaction_points > 100 OR p_reading_floor NOT BETWEEN 0 AND 5
       OR p_interaction_floor NOT BETWEEN 0 AND 5 OR p_reading_points + p_interaction_points <= 0) THEN
    RAISE EXCEPTION 'give all four values: points from 0 to 100 (not both 0) and floors from 0 to 5'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  INSERT INTO course_offering_settings (course_offering_id, tutor_reading_points, tutor_reading_floor,
                                        tutor_interaction_points, tutor_interaction_floor)
  VALUES (p_offering, p_reading_points, p_reading_floor, p_interaction_points, p_interaction_floor)
  ON CONFLICT (course_offering_id) DO UPDATE
     SET tutor_reading_points = EXCLUDED.tutor_reading_points, tutor_reading_floor = EXCLUDED.tutor_reading_floor,
         tutor_interaction_points = EXCLUDED.tutor_interaction_points,
         tutor_interaction_floor = EXCLUDED.tutor_interaction_floor;

  -- points_possible follows the rule on the class's server-held tutor assignments, but never under a grade that
  -- already exists: those are listed, not changed. Clearing the rule changes no points_possible.
  IF NOT v_clear THEN
    v_total := p_reading_points + p_interaction_points;
    FOR r IN
      SELECT DISTINCT ao.id, ao.points_possible,
             EXISTS (SELECT 1 FROM grades gr WHERE gr.assignment_offering_id = ao.id) AS graded
        FROM assignment_offerings ao
        JOIN offering_activities oa ON oa.assignment_offering_id = ao.id
        JOIN activities a ON a.id = oa.activity_id
        JOIN tutor_bundles b ON b.activity_slug = a.slug
       WHERE ao.course_offering_id = p_offering AND oa.grading_role = 'graded' AND a.modality = 'interactive'
    LOOP
      IF r.points_possible = v_total THEN
        CONTINUE;
      ELSIF r.graded THEN
        v_skipped := v_skipped || jsonb_build_array(r.id);
      ELSE
        UPDATE assignment_offerings SET points_possible = v_total WHERE id = r.id;
        v_updated := v_updated || jsonb_build_array(r.id);
      END IF;
    END LOOP;
  END IF;

  INSERT INTO course_ai_key_events (course_offering_id, event, detail, actor)
  VALUES (p_offering, 'grading_set', jsonb_build_object('reading_points', p_reading_points,
            'reading_floor', p_reading_floor, 'interaction_points', p_interaction_points,
            'interaction_floor', p_interaction_floor, 'points_possible_set', v_updated,
            'left_alone_has_grades', v_skipped), v_uid);
  RETURN jsonb_build_object('status', course_ai_key_status(p_offering), 'points_possible_set', v_updated,
                            'left_alone_has_grades', v_skipped);
END; $$;
COMMENT ON FUNCTION set_tutor_grading(uuid, numeric, integer, numeric, integer) IS
  'A director of the offering (or an administrator): set or clear the class''s tutor grading rule, and set '
  'points_possible on its server-held tutor assignments that have no grade yet. Migration 095.';
REVOKE ALL ON FUNCTION set_tutor_grading(uuid, numeric, integer, numeric, integer)
  FROM PUBLIC, anon, service_role, prep_app_dml, prep_app_read;
GRANT EXECUTE ON FUNCTION set_tutor_grading(uuid, numeric, integer, numeric, integer) TO authenticated;

-- ─── The server's report, not the URL's ──────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION tutor_server_report() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
DECLARE
  v_slug       text;
  v_auth       uuid;
  v_offering   uuid;
  v_transport  jsonb;
  t            record;
BEGIN
  SELECT a.slug INTO v_slug FROM activities a WHERE a.id = NEW.activity_id;
  IF v_slug IS NULL OR NOT EXISTS (SELECT 1 FROM tutor_bundles b WHERE b.activity_slug = v_slug) THEN
    RETURN NEW;                                       -- not a server-held tutor: untouched
  END IF;
  SELECT st.auth_user_id, sc.course_offering_id INTO v_auth, v_offering
    FROM submissions su
    JOIN enrollments e ON e.id = su.enrollment_id
    JOIN students st ON st.student_id = e.student_id
    JOIN sections sc ON sc.id = e.section_id
   WHERE su.id = NEW.submission_id;
  v_transport := CASE WHEN jsonb_typeof(NEW.content) = 'object' THEN NEW.content->'transport' END;

  SELECT ts.report_markdown, ts.payload INTO t
    FROM tutor_sessions ts
   WHERE ts.auth_user_id = v_auth AND ts.course_offering_id = v_offering AND ts.activity_slug = v_slug
     AND ts.status = 'reported' AND ts.payload IS NOT NULL
   ORDER BY ts.reported_at DESC NULLS LAST
   LIMIT 1;
  IF t.payload IS NULL THEN
    -- No report the server parsed for this cadet: keep what was sent, but nothing in it can be graded.
    IF jsonb_typeof(NEW.content) = 'object' THEN
      NEW.content := (NEW.content - 'effort' - 'reading_effort' - 'interaction_effort')
                     || jsonb_build_object('server_report', 'missing');
    END IF;
    RETURN NEW;
  END IF;
  NEW.content := t.payload || CASE WHEN v_transport IS NULL OR v_transport = 'null'::jsonb THEN '{}'::jsonb
                                   ELSE jsonb_build_object('transport', v_transport) END;
  NEW.report_markdown := t.report_markdown;
  RETURN NEW;
END; $$;
COMMENT ON FUNCTION tutor_server_report() IS
  'For a server-held tutor slug (tutor_bundles), saves the report and payload the server parsed (tutor_sessions) in '
  'place of the URL-hash copy, keeping the transport marker. No reported session: the effort fields are removed, so '
  'nothing is graded. Migration 095.';
REVOKE ALL ON FUNCTION tutor_server_report() FROM PUBLIC, anon, authenticated, service_role, prep_app_dml, prep_app_read;
-- On EVERY insert and update, not only when content changes: a row saved under another activity and then moved to the
-- tutor activity (UPDATE ... SET activity_id) would otherwise keep the URL copy (security review, 2026-12-09).
CREATE TRIGGER submission_activities_tutor_server_report
  BEFORE INSERT OR UPDATE ON submission_activities
  FOR EACH ROW EXECUTE FUNCTION tutor_server_report();

RESET ROLE;

-- ═══ Part 2: Vault, owned by postgres. Touches only vault and pg_catalog, never schema app. ═════════════════════════
-- The secret's name is the only link from an offering to its key. Vault keeps names unique.

CREATE FUNCTION app._course_ai_vault_put(p_offering uuid, p_key text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_name text := 'prep-course-ai-key-' || p_offering::text;
  v_sid  uuid;
BEGIN
  IF p_offering IS NULL OR p_key IS NULL THEN
    RAISE EXCEPTION 'no offering or no key';
  END IF;
  SELECT s.id INTO v_sid FROM vault.secrets s WHERE s.name = v_name FOR UPDATE;
  IF v_sid IS NULL THEN
    PERFORM vault.create_secret(p_key, v_name, 'PREP course AI key (gemini) for course offering ' || p_offering::text);
  ELSE
    PERFORM vault.update_secret(v_sid, p_key);
  END IF;
END; $$;

CREATE FUNCTION app._course_ai_vault_drop(p_offering uuid) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  DELETE FROM vault.secrets s WHERE s.name = 'prep-course-ai-key-' || p_offering::text;
$$;

CREATE FUNCTION app.course_ai_key_value(p_offering uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT ds.decrypted_secret FROM vault.decrypted_secrets ds WHERE ds.name = 'prep-course-ai-key-' || p_offering::text;
$$;
COMMENT ON FUNCTION app.course_ai_key_value(uuid) IS
  'The decrypted course AI key, for the gemini-course-proxy edge function only (EXECUTE: service_role). Owned by '
  'postgres. Migration 095.';

REVOKE ALL ON FUNCTION app._course_ai_vault_put(uuid, text) FROM PUBLIC, anon, authenticated, service_role, prep_app_dml,
  prep_app_read;
REVOKE ALL ON FUNCTION app._course_ai_vault_drop(uuid) FROM PUBLIC, anon, authenticated, service_role, prep_app_dml,
  prep_app_read;
REVOKE ALL ON FUNCTION app.course_ai_key_value(uuid) FROM PUBLIC, anon, authenticated, prep_app_owner, prep_app_dml,
  prep_app_read;
GRANT EXECUTE ON FUNCTION app._course_ai_vault_put(uuid, text) TO prep_app_owner;   -- for the Part 3 wrappers only
GRANT EXECUTE ON FUNCTION app._course_ai_vault_drop(uuid)      TO prep_app_owner;
GRANT EXECUTE ON FUNCTION app.course_ai_key_value(uuid)        TO service_role;

-- ═══ Part 3: the checked wrappers, owned by prep_app_owner ═══════════════════════════════════════════════════════════
SET LOCAL ROLE prep_app_owner;

CREATE FUNCTION set_course_ai_key(p_offering uuid, p_key text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
DECLARE
  v_uid   uuid := current_uid();
  v_key   text := btrim(coalesce(p_key, ''));
  v_old   course_ai_keys%ROWTYPE;
  v_last4 text;
BEGIN
  IF v_uid IS NULL OR p_offering IS NULL OR p_offering NOT IN (SELECT director_offerings()) THEN
    RAISE EXCEPTION 'only a director of this course may set its AI key' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Shape only. Never repeat the text in a message.
  IF v_key !~ '^[A-Za-z0-9._-]{30,200}$' THEN
    RAISE EXCEPTION 'that does not look like an API key (30 to 200 letters, digits, dots, dashes or underscores)'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_last4 := right(v_key, 4);

  SELECT * INTO v_old FROM course_ai_keys WHERE course_offering_id = p_offering FOR UPDATE;
  PERFORM _course_ai_vault_put(p_offering, v_key);
  IF v_old.course_offering_id IS NULL THEN
    INSERT INTO course_ai_keys (course_offering_id, provider, last4, set_by) VALUES (p_offering, 'gemini', v_last4, v_uid);
    INSERT INTO course_ai_key_events (course_offering_id, event, last4, actor) VALUES (p_offering, 'key_set', v_last4, v_uid);
  ELSE
    UPDATE course_ai_keys SET last4 = v_last4, set_by = v_uid, set_at = now(), updated_at = now()
     WHERE course_offering_id = p_offering;
    -- A cache belongs to the key that made it.
    UPDATE tutor_caches SET is_dead = true WHERE course_offering_id = p_offering;
    INSERT INTO course_ai_key_events (course_offering_id, event, last4, detail, actor)
    VALUES (p_offering, 'key_replaced', v_last4, jsonb_build_object('previous_last4', v_old.last4), v_uid);
  END IF;
  RETURN course_ai_key_status(p_offering);
END; $$;
COMMENT ON FUNCTION set_course_ai_key(uuid, text) IS
  'A director of the offering (or an administrator): add or replace its AI key. The key goes into Vault through '
  '_course_ai_vault_put (owned by postgres); only the last 4 characters are kept or returned. Migration 095.';
REVOKE ALL ON FUNCTION set_course_ai_key(uuid, text) FROM PUBLIC, anon, service_role, prep_app_dml, prep_app_read;
GRANT EXECUTE ON FUNCTION set_course_ai_key(uuid, text) TO authenticated;

CREATE FUNCTION remove_course_ai_key(p_offering uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
DECLARE
  v_uid uuid := current_uid();
  v_old course_ai_keys%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR p_offering IS NULL OR p_offering NOT IN (SELECT director_offerings()) THEN
    RAISE EXCEPTION 'only a director of this course may remove its AI key' USING ERRCODE = 'insufficient_privilege';
  END IF;
  DELETE FROM course_ai_keys WHERE course_offering_id = p_offering RETURNING * INTO v_old;
  PERFORM _course_ai_vault_drop(p_offering);
  IF v_old.course_offering_id IS NOT NULL THEN
    UPDATE tutor_caches SET is_dead = true WHERE course_offering_id = p_offering;
    INSERT INTO course_ai_key_events (course_offering_id, event, last4, actor)
    VALUES (p_offering, 'key_removed', v_old.last4, v_uid);
  END IF;
  RETURN course_ai_key_status(p_offering);
END; $$;
COMMENT ON FUNCTION remove_course_ai_key(uuid) IS
  'A director of the offering (or an administrator): delete its AI key from Vault and from course_ai_keys. Migration 095.';
REVOKE ALL ON FUNCTION remove_course_ai_key(uuid) FROM PUBLIC, anon, service_role, prep_app_dml, prep_app_read;
GRANT EXECUTE ON FUNCTION remove_course_ai_key(uuid) TO authenticated;

-- A key row that goes away by any path (a cascade from a deleted offering included) takes its Vault secret with it, so
-- no key is left in Vault with nothing pointing at it (security review, 2026-12-09).
CREATE FUNCTION course_ai_keys_drop_secret() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
BEGIN
  PERFORM _course_ai_vault_drop(OLD.course_offering_id);
  RETURN OLD;
END; $$;
REVOKE ALL ON FUNCTION course_ai_keys_drop_secret() FROM PUBLIC, anon, authenticated, service_role, prep_app_dml,
  prep_app_read;
CREATE TRIGGER course_ai_keys_drop_secret AFTER DELETE ON course_ai_keys
  FOR EACH ROW EXECUTE FUNCTION course_ai_keys_drop_secret();

RESET ROLE;

COMMIT;

-- =====================================================================================================================
-- VERIFY (read-only; run after applying)
-- =====================================================================================================================
--   -- who owns what: the three Vault functions are postgres's; every table and the rest are prep_app_owner's
--   SELECT c.relname, pg_get_userbyid(c.relowner) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
--    WHERE n.nspname = 'app' AND c.relname IN ('course_ai_keys','course_ai_key_events',
--          'course_ai_usage','tutor_bundles','tutor_caches','tutor_sessions') ORDER BY 1;
--
--   -- no postgres-owned function in schema app names anything in schema app (the owner of a schema may swap it)
--   SELECT p.proname AS must_be_none FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--    WHERE n.nspname = 'app' AND pg_get_userbyid(p.proowner) = 'postgres' AND p.prosrc ~* '\mapp\.';
--   SELECT p.proname, pg_get_userbyid(p.proowner), p.prosecdef, p.proconfig FROM pg_proc p
--     JOIN pg_namespace n ON n.oid = p.pronamespace
--    WHERE n.nspname = 'app' AND (p.proname LIKE '%course_ai%' OR p.proname LIKE '%tutor%'
--          OR p.proname = 'grades_points_from_effort') ORDER BY 1;
--
--   -- nobody but service_role may read the key; nobody but prep_app_owner may call put/drop
--   SELECT r.rolname, has_function_privilege(r.rolname, 'app.course_ai_key_value(uuid)', 'EXECUTE') AS value,
--          has_function_privilege(r.rolname, 'app._course_ai_vault_put(uuid,text)', 'EXECUTE') AS put
--     FROM pg_roles r
--    WHERE r.rolname IN ('anon','authenticated','service_role','prep_app_owner','prep_app_dml','prep_app_read');
--
--   -- no stored effort grade moved: every one still agrees with the 019 curve (no class has a rule yet)
--   SELECT count(*) AS must_be_zero FROM app.grades
--    WHERE effort IS NOT NULL AND points_earned IS DISTINCT FROM
--          CASE WHEN effort >= 3 THEN points_possible WHEN effort >= 1 THEN LEAST(1::numeric, points_possible) ELSE 0 END;
--
--   -- the rule, without writing anything
--   SELECT lvl, app.tutor_category_points(lvl, 3, 1.00) FROM generate_series(0,5) lvl;
