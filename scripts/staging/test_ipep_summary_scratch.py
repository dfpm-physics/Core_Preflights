#!/usr/bin/env python3
"""Prove migration 102 (the iPREP summary written on the server, and the First In award) on a THROWAWAY database.
Staging itself is not touched.

Builds schema `app` through 101 in a database of its own (Vault replaced by the stand-in from rollover_rehearse.py, as in
test_department_ai_key_scratch.py), then:

  APPLY 102   as prep_app_owner. The two widened CHECKs; the setting a director may write and an instructor may not;
              aggregation_inputs (who asks, the sections and their deadlines, the teaching rows, the iPREP reports, the key);
              aggregation_start (one run at a time, the award only for an automatic run by somebody on the course's staff,
              once per deadline, never for a system administrator who is not on the staff); aggregation_save (merges);
              aggregation_fail; nobody but the server role may call the four functions.
  ROLLBACK    refuses while 'aggregate' usage or 'automatic' runs exist; then the fingerprint is IDENTICAL to before.
  RE-APPLY    the fingerprint is IDENTICAL to the first apply.

Sessions are simulated: the `authenticated` role plus `request.jwt.claims`. This cannot show the real REST path.
SAFETY  Staging server only (db_target.py refuses anything else). One database, dropped afterwards. Invented names.
Never prints a password or the connection string.

Usage:  python scripts/staging/test_ipep_summary_scratch.py --expect-ref <staging_ref> [--schema-js FILE]
Exit 0 only when every check passed.
"""
import argparse
import json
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

M102, R102 = "102_ipep_summary_and_first_in.sql", "102_ipep_summary_and_first_in_ROLLBACK.sql"
AS_POSTGRES = ("095", "096", "100")
M_DUE, T_DUE = "2026-12-01T06:59:59Z", "2099-12-01T06:59:59Z"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--expect-ref", required=True)
    ap.add_argument("--schema-js")
    args = ap.parse_args()
    s = Scratch("scratch_ag", args.expect_ref, before="095")
    t = Tally()
    try:
        if not s.build() or not s.run("vault stand-in", VAULT_STUB):
            return 1
        for f in ins.migration_files(None):
            if "095" <= f.name[:3] < "102":
                if not s.run(f.name, f.read_text(encoding="utf-8"), f.name[:3] not in AS_POSTGRES):
                    return 1
        cur, one = s.cur, s.one
        reset = lambda: cur.execute("SET search_path = app, public, extensions")  # noqa: E731
        reset()

        def apply(rollback=False, quiet=False):
            path = (ins.MIGRATIONS / "rollback" / R102) if rollback else ins.MIGRATIONS / M102
            ok = s.run(path.name, path.read_text(encoding="utf-8"), True, quiet)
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
        b = gl.Builder(cur, uuid.UUID("0c1f9e55-2d3a-4b6c-9e10-7f4a2b8c0102"))
        b.auth_user = lambda uid, email, pw=None: cur.execute(
            "INSERT INTO auth.users (id) VALUES (%s) ON CONFLICT DO NOTHING", (uid,))
        director = b.staff("d1", "Dee Director")
        ins_a, ins_b = b.staff("ia", "Ann Alpha"), b.staff("ib", "Bo Bravo")
        admin_out = b.staff("ao", "Ada Outside", admin=True)
        admin_in = b.staff("ai", "Al Inside", admin=True)
        other = b.staff("o", "Oz Other")
        fall = b.term()
        course, course2 = b.course("phys-905", "Made-up Physics E"), b.course("phys-906", "Made-up Physics F")
        co, co2 = b.offering(course, fall, True), b.offering(course2, fall, True)
        m1, m2, t1 = b.section(co, "M1A", ["M"]), b.section(co, "M2A", ["M"]), b.section(co, "T1A", ["T"])
        b.assign(director, co, "director")
        b.assign(ins_a, co, "instructor", m1)
        b.assign(ins_b, co, "instructor", m2)
        b.assign(admin_in, co, "instructor", t1)
        b.assign(other, co2, "director")
        item = b.item(course, co, "made-up-ipep", "Made up iPREP", 2, kind="preflight",
                      due_by_day={"M": M_DUE, "T": T_DUE},
                      paths=[{"modality": "interactive", "content": {"artifact_url": "https://example.test/x"}}])
        ao, act = item["ao"], item["activities"][0]
        mixed = b.item(course, co, "made-up-mixed", "Made up mixed", 2, kind="preflight",
                       due_by_day={"M": M_DUE, "T": T_DUE},
                       paths=[{"modality": "interactive", "content": {"artifact_url": "https://example.test/y"}},
                              {"modality": "written", "content": {"questions": []}}])
        n = 0
        for sec, k in ((m1, 3), (m2, 2), (t1, 2)):
            for i in range(k):
                n += 1
                enr, _uid = b.cadet(3000990200 + n, f"Cadet Number{n}", sec)
                sub = str(uuid.uuid4())
                cur.execute("INSERT INTO submissions (id, enrollment_id, assignment_offering_id, chosen_activity_id) "
                            "VALUES (%s, %s, %s, %s)", (sub, enr, ao, act))
                content = {"schema": 1, "effort": 3 + i, "overall_understanding": 3,
                           "reading_reflection": {"text": f"Made-up reflection {n}.", "meaningful": True}}
                cur.execute("INSERT INTO submission_activities (submission_id, activity_id, content) VALUES (%s, %s, %s)",
                            (sub, act, json.dumps(content)))
        cur.execute("COMMIT")

        f0 = fingerprint()
        print("\n=== APPLY 102 ===")
        if not t.chk("102 applies as prep_app_owner", apply()):
            return 1
        f1 = fingerprint()
        t.chk("the fingerprint now differs from before", f1 != f0)

        svc = lambda sql, *p: s.attempt(None, f"SELECT app.{sql}", p, role="service_role", keep=True)  # noqa: E731

        def no(res, code="42501"):
            return res[0] == "error" and res[1] == code

        print("-- the two CHECKs")
        r = s.attempt(None, "INSERT INTO app.course_ai_usage (course_offering_id, kind, charged_to, model, http_status, "
                      "est_cost_usd) VALUES (%s, 'aggregate', 'offering', 'm', 200, 0.001)", (co,), role="service_role")
        t.chk("course_ai_usage takes kind 'aggregate'", r[0] == "ok", r)
        r = s.attempt(None, "INSERT INTO app.course_ai_usage (course_offering_id, kind, charged_to, model, http_status, "
                      "est_cost_usd) VALUES (%s, 'other', 'offering', 'm', 200, 0)", (co,), role="service_role")
        t.chk("...and still refuses a made-up kind", no(r, "23514"), r)
        t.chk("only one kind CHECK is left on course_ai_usage", one(
            "SELECT count(*) FROM pg_constraint WHERE conrelid = 'app.course_ai_usage'::regclass AND contype = 'c' "
            "AND pg_get_constraintdef(oid) LIKE '%%cache_create%%'") == 1)

        print("-- who may call")
        for who, label in ((director, "a director"), (ins_a, "an instructor"), (admin_out, "a system administrator")):
            t.chk(f"{label} may call none of the four functions", all(no(s.attempt(who, f"SELECT app.{q}", p)) for q, p in (
                ("aggregation_inputs(%s, %s)", (ao, who)), ("aggregation_start(%s, %s, 'auto', 'k')", (ao, who)),
                ("aggregation_save(%s, '{}', 's', '{}', 'success')", (str(uuid.uuid4()),)),
                ("aggregation_fail(%s, 'e', '{}')", (str(uuid.uuid4()),)))))
        t.chk("a visitor may not either", no(s.attempt(None, "SELECT app.aggregation_inputs(%s, %s)", (ao, director), role="anon")))

        print("-- the setting")
        t.chk("off by default", one("SELECT coalesce((SELECT first_in_award FROM app.course_offering_settings "
                                    "WHERE course_offering_id = %s), false)", (co,)) is False)
        r = s.attempt(ins_a, "INSERT INTO app.course_offering_settings (course_offering_id, first_in_award) VALUES (%s, true)", (co,))
        t.chk("an instructor cannot turn it on", r[0] == "error", r)
        r = s.attempt(other, "INSERT INTO app.course_offering_settings (course_offering_id, first_in_award) VALUES (%s, true)", (co,))
        t.chk("another course's director cannot", r[0] == "error", r)

        print("-- inputs")
        inp = svc("aggregation_inputs(%s, %s)", ao, ins_a)[1]
        t.chk("an instructor of the course: ok, staff, not director",
              inp["status"] == "ok" and inp["caller"] == {"is_staff": True, "is_director": False, "is_admin": False}, inp.get("caller"))
        t.chk("the interactive activity and its slug", inp["activity_id"] == str(act) and inp["activity_slug"] == "made-up-ipep-interactive")
        due = {x["code"]: x["due"] for x in inp["sections"]}
        t.chk("each section's own deadline (M sections on M, T on T)",
              due["M1A"].startswith("2026-12-01T06:59:59") and due["T1A"].startswith("2099-12-01T06:59:59"), due)
        names = {x["name"]: len(x["section_ids"]) for x in inp["instructors"]}
        t.chk("teaching rows only: three instructors, one section each, no director",
              names == {"Ann Alpha": 1, "Bo Bravo": 1, "Al Inside": 1}, names)
        t.chk("seven reports, each with its schema:1 content",
              len(inp["rows"]) == 7 and all(r["content"]["schema"] == 1 for r in inp["rows"]))
        t.chk("no key yet: course key, not ready", inp["key"]["source"] == "course" and inp["key"]["ready"] is False)
        t.chk("award off, nothing running, nothing stored",
              inp["award_enabled"] is False and inp["running"] is False and inp["existing"] is None)
        t.chk("iPREP only: has_written false, no run yet",
              inp["has_written"] is False and inp["last_auto_at"] is None and inp["last_input_fp"] is None)
        t.chk("a lesson with a written path as well: has_written true",
              svc("aggregation_inputs(%s, %s)", mixed["ao"], ins_a)[1]["has_written"] is True)
        t.chk("a person on another course: not_staff", svc("aggregation_inputs(%s, %s)", ao, other)[1]["status"] == "not_staff")
        t.chk("a director: director", svc("aggregation_inputs(%s, %s)", ao, director)[1]["caller"]["is_director"] is True)
        x = svc("aggregation_inputs(%s, %s)", ao, admin_out)[1]["caller"]
        t.chk("an outside administrator: admin and director, not staff", x == {"is_staff": False, "is_director": True, "is_admin": True}, x)
        t.chk("an unknown lesson: not_found", svc("aggregation_inputs(%s, %s)", str(uuid.uuid4()), ins_a)[1]["status"] == "not_found")

        print("-- start, with the award off")
        st = svc("aggregation_start(%s, %s, 'auto', 'K1')", ao, ins_a)[1]
        t.chk("starts, no award while the setting is off", st["status"] == "started" and st["award"] is False, st)
        svc("aggregation_fail(%s, 'test', '{}')", st["run_id"])
        t.chk("fail closes the run", one("SELECT status FROM app.analysis_runs WHERE id = %s", (st["run_id"],)) == "failed")
        x = svc("aggregation_inputs(%s, %s)", ao, ins_a)[1]
        t.chk("a failed automatic run still counts as the last try (the wait before the next one)",
              x["last_auto_at"] is not None and x["last_input_fp"] is None, x["last_auto_at"])

        r = s.attempt(director, "INSERT INTO app.course_offering_settings (course_offering_id, first_in_award) VALUES (%s, true) "
                      "ON CONFLICT (course_offering_id) DO UPDATE SET first_in_award = true", (co,), keep=True)
        t.chk("the director turns it on", r[0] == "ok", r)

        print("-- start, with the award on")
        st = svc("aggregation_start(%s, %s, 'auto', 'K1')", ao, ins_b)[1]
        t.chk("K1 already had a run (award off then): no award now", st["status"] == "started" and st["award"] is False, st)
        svc("aggregation_fail(%s, 'test', '{}')", st["run_id"])
        st = svc("aggregation_start(%s, %s, 'auto', 'K2')", ao, ins_a)[1]
        t.chk("a new deadline K2, an instructor on staff, automatic: the award, count 1",
              st["award"] is True and st["award_count"] == 1, st)
        run = st["run_id"]
        t.chk("the run is 'automatic', its actor the instructor",
              one("SELECT invoked_by || ':' || actor FROM app.analysis_runs WHERE id = %s", (run,)) == f"automatic:{ins_a}")
        t.chk("a second start while it runs: busy", svc("aggregation_start(%s, %s, 'auto', 'K2')", ao, ins_b)[1]["status"] == "busy")
        t.chk("inputs say running", svc("aggregation_inputs(%s, %s)", ao, ins_a)[1]["running"] is True)

        print("-- save merges")
        patch = {"kind": "readiness", "scopes": {str(m1): {"misconception_recommendation": "a"}},
                 "misconception_aliases": {"x": "y"}}
        r = svc("aggregation_save(%s, %s, 'Wrote it.', '{\"sections\": 1, \"input_fp\": \"FP1\"}', 'success')", run, json.dumps(patch))
        t.chk("saved", r[0] == "ok", r)
        t.chk("the run is success, finished, with the summary",
              one("SELECT status || '|' || (finished_at IS NOT NULL) || '|' || summary FROM app.analysis_runs WHERE id = %s",
                  (run,)) == "success|true|Wrote it.")
        t.chk("inputs give what the last finished run read", svc("aggregation_inputs(%s, %s)", ao, ins_a)[1]["last_input_fp"] == "FP1")
        st = svc("aggregation_start(%s, %s, 'button', 'K2')", ao, director)[1]
        t.chk("the button starts a run and never earns an award", st["status"] == "started" and st["award"] is False)
        patch2 = {"scopes": {str(m2): {"misconception_recommendation": "b"}}, "misconception_aliases": {"p": "q"}}
        svc("aggregation_save(%s, %s, 'Again.', '{}', 'partial')", st["run_id"], json.dumps(patch2))
        payload = one("SELECT payload FROM app.analysis_reports WHERE scope = 'assignment_offering' AND scope_id = %s", (ao,))
        t.chk("both runs' scopes are kept", set(payload["scopes"]) == {str(m1), str(m2)}, list(payload["scopes"]))
        t.chk("aliases merge", payload["misconception_aliases"] == {"x": "y", "p": "q"})
        t.chk("one row for the lesson", one("SELECT count(*) FROM app.analysis_reports WHERE scope_id = %s", (ao,)) == 1)
        st = svc("aggregation_start(%s, %s, 'button', 'K2')", ao, director)[1]
        svc("aggregation_save(%s, %s, 'Removed one.', '{}', 'success')", st["run_id"], json.dumps({"scopes": {str(m1): None}}))
        payload = one("SELECT payload FROM app.analysis_reports WHERE scope = 'assignment_offering' AND scope_id = %s", (ao,))
        t.chk("a scope sent as null is removed, the others kept", set(payload["scopes"]) == {str(m2)}, list(payload["scopes"]))
        t.chk("save on a closed run is refused", svc("aggregation_save(%s, '{}', 's', '{}', 'success')", run)[0] == "error")
        t.chk("a bad status is refused", svc("aggregation_save(%s, '{}', 's', '{}', 'running')", run)[0] == "error")

        print("-- who may win")
        st = svc("aggregation_start(%s, %s, 'auto', 'K3')", ao, admin_out)[1]
        t.chk("an administrator NOT on the course's staff does not win", st["status"] == "started" and st["award"] is False, st)
        svc("aggregation_fail(%s, 't', '{}')", st["run_id"])
        st = svc("aggregation_start(%s, %s, 'auto', 'K4')", ao, admin_in)[1]
        t.chk("an administrator who teaches a section of it does", st["award"] is True and st["award_count"] == 1, st)
        cur.execute("UPDATE app.analysis_runs SET started_at = now() - interval '11 minutes' WHERE id = %s", (st["run_id"],))
        st2 = svc("aggregation_start(%s, %s, 'auto', 'K5')", ao, ins_a)[1]
        t.chk("a run stuck for over ten minutes no longer blocks", st2["status"] == "started", st2)
        t.chk("...and that instructor's count is now 2", st2["award"] is True and st2["award_count"] == 2, st2)
        svc("aggregation_fail(%s, 't', '{}')", st2["run_id"])
        svc("aggregation_fail(%s, 't', '{}')", st["run_id"])
        inp = svc("aggregation_inputs(%s, %s)", ao, ins_a)[1]
        t.chk("inputs list the keys already used", set(inp["awarded_keys"]) == {"K1", "K2", "K3", "K4", "K5"}, inp["awarded_keys"])
        t.chk("an instructor reads the award rows through the normal policy", s.attempt(ins_b,
              "SELECT count(*) FROM app.analysis_runs WHERE skill = 'ipep-aggregate' AND detail @> '{\"award\": true}'")[1] == 3)
        t.chk("a person on another course reads none", s.attempt(other,
              "SELECT count(*) FROM app.analysis_runs WHERE skill = 'ipep-aggregate'")[1] == 0)
        t.chk("bad trigger refused", svc("aggregation_start(%s, %s, 'award', 'K9')", ao, ins_a)[0] == "error")

        if args.schema_js:
            import gen_db_schema as gen
            Path(args.schema_js).write_bytes(gen.render(gen.build(s.conn)).encode("utf-8"))
            print(f"written  {args.schema_js}")

        print("\n=== ROLLBACK 102 ===")
        t.chk("the rollback refuses while 'aggregate' usage or 'automatic' runs exist", not apply(rollback=True, quiet=True))
        t.chk("...and changed nothing", fingerprint() == f1)
        cur.execute("BEGIN")
        cur.execute("DELETE FROM app.course_ai_usage WHERE kind = 'aggregate'")
        cur.execute("DELETE FROM app.analysis_runs WHERE invoked_by = 'automatic'")
        cur.execute("COMMIT")
        t.chk("with those rows gone, the rollback applies", apply(rollback=True))
        t.chk("the fingerprint is identical to the one taken before", fingerprint() == f0)
        print("\n=== RE-APPLY 102 ===")
        t.chk("102 re-applies", apply())
        t.chk("the fingerprint is identical to the first apply", fingerprint() == f1)
    finally:
        s.close()
    print(f"\n{t.p} passed, {t.f} failed")
    return 0 if t.f == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
