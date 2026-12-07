#!/usr/bin/env python3
"""Prove migration 092 (a term's M-days and T-days) on a THROWAWAY database. The staging database itself is not touched.

Builds schema `app` through the migrations numbered below 092 in a database of its own, loads invented rows, then:

  BEFORE      terms has no teaching_days column. A schema fingerprint is taken.
  APPLY 092   the column exists and is nullable; the term that was already there reads NULL; the real Spring 2027 entry
              of site/data/academic-calendar.json, in the shape site/js/term-days.js stores, is accepted; an array, a
              string, an object without `days`, and an object whose `days` is not an array are each refused; a site
              administrator can load the days and a director cannot; a director can read them; the only structural
              additions are the column and its check.
  ROLLBACK    refuses while a term holds loaded days (and changes nothing); passes once every term is back to NULL; the
              fingerprint is IDENTICAL to the one taken before.
  RE-APPLY    the fingerprint is IDENTICAL to the one taken after the first apply.
  FLAGGED     with the loss flag set the rollback passes over a term that holds days, the fingerprint matches the
              original again, and 092 is re-applied so the database ends on the migration.

Sessions are simulated: the `authenticated` role plus `request.jwt.claims`. This cannot show the real REST path.
SAFETY  Staging server only (db_target.py refuses anything else). One database, dropped afterwards. Invented names; no id
is printed. Never prints a password or the connection string.

Usage:  python scripts/staging/test_term_days_scratch.py --expect-ref <staging_ref>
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

M92, R92 = "092_term_teaching_days.sql", "092_term_teaching_days_ROLLBACK.sql"
CALENDAR = HERE.parents[1] / "site" / "data" / "academic-calendar.json"


def stored_shape(code):
    """What site/js/term-days.js teachingDaysFrom() stores for one calendar term (same filter, same order)."""
    cal = json.loads(CALENDAR.read_text(encoding="utf-8"))
    term = next(t for t in cal["terms"] if t["code"] == code)
    days = sorted(({"date": d["date"], "track": d["track"], "n": d["n"], "soc": d.get("soc")}
                   for d in term["days"] if d.get("track") in ("M", "T")), key=lambda d: (d["date"], d["track"]))
    cancelled = [{"date": c["date"], "track": c.get("track"), "n": c.get("n"), "summary": c.get("summary", "")}
                 for c in term.get("cancelled", [])]
    return {"source": "academic-calendar.json", "copied_at": "2026-12-04T12:00:00.000Z", "days": days, "cancelled": cancelled}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--expect-ref", required=True)
    args = ap.parse_args()
    spring = stored_shape("spring-2027")
    s = Scratch("scratch_td", args.expect_ref, before="092", skip=())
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

        def has_column():
            return one("SELECT count(*) FROM information_schema.columns WHERE table_schema = 'app' AND table_name = 'terms' AND column_name = 'teaching_days'") == 1

        def sql_try(sql, params=()):
            cur.execute("BEGIN")
            try:
                cur.execute(sql, params)
                res = ("ok", cur.rowcount)
            except s.psycopg2.Error as exc:
                res = ("error", exc.pgcode, (str(exc).strip().splitlines() or [""])[0])
            cur.execute("ROLLBACK")
            return res

        def sql_do(sql, params=()):
            cur.execute("BEGIN")
            cur.execute(sql, params)
            cur.execute("COMMIT")

        def held(code):
            return one("SELECT teaching_days FROM terms WHERE code = %s", (code,))

        def refused(res, ck=None):
            return res[0] == "error" and (ck is None or ck in res[2])

        cur.execute("BEGIN")
        b = gl.Builder(cur, uuid.UUID("7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4092"))
        b.auth_user = lambda uid, email, pw=None: cur.execute("INSERT INTO auth.users (id) VALUES (%s) ON CONFLICT DO NOTHING", (uid,))
        admin = b.staff("admin", "Ada Admin", admin=True)
        director = b.staff("director", "Dee Director")
        course = b.course("term-101", "Term course")
        b.term("spring-2027", "Spring 2027", "2027-01-06", "2027-05-14")
        term_id = one("SELECT id FROM terms WHERE code = 'spring-2027'")
        co = b.offering(course, term_id, True)
        b.assign(director, co, "director")
        cur.execute("COMMIT")

        # ============================ BEFORE =============================
        print("\n=== BEFORE 092 ===")
        f0 = fingerprint()
        t.chk("there is no teaching_days column on terms", not has_column())

        # ============================ APPLY ==============================
        print("\n=== APPLY 092 ===")
        t.chk("092 applies", s.apply_file(M92))
        f1 = fingerprint()
        t.chk("the column exists", has_column())
        t.chk("it is nullable", one("SELECT is_nullable FROM information_schema.columns WHERE table_schema = 'app' AND table_name = 'terms' AND column_name = 'teaching_days'") == "YES")
        added = sorted(set(f1) - set(f0))
        t.chk("the only additions are the column and its check", len(added) == 2 and any("teaching_days" in x for x in added) and any("terms_teaching_days_ck" in x for x in added), added)
        t.chk("nothing was removed", not (set(f0) - set(f1)))
        t.chk("the term that was already there reads NULL (not loaded)", held("spring-2027") is None)
        payload = json.dumps(spring)
        r = sql_try("UPDATE terms SET teaching_days = %s::jsonb WHERE code = 'spring-2027'", (payload,))
        t.chk("the real Spring 2027 calendar, in the stored shape, is accepted", r == ("ok", 1), r)
        for label, val in (("an array", "'[]'"), ("a string", "'\"days\"'"), ("an object without days", "'{\"source\": \"x\"}'"),
                           ("an object whose days is not an array", "'{\"days\": {}}'")):
            r = sql_try(f"UPDATE terms SET teaching_days = {val}::jsonb WHERE code = 'spring-2027'")
            t.chk(f"{label} is refused by the check", refused(r, "terms_teaching_days_ck"), r)
        r = s.attempt(director, "UPDATE terms SET teaching_days = %s::jsonb WHERE code = 'spring-2027'", (payload,), keep=True)
        t.chk("a director cannot load the days (no row is changed)", r == ("ok", 0) and held("spring-2027") is None, r)
        r = s.attempt(admin, "UPDATE terms SET teaching_days = %s::jsonb WHERE code = 'spring-2027'", (payload,), keep=True)
        t.chk("a site administrator can load the days", r == ("ok", 1) and held("spring-2027") is not None, r)
        h = held("spring-2027")
        t.chk("what is held starts at M1 on 6 Jan 2027 and ends at T41 on 14 May 2027",
              (h["days"][0]["track"], h["days"][0]["n"], h["days"][0]["date"]) == ("M", 1, "2027-01-06")
              and (h["days"][-1]["track"], h["days"][-1]["n"], h["days"][-1]["date"]) == ("T", 41, "2027-05-14"))
        r = s.attempt(director, "SELECT jsonb_array_length(t.teaching_days -> 'days') FROM terms t "
                                "JOIN course_offerings o ON o.term_id = t.id WHERE o.id = %s", (co,))
        t.chk("a director reads the days through their offering's term", r == ("ok", len(spring["days"])), r)
        t.chk("changing a value does not change the structure", fingerprint() == f1)

        # ============================ ROLLBACK ===========================
        print("\n=== ROLLBACK 092 ===")
        t.chk("the rollback refuses while a term holds loaded days", not s.apply_file(R92, rollback=True, quiet=True))
        t.chk("...and changed nothing", has_column() and held("spring-2027") is not None and fingerprint() == f1)
        sql_do("UPDATE terms SET teaching_days = NULL")
        t.chk("the rollback passes once no term holds days", s.apply_file(R92, rollback=True))
        t.chk("the column is gone", not has_column())
        t.chk("the fingerprint is identical to the one taken before", fingerprint() == f0)

        # ============================ RE-APPLY ===========================
        print("\n=== RE-APPLY 092 ===")
        t.chk("092 re-applies", s.apply_file(M92))
        t.chk("the fingerprint is identical to the first apply", fingerprint() == f1)
        t.chk("the term reads NULL again", held("spring-2027") is None)

        # ============================ FLAGGED ============================
        print("\n=== ROLLBACK WITH THE LOSS FLAG ===")
        sql_do("UPDATE terms SET teaching_days = %s::jsonb WHERE code = 'spring-2027'", (payload,))
        cur.execute("SET prep.rollback_loses_rows = '092'")
        ok = s.apply_file(R92, rollback=True)
        cur.execute("RESET prep.rollback_loses_rows")
        t.chk("with the flag set the rollback passes over a term that holds days", ok)
        t.chk("...and the fingerprint matches the original", fingerprint() == f0)
        t.chk("092 applies once more, leaving the database on the migration", s.apply_file(M92))
        t.chk("...and the fingerprint matches the first apply", fingerprint() == f1)
    finally:
        s.close()
    print(f"\n{t.p} passed, {t.f} failed")
    return 0 if t.f == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
