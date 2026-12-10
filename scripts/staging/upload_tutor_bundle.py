#!/usr/bin/env python3
"""Upload one lesson bundle for the server-held tutor (gemini-course-proxy) into app.tutor_bundles on STAGING.

WHY   A course-key tutor page carries no lesson text and no tutor rules. The edge function reads them from
app.tutor_bundles, keyed by the activity slug (migration 095). Only the service role can read that table, because the
bundle holds the tutor prompt and the lesson text, and this repository is public. So a bundle is never committed: it is
built elsewhere and uploaded with this script.

WHAT   Reads one bundle JSON file, checks that it has every field the function reads, and upserts one row:
activity_slug, lesson, bundle_sha256, bundle. The sha is the bundle's own `bundle_sha256` (the sha256 of its
cache_text, which is what Google caches), checked here against the text. The test vectors in the file are left out of
the stored row. A changed lesson text gets a new sha, so the function makes a new cached prompt for it on the next call;
a change to the other fields alone keeps the cache, because it does not change what Google holds.

    py <launcher> iprep-staging -- <venv python> scripts/staging/upload_tutor_bundle.py \\
        --expect-ref wkibeptktbnaddfynrwr --slug <slug> --bundle <path to bundle.json> [--commit]

Dry run by default: the row is written and then rolled back. --commit keeps it. The bundle text is never printed:
only its size, its sha and the field names. Environment: STAGING_DB_URL (never printed).

The row belongs to no course, so it is not a row of a real class, and it creates no account. It still runs under the
real-row guard (real_guard.py), which proves that no real row moved.
"""
import argparse
import hashlib
import json
import os
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import db_target  # noqa: E402
import real_guard  # noqa: E402

SLUG = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*-[0-9a-f]{8}$")
# Every field gemini-course-proxy (handler.js and tutor.js) reads from a bundle.
REQUIRED = ("lesson", "model", "generation_config", "cache_text", "bundle_sha256", "identity_template", "start_text",
            "clock_template", "clock_prefix", "turn_reminder", "app_note_pattern", "app_note_space", "app_note_mark",
            "joiner", "report_marker", "payload_fence", "repair_text", "wrap_up_text", "report_now_text", "close_rule",
            "objective_keys")
LEFT_OUT = ("test_vectors",)


def load_bundle(path):
    """Return (stored dict, canonical bytes, the bundle's sha). Raises ValueError with a reason; never echoes content."""
    p = Path(path)
    if not p.is_file():
        raise ValueError("the bundle file does not exist")
    try:
        data = json.loads(p.read_bytes().decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise ValueError(f"the bundle file is not UTF-8 JSON ({type(exc).__name__})")
    if not isinstance(data, dict):
        raise ValueError("the bundle is not a JSON object")
    missing = [k for k in REQUIRED if k not in data]
    if missing:
        raise ValueError("the bundle has no " + ", ".join(missing))
    if not isinstance(data["cache_text"], str) or len(data["cache_text"]) < 1000:
        raise ValueError("cache_text is missing or too short to be a lesson")
    if not isinstance(data["close_rule"], dict):
        raise ValueError("close_rule is not an object")
    for k in ("wrap_up_after_tutor_turns", "wrap_up_after_wall_min", "report_now_after_tutor_turns",
              "hard_cap_tutor_turns", "hard_cap_wall_min"):
        v = data["close_rule"].get(k)
        # bool is an int in Python; a true/false here is a mistake, not a 1/0.
        if v is not None and (isinstance(v, bool) or not isinstance(v, int) or v <= 0):
            raise ValueError(f"close_rule.{k} must be a positive whole number")
    # A hard stop at or before the wrap-up or report-now note would cut the cadet off before the tutor is ever told to
    # write the report: the try would end with nothing to grade.
    cr = data["close_rule"]
    for cap, notes in (("hard_cap_tutor_turns", ("wrap_up_after_tutor_turns", "report_now_after_tutor_turns")),
                       ("hard_cap_wall_min", ("wrap_up_after_wall_min",))):
        for note in notes:
            if cr.get(cap) is not None and cr.get(note) is not None and cr[cap] <= cr[note]:
                raise ValueError(f"close_rule.{cap} ({cr[cap]}) must be more than {note} ({cr[note]})")
    if not isinstance(data["objective_keys"], list) or not data["objective_keys"]:
        raise ValueError("objective_keys is not a non-empty list")
    sha = data["bundle_sha256"]
    if not (isinstance(sha, str) and len(sha) == 64 and all(c in "0123456789abcdef" for c in sha)):
        raise ValueError("bundle_sha256 is not 64 lowercase hex characters")
    if hashlib.sha256(data["cache_text"].encode("utf-8")).hexdigest() != sha:
        raise ValueError("bundle_sha256 is not the sha256 of cache_text, so the file was changed after it was built")
    stored = {k: v for k, v in data.items() if k not in LEFT_OUT}
    canon = json.dumps(stored, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return stored, canon, sha


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--expect-ref", required=True)
    ap.add_argument("--slug", required=True, help="the activity slug the tutor page carries")
    ap.add_argument("--bundle", required=True, help="path to the bundle JSON (kept outside this repository)")
    ap.add_argument("--commit", action="store_true")
    a = ap.parse_args(argv)
    if not SLUG.fullmatch(a.slug):
        print("REFUSED  the slug is not <stem>-<8 hex> (INTERACTION-DATA-CONTRACT section 3.2).")
        return 2
    try:
        stored, canon, sha = load_bundle(a.bundle)
    except ValueError as exc:
        print(f"REFUSED  {exc}.")
        return 2
    url = os.environ.get("STAGING_DB_URL", "").strip()
    if not url:
        print("REFUSED  STAGING_DB_URL is not set.")
        return 2
    ref = db_target.exit_unless_staging(url, a.expect_ref).ref
    if ref != a.expect_ref:
        print(f"REFUSED  STAGING_DB_URL names project {ref}, not {a.expect_ref}.")
        return 2

    import psycopg2

    print(f"target   staging project {ref}")
    print(f"mode     {'COMMIT' if a.commit else 'dry run (rolled back; add --commit to write)'}")
    print(f"bundle   lesson {stored['lesson']!r}, model {stored['model']!r}, {len(canon)} bytes, sha {sha[:12]}..., "
          f"{len(stored)} fields")

    def work(cur):
        cur.execute("SELECT to_regclass('app.tutor_bundles') IS NOT NULL")
        if not cur.fetchone()[0]:
            raise real_guard.Refused("app.tutor_bundles does not exist. Apply migration 095 first.")
        cur.execute("SELECT bundle_sha256 FROM app.tutor_bundles WHERE activity_slug = %s", (a.slug,))
        row = cur.fetchone()
        cur.execute(
            """INSERT INTO app.tutor_bundles (activity_slug, lesson, bundle_sha256, bundle)
               VALUES (%s, %s, %s, %s::jsonb)
               ON CONFLICT (activity_slug) DO UPDATE
                 SET lesson = EXCLUDED.lesson, bundle_sha256 = EXCLUDED.bundle_sha256,
                     bundle = EXCLUDED.bundle, uploaded_at = now()""",
            (a.slug, str(stored["lesson"]), sha, canon.decode("utf-8")))
        if row is None:
            print(f"row      new row for {a.slug}")
        elif row[0] == sha:
            print(f"row      {a.slug} already holds this bundle (same sha); uploaded_at refreshed")
        else:
            print(f"row      {a.slug} replaced (old sha {row[0][:12]}...)")

    conn = psycopg2.connect(url, connect_timeout=15)
    try:
        # beside_real=True: that guard is for seeds that make people with guessable logins. This makes no account.
        return real_guard.guarded(conn, work, commit=a.commit, beside_real=True)
    finally:
        conn.close()


if __name__ == "__main__":
    sys.exit(main())
