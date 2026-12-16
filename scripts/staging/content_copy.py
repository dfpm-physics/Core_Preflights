#!/usr/bin/env python3
"""Copy REAL class content ONE WAY, from the staging project into the new official project. Never back, never a merge.

The plan is docs/operations/V2-PAID-PROJECT-CUTOVER.md, section 6 (Phase 3). This is the tool it calls for.

WHAT IS COPIED   Only offerings under a term listed in real_terms.json, and what they use, in foreign-key order:
  assignment_kinds (compared only, never written), terms, courses, course_offerings, sections, assignments, activities,
  questions, question_keys, part_sets, assignment_offerings, offering_activities, assignment_due_dates, letter_scales,
  course_offering_settings, staff_assignments, and (from migrations 095 and 098, when both sides have them) study_files
  of the copied activities and tutor_bundles of the copied activity slugs.
  Never: students, enrollments, submissions, grades, or any other table. Never instructors or auth accounts: staff are
  MAPPED by email, and instructors.is_global_admin is never touched. Assignments and activities whose slug starts with
  "test-" are skipped, with everything that hangs on them.

HOW A ROW IS MATCHED   By natural key, never by uuid: terms and courses by code, offerings by (course, term), sections
by (offering, code), assignments by (course, slug), activities by slug, questions by (activity, qid), keys by (question,
variant, version), part sets by (offering, title), offerings of an item by (offering, assignment), and so on. A row it
inserts keeps the staging uuid, so a second run can tell "I wrote this" from "this was already there".
  * Not on the target: inserted.
  * On the target with the SAME id (this tool wrote it before): compared. Equal is fine; different is a refusal.
  * On the target with a DIFFERENT id (it came with the restore of production):
      - a term, a course or an assignment is MATCHED when its content is equal, and refused when it differs (the plan's
        rule: reuse the existing container, the director decides a difference);
      - an assignment kind must be equal;
      - an activity slug is REFUSED, always (a slug already on production is never merged; contract 3.2);
      - anything else is refused (it would mean merging into an existing offering).
  Nothing on the target is ever updated or deleted. One transaction; any refusal or error writes nothing.

STAFF   Mapped by lower-cased email, read from auth.users on each side. A staff row that does not map (no target account,
or no instructors row) is a refusal: create the person with create-instructor on the target first. Roles come from
staging's staff_assignments.

FIGURES   Every URL into staging's public lesson-figures bucket, in any copied column (figure_url, activities.content,
content_snapshot, prompt text), is rewritten to the target project's bucket, and each object is copied there through
the Storage API and read back byte for byte before the database transaction starts. Any other mention of the staging
project left in a copied row is a refusal. The target's service key comes from --target-service-key-env and is never
printed. (When the target is a scratch database on the staging server, the bucket is the same one: the objects are only
read, not copied.)

SAFETY
  * Dry run by default: it reads both sides, plans every row inside a transaction it rolls back, and prints per-table
    counts. --commit writes.
  * Before --commit it takes a pre-copy content snapshot of the TARGET (content_snapshot.py) and checks it; no snapshot,
    no write.
  * The source is the staging project only (or a scratch database on its server, --source-db, for a proof).
  * The target is named by --target-ref and a URL in the environment variable named by --target-url-env, and the URL
    must name that ref (db_target.py reads it). The staging project's own database is refused as a target; a scratch
    database on its server is allowed (--target-db). The LIVE production project (shzvpmlnqfmzfmuxkowi) is refused unless
    the operator types its ref at a prompt during the run; with no terminal it is refused.
  * Optional production slug lists (Phase 0 step 11, kept locally, never committed): --production-activity-slugs (one
    slug per line) and --production-assignment-slugs (lines of course_code,slug). A staging activity slug on the list is
    refused; a staging assignment on the list must be matched on the target, never inserted.
  * After the commit every table is re-read and expected is printed against found.

  py -3.14 scripts/staging/content_copy.py --target-ref <new ref> --target-url-env NEW_DB_URL \\
      --target-service-key-env NEW_SERVICE_KEY [--commit]
ENVIRONMENT  STAGING_DB_URL (the source), and the two variables named above. No value is ever printed.
"""
import argparse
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

sys.path.insert(0, str(Path(__file__).resolve().parent))
import content_snapshot as cs  # noqa: E402
import db_target  # noqa: E402
import real_guard  # noqa: E402
import step1_snapshot as s1  # noqa: E402

STAGING_REF, PRODUCTION_REF = db_target.STAGING_REF, db_target.PRODUCTION_REF
BUCKET = "lesson-figures"
SKIP_PREFIX = "test-"
NEVER_COMPARE = {"id", "created_at", "updated_at"}
# Columns the target's own triggers set on insert, so a copied row cannot carry staging's value. question_keys_stamp
# sets checked_at to the time of the insert when a key is checked: the copy records when it was copied, not when it
# was checked on staging. They are left out of the "same row" comparison so a second run stays a no-op.
STAMPED = {"question_keys": {"checked_at"}}
NO_ID = {"offering_activities", "assignment_due_dates", "course_offering_settings", "study_files",
         "tutor_bundles"}  # keyed by their natural key
# Tables a later migration added. Read only when the source has them; a target without them is refused when there are rows.
OPTIONAL = {"study_files", "tutor_bundles"}


def storage_base(ref):
    return f"https://{ref}.supabase.co/storage/v1/object/public/{BUCKET}/"


# name, natural key (columns AFTER mapping), {fk column: parent table}, staff columns, on a different-id match
SPECS = [
    ("terms", ["code"], {}, [], "match"),
    ("courses", ["code"], {}, [], "match"),
    ("course_offerings", ["course_id", "term_id"], {"course_id": "courses", "term_id": "terms"}, [], "refuse"),
    ("sections", ["course_offering_id", "code"], {"course_offering_id": "course_offerings"}, [], "refuse"),
    ("assignments", ["course_id", "slug"], {"course_id": "courses"}, [], "match"),
    ("activities", ["slug"], {"assignment_id": "assignments"}, [], "refuse"),
    ("questions", ["activity_id", "qid"], {"activity_id": "activities"}, [], "refuse"),
    ("question_keys", ["question_id", "variant_key", "version"], {"question_id": "questions"},
     ["created_by", "checked_by"], "refuse"),
    ("part_sets", ["course_offering_id", "title"], {"course_offering_id": "course_offerings"}, [], "refuse"),
    ("assignment_offerings", ["course_offering_id", "assignment_id"],
     {"course_offering_id": "course_offerings", "assignment_id": "assignments", "part_set_id": "part_sets"}, [], "refuse"),
    ("offering_activities", ["assignment_offering_id", "activity_id"],
     {"assignment_offering_id": "assignment_offerings", "activity_id": "activities"}, [], "refuse"),
    ("assignment_due_dates", ["assignment_offering_id", "section_id"],
     {"assignment_offering_id": "assignment_offerings", "section_id": "sections"}, [], "refuse"),
    ("letter_scales", ["course_offering_id", "version"], {"course_offering_id": "course_offerings"}, ["created_by"], "refuse"),
    ("course_offering_settings", ["course_offering_id"], {"course_offering_id": "course_offerings"}, [], "refuse"),
    ("staff_assignments", ["instructor_id", "course_offering_id", "section_id"],
     {"course_offering_id": "course_offerings", "section_id": "sections"}, ["instructor_id"], "refuse"),
    ("study_files", ["activity_id"], {"activity_id": "activities"}, ["stored_by"], "refuse"),
    ("tutor_bundles", ["activity_slug"], {}, [], "refuse"),
]
TABLES = ["assignment_kinds"] + [s[0] for s in SPECS]
# What decides "equal" for a term, a course or an assignment that the restore already holds.
MATCH_COLUMNS = {
    "terms": ["label", "starts_on", "ends_on", "finals_start", "finals_end", "grades_due_on", "report_code"],
    "courses": ["title", "department", "subject", "course_number", "meeting_days"],
    "assignments": ["kind_id", "title", "description", "objectives", "is_archived"],
}


class Refusal(Exception):
    pass


# ---------------------------------------------------------------------------------------------------- reading rows
def fetch(cur, sql, params=()):
    """Rows as dicts from a query that returns ONE column, to_jsonb(...)::text."""
    cur.execute(sql, params)
    return [json.loads(r[0]) for r in cur.fetchall()]


def read_source(cur, terms):
    """{table: [row]} of everything in scope on the source, and a list of skip notes. One read-only transaction."""
    q = lambda sql, p=(): fetch(cur, sql, p)  # noqa: E731
    src, notes = {}, []
    src["terms"] = q("SELECT to_jsonb(t)::text FROM app.terms t WHERE code = ANY(%s) ORDER BY code", (list(terms),))
    tid = [t["id"] for t in src["terms"]]
    src["course_offerings"] = q("SELECT to_jsonb(o)::text FROM app.course_offerings o WHERE term_id = ANY(%s::uuid[]) "
                                "ORDER BY id", (tid,))
    oid = [o["id"] for o in src["course_offerings"]]
    src["courses"] = q("SELECT to_jsonb(c)::text FROM app.courses c WHERE id = ANY(%s::uuid[]) ORDER BY code",
                       ([o["course_id"] for o in src["course_offerings"]],))
    src["sections"] = q("SELECT to_jsonb(s)::text FROM app.sections s WHERE course_offering_id = ANY(%s::uuid[]) "
                        "ORDER BY id", (oid,))
    aos = q("SELECT to_jsonb(x)::text FROM app.assignment_offerings x WHERE course_offering_id = ANY(%s::uuid[]) "
            "ORDER BY id", (oid,))
    asg = {a["id"]: a for a in q("SELECT to_jsonb(a)::text FROM app.assignments a WHERE id = ANY(%s::uuid[])",
                                 ([x["assignment_id"] for x in aos],))}
    keep_ao = []
    for x in aos:
        if asg[x["assignment_id"]]["slug"].startswith(SKIP_PREFIX):
            notes.append(f"skipped assignment offering of {asg[x['assignment_id']]['slug']} (a test- slug)")
        else:
            keep_ao.append(x)
    src["assignment_offerings"] = keep_ao
    aoid = [x["id"] for x in keep_ao]
    src["assignments"] = sorted({x["assignment_id"]: asg[x["assignment_id"]] for x in keep_ao}.values(),
                                key=lambda a: a["id"])
    oas = q("SELECT to_jsonb(x)::text FROM app.offering_activities x WHERE assignment_offering_id = ANY(%s::uuid[]) "
            "ORDER BY assignment_offering_id, activity_id", (aoid,))
    act = {a["id"]: a for a in q("SELECT to_jsonb(a)::text FROM app.activities a WHERE id = ANY(%s::uuid[])",
                                 ([x["activity_id"] for x in oas],))}
    src["offering_activities"] = []
    for x in oas:
        if act[x["activity_id"]]["slug"].startswith(SKIP_PREFIX):
            notes.append(f"skipped activity {act[x['activity_id']]['slug']} (a test- slug)")
        else:
            src["offering_activities"].append(x)
    src["activities"] = sorted({x["activity_id"]: act[x["activity_id"]] for x in src["offering_activities"]}.values(),
                               key=lambda a: a["id"])
    acid = [a["id"] for a in src["activities"]]
    src["questions"] = q("SELECT to_jsonb(x)::text FROM app.questions x WHERE activity_id = ANY(%s::uuid[]) ORDER BY id",
                         (acid,))
    src["question_keys"] = q("SELECT to_jsonb(x)::text FROM app.question_keys x WHERE question_id = ANY(%s::uuid[]) "
                             "ORDER BY id", ([x["id"] for x in src["questions"]],))
    for t in ("part_sets", "letter_scales", "course_offering_settings", "staff_assignments"):
        src[t] = q(f"SELECT to_jsonb(x)::text FROM app.{t} x WHERE course_offering_id = ANY(%s::uuid[])",  # noqa: S608
                   (oid,))
    src["assignment_due_dates"] = q("SELECT to_jsonb(x)::text FROM app.assignment_due_dates x "
                                    "WHERE assignment_offering_id = ANY(%s::uuid[])", (aoid,))
    # to_regclass, not information_schema: the latter hides a table the connecting role holds no privilege on, and
    # both of these are REVOKE ALL. A hidden table would be copied as zero rows with no refusal.
    have = set()
    for t in sorted(OPTIONAL):
        cur.execute("SELECT to_regclass(%s) IS NOT NULL", (f"app.{t}",))
        if cur.fetchone()[0]:
            have.add(t)
    src["study_files"] = q("SELECT to_jsonb(x)::text FROM app.study_files x WHERE activity_id = ANY(%s::uuid[]) "
                           "ORDER BY activity_id", (acid,)) if "study_files" in have else []
    src["tutor_bundles"] = q("SELECT to_jsonb(x)::text FROM app.tutor_bundles x WHERE activity_slug = ANY(%s) "
                             "ORDER BY activity_slug", ([a["slug"] for a in src["activities"]],)) \
        if "tutor_bundles" in have else []
    src["assignment_kinds"] = q("SELECT to_jsonb(k)::text FROM app.assignment_kinds k WHERE id = ANY(%s)",
                                (sorted({a["kind_id"] for a in src["assignments"]}),))
    # origin_assignment_id may point outside the scope: keep the natural key of each origin for the second pass
    origins = [a["origin_assignment_id"] for a in src["assignments"] if a.get("origin_assignment_id")]
    src["_origins"] = {}
    if origins:
        cur.execute("SELECT a.id::text, c.code, a.slug FROM app.assignments a LEFT JOIN app.courses c ON c.id = a.course_id "
                    "WHERE a.id = ANY(%s::uuid[])", (origins,))
        src["_origins"] = {r[0]: (r[1], r[2]) for r in cur.fetchall()}
    staff = set()
    for t, cols in (("question_keys", ["created_by", "checked_by"]), ("letter_scales", ["created_by"]),
                    ("staff_assignments", ["instructor_id"]), ("study_files", ["stored_by"])):
        for r in src[t]:
            staff.update(r[c] for c in cols if r.get(c))
    cur.execute("SELECT id::text, lower(email::text) FROM auth.users WHERE id = ANY(%s::uuid[])", (sorted(staff),))
    src["_staff_email"] = dict(cur.fetchall())
    for s in staff - set(src["_staff_email"]):
        src["_staff_email"][s] = None
    return src, notes


# ---------------------------------------------------------------------------------------------------- figures + URLs
def rewrite(value, src_base, tgt_base):
    """The same JSON value with every staging figure URL pointed at the target. Strings only; structure unchanged."""
    if isinstance(value, str):
        return value.replace(src_base, tgt_base)
    if isinstance(value, list):
        return [rewrite(v, src_base, tgt_base) for v in value]
    if isinstance(value, dict):
        return {k: rewrite(v, src_base, tgt_base) for k, v in value.items()}
    return value


def figure_paths(src):
    base = re.escape(storage_base(STAGING_REF))
    found = set()
    for t in TABLES:
        for r in src.get(t, []):
            for m in re.finditer(base + r"([^\s\"'()<>\\\]]+)", json.dumps(r)):
                found.add(urllib.parse.unquote(m.group(1)))
    return sorted(found)


def http(method, url, data=None, headers=None, timeout=30):
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:  # noqa: S310 -- fixed supabase.co hosts
            return resp.status, resp.read(), resp.headers.get("Content-Type", "")
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read(), ""


def copy_figures(paths, target_ref, key, commit, out, http=http):
    """Read each source object; on commit, upload it to the target (never overwriting) and read it back. Refuses."""
    for p in paths:
        if not p or p.startswith("/") or "\\" in p or any(seg in ("", ".", "..") for seg in p.split("/")):
            raise Refusal(f"figure path {p!r} is not a plain path inside the bucket")
        quoted = urllib.parse.quote(p)
        st, body, ctype = http("GET", storage_base(STAGING_REF) + quoted)
        if st != 200:
            raise Refusal(f"figure {p} cannot be read from staging (HTTP {st})")
        digest = hashlib.sha256(body).hexdigest()
        if target_ref == STAGING_REF or not commit:
            out(f"figure   {p}: read from staging ({len(body)} bytes){'' if commit else ', not copied in a dry run'}")
            continue
        headers = {"Authorization": f"Bearer {key}", "apikey": key, "x-upsert": "false",
                   "Content-Type": ctype or "application/octet-stream"}
        st, _b, _c = http("POST", f"https://{target_ref}.supabase.co/storage/v1/object/{BUCKET}/{quoted}", body, headers)
        if st not in (200, 201, 400, 409):
            raise Refusal(f"figure {p} could not be uploaded to the target (HTTP {st})")
        st, back, _c = http("GET", storage_base(target_ref) + quoted)
        if st != 200 or hashlib.sha256(back).hexdigest() != digest:
            raise Refusal(f"figure {p}: the target's copy does not read back equal (HTTP {st}). An object already there "
                          "with other content is never overwritten.")
        out(f"figure   {p}: copied and read back ({len(body)} bytes)")


# ---------------------------------------------------------------------------------------------------- planning
class Plan:
    def __init__(self):
        self.idmap = {t: {} for t in TABLES}
        self.counts = {t: {"insert": 0, "same": 0, "matched": 0} for t in TABLES}
        self.inserts = {t: [] for t in TABLES}
        self.expect = {t: set() for t in TABLES}   # target keys that must be there after the commit
        self.refusals = []

    def refuse(self, msg):
        self.refusals.append(msg)


def target_row(cur, table, where):
    """The one target row whose columns equal `where` (NULL compares equal), or None. Two rows is a refusal."""
    cond = " AND ".join(f'"{c}" IS NOT DISTINCT FROM %s' for c in where)
    rows = fetch(cur, f'SELECT to_jsonb(x)::text FROM app."{table}" x WHERE {cond}', tuple(where.values()))  # noqa: S608
    if len(rows) > 1:
        raise Refusal(f"{table}: the target holds {len(rows)} rows for one natural key")
    return rows[0] if rows else None


def differ(a, b, cols):
    return sorted(c for c in cols if a.get(c) != b.get(c))


def staff_map(cur, src):
    """{staging instructor id: target instructor id or None}, by lower-cased email."""
    emails = {e for e in src["_staff_email"].values() if e}
    cur.execute("SELECT lower(u.email::text), u.id::text, (i.id IS NOT NULL) FROM auth.users u "
                "LEFT JOIN app.instructors i ON i.id = u.id WHERE lower(u.email::text) = ANY(%s)", (sorted(emails),))
    by_email = {}
    for email, uid_, has in cur.fetchall():
        by_email.setdefault(email, []).append((uid_, has))
    out = {}
    for sid, email in src["_staff_email"].items():
        hits = by_email.get(email or "", [])
        out[sid] = hits[0][0] if len(hits) == 1 and hits[0][1] else None
    return out


def plan_copy(cur, src, target_ref, prod_activity=None, prod_assignment=None):
    """Decide every row against the target, inside the caller's target transaction. Writes nothing."""
    plan = Plan()
    src_base, tgt_base = storage_base(STAGING_REF), storage_base(target_ref)
    course_code = {c["id"]: c["code"] for c in src["courses"]}
    staff = staff_map(cur, src)

    for k in src["assignment_kinds"]:
        t = target_row(cur, "assignment_kinds", {"id": k["id"]})
        if t is None or differ(k, t, set(k) - NEVER_COMPARE):
            plan.refuse(f"assignment kind {k['id']} is missing on the target or differs from staging")
        plan.counts["assignment_kinds"]["matched"] += 1

    for table, nkey, fks, staff_cols, policy in SPECS:
        cur.execute("SELECT a.attname::text FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid "
                    "JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'app' AND c.relname = %s "
                    "AND a.attnum > 0 AND NOT a.attisdropped", (table,))
        tcols = {r[0] for r in cur.fetchall()}
        if table in OPTIONAL and not tcols:
            if src[table]:
                plan.refuse(f"{table}: the target has no such table; apply the same migrations first")
            continue
        seen_keys = set()
        for r in src[table]:
            row = dict(r)
            if set(row) != tcols:
                plan.refuse(f"{table}: the source and target columns differ ({', '.join(sorted(set(row) ^ tcols))}); "
                            "apply the same migrations first")
                break
            ok = True
            for col, parent in fks.items():
                if row.get(col) is not None:
                    mapped = plan.idmap[parent].get(row[col])
                    if mapped is None:
                        plan.refuse(f"{table}: {col} points at a {parent} row that is not copied")
                        ok = False
                    row[col] = mapped
            for col in staff_cols:
                if row.get(col) is not None:
                    mapped = staff.get(row[col])
                    if mapped is None:
                        plan.refuse(f"{table}: a staff member ({src['_staff_email'].get(row[col]) or 'no email'}) has no "
                                    "account with an instructors row on the target. Create it with create-instructor first.")
                        ok = False
                    row[col] = mapped
            if table == "assignments":
                row["origin_assignment_id"] = None   # second pass, below
            row = rewrite(row, src_base, tgt_base)
            if target_ref != STAGING_REF and STAGING_REF in json.dumps(row):
                plan.refuse(f"{table}: a row still names the staging project after the figure rewrite")
                ok = False
            if not ok:
                continue
            nk = tuple(row.get(c) for c in nkey)
            if nk in seen_keys:
                plan.refuse(f"{table}: staging holds two rows with the natural key {nk}")
                continue
            seen_keys.add(nk)
            if table == "activities" and prod_activity is not None and row["slug"] in prod_activity:
                plan.refuse(f"activity slug {row['slug']} is already on production. Give the new term's tutor a new suffix.")
                continue
            if table == "assignments" and prod_assignment is not None:
                in_prod = (course_code.get(r["course_id"], ""), row["slug"]) in prod_assignment
            else:
                in_prod = False
            existing = target_row(cur, table, {c: row.get(c) for c in nkey})
            has_id = "id" in row
            if existing is None:
                if in_prod:
                    plan.refuse(f"assignment {row['slug']} is on production's list but not on the target")
                    continue
                if has_id and target_row(cur, table, {"id": row["id"]}) is not None:
                    plan.refuse(f"{table}: the target already holds id {row['id']} under another key")
                    continue
                if table == "activities":
                    clash = target_row(cur, "activities", {"assignment_id": row["assignment_id"], "modality": row["modality"]})
                    if clash is not None:
                        plan.refuse(f"activity {row['slug']}: its assignment already has a {row['modality']} activity on "
                                    f"the target ({clash['slug']}); one per modality. Use a new assignment slug.")
                        continue
                plan.inserts[table].append(row)
                plan.counts[table]["insert"] += 1
                tid = row.get("id")
            else:
                same_id = has_id and existing.get("id") == row.get("id")
                if same_id or not has_id:
                    diff = differ(row, existing, set(row) - NEVER_COMPARE - STAMPED.get(table, set())
                                  - ({"origin_assignment_id"} if table == "assignments" else set()))
                    if diff:
                        plan.refuse(f"{table} {nk}: the target row differs from staging in {', '.join(diff)} (staging "
                                    "changed after an earlier copy, or the row was there before). Nothing is updated.")
                        continue
                    plan.counts[table]["same"] += 1
                elif policy == "match":
                    diff = differ(row, existing, MATCH_COLUMNS[table])
                    if diff:
                        plan.refuse(f"{table} {nk}: the target already holds it with different {', '.join(diff)}. "
                                    "The course director decides; nothing is changed.")
                        continue
                    plan.counts[table]["matched"] += 1
                elif table == "activities":
                    plan.refuse(f"activity slug {row['slug']} is already on the target. A slug on production is never "
                                "merged; give the new term's tutor a new suffix.")
                    continue
                else:
                    plan.refuse(f"{table} {nk}: the target already holds this row (another id). Copying would merge into "
                                "it, which this tool never does.")
                    continue
                tid = existing.get("id")
            if has_id:
                plan.idmap[table][r["id"]] = tid
                plan.expect[table].add((tid,))
            else:
                plan.expect[table].add(nk)

    # second pass: origin_assignment_id of inserted assignments
    for row in plan.inserts["assignments"]:
        src_row = next(a for a in src["assignments"] if a["id"] == row["id"])
        origin = src_row.get("origin_assignment_id")
        if not origin:
            continue
        mapped = plan.idmap["assignments"].get(origin)
        if mapped is None and origin in src["_origins"]:
            code, slug = src["_origins"][origin]
            cur.execute("SELECT a.id::text FROM app.assignments a LEFT JOIN app.courses c ON c.id = a.course_id "
                        "WHERE c.code IS NOT DISTINCT FROM %s AND a.slug = %s", (code, slug))
            hits = cur.fetchall()
            mapped = hits[0][0] if len(hits) == 1 else None
        if mapped is None:
            plan.refuse(f"assignment {row['slug']}: its origin assignment is not on the target")
        row["origin_assignment_id"] = mapped
    return plan


def origin_order(rows):
    """Inserted assignments with each one after the inserted assignment it was copied from (the origin FK is not
    deferrable). Refuses a cycle."""
    ids = {r["id"] for r in rows}
    done, out, todo = set(), [], list(rows)
    while todo:
        ready = [r for r in todo if r.get("origin_assignment_id") not in ids or r["origin_assignment_id"] in done]
        if not ready:
            raise Refusal("the inserted assignments' origins form a cycle")
        for r in ready:
            out.append(r)
            done.add(r["id"])
        todo = [r for r in todo if r["id"] not in done]
    return out


def write(cur, plan):
    for table in TABLES:
        rows = origin_order(plan.inserts[table]) if table == "assignments" else plan.inserts[table]
        for row in rows:
            cols = ", ".join(f'"{c}"' for c in row)
            cur.execute(f'INSERT INTO app."{table}" ({cols}) SELECT {cols} FROM '  # noqa: S608 -- names from the schema
                        f'jsonb_populate_record(NULL::app."{table}", %s::jsonb)', (json.dumps(row),))


def read_back(cur, plan):
    """[(table, expected, found)] for the rows the plan inserted or matched, looked up on the target."""
    res = []
    for table, nkey, *_ in SPECS:
        if table in OPTIONAL and not plan.expect[table]:
            res.append((table, 0, 0))
            continue
        cols = nkey if table in NO_ID else ["id"]
        found = sum(1 for k in plan.expect[table] if target_row(cur, table, dict(zip(cols, k))) is not None)
        res.append((table, len(plan.expect[table]), found))
    return res


# ---------------------------------------------------------------------------------------------------- the run
def read_list(path, pairs=False):
    if not path:
        return None
    out = set()
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or line.lower() in ("slug", "course_code,slug", "course_code|slug"):
            continue
        if pairs:
            parts = re.split(r"[,\t|]", line, maxsplit=1)
            if len(parts) != 2:
                raise Refusal(f"{Path(path).name}: a line is not course_code,slug")
            out.add((parts[0].strip(), parts[1].strip()))
        else:
            out.add(line)
    return out


def check_target(args, environ, confirm):
    """The target URL, or Refusal. No connection is made here."""
    ref = args.target_ref
    if not re.fullmatch(r"[a-z0-9]{20}", ref or ""):
        raise Refusal("--target-ref is not a 20-character project ref")
    if args.target_db:
        if ref != STAGING_REF:
            raise Refusal("--target-db is a scratch database on the staging server; --target-ref must be staging")
        if args.target_db in ("postgres",) or args.target_db.startswith("template"):
            raise Refusal("the staging project's own database is never a copy target")
        if not re.fullmatch(r"[a-z][a-z0-9]*_[0-9a-f]{8}", args.target_db):
            raise Refusal("--target-db must be a scratch database name (<prefix>_<8 hex>), as scratch_lib.py makes")
        if args.target_db == (args.source_db or "postgres"):
            raise Refusal("the target is the source")
        url = db_target.with_dbname(environ.get("STAGING_DB_URL", "").strip(), args.target_db)
    else:
        if not args.target_url_env:
            raise Refusal("name the target with --target-url-env (or --target-db for a scratch proof)")
        url = environ.get(args.target_url_env, "").strip()
        if ref == STAGING_REF:
            raise Refusal("the staging project is the source; it is never the copy target")
    try:
        real = db_target.parse(url).ref
    except db_target.DbTargetError as exc:
        raise Refusal(f"{exc} (target URL)")
    if real != ref:
        raise Refusal("the target URL names a different project than --target-ref")
    if ref == PRODUCTION_REF:
        typed = confirm(f"The target is the LIVE production project. Type its ref ({PRODUCTION_REF}) to continue: ")
        if (typed or "").strip() != PRODUCTION_REF:
            raise Refusal("the live production project was not confirmed at the prompt")
    return url


def tty_confirm(prompt):
    if not sys.stdin.isatty():
        return None
    return input(prompt)


def main(argv=None, environ=None, confirm=tty_confirm, out=print, http_fn=http):
    environ = os.environ if environ is None else environ
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--target-ref", required=True)
    ap.add_argument("--target-url-env", help="NAME of the environment variable holding the target's postgres URL")
    ap.add_argument("--target-db", help="proof only: a scratch database on the staging server")
    ap.add_argument("--source-db", help="proof only: read a scratch database on the staging server instead of staging's own")
    ap.add_argument("--target-service-key-env", help="NAME of the variable holding the target's service key (figures)")
    ap.add_argument("--production-activity-slugs")
    ap.add_argument("--production-assignment-slugs")
    ap.add_argument("--marker", help="the real-terms file (default real_terms.json beside this script)")
    ap.add_argument("--snapshot-root", default=str(cs.DEFAULT_ROOT))
    ap.add_argument("--commit", action="store_true")
    args = ap.parse_args(argv)

    try:
        terms = real_guard.load_real_terms(args.marker)
        src_url = environ.get("STAGING_DB_URL", "").strip()
        db_target.require_staging(src_url)
        if args.source_db:
            if args.source_db == "postgres" or not re.fullmatch(r"[a-z0-9_]+", args.source_db):
                raise Refusal("--source-db names a scratch database (letters, digits, underscores)")
            src_url = db_target.with_dbname(src_url, args.source_db)
            db_target.require_staging(src_url)
        tgt_url = check_target(args, environ, confirm)
        prod_activity = read_list(args.production_activity_slugs)
        prod_assignment = read_list(args.production_assignment_slugs, pairs=True)
    except (Refusal, real_guard.Refused, db_target.DbTargetError) as exc:
        out(f"REFUSED  {str(exc).removeprefix('REFUSED').strip(': ').strip()}")
        return 2
    target_ref = args.target_ref
    out(f"source   staging{' scratch database ' + args.source_db if args.source_db else ''}; real terms "
        f"{', '.join(terms) or '(none)'}")
    out(f"target   {target_ref}{' scratch database ' + args.target_db if args.target_db else ''}")
    out(f"mode     {'COMMIT' if args.commit else 'dry run (planned in a transaction that is rolled back)'}")

    import psycopg2
    s = psycopg2.connect(src_url, connect_timeout=15)
    s.set_session(isolation_level="REPEATABLE READ", readonly=True)
    scur = s.cursor()
    scur.execute("SET TIME ZONE 'UTC'")
    src, notes = read_source(scur, terms)
    s.rollback()
    s.close()
    for n in notes:
        out(f"note     {n}")
    paths = figure_paths(src)

    t = psycopg2.connect(tgt_url, connect_timeout=15)
    tcur = t.cursor()
    tcur.execute("SET TIME ZONE 'UTC'")
    try:
        plan = plan_copy(tcur, src, target_ref, prod_activity, prod_assignment)
    except Refusal as exc:
        plan = Plan()
        plan.refuse(str(exc))
    t.rollback()
    out(f"{'table':<26}{'staging':>8}{'insert':>8}{'same':>6}{'matched':>9}")
    for table in TABLES:
        c = plan.counts[table]
        out(f"{table:<26}{len(src.get(table, [])):>8}{c['insert']:>8}{c['same']:>6}{c['matched']:>9}")
    out(f"figures  {len(paths)}")
    if plan.refusals:
        for r in plan.refusals:
            out(f"REFUSED  {r}")
        out(f"RESULT   {len(plan.refusals)} refusal(s). Nothing was written.")
        t.close()
        return 1
    total = sum(c["insert"] for c in plan.counts.values())
    if not args.commit:
        try:
            copy_figures(paths, target_ref, None, False, out, http_fn)
        except Refusal as exc:
            out(f"REFUSED  {exc}")
            t.close()
            return 1
        out(f"RESULT   dry run: {total} row(s) would be inserted. Nothing was written. Add --commit to write.")
        t.close()
        return 0

    # --commit: snapshot the target first, then figures, then one transaction
    label = args.target_db or target_ref
    folder = cs.folder_for(args.snapshot_root, "pre-copy", label)
    s1.check_folder_rules(folder)
    try:
        extra = [x for x in ("study_files", "tutor_bundles") if src.get(x)]   # present on the target: the plan checked
        cs.take(lambda: psycopg2.connect(tgt_url, connect_timeout=15), target_ref, folder, "pre-copy",
                tables=cs.TABLES + extra, database=args.target_db or "postgres")
        manifest, fails, _w = cs.check(lambda: psycopg2.connect(tgt_url, connect_timeout=15), folder)
    except Exception as exc:  # noqa: BLE001
        out(f"REFUSED  the pre-copy snapshot of the target failed ({type(exc).__name__}). Nothing was written.")
        t.close()
        return 1
    if fails:
        out("REFUSED  the pre-copy snapshot of the target does not verify. Nothing was written.")
        t.close()
        return 1
    out(f"snapshot {folder.name} of the target verifies")
    key = environ.get(args.target_service_key_env or "", "") if args.target_service_key_env else ""
    if paths and target_ref != STAGING_REF and not key:
        out("REFUSED  figures must be copied: name the target's service key with --target-service-key-env.")
        t.close()
        return 1
    try:
        copy_figures(paths, target_ref, key, True, out, http_fn)
        tcur.execute("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE")   # a concurrent write to the target fails the commit
        tcur.execute("SET TIME ZONE 'UTC'")   # the dry-run transaction's SET was rolled back with it
        plan = plan_copy(tcur, src, target_ref, prod_activity, prod_assignment)   # again, inside the write transaction
        if plan.refusals:
            raise Refusal("; ".join(plan.refusals))
        write(tcur, plan)
        t.commit()
    except Exception as exc:  # noqa: BLE001
        t.rollback()
        t.close()
        out(f"REFUSED  {type(exc).__name__}: {(str(exc).strip().splitlines() or [''])[0][:300]}. Rolled back; no database row written" + (" (figures already uploaded stay)" if paths and target_ref != STAGING_REF else "") + ".")
        return 1
    t.close()
    t = psycopg2.connect(tgt_url, connect_timeout=15)
    t.set_session(readonly=True)
    rb = read_back(t.cursor(), plan)
    t.rollback()
    t.close()
    bad = 0
    out(f"{'read back':<26}{'expected':>9}{'found':>7}")
    for table, exp, found in rb:
        out(f"{table:<26}{exp:>9}{found:>7}{'' if exp == found else '  MISSING'}")
        bad += exp != found
    total = sum(len(plan.inserts[x]) for x in TABLES)
    out(f"RESULT   committed {total} row(s) at {datetime.now(timezone.utc).isoformat(timespec='seconds')}"
        + (f"; {bad} table(s) do not read back" if bad else "; every table reads back"))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
