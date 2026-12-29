/* Add staff -- one page for putting staff into a course and for making a new staff login.
 *
 * WHY A PAGE (2026-12-10, the course director): adding staff used to be a dialog inside Admin -> Staff, which is the
 * page for ONE course. Making a login is not a course action, so the dialog mixed two kinds of job, and a box for
 * "make the login but add them to no course" inside a course's own page read as a contradiction. Now:
 *   - the user menu (under your name) opens this page, beside System and System health;
 *   - the course's Staff tab keeps a "+ Add staff" button, which brings you here with that course chosen
 *     (`?offering=<uuid>`), and the page links back.
 *
 * TWO PARTS, in the order of how often they are used and what a mistake costs:
 *   1. People who ALREADY have a PREP login, added to a course you direct. A second login for the same colleague would
 *      split their grading history across two identities, so this part comes first. Several at once, all one role;
 *      A.addExistingStaffMany writes them in one statement.
 *   2. A NEW login, site administrators only (create-instructor refuses anybody else, since 2026-12-04). The role is
 *      an explicit choice with no default. The course may be "No course yet": the login is made and no course row is
 *      written, and a director adds the person later with part 1. A director always directs a course, so that role
 *      needs one; a system admin needs none.
 *
 * Who sees the page: a site administrator, or anybody who directs at least one offering. That filter is a
 * convenience. The gates are the staff_write policy (part 1) and the create-instructor function (part 2).
 */
import { bootstrap } from './auth.js';
import { renderNav } from './nav.js';
import { initTheme } from './theme.js';
import { esc, runPage, lastFirst } from './util.js';
import * as A from './faculty-admin.js';

const ctx = await bootstrap({ require: 'faculty' });
runPage(ctx, init);

const $ = (id) => document.getElementById(id);
const isAdmin = () => !!ctx?.instructorRow?.is_global_admin;
/** Offerings this person may staff: every one for a site administrator, else the ones they direct. */
const directed = () => (ctx.courses || []).filter(c => isAdmin() || c.role === 'director');
const offeringLabel = (c) => [c.courseCode || 'Course', c.termLabel || c.termCode].filter(Boolean).join(' · ');
const ROLE_WORD = { instructor: 'Instructor', director: 'Director', system_admin: 'System admin' };

// The course the Staff tab sent us from. Only that page sets it, and only it gets a "Back" link.
let fromOffering = null;
try { fromOffering = new URLSearchParams(location.search).get('offering'); } catch { /* no address */ }

const state = { offering: null, pool: [], picked: [] };

function init() {
  initTheme();
  renderNav(ctx, { active: 'add-staff', onCourseChange: () => location.reload() });
  if (!isAdmin() && !directed().length) {
    $('main').innerHTML = head() + `<div class="empty-state"><div class="es-ic">🔒</div><h3>Not allowed</h3>
      <p>Only a site administrator or the director of a course can add staff.</p></div>`;
    return;
  }
  const offs = directed();
  state.offering = (offs.find(c => c.offeringId === fromOffering)
    || offs.find(c => c.offeringId === ctx.currentOffering) || offs[0] || {}).offeringId || null;
  render();
}

const head = () => `<div class="page-head"><h1>Add staff</h1>
  <div class="sub">Add colleagues to a course, or make a new PREP login.</div></div>`;

const courseOptions = (selected, { none = false } = {}) =>
  (none ? `<option value=""${selected ? '' : ' selected'}>No course yet</option>` : '')
  + directed().map(c => `<option value="${esc(c.offeringId)}"${c.offeringId === selected ? ' selected' : ''}>${
      esc(offeringLabel(c))}</option>`).join('');

function render() {
  const back = fromOffering && directed().some(c => c.offeringId === fromOffering)
    ? `<p style="margin-top:0"><a href="admin.html?tab=staff&amp;offering=${encodeURIComponent(fromOffering)}">← Back to the course's Staff tab</a></p>` : '';
  const offs = directed();
  $('main').innerHTML = head() + back + `
    ${offs.length ? `<section class="card" style="max-width:640px" id="as-existing">
      <div class="card-title">Add people who already have a PREP login</div>
      <div class="field"><label for="as-course">Course</label>
        <select id="as-course">${courseOptions(state.offering)}</select>
        <div class="field-hint">${isAdmin() ? 'Any course.' : 'Only courses you direct are listed.'}
          It grants nothing in any other course or term.</div></div>
      <div class="field"><label for="as-search">People</label>
        <input id="as-search" type="search" autocomplete="off" placeholder="Filter by name…">
        <div class="field-hint">Tick as many as you like. This never makes a second login, so their grades and
          history stay on the one they already have.</div>
        <div id="as-results" class="pick-list pick-multi"><div class="pick-empty">Loading…</div></div></div>
      <div id="as-picked" class="alert alert-info" style="display:none"></div>
      <div class="field"><label for="as-role">Role in this course</label>
        <select id="as-role">
          <option value="instructor">Instructor — grades their sections</option>
          <option value="director">Director — runs the whole course</option>
        </select></div>
      <div id="as-error" class="alert alert-error" style="display:none" role="alert"></div>
      <div id="as-status" class="alert alert-success" style="display:none" role="status"></div>
      <button type="button" class="btn btn-primary" id="as-add">Add to course</button>
    </section>` : ''}
    ${isAdmin() ? newLoginHTML() : `<p class="muted" style="max-width:640px">Somebody who has never used PREP needs a
      login first. Only a site administrator makes one; then add them above.</p>`}`;
  if (offs.length) wireExisting();
  if (isAdmin()) wireNewLogin();
}

/* ── Part 1: people who already have a login ─────────────────────────────── */

async function loadPool() {
  state.picked = [];
  paintPicked();
  const box = $('as-results');
  box.innerHTML = `<div class="pick-empty">Loading…</div>`;
  const asked = state.offering;
  const { staff, instructors } = await A.loadStaff({ currentOffering: asked });
  if (asked !== state.offering) return;   // the course changed while this list loaded; the newer load paints
  const held = new Set(staff.map(s => s.instructorId));
  state.pool = instructors.filter(i => !held.has(i.id))
    .sort((a, b) => lastFirst(a.name).localeCompare(lastFirst(b.name)));
  paintPool($('as-search').value);
}

const isPicked = (id) => state.picked.some(p => p.id === id);

function paintPool(q) {
  const t = String(q || '').trim().toLowerCase();
  const hits = (t ? state.pool.filter(p => p.name.toLowerCase().includes(t)) : state.pool).slice(0, 80);
  const box = $('as-results');
  box.innerHTML = hits.length
    ? hits.map(p => `<button type="button" class="pick-item${isPicked(p.id) ? ' picked' : ''}" role="checkbox"
         aria-checked="${isPicked(p.id)}" data-pick="${esc(p.id)}" data-name="${esc(p.name)}"><span class="pick-tick"
         aria-hidden="true">${isPicked(p.id) ? '✓' : ''}</span>${esc(lastFirst(p.name))}</button>`).join('')
    : `<div class="pick-empty">${t
        ? `Nobody with a login matches “${esc(q)}”.${isAdmin() ? ' If they have never used PREP, make a login below.' : ''}`
        : 'Everybody with a PREP login already works in this course.'}</div>`;
  box.querySelectorAll('[data-pick]').forEach(b => b.addEventListener('click', () => {
    const id = b.dataset.pick;
    state.picked = isPicked(id) ? state.picked.filter(p => p.id !== id) : [...state.picked, { id, name: b.dataset.name }];
    paintPicked();
    paintPool(q);
  }));
}

function paintPicked() {
  const note = $('as-picked');
  if (!note) return;
  if (!state.picked.length) { note.style.display = 'none'; note.innerHTML = ''; return; }
  const n = state.picked.length;
  note.style.display = '';
  note.innerHTML = `<div style="margin-bottom:6px">Adding <strong>${n}</strong> ${n === 1 ? 'person' : 'people'},
      all as the role chosen below.</div>
    <div class="row wrap" style="gap:6px">${state.picked.map(p => `<button type="button" class="chip-x"
      data-unpick="${esc(p.id)}" title="Remove ${esc(p.name)}">${esc(lastFirst(p.name))} <span aria-hidden="true">×</span></button>`).join('')}</div>`;
  note.querySelectorAll('[data-unpick]').forEach(b => b.addEventListener('click', () => {
    state.picked = state.picked.filter(p => p.id !== b.dataset.unpick);
    paintPicked();
    paintPool($('as-search').value);
  }));
}

function wireExisting() {
  $('as-course').addEventListener('change', (e) => { state.offering = e.target.value; hide('as-status'); loadPool(); });
  $('as-search').addEventListener('input', (e) => paintPool(e.target.value));
  $('as-add').addEventListener('click', addExisting);
  loadPool();
}

async function addExisting() {
  hide('as-error'); hide('as-status');
  if (!state.picked.length) return show('as-error', 'Tick at least one person in the list.');
  const role = $('as-role').value;
  const btn = $('as-add');
  btn.disabled = true;
  const { error } = await A.addExistingStaffMany({ currentOffering: state.offering }, state.picked.map(p => p.id), role);
  btn.disabled = false;
  if (error) return show('as-error', error.message);
  const names = state.picked.map(p => lastFirst(p.name)).sort();
  const off = directed().find(c => c.offeringId === state.offering);
  show('as-status', `✓ Added to ${off ? offeringLabel(off) : 'the course'} as ${ROLE_WORD[role]}: ${names.join(', ')}.`);
  $('as-search').value = '';
  await loadPool();
}

/* ── Part 2: a new login (site administrators only) ───────────────────────── */

function newLoginHTML() {
  return `<section class="card" style="max-width:640px;margin-top:18px" id="as-new">
    <div class="card-title">Make a new PREP login</div>
    <p class="muted" style="margin-top:0">For somebody who has never used PREP. Check the list above first: a second
      login for the same person splits their history.</p>
    <div class="field"><label for="nl-name">Full name</label>
      <input id="nl-name" type="text" autocomplete="off" placeholder="Jane Doe">
      <div class="field-hint">Their first password is made from it: the last word of the name + <code>1234</code>.</div></div>
    <div class="field"><label for="nl-email">Email</label>
      <input id="nl-email" type="email" autocomplete="off" placeholder="jane.doe@afacademy.af.edu">
      <div class="field-hint">Becomes their sign-in address.</div></div>
    <div class="field"><label for="nl-role">Role</label>
      <select id="nl-role">
        <option value="" selected disabled>Choose a role…</option>
        <option value="instructor">Instructor — grades their sections</option>
        <option value="director">Director — runs the whole course</option>
        <option value="system_admin">System admin — every course, every term</option>
      </select>
      <div class="field-hint">There is no default.</div></div>
    <div class="field" id="nl-course-field"><label for="nl-course">Course</label>
      <select id="nl-course">${courseOptions(fromOffering && directed().some(c => c.offeringId === fromOffering)
        ? fromOffering : '', { none: true })}</select>
      <div class="field-hint" id="nl-course-hint">Choose <em>No course yet</em> if you do not know where they will
        teach. They can sign in and set up a course of their own, and a director can add them later.</div></div>
    <div class="alert alert-info">They start on the default password and <strong>must change it</strong> before they
      can do anything in PREP. Tell them in person: PREP has no mail server.</div>
    <div id="nl-error" class="alert alert-error" style="display:none" role="alert"></div>
    <div id="nl-status" class="alert alert-success" style="display:none" role="status"></div>
    <button type="button" class="btn btn-primary" id="nl-go">Make the login</button>
  </section>`;
}

function syncNewLogin() {
  const role = $('nl-role').value;
  $('nl-course-field').style.display = role === 'system_admin' ? 'none' : '';
  const none = $('nl-course').querySelector('option[value=""]');
  none.disabled = role === 'director';
  if (role === 'director' && !$('nl-course').value) $('nl-course').selectedIndex = Math.min(1, $('nl-course').options.length - 1);
  $('nl-course-hint').innerHTML = role === 'director'
    ? 'A director always runs a course, so choose one.'
    : 'Choose <em>No course yet</em> if you do not know where they will teach. They can sign in and set up a course '
      + 'of their own, and a director can add them later.';
}

function wireNewLogin() {
  $('nl-role').addEventListener('change', () => { hide('nl-error'); syncNewLogin(); });
  $('nl-go').addEventListener('click', makeLogin);
}

async function makeLogin() {
  hide('nl-error'); hide('nl-status');
  const name = $('nl-name').value.trim();
  const email = $('nl-email').value.trim();
  const role = $('nl-role').value;
  const offeringId = role === 'system_admin' ? null : ($('nl-course').value || null);
  if (!name || !email) return show('nl-error', 'Enter a full name and an email.');
  if (!role) return show('nl-error', 'Choose a role.');
  let body;
  try { body = A.staffCreateBody({ name, email, role, offeringId }); }
  catch (e) { return show('nl-error', e.message); }
  const btn = $('nl-go');
  btn.disabled = true;
  const { data, error } = await A.createStaffLogin(body);
  btn.disabled = false;
  const msg = data?.error || error?.message;
  if (msg) return show('nl-error', msg);
  const off = directed().find(c => c.offeringId === offeringId);
  const where = role === 'system_admin' ? 'every course and term'
    : off ? offeringLabel(off) : 'no course yet — add them to one with the list above when you know where';
  show('nl-status', `✓ ${name}'s login is made, as ${ROLE_WORD[role]} for ${where}. Their first password is `
    + `${A.defaultStaffPassword(name)}, and they must change it when they first sign in.`);
  $('nl-name').value = ''; $('nl-email').value = '';
  // The new person is now in the list above for every course, so redraw it.
  if (state.offering) await loadPool();
}

function show(id, text) { const el = $(id); if (!el) return; el.textContent = text; el.style.display = ''; }
function hide(id) { const el = $(id); if (el) el.style.display = 'none'; }
