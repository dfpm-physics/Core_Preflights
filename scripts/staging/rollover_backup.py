#!/usr/bin/env python3
"""Take a backup of a whole PREP project that can be restored, and check one against a database. Step 2 of
docs/operations/V2-ROLLOVER-IN-PLACE.md. It is the backup the in-place rollover falls back to.

take    Writes into a NEW folder, outside git (or git-ignored):
          db_app_public.dump   pg_dump -Fc of schemas app and public, schema, data, owners and grants
          db_auth.dump         pg_dump -Fc --data-only of auth.users and auth.identities (logins, with password hashes)
          db_storage.dump      pg_dump -Fc --data-only of storage.buckets and storage.objects (rows only, not files)
          storage/<bucket>/... every Storage file, read through the Storage API with the service key
          manifest.json        row counts of every table in app and public, the two auth tables and the two storage
                               tables, read in the snapshot every dump reads, and again AFTER (they must be equal: nobody wrote meanwhile), the
                               sha256 and size of every file, the pg_dump version and the time. No value from a row.
        A Supabase physical backup does not hold Storage files, which is why they are read here.
check   Re-hashes every file of a backup folder, lists each dump with pg_restore --list, and compares the manifest's
        counts with a database (the live one, or a project restored from a backup for a drill). Reads only.

SAFETY
  * The connection comes from the variable named by --url-env, or --prompt-url (typed at a hidden prompt). The service
    key comes from the variable named by --service-key-env. Neither is printed, written, or put on a command line: the
    client tools get the connection in PG* environment variables.
  * The LIVE project is read only with --allow-production-read. Nothing here writes to any database.
  * The folder must be new, and outside a git work tree or ignored by git. The dumps hold logins with password hashes and
    cadet records: keep the folder on this machine, never in OneDrive, never in a repository.

  py -3.14 scripts/staging/rollover_backup.py take  --ref <ref> --url-env PROD_PG_URL --service-key-env PROD_SERVICE_KEY \
        --pg-bin "C:\\Program Files\\PostgreSQL\\17\\bin" --out C:\\prep-rollover\\backup-<stamp> [--allow-production-read]
  py -3.14 scripts/staging/rollover_backup.py check --ref <ref> --url-env PROD_PG_URL --pg-bin ... --dir <folder> \
        [--allow-production-read] [--counts-only]
Exit 0 when the backup is complete and every count agrees, 1 on a mismatch or failure, 2 when it refuses to run.
"""
import argparse
import getpass
import hashlib
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import db_target  # noqa: E402
import restore_drill as rd  # noqa: E402
import step1_snapshot as s1  # noqa: E402

DUMPS = {
    "db_app_public.dump": ["--schema=app", "--schema=public"],
    "db_auth.dump": ["--data-only", "--table=auth.users", "--table=auth.identities"],
    "db_storage.dump": ["--data-only", "--table=storage.buckets", "--table=storage.objects"],
}
FIXED = [("auth", "users"), ("auth", "identities"), ("storage", "buckets"), ("storage", "objects")]


class Refusal(Exception):
    pass


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def present_fixed(conn):
    """The four auth and storage tables that this database has (a scratch database may lack some). Read from pg_class,
    not information_schema, which hides a table the connecting role has no privilege on."""
    cur = conn.cursor()
    cur.execute("SELECT n.nspname::text, c.relname::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace "
                "WHERE c.relkind IN ('r', 'p') AND (n.nspname, c.relname) IN (('auth','users'),('auth','identities'),"
                "('storage','buckets'),('storage','objects'))")
    have = set(cur.fetchall())
    return [f for f in FIXED if f in have]


def dump_flags(conn):
    """{file: pg_dump flags}, leaving out a table the database does not have, and a dump with no table left."""
    have = {f"{s}.{t}" for s, t in present_fixed(conn)}
    out = {}
    for name, flags in DUMPS.items():
        keep = [f for f in flags if not f.startswith("--table=") or f.split("=", 1)[1] in have]
        if any(f.startswith("--schema=") or f.startswith("--table=") for f in keep):
            out[name] = keep
    return out


def table_counts(conn):
    """{"schema.table": rows} for every table of app and public, and the four fixed tables, in the caller's
    transaction. From pg_class: a table the role cannot read fails loudly instead of being left out."""
    cur = conn.cursor()
    cur.execute("SELECT n.nspname::text, c.relname::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace "
                "WHERE n.nspname IN ('app', 'public') AND c.relkind IN ('r', 'p') ORDER BY 1, 2")
    names = cur.fetchall() + present_fixed(conn)
    out = {}
    for schema, table in names:
        cur.execute(f'SELECT count(*) FROM "{schema}"."{table}"')   # noqa: S608 -- names from the catalog
        out[f"{schema}.{table}"] = cur.fetchone()[0]
    return out


def storage_objects(conn):
    cur = conn.cursor()
    cur.execute("SELECT bucket_id::text, name::text FROM storage.objects ORDER BY 1, 2")
    return cur.fetchall()


def safe_object_path(bucket, name):
    for part in [bucket] + name.split("/"):
        if part in ("", ".", "..") or any(ch in part for ch in '\\:*?"<>|') or part.endswith((" ", ".")):
            raise Refusal(f"a Storage object path cannot be a Windows file name ({bucket}/...)")
    return Path(bucket, *name.split("/"))


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """The service key rides in a header: never let a redirect carry it to another host."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def http_get(url, key, timeout=60):
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {key}", "apikey": key})
    opener = urllib.request.build_opener(_NoRedirect)
    try:
        with opener.open(req, timeout=timeout) as resp:  # noqa: S310 -- fixed supabase.co host
            return resp.status, resp.read()
    except urllib.error.HTTPError as exc:
        return exc.code, b""


def connection_url(args, environ):
    if args.prompt_url:
        url = getpass.getpass("postgres URL (not shown): ").strip()
    else:
        if not args.url_env:
            raise Refusal("give --url-env NAME or --prompt-url")
        url = environ.get(args.url_env, "").strip()
    try:
        t = db_target.parse(url)
    except db_target.DbTargetError as exc:
        raise Refusal(f"{exc}")
    if t.ref != args.ref:
        raise Refusal("the URL names a different project than --ref")
    if t.ref == db_target.PRODUCTION_REF and not args.allow_production_read:
        raise Refusal("that URL names the live project. Pass --allow-production-read for the course director's own run.")
    return url


def check_folder(folder, new):
    folder = Path(folder)
    if new and folder.exists():
        raise Refusal("--out already exists; name a new folder")
    probe = folder if folder.exists() else folder.parent
    if not probe.exists():
        probe.mkdir(parents=True)
    if "onedrive" in str(probe.resolve()).lower():
        raise Refusal("that folder is under OneDrive: logins and cadet records would sync off this machine")
    if not s1.git_ignores(folder):
        raise Refusal("that folder lies inside a git work tree and is not ignored by git")
    return folder


def pg_env(url):
    return dict(os.environ, **rd.conn_env(url))


def take(args, url, key, out, runner=rd.real_runner):
    """One REPEATABLE READ transaction exports its snapshot; every pg_dump reads that same snapshot, so the three dumps
    and the counts agree with each other whatever is written meanwhile. The transaction stays open until the last
    Storage file is read. A transaction pooler (port 6543) cannot share a snapshot: use the session pooler or a
    direct connection."""
    import psycopg2
    folder = check_folder(args.out, new=True)
    tools, missing = rd.find_tools(args.pg_bin)
    if missing:
        raise Refusal(f"missing PostgreSQL client tools: {', '.join(missing)} (give --pg-bin)")
    env = pg_env(url)
    rc, so, _se = runner([tools["pg_dump"], "--version"], env)
    conn = psycopg2.connect(url, connect_timeout=15)
    conn.set_session(isolation_level="REPEATABLE READ", readonly=True)
    cur = conn.cursor()
    cur.execute("SHOW server_version")
    server = cur.fetchone()[0]
    if (rd.major(so.split(")")[-1] if ")" in so else so) or 0) < (rd.major(server) or 99):
        raise Refusal(f"pg_dump is older than the server ({server}). Install a newer client.")
    try:
        cur.execute("SELECT pg_export_snapshot()")
        snapshot = cur.fetchone()[0]
    except psycopg2.Error:
        raise Refusal("the connection cannot export a snapshot (a transaction pooler?). Use the session pooler, "
                      "port 5432, or a direct connection.")
    folder.mkdir(parents=True)
    manifest = {"taken_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "project": args.ref,
                "pg_dump": so.strip(), "server_version": server, "files": {}, "snapshot": True}
    manifest["counts_before"] = table_counts(conn)
    out(f"counted  {len(manifest['counts_before'])} tables in the snapshot")
    manifest["dumps"] = dump_flags(conn)
    for name, flags in manifest["dumps"].items():
        # Owners and grants are kept in the dump; a restore chooses whether to apply them (section 8 of the runbook).
        rc, _so, se = runner([tools["pg_dump"], "-Fc", f"--snapshot={snapshot}", *flags, "-f", str(folder / name)], env)
        if rc != 0:
            raise RuntimeError(f"pg_dump {name} failed: " + se.strip()[:300])
        out(f"dumped   {name}")
    objects = storage_objects(conn) if ("storage", "objects") in present_fixed(conn) else []
    if objects and not key:
        raise Refusal(f"{len(objects)} Storage file(s) to read: name the service key with --service-key-env")
    seen = set()
    for bucket, name in objects:
        rel = safe_object_path(bucket, name)
        low = rel.as_posix().lower()
        if low in seen:
            raise Refusal(f"two Storage objects in {bucket} differ only by case: Windows would keep one file")
        seen.add(low)
        st, body = http_get(f"https://{args.ref}.supabase.co/storage/v1/object/{urllib.parse.quote(bucket)}/"
                            f"{urllib.parse.quote(name)}", key)
        if st != 200:
            raise RuntimeError(f"Storage file {bucket}/... could not be read (HTTP {st})")
        dest = folder / "storage" / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(body)
    out(f"read     {len(objects)} Storage file(s)")
    conn.rollback()                                   # ends the snapshot
    manifest["counts_after"] = table_counts(conn)     # a fresh transaction: did anybody write during the backup?
    conn.close()
    for p in sorted(folder.rglob("*")):
        if p.is_file():
            manifest["files"][p.relative_to(folder).as_posix()] = {"sha256": sha256_file(p), "bytes": p.stat().st_size}
    manifest["storage_objects"] = len(objects)
    changed = sorted(t for t in manifest["counts_before"] if manifest["counts_before"][t] != manifest["counts_after"].get(t))
    manifest["stable"] = not changed
    (folder / "manifest.json").write_text(json.dumps(manifest, indent=1), encoding="utf-8")
    total = sum(manifest["counts_before"].values())
    out(f"manifest {len(manifest['files'])} file(s), {total} row(s) in {len(manifest['counts_before'])} tables")
    if changed:
        out(f"FAIL     these tables changed while the backup ran (the freeze is not holding): {', '.join(changed)}. "
            "Find the writer, then take it again.")
        return 1
    out("RESULT   backup taken; no table changed while it ran")
    return 0


def check(args, url, out, runner=rd.real_runner):
    import psycopg2
    folder = Path(args.dir)
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    bad = 0
    if not manifest.get("stable"):
        out("FAIL     the manifest says a table changed while this backup was taken: take a new one")
        bad += 1
    if not args.counts_only:
        for rel, facts in manifest["files"].items():
            p = folder / rel
            if not p.is_file() or sha256_file(p) != facts["sha256"]:
                out(f"FAIL     file {rel} is missing or changed")
                bad += 1
        files = sum(1 for rel in manifest["files"] if rel.startswith("storage/"))
        if files != manifest.get("storage_objects", 0):
            out(f"FAIL     {files} Storage file(s) in the folder, {manifest.get('storage_objects', 0)} object(s) listed")
            bad += 1
        tools, missing = rd.find_tools(args.pg_bin)
        if missing:
            raise Refusal(f"missing PostgreSQL client tools: {', '.join(missing)} (give --pg-bin)")
        for name in manifest.get("dumps", DUMPS):
            rc, so, _se = runner([tools["pg_restore"], "--list", str(folder / name)], dict(os.environ))
            if rc != 0 or not so.strip():
                out(f"FAIL     {name} does not list with pg_restore")
                bad += 1
        out(f"files    {len(manifest['files'])} checked, {files} Storage file(s), the dumps list")
    conn = psycopg2.connect(url, connect_timeout=15)
    conn.set_session(isolation_level="REPEATABLE READ", readonly=True)
    live = table_counts(conn)
    conn.close()
    saved = manifest["counts_before"]
    for t in sorted(set(saved) | set(live)):
        if saved.get(t) != live.get(t):
            out(f"DIFF     {t}: backup {saved.get(t, '-')}, database {live.get(t, '-')}")
            bad += 1
    out(f"counts   {len(saved)} tables in the backup, {len(live)} in the database")
    out("RESULT   " + ("the backup and the database agree" if not bad else f"{bad} difference(s)"))
    return 0 if not bad else 1


def main(argv=None, environ=None, out=print):
    environ = os.environ if environ is None else environ
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("command", choices=["take", "check"])
    ap.add_argument("--ref", required=True, help="the project the URL must name")
    ap.add_argument("--url-env")
    ap.add_argument("--prompt-url", action="store_true")
    ap.add_argument("--service-key-env", help="NAME of the variable holding the service key (take, for Storage files)")
    ap.add_argument("--pg-bin", help="folder holding pg_dump and pg_restore")
    ap.add_argument("--out", help="take: a NEW folder")
    ap.add_argument("--dir", help="check: a backup folder")
    ap.add_argument("--counts-only", action="store_true", help="check: compare counts only")
    ap.add_argument("--allow-production-read", action="store_true")
    args = ap.parse_args(argv)
    try:
        if not re.fullmatch(r"[a-z0-9]{20}", args.ref):
            raise Refusal("--ref is not a 20-character project ref")
        if args.command == "take" and not args.out:
            raise Refusal("take needs --out")
        if args.command == "check" and not args.dir:
            raise Refusal("check needs --dir")
        url = connection_url(args, environ)
        key = environ.get(args.service_key_env, "").strip() if args.service_key_env else ""
        if args.command == "take":
            return take(args, url, key, out)
        return check(args, url, out)
    except Refusal as exc:
        out(f"REFUSED  {exc}")
        return 2
    except Exception as exc:  # noqa: BLE001
        out(f"FAILED   {type(exc).__name__}: {(str(exc).strip().splitlines() or [''])[0][:300]}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
