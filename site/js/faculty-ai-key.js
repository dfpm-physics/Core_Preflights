// faculty-ai-key.js — the "AI key" tab of Course administration (site/faculty/admin.html).
//
// A course director pastes ONE paid AI key for THIS offering. It goes straight to the database function
// set_course_ai_key (migration 095), which stores it in Supabase Vault and keeps only its last 4 characters. The
// box is WRITE-ONLY: nothing on this page, or anywhere on the site, can read the key back. The tutor pages in
// site/gemini-course/ use it through the gemini-course-proxy edge function, for enrolled cadets and staff of this
// offering only, up to the monthly caps set here.
//
// THE DEPARTMENT KEY (migration 100). A site administrator holds one department key and lists the classes that may use it
// (site/faculty/department-ai-key.html). For a listed class this tab first asks which key pays: the department's, or
// the course's own. A class that is not listed gets `department: null` from the database and sees only its own key.
//
// Every value shown here comes from course_ai_key_status, which returns presence, last 4, caps, the month's
// ESTIMATED spend and the class's tutor grading rule, and never the key or its Vault id.
//
// The second card is that grading rule (set_tutor_grading, 095): a server-held tutor reports a reading level and a
// conversation level (0-5 each), and each part earns its points when its level reaches its floor. It is a CLASS
// setting; there is no per-assignment override yet.

// The defaults the course director confirmed on 2026-12-09: 1 point with floor 3 for each part. Offered in the boxes
// when a class has no rule yet; nothing is set for a class until a director saves.
export const DEFAULT_RULE = { reading_points: 1, reading_floor: 3, interaction_points: 1, interaction_floor: 3 };

const money = (v) => (v == null || v === '' ? '' : `$${Number(v).toFixed(2)}`);

/** Plain text for an RPC error. The database's messages never contain the key. */
export function errorText(error) {
  const m = String((error && error.message) || error || 'unknown error');
  if (/could not find the function|schema cache/i.test(m)) return 'This database does not have course AI keys yet (migration 095).';
  return m;
}

export function statusLines(s) {
  if (!s || !s.present) return ['No key is set for this course offering.'];
  return [
    `Key set: ****${s.last4} (${s.provider}), last changed ${new Date(s.updated_at).toLocaleString()}.`,
    `Caps per calendar month (UTC): ${money(s.person_month_cap_usd)} per person, ${money(s.offering_month_cap_usd)} for the course`
      + (s.offering_day_cap_usd == null ? '.' : `, and ${money(s.offering_day_cap_usd)} per day for the course.`),
    `Estimated spend: ${money(s.offering_month_usd)} this month, ${money(s.offering_day_usd)} today. `
      + 'These are estimates from token counts; your Google billing page is the record.',
  ];
}

/** Which key the cards show as chosen: 'department' or 'course'. Before migration 100 the answer is always 'course'. */
export const keySource = (s) => (s && s.department && s.key_source === 'department' ? 'department' : 'course');

/** What the department key means for this class. Limits are set by an administrator, so they are text, not boxes. */
export function departmentLines(d) {
  if (!d) return [];
  return [
    d.in_use && !d.ready
      ? 'The department has no AI key right now, so the tutor does not work. Tell a site administrator, or choose this course\'s own key.'
      : d.in_use ? 'The department pays for this course\'s tutor. You do not need a key.'
        : 'The department can pay for this course\'s tutor.',
    `Limits per calendar month (UTC): ${money(d.person_month_cap_usd)} per person, ${money(d.offering_month_cap_usd)} for the course`
      + (d.offering_day_cap_usd == null ? '.' : `, and ${money(d.offering_day_cap_usd)} per day for the course.`)
      + ' A site administrator sets them.',
    `Estimated spend on the department key: ${money(d.offering_month_usd)} this month, ${money(d.offering_day_usd)} today.`,
  ];
}

/** The two cards, for a class on the department's list. `shown` is the card the page shows as picked. */
export function sourceCardsHtml(s, shown, manage) {
  const d = s.department;
  if (!d) return '';
  const deptOff = !d.ready && !d.in_use;
  const card = (src, title, body, off) => `
      <button type="button" class="choice-card${shown === src ? ' selected' : ''}${off ? ' is-off' : ''}" data-key-source="${src}"
        aria-pressed="${shown === src}"${off || !manage ? ' disabled' : ''}>
        <span class="choice-title">${title}</span><span class="choice-body">${body}</span></button>`;
  return `<div class="choice-grid" id="key-source" style="margin:12px 0 4px">
      ${card('department', 'Department key', deptOff ? 'The department has no AI key yet.' : 'The department pays, up to the limits it set.', deptOff)}
      ${card('course', 'This course\'s own key', 'This course pays, with a key you enter here.', false)}
    </div>`;
}

export function ruleLines(rule) {
  if (!rule) {
    return ['No tutor grading rule is set. A tutor report is graded on the one effort level: 3 to 5 earns the '
      + 'assignment, 1 or 2 earns one point, 0 earns nothing.'];
  }
  const n = (v) => Number(v);
  return [
    `Reading: ${n(rule.reading_points)} pt when the reading level is ${rule.reading_floor} or more, else 0.`,
    `Conversation: ${n(rule.interaction_points)} pt when the conversation level is ${rule.interaction_floor} or more, else 0.`,
    `A tutor assignment is worth ${n(rule.reading_points) + n(rule.interaction_points)} pt in all.`,
  ];
}

export async function renderAiKeyPanel(panel, { db, offeringId, esc, show = null }) {
  panel.innerHTML = `<div class="center-load"><span class="spinner"></span><span>Loading…</span></div>`;
  const { data: s, error } = await db.rpc('course_ai_key_status', { p_offering: offeringId });
  if (error) {
    panel.innerHTML = `<div class="alert alert-error">${esc(errorText(error))}</div>`;
    return;
  }
  const manage = !!s.may_manage;
  // `show` is the card a director just opened to enter a key, before anything is saved. The class changes only on Save.
  const current = keySource(s), shown = show || current, own = shown === 'course';
  panel.innerHTML = `
    <div class="card" id="aikey-card">
      <div class="card-title">Course AI key</div>
      ${s.department ? `<div class="card-meta" style="margin-bottom:0">Choose which key pays for this course's tutor. Cadets and staff need no key of
        their own.</div>${sourceCardsHtml(s, shown, manage)}` : ''}
      ${own ? `<div class="card-meta">One paid Gemini API key for this course offering. Cadets and staff of this course use it
        through the course-key tutor pages, so they need no key of their own. The key is stored encrypted on the server.
        Nobody can read it back, including you: this box only sets, replaces or removes it.</div>` : ''}
      <div id="aikey-status" style="margin-top:10px">${(own ? statusLines(s) : departmentLines(s.department)).map((l) => `<div>${esc(l)}</div>`).join('')}</div>
      ${own && current === 'department' ? '<div class="card-meta" id="aikey-pending" style="margin:10px 0 0">This course stays on the department key until you save a key here.</div>' : ''}
      ${manage && own ? `
      <div style="margin-top:14px">
        <label for="aikey-input" class="field-label">${s.present ? 'Replace the key' : 'Paste the key'}</label>
        <div class="row wrap" style="gap:10px;align-items:center">
          <!-- type="text", not "password": a browser's password manager fills every password box with a saved
               login and ignores autocomplete="off" there, so the box arrived full of stars. The dots come from
               -webkit-text-security instead (where a browser lacks it, the key shows while pasted, then is cleared).
               The data-*-ignore attributes ask the common password-manager extensions to leave it alone. -->
          <input id="aikey-input" type="text" name="course-ai-key" autocomplete="off" autocapitalize="off"
            spellcheck="false" data-lpignore="true" data-1p-ignore data-bwignore data-form-type="other"
            style="min-width:320px;-webkit-text-security:disc" placeholder="Paste the API key here">
          <button class="btn btn-primary" id="aikey-save">Save key</button>
          ${s.present ? '<button class="btn btn-secondary" id="aikey-remove">Remove key</button>' : ''}
        </div>
      </div>
      ${s.present ? `
      <div style="margin-top:16px">
        <div class="field-label">Monthly caps (US dollars, estimated)</div>
        <div class="row wrap" style="gap:10px;align-items:center">
          <label>Per person <input id="cap-person" type="number" min="0" step="0.5" style="width:90px" value="${esc(s.person_month_cap_usd)}"></label>
          <label>Course, per month <input id="cap-month" type="number" min="0" step="1" style="width:90px" value="${esc(s.offering_month_cap_usd)}"></label>
          <label>Course, per day <input id="cap-day" type="number" min="0" step="0.5" style="width:90px" value="${esc(s.offering_day_cap_usd ?? '')}" placeholder="none"></label>
          <button class="btn btn-secondary" id="cap-save">Save caps</button>
        </div>
      </div>` : ''}` : manage ? '' : `<div class="card-meta" style="margin-top:10px">Only a director of this course can change the key.</div>`}
      <div id="aikey-msg" style="margin-top:10px;font-size:0.9em"></div>
    </div>
    <div class="card" id="grading-card" style="margin-top:16px">
      <div class="card-title">Tutor grading</div>
      <div class="card-meta">For the server-held tutor pages only. The tutor reports two levels from 0 to 5: how well the
        cadet worked with the reading, and how well they worked in the conversation. Each part earns its points when
        its level reaches its floor, and nothing below it. This applies to the whole class. Grades already given do not
        change.</div>
      <div id="grading-status" style="margin-top:10px">${ruleLines(s.tutor_rule).map((l) => `<div>${esc(l)}</div>`).join('')}</div>
      ${manage ? (() => {
        const r = s.tutor_rule || DEFAULT_RULE;
        return `
      <div class="row wrap" style="gap:10px;align-items:center;margin-top:12px">
        <label>Reading points <input id="g-rp" type="number" min="0" max="100" step="0.5" style="width:80px" value="${esc(Number(r.reading_points))}"></label>
        <label>Reading floor <input id="g-rf" type="number" min="0" max="5" step="1" style="width:60px" value="${esc(r.reading_floor)}"></label>
        <label>Conversation points <input id="g-ip" type="number" min="0" max="100" step="0.5" style="width:80px" value="${esc(Number(r.interaction_points))}"></label>
        <label>Conversation floor <input id="g-if" type="number" min="0" max="5" step="1" style="width:60px" value="${esc(r.interaction_floor)}"></label>
        <button class="btn btn-secondary" id="g-save">Save grading</button>
        ${s.tutor_rule ? '<button class="btn btn-secondary" id="g-clear">Clear</button>' : ''}
      </div>
      ${s.tutor_rule ? '' : '<div class="card-meta" style="margin-top:6px">The boxes show the course defaults. Nothing is set for this class until you press Save grading.</div>'}`;
      })() : ''}
      <div id="grading-msg" style="margin-top:10px;font-size:0.9em"></div>
    </div>`;

  const msg = (t, bad) => {
    const el = panel.querySelector('#aikey-msg');
    el.textContent = t;
    el.style.color = bad ? 'var(--danger, #d1242f)' : '';
  };
  const again = (opts = {}) => renderAiKeyPanel(panel, { db, offeringId, esc, ...opts });

  panel.querySelectorAll('[data-key-source]').forEach((b) => b.addEventListener('click', async () => {
    const to = b.dataset.keySource;
    if (to === shown) return;
    // No own key yet: open the box first. Nothing changes until a key is saved there.
    if (to === current || (to === 'course' && !s.present)) { await again({ show: to }); return; }
    msg('Saving…');
    const { error: e } = await db.rpc('set_course_ai_key_source', { p_offering: offeringId, p_source: to });
    if (e) { msg(errorText(e), true); return; }
    await again();
    panel.querySelector('#aikey-msg').textContent = to === 'department' ? 'Saved. The department key pays now.' : 'Saved. This course\'s own key pays now.';
  }));

  panel.querySelector('#aikey-save')?.addEventListener('click', async () => {
    const input = panel.querySelector('#aikey-input');
    const key = input.value.trim();
    if (!key) { msg('Paste a key first.', true); return; }
    msg('Saving…');
    const { error: e } = await db.rpc('set_course_ai_key', { p_offering: offeringId, p_key: key });
    input.value = '';                      // the key leaves the page whatever happened
    if (e) { msg(errorText(e), true); return; }
    await again();
    panel.querySelector('#aikey-msg').textContent = 'Saved. Only the last 4 characters are shown.';
  });
  panel.querySelector('#aikey-remove')?.addEventListener('click', async () => {
    if (!window.confirm(current === 'department'
      ? 'Remove the course AI key? The department key still pays, so the tutor keeps working.'
      : 'Remove the course AI key? The course-key tutor pages stop working for this course until a key is set again.')) return;
    const { error: e } = await db.rpc('remove_course_ai_key', { p_offering: offeringId });
    if (e) { msg(errorText(e), true); return; }
    await again();
  });
  panel.querySelector('#cap-save')?.addEventListener('click', async () => {
    const num = (id) => { const v = panel.querySelector(id).value.trim(); return v === '' ? null : Number(v); };
    const p = num('#cap-person'), m = num('#cap-month'), d = num('#cap-day');
    if (p == null || m == null || [p, m, d].some((v) => v != null && !(v >= 0))) {
      msg('Enter amounts of 0 or more. Leave "per day" empty for no daily cap.', true);
      return;
    }
    const { error: e } = await db.rpc('set_course_ai_caps',
      { p_offering: offeringId, p_person_month: p, p_offering_month: m, p_offering_day: d });
    if (e) { msg(errorText(e), true); return; }
    await again();
    panel.querySelector('#aikey-msg').textContent = 'Caps saved.';
  });

  const gmsg = (text, bad) => {
    const el = panel.querySelector('#grading-msg');
    el.textContent = text;
    el.style.color = bad ? 'var(--danger, #d1242f)' : '';
  };
  const saveRule = async (values) => {
    const { data: r, error: e } = await db.rpc('set_tutor_grading', { p_offering: offeringId, ...values });
    if (e) { gmsg(errorText(e), true); return; }
    await again();
    const set = (r && r.points_possible_set) || [], left = (r && r.left_alone_has_grades) || [];
    panel.querySelector('#grading-msg').textContent = 'Saved.'
      + (set.length ? ` ${set.length} tutor assignment(s) now worth the new total.` : '')
      + (left.length ? ` ${left.length} tutor assignment(s) already have grades, so their total was left as it was.` : '');
  };
  panel.querySelector('#g-save')?.addEventListener('click', () => {
    const v = (id) => { const x = panel.querySelector(id).value.trim(); return x === '' ? NaN : Number(x); };
    const rp = v('#g-rp'), rf = v('#g-rf'), ip = v('#g-ip'), iff = v('#g-if');
    if (![rp, ip].every((x) => x >= 0 && x <= 100) || ![rf, iff].every((x) => Number.isInteger(x) && x >= 0 && x <= 5)
        || rp + ip <= 0) {
      gmsg('Points are 0 to 100 (not both 0). Floors are whole numbers from 0 to 5.', true);
      return;
    }
    saveRule({ p_reading_points: rp, p_reading_floor: rf, p_interaction_points: ip, p_interaction_floor: iff });
  });
  panel.querySelector('#g-clear')?.addEventListener('click', () => {
    if (!window.confirm('Clear the tutor grading rule? New tutor reports then use the one effort level.')) return;
    saveRule({ p_reading_points: null, p_reading_floor: null, p_interaction_points: null, p_interaction_floor: null });
  });
}
