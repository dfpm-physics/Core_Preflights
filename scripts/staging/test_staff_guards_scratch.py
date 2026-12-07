#!/usr/bin/env python3
"""Prove migration 093 (staff guards and two more credential events) on a THROWAWAY database. Staging itself is not touched.

Builds schema `app` through 092 (023 included) in a database of its own, loads invented rows, then:

  BEFORE      a director can write the retired role 'grader', and can leave the offering with no director; the
              credential log refuses the two new events.
  APPLY 093   a new 'grader' is refused to every request, an administrator's too; a person who already holds a 'grader'
              row keeps it, can be given another section as 'grader', and can be changed to instructor, but the row
              cannot be given to another person or moved to another course; a server-side connection may still write
              'grader'. A director may remove or demote another director, or themself, while a
              director remains; a request that leaves no director is refused, whether it deletes, demotes or moves the
              rows, in one statement or row by row, or by two directors removing each other at the same moment (two
              sessions); an administrator and a server-side connection may; deleting the
              offering still removes its staff rows. The log takes 'staff_login_created' and 'student_login_created'
              and still refuses an unknown event.
  ROLLBACK    both guards are gone and the fingerprint is IDENTICAL to the one taken before.
  RE-APPLY    the fingerprint is IDENTICAL to the first apply. Then, with a new-event row in the log, the rollback still
              applies (the old list goes back NOT VALID, and the row stays), and 093 applies again.

Sessions are simulated: the `authenticated` role plus `request.jwt.claims`. This cannot show the real REST path.
SAFETY  Staging server only (db_target.py refuses anything else). One database, dropped afterwards. Invented names; no id
is printed. Never prints a password or the connection string.

Usage:  python scripts/staging/test_staff_guards_scratch.py --expect-ref <staging_ref>
Exit 0 only when every check passed.
"""
import argparse
import sys
import threading
import time
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import v2_gate_lib as gl  # noqa: E402
import schema_fingerprint as fpr  # noqa: E402
import db_target  # noqa: E402
from scratch_lib import Scratch, Tally  # noqa: E402

M93, R93 = "093_staff_guards.sql", "093_staff_guards_ROLLBACK.sql"
DIRECTORS = "SELECT count(*) FROM staff_assignments WHERE course_offering_id = %s AND role = 'director'"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--expect-ref", required=True)
    args = ap.parse_args()
    s = Scratch("scratch_sg", args.expect_ref, before="093", skip=())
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

        def server(sql, params=()):
            """A server-side connection (the edge functions' path), rolled back. Returns ('ok', rowcount) or ('error', msg)."""
            cur.execute("BEGIN")
            try:
                cur.execute(sql, params)
                res = ("ok", cur.rowcount)
            except s.psycopg2.Error as exc:
                res = ("error", (str(exc).strip().splitlines() or [""])[0])
            cur.execute("ROLLBACK")
            return res

        cur.execute("BEGIN")
        b = gl.Builder(cur, uuid.UUID("0c1f9e55-2d3a-4b6c-9e10-7f4a2b8c0093"))
        b.auth_user = lambda uid, email, pw=None: cur.execute("INSERT INTO auth.users (id) VALUES (%s) ON CONFLICT DO NOTHING", (uid,))
        admin = b.staff("admin", "Ada Admin", admin=True)
        dir1 = b.staff("dir1", "Dee Director")
        dir2 = b.staff("dir2", "Don Director")
        instr = b.staff("instr", "Ian Instructor")
        old_grader = b.staff("grader", "Gil Grader")        # holds a 'grader' row from before the role was retired
        fall = b.term()
        course = b.course("phys-903", "Made-up Physics C")
        co = b.offering(course, fall, True)
        course2 = b.course("phys-904", "Made-up Physics D")
        co2 = b.offering(course2, fall, True)
        b.assign(dir1, co2, "director")                     # a second course the same director directs
        sec1 = b.section(co, "M1A", ["M"])
        sec2 = b.section(co, "M2A", ["M"])
        b.assign(dir1, co, "director")
        b.assign(dir2, co, "director")
        b.assign(instr, co, "instructor")
        b.assign(old_grader, co, "grader", sec1)
        cur.execute("COMMIT")

        INSERT_STAFF = ("INSERT INTO app.staff_assignments (instructor_id, course_offering_id, section_id, role) "
                        "VALUES (%s, %s, %s, %s)")
        EVENT = "INSERT INTO credential_events (event, actor, course_offering_id) VALUES (%s, %s, %s)"

        # ============================ BEFORE =============================
        print("\n=== BEFORE 093 ===")
        f0 = fingerprint()
        r = s.attempt(dir1, "UPDATE app.staff_assignments SET role = 'grader' WHERE instructor_id = %s AND course_offering_id = %s",
                      (instr, co))
        t.chk("a director can write the retired role 'grader'", r == ("ok", 1), r)
        r = s.attempt(dir1, "DELETE FROM app.staff_assignments WHERE course_offering_id = %s AND role = 'director'", (co,))
        t.chk("a director can remove every director", r == ("ok", 2), r)
        r = server(EVENT, ("staff_login_created", admin, co))
        t.chk("the log refuses 'staff_login_created'", r[0] == "error" and "credential_events_event_ck" in r[1], r)

        # ============================ APPLY ==============================
        print("\n=== APPLY 093 ===")
        t.chk("093 applies", s.apply_file(M93))
        f1 = fingerprint()
        t.chk("the fingerprint now differs from before", f1 != f0)

        # -- the retired role ---------------------------------------------------------------------------------------
        r = s.attempt(dir1, "UPDATE app.staff_assignments SET role = 'grader' WHERE instructor_id = %s AND course_offering_id = %s",
                      (instr, co))
        t.chk("a director can no longer make somebody a grader", refused(r, "grader role is retired"), r)
        r = s.attempt(dir1, INSERT_STAFF, (dir2, co, sec2, "grader"))
        t.chk("...nor add a new grader row", refused(r, "grader role is retired"), r)
        r = s.attempt(admin, INSERT_STAFF, (instr, co, sec2, "grader"))
        t.chk("...and neither can an administrator, through a request", refused(r, "grader role is retired"), r)
        r = s.attempt(dir1, INSERT_STAFF, (old_grader, co, sec2, "grader"))
        t.chk("a person who already is a grader can be given another section as grader", r == ("ok", 1), r)
        r = s.attempt(dir1, "UPDATE app.staff_assignments SET role = 'grader', section_id = %s "
                            "WHERE instructor_id = %s AND course_offering_id = %s", (sec2, old_grader, co))
        t.chk("...and their grader row can still be written, role included", r == ("ok", 1), r)
        r = s.attempt(dir1, "UPDATE app.staff_assignments SET instructor_id = %s WHERE instructor_id = %s AND course_offering_id = %s",
                      (dir2, old_grader, co))
        t.chk("...but it cannot be given to another person", refused(r, "grader role is retired"), r)
        r = s.attempt(dir1, "UPDATE app.staff_assignments SET course_offering_id = %s, section_id = NULL "
                            "WHERE instructor_id = %s AND course_offering_id = %s", (co2, old_grader, co))
        t.chk("...nor moved to another course the director directs", refused(r, "grader role is retired"), r)
        cur.execute("BEGIN")
        cur.execute("SET LOCAL ROLE authenticated")
        cur.execute("SELECT set_config('request.jwt.claims', %s, true)", (s.claims(dir1),))
        cur.execute("DELETE FROM app.staff_assignments WHERE instructor_id = %s AND course_offering_id = %s", (old_grader, co))
        try:
            cur.execute("SAVEPOINT x")
            cur.execute(INSERT_STAFF, (old_grader, co, sec1, "grader"))
            again = "ok"
        except s.psycopg2.Error as exc:
            cur.execute("ROLLBACK TO SAVEPOINT x")
            again = str(exc)
        cur.execute("ROLLBACK")
        cur.execute("RESET ROLE")
        t.chk("once a grader's last row is gone, 'grader' cannot be written for them again (why the pages write instructor)",
              "grader role is retired" in again, again)
        r = s.attempt(dir1, "UPDATE app.staff_assignments SET role = 'instructor' WHERE instructor_id = %s AND course_offering_id = %s",
                      (old_grader, co))
        t.chk("...or changed to instructor", r == ("ok", 1), r)
        r = server("UPDATE staff_assignments SET role = 'grader' WHERE instructor_id = %s AND course_offering_id = %s", (instr, co))
        t.chk("a server-side connection may still write 'grader'", r == ("ok", 1), r)
        t.chk("the existing grader row is unchanged",
              one("SELECT role FROM staff_assignments WHERE instructor_id = %s AND course_offering_id = %s", (old_grader, co)) == "grader")

        # -- a director must remain ------------------------------------------------------------------------------------
        r = s.attempt(dir1, "DELETE FROM app.staff_assignments WHERE instructor_id = %s AND course_offering_id = %s", (dir2, co))
        t.chk("a director can remove another director while one remains", r == ("ok", 1), r)
        r = s.attempt(dir1, "UPDATE app.staff_assignments SET role = 'instructor' WHERE instructor_id = %s AND course_offering_id = %s",
                      (dir1, co))
        t.chk("a director can step down while another director remains", r == ("ok", 1), r)
        r = s.attempt(dir1, "DELETE FROM app.staff_assignments WHERE course_offering_id = %s AND role = 'director'", (co,))
        t.chk("removing every director in one statement is refused", refused(r, "no director"), r)
        r = s.attempt(dir1, "UPDATE app.staff_assignments SET role = 'instructor' WHERE course_offering_id = %s AND role = 'director'",
                      (co,))
        t.chk("demoting every director in one statement is refused", refused(r, "no director"), r)
        r = s.attempt(dir1, "DELETE FROM app.staff_assignments WHERE instructor_id = %s AND course_offering_id = %s", (dir2, co), keep=True)
        t.chk("row by row: the other director is removed (kept)", r == ("ok", 1) and one(DIRECTORS, (co,)) == 1, r)
        r = s.attempt(dir1, "DELETE FROM app.staff_assignments WHERE instructor_id = %s AND course_offering_id = %s", (dir1, co))
        t.chk("...then the last director cannot remove themself", refused(r, "no director"), r)
        r = s.attempt(dir1, "UPDATE app.staff_assignments SET role = 'instructor' WHERE instructor_id = %s AND course_offering_id = %s",
                      (dir1, co))
        t.chk("...nor demote themself", refused(r, "no director"), r)
        t.chk("...and the course still has its director", one(DIRECTORS, (co,)) == 1)
        r = s.attempt(admin, "DELETE FROM app.staff_assignments WHERE course_offering_id = %s AND role = 'director'", (co,))
        t.chk("an administrator may leave it with no director (rolled back)", r == ("ok", 1), r)
        r = server("DELETE FROM staff_assignments WHERE course_offering_id = %s AND role = 'director'", (co,))
        t.chk("so may a server-side connection (rolled back)", r == ("ok", 1), r)
        r = s.attempt(admin, "DELETE FROM app.course_offerings WHERE id = %s", (co,))
        t.chk("deleting the offering still removes its staff rows (rolled back)", r == ("ok", 1), r)
        r = s.attempt(instr, "DELETE FROM app.staff_assignments WHERE course_offering_id = %s AND role = 'director'", (co,))
        t.chk("an instructor still cannot touch staff rows (no row changes)", r == ("ok", 0), r)
        server_restore = ("INSERT INTO staff_assignments (instructor_id, course_offering_id, section_id, role) "
                          "VALUES (%s, %s, NULL, 'director')")
        cur.execute("BEGIN")
        cur.execute(server_restore, (dir2, co))
        cur.execute("COMMIT")
        t.chk("(the second director is put back for what follows)", one(DIRECTORS, (co,)) == 2)

        # -- two directors remove each other at the same moment (two sessions) -------------------------------------
        conn2 = s.psycopg2.connect(db_target.with_dbname(s.url, s.name), connect_timeout=15)
        cur2 = conn2.cursor()
        DEL_ONE = "DELETE FROM app.staff_assignments WHERE instructor_id = %s AND course_offering_id = %s"
        cur.execute("BEGIN")
        cur.execute("SET LOCAL ROLE authenticated")
        cur.execute("SELECT set_config('request.jwt.claims', %s, true)", (s.claims(dir1),))
        cur.execute(DEL_ONE, (dir2, co))                 # session 1: dir1 removes dir2, not yet committed
        second = {}

        def other():
            try:
                cur2.execute("SET search_path = app, public, extensions")
                cur2.execute("SET LOCAL ROLE authenticated")
                cur2.execute("SELECT set_config('request.jwt.claims', %s, true)", (s.claims(dir2),))
                cur2.execute("SET LOCAL lock_timeout = '20s'")
                cur2.execute(DEL_ONE, (dir1, co))        # session 2: dir2 removes dir1
                second["res"] = "ok"
            except s.psycopg2.Error as exc:
                second["res"] = str(exc)
            conn2.rollback()

        th = threading.Thread(target=other)
        th.start()
        time.sleep(2)
        waited = th.is_alive()
        cur.execute("COMMIT")                            # session 1 finishes; session 2 goes on
        cur.execute("RESET ROLE")
        th.join(30)
        conn2.close()
        t.chk("the second session waits for the first", waited)
        t.chk("...and is then refused, because the first already removed the other director",
              "no director" in second.get("res", ""), second.get("res"))
        t.chk("...so the course still has a director", one(DIRECTORS, (co,)) == 1)
        cur.execute("BEGIN")
        cur.execute(server_restore, (dir2, co))
        cur.execute("COMMIT")
        t.chk("(the second director is put back again)", one(DIRECTORS, (co,)) == 2)

        # -- the credential log --------------------------------------------------------------------------------------
        for ev in ("staff_login_created", "student_login_created", "student_reset_done"):
            r = server(EVENT, (ev, admin, co))
            t.chk(f"the log takes '{ev}'", r == ("ok", 1), r)
        r = server(EVENT, ("made_up_event", admin, co))
        t.chk("the log still refuses an unknown event", r[0] == "error" and "credential_events_event_ck" in r[1], r)

        # ============================ ROLLBACK ===========================
        print("\n=== ROLLBACK 093 ===")
        t.chk("the rollback applies", s.apply_file(R93, rollback=True))
        t.chk("the fingerprint is identical to the one taken before", fingerprint() == f0)
        r = s.attempt(dir1, "UPDATE app.staff_assignments SET role = 'grader' WHERE instructor_id = %s AND course_offering_id = %s",
                      (instr, co))
        t.chk("the role guard is gone (the director's write goes through again)", r == ("ok", 1), r)
        r = s.attempt(dir1, "DELETE FROM app.staff_assignments WHERE course_offering_id = %s AND role = 'director'", (co,))
        t.chk("the director guard is gone", r == ("ok", 2), r)

        # ============================ RE-APPLY ===========================
        print("\n=== RE-APPLY 093 ===")
        t.chk("093 re-applies", s.apply_file(M93))
        t.chk("the fingerprint is identical to the first apply", fingerprint() == f1)
        cur.execute("BEGIN")
        cur.execute(EVENT, ("staff_login_created", admin, co))
        cur.execute("COMMIT")
        t.chk("with a 'staff_login_created' row in the log, the rollback still applies", s.apply_file(R93, rollback=True))
        t.chk("...the old list is back, NOT VALID",
              one("SELECT convalidated FROM pg_constraint WHERE conname = 'credential_events_event_ck'") is False)
        t.chk("...and the row stays", one("SELECT count(*) FROM credential_events WHERE event = 'staff_login_created'") == 1)
        r = server(EVENT, ("student_login_created", admin, co))
        t.chk("...and a new row with a new event is refused again", r[0] == "error" and "credential_events_event_ck" in r[1], r)
        t.chk("093 applies again after that", s.apply_file(M93))
        t.chk("...and the fingerprint is identical to the first apply", fingerprint() == f1)
    finally:
        s.close()
    print(f"\n{t.p} passed, {t.f} failed")
    return 0 if t.f == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
