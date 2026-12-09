"""The class's two-part tutor grading rule (migration 095), in its two Python copies. No database.

app.grades_points_from_effort() owns the points. These copies only estimate or display them, and they must agree with
it and with schema.js tutorRulePoints() (tested in tests/app-schema/test-schema.mjs):
  * interaction_reports.category_points / tutor_rule_points
  * lesson_aggregate._tutor_rule_points, and summarize(..., tutor_rule=...) for an ungraded row

psycopg2 is stubbed: both modules import it at the top, and nothing here opens a connection.

Usage:  python supabase/admin/tutor_rule_test.py
"""
import sys
import types
from decimal import Decimal
from pathlib import Path

stub = types.ModuleType("psycopg2")
stub.errors = types.SimpleNamespace()
sys.modules.setdefault("psycopg2", stub)
sys.modules.setdefault("psycopg2.errors", types.ModuleType("psycopg2.errors"))
extras = types.ModuleType("psycopg2.extras")
extras.RealDictCursor = extras.Json = extras.execute_values = object
stub.extras = extras
sys.modules.setdefault("psycopg2.extras", extras)
sys.path.insert(0, str(Path(__file__).resolve().parent))

# Both modules re-wrap sys.stdout at import; the second wrap drops the first, which closes the real stream. Let them
# wrap throwaway buffers, then put the real streams back.
import io  # noqa: E402
_out, _err = sys.stdout, sys.stderr
sys.stdout = types.SimpleNamespace(buffer=io.BytesIO())
sys.stderr = types.SimpleNamespace(buffer=io.BytesIO())
try:
    from interaction_reports import category_points, tutor_rule_points, points_from_effort  # noqa: E402
    sys.stdout = types.SimpleNamespace(buffer=io.BytesIO())
    sys.stderr = types.SimpleNamespace(buffer=io.BytesIO())
    from lesson_aggregate import _tutor_rule_points, summarize                              # noqa: E402
finally:
    sys.stdout, sys.stderr = _out, _err

fails = []


def want(label, got, expected):
    ok = got == expected
    print(f"  [{'pass' if ok else 'FAIL'}] {label}" + ("" if ok else f" — expected {expected!r}, got {got!r}"))
    if not ok:
        fails.append(label)


RULE = {"reading_points": 1, "reading_floor": 3, "interaction_points": 1, "interaction_floor": 3}

print("\n=== one part: all or nothing ===")
want("levels 0, 2, 3, 5 at floor 3", [category_points(lv, 3, 1) for lv in (0, 2, 3, 5)],
     [Decimal(0), Decimal(0), Decimal(1), Decimal(1)])

print("\n=== the rule, both copies agree ===")
cases = [
    ("both reach the floor", {"reading_effort": 3, "interaction_effort": 5}, RULE, 2, 2),
    ("one short", {"reading_effort": 2, "interaction_effort": 4}, RULE, 2, 1),
    ("the reflection cap lands on reading",
     {"reading_effort": 5, "interaction_effort": 5, "reading_reflection": {"meaningful": False}}, RULE, 2, 1),
    ("clamped to the assignment", {"reading_effort": 5, "interaction_effort": 5},
     {"reading_points": 2, "reading_floor": 0, "interaction_points": 2, "interaction_floor": 0}, 3, 3),
    ("no rule", {"reading_effort": 5, "interaction_effort": 5}, None, 2, None),
    ("a level missing", {"reading_effort": 5}, RULE, 2, None),
    ("a level not an integer", {"reading_effort": 4.5, "interaction_effort": 3}, RULE, 2, None),
    ("a boolean is not a level", {"reading_effort": True, "interaction_effort": 3}, RULE, 2, None),
]
for label, payload, rule, pp, expected in cases:
    a = tutor_rule_points(payload, rule, pp)
    b = _tutor_rule_points(payload, rule, pp)
    want(f"{label}: interaction_reports", None if a is None else float(a), expected)
    want(f"{label}: lesson_aggregate", b, None if expected is None else float(expected))

print("\n=== the 019 curve is untouched ===")
want("effort 2 on 2 points is still 1", points_from_effort(2, Decimal("2")), Decimal("1"))

print("\n=== summarize: an ungraded row is estimated with the rule, a graded one keeps its score ===")
row = {"path": "interactive", "effort": 4, "points_earned": None,
       "report_data": {"schema": 1, "effort": 4, "reading_effort": 2, "interaction_effort": 4}}
graded = {**row, "points_earned": 2}
with_rule = summarize([row, graded], 2, tutor_rule=RULE)
without = summarize([row, graded], 2)
want("points total with the rule (1 + stored 2)", with_rule["effort"]["points_total"], 3.0)
want("points total without it (019: 2 + stored 2)", without["effort"]["points_total"], 4.0)

print(f"\n{'ALL PASS' if not fails else str(len(fails)) + ' FAILED'}")
sys.exit(1 if fails else 0)
