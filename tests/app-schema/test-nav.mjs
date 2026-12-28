// test-nav.mjs — the course-view picker, tested without a DOM.
//
// courseOptionsHTML() is exported as a pure function precisely so this is possible: the rest of
// renderNav() writes innerHTML and needs a browser, but the decision of WHAT to offer — who
// sees a picker at all, how terms are grouped, which row is marked current — is exactly the
// part worth testing, and it is all string in / string out.

import { existsSync, readdirSync } from 'node:fs';
import { check, eq, section, installBrowser } from './harness.mjs';

installBrowser({});   // nav.js imports util.js, which reads `location` at module load
const { courseOptionsHTML, FACULTY_LINKS, USER_MENU_LINKS, userMenuLinks } =
  await import('../../site/js/nav.js');

const OFF_215 = { offeringId: 'o-215-f26', courseId: 'c-215', courseCode: 'phys-215',
                  courseTitle: 'Physics 215', termCode: 'fall-2026', termLabel: 'Fall 2026', role: 'director' };
const OFF_110 = { offeringId: 'o-110-f26', courseId: 'c-110', courseCode: 'phys-110',
                  courseTitle: 'Physics 110', termCode: 'fall-2026', termLabel: 'Fall 2026', role: 'instructor' };
const OFF_215_S27 = { ...OFF_215, offeringId: 'o-215-s27', termCode: 'spring-2027',
                      termLabel: 'Spring 2027', role: 'instructor' };

const ctxOf = (courses, current, extra = {}) =>
  ({ courses, currentOffering: current, role: 'faculty', instructorRow: { name: 'X' }, ...extra });

/* ── The faculty bar itself (P1.9 · P1.14, 2026-07-23) ────────────────────────
 * Two decisions live here and each is invisible from the other end of the app:
 *
 *   Grade left the bar — the dashboard's due-out boxes and the Grade page's own queue are the
 *   route now, because grading is work that arrives rather than a place you browse to.
 *
 *   Roster and Enrollment are not on it either. They were briefly two standalone pages; both are
 *   now the Students tab of Course Admin. One job, one nav entry — re-adding either would put the
 *   clutter back, and re-adding one of them would resurrect a page that no longer exists.
 *
 * Both would be silently undone by a careless edit, and neither shows up as a broken test
 * anywhere else. */

section('faculty nav — what the bar offers, and to whom');

const keys = FACULTY_LINKS.map(l => l.key);
const linkFor = (k) => FACULTY_LINKS.find(l => l.key === k);

check('Grade is NOT a nav destination (P1.14)', !keys.includes('grade'));
check('neither is Roster — it is Course Admin > Students now (P1.9)', !keys.includes('roster'));
check('nor Enrollment — same tab, same reason', !keys.includes('enrollment'));
// Both left the bar on 2026-07-30 and each landed somewhere specific. Asserting only "not on the
// bar" would pass just as well if the destination had been dropped altogether, which is the
// mistake worth catching — so each of these is paired with a check that it still has a home.
check('nor Extensions — it is Course Admin > Extensions now', !keys.includes('extensions'));
check('nor System — it is in the user dropdown now', !keys.includes('system'));
check('Course Admin is, and is director-gated', linkFor('admin').directorOnly === true);
check('…pointing at the page that carries all four tabs', linkFor('admin').href === 'admin.html');

// 2026-11-09 (the course director's call): the bar is shorter. Grade assignments, Backlog, Reports and Older assignments
// came off it. Each page still exists and each has a way in, which is what the pairs below pin: a removal that left a
// page with no route would pass a "not on the bar" check just as well.
check('Grade assignments, Backlog, Reports and Older assignments are not on the bar',
      !['entry', 'backlog', 'report', 'lessons'].some(k => keys.includes(k)));
eq('the staff bar is Dashboard, Gradebook, Assignments, Admin, Feedback', keys, ['dashboard', 'gradebook', 'items', 'admin', 'feedback']);
eq('Assignments is items.html, for every staff member (an instructor reads it; the database refuses their writes)',
   [linkFor('items').label, linkFor('items').href, !!linkFor('items').directorOnly], ['Assignments', 'items.html', false]);
for (const page of ['entry.html', 'backlog.html', 'report.html', 'lessons.html'])
  check(`${page} still exists at its own address`, readdirSync(new URL('../../site/faculty/', import.meta.url)).includes(page));

// Every href must be a page that exists. This is the check that would have caught a nav entry
// left pointing at a deleted file — the failure mode of every page merge.
const PAGES = new Set(readdirSync(new URL('../../site/faculty/', import.meta.url)));
eq('every faculty nav link points at a page that exists',
   FACULTY_LINKS.filter(l => !l.external && !PAGES.has(l.href)).map(l => l.href), []);

// adminOnly is the GLOBAL flag, not "director of the current course". Conflating them would let a
// director inherit the system tier by switching course, which is the whole reason for the split.
eq('Feedback is the only adminOnly entry left on the bar',
   FACULTY_LINKS.filter(l => l.adminOnly).map(l => l.key).sort(), ['feedback']);
check('no link is both directorOnly and adminOnly',
      !FACULTY_LINKS.some(l => l.directorOnly && l.adminOnly));
eq('every link has a key, a label and an href',
   FACULTY_LINKS.filter(l => !l.key || !l.label || !l.href).map(l => l.key || '(none)'), []);
eq('link keys are unique', keys.length, new Set(keys).size);

/* ── The user dropdown (2026-07-30 · 2026-08-01) ──────────────────────────────
 * System moved off the bar and into here. The gate had to come with it: the whole point of
 * `adminOnly` is that it reads `is_global_admin` and NOT "director of the current course", and a
 * move is exactly the moment a gate gets dropped on the floor — the entry keeps rendering, for
 * everyone, and nothing else in the app notices.
 *
 * "Test views" joined it on 2026-08-01 under the same gate and was removed on 2026-12-10. It was the
 * one entry whose href left the app; the external-href checks below stay, so a future entry of that
 * kind is still resolved against the repo rather than waved through. */

section('user dropdown — who sees what in it');

const menuKeys = (ctx) => userMenuLinks(ctx).map(l => l.key);
const FACULTY = { role: 'faculty', instructorRow: { name: 'I' } };
const ADMIN   = { role: 'faculty', instructorRow: { name: 'A', is_global_admin: true },
                 isDirectorForCurrent: () => true };
const STUDENT = { role: 'student', studentRow: { name: 'S' } };

// Tutorials (a duplicate of Help: it pointed at Help's first section) and Test views (not part of the app) were
// removed on 2026-12-10.
// Add staff (2026-12-10) opens the administration group: a site administrator, or a director of any course.
eq('the dropdown holds Account, Help, Artifacts, Tutor errors, Courses and terms, Add staff, System and System health',
   USER_MENU_LINKS.map(l => l.key),
   ['account', 'help', 'artifacts', 'tutor-errors', 'terms', 'add-staff', 'department-ai-key', 'system', 'health']);
check('System carries the global-admin gate', USER_MENU_LINKS.find(l => l.key === 'system').adminOnly === true);
eq('a global admin sees Add staff, Department AI key, System and System health', menuKeys(ADMIN),
   ['account', 'help', 'artifacts', 'tutor-errors', 'terms', 'add-staff', 'department-ai-key', 'system', 'health']);
check('Department AI key carries the global-admin gate', USER_MENU_LINKS.find(l => l.key === 'department-ai-key').adminOnly === true);
const STAFF_ONLY = ['account', 'help', 'artifacts', 'tutor-errors', 'terms'];  // facultyOnly entries; Courses and terms since 091
eq('a plain instructor does NOT see System', menuKeys(FACULTY), STAFF_ONLY);
// A director is the case the split exists for: full authority over one course, none over the
// system tier. Switching course must never be a way to acquire it.
eq('nor does a DIRECTOR of the current course (who sees Add staff and System health)',
   menuKeys({ ...FACULTY, isDirectorForCurrent: () => true, courses: [{ offeringId: 'o1', role: 'director' }] }),
   [...STAFF_ONLY, 'add-staff', 'health']);
eq('a director of ANOTHER course sees Add staff, not System health',
   menuKeys({ ...FACULTY, isDirectorForCurrent: () => false,
     courses: [{ offeringId: 'o1', role: 'instructor' }, { offeringId: 'o2', role: 'director' }] }),
   [...STAFF_ONLY, 'add-staff']);
eq('an instructor of a course does not see Add staff',
   menuKeys({ ...FACULTY, courses: [{ offeringId: 'o1', role: 'instructor' }] }), STAFF_ONLY);
check('one rule goes above the administration group, and only above its first entry shown',
   USER_MENU_LINKS.filter(l => l.group === 'admin').map(l => l.key).join() === 'add-staff,department-ai-key,system,health');
eq('a student sees nothing faculty-only', menuKeys(STUDENT), ['account', 'help']);

// Same href check as the bar's, split by where the target lives. Both halves matter: a bare
// filename must exist beside the pages that render the nav, and the one relative path must
// resolve from those pages to something real in the repo.
eq('every in-app dropdown href points at a page that exists',
   USER_MENU_LINKS.filter(l => !l.external && !PAGES.has(l.href.split('#')[0])).map(l => l.href), []);   // a link may carry an #anchor
eq('…and the external one resolves from site/faculty/ to a real file',
   USER_MENU_LINKS.filter(l => l.external)
     .filter(l => !existsSync(new URL(`../../site/faculty/${l.href}`, import.meta.url)))
     .map(l => l.href), []);
check('an external dropdown entry is marked as such so it opens in a new tab',
      USER_MENU_LINKS.filter(l => l.href.includes('/')).every(l => l.external === true));
check('no key collides with a bar entry',
      !USER_MENU_LINKS.some(l => keys.includes(l.key)));

section('course-view picker — when it appears');

eq('no picker with a single offering (nothing to switch to)',
   courseOptionsHTML(ctxOf([OFF_215], 'o-215-f26')), '');
eq('no picker with no offerings at all',
   courseOptionsHTML(ctxOf([], null)), '');
check('picker appears with two offerings',
      courseOptionsHTML(ctxOf([OFF_215, OFF_110], 'o-215-f26')).includes('course-opt'));

section('current selection');

const two = courseOptionsHTML(ctxOf([OFF_215, OFF_110], 'o-215-f26'));
check('both offerings are listed', (two.match(/class="menu-item course-opt/g) || []).length === 2);
check('exactly one row is marked active', (two.match(/course-opt active/g) || []).length === 1);
check('the active row is the current offering',
      /course-opt active[\s\S]*?data-course="o-215-f26"/.test(two));
check('the active row is checked for assistive tech', two.includes('aria-checked="true"'));
check('the inactive row is not checked', two.includes('aria-checked="false"'));
check('each row carries its offering id for the click handler',
      two.includes('data-course="o-215-f26"') && two.includes('data-course="o-110-f26"'));

section('term grouping');

// One term: the term is per-row detail, not a heading — a heading would just repeat itself.
check('single term => no term subheadings', !two.includes('menu-subhead'));
check('single term => term shown on the row instead', two.includes('Fall 2026'));

// Two terms: the term becomes the grouping, and stops being repeated on every row.
const across = courseOptionsHTML(ctxOf([OFF_215, OFF_215_S27], 'o-215-f26'));
check('multiple terms => term subheadings appear', across.includes('menu-subhead'));
eq('one subheading per term', (across.match(/menu-subhead/g) || []).length, 2);
check('both terms are named', across.includes('Fall 2026') && across.includes('Spring 2027'));
check('the same course in two terms is two distinct rows',
      across.includes('data-course="o-215-f26"') && across.includes('data-course="o-215-s27"'));

section('role labelling');

check('a director sees their role on the row', two.includes('Director'));
check('an instructor sees theirs', two.includes('Instructor'));
// A global admin holds every offering; auth.js labels them all 'director', which would be
// misleading on the row. The picker says Admin instead.
const admin = courseOptionsHTML(ctxOf([OFF_215, OFF_110], 'o-215-f26',
                                   { instructorRow: { name: 'A', is_global_admin: true } }));
check('a global admin is labelled Admin, not Director',
      admin.includes('Admin') && !admin.includes('Director'));

section('escaping');

// Course titles are director-supplied text, so they reach this function untrusted.
const nasty = courseOptionsHTML(ctxOf(
  [{ ...OFF_215, courseTitle: '<img src=x onerror=alert(1)>' }, OFF_110], 'o-215-f26'));
check('a course title is HTML-escaped', !nasty.includes('<img src=x'));
check('…and the escaped form is present', nasty.includes('&lt;img'));

section('students switch too');

// A student enrolled in two courses needs this for the same reason faculty do.
const student = courseOptionsHTML({
  courses: [OFF_215, OFF_110], currentOffering: 'o-110-f26', role: 'student', studentRow: { name: 'S' },
});
check('a student with two enrollments gets a picker', student.includes('course-opt'));
check('…marking the right one', /course-opt active[\s\S]*?data-course="o-110-f26"/.test(student));

// An inactive offering (a term not yet started) is reachable and says so; an active one carries no tag.
const inactiveMenu = courseOptionsHTML({ courses: [OFF_215, { ...OFF_110, isActive: false }], currentOffering: 'o-215-f26' });
check('an inactive offering is in the picker and marked Inactive', /data-course="o-110-f26"[\s\S]*?Inactive/.test(inactiveMenu));
check('an offering with no flag, or an active one, is not marked', !courseOptionsHTML({ courses: [OFF_215, OFF_110], currentOffering: 'o-215-f26' }).includes('Inactive'));
