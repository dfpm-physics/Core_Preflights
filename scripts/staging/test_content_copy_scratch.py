#!/usr/bin/env python3
"""Prove content_copy.py on two THROWAWAY databases on the staging server. Every row here is invented.

  copysrc_*  stands in for staging: a real term (from real_terms.json) with two courses, an unlisted term, a test- slug,
             figures, part sets, keys written by staff, letter scales, settings, due dates, an origin assignment.
  copytgt_*  stands in for the restore of production: the same staff under OTHER ids (mapped by email), an equal course
             phys-215 under another id (matched), an equal assignment preflight-02 with its own written activity (reused),
             and the origin assignment.

Checks: a dry run writes nothing; --commit inserts and reads back; a second --commit inserts nothing and changes no
target row; each refusal (changed source row, activity slug already on the target, a slug on the production list,
an unmapped staff member, a course that differs, the production ref without and with a wrong confirmation, staging's own
database as the target) writes nothing. Figure copying to a different project is proven with a stand-in HTTP layer
(no second project exists to copy to). Both databases are dropped at the end.

  py -3.14 scripts/staging/test_content_copy_scratch.py --expect-ref <staging ref>
ENVIRONMENT  STAGING_DB_URL (never printed).
"""
import argparse
import hashlib
import io
import os
import sys
import tempfile
import uuid
from contextlib import redirect_stdout
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import content_copy as cc  # noqa: E402
import real_guard  # noqa: E402
import scratch_build_check as sbc  # noqa: E402
import scratch_lib  # noqa: E402
from rollover_rehearse import VAULT_STUB  # noqa: E402

# Migration 095 needs Supabase Vault, which a throwaway database lacks: build with the rehearsal's stand-in for it.
sbc.AUTH_STUB = sbc.AUTH_STUB + VAULT_STUB
REPO = HERE.parents[1]
REAL = real_guard.load_real_terms()[0]
FIG = "phys-999/hw1-q1.png"
FIG_URL = cc.storage_base(cc.STAGING_REF) + FIG
SNAP_ROOT = REPO / "_snapshots" / "test-copy"


def u():
    return str(uuid.uuid4())


def auth_email(sc):
    sc.cur.execute("ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email text")


def staff(sc, email, name):
    i = u()
    sc.cur.execute("INSERT INTO auth.users (id, email) VALUES (%s, %s)", (i, email))
    sc.cur.execute("INSERT INTO app.instructors (id, name) VALUES (%s, %s)", (i, name))
    return i


def ins(sc, table, **cols):
    cols.setdefault("id", u())
    names = ", ".join(cols)
    sc.cur.execute(f"INSERT INTO app.{table} ({names}) VALUES ({', '.join(['%s'] * len(cols))})",  # noqa: S608
                   tuple(cols.values()))
    return cols["id"]


def build_all(s):
    """Every migration: through 094 as prep_app_owner, 095 and 096 as the connecting role (they need Vault, here the
    stand-in), the rest as prep_app_owner again."""
    if not s.build():
        return False
    import install_staging as ins
    for f in ins.migration_files(None):
        if f.name[:3] < "095":
            continue
        owner = f.name[:3] not in ("095", "096")
        if not s.run(f.name, f.read_text(encoding="utf-8"), owner):
            return False
    s.cur.execute("SET search_path = app, public, extensions")
    return True


def build_target(sc):
    auth_email(sc)
    ids = {"A": staff(sc, "alpha@invented.example", "Alpha Person"), "B": staff(sc, "beta@invented.example", "Beta Person")}
    c215 = ins(sc, "courses", code="phys-215", title="Physics 215", department="Physics")
    ins(sc, "terms", code="fall-2026", label="Fall 2026")
    p02 = ins(sc, "assignments", course_id=c215, kind_id="preflight", slug="preflight-02", title="Preflight 2")
    ins(sc, "activities", assignment_id=p02, modality="written", slug="preflight-02-written-prod", title="P2")
    ins(sc, "assignments", course_id=c215, kind_id="preflight", slug="preflight-03-old", title="Preflight 3 (old)")
    return ids


def build_source(sc):
    auth_email(sc)
    A, B = staff(sc, "alpha@invented.example", "Alpha Person"), staff(sc, "beta@invented.example", "Beta Person")
    real = ins(sc, "terms", code=REAL, label="Real term (invented content)")
    fall = ins(sc, "terms", code="fall-2026", label="Fall 2026")
    c215 = ins(sc, "courses", code="phys-215", title="Physics 215", department="Physics")
    c999 = ins(sc, "courses", code="phys-999", title="Physics 999 (invented)", department="Physics")
    o215 = ins(sc, "course_offerings", course_id=c215, term_id=real)
    o999 = ins(sc, "course_offerings", course_id=c999, term_id=real)
    ofall = ins(sc, "course_offerings", course_id=c215, term_id=fall)
    s1_ = ins(sc, "sections", course_offering_id=o215, code="S1", meeting_days=["M"])
    ins(sc, "sections", course_offering_id=o215, code="S2", meeting_days=["T"])
    ins(sc, "sections", course_offering_id=ofall, code="F1", meeting_days=["M"])
    # reused container: same slug and content as the target's; a NEW interactive activity (the target has written only)
    p02 = ins(sc, "assignments", course_id=c215, kind_id="preflight", slug="preflight-02", title="Preflight 2")
    a02 = ins(sc, "activities", assignment_id=p02, modality="interactive", slug="phys215-p02-spring-1a2b3c4d",
              title="P2 tutor", content='{"artifact_url": "https://example.org/invented"}')
    ao02 = ins(sc, "assignment_offerings", course_offering_id=o215, assignment_id=p02, grading_mode="effort")
    sc.cur.execute("INSERT INTO app.offering_activities (assignment_offering_id, activity_id) VALUES (%s, %s)", (ao02, a02))
    sc.cur.execute("INSERT INTO app.assignment_due_dates (assignment_offering_id, section_id, due_at) VALUES "
                   "(%s, %s, '2027-01-12 06:59:59+00')", (ao02, s1_))
    # an origin outside the real term
    old = ins(sc, "assignments", course_id=c215, kind_id="preflight", slug="preflight-03-old", title="Preflight 3 (old)")
    ins(sc, "assignment_offerings", course_offering_id=ofall, assignment_id=old)
    p03 = ins(sc, "assignments", course_id=c215, kind_id="preflight", slug="preflight-03", title="Preflight 3",
              origin_assignment_id=old)
    a03 = ins(sc, "activities", assignment_id=p03, modality="written", slug="preflight-03-written-spring", title="P3")
    ao03 = ins(sc, "assignment_offerings", course_offering_id=o215, assignment_id=p03)
    sc.cur.execute("INSERT INTO app.offering_activities (assignment_offering_id, activity_id) VALUES (%s, %s)", (ao03, a03))
    # a new course: questions with a figure, keys written by staff, a part set, scales and settings
    hw = ins(sc, "assignments", course_id=c999, kind_id="homework", slug="hw-1", title="Homework 1")
    aq = ins(sc, "activities", assignment_id=hw, modality="questions", slug="phys999-hw-1-questions", title="HW1",
             content='{"note": "see ' + FIG_URL + '"}')
    q1 = ins(sc, "questions", activity_id=aq, qid="q1", format="numeric", points=1, prompt_md="Invented.", figure_url=FIG_URL)
    q2 = ins(sc, "questions", activity_id=aq, qid="q2", format="numeric", points=1, prompt_md="Invented too.")
    ins(sc, "question_keys", question_id=q1, value=3.5, tol_abs=0.1, created_by=A)
    ins(sc, "question_keys", question_id=q2, value=0, tol_abs=0.01, created_by=B, checked_by=A)
    ps = ins(sc, "part_sets", course_offering_id=o999, title="Lab 1")
    aohw = ins(sc, "assignment_offerings", course_offering_id=o999, assignment_id=hw, part_set_id=ps, points_possible=10,
               grading_mode="points")
    sc.cur.execute("INSERT INTO app.offering_activities (assignment_offering_id, activity_id, delivery, grading) "
                   "VALUES (%s, %s, 'online_questions', 'auto_checked')", (aohw, aq))
    sc.cur.execute("INSERT INTO app.letter_scales (course_offering_id, lines, created_by) "
                   "SELECT %s, d.lines, %s FROM app.default_letter_scale() d", (o999, B))
    sc.cur.execute("INSERT INTO app.course_offering_settings (course_offering_id, incoming_gpa) VALUES (%s, 3.0)", (o999,))
    ins(sc, "staff_assignments", instructor_id=A, course_offering_id=o215, role="director")
    ins(sc, "staff_assignments", instructor_id=B, course_offering_id=o215, section_id=s1_, role="instructor")
    # skipped: a test- slug under the real term
    tl = ins(sc, "assignments", course_id=c215, kind_id="preflight", slug="test-lesson-01", title="Test")
    ins(sc, "assignment_offerings", course_offering_id=o215, assignment_id=tl)
    return {"A": A, "B": B, "c215": c215, "o215": o215, "aq": aq}


def content_fp(sc):
    out = {}
    for t in cc.TABLES:
        sc.cur.execute("SELECT md5(coalesce(string_agg(h, ',' ORDER BY h), '')) FROM "  # noqa: S608 -- fixed names
                       f"(SELECT md5(to_jsonb(x)::text) AS h FROM app.{t} x) s")
        out[t] = sc.cur.fetchone()[0]
    return out


def fake_http(store):
    """Stand-in for Storage: staging's public object exists; a target accepts one upload per path."""
    def http(method, url, data=None, headers=None, timeout=30):
        if method == "GET" and url.startswith(cc.storage_base(cc.STAGING_REF)):
            return 200, b"invented-figure-bytes", "image/png"
        if method == "POST":
            if url in store:
                return 409, b"", ""
            store[url] = data
            return 200, b"", ""
        if method == "GET":
            path = url.split(f"/public/{cc.BUCKET}/", 1)[1]
            for k, v in store.items():
                if k.endswith("/" + cc.BUCKET + "/" + path):
                    return 200, v, "image/png"
            return 404, b"", ""
        return 500, b"", ""
    return http


def run(args, env, confirm=lambda p: None, http=None):
    buf = io.StringIO()
    with redirect_stdout(buf):
        code = cc.main(args, environ=env, confirm=confirm, out=print, http_fn=http or fake_http({}))
    return code, buf.getvalue()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--expect-ref", required=True)
    ap.add_argument("--verbose", action="store_true")
    a = ap.parse_args()
    T = scratch_lib.Tally()
    order = [r["id"] for r in cc.origin_order([{"id": "c", "origin_assignment_id": "b"},
                                                  {"id": "b", "origin_assignment_id": "a"}, {"id": "a"}])]
    T.chk("an inserted assignment goes after the inserted assignment it was copied from", order == ["a", "b", "c"], order)
    try:
        cc.origin_order([{"id": "x", "origin_assignment_id": "y"}, {"id": "y", "origin_assignment_id": "x"}])
        T.chk("an origin cycle is refused", False)
    except cc.Refusal:
        T.chk("an origin cycle is refused", True)
    env = dict(os.environ)
    src = tgt = None
    try:
        src = scratch_lib.Scratch("copysrc", a.expect_ref, before="095")
        tgt = scratch_lib.Scratch("copytgt", a.expect_ref, before="095")
        if not (build_all(src) and build_all(tgt)):
            T.chk("both scratch databases build", False)
            return 1
        build_target(tgt)
        sids = build_source(src)
        base = ["--target-ref", cc.STAGING_REF, "--target-db", tgt.name, "--source-db", src.name,
                "--snapshot-root", str(SNAP_ROOT)]

        def show(out):
            if a.verbose:
                print("    | " + out.replace("\n", "\n    | "))

        print("\n-- dry run")
        before = content_fp(tgt)
        code, out = run(base, env)
        show(out)
        T.chk("a dry run exits 0", code == 0, out[-400:])
        T.chk("a dry run writes nothing to the target", content_fp(tgt) == before)
        T.chk("the test- assignment is skipped", "test-lesson-01" in out and "skipped" in out)

        print("\n-- commit")
        code, out = run(base + ["--commit"], env)
        show(out)
        T.chk("--commit exits 0 and every table reads back", code == 0 and "every table reads back" in out, out[-600:])
        one = tgt.one
        T.chk("phys-215 is matched, not inserted (one row on the target)", one("SELECT count(*) FROM app.courses WHERE code='phys-215'") == 1)
        T.chk("phys-999 is inserted", one("SELECT count(*) FROM app.courses WHERE code='phys-999'") == 1)
        T.chk("the unlisted term is not copied as an offering",
              one("SELECT count(*) FROM app.course_offerings o JOIN app.terms t ON t.id=o.term_id WHERE t.code='fall-2026'") == 0)
        T.chk("preflight-02 is reused (one assignment row)",
              one("SELECT count(*) FROM app.assignments a JOIN app.courses c ON c.id=a.course_id "
                  "WHERE c.code='phys-215' AND a.slug='preflight-02'") == 1)
        T.chk("the new tutor sits under the reused container",
              one("SELECT count(*) FROM app.activities WHERE slug='phys215-p02-spring-1a2b3c4d' AND assignment_id = "
                  "(SELECT a.id FROM app.assignments a JOIN app.courses c ON c.id=a.course_id "
                  "WHERE c.code='phys-215' AND a.slug='preflight-02')") == 1)
        T.chk("no test- slug reached the target", one("SELECT count(*) FROM app.assignments WHERE slug LIKE 'test-%%'") == 0)
        T.chk("staff were mapped by email to the target's own ids",
              one("SELECT count(*) FROM app.staff_assignments sa JOIN auth.users u ON u.id = sa.instructor_id "
                  "WHERE u.email IN ('alpha@invented.example','beta@invented.example')") == 2
              and one("SELECT count(*) FROM app.staff_assignments WHERE instructor_id = %s", (sids["A"],)) == 0)
        T.chk("key authors were mapped too",
              one("SELECT count(*) FROM app.question_keys k JOIN auth.users u ON u.id = k.created_by") == 2)
        T.chk("the origin assignment was mapped by natural key",
              one("SELECT o.slug FROM app.assignments a JOIN app.assignments o ON o.id = a.origin_assignment_id "
                  "WHERE a.slug='preflight-03'") == "preflight-03-old")
        T.chk("no student, enrollment, submission or grade row exists on the target",
              one("SELECT (SELECT count(*) FROM app.students)+(SELECT count(*) FROM app.enrollments)"
                  "+(SELECT count(*) FROM app.submissions)+(SELECT count(*) FROM app.grades)") == 0)
        T.chk("a pre-copy snapshot of the target was written",
              any(p.name.startswith("pre-copy-" + tgt.name) for p in SNAP_ROOT.iterdir()))

        print("\n-- second commit (idempotent)")
        after1 = content_fp(tgt)
        code, out = run(base + ["--commit"], env)
        show(out)
        T.chk("a second --commit exits 0", code == 0, out[-400:])
        T.chk("and inserts nothing", "committed 0 row(s)" in out, out[-300:])
        T.chk("and changes no target row", content_fp(tgt) == after1)

        def refused(label, args_, env_=None, confirm=lambda p: None, setup=None, undo=None, want="REFUSED"):
            if setup:
                setup()
            fp = content_fp(tgt)
            code, out = run(args_, env_ or env, confirm)
            show(out)
            if undo:
                undo()
            T.chk(f"refused: {label}", code != 0 and want in out, out[-500:])
            T.chk(f"  and the target is unchanged ({label})", content_fp(tgt) == fp)

        print("\n-- refusals")
        refused("a source row changed after the copy", base + ["--commit"],
                setup=lambda: src.cur.execute("UPDATE app.activities SET title='Changed' WHERE id=%s", (sids["aq"],)),
                undo=lambda: src.cur.execute("UPDATE app.activities SET title='HW1' WHERE id=%s", (sids["aq"],)),
                want="differs from staging")

        def add_clash():
            hw2 = ins(src, "assignments", course_id=sids["c215"], kind_id="lab", slug="lab-9", title="Lab 9")
            ac = ins(src, "activities", assignment_id=hw2, modality="written", slug="preflight-02-written-prod")
            ao = ins(src, "assignment_offerings", course_offering_id=sids["o215"], assignment_id=hw2)
            src.cur.execute("INSERT INTO app.offering_activities (assignment_offering_id, activity_id) VALUES (%s,%s)", (ao, ac))
            add_clash.ids = (hw2, ac, ao)

        def drop_clash():
            hw2, ac, ao = add_clash.ids
            src.cur.execute("DELETE FROM app.assignment_offerings WHERE id=%s", (ao,))
            src.cur.execute("DELETE FROM app.assignments WHERE id=%s", (hw2,))
        refused("an activity slug already on the target", base, setup=add_clash, undo=drop_clash,
                want="already on the target")

        lst = Path(tempfile.mkdtemp()) / "prod-activities.txt"
        lst.write_text("slug\nphys999-hw-1-questions\n", encoding="utf-8")
        refused("a slug on production's list", base + ["--production-activity-slugs", str(lst)], want="already on production")

        def add_unmapped():
            c = staff(src, "gamma@invented.example", "Gamma Person")
            add_unmapped.sa = ins(src, "staff_assignments", instructor_id=c, course_offering_id=sids["o215"], role="instructor")
        refused("a staff member with no account on the target", base, setup=add_unmapped,
                undo=lambda: src.cur.execute("DELETE FROM app.staff_assignments WHERE id=%s", (add_unmapped.sa,)),
                want="create-instructor")
        refused("a course that differs from the target's", base,
                setup=lambda: src.cur.execute("UPDATE app.courses SET title='Physics 215 renamed' WHERE code='phys-215'"),
                undo=lambda: src.cur.execute("UPDATE app.courses SET title='Physics 215' WHERE code='phys-215'"),
                want="different")

        fake_prod = dict(env, PROD_URL=f"postgresql://postgres.{cc.PRODUCTION_REF}:x@aws-0-x.pooler.supabase.com:5432/postgres")  # allowlist-secret: invented test URL
        pargs = ["--target-ref", cc.PRODUCTION_REF, "--target-url-env", "PROD_URL"]
        refused("the production ref with no terminal to confirm", pargs, fake_prod, want="not confirmed")
        refused("the production ref with a wrong confirmation", pargs, fake_prod, confirm=lambda p: "yes", want="not confirmed")
        refused("staging's own database as the target",
                ["--target-ref", cc.STAGING_REF, "--target-url-env", "STAGING_DB_URL"], want="never the copy target")
        refused("staging's own database by --target-db", ["--target-ref", cc.STAGING_REF, "--target-db", "postgres"],
                want="never a copy target")
        refused("a URL that names another project than --target-ref",
                ["--target-ref", "abcdefghijklmnopqrst", "--target-url-env", "PROD_URL"], fake_prod, want="different project")

        print("\n-- figures to a different project (stand-in HTTP)")
        store = {}
        cc.copy_figures([FIG], "abcdefghijklmnopqrst", "k", True, lambda *_: None, fake_http(store))
        T.chk("a figure is uploaded once to the target bucket", len(store) == 1
              and next(iter(store)).startswith("https://abcdefghijklmnopqrst.supabase.co/storage/v1/object/lesson-figures/"))
        cc.copy_figures([FIG], "abcdefghijklmnopqrst", "k", True, lambda *_: None, fake_http(store))
        T.chk("a second run finds it there and reads it back equal", len(store) == 1)
        store2 = {f"https://abcdefghijklmnopqrst.supabase.co/storage/v1/object/lesson-figures/{FIG}": b"other bytes"}
        try:
            cc.copy_figures([FIG], "abcdefghijklmnopqrst", "k", True, lambda *_: None, fake_http(store2))
            T.chk("an object already there with other bytes is refused, never overwritten", False)
        except cc.Refusal:
            T.chk("an object already there with other bytes is refused, never overwritten",
                  next(iter(store2.values())) == b"other bytes")
        row = {"figure_url": FIG_URL, "content": {"x": ["see " + FIG_URL]}}
        new = cc.rewrite(row, cc.storage_base(cc.STAGING_REF), cc.storage_base("abcdefghijklmnopqrst"))
        T.chk("every staging figure URL is rewritten to the target, nested JSON included",
              cc.STAGING_REF not in str(new) and str(new).count("abcdefghijklmnopqrst") == 2)
        T.chk("figure paths are found in copied rows", cc.figure_paths({"questions": [row]}) == [FIG])

        print("\n-- the REAL staging content into a third scratch database (staging is only read)")
        real_tgt = scratch_lib.Scratch("copyreal", a.expect_ref, before="095")
        try:
            if not build_all(real_tgt):
                T.chk("the third scratch database builds", False)
            else:
                auth_email(real_tgt)
                # the restore of production carries every staff account; stand in for it with the same emails
                import psycopg2
                s = psycopg2.connect(env["STAGING_DB_URL"].strip(), connect_timeout=15)
                s.set_session(readonly=True)
                sc_ = s.cursor()
                sc_.execute("SELECT lower(u.email::text), i.name FROM app.instructors i JOIN auth.users u ON u.id = i.id")
                for email, name in sc_.fetchall():
                    staff(real_tgt, email, name)
                s.rollback()
                s.close()
                rbase = ["--target-ref", cc.STAGING_REF, "--target-db", real_tgt.name, "--snapshot-root", str(SNAP_ROOT)]
                code, out = run(rbase, env, http=cc.http)
                show(out)
                T.chk("real staging: a dry run plans the copy and exits 0", code == 0, out[-600:])
                code, out = run(rbase + ["--commit"], env, http=cc.http)
                show(out)
                T.chk("real staging: --commit copies and every table reads back",
                      code == 0 and "every table reads back" in out, out[-600:])
                fp = content_fp(real_tgt)
                code, out = run(rbase + ["--commit"], env, http=cc.http)
                show(out)
                T.chk("real staging: a second --commit inserts nothing and changes nothing",
                      code == 0 and "committed 0 row(s)" in out and content_fp(real_tgt) == fp, out[-400:])
        finally:
            real_tgt.close()
    finally:
        for sc in (src, tgt):
            if sc is not None:
                sc.close()
    print(f"\n{T.p} passed, {T.f} failed")
    return 1 if T.f else 0


if __name__ == "__main__":
    sys.exit(main())
