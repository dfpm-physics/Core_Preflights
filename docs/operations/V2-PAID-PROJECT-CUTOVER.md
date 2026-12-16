# Moving PREP v2 to a new database on the paid organization

**Status:** **PLAN. Nothing in it has been built or run.** Decided by the course director on 2026-12-04.

> **Superseded in part on 2026-12-16.** The course director chose to upgrade the live project **in place** instead of
> restoring it to a new project. The plan for that is [`V2-ROLLOVER-IN-PLACE.md`](V2-ROLLOVER-IN-PLACE.md). Phase 0
> (section 3) and Phase 3 (section 6, the content copy) still apply. Phase 2 (section 5) does not happen, and of
> Phase 4 (section 7) only the items that do not depend on a new URL or key remain; the new plan lists them.

*Authored 2026-12-04 by Matthew Recker (via Claude). Reader: the person who will run the cutover, and
the agent who will build the copy script. They arrive asking "what do we do, in what order, and what
must not be lost?"*

**Not the same as [`PREP-V2-CUTOVER.md`](PREP-V2-CUTOVER.md).** That older document is the
2026-07-28 move from schema `public` to schema `app`, inside one project. It is finished. This one
moves the whole system to a different Supabase project. They share nothing but the word "cutover".

It changes where "step 1" of [`ROADMAP.md`](ROADMAP.md) V2.6 happens. V2.6 says instructors enter
the new work "on the real database". This plan has them do it on staging first. Nothing else in
V2.6 moves.

---

## 1. Decision and the one condition

The course director asked:

> "I can have people start building their real classes on the current test database and then
> backup and upgrade the old database to the new structure and fill in from the staging database?"

and then said (2026-12-04):

> "Yes, as long as the new official database ends up on the paid project."

So the plan is:

- Production stays **untouched and live** until cutover. It is also the rollback.
- Instructors build **real class content** for the next term on the unpaid staging project now.
- **No real cadet data ever goes to staging.** No roster, no cadet ID, no submission, no grade.
- After Fall 2026 grading closes (classes end 2026-12-10), the director restores the production
  project **to a new project**, upgrades the copy with the same numbered migrations already proven
  on staging, and copies the class content from staging into it, one way.
- The site is pointed at the new project. **The new official database is that new project, and it
  must be in the paid organization.** Step 6 of Phase 2 checks this before anything else happens.

---

## 2. The four places

| Place | What it is | Role in this plan |
|---|---|---|
| Production project `shzvpmlnqfmzfmuxkowi` | Paid organization. Holds Fall 2026 with real cadets. | Live until cutover. **Rollback after it.** Never written to by this plan. |
| Staging project `wkibeptktbnaddfynrwr` | Unpaid. Invented test people and lessons. | Where instructors build real class content. Source of the one-way copy. |
| New copy | Made by "Restore to a new project" from production. **Must be in the paid organization.** | Becomes the official database. |
| The sites | The published site, built from `main`, and the test copy of the site. | `site/js/config.js` picks the database from the address. The published address gets production today and gets the new copy at go-live. Every other address gets staging. |

---

## 3. Phase 0 — protect real classes on staging, before anyone builds

**Steps 1, 2, 5, 6 and 7 are built** (2026-12-04, the scripts named below) and proven on
throwaway databases on the staging server. Steps 3, 4 and 8 to 11 are rules, not code. Staging was
made to be thrown away. Real work on it is a new use, and the safety rails around staging assumed it
held only invented data. `docs/operations/STAGING-REAL-CONTENT.md` describes the built tools.

### What on staging can write or delete today

Read from the code on 2026-12-04, and updated once the guard was built. Staging was emptied of
made-up data on 2026-12-04. It then held term `spring-2027`, courses `phys-356` and `sci-203`, one
assignment, 10 real staff and no students.

| Writer | What it does | Can it harm a real class? |
|---|---|---|
| `scripts/staging/seed_staging.py` | Inserts by fixed ids with `ON CONFLICT DO NOTHING`. Moves deadlines, opening dates and extensions on its own `test-*` rows only. Never deletes. Creates courses `phys-215`, `phys-110`, `phys-310`, `phys-120`, term `fall-2026`. | **Guarded.** It refuses to run while staging holds a real term, course or staff account, unless `--beside-real` is given. With it, a fingerprint of every real row is taken before the write and compared before the commit, in the same transaction, and any change refuses the commit. A seed that would use a real course or term code is refused before it writes. |
| `seed_v2_gate.py`, `seed_v2_training.py` | Same pattern. Make the `gate-*` courses and the training offering. Re-runnable, move deadlines of their own rows. | **Guarded**, the same way as `seed_staging.py`. |
| `tests/app-schema/cleanup.py` | Deletes grades, submissions, extensions and preferences of **one** test cadet (`3009999999`). | No. Scoped to one student id. It refuses any database but staging, and its connection is guarded (next row). |
| `prove_stage_e_open_items.py`, `load_check_answer.py` (writer path), `grades_fingerprint.py --controls`, `scripts/v2/backfill_paths.py` (on staging), `tests/walk/db.py`, `tests/app-schema/cleanup.py`, five `tests/browser-harness/` readbacks (`v2_items_readback.py`, `v2_questions_readback.py`, `v2_roster_readback.py`, `v2_scale_readback.py` and `v2_terms_readback.py`) | Write test rows or apply changes on staging. | **Guarded connection** (`real_guard.connect`): every commit is checked against the real-row fingerprint and refused on any change. The other two readbacks (`v2_old_writes_readback.py`, `v2_training_readback.py`) only read. |
| `migration_ledger.py` | Records an applied migration file in `app.migration_ledger`. | No. It writes only its own ledger table, and is not guarded. |
| `content_copy.py` | The one-way copy (section 6). | No. It only reads staging, and refuses staging's own database as a target. |
| `tests/app-schema/v2_total_vectors.py`, `v2_signed_in_checks.py`, `v2_stale_zero_proof.py` | Build their own made-up course inside a transaction and roll it back. Some trials run `DELETE`, always inside that transaction. | No, unless a run is cut off and a different tool commits. They never name an existing course. |
| `scripts/staging/scratch_*.py`, `restore_drill.py` | Build and drop throwaway **databases** (`drill_*`, scratch names) on the staging server. Never the `app` data. | No. They only add load to the free project's compute. |
| `install_staging.py` | Builds schema `app` in an empty project. Refuses if `app` exists. | No, as long as that refusal stays. |
| `deploy_functions.py` | Replaces Edge Functions. `gemini-course-proxy` only when `--only` names it. | Changes behavior, not data. |
| `upload_tutor_bundle.py` (2026-12-09) | Upserts one row of `app.tutor_bundles`, a table under no course. | No. **Guarded** (`real_guard.guarded`); it makes no account. |
| `seed_socratic_test.py` (2026-12-09) | Adds course `socratic-test`, term `socratic-test-term`, one lesson, tester and outsider logins with random passwords. Never deletes. | No. **Guarded** the same way as `seed_staging.py`, with `--beside-real`, and it refuses unless a tester reads nothing outside the test class. Its term is not on `real_terms.json`, so `content_copy.py` never copies it. |
| Applying a migration on staging | Some migrations move or rewrite rows (for example the one that moved question text into `questions` and `question_keys`). | **Yes, so it is gated.** `step1_apply.py --commit` on staging's own database needs `--content-snapshot <folder>`: a pre-migration snapshot of this project, under two hours old, that verifies. A migration is still the largest risk, because it is meant to change rows. |
| A hand-run clean-up | On 2026-11-13 eight test courses were deleted by a one-off script that is not in the repo. | **Yes, and not guarded.** This is the real danger: a person tidying test data. The nightly snapshot is the only protection. |
| The browser harness and Node suites | Sign in as a seeded director and test cadet and write through the public API. | **Not guarded.** They write as a signed-in user, not through the scripts. Since the 2026-12-04 clean-up there are no seeded logins, so they do not run until test logins exist again. |

### Steps to build

1. **A marker for "real".** There is no table for it and agents do not run DDL (CORE.md §0), so
   the marker is a small committed file listing the **term codes** that are real (for example the
   next term). Anything under a listed term is real. The file is the only list. Nothing is real
   unless it is on that list. **Built:** `scripts/staging/real_terms.json`. Its only entry is
   `spring-2027`. A missing or broken file refuses every guarded write.
2. **Guards in every script that deletes or bulk-updates.** Each one reads the marker file first
   and refuses to touch a row whose offering sits under a real term, or whose course has any real
   offering. A refusal prints the row count it would have touched. `cleanup.py` already scopes to
   one cadet. The seeds, the gate and training builders, and any future clean-up script need the guard.
   **Built:** `scripts/staging/real_guard.py`, wired into the writers in the table above. "Real"
   spreads over foreign keys from the listed terms: offerings and everything under them, the courses,
   assignments and activities they use, and every staff member or student whose email is not at the
   test domain `prep-staging.example` (a missing email counts as real). Their `auth.users` rows are
   checked too. Any change to a real row refuses the commit.
3. **Course identity.** Courses are matched by `courses.code` (unique). The made-up courses were
   removed on 2026-12-04, so the real classes use their own codes (`phys-356` and `sci-203` so far).
   The seeds would bring back `phys-215`, `phys-110`, `phys-310`, `phys-120` and term `fall-2026`;
   the guard refuses a seed whose course or term code is already real. Do not run a seed on staging
   while real classes are there unless the director asks, and then with `--beside-real`.
4. **One active offering per course.** The database allows one active offering per course
   (`course_offerings_one_active`, migration 028). A new term's offering is created **inactive**,
   which is also the default. It can still be built and published (the "publish needs an active
   offering" rule was dropped in migration 079). The director sets it active at cutover.
5. **A snapshot before every migration** applied to staging while real content is there: the
   tables listed in section 6, to files, checked against live counts. Reuse the pattern in
   `scripts/staging/step1_snapshot.py`. The migration is applied only when the snapshot verifies.
   **Built:** `step1_apply.py --content-snapshot`, fed by
   `content_snapshot.py --kind pre-migration --label <name>`.
6. **A nightly content snapshot.** The free project has no paid backups. A scheduled job writes
   the content tables (section 6) to a folder that git ignores (`_snapshots/`), keeps the last 14,
   and reports a table that shrank. Content only, so the files hold no cadet data. **Built:**
   `scripts/staging/content_snapshot.py --kind nightly`. **Not scheduled yet**: that needs the
   director's OK. Exit 1 when a table shrank, exit 2 when it cannot connect (for example a paused
   project).
7. **When the free project pauses.** A free project pauses after about a week idle. Unpause it in
   the dashboard. Data is kept while paused. The nightly snapshot makes a paused project visible
   (the job fails), so a pause is noticed in a day. If the project was paused longer than the
   provider keeps it, the snapshots are the only copy, so test a restore from one in Phase 0.
   **Restore proven** on 2026-12-04 and again on 2026-12-07: a nightly snapshot of real staging was
   restored exactly into a throwaway database (`content_restore.py`).
8. **No real cadet data on staging. Ever.** No roster import, no cadet email, no cadet ID, no
   submission, no grade. Staging has no paid backups, and its logins are guessable (below).
9. **Nothing sensitive on staging.** The seeded test logins were removed on 2026-12-04. The staff
   accounts on staging are real people. Answer keys and unreleased exam wording are still kept off
   staging, because the project is free tier, with no paid backups. Class names, lesson text and
   questions without keys are the intended content.
10. **Instructors sign up with their real email.** Staging staff accounts must use the same email
    address the person has on production. Section 8 depends on it.
11. **Export production's slugs.** The director runs this read-only query on production and saves the
    result **locally, never committed** (two files, or two result sets):
    ```
    SELECT slug FROM app.activities ORDER BY slug;
    SELECT c.code AS course_code, a.slug
      FROM app.assignments a LEFT JOIN app.courses c ON c.id = a.course_id
     ORDER BY c.code, a.slug;
    ```
    (`assignments.course_id` can be NULL, a shared library row, so the join is a left join.) The
    copy script's dry run checks staging content against both lists. **A slug already on production
    is refused, never merged.** See section 6, "Slug rules".

---

## 4. Phase 1 — instructors build classes on staging

- Instructors sign in to the test site and make courses, offerings for the next term, sections,
  assignments, questions, figures and tutor registrations.
- **Sections and staff only.** No enrollments. Cadets are not added.
- Figures go in the staging `lesson-figures` bucket. Questions store the full public URL, which
  names the staging project. The copy script rewrites it (section 7).
- Anyone tidying staging asks the director first. Phase 0 guards are the backstop, not the plan.
- The nightly snapshot runs the whole time.

---

## 5. Phase 2 — after Fall grading closes

Done by the director. Agents hold no production credential in the v2 clone (CORE.md §3).

1. **Freeze.** Fall classes end 2026-12-10 and grades are due 2026-12-21. Pick the moment after
   grading is finished. Anything a cadet or instructor writes to production after the restore
   starts is **not in the copy**. Either stop writes (the site is closed to cadets between terms)
   or accept a short window and re-restore if anything changed.
2. **Final production checks.** A fresh backup is listed in the dashboard. Take a schema
   fingerprint (`scripts/staging/schema_fingerprint.py`) and read `app.migration_ledger` to learn
   which migrations production holds.
3. **Restore to a new project.** Dashboard, Database, Backups, "Restore to a new project". Per
   Supabase's clone-project guide (read 2026-12-02):
   - paid plans only; needs physical backups, which production has (daily);
   - **copies**: the database schema, data, roles and permissions, and auth users with hashed
     passwords;
   - **does not copy**: Storage objects (only their metadata), Edge Functions, auth settings, API
     keys, Realtime and database settings, integrations, add-ons;
   - the new project is independent of its source;
   - enabled extensions such as `pg_cron` and `pg_net` run as soon as the restore completes;
   - each project adds its own monthly compute cost.
4. **Do not touch the old project.** It stays as the rollback.
5. **List the scheduled jobs on the copy before anything else.** Run `select * from cron.job;` if
   `pg_cron` is enabled, and check `pg_net`. A job restored with the data runs at once and may
   write to or call out of the new project. The repo's migrations create no job, but the
   dashboard can, so look. Disable any that should not run yet.
6. **CONFIRM THE NEW PROJECT IS IN THE PAID ORGANIZATION.** The Supabase guide does not say which
   organization a restored project lands in. Open the new project's settings and read its
   organization and plan. **If it is not the paid organization, stop.** Ask Supabase
   whether a project can be moved between organizations (not confirmed), or delete the copy and
   restore again. Nothing below happens until this reads "paid". This is the director's one
   condition.
7. **Apply the missing migrations** to the copy, in number order, under the CORE.md §0 coordination
   gate, one at a time, each recorded in `app.migration_ledger`. Use the same files and order as on
   staging. The existing staging tools refuse any project but staging by design, so the first run
   needs either the tools extended to accept this one named project, or the SQL printed for the
   director to run in the SQL editor (`migration_ledger.py sql` already does the second for the
   ledger).
8. **Compare fingerprints.** Run `schema_fingerprint.py` on the copy and on staging and compare
   with `fingerprint_diff.py`. Any difference is explained or fixed. An unexplained difference
   stops the plan.
9. **Set up Storage, then test it.** The content copy writes figures into the new project, so this
   comes **before** Phase 3. Create buckets `lesson-figures` (public) and `artifact-sources`
   (private). Apply `019_lesson_figures_storage.sql`, `023_artifact_sources_storage.sql` and
   `024_lesson_figures_app_policies.sql`, all in `supabase/migrations/` (the `public` chain's
   folder, not `supabase/migrations/app/`). The restore may or may not keep policies on the
   `storage` schema. It is not documented, so check. Test one upload and one read as a director.
10. **Rehearse first.** Do steps 3 to 9 once on a throwaway copy before the real one, and time them.

---

## 6. Phase 3 — the one-way content copy script

**Built 2026-12-04: `scripts/staging/content_copy.py`.** Proven from staging into a throwaway
database on the staging server only. Not yet run against a restore of production or into a second
project's Storage. Copies class content from staging into the new copy. **Never the
other way, and never a two-way merge.** Both databases change during the term. A merge would have
to reconcile two auth tables and rows edited on both sides, and the likely failure is a grade or
an account that silently loses. A one-way copy with a refusal on anything unclear cannot do that.

### Which tables are content

Read from `supabase/migrations/app/` (chain through 088). In foreign-key order:

| # | Table | Natural key to match on |
|---|---|---|
| 1 | `assignment_kinds` (lookup, seeded by migrations) | `id`. Compare only; refuse if they differ. |
| 2 | `courses` | `code` |
| 3 | `terms` | `code` |
| 4 | `course_offerings` | (`course_id`, `term_id`), so (course code, term code) |
| 5 | `sections` | (`course_offering_id`, `code`) |
| 6 | `assignments` | (`course_id`, `slug`). `origin_assignment_id` points back at another assignment, so set it in a second pass. |
| 7 | `activities` | `slug`, **globally unique**. A frozen contract surface: never renamed. |
| 8 | `questions` | (`activity_id`, `qid`). `figure_url` needs rewriting. |
| 9 | `question_keys` | (`question_id`, `variant_key`, `version`). `created_by` and `checked_by` point at staff. |
| 10 | `part_sets` | (`course_offering_id`, `title`). No unique key exists on `title`, so match on the pair and refuse a duplicate. |
| 11 | `assignment_offerings` | (`course_offering_id`, `assignment_id`). `part_set_id` is set after table 10. Carries `content_snapshot` (copy as stored, rewrite URLs inside). |
| 12 | `offering_activities` | (`assignment_offering_id`, `activity_id`) |
| 13 | `assignment_due_dates` | (`assignment_offering_id`, `section_id`) |
| 14 | `letter_scales` | (`course_offering_id`, `version`). `created_by` points at staff. |
| 15 | `course_offering_settings` | `course_offering_id` |
| 16 | `staff_assignments` | (`instructor_id`, `course_offering_id`, `section_id`). Mapped through staff, below. |
| 17 | `study_files` (098) | `activity_id`. `stored_by` is mapped through staff. Added 2026-12-16. |
| 18 | `tutor_bundles` (095) | `activity_slug`, for the copied activities only. Added 2026-12-16. |

**Not copied:** `students`, `enrollments`, `submissions`, `submission_activities`, `grades`,
`grade_events`, `grade_excusals`, `column_closures`, `extensions`, `student_groups` and their
members, `analysis_reports`, `analysis_runs`, `review_signoffs`, `roster_imports`, `ei_sessions`,
`tutor_error_log`, `feedback`, `user_preferences`, `question_attempts`, `submission_receipts`,
`grade_checkpoint_*`, `course_grade_history` (the new copy already holds it), and every other table
not in the list. Cadet data on the new copy comes from the restore alone.

`due_by_day` on `assignment_offerings` is a plain column and travels with its row. See CORE.md §2
on why it must not be empty.

### Slug rules

Matching is by natural key, never by uuid. Production's lists come from Phase 0 step 11.

- **`activities.slug`** is globally unique (`activities.slug text NOT NULL UNIQUE`). A staging slug
  already on production is **refused, never merged**. Tutor slugs for a new term get a **new
  suffix** (contract §3.2: never reuse a slug from a previous term).
- **`assignments`** are unique on `(course_id, slug)` (`assignments_slug_unique`). They are the
  reusable container and know nothing about a term. A term's use of one is an
  `assignment_offerings` row, unique on `(course_offering_id, assignment_id)`
  (`assignment_offerings_unique`). So a new-term assignment whose slug already exists for the same
  course (for example `preflight-02` under Fall) is **normally the same container**: reuse the
  existing `assignments` row and add a new `assignment_offerings` row for the new offering. Use a
  **new slug** only when the work is a different container, or when its `activities` (one per
  modality, `activities_one_per_modality`) must differ. The script never edits the existing row.
  If staging's `assignments` row differs from production's, it refuses and the director chooses.

### Requirements

Short list. Each line is a rule the script must keep.

- **Dry run by default.** It prints the plan and per-table counts. `--commit` writes. One
  transaction on the target. Any error rolls it back.
- **Snapshot first.** Before `--commit`, write the target's content tables to files and check them
  against live counts, as `step1_snapshot.py` does. Refuse if the check fails.
- **Real terms only.** It reads the marker file from Phase 0 and copies only offerings under a
  listed term, with the courses, assignments and activities they use. It skips `test-*` and
  `test-lesson-*` slugs and every offering under an unlisted term.
- **Course identity.** Match by `courses.code`. An existing course row is matched, never inserted.
  If a staging `courses` row differs from production's, refuse.
- **Idempotent.** A second run changes nothing. It inserts what is missing and refuses where a
  row exists with different content. It never updates or deletes a target row.
- **Slug check.** Check staging against production's lists (above). Refuse a collision.
- **Staff.** Map by email (section 8). Refuse any staff member that does not map.
- **Figures.** Copy each object from the staging `lesson-figures` bucket to the new one. Rewrite
  `questions.figure_url` and any URL inside `content_snapshot` and `activities.content` to the
  new address. Read each object back.
- **Refuse on anything unmapped.** An unknown course, a missing staff member, a figure that will
  not copy, a foreign key with no target. Stop before writing.
- **Read-back counts.** Re-read each table after the write and print expected against found.
- **Never print a secret.** Connections come from the environment. Refuse any target that is not
  the new project and any source that is not staging.
- **Dependencies.** Use `psycopg2` for the database (one transaction over sixteen tables) and
  `urllib` for Storage. CORE.md §2 allows `psycopg2` for database tooling. Any other package needs
  its own decision record.
- **Tests.** Run it on a throwaway copy, then on a practice copy from a staging dump
  (`restore_drill.py` run 2 shows the method). Prove the second run changes nothing.

How the built script keeps these rules:

- **Matching.** Courses, terms and assignments are matched by natural key. Any other table whose
  natural key is already on the target with a different id is refused. An activity slug already on
  the target is always refused.
- **Staff** are mapped by email, case ignored.
- **`question_keys.checked_at`** becomes the copy time (the target's own trigger stamps it), so it
  is not compared.
- **Target guard.** `--target-ref` is required. The production ref is refused unless the operator
  types it again at a prompt at run time. Staging's own database is refused as a target.
- **Tests.** The throwaway proof is done (`test_content_copy_scratch.py`, 48 checks, including a
  run over the real staging content and a second run that changed nothing). The practice copy from
  a dump is not done.

---

## 7. Phase 4 — redo by hand, point the site, go live

Done by the director with the new project's own settings. The restore does not carry these.

- [ ] **API settings.** Add `app` to Exposed schemas (Settings, API). Without it every table 404s,
      as `site/js/config.js` says. Reload the schema cache.
- [ ] **Keys.** Read the new project's URL and publishable key. Never put the service key in a file.
- [ ] **Auth settings.** Site URL and redirect URLs, password rules, "confirm email" behavior
      (PREP sends no mail), and any rate limits, set to match production.
- [ ] **Storage objects.** Buckets and policies were set up in Phase 2 step 9. Now copy the
      **existing** production objects of both buckets across, because the restore copies none and
      restored rows still point at the old address. `artifact-sources` holds the 51 artifact
      sources (CORE.md §3).
- [ ] **Edge Functions.** Deploy all eleven in `supabase/functions/`. The staging deploy tool
      refuses the production project and the two AI proxy functions by name, so these are
      deployed by the director, or the tool is extended for this one named project.
- [ ] **Edge Function secrets.** Set the keys the functions read (the AI proxy keys, the base URL
      and model names, the staff gate flags). Never in a file or a chat.
- [ ] **`site/js/config.js`.** Change `PREP_PROD` to the new URL and key. Check the rule still
      reads "production only on the exact published address".
- [ ] **The 92 Gemini and GenAI lesson pages** under `site/gemini/` and `site/genai/` carry the
      production URL and key themselves. Replace them in one reviewed change. First change the
      constants in `scripts/artifacts/to_gemini.py`, `to_genai.py` and
      `patch_tutor_diagnostics.py`, or the next port undoes the swap. Give
      `scripts/staging/serve_local.py` the new values too.
- [ ] **Guards that name the production project.** These refuse the old project by name:
      `scripts/staging/db_target.py`, `deploy_functions.py`, `install_staging.py`,
      `migration_ledger.py`, `tests/app-schema/target.mjs`, `tests/app-schema/test-config.mjs`,
      `tests/browser-harness/env.mjs` and `tests/walk/lib.mjs`. After cutover the **new**
      project is the one to refuse, and the old one is the rollback. Change them together.
      `.ai/integrations/custom-gpt/README.md` and `.ai/skills/safe-change/SKILL.md` also name the
      production ref, in prose. Update them too.
- [ ] **Credential files** (`supabase/admin/.env`, `supabase/admin/config.json`, the grading
      skill's `config.json`) name a project. Point them at the new one on the machines that run
      grading and the lesson cycle. The CORE.md §3 table and PROJECT.md name the old project and
      are updated afterward as a documented change.
- [ ] **Custom GPT actions** (`.ai/integrations/custom-gpt/openapi/*.yaml`) name the old URL.
- [ ] **`scripts/artifacts/sync_artifacts.py`** reads the private bucket through the credential
      files above. Re-run its pull on the new project to confirm the 51 sources are there.
- [ ] **Frozen contract URLs.** `site/student/interaction-submit.html` and
      `site/faculty/lessons.html` live on the published site, not in the database (CORE.md §6). If
      the published address stays, no artifact changes. If it moves, every artifact is rebuilt by
      hand, which CORE.md §6 allows only between terms. See open question 2.
- [ ] **Published Claude artifacts.** Not confirmed whether any carries the old project's address
      (the Gemini builds do). Pull the sources and search for it before the old project is retired.
- [ ] **The grading and lesson-cycle schedule** names the project in its config. Check it
      before the first run after go-live.
- [ ] **The lesson builder's "Send to iPREP" button** opens the Assignments page on the staging
      test site, `https://dfpm-physics.github.io/iPREP-staging/site/faculty/items.html`, since
      2026-12-11 (format: `docs/contracts/TUTOR-SETUP-FILE.md`, "Sent in a link"). The builder is
      a published Claude artifact kept outside this repository, so nothing here changes it. At
      go-live, ask whoever maintains the builder to point the button at the live address,
      `https://dfpm-physics.github.io/Core_Preflights/site/faculty/items.html`, and republish it.
      Until then a director who presses it lands on the test site, with its staging logins.

**Go live.** (0) **Confirm again that the new project's organization and plan are PAID**, before the
site is switched. This is the director's one condition. (1) The copy is migrated, content-copied
and verified. (2) One reviewed change swaps
`PREP_PROD`, the lesson pages and the guards, and merges `v2` into `main`. Pushing `main` rebuilds
the live site. (3) **Smoke test** as a director, an instructor and a cadet, using one test cadet
account the director creates for the purpose: sign in, see the next term, open one assignment,
open one tutor lesson, submit one report from a Gemini page. (4) Set the new term's offering
active when the director chooses.

**Rollback.** Revert the change from step 2 and the site talks to the old project again. Anything
written to the new project after go-live is **not** in the old one, so the rollback window is short
and the decision to roll back is made in the first day.

**The old project.** Keep it, paid, until the director is satisfied. It is the only copy of
Fall 2026 as it was.

---

## 8. Who maps a staff member

`app.instructors` has **no email column**. It holds `id` (equal to `auth.users.id`), `name` and
`is_global_admin`. The email is in `auth.users`, where `create-instructor` writes it.

So the script maps a staging instructor to a new-copy instructor by **lower-cased email**, read
from `auth.users` on each side, and then rewrites every staff foreign key (`staff_assignments.instructor_id`,
`question_keys.created_by` and `checked_by`, `letter_scales.created_by`) to the new copy's id.

- The restore carries every production staff account, so a person with a production account is
  already on the copy.
- Staging accounts for the seeded test staff (`@prep-staging.example`) do not map and are not
  copied. A real course must not depend on one. The script refuses a `staff_assignments` row it
  cannot map, and the dry run lists them.
- A person with no production account yet is created on the copy by `create-instructor` **before**
  the copy runs, never by the script.
- **Roles.** A mapped person's role comes from the **staging** row (`staff_assignments.role`).
  `instructors.is_global_admin` is **never copied**: it stays as the new copy has it.
- Do not match on `name`. Two instructors can share one and a name changes.

---

## 9. Who does what

| Step | Who |
|---|---|
| Restore to a new project, the paid-organization check, dashboard settings, secrets, Edge Function deploys, every read of production | **The course director.** Agents hold no production credential in the v2 clone. |
| Build the marker file, the guards, the snapshot job, the content copy script and its tests | Agents, against staging and practice copies only. |
| Apply migrations to the new copy | Director, or a tool the director has approved for that one named project. Under the CORE.md §0 gate. |
| Merge `v2` into `main` | Only when the director asks. |

An agent never runs DDL on its own, and an open `prep_app_owner` login is not permission (CORE.md §0).

---

## 10. Open questions for the director

1. **Answered: `spring-2027`.** Spring 2027 starts 6 Jan 2027. It is the only entry in the marker
   file, `scripts/staging/real_terms.json`.
2. **Does the published site keep its address** (`dfpm-physics.github.io/Core_Preflights/site/`)?
   Keeping it means no artifact is rebuilt. Changing it means all 51 are.
3. **How long is the old production project kept, and paid?** It is the rollback and the only
   copy of Fall 2026 as it stood.
4. **Done.** The seeded staging logins were removed with the made-up data on 2026-12-04. Staging
   has no test logins now. The browser tests need new test logins before they run again.
5. **Is a short freeze acceptable at restore time?** Between the restore and go-live, writes to
   production are lost from the copy. The alternative is to restore again at go-live.
