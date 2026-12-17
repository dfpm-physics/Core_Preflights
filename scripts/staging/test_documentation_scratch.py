#!/usr/bin/env python3
"""Prove migration 099 (the documentation statement) on a THROWAWAY database. Staging itself is not touched.

Builds schema `app` through 094 in a database of its own, adds the two tables of 095 that 097 and 098 read (as
test_study_files_scratch.py does), applies 097 and 098, then with invented rows:

  BEFORE 099  a cadet's documentation statement on an auto-checked path is refused by save_written_answers.
  APPLY 099   on the auto-checked path the cadet saves a statement, replaces it and reads it back; a patch with any other
              key, a statement that is not text or is over 4000 characters, and another cadet's submission are refused
              and store nothing. Another cadet, staff and a visitor read ''. The typed path still saves any answer key,
              the statement included. A study file is given for real work, and NOT for a commit whose only text is the
              statement. In the gradebook (_cells_at), a no-submission zero on a commit whose only text is the
              statement is a counted zero, the same as on a blank commit with no statement (before 099 it was not).
  ROLLBACK    the fingerprint is IDENTICAL to the one taken before 099.
  RE-APPLY    the fingerprint is IDENTICAL to the first apply.

Sessions are simulated: the `authenticated` role plus `request.jwt.claims`. This cannot show the real REST path.
SAFETY  Staging server only (db_target.py refuses anything else). One database, dropped afterwards. Invented names; no id
is printed. Never prints a password or the connection string.

Usage:  python scripts/staging/test_documentation_scratch.py --expect-ref <staging_ref>
Exit 0 only when every check passed.
"""
import argparse
import json
import sys
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import v2_gate_lib as gl  # noqa: E402
import schema_fingerprint as fpr  # noqa: E402
from scratch_lib import Scratch, Tally  # noqa: E402
from test_put_tutor_bundle_scratch import tables_of_095  # noqa: E402

M97, M98 = "097_put_tutor_bundle.sql", "098_study_files.sql"
M99, R99 = "099_documentation_statement.sql", "099_documentation_statement_ROLLBACK.sql"
SAVE = "SELECT app.save_written_answers(%s, %s, %s::jsonb)"
READ = "SELECT app.my_documentation_statement(%s)"
GET_STUDY = "SELECT app.get_study_file(%s)"
PAGE = "https://example.test/site/gemini-course/lesson/tutor.html?slug="
STUDY = {"filename": "made-up-lesson-study.md", "markdown": "# Made-up study file"}
Q = {"modality": "questions", "delivery": "online_questions", "grading": "auto_checked"}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--expect-ref", required=True)
    args = ap.parse_args()
    s = Scratch("scratch_doc", args.expect_ref, before="095")
    t = Tally()
    try:
        if not s.build() or not s.run("the two tables of 095", tables_of_095(), True):
            return 1
        for f in (M97, M98):
            if not s.apply_file(f):
                return 1
        cur, one = s.cur, s.one
        cur.execute("SET search_path = app, public, extensions")

        def fingerprint():
            c = s.conn.cursor()
            lines = []
            for kind, sql in fpr.QUERIES:
                c.execute(sql)
                for row in c.fetchall():
                    lines.append(kind + " | " + " | ".join(" ".join(str(v).split()) for v in row))
            c.close()
            return lines

        def err(res, code=None, text=None):
            return res[0] == "error" and (code is None or res[1] == code) and (text is None or text in res[2])

        cur.execute("BEGIN")
        b = gl.Builder(cur, uuid.UUID("5d1e0a77-3c2b-4f19-8a6e-2b7c9d0e0099"))
        b.auth_user = lambda uid, email, pw=None: cur.execute("INSERT INTO auth.users (id) VALUES (%s) ON CONFLICT DO NOTHING", (uid,))
        director = b.staff("dir1", "Dee Director")
        fall = b.term()
        course = b.course("phys-907", "Made-up Physics G")
        co = b.offering(course, fall, True)
        b.assign(director, co, "director")
        sec = b.section(co, "M1A", ["M"])

        hw = b.item(course, co, "hw-doc", "Made up homework", 2, kind="homework", paths=[Q])
        b.question(hw, "q1", "numeric", 2)
        typed = b.item(course, co, "typed-doc", "Made up preflight", 2, kind="preflight", paths=[{"modality": "written"}])
        tutor = {"modality": "interactive", "content": {"artifact_url": PAGE + "both-doc-interactive"}}
        both = b.item(course, co, "both-doc", "Made up both", 2, kind="preflight", paths=[{"modality": "written"}, tutor])
        for item in (hw, typed, both):
            b.publish(item)
        cur.execute("INSERT INTO tutor_bundles (activity_slug, lesson, bundle_sha256, bundle) VALUES (%s, 'made-up', %s, '{}')",
                    ("both-doc-interactive", "a" * 64))

        enr_a, cadet_a = b.cadet(3000990991, "Ann Cadet", sec)
        enr_b, cadet_b = b.cadet(3000990992, "Bob Cadet", sec)
        enr_c, cadet_c = b.cadet(3000990993, "Cy Cadet", sec)
        sub_hw_a = b.work(enr_a, hw, "draft")
        sub_typed_a = b.work(enr_a, typed, "draft")
        # Committed on the written path of "both": one with only a statement, one with a real answer too.
        sub_both_b = b.work(enr_b, both, "committed")
        cur.execute("INSERT INTO submission_activities (submission_id, activity_id, content) VALUES (%s, %s, %s)",
                    (sub_both_b, both["activities"][0], json.dumps({"q1": "", "q2": " ", "documentation": "None."})))
        sub_both_c = b.work(enr_c, both, "committed")
        cur.execute("INSERT INTO submission_activities (submission_id, activity_id, content) VALUES (%s, %s, %s)",
                    (sub_both_c, both["activities"][0], json.dumps({"q2": "My made-up answer.", "documentation": "None."})))
        # A blank commit with no statement, the control: its no-submission zero has always been a counted zero.
        enr_d, _ = b.cadet(3000990994, "Di Cadet", sec)
        sub_both_d = b.work(enr_d, both, "committed")
        cur.execute("INSERT INTO submission_activities (submission_id, activity_id, content) VALUES (%s, %s, %s)",
                    (sub_both_d, both["activities"][0], json.dumps({"q1": "", "q2": " "})))
        for enr, sub in ((enr_b, sub_both_b), (enr_d, sub_both_d)):
            b.grade(enr, both, 0, final=True, source="ai_suggested", submission=sub,
                    diagnostic=json.dumps({"no_submission": True}))
        cur.execute("COMMIT")
        hw_act, typed_act = hw["activities"][0], typed["activities"][0]

        def cell(enr):
            return one("SELECT state FROM app._cells_at(%s, 'final', now()) WHERE enrollment_id = %s "
                       "AND assignment_offering_id = %s", (co, enr, both["ao"]))

        save = lambda who, sub, act, patch, **k: s.attempt(who, SAVE, (sub, act, json.dumps(patch)), **k)  # noqa: E731
        read = lambda who, item, **k: s.attempt(who, READ, (item["ao"],), **k)  # noqa: E731

        print("\n=== BEFORE 099 ===")
        t.chk("a statement on the auto-checked path is refused",
              err(save(cadet_a, sub_hw_a, hw_act, {"documentation": "None."}), "22023", "not the written activity"))
        t.chk("the study-file setup holds: a statement-only commit gets the study file under 098 (the gap 099 closes)",
              s.attempt(director, "SELECT app.put_study_file(%s, %s::jsonb)", ("both-doc-interactive", json.dumps(STUDY)), keep=True)[0] == "ok"
              and s.attempt(cadet_b, GET_STUDY, (both["ao"],))[1].get("status") == "ok")

        t.chk("gradebook, before 099: a statement-only commit's no-submission zero is NOT the blank commit's state",
              cell(enr_b) != cell(enr_d))

        f0 = fingerprint()
        print("\n=== APPLY 099 ===")
        t.chk("099 applies", s.apply_file(M99))
        f1 = fingerprint()
        t.chk("the fingerprint now differs from before", f1 != f0)

        t.chk("a cadet saves a statement on the auto-checked path",
              save(cadet_a, sub_hw_a, hw_act, {"documentation": "None."}, keep=True)[0] == "ok")
        t.chk("...and reads it back", read(cadet_a, hw) == ("ok", "None."))
        t.chk("a new statement replaces it",
              save(cadet_a, sub_hw_a, hw_act, {"documentation": "I asked a classmate about q1."}, keep=True)[0] == "ok")
        t.chk("...and reads back the new one", read(cadet_a, hw) == ("ok", "I asked a classmate about q1."))
        t.chk("the row holds the statement and nothing else",
              one("SELECT content FROM app.submission_activities WHERE submission_id = %s AND activity_id = %s",
                  (sub_hw_a, hw_act)) == {"documentation": "I asked a classmate about q1."})
        bad = [("an answer key", {"q1": "5"}), ("an answer key beside the statement", {"documentation": "x", "q1": "5"}),
               ("an empty patch", {}), ("a number", {"documentation": 5}), ("null", {"documentation": None}),
               ("over 4000 characters", {"documentation": "x" * 4001})]
        for label, patch in bad:
            t.chk(f"refused on the auto-checked path: {label}", err(save(cadet_a, sub_hw_a, hw_act, patch), "22023"))
        t.chk("exactly 4000 characters is accepted", save(cadet_a, sub_hw_a, hw_act, {"documentation": "y" * 4000})[0] == "ok")
        t.chk("no refusal changed the row",
              one("SELECT content->>'documentation' FROM app.submission_activities WHERE submission_id = %s", (sub_hw_a,))
              == "I asked a classmate about q1.")
        t.chk("another cadet cannot save into this submission",
              err(save(cadet_b, sub_hw_a, hw_act, {"documentation": "x"}), "42501"))
        t.chk("another cadet reads ''", read(cadet_b, hw) == ("ok", ""))
        t.chk("staff read ''", read(director, hw) == ("ok", ""))
        t.chk("an assignment nobody has reads ''", s.attempt(cadet_a, READ, (str(uuid.uuid4()),)) == ("ok", ""))
        t.chk("the typed path reads '' through this function (it is for auto-checked homework only)", read(cadet_a, typed) == ("ok", ""))
        t.chk("a visitor has no right to call it", read(None, hw, role="anon")[1] == "42501")
        t.chk("the typed path still takes any answer key, the statement included",
              save(cadet_a, sub_typed_a, typed_act, {"q1": "made up", "documentation": "None."}, keep=True)[0] == "ok")
        t.chk("...merged into one row",
              one("SELECT content FROM app.submission_activities WHERE submission_id = %s", (sub_typed_a,))
              == {"q1": "made up", "documentation": "None."})
        t.chk("a committed submission still refuses a save",
              err(save(cadet_b, sub_both_b, both["activities"][0], {"documentation": "x"}), "P0001"))
        t.chk("a commit whose only text is the statement no longer gets the study file",
              s.attempt(cadet_b, GET_STUDY, (both["ao"],)) == ("ok", {"status": "not_found"}))
        r = s.attempt(cadet_c, GET_STUDY, (both["ao"],))
        t.chk("a commit with a real answer still gets it", r[0] == "ok" and r[1].get("status") == "ok")

        t.chk("gradebook: a statement-only commit's no-submission zero is now the blank commit's state",
              cell(enr_b) == cell(enr_d) and cell(enr_b) is not None)

        print("\n=== ROLLBACK 099 ===")
        t.chk("the rollback applies", s.apply_file(R99, rollback=True))
        t.chk("the fingerprint is identical to the one taken before", fingerprint() == f0)
        t.chk("...and the gradebook reads as before 099 again", cell(enr_b) != cell(enr_d))
        print("\n=== RE-APPLY 099 ===")
        t.chk("099 re-applies", s.apply_file(M99))
        t.chk("the fingerprint is identical to the first apply", fingerprint() == f1)
    finally:
        s.close()
    print(f"\n{t.p} passed, {t.f} failed")
    return 0 if t.f == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
