// first-in.js — the iPREP lesson summary the server writes, and the First In award that goes with it.
//
// WHAT HAPPENS
//   A staff member opens a lesson report (faculty/report.html). When the lesson has an interactive (iPREP) activity,
//   the page asks the aggregate-lesson edge function to write the summary. The function decides whether anything is
//   due (a deadline has passed, it is after 0430 Denver, the stored summary is out of date) and answers at once; the
//   calls to Google run after. The page then shows "Writing the summary" and watches app.analysis_runs until the run
//   ends, and reloads the summary.
//
//   THE FIRST IN AWARD is the reward for that wait. When a course director has turned it on (Course Admin > First In),
//   the staff member whose visit started the first summary after a deadline (one award per day track) gets a popup while it is written, a badge
//   on that lesson's report, and a count on their dashboard. app.aggregation_start decides who gets it (migration 102),
//   so the page cannot ask for one. A course director sees everyone's count in Course Admin.
//
// WHAT IS NOT A SECURITY BOUNDARY
//   Counts are read from analysis_runs, which any staff member of the offering may read (analysis_runs_read_staff).
//   "Only the director sees the leaderboard" is a page rule, the same kind as the run banner's.

import { esc } from './util.js';

export const SKILL = 'ipep-aggregate';
const POLL_MS = 4000;
const POLL_LIMIT_MS = 4 * 60 * 1000;
const ASKED_KEY = 'prep.summaryAsked.';
const ASK_AGAIN_MS = 10 * 60 * 1000;

/** Ask the server to write the summary. trigger 'auto' (a page visit) or 'button' (a director). */
export async function requestSummary(db, assignmentOfferingId, trigger) {
  if (trigger === 'auto') {
    // One automatic ask per lesson per browser every few minutes: the server would only answer "fresh" again.
    try {
      const last = Number(sessionStorage.getItem(ASKED_KEY + assignmentOfferingId) || 0);
      if (Date.now() - last < ASK_AGAIN_MS) return { ok: true, status: 'asked_recently' };
      sessionStorage.setItem(ASKED_KEY + assignmentOfferingId, String(Date.now()));
    } catch (e) { /* storage refused: ask anyway */ }
  }
  const { data, error } = await db.functions.invoke('aggregate-lesson',
    { body: { assignment_offering_id: assignmentOfferingId, trigger } });
  const r = error ? { ok: false, error: error.message || 'the summary service did not answer' } : data || { ok: false, error: 'no answer' };
  if (r.ok === false && trigger === 'auto') {
    // A failed ask must not hide the next try, or its error, for ten minutes.
    try { sessionStorage.removeItem(ASKED_KEY + assignmentOfferingId); } catch (e) { /* nothing to clear */ }
  }
  return r;
}

/** The newest summary run for a lesson, or null. */
export async function latestRun(db, assignmentOfferingId) {
  const { data, error } = await db.from('analysis_runs')
    .select('id, status, actor, invoked_by, started_at, finished_at, summary, detail')
    .eq('assignment_offering_id', assignmentOfferingId).eq('skill', SKILL)
    .order('started_at', { ascending: false }).limit(1);
  if (error) throw new Error(error.message);
  return (data && data[0]) || null;
}

/** Is this run still being written? A run older than ten minutes still marked running is over (the server's lock). */
export const isLive = (run, now = Date.now()) =>
  !!run && run.status === 'running' && now - new Date(run.started_at).getTime() < 10 * 60 * 1000;

/**
 * Watch until no summary run is going for the lesson, then call onDone(run, info). Returns a stop function. After
 * POLL_LIMIT_MS with the run still going it stops and calls onDone(run, { stillRunning: true }).
 */
export function watchRun(db, assignmentOfferingId, onDone) {
  const t0 = Date.now();
  let stopped = false, timer = null;
  const tick = async () => {
    if (stopped) return;
    let run = null;
    try { run = await latestRun(db, assignmentOfferingId); } catch (e) { /* try again next tick */ }
    if (stopped) return;                       // stopped while the read was out: a newer watcher owns the page now
    const live = isLive(run);
    if (!live && run) { stopped = true; onDone(run, {}); return; }
    if (Date.now() - t0 > POLL_LIMIT_MS) { stopped = true; onDone(run, { stillRunning: live }); return; }
    timer = setTimeout(tick, POLL_MS);
  };
  timer = setTimeout(tick, POLL_MS);
  return () => { stopped = true; clearTimeout(timer); };
}

/** Is the award on for this course offering? Off when the row or column is missing. */
export async function awardEnabled(db, courseOfferingId) {
  if (!courseOfferingId) return false;
  const { data, error } = await db.from('course_offering_settings')
    .select('first_in_award').eq('course_offering_id', courseOfferingId).maybeSingle();
  return !error && !!data?.first_in_award;
}

/** Did this person win First In on this lesson? Returns the run, or null. */
export async function myAwardOn(db, assignmentOfferingId, uid) {
  if (!uid) return null;
  const { data, error } = await db.from('analysis_runs')
    .select('id, started_at, detail')
    .eq('assignment_offering_id', assignmentOfferingId).eq('skill', SKILL).eq('actor', uid)
    .contains('detail', { award: true })
    .order('started_at', { ascending: true }).limit(1);
  return error ? null : (data && data[0]) || null;
}

/** This person's First In count in one course offering. */
export async function myAwardCount(db, courseOfferingId, uid) {
  if (!courseOfferingId || !uid) return 0;
  const { count, error } = await db.from('analysis_runs')
    .select('id', { count: 'exact', head: true })
    .eq('course_offering_id', courseOfferingId).eq('skill', SKILL).eq('actor', uid)
    .contains('detail', { award: true });
  return error ? 0 : count || 0;
}

/** Everyone's First In count in one course offering, most first: [{ actor, name, count, last }]. */
export async function leaderboard(db, courseOfferingId) {
  const { data, error } = await db.from('analysis_runs')
    .select('actor, started_at, instructors(name)')
    .eq('course_offering_id', courseOfferingId).eq('skill', SKILL)
    .contains('detail', { award: true });
  if (error) throw new Error(error.message);
  return tally(data || []);
}

/** Pure: fold award rows into a ranked board. */
export function tally(rows) {
  const by = new Map();
  for (const r of rows) {
    if (!r.actor) continue;
    const e = by.get(r.actor) || { actor: r.actor, name: r.instructors?.name || 'Unknown', count: 0, last: null };
    e.count++;
    if (!e.last || r.started_at > e.last) e.last = r.started_at;
    by.set(r.actor, e);
  }
  return [...by.values()].sort((a, b) => b.count - a.count || String(a.last).localeCompare(String(b.last)) || a.name.localeCompare(b.name));
}

const TROPHY = (base) => `<img src="${base}media/icons/ic-trophy.png" alt="" aria-hidden="true">`;

/** The small badge on the lesson report: "First In · you started this summary". */
export function lessonBadgeHTML(base = '../') {
  return `<span class="award-badge award-badge-sm" title="Your visit started this lesson's summary. First In award.">`
    + `${TROPHY(base)}<span><strong>First In</strong> · you started this summary</span></span>`;
}

/** The dashboard badge: the term count. */
export function countBadgeHTML(count, base = '../') {
  return `<span class="award-badge" title="First In awards this term: lesson summaries your visit started.">`
    + `${TROPHY(base)}<span class="ab-n">${Number(count) || 0}</span><span class="ab-l">First In</span></span>`;
}

/** Show the popup. Resolves when it is closed. */
export function showAwardPopup({ count = 1, lessonTitle = '', base = '../' } = {}) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'modal-backdrop award-pop-backdrop open';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-labelledby', 'award-pop-title');
    wrap.innerHTML = `<div class="award-pop">
        <div class="ap-icon">${TROPHY(base)}</div>
        <div class="ap-kicker">Achievement</div>
        <h2 id="award-pop-title">First In!</h2>
        <p>Your visit started the summary${lessonTitle ? ` for <strong>${esc(lessonTitle)}</strong>` : ''}.
           It is being written now.</p>
        <div class="ap-count">${Number(count) || 1} First In award${Number(count) === 1 ? '' : 's'} this term</div>
        <button class="btn btn-primary" type="button">Nice</button>
      </div>`;
    const close = () => { wrap.remove(); document.removeEventListener('keydown', onKey); resolve(); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
    wrap.querySelector('button').addEventListener('click', close);
    document.addEventListener('keydown', onKey);
    document.body.appendChild(wrap);
    wrap.querySelector('button').focus();
  });
}

/**
 * What the Rewrite check tells a director before a paid rewrite. Pure, for the tests.
 *   spentUsd    what the last summary run cost, or null when unknown
 *   newReports  reports committed after the last summary was written, or null when unknown
 * A rewrite reads the same reports with the same instructions, so with nothing new it gives much the same summary in
 * other words. The check says so, and asks for a real reason.
 */
export function rewriteFacts({ spentUsd = null, newReports = null } = {}) {
  const cost = Number(spentUsd);
  const lines = [spentUsd != null && cost > 0
    ? `It costs about $${cost < 0.01 ? cost.toFixed(3) : cost.toFixed(2)} on the course AI key, the same as the last summary.`
    : 'It is paid for with the course AI key and counts against its caps.'];
  if (newReports === 0) {
    lines.push('No report has come in since the last summary was started. The AI reads the same reports again, so expect '
      + 'the same summary in different words.');
  } else if (newReports > 0) {
    lines.push(`${newReports} report${newReports === 1 ? ' has' : 's have'} come in since the last summary was started. `
      + `The new summary includes ${newReports === 1 ? 'it' : 'them'}.`);
  }
  lines.push('Rewrite only for a real reason: late work came in, or the summary says something wrong.');
  return { lines, nothingNew: newReports === 0 };
}

/**
 * The facts for the Rewrite check: the newest finished summary's cost, and reports committed after it STARTED (the
 * server reads the reports when a run starts, so one committed while it ran was not read).
 * "Nothing new" is claimed only when that run covered every section (input_fp ends ':all'). A run made while only
 * one day track was due never read the other track's reports, so a zero count then proves nothing and the check says
 * nothing about new reports. The count is what this staff session may read: every director's staff row covers the
 * whole offering, so for the people who see the button it is the whole class.
 */
export async function rewriteContext(db, assignmentOfferingId) {
  const { data } = await db.from('analysis_runs').select('started_at, detail')
    .eq('assignment_offering_id', assignmentOfferingId).eq('skill', SKILL).in('status', ['success', 'partial'])
    .order('started_at', { ascending: false }).limit(1);
  const last = (data && data[0]) || null;
  let newReports = null;
  if (last?.started_at) {
    const { count, error } = await db.from('submissions').select('id', { count: 'exact', head: true })
      .eq('assignment_offering_id', assignmentOfferingId).eq('status', 'committed').gt('committed_at', last.started_at);
    const coveredAll = String(last.detail?.input_fp || '').endsWith(':all');
    if (!error && typeof count === 'number' && (count > 0 || coveredAll)) newReports = count;
  }
  const spent = Number(last?.detail?.spent_usd);
  return { spentUsd: spent > 0 ? spent : null, newReports };
}

/** Ask before a paid rewrite. Resolves true only when the director picks Rewrite. Cancel has the focus. */
export function confirmRewrite(facts) {
  const { lines, nothingNew } = rewriteFacts(facts);
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'modal-backdrop rewrite-confirm-backdrop open';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-labelledby', 'rw-title');
    wrap.innerHTML = `<div class="modal rewrite-confirm">
        <div class="modal-head"><h2 id="rw-title">Rewrite the summary?</h2></div>
        ${lines.map((l) => `<p>${esc(l)}</p>`).join('')}
        <div class="rw-actions">
          <button class="btn btn-secondary" type="button" data-rw="no">Cancel</button>
          <button class="btn btn-primary" type="button" data-rw="yes">${nothingNew ? 'Rewrite anyway' : 'Rewrite summary'}</button>
        </div>
      </div>`;
    const done = (ok) => { wrap.remove(); document.removeEventListener('keydown', onKey); resolve(ok); };
    const onKey = (e) => { if (e.key === 'Escape') done(false); };
    wrap.addEventListener('click', (e) => {
      if (e.target === wrap) return done(false);
      const b = e.target.closest('[data-rw]');
      if (b) done(b.dataset.rw === 'yes');
    });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(wrap);
    wrap.querySelector('[data-rw="no"]').focus();
  });
}

/** Words for a status the server gave that a director can act on; null for the quiet ones. */
export function statusNote(r) {
  if (!r) return null;
  if (r.ok === false) {
    if (r.error === 'not_director') return 'Only a course director can rewrite the summary.';
    return `The summary service gave an error: ${r.error}.`;
  }
  switch (r.status) {
    case 'no_key': return 'This course has no AI key, so the summary is not written automatically.';
    case 'cap': return 'The course AI key has reached a spending cap, so the summary was not written.';
    case 'not_due': return 'No deadline has passed yet, so there is nothing to summarize.';
    case 'no_work': return 'No interactive reports have come in yet.';
    case 'waiting': return 'Automatic summaries start at 0430 Denver time.';
    case 'mixed': return 'This assignment also has written or online questions, so the site does not write its summary. Use the lesson-aggregate run.';
    case 'manual': return 'This summary was written by the lesson-aggregate run, so it is not replaced automatically. Rewrite summary replaces it.';
    default: return null;
  }
}

/**
 * Course Admin > First In: the on/off switch and the leaderboard. Course Admin is a director page, so only a course
 * director (or a system administrator) reaches it. The switch writes course_offering_settings.first_in_award through
 * the cos_write_director policy (migration 035).
 */
export async function renderFirstInPanel(panel, { db, offeringId }) {
  const [on, board] = await Promise.all([
    awardEnabled(db, offeringId),
    leaderboard(db, offeringId).catch(() => null),
  ]);
  const rows = board === null
    ? `<p class="alert alert-warn">The leaderboard could not be loaded.</p>`
    : board.length
      ? `<table class="fi-board"><thead><tr><th>Awards</th><th>Who</th><th>Last one</th></tr></thead><tbody>${board.map(b =>
          `<tr><td class="n">${b.count}</td><td>${esc(b.name)}</td><td class="muted">${esc(new Date(b.last).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }))}</td></tr>`).join('')}</tbody></table>`
      : `<p class="muted">No First In awards yet this term.</p>`;
  panel.innerHTML = `<section class="card" style="padding:16px 18px;margin-bottom:14px">
      <h3 style="margin:0 0 6px">First In award</h3>
      <p class="muted" style="margin:0 0 12px">When it is on, the first person on this course's staff whose visit to a
        lesson report starts its iPREP summary gets a popup while the summary is written, a badge on that report, and a
        count on their dashboard. One award for each deadline: a lesson with M and T deadlines has two. The automatic
        summary waits until 0430 Denver time. Rewrite summary never earns one. Off by default.</p>
      <label style="display:flex;align-items:center;gap:8px;font-weight:600">
        <input type="checkbox" id="fi-toggle" ${on ? 'checked' : ''}> Turn on the First In award for this course
      </label>
      <div id="fi-status" class="muted" style="font-size:.84em;min-height:1.2em;margin-top:6px"></div>
    </section>
    <section class="card" style="padding:16px 18px">
      <h3 style="margin:0 0 10px">Leaderboard <span class="muted" style="font-weight:400;font-size:.8em">· only course directors see this page</span></h3>
      ${rows}
    </section>`;
  const box = panel.querySelector('#fi-toggle');
  const status = panel.querySelector('#fi-status');
  box.addEventListener('change', async () => {
    box.disabled = true;
    status.textContent = 'Saving…';
    const { error } = await db.from('course_offering_settings')
      .upsert({ course_offering_id: offeringId, first_in_award: box.checked }, { onConflict: 'course_offering_id' });
    box.disabled = false;
    if (error) { box.checked = !box.checked; status.textContent = `Not saved: ${error.message}`; }
    else status.textContent = box.checked ? 'On. The next lesson summary can earn an award.' : 'Off. No new awards; past counts are kept.';
  });
}
