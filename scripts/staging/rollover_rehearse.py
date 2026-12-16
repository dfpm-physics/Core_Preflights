#!/usr/bin/env python3
"""Rehearse the whole in-place rollover (docs/operations/V2-ROLLOVER-IN-PLACE.md) on a THROWAWAY database on the
staging server, with the rollover's own tools. Production is never touched; the staging database is only READ.

WHAT IT DOES, in order
  1. Builds a stand-in of the live project: schema `app` through 022 (what the live project runs), an auth schema
     whose users and identities tables have the same columns as staging's real ones, and a stand-in for Supabase Vault
     (a throwaway database has none). Loads the invented Fall-shaped seed (seed_staging.py). Adds one invented "live"
     login whose email is the email of one REAL staging director who has a Spring 2027 class (the email is read here
     and never printed), with a password hash and a global-admin flag of its own, to prove the match by email.
  2. Records the Fall data: row count of every table and a hash of every grade's score columns.
  3. backup take + check (rollover_backup.py) of the stand-in, then a restore of that backup into a second throwaway
     database, compared table by table with check --counts-only.
  4. Every schema step of rollover_steps.py, through step1_apply.py and backfill_paths.py, as the runbook runs them.
  5. Checks the Fall data again: no row lost from any table that existed, the score hash unchanged, no table missing.
     Compares schema `app` with staging's (schema_fingerprint.py + fingerprint_diff.py).
  6. Accounts (rollover_accounts.py): a planted conflict (a cadet login with a real staff email) is refused and writes
     nothing; with it removed, a dry run, a commit, a second commit that writes nothing. The matched person keeps the
     stand-in's password hash and global-admin flag.
  7. Content (content_copy.py) from REAL staging, read only: a dry run, a commit, a second commit that writes nothing.
     Every copied staff row points at a login on the stand-in; the matched director's rows point at the stand-in's id.
  8. Checks the Fall data a third time.
It drops both databases at the end, whatever happened, and prints counts only: no name, email, hash or URL.

  python scripts/staging/rollover_rehearse.py --expect-ref <staging_ref> [--pg-bin "C:\\Program Files\\PostgreSQL\\17\\bin"]
(needs STAGING_DB_URL in the environment). Exit 0 only when every check passed.
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
sys.path.insert(0, str(HERE))
import db_target  # noqa: E402
import rollover_steps as rs  # noqa: E402
import scratch_build_check as sbc  # noqa: E402
import scratch_lib  # noqa: E402
from scratch_lib import Tally  # noqa: E402

PY = sys.executable
# Six functions of 091 and 093 were applied to staging from a Windows checkout, so their bodies hold carriage returns and
# their definition hash differs from the same file applied with LF (step1_apply.py now applies LF). Same code otherwise.
CR_ON_STAGING = (r"function \| (course_offerings_admin_guard|create_course_offering|offering_left_without_director|"
                 r"staff_assignments_keep_director|staff_assignments_role_guard|students_login_link_guard)\(.*")
NIL = "00000000-0000-0000-0000-000000000000"

VAULT_STUB = """
CREATE SCHEMA vault;
CREATE TABLE vault.secrets (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text UNIQUE, description text DEFAULT '',
  secret text NOT NULL, key_id uuid, nonce bytea, created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now());
CREATE VIEW vault.decrypted_secrets AS
  SELECT id, name, description, secret, secret AS decrypted_secret, key_id, nonce, created_at, updated_at FROM vault.secrets;
CREATE FUNCTION vault.create_secret(new_secret text, new_name text DEFAULT NULL, new_description text DEFAULT '',
  new_key_id uuid DEFAULT NULL) RETURNS uuid LANGUAGE sql AS
  $$ INSERT INTO vault.secrets (name, description, secret) VALUES (new_name, new_description, new_secret) RETURNING id $$;
CREATE FUNCTION vault.update_secret(secret_id uuid, new_secret text DEFAULT NULL, new_name text DEFAULT NULL,
  new_description text DEFAULT NULL, new_key_id uuid DEFAULT NULL) RETURNS void LANGUAGE sql AS
  $$ UPDATE vault.secrets SET secret = coalesce(new_secret, secret), name = coalesce(new_name, name),
       description = coalesce(new_description, description), updated_at = now() WHERE id = secret_id $$;
"""


def auth_ddl(src_cur):
    """CREATE statements for auth.users and auth.identities with staging's own columns: types, generated columns and
    plain defaults. A type in schema auth becomes text. No other constraint but the keys."""
    parts = ["CREATE SCHEMA auth;"]
    for table, keys in (("users", "PRIMARY KEY (id)"),
                        ("identities", "PRIMARY KEY (id), UNIQUE (provider_id, provider)")):
        src_cur.execute(
            "SELECT a.attname::text, format_type(a.atttypid, a.atttypmod), a.attgenerated::text, "
            "pg_get_expr(d.adbin, d.adrelid) FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid "
            "AND d.adnum = a.attnum WHERE a.attrelid = %s::regclass AND a.attnum > 0 AND NOT a.attisdropped "
            "ORDER BY a.attnum", (f"auth.{table}",))
        cols = []
        for name, typ, gen, expr in src_cur.fetchall():
            typ = "text" if typ.startswith("auth.") else typ
            line = f'"{name}" {typ}'
            if gen == "s" and expr:
                line += f" GENERATED ALWAYS AS ({expr.replace('auth.', '')}) STORED"
            elif expr and "nextval" not in expr and "auth." not in expr:
                line += f" DEFAULT {expr}"
            cols.append(line)
        parts.append(f"CREATE TABLE auth.{table} ({', '.join(cols)}, {keys});")
    src_cur.connection.rollback()
    return "\n".join(parts)


def add_auth_user(cur, user_id, email, password_hash="invented-not-a-hash"):
    cur.execute("INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, "
                "raw_app_meta_data, raw_user_meta_data, created_at, updated_at) VALUES (%s, %s, 'authenticated', "
                "'authenticated', %s, %s, now(), '{\"provider\":\"email\",\"providers\":[\"email\"]}', '{}', now(), now()) "
                "ON CONFLICT (id) DO NOTHING", (user_id, NIL, email, password_hash))
    cur.execute("INSERT INTO auth.identities (id, provider_id, user_id, identity_data, provider, created_at, updated_at) "
                "VALUES (%s, %s, %s, %s, 'email', now(), now()) ON CONFLICT DO NOTHING",
                (str(uuid.uuid4()), user_id, user_id, json.dumps({"sub": user_id, "email": email})))


def fall_state(cur):
    """{table: rows} for every app table, and a hash of the grades' score columns. Nothing identifying is kept."""
    cur.execute("SELECT table_name::text FROM information_schema.tables WHERE table_schema = 'app' "
                "AND table_type = 'BASE TABLE' ORDER BY 1")
    counts = {}
    for (t,) in cur.fetchall():
        cur.execute(f'SELECT count(*) FROM app."{t}"')   # noqa: S608 -- names from the catalog
        counts[t] = cur.fetchone()[0]
    cur.execute("SELECT coalesce(md5(string_agg(concat_ws('|', id, points_earned, is_finalized, "
                "question_scores::text), ',' ORDER BY id)), '') FROM app.grades")
    return counts, cur.fetchone()[0]


EMAIL = re.compile(r"[\w.+-]+@[\w-]+(\.[\w-]+)+")


def sh(args, env, label, ok=(0,)):
    r = subprocess.run([PY] + [str(a) for a in args], capture_output=True, text=True, env=env, cwd=REPO, timeout=1800)
    out = (r.stdout or "") + (r.stderr or "")
    good = r.returncode in ok
    print(f"--- {label} (exit {r.returncode}{'' if good else ', UNEXPECTED'})")
    lines = out.strip().splitlines()
    keep = [ln for ln in lines if re.match(r"\s*(REFUSED|FAIL|DIFF|RESULT|summary|MATCH|NEW|CONFLICT|read back|"
                                         r"[a-z_]+\s+\d+\s+\d+|counts|files|figures|ok|applied|Traceback|Error)", ln)]
    for ln in (keep if good else lines)[-60:]:
        print("    " + EMAIL.sub("<email>", ln))   # the tools name staff by email; this log never does
    return good, out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--expect-ref", required=True)
    ap.add_argument("--pg-bin", default=r"C:\Program Files\PostgreSQL\17\bin")
    ap.add_argument("--save-022-fingerprint", metavar="PATH",
                    help="also write the schema fingerprint of the stand-in at 022 (before any step) to PATH: the "
                         "reference the live project's own fingerprint is compared with in step 4 of the runbook")
    args = ap.parse_args()
    url = os.environ.get("STAGING_DB_URL", "").strip()
    try:
        db_target.require_staging(url, args.expect_ref)
    except db_target.DbTargetError as exc:
        sbc.refuse(str(exc))
    import psycopg2
    T = Tally()
    ref = args.expect_ref

    # read from REAL staging: the auth column shape and one Spring director's email (never printed)
    src = psycopg2.connect(url, connect_timeout=15)
    src.set_session(readonly=True)
    scur = src.cursor()
    ddl = auth_ddl(scur)
    scur.execute("SELECT lower(u.email::text) FROM app.staff_assignments sa JOIN auth.users u ON u.id = sa.instructor_id "
                 "JOIN app.course_offerings o ON o.id = sa.course_offering_id JOIN app.terms t ON t.id = o.term_id "
                 "WHERE t.code = 'spring-2027' AND sa.role = 'director' ORDER BY u.id")
    spring_staff = [r[0] for r in scur.fetchall()]
    scur.execute("SELECT lower(u.email::text) FROM auth.users u JOIN app.instructors i ON i.id = u.id "
                 "WHERE u.email NOT ILIKE '%%@prep-staging.example' ORDER BY u.id")
    real_staff = [r[0] for r in scur.fetchall()]
    src.rollback()
    src.close()
    if not spring_staff or len(real_staff) < 2:
        sbc.refuse("staging holds no Spring 2027 director, or fewer than two real staff: nothing to rehearse")
    twin_email = spring_staff[0]
    conflict_email = next(e for e in real_staff if e != twin_email)

    sbc.AUTH_STUB = ddl + "\n" + VAULT_STUB
    tgt = scratch_lib.Scratch("rollo", ref, before="023", skip=())
    restore = None
    tmp = Path(tempfile.mkdtemp(prefix="rollover_rehearse_"))
    code = 1
    try:
        if not tgt.build():
            return 1
        cur = tgt.cur
        import seed_staging as seed
        seed.add_auth_user = lambda cc, user_id, email, password: add_auth_user(cc, user_id, email)
        cur.execute("BEGIN")
        seed.seed(cur)
        twin_id = str(uuid.uuid4())
        add_auth_user(cur, twin_id, twin_email, "invented-live-hash")
        cur.execute("INSERT INTO app.instructors (id, name, is_global_admin) VALUES (%s, 'Invented Live Twin', true)",
                    (twin_id,))
        # as on the live project (measured 2026-12-16): tutor_error_log is owned by postgres; rollover_steps fixes it
        cur.execute("ALTER TABLE app.tutor_error_log OWNER TO postgres")
        cur.execute("COMMIT")
        print("seeded   the invented Fall-shaped seed, and one invented live login matching a real Spring director")
        before_counts, before_hash = fall_state(cur)
        print(f"fall     {len(before_counts)} app tables, {sum(before_counts.values())} rows, "
              f"{before_counts.get('grades', 0)} grades")

        surl = db_target.with_dbname(url, tgt.name)
        env = dict(os.environ, SCRATCH_DB_URL=surl)
        if args.save_022_fingerprint:
            r = subprocess.run([PY, str(HERE / "schema_fingerprint.py"), "--url-env", "SCRATCH_DB_URL"], capture_output=True,
                               text=True, env=env, cwd=REPO, timeout=300)
            Path(args.save_022_fingerprint).write_text(r.stdout, encoding="utf-8")
            T.chk("the fingerprint of the stand-in at 022 is saved", r.returncode == 0 and r.stdout.strip() != "")
        envf = tmp / "scratch.env"
        envf.write_text(f"STAGING_DB_URL={surl}\n", encoding="utf-8")

        # 3. backup, check, restore into a second database, compare
        bk = tmp / "backup"
        B = [HERE / "rollover_backup.py"]
        T.chk("backup take", sh(B + ["take", "--ref", ref, "--url-env", "SCRATCH_DB_URL", "--pg-bin", args.pg_bin,
                                      "--out", bk], env, "backup take")[0])
        T.chk("backup check against the database it came from",
              sh(B + ["check", "--ref", ref, "--url-env", "SCRATCH_DB_URL", "--pg-bin", args.pg_bin, "--dir", bk], env,
                 "backup check")[0])
        restore = scratch_lib.Scratch("rollrs", ref, before="000", skip=())
        restore.run("auth and vault stand-ins", sbc.AUTH_STUB)
        rurl = db_target.with_dbname(url, restore.name)
        import restore_drill as rd
        renv = dict(os.environ, **rd.conn_env(rurl))
        tools, _missing = rd.find_tools(args.pg_bin)
        # logins first: the app tables' foreign keys to auth.users are created at the end of the app restore
        r2 = subprocess.run([tools["pg_restore"], "--no-owner", "--no-acl", "--data-only", "-d",
                             restore.name, str(bk / "db_auth.dump")], env=renv, capture_output=True, text=True)
        # owners and grants as dumped: the restore of last resort puts them back too (runbook section 8)
        r1 = subprocess.run([tools["pg_restore"], "-d", restore.name, str(bk / "db_app_public.dump")],
                            env=renv, capture_output=True, text=True)
        errs = [ln for ln in (r1.stderr + r2.stderr).splitlines() if "error" in ln.lower()
                and 'schema "public" already exists' not in ln and "errors ignored on restore: 1" not in ln]
        print(f"restore  pg_restore exit {r2.returncode}/{r1.returncode}, {len(errs)} error line(s) other than "
              "'schema public already exists'")
        T.chk("the backup restores with no error but 'schema public already exists'", not errs)
        for ln in errs[:8]:
            print("    " + ln[:200])
        env_r = dict(os.environ, RESTORE_DB_URL=rurl)
        T.chk("the restored backup has every table and count of the original",
              sh(B + ["check", "--ref", ref, "--url-env", "RESTORE_DB_URL", "--dir", bk, "--counts-only"], env_r,
                 "backup check --counts-only against the restore")[0])
        restore.close()
        restore = None

        # 4. schema steps, exactly as rollover_steps.py lists them
        U = ["--url-env", "SCRATCH_DB_URL", "--expect-ref", ref]
        xids = tmp / "xids.txt"
        for label, kind, payload in rs.steps():
            if kind == "apply":
                role = [] if rs.as_postgres(payload) else ["--set-role", "prep_app_owner"]
                good = sh([HERE / "step1_apply.py", "apply", *[p[:3] for p in payload], *U, *role, "--commit",
                           "--xid-file", xids], env, label)[0]
            elif kind == "ledger":
                r = subprocess.run([PY, str(HERE / "migration_ledger.py"), "sql", "--chain", "app", *payload],
                                   capture_output=True, text=True, env=env, cwd=REPO)
                f = tmp / f"{re.sub(r'[^a-z0-9]+', '-', label)}.sql"
                f.write_text(r.stdout, encoding="ascii", errors="replace")
                good = r.returncode == 0 and sh([HERE / "step1_apply.py", "sql", "--file", f, *U, "--set-role",
                                                  "prep_app_owner", "--commit"], env, label)[0]
            elif kind == "sql":
                good = sh([HERE / "step1_apply.py", "sql", "--command", payload, *U, "--set-role", "prep_app_owner",
                           "--commit"], env, label)[0]
            elif kind == "pgsql":
                good = sh([HERE / "step1_apply.py", "sql", "--command", payload, *U, "--commit"], env, label)[0]
            else:
                bf = [REPO / "scripts" / "v2" / "backfill_paths.py", "--dotenv", envf, "--expect-ref", ref]
                good = (sh(bf, env, "backfill dry run")[0] and sh(bf + ["--commit"], env, "backfill commit")[0])
                again = sh(bf + ["--commit"], env, "backfill again")
                good = good and again[0] and re.search(r"\b0 row", again[1]) is not None
            if not T.chk(label, good):
                raise RuntimeError(f"stopped at {label}")
        cur.execute("SELECT count(*) FROM app.migration_ledger WHERE chain = 'app'")
        n_files = len([f for f in __import__("install_staging").migration_files(None)])
        T.chk(f"the ledger records every app migration file ({n_files})", cur.fetchone()[0] == n_files)

        def fall_intact(when):
            counts, h = fall_state(cur)
            lost = sorted(t for t, n in before_counts.items() if counts.get(t, -1) < n)
            T.chk(f"{when}: no Fall table lost a row", not lost, lost)
            T.chk(f"{when}: every grade's score columns are unchanged", h == before_hash)
            return counts
        fall_intact("after the migrations")

        # schema compare with staging
        fa, fb = tmp / "staging.fp", tmp / "scratch.fp"
        senv = dict(os.environ, SCRATCH_DB_URL=surl)
        for f, var in ((fa, "STAGING_DB_URL"), (fb, "SCRATCH_DB_URL")):
            r = subprocess.run([PY, str(HERE / "schema_fingerprint.py"), "--url-env", var], capture_output=True, text=True,
                               env=senv, cwd=REPO, timeout=300)
            f.write_text(r.stdout, encoding="utf-8")
            print(f"--- fingerprint {var} (exit {r.returncode}, {len(r.stdout.splitlines())} lines)")
        T.chk("schema app of the migrated stand-in equals staging's (fingerprint_diff, staging = A)",
              sh([HERE / "fingerprint_diff.py", fa, fb, "--allow-a-only", CR_ON_STAGING, "--allow-b-only", CR_ON_STAGING],
                 senv, "fingerprint diff", ok=(0,))[0])

        # 6. accounts
        A = [HERE / "rollover_accounts.py", "--target-ref", ref, "--target-db", tgt.name]
        cadet_uid = str(uuid.uuid4())
        cur.execute("BEGIN")
        add_auth_user(cur, cadet_uid, conflict_email)
        cur.execute("INSERT INTO app.students (student_id, name, auth_user_id, email) VALUES (3009999001, 'Invented Cadet', "
                    "%s, %s)", (cadet_uid, conflict_email))
        cur.execute("COMMIT")
        state = fall_state(cur)
        good, out = sh(A, env, "accounts dry run with a planted conflict", ok=(1,))
        T.chk("a cadet login holding a staff email is a conflict and nothing is written",
              good and "CONFLICT" in out and fall_state(cur) == state)
        cur.execute("BEGIN")
        cur.execute("DELETE FROM app.students WHERE student_id = 3009999001")
        cur.execute("DELETE FROM auth.users WHERE id = %s", (cadet_uid,))
        cur.execute("COMMIT")
        good, out = sh(A, env, "accounts dry run")
        n_new = int(re.search(r"(\d+) new", out).group(1)) if good else -1
        T.chk(f"accounts dry run plans {len(real_staff) - 1} new and 1 match",
              good and n_new == len(real_staff) - 1 and " 1 match," in out)
        undo = tmp / "accounts-undo.txt"
        cur.execute("SELECT count(*) FROM app.credential_events WHERE event = 'staff_login_created'")
        ev0 = cur.fetchone()[0]
        T.chk("accounts commit", sh(A + ["--commit", "--undo-file", undo], env, "accounts commit")[0])
        ids = [ln for ln in undo.read_text(encoding="utf-8").splitlines() if ln and not ln.startswith("#")] \
            if undo.exists() else []
        T.chk(f"the undo file lists the {n_new} new login id(s)", len(ids) == n_new)
        cur.execute("SELECT count(*) FROM app.credential_events WHERE event = 'staff_login_created'")
        T.chk(f"{n_new} staff_login_created audit row(s) written", cur.fetchone()[0] - ev0 == n_new)
        good, out = sh(A + ["--commit"], env, "accounts commit again")
        T.chk("a second accounts commit writes nothing", good and " 0 new" in out)
        cur.execute("SELECT encrypted_password = 'invented-live-hash', i.is_global_admin FROM auth.users u "
                    "JOIN app.instructors i ON i.id = u.id WHERE u.id = %s", (twin_id,))
        kept_hash, kept_admin = cur.fetchone()
        T.chk("the matched person keeps the live password hash", kept_hash)
        T.chk("the matched person keeps the live global-admin flag", kept_admin)
        cur.execute("SELECT count(*) FROM app.instructors WHERE is_global_admin AND id <> %s "
                    "AND id IN (SELECT id FROM auth.users WHERE email NOT ILIKE '%%@prep-staging.example')", (twin_id,))
        T.chk("no copied login is a global admin", cur.fetchone()[0] == 0)

        # 7. content from real staging
        C = [HERE / "content_copy.py", "--target-ref", ref, "--target-db", tgt.name, "--snapshot-root", tmp / "snap"]
        good, out = sh(C, env, "content dry run")
        T.chk("content dry run", good)
        T.chk("content commit", sh(C + ["--commit"], env, "content commit")[0])
        good, out = sh(C + ["--commit"], env, "content commit again")
        ins_total = sum(int(m.group(1)) for m in re.finditer(r"^\s*[a-z_]+\s+\d+\s+(\d+)\s+\d+\s+\d+\s*$", out, re.M))
        T.chk("a second content commit inserts nothing", good and ins_total == 0, out[-400:])
        cur.execute("SELECT count(*), count(*) FILTER (WHERE u.id IS NULL), count(*) FILTER (WHERE sa.instructor_id = %s) "
                    "FROM app.staff_assignments sa JOIN app.course_offerings o ON o.id = sa.course_offering_id "
                    "JOIN app.terms t ON t.id = o.term_id LEFT JOIN auth.users u ON u.id = sa.instructor_id "
                    "WHERE t.code = 'spring-2027'", (twin_id,))
        n_sa, n_orphan, n_twin = cur.fetchone()
        print(f"spring   {n_sa} staff rows on the stand-in; {n_twin} belong to the matched director")
        T.chk("every Spring staff row points at a login on the stand-in", n_sa > 0 and n_orphan == 0)
        T.chk("the matched director's Spring rows point at the live id", n_twin > 0)
        for t in ("courses", "course_offerings", "sections", "assignments", "activities", "questions", "question_keys",
                  "assignment_offerings", "offering_activities", "assignment_due_dates", "study_files", "tutor_bundles"):
            cur.execute(f"SELECT count(*) FROM app.{t}")   # noqa: S608
            print(f"         {t:<22} {cur.fetchone()[0]:>6} rows on the stand-in")
        fall_intact("after the copy")
        code = 0 if T.f == 0 else 1
    except Exception as exc:  # noqa: BLE001 -- first line only: a DETAIL line could carry row values
        print(f"STOPPED  {type(exc).__name__}: {(str(exc).strip().splitlines() or [''])[0][:200]}")
    finally:
        if restore is not None:
            restore.close()
        tgt.close()
        shutil.rmtree(tmp, ignore_errors=True)
    print(f"\n{T.p} passed, {T.f} failed")
    return code if T.f == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
