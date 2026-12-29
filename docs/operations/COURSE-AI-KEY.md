# Course AI key, the department AI key, and the server-held tutor

*Written 2026-12-09, updated 2026-12-18. 095 to 099 are applied on production, which went to v2 on 2026-12-17. §4, §5 and §8
describe the work on the staging project (`wkibeptktbnaddfynrwr`), where two paid test runs were done. The department key
(§3d, migration 100) is written and proved on a throwaway database; it is applied on no project yet.*

**Who this is for:** the course director or an operator who runs the staging tools. **The question it answers:** how
does a course pay for its own Gemini tutor, so a cadet needs no key of their own, and how is that tested?

> Where this file and [`CORE.md`](../../.ai/instructions/CORE.md) disagree, CORE.md wins. How this tutor differs
> from the other tutor builds is in [`TUTOR-BEHAVIOR-PARITY.md`](TUTOR-BEHAVIOR-PARITY.md) §9.

---

## 1. What it is, in one paragraph

A course keeps **one Gemini API key** in Supabase Vault (an encrypted store inside the database). No browser, no
response and no log ever holds it. A tutor page made with `to_gemini.py --transport course-key` asks the edge function
`gemini-course-proxy` for each tutor turn, with the cadet's own PREP sign-in. The function checks that the caller is
an enrolled cadet or a staff member of an offering that delivers that lesson, reads the key on the server, calls
Gemini, writes the cost to `app.course_ai_usage`, and refuses once a spending cap is reached. The finished report goes
to the same frozen submit page as every other tutor. The database then saves the report and payload the **server**
parsed, not the copy in the page's URL, so a cadet who edits the URL changes nothing (§3a).

## 2. The parts

| Part | File | What it does |
|---|---|---|
| Storage and rules | `supabase/migrations/app/095_course_ai_key.sql`, then `096_course_ai_vault_put_no_lock.sql` (rollbacks in `rollback/`) | Tables `course_ai_keys`, `course_ai_key_events`, `tutor_bundles`, `tutor_caches`, `tutor_sessions`, `course_ai_usage`, four grading-rule columns on `course_offering_settings`, and the functions below. **Run as `postgres`.** The three functions that touch Vault are owned by `postgres`. They find a key by its Vault name (`prep-course-ai-key-<offering uuid>`) and touch nothing in schema `app`, because the owner of a schema may swap any object in it. Everything else is `prep_app_owner`'s. `prep_app_owner` has no Vault rights. Deleting a key row (also by a cascade from its offering) deletes its Vault secret. **096** removes a row lock from the key save: on Supabase, `postgres` may read and delete Vault rows but not lock them, so the first save failed with "permission denied for table secrets". Vault's unique secret names make the lock unnecessary |
| Set, replace, remove the key | `set_course_ai_key`, `remove_course_ai_key` | A director of that offering, or a global admin. The key is never returned; only its last 4 characters are kept in the table |
| Caps | `set_course_ai_caps` | Directors and global admins. Per person per month, per offering per month, per offering per day (the day cap may be empty) |
| Status | `course_ai_key_status` | Any staff member of the offering: is a key there, its last 4, the caps, the spend so far, the grading rule |
| The department key | `supabase/migrations/app/100_department_ai_key.sql`, `site/faculty/department-ai-key.html`, `site/js/department-ai-key.js` | One key the department pays for, and the list of classes that may use it (§3d). **Run 100 as `postgres`** |
| Grading rule | `set_tutor_grading`, on the same tab | Directors and global admins. Four class values (§3a). Also sets the total of the class's server-held tutor assignments that have no grade yet |
| The server's report | trigger `submission_activities_tutor_server_report` | For a slug in `tutor_bundles`, the saved report is the one in `tutor_sessions`, whatever the URL carried |
| The key box | `site/js/faculty-ai-key.js`, on **Course Admin → AI key** (`site/faculty/admin.html`) | Write-only. A text box masked with dots and marked so browsers and password managers do not fill it (a password-type box filled itself with a saved password). It is cleared after Save. Shows the last 4 only |
| The function | `supabase/functions/gemini-course-proxy/` (`index.ts`, `handler.js`, `tutor.js`) | Routes `/status`, `/start`, `/turn`. Holds the conversation on the server, one open session per person and lesson. Staff and global admins of the offering may use it too |
| The lesson behind a slug | `app.tutor_bundles`, filled from the Assignments page (`put_tutor_bundle`, next row) or by `scripts/staging/upload_tutor_bundle.py` | The tutor rules and the lesson text. Readable by the service role only, because this repository is public. Never committed |
| Store a lesson | `supabase/migrations/app/097_put_tutor_bundle.sql`, `site/js/tutor-lesson.js`, `site/js/tutor-setup-file.js` | A director drops a lesson file (`docs/contracts/TUTOR-SETUP-FILE.md`, version 2) on **Assignments** and saves. Only a director of that course (or a global admin) may; the database repeats the upload script's checks, and asks before a new lesson ends open conversations. Run as `prep_app_owner`. Applied on staging 2026-12-11. On a database without 097, the page saves the assignment and says the database has not been upgraded |
| The page | `scripts/artifacts/course_key_page.py` (through `to_gemini.py --transport course-key`, `--course-label` for the header), `site/js/course-tutor.js`, `site/css/course-tutor.css` | `site/gemini-course/<course>/<slug>.html` for one lesson, or the shared page `site/gemini-course/lesson/tutor.html?slug=<tutor id>` that every lesson stored from the Assignments page uses (`course_key_page.py --shared`). Graded mode only. No key box. It looks like every other iPREP tutor: PART 1 of `course-tutor.css` is the builder's theme, copied unchanged |
| The launch button | `site/js/tutor-launch.js`, used by `site/js/student-lessons.js` and `site/student/lessons.html` | Decides, in one place, which tutor a lesson's button opens. A lesson whose address is a `/gemini-course/` page gets one **PREP tutor** button, never a Claude or cadet-key Gemini button, and the page opens from the site the cadet is signed in to |
| Deploy | `scripts/staging/deploy_functions.py --only gemini-course-proxy` | Opt-in: a plain run of that tool never deploys this function |
| Test class | `scripts/staging/seed_socratic_test.py` | The "Socratic test" class, its tester logins, and the isolation check |

**Nobody can read the key back.** No role may SELECT it. Only `course_ai_key_value()` returns it, and only the service
role (the edge function) may call that. Replacing a key marks the course's cached prompts dead, so the next call
builds new ones under the new key.

## 3. Caps — the decision the course director makes

The defaults written by the migration are **$1.00 per person per month**, **$30.00 per offering per month** and
**$5.00 per offering per day**. Months and days are UTC. A call is refused **before** it is sent when the person's or
the offering's spend has reached its cap. The cost of each call is an **estimate** from published prices (the model's
price per million tokens; prices double from 2027-01-01 in the table in `tutor.js`). The prompt cache costs storage
time; that is charged to the offering, not to the person.

At about 5 to 10 cents per lesson, $1 is roughly 10 to 20 lessons a month for one person, and $30 is roughly 300 to
600 lessons a month for the class. A director changes the caps on the AI key tab.

A call that times out may still be billed by Google, so it is counted at 2 cents, also when it was retried. A call
that answers with no token counts is counted at 2 cents or more. If a usage row cannot be written, the turn stops (the
cadet sends it again): a call that is not counted would slip past the caps.

**Caps are checked before a call, not reserved.** Two cadets who pass the check at the same moment both make their
call, so a cap can be passed by about one turn per cadet. From the 30th tutor turn on, a cap no longer stops the
conversation, so a cadet who crosses it near the end still gets the report: at most 10 more turns, about 10 cents.

## 3a. Grading — the second decision the course director makes

The tutor's report carries two levels, each 0 to 5: **reading** (how well the cadet worked with the reading) and
**conversation** (how well they worked in the conversation). The class has four values, set on the AI key tab:
reading points, reading floor, conversation points, conversation floor. Each part is all or nothing:

> points = (reading level ≥ reading floor ? reading points : 0) + (conversation level ≥ conversation floor ? conversation points : 0)

The assignment is worth reading points + conversation points. Saving the rule sets that total on the class's
server-held tutor assignments that have no grade yet; one that already has grades keeps its total, and the tab says
how many it left alone. A reading reflection the tutor marks as not meaningful holds the reading level at 2 or below,
as it does for the one effort level.

- **Defaults, confirmed by the course director on 2026-12-09:** 1 point with floor 3 for each part (2 points in all).
  The tab shows these values for a class with no rule; nothing is set for a class until a director saves.
  `seed_socratic_test.py` sets them on the test class once 095 is applied.
- **No rule:** the report is graded on its one effort level, the same as every other tutor (3 to 5 the assignment, 1
  or 2 one point, 0 nothing). No grade given before the rule changes.
- **Not built:** a different rule per assignment. The rule is a class setting.

**Where the points come from.** `app.grades_points_from_effort()` computes them, from the payload the server parsed.
The trigger on `submission_activities` puts that payload in place of the URL copy before the grade is written, so the
four values, not the cadet's browser, decide the points. With no reported session for that cadet, the effort fields
are removed and nothing is graded. The trigger runs on every insert and every update of such a row, so a row moved
to the tutor activity later is caught too, and a staff edit of its content is replaced by the server's copy. The
pages show the stored points (`displayPoints` in `site/js/schema.js`); the submit page shows the two levels and no
estimate.

**A rule change does not move a grade already given.** A grade keeps its points when it is updated without a change
to its effort, its payload or its total (publishing, finalizing). The new rule applies to grades given after it.

**The grade is the tutor's judgement of a conversation the cadet wrote.** A cadet can try to talk the model into a
higher level. That is the same trust as the one effort level of every other tutor; an instructor can reopen a grade.

## 3b. How a conversation ends

- The tutor wraps up near the end of the lesson and writes the report. The page then offers **Submit report →**.
- **The hard stop:** the 40th tutor reply, or the reply after 60 minutes of working time, is shown, and the
  conversation closes without a report. Working time counts each gap between turns up to 15 minutes, so a cadet who
  comes back the next day is not stopped on their first turn.
- **A lesson may stop earlier.** A bundle may set `hard_cap_tutor_turns` and `hard_cap_wall_min` in its `close_rule`.
  The server uses the lower of each and 40 or 60, never a higher one. The report-now note also goes out at the lower
  minute limit. The upload script refuses any of the five `close_rule` numbers that is present but not a positive whole
  number, and a hard stop at or before the wrap-up or report-now point (the cadet would be cut off before being asked
  for the report).
- **A new try** is offered only when a try ended with nothing to grade (the hard stop, or a report with no valid data
  after one repair). A cadet gets 3 tries per lesson. A try that produced a gradable report is shown again, never
  replaced. Staff may always start over; starting over closes their open conversation (not when a cap would then
  refuse the new one).
- **The lesson changed:** if a new bundle is uploaded while a conversation is open, that conversation closes on its
  next turn or start, and the cadet is offered a new try. That closed try does not count as one of the 3.

## 3c. The report the cadet and instructor read

A bundle may end the conversation with the report marker line and the payload only, with no report text between them.
This saves the tutor's output tokens, which cost the most. The server then writes the report from the payload, with no
AI call (`summaryReport` in `tutor.js`), and stores it as the report like any other. So the report viewer, Export for
analysis, the student page and the tutor page show it unchanged, and an older report keeps the text it was saved with.
A bundle that still writes report text keeps its own text.

The written report shows the summary; the readiness flag (Green, Yellow or Red) with its specifics; the scores (effort,
and reading and conversation effort when the payload has them, each with its reason); each objective, with an
Evidence column when any objective has evidence; the misconceptions with their evidence; the open questions for the
instructor ("None." when the list is empty); the strengths; what to review; and two answers quoted word for word: the
reading reflection and the integrity answer. The fields `integrity_answer.text`, `open_questions`, `readiness` and
`objectives[].evidence` are additive (schema stays 1); the bundle lists them in `payload_added_fields`. The readiness
flag is shown to the cadet, as the tutor-written report always did. The report leaves out the
triage fields (`honor.status`, `honor.note`, `flags`): the cadet reads this report too, and the lesson report already
shows those to the instructor. If the payload is still unreadable (after the one repair, or when no time was left for
it), the report says so in one line, and the cadet may start a new try if tries are left (§3b). A line with no value
falls back to "No reflection was recorded." or "No answer was recorded.", and "Your own rating" shows only when the
payload has one. This report is shorter than the tutor-written report the frozen data contract describes (§4), and
`integrity_answer` is not in its §5 tables: both are additive, course-key only.

## 3d. The department key, and which classes may use it

Added 2026-12-18 (migration 100), at the course director's request. There is **one** department key, in Vault under the name
`prep-department-ai-key`, beside the course keys. It does not replace them.

| Who | Where | What they can do |
|---|---|---|
| Site administrator | your name → **Department AI key** | Set, replace or remove the key. Set its limit per month over all classes. Allow a class, set that class's limits, take it off the list |
| Director of a listed class | **Course Admin → AI key** | Choose **Department key** or **This course's own key**. The limits on the department key are shown, not changed, here |
| Director of any other class | the same tab | Only the course's own key, as before. The tab says nothing about a department key |

- **Allowing a class does not switch it.** It keeps the key it has until its director chooses. Pasting a course key on the tab
  also chooses the course key.
- **Two budgets.** `course_ai_usage.key_source` says which key paid for each call. What the department paid never counts
  against a course's own caps, or the other way round. On the department key four limits apply: per person, per class per
  month, per class per day (the caps of §3, set by an administrator), and the department's month over all classes. The
  defaults are $1, $30, $5 and $100.
- **No silent change of payer.** If the department key is removed, a class that chose it has no tutor until an administrator
  sets a key or its director chooses the course's own. It never falls back to the course's key by itself.
- **Taking a class off the list** puts it back on its own key if it has one; if not, its tutor stops. The page says which
  before it asks.
- Every change is in `department_ai_key_events`, which administrators can read. No table holds a key.

**Putting it on a project, in this order:** apply 100 as `postgres`; deploy `gemini-course-proxy`; publish the site; then set the
key and allow classes. The function works with the database before or after 100. The older function does not know the
department key, so no class may be allowed before the new one is deployed.

## 3e. The iPREP lesson summary spends the same key

Added 2026-12-29 (migration 102). The `aggregate-lesson` function writes each iPREP lesson's rollup summary with the
key the class uses (§3d decides which). Each call is a `course_ai_usage` row with kind `aggregate`, `charged_to`
`offering`, no person, so it counts against the offering's month and day caps (and the department's month, on the
department key) and never against a cadet's. Before the run, and again before each call, it checks those caps
(counting what the run has spent) and stops if one is reached. A call that times out or drops is recorded with an
estimate (`http_status` 0, the prompt at four characters a token, 2,000 tokens out), because Google may still bill it.
Two lessons summarized at the same moment can each pass the check, so a cap can be passed by up to one run's cost.
A lesson is one call per instructor plus one for the whole course, a few cents on Gemini Flash. **Deploy it with
`--only aggregate-lesson`; a plain deploy never sends it**, the same rule as `gemini-course-proxy`.

## 4. Running it on staging, in order

Each step marked **ASK** changes staging or spends money. Do it only after the course director (or the operator
running the staging work) says yes for that step. Run every command with the hub launcher named in your local setup,
so `STAGING_DB_URL` and the deploy token are in the command's environment and nowhere else.

1. **ASK — apply migrations 095 and 096** as `postgres`, after a pre-migration content snapshot (`content_snapshot.py --kind
   pre-migration`, then `step1_apply.py --content-snapshot`), and record it with `migration_ledger.py`. Then
   generate `site/js/db-schema.js` again (`scripts/app/gen_db_schema.py`) and commit it: the schema check in
   `tests/app-schema/test-db-schema.mjs` fails until the six new tables are in that file.
2. **ASK — deploy the function:** `scripts/staging/deploy_functions.py --expect-ref wkibeptktbnaddfynrwr --only
   gemini-course-proxy --commit`, then the same with `--verify`.
3. **Upload the lesson bundle** (no account, no spend): `scripts/staging/upload_tutor_bundle.py --expect-ref
   wkibeptktbnaddfynrwr --slug socratic-test-coulomb-fb2da648 --bundle <path to the bundle JSON> --commit`.
4. **ASK — make the test class and logins:** `scripts/staging/seed_socratic_test.py --expect-ref
   wkibeptktbnaddfynrwr --beside-real` (a dry run first), then the same with `--commit --password-file <a new file
   outside the repository>`. The dry run already runs the isolation check: each tester signs in (simulated) and must
   see nothing beyond what every signed-in account sees, except the test class and their own student row. Run
   `--check` again after the commit and after 095 is applied.
5. **The operator pastes the key.** A global admin opens Course Admin for *Socratic tutor test*, the **AI key** tab,
   pastes the key and saves. Nobody else types it, and no tool moves it. On the same tab, save the grading rule
   (§3a) before the paid run, so the run is graded in two parts.
6. **ASK — one paid run.** One tester completes one graded lesson and submits it.
7. **Check:** the report is in `submission_activities` with `content.transport = 'gemini-course'`, and its content
   equals the `payload` of that tester's `tutor_sessions` row; the grade's points follow §3a; the outsider login is
   refused on the tutor page; `course_ai_usage` has rows for the run.

The tester page is
`https://dfpm-physics.github.io/iPREP-staging/site/gemini-course/socratic-test/socratic-test-coulomb-fb2da648.html`,
once the staging site is published with these files.

## 5. Tester instructions (send these with a login)

1. Open `https://dfpm-physics.github.io/iPREP-staging/site/` and sign in with the email and password you were given.
   This is a test site. Use no real name and no real personal information in the conversation.
2. Open the lesson link you were given, in the same browser, or open the lesson in PREP and press **PREP tutor**.
   Press **Start Preflight →**. To the first question you may press **Yes** or **No**, or type.
3. Talk with the tutor until it writes a report. Answer in your own words. It asks questions; it does not give a
   lecture. A long answer, such as the report, can take 20 seconds.
4. When the tutor writes the report, press **Submit report →** at the bottom. The next page shows the report. Press
   **Submit this report**.
5. If a turn fails, press **Retry** in the red bar. Nothing is lost. If you close the page, open the link again and press
   **Continue my conversation**. If the page says the report cannot be graded, press **Start a new try**.
6. Tell the person who gave you the login what was confusing, slow or wrong.

## 6. Setting up a lesson from the Assignments page

1. Make the lesson file in the lesson builder.
2. On **Assignments**, add or edit an assignment and choose **iPREP** (or **Both**). Drop the file in the box.
   PREP makes the tutor's id and its link.
3. Save. PREP saves the assignment, then stores the lesson, then publishes it if **Published** is ticked.
4. The class needs an AI key (§2). The form warns when there is none.

To change a lesson, drop its new file on the same assignment. The reports stay. If people have conversations open on the
old lesson, Save asks first: the new lesson ends them.

What that rests on:

- **The key, the caps and the grading rule per offering**, with a UI (the AI key tab) and RPCs that already check
  director rights. A per-assignment grading rule would be a new column or table beside the class rule, read first by
  `grades_points_from_effort()`.
- **No page per lesson.** The page is a thin shell over `course-tutor.js`, which takes the tutor id from the address and
  the title from the assignment. The lesson lives in `app.tutor_bundles`, keyed by the activity slug.
- **A lesson is made outside this repository**, by the lesson builder. Its file is checked in the browser, then in the
  database. Its study file, when it has one, is stored with it (`put_study_file`, migration 098), and a cadet can
  download it only after submitting (`get_study_file`). 098 is applied on staging (2026-12-11), not on production.
- **A lesson is refused** for a tutor whose link is not a PREP tutor page, and a first lesson is refused for a tutor
  cadets have already worked on: a row in `tutor_bundles` makes the server's report the only gradable one (the trigger
  in §2), which would stop such a tutor from being graded.

## 7. Carrying it to the new project at cutover

The rollover is now in place, on the live project (`V2-ROLLOVER-IN-PLACE.md`, 2026-12-16). 095, 096 and 100 go across
with the other migrations, run as `postgres`. The **key does not**: Vault secrets stay in the project they were written
in. `content_copy.py` copies `tutor_bundles` for the copied lessons (since 2026-12-16), and `course_offering_settings`,
so a class's grading rule goes across with its class. It copies no other 095 table. After the rollover a director
pastes the key again. The "Socratic test" class is
under a term that is not on `real_terms.json`, so it is never copied.

## 8. Not verified yet

**Done on staging (2026-12-09 and 2026-12-10).** 095 and 096 are applied and in the migration ledger; the function
is deployed; a key is saved on the test class; the outsider login is refused. Two paid runs were graded through the
two-part rule: the first gave reading 3 and conversation 5 (2.00 of 2.00), the stored report and payload equal the
server's session copy, and `content.transport` is `gemini-course`. Each run wrote one cache-create row and one row per
turn. Our estimate was $0.096 for the first run and $0.108 for the second (about $0.03 of each is the cache, shared by
the class for an hour). The prompt cache did its job: over 90% of the prompt tokens were read from it.

**Still not verified:**

- The department key (§3d) is proved on a throwaway database with a stand-in for Vault
  (`scripts/staging/test_department_ai_key_scratch.py`), offline (`test-department-ai-key.mjs`, `test-gemini-course-proxy.mjs`), and in a
  local browser against a fake database. No signed-in person has used it, and no paid call has been made with it.
- The cache-error retry is proved only against fakes (`tests/app-schema/test-gemini-course-proxy.mjs`).
- Google's bill against our estimate. On 2026-12-10 the billing page rose by $0.47 over the afternoon. Our two rows
  for that day came to $0.11. The rest matches, by time and size, the bundle author's own live tests on the same
  account (an estimated $0.50, run outside PREP, so not in `course_ai_usage`). This is not proved: the two keys were
  not shown to bill to the same Google project, and the bill was still settling.
- The report written from the payload (§3c) is proved against fakes only. No paid run has used a bundle that sends no
  report text yet.
- The grading rule is checked offline only (`tests/app-schema/test-schema.mjs`, `supabase/admin/tutor_rule_test.py`),
  against the copies, not against the trigger.
- Two copies of the rule are not fed it yet: no caller passes the rule to `summarizeReports` (`faculty-rollup.js`) or
  to `lesson_aggregate.summarize`, so their estimate for an ungraded report uses the 019 curve. Graded rows show the
  stored points, so this changes only an estimate. `supabase/admin/grade_interactive.py` also uses the 019 curve; the
  trigger overrides what it writes, but its dry run shows 019 numbers for a class with a rule.
- The new look, the Yes / No buttons and the instant clear of the answer box are checked in a local browser against
  a fake server only. The operator's second run used the look but not the buttons.
- The `PREP tutor` button on the lessons page and the top-bar fix are checked offline and in a local browser, not on
  the published staging site, which still has the older lessons page until it is published.
- Prices are estimates. Compare `course_ai_usage` with the Google billing page after the first real run.
