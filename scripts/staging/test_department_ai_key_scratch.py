#!/usr/bin/env python3
"""Prove migration 100 (the department AI key) on a THROWAWAY database. Staging itself is not touched.

Builds schema `app` through 099 in a database of its own. Supabase Vault is replaced by a plain stand-in with the same
function names (from rollover_rehearse.py), so this proves the rules and the rights, not Vault's encryption.

  APPLY 100   only an administrator sets the key, the limits and the list of classes; only a director of a listed class
              chooses; a class that is not listed sees nothing about the department key; the gate answers for the chosen
              key; the two budgets never mix; nobody but the server role can read a key.
  ROLLBACK    refuses while the list or log has rows; then the fingerprint is IDENTICAL to the one taken before.
  RE-APPLY    the fingerprint is IDENTICAL to the first apply.

Sessions are simulated: the `authenticated` role plus `request.jwt.claims`. This cannot show the real REST path.
SAFETY  Staging server only (db_target.py refuses anything else). One database, dropped afterwards. Invented names and
keys. Never prints a password or the connection string.

Usage:  python scripts/staging/test_department_ai_key_scratch.py --expect-ref <staging_ref> [--schema-js FILE]
  --schema-js FILE   also write site/js/db-schema.js's text, generated from this database, to FILE
Exit 0 only when every check passed.
"""
import argparse
import sys
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "app"))
import v2_gate_lib as gl  # noqa: E402
import install_staging as ins  # noqa: E402
import schema_fingerprint as fpr  # noqa: E402
from rollover_rehearse import VAULT_STUB  # noqa: E402
from scratch_lib import Scratch, Tally  # noqa: E402

M100, R100 = "100_department_ai_key.sql", "100_department_ai_key_ROLLBACK.sql"
DEPT1, DEPT2 = "invented-department-key-000000-aaaa", "invented-department-key-000000-bbbb"
OWN1, OWN2 = "invented-course-key-0000000000-cccc", "invented-course-key-0000000000-dddd"
SLUG = "made-up-tutor-interactive"
AS_POSTGRES = ("095", "096", "100")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--expect-ref", required=True)
    ap.add_argument("--schema-js")
    args = ap.parse_args()
    s = Scratch("scratch_dk", args.expect_ref, before="095")
    t = Tally()
    try:
        if not s.build() or not s.run("vault stand-in", VAULT_STUB):
            return 1
        for f in ins.migration_files(None):
            if "095" <= f.name[:3] < "100":
                if not s.run(f.name, f.read_text(encoding="utf-8"), f.name[:3] not in AS_POSTGRES):
                    return 1
        cur, one = s.cur, s.one
        reset = lambda: cur.execute("SET search_path = app, public, extensions")  # noqa: E731
        reset()

        def apply100(rollback=False, quiet=False, lose=False):
            path = (ins.MIGRATIONS / "rollback" / R100) if rollback else ins.MIGRATIONS / M100
            if lose:
                cur.execute("SET prep.rollback_loses_rows = '100'")
            ok = s.run(path.name, path.read_text(encoding="utf-8"), False, quiet)
            cur.execute("RESET prep.rollback_loses_rows")
            reset()
            return ok

        def fingerprint():
            c = s.conn.cursor()
            lines = []
            for kind, sql in fpr.QUERIES:
                c.execute(sql)
                lines += [kind + " | " + " | ".join(" ".join(str(v).split()) for v in row) for row in c.fetchall()]
            c.close()
            return lines

        cur.execute("BEGIN")
        b = gl.Builder(cur, uuid.UUID("0c1f9e55-2d3a-4b6c-9e10-7f4a2b8c0100"))
        b.auth_user = lambda uid, email, pw=None: cur.execute(
            "INSERT INTO auth.users (id) VALUES (%s) ON CONFLICT DO NOTHING", (uid,))
        admin = b.staff("admin", "Ada Admin", admin=True)
        director, other, instr = b.staff("d1", "Dee Director"), b.staff("d2", "Don Director"), b.staff("i", "Ian Instructor")
        fall = b.term()
        course, course2 = b.course("phys-903", "Made-up Physics C"), b.course("phys-904", "Made-up Physics D")
        co, co2 = b.offering(course, fall, True), b.offering(course2, fall, True)
        b.assign(director, co, "director")
        b.assign(instr, co, "instructor")
        b.assign(other, co2, "director")
        sec = b.section(co, "M1A", ["M"])
        item = b.item(course, co, "made-up-tutor", "Made up", 2, kind="preflight",
                      paths=[{"modality": "interactive", "content": {"artifact_url": "https://example.test/x"}}])
        b.item(course2, co2, "other-tutor", "Made up 2", 2, kind="preflight",
               paths=[{"modality": "interactive", "content": {"artifact_url": "https://example.test/y"}}])
        _enr, cadet = b.cadet(3000990100, "Cal Cadet", sec)
        cur.execute("UPDATE assignment_offerings SET is_published = true, opens_at = now() - interval '1 day' "
                    "WHERE course_offering_id = %s", (co,))
        for sl in (SLUG, "other-tutor-interactive"):
            cur.execute("INSERT INTO tutor_bundles (activity_slug, lesson, bundle_sha256, bundle) VALUES (%s, 'L', %s, '{}')",
                        (sl, "a" * 64))
        cur.execute("COMMIT")
        cur.execute("SELECT a.slug FROM activities a WHERE a.id = %s", (item["activities"][0],))
        t.chk("the invented tutor has the slug this test asks for", cur.fetchone()[0] == SLUG)

        # an ordinary course key and one paid turn, from before 100
        t.chk("a course key is set before 100", s.attempt(director, "SELECT set_course_ai_key(%s, %s)", (co, OWN1), keep=True)[0] == "ok")

        def paid(usd, source=None, who=cadet, offering=co):
            cols, vals = ("", "") if source is None else (", key_source", ", %s")
            return s.attempt(None, "INSERT INTO app.course_ai_usage (course_offering_id, auth_user_id, activity_slug, kind, "
                             f"charged_to, model, http_status, est_cost_usd{cols}) VALUES (%s, %s, %s, 'turn', 'person', 'm', 200, "
                             f"%s{vals})", (offering, who, SLUG, usd) + (() if source is None else (source,)),
                             role="service_role", keep=True)
        r = paid(0.25)
        t.chk("a paid turn is recorded before 100", r[0] == "ok", r)

        f0 = fingerprint()
        print("\n=== APPLY 100 ===")
        t.chk("100 refuses to run as prep_app_owner", not s.run("as owner", (ins.MIGRATIONS / M100).read_text(encoding="utf-8"), True, True))
        reset()
        t.chk("...and changed nothing", fingerprint() == f0)
        if not t.chk("100 applies as postgres", apply100()):
            return 1
        f1 = fingerprint()
        t.chk("the fingerprint now differs from before", f1 != f0)

        status = lambda who, o=co: s.attempt(who, "SELECT app.course_ai_key_status(%s)", (o,))[1]  # noqa: E731
        gate = lambda who=cadet, sl=SLUG: s.attempt(None, "SELECT app.course_ai_gate(%s, %s)", (who, sl), role="service_role")[1]  # noqa: E731
        do = lambda who, sql, *p, **k: s.attempt(who, f"SELECT app.{sql}", p, keep=True, **k)  # noqa: E731
        caches = lambda: one("SELECT count(*) FROM app.tutor_caches WHERE NOT is_dead")  # noqa: E731

        def live_cache():
            cur.execute("DELETE FROM app.tutor_caches")
            cur.execute("INSERT INTO app.tutor_caches (course_offering_id, bundle_sha256, model, cache_name, expire_time) "
                        "VALUES (%s, %s, 'm', 'cachedContents/x', now() + interval '1 hour')", (co, "a" * 64))

        def no(res, code="42501"):
            return res[0] == "error" and res[1] == code

        print("-- a class that is not on the list")
        st = status(director)
        t.chk("the old turn counts as the course's own money", st["offering_month_usd"] == 0.25, st)
        t.chk("it uses its own key, and is ready", st["key_source"] == "course" and st["ready"] is True and st["present"] is True)
        t.chk("it is told nothing about the department key", st["department"] is None)
        g = gate()
        t.chk("the gate answers for the course key, as before", g["status"] == "ok" and g["key_source"] == "course"
              and g["offering_month_cap_usd"] == 30 and "department_month_cap_usd" not in g, g)
        t.chk("a director cannot choose the department key", no(do(director, "set_course_ai_key_source(%s, 'department')", co)))

        print("-- who may do what")
        calls = [("set_department_ai_key(%s)", (DEPT1,)), ("remove_department_ai_key()", ()), ("set_department_ai_cap(5)", ()),
                 ("department_ai_status()", ()), ("set_course_ai_department(%s, true)", (co,))]
        for who, label in ((director, "a director"), (instr, "an instructor"), (cadet, "a cadet"), (str(uuid.uuid4()), "a stranger")):
            t.chk(f"{label} can do none of the administrator's five actions", all(no(do(who, q, *p)) for q, p in calls))
        t.chk("an administrator held at the forced password change cannot either",
              all(no(do(admin, q, *p, claims_extra={"app_metadata": {"must_change_password": True}})) for q, p in calls))
        t.chk("a visitor and the server role have no right to call them",
              all(no(do(None, q, *p, role=role)) for q, p in calls for role in ("anon", "service_role")))
        for tb in ("department_ai_key", "course_ai_department", "department_ai_key_events"):
            t.chk(f"{tb}: no signed-in person may write it", all(no(s.attempt(admin, q)) for q in
                  (f"DELETE FROM app.{tb}", f"INSERT INTO app.{tb} DEFAULT VALUES")))
            t.chk(f"{tb}: a visitor and the server role may not read it",
                  all(no(s.attempt(None, f"SELECT count(*) FROM app.{tb}", role=x)) for x in ("anon", "service_role")))

        print("-- the administrator sets it up")
        t.chk("no limit before there is a key", no(do(admin, "set_department_ai_cap(5)"), "P0002"))
        for bad in ("short", "has a space in it 0000000000000000000", "", None):
            r = do(admin, "set_department_ai_key(%s)", bad)
            t.chk(f"a text that is no key is refused ({str(bad)[:8]!r})", no(r, "22023") and (not bad or bad not in r[2]), r)
        st = do(admin, "set_course_ai_department(%s, true, 0.5, 10, NULL)", co)[1]
        row = next(c for c in st["classes"] if c["course_offering_id"] == str(co))
        t.chk("a class can be listed before the key exists", row["allowed"] and not row["in_use"] and row["has_own_key"], row)
        t.chk("the other class is shown, not listed", any(not c["allowed"] for c in st["classes"]) and len(st["classes"]) == 2)
        t.chk("listing does not switch the class", gate()["key_source"] == "course")
        t.chk("the director cannot choose a key that does not exist", no(do(director, "set_course_ai_key_source(%s, 'department')", co), "P0002"))
        r = do(admin, "set_department_ai_key(%s)", "  " + DEPT1 + " ")
        t.chk("the key is saved, and only its last 4 come back", r[0] == "ok" and r[1]["last4"] == "aaaa" and DEPT1 not in str(r[1]), r)
        t.chk("the key sits in Vault, trimmed", one("SELECT secret FROM vault.secrets WHERE name = 'prep-department-ai-key'") == DEPT1)
        t.chk("the course key is untouched", one("SELECT secret FROM vault.secrets WHERE name LIKE 'prep-course-ai-key-%%'") == OWN1)
        t.chk("the administrator sets the monthly limit", do(admin, "set_department_ai_cap(20)")[1]["month_cap_usd"] == 20)
        for q in ("set_department_ai_cap(-1)", "set_department_ai_cap(NULL)", f"set_course_ai_department('{co}', true, -1, 1, 1)",
                  f"set_course_ai_department('{co}', true, 1, NULL, 1)", f"set_course_ai_department('{uuid.uuid4()}', true)",
                  f"set_course_ai_department('{co}', NULL)"):
            t.chk(f"refused: {q.split('(')[0]}({q.split(',', 1)[-1] if ',' in q else q.split('(')[1]}", no(do(admin, q), "22023"))

        print("-- the director chooses")
        st = status(director)
        t.chk("a listed class sees the choice and its limits", st["department"] is not None and st["department"]["ready"]
              and not st["department"]["in_use"] and st["department"]["offering_month_cap_usd"] == 10, st["department"])
        t.chk("...and no last 4 of the department key", "aaaa" not in str(st))
        t.chk("another director cannot choose for this class", no(do(other, "set_course_ai_key_source(%s, 'department')", co)))
        t.chk("an instructor of the class cannot", no(do(instr, "set_course_ai_key_source(%s, 'department')", co)))
        t.chk("a cadet cannot", no(do(cadet, "set_course_ai_key_source(%s, 'department')", co)))
        t.chk("a made-up choice is refused", no(do(director, "set_course_ai_key_source(%s, 'free')", co), "22023"))
        live_cache()
        r = do(director, "set_course_ai_key_source(%s, 'department')", co)
        t.chk("the director chooses the department key", r[0] == "ok" and r[1]["key_source"] == "department" and r[1]["ready"], r)
        t.chk("the old key's cache is dead", caches() == 0)
        g = gate()
        t.chk("the gate answers for the department key, with its limits", g["key_source"] == "department" and g["person_month_cap_usd"] == 0.5
              and g["offering_month_cap_usd"] == 10 and g["offering_day_cap_usd"] is None and g["department_month_cap_usd"] == 20, g)
        t.chk("the course's own spending does not count against it", g["offering_month_usd"] == 0 and g["person_month_usd"] == 0)
        t.chk("a turn the department paid is recorded", paid(0.5, "department")[0] == "ok")
        t.chk("a made-up payer is refused", no(paid(0.5, "somebody"), "23514"))
        g = gate()
        t.chk("it counts for the person, the class and the department",
              g["person_month_usd"] == g["offering_month_usd"] == g["offering_day_usd"] == g["department_month_usd"] == 0.5, g)
        st = status(director)
        t.chk("the two budgets are shown apart", st["offering_month_usd"] == 0.25 and st["department"]["offering_month_usd"] == 0.5)
        t.chk("another class's department turn counts in the department total only",
              paid(1.5, "department", other, co2)[0] == "ok" and gate()["department_month_usd"] == 2 and gate()["offering_month_usd"] == 0.5)
        adm = do(admin, "department_ai_status()")[1]
        t.chk("the administrator sees the total and each class", adm["month_usd"] == 2 and
              sorted(c["month_usd"] for c in adm["classes"]) == [0.5, 1.5], adm)
        st = do(other, "course_ai_key_status(%s)", co2)[1]
        t.chk("a class off the list still sees nothing, though it has a department turn", st["department"] is None and st["ready"] is False)
        t.chk("...and its tutor has no key", gate(other, "other-tutor-interactive")["status"] == "no_key")

        print("-- the key itself")
        t.chk("the server role reads the department key", s.attempt(None, "SELECT app.department_ai_key_value()", role="service_role")[1] == DEPT1)
        for who, role in ((admin, "authenticated"), (None, "anon"), (None, "prep_app_owner"), (None, "prep_app_dml"), (None, "prep_app_read")):
            t.chk(f"{role} cannot", no(s.attempt(who, "SELECT app.department_ai_key_value()", role=role)))
        t.chk("an administrator cannot reach the Vault functions",
              no(s.attempt(admin, "SELECT app._department_ai_vault_put('x')")) and no(s.attempt(admin, "SELECT app._department_ai_vault_drop()")))
        cur.execute("SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'app' "
                    "AND pg_get_userbyid(p.proowner) = 'postgres' AND p.prosrc ~* '\\mapp\\.'")
        t.chk("no postgres-owned function names anything in schema app", cur.fetchone()[0] == 0)
        live_cache()
        t.chk("replacing the key kills the caches of classes that use it",
              do(admin, "set_department_ai_key(%s)", DEPT2)[1]["last4"] == "bbbb" and caches() == 0)
        t.chk("...and keeps the limit", do(admin, "department_ai_status()")[1]["month_cap_usd"] == 20)

        print("-- changing back, and taking away")
        t.chk("the director goes back to the course key", do(director, "set_course_ai_key_source(%s, 'course')", co)[1]["key_source"] == "course")
        t.chk("...and the gate follows", gate()["key_source"] == "course" and gate()["offering_month_usd"] == 0.25)
        do(director, "set_course_ai_key_source(%s, 'department')", co)
        r = do(director, "set_course_ai_key(%s, %s)", co, OWN2)
        t.chk("pasting a course key chooses it", r[1]["key_source"] == "course" and r[1]["last4"] == "dddd", r)
        do(director, "set_course_ai_key_source(%s, 'department')", co)
        do(director, "remove_course_ai_key(%s)", co)
        t.chk("removing the course key leaves the department key working", gate()["key_source"] == "department")
        t.chk("with no course key, the class cannot choose it", no(do(director, "set_course_ai_key_source(%s, 'course')", co), "P0002"))
        do(director, "set_course_ai_key(%s, %s)", co, OWN1)
        do(director, "set_course_ai_key_source(%s, 'department')", co)
        live_cache()
        st = do(admin, "remove_department_ai_key()")[1]
        t.chk("the administrator removes the key; the list stays", st["present"] is False and any(c["in_use"] for c in st["classes"]))
        t.chk("...the secret and the caches are gone", one("SELECT count(*) FROM vault.secrets WHERE name = 'prep-department-ai-key'") == 0 and caches() == 0)
        t.chk("...and the class stops: it does not spend its own key", gate()["status"] == "no_key" and status(director)["ready"] is False)
        do(admin, "set_department_ai_key(%s)", DEPT1)
        t.chk("a new department key brings it back", gate()["key_source"] == "department")
        live_cache()
        do(admin, "set_course_ai_department(%s, false)", co)
        t.chk("taken off the list, the class is back on its own key", gate()["key_source"] == "course" and status(director)["department"] is None)
        t.chk("...and the cache is dead", caches() == 0)
        t.chk("taking it off twice writes one event", do(admin, "set_course_ai_department(%s, false)", co)[0] == "ok"
              and one("SELECT count(*) FROM app.department_ai_key_events WHERE event = 'class_removed'") == 1)
        do(admin, "set_course_ai_department(%s, true)", co)
        t.chk("listed again, it does not jump back to the department key", gate()["key_source"] == "course")
        cur.execute("SELECT array_agg(DISTINCT event ORDER BY event) FROM app.department_ai_key_events")
        t.chk("every action is in the log", cur.fetchone()[0] == ["cap_set", "class_chose_department", "class_chose_own", "class_listed",
                                                                  "class_removed", "key_removed", "key_replaced", "key_set"])
        cur.execute("SELECT count(*) FROM app.department_ai_key_events e WHERE e::text LIKE '%%invented%%'")
        t.chk("no log row holds a key", cur.fetchone()[0] == 0)
        t.chk("an administrator reads the log; a director gets no rows",
              s.attempt(admin, "SELECT count(*) FROM app.department_ai_key_events")[1] > 0
              and s.attempt(director, "SELECT count(*) FROM app.department_ai_key_events")[1] == 0)

        if args.schema_js:
            import gen_db_schema as gen
            Path(args.schema_js).write_bytes(gen.render(gen.build(s.conn)).encode("utf-8"))
            print(f"written  {args.schema_js}")

        print("\n=== ROLLBACK 100 ===")
        t.chk("the rollback refuses while there are rows to lose", not apply100(rollback=True, quiet=True))
        t.chk("...and changed nothing", fingerprint() == f1)
        t.chk("told yes, the rollback applies", apply100(rollback=True, lose=True))
        t.chk("the fingerprint is identical to the one taken before", fingerprint() == f0)
        t.chk("the department key is gone from Vault, the course key is not",
              one("SELECT string_agg(secret, ',') FROM vault.secrets") == OWN1)
        t.chk("the course key still works", gate()["status"] == "ok")
        print("\n=== RE-APPLY 100 ===")
        t.chk("100 re-applies", apply100())
        t.chk("the fingerprint is identical to the first apply", fingerprint() == f1)
    finally:
        s.close()
    print(f"\n{t.p} passed, {t.f} failed")
    return 0 if t.f == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
