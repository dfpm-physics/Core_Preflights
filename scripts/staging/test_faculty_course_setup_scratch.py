#!/usr/bin/env python3
"""Prove migration 091 (any faculty member sets up and directs a course) on a THROWAWAY database. Staging itself is not touched.

Builds schema `app` through 088 (023 included) in a database of its own, loads invented rows, then:

  BEFORE      a faculty member with no course cannot make a course; a director cannot switch an offering inactive (043).
  APPLY 091   a faculty member with no course makes a new course and its offering and is its director; makes it active;
              an instructor of a course makes a new term of it (the take-over case) and directs it; cannot make it active while the
              old term is active, and can once the old term's director has switched that one off; a second offering of
              one course in one term, a bad code, an empty title, a term or course that does not exist are refused; a
              cadet, an anonymous caller and a faculty member who must still change a default password are refused; an
              instructor still cannot change the offering or its sections; deleting an offering is still refused to a
              director; a director can still add a cadet and change the cadet's name, but not the cadet's sign-in link,
              not even for a cadet they enrolled from another course; an administrator and a server-side connection can.
  ROLLBACK    the function and the guard are gone, a director is refused the active flag again, and the fingerprint is
              IDENTICAL to the one taken before; rows made meanwhile stay.
  (A new term of an EXISTING course is refused to a faculty member who has never taught or directed it, and allowed to
  one of its instructors and to an administrator.)
  RE-APPLY    the fingerprint is IDENTICAL to the first apply.

Sessions are simulated: the `authenticated` role plus `request.jwt.claims`. This cannot show the real REST path.
SAFETY  Staging server only (db_target.py refuses anything else). One database, dropped afterwards. Invented names; no id
is printed. Never prints a password or the connection string.

Usage:  python scripts/staging/test_faculty_course_setup_scratch.py --expect-ref <staging_ref>
Exit 0 only when every check passed.
"""
import argparse
import sys
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import v2_gate_lib as gl  # noqa: E402
import schema_fingerprint as fpr  # noqa: E402
from scratch_lib import Scratch, Tally  # noqa: E402

M91, R91 = "091_faculty_course_setup.sql", "091_faculty_course_setup_ROLLBACK.sql"
FN = "SELECT app.create_course_offering(p_term_id => %s, p_course_id => %s, p_code => %s, p_title => %s, p_active => %s)"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--expect-ref", required=True)
    args = ap.parse_args()
    s = Scratch("scratch_fcs", args.expect_ref, before="091", skip=())
    t = Tally()
    try:
        if not s.build():
            return 1
        cur, one = s.cur, s.one

        def fingerprint():
            c = s.conn.cursor()
            lines = []
            for kind, sql in fpr.QUERIES:
                c.execute(sql)
                for row in c.fetchall():
                    lines.append(kind + " | " + " | ".join(" ".join(str(v).split()) for v in row))
            c.close()
            return lines

        def refused(res, text=None):
            return res[0] == "error" and (text is None or text in res[2])

        cur.execute("BEGIN")
        b = gl.Builder(cur, uuid.UUID("0c1f9e55-2d3a-4b6c-9e10-7f4a2b8c0091"))
        b.auth_user = lambda uid, email, pw=None: cur.execute("INSERT INTO auth.users (id) VALUES (%s) ON CONFLICT DO NOTHING", (uid,))
        admin = b.staff("admin", "Ada Admin", admin=True)
        director = b.staff("director", "Dee Director")
        instr = b.staff("instr", "Ian Instructor")
        faculty = b.staff("faculty", "Fay Faculty")          # a faculty member with no course at all
        fall = b.term()
        spring = b.term("spring-2027", "Spring 2027", "2027-01-06", "2027-05-14")
        course_a = b.course("phys-901", "Made-up Physics A")
        course_b = b.course("phys-902", "Made-up Physics B")
        co_a = b.offering(course_a, fall, True)
        co_b = b.offering(course_b, fall, True)
        b.assign(director, co_a, "director")
        b.assign(instr, co_a, "instructor")
        sec_a = b.section(co_a, "M1A", ["M"])
        sec_b = b.section(co_b, "M1A", ["M"])
        _, cadet_a = b.cadet(3000000901, "Cade Alpha", sec_a)
        _, cadet_b = b.cadet(3000000902, "Cade Bravo", sec_b)   # a cadet in a course the faculty member has nothing to do with
        cur.execute("COMMIT")

        def active(co):
            return one("SELECT is_active FROM course_offerings WHERE id = %s", (co,))

        # ============================ BEFORE =============================
        print("\n=== BEFORE 091 ===")
        f0 = fingerprint()
        r = s.attempt(faculty, "INSERT INTO app.courses (code, title) VALUES ('phys-990', 'x')")
        t.chk("a faculty member with no course cannot make a course", refused(r), r)
        r = s.attempt(director, "UPDATE app.course_offerings SET is_active = false WHERE id = %s", (co_a,))
        t.chk("a director cannot switch their offering inactive (043)", refused(r, "site administrator"), r)

        # ============================ APPLY ==============================
        print("\n=== APPLY 091 ===")
        t.chk("091 applies", s.apply_file(M91))
        f1 = fingerprint()
        t.chk("the fingerprint now differs from before", f1 != f0)

        # -- a brand-new course ------------------------------------------------------------------------------------
        r = s.attempt(faculty, FN, (spring, None, "phys-950", "Made-up Physics New", False), keep=True)
        t.chk("a faculty member with no course makes a new course and its offering", r[0] == "ok" and r[1], r)
        new_co = r[1] if r[0] == "ok" else None
        t.chk("...the course exists with that code", one("SELECT count(*) FROM courses WHERE code = 'phys-950'") == 1)
        t.chk("...and the caller is its director, offering-wide",
              one("SELECT count(*) FROM staff_assignments WHERE instructor_id = %s AND course_offering_id = %s "
                  "AND role = 'director' AND section_id IS NULL", (faculty, new_co)) == 1)
        t.chk("...and nobody else holds a staff row on it",
              one("SELECT count(*) FROM staff_assignments WHERE course_offering_id = %s", (new_co,)) == 1)
        t.chk("...and it starts not active", active(new_co) is False)
        r = s.attempt(faculty, "UPDATE app.course_offerings SET is_active = true WHERE id = %s", (new_co,), keep=True)
        t.chk("its director makes it active", r == ("ok", 1) and active(new_co) is True, r)
        r = s.attempt(faculty, "INSERT INTO app.sections (course_offering_id, code, meeting_days) VALUES (%s, 'M2A', ARRAY['M'])",
                      (new_co,), keep=True)
        t.chk("its director adds a section", r == ("ok", 1), r)

        # -- a new term of an existing course (the take-over case) -------------------------------------------------
        r = s.attempt(faculty, FN, (spring, course_a, None, None, False))
        t.chk("a faculty member who has never taught a course cannot start a new term of it",
              refused(r, "teaches or directs this course"), r)
        r = s.attempt(faculty, FN, (spring, course_b, None, None, False))
        t.chk("...not even of a course with no director at all", refused(r, "teaches or directs this course"), r)
        t.chk("...and neither attempt left an offering",
              one("SELECT count(*) FROM course_offerings WHERE term_id = %s AND course_id IN (%s, %s)", (spring, course_a, course_b)) == 0)
        r = s.attempt(instr, FN, (spring, course_a, None, None, False), keep=True)
        t.chk("an instructor of the course makes a new term of it (the take-over)", r[0] == "ok" and r[1], r)
        take_co = r[1] if r[0] == "ok" else None
        t.chk("...and directs it",
              one("SELECT count(*) FROM staff_assignments WHERE instructor_id = %s AND course_offering_id = %s AND role = 'director'",
                  (instr, take_co)) == 1)
        t.chk("...but is still only an instructor on the old term's offering",
              one("SELECT count(*) FROM staff_assignments WHERE instructor_id = %s AND course_offering_id = %s AND role = 'director'",
                  (instr, co_a)) == 0)
        r = s.attempt(instr, "UPDATE app.course_offerings SET is_active = false WHERE id = %s", (co_a,))
        t.chk("...and cannot switch the old term off (no row changes)", r == ("ok", 0) and active(co_a) is True, r)
        r = s.attempt(instr, "UPDATE app.course_offerings SET is_active = true WHERE id = %s", (take_co,))
        t.chk("the new term cannot be made active while the old one is", refused(r, "course_offerings_one_active"), r)
        r = s.attempt(director, FN, (spring, course_a, None, None, False))
        t.chk("a second offering of one course in one term is refused", refused(r, "course_offerings_unique"), r)
        r = s.attempt(director, "UPDATE app.course_offerings SET is_active = false WHERE id = %s", (co_a,), keep=True)
        t.chk("the old term's director switches it off", r == ("ok", 1) and active(co_a) is False, r)
        r = s.attempt(instr, "UPDATE app.course_offerings SET is_active = true WHERE id = %s", (take_co,), keep=True)
        t.chk("...and then the new term can be made active", r == ("ok", 1) and active(take_co) is True, r)
        r = s.attempt(admin, FN, (spring, course_b, None, None, False))
        t.chk("an administrator may start a new term of any course (rolled back)", r[0] == "ok" and r[1], r)

        # -- what is refused -----------------------------------------------------------------------------------------
        for label, params, text in (
                ("a code with capitals and a space", (spring, None, "Phys 951", "x", False), "course code"),
                ("an empty title", (spring, None, "phys-952", "  ", False), "course title"),
                ("a term that does not exist", (str(uuid.uuid4()), None, "phys-953", "x", False), "term"),
                ("a course that does not exist", (spring, str(uuid.uuid4()), None, None, False), "does not exist"),  # checked first
                ("an existing course code", (fall, None, "phys-901", "x", False), "courses_code")):
            t.chk(f"{label} is refused", refused(s.attempt(faculty, FN, params), text))
        t.chk("a cadet is refused", refused(s.attempt(cadet_a, FN, (spring, None, "phys-954", "x", False)), "faculty"))
        r = s.attempt(None, FN, (spring, None, "phys-955", "x", False), role="anon")
        t.chk("an anonymous caller is refused", refused(r, "permission denied"), r)
        r = s.attempt(faculty, FN, (spring, None, "phys-956", "x", False), claims_extra={"app_metadata": {"must_change_password": True}})
        t.chk("a faculty member who must still change a default password is refused", refused(r, "faculty"), r)
        t.chk("...and none of the refused attempts left a course",
              one("SELECT count(*) FROM courses WHERE code LIKE 'phys-95%%' AND code <> 'phys-950'") == 0)

        # -- inside a course: an instructor still cannot change settings ------------------------------------------
        r = s.attempt(instr, "UPDATE app.course_offerings SET is_active = true WHERE id = %s", (co_a,))
        t.chk("an instructor cannot change the offering (no row changes)", r == ("ok", 0), r)
        r = s.attempt(instr, "UPDATE app.sections SET code = 'X9Z' WHERE id = %s", (sec_a,))
        t.chk("an instructor cannot change a section (no row changes)", r == ("ok", 0), r)
        r = s.attempt(instr, "INSERT INTO app.staff_assignments (instructor_id, course_offering_id, role) VALUES (%s, %s, 'director')",
                      (instr, co_a))
        t.chk("an instructor cannot make themselves director", refused(r), r)

        # -- delete stays an administrator's -------------------------------------------------------------------------
        r = s.attempt(faculty, "DELETE FROM app.course_offerings WHERE id = %s", (new_co,))
        t.chk("a director still cannot delete their offering", refused(r, "site administrator"), r)
        r = s.attempt(admin, "DELETE FROM app.course_offerings WHERE id = %s", (new_co,))
        t.chk("an administrator can (rolled back)", r == ("ok", 1), r)

        # -- the cadet sign-in link --------------------------------------------------------------------------------
        sec_new = one("SELECT id FROM sections WHERE course_offering_id = %s AND code = 'M2A'", (new_co,))
        r = s.attempt(faculty, "INSERT INTO app.enrollments (student_id, section_id, status) VALUES (3000000902, %s, 'active')",
                      (sec_new,), keep=True)
        t.chk("a director enrolls a cadet from another course into their own course", r == ("ok", 1), r)
        r = s.attempt(faculty, "UPDATE app.students SET name = 'Cade B. Bravo' WHERE student_id = 3000000902")
        t.chk("...can change that cadet's name", r == ("ok", 1), r)
        r = s.attempt(faculty, "UPDATE app.students SET auth_user_id = %s WHERE student_id = 3000000902", (faculty,))
        t.chk("...but cannot point that cadet's row at another sign-in", refused(r, "site administrator"), r)
        r = s.attempt(faculty, "UPDATE app.students SET auth_user_id = NULL WHERE student_id = 3000000902")
        t.chk("...nor clear it", refused(r, "site administrator"), r)
        r = s.attempt(faculty, "INSERT INTO app.students (student_id, name) VALUES (3000000903, 'Cade Charlie')")
        t.chk("a director can add a cadet with no sign-in yet", r == ("ok", 1), r)
        r = s.attempt(faculty, "INSERT INTO app.students (student_id, name, auth_user_id) VALUES (3000000904, 'Cade Delta', %s)", (faculty,))
        t.chk("...but not a cadet already linked to a sign-in", refused(r, "site administrator"), r)
        t.chk("the cadet's link is unchanged", one("SELECT auth_user_id FROM students WHERE student_id = 3000000902") == cadet_b)
        r = s.attempt(admin, "UPDATE app.students SET auth_user_id = NULL WHERE student_id = 3000000902")
        t.chk("an administrator can change it (rolled back)", r == ("ok", 1), r)
        cur.execute("BEGIN")
        cur.execute("UPDATE students SET auth_user_id = NULL WHERE student_id = 3000000902")
        n = cur.rowcount
        cur.execute("ROLLBACK")
        t.chk("a server-side connection (the provisioning path) can change it", n == 1)

        # ============================ ROLLBACK ===========================
        print("\n=== ROLLBACK 091 ===")
        t.chk("the rollback applies", s.apply_file(R91, rollback=True))
        t.chk("the fingerprint is identical to the one taken before", fingerprint() == f0)
        t.chk("the function is gone", one("SELECT count(*) FROM pg_proc WHERE proname = 'create_course_offering'") == 0)
        r = s.attempt(instr, "UPDATE app.course_offerings SET is_active = false WHERE id = %s", (take_co,))
        t.chk("a director is refused the active flag again", refused(r, "site administrator"), r)
        r = s.attempt(faculty, "UPDATE app.students SET auth_user_id = NULL WHERE student_id = 3000000902")
        t.chk("the sign-in link guard is gone (the director's write goes through again)", r == ("ok", 1), r)
        t.chk("rows made meanwhile stay", one("SELECT count(*) FROM courses WHERE code = 'phys-950'") == 1)

        # ============================ RE-APPLY ===========================
        print("\n=== RE-APPLY 091 ===")
        t.chk("091 re-applies", s.apply_file(M91))
        t.chk("the fingerprint is identical to the first apply", fingerprint() == f1)
    finally:
        s.close()
    print(f"\n{t.p} passed, {t.f} failed")
    return 0 if t.f == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
