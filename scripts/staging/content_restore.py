#!/usr/bin/env python3
"""Prove a content snapshot can be put back: restore it into a THROWAWAY database on the staging server and compare.

WHY   The free staging project has no paid backups. Since 2026-12-04 it holds real classes, and content_snapshot.py's
files may be the only other copy (docs/operations/V2-PAID-PROJECT-CUTOVER.md, Phase 0 step 7). A copy nobody has put
back is not yet a backup.

WHAT IT DOES
  1. Creates a scratch database on the staging server and builds schema `app` in it from this repository's migration
     files (scratch_lib.py, the same build every scratch proof uses). The staging project's own database is never
     written.
  2. Adds a stand-in auth.users row for each instructor id in the snapshot (instructors point at auth.users).
  3. Turns off the tables' own triggers (in the scratch database only, as their owner), so rows go back exactly as
     saved, and inserts every saved row in foreign-key order. Rows the migrations already seeded (assignment_kinds)
     are compared, not inserted twice.
  4. Turns the triggers back on and compares: per table, the restored rows must equal the saved rows exactly, as JSON,
     as a multiset. Any missing, extra or different row is a failure.
  5. Drops the scratch database (always, also after a failure).
Exit 0 only when every table matches.

WHAT THIS IS NOT   It does not restore into a live project. A real recovery would need a new project, install_staging.py,
real auth accounts with the same ids, and this insert step aimed at it: that is a separate decision, not this tool.

  py -3.14 scripts/staging/content_restore.py --expect-ref <staging ref> --snapshot _snapshots/content/<folder>
ENVIRONMENT  STAGING_DB_URL (never printed).
"""
import argparse
import json
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import content_snapshot as cs  # noqa: E402
import step1_snapshot as s1  # noqa: E402


def load_snapshot(folder):
    """{table: [row dict]} after checking each file against the manifest. Raises ValueError on a mismatch."""
    folder = Path(folder)
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    rows = {}
    for t, m in manifest["tables"].items():
        path = folder / f"{t}.jsonl"
        n, sha, _size = s1.file_facts(path)
        if n != m["lines_written"] or sha != m["sha256"]:
            raise ValueError(f"{t}.jsonl does not match its manifest")
        with open(path, encoding="utf-8") as fh:
            rows[t] = [json.loads(line) for line in fh if line.strip()]
    return manifest, rows


def _canon(row):
    return json.dumps(row, sort_keys=True, separators=(",", ":"))


def restore_into(cur, rows, tables=cs.TABLES, out=print):
    """Insert the saved rows into schema app on `cur` (a scratch database, autocommit, owner rights). Returns failures."""
    fails = []
    order = [t for t in tables if t in rows]
    cur.execute("SET search_path = app, public, extensions")
    cur.execute("SET TIME ZONE 'UTC'")   # the snapshot was taken in UTC; compare in the same zone
    ids = sorted({r["id"] for r in rows.get("instructors", [])})
    for i in ids:
        cur.execute("INSERT INTO auth.users (id) VALUES (%s) ON CONFLICT DO NOTHING", (i,))
    cur.execute("SET ROLE prep_app_owner")
    try:
        for t in order:
            cur.execute(f'ALTER TABLE app."{t}" DISABLE TRIGGER USER')
        cur.execute("BEGIN")
        for t in order:
            cur.execute("SELECT column_name::text FROM information_schema.columns WHERE table_schema = 'app' AND "
                        "table_name = %s", (t,))
            have = {r[0] for r in cur.fetchall()}
            for r in rows[t]:
                extra = set(r) - have
                if extra:
                    fails.append(f"{t}: the snapshot has column(s) the schema lacks: {', '.join(sorted(extra))}")
                    break
                cols = ", ".join(f'"{c}"' for c in r)
                cur.execute(f'INSERT INTO app."{t}" ({cols}) SELECT {cols} FROM '  # noqa: S608 -- names from the schema
                            f'jsonb_populate_record(NULL::app."{t}", %s::jsonb) ON CONFLICT DO NOTHING', (json.dumps(r),))
        cur.execute("COMMIT" if not fails else "ROLLBACK")
    except Exception:
        cur.execute("ROLLBACK")
        raise
    finally:
        for t in order:
            cur.execute(f'ALTER TABLE app."{t}" ENABLE TRIGGER USER')
        cur.execute("RESET ROLE")
    for t in order:
        cur.execute(f'SELECT to_jsonb(m)::text FROM app."{t}" m')  # noqa: S608
        restored = [json.loads(x) for (x,) in cur.fetchall()]
        # Compare on the columns the snapshot saved. The scratch schema is built from this repository's migrations,
        # which can be ahead of the project the snapshot came from: a column added since (092 added
        # terms.teaching_days) is not in the files, and is not a loss. It is named below, never compared away silently.
        saved_cols = set().union(*rows[t]) if rows[t] else None
        newer = sorted(set().union(*restored) - saved_cols) if saved_cols is not None and restored else []
        if saved_cols is not None:
            restored = [{c: r.get(c) for c in saved_cols} for r in restored]
        got = Counter(_canon(r) for r in restored)
        want = Counter(_canon(r) for r in rows[t])
        missing, extra = sum((want - got).values()), sum((got - want).values())
        line = f"{t:<26}saved {sum(want.values()):>6}  restored {sum(got.values()):>6}"
        if missing or extra:
            fails.append(f"{t}: {missing} saved row(s) not restored exactly, {extra} row(s) not in the snapshot")
            out(line + f"  MISMATCH ({missing} missing, {extra} extra)")
        else:
            out(line + "  exact")
        if newer:
            out(f"{'':<26}note: column(s) newer than the snapshot, not compared: {', '.join(newer)}")
    return fails


def main(argv=None, out=print):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--expect-ref", required=True)
    ap.add_argument("--snapshot", required=True, help="a folder written by content_snapshot.py")
    args = ap.parse_args(argv)
    try:
        manifest, rows = load_snapshot(args.snapshot)
    except (OSError, ValueError) as exc:
        sys.exit(f"REFUSED  the snapshot cannot be read: {exc}")
    out(f"snapshot {Path(args.snapshot).name}: {sum(len(v) for v in rows.values())} rows in {len(rows)} tables, "
        f"taken {manifest['taken_at']}")
    import scratch_lib  # noqa: E402 -- imports psycopg2 and refuses anything but staging
    sc = scratch_lib.Scratch("restore", args.expect_ref, before="999")
    fails = ["the scratch build failed"]
    try:
        if sc.build():
            fails = restore_into(sc.cur, rows, out=out)
    except Exception as exc:  # noqa: BLE001
        fails = [f"{type(exc).__name__}: {(str(exc).strip().splitlines() or [''])[0][:200]}"]
    finally:
        dropped = sc.close()
    for f in fails:
        out("FAIL     " + f)
    out("RESULT   " + ("every table restored exactly" if not fails else f"{len(fails)} failure(s)")
        + ("" if dropped else "; the scratch database was NOT dropped"))
    return 0 if not fails and dropped else 1


if __name__ == "__main__":
    sys.exit(main())
