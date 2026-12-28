-- 100_department_ai_key.sql
-- Run as `postgres`, NOT as `prep_app_owner` (it makes three Vault functions, as 095 did). Depends on 095 and 096.
--
-- ONE DEPARTMENT AI KEY, AND THE LIST OF CLASSES THAT MAY USE IT
--
-- Since 095 a class pays for its tutor with its own key. The course director asked (2026-12-18) for a department key:
-- site administrators hold it and say which classes may use it. The director of a listed class chooses the department
-- key or the class's own key. A class that is not listed sees only its own key, exactly as before.
--
-- WHAT IT ADDS
--   department_ai_key          one row at most: provider, the LAST 4 characters, a monthly limit over all classes. The
--                              key itself is in Vault, named prep-department-ai-key. Deleting the row deletes the secret.
--   course_ai_department       one row per listed class: in_use (the director's choice; false until they choose), and the
--                              class's limits on the department key. Only an administrator sets those: it is the
--                              department's money. No row: the class is not on the list.
--   department_ai_key_events   append-only: key set, replaced or removed; limit changes; a class listed, changed or taken
--                              off; a class's choice. Last 4 characters only.
--   course_ai_usage.key_source which key paid ('course' or 'department'). Existing rows are 'course', which is true.
--
--   For a site administrator:
--     department_ai_status()                         the key's last 4, the limit, the spend, and every class
--     set_department_ai_key(key), remove_department_ai_key(), set_department_ai_cap(month)
--     set_course_ai_department(offering, allowed, person_month, offering_month, offering_day)
--   For a director of the class (or an administrator):
--     set_course_ai_key_source(offering, 'department' | 'course')
--   For service_role only (the edge function gemini-course-proxy):
--     department_ai_key_value()                      the key itself. Owned by postgres.
--
-- WHAT IT CHANGES THAT ALREADY EXISTS (no grade and no work moves)
--   course_ai_spend      counts only what the class's OWN key paid, so the two budgets never mix.
--   course_ai_key_status says which key is in use, whether that key exists, and the department part for a listed class.
--   course_ai_gate       answers for the department key when the class chose it. Every turn asks it, so taking a class
--                        off the list, removing the key or reaching a limit stops the next turn.
--   set_course_ai_key    pasting the class's own key also chooses it.
--   Each is 095's body with only those parts changed; same signature, so owner and grants are unchanged.
--
-- TWO RULES WORTH KNOWING
--   * If the department key is removed while a class uses it, the class's tutor stops ("no AI key"). It does not fall
--     back to the class's own key, because that would spend the class's money without a choice.
--   * Taking a class OFF the list puts it back on its own key, if it has one.
--
-- ORDER WITH THE EDGE FUNCTION   Either order is safe. The new function with the old database gets no key_source and uses
-- the course's key. The old function with this database knows only the course's key, so a class that chose the department
-- key would be refused or billed to its own key: deploy the new function before any class is listed.
--
-- WHO OWNS WHAT   As in 095: the three Vault functions are postgres's and touch only Vault; everything else is
-- prep_app_owner's, which has no Vault rights.
--
-- Rollback: rollback/100_department_ai_key_ROLLBACK.sql, also as `postgres`.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = app, public;

DO $$
BEGIN
  IF NOT has_function_privilege('vault.create_secret(text, text, text, uuid)', 'EXECUTE')
     OR NOT has_table_privilege('vault.decrypted_secrets', 'SELECT') THEN
    RAISE EXCEPTION '100 must be run as postgres (it needs Vault rights). Nothing was changed.';
  END IF;
  IF to_regclass('app.course_ai_keys') IS NULL OR to_regprocedure('app.course_ai_gate(uuid, text)') IS NULL THEN
    RAISE EXCEPTION '100 needs 095 and 096 applied first. Nothing was changed.';
  END IF;
END $$;

-- ═══ Part 1: tables, owned by prep_app_owner ═════════════════════════════════════════════════════════════════════════
SET LOCAL ROLE prep_app_owner;

CREATE TABLE department_ai_key (
  id             boolean PRIMARY KEY DEFAULT true CHECK (id),            -- one row at most
  provider       text NOT NULL DEFAULT 'gemini' CHECK (provider IN ('gemini')),
  last4          text NOT NULL CHECK (length(last4) = 4),
  month_cap_usd  numeric(8,2) NOT NULL DEFAULT 100.00 CHECK (month_cap_usd >= 0),
  set_by         uuid NOT NULL,
  set_at         timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE department_ai_key IS
  'The department''s AI key: one row at most. The key itself is in Vault, under the name prep-department-ai-key; this row '
  'holds the last 4 characters and the monthly limit in USD over every class that uses it. Migration 100.';

CREATE TABLE course_ai_department (
  course_offering_id      uuid PRIMARY KEY REFERENCES course_offerings(id) ON DELETE CASCADE,
  in_use                  boolean NOT NULL DEFAULT false,
  person_month_cap_usd    numeric(8,2) NOT NULL DEFAULT 1.00  CHECK (person_month_cap_usd   >= 0),
  offering_month_cap_usd  numeric(8,2) NOT NULL DEFAULT 30.00 CHECK (offering_month_cap_usd >= 0),
  offering_day_cap_usd    numeric(8,2)          DEFAULT 5.00  CHECK (offering_day_cap_usd   >= 0),   -- NULL: no day limit
  allowed_by              uuid NOT NULL,
  allowed_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE course_ai_department IS
  'The classes that may use the department AI key, one row each. in_use is the class director''s choice. The limits apply '
  'to that class on the department key, and only an administrator sets them. Migration 100.';

CREATE TABLE department_ai_key_events (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event               text NOT NULL CHECK (event IN ('key_set', 'key_replaced', 'key_removed', 'cap_set', 'class_listed',
                        'class_limits_set', 'class_removed', 'class_chose_department', 'class_chose_own')),
  course_offering_id  uuid,                           -- no foreign key: the log outlives the offering
  last4               text,
  detail              jsonb,
  actor               uuid NOT NULL,
  at                  timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE department_ai_key_events IS
  'Append-only: who changed the department AI key, its limit or its list of classes, and each class''s choice of key. '
  'Last 4 characters only. Migration 100.';

ALTER TABLE course_ai_usage ADD COLUMN key_source text NOT NULL DEFAULT 'course'
  CONSTRAINT course_ai_usage_key_source_ck CHECK (key_source IN ('course', 'department'));
COMMENT ON COLUMN course_ai_usage.key_source IS 'Which key paid: the course''s own, or the department''s. Migration 100.';
CREATE INDEX course_ai_usage_department_at ON course_ai_usage (at) WHERE key_source = 'department';

REVOKE ALL ON department_ai_key, course_ai_department, department_ai_key_events
  FROM PUBLIC, anon, authenticated, service_role, prep_app_dml, prep_app_read;
ALTER TABLE department_ai_key         ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_ai_department      ENABLE ROW LEVEL SECURITY;
ALTER TABLE department_ai_key_events  ENABLE ROW LEVEL SECURITY;

-- A site administrator may read all three (System page). Nobody writes them except through the functions below.
GRANT SELECT ON department_ai_key, course_ai_department, department_ai_key_events TO authenticated;
CREATE POLICY department_ai_key_admin_read ON department_ai_key FOR SELECT TO authenticated USING (is_admin());
CREATE POLICY course_ai_department_admin_read ON course_ai_department FOR SELECT TO authenticated USING (is_admin());
CREATE POLICY department_ai_key_events_admin_read ON department_ai_key_events FOR SELECT TO authenticated USING (is_admin());
GRANT SELECT ON department_ai_key, course_ai_department, department_ai_key_events TO prep_app_read;

RESET ROLE;

-- ═══ Part 2: Vault, owned by postgres. Touches only vault and pg_catalog, never schema app (095's rule). ═════════════

CREATE FUNCTION app._department_ai_vault_put(p_key text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_sid uuid;
BEGIN
  IF p_key IS NULL THEN
    RAISE EXCEPTION 'no key';
  END IF;
  -- A plain read: postgres may not lock a Vault row (096).
  SELECT s.id INTO v_sid FROM vault.secrets s WHERE s.name = 'prep-department-ai-key';
  IF v_sid IS NULL THEN
    PERFORM vault.create_secret(p_key, 'prep-department-ai-key', 'PREP department AI key (gemini)');
  ELSE
    PERFORM vault.update_secret(v_sid, p_key);
  END IF;
END; $$;

CREATE FUNCTION app._department_ai_vault_drop() RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  DELETE FROM vault.secrets s WHERE s.name = 'prep-department-ai-key';
$$;

CREATE FUNCTION app.department_ai_key_value() RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT ds.decrypted_secret FROM vault.decrypted_secrets ds WHERE ds.name = 'prep-department-ai-key';
$$;
COMMENT ON FUNCTION app.department_ai_key_value() IS
  'The decrypted department AI key, for the gemini-course-proxy edge function only (EXECUTE: service_role). Owned by '
  'postgres. Migration 100.';

REVOKE ALL ON FUNCTION app._department_ai_vault_put(text) FROM PUBLIC, anon, authenticated, service_role, prep_app_dml,
  prep_app_read;
REVOKE ALL ON FUNCTION app._department_ai_vault_drop() FROM PUBLIC, anon, authenticated, service_role, prep_app_dml,
  prep_app_read;
REVOKE ALL ON FUNCTION app.department_ai_key_value() FROM PUBLIC, anon, authenticated, prep_app_owner, prep_app_dml,
  prep_app_read;
GRANT EXECUTE ON FUNCTION app._department_ai_vault_put(text) TO prep_app_owner;
GRANT EXECUTE ON FUNCTION app._department_ai_vault_drop()    TO prep_app_owner;
GRANT EXECUTE ON FUNCTION app.department_ai_key_value()      TO service_role;

-- ═══ Part 3: the checked functions, owned by prep_app_owner ══════════════════════════════════════════════════════════
SET LOCAL ROLE prep_app_owner;

-- ─── Spend, one key at a time. Months and days are UTC. ──────────────────────────────────────────────────────────────
CREATE FUNCTION _ai_spend_by_key(p_offering uuid, p_auth_user uuid, p_source text)
RETURNS TABLE (person_month numeric, offering_month numeric, offering_day numeric)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, pg_temp SET timezone = 'UTC' AS $$
  SELECT
    coalesce(sum(u.est_cost_usd) FILTER (WHERE u.auth_user_id = p_auth_user AND u.charged_to = 'person'
                                           AND u.at >= date_trunc('month', now())), 0),
    coalesce(sum(u.est_cost_usd) FILTER (WHERE u.at >= date_trunc('month', now())), 0),
    coalesce(sum(u.est_cost_usd) FILTER (WHERE u.at >= date_trunc('day', now())), 0)
  FROM course_ai_usage u
  WHERE u.course_offering_id = p_offering AND u.key_source = p_source AND u.at >= date_trunc('month', now());
$$;

CREATE FUNCTION _department_ai_month_spend() RETURNS numeric
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, pg_temp SET timezone = 'UTC' AS $$
  SELECT coalesce(sum(u.est_cost_usd), 0) FROM course_ai_usage u
   WHERE u.key_source = 'department' AND u.at >= date_trunc('month', now());
$$;

-- The one place a class's choice changes. Does nothing for a class that is not listed, or that already chose this.
CREATE FUNCTION _course_ai_use(p_offering uuid, p_source text, p_actor uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
BEGIN
  UPDATE course_ai_department SET in_use = (p_source = 'department'), updated_at = now()
   WHERE course_offering_id = p_offering AND in_use IS DISTINCT FROM (p_source = 'department');
  IF FOUND THEN
    UPDATE tutor_caches SET is_dead = true WHERE course_offering_id = p_offering;   -- a cache belongs to its key
    INSERT INTO department_ai_key_events (event, course_offering_id, actor)
    VALUES (CASE WHEN p_source = 'department' THEN 'class_chose_department' ELSE 'class_chose_own' END, p_offering, p_actor);
  END IF;
END; $$;

REVOKE ALL ON FUNCTION _ai_spend_by_key(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role, prep_app_dml,
  prep_app_read;
REVOKE ALL ON FUNCTION _department_ai_month_spend() FROM PUBLIC, anon, authenticated, service_role, prep_app_dml,
  prep_app_read;
REVOKE ALL ON FUNCTION _course_ai_use(uuid, text, uuid) FROM PUBLIC, anon, authenticated, service_role, prep_app_dml,
  prep_app_read;

-- ─── 095's functions, with the department key added ──────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION course_ai_spend(p_offering uuid, p_auth_user uuid)
RETURNS TABLE (person_month numeric, offering_month numeric, offering_day numeric)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, pg_temp SET timezone = 'UTC' AS $$
  SELECT * FROM _ai_spend_by_key(p_offering, p_auth_user, 'course');
$$;

CREATE OR REPLACE FUNCTION course_ai_key_status(p_offering uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, pg_temp SET timezone = 'UTC' AS $$
DECLARE
  v_uid uuid := current_uid();
  k     course_ai_keys%ROWTYPE;
  s     record;
  g     course_offering_settings%ROWTYPE;
  d     course_ai_department%ROWTYPE;
  ds    record;
  v_dept_key  boolean;
BEGIN
  IF v_uid IS NULL OR NOT (is_admin() OR EXISTS (
       SELECT 1 FROM staff_assignments sa WHERE sa.course_offering_id = p_offering AND sa.instructor_id = v_uid)) THEN
    RAISE EXCEPTION 'only staff of this course may see its AI key status' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO k FROM course_ai_keys WHERE course_offering_id = p_offering;
  SELECT * INTO s FROM course_ai_spend(p_offering, v_uid);
  SELECT * INTO d FROM course_ai_department WHERE course_offering_id = p_offering;
  SELECT * INTO ds FROM _ai_spend_by_key(p_offering, v_uid, 'department');
  v_dept_key := EXISTS (SELECT 1 FROM department_ai_key);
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
    'may_manage', p_offering IN (SELECT director_offerings()),
    -- 100. Which key the class uses, and whether that key exists. 'department' is null for a class that is not on the
    -- department's list, so the page shows it nothing about the department key.
    'key_source', CASE WHEN coalesce(d.in_use, false) THEN 'department' ELSE 'course' END,
    'ready', CASE WHEN coalesce(d.in_use, false) THEN v_dept_key ELSE k.course_offering_id IS NOT NULL END,
    'department', CASE WHEN d.course_offering_id IS NULL THEN NULL ELSE jsonb_build_object(
        'in_use', d.in_use,
        'ready', v_dept_key,
        'person_month_cap_usd', d.person_month_cap_usd,
        'offering_month_cap_usd', d.offering_month_cap_usd,
        'offering_day_cap_usd', d.offering_day_cap_usd,
        'offering_month_usd', round(ds.offering_month, 4),
        'offering_day_usd', round(ds.offering_day, 4)) END);
END; $$;

CREATE OR REPLACE FUNCTION course_ai_gate(p_auth_user uuid, p_slug text) RETURNS jsonb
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
  d           course_ai_department%ROWTYPE;
  dk          department_ai_key%ROWTYPE;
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
    -- 100: a class on the department's list whose director chose the department key. Never a silent fall back to the
    -- course's own key: that would spend the course's money without anybody choosing it.
    SELECT * INTO d FROM course_ai_department WHERE course_offering_id = r.course_offering_id;
    IF coalesce(d.in_use, false) THEN
      SELECT * INTO dk FROM department_ai_key;
      IF dk.id IS NULL THEN
        CONTINUE;
      END IF;
      SELECT * INTO s FROM _ai_spend_by_key(r.course_offering_id, p_auth_user, 'department');
      RETURN jsonb_build_object(
        'status', 'ok',
        'key_source', 'department',
        'course_offering_id', r.course_offering_id,
        'assignment_offering_id', r.ao_id,
        'role', CASE WHEN r.is_staff THEN 'staff' ELSE 'student' END,
        'student_id', CASE WHEN r.is_staff THEN NULL ELSE v_student END,
        'name', CASE WHEN r.is_staff THEN coalesce(v_iname, v_sname) ELSE v_sname END,
        'provider', dk.provider,
        'person_month_cap_usd', d.person_month_cap_usd,
        'offering_month_cap_usd', d.offering_month_cap_usd,
        'offering_day_cap_usd', d.offering_day_cap_usd,
        'person_month_usd', s.person_month,
        'offering_month_usd', s.offering_month,
        'offering_day_usd', s.offering_day,
        'department_month_cap_usd', dk.month_cap_usd,
        'department_month_usd', _department_ai_month_spend());
    END IF;
    SELECT * INTO k FROM course_ai_keys WHERE course_offering_id = r.course_offering_id;
    IF k.course_offering_id IS NULL THEN
      CONTINUE;
    END IF;
    SELECT * INTO s FROM course_ai_spend(r.course_offering_id, p_auth_user);
    RETURN jsonb_build_object(
      'status', 'ok',
      'key_source', 'course',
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

CREATE OR REPLACE FUNCTION set_course_ai_key(p_offering uuid, p_key text) RETURNS jsonb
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
  -- 100: pasting the course's own key is choosing it.
  PERFORM _course_ai_use(p_offering, 'course', v_uid);
  RETURN course_ai_key_status(p_offering);
END; $$;

-- ─── The class director's choice ─────────────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION set_course_ai_key_source(p_offering uuid, p_source text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
DECLARE
  v_uid uuid := current_uid();
BEGIN
  IF v_uid IS NULL OR p_offering IS NULL OR p_offering NOT IN (SELECT director_offerings()) THEN
    RAISE EXCEPTION 'only a director of this course may choose its AI key' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_source IS NULL OR p_source NOT IN ('department', 'course') THEN
    RAISE EXCEPTION 'choose department or course' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- Locked, so an administrator taking the class off the list at the same moment waits for this, or this for them.
  PERFORM 1 FROM course_ai_department WHERE course_offering_id = p_offering FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'this course is not approved to use the department AI key' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_source = 'department' AND NOT EXISTS (SELECT 1 FROM department_ai_key) THEN
    RAISE EXCEPTION 'the department has no AI key yet; tell a site administrator' USING ERRCODE = 'no_data_found';
  END IF;
  IF p_source = 'course' AND NOT EXISTS (SELECT 1 FROM course_ai_keys WHERE course_offering_id = p_offering) THEN
    RAISE EXCEPTION 'this course has no AI key of its own; paste one first' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM _course_ai_use(p_offering, p_source, v_uid);
  RETURN course_ai_key_status(p_offering);
END; $$;
COMMENT ON FUNCTION set_course_ai_key_source(uuid, text) IS
  'A director of a class on the department''s list (or an administrator): use the department AI key, or the class''s own. '
  'Migration 100.';

-- ─── The administrator's side ────────────────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION department_ai_status() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, pg_temp SET timezone = 'UTC' AS $$
DECLARE
  k         department_ai_key%ROWTYPE;
  v_classes jsonb;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'only a site administrator may see the department AI key' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO k FROM department_ai_key;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'course_offering_id', co.id, 'code', c.code, 'title', c.title, 'term', t.label, 'is_active', co.is_active,
           'allowed', d.course_offering_id IS NOT NULL, 'in_use', coalesce(d.in_use, false),
           'has_own_key', ck.course_offering_id IS NOT NULL,
           'person_month_cap_usd', d.person_month_cap_usd, 'offering_month_cap_usd', d.offering_month_cap_usd,
           'offering_day_cap_usd', d.offering_day_cap_usd, 'month_usd', round(coalesce(u.usd, 0), 4))
           ORDER BY co.is_active DESC, t.starts_on DESC NULLS LAST, c.code, t.label), '[]'::jsonb)
    INTO v_classes
    FROM course_offerings co
    JOIN courses c ON c.id = co.course_id
    JOIN terms t ON t.id = co.term_id
    LEFT JOIN course_ai_department d ON d.course_offering_id = co.id
    LEFT JOIN course_ai_keys ck ON ck.course_offering_id = co.id
    LEFT JOIN (SELECT x.course_offering_id, sum(x.est_cost_usd) AS usd FROM course_ai_usage x
                WHERE x.key_source = 'department' AND x.at >= date_trunc('month', now())
                GROUP BY x.course_offering_id) u ON u.course_offering_id = co.id;
  RETURN jsonb_build_object(
    'present', k.id IS NOT NULL, 'provider', k.provider, 'last4', k.last4, 'month_cap_usd', k.month_cap_usd,
    'set_at', k.set_at, 'month_usd', round(_department_ai_month_spend(), 4), 'classes', v_classes);
END; $$;
COMMENT ON FUNCTION department_ai_status() IS
  'A site administrator: the department AI key''s last 4, its monthly limit and spend, and every class with whether it may '
  'use the key. Never the key. Migration 100.';

CREATE FUNCTION set_department_ai_key(p_key text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
DECLARE
  v_uid   uuid := current_uid();
  v_key   text := btrim(coalesce(p_key, ''));
  v_old   text;
  v_last4 text;
BEGIN
  IF v_uid IS NULL OR NOT is_admin() THEN
    RAISE EXCEPTION 'only a site administrator may set the department AI key' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Shape only. Never repeat the text in a message.
  IF v_key !~ '^[A-Za-z0-9._-]{30,200}$' THEN
    RAISE EXCEPTION 'that does not look like an API key (30 to 200 letters, digits, dots, dashes or underscores)'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_last4 := right(v_key, 4);
  SELECT last4 INTO v_old FROM department_ai_key FOR UPDATE;
  PERFORM _department_ai_vault_put(v_key);
  IF v_old IS NULL THEN
    INSERT INTO department_ai_key (last4, set_by) VALUES (v_last4, v_uid);
    INSERT INTO department_ai_key_events (event, last4, actor) VALUES ('key_set', v_last4, v_uid);
  ELSE
    UPDATE department_ai_key SET last4 = v_last4, set_by = v_uid, set_at = now(), updated_at = now();
    UPDATE tutor_caches tc SET is_dead = true FROM course_ai_department d
     WHERE d.course_offering_id = tc.course_offering_id AND d.in_use;                -- a cache belongs to its key
    INSERT INTO department_ai_key_events (event, last4, detail, actor)
    VALUES ('key_replaced', v_last4, jsonb_build_object('previous_last4', v_old), v_uid);
  END IF;
  RETURN department_ai_status();
END; $$;
COMMENT ON FUNCTION set_department_ai_key(text) IS
  'A site administrator: add or replace the department AI key. It goes into Vault; only the last 4 characters are kept or '
  'returned. Migration 100.';

CREATE FUNCTION remove_department_ai_key() RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
DECLARE
  v_uid uuid := current_uid();
  v_old text;
BEGIN
  IF v_uid IS NULL OR NOT is_admin() THEN
    RAISE EXCEPTION 'only a site administrator may remove the department AI key' USING ERRCODE = 'insufficient_privilege';
  END IF;
  DELETE FROM department_ai_key WHERE id RETURNING last4 INTO v_old;   -- the trigger below deletes the secret
  IF v_old IS NOT NULL THEN
    UPDATE tutor_caches tc SET is_dead = true FROM course_ai_department d
     WHERE d.course_offering_id = tc.course_offering_id AND d.in_use;
    INSERT INTO department_ai_key_events (event, last4, actor) VALUES ('key_removed', v_old, v_uid);
  END IF;
  RETURN department_ai_status();
END; $$;
COMMENT ON FUNCTION remove_department_ai_key() IS
  'A site administrator: delete the department AI key from Vault and from department_ai_key. The list of classes stays. '
  'Migration 100.';

CREATE FUNCTION set_department_ai_cap(p_month numeric) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
DECLARE
  v_uid uuid := current_uid();
BEGIN
  IF v_uid IS NULL OR NOT is_admin() THEN
    RAISE EXCEPTION 'only a site administrator may change the department AI limit' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_month IS NULL OR p_month < 0 OR p_month > 100000 THEN
    RAISE EXCEPTION 'the limit is a dollar amount from 0 to 100000' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  UPDATE department_ai_key SET month_cap_usd = p_month, updated_at = now() WHERE id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the department has no AI key yet; add the key first' USING ERRCODE = 'no_data_found';
  END IF;
  INSERT INTO department_ai_key_events (event, detail, actor) VALUES ('cap_set', jsonb_build_object('month', p_month), v_uid);
  RETURN department_ai_status();
END; $$;
COMMENT ON FUNCTION set_department_ai_cap(numeric) IS
  'A site administrator: the monthly limit in USD on the department AI key, over every class. Migration 100.';

CREATE FUNCTION set_course_ai_department(p_offering uuid, p_allowed boolean, p_person_month numeric DEFAULT 1.00,
                                         p_offering_month numeric DEFAULT 30.00, p_offering_day numeric DEFAULT 5.00)
RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
DECLARE
  v_uid  uuid := current_uid();
  v_was  boolean;
  v_caps jsonb := jsonb_build_object('person_month', p_person_month, 'offering_month', p_offering_month,
                                     'offering_day', p_offering_day);
BEGIN
  IF v_uid IS NULL OR NOT is_admin() THEN
    RAISE EXCEPTION 'only a site administrator may say which classes use the department AI key'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_allowed IS NULL OR NOT EXISTS (SELECT 1 FROM course_offerings WHERE id = p_offering) THEN
    RAISE EXCEPTION 'no such class' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF NOT p_allowed THEN
    DELETE FROM course_ai_department WHERE course_offering_id = p_offering RETURNING in_use INTO v_was;
    IF v_was IS NOT NULL THEN
      IF v_was THEN
        UPDATE tutor_caches SET is_dead = true WHERE course_offering_id = p_offering;
      END IF;
      INSERT INTO department_ai_key_events (event, course_offering_id, detail, actor)
      VALUES ('class_removed', p_offering, jsonb_build_object('was_in_use', v_was), v_uid);
    END IF;
    RETURN department_ai_status();
  END IF;

  IF p_person_month IS NULL OR p_offering_month IS NULL
     OR p_person_month < 0 OR p_offering_month < 0 OR coalesce(p_offering_day, 0) < 0
     OR p_person_month > 1000 OR p_offering_month > 10000 OR coalesce(p_offering_day, 0) > 10000 THEN
    RAISE EXCEPTION 'limits are dollar amounts from 0 to 10000 (the per-person limit at most 1000)'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  INSERT INTO course_ai_department (course_offering_id, person_month_cap_usd, offering_month_cap_usd, offering_day_cap_usd,
                                    allowed_by)
  VALUES (p_offering, p_person_month, p_offering_month, p_offering_day, v_uid)
  ON CONFLICT (course_offering_id) DO NOTHING;
  IF FOUND THEN
    INSERT INTO department_ai_key_events (event, course_offering_id, detail, actor)
    VALUES ('class_listed', p_offering, v_caps, v_uid);
  ELSE
    UPDATE course_ai_department
       SET person_month_cap_usd = p_person_month, offering_month_cap_usd = p_offering_month,
           offering_day_cap_usd = p_offering_day, updated_at = now()
     WHERE course_offering_id = p_offering;
    INSERT INTO department_ai_key_events (event, course_offering_id, detail, actor)
    VALUES ('class_limits_set', p_offering, v_caps, v_uid);
  END IF;
  RETURN department_ai_status();
END; $$;
COMMENT ON FUNCTION set_course_ai_department(uuid, boolean, numeric, numeric, numeric) IS
  'A site administrator: put a class on the department AI key''s list with its limits, change its limits, or take it off. '
  'Listing a class does not switch it: its director chooses (set_course_ai_key_source). Migration 100.';

REVOKE ALL ON FUNCTION set_course_ai_key_source(uuid, text) FROM PUBLIC, anon, service_role, prep_app_dml, prep_app_read;
REVOKE ALL ON FUNCTION department_ai_status() FROM PUBLIC, anon, service_role, prep_app_dml, prep_app_read;
REVOKE ALL ON FUNCTION set_department_ai_key(text) FROM PUBLIC, anon, service_role, prep_app_dml, prep_app_read;
REVOKE ALL ON FUNCTION remove_department_ai_key() FROM PUBLIC, anon, service_role, prep_app_dml, prep_app_read;
REVOKE ALL ON FUNCTION set_department_ai_cap(numeric) FROM PUBLIC, anon, service_role, prep_app_dml, prep_app_read;
REVOKE ALL ON FUNCTION set_course_ai_department(uuid, boolean, numeric, numeric, numeric)
  FROM PUBLIC, anon, service_role, prep_app_dml, prep_app_read;
GRANT EXECUTE ON FUNCTION set_course_ai_key_source(uuid, text), department_ai_status(), set_department_ai_key(text),
  remove_department_ai_key(), set_department_ai_cap(numeric),
  set_course_ai_department(uuid, boolean, numeric, numeric, numeric) TO authenticated;

-- The key row that goes away by any path takes its Vault secret with it, as in 095.
CREATE FUNCTION department_ai_key_drop_secret() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
BEGIN
  PERFORM _department_ai_vault_drop();
  RETURN OLD;
END; $$;
REVOKE ALL ON FUNCTION department_ai_key_drop_secret() FROM PUBLIC, anon, authenticated, service_role, prep_app_dml,
  prep_app_read;
CREATE TRIGGER department_ai_key_drop_secret AFTER DELETE ON department_ai_key
  FOR EACH ROW EXECUTE FUNCTION department_ai_key_drop_secret();

RESET ROLE;

COMMIT;

-- VERIFY (read-only; run after applying)
--   -- no postgres-owned function in schema app names anything in schema app
--   SELECT p.proname AS must_be_none FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--    WHERE n.nspname = 'app' AND pg_get_userbyid(p.proowner) = 'postgres' AND p.prosrc ~* '\mapp\.';
--   -- only service_role may read the key
--   SELECT r.rolname, has_function_privilege(r.rolname, 'app.department_ai_key_value()', 'EXECUTE') AS value,
--          has_function_privilege(r.rolname, 'app._department_ai_vault_put(text)', 'EXECUTE') AS put
--     FROM pg_roles r
--    WHERE r.rolname IN ('anon','authenticated','service_role','prep_app_owner','prep_app_dml','prep_app_read');
--   -- every earlier usage row is the course's own
--   SELECT key_source, count(*) FROM app.course_ai_usage GROUP BY 1;
