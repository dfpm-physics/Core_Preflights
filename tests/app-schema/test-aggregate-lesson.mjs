// test-aggregate-lesson.mjs — the aggregate-lesson edge function's logic (supabase/functions/aggregate-lesson/).
//
// WHAT THIS DEFENDS
//   * Who asks comes only from the session: no session, a forced password change, a person who is not staff, or the
//     Rewrite button pressed by somebody who is not a director, reaches no Google call.
//   * A run starts only when it should: after a deadline (plus a minute), not 00:00-04:30 Denver, not while the stored
//     summary is current, and late work reruns it at most every RERUN_HOURS unless a new deadline has passed.
//   * The output has the /lesson-aggregate shape the report page reads: one summary per instructor across their due
//     sections, notes only for sections the model names, per section a recommendation and at most 3 quotes from THAT
//     section's cadets, and __all__ only when every section is due.
//   * No student id reaches the model; quotes go by opaque reference and map back on the server.
//   * The key goes to Google in one header and nowhere else (responses, logs, usage rows, the saved payload, errors).
//   * Every Google answer is a course_ai_usage row (kind aggregate, charged to the offering, the right key_source);
//     a usage row that cannot be written stops the run, which is closed as failed.
//   * The award is whatever app.aggregation_start says; the request cannot ask for one. Its key is the day track.
//   * Money (the 2026-12-29 review): a lesson with a written path is left alone ("mixed"); an automatic run never
//     replaces a scope another writer made ("manual"); a failed run is not retried on every visit; one failed call
//     stops the rest from starting; a dropped call is recorded with an estimate; the caps are rechecked before each
//     call; the run stops inside RUN_BUDGET_MS; a second viewer during a run gets "busy", not "fresh".
//   * PRICES is a copy of gemini-course-proxy/tutor.js PRICES; this fails if they drift.
//
// WHAT THIS CANNOT PROVE
//   Deno, the JWT check, the SQL in migration 102 (the lock, the merge, who gets the award), or Google's prose.

import * as H from '../../supabase/functions/aggregate-lesson/handler.js';
import { summarize, quoteCandidates, canonId } from '../../supabase/functions/aggregate-lesson/summarize.js';
import { cleanInstructor, fit, CAPS } from '../../supabase/functions/aggregate-lesson/prompt.js';
import { PRICES as TUTOR_PRICES } from '../../supabase/functions/gemini-course-proxy/tutor.js';
import { check, eq, section, summary } from './mini-assert.mjs';

const KEY = 'AIzaTESTKEY-aggregate-never-to-appear-0123456789';   // allowlist-secret: a fake key, made up for this test
const UID = '11111111-1111-4111-8111-111111111111';
const INS_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const INS_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OFF = '22222222-2222-4222-8222-222222222222';
const AO = '33333333-3333-4333-8333-333333333333';
const S = { M1A: '44444444-0000-4000-8000-000000000001', M2A: '44444444-0000-4000-8000-000000000002',
  T1A: '44444444-0000-4000-8000-000000000003' };
const M_DUE = '2026-12-10T06:59:59.000Z';     // 2359 Denver on 9 Dec
const T_DUE = '2026-12-11T06:59:59.000Z';

function report(id, i, { meaningful = true, misc = 'superposition-scalar', text } = {}) {
  return {
    schema: 1, effort: 3 + (i % 3), overall_understanding: 2 + (i % 3), self_rated_understanding: 4,
    completed: true,
    objectives: [{ key: 'superpose', label: 'Superpose forces', understanding: 1 + (i % 4) },
      { key: 'coulomb', label: 'Coulomb law', understanding: 4 }],
    misconceptions: i % 2 ? [{ id: misc, label: 'Adds magnitudes', severity: i % 4 === 1 ? 'major' : 'minor',
      description: 'Adds force magnitudes without directions.', evidence: 'I just add the two forces.' }] : [],
    reading_reflection: { text: text ?? `Reflection ref-${id % 1000}: the field lines picture made the inverse square law click.`,
      meaningful, engagement: i % 5, topics: ['field lines'] },
    flags: { needs_follow_up: i === 3, notable: false },
  };
}

function rows() {
  const out = [];
  let sid = 3009000000;
  for (const [code, n] of [['M1A', 5], ['M2A', 4], ['T1A', 3]]) {
    for (let i = 0; i < n; i++) {
      sid++;
      out.push({ student_id: sid, section_id: S[code], updated_at: `2026-12-09T2${i}:00:00Z`, effort: 3 + (i % 3),
        content: report(sid, i, { meaningful: !(code === 'M1A' && i === 4) }) });
    }
  }
  out.push({ student_id: 3009999999, section_id: S.M1A, updated_at: 'x', effort: null, content: { schema: 2 } });
  return out;
}

function inputs(over = {}) {
  return {
    status: 'ok', now: null, assignment_offering_id: AO, course_offering_id: OFF, points_possible: 2,
    assignment_slug: 'preflight-08', title: 'Lesson 8: Superposition', activity_id: 'act-1',
    activity_slug: 'socratic-test-l08-0a1b2c3d',
    caller: { is_staff: true, is_director: false, is_admin: false }, award_enabled: true,
    key: { source: 'course', ready: true, offering_month_cap_usd: 30, offering_day_cap_usd: 5,
      offering_month_usd: 0, offering_day_usd: 0 },
    sections: [{ id: S.M1A, code: 'M1A', meeting_days: ['M'], due: M_DUE },
      { id: S.M2A, code: 'M2A', meeting_days: ['M'], due: M_DUE }, { id: S.T1A, code: 'T1A', meeting_days: ['T'], due: T_DUE }],
    instructors: [{ id: INS_A, name: 'Instructor Alpha', section_ids: [S.M1A, S.T1A] },
      { id: INS_B, name: 'Instructor Bravo', section_ids: [S.M2A] }],
    rows: rows(), existing: null, running: false, last_auto_at: null, last_input_fp: null, awarded_keys: [],
    has_written: false, ...over,
  };
}

/** Google stand-in: answers the instructor and course prompts from their own inputs. */
function google(w) {
  return async (url, init) => {
    const body = JSON.parse(init.body);
    w.calls.push({ url, headers: init.headers, body });
    if (w.slowMs) w.clock = new Date(w.clock.getTime() + w.slowMs);
    if (w.drop && w.drop-- > 0) throw new Error('network dropped');
    const status = w.googleStatus.length ? w.googleStatus.shift() : 200;
    if (status !== 200) {
      const err = status === 400 && w.thinking400 ? { error: { message: 'thinkingConfig is not supported' } } : { error: { message: 'nope' } };
      return { status, ok: false, json: async () => err };
    }
    const sys = body.systemInstruction.parts[0].text;
    const input = JSON.parse(body.contents[0].parts[0].text);
    let ans;
    if (sys.includes('whole course')) {
      ans = { readiness_summary: `Course: ${input.instructor_summaries.length} summaries read.`,
        misconception_recommendation: 'Re-derive superposition with signed components.\nOn the board.' };
    } else {
      const sections = input.sections.map((s) => ({ section_code: s.section_code,
        misconception_recommendation: `Work a signed-vector example in ${s.section_code}.`,
        quote_refs: [...s.reflections.map((r) => r.ref), 'M2A-1', 'nonsense'].slice(0, 5) }));
      sections.push({ section_code: 'ZZZ', misconception_recommendation: 'not a section', quote_refs: [] });
      ans = { readiness_summary: `Summary across ${input.sections.map((s) => s.section_code).join('+')}. ` + 'x'.repeat(w.longSummary || 0),
        section_notes: [{ section_code: input.sections[0].section_code, note: 'Concentrated scalar adding here.' },
          { section_code: 'ZZZ', note: 'not mine' }],
        sections };
    }
    return { status: 200, ok: true, json: async () => ({ modelVersion: 'test-1',
      candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(ans) }] } }],
      usageMetadata: { promptTokenCount: 3000, candidatesTokenCount: 400, thoughtsTokenCount: 200 } }) };
  };
}

function world(over = {}, opts = {}) {
  const w = { calls: [], usage: [], logs: [], saved: [], failed: [], started: [], bg: [], googleStatus: [], ...opts };
  w.inp = inputs(over);
  w.clock = new Date(opts.at || '2026-12-10T15:00:00Z');   // 08:00 Denver on 10 Dec: M due, T not yet
  w.deps = {
    getUser: async (jwt) => (jwt === 'good' ? { id: UID, app_metadata: {} }
      : jwt === 'rotate' ? { id: UID, app_metadata: { must_change_password: true } } : null),
    inputs: async () => w.inp,
    start: async (ao, uid, trigger, key) => { w.started.push({ ao, uid, trigger, key });
      return opts.startReply || { status: 'started', run_id: 'run-1', award: trigger === 'auto', award_count: 4 }; },
    save: async (...a) => { w.saved.push(a); },
    fail: async (...a) => { w.failed.push(a); },
    keyValue: async () => KEY,
    departmentKeyValue: async () => 'DEPT-' + KEY,
    logUsage: async (row) => { if (opts.usageBroken) throw new Error('usage row not written'); w.usage.push(row); },
    fetch: google(w),
    now: () => w.clock,
    log: (o) => w.logs.push(o),
    background: (p) => w.bg.push(p),
  };
  return w;
}

const req = (body, jwt = 'good', method = 'POST') => new Request('https://x/functions/v1/aggregate-lesson', {
  method, headers: jwt ? { Authorization: `Bearer ${jwt}` } : {}, body: method === 'POST' ? JSON.stringify(body) : undefined });
async function call(w, body, jwt) {
  const r = await H.handle(req(body, jwt), w.deps);
  const j = await r.json();
  await Promise.all(w.bg);
  return j;
}
const AUTO = { assignment_offering_id: AO, trigger: 'auto' };
const BUTTON = { assignment_offering_id: AO, trigger: 'button' };

// ── Who may ask ─────────────────────────────────────────────────────────────────────────────────────────────────
section('who may ask');
{
  let w = world();
  eq('no token: not_signed_in', (await call(w, AUTO, null)).error, 'not_signed_in');
  eq('bad token: not_signed_in', (await call(w, AUTO, 'bad')).error, 'not_signed_in');
  eq('forced password change: refused', (await call(w, AUTO, 'rotate')).error, 'must_change_password');
  eq('bad offering id: bad_request', (await call(w, { assignment_offering_id: 'x', trigger: 'auto' })).error, 'bad_request');
  eq('unknown trigger: bad_request', (await call(w, { assignment_offering_id: AO, trigger: 'award' })).error, 'bad_request');
  w = world({ status: 'not_staff' });
  eq('not staff: refused', (await call(w, AUTO)).error, 'not_staff');
  w = world();
  eq('button by a non-director: refused', (await call(w, BUTTON)).error, 'not_director');
  check('none of those reached Google', w.calls.length === 0);
  w = world({ activity_id: null });
  eq('no interactive activity: not_ipep', (await call(w, AUTO)).status, 'not_ipep');
  w = world({ has_written: true, caller: { is_staff: true, is_director: true, is_admin: false } });
  eq('a written path as well: mixed (auto)', (await call(w, AUTO)).status, 'mixed');
  eq('a written path as well: mixed (button)', (await call(w, BUTTON)).status, 'mixed');
  check('  no Google call, nothing started', w.calls.length === 0 && w.started.length === 0);
  const opt = await H.handle(new Request('https://x', { method: 'OPTIONS' }), w.deps);
  check('OPTIONS answers CORS', opt.headers.get('Access-Control-Allow-Origin') === '*');
}

// ── When a run starts ─────────────────────────────────────────────────────────────────────────────────────────────
section('when a run starts');
{
  let w = world({}, { at: '2026-12-10T06:59:00Z' });
  let j = await call(w, AUTO);
  eq('before any deadline: not_due', j.status, 'not_due');
  eq('  and says the next deadline', j.next_due, M_DUE);
  w = world({}, { at: '2026-12-10T07:00:30Z' });
  eq('30 s after the deadline: still not_due (one-minute grace)', (await call(w, AUTO)).status, 'not_due');
  w = world({}, { at: '2026-12-10T10:00:00Z' });          // 03:00 Denver
  eq('03:00 Denver: waiting for 0430', (await call(w, AUTO)).status, 'waiting');
  w = world({}, { at: '2026-12-10T11:29:00Z' });          // 04:29 Denver
  eq('04:29 Denver: still waiting', (await call(w, AUTO)).status, 'waiting');
  w = world({}, { at: '2026-12-10T11:30:00Z' });          // 04:30 Denver
  eq('04:30 Denver: starts', (await call(w, AUTO)).status, 'started');
  w = world({ caller: { is_staff: true, is_director: true, is_admin: false } }, { at: '2026-12-10T10:00:00Z' });
  eq('the director button ignores quiet hours', (await call(w, BUTTON)).status, 'started');
  check('  and never earns the award: trigger sent as button', w.started[0].trigger === 'button');
  w = world({ rows: [] });
  eq('no reports: no_work', (await call(w, AUTO)).status, 'no_work');
  w = world({ key: { source: 'course', ready: false } });
  eq('no key: no_key, nothing started', (await call(w, AUTO)).status, 'no_key');
  check('  start not called', w.started.length === 0);
  w = world({ key: { source: 'course', ready: true, offering_month_cap_usd: 10, offering_month_usd: 10 } });
  const capped = await call(w, AUTO);
  eq('month cap reached: cap', [capped.status, capped.cap], ['cap', 'offering_cap']);
  w = world({ key: { source: 'department', ready: true, department_month_cap_usd: 50, department_month_usd: 51 } });
  eq('department cap reached: cap', (await call(w, AUTO)).cap, 'department_cap');
  w = world({ running: true });
  eq('a run already going: busy', (await call(w, AUTO)).status, 'busy');
  w = world({}, { startReply: { status: 'busy' } });
  eq('the database lock says busy: busy', (await call(w, AUTO)).status, 'busy');
  check('  no Google call', w.calls.length === 0);
}

// ── A run, M day only ─────────────────────────────────────────────────────────────────────────────────────────────
section('a run after the M deadline');
{
  const w = world();
  const j = await call(w, AUTO);
  eq('started, with the award the database gave', [j.status, j.run_id, j.award, j.award_count], ['started', 'run-1', true, 4]);
  check('expect_seconds is a small positive number', j.expect_seconds > 0 && j.expect_seconds <= 90);
  eq('award key is the day track of the newest passed deadline', w.started[0].key, 'track:M');
  eq('two Google calls (one per instructor with due work), no course call', w.calls.length, 2);
  check('every call carries the key in x-goog-api-key', w.calls.every((c) => c.headers['x-goog-api-key'] === KEY));
  check('JSON output asked for', w.calls.every((c) => c.body.generationConfig.responseMimeType === 'application/json'));
  const sent = JSON.stringify(w.calls.map((c) => c.body));
  check('no student id reaches the model', !/3009\d{6}/.test(sent));
  check('T1A (not due) is not sent', !sent.includes('T1A'));
  check('a reflection marked not meaningful is not offered as a quote', !sent.includes('Reflection ref-5:'));
  eq('saved once, not failed', [w.saved.length, w.failed.length], [1, 0]);
  const [run, patch, summaryText, detail, status] = w.saved[0];
  eq('run id and status', [run, status], ['run-1', 'success']);
  const sc = patch.scopes;
  eq('scope keys: two sections and two instructors, no __all__',
    Object.keys(sc).sort(), [S.M1A, S.M2A, `instr:${INS_A}`, `instr:${INS_B}`].sort());
  eq('instructor A summary covers only due sections', sc[`instr:${INS_A}`].readiness_summary, 'Summary across M1A.');
  eq('instructor A keeps all their section ids (for the page)', sc[`instr:${INS_A}`].section_ids, [S.M1A, S.T1A]);
  eq('instructor A sections_due', sc[`instr:${INS_A}`].meta.sections_due, ['M1A']);
  eq('a note for a section the call had, mapped to its id', sc[`instr:${INS_A}`].section_notes,
    [{ section_id: S.M1A, section_code: 'M1A', note: 'Concentrated scalar adding here.' }]);
  const m1 = sc[S.M1A];
  eq('section scope shape', Object.keys(m1).sort(),
    ['meta', 'misconception_recommendation', 'readiness_summary', 'section_code', 'section_id', 'selected_quotes'].sort());
  eq('section readiness_summary is null (it lives on the instructor)', m1.readiness_summary, null);
  eq('three quotes at most', m1.selected_quotes.length, 3);
  const m1ids = new Set(w.inp.rows.filter((r) => r.section_id === S.M1A).map((r) => r.student_id));
  check('every M1A quote is an M1A cadet (a ref from M2A is dropped)', m1.selected_quotes.every((q) => m1ids.has(q.student_id) && q.section_id === S.M1A));
  eq('meta n counts only schema:1 rows', m1.meta.n, 5);
  check('meta has a 16-hex fingerprint', /^[0-9a-f]{16}$/.test(m1.meta.source_fingerprint));
  check('generated_by names this function', patch.generated_by.startsWith('ipep-aggregate@'));
  check('summary line names the counts', /2 instructors, 2 sections/.test(summaryText));
  eq('detail', [detail.sections, detail.instructors, detail.whole_course], [2, 2, false]);
  eq('two usage rows', w.usage.length, 2);
  check('usage rows: kind aggregate, charged to offering, course key, a cost',
    w.usage.every((u) => u.kind === 'aggregate' && u.charged_to === 'offering' && u.key_source === 'course' && u.est_cost_usd > 0 && u.auth_user_id === null));
  const everything = JSON.stringify([j, w.usage, w.logs, w.saved, w.failed]);
  check('the key appears in no response, log, usage row or saved payload', !everything.includes(KEY));
}

// ── A run after every deadline ──────────────────────────────────────────────────────────────────────────────────────
section('a run after every deadline');
{
  const existing = { scopes: { [`instr:${INS_B}`]: { instructor_name: 'Instructor Bravo', section_codes: ['M2A'],
    readiness_summary: 'old B', meta: { source_fingerprint: 'stale', generated_by: 'ipep-aggregate@2026-12-10' } } } };
  const w = world({ existing, awarded_keys: ['track:M'] }, { at: '2026-12-11T15:00:00Z' });
  const j = await call(w, AUTO);
  eq('started; award key is now the T track', [j.status, w.started[0].key], ['started', 'track:T']);
  eq('three calls: two instructors and the course', w.calls.length, 3);
  const sc = w.saved[0][1].scopes;
  eq('instructor A now covers M1A and T1A', sc[`instr:${INS_A}`].readiness_summary, 'Summary across M1A+T1A.');
  check('__all__ written', !!sc.__all__);
  eq('__all__ recommendation is one paragraph', sc.__all__.misconception_recommendation, 'Re-derive superposition with signed components. On the board.');
  eq('__all__ carries no quotes and is complete', [sc.__all__.selected_quotes, sc.__all__.meta.coverage.complete], [[], true]);
  eq('__all__ n is every schema:1 row', sc.__all__.meta.n, 12);
  eq('status success', w.saved[0][4], 'success');
}

// ── Freshness and reruns ───────────────────────────────────────────────────────────────────────────────────────────
section('freshness and reruns');
{
  const w1 = world();
  await call(w1, AUTO);
  const stored = { scopes: w1.saved[0][1].scopes };
  const fp = w1.saved[0][3].input_fp;
  check('the run records what it read (input_fp)', /^[0-9a-f]{16}:part$/.test(fp));
  const base = { existing: stored, awarded_keys: ['track:M'], last_auto_at: '2026-12-10T15:00:00Z', last_input_fp: fp };
  let w = world(base, { at: '2026-12-10T16:00:00Z' });
  eq('nothing changed: fresh', (await call(w, AUTO)).status, 'fresh');
  w = world({ ...base, running: true }, { at: '2026-12-10T16:00:00Z' });
  eq('a second viewer while a run is going: busy, not fresh', (await call(w, AUTO)).status, 'busy');
  w = world({ ...base, last_input_fp: null }, { at: '2026-12-10T16:00:00Z' });
  eq('the last run failed 1 h ago: waits, no paid retry on this visit', (await call(w, AUTO)).status, 'fresh');
  check('  nothing started', w.started.length === 0);
  w = world({ ...base, last_input_fp: null }, { at: '2026-12-10T21:01:00Z' });
  eq(`the last run failed ${H.RERUN_HOURS} h ago: tries again`, (await call(w, AUTO)).status, 'started');
  const more = rows();
  more.push({ student_id: 3009000077, section_id: S.M1A, updated_at: '2026-12-10T15:30:00Z', effort: 2, content: report(77, 1) });
  w = world({ existing: stored, rows: more, awarded_keys: ['track:M'], last_auto_at: '2026-12-10T15:00:00Z' }, { at: '2026-12-10T16:00:00Z' });
  eq('late work, last run 1 h ago: fresh (waits for RERUN_HOURS)', (await call(w, AUTO)).status, 'fresh');
  w = world({ existing: stored, rows: more, awarded_keys: ['track:M'], last_auto_at: '2026-12-10T15:00:00Z' }, { at: '2026-12-10T21:01:00Z' });
  eq(`late work, last run ${H.RERUN_HOURS} h ago: reruns`, (await call(w, AUTO)).status, 'started');
  w = world({ existing: stored, rows: more, awarded_keys: ['track:M'], last_auto_at: '2026-12-10T15:00:00Z',
    caller: { is_staff: true, is_director: true, is_admin: false } }, { at: '2026-12-10T16:00:00Z' });
  eq('the director button reruns at once', (await call(w, BUTTON)).status, 'started');
  w = world({ existing: stored, awarded_keys: ['track:M'], last_auto_at: '2026-12-10T15:00:00Z' }, { at: '2026-12-11T15:00:00Z' });
  eq('a new deadline (T) passed: runs again', (await call(w, AUTO)).status, 'started');
  const theirs = { scopes: { ...stored.scopes, [S.M1A]: { ...stored.scopes[S.M1A], meta: { generated_by: 'lesson-aggregate@2026-12-10' } } } };
  w = world({ existing: theirs }, { at: '2026-12-10T16:00:00Z' });
  eq('a scope /lesson-aggregate wrote: an automatic run leaves it (manual)', (await call(w, AUTO)).status, 'manual');
  w = world({ existing: theirs, caller: { is_staff: true, is_director: true, is_admin: false } }, { at: '2026-12-10T16:00:00Z' });
  eq('  the director button may replace it', (await call(w, BUTTON)).status, 'started');
}

// ── Failure paths ───────────────────────────────────────────────────────────────────────────────────────────────────
section('failure paths');
{
  let w = world({}, { googleStatus: [500] });
  let j = await call(w, AUTO);
  eq('Google 500: the page still got started', j.status, 'started');
  eq('  the run is closed as failed, nothing saved', [w.failed.length, w.saved.length], [1, 0]);
  check('  the error names no key', !JSON.stringify(w.failed).includes(KEY));
  check('  a usage row was still written for the answered call', w.usage.some((u) => u.http_status === 500));
  w = world({}, { usageBroken: true });
  await call(w, AUTO);
  eq('a usage row that cannot be written: failed, nothing saved', [w.failed.length, w.saved.length], [1, 0]);
  w = world({}, { googleStatus: [404, 404] });
  await call(w, AUTO);
  check('a 404 walks to the next model', w.calls.slice(0, 2).every((c) => c.url.includes(H.MODELS[0]))
    && w.calls.slice(2).every((c) => c.url.includes(H.MODELS[1])) && w.calls.length === 4);
  check('  a 404 writes no usage row (Google charged nothing)', w.usage.length === 2);
  eq('  and the run uses that model', w.saved[0][1].scopes[S.M1A].meta.model, H.MODELS[1]);
  w = world({}, { googleStatus: [400], thinking400: true });
  await call(w, AUTO);
  check('a 400 naming thinking retries without thinkingConfig', !!w.calls[0].body.generationConfig.thinkingConfig
    && w.calls.some((c) => !c.body.generationConfig.thinkingConfig));
  eq('  and still saves', w.saved.length, 1);
  w = world({ key: { source: 'department', ready: true } });
  await call(w, AUTO);
  check('department class: the department key is used', w.calls[0].headers['x-goog-api-key'] === 'DEPT-' + KEY);
  check('  usage rows say department', w.usage.every((u) => u.key_source === 'department'));
  w = world({}, { longSummary: 5000 });
  await call(w, AUTO);
  check(`a long summary is cut to ${CAPS.readiness}`, w.saved[0][1].scopes[`instr:${INS_A}`].readiness_summary.length <= CAPS.readiness);
  w = world({}, { drop: 1 });
  await call(w, AUTO);
  const est = w.usage.find((u) => u.http_status === 0);
  check('a dropped call is recorded with an estimate', !!est && est.est_cost_usd > 0 && est.output_tokens === H.EST_OUT_TOKENS);
  eq('  and the run is failed, nothing saved', [w.failed.length, w.saved.length], [1, 0]);
  check('  the failure records what was spent', w.failed[0][2].spent_usd > 0);
  w = world({ key: { source: 'course', ready: true, offering_day_cap_usd: 0.005, offering_day_usd: 0 } }, { at: '2026-12-11T15:00:00Z' });
  await call(w, AUTO);
  eq('the cap is rechecked before each call: the course call is not made', w.calls.length, 2);
  eq('  the instructor answers are kept (partial), no __all__', [w.saved[0][4], !!w.saved[0][1].scopes.__all__], ['partial', false]);
  check('  and the reason is recorded', /cap/.test(w.saved[0][3].course_error || ''));
  w = world({}, { at: '2026-12-11T15:00:00Z', slowMs: 70_000 });
  await call(w, AUTO);
  eq(`the run stops inside RUN_BUDGET_MS (${H.RUN_BUDGET_MS / 1000} s): no course call`, w.calls.length, 2);
  check('  saved partial, the reason recorded', w.saved[0][4] === 'partial' && /out of time/.test(w.saved[0][3].course_error || ''));
  let started = 0;
  const tasks = Array.from({ length: 6 }, (_, k) => async () => { started++; if (k === 0) throw new Error('first fails');
    await new Promise((r) => setTimeout(r, 5)); return k; });
  let threw = null;
  try { await H.pool(tasks, 2); } catch (e) { threw = e.message; }
  eq('one failed call stops the rest from starting (2 at a time: 2 started of 6)', [threw, started], ['first fails', 2]);
}

// ── Scopes the run removes or adds ──────────────────────────────────────────────────────────────────────────────────
section('scopes');
{
  const INS_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  let w = world({ existing: { scopes: { [`instr:${INS_C}`]: { instructor_name: 'Instructor Charlie', section_codes: ['M1A'],
    readiness_summary: 'gone', meta: { generated_by: 'ipep-aggregate@2026-12-01' } } } } }, { at: '2026-12-11T15:00:00Z' });
  await call(w, AUTO);
  eq('an instructor who no longer teaches: their summary is removed (sent as null)', w.saved[0][1].scopes[`instr:${INS_C}`], null);
  eq('  and listed in the detail', w.saved[0][3].removed, [`instr:${INS_C}`]);
  check('  their old summary is not read by the course call', !JSON.stringify(w.calls.at(-1).body).includes('gone'));
  w = world({ instructors: [] }, { at: '2026-12-11T15:00:00Z' });
  await call(w, AUTO);
  check('nobody teaches any section: __all__ is still written', !!w.saved[0][1].scopes.__all__);
  eq('  with no instructor scope', Object.keys(w.saved[0][1].scopes).filter((k) => k.startsWith('instr:')), []);
  eq('trackKey', [H.trackKey([{ meeting_days: ['T'] }, { meeting_days: ['M'] }]), H.trackKey([{}])], ['track:M,T', 'track:all']);
  eq('headroom: the nearest cap', H.headroom({ offering_month_cap_usd: 30, offering_month_usd: 29, offering_day_cap_usd: 5, offering_day_usd: 0 }), 1);
  eq('headroom: no cap', H.headroom({}), null);
}

// ── Pieces ─────────────────────────────────────────────────────────────────────────────────────────────────────────
section('pieces');
{
  eq('PRICES is the tutor table', H.PRICES, TUTOR_PRICES);
  eq('canonId folds case and spaces only', canonId('  Superposition  Scalar '), 'superposition-scalar');
  const s = summarize(rows().filter((r) => r.section_id === S.M1A && r.content.schema === 1));
  eq('summarize n', s.n, 5);
  eq('effort histogram', s.effort.hist, [0, 0, 0, 2, 2, 1]);
  eq('weakest objective first', s.objectives[0].key, 'superpose');
  eq('misconception counted once per report, with prevalence', [s.misconceptions[0].count, s.misconceptions[0].prevalence_pct], [2, 40]);
  eq('reflection meaningful / assessed / capped', [s.reflection.meaningful, s.reflection.assessed, s.reflection.capped], [4, 5, 1]);
  eq('flag count', s.flags.needs_follow_up, 1);
  check('summarize carries no student id', !/3009\d{6}/.test(JSON.stringify(s)));
  const q = quoteCandidates(rows().filter((r) => r.section_id === S.M1A), 'M1A');
  eq('quote candidates skip not-meaningful and non-schema rows', q.length, 4);
  check('refs are section-code-n', q.every((c, i) => c.ref === `M1A-${i + 1}`));
  const refs = new Map([['M1A', new Map([['M1A-1', 1], ['M1A-2', 2], ['M1A-3', 3], ['M1A-4', 4]])]]);
  const c = cleanInstructor({ readiness_summary: 'ok', section_notes: [{ section_code: 'M1A', note: 'a' }, { section_code: 'M1A', note: 'b' }],
    sections: [{ section_code: 'M1A', misconception_recommendation: 'r', quote_refs: ['M1A-1', 'M1A-1', 'M1A-2', 'M1A-3', 'M1A-4'] }] }, refs);
  eq('cleanInstructor: one note per section, three distinct quotes', [c.section_notes.length, c.sections.get('M1A').student_ids], [1, [1, 2, 3]]);
  eq('cleanInstructor: garbage is null', cleanInstructor('no', refs), null);
  const long = 'One sentence here. '.repeat(100);
  check('fit cuts at a sentence end', fit(long, 100).endsWith('.') && fit(long, 100).length <= 100);
  eq('quietHours at 04:29 / 04:30 Denver', [H.quietHours(new Date('2026-12-10T11:29:00Z')), H.quietHours(new Date('2026-12-10T11:30:00Z'))], [true, false]);
  eq('quietHours in summer time (MDT): 04:29 / 04:30', [H.quietHours(new Date('2026-08-10T10:29:00Z')), H.quietHours(new Date('2026-08-10T10:30:00Z'))], [true, false]);
  check('callCost is positive and doubles after 2027-01-01',
    H.callCost({ promptTokenCount: 1e6 }, 'gemini-3.6-flash', new Date('2027-01-02')) === 2 * H.callCost({ promptTokenCount: 1e6 }, 'gemini-3.6-flash', new Date('2026-12-02')));
}

// ── The page module (site/js/first-in.js), its pure parts ─────────────────────────────────────────────────────────
section('first-in.js');
{
  globalThis.window = globalThis.window || {};
  globalThis.location = globalThis.location || new URL('http://localhost:8000/site/faculty/report.html');
  const FI = await import('../../site/js/first-in.js');
  const board = FI.tally([
    { actor: INS_A, started_at: '2026-12-10', instructors: { name: 'Instructor Alpha' } },
    { actor: INS_B, started_at: '2026-12-11', instructors: { name: 'Instructor Bravo' } },
    { actor: INS_A, started_at: '2026-12-12', instructors: { name: 'Instructor Alpha' } },
    { actor: null, started_at: '2026-12-12' },
  ]);
  eq('tally ranks by count and skips a missing actor', board.map((b) => [b.name, b.count, b.last]),
    [['Instructor Alpha', 2, '2026-12-12'], ['Instructor Bravo', 1, '2026-12-11']]);
  check('count badge shows the number', FI.countBadgeHTML(7).includes('>7<'));
  check('lesson badge says First In', FI.lessonBadgeHTML().includes('First In'));
  eq('statusNote: no key', FI.statusNote({ ok: true, status: 'no_key' }), 'This course has no AI key, so the summary is not written automatically.');
  eq('statusNote: fresh is quiet', FI.statusNote({ ok: true, status: 'fresh' }), null);
  eq('statusNote: started is quiet', FI.statusNote({ ok: true, status: 'started' }), null);
  check('statusNote: mixed and manual say why', /written/.test(FI.statusNote({ ok: true, status: 'mixed' }) || '')
    && /Rewrite summary/.test(FI.statusNote({ ok: true, status: 'manual' }) || ''));

  // The Rewrite check: the cost of the last run, and whether anything came in since.
  const same = FI.rewriteFacts({ spentUsd: 0.080866, newReports: 0 });
  check('rewrite check: shows the last cost', same.lines[0].includes('$0.08'));
  check('rewrite check: nothing new says same summary in other words', same.nothingNew && /different words/.test(same.lines[1]));
  check('rewrite check: always asks for a real reason', /real reason/.test(same.lines[same.lines.length - 1]));
  const late = FI.rewriteFacts({ spentUsd: 0.004, newReports: 3 });
  check('rewrite check: late work counted', !late.nothingNew && /3 reports have come in/.test(late.lines[1]));
  check('rewrite check: a tiny cost keeps three decimals', late.lines[0].includes('$0.004'));
  const one = FI.rewriteFacts({ newReports: 1 });
  check('rewrite check: one report, singular', /1 report has come in/.test(one.lines[1]) && /includes it\./.test(one.lines[1]));
  const unknown = FI.rewriteFacts({});
  check('rewrite check: unknown cost and count still warns', unknown.lines.length === 2 && /course AI key/.test(unknown.lines[0])
    && !unknown.nothingNew);
}

process.exit(summary() ? 0 : 1);
