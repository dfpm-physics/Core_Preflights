# Tutor setup file

A small JSON file that holds everything the Assignments page needs to set up an interactive tutor: its id, title, link and objectives.
A director makes the tutor with the AI builder, gets this file, and drops it on the tutor card of an assignment instead of typing an id
and a link by hand.

Reading a file only fills the tutor boxes. **Nothing is saved until the director clicks Save.**

This is a new, separate format. It does not replace the prefill address in `INTERACTION-PREFILL-LINK.md`, which keeps working.

## Shape

```json
{
  "format": "prep-tutor",
  "version": 1,
  "slug": "lesson-02-electric-charge-3a8e4e18",
  "course": "phys-215",
  "title": "Electric Charge, Coulombic Force",
  "description": "One line about the tutor.",
  "url": "https://claude.ai/public/artifacts/...",
  "objective_keys": ["charge-quantization-conservation", "coulomb-inverse-square"],
  "objectives": [{ "key": "coulomb-inverse-square", "label": "Coulomb's law: inverse square and sign rule" }],
  "lesson_no": 2
}
```

| Field | Required | Rule |
|---|---|---|
| `format` | yes | Exactly `prep-tutor`. |
| `version` | yes | The number `1`, or `2` for a lesson file (below). A file with any other version is refused. |
| `slug` | yes | The tutor id: lowercase letters, numbers and hyphens. The same rule the form applies to a typed id, and the id the tutor lesson posts to. |
| `course` | yes | The course code the tutor belongs to, for example `phys-215`. Compared without regard to case with the course the page is on. A file for another course is refused. |
| `title` | yes | At most 200 characters. |
| `description` | no | At most 500 characters. |
| `url` | no | Where cadets open the tutor. Must start with `http://` or `https://`. Without it the tutor can be saved as a draft, but the form asks for a link before it is published. |
| `objective_keys` | no | A list of objective keys (letters, numbers, hyphens, underscores; at most 80 characters each). |
| `objectives` | no | A list of `{ "key", "label" }`. Where a key appears here its label is used; a key given only in `objective_keys` is labelled with itself. At most 20 objectives in all. |
| `lesson_no` | no | A whole number from 0 to 32767. It fills the assignment number only when that box is empty. |

**Unknown fields are ignored**, so a later version of the builder may add some without breaking this reader. Anything outside the
rules above makes the whole file refused, with a sentence that names what is wrong. A version 1 file is read once, in the browser; it
is never uploaded anywhere. A version 2 file's lesson is stored in the database on Save.

## Version 2: a lesson file

A version 2 file also holds the whole lesson, for a tutor that runs on the PREP server with the course's own AI key
(`docs/operations/COURSE-AI-KEY.md`). It may be up to 2,000,000 bytes. The differences from version 1:

| Field | Required | Rule |
|---|---|---|
| `version` | yes | The number `2`. |
| `slug` | yes | The builder's own id for the lesson, by the same rule. **PREP does not use it as the tutor id:** it makes a new id for each assignment, so one file can be used for two assignments. It is never shown to the director. |
| `course`, `title`, `description`, `lesson_no` | no | The director sets these on the Assignments page. One that is present follows the version 1 rule, so a course that is present must be the page's course. |
| `url` | no | Ignored. The page fills in the shared tutor page's address. |
| `objectives` | yes | 1 to 20, in the same order as `tutor_bundle.objective_keys`. |
| `settings.assignment_type` | no | `preflight`, when it is given. |
| `settings.study_file`, `study_file` | no | When the setting is `true`, `study_file` must be there, with a `filename` (letters, numbers, hyphens and underscores, ending in `.md`) and its `markdown` (at most 500 KB). PREP stores it with the lesson (`put_study_file`, migration `app/098`), and a cadet can download it only after submitting the assignment. A file without one removes the study file stored before. |
| `tutor_bundle` | yes | The lesson: the tutor's rules, the lesson text and the numbers the server runs it by. Its fields are the `REQUIRED` list in `scripts/staging/upload_tutor_bundle.py`. `bundle_sha256` is the SHA-256 of `cache_text`. |

On Save, PREP saves the assignment, then stores `tutor_bundle` with `app.put_tutor_bundle` (migration `app/097`), which only a
director of that course may call and which checks the lesson again. A tick on Published takes effect after the lesson is stored.
Dropped on an assignment that already has a PREP tutor, the file replaces the lesson and keeps the id, so its reports stay; if
conversations are open on the old lesson, Save asks first, because replacing it ends them. Dropped on an assignment with any other
tutor, it replaces that tutor, and Save asks the question it asks for any replacement.

The lesson text is never readable from the site, and it never goes in this repository, which is public.

## What each field does

- `slug`, `url`, `title` and `description` fill the Tutor id, Tutor link, Tutor title and Tutor description boxes. A title equal to the
  assignment title is left out, because the tutor title defaults to it.
- A slug already used by another assignment is handled exactly as typing that id would be: the save refuses it and says so.
- On a saved assignment that already has a linked tutor, a different `slug` is a replacement. The save asks the same question it asks
  for a replacement made any other way, with the number of reports and cadets affected.
- `objective_keys` and `objectives` are written to `assignments.objectives`, the list of `{ key, label }` the whole assignment shares,
  in the same Save. A save without a file does not touch that column. No schema change is needed: the column already exists.
- `lesson_no` is shown in the summary and, when the assignment number box is empty, put there.

## Making files for tutors that already exist

`scripts/artifacts/make_tutor_files.py` builds one file per published tutor from the course catalogues that the artifact tools keep
under `_builder/courses/<course>/index.json`. It is read-only on the repository, prints what it would write, and writes only with
`--out <folder>`.

## Sent in a link ("Send to iPREP")

The lesson builder can also send a version 2 file inside a link, so the director does not download and drop it:

```
site/faculty/items.html?import=1&policy=interaction&id=<slug>#prep-tutor=gz1.<data>
```

- `<data>` is the whole file, the same bytes as the download, gzipped, then base64url with no `=` padding. `gz1` is the
  format version; the page refuses any other value in a plain sentence.
- It rides in the `#fragment`, which a browser never sends to a server, so the file does not pass through the web host or its
  logs. It does stay in that browser's own history, because the browser records the address it opened. The file can hold
  the study file (the worked answers), so a director should send it only from a computer of their own.
- The page takes the fragment off the address before it checks sign-in, and keeps it in `sessionStorage` (that tab only), so
  it survives a sign-in. It is kept with the address's query and the time, and given back only to the same address within 30
  minutes. A fragment on an address without `import=1` is taken off and not kept, and any visit that is not an import link
  puts down a kept one. It is put down once it is read into a form, when the chooser is closed, and for somebody who directs
  no course. A lesson for another course is said, and kept, so choosing that course reads it again.
- The page then shows the lesson's title (or, when the file has none, `source.study_title`, the builder's topic name) and
  objectives, asks the director to check it is the one they built, and gives two
  choices: a new assignment (on the first kind whose default is typed
  work) or an existing assignment of a kind whose default is typed work. The file is read into that form exactly as a dropped
  file is, by the same rules. Nothing is saved until the director clicks Save.
- The builder makes no link longer than 1,500,000 characters, and the page refuses one that is longer. A file over the size
  limit above is refused when it is unpacked, and unpacking stops there.
- `site/js/lesson-transfer.js` reads the link. The older `?new=1&...&import=1` link and the drop box keep working.

## Producing the file

The lesson builder makes version 2 files. The older artifact builder makes neither yet: for one of its tutors a director uses the
prefill link, or a version 1 file made by the script above.
