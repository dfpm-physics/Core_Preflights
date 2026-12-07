#!/usr/bin/env python3
"""Prove content_snapshot.py (nightly rotation, shrink alarm, --check), content_restore.py's comparison, and the
pre-migration gate in step1_apply.py, on a THROWAWAY database on the staging server. Every row here is invented.

  * nightly runs into a temporary root: the first compares with nothing; the second finds no shrink; after a row is
    deleted the third reports SHRANK, exits 1 and prunes nothing; with --keep 2 the older folders are pruned and a
    folder holding a stray file is left alone;
  * --check passes on a good folder and fails on a folder whose file was edited;
  * the restore comparison: a snapshot restores exactly into a second scratch database, and a tampered row is caught;
  * step1_apply.py on staging's own database refuses --commit with no snapshot, a stale one, a failing one, or one of
    another kind, and accepts a fresh verified one; a scratch database needs none (no connection is made for these).
Scratch databases are dropped at the end; the temporary snapshot root is removed.

  py -3.14 scripts/staging/test_content_snapshot_scratch.py --expect-ref <staging ref>
ENVIRONMENT  STAGING_DB_URL (never printed).
"""
import argparse
import io
import json
import shutil
import sys
import time
import uuid
from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import content_restore as cr  # noqa: E402
import content_snapshot as cs  # noqa: E402
import db_target  # noqa: E402
import scratch_lib  # noqa: E402
import step1_apply as sa  # noqa: E402
import step1_conn  # noqa: E402

ROOT = HERE.parents[1] / "_snapshots" / f"test-nightly-{uuid.uuid4().hex[:8]}"


def run(argv):
    buf = io.StringIO()
    with redirect_stdout(buf):
        try:
            code = cs.main(argv, out=print)
        except SystemExit as exc:
            code = exc.code
    return code, buf.getvalue()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--expect-ref", required=True)
    a = ap.parse_args()
    T = scratch_lib.Tally()
    sc = sc2 = None
    try:
        sc = scratch_lib.Scratch("snap", a.expect_ref, before="999")
        if not sc.build():
            T.chk("the scratch database builds", False)
            return 1
        cur = sc.cur
        cur.execute("ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email text")
        staff = str(uuid.uuid4())
        cur.execute("INSERT INTO auth.users (id) VALUES (%s)", (staff,))
        cur.execute("INSERT INTO app.instructors (id, name) VALUES (%s, 'Invented Person')", (staff,))
        cur.execute("INSERT INTO app.terms (code, label) VALUES ('spring-2027', 'Invented') RETURNING id")
        term = cur.fetchone()[0]
        cur.execute("INSERT INTO app.courses (code, title) VALUES ('phys-998', 'Invented') RETURNING id")
        course = cur.fetchone()[0]
        cur.execute("INSERT INTO app.course_offerings (course_id, term_id) VALUES (%s, %s) RETURNING id", (course, term))
        off = cur.fetchone()[0]
        for code in ("A", "B", "C"):
            cur.execute("INSERT INTO app.sections (course_offering_id, code) VALUES (%s, %s)", (off, code))
        base = ["--url-env", "STAGING_DB_URL", "--target-db", sc.name, "--root", str(ROOT)]

        print("-- nightly")
        code, out = run(base + ["--kind", "nightly"])
        T.chk("the first nightly snapshot verifies and compares with nothing", code == 0 and "first nightly" in out, out[-300:])
        time.sleep(1.1)
        code, out = run(base + ["--kind", "nightly"])
        T.chk("the second finds no table shrank", code == 0 and "no table shrank" in out, out[-300:])
        cur.execute("DELETE FROM app.sections WHERE code = 'C'")
        time.sleep(1.1)
        code, out = run(base + ["--kind", "nightly", "--keep", "1"])
        T.chk("after a delete the third reports SHRANK and exits 1", code == 1 and "SHRANK   sections: 3 -> 2" in out, out[-400:])
        T.chk("  and prunes nothing", len(cs.nightly_folders(ROOT)) == 3 and "nothing pruned" in out)
        first = cs.nightly_folders(ROOT)[0]
        (first / "stray.txt").write_text("not ours", encoding="utf-8")
        time.sleep(1.1)
        code, out = run(base + ["--kind", "nightly", "--keep", "2"])
        names = [p.name for p in cs.nightly_folders(ROOT)]
        T.chk("the next run finds no shrink against the last one", code == 0 and "no table shrank" in out, out[-300:])
        T.chk("with --keep 2 the older folder is pruned and the one with a stray file is left",
              len(names) == 3 and first.name in names and "left " + first.name in out, names)

        print("\n-- --check")
        newest = cs.nightly_folders(ROOT)[-1]
        code, out = run(base[:4] + ["--check", str(newest)])
        T.chk("--check passes on a good folder", code == 0, out[-300:])
        f = newest / "sections.jsonl"
        f.write_text(f.read_text(encoding="utf-8").replace('"A"', '"Z"'), encoding="utf-8")
        code, out = run(base[:4] + ["--check", str(newest)])
        T.chk("--check fails on an edited file", code == 1 and "does not match the manifest" in out, out[-300:])

        print("\n-- restore comparison")
        good = cs.nightly_folders(ROOT)[-2]
        _m, rows = cr.load_snapshot(good)
        sc2 = scratch_lib.Scratch("restore", a.expect_ref, before="999")
        sc2.build()
        buf = io.StringIO()
        with redirect_stdout(buf):
            fails = cr.restore_into(sc2.cur, rows)
        T.chk("a snapshot restores exactly", not fails, fails)
        rows["sections"][0]["code"] = "tampered"
        with redirect_stdout(io.StringIO()):
            fails = cr.restore_into(sc2.cur, {"sections": rows["sections"]})
        T.chk("a tampered row is caught by the comparison", any("sections" in x for x in fails), fails)
        try:
            cr.load_snapshot(newest)
            T.chk("a snapshot whose file was edited is not loaded", False)
        except ValueError:
            T.chk("a snapshot whose file was edited is not loaded", True)

        print("\n-- the pre-migration gate in step1_apply.py (no connection)")
        staging = step1_conn.Spec(db_target.STAGING_REF, "url",
                                  url=f"postgresql://postgres.{db_target.STAGING_REF}:x@aws-0-x.pooler.supabase.com:5432/postgres")  # allowlist-secret: invented test URL
        scratch = step1_conn.Spec(db_target.STAGING_REF, "url",
                                  url=f"postgresql://postgres.{db_target.STAGING_REF}:x@aws-0-x.pooler.supabase.com:5432/drill_x")  # allowlist-secret: invented test URL
        now = datetime.now(timezone.utc)

        def fake(kind="pre-migration", age=0, fails=()):
            m = {"kind": kind, "project": db_target.STAGING_REF, "database": "postgres",
                 "taken_at": (now - timedelta(hours=age)).isoformat(), "tables": {"courses": {"count_in_transaction": 1}}}
            return lambda connect, folder: (m, list(fails), [])

        def gate(spec, folder, check=None):
            buf = io.StringIO()
            with redirect_stdout(buf):
                try:
                    sa.need_content_snapshot(spec, folder, check)
                    return "ok"
                except SystemExit as exc:
                    return str(exc)
        T.chk("staging, --commit, no snapshot: refused", "REFUSED" in gate(staging, None))
        T.chk("staging, a snapshot of another kind: refused", "REFUSED" in gate(staging, "f", fake(kind="nightly")))
        T.chk("staging, a snapshot three hours old: refused", "two hours" in gate(staging, "f", fake(age=3)))
        T.chk("staging, a snapshot that does not verify: refused", "does not verify" in gate(staging, "f", fake(fails=["x"])))
        T.chk("staging, a fresh verified pre-migration snapshot: allowed", gate(staging, "f", fake()) == "ok")
        T.chk("a scratch database on the staging server needs none", gate(scratch, None) == "ok")
    finally:
        for s in (sc, sc2):
            if s is not None:
                s.close()
        shutil.rmtree(ROOT, ignore_errors=True)
    print(f"\n{T.p} passed, {T.f} failed")
    return 1 if T.f else 0


if __name__ == "__main__":
    sys.exit(main())
