// bulk-items.js — many assignments from one CSV or TSV file, on the Assignments page.
//
// Three steps, and only the last one writes:
//   readFile / parseCsv   the file into rows (the same reader the Questions page uses)
//   planImport            every row into the form the Assignments page would have filled, with its problems and warnings
//   makeAssignments       each row that may be made, through createItem: the save the form itself uses
//
// WHY THE FORM'S OWN SAVE. An offering made any other way gets an empty due_by_day and no per-section due-date rows, and an
// empty map silently puts every T-day section on the M-day deadline (CORE.md section 2). createItem builds the schedule with
// buildSchedule, which fills due_by_day and the per-section rows, so a row made here is stored exactly as the form stores it.
// The checks are the form's too (checkForm), so a row the form would refuse is refused here.
//
// A RERUN MAKES NO COPIES. A row whose title is already an assignment of this course offering is skipped, so a file run twice
// makes each assignment once. Two rows with one title in the same file are a problem, not two assignments.
//
// DOM-free, so the tests import it directly.

import { parseCsv } from './faculty-questions.js';

export { decodeUtf8Strict } from './faculty-questions.js';
import * as I from './faculty-items.js';
import * as TD from './term-days.js';

export const MAX_ROWS = 200;

/** The columns a file may have. The first name is the one the template and the help use; the rest are accepted too. */
export const COLUMNS = {
  title:             ['title', 'name', 'assignment'],
  kind:              ['kind', 'type'],
  number:            ['number', 'assignment_number', 'no'],
  points:            ['points', 'points_possible'],
  due:               ['due', 'due_date'],
  due_m:             ['due_m', 'm_due', 'due_m_day', 'm_day_due'],
  due_t:             ['due_t', 't_due', 'due_t_day', 't_day_due'],
  due_before_lesson: ['due_before_lesson', 'before_lesson'],
  time:              ['time', 'due_time', 'deadline_time'],
  how:               ['how', 'how_cadets_do_this_work', 'card'],
  published:         ['published', 'publish'],
  late:              ['late', 'late_work', 'accept_late_work'],
  extra_credit:      ['extra_credit', 'bonus'],
  prog:              ['prog', 'counts_at_prog'],
  description:       ['description'],
  tutor_id:          ['tutor_id'],
  tutor_link:        ['tutor_link'],
};

// "lesson" is refused on purpose: it could mean the order in the list or the academy lesson a deadline sits before, and a
// wrong guess moves every deadline. The message names both columns so the person picks one.
const AMBIGUOUS = {
  lesson: 'The column "lesson" could mean two things. Name it "number" for the order in the list, or "due_before_lesson" to fill the due dates from the academy calendar.',
};

const ALIAS = new Map(Object.entries(COLUMNS).flatMap(([key, names]) => names.map(n => [n, key])));

/** A header cell as a key: lower case, spaces and hyphens as underscores. */
export const headerKey = (h) => String(h ?? '').trim().toLowerCase().replace(/[?.:]+$/g, '').replace(/[\s\-/]+/g, '_');

const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/\([^)]*\)/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** A title as compared for duplicates: case and spacing do not make a new title. */
export const titleKey = (t) => String(t ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** yes / no, or null for an empty cell, or undefined for something that is neither. */
export function readYesNo(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (s === '') return null;
  if (['yes', 'y', 'true', '1', 'x'].includes(s)) return true;
  if (['no', 'n', 'false', '0'].includes(s)) return false;
  return undefined;
}

/**
 * A date cell as YYYY-MM-DD, or { error }. Takes 2027-01-12, 2027/1/12, and the 1/12/2027 or 1/12/27 that a spreadsheet
 * writes when it saves a date (month first, as a US spreadsheet does). An empty cell is ''.
 */
export function readDate(v) {
  const s = String(v ?? '').trim();
  if (s === '') return '';
  let y, m, d, hit;
  if ((hit = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/))) [, y, m, d] = hit;
  else if ((hit = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/))) { [, m, d, y] = hit; if (y.length === 2) y = '20' + y; }
  else return { error: `"${s}" is not a date. Write it like 2027-01-12.` };
  const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return I.isRealDate(iso) ? iso : { error: `"${s}" is not a real date.` };
}

/** A time cell as HH:MM (24 hours), or { error }. Takes 23:59, 23:59:00 and 11:59 PM. An empty cell is ''. */
export function readTime(v) {
  const s = String(v ?? '').trim();
  if (s === '') return '';
  const hit = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]\.?m\.?)?$/i);
  if (!hit) return { error: `"${s}" is not a time. Write it like 23:59.` };
  let h = Number(hit[1]);
  const ap = hit[3] ? hit[3][0].toLowerCase() : '';
  if (ap) { if (h < 1 || h > 12) return { error: `"${s}" is not a time.` }; h = (h % 12) + (ap === 'p' ? 12 : 0); }
  const t = `${String(h).padStart(2, '0')}:${hit[2]}`;
  return I.isRealTime(t) ? t : { error: `"${s}" is not a time.` };
}

/** The kind a cell names, by its id or its label (singular or plural, any case), or null. */
export function findKind(kinds, cell) {
  const s = norm(cell);
  if (!s) return null;
  return (kinds || []).find(k => {
    const id = norm(k.id), label = norm(k.label);
    return s === id || s === label || s === label + 's' || s === id + 's';
  }) || null;
}

/** The card a cell names, by its id or its title, among the cards this kind offers; null when none. */
export function findCard(kind, cell) {
  const s = norm(cell);
  if (!s) return null;
  return I.cardsFor(kind).filter(c => I.cardOffered(c, kind)).find(c => s === norm(c.id) || s === norm(c.title)) || null;
}

/** The names of the cards a kind offers, for a message: "ai (AI-graded questions), human (...)". */
export const cardChoices = (kind) => I.cardsFor(kind).filter(c => I.cardOffered(c, kind))
  .map(c => `${c.id} (${c.title.replace(/\s*\([^)]*\)/, '')})`).join(', ');

/**
 * How a due date sits on the academy calendar for one track: "on M14", "the night before M14", or null when it is neither.
 * `teachingDays` is the term's stored value (terms.teaching_days) or one made from academic-calendar.json.
 */
export function calendarPlace(teachingDays, track, date) {
  for (const day of TD.daysOf(teachingDays)) {
    if (day.track !== track) continue;
    if (TD.dayBefore(day.date) === date) return { n: day.n, before: true, text: `night before ${track}${day.n}` };
    if (day.date === date) return { n: day.n, before: false, text: `on ${track}${day.n}` };
  }
  return null;
}

/** The tracks (M, T) of a course's sections. A course whose sections meet on other days has none to check. */
const tracksOf = (sections) => TD.TRACKS.filter(t => I.meetingDays(sections).includes(t));

/**
 * Read the header line. Returns { keys: [column key or null per cell], problems: [] }.
 * An unknown column is a problem, not something to skip: a misspelled "pionts" must not quietly drop every row's points.
 */
export function readHeader(cells) {
  const keys = [], problems = [], seen = new Set();
  cells.forEach((cell, i) => {
    const h = headerKey(cell);
    if (h === '') { keys.push(null); return; }
    if (AMBIGUOUS[h]) { problems.push(AMBIGUOUS[h]); keys.push(null); return; }
    const key = ALIAS.get(h);
    if (!key) { problems.push(`Column ${i + 1}, "${String(cell).trim()}", is not a column this import knows. The columns are: ${Object.keys(COLUMNS).join(', ')}.`); keys.push(null); return; }
    if (seen.has(key)) { problems.push(`The column "${key}" appears twice.`); keys.push(null); return; }
    seen.add(key); keys.push(key);
  });
  if (!seen.has('title')) problems.push('The file needs a "title" column.');
  if (!seen.has('kind')) problems.push('The file needs a "kind" column.');
  return { keys, problems };
}

/**
 * Plan an import. Pure: nothing is read or written.
 *
 * @param {string} text   the file's text
 * @param {object} ctx    { kinds, sections, items (the course offering's assignments), teachingDays (or null) }
 * @returns {{ fileProblems: string[], fileWarnings: string[], rows: object[], counts: {make, exists, problem} }}
 *   Each row: { line, title, status: 'make' | 'exists' | 'problem', problems, warnings, form, kindLabel, cardTitle,
 *   pointsText, datesText, publish }. Only a 'make' row is made.
 */
export function planImport(text, { kinds = [], sections = [], items = [], teachingDays = null } = {}) {
  const out = { fileProblems: [], fileWarnings: [], rows: [], counts: { make: 0, exists: 0, problem: 0 } };
  const parsed = parseCsv(text);
  if (parsed.error) { out.fileProblems.push(parsed.error); return out; }
  if (!parsed.rows.length) { out.fileProblems.push('The file is empty.'); return out; }
  const head = readHeader(parsed.rows[0]);
  if (head.problems.length) { out.fileProblems.push(...head.problems); return out; }
  const body = parsed.rows.slice(1);
  if (!body.length) { out.fileProblems.push('The file has a header line and no assignments under it.'); return out; }
  if (body.length > MAX_ROWS) { out.fileProblems.push(`The file has ${body.length} assignments. Import at most ${MAX_ROWS} at a time.`); return out; }

  const daysLoaded = TD.daysOf(teachingDays).length > 0;
  const tracks = tracksOf(sections);
  const two = I.isTwoTrack(sections);
  if (!daysLoaded) out.fileWarnings.push('This term\'s M-days and T-days are not loaded, so the dates were not checked against the academy calendar.');
  // A slash date is read month first. If no slash date in the file has a second number (the day) above 12, it could be day
  // first just as well, and only the calendar check would notice; say so once.
  const slash = parsed.rows.slice(1).flat().map(c => String(c).trim().match(/^(\d{1,2})\/(\d{1,2})\/\d{2,4}$/)).filter(Boolean);
  if (slash.length && !slash.some(m => Number(m[2]) > 12)) {
    out.fileWarnings.push('Dates like 3/4/2027 are read month first (4 March 2027). If your spreadsheet writes the day first, write the dates as 2027-03-04 instead.');
  }
  if (!sections.length) out.fileWarnings.push('This course has no sections yet. A due date is stored for the course, and no section has a date of its own until sections are added.');

  const existing = new Set(items.map(it => titleKey(it.title)));
  const inFile = new Map();      // title key -> first line
  const tutorIds = new Map();    // tutor id -> first line

  body.forEach((cells, idx) => {
    const line = parsed.lines[idx + 1];
    const cell = {};
    head.keys.forEach((k, i) => { if (k) cell[k] = String(cells[i] ?? '').trim(); });
    if (cells.length > head.keys.length && cells.slice(head.keys.length).some(c => String(c).trim() !== '')) {
      cell._extra = true;
    }
    out.rows.push(planRow(line, cell, { kinds, sections, teachingDays, daysLoaded, tracks, two, existing, inFile, tutorIds }));
  });
  for (const r of out.rows) out.counts[r.status]++;
  return out;
}

function planRow(line, cell, env) {
  const { kinds, sections, teachingDays, daysLoaded, tracks, two, existing, inFile, tutorIds } = env;
  const problems = [], warnings = [];
  const title = cell.title || '';
  const row = { line, title, status: 'problem', problems, warnings, form: null, kindLabel: '', cardTitle: '', pointsText: '', datesText: '', publish: false };
  // The title first: a title that is already an assignment of this course is skipped whatever else the row says.
  if (title) {
    const key = titleKey(title);
    if (existing.has(key)) row.exists = true;
    else if (inFile.has(key)) problems.push(`Line ${inFile.get(key)} has the same title. Each title must be different.`);
    if (!inFile.has(key)) inFile.set(key, line);
  }
  if (cell._extra) problems.push('This line has more cells than the header has columns. A comma inside a cell needs quotes around the cell.');

  const kind = findKind(kinds, cell.kind);
  if (!cell.kind) problems.push('Give the kind.');
  else if (!kind) problems.push(`"${cell.kind}" is not a kind. Use one of: ${kinds.map(k => k.label).join(', ')}.`);
  if (kind) row.kindLabel = kind.label;

  let card = null;
  if (kind) {
    card = cell.how ? findCard(kind, cell.how) : I.defaultCardFor(kind);
    if (!card) problems.push(`"${cell.how}" is not a way a ${kind.label.toLowerCase()} can be done. Use one of: ${cardChoices(kind)}.`);
    else row.cardTitle = card.title;
  }

  const yn = {};
  for (const [k, dflt] of [['published', false], ['late', true], ['extra_credit', false], ['prog', false]]) {
    const v = readYesNo(cell[k]);
    if (v === undefined) problems.push(`"${cell[k]}" in the ${k} column is not yes or no.`);
    yn[k] = v == null ? dflt : v;
  }
  row.publish = yn.published;

  const time = readTime(cell.time);
  if (time.error) problems.push(time.error);
  const dates = {};
  for (const k of ['due', 'due_m', 'due_t']) {
    const d = readDate(cell[k]);
    if (d.error) problems.push(`${k}: ${d.error}`);
    else dates[k] = d;
  }

  if (!kind || !card) return finish(row);

  const form = {
    ...I.emptyForm(kind, sections),
    kindId: kind.id,
    title,
    description: cell.description || '',
    ...I.applyCard(card),
    points: cell.points ?? '',
    lateAllowed: yn.late,
    isBonus: yn.extra_credit,
    progIncluded: yn.prog,
    lessonNumber: cell.number || '',
    time: typeof time === 'string' && time ? time : I.DEFAULT_TIME,
    interactiveSlug: cell.tutor_id || '',
    interactiveUrl: cell.tutor_link || '',
    publish: yn.published,
  };
  const owned = I.pointsOwnedByQuestions(form.grading);
  if (owned && cell.points && Number(cell.points) !== 0) {
    warnings.push('Auto-graded questions set their own points, from the questions. The points in this row are not used.');
  }
  row.pointsText = owned ? 'From its questions' : (cell.points || '');
  if ((cell.tutor_id || cell.tutor_link) && !(form.delivery === 'interactive_tutor' || I.wantsTwoPaths(form))) {
    warnings.push('This row has a tutor id or link, but the way it is done has no tutor. They are not used.');
    form.interactiveSlug = ''; form.interactiveUrl = '';
  }

  // The due dates, as the form holds them. A two-track course takes due_m and due_t; one "due" date for both is refused,
  // because that is exactly the mistake that puts T-day sections on the M-day deadline.
  const anyDate = dates.due || dates.due_m || dates.due_t;
  if (cell.due_before_lesson) {
    if (anyDate) problems.push('Give due dates or due_before_lesson, not both.');
    else {
      const plan = TD.fillPlan(teachingDays, cell.due_before_lesson, I.meetingDays(sections), two, form.time);
      if (plan.problem) problems.push(plan.problem);
      else {
        if (two) form.dayDates = { ...form.dayDates, ...plan.dayDates };
        else form.allDate = plan.allDate || '';
        // fillPlan fills what it can: a lesson cancelled on one track leaves that track empty. A file has nobody watching
        // the form, so the row is refused rather than made with one track's deadline.
        const unfilled = tracks.filter(t => two ? !form.dayDates[t] : !form.allDate);
        if (unfilled.length) problems.push(`Academy lesson ${cell.due_before_lesson} has no ${unfilled.join(' or ')}-day this term, so not every track gets a date. Give due_m and due_t dates instead.`);
        warnings.push(`Dates filled from academy lesson ${cell.due_before_lesson}. Check that it is the academy's lesson number, which is not always your course's own.`);
      }
    }
  } else if (two) {
    if (dates.due) problems.push('This course has M-day and T-day sections, which are due on different days. Use the due_m and due_t columns (the same date in both if that is what you mean), not "due".');
    else if (!!dates.due_m !== !!dates.due_t) problems.push(`This line has a ${dates.due_m ? 'due_m' : 'due_t'} date and no ${dates.due_m ? 'due_t' : 'due_m'} date. Give both (the same date in both if that is what you mean), or neither for no deadline.`);
    form.dayDates = { ...form.dayDates, M: dates.due_m || '', T: dates.due_t || '' };
  } else {
    const one = tracks[0];
    const byTrack = one === 'M' ? dates.due_m : one === 'T' ? dates.due_t : '';
    const other = one === 'M' ? dates.due_t : one === 'T' ? dates.due_m : (dates.due_m || dates.due_t);
    if (dates.due && byTrack && dates.due !== byTrack) problems.push(`"due" and "due_${one.toLowerCase()}" give different dates. Give one.`);
    if (other) warnings.push(`This course has no ${one === 'M' ? 'T' : one === 'T' ? 'M' : 'M- or T'}-day sections, so that column's date is not used.`);
    form.allDate = dates.due || byTrack || '';
  }

  // The form's own checks, word for word. A new auto-graded assignment has no questions yet, so it cannot be published.
  const onlyMT = I.meetingDays(sections).every(d => TD.TRACKS.includes(d));
  // Its message about one track's date speaks of the form's tick box, which a file does not have; the file's own is above.
  for (const p of I.checkForm(form, { kinds, sections, noQuestions: form.delivery === 'online_questions' && owned })) {
    if (two && onlyMT && !cell.due_before_lesson && /are due on different days\. Enter a date for each/.test(p)) continue;
    problems.push(p);
  }

  // The academy calendar: each date must be on, or the night before, a teaching day of its own track.
  const placed = {};
  if (daysLoaded) {
    const eff = two ? I.effectiveDayDates(form, sections) : {};
    const pairs = two ? Object.entries(eff).filter(([t]) => TD.TRACKS.includes(t))
      : (form.allDate ? tracks.map(t => [t, form.allDate]) : []);
    for (const [t, d] of pairs) {
      if (!I.isRealDate(d)) continue;
      const p = calendarPlace(teachingDays, t, d);
      if (p) placed[t] = p;
      else warnings.push(`${TD.niceDate(d)} is not a ${t}-day or the night before one this term. Check the ${two ? `due_${t.toLowerCase()}` : 'due'} date.`);
    }
    if (two && placed.M && placed.T && placed.M.n !== placed.T.n) {
      warnings.push(`The M-day date is lesson ${placed.M.n} and the T-day date is lesson ${placed.T.n}. They are usually the same lesson.`);
    } else if (two && placed.M && placed.T && placed.M.before !== placed.T.before) {
      warnings.push(`The M-day date is ${placed.M.text} and the T-day date is ${placed.T.text}. Both are usually the night before, or both on the day.`);
    }
  }
  row.datesText = datesText(form, sections, placed);

  if (row.datesText === 'No date') warnings.push('No due date: this assignment has no deadline.');
  const tid = form.interactiveSlug.trim();
  if (tid) {
    if (tutorIds.has(tid)) problems.push(`Line ${tutorIds.get(tid)} has the same tutor id. Each tutor id is used once.`);
    else tutorIds.set(tid, line);
  }
  row.form = form;
  return finish(row);
}

function finish(row) {
  // A title that is already an assignment is skipped whatever else the row says: that is what makes a rerun safe.
  row.status = row.exists ? 'exists' : row.problems.length ? 'problem' : 'make';
  return row;
}

/** The dates of a planned row in words, with where each sits on the academy calendar. */
function datesText(form, sections, placed) {
  const at = form.time && form.time !== I.DEFAULT_TIME ? ` ${form.time}` : '';
  const where = (t) => placed[t] ? `, ${placed[t].text}` : '';
  if (I.isTwoTrack(sections)) {
    const eff = I.effectiveDayDates(form, sections);
    const parts = I.meetingDays(sections).filter(d => eff[d] && I.isRealDate(eff[d])).map(d => `${d}: ${TD.niceDate(eff[d])}${at}${where(d)}`);
    return parts.length ? parts.join('; ') : 'No date';
  }
  if (!form.allDate || !I.isRealDate(form.allDate)) return 'No date';
  const t = tracksOf(sections)[0];
  return `${TD.niceDate(form.allDate)}${at}${t ? where(t) : ''}`;
}

/**
 * Make every row the plan marks 'make', one at a time, through createItem. Rows are made in file order and a refusal does not
 * stop the rest: createItem removes whatever it had made of a refused row, so each row is made whole or not at all.
 *
 * @param {object} db
 * @param {object} saveCtx   I.saveContext(...)
 * @param {object} plan      planImport(...)
 * @param {function} [onRow] called after each row with (done, total)
 * @returns {Promise<object[]>} one result per row made or tried: { line, title, made, publishError, error }
 */
export async function makeAssignments(db, saveCtx, plan, onRow = () => {}) {
  const todo = plan.rows.filter(r => r.status === 'make');
  const results = [];
  for (const r of todo) {
    let res;
    try { res = await I.createItem(db, saveCtx, r.form); }
    catch (e) { res = { error: e }; }
    results.push({
      line: r.line, title: r.title, made: !res.error && !!res.offeringId,
      publishError: res.publishError ? I.publishErrorText(res.publishError) : '',
      error: res.error ? I.plainError(res.error) : '',
    });
    onRow(results.length, todo.length);
  }
  return results;
}

/** A CSV cell, quoted when it needs to be. */
const csvCell = (v) => /[",\r\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);

/**
 * A template for this course: its header and two example rows, using the course's own kinds and due-date columns.
 * A two-track course gets due_m and due_t; any other course gets due (the M-day date of the example, or the T-day one for a
 * course that meets only on T).
 */
export function templateCsv(kinds = [], sections = [], teachingDays = null) {
  const two = I.isTwoTrack(sections);
  // Example dates: the nights before academy lessons 3 and 4 of this term when its days are loaded, else fixed ones.
  const nights = (n, m, t) => { const r = TD.deadlinesForLesson(teachingDays, n); return [r.dates.M || m, r.dates.T || t]; };
  const [m1, t1] = nights(3, '2027-01-11', '2027-01-12');
  const [m2, t2] = nights(4, '2027-01-13', '2027-01-14');
  const dueCols = two ? ['due_m', 'due_t'] : ['due'];
  const header = ['title', 'kind', 'number', 'points', ...dueCols, 'how', 'published', 'description'];
  const pick = (id) => kinds.find(k => k.id === id) || null;
  const first = pick('preflight') || kinds[0] || { id: 'preflight', label: 'Preflight' };
  const second = pick('homework') || kinds.find(k => k !== first) || first;
  const rowFor = (kind, title, n, pts, m, t, desc) => {
    const card = I.defaultCardFor(kind);
    // Auto-graded questions take their points from the questions, so the example leaves that cell empty.
    if (card && I.pointsOwnedByQuestions(card.grading)) pts = '';
    return [title, kind.label, n, pts, ...(two ? [m, t] : [tracksOf(sections)[0] === 'T' ? t : m]), card?.id || '', 'no', desc];
  };
  const rows = [
    header,
    rowFor(first, `${first.label} 1`, 1, 2, m1, t1, ''),
    rowFor(second, `${second.label} 1`, 2, 10, m2, t2, 'Chapter 1 problems'),
  ];
  return rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
