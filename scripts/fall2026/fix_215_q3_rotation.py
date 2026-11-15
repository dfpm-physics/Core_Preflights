#!/usr/bin/env python
"""Put the Physics 215 Fall 2026 Q3s for lessons 36-39 back on the right lessons.

WHY. The source question file (Physics215_Preflight_Questions_v11/v12.docx) numbers the last
lessons the OLD way: Lesson 36 = Intro to Nuclear, 37 = Double-Slit, 38 = Diffraction,
39 = LAB Single/Double-Slit. The syllabus (and the live titles and dates) say 36 = Double-Slit,
37 = Diffraction, Resolution, 38 = LAB, 39 = Intro to Nuclear. build_fall_preflights.py keys the
DOCX by its "Lesson N" heading, so each of the four written activities got the Q3 and the
reference PDF of a different lesson. Q1/Q2 (book vs lab wording) were set per slot and are right.

WHAT. For each of the four written activities, in the live term and in the training sandbox, this
moves three things to the lesson they belong to: the whole `q3` question object (text +
expected_response), `reference_pdf`, and `reference_pages`. Nothing else is touched.

CREDIT. Cadets who handed in a written answer BEFORE the fix (FIX_AT) answered the wrong lesson's
Q3. The course director's decision (2026-11-14): keep their answers and give them credit. Each gets
an instructor DRAFT grade (source 'instructor', is_finalized false) holding only a full-credit Q3
with a note. /preflight-analyze guard 2 preserves a question that carries feedback and grades the
rest (Q2) normally, then writes the diagnostic; the instructor finalizes as usual. A cadet who
already has any grade row is reported and left alone.

IDEMPOTENT. Each Q3 is found by its own opening words, not by position, so a second run finds
everything already in place and writes nothing; a credited cadet has a grade row and is skipped.
Dry-run by default; `--commit` writes, after a JSON snapshot of the before-state goes to
`_snapshots/` (gitignored).

  .venv/bin/python scripts/fall2026/fix_215_q3_rotation.py            # plan only
  .venv/bin/python scripts/fall2026/fix_215_q3_rotation.py --commit   # write
"""
import argparse, copy, datetime, json, pathlib, re, sys

import psycopg2
from psycopg2.extras import RealDictCursor, Json

REPO = pathlib.Path(__file__).resolve().parents[2]
ENV_FILE = REPO / "supabase/admin/.env"
SNAP_DIR = REPO / "_snapshots"

# lesson -> (title must contain, Q3 opening words, lab wording expected on Q1)
WANT = {
    36: ("Double-Slit Interference", "A double-slit pattern is clear with a laser", False),
    37: ("Diffraction, Resolution", "A telescope with a larger aperture", False),
    38: ("LAB: Single/Double-Slit Diffraction", "In this lab you will shine a laser through a double slit", True),
    39: ("Intro to Nuclear", "Both nuclear fission", False),
}
TERMS = ("fall-2026", "training-fall-2026")
MOVED = ("reference_pdf", "reference_pages")

FIX_AT = "2026-11-15T05:43:07Z"                      # the content fix committed (snapshot stamp)
CREDIT_BY = "6ad3ad7e-0a5b-4512-b9be-24673cbb0160"   # the instructor who made the decision
CREDIT_FEEDBACK = ("Full credit. When you did this preflight, it showed the Intro to Nuclear "
                   "question by mistake. You get credit for answering the question you were shown.")


def norm(s):
    return re.sub(r"[^a-z0-9]+", "", (s or "").lower())


def read_env(path):
    env = {}
    for line in path.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip().strip('"').strip("'")
    return env


def connect(env, role="DML"):
    return psycopg2.connect(
        user=f'{env[f"PREP_APP_{role}_ROLE"]}.{env["PREP_PROJECT_REF"]}',
        password=env[f"PREP_APP_{role}_PASSWORD"],
        host=env["PREP_DB_HOST"], port=env.get("PREP_DB_PORT", "5432"),
        dbname=env.get("PREP_DB_NAME", "postgres"),
        sslmode=env.get("PREP_DB_SSLMODE", "require"),
        cursor_factory=RealDictCursor, connect_timeout=20,
    )


def q3_of(content):
    for q in content.get("questions", []):
        if q.get("id") == "q3":
            return q
    return None


def plan_term(cur, term):
    cur.execute("""
        SELECT ac.id, ac.slug, ac.content, a.slug AS a_slug, a.title, ao.id AS ao_id
          FROM app.assignment_offerings ao
          JOIN app.course_offerings co ON co.id = ao.course_offering_id
          JOIN app.courses c ON c.id = co.course_id
          JOIN app.terms t ON t.id = co.term_id
          JOIN app.assignments a ON a.id = ao.assignment_id
          JOIN app.offering_activities oa ON oa.assignment_offering_id = ao.id
          JOIN app.activities ac ON ac.id = oa.activity_id AND ac.modality = 'written'
         WHERE c.code = 'phys-215' AND t.code = %s
           AND a.slug LIKE ANY (ARRAY['preflight-36%%','preflight-37%%','preflight-38%%','preflight-39%%'])
    """, (term,))
    rows = cur.fetchall()
    by_lesson = {}
    for r in rows:
        n = int(re.match(r"preflight-(\d+)", r["a_slug"]).group(1))
        if n in by_lesson:
            sys.exit(f"{term}: two written activities for lesson {n}; refusing")
        by_lesson[n] = r
    if sorted(by_lesson) != sorted(WANT):
        sys.exit(f"{term}: expected lessons {sorted(WANT)}, found {sorted(by_lesson)}; refusing")

    # The pool: every Q3 (with its references) currently sitting in one of the four slots.
    pool = {}
    for n, r in by_lesson.items():
        title_part, _, lab = WANT[n]
        if norm(title_part) not in norm(r["title"]):
            sys.exit(f"{term}: lesson {n} title {r['title']!r} does not contain {title_part!r}")
        q1 = (r["content"].get("questions") or [{}])[0].get("text", "")
        if ("lab instructions" in q1) != lab:
            sys.exit(f"{term}: lesson {n} Q1 wording is not the expected "
                     f"{'lab' if lab else 'book'} wording; refusing")
        q3 = q3_of(r["content"])
        if q3 is None:
            sys.exit(f"{term}: lesson {n} has no q3")
        owner = [m for m, (_, sig, _) in WANT.items() if norm(q3.get("text")).startswith(norm(sig))]
        if len(owner) != 1:
            sys.exit(f"{term}: lesson {n} Q3 matches no known lesson: {q3.get('text', '')[:80]!r}")
        pool[owner[0]] = {"q3": q3, **{k: r["content"].get(k) for k in MOVED}, "from": n}

    if sorted(pool) != sorted(WANT):
        sys.exit(f"{term}: the four Q3s are not a permutation of the four lessons; refusing")

    updates = []
    for n, r in sorted(by_lesson.items()):
        src = pool[n]
        if src["from"] == n:
            print(f"  ok    {term:<19} L{n} {r['slug']}  (already right)")
            continue
        new = copy.deepcopy(r["content"])
        new["questions"] = [copy.deepcopy(src["q3"]) if q.get("id") == "q3" else q
                            for q in new["questions"]]
        for k in MOVED:
            new[k] = src[k]
        updates.append({"id": r["id"], "slug": r["slug"], "n": n, "ao_id": r["ao_id"],
                        "before": r["content"], "after": new})
        print(f"  SET   {term:<19} L{n} {r['slug']}")
        print(f"        Q3  <- lesson {src['from']}'s slot: {src['q3']['text'][:70]}...")
        print(f"        ref <- {src['reference_pdf']!r} pp {src['reference_pages']!r}")
    return updates


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--commit", action="store_true", help="write; otherwise everything rolls back")
    args = ap.parse_args()

    conn = connect(read_env(ENV_FILE))
    cur = conn.cursor()
    updates = []
    for term in TERMS:
        print(f"=== phys-215 · {term} ===")
        updates += plan_term(cur, term)

    # Written answers handed in before the fix: the answer is kept; the cadet gets Q3 credit.
    cur.execute("""
        SELECT s.id AS submission_id, s.enrollment_id, s.assignment_offering_id, a.slug,
               ao.points_possible, s.committed_at,
               (SELECT count(*) FROM app.grades g WHERE g.enrollment_id = s.enrollment_id
                   AND g.assignment_offering_id = s.assignment_offering_id) AS n_grades
          FROM app.submissions s
          JOIN app.submission_activities sa ON sa.submission_id = s.id
          JOIN app.activities ac ON ac.id = sa.activity_id AND ac.modality = 'written'
          JOIN app.assignment_offerings ao ON ao.id = s.assignment_offering_id
          JOIN app.assignments a ON a.id = ao.assignment_id
          JOIN app.course_offerings co ON co.id = ao.course_offering_id
          JOIN app.courses c ON c.id = co.course_id
          JOIN app.terms t ON t.id = co.term_id
         WHERE c.code = 'phys-215' AND t.code = 'fall-2026'
           AND a.slug LIKE ANY (ARRAY['preflight-36%%','preflight-37%%','preflight-38%%','preflight-39%%'])
           AND s.status = 'committed' AND s.committed_at < %s::timestamptz
         ORDER BY s.committed_at
    """, (FIX_AT,))
    credits = []
    for r in cur.fetchall():
        if r["n_grades"]:
            print(f"  ok    credit {r['slug']} enrollment {r['enrollment_id']}  (already has a grade row)")
            continue
        credits.append(r)
        print(f"  CREDIT {r['slug']} enrollment {r['enrollment_id']}  committed {r['committed_at']}")

    if not updates and not credits:
        print("nothing to do.")
        return

    for c in credits:
        qs = {"q3": {"score": 1, "max": 1, "feedback": CREDIT_FEEDBACK, "status": "full"}}
        cur.execute("""
            INSERT INTO app.grades (enrollment_id, assignment_offering_id, submission_id,
                                    points_earned, points_possible, question_scores,
                                    source, is_finalized, graded_by, graded_at)
            VALUES (%s, %s, %s, 1, %s, %s, 'instructor', false, %s, now())
        """, (c["enrollment_id"], c["assignment_offering_id"], c["submission_id"],
              c["points_possible"], Json(qs), CREDIT_BY))
    if credits:
        print(f"{len(credits)} draft grade(s) inserted.")

    for u in updates:
        cur.execute("UPDATE app.activities SET content = %s, updated_at = now() WHERE id = %s",
                    (Json(u["after"]), u["id"]))
        if cur.rowcount != 1:
            conn.rollback()
            sys.exit(f"update of {u['slug']} touched {cur.rowcount} rows; rolled back")
    if updates:
        print(f"{len(updates)} row(s) updated.")

    if args.commit:
        SNAP_DIR.mkdir(exist_ok=True)
        stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        snap = SNAP_DIR / f"fix_215_q3_rotation_{stamp}.json"
        snap.write_text(json.dumps({
            "activities": [{k: u[k] for k in ("id", "slug", "n", "before", "after")} for u in updates],
            "credited": [{k: str(c[k]) for k in ("submission_id", "enrollment_id",
                                                 "assignment_offering_id", "slug")} for c in credits],
        }, indent=1, default=str))
        print(f"snapshot: {snap}")
        conn.commit()
        print("COMMITTED.")
    else:
        conn.rollback()
        print("[dry run] rolled back. Re-run with --commit to write.")


if __name__ == "__main__":
    main()
