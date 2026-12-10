#!/usr/bin/env python3
"""Build the "Socratic test" class on STAGING: one course-key tutor lesson, tester accounts, and an isolation check.

WHY   Outside testers try the server-held Gemini tutor (gemini-course-proxy, migration 095) on staging. Staging also
holds real classes for the next term, so this script is additive and narrow. It never runs seed_staging.py and never
touches a row of a real class: it runs under real_guard.py, which rolls back if any real row moves.

WHAT IT ADDS (all synthetic; every account is on the made-up domain the guard treats as test data)
  * term   socratic-test-term, and course socratic-test with one active offering and one section S1;
  * one assignment with one interactive activity, slug socratic-test-coulomb-fb2da648, graded by effort, published,
    visible, open from yesterday and due in 30 days. Its artifact_url is the course-key tutor page on the staging site;
  * N tester students (default 5), enrolled in S1, and one outsider student enrolled nowhere (to prove a refusal).
    Each gets a login with a RANDOM password. Passwords are written only to --password-file, never printed;
  * no staff row. A global admin manages the course AI key (set_course_ai_key admits a global admin).

THE ISOLATION CHECK runs inside the same transaction, after the rows are added and before anything commits. It
signs in as each tester and as the outsider (role authenticated with that user's claims, the way the REST API does)
and reads the primary keys of every table in schema app. A tester may see more than the outsider only where the extra
rows belong to the test course, or are the tester's own student row. Any other extra row is a refusal and nothing is
written. It also prints, per table, how many REAL rows any signed-in account can see (the baseline), so the reader
can judge it. --check runs the same check later on what is committed, read-only.

    py <launcher> iprep-staging -- <venv python> scripts/staging/seed_socratic_test.py \\
        --expect-ref wkibeptktbnaddfynrwr --beside-real [--testers 5] [--commit --password-file <path>] [--check]

Dry run by default (rolled back). --commit keeps the rows and needs --password-file: a path OUTSIDE this repository
that does not exist yet. Re-running is safe: rows that exist are left as they are, an existing account keeps its
password, and the file then lists only the accounts made in that run. --beside-real is required because the
database holds real classes (see real_guard.py); these logins are random, not the public default-password rule.
Environment: STAGING_DB_URL (never printed).
"""
import argparse
import json
import os
import secrets
import sys
import uuid
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parent))
import db_target  # noqa: E402
import real_guard  # noqa: E402

REPO = Path(__file__).resolve().parents[2]
NS = uuid.UUID("2d6f0c8e-9b1a-4c55-8e2f-5a7d3c1b9e40")  # this script's own namespace; not seed_staging's
DOMAIN = real_guard.TEST_EMAIL_DOMAIN
DENVER = ZoneInfo("America/Denver")
COURSE_CODE, TERM_CODE, SECTION_CODE = "socratic-test", "socratic-test-term", "S1"
SLUG = "socratic-test-coulomb-fb2da648"
TITLE = "Electric Charge and Coulomb's Law"
PAGE = ("https://dfpm-physics.github.io/iPREP-staging/site/gemini-course/socratic-test/"
        "socratic-test-coulomb-fb2da648.html")
FIRST_TESTER_ID = 3009990001
OUTSIDER_ID = 3009990900


def uid(kind, key):
    return str(uuid.uuid5(NS, f"{kind}:{key}"))


def deadline(days):
    """2359:59 Denver, `days` from today, in UTC (CORE.md section 2)."""
    return datetime.combine(date.today() + timedelta(days=days), time(23, 59, 59), DENVER).astimezone(timezone.utc)


def people(n):
    """[(student_id, name, email, enrolled)] for n testers and the outsider. Names are plainly synthetic."""
    out = [(FIRST_TESTER_ID + i, f"Socratic Tester {i + 1:02d}", f"socratic.tester{i + 1:02d}@{DOMAIN}", True)
           for i in range(n)]
    out.append((OUTSIDER_ID, "Socratic Outsider 01", f"socratic.outsider01@{DOMAIN}", False))
    return out


def add_auth_user(cur, user_id, email, password):
    """Insert a login unless one exists. Returns True when this run made it (so its password is the one given)."""
    cur.execute("SELECT 1 FROM auth.users WHERE id = %s OR lower(email) = lower(%s)", (user_id, email))
    if cur.fetchone():
        return False
    cur.execute(
        """INSERT INTO auth.users
             (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
              raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
              confirmation_token, recovery_token, email_change_token_new, email_change)
           VALUES (%s, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
                   %s, extensions.crypt(%s, extensions.gen_salt('bf')), now(),
                   '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', '')""",
        (user_id, email, password))
    cur.execute(
        """INSERT INTO auth.identities
             (id, provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
           VALUES (%s, %s, %s, %s, 'email', now(), now(), now())
           ON CONFLICT (provider_id, provider) DO NOTHING""",
        (uid("identity", user_id), user_id, user_id, json.dumps({"sub": user_id, "email": email, "email_verified": True})))
    return True


def build(cur, n, made):
    """Add every row. `made` collects (email, password) for logins this run created."""
    cur.execute("SET LOCAL search_path = app, public, extensions;")
    course, term = uid("course", COURSE_CODE), uid("term", TERM_CODE)
    offering, section = uid("offering", COURSE_CODE), uid("section", SECTION_CODE)
    assignment, ao, activity = uid("assignment", SLUG), uid("ao", SLUG), uid("activity", SLUG)
    today = date.today()
    cur.execute("""INSERT INTO app.terms (id, code, label, starts_on, ends_on) VALUES (%s, %s, %s, %s, %s)
                   ON CONFLICT (id) DO NOTHING""",
                (term, TERM_CODE, "Socratic test (synthetic)", today - timedelta(days=7), today + timedelta(days=180)))
    cur.execute("""INSERT INTO app.courses (id, code, title, department) VALUES (%s, %s, %s, 'Physics')
                   ON CONFLICT (id) DO NOTHING""", (course, COURSE_CODE, "Socratic tutor test (STAGING, synthetic)"))
    cur.execute("""INSERT INTO app.course_offerings (id, course_id, term_id, is_active) VALUES (%s, %s, %s, true)
                   ON CONFLICT (id) DO NOTHING""", (offering, course, term))
    cur.execute("""INSERT INTO app.sections (id, course_offering_id, code, meeting_days, period)
                   VALUES (%s, %s, %s, ARRAY['M','T'], 1) ON CONFLICT (id) DO NOTHING""",
                (section, offering, SECTION_CODE))
    cur.execute("""INSERT INTO app.assignments (id, course_id, kind_id, slug, title) VALUES (%s, %s, 'preflight', %s, %s)
                   ON CONFLICT (id) DO NOTHING""", (assignment, course, SLUG, TITLE))
    due = deadline(30)
    due_iso = due.strftime("%Y-%m-%dT%H:%M:%S.000Z")
    opens = datetime.combine(today - timedelta(days=1), time(0, 0), DENVER).astimezone(timezone.utc)
    cur.execute("""INSERT INTO app.assignment_offerings
                     (id, assignment_id, course_offering_id, due_at, due_by_day, opens_at, grading_mode,
                      points_possible, is_published, position)
                   VALUES (%s, %s, %s, %s, %s, %s, 'points', 2, true, 1) ON CONFLICT (id) DO NOTHING""",
                (ao, assignment, offering, due, json.dumps({"M": due_iso, "T": due_iso}), opens))
    cur.execute("""INSERT INTO app.assignment_due_dates (assignment_offering_id, section_id, due_at)
                   VALUES (%s, %s, %s) ON CONFLICT (assignment_offering_id, section_id) DO NOTHING""",
                (ao, section, due))
    cur.execute("""INSERT INTO app.activities (id, assignment_id, modality, slug, title, content, position)
                   VALUES (%s, %s, 'interactive', %s, %s, %s, 0) ON CONFLICT (id) DO NOTHING""",
                (activity, assignment, SLUG, TITLE, json.dumps({"artifact_url": PAGE, "access": "open"})))
    cur.execute("""INSERT INTO app.offering_activities
                     (assignment_offering_id, activity_id, grading_role, available_after, is_visible, position,
                      delivery, grading)
                   VALUES (%s, %s, 'graded', 'always', true, 0, 'interactive_tutor', 'effort')
                   ON CONFLICT DO NOTHING""", (ao, activity))
    # The class's tutor grading rule (migration 095): the defaults the course director confirmed on 2026-12-09, 1 point
    # with floor 3 for reading and for conversation (2 points in all, the assignment's value above). Only once 095 is
    # applied; before that the columns do not exist and the step is skipped, said aloud.
    cur.execute("""SELECT 1 FROM information_schema.columns WHERE table_schema = 'app'
                     AND table_name = 'course_offering_settings' AND column_name = 'tutor_reading_points'""")
    if cur.fetchone():
        cur.execute("""INSERT INTO app.course_offering_settings (course_offering_id, tutor_reading_points,
                         tutor_reading_floor, tutor_interaction_points, tutor_interaction_floor)
                       VALUES (%s, 1, 3, 1, 3)
                       ON CONFLICT (course_offering_id) DO UPDATE SET tutor_reading_points = 1, tutor_reading_floor = 3,
                         tutor_interaction_points = 1, tutor_interaction_floor = 3""", (offering,))
        print("rule     tutor grading: reading 1 pt at floor 3, conversation 1 pt at floor 3")
    else:
        print("rule     skipped: migration 095 is not applied, so there is no grading rule yet; run again after it")
    for sid, name, email, enrolled in people(n):
        user_id = uid("user", sid)
        password = secrets.token_urlsafe(12)
        if add_auth_user(cur, user_id, email, password):
            made.append((email, password, "tester" if enrolled else "outsider: NOT in the class, for the refusal test"))
        cur.execute("""INSERT INTO app.students (student_id, name, email, auth_user_id) VALUES (%s, %s, %s, %s)
                       ON CONFLICT (student_id) DO NOTHING""", (sid, name, email, user_id))
        if enrolled:
            cur.execute("""INSERT INTO app.enrollments (id, student_id, section_id, status)
                           VALUES (%s, %s, %s, 'active') ON CONFLICT (id) DO NOTHING""",
                        (uid("enrollment", sid), sid, section))
    print(f"added    course {COURSE_CODE}, term {TERM_CODE}, section {SECTION_CODE}, lesson {SLUG}")
    print(f"         due {due_iso} (30 days), open from {opens.strftime('%Y-%m-%d')}; "
          f"{n} tester(s) and 1 outsider; {len(made)} new login(s) this run")


# --- isolation ------------------------------------------------------------------------------------------------

# Real rows any signed-in account may read: the course catalog and the term calendar. Nothing else.
BASELINE_ALLOWED = {"courses", "terms"}


def _visible(cur, user_id, tables):
    """{table: set of primary-key tuples (as text) visible to this user}, or None for a table it cannot read."""
    out = {}
    cur.execute("SAVEPOINT iso")
    try:
        cur.execute("SET LOCAL ROLE authenticated")
        claims = json.dumps({"sub": user_id, "role": "authenticated", "aud": "authenticated"})
        cur.execute("SELECT set_config('request.jwt.claims', %s, true), set_config('request.jwt.claim.sub', %s, true)",
                    (claims, user_id))
        for t, pk in sorted(tables.items()):
            cur.execute("SAVEPOINT iso_t")
            try:
                if pk:
                    cur.execute(f'SELECT {", ".join(f"{chr(34)}{c}{chr(34)}::text" for c in pk)} FROM app."{t}"')  # noqa: S608
                    out[t] = {tuple(r) for r in cur.fetchall()}
                else:
                    cur.execute(f'SELECT md5(to_jsonb(r)::text) FROM app."{t}" r')  # noqa: S608
                    out[t] = {("row", r[0]) for r in cur.fetchall()}
                cur.execute("RELEASE SAVEPOINT iso_t")
            except Exception:  # noqa: BLE001  (no privilege, or a column grant): nothing is visible
                cur.execute("ROLLBACK TO SAVEPOINT iso_t")
                out[t] = None
    finally:
        cur.execute("ROLLBACK TO SAVEPOINT iso")
        cur.execute("RELEASE SAVEPOINT iso")
    return out


def isolation(cur, n):
    """Raise real_guard.Refused on a leak. Prints counts only: no name, email or row content."""
    cur.execute("SET LOCAL search_path = app, public, extensions;")
    scope = real_guard.Scope(cur, real_guard.load_real_terms())
    seed = {t: set() for t in scope.tables}
    for i, (_k, _h, v) in enumerate(scope.rows.get("courses", [])):
        if v.get("code") == COURSE_CODE:
            seed["courses"].add(i)
    if not seed["courses"]:
        raise real_guard.Refused(f"course {COURSE_CODE} is not there, so there is nothing to check.")
    test = scope._spread(seed)  # noqa: SLF001  every row under the test course, by its own foreign keys
    test_keys = {t: {scope.rows[t][i][0] for i in idx} for t, idx in test.items()}
    real_keys = {t: {scope.rows[t][i][0] for i in idx} for t, idx in scope.real.items()}
    pk_of = {t: pk for t, pk in scope.tables.items()}
    outsider = _visible(cur, uid("user", OUTSIDER_ID), pk_of)
    base = {t: len((v or set()) & real_keys.get(t, set())) for t, v in outsider.items()}
    shown = ", ".join(f"{t} {c}" for t, c in sorted(base.items()) if c) or "none"
    print(f"baseline real rows ANY signed-in account can read: {shown}")
    # The baseline is the catalog every signed-in account reads (course titles, term dates). Anything more is a leak
    # that no tester caused, and it is refused here too rather than hidden inside the baseline.
    wider = sorted(t for t, c in base.items() if c and t not in BASELINE_ALLOWED)
    if wider:
        raise real_guard.Refused("an account in no class can read real rows of: " + ", ".join(wider))
    closed = sorted(t for t, v in outsider.items() if v is None)
    print(f"tables a signed-in account cannot read at all: {len(closed)} ({', '.join(closed) or 'none'})")
    leaks = []
    for i in range(n):
        sid = FIRST_TESTER_ID + i
        mine = _visible(cur, uid("user", sid), pk_of)
        if (str(sid),) not in (mine.get("students") or set()):
            raise real_guard.Refused(f"tester {i + 1} cannot read its own student row, so the sign-in was not "
                                     "simulated and the check proves nothing.")
        if (uid("ao", SLUG),) not in (mine.get("assignment_offerings") or set()):
            raise real_guard.Refused(f"tester {i + 1} cannot read the test lesson, so the class is not set up right.")
        for t, keys in mine.items():
            extra = (keys or set()) - (outsider.get(t) or set())
            bad = {k for k in extra if k not in test_keys.get(t, set())
                   and not (t == "students" and k == (str(sid),))}
            if bad:
                leaks.append(f"tester {i + 1}: {t} {len(bad)} row(s) outside the test course "
                             f"({len(bad & real_keys.get(t, set()))} of a real class)")
    if leaks:
        raise real_guard.Refused("a tester can read rows outside the test course: " + "; ".join(leaks))
    print(f"isolation ok: each of {n} tester(s) reads nothing beyond the baseline except the test course and "
          "its own student row")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--expect-ref", required=True)
    ap.add_argument("--testers", type=int, default=5)
    ap.add_argument("--commit", action="store_true")
    ap.add_argument("--password-file", help="with --commit: a new file OUTSIDE this repository for the new logins")
    ap.add_argument("--beside-real", action="store_true", help="required while staging holds real classes")
    ap.add_argument("--check", action="store_true", help="only run the isolation check on what is committed")
    a = ap.parse_args(argv)
    if not 1 <= a.testers <= 50:
        print("REFUSED  --testers must be 1 to 50.")
        return 2
    pw_path = None
    if a.commit:
        if not a.password_file:
            print("REFUSED  --commit needs --password-file (a new file outside this repository).")
            return 2
        pw_path = Path(a.password_file).resolve()
        try:
            pw_path.relative_to(REPO)
            print("REFUSED  the password file is inside this repository. Put it outside, where git cannot see it.")
            return 2
        except ValueError:
            pass
        if pw_path.exists():
            print("REFUSED  the password file already exists. Name a new one; this script never overwrites it.")
            return 2
        if not pw_path.parent.is_dir():
            print("REFUSED  the password file's folder does not exist.")
            return 2
    url = os.environ.get("STAGING_DB_URL", "").strip()
    if not url:
        print("REFUSED  STAGING_DB_URL is not set.")
        return 2
    ref = db_target.exit_unless_staging(url, a.expect_ref).ref
    if ref != a.expect_ref:
        print(f"REFUSED  STAGING_DB_URL names project {ref}, not {a.expect_ref}.")
        return 2

    import psycopg2

    conn = psycopg2.connect(url, connect_timeout=15)
    print(f"target   staging project {ref}")
    if a.check:
        try:
            conn.set_session(readonly=True)
            isolation(conn.cursor(), a.testers)
            return 0
        except real_guard.Refused as exc:
            print(str(exc))
            return 1
        finally:
            conn.rollback()
            conn.close()

    print(f"mode     {'COMMIT' if a.commit else 'dry run (rolled back; add --commit to write)'}")
    made = []

    def work(cur):
        build(cur, a.testers, made)
        isolation(cur, a.testers)

    try:
        rc = real_guard.guarded(conn, work, commit=a.commit, beside_real=a.beside_real,
                                course_codes=(COURSE_CODE,), term_codes=(TERM_CODE,))
    finally:
        conn.close()
    if rc == 0 and a.commit and made:
        fd = os.open(pw_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write("# Socratic test logins on STAGING. Give each tester one line. Never commit this file.\n")
            f.write(f"# Sign in at https://dfpm-physics.github.io/iPREP-staging/site/ then open:\n# {PAGE}\n")
            for email, password, note in made:
                f.write(f"{email}\t{password}\t{note}\n")
        print(f"wrote    {len(made)} login(s) to the password file (not shown here)")
    elif rc == 0 and a.commit:
        print("wrote    no password file: every login already existed and kept its password")
    return rc


if __name__ == "__main__":
    sys.exit(main())
