#!/usr/bin/env python3
"""Prove migration 098 (study files) on a THROWAWAY database. Staging itself is not touched.

Builds schema `app` through 094 in a database of its own, then adds the two tables of migration 095 that 097 and 098 read,
taken from the text of 095 itself (the rest of 095 and 096 needs Supabase Vault, which a throwaway database does not have),
then applies 097. Then, with invented rows:

  APPLY 098   a director of the course stores, replaces and removes a study file; a director of another course, an
              instructor, a cadet, a person held at the forced password change, a visitor and the server role cannot; a
              tutor with no PREP lesson and a written path are refused; every broken study file is refused and stores
              nothing; nobody signed in can read the table. A cadet gets the study file only once their own submission is
              committed with some work in it, by the written path or by the tutor; a draft, a blank or empty commit,
              another cadet, a dropped cadet, staff, a person held at the forced password change and a reopened submission
              get "not_found".
  ROLLBACK    the fingerprint is IDENTICAL to the one taken before 098.
  RE-APPLY    the fingerprint is IDENTICAL to the first apply.

Sessions are simulated: the `authenticated` role plus `request.jwt.claims`. This cannot show the real REST path.
SAFETY  Staging server only (db_target.py refuses anything else). One database, dropped afterwards. Invented names; no id
is printed. Never prints a password or the connection string.

Usage:  python scripts/staging/test_study_files_scratch.py --expect-ref <staging_ref>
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

M97 = "097_put_tutor_bundle.sql"
M98, R98 = "098_study_files.sql", "098_study_files_ROLLBACK.sql"
PUT = "SELECT app.put_study_file(%s, %s::jsonb)"
GET = "SELECT app.get_study_file(%s)"
PAGE = "https://example.test/site/gemini-course/lesson/tutor.html?slug="
STUDY = {"filename": "made-up-lesson-study.md", "markdown": "# Made-up study file\n\nInvented worked answers."}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--expect-ref", required=True)
    args = ap.parse_args()
    s = Scratch("scratch_sf", args.expect_ref, before="095")
    t = Tally()
    try:
        if not s.build() or not s.run("the two tables of 095", tables_of_095(), True):
            return 1
        if not s.apply_file(M97):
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

        def refused(res, text):
            return res[0] == "error" and text in res[2]

        cur.execute("BEGIN")
        b = gl.Builder(cur, uuid.UUID("5d1e0a77-3c2b-4f19-8a6e-2b7c9d0e0098"))
        b.auth_user = lambda uid, email, pw=None: cur.execute("INSERT INTO auth.users (id) VALUES (%s) ON CONFLICT DO NOTHING", (uid,))
        director = b.staff("dir1", "Dee Director")
        other = b.staff("dir2", "Don Director")
        instr = b.staff("instr", "Ian Instructor")
        admin = b.staff("admin", "Ada Admin", admin=True)
        fall = b.term()
        course, course2 = b.course("phys-905", "Made-up Physics E"), b.course("phys-906", "Made-up Physics F")
        co, co2 = b.offering(course, fall, True), b.offering(course2, fall, True)
        b.assign(director, co, "director")
        b.assign(instr, co, "instructor")
        b.assign(other, co2, "director")
        sec, sec2 = b.section(co, "M1A", ["M"]), b.section(co, "T1A", ["T"])

        def tutor_path(slug):
            return {"modality": "interactive", "content": {"artifact_url": PAGE + slug + "-interactive"}}

        # "both": written questions first, then the tutor. "tutor": the tutor only. "plain": a tutor with no study file.
        both = b.item(course, co, "both-x", "Made up both", 2, kind="preflight", paths=[{"modality": "written"}, tutor_path("both-x")])
        tut = b.item(course, co, "tutor-y", "Made up tutor", 2, kind="preflight", paths=[tutor_path("tutor-y")])
        plain = b.item(course, co, "plain-z", "Made up plain", 2, kind="preflight", paths=[tutor_path("plain-z")])
        b.item(course, co, "nob-w", "Made up no lesson", 2, kind="preflight", paths=[tutor_path("nob-w")])
        for item in (both, tut, plain):
            b.publish(item)
        for sl in ("both-x-interactive", "tutor-y-interactive", "plain-z-interactive"):
            cur.execute("INSERT INTO tutor_bundles (activity_slug, lesson, bundle_sha256, bundle) VALUES (%s, 'made-up', %s, '{}')",
                        (sl, "a" * 64))

        enr_a, cadet_a = b.cadet(3000990981, "Ann Cadet", sec)
        enr_b, cadet_b = b.cadet(3000990982, "Bob Cadet", sec)
        enr_c, cadet_c = b.cadet(3000990983, "Cy Cadet", sec2)
        enr_d, cadet_d = b.cadet(3000990984, "Di Cadet", sec, status="dropped")
        enr_e, cadet_e = b.cadet(3000990985, "Eve Cadet", sec)
        enr_f, cadet_f = b.cadet(3000990986, "Fay Cadet", sec)
        enr_g, cadet_g = b.cadet(3000990987, "Gus Cadet", sec)

        def work_row(sub, act, content=None, report=None):
            # As the owner: 048's freeze only stops a signed-in person.
            cur.execute("INSERT INTO submission_activities (submission_id, activity_id, content, report_markdown) "
                        "VALUES (%s, %s, %s, %s)", (sub, act, json.dumps(content) if content is not None else None, report))

        sub_a = b.work(enr_a, both, "committed")      # by the written path (activities[0] is written)
        work_row(sub_a, both["activities"][0], {"answers": {"q1": "", "q2": "My made-up answer."}})
        b.work(enr_a, tut, "draft")
        sub_b = b.work(enr_b, tut, "committed")       # by the tutor
        work_row(sub_b, tut["activities"][0], {"schema": 1}, "# Made-up report\n\nText.")
        sub_bp = b.work(enr_b, plain, "committed")
        work_row(sub_bp, plain["activities"][0], {"schema": 1}, "# Made-up report")
        sub_d = b.work(enr_d, both, "committed")
        work_row(sub_d, both["activities"][0], {"answers": {"q1": "x"}})
        b.work(enr_e, tut, "committed")               # a blank commit: no work row at all
        sub_f = b.work(enr_f, both, "committed")      # written answers that are all blank
        work_row(sub_f, both["activities"][0], {"answers": {"q1": "", "q2": "   "}})
        sub_g = b.work(enr_g, both, "committed")      # work only on the path it was NOT committed on
        work_row(sub_g, both["activities"][1], {"schema": 1}, "# Practice report")
        cur.execute("COMMIT")

        f0 = fingerprint()
        print("\n=== APPLY 098 ===")
        t.chk("098 applies", s.apply_file(M98))
        f1 = fingerprint()
        t.chk("the fingerprint now differs from before", f1 != f0)
        put = lambda who, sl="both-x-interactive", f=STUDY, **k: s.attempt(who, PUT, (sl, json.dumps(f)), **k)  # noqa: E731
        get = lambda who, item, **k: s.attempt(who, GET, (item["ao"] if isinstance(item, dict) else item,), **k)  # noqa: E731

        NOT_YOURS = "only store a study file for a tutor in a course you direct"
        for who, label in ((other, "a director of another course"), (instr, "an instructor of the course"), (cadet_a, "a cadet of the course")):
            t.chk(f"{label} cannot store one", refused(put(who), NOT_YOURS))
        t.chk("a signed-in stranger cannot", refused(put(str(uuid.uuid4())), NOT_YOURS))
        t.chk("a tutor id nobody has gets the same answer", refused(put(director, "nobody-has-this"), NOT_YOURS))
        t.chk("a written path gets the same answer", refused(put(director, "both-x-written"), NOT_YOURS))
        t.chk("a person held at the forced password change cannot",
              refused(put(director, claims_extra={"app_metadata": {"must_change_password": True}}), NOT_YOURS))
        t.chk("a visitor has no right to call it", put(None, role="anon")[1] == "42501")
        t.chk("the server role has no right to call it", put(None, role="service_role")[1] == "42501")
        t.chk("a tutor with no PREP lesson is refused", refused(put(director, "nob-w-interactive"), "has no PREP lesson"))

        bad = [("a list", []), ("a number", 3), ("no name", {"markdown": "x"}), ("no text", {"filename": "a.md"}),
               ("a name with a path", {**STUDY, "filename": "../a.md"}), ("a name that is not Markdown", {**STUDY, "filename": "a.html"}),
               ("a name that is a number", {**STUDY, "filename": 5}), ("empty text", {**STUDY, "markdown": ""}),
               ("text over 500 KB", {**STUDY, "markdown": "é" * 250001})]
        for label, f in bad:
            r = put(director, f=f)
            t.chk(f"refused: {label}", r[0] == "error" and r[1] == "22023", r)
        t.chk("no refusal stored anything", one("SELECT count(*) FROM app.study_files") == 0)

        t.chk("a director stores one", put(director, keep=True)[1] == {"status": "stored"})
        t.chk("the same one again changes nothing", put(director)[1] == {"status": "same"})
        t.chk("an administrator may too", put(admin)[1] == {"status": "same"})
        t.chk("a new one replaces it", put(director, f={**STUDY, "markdown": "# New"}, keep=True)[1] == {"status": "replaced"})
        t.chk("null removes it", put(director, f=None, keep=True)[1] == {"status": "removed"})
        t.chk("null again: there is none", put(director, f=None)[1] == {"status": "none"})
        t.chk("stored again", put(director, keep=True)[1] == {"status": "stored"})
        t.chk("the tutor-only lesson gets one too", put(director, "tutor-y-interactive", keep=True)[1] == {"status": "stored"})
        for who, label in ((director, "a director"), (admin, "an administrator"), (cadet_a, "a cadet")):
            t.chk(f"{label} cannot read the table", s.attempt(who, "SELECT count(*) FROM app.study_files")[1] == "42501")
            t.chk(f"{label} cannot write the table",
                  s.attempt(who, "DELETE FROM app.study_files")[1] == "42501")

        ok = lambda r: r[0] == "ok" and r[1].get("status") == "ok" and r[1].get("markdown") == STUDY["markdown"]  # noqa: E731
        nf = lambda r: r[0] == "ok" and r[1] == {"status": "not_found"}  # noqa: E731
        t.chk("a cadet who submitted by the written path gets it", ok(get(cadet_a, both)))
        t.chk("...with its name", get(cadet_a, both)[1].get("filename") == STUDY["filename"])
        t.chk("a cadet who submitted by the tutor gets it", ok(get(cadet_b, tut)))
        t.chk("a cadet with a draft does not", nf(get(cadet_a, tut)))
        t.chk("a cadet who committed with no work does not", nf(get(cadet_e, tut)))
        t.chk("a cadet who committed blank answers does not", nf(get(cadet_f, both)))
        t.chk("work on the other path does not count", nf(get(cadet_g, both)))
        t.chk("a cadet who has not submitted does not", nf(get(cadet_b, both)))
        t.chk("a cadet of another section who has not submitted does not", nf(get(cadet_c, both)))
        t.chk("a dropped cadet does not, though they submitted", nf(get(cadet_d, both)))
        t.chk("a lesson with no study file gives nothing", nf(get(cadet_b, plain)))
        t.chk("an assignment nobody has gives the same answer", nf(get(cadet_a, str(uuid.uuid4()))))
        for who, label in ((director, "a director"), (instr, "an instructor"), (admin, "an administrator"), (str(uuid.uuid4()), "a stranger")):
            t.chk(f"{label} does not get it", nf(get(who, both)))
        t.chk("a person held at the forced password change does not",
              nf(get(cadet_a, both, claims_extra={"app_metadata": {"must_change_password": True}})))
        t.chk("a visitor has no right to call it", get(None, both, role="anon")[1] == "42501")
        # Only the status matters to 098. (A real reopen also clears the choice and names the instructor; 006 checks that.)
        cur.execute("UPDATE app.submissions SET status = 'draft' WHERE id = %s", (sub_a,))
        t.chk("a reopened submission does not, until it is submitted again", nf(get(cadet_a, both)))

        print("\n=== ROLLBACK 098 ===")
        t.chk("the rollback applies", s.apply_file(R98, rollback=True))
        t.chk("the fingerprint is identical to the one taken before", fingerprint() == f0)
        print("\n=== RE-APPLY 098 ===")
        t.chk("098 re-applies", s.apply_file(M98))
        t.chk("the fingerprint is identical to the first apply", fingerprint() == f1)
    finally:
        s.close()
    print(f"\n{t.p} passed, {t.f} failed")
    return 0 if t.f == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
