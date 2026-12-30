#!/usr/bin/env python
"""Fake iPREP work in the training sandbox, for trying the site's iPREP lesson summary (schema `app`).

WHY   The lesson summary that the site writes (edge function aggregate-lesson, migration 102) runs only on an
iPREP-only assignment whose deadline has passed. Every assignment in the training sandbox also has a written path
(graded or practice), so the summary refuses all of them as mixed. This adds ONE new assignment to the sandbox with
an interactive path only, deadlines that have already passed, and synthetic artifact reports for most of the fake
roster, so a director can open its report page and watch the summary being written.

WHAT IT WRITES (all in the training sandbox offering, one transaction)
  * one assignment `ipep-aggregate-test-training`, its interactive activity and its offering (published), with the
    M deadline two days ago and the T deadline yesterday, 23:59:59 America/Denver, and a per-section due date row
  * one committed submission per submitting cadet (2 or 3 per section are left out on purpose), each with a report
    and a schema:1 payload. The reports reuse the lesson 04 generator in seed_training_lessons_03_04.py. M3A leans
    strong and T3A leans weak, so the summary has a section that needs its own note.
  The interactive autograde trigger writes each grade when the submission commits, as it does for a real cadet.

WHAT IT DOES NOT DO
  No AI call. No key. No award setting. The summary runs only when someone opens the report page, and only if the
  sandbox has an AI key (or is listed under the department key). That run is paid.

SAFETY
  * Refuses any offering whose term label does not contain "TRAINING", and any database whose URL does not carry
    the --expect-ref given.
  * Dry run by default; --commit writes. It runs once: if the test assignment already has submissions it stops and
    asks for --clean first (a second run would pick different left-out cadets and today's deadlines).
  * --clean snapshots the rows it deletes by name to JSON first (refusing to overwrite an existing file), and deletes
    only with --commit. It removes the assignment and everything under it, including summary runs and reports. Rows a
    director adds by hand during a test (an extension, an excusal) go with the offering by cascade and are not in the
    snapshot. AI usage rows are kept (they are spend).
  * The assignment and its activity are course-level rows (as every sandbox assignment is), so the real phys-215
    course's catalog lists it too. Its title says fake data; remove it with --clean when the test is done.

Usage (repo root; the connection URL comes from an environment variable the launcher sets):
  python scripts/training/seed_training_ipep_aggregate.py --url-env PROD_PG_URL --expect-ref <ref>
  python scripts/training/seed_training_ipep_aggregate.py --url-env PROD_PG_URL --expect-ref <ref> --commit
  python scripts/training/seed_training_ipep_aggregate.py --url-env PROD_PG_URL --expect-ref <ref> --clean --out snap.json [--commit]
"""

import argparse
import json
import os
import random
import sys
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parent))
import seed_training_lessons_03_04 as l4  # noqa: E402  (also sets UTF-8 stdout)

import psycopg2  # noqa: E402
from psycopg2.extras import Json, RealDictCursor  # noqa: E402

TRAINING_OFFERING = "ce946b19-b70c-4630-b5f4-af23a6582377"
SLUG = "ipep-aggregate-test-training"
ACTIVITY_SLUG = "training-ipep-aggregate-test"
TITLE = "Lesson 04 iPREP — summary test (fake data)"
ARTIFACT_URL = "https://claude.ai/public/artifacts/3033f232-7a9e-4f53-a381-03e86a93341f"
DENVER = ZoneInfo("America/Denver")
SEED = 20261230

MISSING = {"M1A": 2, "M3A": 2, "T1A": 3, "T3A": 3}
# Profile weights per section (strong, solid, partial, weak, unread). Default is the lesson 04 cohort shape.
DEFAULT_W = [p[1] for p in l4.L4_PROFILES]
SECTION_W = {
    "M3A": [0.40, 0.40, 0.15, 0.05, 0.00],
    "T3A": [0.05, 0.20, 0.30, 0.30, 0.15],
}


def deadline(days_ago):
    d = datetime.now(DENVER).date() - timedelta(days=days_ago)
    return datetime.combine(d, time(23, 59, 59), DENVER).astimezone(timezone.utc)


def connect(url_env, expect_ref):
    url = os.environ.get(url_env, "").strip()
    if not url:
        sys.exit(f"REFUSED  {url_env} is not set.")
    if len(expect_ref) < 10 or expect_ref not in url:
        sys.exit("REFUSED  the connection URL does not name the expected project.")
    try:
        conn = psycopg2.connect(url)
    except Exception as e:  # the driver's message can quote the URL; never print it
        sys.exit(f"FAILED  could not connect ({type(e).__name__}).")
    conn.autocommit = False
    cur = conn.cursor()
    cur.execute("SET ROLE prep_app_dml")
    cur.execute("SET search_path = app")
    cur.close()
    return conn


def guard(cur):
    cur.execute("""SELECT t.label, c.code, c.id AS course_id FROM course_offerings co
                   JOIN terms t ON t.id = co.term_id JOIN courses c ON c.id = co.course_id WHERE co.id = %s""",
                (TRAINING_OFFERING,))
    row = cur.fetchone()
    if not row or "TRAINING" not in (row["label"] or "").upper():
        sys.exit("REFUSING: not the training sandbox.")
    return row


def find(cur):
    cur.execute("""SELECT a.id AS assignment_id, ao.id AS ao_id, act.id AS activity_id
                     FROM assignments a
                     LEFT JOIN assignment_offerings ao ON ao.assignment_id = a.id AND ao.course_offering_id = %s
                     LEFT JOIN activities act ON act.assignment_id = a.id AND act.modality = 'interactive'
                    WHERE a.slug = %s""", (TRAINING_OFFERING, SLUG))
    return cur.fetchone()


def sections(cur):
    cur.execute("SELECT id, code, meeting_days FROM sections WHERE course_offering_id = %s ORDER BY code",
                (TRAINING_OFFERING,))
    return cur.fetchall()


def create_assignment(cur, course_id, secs, due):
    cur.execute("""INSERT INTO assignments (course_id, kind_id, slug, title, description)
                   VALUES (%s, 'preflight', %s, %s, %s) RETURNING id""",
                (course_id, SLUG, TITLE, "Synthetic data for trying the iPREP lesson summary. Safe to delete."))
    aid = cur.fetchone()["id"]
    cur.execute("""INSERT INTO activities (assignment_id, modality, slug, title, content)
                   VALUES (%s, 'interactive', %s, %s, %s) RETURNING id""",
                (aid, ACTIVITY_SLUG, "Lesson 04 — Electric Fields & Electric Field Lines (test)",
                 Json({"description": "Fake data for the summary test", "artifact_url": ARTIFACT_URL})))
    act = cur.fetchone()["id"]
    by_day = {k: v.strftime("%Y-%m-%dT%H:%M:%S.000Z") for k, v in due.items()}
    cur.execute("""INSERT INTO assignment_offerings
                     (course_offering_id, assignment_id, points_possible, grading_mode, due_at, due_by_day,
                      is_published, position)
                   VALUES (%s, %s, 2, 'points', %s, %s, true, 99) RETURNING id""",
                (TRAINING_OFFERING, aid, min(due.values()), Json(by_day)))
    ao = cur.fetchone()["id"]
    cur.execute("""INSERT INTO offering_activities
                     (assignment_offering_id, activity_id, grading_role, delivery, grading, position)
                   VALUES (%s, %s, 'graded', 'interactive_tutor', 'effort', 0)""", (ao, act))
    for s in secs:
        day = s["meeting_days"][0]
        cur.execute("INSERT INTO assignment_due_dates (assignment_offering_id, section_id, due_at) VALUES (%s, %s, %s)",
                    (ao, s["id"], due[day]))
    return {"assignment_id": aid, "ao_id": ao, "activity_id": act}


def roster(cur):
    cur.execute("""SELECT e.id AS enrollment_id, st.name, sec.code AS section, sec.meeting_days
                     FROM enrollments e JOIN sections sec ON sec.id = e.section_id
                     JOIN students st ON st.student_id = e.student_id
                    WHERE sec.course_offering_id = %s AND e.status = 'active'
                    ORDER BY sec.code, st.student_id""", (TRAINING_OFFERING,))
    return cur.fetchall()


def plan_rows(people, due, already):
    rng = random.Random(SEED)
    by_sec = {}
    for p in people:
        by_sec.setdefault(p["section"], []).append(p)
    rows, missing = [], []
    for sec, members in sorted(by_sec.items()):
        reserved = [m for m in members if m["name"] in l4.RESERVED_NAMES]
        pool = [m for m in members if m["name"] not in l4.RESERVED_NAMES]
        rng.shuffle(pool)
        n = MISSING.get(sec, 2)
        out = reserved[:n] + pool[: max(0, n - len(reserved))]
        out_ids = {m["enrollment_id"] for m in out}
        missing += [(sec, m["name"]) for m in out]
        weights = SECTION_W.get(sec, DEFAULT_W)
        for p in members:
            if p["enrollment_id"] in out_ids or p["enrollment_id"] in already:
                continue
            profile = rng.choices(l4.L4_PROFILES, weights=weights)[0]
            name = profile[0]
            refl_pool = (l4.L4_REFLECTIONS_NONE if name == "unread" else
                         l4.L4_REFLECTIONS_THIN if name == "weak" else l4.L4_REFLECTIONS_GOOD)
            data, markdown = l4.l4_report(rng, profile, p["name"], rng.choice(refl_pool))
            data["producer"] = "training-ipep-aggregate-test@2026-12"
            data["source_provenance"] = {"note": "Synthetic data for the iPREP summary test. Not a real student.",
                                         "generated_by": "seed-training-ipep-aggregate@2026-12-30"}
            when = due[p["meeting_days"][0]] - timedelta(hours=rng.uniform(2, 96))
            rows.append({"enrollment_id": p["enrollment_id"], "section": sec, "profile": name,
                         "content": data, "markdown": markdown, "when": when})
    return rows, missing


def write_rows(cur, ao, activity, rows):
    for r in rows:
        cur.execute("""INSERT INTO submissions (enrollment_id, assignment_offering_id, status)
                       VALUES (%s, %s, 'draft') RETURNING id""", (r["enrollment_id"], ao))
        sid = cur.fetchone()["id"]
        cur.execute("""INSERT INTO submission_activities
                         (submission_id, activity_id, content, report_markdown, payload_bytes, is_final)
                       VALUES (%s, %s, %s, %s, %s, true)""",
                    (sid, activity, Json(r["content"]), r["markdown"], len(r["markdown"])))
        cur.execute("""UPDATE submissions SET chosen_activity_id = %s, status = 'committed', committed_at = %s
                        WHERE id = %s""", (activity, r["when"], sid))


def seed(a):
    conn = connect(a.url_env, a.expect_ref)
    cur = conn.cursor(cursor_factory=RealDictCursor)
    term = guard(cur)
    print(f"Offering {TRAINING_OFFERING} -- {term['code']} -- training sandbox\n")
    secs = sections(cur)
    due = {"M": deadline(2), "T": deadline(1)}
    print(f"deadlines  M {due['M'].astimezone(DENVER):%Y-%m-%d %H:%M} Denver   "
          f"T {due['T'].astimezone(DENVER):%Y-%m-%d %H:%M} Denver")
    ids = find(cur)
    if ids and ids["ao_id"]:
        print(f"assignment {SLUG} already exists (offering {ids['ao_id']}); reused")
    else:
        print(f"assignment {SLUG}: will create (assignment, interactive activity, offering, "
              f"{len(secs)} section due dates)")
        ids = create_assignment(cur, term["course_id"], secs, due)
    cur.execute("SELECT enrollment_id FROM submissions WHERE assignment_offering_id = %s", (ids["ao_id"],))
    already = {r["enrollment_id"] for r in cur.fetchall()}
    if already:
        conn.rollback()
        sys.exit(f"STOPPED  the test assignment already has {len(already)} submissions. Run --clean first.")
    rows, missing = plan_rows(roster(cur), due, already)
    for sec in sorted({r["section"] for r in rows} | {m[0] for m in missing}):
        mine = [r for r in rows if r["section"] == sec]
        prof = {}
        for r in mine:
            prof[r["profile"]] = prof.get(r["profile"], 0) + 1
        print(f"  {sec}: {len(mine)} reports, {sum(1 for m in missing if m[0] == sec)} left out  "
              + ", ".join(f"{k} {v}" for k, v in sorted(prof.items(), key=lambda kv: -kv[1])))
    print(f"total {len(rows)} submissions to write")
    if not a.commit:
        conn.rollback()
        print("\n[dry run] nothing written. Re-run with --commit.")
        return
    write_rows(cur, ids["ao_id"], ids["activity_id"], rows)
    conn.commit()
    cur.execute("""SELECT (SELECT count(*) FROM submissions WHERE assignment_offering_id = %(ao)s
                            AND status = 'committed') AS committed,
                          (SELECT count(*) FROM grades WHERE assignment_offering_id = %(ao)s) AS grades""",
                {"ao": ids["ao_id"]})
    v = cur.fetchone()
    print(f"\ncommitted. read-back: {v['committed']} committed submissions, {v['grades']} grades. "
          f"assignment offering {ids['ao_id']}")


def clean(a):
    conn = connect(a.url_env, a.expect_ref)
    cur = conn.cursor(cursor_factory=RealDictCursor)
    guard(cur)
    ids = find(cur)
    if not ids:
        print("nothing to clean")
        return
    ao = ids["ao_id"]
    out = Path(a.out)
    if out.exists():
        sys.exit(f"REFUSED  {out} already exists; give a new --out.")
    snap = {"ids": ids}
    for name, sql in [
        ("submissions", "SELECT * FROM submissions WHERE assignment_offering_id = %s"),
        ("submission_activities", "SELECT sa.* FROM submission_activities sa JOIN submissions su "
                                  "ON su.id = sa.submission_id WHERE su.assignment_offering_id = %s"),
        ("grades", "SELECT * FROM grades WHERE assignment_offering_id = %s"),
        ("analysis_reports", "SELECT * FROM analysis_reports WHERE scope = 'assignment_offering' AND scope_id = %s"),
        ("analysis_runs", "SELECT * FROM analysis_runs WHERE assignment_offering_id = %s"),
        ("due_dates", "SELECT * FROM assignment_due_dates WHERE assignment_offering_id = %s"),
        ("offering_activities", "SELECT * FROM offering_activities WHERE assignment_offering_id = %s"),
        ("assignment_offerings", "SELECT * FROM assignment_offerings WHERE id = %s"),
    ]:
        cur.execute(sql, (ao,))
        snap[name] = [dict(r) for r in cur.fetchall()]
        print(f"  {name}: {len(snap[name])}")
    cur.execute("SELECT * FROM activities WHERE assignment_id = %s", (ids["assignment_id"],))
    snap["activities"] = [dict(r) for r in cur.fetchall()]
    cur.execute("SELECT * FROM assignments WHERE id = %s", (ids["assignment_id"],))
    snap["assignments"] = [dict(r) for r in cur.fetchall()]
    out.write_text(json.dumps(snap, indent=1, default=str), encoding="utf-8")
    print(f"snapshot {out} ({out.stat().st_size:,} bytes)")
    if not a.commit:
        conn.rollback()
        print("[dry run] nothing deleted. Re-run with --clean --commit.")
        return
    cur.execute("DELETE FROM analysis_reports WHERE scope = 'assignment_offering' AND scope_id = %s", (ao,))
    cur.execute("DELETE FROM analysis_runs WHERE assignment_offering_id = %s", (ao,))
    cur.execute("DELETE FROM grades WHERE assignment_offering_id = %s", (ao,))
    cur.execute("DELETE FROM submissions WHERE assignment_offering_id = %s", (ao,))
    cur.execute("DELETE FROM assignment_offerings WHERE id = %s", (ao,))
    cur.execute("DELETE FROM assignments WHERE id = %s", (ids["assignment_id"],))
    conn.commit()
    print("removed.")


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--url-env", required=True, help="NAME of the environment variable holding the postgres URL")
    ap.add_argument("--expect-ref", required=True, help="the project ref the URL must name")
    ap.add_argument("--commit", action="store_true")
    ap.add_argument("--clean", action="store_true")
    ap.add_argument("--out", default="training_ipep_aggregate_snapshot.json")
    args = ap.parse_args()
    (clean if args.clean else seed)(args)
