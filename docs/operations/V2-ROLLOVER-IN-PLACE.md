# Rolling PREP v2 onto the live project, in place

**Status:** PLAN, with tools built and rehearsed on throwaway databases. **Nothing has been run on the live project.**
Decided by the course director on 2026-12-16.

*Authored 2026-12-16 by Matthew Recker (via Claude). Reader: the course director on the day, and the agent who helps
him. They arrive asking "what do I run, in what order, what should I see, and how do I go back?"*

**It replaces part of [`V2-PAID-PROJECT-CUTOVER.md`](V2-PAID-PROJECT-CUTOVER.md).** That plan restored the live
project into a NEW project. This one upgrades the live project (`shzvpmlnqfmzfmuxkowi`) itself. Its Phase 0 (guards on
staging) and Phase 3 (the content copy) still apply and are used here. Its Phase 2 (restore to a new project) and most
of Phase 4 (new URL and keys) do not happen.

---

## 1. Decisions

| Question | Answer (course director, 2026-12-16) |
|---|---|
| New project or the live one? | **The live one, in place.** Same URL and keys, so `site/js/config.js`, the 92 lesson pages under `site/gemini/` and `site/genai/`, the guards that name the live ref, and every published artifact stay as they are. The rollback is a restore or the rollback files, not a project switch. |
| Staff who have a login on both: whose password? | **The live one.** Their staging password stops working. |
| Staff who have a login on staging only | Copied, with their staging password hash. They sign in as they do on the test site. |
| The real cadets on staging | **Not copied.** The Spring roster is imported again on the live site after go-live, which makes logins with the default password. A cadet already on the live site keeps that login. |

Matching is by **email, lower-cased**, never by name or id. `instructors.is_global_admin` is never copied: a person
the live site already knows keeps their flag, and a new login starts without it.

---

## 2. What moves, measured 2026-12-16

Read only, from staging, by the agent. Recount on the day: instructors keep building until the freeze.

| What | On staging | What happens |
|---|---|---|
| Migrations | 80 app files recorded in `app.migration_ledger`, every checksum equal to the repository (089 and 090 were added to `v2` for this) | The live project has no ledger and is believed to be at 022 (the files on `main`). **58 files** are applied: 023 to 098. |
| Term | `spring-2027` with teaching days | copied |
| Courses and offerings | 5 courses, 5 offerings (all inactive) | copied |
| Class content | 2 sections, 4 assignments, 4 activities (3 tutors, 1 question set), 4 questions, 4 keys, 4 item offerings, 4 paths, 6 per-section deadlines | copied (56 rows in all, with the next two lines) |
| Staff rows | 7 director rows on Spring offerings | copied, each pointed at the live login with the same email |
| Study files, tutor bundles | 3 and 3 | copied |
| Staff logins | 11 real (4 of them global admins on staging) | matched or copied (section 1) |
| Cadets | 23 real, with logins and enrollments in Spring sections | **not copied** |
| Storage files | none | nothing to copy |
| Course AI key | 1 on a Spring offering, in Vault | **typed again** on the live site (a Vault secret is never read out) |
| Test class `socratic-test` | 1 offering, made-up testers | not copied: its term is not in `scripts/staging/real_terms.json` |

---

## 3. Who does what

| Step | Who |
|---|---|
| Every command that touches the live project, every dashboard step | **The course director**, from a checkout of `v2` (the tools exist only there). The postgres URL is typed at a hidden prompt into the shell; it is never saved. |
| Building and rehearsing the tools; reading staging | Agents. An agent never connects to the live project. |
| Merging `v2` into `main` | Only when the course director says so, at step 7, after step 6 reads back. |

CORE.md §0 applies to every step: one operator, nobody else writing, `git fetch` first, never force-push.

---

## 4. Before the day

1. **Rehearsal by the agent, green.** `scripts/staging/rollover_rehearse.py` (section 8) must pass with 0 failures on
   the code being merged.
2. **A dress rehearsal on a copy of the live project.** Dashboard, Database, Backups, **Restore to a new project**.
   This makes a throwaway project R from the latest daily backup, in the paid organization, with real data. On R, run
   steps 2 to 6 below exactly as written, with R's ref in place of the live one (the tools then take
   `--rehearsal-ref R` in place of `--allow-production-write`; `rollover_steps.py print --ref R` prints them). Time it.
   This is also the **restore drill**: step 2's `check --counts-only` against R proves the daily backup restores.
   Delete R afterwards. It costs its compute while it exists.
3. **The live project is at 022.** The agent runs `rollover_rehearse.py --save-022-fingerprint ref-022.txt` and
   hands you the file; save it as `C:\prep-rollover\ref-022.txt`. You run:
   ```powershell
   py -3.14 scripts/staging/schema_fingerprint.py --url-env PROD_PG_URL --allow-production-read > C:\prep-rollover\live-before.txt
   py -3.14 scripts/staging/fingerprint_diff.py C:\prep-rollover\live-before.txt C:\prep-rollover\ref-022.txt
   ```
   Any difference is explained before the day. One is known: `009_analysis_runs.sql` on `main` has no transaction
   wrapper, which changes no schema object. **Measured 2026-12-16:** the live table `app.tutor_error_log` is owned by
   `postgres`, not `prep_app_owner`, so `051` would fail as `prep_app_owner`. The first line of step 4 moves it (run
   as `postgres`); the reference file copies the live owner, so the check shows no difference.
4. **Fall grading is closed.** Grades are due 2026-12-21. The day is after that and before Spring starts
   (2027-01-06).
5. **Tools on the machine:** Python 3.14 with `psycopg2`, the PostgreSQL 17 client (`C:\Program Files\PostgreSQL\17\bin`),
   the Supabase CLI at `C:\Tools\supabase\supabase.exe`, signed in with `supabase.exe login` as an account that may deploy functions to the live project (for Edge Functions).

### Setting the connections, in each PowerShell window

Dashboard, Project Settings, Database, connection string, **Session pooler** (port 5432), role `postgres`. Not the
transaction pooler (port 6543): the backup shares one snapshot between connections, and `--set-role` lasts only for a
session. The backup refuses a connection that cannot share its snapshot. Paste it at the hidden prompt. Nothing is
echoed or saved.

```powershell
$s = Read-Host "live postgres URL" -AsSecureString; $env:PROD_PG_URL = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)); Remove-Variable s
```

The same way: the live service key into `$env:PROD_SERVICE_KEY` (Storage files, steps 2 and 6), and the **staging**
project's postgres URL into `$env:STAGING_DB_URL` (the source of steps 5 and 6; the tools refuse any other project
there). Close the window when the day is done.

---

## 5. The day

Each step says what you should see. **Stop at any line that does not match** and ask before going on.

### Step 1. Freeze

- Tell instructors to stop editing on the test site. The copy takes staging as it is at step 6.
- Nobody uses the live site (between terms). Nothing scheduled writes to it: check `select * from cron.job;` if
  `pg_cron` is on, and pause the grading and lesson-cycle schedule.

### Step 2. Back up the live project

1. Dashboard, Database, Backups: note the time of the newest daily backup.
2. The backup of record, into a folder outside every repository and outside OneDrive:
   ```powershell
   py -3.14 scripts/staging/rollover_backup.py take --ref shzvpmlnqfmzfmuxkowi --url-env PROD_PG_URL --service-key-env PROD_SERVICE_KEY --pg-bin "C:\Program Files\PostgreSQL\17\bin" --out C:\prep-rollover\backup-live --allow-production-read
   ```
   **Expect:** three dumps, every Storage file of `lesson-figures` and `artifact-sources` (51 or more artifact
   sources), and `RESULT backup taken; no table changed while it ran`. All three dumps read one snapshot, so they
   agree with each other; the count again afterwards checks that the freeze held. The dump of `app` and `public`
   keeps owners and grants.
3. Check it:
   ```powershell
   py -3.14 scripts/staging/rollover_backup.py check --ref shzvpmlnqfmzfmuxkowi --url-env PROD_PG_URL --pg-bin "C:\Program Files\PostgreSQL\17\bin" --dir C:\prep-rollover\backup-live --allow-production-read
   ```
   **Expect:** `the backup and the database agree`.
4. The slug lists the copy checks against (CORE.md §3: kept locally, never committed). In the SQL editor, save each
   result as one line per row (`slug` for activities, `course,slug` for assignments):
   ```sql
   SELECT slug FROM app.activities ORDER BY slug;                                        -- C:\prep-rollover\live-activity-slugs.txt
   SELECT c.code || ',' || a.slug FROM app.assignments a LEFT JOIN app.courses c ON c.id = a.course_id ORDER BY 1;  -- live-assignment-slugs.txt
   ```
5. Save the "before" state for the comparison at the end of step 5:
   ```powershell
   py -3.14 scripts/staging/step1_compare.py save C:\prep-rollover\cmp-before.json --url-env PROD_PG_URL --allow-production-read
   ```

The backup holds logins with password hashes and every cadet's record. Keep the folder on this machine.

### Step 3. Confirm the starting point

Run the two fingerprint lines of section 4, item 3, again. **Expect:** no difference but the known one.

### Step 4. Apply the 58 migrations

Print the exact commands, then run them in order:

```powershell
py -3.14 scripts/staging/rollover_steps.py print --ref shzvpmlnqfmzfmuxkowi > C:\prep-rollover\steps.txt
```

The order (`rollover_steps.py list`): `tutor_error_log` given to `prep_app_owner` (as postgres), 024, ledger rows for 001 to 022, 025, ledger, the training offering made
inactive, 026 to 029, schema reload, 030 to 043, ledger, the path backfill, then 023 and 044 to 094 (089 and 090
included), 095 and 096 **as postgres** (they use Vault), 097 and 098, ledger, schema reload. Every other file runs as
`prep_app_owner` through `--set-role`. Each `apply` is printed twice: run the dry run first, then the `--commit` line.
The ledger rows for 023 and 044 to 098 are written by the lines at the end. If you stop part-way, the files applied
so far are not yet in the ledger: ask the agent for the ledger line for them before you stop.

- Each file is its own transaction, and the tool stops at the first failure. A failed file left nothing behind.
- `047` rewrites rows: it moves answer keys out of `activities.content` into `questions` and `question_keys`, and
  archives what it moved in `content_key_archive`. The backup of step 2 is its rollback of last resort.
- The backfill prints the rows it plans; its second `--commit` must say `planned 0 rows`.
- From `046` on, the old site on `main` no longer works for cadets: it reads `grades` directly, and 046 removes that
  read (cadets read the `my_grades` view instead). `047` and `048` break it further (answer keys move; work is
  committed through `commit_work()`). That is why the day is in the freeze and step 7 follows soon after.

**Expect at the end:**
```powershell
py -3.14 scripts/staging/schema_fingerprint.py --url-env PROD_PG_URL --allow-production-read > C:\prep-rollover\live-after.txt
py -3.14 scripts/staging/step1_compare.py diff C:\prep-rollover\cmp-before.json --url-env PROD_PG_URL --allow-production-read --xids C:\prep-rollover\xids.txt
```
`app.migration_ledger` holds 80 app rows. Give `live-after.txt` to the agent (it holds schema only, no data). The
agent runs `fingerprint_diff.py` on it and on a fresh staging fingerprint: equal but
for six functions of 091 and 093 whose bodies on staging hold Windows line endings (`step1_apply.py` now applies
files with LF, so the live copies are the clean ones). The compare shows only changes made by the recorded
transactions, and no Fall grade changed.

### Step 5. Staff logins

```powershell
py -3.14 scripts/staging/rollover_accounts.py --target-ref shzvpmlnqfmzfmuxkowi --target-url-env PROD_PG_URL
```

The dry run lists every real staging staff member by email: `MATCH` (already on the live site, keeps the live
password and role), `MATCH+ROW` (a live login with no staff row; one is added), `NEW` (copied with the staging
password; a staging global admin is flagged so you can set that by hand), or `CONFLICT`. **Expect:** 11 people, no
conflict. A conflict writes nothing: resolve it (for example a cadet login that uses a staff email) and run again.

Then the same line with `--commit --undo-file C:\prep-rollover\accounts-undo.txt`. It asks you to type the live ref.
**Expect:** `every person reads back`. A second `--commit` shows 11 `MATCH` and writes nothing. Each new login also
gets a `staff_login_created` row in `credential_events`, as `create-instructor` writes (the actor is empty: no one
signed in made it). The undo file is written before the commit, in two sections: new login ids, then the ids of staff
rows added to logins that were already there. The dry run opens the live connection read-only.

### Step 6. Class content

```powershell
py -3.14 scripts/staging/content_copy.py --target-ref shzvpmlnqfmzfmuxkowi --target-url-env PROD_PG_URL --target-service-key-env PROD_SERVICE_KEY --production-activity-slugs C:\prep-rollover\live-activity-slugs.txt --production-assignment-slugs C:\prep-rollover\live-assignment-slugs.txt
```

**Expect** (if staging is unchanged since 2026-12-16): 1 term, 5 courses, 5 offerings, 2 sections, 4 assignments,
4 activities, 4 questions, 4 keys, 4 item offerings, 4 paths, 6 deadlines, 7 staff rows, 3 study files, 3 tutor
bundles: **56 rows**, 0 figures, no refusal. A refusal names its row and writes nothing.

Then add `--commit` and type the live ref. It snapshots the live content tables first, writes in one transaction,
and reads every row back. **Expect:** `every table reads back`. A second `--commit` inserts 0.

Feedback is not class content, so step 6 leaves `app.feedback` alone. To copy the staging feedback rows too (done on
2026-12-17, on the director's word):

```powershell
py -3.14 scripts/staging/feedback_copy.py --target-ref shzvpmlnqfmzfmuxkowi --target-url-env PROD_PG_URL
```

It matches each person by email, keeps each row's id and its workflow state, and refuses on any person it cannot
match. **Expect:** every row `COPY`, then `copied and read back, then rolled back`. Then add `--commit` and type the
live ref. A second `--commit` copies 0 (`already on the target`).

### Step 7. Switch the site

1. Deploy the Edge Functions first, from the `v2` checkout at the commit you will merge (the repository root). Then
   the new site never calls a function that is not there yet:
   ```powershell
   & "C:\Tools\supabase\supabase.exe" functions deploy check-answer gemini-course-proxy remark-question create-instructor provision-students remove-instructor reset-staff-password reset-student-password set-own-password --remote=shzvpmlnqfmzfmuxkowi --use-api
   & "C:\Tools\supabase\supabase.exe" functions deploy log-tutor-error --no-verify-jwt --remote=shzvpmlnqfmzfmuxkowi --use-api
   ```
   Three are new (`check-answer`, `gemini-course-proxy`, `remark-question`); seven changed. `log-tutor-error` is
   deployed with no sign-in check at the gateway, as on staging (`scripts/staging/deploy_functions.py`): the
   standalone lesson pages send the publishable key, which is not a sign-in token, and the function checks its own
   payload. On the live project it is set to check one today (read 2026-12-16). `--use-api` bundles on Supabase's
   side, so Docker is not needed. `--no-verify-jwt` applies to every name in its call, which is why
   `log-tutor-error` has its own line. The CLI asks you to confirm each deploy (it refuses an agent's run); no
   `config.toml` is needed (checked 2026-12-16: the CLI planned a deploy from a folder without one). Then `functions list --remote=shzvpmlnqfmzfmuxkowi` must show all ten ACTIVE, and
   `log-tutor-error` with `verify_jwt` false.
   `genai-mil-proxy` did not change and stays as it is. `asksage-proxy` is not deployed on the live project and no
   page calls it. The three `gpt-*` functions on the live project belong to the archived Custom GPT work
   (`.ai/integrations/custom-gpt/`); they read only schema `public`, which this upgrade does not touch, so they are
   left alone. The v2 functions read only `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and
   `SUPABASE_ANON_KEY`, which the platform sets: **no new secret**.
2. Right after, merge `v2` into `main` and push. GitHub Pages rebuilds the live site in 1 to 2 minutes.
   `site/js/config.js` already sends the published address to the live project; nothing in it changes. The frozen
   contract URLs (`site/student/interaction-submit.html`, `site/faculty/lessons.html`) stay at the same addresses
   (CORE.md §6).
3. Type the Spring course's Gemini key again on the live site (Course Admin, AI key). See `COURSE-AI-KEY.md`.

### Step 8. Smoke test

As a director, an instructor, and one test cadet you create for the purpose: sign in, see Fall 2026 grades and
reports as they were, see the Spring classes, open one assignment, open one tutor lesson, submit one report from a
Gemini page. Then run:

```powershell
py -3.14 scripts/staging/step1_cadet_api_check.py --project production --allow-production-read
```

**Expect:** every row says `OK`, then `0 probe(s) not OK`.

### Step 9. After

- Set each Spring offering active when you choose (one active offering per course; Fall offerings first set
  inactive).
- Import the Spring roster on the live site, then provision logins.
- Ask whoever maintains the lesson builder to point **Send to iPREP** at
  `https://dfpm-physics.github.io/Core_Preflights/site/faculty/items.html` and republish it.
- Tell instructors the live site is now the place to build. Staging goes back to made-up data: the 23 real cadets on
  it are removed then (CORE.md: no real cadet data on staging), on the director's word.
- Resume the grading and lesson-cycle schedule.
- Record the day in `CHANGELOG.md`.

---

## 6. Go / no-go

All must be **yes** before step 4.

- [ ] Fall grades are in; the live site is not in use; nothing scheduled writes to it.
- [ ] Today's daily backup is listed in the dashboard.
- [ ] Step 2's backup says `no table changed` and its `check` agrees.
- [ ] The live fingerprint equals the 022 reference, but for the known difference.
- [ ] The agent's rehearsal passed with 0 failures on the commit being merged.
- [ ] The dress rehearsal on a restored copy ran steps 2 to 6 to the end.
- [ ] The dry run of step 5 shows no conflict, on the dress-rehearsal copy (it only reads; the agent's rehearsal ran
      it on a 022 database, so it may also be run on the live project before step 4). Step 6's dry run
      refuses until the migrations are in, so it is checked on the dress rehearsal.
- [ ] The `v2` merge into `main` is approved and ready to push.

---

## 7. Going back

| If it goes wrong at | Do this | What is lost |
|---|---|---|
| Steps 1 to 3 | Nothing to undo. | Nothing. |
| Step 4, one file fails | Nothing to undo for that file (one transaction). Fix the cause and run from that file, or roll back the files already applied in reverse order with `step1_apply.py rollback` (027, 028, 030 and 095 need `--unlock NNN`: they drop data a later file may have written). | Nothing, if no cadet used the site. |
| Step 4, after `047` | `047` moves answer keys; its rollback file does not put back keys once anything is written after it. **Restore only** (next row). | As below. |
| Step 4, data looks wrong | **Restore.** Dashboard, Backups, restore the daily backup noted in step 2, in place (its time must be after the freeze began; if not, the pg_dump of step 2 is the copy to restore from, with the restore order in section 8). The site on `main` was never switched, so it works again as it did. | Anything written after that backup: during the freeze, nothing. |
| Step 5 | As postgres: `DELETE FROM auth.users WHERE id IN (<first section of accounts-undo.txt>);` (the identities and staff rows go with them), then `DELETE FROM app.instructors WHERE id IN (<second section>);` (the logins stay). The `credential_events` rows stay: that log is append-only. | Nothing. |
| Step 6 | Not built as a tool. The copy only adds rows under the new courses and `spring-2027`; deleting the Spring offerings and the new courses removes them. Or restore (above) and run steps 4 and 5 again. | Nothing on Fall. |
| Step 7 | Revert the merge commit on `main` and push. **This alone does not help:** the database is v2 now and the old site does not work with it for cadets. Revert the site **and** restore the database together. | Everything written to the live project since step 2. |
| After cadets start Spring (2027-01-06) | There is no going back; fix forward. | |

---

## 8. The tools

| Tool | What it does | Writes? |
|---|---|---|
| `scripts/staging/rollover_backup.py` | `take`: from one exported snapshot, pg_dump of `app` and `public` (with owners and grants), the two auth tables (data), the two Storage tables (data); every Storage file; a manifest of counts in the snapshot and again after (must be equal). `check`: fails on an unstable backup, re-hashes the files, checks the Storage file count, lists the dumps, compares counts with a database. | Local files only |
| `scripts/staging/rollover_steps.py` | The ordered schema steps in one list; `print` turns it into the exact commands for a ref. | Nothing |
| `scripts/staging/step1_apply.py` | Applies the files (unchanged except: files are applied with LF line endings, and `--rehearsal-ref` names a dress-rehearsal project). | Yes, with `--commit` |
| `scripts/v2/backfill_paths.py` | The path backfill (gained `--rehearsal-ref`). | Yes, with `--commit` |
| `scripts/staging/rollover_accounts.py` | Staff logins by email (section 1). Dry run by default, one SERIALIZABLE transaction, inserts only, typed live ref. Never prints a password or hash. | Yes, with `--commit` |
| `scripts/staging/content_copy.py` | The one-way content copy (`V2-PAID-PROJECT-CUTOVER.md` section 6). Now also copies `study_files` and `tutor_bundles` of the copied lessons. | Yes, with `--commit` |
| `scripts/staging/rollover_rehearse.py` | The agent's end-to-end rehearsal, below. | Throwaway databases on the staging server |

### Restoring from the step 2 backup (last resort)

Use the dashboard's daily backup first. The pg_dump of step 2 is for when that backup is too old. The agent's
rehearsal restored it into an **empty** database; restoring over the live project means emptying `app`, `public`
and the logins first, which the agent writes out with you at the time, as its own gated step. The order:

1. Logins first, data only: `pg_restore --data-only --no-owner --no-acl -d <db> db_auth.dump`. The foreign keys
   from `app` to `auth.users` are made at the end of the next step, and fail if the logins are not there.
2. `pg_restore -d <db> db_app_public.dump`, with owners and grants. It needs the `prep_app_*` roles and Supabase's
   own roles to exist, and the connecting `postgres` to be a member of `prep_app_owner`. Only the error
   `schema "public" already exists` is expected.
3. Storage: `pg_restore --data-only -d <db> db_storage.dump` puts back the rows; the files under `storage/` go back
   through the Storage API. Uploading a file also makes its row, so do one or the other for each file, not both.
4. `rollover_backup.py check --counts-only` against the restored database: every count equal.

Not in the backup, and set again by hand after a restore: the Vault secret (the course AI key: type it again), the
Auth settings of the project, and Edge Function secrets.

### The agent's rehearsal, 2026-12-16: 42 passed, 0 failed

A throwaway database on the staging server, built to 022 like the live project (with `tutor_error_log` owned by `postgres`, as live), with an auth schema copied in shape
from staging's, a Vault stand-in, the invented Fall seed (245 rows, 16 grades) and one invented "live" login holding
the email of a real Spring director. Then, with the real tools:

- backup `take` and `check`; restored into a second throwaway database (logins first, then `app` with owners and grants): every table and
  count equal;
- every step of `rollover_steps.py`: all 58 files, the backfill (second run 0 rows), ledger at 80 rows;
- no Fall table lost a row, every grade's score columns unchanged; schema `app` equal to staging's but for the six
  functions above;
- accounts: a planted conflict (a cadet login with a staff email) refused and wrote nothing; then 1 match and 10 new
  committed with an undo file and an audit row for each, a second commit wrote nothing; the matched person kept the live password hash and global-admin flag; no
  copied login is a global admin;
- content from real staging (read only): 56 rows committed, every table read back, a second commit inserted 0; all 7
  Spring staff rows point at a login on the target, the matched director's at the live id;
- Fall data checked again: unchanged.

It found and fixed two faults before passing: a restore must load the logins before `app` (or the foreign keys to
`auth.users` are not made), and `step1_apply.py` put Windows line endings into 140 function bodies.

**Not shown by it:** real Supabase Vault (only the dress rehearsal has it); the REST API, the Edge Functions and the
site against the new schema on the live project (step 8); the time the day takes at live size (the dress rehearsal
times it); a Storage file copy (staging has none).
