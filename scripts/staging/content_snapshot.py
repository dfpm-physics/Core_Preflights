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

FIGURES   The question images live in the Storage bucket lesson-figures, and a Supabase backup does not include Storage
files. So a snapshot of the project's own database also saves every object in that bucket. The list (path, size,
content type) is read from storage.objects in the same read-only transaction as the tables. Each object's bytes are then
read from the bucket's public address, with GET only, and saved as figures/<sha256>.bin; figures.jsonl holds one line
per object (path, size, content_type, sha256). An object that cannot be read, or whose size differs from the list,
fails the snapshot. Nothing is ever written, moved or deleted in Storage. A snapshot of a --target-db scratch database
saves no figures (a scratch database has no bucket).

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
                  every file matches the manifest and no table is below its saved count. For figures: every saved file
                  must hash to its line, and every saved object must still be in the bucket (one that is gone fails).
                  Each saved object is read again from the bucket and compared; one whose bytes changed, and one added
                  since, is reported as a note. A nightly run also reports the bucket as SHRANK when it holds fewer
                  objects than the newest earlier nightly.

CONNECTION   step1_conn.py's options: --url-env STAGING_DB_URL for staging. The live project is refused.

  py -3.14 scripts/staging/content_snapshot.py --url-env STAGING_DB_URL --kind nightly
  py -3.14 scripts/staging/content_snapshot.py --url-env STAGING_DB_URL --kind pre-migration --label 089
  py -3.14 scripts/staging/content_snapshot.py --url-env STAGING_DB_URL --check _snapshots/content/<folder>

A paused free project makes the nightly run fail (it cannot connect). That failure is the signal: unpause the project
in the dashboard.
"""
import argparse
import hashlib
import http.client
import json
import re
import shutil
import sys
import urllib.error
import urllib.parse
import urllib.request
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
BUCKET = "lesson-figures"
FIG_DIR = "figures"
FIG_LIST = "figures.jsonl"
BLOB = re.compile(r"[0-9a-f]{64}\.bin")


def stamp(now=None):
    return (now or datetime.now(timezone.utc)).strftime("%Y%m%dT%H%M%SZ")


def folder_for(root, kind, label=None, now=None):
    return Path(root) / "-".join([kind] + ([label] if label else []) + [stamp(now)])


# ------------------------------------------------------------------------------------------------- Storage figures
def public_base(ref):
    return f"https://{ref}.supabase.co/storage/v1/object/public/{BUCKET}/"


def http_get(url, timeout=60):
    """GET only: (status, body). This module never sends any other method to Storage."""
    req = urllib.request.Request(url, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:  # noqa: S310 -- fixed supabase.co host
            return resp.status, resp.read()
    except urllib.error.HTTPError as exc:
        return exc.code, b""


def list_figures(cur):
    """[(path, size or None, content_type or None)] for every object in the bucket, ordered by path. Reads only."""
    cur.execute("SELECT name, metadata->>'size', metadata->>'mimetype' FROM storage.objects "
                "WHERE bucket_id = %s ORDER BY name", (BUCKET,))
    return [(n, int(s) if s is not None else None, t) for n, s, t in cur.fetchall()]


def plain_path(p):
    return (isinstance(p, str) and bool(p) and not p.startswith("/") and "\\" not in p
            and not any(ord(ch) < 32 or ord(ch) == 127 for ch in p)
            and all(seg not in ("", ".", "..") for seg in p.split("/")))


def fetch_figure(ref, path, get):
    """The bytes of one object, read from the bucket's public address. Raises when it cannot be read."""
    if not plain_path(path):
        raise ValueError(f"figure path {path!r} is not a plain path inside the bucket")
    st, body = get(public_base(ref) + urllib.parse.quote(path))
    if st != 200:
        raise RuntimeError(f"figure {path}: HTTP {st} from the bucket")
    return body


def save_figures(listing, folder, ref, get):
    """Save every listed object into folder/figures/<sha256>.bin and write figures.jsonl. Returns the manifest entry."""
    d = folder / FIG_DIR
    d.mkdir()
    lines, total = [], 0
    for path, size, ctype in listing:
        body = fetch_figure(ref, path, get)
        if size is not None and len(body) != size:
            raise RuntimeError(f"figure {path}: read {len(body)} bytes, the bucket lists {size} (changed during the "
                               "snapshot?); run it again")
        sha = hashlib.sha256(body).hexdigest()
        blob = d / f"{sha}.bin"
        if not blob.exists():   # two paths with the same bytes share one file
            blob.write_bytes(body)
        if hashlib.sha256(blob.read_bytes()).hexdigest() != sha:
            raise RuntimeError(f"figure {path}: the saved file does not read back equal")
        lines.append({"path": path, "size": len(body), "content_type": ctype, "sha256": sha})
        total += len(body)
    with open(folder / FIG_LIST, "w", encoding="utf-8", newline="\n") as fh:
        for line in lines:
            fh.write(json.dumps(line, sort_keys=True) + "\n")
    _n, sha, size = s1.file_facts(folder / FIG_LIST)
    return {"bucket": BUCKET, "count_in_transaction": len(listing), "lines_written": len(lines), "sha256": sha,
            "bytes": size, "object_bytes": total}


def check_figures(manifest, folder, live, get):
    """(failures, warnings) for a snapshot's figures. The files are checked against figures.jsonl and the manifest;
    then, with `live` (list_figures() now), each saved object against the bucket. Reads only."""
    m = manifest.get("figures")
    if m is None:
        return [], ["this snapshot holds no figures (a scratch database, or taken before figures were saved)"]
    fails, warns = [], []
    lst = folder / FIG_LIST
    if not lst.is_file():
        return [f"figures: {FIG_LIST} missing on disk"], []
    n, sha, _size = s1.file_facts(lst)
    if m["lines_written"] != m["count_in_transaction"]:
        fails.append(f"figures: wrote {m['lines_written']} line(s), the bucket listed {m['count_in_transaction']}")
    if n != m["lines_written"] or sha != m["sha256"]:
        fails.append(f"figures: {FIG_LIST} on disk ({n} lines) does not match the manifest ({m['lines_written']})")
    entries = []
    for i, raw in enumerate(lst.read_text(encoding="utf-8").splitlines(), 1):
        try:
            e = json.loads(raw)
            ok = plain_path(e["path"]) and BLOB.fullmatch(f"{e['sha256']}.bin") and isinstance(e["size"], int)
        except (ValueError, KeyError, TypeError):
            ok = False
        if not ok:
            fails.append(f"figures: line {i} of {FIG_LIST} is not a valid entry")
            continue
        entries.append(e)
        blob = folder / FIG_DIR / f"{e['sha256']}.bin"
        if not blob.is_file():
            fails.append(f"figure {e['path']}: the saved file is missing")
            continue
        data = blob.read_bytes()
        if len(data) != e["size"] or hashlib.sha256(data).hexdigest() != e["sha256"]:
            fails.append(f"figure {e['path']}: the saved file does not match its line")
    if live is None:
        return fails, warns
    now = {p for p, _s, _t in live}
    for e in entries:
        if e["path"] not in now:
            fails.append(f"figure {e['path']}: GONE from the bucket (the saved copy is the only one)")
            continue
        try:
            body = fetch_figure(manifest["project"], e["path"], get)
        except (ValueError, RuntimeError, OSError, http.client.HTTPException) as exc:
            fails.append(f"figure {e['path']}: listed in the bucket but cannot be read ({exc})")
            continue
        if hashlib.sha256(body).hexdigest() != e["sha256"]:
            warns.append(f"figure {e['path']}: its bytes changed in the bucket since the snapshot")
    added = len(now - {e["path"] for e in entries})
    if added:
        warns.append(f"figures: {added} object(s) added to the bucket since the snapshot")
    return fails, warns


def take(connect, ref, folder, kind, tables=TABLES, database="postgres", figures=False, get=http_get):
    """Write one consistent snapshot of `tables` into the new `folder`. With figures, also every object in the
    lesson-figures bucket (listed in the same transaction). Returns the manifest. figures defaults to False: main() turns
    it on for staging's own database, and content_copy.py's pre-copy snapshot of its target leaves it off, because the
    copy never overwrites an object that is already in the target bucket."""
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
    listing = list_figures(cur) if figures else None
    c.rollback()
    c.close()
    for t in tables:
        _n, sha, size = s1.file_facts(folder / f"{t}.jsonl")
        manifest["tables"][t].update(sha256=sha, bytes=size)
    if listing is not None:
        manifest["figures"] = save_figures(listing, folder, ref, get)
    # The manifest is written last: a folder without one is an unfinished run, and main() removes it.
    (folder / "manifest.json").write_text(json.dumps(manifest, indent=1), encoding="utf-8")
    return manifest


def check(connect, folder, get=http_get):
    """(manifest, failures, warnings) for a folder against its files, the live counts and, when it holds figures, the
    live bucket. Reads only."""
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    disk = {t: s1.file_facts(folder / f"{t}.jsonl") for t in manifest["tables"] if (folder / f"{t}.jsonl").is_file()}
    c = connect()
    c.set_session(readonly=True, autocommit=False)
    fresh = s1.live_counts(c, list(manifest["tables"]))
    live = list_figures(c.cursor()) if "figures" in manifest else None
    c.rollback()
    c.close()
    fails, warns = s1.judge(manifest, disk, fresh)
    ffails, fwarns = check_figures(manifest, folder, live, get)
    return manifest, fails + ffails, warns + fwarns


def report(manifest, fails, warns, out=print):
    f = manifest.get("figures")
    if f is not None:
        out(f"figures  {f['count_in_transaction']} object(s) from {f['bucket']}, {f['object_bytes']} bytes")
    s1.report(manifest, fails, warns)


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
    old_f, new_f = previous.get("figures"), current.get("figures")
    if old_f and new_f and new_f["count_in_transaction"] < old_f["count_in_transaction"]:
        out.append((f"{BUCKET} bucket", old_f["count_in_transaction"], new_f["count_in_transaction"]))
    return out


def _written_here(f):
    """True for a file or folder this script writes into a snapshot folder."""
    if f.is_symlink():
        return False
    if f.is_file():
        return f.name == "manifest.json" or f.suffix == ".jsonl"
    return (f.is_dir() and f.name == FIG_DIR
            and all(g.is_file() and not g.is_symlink() and BLOB.fullmatch(g.name) for g in f.iterdir()))


def prune(root, keep, out=print, project=None, database=None):
    """Delete nightly folders beyond the newest `keep`. Only a folder holding nothing but manifest.json, .jsonl files
    and a figures/ folder of <sha256>.bin files is deleted; any other is reported and left. Returns the names deleted."""
    gone = []
    for p in nightly_folders(root, project, database)[:-keep] if keep > 0 else []:
        stray = [f.name for f in p.iterdir() if not _written_here(f)]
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
        saved = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
        if saved.get("project") != spec.ref or saved.get("database", "postgres") != (args.target_db or "postgres"):
            sys.exit("REFUSED  the snapshot and this connection name different databases.")
        manifest, fails, warns = check(connect, folder)
        report(manifest, fails, warns, out)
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
        # Figures only for the project's own database: a scratch database has no bucket.
        take(connect, spec.ref, folder, args.kind, database=db, figures=not args.target_db)
    except Exception as exc:  # noqa: BLE001 -- a paused project lands here, and must be loud
        out(f"FAILED   could not take the snapshot: {type(exc).__name__}: {(str(exc).strip().splitlines() or [''])[0][:160]}")
        out("         If the free project is paused, unpause it in the dashboard. Data is kept while paused.")
        # Never remove a folder another run made: a FileExistsError means that run got there first.
        if not isinstance(exc, FileExistsError) and folder.exists() and not (folder / "manifest.json").exists():
            shutil.rmtree(folder)
        return 2
    manifest, fails, warns = check(connect, folder)
    report(manifest, fails, warns, out)
    if args.kind == "nightly":
        if earlier:
            prev = json.loads((earlier[-1] / "manifest.json").read_text(encoding="utf-8"))
            for t, before, now in shrank(prev, manifest):
                fails.append(f"{t}: {now}, down from {before} in {earlier[-1].name}")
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
