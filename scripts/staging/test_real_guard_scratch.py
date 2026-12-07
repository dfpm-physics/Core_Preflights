#!/usr/bin/env python3
"""Prove real_guard.py on a THROWAWAY database on the staging server: the seeds and every guarded writer refuse to
touch a real class, and still work beside one when allowed. Every row here is invented.

  * the marker file fails closed (missing, unreadable, malformed, a term twice);
  * on an empty database the seeds run under the guard as before;
  * once a real term holds a class, each seed's main() refuses without --beside-real and writes nothing;
  * with --beside-real the seeds run and every real row is unchanged;
  * a real course that shares a seed's course code is refused before any write (seed_staging), and when a writer skips
    that first check (the gate builder's ON CONFLICT (code) DO NOTHING, which would hang test rows under the real
    course) the check before commit refuses and rolls back;
  * a writer that changes, deletes or adds a real row, or changes a real staff account, is refused and rolled back;
  * real_guard.connect(): a bad commit is refused, a harmless one passes, a writing autocommit session is refused,
    a read-only one is left alone.
The scratch database is dropped at the end.

  py -3.14 scripts/staging/test_real_guard_scratch.py --expect-ref <staging ref>
ENVIRONMENT  STAGING_DB_URL (never printed).
"""
import argparse
import io
import json
import os
import sys
import tempfile
import uuid
from contextlib import redirect_stdout
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import db_target  # noqa: E402
import real_guard as rg  # noqa: E402
import scratch_lib  # noqa: E402
import seed_staging  # noqa: E402
import seed_v2_gate  # noqa: E402
import seed_v2_training  # noqa: E402

REAL = rg.load_real_terms()[0]

AUTH_MORE = """
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS instance_id uuid, ADD COLUMN IF NOT EXISTS aud text,
  ADD COLUMN IF NOT EXISTS role text, ADD COLUMN IF NOT EXISTS email text, ADD COLUMN IF NOT EXISTS encrypted_password text,
  ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz, ADD COLUMN IF NOT EXISTS raw_app_meta_data jsonb,
  ADD COLUMN IF NOT EXISTS raw_user_meta_data jsonb, ADD COLUMN IF NOT EXISTS created_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz, ADD COLUMN IF NOT EXISTS confirmation_token text,
  ADD COLUMN IF NOT EXISTS recovery_token text, ADD COLUMN IF NOT EXISTS email_change_token_new text,
  ADD COLUMN IF NOT EXISTS email_change text, ADD COLUMN IF NOT EXISTS banned_until timestamptz,
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
CREATE TABLE IF NOT EXISTS auth.identities (id uuid PRIMARY KEY, provider_id text, user_id uuid, identity_data jsonb,
  provider text, last_sign_in_at timestamptz, created_at timestamptz, updated_at timestamptz, UNIQUE (provider_id, provider));
CREATE SCHEMA IF NOT EXISTS extensions;
DO $$ BEGIN
  IF to_regprocedure('extensions.crypt(text,text)') IS NULL THEN
    EXECUTE 'CREATE FUNCTION extensions.crypt(text, text) RETURNS text LANGUAGE sql AS $f$ SELECT md5($1 || $2) $f$';
  END IF;
  IF to_regprocedure('extensions.gen_salt(text)') IS NULL THEN
    EXECUTE 'CREATE FUNCTION extensions.gen_salt(text) RETURNS text LANGUAGE sql AS $f$ SELECT ''stand-in'' $f$';
  END IF;
END $$;
"""


def u():
    return str(uuid.uuid4())


def quiet(fn, *a, **kw):
    buf = io.StringIO()
    with redirect_stdout(buf):
        try:
            r = fn(*a, **kw)
        except SystemExit as exc:
            r = exc.code
    return r, buf.getvalue()


def everything(cur):
    """{table: md5 over every row} of schema app plus auth.users: proves "nothing was written"."""
    cur.execute("SELECT relname::text FROM pg_class WHERE relnamespace = 'app'::regnamespace AND relkind = 'r' ORDER BY 1")
    out = {}
    for (t,) in cur.fetchall() + [("auth.users",)]:
        name = t if "." in t else f'app."{t}"'
        cur.execute(f"SELECT md5(coalesce(string_agg(h, ',' ORDER BY h), '')) FROM "  # noqa: S608
                    f"(SELECT md5(to_jsonb(x)::text) h FROM {name} x) s")
        out[t] = cur.fetchone()[0]
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--expect-ref", required=True)
    ap.add_argument("--verbose", action="store_true")
    a = ap.parse_args()
    T = scratch_lib.Tally()

    print("-- the marker fails closed")
    d = Path(tempfile.mkdtemp())
    for label, text in (("missing", None), ("not JSON", "{"), ("no list", '{"real_terms": "spring-2027"}'),
                        ("a capital letter", '{"real_terms": ["Spring-2027"]}'),
                        ("a term twice", '{"real_terms": ["a", "a"]}')):
        p = d / f"m{abs(hash(label))}.json"
        if text is not None:
            p.write_text(text, encoding="utf-8")
        try:
            rg.load_real_terms(p)
            T.chk(f"marker {label} is refused", False)
        except rg.Refused:
            T.chk(f"marker {label} is refused", True)
    T.chk("the committed marker lists the real term", rg.load_real_terms() == (REAL,))

    sc = scratch_lib.Scratch("guard", a.expect_ref, before="999")
    try:
        if not sc.build():
            T.chk("the scratch database builds", False)
            return 1
        sc.cur.execute(AUTH_MORE)
        surl = db_target.with_dbname(os.environ["STAGING_DB_URL"].strip(), sc.name)
        db_target.require_staging(surl, a.expect_ref)
        import psycopg2

        def conn():
            return psycopg2.connect(surl, connect_timeout=15)

        def seed_guarded(mod, commit, beside, codes=None, terms=None):
            c = conn()
            try:
                return quiet(rg.guarded, c, mod.seed, commit=commit, beside_real=beside,
                             course_codes=codes if codes is not None else getattr(mod, "SEED_COURSE_CODES", ()),
                             term_codes=terms if terms is not None else getattr(mod, "SEED_TERM_CODES", ()))
            finally:
                c.close()

        def show(out):
            if a.verbose and out:
                print("    | " + out.strip().replace("\n", "\n    | "))

        print("\n-- an empty database: the seeds run as before")
        for mod in (seed_staging, seed_v2_gate, seed_v2_training):
            code, out = seed_guarded(mod, True, False)
            show(out)
            T.chk(f"{mod.__name__} commits under the guard while nothing is real", code == 0, out[-300:])

        print("\n-- a real class arrives")
        cur = sc.cur
        real_staff = u()
        cur.execute("INSERT INTO auth.users (id, email, encrypted_password) VALUES (%s, 'real.person@invented.example', 'h')",
                    (real_staff,))
        cur.execute("INSERT INTO app.instructors (id, name, is_global_admin) VALUES (%s, 'Real Person', true)", (real_staff,))
        term = u()
        cur.execute("INSERT INTO app.terms (id, code, label) VALUES (%s, %s, 'Real term')", (term, REAL))
        course = u()
        cur.execute("INSERT INTO app.courses (id, code, title) VALUES (%s, 'phys-356', 'Invented real course')", (course,))
        off = u()
        cur.execute("INSERT INTO app.course_offerings (id, course_id, term_id) VALUES (%s, %s, %s)", (off, course, term))
        sec = u()
        cur.execute("INSERT INTO app.sections (id, course_offering_id, code) VALUES (%s, %s, 'R1')", (sec, off))
        sa = u()
        cur.execute("INSERT INTO app.staff_assignments (id, instructor_id, course_offering_id, role) "
                    "VALUES (%s, %s, %s, 'director')", (sa, real_staff, off))
        asg = u()
        cur.execute("INSERT INTO app.assignments (id, course_id, kind_id, slug, title) VALUES (%s, %s, 'homework', 'hw-1', 'HW')",
                    (asg, course))
        cur.execute("INSERT INTO app.assignment_offerings (course_offering_id, assignment_id) VALUES (%s, %s)", (off, asg))

        print("\n-- each seed's own main() refuses without --beside-real")
        old_env, old_argv = os.environ.get("STAGING_DB_URL"), sys.argv
        os.environ["STAGING_DB_URL"] = surl   # a scratch database on the staging server: db_target accepts it
        try:
            for mod in (seed_staging, seed_v2_gate, seed_v2_training):
                before = everything(cur)
                sys.argv = [mod.__name__, "--expect-ref", a.expect_ref, "--commit"]
                code, out = quiet(mod.main) if mod is seed_staging else quiet(mod.main, sys.argv[1:])
                show(out)
                T.chk(f"{mod.__name__}.main --commit refuses beside a real class", code == 1 and "--beside-real" in out,
                      out[-300:])
                T.chk(f"  and wrote nothing ({mod.__name__})", everything(cur) == before)
        finally:
            sys.argv = old_argv
            if old_env is None:
                os.environ.pop("STAGING_DB_URL", None)
            else:
                os.environ["STAGING_DB_URL"] = old_env

        print("\n-- with --beside-real the seeds run, and no real row moves")
        c0 = conn()
        real_before = rg.Scope(c0.cursor(), (REAL,)).fingerprint()
        c0.rollback()
        for mod in (seed_staging, seed_v2_gate, seed_v2_training):
            code, out = seed_guarded(mod, True, True)
            show(out)
            T.chk(f"{mod.__name__} commits beside the real class", code == 0, out[-300:])
        real_after = rg.Scope(c0.cursor(), (REAL,)).fingerprint()
        c0.rollback()
        c0.close()
        T.chk("every real row is unchanged after three seeds", real_before == real_after)

        print("\n-- a real course that shares a seed's code")
        cur.execute("SELECT id FROM app.courses WHERE code = 'phys-215'")
        c215 = cur.fetchone()[0]
        cur.execute("INSERT INTO app.course_offerings (course_id, term_id) VALUES (%s, %s)", (c215, term))
        before = everything(cur)
        code, out = seed_guarded(seed_staging, True, True)
        show(out)
        T.chk("seed_staging is refused before any write, with a count", code == 1 and "course phys-215 (" in out, out[-300:])
        T.chk("  and wrote nothing", everything(cur) == before)
        # the urgent case: a real course whose code a builder reuses with ON CONFLICT (code) DO NOTHING
        cur.execute("UPDATE app.course_offerings SET term_id = %s WHERE course_id = "
                    "(SELECT id FROM app.courses WHERE code = 'gate-entry')", (term,))
        before = everything(cur)
        code, out = seed_guarded(seed_v2_gate, True, True, codes=(), terms=())
        show(out)
        T.chk("the gate builder, first check skipped, is refused by the check before commit",
              code == 1 and "would have touched" in out, out[-400:])
        T.chk("  and wrote nothing", everything(cur) == before)

        print("\n-- writers that move a real row")
        for label, sql, word in (
                ("a real section renamed", f"UPDATE app.sections SET code = 'R9' WHERE id = '{sec}'", "changed"),
                ("a real staff assignment deleted", f"DELETE FROM app.staff_assignments WHERE id = '{sa}'", "removed"),
                ("a section added under a real offering",
                 f"INSERT INTO app.sections (course_offering_id, code) VALUES ('{off}', 'R2')", "added"),
                ("a real staff password changed",
                 f"UPDATE auth.users SET encrypted_password = 'x' WHERE id = '{real_staff}'", "auth.users"),
                ("a real term deleted (cascade)", f"DELETE FROM app.terms WHERE id = '{term}'", "removed")):
            before = everything(cur)
            c = conn()
            code, out = quiet(rg.guarded, c, lambda k, s=sql: k.execute(s), commit=True, beside_real=True)
            c.close()
            show(out)
            T.chk(f"refused: {label}", code == 1 and word in out, out[-300:])
            T.chk(f"  and rolled back ({label})", everything(cur) == before)

        print("\n-- real_guard.connect(): the wrapper the other writers use")
        before = everything(cur)
        g = rg.connect(surl, connect_timeout=15)
        g._guard_quiet = True
        k = g.cursor()
        k.execute(f"UPDATE app.sections SET code = 'R9' WHERE id = '{sec}'")
        try:
            g.commit()
            T.chk("a commit that moved a real row is refused", False)
        except rg.Refused:
            T.chk("a commit that moved a real row is refused", True)
        T.chk("  and rolled back", everything(cur) == before)
        k = g.cursor()
        k.execute("UPDATE app.courses SET title = 'Physics 110 (STAGING TEST, touched)' WHERE code = 'phys-110'")
        try:
            g.commit()
            T.chk("a commit that moved only test rows passes", True)
        except rg.Refused as exc:
            T.chk("a commit that moved only test rows passes", False, str(exc))
        k = g.cursor()
        k.execute(f"DELETE FROM app.staff_assignments WHERE id = '{sa}'")
        try:
            with g:
                pass
            T.chk("'with conn:' also goes through the guard", False)
        except rg.Refused:
            T.chk("'with conn:' also goes through the guard", True)
        g.close()
        g = rg.connect(surl, connect_timeout=15)
        g.autocommit = True
        try:
            g.cursor()
            T.chk("a writing autocommit session is refused", False)
        except rg.Refused:
            T.chk("a writing autocommit session is refused", True)
        g.close()
        g = rg.connect(surl, connect_timeout=15)
        g.set_session(readonly=True, autocommit=True)
        k = g.cursor()
        k.execute("SELECT 1")
        T.chk("a read-only session is left alone", k.fetchone()[0] == 1)
        g.close()
    finally:
        sc.close()
    print(f"\n{T.p} passed, {T.f} failed")
    return 1 if T.f else 0


if __name__ == "__main__":
    sys.exit(main())
