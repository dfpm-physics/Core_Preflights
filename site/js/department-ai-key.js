// department-ai-key.js — the Department AI key page (site/faculty/department-ai-key.html). Site administrators only.
//
// The department can pay for a class's tutor with ONE key of its own (migration 100). This page is where a site
// administrator
//   1. sets, replaces or removes that key, and sets its monthly limit over every class;
//   2. says which classes may use it, with limits for each class.
// Listing a class does not switch it. Its director then sees a choice on Course Admin's AI key tab
// (faculty-ai-key.js): the department key, or the course's own. A class not listed sees only its own key.
//
// The key box is WRITE-ONLY: the key goes to set_department_ai_key, which stores it in Supabase Vault and keeps only
// the last 4 characters. Nothing on the site can read it back. The menu gate and the check below are conveniences; the
// gate is is_admin() inside each database function.
import { bootstrap } from './auth.js';
import { renderNav } from './nav.js';
import { initTheme } from './theme.js';
import { db } from './supabase.js';
import { esc, runPage } from './util.js';

/** What a newly listed class starts with, the same as a course's own key (migration 095). */
export const DEFAULT_LIMITS = { person: 1, month: 30, day: 5 };

const money = (v) => `$${Number(v || 0).toFixed(2)}`;

/** Plain text for an RPC error. The database's messages never contain the key. */
export function errorText(error) {
  const m = String((error && error.message) || error || 'unknown error');
  if (/could not find the function|schema cache/i.test(m)) return 'This database does not have the department AI key yet (migration 100).';
  return m;
}

export function keyLines(s) {
  if (!s || !s.present) return ['No department key is set. Classes that chose it have no tutor until you set one.'];
  const over = Number(s.month_usd) >= Number(s.month_cap_usd);
  return [
    `Key set: ****${s.last4} (${s.provider}), last changed ${new Date(s.set_at).toLocaleString()}.`,
    `Estimated spend this month, all classes: ${money(s.month_usd)} of ${money(s.month_cap_usd)}.`
      + (over ? ' The limit is reached, so every class on this key has stopped.' : ''),
    'These are estimates from token counts; the Google billing page is the record.',
  ];
}

/** One word on where a class stands. */
export function classState(c, present) {
  if (!c.allowed) return c.has_own_key ? 'Not listed. Uses its own key.' : 'Not listed. No key.';
  if (c.in_use) return present ? 'Uses the department key.' : 'Chose the department key, but there is none.';
  return c.has_own_key ? 'Listed. Uses its own key.' : 'Listed. Its director has not chosen yet.';
}

/** The classes to show: active ones and every listed one, unless `all`. Then the search words, all of which must match. */
export function shownClasses(classes, { all = false, find = '' } = {}) {
  const words = String(find).toLowerCase().split(/\s+/).filter(Boolean);
  return (classes || []).filter((c) => {
    if (!all && !c.is_active && !c.allowed) return false;
    const text = `${c.code} ${c.title} ${c.term}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** The three limit boxes as arguments, or null when one is not an amount. An empty day box means no daily limit. */
export function readLimits({ person, month, day }) {
  const num = (v) => { const t = String(v ?? '').trim(); return t === '' ? null : Number(t); };
  const p = num(person), m = num(month), d = num(day);
  if (p == null || m == null || [p, m, d].some((v) => v != null && !(v >= 0 && v <= 10000)) || p > 1000) return null;
  return { p_person_month: p, p_offering_month: m, p_offering_day: d };
}

export function rowHtml(c, present) {
  const box = (k, label, value, ph = '') => `<input type="number" min="0" step="0.5" data-lim="${k}" style="width:84px"
    aria-label="${esc(`${label}, ${c.code} ${c.term}`)}" value="${esc(value ?? '')}" placeholder="${ph}">`;
  return `<tr data-class="${esc(c.course_offering_id)}">
    <td style="min-width:170px"><strong>${esc(c.code)}</strong> ${esc(c.term)}${c.is_active ? '' : ' <span class="card-meta">(off)</span>'}
      <div class="card-meta" style="margin:0">${esc(c.title)}</div></td>
    <td style="min-width:150px">${esc(classState(c, present))}</td>
    <td>${c.allowed ? box('person', 'Limit per person', Number(c.person_month_cap_usd)) : ''}</td>
    <td>${c.allowed ? box('month', 'Limit for the class per month', Number(c.offering_month_cap_usd)) : ''}</td>
    <td>${c.allowed ? box('day', 'Limit for the class per day', c.offering_day_cap_usd == null ? '' : Number(c.offering_day_cap_usd), 'none') : ''}</td>
    <td>${c.allowed || Number(c.month_usd) > 0 ? money(c.month_usd) : ''}</td>
    <td style="white-space:nowrap">${c.allowed
      ? `<button class="btn btn-secondary btn-sm" data-act="limits">Save limits</button>
         <button class="btn btn-secondary btn-sm" data-act="remove">Take off the list</button>`
      : '<button class="btn btn-primary btn-sm" data-act="allow">Allow</button>'}</td></tr>`;
}

const HEAD = `<div class="page-head"><h1>Department AI key</h1>
  <div class="sub">One key the department pays for, and the classes that may use it.</div></div>`;

/** Draws the page into `root` and wires it. Exported so the tests can run it with a fake database. */
export async function renderDepartmentKey(root, { database, ask = (t) => window.confirm(t) }) {
  let s = null;
  const view = { all: false, find: '' };
  const $ = (sel) => root.querySelector(sel);

  const first = await database.rpc('department_ai_status');
  if (first.error) {
    root.innerHTML = `${HEAD}<div class="alert alert-error">${esc(errorText(first.error))}</div>`;
    return;
  }
  s = first.data;

  const say = (sel, text, bad) => {
    const el = $(sel);
    el.textContent = text;
    el.style.color = bad ? 'var(--danger, #d1242f)' : '';
  };
  /** One change: run it, then draw what the database now says. Returns true when it was saved. */
  async function change(where, fn, args, done) {
    say(where, 'Saving…');
    const { data, error } = await database.rpc(fn, args);
    if (error) { say(where, errorText(error), true); return false; }
    s = data;
    draw();
    say(where, done);
    return true;
  }

  function rows() {
    const list = shownClasses(s.classes, view);
    $('#dk-rows').innerHTML = list.map((c) => rowHtml(c, s.present)).join('')
      || '<tr><td colspan="7" class="card-meta">No class matches.</td></tr>';
  }

  function draw() {
    root.innerHTML = `${HEAD}
    <section class="card" id="dk-key">
      <div class="card-title">The key</div>
      <div class="card-meta">A paid Gemini API key. It is stored encrypted on the server. Nobody can read it back, including you:
        this box only sets or replaces it.</div>
      <div id="dk-status">${keyLines(s).map((l) => `<div>${esc(l)}</div>`).join('')}</div>
      <div style="margin-top:14px">
        <label for="dk-input" class="field-label">${s.present ? 'Replace the key' : 'Paste the key'}</label>
        <div class="row wrap" style="gap:10px;align-items:center">
          <!-- type="text" with dots, not "password": see faculty-ai-key.js for why. -->
          <input id="dk-input" type="text" name="department-ai-key" autocomplete="off" autocapitalize="off" spellcheck="false"
            data-lpignore="true" data-1p-ignore data-bwignore data-form-type="other"
            style="min-width:320px;-webkit-text-security:disc" placeholder="Paste the API key here">
          <button class="btn btn-primary" id="dk-save">Save key</button>
          ${s.present ? '<button class="btn btn-secondary" id="dk-remove">Remove key</button>' : ''}
        </div>
      </div>
      ${s.present ? `<div class="row wrap" style="gap:10px;align-items:center;margin-top:16px">
        <label>Limit for all classes together, per month (US dollars)
          <input id="dk-cap" type="number" min="0" step="5" style="width:110px" value="${esc(Number(s.month_cap_usd))}"></label>
        <button class="btn btn-secondary" id="dk-cap-save">Save limit</button></div>` : ''}
      <div id="dk-msg" role="status" style="margin-top:10px;font-size:0.9em"></div>
    </section>
    <section class="card" id="dk-classes" style="margin-top:16px">
      <div class="card-title">Classes that may use it</div>
      <div class="card-meta">Allow a class, and its director can choose the department key on the course's AI key tab. Nothing
        changes for the class until its director chooses. Limits are US dollars per calendar month (UTC), estimated.</div>
      <div class="row wrap" style="gap:14px;align-items:center;margin-bottom:10px">
        <input id="dk-find" type="text" placeholder="Find a class" aria-label="Find a class" style="max-width:260px" value="${esc(view.find)}">
        <label style="display:inline-flex;gap:6px;align-items:center"><input id="dk-all" type="checkbox" style="width:auto;margin:0"${view.all ? ' checked' : ''}>
          Show classes that are off</label>
      </div>
      <div id="dk-list-msg" role="status" style="margin-bottom:8px;font-size:0.9em"></div>
      <div class="table-wrap"><table>
        <thead><tr><th>Class</th><th>Now</th><th>Per person</th><th>Class, month</th><th>Class, day</th><th>Spent this month</th><th></th></tr></thead>
        <tbody id="dk-rows"></tbody></table></div>
    </section>`;
    rows();
    $('#dk-save').addEventListener('click', async () => {
      const input = $('#dk-input'), key = input.value.trim();
      if (!key) { say('#dk-msg', 'Paste a key first.', true); return; }
      input.value = '';                    // the key leaves the page whatever happens next
      await change('#dk-msg', 'set_department_ai_key', { p_key: key }, 'Saved. Only the last 4 characters are shown.');
    });
    $('#dk-remove')?.addEventListener('click', async () => {
      const n = s.classes.filter((c) => c.in_use).length;
      if (!ask(`Remove the department AI key? ${n ? `${n} class(es) use it, and their tutors stop now.` : 'No class uses it now.'} The list of classes stays.`)) return;
      await change('#dk-msg', 'remove_department_ai_key', undefined, 'Removed.');
    });
    $('#dk-cap-save')?.addEventListener('click', async () => {
      const t = $('#dk-cap').value.trim(), v = Number(t);
      if (t === '' || !(v >= 0 && v <= 100000)) { say('#dk-msg', 'Enter an amount from 0 to 100000.', true); return; }
      await change('#dk-msg', 'set_department_ai_cap', { p_month: v }, 'Limit saved.');
    });
    $('#dk-find').addEventListener('input', (e) => { view.find = e.target.value; rows(); });
    $('#dk-all').addEventListener('change', (e) => { view.all = e.target.checked; rows(); });
    $('#dk-rows').addEventListener('click', onRow);
  }

  async function onRow(e) {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const tr = b.closest('[data-class]');
    const c = s.classes.find((x) => x.course_offering_id === tr.dataset.class);
    const name = `${c.code} ${c.term}`;
    const M = '#dk-list-msg';
    if (b.dataset.act === 'remove') {
      const after = !c.in_use ? 'It does not use the department key now, so nothing else changes.'
        : c.has_own_key ? 'It goes back to its own key, so the course pays from now on.'
          : 'It has no key of its own, so its tutor stops now.';
      if (!ask(`Take ${name} off the list? ${after}`)) return;
      await change(M, 'set_course_ai_department', { p_offering: c.course_offering_id, p_allowed: false }, `${name} is off the list.`);
      return;
    }
    const box = (k) => tr.querySelector(`[data-lim="${k}"]`)?.value;
    const limits = b.dataset.act === 'allow' ? readLimits(DEFAULT_LIMITS)
      : readLimits({ person: box('person'), month: box('month'), day: box('day') });
    if (!limits) { say(M, 'Enter amounts of 0 or more (per person at most 1000). Leave the day box empty for no daily limit.', true); return; }
    await change(M, 'set_course_ai_department', { p_offering: c.course_offering_id, p_allowed: true, ...limits },
      b.dataset.act === 'allow' ? `${name} may use the department key. Its director chooses on the AI key tab.` : `Limits saved for ${name}.`);
  }

  draw();
}

// The page itself. A test imports this file with no #main, and gets only the functions above.
if (typeof document !== 'undefined' && document.getElementById('main')) {
  const ctx = await bootstrap({ require: 'faculty' });
  runPage(ctx, async () => {
    initTheme();
    renderNav(ctx, { active: 'department-ai-key', onCourseChange: () => location.reload() });
    const root = document.getElementById('main');
    if (!ctx.instructorRow?.is_global_admin) {
      root.innerHTML = `${HEAD}<div class="empty-state"><div class="es-ic">🔒</div><h3>Not allowed</h3>
        <p>Only a site administrator can manage the department AI key. A course director chooses a key in Course Admin, on the AI key tab.</p></div>`;
      return;
    }
    await renderDepartmentKey(root, { database: db });
  });
}
