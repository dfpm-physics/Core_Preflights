PREP stores course data in four layers. The top two exist so that content can outlive the semester
it was written for: a preflight is defined once and scheduled many times, rather than copied.

The diagram shows the tables in those four layers. Blue marks the four that carry the spine of the
system — an assignment is defined, scheduled, worked, and graded. Two later additions to delivery,
`review_signoffs` and `ei_sessions`, are described below but not drawn.

Four tables sit outside the layers because they describe the *system* rather than the coursework:
`grade_events` and `analysis_runs` are audit trails, `user_preferences` holds one row of view
settings per person, and `feedback` collects what people type into the in-app feedback box. All four
are covered further down; none of them can affect a grade.

<svg class="schema-fig" viewBox="0 0 900 480" role="img" aria-label="The four layers of the PREP data model and the tables in each">

  <rect class="sf-band" x="104" y="12"  width="784" height="92"/>
  <rect class="sf-band-edge" x="104" y="12"  width="784" height="92"/>
  <text class="sf-band-label" x="96" y="46"  text-anchor="end">CATALOGUE</text>
  <text class="sf-band-note"  x="96" y="60"  text-anchor="end">no semester</text>
  <text class="sf-band-note"  x="96" y="72"  text-anchor="end">reusable</text>

  <rect class="sf-band" x="104" y="116" width="784" height="160"/>
  <rect class="sf-band-edge" x="104" y="116" width="784" height="160"/>
  <text class="sf-band-label" x="96" y="190" text-anchor="end">DELIVERY</text>
  <text class="sf-band-note"  x="96" y="204" text-anchor="end">one semester</text>

  <rect class="sf-band" x="104" y="288" width="784" height="92"/>
  <rect class="sf-band-edge" x="104" y="288" width="784" height="92"/>
  <text class="sf-band-label" x="96" y="326" text-anchor="end">WORK</text>
  <text class="sf-band-note"  x="96" y="340" text-anchor="end">per student</text>

  <rect class="sf-band" x="104" y="392" width="784" height="76"/>
  <rect class="sf-band-edge" x="104" y="392" width="784" height="76"/>
  <text class="sf-band-label" x="96" y="428" text-anchor="end">ANALYSIS</text>

  <rect class="sf-box" x="116" y="30" width="140" height="30" rx="6"/>
  <text class="sf-t" x="186" y="49" text-anchor="middle">courses</text>
  <rect class="sf-box" x="268" y="30" width="140" height="30" rx="6"/>
  <text class="sf-t" x="338" y="49" text-anchor="middle">terms</text>
  <rect class="sf-box" x="420" y="30" width="152" height="30" rx="6"/>
  <text class="sf-t" x="496" y="49" text-anchor="middle">assignment_kinds</text>
  <rect class="sf-box-key" x="584" y="30" width="140" height="30" rx="6"/>
  <text class="sf-t sf-t-key" x="654" y="49" text-anchor="middle">assignments</text>
  <rect class="sf-box" x="736" y="30" width="140" height="30" rx="6"/>
  <text class="sf-t" x="806" y="49" text-anchor="middle">activities</text>
  <text class="sf-cap" x="806" y="76" text-anchor="middle">what is inside</text>
  <text class="sf-cap" x="654" y="76" text-anchor="middle">the container</text>

  <rect class="sf-box" x="114" y="132" width="178" height="30" rx="6"/>
  <text class="sf-t" x="203" y="151" text-anchor="middle">course_offerings</text>
  <rect class="sf-box" x="308" y="132" width="178" height="30" rx="6"/>
  <text class="sf-t" x="397" y="151" text-anchor="middle">sections</text>
  <rect class="sf-box" x="502" y="132" width="178" height="30" rx="6"/>
  <text class="sf-t" x="591" y="151" text-anchor="middle">students</text>
  <rect class="sf-box" x="696" y="132" width="178" height="30" rx="6"/>
  <text class="sf-t" x="785" y="151" text-anchor="middle">enrollments</text>

  <rect class="sf-box" x="114" y="176" width="178" height="30" rx="6"/>
  <text class="sf-t" x="203" y="195" text-anchor="middle">instructors</text>
  <rect class="sf-box" x="308" y="176" width="178" height="30" rx="6"/>
  <text class="sf-t" x="397" y="195" text-anchor="middle">staff_assignments</text>
  <rect class="sf-box-key" x="502" y="176" width="178" height="30" rx="6"/>
  <text class="sf-t sf-t-key" x="591" y="195" text-anchor="middle">assignment_offerings</text>
  <rect class="sf-box" x="696" y="176" width="178" height="30" rx="6"/>
  <text class="sf-t" x="785" y="195" text-anchor="middle">offering_activities</text>

  <rect class="sf-box" x="114" y="220" width="178" height="30" rx="6"/>
  <text class="sf-t" x="203" y="239" text-anchor="middle">assignment_due_dates</text>
  <rect class="sf-box" x="308" y="220" width="178" height="30" rx="6"/>
  <text class="sf-t" x="397" y="239" text-anchor="middle">extensions</text>
  <text class="sf-cap" x="502" y="239">deadline: extension, section, day schedule, then the offering</text>
  <text class="sf-cap" x="591" y="266" text-anchor="middle">scheduled into one semester</text>
  <text class="sf-cap" x="785" y="266" text-anchor="middle">graded or practice</text>

  <rect class="sf-box-key" x="114" y="306" width="178" height="30" rx="6"/>
  <text class="sf-t sf-t-key" x="203" y="325" text-anchor="middle">submissions</text>
  <rect class="sf-box" x="308" y="306" width="178" height="30" rx="6"/>
  <text class="sf-t" x="397" y="325" text-anchor="middle">submission_activities</text>
  <rect class="sf-box-key" x="502" y="306" width="178" height="30" rx="6"/>
  <text class="sf-t sf-t-key" x="591" y="325" text-anchor="middle">grades</text>
  <rect class="sf-box" x="696" y="306" width="178" height="30" rx="6"/>
  <text class="sf-t" x="785" y="325" text-anchor="middle">grade_events</text>
  <text class="sf-cap" x="203" y="352" text-anchor="middle">the choice and the lock</text>
  <text class="sf-cap" x="591" y="352" text-anchor="middle">exactly one per student</text>

  <rect class="sf-box" x="114" y="410" width="178" height="30" rx="6"/>
  <text class="sf-t" x="203" y="429" text-anchor="middle">analysis_reports</text>
  <text class="sf-cap" x="308" y="429">AI cohort summaries, scoped to an assignment, a section, or the whole course</text>

  <path class="sf-link" d="M654 60 L654 118 L591 118 L591 170"/>
  <polygon class="sf-arrow" points="591,176 587,168 595,168"/>
  <path class="sf-link" d="M591 206 L591 300"/>
  <polygon class="sf-arrow" points="591,306 587,298 595,298"/>
  <path class="sf-link" d="M292 321 L496 321"/>
  <polygon class="sf-arrow" points="502,321 494,317 494,325"/>
</svg>

Read the dashed arrows as the life of one piece of work: an **assignment** is scheduled as an
**assignment offering**, a student's **submission** records what they did, and a **grade** records
what it was worth.

## Why the top two layers are separate

The catalogue holds no dates and no points. That is the entire trick. Because a preflight carries no
deadline, the same one can be scheduled in Fall 2026 and again in Spring 2027 without being copied,
and both semesters stay joinable for comparison. Everything that changes semester to semester —
deadlines, points, who teaches, who is enrolled, which activity carries credit — lives in delivery.

The practical consequence: editing a question in the catalogue changes it everywhere it has not yet
been frozen. Editing a due date changes one semester.

## Catalogue

Reusable definitions, independent of any semester:

| Table | Holds |
|---|---|
| `courses` | The subject — code (`phys-215`), title, department, and the days of the week it meets (`meeting_days`, M and T unless set otherwise) |
| `terms` | Fall 2026 — instruction dates, finals window, and when grades are due |
| `assignment_kinds` | The list of work types: preflight, homework, case study, project, group project, quiz, exam, lab. A new type is a new row, not code |
| `assignments` | **The container.** One piece of work: kind, slug, title, objectives |
| `activities` | **What is inside it.** A written question set, an interactive lesson, or both |

### assignments

| Field | Holds |
|---|---|
| `course_id` | Owning course. Empty means shared across courses |
| `kind_id` | One of the `assignment_kinds` ids, such as `preflight`, `homework` or `project` |
| `slug` | Short name, unique per course — `preflight-02`. Two courses may both use it |
| `title`, `description` | What faculty and students see |
| `objectives` | The shared list of learning objectives both activities report against |
| `is_archived` | Marks an assignment retired without deleting its history. Nothing reads it since the library picker was removed (July 2026) — it is a flag kept for the record, not a control |

An assignment carries **no due date, no points, and no grading policy**. Those are all per-semester.

### activities

| Field | Holds |
|---|---|
| `assignment_id` | The container this belongs to |
| `modality` | `written` or `interactive` |
| `slug` | The permanent public name. **The interactive lesson posts its report to this** |
| `title` | Label shown to students |
| `content` | The questions, or the artifact link. Shape depends on modality |
| `position` | Display order |

For a written activity, `content` holds the question list — each with its text, type, points, the
objective it maps to, and the expected response used for grading. For an interactive activity it
holds the artifact link.

A written activity's `content` may also carry **`access`**, which is how the questions are
*offered* rather than whether they are graded:

| `access` | What a student sees |
|---|---|
| absent, or `open` | The default. On a choice assignment, both paths side by side, pick either |
| `by_permission` | The interactive lesson is presented as the assignment, with the questions offered underneath it and a note that they need their instructor's permission to use them |

`by_permission` is **presentational only** — the questions still need `grading_role = 'graded'` to
earn anything, and nothing in the software enforces the permission. Set it from the assignment
editor's *Only with instructor permission* box, which appears under Free-Response when the allowed
mode is *Choice*. Any value the system does not recognise is treated as `open`, deliberately: this
setting can only ever take a route away from a student, so a mistake fails toward offering it.

**Rebuilding an interactive lesson means updating that link, not creating a second activity.** The
slug stays as it is, so already-deployed lessons keep working and slugs never proliferate.

## Delivery

One semester's run, and the people in it:

| Table | Holds |
|---|---|
| `course_offerings` | A course in a term — "Physics 215, Fall 2026" |
| `sections` | Section code, meeting days, period. Unique per offering, so `M1A` may repeat |
| `students` | Cadet ID, name, and the link to their sign-in account |
| `enrollments` | A student's place in one section. A student may hold several |
| `instructors` | Faculty accounts and the system-administrator flag |
| `staff_assignments` | Who works on which offering or section, and in what role |
| `assignment_offerings` | An assignment scheduled into one semester |
| `offering_activities` | Which activities are live this semester, and which carries credit |
| `assignment_due_dates` | Per-section deadline overrides |
| `extensions` | Per-student deadline overrides, attached to their enrollment |
| `review_signoffs` | One instructor attestation per section per assignment: "I have reviewed this". **Retired 2026-07-27** — the table still exists and its rows are intact, but nothing reads or writes it |
| `ei_sessions` | A log of extra instruction — one row per student per sitting |

### Which deadline applies

Four sources, highest first: a student's **extension**, then their section's entry in
**assignment_due_dates**, then the assignment's **per-meeting-day schedule** (`due_by_day` on the
offering, matched against the section's meeting days), then the offering's own `due_at`. An
assignment with none of them has no deadline.

The day schedule is what makes a section correct **without** a row of its own: a section added
after the term was scheduled has no `assignment_due_dates` entry, and before this level existed it
fell straight to `due_at` — which is the *earliest* per-day date, so a T-day section was silently
due on the M-day deadline. An explicit per-section row still wins, which is what keeps
`assignment_due_dates` meaningful: it is a deliberate override, not the normal path.

**An empty `due_by_day` is a real answer, not a blank.** `{}` means "`due_at` applies to
everyone", so an offering that was never saved in the Assignments editor puts every section on the
M-day date and looks correct on every M-day section. See
[Course structure](help.html?doc=course-structure) for how to check a term.

A **revoked** extension does not count as an extension — the row survives revocation so it still
appears on the director's extensions report, but the deadline reverts to the section's.

### extensions

| Field | Holds |
|---|---|
| `extended_due_at` | The replacement deadline. Not an offset — it replaces the computed one outright |
| `reason` | Why it was granted. **Required**, and shown to the director alongside a per-instructor count |
| `granted_by` | The instructor who granted it |
| `revoked_at` / `revoked_by` / `revoked_reason` | Set together when a director revokes it, or all empty |

### review_signoffs — retired 2026-07-27

Recorded that an instructor had read the proposed grades and comments for one section of one
assignment and made their changes. **This was never the same as finalizing** — finalizing publishes
to students, a sign-off published nothing. One row per section per assignment.

**Nothing reads or writes it any more.** It assumed two people: an instructor who reviews and a
director who then publishes. There is no second person — the instructor publishes their own
sections — so the attestation was a note to oneself sitting beside the button that actually
releases the grades, and the faculty beta asked for it to go.

The table and its rows are untouched. Schema changes on `app` are a coordinated, human-unsealed
operation, and dropping it would also discard the record of who reviewed what while it was live.
Read it directly if you need that history.

### ei_sessions

One row per student per sitting of extra instruction. Attached to the **enrollment**, exactly as
grades and extensions are, so a session belongs to a student's place in a section in one semester —
a cadet repeating the course does not inherit the previous term's log.

| Field | Holds |
|---|---|
| `enrollment_id` | Which student, in which section, in which semester. Deleting the enrollment deletes its sessions with it |
| `instructor_id` | Who held it. Left empty rather than deleted if that instructor's record is removed, so the record that the session happened survives them |
| `started_at` | When the session began. **No default** — see below |
| `duration_minutes` | How long it ran. Defaults to 30, and must be between 1 and 480 |
| `notes` | Free text, up to 4000 characters. Optional |
| `batch_id` | Groups every row written by one bulk log. Empty for a single session |

**Extra instruction is repeatable, so there is no one-per-student rule here.** The same cadet may
come twice in a week, or twice in a day, and each visit is its own row. Nothing merges them, and
logging a second session never overwrites the first.

**`started_at` deliberately has no default.** The ordinary case is logging a session after it
happened, and a database default would record the moment somebody typed it as the moment it took
place. The page prefills the current time instead — a prefill that is visible and editable, which a
default is not.

**A bulk log shares one `batch_id`.** Six cadets who stayed behind after one class are a single
event: the shared value makes that sitting countable and correctable as a unit rather than as six
unrelated rows. It is empty for a single session, and it points at nothing — it is a grouping label,
not a record of its own.

**Staff of the section can read and write these; students cannot see their own.** That absence is
the point, not an omission — unlike an extension, which the student it belongs to can see. It is
what makes `notes` safe to use for a candid read of how a cadet is doing. Opening this to students
later would be a safe change; it starts closed because closing it again, after cadets had already
read what was written about them, would not be.

`instructor_id` is not forced to be whoever typed the entry, unlike a review sign-off or an unlock.
A director logging a session on a colleague's behalf is a real case, and an EI row confers nothing
and costs the student nothing — so the legitimate case wins.

### assignment_offerings

| Field | Holds |
|---|---|
| `course_offering_id` | Which semester of which course |
| `assignment_id` | Which library assignment is being run |
| `points_possible` | What it is worth this semester |
| `grading_mode` | Vestigial since 2026-07-23 — see below. Always `points`; the assignment editor stopped offering a choice on 2026-07-27 |
| `switch_policy` | Whether a student may change activity after committing |
| `due_at` | Default deadline, overridden per section. Set to the **earliest** per-day date, so on a two-track course it is the M-day one — it is not "the assignment's deadline" and nothing should show it as such |
| `due_by_day` | The per-meeting-day schedule — one deadline per day letter, `{"M": …, "T": …}`, matched against each section's meeting days. **Written only by the Assignments editor.** Empty means `due_at` applies to everyone |
| `opens_at` | When students may see it. **Empty is the normal case** and does not mean "always" — it selects the standard rolling window, 7 days before each student's own deadline. A value overrides that with one fixed instant for every section, earlier or later, and does not follow a due date changed afterwards |
| `is_published` | Whether the assignment is **ready**. Not the same as whether students can see it — see `opens_at` above; both must be satisfied |
| `content_snapshot` | What this class was given, captured at term close |
| `content_snapshot_frozen_at` | When it was sealed. Once set, the snapshot cannot be edited |

#### grading_mode

**There is no control for this any more, and that is the fix.** The assignment editor offered a
*Grading* dropdown — *Points (per question)* / *Effort (0–5 → points)* — beside the points field
until 2026-07-27. It described a mechanism that had stopped being real four days earlier, so it
could read *Effort* over an assignment graded by points and changing it did nothing but arm the
data-loss case below. It was withdrawn on faculty-beta feedback; new offerings are written
`points`.

The rest of this section is why, and is still worth reading before anyone sets the column by hand.

The column predates assignments that offer both paths for credit, and it cannot describe one: an
assignment where a student may either write the preflight or work the interactive lesson needs two
grading mechanisms at once, and this is a single value on the offering. Since 2026-07-23 the
database no longer consults it. Each grade row is scored by whichever mechanism it actually carries
— question scores for a written student, a 0–5 effort rating for an interactive one — and a
constraint refuses a row that tries to carry both.

Effort converts one way for every assignment: 3 or above earns **what the assignment is worth**,
1 or 2 earns **one point**, 0 earns none. Full credit scales with the lesson; partial credit is a
flat point either way. Correctness on the interactive path is still recorded, as a diagnostic that
carries no credit.

*The one exception* is a class with a **tutor grading rule** (**AI key** tab of Course admin, stored
on `course_offering_settings`). There, a report that carries a `reading_effort` and an
`interaction_effort` (0–5 each, sent by the server-held tutor pages) is graded in two parts: each
part earns its points when its level reaches its floor, and nothing below it. Every other report, and
every class with no rule, converts the one way above.

*(Partial credit was half the assignment until 2026-07-30 — identical at 2 points, and 1.5 on the
first 3-point assignment, which is a score no written student on the same lesson could receive.)*

**Why not to set it to `effort`.** Every Fall 2026 offering is `points`, and switching one to
`effort` was the obvious-looking way to make interactive lessons grade themselves before the
database change made it unnecessary. It would have zeroed every *written* student on that
assignment — their grade rows correctly carry no effort rating, and the old conversion read a
missing rating as zero. The behaviour it was meant to enable now happens on its own.

*(This section described `grading_mode` as the live switch between the two mechanisms until
2026-07-27, and told you that moving an assignment to `effort` was a teaching decision. It was a
data-loss bug.)*

#### switch_policy

What happens when a student has committed to one activity and wants the other:

| Value | Effect |
|---|---|
| `lock_on_commit` | The choice is fixed once committed. Only a staff unlock reopens it |
| `free_until_commit` | Same as above — committing is the moment that fixes it |
| `one_way_to_interactive` | A student may move from the written activity to the interactive one, never back |
| `lock_on_start` | The choice is fixed as soon as they begin |

Every Fall 2026 offering is `lock_on_commit`. The setting is per offering, so a semester can run one
rule while another runs a different one — which is what makes the phased comparison possible without
a code change.

### offering_activities

This small table is the operational lever. It decides, for one semester only, which activities
students may work and which one counts:

| Field | Holds |
|---|---|
| `assignment_offering_id` | Which scheduled assignment |
| `activity_id` | Which activity |
| `grading_role` | `graded` — can earn the points. `practice` — never earns points |
| `available_after` | `always`, `submit` (unlocks once they commit), or `due` (study mode) |
| `is_visible` | Hide an activity without removing it |

Marking two activities `graded` gives students a choice. Marking one `graded` and one `practice`
makes one required and keeps the other available. Swapping those two values moves the whole class
from one modality to the other, and students who already earned a grade keep it.

A choice can be offered as a *permitted fallback* rather than a free pick — both `graded`, with the
written activity's `content.access` set to `by_permission`. See `activities.content` above.

### enrollments and staff_assignments

Both attach people to a **semester**, not to a course in general. Someone who directs Physics 215 in
Fall 2026 does not automatically direct it in Spring 2027. A student who changes section keeps their
old grades attached to the old section, because grades hang off the enrollment.

`staff_assignments` with no section covers the whole offering — that is how a director is recorded.
With a section, it covers that section only.

`role` accepts `director`, `instructor`, or `grader`. **`grader` is retired** (2026-07-27): it was
defined as "grades only, no authoring", but authoring has always been gated on *director*, so it
granted exactly what `instructor` grants. The constraint still admits it and any existing row keeps
working — it is simply no longer offered, and the Staff table labels one as retired rather than
quietly showing it as something else.

#### When a student drops or changes section

An enrollment carries a `status` of `active`, `dropped`, or `completed`, and a `dropped_at` date.
Because every submission and grade hangs off the enrollment rather than off the student, marking one
`dropped` leaves that work exactly where it was, attached to the section it was done in.

Moving a student to a different section means a second enrollment, not an edit to the first. Their
earlier work stays with the earlier section, which is what makes a mid-semester move safe and what
keeps a past semester's section rosters reconstructable. A student may hold several enrollments at
once — across sections, courses, or semesters.

All 73 Fall 2026 enrollments are `active`.

## Work

What each student did, and what it was worth:

| Table | Holds |
|---|---|
| `submissions` | One row per student per scheduled assignment. The chosen activity and the lock |
| `submission_activities` | The actual work, one row per activity they engaged with. For typed questions, `content` holds the answers by question id. The key `documentation` holds the documentation statement, which is not a question and is never graded. On auto-graded homework that key is the only thing `content` holds (migration 099), because the answers themselves are stored as attempts |
| `grades` | One row per student per scheduled assignment. The score |
| `grade_events` | An append-only log of grade changes and who made them |

### submissions

| Field | Holds |
|---|---|
| `enrollment_id` | Which student, in which section, in which semester |
| `assignment_offering_id` | Which scheduled assignment |
| `chosen_activity_id` | The activity that counts for credit |
| `status` | `draft`, `committed`, or `superseded` |
| `committed_at` | When they finished |
| `unlocked_by`, `unlocked_at` | Who released a committed choice, and when |

An unlock must record who performed it. The database refuses an anonymous one.

### grades

| Field | Holds |
|---|---|
| `enrollment_id`, `assignment_offering_id` | Who, and for what |
| `submission_id` | The work behind it. Empty for a score imported from elsewhere |
| `points_earned`, `points_possible` | The score, and the maximum |
| `effort` | 0–5 rating. Present on a grade earned through the interactive path, empty on a written one — and its presence is what selects the effort conversion. **An instructor overriding the points on an interactive card clears it**, which is what hands ownership of `points_earned` to them: while it is set, the conversion recomputes the score on every write and no override can survive. The rating itself is not lost — it stays in `diagnostic`, where every chart already reads it from on the written path |
| `question_scores` | Per-question score, status, and feedback. The written path's mechanism |
| `diagnostic` | Understanding, misconceptions, and flags. **Never affects points**, with one exception: in a class with a tutor grading rule, the `reading_effort` and `interaction_effort` of a server-held tutor report decide that grade's points. Also holds the instructor's overrides of what the AI concluded — `effort_override` when publishing full credit lifts a capped effort, and `flag_overrides` when someone clears an integrity or follow-up flag as inapplicable. Both record what it was, who decided, and when; neither rewrites the AI's own reading. Since 2026-08-21 it also holds `instructor_note` (`{text, by, at}`) — the reason for a score on an interactive or no-submission card, which has no `question_scores` to carry feedback in. **This is the one key in this column a student can read**, projected on its own; the rest of the column is staff-only. `no_submission: true` marks a zero written for a cadet who handed in nothing — by the analysis run, or since 2026-09-29 by publishing, which also sets `source: 'publish'` inside the column. Nothing clears it, so it outlives a later re-grade; the Grade page decides whether such a zero is stale from who saved it and when, never from the flag alone |
| `source` | `instructor`, `ai_suggested`, `derived`, or `imported`. `derived` is a grade the database computed for itself, which today means an interactive lesson's effort grade |
| `is_finalized` | Whether the student can see it |
| `graded_by`, `graded_at` | Who wrote the score, and when — not who published it, which `grade_events` records. Empty on a `derived` grade — nobody did |

**A grade carries one mechanism or the other, never both.** A row holding an effort rating *and*
question scores is rejected by the database rather than silently scored twice. This is what lets a
single assignment grade a written student and an interactive student side by side.

## Analysis

One table holds everything the AI workflows produce for faculty:

| Table | Holds |
|---|---|
| `analysis_reports` | Cohort summaries — readiness (per instructor), teaching recommendations, showcase quotes, and the misconception-label reconciliation |

### analysis_reports

| Field | Holds |
|---|---|
| `scope` | What the report covers: `assignment_offering`, `section`, or `course_offering` |
| `scope_id` | Which one |
| `audience_id` | The instructor it was written for. Empty means whole-course |
| `kind` | `by_question`, `by_objective`, or `readiness` |
| `payload` | The generated content |
| `generated_at` | When the run produced it |

Reports are written by the analysis workflows, never by the website. Nothing here affects a grade.

## Two records that answer questions after the fact

### analysis_runs

One row per run of an AI workflow — `preflight-analyze`, `lesson-aggregate`, `lesson-cycle` —
however it was started. The row is written **before** the work begins and updated when it ends, so a
run that died part-way still leaves a trace; a row still marked `running` long afterwards is a
crashed run, not a busy one.

`invoked_by` separates a person typing the command from the scheduler firing it, which is usually
the real question at 0400. Nothing signed in through the website can write here — an audit trail a
user can append to is not an audit trail.

An iPREP summary that the site writes itself (`ipep-aggregate`) is `automatic` when a
staff member's visit started it and `human` when a director pressed **Rewrite summary**; its `actor` is that person,
and `detail.award` is `true` on a run that earned the First In award (the count on the dashboard and the leaderboard
are read from those rows). The cost of each AI call is a `course_ai_usage` row of kind `aggregate`, charged to the
course offering. `course_offering_settings.first_in_award` turns the award on.

### grade_events

Every change to a grade appends a row here — created, rescored, finalized, reopened, unlocked —
with who did it and when. Nothing updates or deletes these rows.

Grades released by the publish rule carry `detail.via` and `bulk: true` — `publish-all` from the
director's *Publish everything that is due*, `grade-page` from the part of Finalize & publish that
reaches cards nobody edited. A zero that rule created has a `created` row as well as a `finalized` one.

It exists because a retroactive rescore once corrupted totals silently in the previous system. When
a score is disputed, or a total looks wrong, this is where the history is. Staff can read the events
for grades in the sections they staff.

**A reopen says why it happened when it was not a person clicking Reopen.** Granting an extension to
a cadet who already has a published grade re-opens it automatically — otherwise the extension would
not let them back in — and that event carries the extension's new deadline and reason alongside it.
Without that, the most common reopen in the system would be the one with the least explanation
attached: an unexplained retraction beside a grade nobody remembers touching.

### Knowing when a semester is due to be frozen

`terms_awaiting_freeze` lists every term that still has unfrozen offerings, with how many are done,
how many remain, and whether the grades deadline has already passed. A term disappears from the list
once all of its offerings are sealed.

Freezing is what makes an interactive lesson safe to rebuild, so this is the check to run before
starting work on the following semester.

## Settings that follow a person

### user_preferences

One row per signed-in account, holding view settings — appearance, which course opens first, how the
rollup draws its objective charts. Keyed on the sign-in account rather than on a cadet or an
instructor record, so students and staff use the same table.

**Everyone can read and write exactly their own row, and no one else's.** There is no staff read
here and no system-admin override, unlike most of this schema: which theme a cadet uses is not
course data, and a director reading another director's saved filters has no legitimate use.

Nothing in it is ever consulted for permission. It decides what a page shows you *first*; what you
are *allowed* to see is decided by the same rules as everything else in this document. Losing the
row costs you your settings and nothing else.

### feedback

What people type into the floating feedback box that appears on every page — an optional like or
dislike plus a comment — with the page they were on and their name recorded alongside it. Every entry
carries a written comment; the reaction is optional. Meant to be read later to decide what gets built
next.

| Field | Holds |
|---|---|
| `submitted_by` | The account that sent it. Recorded from the sign-in itself, so it cannot be filed under someone else's name |
| `submitter_name`, `role` | The person's name and whether they are staff or a student, kept for readability |
| `page`, `page_title` | Which page they were on when they wrote it |
| `category` | The reaction: like, dislike, or other when none was given. (feature, add and remove are also permitted, held in reserve) |
| `message` | What they wrote, up to 4000 characters |
| `status` | The decision: new, accepted, declined, or duplicate |
| `resolution_note` | Why it was decided that way — the field that answers "why was this declined?" months later |
| `roadmap_ref` | The roadmap item an accepted request became, e.g. `P1.16`. Only an accepted entry may carry one |
| `resolved_by`, `resolved_at` | Who made the decision and when. Cleared if the entry is put back to new |
| `completed_at`, `completed_by` | When the accepted request was actually built, and who marked it so. Empty until then. Only an accepted entry may be marked done, and withdrawing the acceptance clears it |

**Only a system administrator can read it back, or decide it.** Anyone signed in can send feedback,
but the collected feedback is not a board that instructors or students browse — it can name pages and
people in passing, and it is steering data for whoever runs the product. Deciding is deliberately
narrower than reading a course: not even a course director can resolve an entry, because feedback
routinely names a colleague's screen as confusing.

**Nothing can delete an entry — not even an administrator.** The strongest reason someone would want
a comment to disappear is the worst reason to allow it, so saying no is `declined` with a note, which
stays on the record. A submitter cannot edit their own entry either; a change of mind is a new one.

Site administrators work through these on the **Feedback** page, which lays them out as a page-by-
decision matrix. Accepted entries still needing to be written up are the ones with no `roadmap_ref`.

**The decision and the outcome are separate.** `status` records what was decided about a request;
`completed_at` records whether it was then built. They are kept apart because an entry can be agreed
to long before anyone works on it, and a list that cannot tell those apart fills up with items that
look outstanding but are finished. On the Feedback page a completed entry drops out of the working
list into a **Resolved** drawer at the bottom, alongside the declined and duplicate ones. Marking
something done does **not** remove it from the "needs writing up" list — the roadmap records what
shipped as well as what is planned.

## What the database will not allow

These are enforced by the database, not by the site, so they hold no matter what writes the data:

- **One grade per student per scheduled assignment.** A student who works through both a written
  preflight and an interactive lesson still receives one score.
- **A score can never exceed the points possible.** A four out of two is rejected.
- **A practice activity can never be chosen for credit.**
- **An activity from another assignment or another semester cannot be chosen.**
- **A committed choice cannot be silently changed** — only a staff member can release it, and only
  in their own name. A student cannot unlock their own work, nor reopen it by reverting its status,
  and an unlock cannot be attributed to a colleague who did not perform it.
- **A frozen snapshot cannot be edited.** Correcting one requires clearing the seal first, as a
  separate deliberate step.
- **An extension must say why it was granted.** A blank or missing reason is rejected.
- **An extension cannot be withdrawn once the student has submitted under it** — neither by
  revoking it nor by deleting it. Withdrawing a deadline after the work is in would only turn an
  on-time submission into a late one.
- **Only a course director may revoke an extension.** An instructor may delete one they granted in
  error, but cannot revoke — otherwise the person whose totals the report tracks could remove
  entries from it.
- **A review sign-off cannot be attributed to someone else.** It is recorded in the name of
  whoever performs it, for the same reason an unlock is.
- **An extra-instruction session must say when it started**, and cannot be recorded as lasting zero
  minutes or more than eight hours. The ceiling is a guard against a stray digit, not a policy.

## Reading the data directly

Students see only their own work, and their own scores only once finalized. Instructors see the
sections they staff. Instructors with the director role see their whole course offering. System
administrators see everything. The database enforces this per row, so these limits apply to any tool
reading the data, not only to the website.

The repository's operating contract and project reference remain authoritative. If this page and
those files ever disagree, they win and this page is the bug.
