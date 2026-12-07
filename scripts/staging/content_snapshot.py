#!/usr/bin/env python3
"""Save the CLASS CONTENT tables of the staging project to local files, check them, and keep a rolling set.

WHY   Staging is on the free tier and has no paid backups, but since 2026-12-04 it holds real classes for the next term
(docs/operations/V2-PAID-PROJECT-CUTOVER.md, Phase 0). These files are the only other copy.

WHAT IS SAVED   The content tables of the plan's section 6, plus `instructors` (id, name, admin flag), which the
content points at. One file per table, <table>.jsonl, one whole row per line, and a manifest.json with the count read
in the same REPEATABLE READ READ ONLY transaction, the byte size and the sha256 of each file. The writing, the
three checks and the folder rules are step1_snapshot.py's, reused: the folder must be ignored by git, must be new, and
each file must hold exactly the count the transaction saw and read back from disk with the same hash.
No cadet table is read: no students, enrollments, submissions or grades. No auth table, no password hash.

KINDS   (the folder is <root>/<kind>-[<label>-]<UTC time>; the root defaults to _snapshots/content in this repository)
  nightly         The nightly job. After the checks it compares each table's count with the newest earlier nightly
                  snapshot, and reports any table that SHRANK (exit 1). Then it deletes nightly folders beyond the newest
                  --keep (default 14). It deletes only folders named nightly-<time> that hold nothing but a manifest and
                  .jsonl files.
  pre-migration   Before a migration is applied to staging (Phase 0 step 5). --label names the migration. Never pruned.
                  step1_apply.py refuses to apply or roll back a migration on staging with --commit unless it is given a
                  pre-migration folder that verifies (see --check below) and is under two hours old.
  pre-copy        Taken by content_copy.py of its target before it writes. Never pruned.

  --check FOLDER  Re-check an existing folder against its files and the live counts. Writes nothing. Exit 0 only when
                  every file matches the manifest and no table is below its saved count.

CONNECTION   step1_conn.py's options: --url-env STAGING_DB_URL for staging. The live project is refused.

  py -3.14 scripts/staging/content_snapshot.py --url-env STAGING_DB_URL --kind nightly
  py -3.14 scripts/staging/content_snapshot.py --url-env STAGING_DB_URL --kind pre-migration --label 089
  py -3.14 scripts/staging/content_snapshot.py --url-env STAGING_DB_URL --check _snapshots/content/<folder>

A paused free project makes the nightly run fail (it cannot connect). That failure is the signal: unpause the project
in the dashboard.
"""
import argparse
import json
import re
import shutil
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import db_target  # noqa: E402
import step1_conn as conn  # noqa: E402
import step1_snapshot as s1  # noqa: E402

REPO = Path(__file__).resolve().parents[2]
DEFAULT_ROOT = REPO / "_snapshots" / "content"
# Foreign-key order: a restore inserts them in this order.
TABLES = ["assignment_kinds", "courses", "terms", "instructors", "course_offerings", "sections", "assignments",
          "activities", "questions", "question_keys", "part_sets", "assignment_offerings", "offering_activities",
          "assignment_due_dates", "letter_scales", "course_offering_settings", "staff_assignments"]
KINDS = ("nightly", "pre-migration", "pre-copy")
STAMP = re.compile(r"\d{8}T\d{6}Z")
NIGHTLY = re.compile(r"nightly-\d{8}T\d{6}Z")
LABEL = re.compile(r"[A-Za-z0-9_.-]{1,60}")


def stamp(now=None):
    return (now or datetime.now(timezone.utc)).strftime("%Y%m%dT%H%M%SZ")


def folder_for(root, kind, label=None, now=None):
    return Path(root) / "-".join([kind] + ([label] if label else []) + [stamp(now)])


def take(connect, ref, folder, kind, tables=TABLES, database="postgres"):
    """Write one consistent snapshot of `tables` into the new `folder`. Returns the manifest."""
    c = connect()
    c.set_session(isolation_level="REPEATABLE READ", readonly=True, autocommit=False)
    cur = c.cursor()
    cur.execute("SET TIME ZONE 'UTC'")
    manifest = {"taken_at": datetime.now(timezone.utc).isoformat(), "project": ref, "kind": kind,
                "database": database, "tables": {}}
    folder.mkdir(parents=True, exist_ok=False)
    for t in tables:
        cur.execute(f"SELECT count(*) FROM app.{t}")  # noqa: S608 -- fixed names above
        in_txn = cur.fetchone()[0]
        n = 0
        named = c.cursor(name=f"snap_{t}")
        named.itersize = 2000
        named.execute(f"SELECT to_jsonb(m)::text FROM app.{t} m")  # noqa: S608
        with open(folder / f"{t}.jsonl", "w", encoding="utf-8", newline="\n") as fh:
            for (js,) in named:
                fh.write(js + "\n")   # jsonb text escapes newlines, so one row is one line
                n += 1
        named.close()
        manifest["tables"][t] = {"count_in_transaction": in_txn, "lines_written": n}
    c.rollback()
    c.close()
    for t in tables:
        _n, sha, size = s1.file_facts(folder / f"{t}.jsonl")
        manifest["tables"][t].update(sha256=sha, bytes=size)
    (folder / "manifest.json").write_text(json.dumps(manifest, indent=1), encoding="utf-8")
    return manifest


def check(connect, folder):
    """(manifest, failures, warnings) for a folder against its files and the live counts. Reads only."""
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    disk = {t: s1.file_facts(folder / f"{t}.jsonl") for t in manifest["tables"] if (folder / f"{t}.jsonl").is_file()}
    c = connect()
    c.set_session(readonly=True, autocommit=False)
    fresh = s1.live_counts(c, list(manifest["tables"]))
    c.rollback()
    c.close()
    fails, warns = s1.judge(manifest, disk, fresh)
    return manifest, fails, warns


def nightly_folders(root, project=None, database=None):
    """Nightly folders under root, oldest first. With project/database, only snapshots of that one database: a scratch
    or other-project nightly in the same root is never compared with, or counted against --keep for, the real one."""
    root = Path(root)
    if not root.is_dir():
        return []
    found = sorted(p for p in root.iterdir() if p.is_dir() and NIGHTLY.fullmatch(p.name) and (p / "manifest.json").is_file())
    if project is None and database is None:
        return found
    keep = []
    for p in found:
        try:
            m = json.loads((p / "manifest.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if (project is None or m.get("project") == project) and (database is None or m.get("database", "postgres") == database):
            keep.append(p)
    return keep


def shrank(previous, current):
    """Pure. [(table, before, now)] for every table whose count fell since the previous manifest."""
    out = []
    for t, m in current["tables"].items():
        old = previous.get("tables", {}).get(t)
        if old is not None and m["count_in_transaction"] < old["count_in_transaction"]:
            out.append((t, old["count_in_transaction"], m["count_in_transaction"]))
    return out


def prune(root, keep, out=print, project=None, database=None):
    """Delete nightly folders beyond the newest `keep`. Only a folder holding nothing but manifest.json and .jsonl
    files is deleted; any other is reported and left. Returns the names deleted."""
    gone = []
    for p in nightly_folders(root, project, database)[:-keep] if keep > 0 else []:
        stray = [f.name for f in p.iterdir() if not (f.is_file() and (f.name == "manifest.json" or f.suffix == ".jsonl"))]
        if stray:
            out(f"NOTE     left {p.name}: it holds files this script did not write ({', '.join(stray[:3])})")
            continue
        shutil.rmtree(p)
        gone.append(p.name)
    return gone


def fresh_enough(manifest, hours=2, now=None):
    taken = datetime.fromisoformat(manifest["taken_at"])
    return (now or datetime.now(timezone.utc)) - taken <= timedelta(hours=hours)


def main(argv=None, out=print):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    conn.add_args(ap, tier_default="read")
    ap.add_argument("--kind", choices=KINDS)
    ap.add_argument("--label", help="pre-migration: the migration's number or name")
    ap.add_argument("--root", default=str(DEFAULT_ROOT), help="where snapshot folders go (default _snapshots/content)")
    ap.add_argument("--keep", type=int, default=14, help="nightly: how many nightly folders to keep (default 14)")
    ap.add_argument("--target-db", help="a scratch database on the staging server, instead of the project's own")
    ap.add_argument("--check", metavar="FOLDER", help="re-check an existing folder; writes nothing")
    args = ap.parse_args(argv)

    if bool(args.kind) == bool(args.check):
        sys.exit("REFUSED  give exactly one of --kind or --check.")
    if args.label and not LABEL.fullmatch(args.label):
        sys.exit("REFUSED  --label may hold letters, digits, dot, dash and underscore only.")
    if args.kind == "pre-migration" and not args.label:
        sys.exit("REFUSED  --kind pre-migration needs --label <migration>.")
    if args.keep < 1:
        sys.exit("REFUSED  --keep must be at least 1.")
    spec = conn.resolve(args, False, "(no flag: the live project is never read by this tool)")
    if spec.ref != db_target.STAGING_REF:
        sys.exit("REFUSED  this tool reads the staging project only.")
    connect = spec.connect
    if args.target_db:
        if not spec.url:
            sys.exit("REFUSED  --target-db needs a URL connection (--url-env).")
        surl = db_target.with_dbname(spec.url, args.target_db)
        db_target.exit_unless_staging(surl)
        sspec = conn.from_url(surl)
        connect = sspec.connect

    if args.check:
        folder = Path(args.check)
        manifest, fails, warns = check(connect, folder)
        if manifest.get("project") != spec.ref or manifest.get("database", "postgres") != (args.target_db or "postgres"):
            sys.exit("REFUSED  the snapshot and this connection name different databases.")
        s1.report(manifest, fails, warns)
        return 1 if fails else 0

    root = Path(args.root)
    folder = folder_for(root, args.kind, args.label)
    s1.check_folder_rules(folder)
    if folder.exists():
        sys.exit("REFUSED  that folder already exists.")
    db = args.target_db or "postgres"
    earlier = nightly_folders(root, spec.ref, db) if args.kind == "nightly" else []
    out(f"reading  {conn.label(spec)}{' database ' + args.target_db if args.target_db else ''} into {folder.name} "
        "(read-only, one snapshot)")
    try:
        take(connect, spec.ref, folder, args.kind, database=args.target_db or "postgres")
    except Exception as exc:  # noqa: BLE001 -- a paused project lands here, and must be loud
        out(f"FAILED   could not take the snapshot: {type(exc).__name__}: {(str(exc).strip().splitlines() or [''])[0][:160]}")
        out("         If the free project is paused, unpause it in the dashboard. Data is kept while paused.")
        # Never remove a folder another run made: a FileExistsError means that run got there first.
        if not isinstance(exc, FileExistsError) and folder.exists() and not (folder / "manifest.json").exists():
            shutil.rmtree(folder)
        return 2
    manifest, fails, warns = check(connect, folder)
    s1.report(manifest, fails, warns)
    if args.kind == "nightly":
        if earlier:
            prev = json.loads((earlier[-1] / "manifest.json").read_text(encoding="utf-8"))
            for t, before, now in shrank(prev, manifest):
                fails.append(f"{t}: {now} row(s), down from {before} in {earlier[-1].name}")
                out(f"SHRANK   {t}: {before} -> {now} since {earlier[-1].name}")
            if not shrank(prev, manifest):
                out(f"compared with {earlier[-1].name}: no table shrank")
        else:
            out("compared with nothing: this is the first nightly snapshot")
        if not fails:
            for name in prune(root, args.keep, out, spec.ref, db):
                out(f"pruned   {name}")
        else:
            out("NOTE     nothing pruned, because this run failed")
    out(f"folder   {folder}")
    if fails:
        out(f"RESULT   FAILED ({len(fails)})")
    elif args.kind == "pre-migration":
        out("RESULT   verified. The migration may be applied; pass this folder to step1_apply.py --content-snapshot.")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
