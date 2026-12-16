#!/usr/bin/env python3
"""Copy REAL STAFF logins ONE WAY, from the staging project into the live project, matched by email. Never back.

The plan is docs/operations/V2-ROLLOVER-IN-PLACE.md, step 5. Run it BEFORE content_copy.py: that tool maps every staff
foreign key by email and refuses a staff member who has no account with an instructors row on the target.

WHO IS COPIED   Every staging login with an app.instructors row whose email is not at the test domain
(prep-staging.example). Cadets are never copied (decided by the course director on 2026-12-16: the Spring roster is
imported again on the live site). Made-up test logins are never copied.

WHAT HAPPENS TO EACH ONE (matched on lower-cased email against the target's auth.users)
  MATCH      the target already has ONE login with that email and it has an instructors row. Nothing is written. The
             person keeps the target's password (decided on 2026-12-16: production's password wins) and the target's
             instructors row, including is_global_admin.
  MATCH+ROW  the target has ONE login with that email but no instructors row and no cadet record. An instructors row is
             added (the staging name; is_global_admin false). The target's password is kept.
  NEW        no login with that email on the target. The staging auth.users row is inserted with the SAME id and the
             same password hash, with its auth.identities rows, and an instructors row (the staging name;
             is_global_admin false). The person signs in with their staging password.
  CONFLICT   anything else: two target logins with one email, a target login that belongs to a cadet, a staging id
             already used on the target by another email, two staging logins with one email. A conflict refuses the
             whole run: nothing is written.
  is_global_admin is NEVER copied. A staging global admin who is NEW is reported, so the director sets it by hand.

SAFETY
  * Dry run by default: every decision is made inside a transaction that is rolled back. --commit writes, in ONE
    SERIALIZABLE transaction, and re-plans inside it first. It only INSERTS. It never updates or deletes a target row.
  * Source: the staging project (STAGING_DB_URL), read only, or a scratch database on its server (--source-db).
  * Target: named by --target-ref and a URL in the variable named by --target-url-env (or --prompt-url: typed, not
    shown), and the URL must name that ref. The staging project's own database is refused. A scratch database on the
    staging server is allowed (--target-db). The LIVE project is refused unless the operator types its ref at a prompt.
  * Writing auth.users needs the target's `postgres` login. The tool never prints a password, a hash or a URL. The
    report names people by email only, which is what the course director asked for.
  * A second run finds every person as MATCH and writes nothing.
  * --undo-file PATH (with --commit) writes the inserted ids to a local file, so the step can be taken back with
    `DELETE FROM auth.users WHERE id IN (...)` (the instructors and identities rows go with it). The file holds ids
    only. Keep it out of git (_snapshots/ is ignored).

  py -3.14 scripts/staging/rollover_accounts.py --target-ref <ref> --target-url-env PROD_PG_URL [--commit]
Exit 0 when every person is planned (or written) with no conflict, 1 on a conflict or failure, 2 when it refuses to run.
"""
import argparse
import getpass
import json
import os
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import content_copy as cc  # noqa: E402
import db_target  # noqa: E402
import real_guard  # noqa: E402

STAGING_REF, PRODUCTION_REF = db_target.STAGING_REF, db_target.PRODUCTION_REF
TEST_DOMAIN = real_guard.TEST_EMAIL_DOMAIN


class Refusal(Exception):
    pass


def cols(cur, schema, table):
    """{column: is_generated} of a table, in column order."""
    cur.execute("SELECT a.attname::text, a.attgenerated <> '' FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid "
                "JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = %s AND c.relname = %s AND a.attnum > 0 "
                "AND NOT a.attisdropped ORDER BY a.attnum", (schema, table))
    return dict(cur.fetchall())


def rows(cur, sql, params=()):
    cur.execute(sql, params)
    return [json.loads(r[0]) for r in cur.fetchall()]


def read_source(cur):
    """The real staff of staging: [{user, identities, instructor}]. Refuses two logins with one email."""
    users = rows(cur, "SELECT to_jsonb(u)::text FROM auth.users u JOIN app.instructors i ON i.id = u.id ORDER BY u.id")
    out, seen = [], {}
    read_source.skipped = 0
    for u in users:
        email = (u.get("email") or "").strip().lower()
        if not email or email.endswith("@" + TEST_DOMAIN):
            read_source.skipped += 1
            continue
        if email in seen:
            raise Refusal(f"staging holds two staff logins for {email}")
        seen[email] = u["id"]
        ident = rows(cur, "SELECT to_jsonb(x)::text FROM auth.identities x WHERE x.user_id = %s ORDER BY x.provider",
                     (u["id"],))
        instr = rows(cur, "SELECT to_jsonb(i)::text FROM app.instructors i WHERE i.id = %s", (u["id"],))[0]
        out.append({"email": email, "user": u, "identities": ident, "instructor": instr})
    return out


class Plan:
    def __init__(self):
        self.lines, self.conflicts, self.notes = [], [], []
        self.new, self.add_row = [], []   # [person], [(person, target id)]
        self.matched = 0


def plan_accounts(cur, people):
    """Decide each person against the target, inside the caller's transaction. Writes nothing."""
    plan = Plan()
    for p in people:
        email, sid = p["email"], p["user"]["id"]
        cur.execute("SELECT u.id::text, (i.id IS NOT NULL), EXISTS (SELECT 1 FROM app.students s WHERE s.auth_user_id = u.id) "
                    "FROM auth.users u LEFT JOIN app.instructors i ON i.id = u.id WHERE lower(u.email::text) = %s", (email,))
        hits = cur.fetchall()
        if len(hits) > 1:
            plan.conflicts.append(f"CONFLICT   {email}: the target holds {len(hits)} logins with this email")
            continue
        if hits:
            tid, has_instr, is_cadet = hits[0]
            if has_instr:
                plan.matched += 1
                plan.lines.append(f"MATCH      {email}: already on the target; keeps the target's password and role")
            elif is_cadet:
                plan.conflicts.append(f"CONFLICT   {email}: the target login with this email belongs to a cadet")
            else:
                plan.add_row.append((p, tid))
                plan.lines.append(f"MATCH+ROW  {email}: login on the target has no staff row; one is added "
                                  "(target password kept)")
            continue
        cur.execute("SELECT lower(email::text) FROM auth.users WHERE id = %s", (sid,))
        clash = cur.fetchone()
        if clash is not None:
            plan.conflicts.append(f"CONFLICT   {email}: its staging id is already a target login with another email")
            continue
        cur.execute("SELECT count(*) FROM app.instructors WHERE id = %s", (sid,))
        if cur.fetchone()[0]:
            plan.conflicts.append(f"CONFLICT   {email}: its staging id is already a target instructors row")
            continue
        for ident in p["identities"]:
            cur.execute("SELECT count(*) FROM auth.identities WHERE id = %s OR (provider = %s AND provider_id = %s)",
                        (ident.get("id"), ident.get("provider"), ident.get("provider_id")))
            if cur.fetchone()[0]:
                plan.conflicts.append(f"CONFLICT   {email}: one of its sign-in identities is already on the target")
                break
        else:
            plan.new.append(p)
            if not p["identities"]:
                plan.notes.append(f"NOTE       {email}: has no sign-in identity on staging; copied without one, so it may "
                                  "not sign in until its password is reset")
            admin = " (a global admin on staging: set that by hand on the target if wanted)" \
                if p["instructor"].get("is_global_admin") else ""
            plan.lines.append(f"NEW        {email}: login copied with its staging password{admin}")
    return plan


def insert_row(cur, schema, table, row, tcols):
    """INSERT one row from a JSON object, using only the columns the target has and does not generate."""
    use = [c for c, gen in tcols.items() if not gen and c in row]
    names = ", ".join(f'"{c}"' for c in use)
    sub = {c: row[c] for c in use}
    cur.execute(f'INSERT INTO {schema}."{table}" ({names}) SELECT {names} FROM '   # noqa: S608 -- names from the catalog
                f'jsonb_populate_record(NULL::{schema}."{table}", %s::jsonb)', (json.dumps(sub),))


def check_columns(scur, tcur):
    """Refuse when a staging column that carries data has no place on the target (a different auth version)."""
    for schema, table in (("auth", "users"), ("auth", "identities"), ("app", "instructors")):
        s, t = cols(scur, schema, table), cols(tcur, schema, table)
        if not t:
            raise Refusal(f"the target has no table {schema}.{table}")
        lost = sorted(c for c, gen in s.items() if not gen and c not in t)
        if lost:
            raise Refusal(f"{schema}.{table}: staging columns {', '.join(lost)} have no place on the target")


def write(cur, plan):
    tu, ti, tin = cols(cur, "auth", "users"), cols(cur, "auth", "identities"), cols(cur, "app", "instructors")
    for p in plan.new:
        insert_row(cur, "auth", "users", p["user"], tu)
        for ident in p["identities"]:
            insert_row(cur, "auth", "identities", ident, ti)
        insert_row(cur, "app", "instructors", dict(p["instructor"], is_global_admin=False), tin)
        if "target_staff" in cols(cur, "app", "credential_events"):
            # The audit record create-instructor writes for a new login (migration 093). The actor is NULL: no
            # signed-in person made it; this tool did, and the CHANGELOG records who ran it.
            cur.execute("INSERT INTO app.credential_events (event, target_staff) VALUES ('staff_login_created', %s)",
                        (p["user"]["id"],))
    for p, tid in plan.add_row:
        insert_row(cur, "app", "instructors", dict(p["instructor"], id=tid, is_global_admin=False), tin)


def undo_text(plan):
    """The ids this run inserts, in two sections. Deleting a login removes its identities and staff row with it; a staff
    row added to a login that was already there is removed by its own id, and the login stays."""
    lines = ["# auth.users ids inserted (DELETE FROM auth.users WHERE id IN (...))"]
    lines += [p["user"]["id"] for p in plan.new]
    lines += ["# app.instructors rows added to existing logins (DELETE FROM app.instructors WHERE id IN (...))"]
    lines += [tid for _p, tid in plan.add_row]
    return "\n".join(lines) + "\n"


def read_back(cur, people, plan):
    """(expected, found): every person has exactly one login and one instructors row on the target, and each NEW login
    carries the same password hash as on staging (compared inside the database query, never printed)."""
    found = 0
    for p in people:
        cur.execute("SELECT count(*) FROM auth.users u JOIN app.instructors i ON i.id = u.id WHERE lower(u.email::text) = %s",
                    (p["email"],))
        found += cur.fetchone()[0] == 1
    same_hash = 0
    for p in plan.new:
        cur.execute("SELECT encrypted_password IS NOT DISTINCT FROM %s FROM auth.users WHERE id = %s",
                    (p["user"].get("encrypted_password"), p["user"]["id"]))
        r = cur.fetchone()
        same_hash += bool(r and r[0])
    return len(people), found, len(plan.new), same_hash


def target_url(args, environ, confirm):
    """Reuse content_copy's target rules (scratch database, URL env, typed production ref)."""
    if args.prompt_url and not args.target_db:
        environ = dict(environ)
        environ["_ROLLOVER_TARGET_URL"] = getpass.getpass("Target postgres URL (not shown): ")
        args.target_url_env = "_ROLLOVER_TARGET_URL"
    try:
        return cc.check_target(args, environ, confirm)
    except cc.Refusal as exc:
        raise Refusal(str(exc))


def main(argv=None, environ=None, confirm=cc.tty_confirm, out=print):
    environ = os.environ if environ is None else environ
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--target-ref", required=True)
    ap.add_argument("--target-url-env", help="NAME of the environment variable holding the target's postgres URL")
    ap.add_argument("--prompt-url", action="store_true", help="type the target URL at a hidden prompt instead")
    ap.add_argument("--target-db", help="proof only: a scratch database on the staging server")
    ap.add_argument("--source-db", help="proof only: read a scratch database on the staging server instead of staging's own")
    ap.add_argument("--undo-file", help="with --commit: write the inserted ids here (a local, git-ignored path)")
    ap.add_argument("--commit", action="store_true")
    args = ap.parse_args(argv)

    try:
        src_url = environ.get("STAGING_DB_URL", "").strip()
        db_target.require_staging(src_url)
        if args.source_db:
            if args.source_db == "postgres" or not re.fullmatch(r"[a-z0-9_]+", args.source_db):
                raise Refusal("--source-db names a scratch database (letters, digits, underscores)")
            src_url = db_target.with_dbname(src_url, args.source_db)
            db_target.require_staging(src_url)
        tgt_url = target_url(args, environ, confirm)
        if args.undo_file and Path(args.undo_file).exists():
            raise Refusal("--undo-file already exists; name a new file")
    except (Refusal, db_target.DbTargetError) as exc:
        out(f"REFUSED  {str(exc).removeprefix('REFUSED').strip(': ').strip()}")
        return 2
    out(f"source   staging{' scratch database ' + args.source_db if args.source_db else ''} (real staff only; no cadets)")
    out(f"target   {args.target_ref}{' scratch database ' + args.target_db if args.target_db else ''}")
    out(f"mode     {'COMMIT' if args.commit else 'dry run (planned in a transaction that is rolled back)'}")

    import psycopg2
    s = psycopg2.connect(src_url, connect_timeout=15)
    s.set_session(isolation_level="REPEATABLE READ", readonly=True)
    scur = s.cursor()
    t = psycopg2.connect(tgt_url, connect_timeout=15)
    if not args.commit:
        t.set_session(readonly=True)    # a dry run cannot write, even by mistake
    tcur = t.cursor()
    try:
        people = read_source(scur)
        check_columns(scur, tcur)
        plan = plan_accounts(tcur, people)
    except Refusal as exc:
        out(f"REFUSED  {exc}")
        s.close()
        t.close()
        return 1
    finally:
        s.rollback()
    s.close()
    t.rollback()
    for line in plan.lines + plan.notes + plan.conflicts:
        out(line)
    if read_source.skipped:
        out(f"skipped  {read_source.skipped} staging staff login(s) with no email or a test address (not copied)")
    out(f"summary  {len(people)} staff: {plan.matched} match, {len(plan.add_row)} match+row, {len(plan.new)} new, "
        f"{len(plan.conflicts)} conflict")
    if plan.conflicts:
        out(f"RESULT   {len(plan.conflicts)} conflict(s). Nothing was written. Resolve each one, then run again.")
        t.close()
        return 1
    if not args.commit:
        out(f"RESULT   dry run: {len(plan.new)} login(s) and {len(plan.new) + len(plan.add_row)} instructors row(s) would be "
            "inserted. Nothing was written. Add --commit to write.")
        t.close()
        return 0
    try:
        tcur.execute("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE")
        plan = plan_accounts(tcur, people)          # again, inside the write transaction
        if plan.conflicts:
            raise Refusal("; ".join(plan.conflicts))
        write(tcur, plan)
        if args.undo_file:   # written before the commit, so a commit is never left without its undo list
            Path(args.undo_file).write_text(undo_text(plan), encoding="utf-8")
        t.commit()
    except Exception as exc:  # noqa: BLE001
        t.rollback()
        t.close()
        out(f"REFUSED  {type(exc).__name__}: {(str(exc).strip().splitlines() or [''])[0][:300]}. Rolled back; nothing written.")
        return 1
    if args.undo_file:
        out(f"undo     {len(plan.new)} login id(s) and {len(plan.add_row)} added staff row id(s) in the undo file")
    t.set_session(readonly=True)
    exp, found, new, same = read_back(t.cursor(), people, plan)
    t.rollback()
    t.close()
    out(f"read back staff with one login and one staff row: expected {exp}, found {found}; "
        f"new logins with the staging password hash: expected {new}, found {same}")
    ok = exp == found and new == same
    out(f"RESULT   committed {len(plan.new)} login(s), {len(plan.new) + len(plan.add_row)} instructors row(s); "
        + ("every person reads back" if ok else "READ-BACK MISMATCH"))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
