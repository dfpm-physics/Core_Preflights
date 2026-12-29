// aggregate-lesson — writes the iPREP lesson summary on the server, with the AI key assigned to the course.
//
// The lesson report page (site/faculty/report.html) calls this when a staff member opens a lesson whose deadline has
// passed ("auto"), and a course director can call it from the Rewrite summary button ("button"). It writes the same
// analysis_reports row /lesson-aggregate writes, so the page reads it with no change:
//   - one readiness summary per INSTRUCTOR across the due sections they teach, with section_notes for a section that
//     departs from it                                                                  (scope "instr:<uuid>")
//   - per SECTION: a one-sentence teaching recommendation and up to three picked reading reflections (scope <uuid>)
//   - the whole course, once every section's deadline has passed                           (scope "__all__")
// Only the interactive (iPREP) path is read, so a lesson that also has a written or online-questions path is left to
// /preflight-analyze + /lesson-aggregate (status "mixed"): a summary of part of the class must not replace one of all of it.
//
// THE FIRST IN AWARD. When the course has it on, the staff member whose page visit starts the first run after a
// day track's deadline (the award key is the track, trackKey) is told so at once (the page shows a popup while the summary is written) and the run row records it. The
// database decides who gets it (app.aggregation_start), not this file, so a request cannot ask for one.
//
// WHEN AN AUTOMATIC RUN MAY START
//   - at least one section's deadline has passed, and one minute more (work still in flight);
//   - not between 00:00 and 04:30 America/Denver (the course director, 2026-12-29: no midnight race; classes are at
//     0730 and some instructors check before 0600);
//   - the reports differ from what the last finished run read (a report added or changed since), and either a new day
//     track's deadline has passed since the last run or the last automatic run, failed or not, is RERUN_HOURS old. So
//     late work refreshes the summary at most every few hours, and a call that keeps failing is not paid for on every
//     page view;
//   - no scope it would write was written by another writer (/lesson-aggregate): an automatic run never replaces one
//     (status "manual"). The button does.
//   The button skips the freshness and quiet-hours rules; it never earns the award.
//
// SPENDING. The caps are checked before the run and again before every call, counting what this run has spent. A call
// that times out or drops is recorded with an estimate (Google may still bill it). One failed call stops the rest from
// starting. The whole run has RUN_BUDGET_MS, under the edge runtime's limit, so a slow run ends as "failed" instead of
// being killed and left "running".
//
// THE KEY is read with app.course_ai_key_value or app.department_ai_key_value (service_role only), held in a local
// for one run, and sent to Google in one header. It never reaches a response, a log line or a stored error.
//
// The page gets its answer at once; the calls to Google run after it (deps.background), and the page watches the run
// row. Tested offline by tests/app-schema/test-aggregate-lesson.mjs.

import { summarize, quoteCandidates, fingerprint, payloadOf } from './summarize.js';
import { INSTRUCTOR_SYSTEM, COURSE_SYSTEM, INSTRUCTOR_SCHEMA, COURSE_SCHEMA, cleanInstructor, cleanCourse } from './prompt.js';

export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { ...CORS, 'Content-Type': 'application/json' } });
const refuse = (error) => json({ ok: false, error });

export const SKILL = 'ipep-aggregate';
export const MODELS = ['gemini-3.6-flash', 'gemini-3.8-flash'];     // tried in order; a model the key cannot use is skipped
export const RERUN_HOURS = 6;
export const CONCURRENCY = 4;
export const CALL_TIMEOUT_MS = 60_000;
export const RUN_BUDGET_MS = 120_000;
export const EST_OUT_TOKENS = 2000;      // the output assumed for a call that timed out or dropped
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// USD per 1M tokens. A COPY of PRICES in ../gemini-course-proxy/tutor.js (an edge function deploys only its own
// folder, so it cannot import it). test-aggregate-lesson.mjs fails if the two tables differ.
export const PRICES = {
  'gemini-3.8-flash': { in: 0.75, cached: 0.075, out: 3.75, storage: 0.50, doubles: '2027-01-01' },
  'gemini-3.6-flash': { in: 0.75, cached: 0.075, out: 3.75, storage: 0.50, doubles: '2027-01-01' },
  'gemini-3.5-flash-lite': { in: 0.30, cached: 0.03, out: 2.50, storage: 1.00 },
};
const UNKNOWN = { in: 3.00, cached: 0.30, out: 15.00, storage: 4.50 };
export function callCost(meta, model, at) {
  const p = PRICES[model] || UNKNOWN;
  const k = p.doubles && at >= new Date(p.doubles + 'T00:00:00Z') ? 2 : 1;
  const m = meta || {};
  const prompt = m.promptTokenCount || 0, cached = m.cachedContentTokenCount || 0;
  const out = (m.candidatesTokenCount || 0) + (m.thoughtsTokenCount || 0);
  return ((Math.max(0, prompt - cached) * p.in + cached * p.cached + out * p.out) * k) / 1e6;
}

/** Hour and minute in America/Denver. */
export function denverClock(at) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Denver', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(at);
  const v = (t) => Number(parts.find((p) => p.type === t)?.value);
  return { hour: v('hour'), minute: v('minute') };
}
export const quietHours = (at) => { const c = denverClock(at); return c.hour < 4 || (c.hour === 4 && c.minute < 30); };

/** Which cap, if any, the key has already reached. */
export function capReached(k) {
  const n = (v) => (v == null ? null : Number(v));
  if (n(k.offering_month_cap_usd) != null && n(k.offering_month_usd) >= n(k.offering_month_cap_usd)) return 'offering_cap';
  if (n(k.offering_day_cap_usd) != null && n(k.offering_day_usd) >= n(k.offering_day_cap_usd)) return 'offering_day_cap';
  if (n(k.department_month_cap_usd) != null && n(k.department_month_usd) >= n(k.department_month_cap_usd)) return 'department_cap';
  return null;
}

/** Dollars left before the nearest cap, or null when the key has no cap. */
export function headroom(k) {
  const n = (v) => (v == null ? null : Number(v));
  const left = [['offering_month_cap_usd', 'offering_month_usd'], ['offering_day_cap_usd', 'offering_day_usd'],
    ['department_month_cap_usd', 'department_month_usd']]
    .filter(([c]) => n(k[c]) != null).map(([c, u]) => n(k[c]) - (n(k[u]) || 0));
  return left.length ? Math.min(...left) : null;
}

/** The award key for a deadline: the day tracks of the sections due at it. A track, not a time, so moving a deadline
 *  makes no new award. */
export function trackKey(sections) {
  const days = [...new Set(sections.flatMap((s) => s.meeting_days || []))].sort();
  return `track:${days.length ? days.join(',') : 'all'}`;
}

/**
 * Decide what one request would do, without writing or calling anything. Pure, so the rules above are tested directly.
 * Returns { status } for every case that does nothing, or { status: 'run', ... } with the work.
 */
export async function plan(inp, now, trigger) {
  const sections = inp.sections || [];
  const passed = (s) => s.due && new Date(s.due).getTime() + 60_000 <= now.getTime();
  const due = sections.filter(passed);
  if (!due.length) {
    const next = sections.map((s) => s.due).filter(Boolean).sort()[0] || null;
    return { status: 'not_due', next_due: next };
  }
  const allDue = due.length === sections.length;
  const newestT = Math.max(...due.map((s) => new Date(s.due).getTime()));
  const awardKey = trackKey(due.filter((s) => new Date(s.due).getTime() === newestT));

  const dueIds = new Set(due.map((s) => s.id));
  const rows = (inp.rows || []).filter((r) => dueIds.has(r.section_id) && payloadOf(r));
  if (!rows.length) return { status: 'no_work' };

  const codeOf = new Map(sections.map((s) => [s.id, s.code]));
  const bySection = new Map();
  for (const r of rows) {
    if (!bySection.has(r.section_id)) bySection.set(r.section_id, []);
    bySection.get(r.section_id).push(r);
  }

  // Groups: each instructor with the due sections they teach that have work. Sections nobody teaches get a group with
  // no instructor, so they still get a recommendation and quotes (and no summary, which needs an instructor scope).
  const groups = [];
  const taught = new Set();
  for (const ins of inp.instructors || []) {
    const ids = (ins.section_ids || []).filter((id) => bySection.has(id));
    ids.forEach((id) => taught.add(id));
    if (ids.length) groups.push({ instructor: ins, section_ids: ids });
  }
  const orphans = [...bySection.keys()].filter((id) => !taught.has(id));
  if (orphans.length) groups.push({ instructor: null, section_ids: orphans });

  const fp = new Map();
  for (const [id, rs] of bySection) fp.set(id, await fingerprint(rs));
  for (const g of groups) g.fp = await fingerprint(g.section_ids.flatMap((id) => bySection.get(id)));
  const allFp = await fingerprint(rows);

  const inputFp = `${allFp}:${allDue ? 'all' : 'part'}`;

  if (trigger === 'auto') {
    const stored = (inp.existing && inp.existing.scopes) || {};
    const keys = [...bySection.keys(), ...groups.filter((g) => g.instructor).map((g) => `instr:${g.instructor.id}`),
      ...(allDue ? ['__all__'] : [])];
    if (keys.some((k) => stored[k] && !String(stored[k]?.meta?.generated_by || '').startsWith(`${SKILL}@`))) {
      return { status: 'manual' };
    }
    if (inp.last_input_fp && inp.last_input_fp === inputFp) return { status: 'fresh' };
    if (quietHours(now)) return { status: 'waiting', opens: 'after 0430' };
    const newDeadline = !(inp.awarded_keys || []).includes(awardKey);
    const last = inp.last_auto_at ? new Date(inp.last_auto_at).getTime() : 0;
    if (!newDeadline && now.getTime() - last < RERUN_HOURS * 3600_000) return { status: 'fresh' };
  }

  return { status: 'run', due, allDue, awardKey, rows, bySection, codeOf, groups, fp, allFp, inputFp,
    calls: groups.length + (allDue ? 1 : 0) };
}

/**
 * deps = {
 *   getUser(jwt)                    -> { id, app_metadata } | null
 *   inputs(ao, authUser)            -> jsonb from app.aggregation_inputs
 *   start(ao, authUser, trigger, awardKey) -> jsonb from app.aggregation_start
 *   save(runId, patch, summary, detail, status) -> void        (app.aggregation_save)
 *   fail(runId, error, detail)      -> void                    (app.aggregation_fail)
 *   keyValue(offering)              -> string | null           (app.course_ai_key_value)
 *   departmentKeyValue()            -> string | null           (app.department_ai_key_value)
 *   logUsage(row)                   -> void; THROWS when not written
 *   fetch, now(), log(obj), background(promise)
 * }
 */
export async function handle(req, deps) {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return refuse('bad_request');
  const auth = req.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return refuse('not_signed_in');
  const user = await deps.getUser(auth.slice(7));
  if (!user || !user.id) return refuse('not_signed_in');
  if (user.app_metadata && user.app_metadata.must_change_password === true) return refuse('must_change_password');

  let body;
  try { body = JSON.parse(await req.text()); } catch { return refuse('bad_request'); }
  const ao = String(body?.assignment_offering_id || '');
  const trigger = body?.trigger === 'button' ? 'button' : body?.trigger === 'auto' ? 'auto' : null;
  if (!UUID.test(ao) || !trigger) return refuse('bad_request');

  try {
    const inp = await deps.inputs(ao, user.id);
    if (!inp || inp.status !== 'ok') return refuse((inp && inp.status) || 'server');
    if (trigger === 'button' && !inp.caller?.is_director) return refuse('not_director');
    if (!inp.activity_id) return json({ ok: true, status: 'not_ipep' });
    if (inp.has_written) return json({ ok: true, status: 'mixed' });
    if (inp.running) return json({ ok: true, status: 'busy' });     // before "fresh": a second viewer watches the run

    const now = deps.now();
    const p = await plan(inp, now, trigger);
    if (p.status !== 'run') return json({ ok: true, ...p });
    if (!inp.key?.ready) return json({ ok: true, status: 'no_key' });
    const cap = capReached(inp.key);
    if (cap) return json({ ok: true, status: 'cap', cap });

    const st = await deps.start(ao, user.id, trigger, p.awardKey);
    if (!st || st.status !== 'started') return json({ ok: true, status: (st && st.status) || 'busy' });

    deps.background(work(inp, p, st.run_id, now, deps).catch((e) => {
      deps.log({ fn: 'aggregate-lesson', run: st.run_id, failed: String(e && e.message || e).slice(0, 200) });
    }));
    return json({ ok: true, status: 'started', run_id: st.run_id, award: !!st.award, award_count: st.award_count || 0,
      expect_seconds: Math.min(90, 10 + 8 * Math.ceil(p.calls / CONCURRENCY)) });
  } catch (e) {
    deps.log({ fn: 'aggregate-lesson', error: String(e && e.message || e).slice(0, 200) });
    return refuse('server');
  }
}

/** Run tasks with at most `n` at once; results in input order. After one fails no new task starts, the ones already
 *  going finish (so their usage is recorded), and then the first error is thrown. */
export async function pool(tasks, n) {
  const out = new Array(tasks.length);
  let i = 0, err = null;
  const worker = async () => {
    while (!err && i < tasks.length) {
      const k = i++;
      try { out[k] = await tasks[k](); } catch (e) { err = err || e; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, tasks.length) }, worker));
  if (err) throw err;
  return out;
}

/** One Gemini call that must answer in JSON. Walks MODELS on a 404; drops the thinking setting on a 400 that names it;
 *  retries once with no thinking on MAX_TOKENS. Logs a usage row for every call Google answered. */
export async function askJson(ctx, system, input, schema) {
  const { deps, key, inp } = ctx;
  let thinking = { thinkingBudget: 512 };
  for (let mi = 0; mi < MODELS.length; mi++) {
    const model = ctx.model || MODELS[mi];
    for (let attempt = 0; attempt < 3; attempt++) {
      const generationConfig = { responseMimeType: 'application/json', responseSchema: schema, temperature: 0.4,
        maxOutputTokens: 8192, ...(thinking ? { thinkingConfig: thinking } : {}) };
      const left = (ctx.deadline ?? Infinity) - deps.now().getTime();
      if (left < 5000) throw new Error('out of time');
      if (ctx.headroom != null && ctx.spent >= ctx.headroom) throw new Error('cap reached during the run');
      const body = JSON.stringify({ systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: JSON.stringify(input) }] }], generationConfig });
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), Math.min(CALL_TIMEOUT_MS, left));
      let res, data;
      try {
        res = await deps.fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: 'POST', signal: ac.signal,
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body,
        });
        data = await res.json().catch(() => ({}));
      } catch (e) {
        // Timed out or dropped. Google may still bill it, so record an estimate: about 4 characters a token in, and
        // EST_OUT_TOKENS out. The error carries no request detail.
        const meta = { promptTokenCount: Math.ceil(body.length / 4), candidatesTokenCount: EST_OUT_TOKENS };
        const cost = Math.round(callCost(meta, model, deps.now()) * 1e6) / 1e6;
        ctx.spent = (ctx.spent || 0) + cost;
        await deps.logUsage({
          course_offering_id: inp.course_offering_id, auth_user_id: null, session_id: null,
          activity_slug: inp.activity_slug || null, kind: 'aggregate', charged_to: 'offering', model, model_version: null,
          http_status: 0, prompt_tokens: meta.promptTokenCount, cached_tokens: null, output_tokens: EST_OUT_TOKENS,
          thoughts_tokens: null, est_cost_usd: cost, key_source: inp.key.source,
        });
        throw new Error(ac.signal.aborted ? 'the call to Google timed out' : 'the call to Google failed');
      } finally { clearTimeout(timer); }
      const at = deps.now();
      if (res.status === 404 && !ctx.model) break;                         // next model
      if (res.status === 400 && thinking && /thinking/i.test(JSON.stringify(data?.error || ''))) { thinking = null; continue; }
      const cost = Math.round(callCost(data?.usageMetadata, model, at) * 1e6) / 1e6;
      ctx.spent = (ctx.spent || 0) + cost;
      await deps.logUsage({
        course_offering_id: inp.course_offering_id, auth_user_id: null, session_id: null,
        activity_slug: inp.activity_slug || null, kind: 'aggregate', charged_to: 'offering', model,
        model_version: data?.modelVersion || null, http_status: res.status,
        prompt_tokens: data?.usageMetadata?.promptTokenCount ?? null,
        cached_tokens: data?.usageMetadata?.cachedContentTokenCount ?? null,
        output_tokens: data?.usageMetadata?.candidatesTokenCount ?? null,
        thoughts_tokens: data?.usageMetadata?.thoughtsTokenCount ?? null,
        est_cost_usd: cost,
        key_source: inp.key.source,
      });
      if (!res.ok) throw new Error(`google ${res.status}`);
      const cand = data?.candidates?.[0];
      if (cand?.finishReason === 'MAX_TOKENS' && thinking?.thinkingBudget) { thinking = { thinkingBudget: 0 }; continue; }
      const text = (cand?.content?.parts || []).map((x) => x.text || '').join('');
      ctx.model = model;                                                   // the rest of the run uses the one that worked
      try { return JSON.parse(text); } catch { throw new Error('answer was not JSON'); }
    }
  }
  throw new Error('no usable model');
}

async function work(inp, p, runId, now, deps) {
  const date = now.toISOString().slice(0, 10);
  const generated_by = `${SKILL}@${date}`;
  const key = inp.key.source === 'department' ? await deps.departmentKeyValue() : await deps.keyValue(inp.course_offering_id);
  if (!key) { await deps.fail(runId, 'the key was not readable', {}); return; }
  const ctx = { deps, key, inp, model: null, spent: 0, headroom: headroom(inp.key),
    deadline: deps.now().getTime() + RUN_BUDGET_MS };
  try {
    const scopes = {};
    const sectionDone = new Set();
    const written = [];       // instructor summaries this run, for the course call

    const tasks = p.groups.map((g) => async () => {
      const refsByCode = new Map();
      const sectionsIn = g.section_ids.map((id) => {
        const code = p.codeOf.get(id);
        const cands = quoteCandidates(p.bySection.get(id), code);
        refsByCode.set(code, new Map(cands.map((c) => [c.ref, c.student_id])));
        return { section_code: code, numbers: summarize(p.bySection.get(id)),
          reflections: cands.map((c) => ({ ref: c.ref, text: c.text })) };
      });
      const all = g.section_ids.flatMap((id) => p.bySection.get(id));
      const ans = await askJson(ctx, INSTRUCTOR_SYSTEM,
        { lesson: inp.title, sections: sectionsIn, numbers_all_sections: summarize(all) }, INSTRUCTOR_SCHEMA);
      return { g, clean: cleanInstructor(ans, refsByCode), n: all.length };
    });
    const results = await pool(tasks, CONCURRENCY);

    for (const { g, clean, n } of results) {
      if (!clean) continue;
      const idOf = new Map(g.section_ids.map((id) => [p.codeOf.get(id), id]));
      for (const [code, s] of clean.sections) {
        const id = idOf.get(code);
        if (!id || sectionDone.has(id)) continue;           // a co-taught section: the first answer wins
        sectionDone.add(id);
        scopes[id] = { section_id: id, section_code: code, readiness_summary: null,
          misconception_recommendation: s.misconception_recommendation,
          selected_quotes: s.student_ids.map((sid) => ({ student_id: sid, section_id: id })),
          meta: { n: p.bySection.get(id).length, generated_by, source_fingerprint: p.fp.get(id), model: ctx.model } };
      }
      if (g.instructor && clean.readiness_summary) {
        const ins = g.instructor;
        scopes[`instr:${ins.id}`] = { instructor_id: ins.id, instructor_name: ins.name,
          section_ids: ins.section_ids, section_codes: ins.section_ids.map((id) => p.codeOf.get(id)).filter(Boolean),
          readiness_summary: clean.readiness_summary,
          section_notes: clean.section_notes.map((x) => ({ section_id: idOf.get(x.section_code), section_code: x.section_code, note: x.note })),
          meta: { n, generated_by, source_fingerprint: g.fp, sections_due: g.section_ids.map((id) => p.codeOf.get(id)), model: ctx.model } };
        written.push({ instructor: ins.name, sections: g.section_ids.map((id) => p.codeOf.get(id)), readiness_summary: clean.readiness_summary });
      }
    }

    // An instructor who no longer teaches any section of the course: remove their old summary (null removes a scope).
    const teaching = new Set((inp.instructors || []).map((i) => `instr:${i.id}`));
    const gone = Object.keys((inp.existing && inp.existing.scopes) || {}).filter((k) => k.startsWith('instr:') && !teaching.has(k));

    let wroteAll = false, courseError = null;
    if (p.allDue) try {
      const prior = Object.entries((inp.existing && inp.existing.scopes) || {})
        .filter(([k, v]) => k.startsWith('instr:') && teaching.has(k) && !scopes[k] && v?.readiness_summary)
        .map(([, v]) => ({ instructor: v.instructor_name, sections: v.section_codes, readiness_summary: v.readiness_summary }));
      const c = cleanCourse(await askJson(ctx, COURSE_SYSTEM,
        { lesson: inp.title, numbers: summarize(p.rows), instructor_summaries: [...written, ...prior] }, COURSE_SCHEMA));
      if (c) {
        scopes.__all__ = { readiness_summary: c.readiness_summary, misconception_recommendation: c.misconception_recommendation,
          selected_quotes: [], meta: { n: p.rows.length, generated_by, source_fingerprint: p.allFp, coverage: { complete: true }, model: ctx.model } };
        wroteAll = true;
      }
    } catch (e) {
      // The instructor answers are paid for: keep them and save the run as partial, with the reason.
      courseError = String(e && e.message || e).slice(0, 200);
    }

    const nSec = Object.keys(scopes).filter((k) => k !== '__all__' && !k.startsWith('instr:')).length;
    const nIns = Object.keys(scopes).filter((k) => k.startsWith('instr:')).length;
    if (!nSec && !nIns) { await deps.fail(runId, 'no usable answer', {}); return; }
    for (const k of gone) scopes[k] = null;
    const status = p.allDue && !wroteAll ? 'partial' : 'success';
    const summary = `Wrote the iPREP summary for ${inp.title || 'this lesson'}: ${nIns} instructor${nIns === 1 ? '' : 's'}, `
      + `${nSec} section${nSec === 1 ? '' : 's'}${wroteAll ? ', and the whole course' : p.allDue ? '; the whole-course note was not written' : ''}.`;
    await deps.save(runId, { kind: 'readiness', axis: 'objective', activity_slug: inp.activity_slug,
      assignment_slug: inp.assignment_slug, generated_by, scopes }, summary,
      { model: ctx.model, sections: nSec, instructors: nIns, whole_course: wroteAll, removed: gone,
        scope_keys: Object.keys(scopes).filter((k) => scopes[k]), input_fp: p.inputFp, spent_usd: ctx.spent,
        ...(courseError ? { course_error: courseError } : {}) }, status);
  } catch (e) {
    await deps.fail(runId, String(e && e.message || e).slice(0, 300), { model: ctx.model, spent_usd: ctx.spent });
  }
}
