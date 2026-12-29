---
name: tutor-grounding
description: >
  TUTOR GROUNDING FILE — writes one Markdown grounding file for one lesson's reading, so an AI
  Socratic tutor has a source of truth when the textbook itself cannot be given to it. Use when the
  user wants grounding data, a tutor reference, or a shorter version of a grounding draft. Triggers:
  "create grounding for lesson", "grounding data for the tutor", "too long for the API",
  /tutor-grounding [book], section [range] (pp. [pages]) [Skimmed]. NOT for building the tutor app,
  writing its prompts, or general documentation.
---

# tutor-grounding — one lesson's grounding file for a Socratic tutor

> This skill owns one grounding file: an own-words summary of one lesson's reading, written for a
> tutor model to stay inside. It does not build the tutor, write its system prompt, or upload the file
> anywhere. **Standing hazard: the file reads as authoritative, so one wrong fact, page, or number is
> taught to every student who asks.**

**Reads** the lesson's reading (book, sections or pages), the book if the user has it as a file, and
any instructor material: a pasted draft, lesson slides, or notes.
**Writes** one Markdown file. Nothing else.
**Argument:** `<book>, section <range> (pp. <pages>) [Skimmed]`. For example:

```
/tutor-grounding Computational Physics 2e, section 3.1-3.5 (pp. 86-119) Skimmed
/tutor-grounding The Craft of Scientific Writing 4e, Lesson 4 (pp. 49-67)
```

- **`Skimmed` at the end** means students skim the reading: use the skim budget (Step 2).
- **No `Skimmed`** means a close reading: use the close budget, with more detail. Do not ask.
- The pages are optional. A lesson number (`L03`) is optional. An instructor draft may be pasted in.

---

## Step 0 — Preflight

| check | how to confirm | if missing |
|---|---|---|
| the reading is named | the argument gives a book and a section range, chapter or pages | stop and ask: "Which book and sections? For example: `Computational Physics 2e, section 3.1-3.5 (pp. 86-119) Skimmed`" |
| the depth is set | `Skimmed` is the last word of the argument → skim; otherwise → close | never ask; the argument decides |
| the save location is known | the user named a folder, or an earlier grounding file shows one | default: `grounding/` in the current folder. Say where you saved it. |
| the target file is free | the file does not exist, or this skill wrote it earlier | a file exists that someone else wrote: stop and report its path. Do not merge. |
| no student records in the inputs | the draft and slides hold no student names, work or grades | stop. Name the file. Do not quote it. |

**File name:** `<author>-<range>-grounding.md`, in kebab-case, for example
`newman-3-1-to-3-5-grounding.md` or `alley-lesson4-grounding.md`. If the user gave a lesson number,
add it in front and use a lesson folder: `L04-graphs/L04-newman-3-1-to-3-5-grounding.md`.

## Step 1 — Find what source exists

Use the strongest source you have, and say which one you used:

| case | source | what you can claim |
|---|---|---|
| A | the book is available as a file | page cites, the author's own points |
| B | instructor material: a pasted draft, lesson slides, notes | the instructor's points, checked; **no page numbers you did not see** |
| C | no text and no instructor material | standard subject knowledge only |

- **Look for instructor material** near the lesson even if the user gave no draft. Slides and notes
  are a source.
- **The author's free exercises or code** show which topics a chapter covers. You may say "exercise
  4.2 asks about…". They do not tell you what the sections say. Use them to choose topics only.
- **Case C must say so to the tutor.** Put this in the tutor rules: "This file is not drawn from the
  book. Say 'a common way to see this is…', never 'the book says…'." If you split the content by
  section, add "Section split is from the lesson title, not the text."
- **Reading a PDF:** find the book pages from the PDF page labels (for example
  `pypdf.PdfReader(f).page_labels`). Book page 49 is not PDF page 49. The text layer **drops
  equations and colour marks**. For any page whose point depends on an equation, a figure or colour,
  render the page as an image and look at it.
- **Ask before you download anything**, even a free chapter. Give the file name, source and size.

## Step 2 — Set the size budget

State the budget before you write. The tutor sends this file with every call, so every word costs.

| depth | budget | content |
|---|---|---|
| skim (`Skimmed` given) | 600–1,200 words | big ideas and the **fundamental** details per section, traps, questions. Tutor rule: "do not quiz minutiae". |
| close (default) | 1,500–3,000 words | the above, plus key terms, worked examples, misconceptions, original practice items, page cites |

- The budget is a ceiling, not a target. Under it is fine.
- **Skim: fundamentals, not minutiae.** Keep what a student must use in class. Cut rare options,
  exact error text, numbers to memorize, and long derived examples.
- **Close: fundamentals plus the detail the reading teaches**, such as worked examples, edge cases
  the author stresses, and key terms. Still cut trivia.
- An instructor draft is usually 2–5 times over budget. Cut it to the budget; do not just tighten the
  wording.

## Step 3 — Check every fact you can run

- **Run every number, formula result and code example** before it goes in. A wrong worked example is
  worse than none.
- Use the language version the course uses. If a result changes between versions, leave it out or
  name the version.
- **No raw timings.** Speed depends on the machine. Write "about 100 times faster" or "grows as N³",
  never "0.42 s".
- Recompute any word or syllable counts you cite from the book.
- **A claim about what the author says** needs the text (case A) or the instructor's material
  (case B). Without either, drop it or write it as plain subject knowledge.

## Step 4 — Write the file

Use this order. Keep the headings short.

1. **Title line:** lesson, book, edition, sections, and pages if known.
2. **Tutor rules** (2–4 lines): stay inside this reading and say so when a question is outside it;
   ask before telling; the depth (for skim readings: "do not quiz minutiae"); the case C line if it
   applies.
3. **One block per section:** the big idea in one line, then the fundamental details as short bullets,
   with one short example where it helps.
4. **Traps to listen for:** the mistakes students will make.
5. **Question ideas:** 4–10 Socratic questions.
6. Close readings only: a key-terms table, a misconceptions table, and practice items.
7. **Out of scope:** one or two lines naming nearby material that is not in this reading.

Copyright guards:

- **Write in your own words.** Never copy 15 or more consecutive words from the source. Do not
  paraphrase a source paragraph sentence by sentence.
- Short quotes only: under 15 words, in quotation marks, with a page.
- **Practice items and examples are original.** Write new ones, and mark them as written for the
  course. Refer to the book's examples by description, not by reproducing them.
- Do not save a copy of the book next to the grounding file.

## Step 5 — Review

- **Case A:** give the file and the source text to a fresh reviewer (a subagent with no context from
  this work). It checks facts against the source, page numbers, counts, copying, key omissions, and
  that the practice items are original. Fix every real finding.
- **Cases B and C:** your Step 3 runs are the review. List what was **not** checked against the
  text.
- Read the file back from disk and confirm three things: the word count is inside the budget; if you
  cut from a draft, none of the cut minutiae are still present; a case C file has its "not drawn from
  the book" line.

## Step 6 — Report

Tell the user, in a few lines:

- the file path and the word count against the budget;
- the source case (A, B or C);
- the review result, and what you fixed;
- what was **not** checked against the text.

Do not send the file to any AI service to test it unless the user asks.

## Rules

1. **No page number, quote, or "the author says" without the text in front of you** (Step 1). A case
   B or C file says what was not checked.
2. **Run every number and code example** before it goes in (Step 3).
3. **Budget first, then write.** `Skimmed` sets the skim budget; without it, the close budget
   (Step 2).
4. **Own words, original examples, no 15-word runs** (Step 4).
5. **Never overwrite or merge** a grounding file someone else wrote. Stop and report it (Step 0).
6. **No student records** in the inputs or the file (Step 0).
