// term-days.js — the M-days and T-days of a term (terms.teaching_days), and the deadlines they give.
//
// Which calendar dates are M-days and T-days comes from the academy calendar, never from a rule: days are cancelled and
// the gaps are uneven. scripts/calendar/build_academic_calendar.py turns the published calendar into
// site/data/academic-calendar.json; when a term is made, its entry there is copied into terms.teaching_days
// (migration app/092), so every course in that term reads the same days from the database.
//
// A preflight is due at the deadline time (23:59 by default) on the evening BEFORE the lesson meets for that track.
// The academy's lesson number is not always a course's own lesson number (a course's Graded Reviews can sit off the
// academy grid), so a date filled from here is a starting point the person can still change.
// DOM-free, so the tests import it directly.

export const CALENDAR_URL = '../data/academic-calendar.json';
export const SOURCE_NAME = 'academic-calendar.json';
export const TRACKS = ['M', 'T'];

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The terms the calendar file holds, newest first: [{code, label, startsOn, endsOn, slots}]. */
export function calendarTermChoices(calendar) {
  const terms = Array.isArray(calendar?.terms) ? calendar.terms : [];
  return terms.filter(t => t && t.code)
    .map(t => ({ code: t.code, label: t.label || t.code, startsOn: t.starts_on || null, endsOn: t.ends_on || null, slots: t.lesson_slots ?? null }))
    .sort((a, b) => String(b.startsOn || '').localeCompare(String(a.startsOn || '')));
}

/** One term's entry in the calendar file, by its code, or null. */
export function calendarTerm(calendar, code) {
  const terms = Array.isArray(calendar?.terms) ? calendar.terms : [];
  return terms.find(t => t && t.code === code) || null;
}

/**
 * The value to store in terms.teaching_days for one calendar term. Only well-formed days are kept, in date order.
 * Returns null when the term has no teaching days at all, so a bad file never stores an empty list.
 */
export function teachingDaysFrom(calTerm, now = new Date()) {
  if (!calTerm || !Array.isArray(calTerm.days)) return null;
  const days = calTerm.days
    .filter(d => d && ISO_DATE.test(String(d.date)) && TRACKS.includes(d.track) && Number.isInteger(d.n) && d.n > 0)
    .map(d => ({ date: d.date, track: d.track, n: d.n, soc: d.soc || null }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.track.localeCompare(b.track));
  if (!days.length) return null;
  const cancelled = (Array.isArray(calTerm.cancelled) ? calTerm.cancelled : [])
    .filter(c => c && ISO_DATE.test(String(c.date)))
    .map(c => ({ date: c.date, track: TRACKS.includes(c.track) ? c.track : null, n: Number.isInteger(c.n) ? c.n : null, summary: String(c.summary || '') }));
  return { source: SOURCE_NAME, copied_at: now.toISOString(), days, cancelled };
}

/** The days held in a stored value, or [] when it is missing or not the expected shape. */
export const daysOf = (teachingDays) => (teachingDays && Array.isArray(teachingDays.days) ? teachingDays.days : []);

/** "M1 on 6 Jan 2027 to T41 on 14 May 2027, 82 teaching days", or '' when nothing is loaded. */
export function describeTeachingDays(teachingDays) {
  const days = daysOf(teachingDays);
  if (!days.length) return '';
  const first = days[0], last = days[days.length - 1];
  return `${first.track}${first.n} on ${niceDate(first.date)} to ${last.track}${last.n} on ${niceDate(last.date)}, ${days.length} teaching days`;
}

/** The day before an ISO date, as an ISO date. Calendar arithmetic only, so no time zone can move it. */
export function dayBefore(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() - 1);
  return t.toISOString().slice(0, 10);
}

/**
 * The due dates for academy lesson `n`: for each track asked for, the evening before that track's meeting.
 * Returns { dates: {M: 'YYYY-MM-DD', ...}, meets: {M: 'YYYY-MM-DD', ...}, missing: ['M', ...], cancelled: [...] }.
 * A track the term has no lesson `n` for is listed in `missing`; a cancelled one is also in `cancelled`.
 */
export function deadlinesForLesson(teachingDays, n, tracks = TRACKS) {
  const num = Number(n);
  const out = { dates: {}, meets: {}, missing: [], cancelled: [] };
  if (!Number.isInteger(num) || num < 1) { out.missing = [...tracks]; return out; }
  const days = daysOf(teachingDays);
  const cancelled = Array.isArray(teachingDays?.cancelled) ? teachingDays.cancelled : [];
  for (const track of tracks) {
    const day = days.find(d => d.track === track && d.n === num);
    if (day) { out.meets[track] = day.date; out.dates[track] = dayBefore(day.date); continue; }
    out.missing.push(track);
    const c = cancelled.find(x => x.track === track && x.n === num);
    if (c) out.cancelled.push(c);
  }
  return out;
}

/**
 * What the Assignments form fills for "Due before lesson n".
 * `sectionDays` is every day the course's sections meet; `twoTrack` is true when they include both M and T.
 * Returns { problem } when nothing can be filled, else
 * { dayDates: {M, T} (two-track only), allDate (one track only), note }.
 * Days other than M and T are never filled: the calendar has no such track.
 */
export function fillPlan(teachingDays, n, sectionDays, twoTrack, time = '23:59') {
  if (!daysOf(teachingDays).length) return { problem: 'This term\'s M-days and T-days are not loaded yet.' };
  const text = String(n ?? '').trim();
  const max = Math.max(...daysOf(teachingDays).map(d => d.n));
  if (!/^\d{1,3}$/.test(text) || Number(text) < 1) return { problem: `Type a lesson number from 1 to ${max}.` };
  const num = Number(text);
  const held = [...new Set(sectionDays || [])];
  const tracks = TRACKS.filter(t => held.includes(t));
  const others = held.filter(d => !TRACKS.includes(d));
  if (!tracks.length) return { problem: 'This course has no M-day or T-day sections yet, so there is no track to fill. Add its sections first.' };
  const r = deadlinesForLesson(teachingDays, num, tracks);
  const why = (track) => {
    const c = r.cancelled.find(x => x.track === track);
    return c ? `${track}${num} was cancelled (${c.summary || niceDate(c.date)})` : `the calendar has no ${track}${num} this term`;
  };
  if (!Object.keys(r.dates).length) return { problem: `Nothing was filled: ${r.missing.map(why).join('; ')}.` };
  const said = Object.keys(r.dates).map(t => `${t}-day sections on ${niceDate(r.dates[t])}`).join(', ');
  const parts = [`Due ${time} the night before lesson ${num}: ${said}.`];
  if (r.missing.length) parts.push(`Not filled: ${r.missing.map(why).join('; ')}.`);
  if (others.length) parts.push(`Sections that meet on ${others.join(', ')} were not filled. Enter their date by hand before you save.`);
  parts.push('Check the lesson number matches the academy\'s; you can change any date.');
  const out = { note: parts.join(' ') };
  if (twoTrack) out.dayDates = { ...r.dates };
  else out.allDate = r.dates[tracks[0]] || '';
  return out;
}

/** True when the database has not yet been given the column (migration 092 not applied). */
// Only an error about teaching_days itself counts: a missing OTHER column is a real fault and must show as one.
export const columnMissing = (error) => !!error && /teaching_days/.test(String(error.message || '')) && (
  error.code === '42703' || error.code === 'PGRST204' || /(does not exist|could not find)/i.test(String(error.message || '')));

/**
 * Read the term of one course offering and its days.
 * Returns { termCode, termLabel, teachingDays (or null), missingColumn, error }.
 * `missingColumn` is true only when migration 092 is not applied; the caller then offers nothing and says so.
 */
export async function loadOfferingTermDays(db, courseOfferingId) {
  const none = { termCode: null, termLabel: null, teachingDays: null, missingColumn: false, error: null };
  if (!courseOfferingId) return none;
  const r = await db.from('course_offerings').select('terms(code, label, teaching_days)').eq('id', courseOfferingId).maybeSingle();
  if (r.error) return columnMissing(r.error) ? { ...none, missingColumn: true } : { ...none, error: r.error };
  const t = r.data?.terms || null;
  return { ...none, termCode: t?.code || null, termLabel: t?.label || null, teachingDays: daysOf(t?.teaching_days).length ? t.teaching_days : null };
}

/* ── The Courses and terms page (an administrator makes terms and loads their days) ─────────────── */

/** Fetch the calendar file. Returns { calendar } or { error }. `fetchFn` is for the tests. */
export async function loadCalendar(fetchFn = globalThis.fetch, url = CALENDAR_URL) {
  try {
    const r = await fetchFn(url, { cache: 'no-cache' });
    if (!r.ok) return { calendar: null, error: { message: `The academy calendar file could not be read (${r.status}).` } };
    const calendar = await r.json();
    return Array.isArray(calendar?.terms) ? { calendar, error: null } : { calendar: null, error: { message: 'The academy calendar file has no terms.' } };
  } catch (e) {
    return { calendar: null, error: { message: 'The academy calendar file could not be read: ' + (e?.message || e) } };
  }
}

/**
 * The days each term holds, by term id. Returns { available, byId, error }.
 * `available` is false only when migration 092 is not applied: the page then offers no loading at all.
 */
export async function loadTermsDays(db) {
  const r = await db.from('terms').select('id, teaching_days');
  if (r.error) return columnMissing(r.error) ? { available: false, byId: {}, error: null } : { available: false, byId: {}, error: r.error };
  const byId = {};
  for (const row of r.data || []) byId[row.id] = daysOf(row.teaching_days).length ? row.teaching_days : null;
  return { available: true, byId, error: null };
}

/**
 * Store (or replace) one term's days. Only an administrator may change a term, and the database answers anybody else
 * with no error and no row, so a missing row is reported as a refusal rather than as success.
 */
export async function saveTermDays(db, termId, teachingDays) {
  if (!termId || !daysOf(teachingDays).length) return { error: { message: 'There are no days to store.' } };
  const r = await db.from('terms').update({ teaching_days: teachingDays }).eq('id', termId).select('id');
  if (r.error) return { error: r.error };
  if (!(r.data || []).length) return { error: { message: 'Nothing was changed. Only a site administrator can load a term\'s days.' } };
  return { error: null };
}

/** What the new-term form fills from one calendar term: { code, label, startsOn, endsOn }. */
export function termFormFrom(calTerm) {
  if (!calTerm) return null;
  return { code: calTerm.code || '', label: calTerm.label || calTerm.code || '', startsOn: calTerm.starts_on || '', endsOn: calTerm.ends_on || '' };
}

/** The line under the calendar choice on a new-term form. `canStore` is false before migration 092. */
export function pickNote(calTerm, canStore) {
  if (!calTerm) return '';
  const value = teachingDaysFrom(calTerm);
  if (!value) return `${calTerm.label || calTerm.code} has no M-days or T-days in the calendar file, so none will be stored.`;
  const said = describeTeachingDays(value);
  const cancelled = value.cancelled.length ? ` ${value.cancelled.length} cancelled ${value.cancelled.length === 1 ? 'day is' : 'days are'} noted.` : '';
  return canStore
    ? `Filled from the academy calendar. Its days are stored with the term: ${said}.${cancelled} Check the fields before you save.`
    : `Filled from the academy calendar. Check the fields before you save. (The database cannot hold the M-days and T-days yet, so they are not stored.)`;
}

/** The confirmation text before replacing a term's loaded days. */
export function replaceConfirmText(termLabel, held, calTerm) {
  const next = describeTeachingDays(teachingDaysFrom(calTerm));
  return `${termLabel} already holds its M-days and T-days (${describeTeachingDays(held)}).\n\n` +
    `Replace them with ${calTerm.label || calTerm.code} from the academy calendar (${next})?\n\n` +
    'No assignment date changes. Dates already filled on assignments stay as they are.';
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** '2027-01-06' -> '6 Jan 2027'. */
export function niceDate(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return y && m && d ? `${d} ${MONTHS[m - 1]} ${y}` : String(iso);
}
