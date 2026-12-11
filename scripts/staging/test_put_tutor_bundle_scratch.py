#!/usr/bin/env python3
"""Prove migration 097 (put_tutor_bundle) on a THROWAWAY database. Staging itself is not touched.

Builds schema `app` through 094 in a database of its own, then adds the two tables of migration 095 that 097 reads, taken
from the text of 095 itself (the rest of 095 and 096 needs Supabase Vault, which a throwaway database does not have).
Then, with invented rows:

  APPLY 097   a director of the course stores a lesson; a director of another course, an instructor, a cadet, a person
              held at the forced password change, and a visitor cannot; every broken lesson is refused and stores
              nothing; a tutor whose link is not a PREP page is refused; a first lesson is refused when cadets already
              have work; replacing a lesson asks when conversations are open; nobody signed in can read a lesson.
  ROLLBACK    the fingerprint is IDENTICAL to the one taken before, and stored lessons stay.
  RE-APPLY    the fingerprint is IDENTICAL to the first apply.

Sessions are simulated: the `authenticated` role plus `request.jwt.claims`. This cannot show the real REST path.
SAFETY  Staging server only (db_target.py refuses anything else). One database, dropped afterwards. Invented names; no id
is printed. Never prints a password or the connection string.

Usage:  python scripts/staging/test_put_tutor_bundle_scratch.py --expect-ref <staging_ref>
Exit 0 only when every check passed.
"""
import argparse
import hashlib
import json
import re
import sys
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import v2_gate_lib as gl  # noqa: E402
import install_staging as ins  # noqa: E402
import schema_fingerprint as fpr  # noqa: E402
from scratch_lib import Scratch, Tally  # noqa: E402

M97, R97 = "097_put_tutor_bundle.sql", "097_put_tutor_bundle_ROLLBACK.sql"
CALL = "SELECT app.put_tutor_bundle(%s, %s::jsonb, %s)"
PAGE = "https://example.test/site/gemini-course/lesson/tutor.html?slug="


def bundle(mark="one", **over):
    cache = f"Invented tutor rules and lesson text, {mark}. " * 40
    b = {
        "lesson": "made-up-L01", "model": "gemini-3.8-flash", "generation_config": {}, "cache_text": cache,
        "bundle_sha256": hashlib.sha256(cache.encode()).hexdigest(), "identity_template": "Name {name}.",
        "start_text": "start", "clock_template": "{active_min} min", "clock_prefix": "c", "turn_reminder": "t",
        "app_note_pattern": "\\[([ ]*[Aa][Pp][Pp](?![a-z]))", "app_note_space": " ", "app_note_mark": "m", "joiner": "\n\n",
        "report_marker": "# R", "payload_fence": "p", "repair_text": "r", "wrap_up_text": "w", "report_now_text": "n",
        "close_rule": {"wrap_up_after_tutor_turns": 18, "report_now_after_tutor_turns": 22, "hard_cap_tutor_turns": 25},
        "objective_keys": [{"key": "a", "label": "A"}], "test_vectors": [1, 2],
    }
    for k, v in over.items():
        if v is KeyError:
            b.pop(k, None)
        else:
            b[k] = v
    return json.dumps(b)


def tables_of_095():
    """The CREATE TABLE statements of tutor_bundles and tutor_sessions, and their RLS, from 095's own text."""
    sql = next(f for f in ins.migration_files(None) if f.name.startswith("095_")).read_text(encoding="utf-8")
    out = ["SET search_path = app, public;"]
    for name in ("tutor_bundles", "tutor_sessions"):
        m = re.search(rf"^CREATE TABLE {name} \(.*?^\);", sql, flags=re.S | re.M)
        if not m:
            raise SystemExit(f"could not find CREATE TABLE {name} in migration 095")
        c = re.search(rf"^COMMENT ON TABLE {name} IS\n.*?;\n", sql, flags=re.S | re.M)
        out += [m.group(0), c.group(0) if c else "", f"ALTER TABLE {name} ENABLE ROW LEVEL SECURITY;",
                f"REVOKE ALL ON {name} FROM PUBLIC, anon, authenticated;"]
    return "\n".join(out)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--expect-ref", required=True)
    args = ap.parse_args()
    s = Scratch("scratch_tb", args.expect_ref, before="095")
    t = Tally()
    try:
        if not s.build() or not s.run("the two tables of 095", tables_of_095(), True):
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
        b = gl.Builder(cur, uuid.UUID("0c1f9e55-2d3a-4b6c-9e10-7f4a2b8c0097"))
        b.auth_user = lambda uid, email, pw=None: cur.execute("INSERT INTO auth.users (id) VALUES (%s) ON CONFLICT DO NOTHING", (uid,))
        director = b.staff("dir1", "Dee Director")
        other = b.staff("dir2", "Don Director")
        instr = b.staff("instr", "Ian Instructor")
        admin = b.staff("admin", "Ada Admin", admin=True)
        fall = b.term()
        course, course2 = b.course("phys-903", "Made-up Physics C"), b.course("phys-904", "Made-up Physics D")
        co, co2 = b.offering(course, fall, True), b.offering(course2, fall, True)
        b.assign(director, co, "director")
        b.assign(instr, co, "instructor")
        b.assign(other, co2, "director")
        sec = b.section(co, "M1A", ["M"])

        def tutor(slug, url, modality="interactive"):
            """An assignment with one path, whose activity slug is <slug>-<modality>."""
            return b.item(course, co, slug, "Made up " + slug, 2, kind="preflight",
                          paths=[{"modality": modality, "content": {"artifact_url": url} if url else {}}])

        tutor("k7f2m9x1q4ab", PAGE + "k7f2m9x1q4ab")
        tutor("claude-tutor", "https://claude.ai/public/artifacts/abc")
        tutor("no-link", None)
        tutor("written-one", PAGE + "written-one", "written")
        worked_on = tutor("worked-on", PAGE + "worked-on")
        enr, cadet = b.cadet(3000990097, "Cal Cadet", sec)
        sub = b.work(enr, worked_on, "draft")
        cur.execute("INSERT INTO submission_activities (submission_id, activity_id, content) VALUES (%s, %s, '{}')",
                    (sub, worked_on["activities"][0]))
        cur.execute("COMMIT")
        slug = "k7f2m9x1q4ab-interactive"

        f0 = fingerprint()
        print("\n=== APPLY 097 ===")
        t.chk("097 applies", s.apply_file(M97))
        f1 = fingerprint()
        t.chk("the fingerprint now differs from before", f1 != f0)
        call = lambda who, sl=slug, bun=None, rep=False, **k: s.attempt(who, CALL, (sl, bun if bun is not None else bundle(), rep), **k)  # noqa: E731

        NOT_YOURS = "only store a lesson for a tutor in a course you direct"
        for who, label in ((other, "a director of another course"), (instr, "an instructor of the course"), (cadet, "a cadet of the course")):
            t.chk(f"{label} cannot", refused(call(who), NOT_YOURS))
        t.chk("a signed-in stranger cannot", refused(call(str(uuid.uuid4())), NOT_YOURS))
        t.chk("a tutor id nobody has gets the same answer", refused(call(director, "nobody-has-this"), NOT_YOURS))
        t.chk("a person held at the forced password change cannot",
              refused(call(director, claims_extra={"app_metadata": {"must_change_password": True}}), NOT_YOURS))
        t.chk("a visitor has no right to call it", call(None, role="anon")[1] == "42501")
        t.chk("the server role has no right to call it", call(None, role="service_role")[1] == "42501")

        NOT_PAGE = "not a PREP tutor page"
        for sl in ("claude-tutor-interactive", "no-link-interactive", "written-one-written"):
            t.chk(f"a tutor with no PREP page is refused ({sl})", refused(call(director, sl), NOT_PAGE))

        bad = [("an empty object", "{}"), ("a list", "[]"), ("null", "null")]
        bad += [(f"no {k}", bundle(**{k: KeyError})) for k in
                ("lesson", "model", "cache_text", "bundle_sha256", "start_text", "report_now_text", "joiner", "generation_config",
                 "close_rule", "objective_keys")]
        bad += [("a changed lesson text", bundle(cache_text="x" * 2000)), ("a short lesson text", bundle(cache_text="x")),
                ("a model that is an address", bundle(model="gemini-x/../y")), ("a runaway pattern", bundle(app_note_pattern="(a+)+b")),
                ("a pattern with many repeats", bundle(app_note_pattern=".*.*.*x")),
                ("a lesson name that is too long", bundle(lesson="x" * 101)),
                ("a clock line with no minutes", bundle(clock_template="x")), ("text that is a number", bundle(start_text=3)),
                ("a fraction in the close rule", bundle(close_rule={"hard_cap_tutor_turns": 2.5})),
                ("a true in the close rule", bundle(close_rule={"hard_cap_wall_min": True})),
                ("a hard stop at the report", bundle(close_rule={"hard_cap_tutor_turns": 9, "report_now_after_tutor_turns": 9})),
                ("the same objective twice", bundle(objective_keys=[{"key": "a"}, {"key": "a"}])),
                ("an objective that is text", bundle(objective_keys=["a"])), ("no objectives", bundle(objective_keys=[])),
                ("a lesson over 1 MB", bundle(extra="x" * 1000001))]
        for label, text in bad:
            r = call(director, bun=text)
            t.chk(f"refused: {label}", r[0] == "error" and r[1] == "22023", r)
        t.chk("no refusal stored anything", one("SELECT count(*) FROM app.tutor_bundles") == 0)

        r = call(director, keep=True)
        t.chk("a director stores a lesson", r[0] == "ok" and r[1] == {"status": "stored", "open_conversations": 0}, r)
        t.chk("the builder's test data is left out", one("SELECT bundle ? 'test_vectors' FROM app.tutor_bundles") is False)
        t.chk("the same lesson again changes nothing", call(director)[1]["status"] == "same")
        t.chk("an administrator may too", call(admin)[1]["status"] == "same")
        t.chk("a change that keeps the lesson text is stored without asking",
              call(director, bun=bundle(turn_reminder="new"))[1] == {"status": "replaced", "open_conversations": 0})
        for who, label in ((director, "a director"), (admin, "an administrator"), (cadet, "a cadet")):
            t.chk(f"{label} cannot read a lesson", s.attempt(who, "SELECT count(*) FROM app.tutor_bundles")[1] == "42501")

        sess = ("INSERT INTO app.tutor_sessions (course_offering_id, activity_slug, auth_user_id, caller_role, bundle_sha256, model, "
                "identity_name, local_time, status) VALUES (%s, %s, %s, 'student', %s, 'm', 'n', 'l', %s)")
        sha = one("SELECT bundle_sha256 FROM app.tutor_bundles")
        cur.execute(sess, (co, slug, str(uuid.uuid4()), sha, "open"))
        cur.execute(sess, (co, slug, str(uuid.uuid4()), sha, "reported"))
        r = call(director, bun=bundle("two"), keep=True)
        t.chk("a new lesson asks while a conversation is open", r[1] == {"status": "needs_confirm", "open_conversations": 1}, r)
        t.chk("...and stored nothing", one("SELECT bundle_sha256 FROM app.tutor_bundles") == sha)
        r = call(director, bun=bundle("two"), rep=True, keep=True)
        t.chk("told yes, it replaces", r[1] == {"status": "replaced", "open_conversations": 1}, r)
        t.chk("...and the lesson is the new one", one("SELECT bundle_sha256 FROM app.tutor_bundles") != sha)

        t.chk("a first lesson is refused where cadets already have work",
              refused(call(director, "worked-on-interactive"), "cadets already have work"))

        print("\n=== ROLLBACK 097 ===")
        t.chk("the rollback applies", s.apply_file(R97, rollback=True))
        t.chk("the fingerprint is identical to the one taken before", fingerprint() == f0)
        t.chk("stored lessons stay", one("SELECT count(*) FROM app.tutor_bundles") == 1)
        print("\n=== RE-APPLY 097 ===")
        t.chk("097 re-applies", s.apply_file(M97))
        t.chk("the fingerprint is identical to the first apply", fingerprint() == f1)
    finally:
        s.close()
    print(f"\n{t.p} passed, {t.f} failed")
    return 0 if t.f == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
