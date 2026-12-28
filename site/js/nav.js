// nav.js — renders the shared top navigation bar for every authenticated page.
//
// renderNav(ctx, { active, onCourseChange, mount }) injects the bar into `mount`
// (default: <header id="topnav">). Links are role-appropriate; faculty get a course
// switcher (when they have >1 course) that calls ctx.setCurrentCourse + onCourseChange.
//
// Help lives in the user dropdown rather than the main nav: it is a reference surface, not a
// place work happens, and the nav bar is reserved for the latter. `help.html` is a bare filename
// for the same reason the role links are — both student/ and faculty/ have one, and each shows
// the topics that role may see (js/help.js). System joined it there on 2026-07-30 — the dropdown's
// contents are USER_MENU_LINKS, which says why for each.

import { iconHTML, initials, esc } from './util.js';
import { updateToggleButtons } from './theme.js';
import { mountRunBanners } from './run-banner.js';
import { mountFeedback } from './feedback.js';
import { mountTutorials } from './tutorials.js';

// All nav-rendering pages live one level deep (student/ , faculty/), so same-role links are
// bare filenames. The nav no longer links out to the legacy site at all (see FACULTY_LINKS).
// The legacyUrl() helper it used to need was deleted with those pages at the 2026-07-28
// promotion; nothing links to the legacy tree because the legacy tree is gone.
// Students navigate by ASSIGNMENT, not by modality. Listing "Assignments" and "Interactions"
// side by side showed a choice assignment twice — as two separate mandatory items — with nothing
// saying they were alternatives (STUDENT-LESSON-VIEW.md §1). assignments.html still exists as
// the written-preflight surface, reached from an assignment; it is titled "Written preflights"
// so it does not collide with the nav entry below, which is the assignment LIST (lessons.html).
// interactions.html was deleted 2026-07-20.
const STUDENT_LINKS = [
  // First, and the landing page: work due across every class the student is in. The per-course dashboard follows.
  { key: 'summary',   label: 'All classes', href: 'summary.html',   icon: 'class',       emoji: '🎓' },
  { key: 'dashboard', label: 'Dashboard', href: 'dashboard.html', icon: 'dashboard',   emoji: '🏠' },
  { key: 'lessons',   label: 'Assignments', href: 'lessons.html', icon: 'assignments', emoji: '📚' },
  { key: 'schedule',  label: 'Schedule',    href: 'schedule.html', icon: 'due-soon',   emoji: '🗓️' },
  { key: 'grades',    label: 'My grades',   href: 'grades.html',   icon: 'award',      emoji: '🏅' },
];
// Report (the lesson rollup) is intentionally absent: it is reached only via a link carrying its
// lesson key (?i=) — from an Interactions card or the dashboard's "Open full rollup →".
//
// GRADE IS ABSENT TOO, as of 2026-07-23 (P1.14), and this is the one removal that will look like a
// mistake. It is not. Grading is not a place you browse to, it is work that arrives: the dashboard's
// due-out row already carries "N · Review grades" and "N · Review AI grades" boxes that link
// straight here, and the Grade page's own queue now names the students waiting. A permanent nav
// entry beside them said "go and check whether you owe anything", which is the question those boxes
// answer without being asked. grade.html is unchanged and still reachable — from the due-out boxes,
// from the queue, from the gradebook, and by URL — it simply is not a destination on the bar.
//
// Lessons is not director-gated — instructors get a read-only view of published lessons
// (faculty-lessons.js filters to is_published; the page gates every authoring control on isDirector).
// Two links were removed on 2026-07-20:
//   Interactions — the page was deleted. A lesson is now an assignment offering, so a standalone
//     interaction cannot exist and the page's authoring half was unbuildable. Its read side lives
//     on in the lesson rollup (faculty/report.html, reached from the dashboard).
//   Admin — pointed at the legacy site/admin.html, which reads schema `public`. Now that the portal
//     writes to `app`, that page shows stale data and edits made there never reach students, so
//     linking to it from the portal was actively misleading.
// That gap (Export + staff management, which lived ONLY on legacy admin.html) is closed by the
// native faculty/admin.html — director-gated, reading `app`. PLAN-2026-07-16-ADMIN.md T1.1.
//
// System is a SEPARATE destination gated on is_global_admin, not on director. The split is a
// permission boundary, not tidiness: creating an offering means appointing its director, i.e.
// minting course-level authority, which a director must not be able to do for themselves.
// Exported for tests. Which pages the bar offers, and to whom, is a decision that has been quietly
// wrong before (Admin pointing at a legacy page reading the wrong schema), and it is the kind of
// thing nobody notices until a role that should not see a link does. String in, no DOM needed.
export const FACULTY_LINKS = [
  { key: 'dashboard',    label: 'Dashboard',    href: 'dashboard.html',         icon: 'dashboard',     emoji: '🏠' },
  // Ungated: an instructor sees their own sections, resolved from ctx.sectionIds and enforced by
  // RLS. It is not a director surface — "how is my section doing across the term" is the ordinary
  // question this answers.
  //
  // student.html is deliberately ABSENT from this list. It is a drill-down reached by clicking a
  // name, exactly as report.html is, and a nav entry for it would have nothing to point at.
  { key: 'gradebook',    label: 'Gradebook',    href: 'gradebook.html',         icon: 'progress',      emoji: '📊' },
  // NO Roster or Enrollment entry. Both were standalone pages for a few hours on 2026-07-23
  // (roadmap P1.9) and are now the **Students** tab of Course Admin — one page, one nav entry, and
  // the tab sits beside Staff and Export because "who is in this offering" and "who runs it" are
  // the same visit. Two nav entries for one job was the cost that made the split not worth it.
  // ONE entry for all assignments, as of 2026-11-09 (the course director's call). It is the newer page,
  // items.html, labelled "Assignments"; the older page lessons.html is no longer on the bar. It is not
  // gone: `site/faculty/lessons.html` is a frozen contract URL (CORE.md §6) that AI-generated prefill links
  // target, so the file stays and forwards, query string and hash unchanged, to items.html.
  // Ungated: an instructor opens it read-only (every control that writes is hidden there, and the database
  // refuses the write regardless).
  { key: 'items',        label: 'Assignments',       href: 'items.html',             icon: 'assignments',   emoji: '📚' },
  // Four entries came off the bar on 2026-11-09 to shorten it; each page still exists at its own URL.
  //   Grade assignments (entry.html) - a button on the Assignments page, visible to every staff role.
  //   Backlog (backlog.html)         - a section on the faculty dashboard, with a link to the full page.
  //   Reports (report.html)          - a "Recent reports" section on the faculty dashboard and a Report
  //                                    link on each Assignments row. Who may see a report is unchanged.
  //   Older assignments (lessons.html) - folded into Assignments, as above.
  // The pages keep their `active:` keys, which simply highlight nothing now.
  // NO Extensions entry. It was its own destination from 2026-07-22 until 2026-07-30, on the
  // argument that a recurring review should not be buried inside an administrative page. The
  // director's call reverses that: it is the **Extensions tab of Course Admin** now, beside
  // Students, Staff and Export. The argument was about being *found*, and a tab on the page a
  // director already opens to look at staffing is found; a fifth entry on the bar is the cost
  // P1.9 already established the bar cannot keep paying. `extensions.html` survives as a redirect
  // into that tab so nobody's bookmark breaks.
  { key: 'admin',        label: 'Admin',        href: 'admin.html',             icon: 'settings',      emoji: '⚙️', directorOnly: true },
  // Site admins only, matching the RLS on app.feedback (is_admin()). The nav entry is convenience,
  // not the boundary — a director who types the URL gets an empty list from the database.
  //
  // Feedback stays on the bar and System does not, though both are adminOnly — see USER_MENU_LINKS
  // for why they are opposite kinds of thing.
  { key: 'feedback',     label: 'Feedback',     href: 'feedback.html',          icon: 'info',          emoji: '💬', adminOnly: true },
];

/* ── The user menu's own destinations ─────────────────────────────────────────
 * Account and Help have always lived here. SYSTEM JOINED THEM 2026-07-30, off the bar.
 *
 * The bar states where the work of running a COURSE happens, and `system.html` is not that: it
 * administers the things courses are made OF — offerings, terms, people, raw tables — and it is
 * opened when something needs setting up or repairing, not while teaching. It is also the one
 * destination the course picker beside it does not apply to, because it reaches across every
 * course at once. Sitting on the bar it read as a peer of Gradebook and Assignments, which it is
 * not, and it read that way permanently for the handful of people who hold the flag.
 *
 * FEEDBACK STAYS ON THE BAR, though it carries the same `adminOnly` gate. It is the opposite kind
 * of thing: a queue that accumulates work and wants checking, which is what a bar entry is for.
 * The gate is the same; what the two pages ARE is not.
 *
 * Exported and pure for the same reason FACULTY_LINKS is — who sees which destination has been
 * quietly wrong before, and it is invisible from every other end of the app.
 */
export const USER_MENU_LINKS = [
  { key: 'account', label: 'Account', href: 'account.html', icon: 'user', emoji: '👤' },
  // Help also holds every tutorial: its Tutorials section is first on the page. A separate "Tutorials" entry pointed at
  // that same section (help.html#tutorials) and was removed on 2026-12-10 as a duplicate of this one.
  { key: 'help',    label: 'Help',    href: 'help.html',    icon: 'info', emoji: '❔' },
  /* Artifacts — the library of built interactive lessons and what went into each.
   *
   * IN THE MENU, NOT ON THE BAR, and that is this file's own argument rather than a new one: the
   * bar states where the work of running a COURSE happens, and P1.9 already established that it
   * cannot keep paying for a further entry — Roster, Enrollment and Extensions each came off it.
   * This is a reference surface opened when building or registering a lesson, not while teaching,
   * which is the same shape as System.
   *
   * `facultyOnly` but NOT `adminOnly`: Storage read is gated on app.is_staff(), because an
   * instructor teaching a section has a legitimate reason to see what their cadets are about to
   * work through. WRITING a review is director-only and enforced by the bucket policy, not here —
   * the page renders the decisions read-only for everybody else. The gate below is
   * discoverability; RLS is the boundary. */
  { key: 'artifacts', label: 'Artifacts', href: 'artifacts.html', icon: 'interactions', emoji: '🧪',
    facultyOnly: true },
  /* Tutor errors -- every failure a cadet actually saw in a backup (Gemini) lesson.
   *
   * `facultyOnly` but NOT `adminOnly`, which was asked for explicitly: instructors,
   * directors and admins all read it, and RLS (migration app/020) is what enforces that. An
   * instructor needs it precisely because the useful question is comparative -- is lesson 14
   * failing for everyone, or only for my section? -- and a per-section slice cannot answer it.
   *
   * It sits beside Artifacts rather than on the bar: like Artifacts it is a reference surface
   * opened when something has gone wrong, not while teaching. */
  { key: 'tutor-errors', label: 'Tutor errors', href: 'tutor-errors.html',
    icon: 'info', emoji: '⚠️', facultyOnly: true },
  /* Courses and terms -- create a course, a term or an offering, and copy one term's design into
   * the next. In the menu, not on the bar, for the reason Artifacts is: it is opened a few times a
   * term, not while teaching. Every faculty member since migration 091 (2026-12-04): anyone may set
   * up a course of their own and direct it. The page says what only a site administrator can do
   * (make a term), and the database holds the line. */
  { key: 'terms', label: 'Courses and terms', href: 'terms.html', icon: 'settings', emoji: '🗓️',
    facultyOnly: true },
  /* Add staff (2026-12-10, the course director): put colleagues into a course, and (site administrators) make a new
   * login, with or without a course. It opens the administration group, separated by a rule above it: that group is a
   * different tier from "your own account", and running the two together is how somebody lands on the raw table
   * browser looking for their password. `staffAdder`: a site administrator, or the director of any offering (not only
   * the current one); the gates are the staff_write policy and the create-instructor function. The course's own Staff
   * tab has a "+ Add staff" button that opens the same page with that course chosen. */
  { key: 'add-staff', label: 'Add staff', href: 'add-staff.html', icon: 'roster', emoji: '➕',
    facultyOnly: true, staffAdder: true, group: 'admin' },
  /* Department AI key (2026-12-18, the course director): the one key the department pays for, its monthly limit, and the
   * list of classes that may use it. Site administrators only; the gate is is_admin() in migration 100's functions. Beside
   * Add staff, because it also hands something out to a course; what a listed class does with it is its director's
   * choice, on Course Admin's AI key tab. */
  { key: 'department-ai-key', label: 'Department AI key', href: 'department-ai-key.html', icon: 'settings', emoji: '🔑',
    adminOnly: true, facultyOnly: true, group: 'admin' },
  { key: 'system',  label: 'System',  href: 'system.html',  icon: 'settings', emoji: '🛠️',
    adminOnly: true, facultyOnly: true, group: 'admin' },
  /* System health -- completion and what is currently broken, across every active course.
   *
   * `directorOnly`, not `adminOnly`: directors were added on the course director's call
   * 2026-08-27, having been admin-only for its first day. Plain instructors are still out.
   *
   * The gate here is doing real work, not just discoverability like the entries above. The
   * page makes claims about TOTALS ("no lesson is missing a fallback", "115 offerings"), and
   * RLS answers *what may you see* without ever saying which question it answered — CORE.md §3
   * records a published, confident, wrong count taken through a filtered session. A global
   * admin's reads are unfiltered, so for that caller the two questions have the same answer;
   * for a director they do not, and the page says so in a banner rather than quietly showing
   * a smaller number. Instructors would need every claim scoped to their sections first. */
  { key: 'health',  label: 'System health',  href: 'health.html',  icon: 'analytics', emoji: '📈',
    directorOnly: true, facultyOnly: true, group: 'admin' },
  /* "Test views" (`tests/index.html`, the design sandboxes and mockups) was here from 2026-08-01 and was removed on
   * 2026-12-10: it is not part of the app, and a menu entry for it was clutter for the people who use the app. The
   * page itself is unchanged; open it by its address, `tests/index.html` beside `site/`. */
];

/** What this caller may see in the dropdown. Same gate vocabulary as FACULTY_LINKS. */
export function userMenuLinks(ctx) {
  return USER_MENU_LINKS
    .filter(l => !l.facultyOnly || ctx?.role === 'faculty')
    .filter(l => !l.adminOnly || ctx?.instructorRow?.is_global_admin)
    .filter(l => !l.directorOnly || ctx?.isDirectorForCurrent?.())
    .filter(l => !l.staffAdder || ctx?.instructorRow?.is_global_admin
      || (ctx?.courses || []).some(c => c.role === 'director'));
}

/* ── Course-view picker ────────────────────────────────────────────────────────
 * Lives on the BRAND, as a dropdown hanging off the course name beside "PREP".
 *
 * It used to live in the user menu, on the reasoning that course is context rather than a
 * destination and the user menu is where context lives. That reasoning still holds — what it
 * missed is that the course name was ALREADY printed beside the wordmark on every page, so the
 * label and the control that changes it sat at opposite ends of the nav bar. Making the label
 * itself the control is the shorter path to the same idea: the thing you read is the thing you
 * click. (The dashboard briefly grew its own inline switcher for the same discoverability
 * reason; that one is gone now — see faculty-dashboard.js.)
 *
 * It replaced the older `.course-switch` pill row, which the term axis made untenable: a flat
 * row of pills cannot express one course offered across several semesters, and it only appeared
 * at all when someone held more than one course.
 *
 * Offered to ANY role with more than one offering — a student enrolled in two courses
 * needs this for the same reason a system administrator does. It grants no access:
 * the list is whatever RLS already allowed auth.js to resolve, so switching can only
 * ever reach a course the caller could already read.
 *
 * Exported and pure (string in, string out) so it can be unit-tested without a DOM.
 */

/** The option rows themselves — term subheadings + one `.course-opt` per offering. '' for <2. */
export function courseOptionsHTML(ctx) {
  const courses = ctx.courses || [];
  if (courses.length < 2) return '';                    // nothing to switch between

  const spansTerms = new Set(courses.map(c => c.termCode)).size > 1;
  const roleWord = (c) => ctx.instructorRow?.is_global_admin
    ? 'Admin' : c.role ? c.role[0].toUpperCase() + c.role.slice(1) : '';

  // Group by term. auth.js already sorted newest term first, so insertion order is right.
  const byTerm = new Map();
  courses.forEach(c => {
    const key = c.termLabel || c.termCode || '';
    if (!byTerm.has(key)) byTerm.set(key, []);
    byTerm.get(key).push(c);
  });

  const option = (c) => {
    const active = c.offeringId === ctx.currentOffering;
    // When the term is already a heading above, repeating it on every row is noise.
    const sub = [spansTerms ? null : c.termLabel, roleWord(c), c.past ? 'Past term' : null, c.isActive === false ? 'Inactive' : null].filter(Boolean).join(' · ');
    return `
      <button class="menu-item course-opt${active ? ' active' : ''}" role="menuitemradio"
              aria-checked="${active}" data-course="${esc(c.offeringId)}">
        <span class="co-check" aria-hidden="true">${active ? '✓' : ''}</span>
        <span class="co-body">
          <span class="co-title">${esc(c.courseTitle || c.courseCode)}</span>
          ${sub ? `<span class="co-sub">${esc(sub)}</span>` : ''}
        </span>
      </button>`;
  };

  return [...byTerm.entries()].map(([term, list]) =>
    (spansTerms && term ? `<div class="menu-subhead">${esc(term)}</div>` : '') +
    list.map(option).join('')).join('');
}

/**
 * The brand-mounted picker: the course name beside "PREP", as a button with a dropdown.
 *
 * With a single course it degrades to the plain `.brand-sub` label it has always been — a
 * dropdown holding one option is a label pretending to be a control, and the caret would
 * promise a choice that does not exist.
 */
function brandCourseHTML(ctx, courseTitle) {
  if (!courseTitle) return '';
  const opts = courseOptionsHTML(ctx);
  if (!opts) return `<span class="brand-sub" title="${esc(courseTitle)}">${esc(courseTitle)}</span>`;
  return `
    <span class="course-menu">
      <button class="brand-sub course-btn" data-course-toggle aria-haspopup="true"
              aria-expanded="false" aria-controls="course-menu-pop"
              title="Switch course (now ${esc(courseTitle)})">
        <span class="cb-name">${esc(courseTitle)}</span><span class="cb-caret" aria-hidden="true">▾</span>
      </button>
      <div class="menu-pop course-pop" id="course-menu-pop" role="menu">
        <div class="menu-label">Course view</div>
        <div class="menu-scroll">${opts}</div>
      </div>
    </span>`;
}

/** The destinations the bar offers this caller. Role is read for the CHOSEN course, never "anywhere". */
export function visibleNavLinks(ctx) {
  return (ctx.role === 'faculty' ? FACULTY_LINKS : STUDENT_LINKS)
    .filter(l => !l.directorOnly || ctx.isDirectorForCurrent?.())
    // adminOnly is the global flag, NOT a director of the current course.
    .filter(l => !l.adminOnly || ctx.instructorRow?.is_global_admin);
}

/** The role word shown beside the name, for the chosen course. */
export function navRoleLabel(ctx) {
  return ctx.role === 'faculty'
    ? (ctx.instructorRow?.is_global_admin ? 'Global admin'
        : ctx.isDirectorForCurrent?.() ? 'Director' : 'Instructor')
    : 'Student';
}

export function renderNav(ctx, opts = {}) {
  const { active = '', onCourseChange } = opts;
  const mount = opts.mount || document.getElementById('topnav') || (() => {
    const h = document.createElement('header'); h.id = 'topnav';
    document.body.insertBefore(h, document.body.firstChild); return h;
  })();

  const links = visibleNavLinks(ctx);
  const name = ctx.studentRow?.name || ctx.instructorRow?.name || 'Account';
  const roleLabel = navRoleLabel(ctx);
  const courseTitle = ctx.currentOffering ? ctx.courseTitleOf(ctx.currentOffering) : '';

  // Only disambiguate by term when the caller actually spans more than one. Showing
  // "Physics 215 · Fall 2026" to everyone in a single-term deployment is noise.
  const spansTerms = new Set(ctx.courses.map(c => c.termCode)).size > 1;

  const linksHTML = links.map(l => `
    <a class="nav-link${l.key === active ? ' active' : ''}${l.external ? ' external' : ''}"
       href="${esc(l.href)}"${l.external ? ' target="_blank" rel="noopener"' : ''}>
      <span>${esc(l.label)}</span>
    </a>`).join('');

  // A long link row collapses into the menu button at a wider screen than a short one: eight links do not
  // fit beside the brand and the account controls below about 1500px, and the controls are what slid off.
  mount.className = 'topnav' + (links.length >= 8 ? ' nav-many' : links.length >= 6 ? ' nav-some' : '');
  mount.innerHTML = `
    <div class="topnav-inner">
      <div class="nav-left">
        <a class="brand" href="${ctx?.role === 'student' ? 'summary.html' : 'dashboard.html'}"
           title="PREP — Pre-lesson Readiness Engagement Platform · iPREP — interactive PREP, the lesson interactions">
          <span class="brand-mark">${iconHTML('atom', '⚛️', 'ic')}</span>
          <span>PREP<span class="brand-alt"><span class="brand-slash">/</span>iPREP</span><span
            class="brand-lw">Portal</span></span>
        </a>
        ${brandCourseHTML(ctx, courseTitle)}
        <button class="nav-burger" aria-label="Menu" data-burger>${iconHTML('menu', '☰', 'ic')}</button>
      </div>
      <nav class="nav-links" id="nav-links">${linksHTML}</nav>
      <div class="nav-right">
        <button class="theme-toggle" data-theme-toggle><span data-theme-icon>🌙</span></button>
        <div class="user-menu">
          <button class="user-chip" data-user-toggle>
            <span class="avatar">${esc(initials(name))}</span>
            <span class="nm">${esc(name)}</span><span class="caret">▾</span>
          </button>
          <div class="menu-pop" id="user-menu-pop">
            <div class="menu-head">
              <span class="mh-ic">${iconHTML('user', '👤', 'ic')}</span>
              <div><div class="nm">${esc(name)}</div>
                <div class="rl">${esc(roleLabel)}${courseTitle ? ' · ' + esc(courseTitle) : ''}${
                  spansTerms && ctx.currentTermLabel ? ' · ' + esc(ctx.currentTermLabel) : ''}</div></div>
            </div>
            <div class="menu-sep"></div>
            ${userMenuLinks(ctx).map((l, i, all) => `${l.group && l.group !== all[i - 1]?.group ? '<div class="menu-sep"></div>' : ''}
            <a class="menu-item" href="${esc(l.href)}"${l.external ? ' target="_blank" rel="noopener"' : ''}>
              ${iconHTML(l.icon, l.emoji, 'ic')}<span>${esc(l.label)}${l.external ? ' ↗' : ''}</span>
            </a>`).join('')}
            <div class="menu-sep"></div>
            <button class="menu-item danger" data-signout>
              ${iconHTML('signout', '🚪', 'ic')}<span>Sign out</span>
            </button>
          </div>
        </div>
      </div>
    </div>`;

  wireNav(ctx, mount, onCourseChange);
  updateToggleButtons();
  renderFooter();

  // Keep a copy of this bar for nav-shell.js, which paints it on the next page before the sign-in check is done, so
  // the bar does not blink out between pages. This tab only; sign-out removes it. See nav-shell.js.
  mount.removeAttribute('data-shell');
  if (mount.id === 'topnav') {
    try {
      const parts = location.pathname.split('/');
      sessionStorage.setItem('cp.navshell', JSON.stringify({ dir: parts[parts.length - 2], cls: mount.className, html: mount.innerHTML }));
    } catch (_) { /* storage full or blocked: the next page only blinks, as before */ }
  }

  // Status of the unattended analysis runs, for directors and admins. Deliberately NOT awaited:
  // renderNav is synchronous and every page depends on it, so a slow or failing query must not
  // hold up the chrome. The strip appears a beat later or not at all.
  mountRunBanners(ctx);

  // The floating feedback box, on every signed-in page. Idempotent and un-awaited for the same
  // reason as the banners: it must never hold up the chrome, and it appends its own fixed element
  // to <body> rather than living in the nav.
  mountFeedback(ctx);

  // The tutorial guide: resumes one that is running, or starts the single automatic tour that applies to this page.
  // Un-awaited and idempotent, for the same reasons as the two above; it appends its own fixed element to <body>.
  mountTutorials(ctx);
}

/* ── Legacy Actions ────────────────────────────────────────────────────────────
 * A floating, collapsible panel for surfaces that still work but are on their way out.
 *
 * WHY IT EXISTS RATHER THAN A NAV LINK
 *   The nav bar states where work happens. A page that is being retired does not belong
 *   there — listing it says "this is a normal part of the job" of something we intend to
 *   delete. Demoting these to a labelled, director-only panel keeps them reachable while
 *   being honest that they are legacy.
 *
 * DIRECTOR AND ABOVE ONLY. This is a presentation gate, not a security boundary — the
 * pages themselves are RLS-gated. It exists so instructors are not sent to surfaces whose
 * data or lifetime they should not have to reason about.
 *
 * @param {object} ctx
 * @param {Array<{href, label, note?, emoji?}>} items
 */
export function mountLegacyActions(ctx, items = []) {
  if (!ctx?.isDirectorForCurrent?.()) return;          // director / global admin only
  if (!items.length) return;
  if (document.getElementById('legacy-actions')) return;   // idempotent

  const LS_KEY = 'cp.legacyActions.open';
  let open = false;
  try { open = localStorage.getItem(LS_KEY) === '1'; } catch (_) {}

  const el = document.createElement('aside');
  el.id = 'legacy-actions';
  el.className = 'legacy-actions' + (open ? ' open' : '');
  el.setAttribute('aria-label', 'Legacy actions');
  el.innerHTML = `
    <button class="la-toggle" data-la-toggle aria-expanded="${open}" aria-controls="la-body">
      <span class="la-dot" aria-hidden="true"></span>
      <span class="la-title">Legacy Actions</span>
      <span class="la-caret" aria-hidden="true">▾</span>
    </button>
    <div class="la-body" id="la-body">
      <p class="la-note">Older views kept while their replacements are built.</p>
      ${items.map(i => `
        <a class="la-item" href="${esc(i.href)}"${i.external ? ' target="_blank" rel="noopener"' : ''}>
          <span class="la-ic" aria-hidden="true">${esc(i.emoji || '↗')}</span>
          <span class="la-body-text">
            <span class="la-label">${esc(i.label)}${i.external ? ' ↗' : ''}</span>
            ${i.note ? `<span class="la-sub">${esc(i.note)}</span>` : ''}
          </span>
        </a>`).join('')}
    </div>`;

  document.body.appendChild(el);

  const toggle = el.querySelector('[data-la-toggle]');
  toggle.addEventListener('click', () => {
    const nowOpen = !el.classList.contains('open');
    el.classList.toggle('open', nowOpen);
    toggle.setAttribute('aria-expanded', String(nowOpen));
    try { localStorage.setItem(LS_KEY, nowOpen ? '1' : '0'); } catch (_) {}
  });
}

/**
 * Site footer with the required Flaticon attribution. Idempotent — safe to call again.
 *
 * It also spells out both acronyms. The bar can only afford the marks themselves, so the footer
 * is where "PREP" and "iPREP" are actually DEFINED — once per page, for the instructor who has
 * never been told what the letters are. Keep the two expansions here if the wordmark changes
 * again; a bar that names something it never defines is the problem this pair was chosen to fix.
 */
export function renderFooter() {
  if (document.getElementById('site-footer')) return;
  const f = document.createElement('footer');
  f.id = 'site-footer';
  f.className = 'site-footer';
  f.innerHTML = `
    <div class="footer-inner">
      <span>PREP — <span class="fx">Pre-lesson Readiness Engagement Platform</span>
        · iPREP — <span class="fx">interactive PREP, the lesson interactions</span>
        · USAFA Physics</span>
      <span class="grow"></span>
      <span>Icons by
        <a href="https://www.flaticon.com/authors/freepik" target="_blank" rel="noopener">Freepik</a>
        on <a href="https://www.flaticon.com/" target="_blank" rel="noopener">Flaticon</a></span>
    </div>`;
  document.body.appendChild(f);
}

function wireNav(ctx, mount, onCourseChange) {
  // Mobile menu
  mount.querySelector('[data-burger]')?.addEventListener('click', () => {
    mount.querySelector('#nav-links')?.classList.toggle('open');
  });

  // User dropdown (toggle + outside-click close)
  const chip = mount.querySelector('[data-user-toggle]');
  const pop = mount.querySelector('#user-menu-pop');
  chip?.addEventListener('click', (e) => { e.stopPropagation(); pop?.classList.toggle('open'); });
  document.addEventListener('click', (e) => {
    if (pop && !pop.contains(e.target) && e.target !== chip) pop.classList.remove('open');
  });

  // Course dropdown on the brand. Same open/close contract as the user menu, and the two are
  // mutually exclusive — two panels open at once over a 64px bar is never what was meant.
  const cbtn = mount.querySelector('[data-course-toggle]');
  const cpop = mount.querySelector('#course-menu-pop');
  const closeCourse = () => {
    cpop?.classList.remove('open');
    cbtn?.setAttribute('aria-expanded', 'false');
  };
  cbtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    pop?.classList.remove('open');
    const open = !cpop.classList.contains('open');
    cpop.classList.toggle('open', open);
    cbtn.setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', (e) => {
    if (cpop && !cpop.contains(e.target) && !cbtn?.contains(e.target)) closeCourse();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeCourse(); });

  // Sign out
  mount.querySelector('[data-signout]')?.addEventListener('click', () => ctx.signOut());

  // Course switcher
  // Course-view picker. setCurrentOffering is async — it re-resolves the section scope for
  // the newly selected offering — so the page callback must WAIT for it, or the page reloads
  // its data against the previous offering's sections and silently shows the wrong course.
  mount.querySelectorAll('.course-opt').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();                       // don't let the outside-click handler close it yet
      const id = btn.dataset.course;
      if (id === ctx.currentOffering) { pop?.classList.remove('open'); closeCourse(); return; }

      btn.classList.add('busy');
      await ctx.setCurrentOffering(id);

      mount.querySelectorAll('.course-opt').forEach(p => {
        const on = p.dataset.course === id;
        p.classList.toggle('active', on);
        p.setAttribute('aria-checked', String(on));
        const tick = p.querySelector('.co-check');
        if (tick) tick.textContent = on ? '✓' : '';
      });
      btn.classList.remove('busy');

      // Keep the two places the course is named in step with the new selection.
      const sub = mount.querySelector('.cb-name') || mount.querySelector('.brand-sub');
      if (sub) sub.textContent = ctx.courseTitleOf(id);
      const rl = mount.querySelector('.menu-head .rl');
      if (rl) {
        const c = ctx.courses.find(x => x.offeringId === id);
        rl.textContent = [
          ctx.instructorRow?.is_global_admin ? 'Global admin'
            : ctx.isDirectorForCurrent?.() ? 'Director' : (ctx.role === 'faculty' ? 'Instructor' : 'Student'),
          ctx.courseTitleOf(id),
          c?.termLabel,
        ].filter(Boolean).join(' · ');
      }

      pop?.classList.remove('open');
      closeCourse();
      onCourseChange?.(id);
    });
  });
}
