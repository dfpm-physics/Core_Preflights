## Choose how cadets do the work

On **Assignments** in the top navigation, select **+ New assignment** or open one that is already saved. The form has four parts, from top to bottom:

1. **The basics**: the title, the kind and the points.
2. **How cadets do this work**: one card to pick. The choices depend on the kind of assignment. The ⓘ beside the heading explains each one.
3. **Due date**: one date for everyone. On a course with M-day and T-day sections, open **Different dates for M-day and T-day** to give each track its own date.
4. **Grading options**: three tiles, **Accept late work**, **Extra credit** and **Counts at Prog**. Select a tile to turn it on or off. A tile that is on has a green edge and says **On**.

Under them is **Advanced settings**, which most assignments do not need: the description, the assignment number, a limit on attempts, the deadline time, when cadets can see it, and a date for one section. It opens by itself when one of these is set.

At the bottom, the **Published** switch says **Published** or **Draft**. Then select **Save assignment**.

### Preflights

Pick one of four cards:

- **AI-graded questions.** Cadets answer in writing. The AI drafts the marks overnight and you review them. You write the questions on the Questions page, as for homework.
- **Instructor-graded questions.** The same typed answers, marked by an instructor.
- **iPREP.** The interactive tutor. Cadets work through the material in a guided conversation with an AI tutor, and are graded on effort.
- **Both (cadets choose).** The assignment has AI-graded questions and the tutor. Each cadet picks one. **What earns credit** says whether both count or only one. When both count, **Once a cadet commits** says whether the cadet may change their mind.

### Every other kind of assignment

This includes case studies, projects and group projects. Pick one of three cards:

- **In class.** Done in person. Staff type in the scores.
- **Auto-graded questions.** Cadets answer on the site and it is marked for them. Only homework offers this. On any other kind the card is grayed out, and hovering over it says why. When you save a new assignment set up this way, the Questions page opens straight away so you can add the questions. To come back later, edit the assignment and select the large **Open the questions page** button under the cards.
- **Offsite.** Done in another system, such as WebAssign or Gradescope. You import the scores. The list calls the grading **Imported**.

A new assignment starts on the card that suits its kind. Changing the kind of a new assignment picks that kind's cards again.

### An assignment you saved earlier

It opens showing the setting it has. If that setting is not one of the cards for its kind, a card called **Current setting** is shown and a line says it is an older setting. Opening it changes nothing. Only selecting a card changes it.

A saved assignment cannot switch to or from **Auto-graded questions**. On such an assignment the cards that would do that are grayed out, and hovering over one says: "A saved assignment cannot switch to or from auto-graded questions. Make a new assignment instead." Make a new assignment with the setting you want, and remove the old one if you no longer need it.

### A link from a tutor builder

A link that carries a tutor opens a new assignment already on a card. A link that asks for the tutor alone opens on **iPREP**. Any other link with a tutor opens on **Both**, which is AI-graded questions plus the tutor. If the card is AI-graded, the Questions page tells you when a question worth points has no description of a good answer yet: add one to each, because the AI draft is checked against it. A link never changes an assignment you already saved this way.

### Set up a tutor from a file

When the card is **iPREP** or **Both**, a box says **Drop the tutor setup file here**. Drop the file your AI tutor builder gave you, or select **Choose file**. The page fills in the tutor id, link, title and description, lists what it read, and keeps the tutor's objectives for the next save. A **lesson file** from the lesson builder goes in the same box: PREP makes the id and the link itself, and stores the lesson when you save. If the lesson file holds a study file (the lesson's worked answers), PREP keeps it with the lesson, and a cadet can download it only after submitting the assignment; a new lesson file without a study file removes the old one. To change the lesson later, drop its new file on the same assignment; the reports stay. If cadets have a conversation open on the old lesson, Save asks you first, because replacing it ends those conversations. A lesson tutor needs an AI key for the course (Course Admin, **AI key** tab). If a site administrator has approved your course for the department's key, that tab lets you choose **Department key** or **This course's own key**; if not, you see only the box for your course's own key. Nothing is saved until you select **Save assignment**. If the file is wrong, the page says what is wrong and changes nothing: for example a file for a different course, or one that is not a tutor setup file.

No lesson file yet? On a preflight, when the card is **iPREP** or **Both**, a button under the drop box says **Open the iPREP lesson builder**. It opens the builder in a new tab, and it needs a Claude account the course director has shared the builder with. The builder can also send the lesson to PREP for you: it opens the Assignments page in a new tab, and PREP asks whether the lesson starts a new preflight or joins one you have. Choose, check the form, and select **Save assignment**. Nothing is saved before that. The lesson rides in that page's address, so it stays in the browser's history: send it only from your own computer.

To type the details yourself, open **Enter the details by hand**. Enter the **Tutor id** (lowercase letters, numbers and hyphens) and, when you have it, the **Tutor link**. The id cannot be changed once a link is saved. To use a different tutor, select **Replace this tutor…**.

Add the questions before you publish. The page does not let you publish an assignment with questions answered on the site that has none.

### Write a grounding file when you cannot share the textbook

A tutor needs a source for the reading. If the textbook is not free to share (for example a copyrighted book), a **grounding file** can stand in for it: a short summary of one lesson's reading, in Claude's own words, that the tutor stays inside. The **tutor-grounding** skill writes one for you in Claude.

Set it up once:

1. Download [tutor-grounding.zip](../help/files/tutor-grounding.zip).
2. In claude.ai, upload the zip as a skill. In Claude Code, unzip it into `~/.claude/skills/`, so the file is `~/.claude/skills/tutor-grounding/SKILL.md`.

To use it, type `/tutor-grounding`, then the book, the author, the sections and the pages. Add `Skimmed` at the end when cadets only skim the reading: the file is then shorter and keeps only the main ideas. For example:

```
/tutor-grounding Computational Physics 2e, Mark Newman, section 3.1-3.5 (pp. 86-119)
/tutor-grounding Computational Physics 2e, Mark Newman, section 3.1-3.5 (pp. 86-119) Skimmed
```

Give Claude the book as a file if you have it, or your own slides and notes: with neither, the file uses standard subject knowledge and says so, with no page numbers. Read the file before you use it. The tutor treats it as true, so a wrong fact in it is taught to every cadet who asks.

## Write the questions of a preflight

The typed questions of a preflight are written on the Questions page, the same page as homework questions.

- When you save a new preflight with **AI-graded questions**, **Instructor-graded questions** or **Both**, the Questions page opens. It starts with the two reading questions: the reading-time question and the reading-reflection question.
- Each question is a card with its number, its type and its points on one line. Select **Up** or **Down** to move it, and **Remove** to take it off. You can remove any question, the two reading questions too. A removed reading question can be put back with its button in the **Add a question** row.
- If you remove the reading-time question, the lesson report shows no **Time spent reading** panel. If you remove the reading-reflection question, the AI grader has no reflection to judge.
- Cadets also see a **documentation statement** box after your last question: the statement of help received. The site adds it to every assignment with typed questions and to every auto-graded homework, old and new. It is not one of your questions, so it is not on this page and you cannot remove it. It is worth 0 points, the AI grader and the lesson report do not read it, and a cadet cannot submit typed questions with it empty. You read it on the Grade card and on the student page. The interactive tutor asks for it in its own conversation.
- To come back later, edit the assignment and select **Open the questions page**, or select **Questions** on its row in the list.
- Select **Save questions** to save. **Preview as a student** shows how the questions read, without the answer guidance.
- A note above the questions shows the assignment's points and the total of the question points. When you save and the two are not equal, a box asks you what to do:
  - The questions add up to **more**: select **Change the assignment to N points**, or **Keep M points**. If you keep them, a cadet earns question points up to M.
  - The questions add up to **less**: no cadet can get full points. Select **Go back and fix the points**, then raise the points of a question or add a question. **Save anyway** saves the questions as they are.
  - Closing the box saves nothing.
- **Reading and reference file** holds the reading link, the reference file and its pages. On an AI-graded preflight, the AI grader reads these.
- You can change the questions after the preflight is published. Cadets see a saved change straight away. When cadets have started, a saved question cannot be removed. A change to the points of a question asks you first if grades exist, and then updates those grades.
- If somebody else saved the questions after you opened the page, your save is refused and nothing is written. Copy what you typed, then reload the page.

## Fill the due dates from the academy calendar

Next to **Due date** is **Due before lesson**. Type a lesson number and select **Fill dates**. The page fills each track's date from the academy calendar: the M-day sections are due the night before that lesson's M-day, and the T-day sections the night before its T-day. The time is the deadline time in **Advanced settings** (23:59 unless you change it). A line under the field says which dates it filled.

Check the number. It is the academy's lesson number (M14, T14), which is not always your course's own lesson number. Every date can still be changed by hand, and nothing is saved until you select **Save assignment**.

The page does not fill a lesson the calendar does not have, such as a cancelled one, and says so. It fills only M-day and T-day sections. A section that meets on another day keeps an empty date: enter it by hand before you save. A section that has a date of its own under **Advanced settings** keeps that date, and the line under the field says so. Clear it there to use the filled date. If the term's calendar days are not loaded yet, the field is grayed out and says so. A site administrator loads them for the term.

## Make many assignments from a file

To make many assignments at once, for example a whole term of preflights, put them in a spreadsheet, one line for each assignment. On **Assignments**, select **Import many**.

1. Select **Download a template**. It has the columns this course needs and two example lines. Open it in your spreadsheet program and replace the examples.
2. Save it as **CSV UTF-8**, or as tab-separated text. Plain "CSV (Comma delimited)" in Excel can damage some characters, and the page refuses such a file.
3. Select **Choose a file** and choose it. Nothing is saved yet.
4. Read the table. Each line shows what will be made, and its due dates with where each date sits on the academy calendar ("the night before M3"). A line in red is not made. A warning in yellow does not stop a line, but read it: it usually means a date is in the wrong column or on the wrong lesson.
5. Select **Make**. The button says how many assignments it makes, and how many of them are published.

Each line is saved exactly as **Save assignment** on the form saves one. Every track and every section gets its due date, at the deadline time (23:59 unless you give a time). Cadets see each assignment in the usual seven days before its deadline.

**Choosing the same file again makes no copies.** A line whose title is already an assignment of this course is skipped, and the table says so. So if some lines had problems, fix only those lines and choose the whole file again.

### Columns

Only **title** and **kind** must be in the file. Leave a cell empty to use what the form uses for a new assignment. Column names may be in any case, with spaces or underscores. A column the page does not know refuses the whole file, so a misspelt name is found before anything is made.

| Column | What to write | If empty |
|---|---|---|
| `title` | The assignment's title. Each title must be different. | The line is not made. |
| `kind` | The kind, as the form names it: Preflight, Homework, Quiz, Lab, Exam, Project, Group project, Case study. | The line is not made. |
| `number` | The assignment number, which puts it in order in the list. | No number. |
| `points` | The points it is worth. Leave it empty for auto-graded questions: their points come from the questions. | The line is not made, except for auto-graded questions. |
| `due_m`, `due_t` | On a course with M-day and T-day sections: the date for each track. | No deadline, if both are empty. One alone is refused, as on the form. |
| `due` | On any other course: one date for every section. On an M-day and T-day course it is refused: use `due_m` and `due_t`, the same date in both if that is what you mean. | No deadline. |
| `due_before_lesson` | Instead of dates: an academy lesson number. The dates are filled as **Fill dates** on the form fills them, the night before that lesson for each track. Give dates or this, not both. If the term has that lesson on one track only (it was cancelled on the other), the line is not made: give `due_m` and `due_t` instead. | — |
| `time` | The deadline time, in Mountain time, like 23:59 or 5:59 PM. | 23:59 |
| `how` | How cadets do this work: a card's short name or its title. For a preflight: `ai`, `human`, `tutor`, `both`. For other kinds: `class`, `auto` (homework only), `elsewhere`. | The kind's usual card, as on the form. |
| `published` | yes or no. | no |
| `late` | yes or no: accept late work. | yes |
| `extra_credit` | yes or no. | no |
| `prog` | yes or no: counts at Prog. | no |
| `description` | A description cadets see. | None. |
| `tutor_id`, `tutor_link` | For the `tutor` or `both` card: the tutor's id and its claude.ai link. | A tutor line with no id is not made. |

Dates may be written 2027-01-11, or 1/11/2027 as a spreadsheet saves them (month first). If no date in the file shows that it is month first (a day above 12), the page warns once: a spreadsheet that writes the day first must use 2027-01-11. There is no `lesson` column: name it `number` for the order in the list, or `due_before_lesson` to fill the dates.

### An example

For a course with M-day and T-day sections, in Spring 2027:

```csv
title,kind,number,points,due_m,due_t,due_before_lesson,how,published,description
Preflight 3,Preflight,3,2,2027-01-11,2027-01-12,,ai,no,
Preflight 4,Preflight,4,2,2027-01-13,2027-01-14,,ai,no,
Preflight 5,Preflight,5,2,,,5,ai,no,
Homework 1,Homework,6,,2027-01-13,2027-01-14,,auto,no,Chapter 1 problems
Quiz 1,Quiz,7,10,2027-01-18,2027-01-19,,elsewhere,no,"Taken on Gradescope, in class"
```

The last cell has a comma in it, so it is in quotes. A spreadsheet program adds the quotes for you.

### What the page checks

- **Each date against the academy calendar.** A date that is not an M-day (for `due_m`) or a T-day (for `due_t`), or the night before one, gets a warning. So does an M-day date on one lesson and a T-day date on another. If the term's M-days and T-days are not loaded, the dates are not checked, and the page says so.
- **Everything the form checks**: the points, a real date and time, a date for each track, a tutor id for a tutor.
- **A new assignment with auto-graded questions cannot be published from the file.** It has no questions yet. Make it unpublished, add its questions, then publish it.
- **At most 200 lines** in one file.

Before it makes anything, the page reads the list of assignments again. If an assignment was made meanwhile, for example in another tab, the page shows the table again and makes nothing until you look. A line the database refuses is listed with the reason, and the other lines are still made.

## Write an expression question

An expression question has an answer such as `m*v^2/2`. The site marks it with fixed rules. No AI marks it.

1. On the Questions page, select **+ Add a question**.
2. Set the format to **Expression (symbolic)**.
3. In **Expected expression**, type the correct answer.
4. In **Variables an answer may use**, list the names, separated by commas. Use one to eight names. Each starts with a letter.
5. Optional: in **Variables that can be negative**, list any variable that can be below zero, such as a position or a charge.
6. Optional: in **Try an answer**, type a trial answer and select **Show how it is read**. Nothing is saved.

The expected expression can use `+ - * / ^`, round brackets, and these functions: sin, cos, tan, asin, acos, atan, sinh, cosh, tanh, sqrt, exp, ln, log10 and abs.

### How an answer is marked

The site works out the cadet's answer and your expression at the same fixed values and compares the numbers. So `x*2`, `2x` and `2*x` are the same answer, and `(x+1)^2` and `x^2+2x+1` are both right. It does not check that an answer is simplified.

- Every variable is tried on positive values only. A variable you list as able to be negative is tried on negative values too. With positive values only, `sqrt(x^2)` matches `x`.
- A difference smaller than about one part in a billion is not seen.
- Units, vectors and equations are not read. An answer is at most 200 characters.
- An answer the site cannot read is refused with a message. It costs the cadet no try.
- The key stays on the server. A cadet's browser never receives your expression.

### How a fraction is read

`1/2 m v^2` is read as one half times m times v squared. A plain number over a plain number, then a space, then the rest, is read that way.

Without the space, `1/2x` is refused, because it could mean two things. A cadet writes `1/(2*x)` or `(1/2)*x`. A fraction of two letters followed by more, such as `a/b c`, is also refused.

Powers group from the right, so `x^2^3` is `x^(2^3)`.

### The letters e and pi

In an expression, `e` and `pi` are the numbers 2.718… and 3.14159…. If you list `e` or `pi` in **Variables an answer may use**, it is your variable in that question. The number is then not available in the answer or the key, and the cadet's page shows a button for your variable.

A Greek letter and its Latin spelling, such as theta, count as one name. Listing both is refused.

### Many expression questions from a file

Use **Upload a problem file**, with `type` set to `expression`. Fill `expression`, `variables` (separated by `|`) and, if needed, `signed_variables`. The dry run shows how each expression is read. See **Add many questions from a CSV** below for every column.

## Add an image or an equation to a question

This is for a question answered on the site, such as one on a homework or a preflight.

### An image

1. On the Questions page, open the question.
2. Under **Image (optional)**, select a file. It must be an image of 5 MB or less. The page uploads it at once and shows it.
3. Select **Save question**.

You can also type an address in place of a file. It must start with `https://` and be on a Supabase address (`….supabase.co`) or on this site (`dfpm-physics.github.io`). Another address would show a broken image, so it is refused. Select **Remove the image** to take it off.

The file goes in the site's public image store. Anyone with its address can see it, so do not put a cadet's name or work in an image.

### An equation

Write an equation in the question or in a choice with LaTeX. LaTeX is a short way to type mathematics, such as `\frac{1}{2}mv^2` for one half m v squared. The cadet sees the typeset equation.

- In the line of text: put it between `\(` and `\)`, or between two `$` signs. For example `\(v = \frac{d}{t}\)` or `$F = ma$`.
- To show it on a line of its own, put it between `\[` and `\]`, or between `$$` and `$$`.
- A dollar sign: write `\$`. For example `It costs \$5.`. A `$` followed by a space, or money such as `$5 and $10`, also stays as written.
- If an equation cannot be read, the cadet sees what you typed, in red. Nothing else changes.

Links and images written in LaTeX are not shown. Check the question with **Preview as a student** before you publish.

## Add many questions from a CSV

A CSV file is a spreadsheet saved as plain text, with a comma between the columns. Use one to add many questions to an assignment at once. This works on an assignment whose questions are answered on the site, such as one set up as **Auto-graded questions**.

1. On **Assignments**, edit the assignment and select **Open the questions page**. The **Questions** button on the assignment's row opens the same page. When you save a new assignment of this kind, the page opens by itself.
2. On the Questions page, select **Upload a problem file** or **Import from CSV**. The next part says which.
3. Select a file, or paste its text into the box.
4. Select **Check the file (dry run)**. The page lists every row and what is wrong with it. It saves nothing.
5. When every row is good, select **Save these questions** (or **Write these questions**). If any row is wrong, nothing is saved. Correct the file and check it again.

Both tools only add questions. They never change or remove a question that is already there. The questions of a published assignment cannot be changed.

### Which tool to use

Use **Upload a problem file** for number, choice, select and expression questions. It is the stricter tool, and it records whether a person or an AI model wrote the answers.

Use **Import from CSV** only when you need a prose question. A prose question is one a person marks. The problem file cannot make one. Import from CSV records every answer as written by a person, so do not use it for answers an AI model wrote.

| | Upload a problem file | Import from CSV |
|---|---|---|
| Question types | number, choice, select, expression | the same, and prose |
| Column names | only its own names, in capitals or small letters | a few other names are also read, such as `question` for `prompt` |
| Who wrote the answers | the `written_by` column, or the page asks | always recorded as a person |
| Instructions for your own AI model | yes, under **Instructions to give your own AI model** | no |
| Example file | **Download an example file** | **Download the example** |

### Columns of a problem file

The first row names the columns. You need only the columns you use. `type`, `question` and `points` are required.

- `question_id`: a short name, such as `accel1`. Letters, digits, dot, dash and underscore. Leave it empty to get the next free name, such as `q4`.
- `type`: `number`, `choice` (one right answer), `select` (several right answers) or `expression` (the answer is a formula).
- `question`: the text the cadet reads. Every cadet gets the same numbers, so put the numbers in this text.
- `points`: 0 to 9999.99, with two decimals at most.
- `choices` (choice and select): the choices, separated by `|`. They get the letters a, b, c, and so on. Two to ten choices.
- `correct` (choice and select): the letters of the right choices, separated by `|`. For example `b` or `a|c`.
- `answer` (number): the correct value, as a plain number such as `9.8`, `-3`, `1e3` or `0`.
- `tolerance_percent` (number): how far from the answer, in percent, is still right. `2` means 2 percent.
- `tolerance_absolute` (number): how far from the answer, in the answer's own units, is still right. Required when the answer is 0.
- `unit`, `unit_aliases` (number): the unit, and other ways to write it, separated by `|`.
- `unit_rule` (number): `ignore`, `warn` or `require`. Empty means `ignore`.
- `sig_figs`, `sig_fig_rule` (number): how many significant figures, and `ignore`, `warn` or `require`.
- `unit_hint` (number): a unit shown to the cadet beside the answer box.
- `expression`, `variables`, `signed_variables` (expression): see **Write an expression question** above.
- `variant`: leave it empty. It is kept for a later version that gives each cadet different numbers.
- `written_by`: `human` or `ai`, who wrote the answers. If the file has no such column, the page asks.
- `image`: an image for the question. Write an allowed address (see **An image** above), or the name of an image file, such as `ramp.png`. Then select that file under **Image files** in the same window. Each file is uploaded only when the questions are saved. Leave the cell empty for no image.

An example. Each row is one question:

```csv
question_id,type,question,points,choices,correct,answer,tolerance_percent,tolerance_absolute,unit,expression,variables,written_by
vec,choice,Which of these is a vector quantity?,1,Speed|Velocity|Distance|Time,b,,,,,,,human
forces,select,Select every force that acts on a book at rest on a table.,2,Weight|Normal force|Friction|Thrust,a|b,,,,,,,human
accel,number,"A 2.0 kg cart is pushed by a net force of 6.0 N. What is its acceleration in m/s^2?",2,,,3,2,,m/s^2,,,human
net,number,"A crate slides at constant velocity. What is the net force on it, in newtons?",1,,,0,,0.01,N,,,human
energy,expression,A cart of mass m moves at speed v. Write its kinetic energy.,2,,,,,,,m*v^2/2,m|v,human
```

### Columns of an Import from CSV file

`format`, `prompt` and `points` are required.

- `qid`: the question's name. Leave it empty to get the next free name.
- `format`: `multiple_choice`, `multiple_select`, `numeric`, `symbolic` or `prose`.
- `prompt`: the text the cadet reads.
- `points`: 0 to 9999.99, with two decimals at most.
- `choices`: the choices, separated by `|`. They get the letters a, b, c, and so on.
- `correct`: the right choices, by letter or by their exact text, separated by `|`.
- `value`, `tol_abs`, `tol_pct`, `sig_figs`, `sig_fig_mode`, `unit`, `unit_aliases`, `unit_mode`, `unit_hint`: the same as the number columns of a problem file.
- `expression`, `variables`, `signed_variables`: the same as in a problem file.
- `reference`: for a prose question only. Text that tells the person who marks it what a good answer says.
- `figure_url`: an image for the question, the same as `image` in a problem file. The names `image`, `figure` and `picture` are also read.

A prose question is refused on an auto-checked assignment, because a machine never marks prose. An example:

```csv
qid,format,prompt,points,choices,correct,value,tol_pct,unit,reference
vec,multiple_choice,Which quantity is a vector?,1,Speed|Velocity|Distance|Time,Velocity,,,,
accel,numeric,"A 2.0 kg block is pushed by a net force of 6.0 N. What is its acceleration in m/s^2?",2,,,3.0,2,m/s^2,
why,prose,Explain in one sentence why the block speeds up.,2,,,,,,"A net force acts on it, so it accelerates."
```

### Images and equations in a file

The question and choice cells may hold LaTeX, the same as on the Questions page. A cell that holds a comma needs quotes around it.

The dry run checks every image. It refuses an address that is not allowed, a file name you did not select, a file that is not an image, and a file larger than 5 MB. The dry run shows each image's file name in its **Image** column. If a file cannot be uploaded, nothing is saved.

### Why a file is refused

If one row is wrong, the whole file is refused and nothing is saved. The dry run lists every wrong row at once, with the reason. Both tools refuse:

- a column name they do not know, a column named twice, or a missing required column. A name is never guessed.
- more than 500 questions, or more than 400,000 characters. Split the file.
- a file that is not saved as UTF-8. In Excel select **File**, **Save As**, then **CSV UTF-8 (Comma delimited)**.
- a row with more cells than the header. A cell that holds a comma needs quotes around it.
- a question name that is already used on this assignment, even by a retired question, or used twice in the file.
- a number that is not plain: no comma, no unit, no words, no fraction.
- points with more than two decimals.
- a correct value of 0 with no absolute tolerance, because a percentage of 0 is 0.
- a choice question with fewer than two choices, or a one-answer choice question with more than one right answer.

A problem file is also refused for:

- an Excel workbook (.xlsx). Save it as CSV first.
- columns separated by semicolons. Some spreadsheets do this in countries that write decimals with a comma.
- any cell that starts with `=` or `@`, or with `+` or `-` and is not a plain number. A spreadsheet runs such a cell as a formula. Write `0-x` or `(-x)*y` instead.
- a value in `variant`.
- every choice marked right on a select question.
- an answer the answer checker cannot read back.

A number question with no tolerance is not refused. Then only the exact answer is marked right. Upload a problem file warns you about this in the dry run. Import from CSV does not warn.

### Check answers an AI model wrote

An AI model can get an answer wrong. If an AI model wrote the answers in a file, a person must check each one before the assignment can be published. In the file, the `written_by` column says who wrote them. If the file has no such column, the page asks.

1. On the Questions page, select **Check them now** in the notice.
2. Work each problem yourself.
3. Tick a row only when you agree with the question, the answer and the range of answers that will be marked right.
4. Select **Mark the ticked answers as checked**.

Once every AI-written answer is checked, the notice no longer appears.

## Fix an expression question the Health page lists

**System health** is in the user menu and is open to directors. One of its lines is **Published expression question whose answer key cannot be read**.

The line means a published question has an expected expression or variable list that the checker cannot use. A cadet who answers it is told the question has a fault. Nothing is marked and no try is used, so the question cannot be worked at all.

Each row names the course, the assignment, the question and what is wrong with the key.

1. On **System health**, select the link on the row. It opens the assignment.
2. Open the Questions page and open that question.
3. Correct the expected expression or the variable list, then save.
4. Reload **System health**. The question leaves the list once its key reads.

The link opens the assignment, not the question, so look for the question named on the row.

If the line says the list could not be read, nothing has been checked. Reload the page. If the message stays, tell whoever manages the database.

## What an instructor sees on Assignments

An instructor can open **Assignments** and read it: the list, each row's dates and state, and the **Grade**, **Report** and **Launch tutor** buttons. They see only published assignments. They get no **New assignment**, **Edit** or **Remove**, and the page says that only directors change assignments. The database refuses an instructor's changes whatever the page shows.

Every assignment is edited here, including the ones entered on the older page. The older address, `lessons.html`, now forwards to this page, so an old bookmark or a link from an AI tutor build still lands in the right place. An assignment with cadet work can be removed from this page too: it asks you to hold a button for five seconds, after telling you how many submissions, grades and tutor reports go with it.
