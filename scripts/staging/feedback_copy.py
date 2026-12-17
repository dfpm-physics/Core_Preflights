#!/usr/bin/env python3
"""Copy the staging site's feedback rows to the live project (the in-place v2 rollover, after step 6).

WHY            Testers left feedback on the staging site while v2 was built there. Steps 5 and 6 of
               docs/operations/V2-ROLLOVER-IN-PLACE.md copy staff logins and class content, not feedback, so this
               copies the feedback rows too.

WHAT IT DOES   Reads every row of app.feedback on staging. Each person column (submitted_by, decided_by, resolved_by,
               completed_by) holds a staging login id; it is matched to the target login with the same email, as
               step 5 matches staff. A row is copied with its own id, so a second run copies nothing. The insert guard
               of migration 090 resets the workflow columns of a new row, so the copy inserts the row and then sets
               those columns back to the staging values in the same transaction. updated_at becomes the copy time.

REFUSES        (and writes nothing) when a person has no email on staging or no login with that email on the target,
               when a decider, resolver or completer is not staff on the target, or when the two tables' columns
               differ. A target row with the same id is skipped and reported.

DRY RUN        by default: the whole copy runs in one transaction, is read back, and is rolled back. --commit keeps
               it. The live project asks you to type its ref. Prints ids, categories and statuses only, never a
               message, a name or an email.

  py -3.14 scripts/staging/feedback_copy.py --target-ref <ref> --target-url-env PROD_PG_URL [--commit]
ENVIRONMENT    STAGING_DB_URL (the source) and the variable named by --target-url-env. No value is ever printed.
"""
import argparse
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import content_copy as cc  # noqa: E402
import db_target  # noqa: E402

PEOPLE = ("submitted_by", "decided_by", "resolved_by", "completed_by")
STAFF_ONLY = ("decided_by", "resolved_by", "completed_by")      # foreign keys to app.instructors
WORKFLOW = ("status", "triage", "agent_note", "agent_ref", "agent_at", "director_instructions", "decided_by",
            "decided_at", "resolution_note", "roadmap_ref", "resolved_by", "resolved_at", "completed_at",
            "completed_by")
NOT_COMPARED = ("updated_at",)


class Refusal(Exception):
    pass


def columns(cur):
    cur.execute("SELECT attname FROM pg_attribute WHERE attrelid = 'app.feedback'::regclass AND attnum > 0 "
                "AND NOT attisdropped ORDER BY attnum")
    return [r[0] for r in cur.fetchall()]


def read_source(cur, cols):
    cur.execute(f"SELECT {', '.join(cols)} FROM app.feedback ORDER BY created_at, id")
    rows = [dict(zip(cols, r)) for r in cur.fetchall()]
    ids = sorted({r[p] for r in rows for p in PEOPLE if r[p] is not None})
    cur.execute("SELECT id, lower(email) FROM auth.users WHERE id = ANY(%s::uuid[])", (ids,))
    email = dict(cur.fetchall())
    missing = [i for i in ids if not email.get(i)]
    if missing:
        raise Refusal(f"{len(missing)} staging person id(s) in feedback have no email on staging")
    return rows, email


def map_people(cur, rows, email):
    """Staging login id -> target login id, by email. Refuses on any gap."""
    wanted = sorted(set(email.values()))
    cur.execute("SELECT lower(email), id FROM auth.users WHERE lower(email) = ANY(%s) AND deleted_at IS NULL", (wanted,))
    by_email = {}
    for e, i in cur.fetchall():
        if e in by_email:
            raise Refusal("an email has two logins on the target")
        by_email[e] = i
    cur.execute("SELECT id FROM app.instructors")
    staff = {r[0] for r in cur.fetchall()}
    mapping, problems = {}, []
    for sid, e in email.items():
        if e not in by_email:
            problems.append(f"staging person {str(sid)[:8]}: no login with that email on the target")
        else:
            mapping[sid] = by_email[e]
    for r in rows:
        for p in STAFF_ONLY:
            if r[p] is not None and mapping.get(r[p]) not in staff:
                problems.append(f"feedback {str(r['id'])[:8]}: {p} is not staff on the target")
    if problems:
        raise Refusal("; ".join(sorted(set(problems))))
    return mapping


def target_row(r, mapping):
    t = dict(r)
    for p in PEOPLE:
        if t[p] is not None:
            t[p] = mapping[t[p]]
    return t


def write(cur, rows, mapping, cols):
    cur.execute("SELECT id FROM app.feedback WHERE id = ANY(%s::uuid[])", ([r["id"] for r in rows],))
    present = {r[0] for r in cur.fetchall()}
    done, skipped = [], []
    ins_cols = [c for c in cols if c not in WORKFLOW and c not in NOT_COMPARED]
    for r in rows:
        if r["id"] in present:
            skipped.append(r)
            continue
        t = target_row(r, mapping)
        cur.execute(f"INSERT INTO app.feedback ({', '.join(ins_cols)}) VALUES ({', '.join(['%s'] * len(ins_cols))})",
                    [t[c] for c in ins_cols])
        cur.execute(f"UPDATE app.feedback SET {', '.join(c + ' = %s' for c in WORKFLOW)} WHERE id = %s",
                    [t[c] for c in WORKFLOW] + [t["id"]])
        if cur.rowcount != 1:
            raise Refusal(f"feedback {str(r['id'])[:8]}: the workflow update touched {cur.rowcount} rows")
        done.append(r)
    return done, skipped


def read_back(cur, rows, mapping, cols):
    keep = [c for c in cols if c not in NOT_COMPARED]
    bad = []
    for r in rows:
        cur.execute(f"SELECT {', '.join(keep)} FROM app.feedback WHERE id = %s", (r["id"],))
        got = cur.fetchone()
        want = target_row(r, mapping)
        if got is None or list(got) != [want[c] for c in keep]:
            bad.append(str(r["id"])[:8])
    return bad


def main(argv=None, environ=None, confirm=cc.tty_confirm, out=print):
    environ = os.environ if environ is None else environ
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--target-ref", required=True)
    ap.add_argument("--target-url-env", required=True)
    ap.add_argument("--target-db", help=argparse.SUPPRESS)
    ap.add_argument("--commit", action="store_true")
    ap.set_defaults(source_db=None)
    args = ap.parse_args(argv)
    try:
        src_url = environ.get("STAGING_DB_URL", "").strip()
        db_target.require_staging(src_url)
        tgt_url = cc.check_target(args, environ, confirm)
    except (cc.Refusal, db_target.DbTargetError) as exc:
        out(f"REFUSED  {str(exc).removeprefix('REFUSED').strip(': ').strip()}")
        return 2
    out("source   staging app.feedback")
    out(f"target   {args.target_ref}")
    out(f"mode     {'COMMIT' if args.commit else 'dry run (copied in a transaction that is rolled back)'}")

    import psycopg2
    s = psycopg2.connect(src_url, connect_timeout=15)
    s.set_session(isolation_level="REPEATABLE READ", readonly=True)
    t = psycopg2.connect(tgt_url, connect_timeout=15)
    scur, tcur = s.cursor(), t.cursor()
    try:
        cols = columns(scur)
        if cols != columns(tcur):
            raise Refusal("app.feedback has different columns on staging and the target")
        rows, email = read_source(scur, cols)
        s.rollback()
        t.rollback()          # the column read opened a transaction; the copy needs its own, serializable
        tcur.execute("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE")
        mapping = map_people(tcur, rows, email)
        done, skipped = write(tcur, rows, mapping, cols)
        bad = read_back(tcur, done, mapping, cols)
        if bad:
            raise Refusal("read back differs for " + ", ".join(bad))
    except Refusal as exc:
        t.rollback()
        t.close()
        out(f"REFUSED  {exc}. Nothing was written.")
        return 1
    except Exception as exc:   # never print the error text: a failing row would show message text and names
        t.rollback()
        t.close()
        out(f"FAILED   {type(exc).__name__} stopped the copy. Nothing was written.")
        return 1
    finally:
        s.close()
    for r in done:
        out(f"COPY     {str(r['id'])[:8]}  {r['created_at']:%Y-%m-%d}  {r['role'] or '-':<8}{r['category']:<9}{r['status']}")
    for r in skipped:
        out(f"SKIP     {str(r['id'])[:8]}  already on the target")
    out(f"summary  {len(rows)} on staging: {len(done)} to copy, {len(skipped)} already there; "
        f"{len(mapping)} person id(s) matched by email")
    if not args.commit:
        t.rollback()
        t.close()
        out(f"RESULT   dry run: {len(done)} row(s) copied and read back, then rolled back. Nothing was written.")
        return 0
    t.commit()
    t.close()
    out(f"RESULT   committed {len(done)} row(s); every row reads back")
    return 0


if __name__ == "__main__":
    sys.exit(main())
