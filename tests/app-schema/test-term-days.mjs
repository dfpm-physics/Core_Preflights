// test-term-days.mjs — a term's M-days and T-days (terms.teaching_days, migration 092) and the due dates they give.
//
// WHAT THIS DEFENDS
//   * What a term stores is copied from its entry in site/data/academic-calendar.json: only well-formed M and T days,
//     in date order, plus the cancelled days. A term with no teaching days stores nothing, never an empty list.
//   * "Due before lesson n" gives, for each track, the day BEFORE that track's lesson-n meeting (the deadline is the
//     night before), using calendar arithmetic so no time zone or DST change can move it.
//   * A cancelled or absent lesson is reported by name and never filled with a guess.
//   * Only M and T are filled; a section on another day is named, not filled.
//   * The real Spring 2027 calendar: M1 on 6 Jan 2027, T41 on 14 May 2027.
//   * Before migration 092 the read reports the missing column instead of failing the page.
//   * Courses and terms page: a new term picked from the calendar fills its fields and stores its days in the same
//     insert; a term made without a pick is written exactly as before; loading days into an existing term reports a
//     refusal (no row changed) as a refusal, never as success.
//
// WHAT THIS CANNOT PROVE
//   Offline: it shows what the shipped module computes and asks for, not that the database accepts the column.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { check, eq, section, summary, installBrowser, REPO } from './harness.mjs';
import * as TD from '../../site/js/term-days.js';

const calendar = JSON.parse(readFileSync(resolve(REPO, 'site/data/academic-calendar.json'), 'utf8'));

section('the calendar file');
const choices = TD.calendarTermChoices(calendar);
check('the file offers Spring 2027', choices.some(c => c.code === 'spring-2027'));
eq('newest term first', choices[0].code, [...choices].sort((a, b) => b.startsOn.localeCompare(a.startsOn))[0].code);
const spring = TD.calendarTerm(calendar, 'spring-2027');
check('Spring 2027 found by code', !!spring);
eq('an unknown code gives null', TD.calendarTerm(calendar, 'summer-1999'), null);

section('what a term stores');
const now = new Date('2026-12-04T12:00:00Z');
const stored = TD.teachingDaysFrom(spring, now);
eq('source is named', stored.source, 'academic-calendar.json');
eq('copied_at is the given time', stored.copied_at, '2026-12-04T12:00:00.000Z');
eq('every Spring 2027 teaching day is kept', stored.days.length, spring.days.length);
eq('first day is M1 on 6 Jan 2027', `${stored.days[0].track}${stored.days[0].n} ${stored.days[0].date}`, 'M1 2027-01-06');
const last = stored.days[stored.days.length - 1];
eq('last day is T41 on 14 May 2027', `${last.track}${last.n} ${last.date}`, 'T41 2027-05-14');
check('days are in date order', stored.days.every((d, i, a) => i === 0 || a[i - 1].date <= d.date));
check('only M and T tracks', stored.days.every(d => d.track === 'M' || d.track === 'T'));
eq('the description', TD.describeTeachingDays(stored), `M1 on 6 Jan 2027 to T41 on 14 May 2027, ${spring.days.length} teaching days`);

const messy = { days: [{ date: '2027-01-07', track: 'T', n: 1 }, { date: 'soon', track: 'M', n: 2 }, { date: '2027-01-06', track: 'M', n: 1 },
  { date: '2027-01-08', track: 'W', n: 2 }, { date: '2027-01-09', track: 'M', n: 0 }], cancelled: [{ date: '2027-01-12', track: 'M', n: 3, summary: 'M3 Canceled' }, { date: 'x' }] };
const cleaned = TD.teachingDaysFrom(messy, now);
eq('bad dates, other tracks and lesson 0 are dropped', cleaned.days.map(d => d.track + d.n).join(','), 'M1,T1');
eq('a cancelled day with a bad date is dropped', cleaned.cancelled.length, 1);
eq('a term with no teaching days stores nothing', TD.teachingDaysFrom({ days: [] }, now), null);
eq('no term stores nothing', TD.teachingDaysFrom(null, now), null);

section('the night before');
eq('day before a mid-month date', TD.dayBefore('2027-01-07'), '2027-01-06');
eq('day before the first of a month', TD.dayBefore('2027-03-01'), '2027-02-28');
eq('day before 1 Jan', TD.dayBefore('2027-01-01'), '2026-12-31');
eq('day before the US DST change (14 Mar 2027)', TD.dayBefore('2027-03-15'), '2027-03-14');
eq('day before in a leap year', TD.dayBefore('2028-03-01'), '2028-02-29');

section('due before a lesson, real Spring 2027');
const m14 = stored.days.find(d => d.track === 'M' && d.n === 14).date;
const t14 = stored.days.find(d => d.track === 'T' && d.n === 14).date;
const r14 = TD.deadlinesForLesson(stored, 14);
eq('M date is the night before M14', r14.dates.M, TD.dayBefore(m14));
eq('T date is the night before T14', r14.dates.T, TD.dayBefore(t14));
eq('the meeting days are reported', `${r14.meets.M} ${r14.meets.T}`, `${m14} ${t14}`);
eq('nothing missing', r14.missing.length, 0);
const r1 = TD.deadlinesForLesson(stored, 1);
eq('lesson 1 on M is due 5 Jan 2027', r1.dates.M, '2027-01-05');
eq('only the asked track is given', Object.keys(TD.deadlinesForLesson(stored, 14, ['T']).dates).join(), 'T');
eq('lesson 99 is missing on both', TD.deadlinesForLesson(stored, 99).missing.join(), 'M,T');
eq('lesson 0 is missing', TD.deadlinesForLesson(stored, 0).missing.join(), 'M,T');

section('a cancelled lesson is named, never guessed (Fall 2025 M7)');
const fall25 = TD.teachingDaysFrom(TD.calendarTerm(calendar, 'fall-2025'), now);
const r7 = TD.deadlinesForLesson(fall25, 7);
eq('M7 is missing', r7.missing.join(), 'M');
check('T7 is still filled', !!r7.dates.T);
eq('the cancellation is reported', r7.cancelled.length, 1);

section('what the Assignments form fills');
const two = TD.fillPlan(stored, '14', ['M', 'T'], true, '23:59');
eq('two tracks: both dates', JSON.stringify(two.dayDates), JSON.stringify({ M: TD.dayBefore(m14), T: TD.dayBefore(t14) }));
check('two tracks: no single date', two.allDate === undefined);
check('the note names the time and lesson', /Due 23:59 the night before lesson 14/.test(two.note));
check('the note says the dates can be changed', /you can change any date/.test(two.note));
const oneT = TD.fillPlan(stored, '14', ['T'], false);
eq('one track: the single date is that track\'s', oneT.allDate, TD.dayBefore(t14));
check('one track: no per-track dates', oneT.dayDates === undefined);
const withW = TD.fillPlan(stored, '14', ['M', 'T', 'W'], true);
check('a W section is named, not filled', /meet on W were not filled/.test(withW.note) && !('W' in withW.dayDates));
check('the note says a W date is still needed', /Enter their date by hand before you save/.test(withW.note));
check('no sections: a plain problem', /no M-day or T-day sections/.test(TD.fillPlan(stored, '3', [], false).problem));
check('only W sections: a plain problem', /no M-day or T-day sections/.test(TD.fillPlan(stored, '3', ['W'], false).problem));
check('not a number: a plain problem', /Type a lesson number from 1 to 41/.test(TD.fillPlan(stored, 'abc', ['M', 'T'], true).problem));
check('empty: a plain problem', /Type a lesson number/.test(TD.fillPlan(stored, '', ['M', 'T'], true).problem));
check('beyond the term: nothing filled', /Nothing was filled: the calendar has no M50 this term; the calendar has no T50 this term/.test(TD.fillPlan(stored, '50', ['M', 'T'], true).problem));
check('not loaded: a plain problem', /not loaded yet/.test(TD.fillPlan(null, '3', ['M', 'T'], true).problem));
const f7 = TD.fillPlan(fall25, '7', ['M', 'T'], true);
check('a cancelled track is named in the note', /M7 was cancelled/.test(f7.note) && !f7.dayDates.M && !!f7.dayDates.T);

section('reading the term of an offering');
function stubDb(result) {
  const calls = [];
  const c = { select: (s) => { calls.push(['select', s]); return c; }, eq: (k, v) => { calls.push(['eq', k, v]); return c; }, maybeSingle: () => Promise.resolve(result) };
  return { calls, from: (t) => { calls.push(['from', t]); return c; } };
}
const okDb = stubDb({ data: { terms: { code: 'spring-2027', label: 'Spring 2027', teaching_days: stored } }, error: null });
const ok = await TD.loadOfferingTermDays(okDb, 'off-1');
eq('reads course_offerings', okDb.calls[0][1], 'course_offerings');
eq('asks for the term\'s days', okDb.calls[1][1], 'terms(code, label, teaching_days)');
eq('by the offering id', okDb.calls[2].slice(1).join(), 'id,off-1');
eq('term code', ok.termCode, 'spring-2027');
check('days returned', ok.teachingDays === stored && !ok.missingColumn && !ok.error);
const nullDays = await TD.loadOfferingTermDays(stubDb({ data: { terms: { code: 'spring-2027', label: 'S', teaching_days: null } }, error: null }), 'off-1');
check('not loaded: null days, no error', nullDays.teachingDays === null && !nullDays.error && !nullDays.missingColumn);
const before = await TD.loadOfferingTermDays(stubDb({ data: null, error: { code: '42703', message: 'column terms_1.teaching_days does not exist' } }), 'off-1');
check('before migration 092: missingColumn, no error', before.missingColumn && !before.error);
const failed = await TD.loadOfferingTermDays(stubDb({ data: null, error: { code: '500', message: 'boom' } }), 'off-1');
check('any other failure is an error', !!failed.error && !failed.missingColumn);
check('no offering: nothing read', (await TD.loadOfferingTermDays(stubDb({}), null)).teachingDays === null);

section('the Courses and terms page: the calendar file');
const fetchOk = async (url, opt) => ({ ok: true, status: 200, json: async () => calendar, url, opt });
const lc = await TD.loadCalendar(fetchOk);
check('a good file loads', lc.calendar === calendar && !lc.error);
check('a 404 is an error with the status', /\(404\)/.test((await TD.loadCalendar(async () => ({ ok: false, status: 404 }))).error.message));
check('a file with no terms is an error', /no terms/.test((await TD.loadCalendar(async () => ({ ok: true, json: async () => ({}) }))).error.message));
check('a network failure is an error, not a throw', /could not be read/.test((await TD.loadCalendar(async () => { throw new Error('offline'); })).error.message));

section('the Courses and terms page: a new term from the calendar');
const form = TD.termFormFrom(spring);
eq('code, name and dates come from the file', `${form.code}|${form.label}|${form.startsOn}|${form.endsOn}`, 'spring-2027|Spring 2027|2027-01-06|2027-05-14');
eq('no pick: nothing filled', TD.termFormFrom(null), null);
check('the note says the days are stored', /Its days are stored with the term: M1 on 6 Jan 2027 to T41 on 14 May 2027/.test(TD.pickNote(spring, true)));
check('before 092 the note says they are not stored', /not stored/.test(TD.pickNote(spring, false)));
check('fall 2025 note names its cancelled day', /1 cancelled day is noted/.test(TD.pickNote(TD.calendarTerm(calendar, 'fall-2025'), true)));
eq('no pick: no note', TD.pickNote(null, true), '');
check('a term with no days says none are stored', /no M-days or T-days/.test(TD.pickNote({ code: 'x', label: 'X', days: [] }, true)));

// faculty-terms.js reaches the browser's client when it loads; give it an empty one (each call below passes its own db).
installBrowser({ pathname: '/site/faculty/terms.html' });
globalThis.window.db = globalThis.window.db || {};
const T = await import('../../site/js/faculty-terms.js');
function insertDb() {
  const calls = [];
  const c = { insert: (row) => { calls.push(['insert', row]); return c; }, select: () => c, single: () => Promise.resolve({ data: { id: 't-1' }, error: null }) };
  return { calls, from: (t) => { calls.push(['from', t]); return c; } };
}
const withDays = insertDb();
await T.createTerm(withDays, { ...form, teachingDays: stored });
check('a picked term stores its days in the same insert', withDays.calls[1][1].teaching_days === stored && withDays.calls[1][1].code === 'spring-2027');
const without = insertDb();
await T.createTerm(without, { code: 'summer-2027', label: 'Summer 2027', startsOn: '', endsOn: '' });
check('a term made without a pick is written exactly as before', !('teaching_days' in without.calls[1][1]) && Object.keys(without.calls[1][1]).join() === 'code,label,starts_on,ends_on');

section('the Courses and terms page: loading days into a term that exists');
function listDb(result) {
  const c = { select: () => Promise.resolve(result) };
  return { from: () => c };
}
const lt = await TD.loadTermsDays(listDb({ data: [{ id: 'a', teaching_days: stored }, { id: 'b', teaching_days: null }, { id: 'c', teaching_days: { days: [] } }], error: null }));
check('loaded days by term id', lt.available && lt.byId.a === stored && lt.byId.b === null && lt.byId.c === null);
const lt0 = await TD.loadTermsDays(listDb({ data: null, error: { code: '42703', message: 'column terms.teaching_days does not exist' } }));
check('before 092: not available, no error', !lt0.available && !lt0.error);
check('a missing OTHER column is a real error, not "before 092"', !TD.columnMissing({ code: '42703', message: 'column terms.label does not exist' }));
check('PostgREST: an unknown teaching_days in a write body counts', TD.columnMissing({ code: 'PGRST204', message: "Could not find the 'teaching_days' column of 'terms' in the schema cache" }));
check('PostgREST: an unknown OTHER column in a write body does not', !TD.columnMissing({ code: 'PGRST204', message: "Could not find the 'label' column of 'terms' in the schema cache" }));
const lt1 = await TD.loadTermsDays(listDb({ data: null, error: { code: '500', message: 'boom' } }));
check('another failure: not available, with the error', !lt1.available && !!lt1.error);

function updateDb(result) {
  const calls = [];
  const c = { update: (v) => { calls.push(['update', v]); return c; }, eq: (k, v) => { calls.push(['eq', k, v]); return c; }, select: (s) => { calls.push(['select', s]); return Promise.resolve(result); } };
  return { calls, from: (t) => { calls.push(['from', t]); return c; } };
}
const up = updateDb({ data: [{ id: 't-1' }], error: null });
check('an administrator\'s load succeeds', !(await TD.saveTermDays(up, 't-1', stored)).error);
eq('it updates terms', up.calls[0][1], 'terms');
check('it writes only teaching_days', Object.keys(up.calls[1][1]).join() === 'teaching_days' && up.calls[1][1].teaching_days === stored);
eq('for that one term', up.calls[2].slice(1).join(), 'id,t-1');
const refused = await TD.saveTermDays(updateDb({ data: [], error: null }), 't-1', stored);
check('no row changed is a refusal, not success', /Only a site administrator/.test(refused.error?.message || ''));
check('a database error is returned', (await TD.saveTermDays(updateDb({ data: null, error: { code: '23514', message: 'terms_teaching_days_ck' } }), 't-1', stored)).error.code === '23514');
check('nothing to store: refused before any write', /no days/.test((await TD.saveTermDays(updateDb({}), 't-1', null)).error.message));
const confirmText = TD.replaceConfirmText('Spring 2027', stored, spring);
check('replacing asks, and says no assignment date changes', /already holds/.test(confirmText) && /No assignment date changes/.test(confirmText));

section('the Courses and terms page itself');
const page = readFileSync(resolve(REPO, 'site/faculty/terms.html'), 'utf8');
check('imports term-days.js', /import \* as TD from '\.\.\/js\/term-days\.js'/.test(page));
check('the guided new-term part offers the calendar', /calPickHtml\('su-t'/.test(page));
check('the separate new-term form offers the calendar', /calPickHtml\('t'\)/.test(page));
check('the calendar and the days are loaded for administrators only', /isAdmin\(\) \? loadCalendarBits\(\) : null/.test(page));
check('the load-days card is for administrators only, and only after 092', /if \(!isAdmin\(\) \|\| !termDays\.available\) return '';/.test(page));
check('days are stored only when the database can hold them', /termDays\.available && cal && val\(id\)/.test(page));
check('a failure loading the calendar bits cannot stop the page', /catch \(e\) \{\s*console\.error\('calendar bits'/.test(page));
const items = readFileSync(resolve(REPO, 'site/faculty/items.html'), 'utf8');
check('Fill dates never writes the assignment number', !/i-num'\)\.value = n/.test(items));
check('Fill dates names a section date that still applies', /a date of its own under More options, which still applies/.test(items));

section('the migration');
const sql = readFileSync(resolve(REPO, 'supabase/migrations/app/092_term_teaching_days.sql'), 'utf8');
check('adds terms.teaching_days as jsonb', /ALTER TABLE terms\s+ADD COLUMN teaching_days jsonb;/.test(sql));
check('has a shape check', /terms_teaching_days_ck/.test(sql));
check('adds no policy', !/CREATE POLICY|ALTER POLICY|GRANT /i.test(sql.replace(/--.*$/gm, '')));
const rb = readFileSync(resolve(REPO, 'supabase/migrations/app/rollback/092_term_teaching_days_ROLLBACK.sql'), 'utf8');
check('rollback refuses to lose loaded days without the flag', /prep\.rollback_loses_rows/.test(rb) && /teaching_days IS NOT NULL/.test(rb));

summary();
