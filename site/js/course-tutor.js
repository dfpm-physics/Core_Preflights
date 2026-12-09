// course-tutor.js — the browser half of a course-key tutor page (site/gemini-course/<course>/<slug>.html).
//
// The page holds NO credential and NO prompt. It sends the cadet's text and the active time to the
// gemini-course-proxy edge function with the cadet's own PREP sign-in. The server keeps the conversation, holds the
// course's AI key, writes the tutor's turns, and returns the report at the end. This page then hands the report to
// the frozen submit page, exactly as every other tutor build does:
//   ../../student/interaction-submit.html#t=interaction&i=<slug>&r=<lz report>&d=<lz payload>&v=gemini-course
// (docs/contracts/INTERACTION-DATA-CONTRACT.md §3; `v` is the additive transport marker of §3.3).
//
// Graded mode only. There is no Study Mode and no key box on this page.
//
// Loaded as a module after supabase-js, config.js (window.db), lz-string, marked and DOMPurify.

const LESSON = JSON.parse(document.getElementById('lesson-data').textContent);
const SUBMIT = '../../student/interaction-submit.html';
const IDLE_MS = 90000;            // no keystroke or click for this long: the clock stops
const $ = (id) => document.getElementById(id);

const state = { sessionId: null, activeSec: 0, lastInput: Date.now(), busy: false, closed: false, pending: null };

function md(text) {
  const html = window.marked ? window.marked.parse(String(text || '')) : String(text || '');
  return window.DOMPurify ? window.DOMPurify.sanitize(html) : html.replace(/</g, '&lt;');
}

function show(id, on) { $(id).hidden = !on; }
function status(text, kind = '') {
  const el = $('tutor-status');
  el.textContent = text || '';
  el.className = 'tutor-status' + (kind ? ' ' + kind : '');
  show('tutor-status', !!text);
}

function addMessage(role, text) {
  const div = document.createElement('div');
  div.className = 'msg ' + (role === 'tutor' ? 'msg-tutor' : 'msg-cadet');
  const who = document.createElement('div');
  who.className = 'msg-who';
  who.textContent = role === 'tutor' ? 'Tutor' : 'You';
  const body = document.createElement('div');
  body.className = 'msg-body';
  if (role === 'tutor') body.innerHTML = md(text); else body.textContent = text;
  div.append(who, body);
  $('chat').append(div);
  div.scrollIntoView({ block: 'end', behavior: 'smooth' });
  return div;
}

function localTime() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  let tz = '';
  try {
    tz = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(d)
      .find((x) => x.type === 'timeZoneName').value;
  } catch (_e) { tz = ''; }
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())} ${tz}`.trim();
}

async function call(route, body) {
  const { data, error } = await window.db.functions.invoke(`gemini-course-proxy/${route}`, { body });
  if (error) return { ok: false, code: 'network', error: 'The PREP server did not answer. Check your connection, then press Retry. Your conversation is saved.' };
  return data || { ok: false, code: 'network', error: 'The PREP server sent an empty answer.' };
}

// ── active time ──
['keydown', 'pointerdown', 'scroll'].forEach((ev) => document.addEventListener(ev, () => { state.lastInput = Date.now(); }, { passive: true }));
setInterval(() => {
  if (state.sessionId && !state.closed && document.visibilityState === 'visible'
      && Date.now() - state.lastInput < IDLE_MS) state.activeSec += 1;
}, 1000);

// ── screens ──
function showChat() {
  show('start-panel', false);
  show('chat-panel', true);
  $('answer').focus();
}

// canRetry: the server says this try ended with nothing to grade and a new try is allowed (or the caller is staff).
function showReport(markdown, payload, canRetry) {
  state.closed = true;
  show('composer', false);
  show('report-panel', true);
  $('report-body').innerHTML = md(markdown || '');
  show('retry-btn', !payload && !!canRetry);
  if (payload) {
    $('submit-btn').disabled = false;
    $('submit-note').textContent = 'Press Submit to send this report to PREP. PREP asks you to confirm before it saves.';
    state.pending = { markdown, payload };
  } else {
    $('submit-btn').disabled = true;
    $('submit-note').textContent = 'The tutor did not finish the report data, so this report cannot be graded. '
      + (canRetry ? 'Press Start a new try.' : 'Tell your instructor.');
  }
}

/** The hard stop: the session reached its length or time limit before the tutor wrote a report. */
function showEnded(canRetry) {
  showReport('', null, canRetry);
  $('submit-note').textContent = 'This conversation reached its length or time limit before the tutor wrote a report. '
    + (canRetry ? 'Press Start a new try.' : 'Tell your instructor.');
}

function submitReport() {
  if (!state.pending || !window.LZString) return;
  const r = window.LZString.compressToEncodedURIComponent(state.pending.markdown);
  const d = window.LZString.compressToEncodedURIComponent(JSON.stringify(state.pending.payload));
  location.href = `${SUBMIT}#t=interaction&i=${encodeURIComponent(LESSON.slug)}&r=${r}&d=${d}&v=gemini-course`;
}

async function start(fresh) {
  $('start-btn').disabled = true;
  $('retry-btn').disabled = true;
  status('Starting the tutor. This can take a few seconds.');
  const res = await call('start', { slug: LESSON.slug, local_time: localTime(), ...(fresh ? { new: true } : {}) });
  $('start-btn').disabled = false;
  $('retry-btn').disabled = false;
  if (!res.ok) { status(res.error, 'bad'); return; }
  status('');
  state.closed = false;
  state.pending = null;
  show('report-panel', false);
  show('composer', true);
  if (!res.resumed) state.activeSec = 0;
  state.sessionId = res.session_id;
  state.activeSec = Math.max(state.activeSec, Number(res.active_sec) || 0);
  $('chat').replaceChildren();
  (res.messages || []).forEach((m) => addMessage(m.role, m.text));
  showChat();
  if (res.closed) showReport(res.report_markdown, res.payload, res.can_retry);
}

async function send() {
  if (state.busy || state.closed) return;
  const text = $('answer').value.trim();
  if (!text) return;
  state.busy = true;
  $('send-btn').disabled = true;
  $('answer').disabled = true;
  const mine = addMessage('cadet', text);
  const thinking = addMessage('tutor', '…');
  thinking.classList.add('msg-thinking');
  status('');
  // The report turn takes 15 to 20 seconds. Say so, so a long wait does not look like a fault.
  const slow = setTimeout(() => status('The tutor is still writing. A long answer, such as the report, can take 20 seconds.'), 6000);
  const res = await call('turn', { session_id: state.sessionId, text, active_sec: Math.round(state.activeSec) });
  clearTimeout(slow);
  status('');
  thinking.remove();
  state.busy = false;
  $('send-btn').disabled = false;
  $('answer').disabled = false;
  if (!res.ok) {
    // Nothing was stored for a failed turn, so sending the same text again is safe.
    mine.remove();
    status(res.error, 'bad');
    if (res.code === 'session_closed' && res.report_markdown) showReport(res.report_markdown, res.payload || null, false);
    if (res.code === 'bundle_changed') { showReport('', null, true); $('submit-note').textContent = res.error; }
    return;
  }
  $('answer').value = '';
  addMessage('tutor', res.reply);
  if (res.closed) showReport(res.report_markdown, res.payload, res.can_retry);
  else if (res.ended) showEnded(res.can_retry);
  else $('answer').focus();
}

async function init() {
  $('lesson-title').textContent = LESSON.title;
  $('lesson-meta').textContent = [LESSON.course_label, LESSON.lesson_label].filter(Boolean).join(' · ');
  document.title = `${LESSON.title} · PREP tutor`;
  $('start-btn').addEventListener('click', () => start(false));
  $('restart-btn').addEventListener('click', () => start(true));
  $('retry-btn').addEventListener('click', () => start(true));
  $('send-btn').addEventListener('click', send);
  $('answer').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); }
  });
  $('submit-btn').addEventListener('click', submitReport);

  const s = window.db ? await window.db.auth.getSession() : null;
  if (!s || !s.data || !s.data.session) {
    status('You are not signed in to PREP in this browser. Sign in first, then open this lesson link again.', 'bad');
    show('signin-link', true);
    $('start-btn').textContent = 'Sign in first';
    return;
  }
  const res = await call('status', { slug: LESSON.slug });
  if (!res.ok) {
    status(res.error, 'bad');
    // A refusal that a retry cannot change leaves Start off. Anything else (the network, a busy server) may pass.
    if (!['not_member', 'no_key', 'not_found', 'not_signed_in', 'must_change_password'].includes(res.code)) {
      $('start-btn').textContent = 'Try again';
      $('start-btn').disabled = false;
    }
    return;
  }
  if (res.cap) {
    const m = { person_cap: 'You have reached this month\'s AI limit for this course.',
      offering_cap: 'Your course has reached this month\'s AI limit.',
      offering_day_cap: 'Your course has reached today\'s AI limit.' };
    status(m[res.cap] + ' Tell your instructor.', 'bad');
  }
  $('start-btn').textContent = res.session && res.session.status === 'reported' ? 'Show my report'
    : res.session ? 'Continue my conversation' : 'Start the tutor';
  $('start-btn').disabled = false;
  show('restart-btn', res.role === 'staff' && !!res.session);
}

init().catch(() => status('This page could not start. Reload it.', 'bad'));
