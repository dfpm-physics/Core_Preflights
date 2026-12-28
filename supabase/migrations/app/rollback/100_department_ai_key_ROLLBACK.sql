-- Rollback for 100_department_ai_key.sql. Run as `postgres` (it deletes a Vault secret and drops postgres-owned functions).
-- Deletes the department AI key from Vault, puts back the 095 bodies of the four functions 100 changed, and drops
-- everything 100 made. A class that used the department key goes back to its own key, or has none until one is pasted.
-- The list of classes, its event log and the record of which key paid go with it. So it refuses while the event log, the
-- list or a department-paid usage row exists, unless the operator has taken a snapshot and set this in the SAME session
-- first:  SET prep.rollback_loses_rows = '100';
-- Money already spent on the department key then counts as the class's own: its month may read as over the limit.
-- The edge function may stay: with this undone, the database sends no key_source, and the function uses the course's key.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = app, public;

DO $$
BEGIN
  IF NOT has_table_privilege('vault.secrets', 'DELETE') THEN
    RAISE EXCEPTION 'rollback of 100 must be run as postgres (it deletes a Vault secret). Nothing was changed.';
  END IF;
END $$;

SET LOCAL ROLE prep_app_owner;

DO $$
BEGIN
  IF coalesce(current_setting('prep.rollback_loses_rows', true), '') <> '100'
     AND (EXISTS (SELECT 1 FROM department_ai_key_events) OR EXISTS (SELECT 1 FROM course_ai_department)
          OR EXISTS (SELECT 1 FROM course_ai_usage WHERE key_source = 'department')) THEN
    RAISE EXCEPTION 'rollback of 100 would lose the class list, key-event or key-source rows. Snapshot first, then SET prep.rollback_loses_rows = ''100'' in this session. Nothing was changed.';
  END IF;
END $$;

-- A cache made with the department key is of no use to a class's own key.
UPDATE tutor_caches tc SET is_dead = true FROM course_ai_department d
 WHERE d.course_offering_id = tc.course_offering_id AND d.in_use;

DROP TRIGGER department_ai_key_drop_secret ON department_ai_key;
DROP FUNCTION department_ai_key_drop_secret();
DROP FUNCTION set_course_ai_department(uuid, boolean, numeric, numeric, numeric);
DROP FUNCTION set_department_ai_cap(numeric);
DROP FUNCTION remove_department_ai_key();
DROP FUNCTION set_department_ai_key(text);
DROP FUNCTION department_ai_status();
DROP FUNCTION set_course_ai_key_source(uuid, text);

-- The 095 bodies, as 095 wrote them.
CREATE OR REPLACE FUNCTION course_ai_spend(p_offering uuid, p_auth_user uuid)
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

CREATE OR REPLACE FUNCTION course_ai_key_status(p_offering uuid) RETURNS jsonb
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
  RETURN course_ai_key_status(p_offering);
END; $$;

DROP FUNCTION _course_ai_use(uuid, text, uuid);
DROP FUNCTION _department_ai_month_spend();
DROP FUNCTION _ai_spend_by_key(uuid, uuid, text);

DROP INDEX course_ai_usage_department_at;
ALTER TABLE course_ai_usage DROP COLUMN key_source;
DROP TABLE department_ai_key_events;
DROP TABLE course_ai_department;
DROP TABLE department_ai_key;

RESET ROLE;

DELETE FROM vault.secrets WHERE name = 'prep-department-ai-key';
DROP FUNCTION app.department_ai_key_value();
DROP FUNCTION app._department_ai_vault_drop();
DROP FUNCTION app._department_ai_vault_put(text);

COMMIT;
