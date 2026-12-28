#!/usr/bin/env python3
"""The ordered schema steps of the in-place rollover (docs/operations/V2-ROLLOVER-IN-PLACE.md, step 4), in ONE place.

rollover_rehearse.py runs these steps on a throwaway database; `print` turns the same list into the exact commands the
course director runs on the live project. So the order rehearsed is the order run.

The order keeps the step 1 runbook for 024 to 043 (STEP1-TOOLS.md, step1_rehearse.py), with the path backfill after
043, then applies every later file in number order. 023 was held back from step 1 and goes in with the rest. 095, 096 and 100
run as `postgres` (they use Vault); every other file runs as prep_app_owner. Each phase is recorded in
app.migration_ledger.

  py -3.14 scripts/staging/rollover_steps.py list
  py -3.14 scripts/staging/rollover_steps.py print --ref <ref> [--pg-url-env PROD_PG_URL] [--work C:\\prep-rollover]
Every command connects with the ONE postgres URL in the variable named by --pg-url-env (typed at a hidden prompt, never
saved), and runs as prep_app_owner through --set-role, except 095, 096 and 100. When --ref is not the live project, the
commands name it as a dress-rehearsal project (--rehearsal-ref) instead of passing --allow-production-write.
Touches no database.
"""
import argparse
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import install_staging as ins  # noqa: E402

PRODUCTION_REF = "shzvpmlnqfmzfmuxkowi"
POSTGRES_FILES = ("095", "096", "100")
TRAINING_UPDATE = ("UPDATE app.course_offerings co SET is_active = false FROM app.courses c, app.terms t "
                   "WHERE c.id = co.course_id AND t.id = co.term_id AND c.code = 'phys-215' "
                   "AND t.code = 'training-fall-2026'")
# Measured on the live project on 2026-12-16: app.tutor_error_log (020) is owned by postgres, not prep_app_owner, so
# 051 (a trigger on it, run as prep_app_owner) would fail with "must be owner". Moving the table moves its indexes,
# row type and owned sequence too. Run as postgres; a no-op where the owner is already right.
OWNER_FIX = "ALTER TABLE app.tutor_error_log OWNER TO prep_app_owner"


def files_between(lo, hi, extra=()):
    """Numbered app migration file names with lo <= number <= hi, plus any number in `extra`, in number order."""
    return [f.name for f in ins.migration_files(None) if lo <= f.name[:3] <= hi or f.name[:3] in extra]


def steps():
    """[(label, kind, payload)]. kind: apply (file names), ledger (migration_ledger.py sql args), sql (a command run
    as prep_app_owner), pgsql (a command run as postgres), backfill (none)."""
    late = [n for n in files_between("023", "999") if n[:3] == "023" or n[:3] >= "044"]
    out = [
        ("owner of tutor_error_log (as postgres)", "pgsql", OWNER_FIX),
        ("apply 024", "apply", files_between("024", "024")),
        ("ledger: 001-022 as backfilled", "ledger", ["--through", "022", "--method", "backfilled"]),
        ("apply 025", "apply", files_between("025", "025")),
        ("ledger: 024-025", "ledger", ["--only", *files_between("024", "025"), "--method", "applied"]),
        ("training offering inactive", "sql", TRAINING_UPDATE),
        ("apply 026-029", "apply", files_between("026", "029")),
        ("reload the API schema", "sql", "NOTIFY pgrst, 'reload schema'"),
        ("apply 030-043", "apply", files_between("030", "043")),
        ("ledger: 026-043", "ledger", ["--only", *files_between("026", "043"), "--method", "applied"]),
        ("path backfill", "backfill", None),
    ]
    run = []
    for name in late:   # group runs of owner files, and each postgres file on its own
        if name[:3] in POSTGRES_FILES:
            if run:
                out.append((f"apply {run[0][:3]}-{run[-1][:3]}", "apply", run))
                run = []
            out.append((f"apply {name[:3]} (as postgres)", "apply", [name]))
        else:
            run.append(name)
    if run:
        out.append((f"apply {run[0][:3]}-{run[-1][:3]}", "apply", run))
    out.append(("ledger: 023 and 044 onward", "ledger", ["--only", *late, "--method", "applied"]))
    out.append(("reload the API schema", "sql", "NOTIFY pgrst, 'reload schema'"))
    return out


def as_postgres(files):
    return any(n[:3] in POSTGRES_FILES for n in files)


def print_commands(args, out=print):
    py = "py -3.14"
    work = args.work.rstrip("\\/")
    live = args.ref == PRODUCTION_REF
    gate = ["--allow-production-write"] if live else [f"--rehearsal-ref {args.ref}"]
    tgt = [f"--expect-ref {args.ref}"] + gate
    pg = [f"--url-env {args.pg_url_env}"]
    owner = pg + ["--set-role prep_app_owner"]
    xid = [f'--xid-file "{work}\\xids.txt"']
    n = 0
    for label, kind, payload in steps():
        n += 1
        out(f"# 4.{n}  {label}")
        if kind == "apply":
            conn = pg if as_postgres(payload) else owner
            nums = " ".join(p[:3] for p in payload)
            out(f"{py} scripts/staging/step1_apply.py apply {nums} {' '.join(conn + tgt)}")
            out(f"{py} scripts/staging/step1_apply.py apply {nums} {' '.join(conn + tgt + ['--commit'] + xid)}")
        elif kind == "ledger":
            f = f'"{work}\\ledger-{n}.sql"'
            out(f"{py} scripts/staging/migration_ledger.py sql --chain app {' '.join(payload)} | Out-File -Encoding ascii {f}")
            out(f"{py} scripts/staging/step1_apply.py sql --file {f} {' '.join(owner + tgt + ['--commit'])}")
        elif kind == "sql":
            out(f'{py} scripts/staging/step1_apply.py sql --command "{payload}" {" ".join(owner + tgt + ["--commit"])}')
        elif kind == "pgsql":
            out(f'{py} scripts/staging/step1_apply.py sql --command "{payload}" {" ".join(pg + tgt + ["--commit"])}')
        elif kind == "backfill":
            bf = pg + [f"--expect-ref {args.ref}"] + gate
            out(f"{py} scripts/v2/backfill_paths.py {' '.join(bf)}")
            out(f"{py} scripts/v2/backfill_paths.py {' '.join(bf + ['--commit'] + xid)}")
            out(f"{py} scripts/v2/backfill_paths.py {' '.join(bf + ['--commit'])}    # again: must write 0 rows")
        out("")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("command", choices=["list", "print"])
    ap.add_argument("--ref")
    ap.add_argument("--pg-url-env", default="PROD_PG_URL")
    ap.add_argument("--work", default=r"C:\prep-rollover")
    a = ap.parse_args(argv)
    if a.command == "list":
        for label, kind, payload in steps():
            print(f"{label:<34} {kind:<9} {' '.join(p[:3] for p in payload) if kind == 'apply' else ''}")
        return 0
    if not a.ref:
        ap.error("print needs --ref")
    print_commands(a)
    return 0


if __name__ == "__main__":
    sys.exit(main())
