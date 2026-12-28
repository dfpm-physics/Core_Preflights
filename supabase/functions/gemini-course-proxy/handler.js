// handler.js — the logic of gemini-course-proxy, with every outside thing passed in, so it runs offline in a test
// (tests/app-schema/test-gemini-course-proxy.mjs). index.ts is only the wiring.
//
// WHAT THIS FUNCTION IS
//   The server half of the course-key tutor page (site/gemini-course/<course>/<slug>.html). A course director has put
//   ONE paid Gemini key on ONE course offering (migration 094, Supabase Vault). This function:
//     1. checks the caller's PREP sign-in (the JWT), never a field of the request;
//     2. asks the database (app.course_ai_gate) whether that person is an enrolled cadet or a staff member of an
//        offering that delivers this lesson slug and has a key, and how much of the caps is spent;
//     3. keeps the conversation ON THE SERVER (app.tutor_sessions), so the browser sends only the cadet's new text and
//        the active time, and a cadet cannot rewrite what the tutor said;
//     4. builds Google's request from the lesson bundle (app.tutor_bundles) with an explicit cache per lesson, calls
//        generateContent with the course key, and returns only the tutor's text;
//     5. logs tokens and an estimated cost per call (app.course_ai_usage) and refuses once a cap is reached;
//     6. finds the report at the end, and returns it with its payload, which the page submits through the frozen
//        r/d contract (site/student/interaction-submit.html). Nothing here writes a grade or a submission.
//
// THE KEY never reaches a response, a log line or an error message. It is read with app.course_ai_key_value
// (service_role only), used in one header to Google, and dropped.
//
// ROUTES (POST, JSON; every answer is HTTP 200 { ok: true, ... } or { ok: false, code, error })
//   .../status   { slug }                         may this person use it, caps, and an open session to resume?
//   .../start    { slug, local_time }             open (or resume) a session; a new one gets the tutor's first turn
//   .../turn     { session_id, text, active_sec } one cadet turn in, one tutor turn out; the report when it comes
//
// The interface is the one agreed with the tutor project (bundle_version 1). docs/operations/TUTOR-BEHAVIOR-PARITY.md
// records it under "Course-key transport".

import {
  activeMin, markAppNotes, turnNote, renderContents, replyText, isReport, lastPayloadBlock, withoutPayload,
  reportMarkdown, reportHasBody, summaryReport, noDataReport, shownReport, parsePayload, payloadProblem, usageOf, turnCost, cacheCost,
} from './tutor.js';

export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export const GOOGLE = 'https://generativelanguage.googleapis.com/v1beta';
/** The hard stop for one lesson: the bundle's close_rule may set it lower than LIMITS, never higher. A value that is not
 *  a positive whole number is ignored (the upload script refuses one, but an older row is not re-checked). */
export function hardCaps(bundle) {
  const rule = (bundle && bundle.close_rule) || {};
  const pick = (v, max) => (Number.isInteger(v) && v > 0 ? Math.min(v, max) : max);
  return { turns: pick(rule.hard_cap_tutor_turns, LIMITS.hardTutorTurns), wallMin: pick(rule.hard_cap_wall_min, LIMITS.hardWallMin) };
}

export const LIMITS = {
  maxBodyChars: 12000,
  maxTextChars: 4000,
  hardTutorTurns: 40,       // agreed: 40 tutor turns per session; the 40th reply is shown, then the session closes
  hardWallMin: 60,          // agreed: 60 minutes of wall time per session (see wallSecAfter: idle gaps are capped)
  gapCapSec: 900,           // a gap between turns counts as wall time up to 15 minutes, so a cadet who comes back
                            // tomorrow is not wrapped up on their first turn
  maxSessions: 3,           // a cadet's tries per lesson; a new one only after a try ended with nothing to grade
  cacheTtlSec: 3600,
  cacheReuseMarginMs: 120000,
  busyMs: 150000,           // a turn holds its session this long at most (Supabase stops a function at ~150 s)
  requestBudgetMs: 110000,  // every Google call of one request, retries and the repair included, ends inside this
  attemptTimeoutMs: 35000,
  repairNeedsMs: 30000,     // no repair call with less than this left in the budget
  retries: 3,
  timeoutEstUsd: 0.02,      // a call that timed out may still be billed: count this much against the caps
  finishTurns: 30,          // from this many tutor turns on, a cap no longer stops the session, so a cadet who
                            // crosses a cap near the end still gets the report (at most 10 more turns, ~10 cents)
};
const RETRYABLE = new Set([429, 500, 502, 503, 504]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9-]{3,120}$/;

/** Plain sentences. None of them names the key. */
export const MESSAGES = {
  not_signed_in: 'Sign in to PREP in this browser, then reload this page.',
  must_change_password: 'Change your PREP password first (PREP asks you when you sign in), then reload this page.',
  not_found: 'This lesson is not set up for the course AI key. Tell your instructor.',
  not_member: 'This lesson belongs to a course you are not in. Sign in with the account your instructor gave you.',
  no_key: 'Your course has no AI key yet. Tell your instructor.',
  person_cap: 'You have reached this month\'s AI limit for this course. Tell your instructor.',
  offering_cap: 'Your course has reached this month\'s AI limit. Tell your instructor.',
  offering_day_cap: 'Your course has reached today\'s AI limit. Try again tomorrow, or tell your instructor.',
  department_cap: 'The department has reached this month\'s AI limit. Tell your instructor.',
  session_gone: 'That conversation was not found. Reload the page to start again.',
  session_closed: 'This conversation is finished. Your report is below.',
  session_limit: 'This conversation has reached its time or length limit.',
  bundle_changed: 'This lesson was updated, so this conversation cannot go on. Press Start a new try.',
  no_more_sessions: 'You have used every try for this lesson. Tell your instructor.',
  busy: 'The tutor is still answering your last message. Wait a moment, then try again.',
  empty: 'Type an answer first.',
  too_long: 'That message is too long. Keep it under 4,000 characters.',
  key_refused: 'Google refused the course AI key. Tell your instructor. Your conversation is saved.',
  upstream: 'The AI service did not answer. Wait a minute, then press Retry. Your conversation is saved.',
  bad_request: 'The request is not valid. Reload the page.',
  server: 'Something went wrong on the server. Reload the page; your conversation is saved.',
};

const json = (body) => new Response(JSON.stringify(body), {
  status: 200, headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
const refuse = (code, extra = {}) => json({ ok: false, code, error: MESSAGES[code] || code, ...extra });

/** The cadet's last name for the identity line: "Last, First" -> Last; "First Last" -> Last. */
export function lastName(full) {
  const s = String(full || '').trim();
  if (!s) return 'Cadet';
  if (s.includes(',')) return s.split(',')[0].trim() || 'Cadet';
  const w = s.split(/\s+/);
  return w[w.length - 1];
}

/** Visible transcript for the page: student and tutor turns only, payload blocks removed. The report reply shows the
 *  stored report when the tutor wrote none of its own (shownReport). */
function visible(turns, bundle, report) {
  return turns.filter((t) => t.role === 'student' || t.role === 'tutor')
    .map((t) => ({ role: t.role, text: t.role !== 'tutor' ? t.text
      : report && isReport(t.text, bundle) ? shownReport(t.text, report, bundle) : withoutPayload(t.text, bundle) }));
}

function capProblem(g) {
  if (Number(g.person_month_usd) >= Number(g.person_month_cap_usd)) return 'person_cap';
  if (Number(g.offering_month_usd) >= Number(g.offering_month_cap_usd)) return 'offering_cap';
  if (g.offering_day_cap_usd != null && Number(g.offering_day_usd) >= Number(g.offering_day_cap_usd)) {
    return 'offering_day_cap';
  }
  // Sent only for a class that uses the department key (migration 100): the limit over every such class.
  if (g.department_month_cap_usd != null && Number(g.department_month_usd) >= Number(g.department_month_cap_usd)) {
    return 'department_cap';
  }
  return null;
}

/** Which key pays for this class, as a column of a usage row. Before migration 100 the gate does not say, and the
 *  table has no such column, so the row must not name it. */
const paidBy = (g) => (g.key_source ? { key_source: g.key_source } : {});

/**
 * deps = {
 *   getUser(jwt)                      -> { id, app_metadata } | null
 *   gate(authUserId, slug)            -> jsonb from app.course_ai_gate
 *   keyValue(offeringId)              -> string | null           (app.course_ai_key_value)
 *   departmentKeyValue()              -> string | null           (app.department_ai_key_value)
 *   bundle(slug)                      -> { bundle_sha256, bundle } | null
 *   getCache(offering, sha, model)    -> row | null
 *   putCache(row)                     -> void                    (upsert)
 *   killCache(offering, sha, model)   -> void
 *   openSession(authUser, offering, slug) -> the newest row whose status is 'open' or 'reported', or null
 *   countSessions(authUser, offering, slug) -> how many sessions this person has had for this lesson, any status
 *   getSession(id)                    -> row | null
 *   insertSession(row)                -> row
 *   claim(id, tutorTurns, nowIso, untilIso) -> boolean           (conditional update of busy_until)
 *   save(id, patch)                   -> void                    (also clears busy_until)
 *   logUsage(row)                     -> void; THROWS when the row is not written, so an unlogged call stops the
 *                                        request instead of slipping past the caps
 *   fetch                             -> the global fetch (Google)
 *   now()                             -> Date
 *   sleep(ms)                         -> Promise
 *   log(obj)                          -> one JSON line, never conversation text, never the key
 * }
 */
export async function handle(req, deps) {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return refuse('bad_request');
  const path = new URL(req.url).pathname;
  const route = path.endsWith('/status') ? 'status' : path.endsWith('/start') ? 'start'
    : path.endsWith('/turn') ? 'turn' : null;
  if (!route) return refuse('bad_request');

  // ── who ──
  const auth = req.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return refuse('not_signed_in');
  const user = await deps.getUser(auth.slice(7));
  if (!user || !user.id) return refuse('not_signed_in');
  if (user.app_metadata && user.app_metadata.must_change_password === true) return refuse('must_change_password');

  // ── what ──
  let text;
  try { text = await req.text(); } catch { return refuse('bad_request'); }
  if (!text || text.length > LIMITS.maxBodyChars) return refuse(text ? 'too_long' : 'bad_request');
  let body;
  try { body = JSON.parse(text); } catch { return refuse('bad_request'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return refuse('bad_request');

  const budget = { until: deps.now().getTime() + LIMITS.requestBudgetMs };
  try {
    if (route === 'turn') return await turn(user, body, deps, budget);
    const slug = String(body.slug || '');
    if (!SLUG.test(slug)) return refuse('bad_request');
    const g = await deps.gate(user.id, slug);
    if (!g || g.status !== 'ok') return refuse((g && g.status) || 'server');
    const b = await deps.bundle(slug);
    if (!b) return refuse('not_found');
    const open = await deps.openSession(user.id, g.course_offering_id, slug);
    if (route === 'status') {
      return json({
        ok: true, role: g.role, model: b.bundle.model, cap: capProblem(g),
        session: open ? { id: open.id, status: open.status, tutor_turns: open.tutor_turns } : null,
      });
    }
    return await start(user, g, b, slug, body, open, deps, budget);
  } catch (e) {
    deps.log({ fn: 'gemini-course-proxy', route, who: user.id, error: String((e && e.message) || e).slice(0, 200) });
    return refuse('server');
  }
}

async function start(user, g, b, slug, body, open, deps, budget) {
  const bundle = b.bundle;
  const staff = g.role === 'staff';
  // A finished conversation is shown again, not started again: a second graded attempt costs money and the site
  // keeps only the first submitted report anyway. Two exceptions, both { new: true }: staff may always start over (to
  // test), and a cadet may when the try ended with nothing to grade (no valid payload), up to LIMITS.maxSessions.
  if (open && open.status === 'reported') {
    const used = await deps.countSessions(user.id, g.course_offering_id, slug);
    const mayRetry = staff || (open.payload == null && used < LIMITS.maxSessions);
    if (!(body.new === true && mayRetry)) {
      return json({ ok: true, session_id: open.id, resumed: true, closed: true, messages: visible(open.turns, bundle, open.report_markdown),
        report_markdown: open.report_markdown, payload: open.payload, model: open.model, can_retry: mayRetry });
    }
    open = null;
  } else if (open && body.new === true && staff) {
    const capFirst = capProblem(g);              // refuse before closing, so a cap does not cost the open session
    if (capFirst) return refuse(capFirst);
    await deps.save(open.id, { status: 'closed', flags: { ...(open.flags || {}), restarted_by_staff: true } });
    open = null;
  } else if (open && open.bundle_sha256 !== b.bundle_sha256) {
    // The lesson was updated under an open conversation: it cannot go on under new rules, so close it and start again.
    await deps.save(open.id, { status: 'closed', flags: { ...(open.flags || {}), bundle_changed: true } });
    open = null;
  }
  if (open) {
    // Resume. If the first tutor turn never arrived, fall through to make it.
    if (open.turns.some((t) => t.role === 'tutor')) {
      return json({ ok: true, session_id: open.id, resumed: true, messages: visible(open.turns, bundle),
        active_sec: Number(open.active_sec), model: open.model });
    }
  }
  const cap = capProblem(g);
  if (cap) return refuse(cap);
  if (!open && !staff && (await deps.countSessions(user.id, g.course_offering_id, slug)) >= LIMITS.maxSessions) {
    return refuse('no_more_sessions');
  }
  const localTime = String(body.local_time || '').replace(/[^\w :+\-/]/g, '').slice(0, 40) || 'unknown';
  const s = open || await deps.insertSession({
    course_offering_id: g.course_offering_id,
    assignment_offering_id: g.assignment_offering_id,
    activity_slug: slug,
    auth_user_id: user.id,
    caller_role: g.role,
    student_id: g.student_id,
    bundle_sha256: b.bundle_sha256,
    model: bundle.model,
    identity_name: lastName(g.name),
    local_time: localTime,
    turns: [{ role: 'app', text: bundle.start_text, kind: 'start' }],
  });
  if (!(await deps.claim(s.id, s.tutor_turns, deps.now().toISOString(), busyUntil(deps)))) return refuse('busy');
  const r = await released(s, deps, () => callTutor(s, s.turns, bundle, g, 'turn', deps, budget));
  if (!r.ok) { await deps.save(s.id, {}); return refuse(r.code); }
  const turns = [...s.turns, { role: 'tutor', text: r.text }];
  await deps.save(s.id, { turns, tutor_turns: s.tutor_turns + 1, last_turn_at: deps.now().toISOString() });
  return json({ ok: true, session_id: s.id, resumed: false, messages: visible(turns, bundle), active_sec: 0,
    model: s.model });
}

function busyUntil(deps) {
  return new Date(deps.now().getTime() + LIMITS.busyMs).toISOString();
}

/** Run a Google call; if it throws (a usage row that would not write), free the session before passing it on. */
async function released(s, deps, fn) {
  try { return await fn(); } catch (e) { await deps.save(s.id, {}); throw e; }
}

/**
 * Wall seconds of a session after one more turn. The agreed rule counts wall time since the start; here each gap
 * between turns counts at most LIMITS.gapCapSec, so a session left open overnight does not hit the wrap-up and the
 * hard stop on the cadet's first turn back. Kept in flags.wall_sec.
 */
export function wallSecAfter(s, now) {
  const since = new Date(s.last_turn_at || s.started_at).getTime();
  const gap = Math.max(0, (now.getTime() - since) / 1000);
  return (Number(s.flags && s.flags.wall_sec) || 0) + Math.min(gap, LIMITS.gapCapSec);
}

async function turn(user, body, deps, budget) {
  const id = String(body.session_id || '');
  if (!UUID.test(id)) return refuse('bad_request');
  const raw = typeof body.text === 'string' ? body.text.replace(/\r\n/g, '\n').trim() : '';
  if (!raw) return refuse('empty');
  if (raw.length > LIMITS.maxTextChars) return refuse('too_long');

  const s = await deps.getSession(id);
  if (!s || s.auth_user_id !== user.id) return refuse('session_gone');
  if (s.status !== 'open') {
    return refuse('session_closed', s.report_markdown ? { report_markdown: s.report_markdown, payload: s.payload } : {});
  }
  // Same gate as /start, every turn: an enrollment dropped mid-session, a key removed or a cap reached stops it here.
  const g = await deps.gate(user.id, s.activity_slug);
  if (!g || g.status !== 'ok') return refuse((g && g.status) || 'server');
  if (g.course_offering_id !== s.course_offering_id) return refuse('session_gone');
  const cap = s.tutor_turns >= LIMITS.finishTurns ? null : capProblem(g);
  if (cap) return refuse(cap);
  const b = await deps.bundle(s.activity_slug);
  if (!b) return refuse('not_found');
  // A session keeps the bundle it started with: a new bundle mid-conversation would change the rules under it. Close
  // it, so the cadet is not stuck on a session that can never go on, and offer a new try (one that does not count
  // against LIMITS.maxSessions). Closed under the session's lock, so a turn still running in another tab cannot write
  // over the close.
  if (b.bundle_sha256 !== s.bundle_sha256) {
    if (!(await deps.claim(s.id, s.tutor_turns, deps.now().toISOString(), busyUntil(deps)))) return refuse('busy');
    await deps.save(s.id, { status: 'closed', flags: { ...(s.flags || {}), bundle_changed: true } });
    return refuse('bundle_changed', { can_retry: true });
  }
  const bundle = b.bundle;

  const now = deps.now();
  const caps = hardCaps(bundle);
  if (s.tutor_turns >= caps.turns) return refuse('session_limit');   // a session that should be closed
  const flags = { ...(s.flags || {}) };
  flags.wall_sec = Math.round(wallSecAfter(s, now));
  const wallMin = flags.wall_sec / 60;

  if (!(await deps.claim(s.id, s.tutor_turns, now.toISOString(), busyUntil(deps)))) return refuse('busy');

  // Active time: from the browser, but never decreasing and never more than the wall time since the start.
  const wallSec = Math.max(0, (now.getTime() - new Date(s.started_at).getTime()) / 1000);
  const claimed = Number(body.active_sec);
  const activeSec = Math.round(Math.min(wallSec, Math.max(Number(s.active_sec) || 0,
    Number.isFinite(claimed) ? claimed : 0)) * 10) / 10;

  const turns = [...s.turns,
    { role: 'student', text: markAppNotes(raw, bundle) },
    { role: 'app', text: turnNote(activeSec, bundle), kind: 'note' }];
  const rule = bundle.close_rule || {};
  if (!flags.wrap_up_sent && (s.tutor_turns >= (rule.wrap_up_after_tutor_turns ?? Infinity)
      || wallMin >= (rule.wrap_up_after_wall_min ?? Infinity))) {
    turns.push({ role: 'app', text: bundle.wrap_up_text, kind: 'wrap' });
    flags.wrap_up_sent = true;
  }
  if (!flags.report_now_sent && (s.tutor_turns >= (rule.report_now_after_tutor_turns ?? Infinity)
      || wallMin >= caps.wallMin)) {
    turns.push({ role: 'app', text: bundle.report_now_text, kind: 'report_now' });
    flags.report_now_sent = true;
  }

  const r = await released(s, deps, () => callTutor(s, turns, bundle, g, 'turn', deps, budget));
  if (!r.ok) { await deps.save(s.id, {}); return refuse(r.code); }
  turns.push({ role: 'tutor', text: r.text });
  let tutorTurns = s.tutor_turns + 1;
  const patch = { turns, flags, active_sec: activeSec, last_turn_at: deps.now().toISOString() };

  if (!isReport(r.text, bundle)) {
    // The hard stop: the last allowed reply (40 tutor turns, or the reply after 60 wall minutes, or the bundle's lower
    // hard_cap_* values: hardCaps) is shown, and the session closes with no report. The cadet may then start a new try
    // (start(), LIMITS.maxSessions).
    if (tutorTurns >= caps.turns || wallMin >= caps.wallMin) {
      flags.hard_stop = true;
      await deps.save(s.id, { ...patch, tutor_turns: tutorTurns, status: 'closed' });
      deps.log({ fn: 'gemini-course-proxy', event: 'hard_stop_no_report', session: s.id, tutor_turns: tutorTurns });
      const used = await deps.countSessions(user.id, s.course_offering_id, s.activity_slug);
      return json({ ok: true, reply: withoutPayload(r.text, bundle), closed: false, ended: true,
        can_retry: g.role === 'staff' || used < LIMITS.maxSessions, active_min: activeMin(activeSec) });
    }
    await deps.save(s.id, { ...patch, tutor_turns: tutorTurns });
    return json({ ok: true, reply: withoutPayload(r.text, bundle), closed: false, active_min: activeMin(activeSec) });
  }

  // ── the report ──
  let markdown = reportMarkdown(r.text, bundle);
  let payload = parsePayload(lastPayloadBlock(r.text, bundle));
  if (payloadProblem(payload) && budget.until - deps.now().getTime() >= LIMITS.repairNeedsMs) {
    // One repair call, never more. The repair turn and its reply are stored.
    const rt = [...turns, { role: 'app', text: bundle.repair_text, kind: 'repair' }];
    const rr = await released(s, deps, () => callTutor(s, rt, bundle, g, 'repair', deps, budget));
    if (rr.ok) {
      rt.push({ role: 'tutor', text: rr.text });
      tutorTurns += 1;
      const p2 = parsePayload(lastPayloadBlock(rr.text, bundle) ?? rr.text.replace(/^```\w*\n?|```$/g, ''));
      if (!payloadProblem(p2)) payload = p2;
      patch.turns = rt;
    }
    flags.repair_sent = true;
  }
  const problem = payloadProblem(payload);
  if (problem) {
    // Closed with the first reply's report and no payload: nothing to grade. The cadet may start a new try.
    deps.log({ fn: 'gemini-course-proxy', event: 'report_without_payload', session: s.id, problem });
  } else {
    payload = { ...payload,
      producer: `socratic-interaction/bundle-${s.bundle_sha256.slice(0, 12)}`,
      duration_min: Number(activeMin(activeSec)),
      message_count: patch.turns.filter((t) => t.role === 'student').length,
      model: r.modelVersion || s.model };
  }
  // A bundle may send the marker and the payload with no text between them, to save output tokens. The report is then
  // written here from the payload, with no AI call, and stored like any other report.
  if (!reportHasBody(markdown, bundle)) markdown = problem ? noDataReport(bundle) : summaryReport(payload, bundle);
  await deps.save(s.id, { ...patch, flags, tutor_turns: tutorTurns, status: 'reported',
    report_markdown: markdown, payload: problem ? null : payload, reported_at: deps.now().toISOString() });
  const canRetry = problem ? (g.role === 'staff'
    || (await deps.countSessions(user.id, s.course_offering_id, s.activity_slug)) < LIMITS.maxSessions) : false;
  return json({ ok: true, reply: shownReport(r.text, markdown, bundle), closed: true, report_markdown: markdown,
    payload: problem ? null : payload, payload_problem: problem, can_retry: canRetry });
}

// ── Google ───────────────────────────────────────────────────────────────────────────────────────────────────────

async function callTutor(s, turns, bundle, g, kind, deps, budget) {
  // The gate says which key this class uses. Never the other one when it is missing: that would spend the wrong budget.
  const key = g.key_source === 'department' ? await deps.departmentKeyValue() : await deps.keyValue(s.course_offering_id);
  if (!key) return { ok: false, code: 'no_key' };
  const contents = renderContents(turns, bundle, s.identity_name, s.local_time);
  let cache = await liveCache(s, bundle, g, key, deps, budget);
  for (let cacheTry = 0; cacheTry < 2; cacheTry++) {
    const reqBody = cache
      ? { cachedContent: cache, contents, generationConfig: bundle.generation_config }
      : { systemInstruction: { parts: [{ text: bundle.cache_text }] }, contents,
        generationConfig: bundle.generation_config };
    const res = await googleCall(`${GOOGLE}/models/${bundle.model}:generateContent`, key, reqBody, deps, budget);
    const base = { course_offering_id: s.course_offering_id, auth_user_id: s.auth_user_id, session_id: s.id,
      activity_slug: s.activity_slug, kind, charged_to: 'person', model: bundle.model, ...paidBy(g) };
    await logLost(res, base, deps);
    if (res.skipped) return { ok: false, code: 'upstream' };   // out of time before this call: nothing more to log
    const data = res.data;
    const u = usageOf(data && data.usageMetadata);
    const at = deps.now();
    // A 200 with no token counts is still a billed call: never count it as free.
    const cost = res.status === 200
      ? (u.prompt_tokens == null ? Math.max(turnCost(u, bundle.model, at), LIMITS.timeoutEstUsd)
        : turnCost(u, bundle.model, at))
      : res.status === 0 ? LIMITS.timeoutEstUsd : 0;
    await deps.logUsage({
      ...base, model_version: (data && data.modelVersion) || null, http_status: res.status, ...u,
      est_cost_usd: round6(cost),
    });
    if (res.status === 200) {
      const text = replyText(data);
      if (!text) return { ok: false, code: 'upstream' };
      return { ok: true, text, modelVersion: data.modelVersion };
    }
    // Google's error text, with anything shaped like an API key blanked before it can reach a log.
    const msg = String((data && data.error && data.error.message) || '').split(key).join('[key]')
      .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[key]');
    if (cache && [400, 403, 404].includes(res.status) && /cach/i.test(msg)) {
      await deps.killCache(s.course_offering_id, s.bundle_sha256, bundle.model);
      cache = await liveCache(s, bundle, g, key, deps, budget);
      continue;
    }
    deps.log({ fn: 'gemini-course-proxy', who: s.auth_user_id, status: res.status, error: msg.slice(0, 160) });
    if (res.status === 401 || res.status === 403 || (res.status === 400 && /api[\s_-]?key/i.test(msg))) {
      return { ok: false, code: 'key_refused' };
    }
    return { ok: false, code: 'upstream' };
  }
  return { ok: false, code: 'upstream' };
}

/** The live cache name for this offering, bundle and model, making one if needed; null if making one fails. */
async function liveCache(s, bundle, g, key, deps, budget) {
  const now = deps.now();
  const row = await deps.getCache(s.course_offering_id, s.bundle_sha256, bundle.model);
  if (row && !row.is_dead && new Date(row.expire_time).getTime() - now.getTime() > LIMITS.cacheReuseMarginMs) {
    return row.cache_name;
  }
  const res = await googleCall(`${GOOGLE}/cachedContents`, key, {
    model: `models/${bundle.model}`,
    displayName: `si-${bundle.lesson}-${s.bundle_sha256.slice(0, 12)}`,
    systemInstruction: { parts: [{ text: bundle.cache_text }] },
    ttl: `${LIMITS.cacheTtlSec}s`,
  }, deps, budget);
  await logLost(res, { course_offering_id: s.course_offering_id, auth_user_id: s.auth_user_id, session_id: s.id,
    activity_slug: s.activity_slug, kind: 'cache_create', charged_to: 'offering', model: bundle.model, ...paidBy(g) }, deps);
  if (res.skipped) return null;
  const d = res.data || {};
  const tokens = d.usageMetadata && Number.isFinite(d.usageMetadata.totalTokenCount)
    ? d.usageMetadata.totalTokenCount : null;
  // Cache cost goes to the offering, not the cadet who happened to start the hour.
  await deps.logUsage({
    course_offering_id: s.course_offering_id, auth_user_id: s.auth_user_id, session_id: s.id,
    activity_slug: s.activity_slug, kind: 'cache_create', charged_to: 'offering', model: bundle.model, ...paidBy(g),
    model_version: null, http_status: res.status, prompt_tokens: tokens, cached_tokens: null, output_tokens: null,
    thoughts_tokens: null, cache_ttl_sec: res.status === 200 ? LIMITS.cacheTtlSec : null,
    est_cost_usd: res.status === 200 ? round6(cacheCost(tokens ?? 0, LIMITS.cacheTtlSec, bundle.model, now))
      : res.status === 0 ? LIMITS.timeoutEstUsd : 0,
  });
  if (res.status !== 200 || !d.name) {
    deps.log({ fn: 'gemini-course-proxy', event: 'cache_create_failed', status: res.status });
    return null;   // the turn goes out uncached: the same bytes, so Google's implicit cache still helps
  }
  await deps.putCache({
    course_offering_id: s.course_offering_id, bundle_sha256: s.bundle_sha256, model: bundle.model,
    cache_name: d.name, expire_time: d.expireTime || new Date(now.getTime() + LIMITS.cacheTtlSec * 1000).toISOString(),
    is_dead: false, created_at: now.toISOString(),
  });
  return d.name;
}

/**
 * One usage row for each attempt that googleCall retried after a timeout. Google may bill a call whose answer never
 * arrived, so each counts LIMITS.timeoutEstUsd against the caps. (A retried 429 or 5xx is not billed.)
 */
async function logLost(res, base, deps) {
  for (const st of res.lost || []) {
    await deps.logUsage({ ...base, model_version: null, http_status: st, prompt_tokens: null, cached_tokens: null,
      output_tokens: null, thoughts_tokens: null, est_cost_usd: st === 0 ? LIMITS.timeoutEstUsd : 0 });
  }
}

async function googleCall(url, key, body, deps, budget) {
  const lost = [];   // statuses of attempts that were retried
  for (let attempt = 0; ; attempt++) {
    let status = 0, data = null;
    const left = budget.until - deps.now().getTime();
    if (left < 2000) return { status: 0, data: null, skipped: true, lost };
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), Math.min(LIMITS.attemptTimeoutMs, left));
    try {
      const res = await deps.fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body),
        signal: ctl.signal,
      });
      status = res.status;
      try { data = await res.json(); } catch { data = null; }
    } catch (_e) {
      status = 0;
    } finally {
      clearTimeout(timer);
    }
    if (!(status === 0 || RETRYABLE.has(status)) || attempt >= LIMITS.retries - 1) return { status, data, lost };
    const wait = 500 * 2 ** attempt + Math.floor(Math.random() * 300);
    if (budget.until - deps.now().getTime() < wait + 5000) return { status, data, lost };
    if (status === 0) lost.push(status);
    await deps.sleep(wait);
  }
}

const round6 = (x) => Math.round(x * 1e6) / 1e6;
