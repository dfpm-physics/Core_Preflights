# Real classes on staging: the guard, the snapshots and the copy

Since 2026-12-04 the staging project holds real class content: instructors build next term's classes there, and the
content is later copied one way into the new production database. Staging was built to be thrown away, so these tools
keep its test tooling from damaging that content, keep copies of it, and move it. All are dry-run or read-only by
default, take their connection from an environment variable named on the command line, and never print a password,
a host or a connection string. Run them through the secret launcher, as every staging tool is run.

| Tool | What it does | Writes? |
|---|---|---|
| `scripts/staging/real_terms.json` | The only list of real terms. Its one entry is `spring-2027`. A term is added only on the course director's word, with a CHANGELOG entry. | (data) |
| `scripts/staging/real_guard.py` | The guard every staging writer uses. See below. | No |
| `scripts/staging/content_snapshot.py` | Writes the 17 content tables to `_snapshots/content/<kind>-<time>/` as JSON lines, in one read-only transaction, and checks the files against counts taken in that transaction and against live counts. `--kind nightly` keeps the last 14 and reports any table that shrank (exit 1); `--kind pre-migration --label <name>` feeds the migration gate; `--check <folder>` re-checks old files. Exit 2 when it cannot connect, for example when the free project is paused. | Local files only |
| `scripts/staging/content_restore.py` | Restores one snapshot into a throwaway database on the staging server, built from this repository's migrations, compares every row exactly, then drops the database. Proves the copy can be put back. | A throwaway database |
| `scripts/staging/content_copy.py` | The one-way copy of real content from staging into a target project. See below. | Yes, with `--commit` |
| `scripts/staging/step1_apply.py --content-snapshot <folder>` | On staging's own database, `--commit` is refused unless the folder is a pre-migration snapshot of this project, under two hours old, that verifies. A throwaway database needs none. | (gate) |

Proofs, each on throwaway databases on the staging server: `test_real_guard_scratch.py`,
`test_content_snapshot_scratch.py`, `test_content_copy_scratch.py` (all under `scripts/staging/`, each with
`--expect-ref <staging ref>`).

## The guard

"Real" starts from the terms in `real_terms.json` and spreads over foreign keys until nothing new is found: the
offerings under a real term and everything that hangs from them, the courses, assignments and activities those
offerings use, and every staff member and student whose email is not at the test domain `prep-staging.example` (a
missing email counts as real). The sign-in rows (`auth.users`) of real people are included.

- **Seeds** (`seed_staging.py`, `seed_v2_gate.py`, `seed_v2_training.py`) refuse to run at all while anything real is
  present, unless `--beside-real` is given. A seed whose course or term code is already real is refused before it
  writes, with or without that flag.
- **Every other staging writer** connects through `real_guard.connect()`. The guard takes a fingerprint of every real
  row before the first write and again before each commit, in the same transaction. Any added, changed or removed real
  row refuses the commit, and the refusal prints how many rows it would have touched. Inserts, updates, deletes,
  cascades and triggers are all caught, because whole rows are compared.
- A missing or broken `real_terms.json` refuses every guarded write.

**What it does not cover.** The browser harness and the Node suites write through the public API as a signed-in user,
not through these scripts, so they are not guarded. A person running SQL by hand in the dashboard is not guarded.
The guard reads schema `app` and the sign-in rows only: figure files in Storage, `auth.identities` and other `auth`
tables are not checked. A script that switches its own connection to autocommit after the first cursor, or sends
`COMMIT` as SQL text, gets past the check; none of the wired scripts does either. Every check re-reads all real rows,
so it slows as real content grows.
Since the 2026-12-04 clean-up there are no seeded test logins, so those suites do not run until test logins exist.

## The copy

`content_copy.py --target-ref <ref> --target-url-env <VAR>` reads real content from staging and plans a copy into the
target. Dry run by default. With `--commit` it first snapshots the target's content tables, then writes in one
transaction, then reads every row back.

- **One way.** It never writes to staging. Staging's own database is refused as a target.
- **Matching.** Terms, courses and assignments are matched by their code or slug. Any other row whose natural key is
  already on the target with a different id is refused. An activity slug already on the target is always refused. A
  row that exists with different content is refused; the copy never updates or deletes a target row. A second run
  changes nothing.
- **Production.** The production project ref is refused unless the operator types it again at a prompt at run time.
  `--production-activity-slugs` and `--production-assignment-slugs` take the slug lists the director exports from
  production; a clash is refused.
- **Staff** are mapped by email, case ignored. A staff member with no match on the target is refused.
- **Figures** are copied between the two `lesson-figures` buckets with `--target-service-key-env`, never overwriting,
  and read back, before the database transaction. If the transaction is then refused, the uploaded figures stay; a
  later run finds them already there. Figure addresses in the copied rows are rewritten to the target.
- `question_keys.checked_at` is set to the copy time by the target's own trigger.

**Proven:** from staging into a throwaway database on the staging server, including a run over the real staging
content. **Not proven:** a real Storage copy into a second project, and a run against a restore of production.

## The nightly snapshot

It is not scheduled. To run it by hand, or from a scheduler, from the repository root:

```
py -3.14 <secret launcher> iprep-staging -- <venv python> scripts/staging/content_snapshot.py --url-env STAGING_DB_URL --kind nightly
```

The files hold class content and staff names, never cadet data, and stay in the git-ignored `_snapshots/` folder.
