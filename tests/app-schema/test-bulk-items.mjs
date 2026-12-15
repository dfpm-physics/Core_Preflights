// test-bulk-items.mjs — many assignments from one file (site/js/bulk-items.js), on the Assignments page.
//
// WHAT THIS DEFENDS
//   * The file is read the way the Questions page reads a CSV, and a column the import does not know refuses the whole file.
//   * Each row becomes the form the Assignments page would fill, and is checked by the form's own checks.
//   * A course with M-day and T-day sections needs a date for each track: one "due" date is refused, because that is
//     the mistake that puts T-day sections on the M-day deadline (CORE.md section 2).
//   * Every date is checked against the academy calendar (the term's M-days and T-days).
//   * A row is saved through createItem, so due_by_day is filled and each section gets its own due-date row.
//   * A rerun of the same file makes nothing new: a title that already exists is skipped.
//   * The template and the help's sample file both plan with no problems.
//
// WHAT THIS CANNOT PROVE
//   Offline, with a recording stub as window.db. It shows the writes the shipped module issues, not that the database
//   accepts them.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { check, eq, section, summary, installBrowser, REPO } from './harness.mjs';

installBrowser({ pathname: '/site/faculty/items.html' });

let RESPONSES = {};
let CALLS = [];
let SEQ = 0;
const stubFrom = (table) => {
  const state = { table, verb: 'select', payload: null, filters: {}, cols: null };
  const c = {};
  for (const m of ['eq', 'in', 'is', 'not', 'neq', 'gt', 'lt', 'gte', 'lte', 'order', 'limit', 'filter', 'or', 'range'])
    c[m] = (col, val) => { state.filters[col] = val; return c; };
  c.select = (cols) => { state.cols = cols; return c; };
  for (const verb of ['insert', 'update', 'upsert', 'delete'])
    c[verb] = (payload) => { state.verb = verb; state.payload = payload; CALLS.push({ table, verb, payload, filters: state.filters }); return c; };
  const result = (mode) => {
    const r = RESPONSES[`${table}.${state.verb}`];
    const data = typeof r === 'function' ? r(state, mode) : r;
    if (data && data.__error) return { data: null, error: data.__error };
    if (data === undefined) {
      if (state.verb === 'insert' && mode !== 'many') return { data: { id: `${table}-${++SEQ}` }, error: null };
      if ((state.verb === 'update' || state.verb === 'delete') && state.cols !== null && mode === 'many') return { data: [{ id: 'row-1' }], error: null, count: 1 };
      return { data: mode === 'many' ? [] : null, error: null, count: 0 };
    }
    return { data, error: null };
  };
  c.single = () => Promise.resolve(result('single'));
  c.maybeSingle = () => Promise.resolve(result('maybe'));
  c.then = (res, rej) => Promise.resolve(result('many')).then(res, rej);
  return c;
};
globalThis.window.db = { from: stubFrom };
globalThis.fetch = async () => ({ ok: false, json: async () => null });

const B = await import('../../site/js/bulk-items.js');
const I = await import('../../site/js/faculty-items.js');
const TD = await import('../../site/js/term-days.js');
const db = window.db;
const reset = (r = {}) => { RESPONSES = r; CALLS = []; SEQ = 0; };
const writesTo = (table, verb) => CALLS.filter(c => c.table === table && (!verb || c.verb === verb));
const read = (rel) => readFileSync(resolve(REPO, rel), 'utf8');

// Spring 2027 from the real calendar file: M3 meets 2027-01-12 and T3 meets 2027-01-13.
const calendar = JSON.parse(read('site/data/academic-calendar.json'));
const days = TD.teachingDaysFrom(TD.calendarTerm(calendar, 'spring-2027'));
const KINDS = [
  { id: 'preflight', label: 'Preflight', default_delivery: 'typed_response', default_grading: 'ai_drafted' },
  { id: 'homework', label: 'Homework', default_delivery: 'online_questions', default_grading: 'auto_checked' },
  { id: 'quiz', label: 'Quiz', default_delivery: 'elsewhere', default_grading: 'imported' },
];
const TWO = [{ id: 's-m', code: 'M1A', meeting_days: ['M'] }, { id: 's-t', code: 'T1A', meeting_days: ['T'] }];
const ONE = [{ id: 's-m', code: 'M1A', meeting_days: ['M'] }, { id: 's-m2', code: 'M2A', meeting_days: ['M'] }];
const plan = (text, o = {}) => B.planImport(text, { kinds: KINDS, sections: TWO, items: [], teachingDays: days, ...o });

/* ───────────────────────────────────────────────────────────────────────────────────────── */
section('reading cells');
{
  eq('ISO date', B.readDate('2027-01-11'), '2027-01-11');
  eq('a spreadsheet date, month first', B.readDate('1/11/2027'), '2027-01-11');
  eq('a two-digit year', B.readDate('1/11/27'), '2027-01-11');
  check('a date that does not exist is an error', !!B.readDate('2027-02-30').error);
  check('words are not a date', !!B.readDate('next Monday').error);
  eq('an empty date is empty', B.readDate(''), '');
  eq('a 24-hour time', B.readTime('23:59'), '23:59');
  eq('seconds a spreadsheet adds are dropped', B.readTime('23:59:00'), '23:59');
  eq('11:59 PM', B.readTime('11:59 PM'), '23:59');
  eq('12:30 am', B.readTime('12:30 am'), '00:30');
  check('25:00 is an error', !!B.readTime('25:00').error);
  eq('yes', B.readYesNo('Yes'), true);
  eq('n', B.readYesNo('n'), false);
  eq('empty is no answer', B.readYesNo(' '), null);
  eq('maybe is neither', B.readYesNo('maybe'), undefined);
  eq('a kind by its label, plural, any case', B.findKind(KINDS, 'preflights')?.id, 'preflight');
  eq('a kind by its id', B.findKind(KINDS, 'homework')?.id, 'homework');
  eq('a card by its id', B.findCard(KINDS[0], 'human')?.id, 'human');
  eq('a card by its title', B.findCard(KINDS[0], 'Both (cadets choose)')?.id, 'both');
  eq('a card the kind does not offer is not found', B.findCard(KINDS[2], 'auto'), null);
}

section('the header');
{
  check('an unknown column refuses the file', plan('title,kind,pionts\nA,Quiz,5\n').fileProblems.some(p => /pionts/.test(p)));
  check('"lesson" is refused and both meanings are named', plan('title,kind,lesson\nA,Quiz,3\n').fileProblems.some(p => /number.*due_before_lesson/.test(p)));
  check('no title column is refused', plan('kind,points\nQuiz,5\n').fileProblems.some(p => /title/.test(p)));
  check('a column twice is refused', plan('title,kind,due_m,M Due\nA,Quiz,,\n').fileProblems.some(p => /twice/.test(p)));
  check('an empty file is refused', plan('').fileProblems.length === 1);
  check('a header with no rows is refused', /no assignments/.test(plan('title,kind\n').fileProblems[0]));
  const many = 'title,kind\n' + Array.from({ length: B.MAX_ROWS + 1 }, (_, i) => `Q${i},Quiz`).join('\n');
  check('too many rows is refused', /at most/.test(plan(many).fileProblems[0]));
  const p = plan('﻿Title,Kind,Points,Due M,Due T\n"Quiz 1, part A",quiz,5,2027-01-11,2027-01-12\n');
  eq('a BOM, header names in any case and a quoted comma are read', p.rows[0]?.title, 'Quiz 1, part A');
  eq('that row may be made', p.rows[0]?.status, 'make');
  const t = plan('title\tkind\tpoints\tdue_m\tdue_t\nQuiz 2\tQuiz\t5\t2027-01-11\t2027-01-12\n');
  eq('a tab-separated file is read', t.rows[0]?.status, 'make');
}

section('two tracks: a date for each');
{
  const one = plan('title,kind,points,due\nQuiz 1,Quiz,5,2027-01-11\n').rows[0];
  eq('one "due" date in a two-track course is a problem', one.status, 'problem');
  check('the problem names due_m and due_t', one.problems.some(p => /due_m and due_t/.test(p)));
  const half = plan('title,kind,points,due_m\nQuiz 1,Quiz,5,2027-01-11\n').rows[0];
  check('an M date with no T date is refused, in the file\'s own words', half.status === 'problem' && half.problems.some(p => /due_m date and no due_t date/.test(p)));
  check('and not in the form\'s words about a tick box', !half.problems.some(p => /tick/.test(p)), half.problems.join(' '));
  const ok = plan('title,kind,points,due_m,due_t\nQuiz 1,Quiz,5,2027-01-11,2027-01-12\n').rows[0];
  eq('both dates: made', ok.status, 'make');
  eq('the form holds both', JSON.stringify(ok.form.dayDates), JSON.stringify({ M: '2027-01-11', T: '2027-01-12' }));
  check('the preview says where each sits on the calendar', /night before M3/.test(ok.datesText) && /night before T3/.test(ok.datesText), ok.datesText);
  eq('no warnings', ok.warnings.length, 0);
  const swapped = plan('title,kind,points,due_m,due_t\nQuiz 1,Quiz,5,2027-01-12,2027-01-11\n').rows[0];
  // 12 Jan is ON M3 and 11 Jan is ON T2, so each alone is a teaching day of its track; the lessons disagree, and that is said.
  check('dates in the wrong columns are warned about', swapped.warnings.some(w => /lesson 3 and the T-day date is lesson 2/.test(w)), JSON.stringify(swapped.warnings));
  const sat = plan('title,kind,points,due_m,due_t\nQuiz 1,Quiz,5,2027-01-16,2027-01-12\n').rows[0];
  check('a date on no teaching day is warned about', sat.warnings.some(w => /not a M-day or the night before/.test(w)), JSON.stringify(sat.warnings));
  eq('a warning does not stop the row', swapped.status, 'make');
  const shifted = plan('title,kind,points,due_m,due_t\nQuiz 1,Quiz,5,2027-01-11,2027-01-14\n').rows[0];
  check('an M lesson and a different T lesson are warned about', shifted.warnings.some(w => /lesson 3 and the T-day date is lesson 4/.test(w)), JSON.stringify(shifted.warnings));
  const mixed = plan('title,kind,points,due_m,due_t\nQuiz 1,Quiz,5,2027-01-13,2027-01-15\n').rows[0];
  check('a night-before M date with an on-the-day T date is warned about', mixed.warnings.some(w => /night before M4 and the T-day date is on T4/.test(w)), JSON.stringify(mixed.warnings));
  const filled = plan('title,kind,points,due_before_lesson\nQuiz 1,Quiz,5,3\n').rows[0];
  eq('due_before_lesson fills both tracks from the calendar', JSON.stringify(filled.form.dayDates), JSON.stringify({ M: '2027-01-11', T: '2027-01-12' }));
  check('and says to check the lesson number', filled.warnings.some(w => /academy's lesson number/.test(w)));
  // A lesson the term has on one track only (here M4 is taken out, T4 kept): the row is refused, never made with T alone.
  const noM4 = { ...days, days: days.days.filter(d => !(d.track === 'M' && d.n === 4)) };
  const half4 = plan('title,kind,points,due_before_lesson\nQuiz 1,Quiz,5,4\n', { teachingDays: noM4 }).rows[0];
  check('a lesson missing on one track refuses the row', half4.status === 'problem' && half4.problems.some(p => /no M-day this term/.test(p)), JSON.stringify(half4.problems));
  const dm = plan('title,kind,points,due_m,due_t\nQuiz 1,Quiz,5,1/11/2027,1/12/2027\n');
  check('slash dates that could be day first are warned about once', dm.fileWarnings.some(w => /month first/.test(w)));
  const dm2 = plan('title,kind,points,due_m,due_t\nQuiz 1,Quiz,5,1/13/2027,1/14/2027\n');
  check('not when a date shows it is month first', !dm2.fileWarnings.some(w => /month first/.test(w)));
  const both = plan('title,kind,points,due_m,due_t,due_before_lesson\nQuiz 1,Quiz,5,2027-01-11,2027-01-12,3\n').rows[0];
  check('dates and a lesson together is a problem', both.problems.some(p => /not both/.test(p)));
  const noDays = B.planImport('title,kind,points,due_before_lesson\nQuiz 1,Quiz,5,3\n', { kinds: KINDS, sections: TWO, teachingDays: null });
  check('with no calendar days, the file says the dates were not checked', noDays.fileWarnings.some(w => /not checked/.test(w)));
  check('and a lesson cannot be filled', noDays.rows[0].status === 'problem');
  const time = plan('title,kind,points,due_m,due_t,time\nQuiz 1,Quiz,5,2027-01-11,2027-01-12,5:59 PM\n').rows[0];
  eq('a time is read into the form', time.form.time, '17:59');
}

section('one track: one date');
{
  const r = plan('title,kind,points,due\nQuiz 1,Quiz,5,2027-01-11\n', { sections: ONE }).rows[0];
  eq('one "due" date in an M-only course: made', r.status, 'make');
  eq('it is the date for all sections', r.form.allDate, '2027-01-11');
  const m = plan('title,kind,points,due_m,due_t\nQuiz 1,Quiz,5,2027-01-11,2027-01-12\n', { sections: ONE }).rows[0];
  eq('due_m is used in an M-only course', m.form.allDate, '2027-01-11');
  check('and due_t is said to be unused', m.warnings.some(w => /no T-day sections/.test(w)));
  const odd = plan('title,kind,points,due\nQuiz 1,Quiz,5,2027-01-12\n', { sections: ONE }).rows[0];
  check('a date that is an M-day itself is fine (homework due in class)', odd.warnings.length === 0 && /on M3/.test(odd.datesText), JSON.stringify(odd));
  const sat = plan('title,kind,points,due\nQuiz 1,Quiz,5,2027-01-16\n', { sections: ONE }).rows[0];
  check('a Saturday is warned about', sat.warnings.some(w => /not a M-day/.test(w)));
  const none = plan('title,kind,points\nQuiz 1,Quiz,5\n', { sections: ONE }).rows[0];
  check('no date at all is warned about, not refused', none.status === 'make' && none.warnings.some(w => /no deadline/.test(w)));
}

section('the rest of a row');
{
  const r = plan('title,kind,points,due_m,due_t\nP,Nope,2,2027-01-11,2027-01-12\n').rows[0];
  check('an unknown kind names the kinds', r.status === 'problem' && /Preflight, Homework, Quiz/.test(r.problems.join(' ')));
  const c = plan('title,kind,how,points,due_m,due_t\nP,Preflight,paper,2,2027-01-11,2027-01-12\n').rows[0];
  check('an unknown way names the cards of that kind', c.problems.some(p => /ai \(AI-graded questions\)/.test(p) && /both \(Both\)/.test(p)), c.problems.join(' '));
  const d = plan('title,kind,points,due_m,due_t\nP,Preflight,2,2027-01-11,2027-01-12\n').rows[0];
  eq('no "how": the kind\'s own default card', d.form.delivery + '/' + d.form.grading, 'typed_response/ai_drafted');
  eq('the defaults of the form: late work accepted', d.form.lateAllowed, true);
  eq('not published', d.form.publish, false);
  const t = plan('title,kind,how,points,due_m,due_t\nP,Preflight,tutor,2,2027-01-11,2027-01-12\n').rows[0];
  check('a tutor with no tutor id is the form\'s own problem', t.problems.some(p => /tutor needs its id/.test(p)));
  const tp = plan('title,kind,how,points,due_m,due_t,tutor_id,published\nP,Preflight,tutor,2,2027-01-11,2027-01-12,lesson-03-abc,yes\n').rows[0];
  check('a published tutor with no link is refused', tp.problems.some(p => /tutor link before publishing/.test(p)));
  const h = plan('title,kind,points,published,due_m,due_t\nHW 1,Homework,10,yes,2027-01-11,2027-01-12\n').rows[0];
  check('auto-graded points are said to be unused', h.warnings.some(w => /set their own points/.test(w)));
  check('a new auto-graded assignment cannot be published (no questions yet)', h.problems.some(p => /Add the questions first/.test(p)));
  const bad = plan('title,kind,points,published,late,due_m,due_t\nQ,Quiz,5,maybe,yes,2027-01-11,2027-01-12\n').rows[0];
  check('a yes/no cell that is neither is a problem', bad.problems.some(p => /published column/.test(p)));
  const pts = plan('title,kind,points,due_m,due_t\nQ,Quiz,,2027-01-11,2027-01-12\n').rows[0];
  check('points are required, as on the form', pts.problems.some(p => /Enter the points/.test(p)));
  const extra = plan('title,kind,points\nQ,Quiz,5,oops\n').rows[0];
  check('a line with more cells than the header is a problem', extra.problems.some(p => /more cells/.test(p)));
}

section('a rerun makes no copies');
{
  const text = 'title,kind,points,due_m,due_t\nQuiz 1,Quiz,5,2027-01-11,2027-01-12\nQuiz 2,Quiz,5,2027-01-13,2027-01-14\n';
  const again = plan(text, { items: [{ title: 'quiz  1' }] });
  eq('a title that exists (any case or spacing) is skipped', again.rows[0].status, 'exists');
  eq('the other is made', again.rows[1].status, 'make');
  eq('counts', JSON.stringify(again.counts), JSON.stringify({ make: 1, exists: 1, problem: 0 }));
  const dup = plan('title,kind,points,due_m,due_t\nQuiz 1,Quiz,5,2027-01-11,2027-01-12\nQUIZ 1,Quiz,5,2027-01-13,2027-01-14\n');
  check('the same title twice in a file is a problem on the second', dup.rows[0].status === 'make' && dup.rows[1].status === 'problem' && /Line 2/.test(dup.rows[1].problems[0]));
  const ids = plan('title,kind,how,points,tutor_id,due_m,due_t\nA,Preflight,tutor,2,t-1,2027-01-11,2027-01-12\nB,Preflight,tutor,2,t-1,2027-01-13,2027-01-14\n');
  check('the same tutor id twice is a problem', ids.rows[1].problems.some(p => /same tutor id/.test(p)));
}

section('saving: the form\'s own save, with every date stored');
{
  reset();
  const p = plan('title,kind,points,due_m,due_t,published\nQuiz 1,Quiz,5,2027-01-11,2027-01-12,yes\nQuiz 2,Quiz,5,2027-01-13,2027-01-14,no\nBad,Nope,5,,,\n');
  const ctx = I.saveContext({ currentCourse: 'c-1', currentCourseCode: 'phys-356', currentOffering: 'co-1', user: { id: 'u-1' } }, TWO);
  let ticks = 0;
  const res = await B.makeAssignments(db, ctx, p, () => ticks++);
  eq('two rows tried, the problem row is not', res.length, 2);
  check('both made', res.every(r => r.made && !r.error), JSON.stringify(res));
  eq('progress after each row', ticks, 2);
  const offs = writesTo('assignment_offerings', 'insert');
  eq('two offerings inserted', offs.length, 2);
  const o = offs[0].payload;
  check('due_by_day holds an M and a T deadline (never empty)', !!o.due_by_day?.M && !!o.due_by_day?.T, JSON.stringify(o.due_by_day));
  eq('M is 23:59:59 Mountain on 11 Jan, in UTC', o.due_by_day.M, '2027-01-12T06:59:59.000Z');
  eq('T is 23:59:59 Mountain on 12 Jan', o.due_by_day.T, '2027-01-13T06:59:59.000Z');
  eq('due_at is the earliest (the M date)', new Date(o.due_at).toISOString(), '2027-01-12T06:59:59.000Z');
  eq('inserted unpublished, as the form does', o.is_published, false);
  eq('release is the rolling window (opens_at null)', o.opens_at ?? null, null);
  const rows = writesTo('assignment_due_dates', 'insert');
  eq('per-section due rows written for each assignment', rows.length, 2);
  const first = rows[0].payload;
  eq('one row per section', first.length, 2);
  eq('the M section has the M deadline', new Date(first.find(r => r.section_id === 's-m').due_at).toISOString(), '2027-01-12T06:59:59.000Z');
  eq('the T section has the T deadline', new Date(first.find(r => r.section_id === 's-t').due_at).toISOString(), '2027-01-13T06:59:59.000Z');
  const pub = writesTo('assignment_offerings', 'update').filter(c => c.payload && c.payload.is_published === true);
  eq('only the row marked published is published, after it is complete', pub.length, 1);

  reset({ 'assignments.insert': (s) => s.payload.title === 'Quiz 1' ? { __error: { message: 'duplicate key value violates unique constraint' } } : undefined });
  const res2 = await B.makeAssignments(db, ctx, plan('title,kind,points,due_m,due_t\nQuiz 1,Quiz,5,2027-01-11,2027-01-12\nQuiz 2,Quiz,5,2027-01-13,2027-01-14\n'), () => {});
  check('a refused row is reported with its reason', !res2[0].made && /duplicate|already/i.test(res2[0].error), JSON.stringify(res2[0]));
  check('and the next row is still made', res2[1].made);
}

section('the template and the help\'s sample');
{
  for (const [name, secs] of [['two-track', TWO], ['M-only', ONE]]) {
    const csv = B.templateCsv(KINDS, secs, days);
    const p = plan(csv, { sections: secs });
    check(`the ${name} template plans with no file problem`, !p.fileProblems.length, p.fileProblems.join(' '));
    check(`every ${name} template row may be made, with no warning`, p.rows.length === 2 && p.rows.every(r => r.status === 'make' && !r.warnings.length), JSON.stringify(p.rows.map(r => [r.status, r.problems, r.warnings])));
  }
  check('the two-track template has due_m and due_t', /^title,kind,number,points,due_m,due_t,how,published,description/.test(B.templateCsv(KINDS, TWO, days)));
  check('the one-track template has due', /^title,kind,number,points,due,how,/.test(B.templateCsv(KINDS, ONE, days)));
  const help = read('site/help/director-assignment-setup.md').replace(/\r\n/g, '\n');
  const at = help.indexOf('## Make many assignments from a file');
  check('the help has a section for it', at > 0);
  const sample = help.slice(at).match(/```csv\n([\s\S]*?)```/);
  check('the help has a sample file', !!sample);
  if (sample) {
    const p = plan(sample[1]);
    check('the help\'s sample plans with no file problem', !p.fileProblems.length, p.fileProblems.join(' '));
    check('every row of the help\'s sample may be made', p.rows.length > 0 && p.rows.every(r => r.status === 'make'), JSON.stringify(p.rows.map(r => [r.line, r.status, r.problems])));
  }
}

section('the page');
{
  const page = read('site/faculty/items.html');
  check('the page imports the module', /import \* as BULK from '\.\.\/js\/bulk-items\.js'/.test(page));
  check('only a director sees the import button', /isDirector\(\)[\s\S]{0,400}id="bulk-btn"/.test(page));
  check('making re-reads the list and plans again before it writes', /async function makeBulk[\s\S]*?I\.loadItems\([\s\S]*?BULK\.planImport\([\s\S]*?BULK\.makeAssignments\(/.test(page));
  check('the page offers the template', /BULK\.templateCsv\(/.test(page) && /triggerDownload\(/.test(page));
  check('the page links to the help section', /help\.html\?doc=assignment-setup/.test(page.slice(page.indexOf('id="bulk-modal"'))));
}

summary();
