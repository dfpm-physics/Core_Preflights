// test-faculty-items.mjs — the item entry page's data layer (site/js/faculty-items.js).
//
// WHAT THIS DEFENDS
//   * Nothing the page writes is ever published, and every new item carries the marker that holds
//     it back (docs/decisions/V2-DATA-MODEL.md section 1).
//   * No code branches on kind. Kind only prefills delivery and grading, from data.
//   * Only (delivery, grading) pairs migration 077 accepts (027's list plus ai_drafted) are offered. The test reads that file.
//   * Deadlines come out as 23:59:59 Mountain time stored as UTC, from ANY browser zone, through the
//     older editor's own helpers (imported, not copied).
//   * A removal with submissions or grades is refused, with the counts, before anything is deleted.
//
// WHAT THIS CANNOT PROVE
//   Offline, with a recording stub as window.db. It shows which queries and writes the shipped module
//   issues, not that the database accepts them. tests/browser-harness/v2-items-entry.mjs does that on
//   staging, with a real browser and a real signed-in director.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { check, eq, section, summary, installBrowser, REPO } from './harness.mjs';

installBrowser({ pathname: '/site/faculty/items.html' });

let RESPONSES = {};
let CALLS = [];
let SEQ = 0;

const stubFrom = (table) => {
  const state = { table, verb: 'select', payload: null, filters: {}, cols: null, opts: null };
  const c = {};
  for (const m of ['eq', 'in', 'is', 'not', 'neq', 'gt', 'lt', 'gte', 'lte', 'order', 'limit', 'filter', 'or', 'range'])
    c[m] = (col, val) => { state.filters[col] = val; return c; };
  c.select = (cols, opts) => { state.cols = cols; state.opts = opts || null; return c; };
  for (const verb of ['insert', 'update', 'upsert', 'delete'])
    c[verb] = (payload) => { state.verb = verb; state.payload = payload; CALLS.push({ table, verb, payload, filters: state.filters }); return c; };
  const result = (mode) => {
    const r = RESPONSES[`${table}.${state.verb}`];
    const data = typeof r === 'function' ? r(state, mode) : r;
    if (data && data.__error) return { data: null, error: data.__error };
    if (data && data.__count !== undefined) return { data: null, count: data.__count, error: null };
    if (data === undefined) {
      if (state.verb === 'insert' && mode !== 'many') return { data: { id: `${table}-${++SEQ}` }, error: null };
      // A guarded update or delete asks for its rows back (`.select('id')`); by default one row was touched.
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

const I = await import('../../site/js/faculty-items.js');
const G = await import('../../site/js/new-page-guard.js');
const db = window.db;
const reset = (r = {}) => { RESPONSES = r; CALLS = []; SEQ = 0; };
const writesTo = (table, verb) => CALLS.filter(c => c.table === table && (!verb || c.verb === verb));

const read = (rel) => readFileSync(resolve(REPO, rel), 'utf8');

/* ───────────────────────────────────────────────────────────────────────────────────────── */
section('allowed pairs match migration 077 (the newest text of the check)');
{
  const sql = read('supabase/migrations/app/077_ai_drafted_grading.sql');
  const start = sql.indexOf('ADD CONSTRAINT offering_activities_delivery_grading_ck');
  const block = sql.slice(start, sql.indexOf('offering_activities_warn_needs_human_ck', start));
  const pairs = [...block.matchAll(/\('([a-z_]+)',\s*'([a-z_]+)'\)/g)].map(m => [m[1], m[2]]);
  const mine = JSON.stringify([...I.ALLOWED_PAIRS].sort());
  check('the page offers exactly the pairs the database check accepts (both ways)',
    JSON.stringify(pairs.sort()) === mine, `${JSON.stringify(pairs.sort())} vs ${mine}`);
  eq('there are nine pairs', I.ALLOWED_PAIRS.length, 9);
  const old = read('supabase/migrations/app/027_path_delivery_grading.sql');
  const oldPairs = [...old.slice(old.indexOf('ADD CONSTRAINT offering_activities_delivery_grading_ck'),
    old.indexOf('offering_activities_warn_needs_human_ck', old.indexOf('ADD CONSTRAINT offering_activities_delivery_grading_ck')))
    .matchAll(/\('([a-z_]+)',\s*'([a-z_]+)'\)/g)].map(m => [m[1], m[2]]);
  check('077 adds exactly one pair to 027\'s eight, typed_response with ai_drafted',
    oldPairs.length === 8 && pairs.length === 9 && oldPairs.every(p => pairs.some(q => q[0] === p[0] && q[1] === p[1]))
    && pairs.filter(q => !oldPairs.some(p => p[0] === q[0] && p[1] === q[1])).map(q => q.join('/')).join() === 'typed_response/ai_drafted');
  eq('a typed response can be graded two ways', I.gradingsFor('typed_response'), ['human_graded', 'ai_drafted']);
  check('a yellow mark earns full credit on both typed-response gradings and on nothing else',
    I.warnEarnsFull('typed_response', 'human_graded') && I.warnEarnsFull('typed_response', 'ai_drafted')
    && !I.warnEarnsFull('interactive_tutor', 'effort') && !I.warnEarnsFull('online_questions', 'human_graded'));
  check('every pair offered is marked by pairAllowed()', I.ALLOWED_PAIRS.every(p => I.pairAllowed(p[0], p[1])));
  check('a pair the database refuses is not offered (typed response, hand entered)', !I.pairAllowed('typed_response', 'hand_entered'));
  check('every delivery has a modality and a label',
    I.deliveries().every(d => I.DELIVERY_MODALITY[d] && I.DELIVERY_LABEL[d]));
  check('every grading has a label', I.ALLOWED_PAIRS.every(p => I.GRADING_LABEL[p[1]]));
  eq('online questions can be graded two ways', I.gradingsFor('online_questions'), ['auto_checked', 'human_graded']);
  eq('the tutor has one grading', I.gradingsFor('interactive_tutor'), ['effort']);
}

section('kinds prefill from data, and no code branches on kind');
{
  const sql = read('supabase/migrations/app/026_assignment_kinds_seed.sql');
  const kinds = [...sql.matchAll(/\('([a-z_]+)',\s*'[^']*',\s*\d+,\s*'[A-Z]+',\s*'([a-z_]+)',\s*'([a-z_]+)'\)/g)]
    .map(m => ({ id: m[1], default_delivery: m[2], default_grading: m[3] }));
  eq('migration 026 seeds seven kinds', kinds.length, 7);
  for (const k of kinds) {
    const p = I.prefillFromKind(k);
    check(`${k.id}: the prefill is a pair the database accepts`, I.pairAllowed(p.delivery, p.grading), JSON.stringify(p));
    check(`${k.id}: the prefill is the kind's own stored pair`, p.delivery === k.default_delivery && p.grading === k.default_grading);
  }
  eq('a kind with a pair that is not allowed falls back to an allowed grading',
    I.prefillFromKind({ default_delivery: 'typed_response', default_grading: 'hand_entered' }),
    { delivery: 'typed_response', grading: 'human_graded' });
  eq('a kind with nothing stored gets the first allowed pair',
    I.prefillFromKind({}), { delivery: 'online_questions', grading: 'auto_checked' });
  const src = read('site/js/faculty-items.js') + read('site/faculty/items.html');
  const hits = kinds.map(k => k.id).filter(id => new RegExp(`['"\`]${id}['"\`]`).test(src));
  eq('neither the module nor the page names a kind id', hits, []);
  check('the module never writes a literal true; it publishes only what the form asks for',
    !/is_published\s*:\s*true/.test(src) && /is_published:\s*!!want/.test(src));
  check('the page has a publish control the director sees before saving',
    /id="i-publish"/.test(read('site/faculty/items.html')) && /type="checkbox" id="i-publish"/.test(read('site/faculty/items.html')));
}

section('Mountain time, from any browser zone');
{
  eq('a December deadline is 06:59 UTC the next day (standard time)',
    new Date(I.zoneWallToInstant('2026-12-10', '23:59')).toISOString(), '2026-12-11T06:59:00.000Z');
  eq('a July deadline is 05:59 UTC the next day (daylight time)',
    new Date(I.zoneWallToInstant('2026-07-15', '23:59')).toISOString(), '2026-07-16T05:59:00.000Z');
  eq('the day daylight time starts (8 March 2027)',
    new Date(I.zoneWallToInstant('2027-03-14', '23:59')).toISOString(), '2027-03-15T05:59:00.000Z');
  eq('the day daylight time ends (1 November 2026)',
    new Date(I.zoneWallToInstant('2026-11-01', '23:59')).toISOString(), '2026-11-02T06:59:00.000Z');
  eq('the same instant reads back as the Mountain date and time', I.instantToZone('2026-12-11T06:59:59Z'),
    { date: '2026-12-10', time: '23:59' });
  eq('midnight in Mountain time reads 00:00', I.instantToZone('2026-12-11T07:00:00Z'), { date: '2026-12-11', time: '00:00' });
  check('real dates and times are told from unreal ones',
    I.isRealDate('2026-02-28') && !I.isRealDate('2026-02-30') && !I.isRealDate('26-1-1') &&
    I.isRealTime('23:59') && !I.isRealTime('24:00') && !I.isRealTime('9:5'));

  const sections = [{ id: 's-none', code: 'ENT-A', meeting_days: [] }, { id: 's-wf', code: 'ENT-B', meeting_days: ['W', 'F'] }];
  const wanted = '2026-12-11T06:59:59.000Z';
  const zones = ['America/Denver', 'UTC', 'Asia/Tokyo', 'Pacific/Auckland', 'America/Los_Angeles', 'Asia/Kolkata'];
  const original = process.env.TZ;
  for (const z of zones) {
    process.env.TZ = z;
    const s = I.buildSchedule({ allDate: '2026-12-10', time: '23:59', sectionDates: {} }, sections, 'off-1');
    check(`browser zone ${z}: due_at is 23:59:59 Mountain as UTC`, s.dueAt === wanted, s.dueAt);
    check(`browser zone ${z}: the W and F entries and the section row are the same instant`,
      s.dueByDay.W === wanted && s.dueByDay.F === wanted && s.rows.length === 1 && s.rows[0].due_at === wanted,
      JSON.stringify(s));
  }
  process.env.TZ = original ?? '';
  if (original === undefined) delete process.env.TZ;
}

section('the three date shapes');
{
  const sections = [
    { id: 'a', code: 'A', meeting_days: [] }, { id: 'b', code: 'B', meeting_days: ['W', 'F'] },
    { id: 'm1', code: 'M1A', meeting_days: ['M'] }, { id: 'm2', code: 'M3A', meeting_days: ['M'] },
  ];
  let s = I.buildSchedule({ allDate: '', time: '23:59', sectionDates: {} }, sections, 'o');
  eq('no date at all stores no deadline', [s.dueAt, s.dueByDay, s.rows], [null, {}, []]);

  s = I.buildSchedule({ allDate: '2026-12-10', time: '23:59', sectionDates: { a: '', b: '2026-12-10', m1: '' } }, sections, 'o');
  eq('one date for all: due_at and a day entry per meeting day', [s.dueAt, Object.keys(s.dueByDay).sort()],
    ['2026-12-11T06:59:59.000Z', ['F', 'M', 'W']]);
  eq('... and one row for each section that meets on a day, none for the section with no days',
    s.rows.map(r => r.section_id).sort(), ['b', 'm1', 'm2']);

  s = I.buildSchedule({ allDate: '2026-12-10', time: '23:59', sectionDates: { a: '2026-12-14', m2: '2026-12-16' } }, sections, 'o');
  const byId = Object.fromEntries(s.rows.map(r => [r.section_id, r.due_at]));
  eq('an exception for a section with no days is its own row', byId.a, '2026-12-15T06:59:59.000Z');
  eq('an exception overrides a section that meets M, and its twin keeps the shared date',
    [byId.m2, byId.m1], ['2026-12-17T06:59:59.000Z', '2026-12-11T06:59:59.000Z']);
  eq('exceptions do not move the offering default', s.dueAt, '2026-12-11T06:59:59.000Z');

  s = I.buildSchedule({ allDate: '', time: '23:59', sectionDates: { a: '2026-12-14', b: '2026-12-12' } }, sections, 'o');
  eq('dates per section only: no offering default, no day entries, two rows',
    [s.dueAt, s.dueByDay, s.rows.map(r => r.section_id).sort()], [null, {}, ['a', 'b']]);

  s = I.buildSchedule({ allDate: '2026-12-10', time: '17:30', sectionDates: {} }, sections, 'o');
  eq('another time of day is kept, with seconds at :59', s.dueAt, '2026-12-11T00:30:59.000Z');

  const back = I.scheduleToForm({ due_at: '2026-12-11T06:59:59Z' }, [
    { section_id: 'a', due_at: '2026-12-15T06:59:59Z' }, { section_id: 'b', due_at: '2026-12-11T06:59:59Z' }]);
  eq('a saved item opens with its date and time, and only the real exceptions as section dates', back,
    { allDate: '2026-12-10', time: '23:59', sectionDates: { a: '2026-12-14' } });
  eq('with no date for all, every row is a section date', I.scheduleToForm({ due_at: null },
    [{ section_id: 'a', due_at: '2026-12-15T06:59:59Z' }]).sectionDates, { a: '2026-12-14' });
}

section('form checks');
{
  const kinds = [{ id: 'homework' }];
  const base = { kindId: 'homework', title: 'T', description: '', delivery: 'online_questions', grading: 'human_graded',
                 points: '10', time: '23:59', allDate: '', sectionDates: {} };
  eq('a good form has no problems', I.checkForm(base, { kinds }), []);
  const online = { ...base, grading: 'auto_checked', points: '', publish: true };
  check('an auto-checked item with no questions cannot be published', I.checkForm(online, { kinds, noQuestions: true }).some(p => /Add the questions first/.test(p)));
  eq('... but may be saved unpublished', I.checkForm({ ...online, publish: false }, { kinds, noQuestions: true }), []);
  eq('... and publishes once it has questions', I.checkForm(online, { kinds, noQuestions: false }), []);
  check('no title', I.checkForm({ ...base, title: '  ' }, { kinds }).length === 1);
  check('a pair the database refuses', I.checkForm({ ...base, delivery: 'typed_response', grading: 'hand_entered' }, { kinds }).length === 1);
  check('a third decimal in points', I.checkForm({ ...base, points: '2.555' }, { kinds }).length === 1);
  check('negative points', I.checkForm({ ...base, points: '-1' }, { kinds }).length === 1);
  eq('zero points are fine (a bonus item)', I.checkForm({ ...base, points: '0' }, { kinds }), []);
  check('a made-up date', I.checkForm({ ...base, allDate: '2026-02-30' }, { kinds }).length === 1);
  check('the tutor needs its id', I.checkForm({ ...base, delivery: 'interactive_tutor', grading: 'effort' }, { kinds }).length === 1);
  eq('... and passes with one', I.checkForm({ ...base, delivery: 'interactive_tutor', grading: 'effort', interactiveSlug: 'lesson-02' }, { kinds }), []);
  check('no kind chosen', I.checkForm({ ...base, kindId: '' }, { kinds }).length === 1);
  eq('an auto-checked item needs no points: its questions set them', I.checkForm({ ...base, grading: 'auto_checked', points: '' }, { kinds }), []);
  check('... but a person-graded online item does', I.checkForm({ ...base, points: '' }, { kinds }).length === 1);
  eq('only auto_checked is owned by questions', I.ALLOWED_PAIRS.filter(p => I.pointsOwnedByQuestions(p[1])).length, 1);
}

/* ───────────────────────────────────────────────────────────────────────────────────────── */
section('createItem: every write, in order, never published');
const sections = [{ id: 's-none', code: 'ENT-A', meeting_days: [] }, { id: 's-wf', code: 'ENT-B', meeting_days: ['W', 'F'] }];
// built the way the page builds it from bootstrap(), so a field the page does not send cannot be supplied here
const ctx = I.saveContext({ currentCourse: 'course-1', currentCourseCode: 'gate-entry', currentOffering: 'co-1', user: { id: 'user-director' } }, sections);
const form = (o = {}) => ({ kindId: 'homework', title: 'Problem Set 3', description: 'Made up.', delivery: 'online_questions',
  grading: 'human_graded', points: '10', lateAllowed: true, isBonus: false, progIncluded: true,
  allDate: '2026-12-10', time: '23:59', sectionDates: {}, interactiveSlug: '', interactiveUrl: '', ...o });
{
  reset({ 'assignments.select': [{ slug: 'problem-set-3' }] });
  const r = await I.createItem(db, ctx, form());
  eq('it succeeds', r.error, null);
  eq('the order is assignment, activity, offering, path, then dates',
    CALLS.map(c => `${c.table}.${c.verb}`),
    ['assignments.insert', 'activities.insert', 'assignment_offerings.insert', 'offering_activities.insert',
     'assignment_due_dates.delete', 'assignment_due_dates.insert']);
  check('the slug avoids one already taken in the course', writesTo('assignments', 'insert')[0].payload.slug.startsWith('problem-set-3-'),
    writesTo('assignments', 'insert')[0].payload.slug);
  const ao = writesTo('assignment_offerings', 'insert')[0].payload;
  eq('the offering is unpublished and marked as the newer page\'s', [ao.is_published, ao.entered_on_new_page], [false, true]);
  eq('no lesson number is written', ao.position, null);
  eq('the offering carries points, late, bonus, Prog', [ao.points_possible, ao.late_allowed, ao.is_bonus, ao.prog_included], [10, true, false, true]);
  eq('the deadline is stored as Mountain time in UTC', ao.due_at, '2026-12-11T06:59:59.000Z');
  eq('and per meeting day', ao.due_by_day, { W: '2026-12-11T06:59:59.000Z', F: '2026-12-11T06:59:59.000Z' });
  const act = writesTo('activities', 'insert')[0].payload;
  eq('online questions make a questions activity with no content', [act.modality, act.content], ['questions', {}]);
  check('the path slug is generated', /^gate-entry-problem-set-3-.*-questions-[0-9a-f]{8}$/.test(act.slug), act.slug);
  const oa = writesTo('offering_activities', 'insert')[0].payload;
  eq('the path carries delivery and grading, and warn does not earn full', [oa.delivery, oa.grading, oa.warn_earns_full],
    ['online_questions', 'human_graded', false]);
  eq('the section row is for the section that meets', writesTo('assignment_due_dates', 'insert')[0].payload.map(x => x.section_id), ['s-wf']);
  check('no write anywhere sends is_published true',
    !CALLS.some(c => JSON.stringify(c.payload || '').includes('"is_published":true')));
  reset();
  await I.createItem(db, ctx, form({ grading: 'auto_checked', points: '10' }));
  eq('an auto-checked item is created with 0 points, which its questions will replace',
    writesTo('assignment_offerings', 'insert')[0].payload.points_possible, 0);
}

section('createItem: each delivery makes the right activity');
for (const [delivery, grading, modality] of [
  ['online_questions', 'human_graded', 'questions'], ['typed_response', 'human_graded', 'written'],
  ['in_person', 'hand_entered', 'external'], ['elsewhere', 'imported', 'external'], ['interactive_tutor', 'effort', 'interactive']]) {
  reset();
  const r = await I.createItem(db, ctx, form({ delivery, grading, interactiveSlug: 'tutor-id-1', interactiveUrl: 'https://example.org/x' }));
  const act = writesTo('activities', 'insert')[0].payload;
  check(`${delivery} / ${grading} -> ${modality}`, !r.error && act.modality === modality, JSON.stringify(act));
  if (delivery === 'interactive_tutor') {
    eq('the tutor keeps the id the director typed, and its link', [act.slug, act.content.artifact_url], ['tutor-id-1', 'https://example.org/x']);
  }
}

section('createItem: a failure part way leaves nothing behind');
{
  reset({ 'assignment_offerings.insert': () => ({ __error: { code: '23514', message: 'refused' } }) });
  const r = await I.createItem(db, ctx, form());
  check('the error comes back', r.error?.code === '23514');
  eq('the half-made assignment is deleted, and there was no offering to delete',
    [writesTo('assignments', 'delete').length, writesTo('assignment_offerings', 'delete').length], [1, 0]);

  reset({ 'offering_activities.insert': () => ({ __error: { code: '23514', message: 'refused' } }) });
  await I.createItem(db, ctx, form());
  eq('a path refusal deletes the offering first, then the assignment',
    CALLS.filter(c => c.verb === 'delete').map(c => c.table), ['assignment_offerings', 'assignments']);
}

section('publishing: one control, the last write, and a refusal that leaves the item saved');
{
  reset({ 'assignments.select': [] });
  let r = await I.createItem(db, ctx, form({ publish: true }));
  eq('create with the control on succeeds', r.error, null);
  const pubs = () => CALLS.filter(c => c.table === 'assignment_offerings' && c.verb === 'update' && c.payload && 'is_published' in c.payload);
  eq('exactly one publish write', pubs().length, 1);
  eq('it sets is_published on the new offering', [pubs()[0].payload, pubs()[0].filters.id], [{ is_published: true }, r.offeringId]);
  eq('it is the last write, after the paths and the dates', CALLS[CALLS.length - 1], pubs()[0]);
  eq('the offering row itself was still inserted unpublished', writesTo('assignment_offerings', 'insert')[0].payload.is_published, false);

  for (const v of [false, undefined]) {
    reset({ 'assignments.select': [] });
    await I.createItem(db, ctx, form({ publish: v }));
    eq(`control ${v === false ? 'off' : 'absent'}: no publish write`, pubs().length, 0);
  }

  reset({ 'assignments.select': [], 'assignment_offerings.update': () => ({ __error: { message: 'x assignment_offerings_publish_needs_active x' } }) });
  r = await I.createItem(db, ctx, form({ publish: true }));
  eq('a refused publish is not a failed save', r.error, null);
  check('it comes back as publishError', !!r.publishError && r.offeringId);
  eq('the saved item is not undone', CALLS.filter(c => c.verb === 'delete' && c.table !== 'assignment_due_dates').length, 0);
  eq('the older editor plain sentence is used', I.publishErrorText(r.publishError), 'This term is not active, so its lessons cannot be published.');
  check('any other error is named plainly', /^Could not publish: /.test(I.publishErrorText({ message: 'boom' })));
}

section('updateItem');
const item = (o = {}) => ({ offeringId: 'o-1', assignmentId: 'a-1', slug: 'x', isNew: true,
  paths: [{ delivery: 'elsewhere', grading: 'imported', modality: 'external', activityId: 'act-1', content: {} }], ...o });
{
  reset({ 'assignment_offerings.select': { id: 'o-1', entered_on_new_page: false } });
  let r = await I.updateItem(db, ctx, item(), form());
  check('an item the older page owns is no longer refused: either page may edit it', !r.error && !(r.refused));

  reset({ 'assignment_offerings.select': { id: 'o-1', entered_on_new_page: true } });
  r = await I.updateItem(db, ctx, item(), form({ delivery: 'in_person', grading: 'hand_entered' }));
  eq('a same-kind path change updates the path in place', r.error, null);
  check('and its points are written', writesTo('assignment_offerings', 'update')[0].payload.points_possible === 10);
  reset({ 'assignment_offerings.select': { id: 'o-1', entered_on_new_page: true } });
  await I.updateItem(db, ctx, item({ paths: [{ delivery: 'online_questions', grading: 'auto_checked', modality: 'questions', activityId: 'act-1', content: {} }] }),
    form({ delivery: 'online_questions', grading: 'auto_checked', points: '99' }));
  check('points of an auto-checked item are never written (the questions own them)',
    !('points_possible' in writesTo('assignment_offerings', 'update')[0].payload));
  reset({ 'assignment_offerings.select': { id: 'o-1', entered_on_new_page: true } });
  r = await I.updateItem(db, ctx, item(), form({ delivery: 'in_person', grading: 'hand_entered' }));
  eq('... delivery and grading on the existing row', writesTo('offering_activities', 'update')[0].payload,
    { delivery: 'in_person', grading: 'hand_entered' });
  const upd = writesTo('assignment_offerings', 'update')[0].payload;
  check('the offering update never touches publish state or the marker',
    !('is_published' in upd) && !('entered_on_new_page' in upd) && !('position' in upd), Object.keys(upd).join());

  // the publish control on a saved item
  const pubsU = () => CALLS.filter(c => c.table === 'assignment_offerings' && c.verb === 'update' && c.payload && 'is_published' in c.payload);
  const sel = { 'assignment_offerings.select': { id: 'o-1', entered_on_new_page: true } };
  reset(sel);
  r = await I.updateItem(db, ctx, item({ isPublished: false }), form({ delivery: 'in_person', grading: 'hand_entered', publish: true }));
  eq('turning the control on publishes, as the last write', [r.error, pubsU().length, CALLS[CALLS.length - 1] === pubsU()[0], pubsU()[0]?.payload, pubsU()[0]?.filters.id],
    [null, 1, true, { is_published: true }, 'o-1']);
  reset(sel);
  await I.updateItem(db, ctx, item({ isPublished: true }), form({ delivery: 'in_person', grading: 'hand_entered', publish: true }));
  eq('already published and still on: no publish write', pubsU().length, 0);
  reset(sel);
  await I.updateItem(db, ctx, item({ isPublished: true }), form({ delivery: 'in_person', grading: 'hand_entered', publish: false }));
  eq('turning it off unpublishes', pubsU().map(c => c.payload), [{ is_published: false }]);
  reset(sel);
  await I.updateItem(db, ctx, item({ isPublished: true }), form({ delivery: 'in_person', grading: 'hand_entered' }));
  eq('a form that does not carry the control never changes publish state', pubsU().length, 0);
  reset({ ...sel, 'assignment_offerings.update': (st) => (st.payload && 'is_published' in st.payload
    ? { __error: { message: 'x assignment_offerings_publish_needs_active x' } } : undefined) });
  r = await I.updateItem(db, ctx, item({ isPublished: false }), form({ delivery: 'in_person', grading: 'hand_entered', publish: true }));
  check('a refused publish leaves the save done and says so', r.error === null && !!r.publishError && !r.partial);

  reset({ 'assignment_offerings.select': { id: 'o-1', entered_on_new_page: true }, 'submissions.select': { __count: 2 } });
  r = await I.updateItem(db, ctx, item(), form({ delivery: 'typed_response', grading: 'human_graded' }));
  check('changing to a different kind of path is refused when work exists', r.error && /2 submissions/.test(r.error.message));
  eq('... before any path is touched', writesTo('activities').length + writesTo('offering_activities').length, 0);

  reset({ 'assignment_offerings.select': { id: 'o-1', entered_on_new_page: true } });
  r = await I.updateItem(db, ctx, item(), form({ delivery: 'typed_response', grading: 'human_graded' }));
  eq('with no work, a different kind of path is a new activity', r.error, null);
  eq('the new path goes in before the old one comes out',
    CALLS.filter(c => ['activities', 'offering_activities'].includes(c.table)).map(c => `${c.table}.${c.verb}`),
    ['activities.insert', 'offering_activities.insert', 'offering_activities.delete', 'activities.delete']);

  reset({ 'assignment_offerings.select': { id: 'o-1', entered_on_new_page: true } });
  r = await I.updateItem(db, ctx, item({ paths: [item().paths[0], item().paths[0]] }), form());
  eq('an item with two paths leaves its paths alone', writesTo('offering_activities').length + writesTo('activities').length, 0);
}

section('removeItem');
{
  reset({ 'assignment_offerings.select': { id: 'o-1', assignment_id: 'a-1', entered_on_new_page: true } });
  let r = await I.removeItem(db, 'o-1');
  eq('an item with no work is removed, offering first then assignment', [r.error, CALLS.filter(c => c.verb === 'delete').map(c => c.table)],
    [null, ['assignment_offerings', 'assignments']]);

  reset({ 'assignment_offerings.select': { id: 'o-1', assignment_id: 'a-1', entered_on_new_page: true },
          'submissions.select': { __count: 3 } });
  r = await I.removeItem(db, 'o-1');
  check('submissions refuse the removal and name the count', r.refused && /3 submissions/.test(r.error.message), r.error?.message);
  eq('... and nothing was deleted', CALLS.length, 0);

  reset({ 'assignment_offerings.select': { id: 'o-1', assignment_id: 'a-1', entered_on_new_page: true },
          'grades.select': { __count: 1 } });
  r = await I.removeItem(db, 'o-1');
  check('a grade refuses it', r.refused && /1 grade\b/.test(r.error.message) && CALLS.length === 0, r.error?.message);

  reset({ 'assignment_offerings.select': { id: 'o-1', assignment_id: 'a-1', entered_on_new_page: true },
          'grades.select': { __error: { message: 'down' } } });
  r = await I.removeItem(db, 'o-1');
  check('a count that cannot be read refuses it', r.refused && CALLS.length === 0);

  reset({ 'assignment_offerings.select': { id: 'o-1', assignment_id: 'a-1', entered_on_new_page: false } });
  r = await I.removeItem(db, 'o-1');
  check('an item the older page owns is removed like any other when no work is attached', !r.error && CALLS.some(c => c.verb === 'delete'));
}

section('plain errors');
{
  const uuid = '6b5d06ef-77ec-59fb-bf28-a4f925e677a7';
  const raw = `assignment offering ${uuid}: cannot be published while its course offering is inactive (assignment_offerings_publish_needs_active)`;
  const sentence = 'This term is not active, so its lessons cannot be published.';
  eq('the older editor shows one plain sentence for the inactive-term refusal', G.publishRefusalMessage({ message: raw }), sentence);
  eq('and nothing for any other error', G.publishRefusalMessage({ message: 'network down' }), null);
  eq('and nothing for no error', G.publishRefusalMessage(null), null);
  check('the newer page keeps no wording for the dropped inactive-term rule (migration 079)',
    !/term is not active/.test(I.plainError({ message: raw })), I.plainError({ message: raw }));
  check('the page strips ids from other messages', !I.plainError({ message: `row ${uuid} is wrong (some_rule)` }).includes(uuid));
  check('a permission refusal says who can', /director/.test(I.plainError({ code: '42501', message: 'x' })));
  check('a database without the columns says so', /not been upgraded/.test(I.plainError({ code: '42703', message: 'x' })));
  check('databaseNotReady spots a missing column', I.databaseNotReady({ code: '42703', message: 'x' }) && !I.databaseNotReady({ message: 'timeout' }));
  const html = read('tests/app-schema/fixtures/older-lessons-page.html');
  check('the older editor calls the helper where it shows the publish error',
    /publishRefusalMessage\(error\)/.test(html) && /console\.warn\('Publish refused:'/.test(html));
}

section('reading the list');
{
  const kinds = [{ id: 'exam', label: 'Exam' }];
  const row = { id: 'o-9', assignment_id: 'a-9', points_possible: '100.00', due_at: '2026-12-11T06:59:59Z',
    is_published: false, entered_on_new_page: true, late_allowed: true, is_bonus: false, prog_included: false,
    assignments: { id: 'a-9', slug: 'midterm', title: 'Midterm', description: null, kind_id: 'exam' },
    offering_activities: [{ delivery: 'in_person', grading: 'hand_entered', grading_role: 'graded', position: 0,
      activities: { id: 'act', slug: 's', modality: 'external', content: {} } }],
    assignment_due_dates: [{ section_id: 'a', due_at: '2026-12-11T06:59:59Z' }, { section_id: 'b', due_at: '2026-12-15T06:59:59Z' }] };
  const it = I.shapeItem(row, kinds, [{}, {}]);
  eq('kind label, delivery and grading come out as words', [it.kindLabel, it.deliveryText, it.gradingText], ['Exam', 'In person', 'Scores typed in by staff']);
  eq('two dates read as a short range, no year, no time', it.dueText, '10\u201314 Dec');
  eq('the hover text keeps the detail', it.dueTitle, '2 dates by section, 10 Dec 2026 to 14 Dec 2026');
  eq('a lone date reads plainly, without the year', I.describeDates({ due_at: '2026-12-11T06:59:59Z' }), '10 Dec');
  eq('a range across a month names both months', I.describeDates({ due_at: '2026-12-02T06:59:59Z', assignment_due_dates: [{ due_at: '2026-11-25T06:59:59Z' }] }), '24 Nov\u20131 Dec');
  eq('two hours of one day read as that day', I.describeDates({ due_at: '2026-12-11T06:59:59Z', assignment_due_dates: [{ due_at: '2026-12-11T00:59:59Z' }] }), '10 Dec');
  eq('an unusual time stays out of the list, and is in the hover text', [I.describeDates({ due_at: '2026-12-11T00:59:59Z' }), I.describeDatesLong({ due_at: '2026-12-11T00:59:59Z' })], ['10 Dec', '10 Dec 2026 17:59']);
  eq('no date reads as no date', I.describeDates({}), 'No date');
  eq('the short labels', [I.DELIVERY_LABEL.interactive_tutor, I.DELIVERY_LABEL.elsewhere, I.GRADING_LABEL.imported], ['iPREP', 'Offsite', 'Imported']);
  eq('the marker is read', it.isNew, true);
}

section('the page is for directors, and only directors see the entry');
{
  const nav = await import('../../site/js/nav.js');
  const link = nav.FACULTY_LINKS.find(l => l.key === 'items');
  check('the bar has an Assignments entry pointing at items.html', link?.href === 'items.html');
  check('and it is for every staff role (an instructor reads it, read-only), not admin-only', !link?.directorOnly && !link?.adminOnly);
  eq('the older pages link to the same file', G.NEW_PAGE_HREF, 'items.html');
  const html = read('site/faculty/items.html');
  check('an instructor sees only published items, and the write controls are director-gated in the page',
    html.includes('vm.items.filter(it => it.isPublished)') && html.includes('const newBtn = isDirector()'));
  check('the address handler refuses an instructor before it opens anything', /if \(!isDirector\(\)\) \{[\s\S]{0,400}?return;\s*\}\s*if \(!LK\.hasPrefill\(location\.search\)\) return openFromQuery\(\);/.test(html));
  check('the page says students cannot see an assignment until it is published, and no longer waits for step 2', !/until step 2/.test(html) && /Students cannot see an assignment until it is published/.test(html));
  check('the page escapes what it renders (no data goes into innerHTML without esc)',
    !/\$\{(it|item|s)\.(title|slug|description|kindLabel|deliveryText|gradingText|dueText)\}/.test(html));
}

/* ───────────────────────────────────────────────────────────────────────────────────────── */
section('two-track courses: an M date and a T date (review B S9)');
{
  const mt = [
    { id: 'm1', code: 'M1A', meeting_days: ['M'] }, { id: 't1', code: 'T1A', meeting_days: ['T'] },
  ];
  const one = [{ id: 'x', code: 'W1', meeting_days: ['W', 'F'] }];
  check('a course with M and T sections is two-track', I.isTwoTrack(mt));
  check('a course with only M sections is not', !I.isTwoTrack([mt[0]]) && !I.isTwoTrack(one) && !I.isTwoTrack([]));
  eq('the meeting days are the sorted set', I.meetingDays(mt), ['M', 'T']);

  const kinds = [{ id: 'homework' }];
  const base = { kindId: 'homework', title: 'T', description: '', delivery: 'online_questions', grading: 'human_graded',
                 points: '10', time: '23:59', allDate: '', sectionDates: {}, dayDates: {}, sameDate: false };
  eq('a two-track course with no date at all is fine (no deadline)', I.checkForm(base, { kinds, sections: mt }), []);
  const onlyM = I.checkForm({ ...base, dayDates: { M: '2026-12-10' } }, { kinds, sections: mt });
  check('only an M date is refused, in a sentence that names the T date', onlyM.length === 1 && /T/.test(onlyM[0]), onlyM.join('|'));
  eq('... unless the person ticks that both tracks get the same date',
    I.checkForm({ ...base, dayDates: { M: '2026-12-10' }, sameDate: true }, { kinds, sections: mt }), []);
  const tickDiffer = I.checkForm({ ...base, dayDates: { M: '2026-12-10', T: '2026-12-11' }, sameDate: true }, { kinds, sections: mt });
  check('the tick with two different dates is refused', tickDiffer.length === 1, tickDiffer.join('|'));
  eq('both dates and no tick is fine', I.checkForm({ ...base, dayDates: { M: '2026-12-10', T: '2026-12-11' } }, { kinds, sections: mt }), []);
  eq('a course that is not two-track keeps the single date box and ignores the day boxes',
    I.checkForm({ ...base, allDate: '2026-12-10' }, { kinds, sections: one }), []);

  let s = I.buildSchedule({ ...base, dayDates: { M: '2026-12-10', T: '2026-12-11' } }, mt, 'o');
  eq('two dates become two day entries and two section rows',
    [s.dueByDay, s.rows.map(r => [r.section_id, r.due_at]).sort()],
    [{ M: '2026-12-11T06:59:59.000Z', T: '2026-12-12T06:59:59.000Z' },
     [['m1', '2026-12-11T06:59:59.000Z'], ['t1', '2026-12-12T06:59:59.000Z']]]);
  eq('... and no _all entry (that is the single-date shape)', Object.keys(s.dueByDay).includes('_all'), false);
  s = I.buildSchedule({ ...base, dayDates: { M: '2026-12-10' }, sameDate: true }, mt, 'o');
  eq('the tick fills the T day with the M date', s.dueByDay.T, s.dueByDay.M);

  const back = I.scheduleToForm({ due_at: '2026-12-11T06:59:59Z', due_by_day: { M: '2026-12-11T06:59:59Z', T: '2026-12-12T06:59:59Z' } }, [], mt);
  eq('a saved two-track item opens with both dates', back.dayDates, { M: '2026-12-10', T: '2026-12-11' });
  const flat = I.scheduleToForm({ due_at: '2026-12-11T06:59:59Z' }, [{ section_id: 'a', due_at: '2026-12-15T06:59:59Z' }]);
  eq('without sections the older shape is unchanged', flat, { allDate: '2026-12-10', time: '23:59', sectionDates: { a: '2026-12-14' } });
}

section('a clock time that does not exist (review B M7a)');
{
  check('02:30 on the night clocks go forward does not exist in Mountain time', !I.timeExists('2027-03-14', '02:30'));
  check('23:59 on an ordinary day does', I.timeExists('2026-12-10', '23:59'));
  const kinds = [{ id: 'homework' }];
  const r = I.checkForm({ kindId: 'homework', title: 'T', description: '', delivery: 'online_questions', grading: 'human_graded',
    points: '10', time: '02:30', allDate: '2027-03-14', sectionDates: {} }, { kinds });
  check('the form says so rather than saving a different time', r.length === 1 && /does not exist|skip/i.test(r[0]), r.join('|'));
}

section('removing an item states what goes with it (review B1)');
{
  const off = { id: 'o-1', assignment_id: 'a-1', entered_on_new_page: true };
  const withQ = (nq, nk) => ({
    'assignment_offerings.select': (s) => (s.filters.neq ? [] : off),
    'activities.select': [{ id: 'act-9' }],
    'questions.select': Array.from({ length: nq }, (_, i) => ({ id: `q${i}` })),
    'question_keys.select': { __count: nk },
  });
  reset(withQ(3, 4));
  let pre = await I.previewRemoval(db, 'o-1');
  eq('the preview counts questions and key versions', [pre.error, pre.impact], [null, { questions: 3, keys: 4 }]);
  check('the warning states both numbers', /3 questions/.test(I.removalWarning('Quiz', pre.impact)) && /4 answer key versions/.test(I.removalWarning('Quiz', pre.impact)));
  check('an item with nothing under it gets the short warning', !/also deletes/.test(I.removalWarning('Quiz', { questions: 0, keys: 0 })));
  check('one question and one key use the singular', /1 question and 1 answer key version\./.test(I.removalWarning('Quiz', { questions: 1, keys: 1 })));

  reset(withQ(3, 4));
  let r = await I.removeItem(db, 'o-1');
  check('without an acknowledgement nothing is deleted and the counts come back',
    !r.error && r.needsConfirm?.questions === 3 && r.needsConfirm?.keys === 4 && writesTo('assignment_offerings', 'delete').length === 0);
  reset(withQ(3, 4));
  r = await I.removeItem(db, 'o-1', { questions: 3, keys: 4 });
  check('an acknowledgement of the counts WITHOUT the second keys confirm is not enough', !!r.needsConfirm && CALLS.every(c => c.verb !== 'delete'));
  reset(withQ(3, 4));
  r = await I.removeItem(db, 'o-1', { questions: 2, keys: 4, keysConfirmed: true });
  check('an acknowledgement of OTHER counts is not enough (the item changed while the dialog was open)', !!r.needsConfirm && CALLS.every(c => c.verb !== 'delete'));
  reset(withQ(3, 4));
  r = await I.removeItem(db, 'o-1', { questions: 3, keys: 4, keysConfirmed: true });
  eq('with the counts and the second confirm it deletes, offering first', [r.error, CALLS.filter(c => c.verb === 'delete').map(c => c.table)],
    [null, ['assignment_offerings', 'assignments']]);
  reset(withQ(2, 0));
  r = await I.removeItem(db, 'o-1', { questions: 2, keys: 0 });
  eq('questions with no keys need only the first confirm', r.error, null);
  check('the second confirm names the loss', /cannot be recovered/.test(I.KEYS_SECOND_CONFIRM));
  reset({ ...withQ(3, 4), 'assignment_offerings.delete': [] });
  r = await I.removeItem(db, 'o-1', { questions: 3, keys: 4, keysConfirmed: true });
  check('a delete that touched no row is not reported as removed', !!r.error && /not removed/.test(r.error.message));
  reset({ ...withQ(3, 4), 'question_keys.select': { __error: { message: 'down' } } });
  r = await I.removeItem(db, 'o-1');
  check('a count that cannot be read refuses the removal', !!r.refused && CALLS.every(c => c.verb !== 'delete'));
}

section('switching delivery states what goes with it, and the cancel path writes nothing (review B1)');
{
  const q = { id: 'o-1', entered_on_new_page: true };
  const stubs = (nq, nk) => ({
    'assignment_offerings.select': q,
    'questions.select': Array.from({ length: nq }, (_, i) => ({ id: `q${i}` })),
    'question_keys.select': { __count: nk },
  });
  const qItem = item({ paths: [{ delivery: 'online_questions', grading: 'human_graded', modality: 'questions', activityId: 'act-1', content: {} }] });
  const sw = form({ delivery: 'typed_response', grading: 'human_graded' });
  reset(stubs(5, 7));
  let r = await I.updateItem(db, ctx, qItem, sw);
  check('without an acknowledgement it asks, with the counts, and writes nothing',
    !r.error && r.needsConfirm?.questions === 5 && r.needsConfirm?.keys === 7 && CALLS.every(c => c.verb === 'select' || c.table === 'questions' || c.table === 'question_keys') &&
    CALLS.filter(c => c.verb !== 'select').length === 0, JSON.stringify(r));
  check('the cancel path is just that: the person never calls again, and there is nothing to undo', writesTo('activities').length === 0);
  check('the switch warning states both numbers', /5 questions/.test(I.switchWarning('Quiz', { questions: 5, keys: 7 })) && /7 answer key versions/.test(I.switchWarning('Quiz', { questions: 5, keys: 7 })));
  reset(stubs(5, 7));
  r = await I.updateItem(db, ctx, qItem, sw, { questions: 5, keys: 7 });
  check('keys need the second confirm too', !!r.needsConfirm && writesTo('assignment_offerings', 'update').length === 0);
  reset(stubs(5, 7));
  r = await I.updateItem(db, ctx, qItem, sw, { questions: 5, keys: 7, keysConfirmed: true });
  eq('with both confirms the switch goes through', r.error, null);
  reset(stubs(0, 0));
  r = await I.updateItem(db, ctx, qItem, sw);
  eq('an empty path switches with no question', r.error, null);
}

section('a switch to or from "Checked automatically" with a different kind is refused (review B M1)');
{
  reset({ 'assignment_offerings.select': { id: 'o-1', entered_on_new_page: true } });
  const auto = item({ paths: [{ delivery: 'online_questions', grading: 'auto_checked', modality: 'questions', activityId: 'act-1', content: {} }] });
  let r = await I.updateItem(db, ctx, auto, form({ delivery: 'typed_response', grading: 'human_graded' }));
  check('away from auto-checked: refused before anything is written', !!r.error && /Checked automatically/.test(r.error.message) && CALLS.filter(c => c.verb !== 'select').length === 0, r.error?.message);
  reset({ 'assignment_offerings.select': { id: 'o-1', entered_on_new_page: true } });
  r = await I.updateItem(db, ctx, item(), form({ delivery: 'online_questions', grading: 'auto_checked' }));
  check('toward auto-checked: refused the same way', !!r.error && /Checked automatically/.test(r.error.message) && CALLS.filter(c => c.verb !== 'select').length === 0);
}

section('a save checks that the item is the one that was opened (review B S4)');
{
  reset({ 'assignment_offerings.select': { id: 'o-1', entered_on_new_page: true, updated_at: '2026-11-05T10:00:00Z' } });
  let r = await I.updateItem(db, ctx, item({ updatedAt: '2026-11-05T09:00:00Z' }), form({ delivery: 'in_person', grading: 'hand_entered' }));
  check('an item changed since the form opened is refused and nothing is written', r.error?.code === '40001' && CALLS.filter(c => c.verb !== 'select').length === 0);
  check('the refusal reads as a sentence', /changed after you opened/.test(I.plainError(r.error)));

  reset({ 'assignment_offerings.select': { id: 'o-1', entered_on_new_page: true, updated_at: '2026-11-05T10:00:00Z' } });
  r = await I.updateItem(db, ctx, item({ updatedAt: '2026-11-05T10:00:00Z' }), form({ delivery: 'in_person', grading: 'hand_entered' }));
  eq('the same stamp saves', r.error, null);
  const up = writesTo('assignment_offerings', 'update')[0];
  eq('and the update itself is guarded by that stamp', up.filters.updated_at, '2026-11-05T10:00:00Z');

  // The race: the stamp read at the start differs from the one read again after the empty update.
  let reads = 0;
  reset({ 'assignment_offerings.select': () => ({ id: 'o-1', entered_on_new_page: true, updated_at: ++reads === 1 ? 'T1' : 'T2' }),
          'assignment_offerings.update': [] });
  r = await I.updateItem(db, ctx, item({ updatedAt: 'T1' }), form({ delivery: 'in_person', grading: 'hand_entered' }));
  check('an update that touched no row because another window saved first is refused as a clash',
    r.error?.code === '40001' && writesTo('assignments', 'update').length === 0, JSON.stringify(r.error));
  // No race: the row is unchanged and still the update matched nothing, so the database would not let this person write.
  reset({ 'assignment_offerings.select': { id: 'o-1', entered_on_new_page: true, updated_at: 'T1' }, 'assignment_offerings.update': [] });
  r = await I.updateItem(db, ctx, item({ updatedAt: 'T1' }), form({ delivery: 'in_person', grading: 'hand_entered' }));
  check('...and an empty update on an unchanged row reads as no permission, not as an edit clash (B2 M7)',
    r.error?.code === '42501' && /permission/.test(I.plainError(r.error)) && writesTo('assignments', 'update').length === 0, JSON.stringify(r.error));
}

section('a tutor with no link can be given its id; one with a link or a student cannot (B2 S3)');
{
  const tutor = (content) => item({ paths: [{ delivery: 'interactive_tutor', grading: 'effort', modality: 'interactive', activityId: 'act-t', slug: 'phys-x-tutor-e0114065', content }] });
  const tf = (o = {}) => form({ delivery: 'interactive_tutor', grading: 'effort', interactiveSlug: 'lesson-04-fields', interactiveUrl: '', ...o });
  const base = { 'assignment_offerings.select': { id: 'o-1', entered_on_new_page: true } };
  reset({ ...base, 'activities.select': { content: { artifact_url: null } }, 'submission_activities.select': { __count: 0 } });
  let r = await I.updateItem(db, ctx, tutor({}), tf());
  const act = writesTo('activities', 'update')[0];
  check('a tutor with no link and no student work takes the new id', r.error === null && act?.payload.slug === 'lesson-04-fields', JSON.stringify([r.error, act?.payload]));
  reset({ ...base, 'activities.select': { content: { artifact_url: 'https://claude.ai/x' } }, 'submission_activities.select': { __count: 0 } });
  r = await I.updateItem(db, ctx, tutor({}), tf());
  check('a tutor that has meanwhile been given a link keeps its id (read again at the write)', !!r.error && /fixed/.test(r.error.message) && writesTo('activities', 'update').length === 0, JSON.stringify(r.error));
  reset({ ...base, 'activities.select': { content: { artifact_url: null } }, 'submission_activities.select': { __count: 2 } });
  r = await I.updateItem(db, ctx, tutor({}), tf());
  check('a tutor a student has used keeps its id', !!r.error && /fixed/.test(r.error.message) && writesTo('activities', 'update').length === 0);
  reset({ ...base });
  r = await I.updateItem(db, ctx, tutor({ artifact_url: 'https://claude.ai/x' }), tf({ interactiveSlug: 'phys-x-tutor-e0114065', interactiveUrl: 'https://claude.ai/x' }));
  check('an unchanged id writes no slug', r.error === null && !('slug' in (writesTo('activities', 'update')[0]?.payload || {})), JSON.stringify(r.error));
}

section('counting questions reads past the 1000-row cap (B2 S8)');
{
  const rows = (n, from) => Array.from({ length: n }, (_, i) => ({ id: `q-${from + i}` }));
  reset({ 'questions.select': (state) => (state.filters[0] !== undefined ? rows(1000, 0) : rows(250, 1000)),
          'question_keys.select': { __count: 3 } });
  const rangeCalls = [];
  const wrapped = { from: (table) => { const c = window.db.from(table); const orig = c.range; c.range = (a, b) => { rangeCalls.push([table, a, b]); return orig(a, b); }; return c; } };
  const r = await I.countQuestionsAndKeys(wrapped, ['act-1']);
  check('a second page is requested when the first is full', rangeCalls.filter(c => c[0] === 'questions').length >= 2, JSON.stringify(rangeCalls));
}

section('a failure after the offering row says what was already saved (review B M9)');
{
  reset({ 'assignment_offerings.select': { id: 'o-1', entered_on_new_page: true }, 'assignments.update': () => ({ __error: { code: '23505', message: 'x (assignments_slug_unique)' } }) });
  const r = await I.updateItem(db, ctx, item(), form());
  check('the error comes back with a partial sentence', !!r.error && /already saved/.test(r.partial || ''), JSON.stringify(r));
}

section('database refusals read as the rule that was hit (review B S7)');
{
  const e = I.plainError;
  check('a title clash says change the title', /Change the title/.test(e({ code: '23505', message: 'duplicate key value violates unique constraint "assignments_slug_unique"' })));
  check('a tutor id clash does not tell you to change the title', /tutor id/.test(e({ code: '23505', message: 'duplicate key ... "activities_slug_key"' })) && !/title/.test(e({ code: '23505', message: '"activities_slug_key"' })));
  check('a due-date clash says it was another window', /another window/.test(e({ code: '23505', message: '"assignment_due_dates_pkey"' })));
  check('an unknown clash does not blame the title', !/title/.test(e({ code: '23505', message: '"something_else"' })));
  check('a timeout does not claim nothing changed', !/Nothing was changed/.test(e({ code: '57014', message: 'canceling statement due to statement timeout' })));
  check('a dropped connection says it is not known', /not known/.test(e({ message: 'TypeError: Failed to fetch' })));
  check('a foreign key refusal is explained', /depend/.test(e({ code: '23503', message: 'x' })));
}

/* ───────────────────────────────────────────────────────────────────────────────────────── */
section('the form shows what most assignments need, and the rare settings under Advanced settings');
{
  const html = read('site/faculty/items.html');
  const more = html.indexOf('id="i-more"');
  const moreEnd = html.indexOf('</details>', more);
  const inMore = (id) => { const at = html.indexOf(`id="${id}"`); return at > more && at < moreEnd; };
  check('the control is closed in the markup (no open attribute)', !/<details[^>]*id="i-more"[^>]*open/.test(html));
  check('the control is called Advanced settings', /id="i-more-sum">Advanced settings/.test(html));
  for (const id of ['i-kind', 'i-title', 'i-points', 'i-alldate', 'i-late', 'i-bonus', 'i-prog', 'i-publish', 'i-same', 'i-daybox'])
    check(`${id} is shown at once`, html.indexOf(`id="${id}"`) > -1 && !inMore(id));
  for (const id of ['i-desc', 'i-time', 'i-sections', 'i-num', 'i-attempts', 'i-release'])
    check(`${id} is under Advanced settings`, inMore(id));
  // The cards are the one control for how the work is done and graded. The two boxes that hold the choice are not shown.
  const raw = html.indexOf('id="i-path-raw" hidden');
  const rawEnd = html.indexOf('</div>', html.indexOf('id="i-ai-gap"', raw));
  check('the delivery and grading boxes are in a hidden holder, out of Advanced settings', raw > -1 && ['i-delivery', 'i-grading'].every(id => {
    const at = html.indexOf(`id="${id}"`); return at > raw && at < rawEnd && !inMore(id); }));
  // Late work, extra credit and Counts at Prog are tiles that say On or Off; the label says Extra credit, not Bonus.
  for (const id of ['i-late', 'i-bonus', 'i-prog'])
    check(`${id} is a tile with an On and Off state`, new RegExp(`<label class="opt-tile" for="${id}"><input type="checkbox" id="${id}" class="opt-input">`).test(html));
  check('the bonus tile is called Extra credit', /opt-title">Extra credit</.test(html) && !/>Bonus/.test(html));
  check('Published is a switch that says Published or Draft', /<label class="pub-switch" for="i-publish"><input type="checkbox" id="i-publish" class="opt-input" role="switch">/.test(html) && /pub-on">Published</.test(html) && /pub-off">Draft</.test(html));
  // The questions are written on the Questions page. The form no longer holds the question editor.
  check('the form holds no question editor', !/id="i-written"/.test(html) && !/id="i-written-more"/.test(html) && !/mountFreeResponse/.test(html));
  // 2026-11-06: the tutor id and link sit in the visible "How cadets do this work" section, not behind the control.
  for (const id of ['i-islug', 'i-iurl']) check(`${id} is in the setup section, in view`, html.indexOf(`id="${id}"`) > html.indexOf('id="i-setup"') && !inMore(id));
  check('the save opens the control for a refusal about a hidden field', /revealHidden\(problems\)/.test(html) && /\$\('i-more'\)\.open = true/.test(html));
  check('an edit opens the control by the rule in faculty-items.js', /I\.needsMoreOptions\(/.test(html));
  check('the track dates open on their own when the tracks differ', /\$\('i-daywrap'\)\.open = two && I\.tracksDiffer\(/.test(html));
}

section('Advanced settings opens on its own when a setting in it is not at its default');
{
  const kind = { id: 'homework', default_delivery: 'online_questions', default_grading: 'auto_checked' };
  const pre = I.prefillFromKind(kind);
  const mt = [{ id: 'm1', meeting_days: ['M'] }, { id: 't1', meeting_days: ['T'] }];
  const one = [{ id: 's1', meeting_days: ['W'] }];
  const path = { modality: 'questions', delivery: 'online_questions', grading: 'auto_checked' };
  const plain = { description: '', lateAllowed: true, isBonus: false, progIncluded: false, paths: [path] };
  const sched = { time: '23:59', sectionDates: {}, dayDates: {} };
  const opens = (over, s = sched, secs = one) => I.needsMoreOptions({ ...plain, ...over }, { prefill: pre, sections: secs, sched: s });
  check('a new assignment is closed', I.needsMoreOptions(null, { prefill: pre, sections: one, sched }) === false);
  check('a saved one with only defaults stays closed', opens({}) === false);
  check('a description opens it', opens({ description: 'Read chapter 3' }));
  check('an assignment number opens it', opens({ position: 4 }));
  check('a fixed opening date opens it', opens({ opensAt: '2026-12-01T07:00:00Z' }));
  check('a limit on attempts opens it', opens({ attemptLimit: 3 }));
  // Shown in view now, so they no longer open it.
  check('late work turned off stays closed (its tile is in view)', opens({ lateAllowed: false }) === false);
  check('extra credit stays closed (its tile is in view)', opens({ isBonus: true }) === false);
  check('Counts at Prog stays closed (its tile is in view)', opens({ progIncluded: true }) === false);
  check('a delivery other than the kind fills in stays closed (the cards name it)', opens({ paths: [{ ...path, grading: 'human_graded' }] }) === false);
  check('a path that cannot be changed here stays closed (the setup section says so)', opens({ paths: [] }) === false);
  check('a deadline time other than 23:59 opens it', opens({}, { ...sched, time: '17:59' }));
  check('a date for one section opens it', opens({}, { ...sched, sectionDates: { s1: '2026-12-10' } }));
  check('two tracks with different dates stay closed (the track dates sit under the due date)', opens({}, { ...sched, dayDates: { M: '2026-12-10', T: '2026-12-14' } }, mt) === false);
  const typed = (content) => [{ modality: 'written', delivery: 'typed_response', grading: 'human_graded', content }];
  check('a typed set with reading fields stays closed (they are on the Questions page)',
    opens({ paths: typed({ questions: [], reference_pdf: 'Text_Book_PDFs/x.pdf', reading_link: 'https://example.test' }) }) === false);

  const tD = I.tracksDiffer;
  check('tracks: the same date is not different', tD({ dayDates: { M: '2026-12-10', T: '2026-12-10' } }, mt) === false);
  check('tracks: different dates are different', tD({ dayDates: { M: '2026-12-10', T: '2026-12-14' } }, mt));
  check('tracks: a date for one track only is different', tD({ dayDates: { M: '2026-12-10' } }, mt));
  check('tracks: no dates is not different', tD({ dayDates: {} }, mt) === false);
  check('tracks: a one-track course is never different', tD({ dayDates: { M: '2026-12-10', T: '2026-12-14' } }, one) === false);
}

section('a refusal about a hidden field is pointed at that field');
{
  const t = I.moreOptionsTarget;
  eq('the tutor id', t('The interactive tutor needs its id: lowercase letters, numbers and hyphens, the same id the lesson posts to.'), 'i-islug');
  eq('the time', t('The time must look like 23:59.'), 'i-time');
  eq('a section date', t('A section date is not a real date (x).'), 'i-sections');
  eq('a track date', t('This course has M and T sections, which are due on different days. Enter a date for each (M, T), or tick "Both tracks get the same date" if that is what you mean.'), 'i-daybox');
  eq('the reference file is on the Questions page now, not this form', t('The reference file must be a file name ending in .pdf. Pick one from the list, or leave it empty.'), '');
  eq('the title is always shown', t('Give the assignment a title.'), '');
  eq('the points are always shown', t('Enter the points (0 or more).'), '');
}

/* ───────────────────────────────────────────────────────────────────────────────────────── */
section('the attempt limit: a field behind More options, read and written on the offering (roll-in fix 1)');
{
  const kinds = [{ id: 'homework' }];
  const auto = (o = {}) => form({ delivery: 'online_questions', grading: 'auto_checked', points: '', ...o });
  eq('no limit is fine', I.checkForm(auto({ attemptLimit: '' }), { kinds }), []);
  eq('a whole number is fine', I.checkForm(auto({ attemptLimit: '3' }), { kinds }), []);
  for (const bad of ['0', '-1', '1.5', 'abc', '1000'])
    check(`"${bad}" is refused with a plain sentence`, I.checkForm(auto({ attemptLimit: bad }), { kinds }).some(p => /attempt/i.test(p)), bad);
  eq('a limit typed for a delivery with no automatic marking is ignored', I.checkForm(form({ attemptLimit: 'abc' }), { kinds }), []);

  const lim = (c) => writesTo('assignment_offerings', c)[0].payload.attempt_limit;
  reset({ 'assignments.select': [] });
  await I.createItem(db, ctx, auto({ attemptLimit: '3' }));
  eq('a new item stores the number', lim('insert'), 3);
  reset({ 'assignments.select': [] });
  await I.createItem(db, ctx, auto({ attemptLimit: '' }));
  eq('an empty box stores no limit (NULL)', lim('insert'), null);
  reset({ 'assignments.select': [] });
  await I.createItem(db, ctx, form({ attemptLimit: '3' }));
  check('a delivery with no automatic marking never writes one', !('attempt_limit' in writesTo('assignment_offerings', 'insert')[0].payload));

  const sel = { 'assignment_offerings.select': { id: 'o-1', entered_on_new_page: true } };
  const autoItem = (o = {}) => item({ paths: [{ delivery: 'online_questions', grading: 'auto_checked', modality: 'questions', activityId: 'act-1', content: {} }], ...o });
  reset(sel);
  await I.updateItem(db, ctx, autoItem(), auto({ attemptLimit: '2' }));
  eq('a save writes the number', lim('update'), 2);
  reset(sel);
  await I.updateItem(db, ctx, autoItem({ attemptLimit: 2 }), auto({ attemptLimit: '' }));
  eq('clearing the box clears the limit', lim('update'), null);

  const row = { id: 'o-1', assignment_id: 'a-1', points_possible: 0, attempt_limit: 4, assignments: { id: 'a-1', slug: 's', title: 'T', kind_id: 'homework' }, offering_activities: [], assignment_due_dates: [] };
  eq('the list reads the stored limit', [I.shapeItem(row, kinds, sections).attemptLimit, I.shapeItem({ ...row, attempt_limit: null }, kinds, sections).attemptLimit], [4, null]);
  check('the list query asks for the column', /ITEM_SELECT =[\s\S]*?attempt_limit/.test(read('site/js/faculty-items.js')));
  const plain = { description: '', lateAllowed: true, isBonus: false, progIncluded: false, paths: [{ modality: 'questions', delivery: 'online_questions', grading: 'auto_checked', content: {} }], position: null, opensAt: null };
  check('a stored limit opens More options', I.needsMoreOptions({ ...plain, attemptLimit: 3 }, { sections }));
  check('no limit keeps it closed', I.needsMoreOptions({ ...plain, attemptLimit: null }, { sections }) === false);
  eq('a refusal about the limit points at its box', I.moreOptionsTarget('The number of attempts must be a whole number from 1 to 999, or empty.'), 'i-attempts');
  const html = read('site/faculty/items.html');
  const more = html.slice(html.indexOf('id="i-more"'), html.indexOf('</details>', html.indexOf('id="i-more"')));
  check('the box sits inside More options, so a new assignment opens short', /id="i-attempts"/.test(more));
  check('the page sends and fills it', /attemptLimit:\s*\$\('i-attempts'\)/.test(html) && /\$\('i-attempts'\)\.value\s*=/.test(html));
}

section('lowering the attempt limit below what cadets have used asks a person first, with the count (small item 1)');
{
  const sel = { 'assignment_offerings.select': { id: 'o-1', entered_on_new_page: true } };
  const auto = (o = {}) => form({ delivery: 'online_questions', grading: 'auto_checked', points: '', ...o });
  const autoItem = (o = {}) => item({ isPublished: true, paths: [{ delivery: 'online_questions', grading: 'auto_checked', modality: 'questions', activityId: 'act-1', content: {} }], ...o });
  const noWrites = () => CALLS.filter(c => c.verb !== 'select').length === 0;
  // Rows the database would return for "attempt_no greater than the new limit": filtered by the stub as the query asks.
  const used = [{ enrollment_id: 'e1', attempt_no: 3 }, { enrollment_id: 'e1', attempt_no: 4 }, { enrollment_id: 'e2', attempt_no: 3 }];
  const world = (extra = {}) => ({ ...sel,
    'question_attempts.select': (st) => used.filter(x => x.attempt_no > Number(st.filters.attempt_no)),
    ...extra });
  reset(world());
  let r = await I.updateItem(db, ctx, autoItem({ attemptLimit: 5 }), auto({ attemptLimit: '2' }));
  check('lowering below use asks, and writes nothing', !!r.needsAttemptConfirm && noWrites(), JSON.stringify(r));
  eq('it says how many cadets are over the new limit, and the highest use', [r.needsAttemptConfirm?.cadets, r.needsAttemptConfirm?.highest, r.needsAttemptConfirm?.limit], [2, 4, 2]);
  reset(world());
  r = await I.updateItem(db, ctx, autoItem({ attemptLimit: 5 }), auto({ attemptLimit: '2' }), { attempts: 2 });
  eq('a person who confirms is never blocked', [r.error, !!r.needsAttemptConfirm, writesTo('assignment_offerings', 'update').length], [null, false, 1]);
  reset(world());
  r = await I.updateItem(db, ctx, autoItem({ attemptLimit: 5 }), auto({ attemptLimit: '2' }), { attempts: 1 });
  check('a confirmation for a different count asks again', !!r.needsAttemptConfirm && noWrites());
  reset(world());
  r = await I.updateItem(db, ctx, autoItem({ attemptLimit: 5 }), auto({ attemptLimit: '4' }));
  eq('a limit nobody has passed asks nothing', [r.error, !!r.needsAttemptConfirm], [null, false]);
  reset(world());
  r = await I.updateItem(db, ctx, autoItem({ attemptLimit: 3 }), auto({ attemptLimit: '6' }));
  eq('raising the limit asks nothing', [r.error, !!r.needsAttemptConfirm], [null, false]);
  reset(world());
  r = await I.updateItem(db, ctx, autoItem({ attemptLimit: null }), auto({ attemptLimit: '2' }));
  check('setting a first limit below use asks too', !!r.needsAttemptConfirm);
  reset(world());
  r = await I.updateItem(db, ctx, autoItem({ attemptLimit: 5 }), auto({ attemptLimit: '' }));
  eq('clearing the limit asks nothing', [r.error, !!r.needsAttemptConfirm], [null, false]);
  reset(world({ 'question_attempts.select': { __error: { message: 'boom' } } }));
  r = await I.updateItem(db, ctx, autoItem({ attemptLimit: 5 }), auto({ attemptLimit: '2' }));
  check('a failed read is an error, and nothing is written', !!r.error && !r.needsAttemptConfirm && noWrites(), JSON.stringify(r));
  const w = I.attemptLowerWarning('Problem Set 3', { cadets: 2, highest: 4, limit: 2 });
  check('the warning names the title, the count, the new limit, and that a person decides', /Problem Set 3/.test(w) && /2 cadets/.test(w) && /\b2 attempts/.test(w) && /4/.test(w) && /decision/i.test(w), w);
  const html = read('site/faculty/items.html');
  check('the page asks it in the same loop as the other warnings', /needsAttemptConfirm/.test(html) && /attemptLowerWarning/.test(html) && /ack\.attempts/.test(html));
}

section('a deadline moved earlier on an item with cadet work asks a person first (roll-in fix 2)');
{
  const sel = { 'assignment_offerings.select': { id: 'o-1', entered_on_new_page: true } };
  const OLD = '2026-12-11T06:59:59.000Z';                       // 10 Dec 23:59:59 Mountain
  const pub = (o = {}) => item({ isPublished: true, dueAt: OLD, dueRows: [{ section_id: 's-wf', due_at: OLD }], ...o });
  const f = (o = {}) => form({ delivery: 'in_person', grading: 'hand_entered', allDate: '2026-12-10', ...o });
  // 4 active cadets in the two sections; one has handed in
  const world = (extra = {}) => ({ ...sel,
    'submissions.select': (st) => (st.opts?.head ? { __count: 1 } : [{ enrollment_id: 'e1' }]),
    'grades.select': (st) => (st.opts?.head ? { __count: 0 } : []),
    'enrollments.select': [{ id: 'e1', section_id: 's-wf' }, { id: 'e2', section_id: 's-wf' }, { id: 'e3', section_id: 's-none' }, { id: 'e4', section_id: 's-none' }],
    ...extra });
  const noWrites = () => CALLS.filter(c => c.verb !== 'select').length === 0;

  reset(world());
  let r = await I.updateItem(db, ctx, pub(), f({ allDate: '2026-12-08' }));
  check('an earlier date with work asks, and writes nothing', !!r.needsDeadlineConfirm && noWrites(), JSON.stringify(r));
  eq('it says how many cadets have not submitted', [r.needsDeadlineConfirm?.notSubmitted, r.needsDeadlineConfirm?.submitted], [3, 1]);
  reset(world());
  r = await I.updateItem(db, ctx, pub(), f({ allDate: '2026-12-08' }), { deadline: 3 });
  eq('a person who confirms is never blocked: the save goes through', [r.error, !!r.needsDeadlineConfirm, writesTo('assignment_offerings', 'update').length], [null, false, 1]);
  reset(world());
  r = await I.updateItem(db, ctx, pub(), f({ allDate: '2026-12-08' }), { deadline: 2 });
  check('a confirmation for a different number asks again', !!r.needsDeadlineConfirm && noWrites());
  reset(world());
  r = await I.updateItem(db, ctx, pub(), f({ allDate: '2026-12-12' }));
  eq('a later date asks nothing', [r.error, !!r.needsDeadlineConfirm], [null, false]);
  reset(world());
  r = await I.updateItem(db, ctx, pub(), f());
  eq('the same date asks nothing', [r.error, !!r.needsDeadlineConfirm], [null, false]);
  reset(world({ 'submissions.select': (st) => (st.opts?.head ? { __count: 0 } : []) }));
  r = await I.updateItem(db, ctx, pub(), f({ allDate: '2026-12-08' }));
  eq('no cadet work: moving it earlier is free', [r.error, !!r.needsDeadlineConfirm], [null, false]);
  reset(world());
  r = await I.updateItem(db, ctx, pub({ dueAt: null, dueRows: [] }), f({ allDate: '2026-12-08' }));
  eq('adding a first deadline is not moving one earlier', [r.error, !!r.needsDeadlineConfirm], [null, false]);
  const w = I.deadlineEarlierWarning('Problem Set 3', { notSubmitted: 3, submitted: 1, sections: 2 });
  check('the warning names the title, the count, and that a person decides', /Problem Set 3/.test(w) && /3 cadets/.test(w) && /1 cadet has/.test(w) && /decision/i.test(w), w);
}

section('unpublishing an item with cadet work asks first, with the counts (roll-in fix 3)');
{
  const sel = { 'assignment_offerings.select': { id: 'o-1', entered_on_new_page: true } };
  const work = (s, g) => ({ ...sel, 'submissions.select': { __count: s }, 'grades.select': { __count: g } });
  const f = (o = {}) => form({ delivery: 'in_person', grading: 'hand_entered', publish: false, ...o });
  const pubs = () => CALLS.filter(c => c.table === 'assignment_offerings' && c.verb === 'update' && c.payload && 'is_published' in c.payload);
  reset(work(4, 2));
  let r = await I.updateItem(db, ctx, item({ isPublished: true, points: 10 }), f());
  eq('it asks, with the counts, before any write', [r.needsUnpublishConfirm, CALLS.filter(c => c.verb !== 'select').length], [{ submissions: 4, grades: 2 }, 0]);
  reset(work(4, 2));
  r = await I.updateItem(db, ctx, item({ isPublished: true, points: 10 }), f(), { unpublish: true });
  eq('once confirmed it unpublishes (never blocked)', [r.error, pubs().map(c => c.payload)], [null, [{ is_published: false }]]);
  reset(work(0, 0));
  r = await I.updateItem(db, ctx, item({ isPublished: true, points: 10 }), f());
  eq('with no cadet work it just unpublishes', [!!r.needsUnpublishConfirm, pubs().length], [false, 1]);
  reset(work(4, 2));
  r = await I.updateItem(db, ctx, item({ isPublished: false, points: 10 }), f());
  eq('an item that is not published asks nothing', !!r.needsUnpublishConfirm, false);
  reset(work(4, 2));
  r = await I.updateItem(db, ctx, item({ isPublished: true, points: 10 }), f({ publish: undefined }));
  eq('a form without the control asks nothing', !!r.needsUnpublishConfirm, false);
  const w = I.unpublishWarning('Problem Set 3', { submissions: 4, grades: 2 });
  check('the warning has the counts and says what stays', /4 submissions/.test(w) && /2 grades/.test(w) && /Problem Set 3/.test(w), w);
}

section('one word for "not yet visible to cadets": Unpublished (roll-in fix 5)');
{
  const html = read('site/faculty/items.html');
  check('the Assignments list says Unpublished for newer and older rows', !/'Draft'/.test(html));
  check('the rows no longer label or fence off the older page', !/Entered on the older page/.test(html) && !/Open in the older editor/.test(html));
  // The tutor destination card keeps the older page's word on purpose: test-lesson-link.mjs pins it to the frozen older page.
  check('the artifacts page says Unpublished', !/>Draft</.test(read('site/faculty/artifacts.html')));
}

section('one editor: an item the older page made opens and saves unchanged, and either page writes the full schedule');
{
  const secs = [{ id: 's-m', code: 'M1A', meeting_days: ['M'] }, { id: 's-t', code: 'T1A', meeting_days: ['T'] }];
  const ctx2 = I.saveContext({ currentCourse: 'course-1', currentCourseCode: 'gate-entry', currentOffering: 'co-1', user: { id: 'user-director' } }, secs);
  // Stored the way the older page stores it: per-day deadlines, and a T-day time the form cannot show exactly (17:59, not 23:59).
  const dueAt = '2026-11-11T06:59:59Z';
  const dueByDay = { M: '2026-11-11T06:59:59Z', T: '2026-11-13T00:59:00Z' };
  const dueRows = [{ section_id: 's-m', due_at: dueByDay.M }, { section_id: 's-t', due_at: dueByDay.T }];
  const opensAt = '2026-11-05T07:00:00Z';
  const older = item({ isNew: false, kindId: 'homework', title: 'Problem Set 3', description: 'Made up.', dueAt, dueByDay, dueRows, opensAt,
    paths: [{ delivery: 'in_person', grading: 'hand_entered', modality: I.DELIVERY_MODALITY.in_person, activityId: 'act-1', content: {} }] });
  const shown = I.scheduleToForm({ due_at: dueAt, due_by_day: dueByDay }, dueRows, secs);
  const rel = I.releaseFromOpensAt(opensAt);
  const same = () => form({ delivery: 'in_person', grading: 'hand_entered', points: '10', ...shown, opensDate: rel.date, opensTime: rel.time });

  check('a deadline the form cannot show exactly counts as unchanged when the form is untouched', I.datesUnchanged(older, same(), secs));
  check('... and as changed once a date moves', !I.datesUnchanged(older, { ...same(), dayDates: { ...shown.dayDates, M: '2026-11-17' } }, secs));
  check('the opening date counts as unchanged when untouched', I.opensUnchanged(older, same()));
  check('... and as changed when the date moves', !I.opensUnchanged(older, { ...same(), opensDate: '2026-11-06' }));

  reset({ 'assignment_offerings.select': { id: 'o-1', entered_on_new_page: false } });
  let r = await I.updateItem(db, ctx2, older, same());
  eq('an older-page item saves with no error', r.error, null);
  eq('... and no deadline row is rewritten', writesTo('assignment_due_dates').length, 0);
  eq('... and the assignment row is not touched when its text is the same', writesTo('assignments', 'update').length, 0);
  const u = writesTo('assignment_offerings', 'update')[0].payload;
  check('... and the offering update carries no deadline or opening date', !('due_at' in u) && !('due_by_day' in u) && !('opens_at' in u), Object.keys(u).join());
  check('... and never the owning-page marker', !('entered_on_new_page' in u));

  // A real change to the schedule writes both the per-day map and the per-section rows, from the Assignments page.
  reset({ 'assignment_offerings.select': { id: 'o-1', entered_on_new_page: false } });
  r = await I.updateItem(db, ctx2, older, { ...same(), dayDates: { M: '2026-11-17', T: '2026-11-19' }, sectionDates: {}, time: '23:59' });
  const u2 = writesTo('assignment_offerings', 'update')[0]?.payload || {};
  check('a changed schedule writes due_by_day for each meeting day', u2.due_by_day && Object.keys(u2.due_by_day).sort().join() === 'M,T', JSON.stringify(u2.due_by_day) + ' ' + JSON.stringify(r));
  check('... and the earliest as due_at', typeof u2.due_at === 'string' && u2.due_at === u2.due_by_day?.M);
  const ins = writesTo('assignment_due_dates', 'insert')[0]?.payload || [];
  eq('... and one per-section row for every section', [].concat(ins).map(x => x.section_id).sort(), ['s-m', 's-t']);
  check('... each at its own track\'s deadline', [].concat(ins).every(x => x.due_at === u2.due_by_day?.[x.section_id === 's-m' ? 'M' : 'T']));

  // The release date
  reset({ 'assignment_offerings.select': { id: 'o-1', entered_on_new_page: false } });
  await I.updateItem(db, ctx2, older, { ...same(), opensDate: '2026-11-06', opensTime: '07:00' });
  check('a moved opening date is written', 'opens_at' in (writesTo('assignment_offerings', 'update')[0]?.payload || {}));

  // Removal of an item that has cadet work is refused by default, and goes through only when asked for explicitly.
  reset({ 'assignment_offerings.select': { id: 'o-1', assignment_id: 'a-1', entered_on_new_page: false }, 'submissions.select': { __count: 2 } });
  r = await I.removeItem(db, 'o-1');
  check('with cadet work, removal is refused by default and writes nothing', r.refused && CALLS.filter(c => c.verb === 'delete').length === 0);
  const pre = await I.previewRemoval(db, 'o-1', { withWork: true });
  check('the preview with work reports the counts instead of refusing', !pre.error && pre.work.submissions === 2);
  reset({ 'assignment_offerings.select': { id: 'o-1', assignment_id: 'a-1', entered_on_new_page: false }, 'submissions.select': { __count: 2 } });
  r = await I.removeItem(db, 'o-1', { questions: 0, keys: 0, keysConfirmed: false }, { withWork: true, shown: { submissions: 2, grades: 0, reports: 0 } });
  check('asked for explicitly, the removal deletes the offering and its assignment', !r.error && CALLS.some(c => c.table === 'assignment_offerings' && c.verb === 'delete'), r.error?.message);

  // The counts the person was shown are counted again right before the delete.
  const ofr = { 'assignment_offerings.select': { id: 'o-1', assignment_id: 'a-1', entered_on_new_page: false } };
  const withReports = (subs, grades, reps, extra = {}) => ({
    ...ofr,
    'submissions.select': (st) => (st.opts?.head ? { __count: subs } : Array.from({ length: subs }, (_, i) => ({ id: 's' + i }))),
    'grades.select': { __count: grades },
    'submission_activities.select': { __count: reps },
    ...extra,
  });
  const deleted = () => CALLS.some(c => c.verb === 'delete');
  const ack0 = { questions: 0, keys: 0, keysConfirmed: false };
  reset(withReports(2, 1, 3));
  const p3 = await I.previewRemoval(db, 'o-1', { withWork: true });
  eq('the preview counts submissions, grades and tutor reports', p3.work, { submissions: 2, grades: 1, reports: 3 });
  reset(withReports(2, 1, 3));
  r = await I.removeItem(db, 'o-1', ack0, { withWork: true, shown: { submissions: 2, grades: 1, reports: 3 } });
  check('the numbers shown still match: it deletes', !r.error && deleted(), JSON.stringify(r));
  reset(withReports(2, 1, 3));
  r = await I.removeItem(db, 'o-1', ack0, { withWork: true });
  check('with work and no numbers shown, nothing is deleted and the current numbers come back', !deleted() && r.needsWorkConfirm?.submissions === 2, JSON.stringify(r));
  reset(withReports(2, 2, 3));
  r = await I.removeItem(db, 'o-1', ack0, { withWork: true, shown: { submissions: 2, grades: 1, reports: 3 } });
  check('a grade written while the dialog was open: nothing is deleted, the new numbers come back',
    !deleted() && !r.error && r.needsWorkConfirm?.grades === 2 && r.impact && r.impact.questions === 0, JSON.stringify(r));
  reset(withReports(3, 1, 3));
  r = await I.removeItem(db, 'o-1', ack0, { withWork: true, shown: { submissions: 2, grades: 1, reports: 3 } });
  check('a submission arrived while the dialog was open: nothing is deleted', !deleted() && r.needsWorkConfirm?.submissions === 3);
  reset(withReports(2, 1, 4));
  r = await I.removeItem(db, 'o-1', ack0, { withWork: true, shown: { submissions: 2, grades: 1, reports: 3 } });
  check('a tutor report arrived while the dialog was open: nothing is deleted', !deleted() && r.needsWorkConfirm?.reports === 4);
  // A count that fails is not zero.
  reset(withReports(2, 1, 3, { 'submission_activities.select': { __error: { message: 'boom' } } }));
  r = await I.removeItem(db, 'o-1', ack0, { withWork: true, shown: { submissions: 2, grades: 1, reports: 0 } });
  check('a failed tutor-report count blocks the delete with a plain sentence',
    !deleted() && r.refused === true && r.error?.message === 'Could not count the work on this assignment. Nothing was deleted.', JSON.stringify(r));
  reset(withReports(2, 1, 3, { 'submissions.select': (st) => (st.opts?.head ? { __count: 2 } : { __error: { message: 'boom' } }) }));
  r = await I.removeItem(db, 'o-1', ack0, { withWork: true, shown: { submissions: 2, grades: 1, reports: 3 } });
  check('a failed read of the submissions blocks the delete too', !deleted() && r.refused === true && /Nothing was deleted/.test(r.error?.message || ''));

  const html = read('site/faculty/items.html');
  check('the page holds the removal behind a 5 second press and shows the counts first', /wireHoldButton/.test(html) && /ms: 5000/.test(html) && /id="rm-modal"/.test(html));
  check('the page passes the shown counts to the delete and shows new ones if they moved', /shown: \{ submissions: pre\.work\.submissions/.test(html) && /res\.needsWorkConfirm/.test(html));
  check('a person who only reads is told so when an address asks to add or open an assignment', /Only directors add or change assignments\. Ask your course director\./.test(html));
  check('the page has the access control and the cadet preview', /id="i-access"/.test(html) && /id="preview-modal"/.test(html));
  const fwd = read('site/faculty/lessons.html');
  check('lessons.html forwards with its script file only', /lessons-forward\.js/.test(fwd) && !/<script>/.test(fwd));
  check('the forwarder keeps the query string and the hash', /location\.replace\('items\.html' \+ location\.search \+ location\.hash\)/.test(read('site/js/lessons-forward.js')));
  check('the page opens any assignment from a ?a= link, whichever page made it', !/entered on the older page, so it is read-only/.test(html));
}

/* ─────────────────────────────────────────────────────────────────
 * 2026-12-11: typed questions (a preflight's) are written on the Questions page, like homework's.
 * ───────────────────────────────────────────────────────────────── */
section('a new typed response starts with the two reading questions, and its access setting');
{
  const FR = await import('../../site/js/free-response.js');
  const typedForm = (o = {}) => form({ kindId: 'preflight', delivery: 'typed_response', grading: 'human_graded', points: '2', ...o });
  reset({ 'assignments.select': [] });
  await I.createItem(db, ctx, typedForm());
  const content = writesTo('activities', 'insert')[0].payload.content;
  eq('the content holds the reading-time and reading-reflection questions', (content.questions || []).map(q => q.role), ['reading_time', 'reading_reflection']);
  eq('open is the default access', content.access, 'open');
  reset({ 'assignments.select': [] });
  await I.createItem(db, ctx, typedForm({ access: 'by_permission' }));
  eq('the access setting from the form is kept', writesTo('activities', 'insert')[0].payload.content.access, 'by_permission');
  reset({ 'assignments.select': [] });
  await I.createItem(db, ctx, typedForm({ freeResponse: FR.emptyEditor() }));
  eq('a form that brings an editor still uses it', writesTo('activities', 'insert')[0].payload.content.questions.length, 2);
  reset({ 'assignments.select': [] });
  await I.createItem(db, ctx, form());
  eq('questions answered on the site still start with no content', writesTo('activities', 'insert')[0].payload.content, {});
}

section('the access setting is saved by itself, keeping questions saved meanwhile');
{
  const path = { activityId: 'act-1', content: { access: 'open', questions: [{ id: 'q1' }] } };
  reset({ 'activities.select': { content: { access: 'open', questions: [{ id: 'q1' }, { id: 'q2' }] } } });
  eq('the same value writes nothing', [await I.saveAccess(db, path, 'open'), writesTo('activities', 'update').length], [null, 0]);
  eq('no value from the form writes nothing', [await I.saveAccess(db, path, undefined), writesTo('activities', 'update').length], [null, 0]);
  eq('a change is written', await I.saveAccess(db, path, 'by_permission'), null);
  const w = writesTo('activities', 'update');
  eq('one write, of the content read just before, with only the access changed', [w.length, w[0].payload.content.access, w[0].payload.content.questions.length, w[0].filters.id], [1, 'by_permission', 2, 'act-1']);
  reset();
  eq('a new title alone is written, without reading the content', [await I.saveAccess(db, { ...path, title: 'Old' }, 'open', 'New'), writesTo('activities', 'update')[0]?.payload, writesTo('activities', 'select').length], [null, { title: 'New' }, 0]);
  reset();
  eq('the same title writes nothing', [await I.saveAccess(db, { ...path, title: 'Same' }, 'open', 'Same'), CALLS.length], [null, 0]);
  reset({ 'activities.select': { content: { access: 'open' }, updated_at: 'tA' }, 'activities.update': [] });
  const clash = await I.saveAccess(db, path, 'by_permission');
  check('the access write is guarded on the row as read, and a row changed in between is refused, not overwritten',
    /saved by someone else/.test(clash?.message || '') && writesTo('activities', 'update')[0].filters.updated_at === 'tA');
  reset({ 'activities.select': null });
  check('a missing activity is an error, not a silent write', /no longer exists/.test((await I.saveAccess(db, path, 'by_permission'))?.message || '') && writesTo('activities', 'update').length === 0);
}

section('saveWrittenQuestions: the Questions page save of typed questions');
{
  const FR = await import('../../site/js/free-response.js');
  const stored = FR.contentFromEditor(FR.emptyEditor(), { keepKeys: true });
  stored.questions.push({ id: 'q3', type: 'free_response', text: 'Why?', points: 1 });
  const target = (o = {}) => ({ offeringId: 'off-1', activityId: 'act-1', updatedAt: 't0', points: 2, questions: stored.questions, ...o });
  const editor = () => { const e = FR.editorFromContent(stored, null); e.baseline = I.contentSnapshot(e); e.keyState = 'ok'; e.idsState = 'ok'; return e; };

  reset();
  let e = editor();
  eq('nothing changed: nothing is written', [(await I.saveWrittenQuestions(db, target(), e)).unchanged, CALLS.length], [true, 0]);

  reset();
  e = editor(); e.questions[2].text = 'Why does it attract?';
  let r = await I.saveWrittenQuestions(db, target(), e);
  const up = writesTo('activities', 'update');
  eq('a text change writes the content once, guarded on the time read', [r.error, up.length, up[0].filters.updated_at, up[0].filters.id], [null, 1, 't0', 'act-1']);
  check('the written content holds the new text and no answer guidance', up[0].payload.content.questions[2].text === 'Why does it attract?' && !('expected_response' in up[0].payload.content.questions[2]));

  reset({ 'activities.update': [] });
  e = editor(); e.questions[2].text = 'Changed again';
  r = await I.saveWrittenQuestions(db, target(), e);
  check('a save over a newer one is refused, as changed by someone else', r.error === I.CHANGED_ERROR);

  reset();
  e = editor(); e.questions.splice(2, 1);
  reset({ 'submissions.select': { __count: 3 }, 'grades.select': { __count: 0 } });
  r = await I.saveWrittenQuestions(db, target(), e);
  check('a saved question cannot be dropped once there is work', /Nothing was changed/.test(r.error?.message || '') && writesTo('activities', 'update').length === 0);

  reset({ 'submissions.select': { __count: 0 }, 'grades.select': { __count: 0 } });
  e = editor(); e.questions.splice(2, 1);
  r = await I.saveWrittenQuestions(db, target(), e);
  eq('with no work it can be dropped', [r.error, writesTo('activities', 'update').length], [null, 1]);

  reset({ 'submissions.select': { __count: 4 }, 'grades.select': { __count: 4 } });
  e = editor(); e.questions[2].points = 2;
  r = await I.saveWrittenQuestions(db, target(), e);
  check('new question points on graded work are asked first, and nothing is written', r.needsPointsConfirm?.grades === 4 && r.needsPointsConfirm.questionPoints === true && writesTo('activities', 'update').length === 0);

  reset();
  e = editor(); e.questions[2].text = 'No time known';
  r = await I.saveWrittenQuestions(db, target({ updatedAt: null }), e);
  check('a save with no time read is refused, not written unguarded', r.error === I.CHANGED_ERROR && CALLS.length === 0);

  // The points check, and "change the assignment to N points".
  e = editor();
  eq('the starter set plus one 1-point question matches a 2-point assignment', I.pointsMismatch(e, 2), null);
  eq('more than the assignment', I.pointsMismatch(e, 1), { kind: 'over', questions: 2, assignment: 1 });
  eq('less than the assignment', I.pointsMismatch(e, 5), { kind: 'under', questions: 2, assignment: 5 });
  eq('no comparison when the assignment has no points', [I.pointsMismatch(e, 0), I.pointsMismatch(e, '')], [null, null]);
  e.questions[2].points = 0.1; e.questions[1].points = 0.2;
  eq('a sum like 0.1 + 0.2 still matches 0.3', I.pointsMismatch(e, 0.3), null);

  reset();
  e = editor(); e.questions[2].points = 3;
  r = await I.saveWrittenQuestions(db, target(), e, { assignmentPoints: 4 });
  const ao = writesTo('assignment_offerings', 'update');
  eq('"change" writes the questions, then the assignment points, guarded on the points read',
    [r.error, r.pointsSetTo, writesTo('activities', 'update').length, ao.length, ao[0]?.payload.points_possible, ao[0]?.filters.points_possible], [null, 4, 1, 1, 4, 2]);

  reset();
  e = editor();
  r = await I.saveWrittenQuestions(db, target(), e, { assignmentPoints: 3 });
  eq('with no question change it writes only the assignment points', [r.error, writesTo('activities', 'update').length, writesTo('assignment_offerings', 'update').length], [null, 0, 1]);

  reset({ 'assignment_offerings.update': [] });
  e = editor(); e.questions[2].text = 'Points raced';
  r = await I.saveWrittenQuestions(db, target(), e, { assignmentPoints: 3 });
  check('points changed by someone else in between: the questions are saved and the page is told to reload', r.saved === true && /were not changed/.test(r.error?.message || ''));

  const graded = [{ id: 'g1', enrollment_id: 'en1', question_scores: { q3: { score: 1, max: 1, status: 'full' } }, is_finalized: true, points_possible: 2 }];
  reset({ 'grades.select': graded });
  r = await I.saveWrittenQuestions(db, target(), editor(), { assignmentPoints: 3, points: true });
  eq('a change to the assignment\'s points alone does not rewrite the marks given (as on the Assignments page)', [r.error, writesTo('grades', 'upsert').length], [null, 0]);

  reset({ 'grades.select': graded, 'assignment_offerings.update': [] });
  e = editor(); e.questions[2].points = 2;
  r = await I.saveWrittenQuestions(db, target(), e, { assignmentPoints: 3, points: true });
  check('points refused after new question points: the grades are still rescored, to the old points, and the message says both',
    writesTo('grades', 'upsert').length === 1 && writesTo('grades', 'upsert')[0].payload[0].points_possible === 2 && /questions were saved/.test(r.error?.message || '') && /were not changed/.test(r.error?.message || ''));

  reset({ 'assignment_offerings.update': [] });
  r = await I.saveWrittenQuestions(db, target(), editor(), { assignmentPoints: 3 });
  check('questions unchanged and points refused: nothing was saved, so the page is not told it was', r.saved === false && /were not changed/.test(r.error?.message || ''));

  reset({ 'submissions.select': { __count: 2 }, 'grades.select': { __count: 2 } });
  e = editor();
  r = await I.saveWrittenQuestions(db, target(), e, { assignmentPoints: 3 });
  check('new assignment points on graded work are asked first, and nothing is written', r.needsPointsConfirm?.assignmentPoints === true && r.needsPointsConfirm.to === 3 && writesTo('assignment_offerings', 'update').length === 0);

  reset();
  check('new points must be above 0', /above 0/.test((await I.saveWrittenQuestions(db, target(), editor(), { assignmentPoints: 0 })).error?.message || ''));

  // Any question can be removed, the two reading questions too.
  reset({ 'submissions.select': { __count: 0 }, 'grades.select': { __count: 0 } });
  e = editor(); e.questions = e.questions.filter(x => x.role !== 'reading_time' && x.role !== 'reading_reflection');
  r = await I.saveWrittenQuestions(db, target(), e);
  eq('with no work the two reading questions can both be removed', [r.error, writesTo('activities', 'update')[0]?.payload.content.questions.map(x => x.id)], [null, ['q3']]);

  reset();
  e = editor(); e.questions[2].text = '';
  r = await I.saveWrittenQuestions(db, target(), e);
  check('a problem with the set is returned as sentences, and nothing is written', r.problems?.length > 0 && CALLS.length === 0);
}

section('the Questions page holds typed questions; the form only links to them');
{
  const q = read('site/faculty/questions.html');
  const html = read('site/faculty/items.html');
  check('the Questions page mounts the editor and saves through saveWrittenQuestions', /mountFreeResponse\(\$\('w-editor'\)/.test(q) && /I\.saveWrittenQuestions\(db, target, fr\.get\(\), ack\)/.test(q));
  check('it asks before new points change grades, then saves with the answer', /I\.pointsChangeWarning\(item\.title, res\.needsPointsConfirm\)/.test(q) && /saveWrittenQuestions\(db, target, fr\.get\(\), \{ \.\.\.\(ack \|\| \{\}\), points: true \}\)/.test(q));
  check('every save checks the points first, with the site\'s own pop-up', /I\.pointsMismatch\(fr\.get\(\), item\.points\)/.test(q) && /await askPoints\(mm\)/.test(q) && /id="pts-modal"/.test(q) && !/(window\.(alert|confirm)\()/.test(q.slice(q.indexOf('function askPoints'), q.indexOf('async function saveWritten'))));
  check('more: change the assignment, or keep its points as a limit', /card\('change', `Change the assignment to \$\{pts\(q, q\)\}`/.test(q) && /card\('keep', `Keep \$\{pts\(a, a\)\}`/.test(q));
  check('less: go back (nothing saved), or save anyway', /card\('fix', 'Go back and fix the points'/.test(q) && /card\('save', 'Save anyway'/.test(q) && /if \(!pick \|\| pick === 'fix'\)/.test(q));
  check('"change" saves with the question total as the new assignment points', /if \(pick === 'change'\) ack = \{ assignmentPoints: mm\.questions \}/.test(q));
  check('the question list has no extra outer card (one edge for every box)', /<div class="q-written" id="w-editor"><\/div>/.test(q));
  check('it warns before leaving with changes not saved', /beforeunload/.test(q) && /writtenDirty\(\)/.test(q));
  check('a save whose grades could not all be updated reloads first, then says so', /if \(res\.error && !res\.saved\)/.test(q) && /if \(partial\) showWrittenError\(partial\)/.test(q));
  check('the form shows an "Open the questions page" link for a saved typed response', /typedSaved\s*\n?\s*\? `<a class="btn btn-primary" id="i-q-link"/.test(html));
  check('a new typed response goes to the Questions page after its first save', /form\.delivery === 'typed_response' && !lessonNote/.test(html));
  check('the list row offers Questions for a typed response too', /const hasTyped = /.test(html));
  check('the form sends the access setting, not an editor', /access: \$\('i-access'\)\.checked \? 'by_permission' : 'open'/.test(html) && !/freeResponse:/.test(html));
}

process.exit(summary() ? 0 : 1);
