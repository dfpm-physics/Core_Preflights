// course-tutor.js — the browser half of a course-key tutor page: the shared page every lesson a director stores uses
// (site/gemini-course/lesson/tutor.html?slug=<tutor id>), or a page made for one lesson (site/gemini-course/<course>/<slug>.html).
//
// The page holds NO credential and NO prompt. It sends the cadet's text and the active time to the
// gemini-course-proxy edge function with the cadet's own PREP sign-in. The server keeps the conversation, holds the
// course's AI key, writes the tutor's turns, and returns the report at the end. This page then hands the report to
// the frozen submit page, exactly as every other tutor build does:
//   ../../student/interaction-submit.html#t=interaction&i=<slug>&r=<lz report>&d=<lz payload>&v=gemini-course
// (docs/contracts/INTERACTION-DATA-CONTRACT.md §3; `v` is the additive transport marker of §3.3).
//
// THE LOOK is the iPREP tutor's (site/css/course-tutor.css, copied from the builder's theme reference): the navy
// header with the active-time clock, the start cards with the Honor Code box and the connection light, blue tutor
// bubbles and slate cadet bubbles, the green report bubble, the typing dots, the error bar with Retry, the composer
// (Enter sends, Shift+Enter is a new line), and the footer with "Submit report →". What differs, and why:
//   * no name box and no key box: the cadet is signed in to PREP, and the key is the course's, on the server;
//   * the connection light checks the PREP server and this course's key, not a model;
//   * graded mode only: there is no Study Mode on this page.
//
// Loaded as a module after supabase-js, config.js (window.db), lz-string, marked and DOMPurify.

import { splitMath, mathHtml, typesetMath } from './math-text.js';

const LESSON = JSON.parse(document.getElementById('lesson-data').textContent);
// The shared page carries no lesson: its address names the tutor, and the title comes from the assignment (nameLesson).
const SHARED = !LESSON.slug;
if (SHARED) {
  const asked = new URLSearchParams(location.search).get('slug') || '';
  if (/^[a-z0-9-]{3,120}$/.test(asked)) LESSON.slug = asked;
}
const SUBMIT = '../../student/interaction-submit.html';
const IDLE_MS = 90000;            // no keystroke or click for this long: the clock stops
const $ = (id) => document.getElementById(id);

const state = { sessionId: null, activeSec: 0, lastInput: Date.now(), busy: false, closed: false, pending: null,
  started: false, retryText: '' };

// ── Rich text: Markdown and LaTeX, as the artifact's RichText shows them (THEME_REFERENCE.md section 4) ──────────
// Math is cut out before Markdown runs (so marked cannot read an underscore in a formula as emphasis), the Markdown
// is sanitized, and each formula comes back as math-text.js's escaped placeholder, which KaTeX then typesets.
const MATH_TOKEN = (i) => `MATHPH${i}X`;

export function richHtml(text) {
  const maths = [];
  const src = splitMath(String(text || '')).map((p) => (p.kind === 'text' ? p.text : MATH_TOKEN(maths.push(p) - 1))).join('');
  const html = window.marked ? window.marked.parse(src, { gfm: true, breaks: false }) : src.replace(/</g, '&lt;');
  const clean = window.DOMPurify ? window.DOMPurify.sanitize(html) : html.replace(/</g, '&lt;');
  return clean.replace(/MATHPH(\d+)X/g, (m, i) => (maths[Number(i)] ? mathHtml(maths[Number(i)].raw) : m));
}

/** Fill `el` with rich text. A paragraph that starts with a readiness flag gets its tinted callout, as in iPREP. */
function setRich(el, text) {
  el.innerHTML = richHtml(text);
  el.querySelectorAll('p').forEach((p) => {
    const f = (p.textContent || '').trimStart();
    const cls = f.startsWith('🟢') ? 'flag-green' : f.startsWith('🟡') ? 'flag-yellow' : f.startsWith('🔴') ? 'flag-red' : '';
    if (cls) p.classList.add('flag-callout', cls);
  });
  typesetMath(el);
}

// ── Screens ─────────────────────────────────────────────────────────────────────────────────────────────────────
function show(id, on) { $(id).hidden = !on; }

function scrollDown() {
  const box = $('chat');
  requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; });
}

/** One bubble. role: 'tutor' or 'student' (the server's words); kind: '' or 'report'. */
function addBubble(role, text, kind = '') {
  const who = role === 'tutor' ? 'assistant' : 'user';
  const wrap = document.createElement('div');
  wrap.className = `bubble-wrap ${who}`;
  const bubble = document.createElement('div');
  bubble.className = `bubble ${who}${kind === 'report' ? ' report-bubble' : ''}`;
  const rt = document.createElement('div');
  rt.className = 'rt';
  setRich(rt, text);
  bubble.append(rt);
  wrap.append(bubble);
  $('chat').append(wrap);
  scrollDown();
  return wrap;
}

function addTyping() {
  const wrap = document.createElement('div');
  wrap.className = 'bubble-wrap assistant';
  wrap.innerHTML = '<div class="typing"><div class="dot"></div><div class="dot"></div><div class="dot"></div></div>';
  $('chat').append(wrap);
  scrollDown();
  return wrap;
}

function setError(text, retry = false) {
  $('error-text').textContent = text ? `⚠ ${text}` : '';
  show('error-retry', !!text && retry);
  show('error-bar', !!text);
}

/** The connection light on the start screen: ok (green), checking (amber), unavailable (red). */
function setConn(kind, text, msg = '') {
  $('conn-dot').className = `conn-dot conn-${kind}`;
  $('conn-text').textContent = text;
  $('conn-msg').textContent = msg;
  show('conn-msg', !!msg);
  $('recheck-btn').disabled = kind === 'checking';
}

function fmtClock(sec) {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
function drawClock() {
  $('timer').textContent = fmtClock(state.activeSec);
  $('timer-label').textContent = state.closed ? 'complete' : 'elapsed';
}

function showChat() {
  state.started = true;
  show('start-panel', false);
  show('chat', true);
  show('footer', true);
  show('clock', true);
  drawClock();
  if (!state.closed) { show('composer', true); $('answer').focus(); }
}

const NOTE_TYPING = 'Enter to send · Shift+Enter for new line';
const NOTE_DONE = 'Timed portion complete — submit your report. The first report you submit is the one your instructor grades.';

// canRetry: the server says this try ended with nothing to grade and a new try is allowed (or the caller is staff).
function showReport(payload, canRetry, note = '') {
  state.closed = true;
  drawClock();
  show('composer', false);
  show('retry-btn', !payload && !!canRetry);
  if (payload && state.pending) {
    state.pending.payload = payload;
    show('submit-btn', true);
    $('submit-btn').disabled = !window.LZString;
    $('footer-note').textContent = NOTE_DONE;
  } else {
    show('submit-btn', false);
    $('footer-note').textContent = note || ('The tutor did not finish the report data, so this report cannot be graded. '
      + (canRetry ? 'Press Start a new try.' : 'Tell your instructor.'));
  }
}

function submitReport() {
  if (!state.pending || !state.pending.payload || !window.LZString) return;
  const r = window.LZString.compressToEncodedURIComponent(state.pending.markdown);
  const d = window.LZString.compressToEncodedURIComponent(JSON.stringify(state.pending.payload));
  location.href = `${SUBMIT}#t=interaction&i=${encodeURIComponent(LESSON.slug)}&r=${r}&d=${d}&v=gemini-course`;
}

// ── Server calls ────────────────────────────────────────────────────────────────────────────────────────────────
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

// ── Active time: counts only while the page is visible and the cadet has done something in the last 90 s ──────
['keydown', 'pointerdown', 'scroll'].forEach((ev) => document.addEventListener(ev, () => { state.lastInput = Date.now(); }, { passive: true, capture: true }));
setInterval(() => {
  if (state.sessionId && !state.closed && document.visibilityState === 'visible'
      && Date.now() - state.lastInput < IDLE_MS) { state.activeSec += 1; drawClock(); }
}, 1000);

/** Draw a whole conversation from the server's list. When the session is closed, the last tutor turn is the report. */
function drawConversation(messages, closed, reportMarkdown) {
  $('chat').replaceChildren();
  const list = messages || [];
  let lastTutor = -1;
  if (closed) list.forEach((m, i) => { if (m.role === 'tutor') lastTutor = i; });
  list.forEach((m, i) => addBubble(m.role, m.text, i === lastTutor && reportMarkdown ? 'report' : ''));
}

async function start(fresh) {
  $('start-btn').disabled = true;
  $('restart-btn').disabled = true;
  $('retry-btn').disabled = true;
  setError('');
  if (!state.started) setConn('checking', 'Starting the tutor. This can take a few seconds.');
  const res = await call('start', { slug: LESSON.slug, local_time: localTime(), ...(fresh ? { new: true } : {}) });
  $('start-btn').disabled = false;
  $('restart-btn').disabled = false;
  $('retry-btn').disabled = false;
  if (!res.ok) {
    if (state.started) setError(res.error, false);
    else setConn('unavailable', 'Not started', res.error);
    return;
  }
  state.closed = !!res.closed;
  state.pending = res.closed ? { markdown: res.report_markdown || '', payload: null } : null;
  show('submit-btn', false);
  show('retry-btn', false);
  $('footer-note').textContent = NOTE_TYPING;
  if (!res.resumed) state.activeSec = 0;
  state.sessionId = res.session_id;
  state.activeSec = Math.max(state.activeSec, Number(res.active_sec) || 0);
  drawConversation(res.messages, res.closed, res.report_markdown);
  showChat();
  drawQuickReplies(res.messages);
  if (res.closed) showReport(res.payload, res.can_retry);
  else { show('composer', true); syncSend(); }
}

/** Yes / No buttons under the tutor's opening question ("Ready to start?"). They show only while the tutor has spoken
 *  once and the cadet not at all, and they send the same words the cadet could type. The text box stays usable. */
function drawQuickReplies(messages) {
  document.querySelectorAll('.quick-row').forEach((el) => el.remove());
  const list = messages || [];
  if (state.closed || list.length !== 1 || list[0].role !== 'tutor') return;
  const row = document.createElement('div');
  row.className = 'quick-row';
  for (const word of ['Yes', 'No']) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'quick-btn';
    b.textContent = word;
    b.addEventListener('click', () => send(word));
    row.append(b);
  }
  $('chat').append(row);
  scrollDown();
}

async function send(quick) {
  if (state.busy || state.closed) return;
  const fromButton = typeof quick === 'string';
  const text = fromButton ? quick : $('answer').value.trim();
  if (!text) return;
  state.busy = true;
  setError('');
  document.querySelectorAll('.quick-row').forEach((el) => el.remove());
  // The box clears at once, so the cadet sees the answer has gone. A failed turn puts it back (below).
  const typed = fromButton ? '' : $('answer').value;
  if (!fromButton) { $('answer').value = ''; growAnswer(); }
  $('answer').disabled = true;
  $('answer').placeholder = 'Tutor is typing…';
  syncSend();
  const mine = addBubble('student', text);
  const typing = addTyping();
  const res = await call('turn', { session_id: state.sessionId, text, active_sec: Math.round(state.activeSec) });
  typing.remove();
  state.busy = false;
  $('answer').disabled = false;
  $('answer').placeholder = 'Type your response…';
  if (!res.ok) {
    // Nothing was stored for a failed turn, so the text goes back in the box and sending it again is safe.
    mine.remove();
    // Retry resends the LAST failed turn: a Yes/No press is kept here, a typed answer is back in the box.
    state.retryText = fromButton ? text : '';
    if (!fromButton) { $('answer').value = typed; growAnswer(); }
    if (res.code === 'session_closed' && res.report_markdown) {
      state.pending = { markdown: res.report_markdown, payload: null };
      addBubble('tutor', res.report_markdown, 'report');
      showReport(res.payload || null, false);
    } else if (res.code === 'bundle_changed') {
      showReport(null, true, res.error);
    } else {
      setError(res.error, true);
      // Still only the opening question on screen: offer Yes / No again.
      const wraps = $('chat').querySelectorAll('.bubble-wrap');
      if (wraps.length === 1 && wraps[0].classList.contains('assistant')) drawQuickReplies([{ role: 'tutor' }]);
      $('answer').focus();
    }
    syncSend();
    return;
  }
  state.retryText = '';
  if (res.closed) {
    state.pending = { markdown: res.report_markdown || '', payload: null };
    addBubble('tutor', res.reply, 'report');
    showReport(res.payload, res.can_retry);
  } else if (res.ended) {
    addBubble('tutor', res.reply);
    showReport(null, res.can_retry, 'This conversation reached its length or time limit before the tutor wrote a report. '
      + (res.can_retry ? 'Press Start a new try.' : 'Tell your instructor.'));
  } else {
    addBubble('tutor', res.reply);
    $('answer').focus();
  }
  syncSend();
}

function syncSend() { $('send-btn').disabled = state.busy || state.closed || !$('answer').value.trim(); }
function growAnswer() {
  const t = $('answer');
  t.style.height = 'auto';
  t.style.height = `${Math.min(t.scrollHeight, 140)}px`;
}

/** The shared page's title and course, from the assignment this tutor belongs to. A cadet can read it once it is released;
 *  where it cannot be read, the page keeps its plain title and the server still says who may start. */
async function nameLesson() {
  const { data } = await window.db.from('activities')
    .select('title,assignments(title,courses(code,title))').eq('slug', LESSON.slug).maybeSingle();
  if (!data) return;
  LESSON.title = data.title || data.assignments?.title || LESSON.title;
  LESSON.course_label = data.assignments?.courses?.title || data.assignments?.courses?.code || '';
  drawTitle();
}

function drawTitle() {
  const course = LESSON.course_label || LESSON.course || '';
  $('eyebrow').textContent = [course, 'JiTT Preflight'].filter(Boolean).join(' · ');
  $('lesson-title').textContent = [LESSON.lesson_label, LESSON.title].filter(Boolean).join(' — ');
  document.title = `${LESSON.title} · PREP tutor`;
}

// ── Start screen: who is signed in, and can this course's tutor run ───────────────────────────────────────────
async function check() {
  setConn('checking', 'Checking your sign-in…');
  show('signin-link', false);
  const s = window.db ? await window.db.auth.getSession() : null;
  const user = s && s.data && s.data.session ? s.data.session.user : null;
  if (!user) {
    setConn('unavailable', 'Not signed in', 'You are not signed in to PREP in this browser. Sign in, then open this lesson link again.');
    show('signin-link', true);
    show('start-btn', false);
    return;
  }
  show('start-btn', true);
  $('who').textContent = '';
  $('who').append('Signed in to PREP as ', Object.assign(document.createElement('strong'), { textContent: user.email || 'you' }), '.');
  show('who', true);
  $('subtitle').textContent = user.email || $('subtitle').textContent;
  if (SHARED) await nameLesson().catch(() => {});
  setConn('checking', 'Checking your course tutor…');
  const res = await call('status', { slug: LESSON.slug });
  if (!res.ok) {
    setConn('unavailable', 'Not available', res.error);
    // A refusal that a retry cannot change leaves Start off. Anything else (the network, a busy server) may pass.
    $('start-btn').disabled = ['not_member', 'no_key', 'not_found', 'not_signed_in', 'must_change_password'].includes(res.code);
    return;
  }
  if (res.cap) {
    const m = { person_cap: 'You have reached this month\'s AI limit for this course.',
      offering_cap: 'Your course has reached this month\'s AI limit.',
      offering_day_cap: 'Your course has reached today\'s AI limit.',
      department_cap: 'The department has reached this month\'s AI limit.' };
    setConn('unavailable', 'Limit reached', `${m[res.cap]} Tell your instructor.`);
  } else {
    setConn('ok', 'Ready — your course tutor');
  }
  $('start-btn').textContent = res.session && res.session.status === 'reported' ? 'Show my report →'
    : res.session ? 'Continue my conversation →' : 'Start Preflight →';
  $('start-btn').disabled = false;
  show('restart-btn', res.role === 'staff' && !!res.session);
}

async function init() {
  drawTitle();
  if (!LESSON.slug) {
    setConn('unavailable', 'No lesson', 'This link does not name a lesson. Open the lesson from PREP.');
    $('recheck-btn').disabled = true;
    return;
  }
  $('start-btn').addEventListener('click', () => start(false));
  $('restart-btn').addEventListener('click', () => start(true));
  $('retry-btn').addEventListener('click', () => start(true));
  $('recheck-btn').addEventListener('click', check);
  $('send-btn').addEventListener('click', () => send());
  // Retry sends the failed turn again: a typed answer is back in the box, a Yes/No press is kept in state.retryText.
  $('error-retry').addEventListener('click', () => (state.retryText ? send(state.retryText) : send()));
  $('submit-btn').addEventListener('click', submitReport);
  $('answer').addEventListener('input', () => { growAnswer(); syncSend(); });
  $('answer').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  });
  await check();
}

init().catch(() => setConn('unavailable', 'Not available', 'This page could not start. Reload it.'));
