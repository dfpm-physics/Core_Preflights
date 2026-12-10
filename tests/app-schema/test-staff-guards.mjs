// test-staff-guards.mjs — who may remove or reset a staff member, read from the source.
//
// The enforcing copies are the edge functions, which need a live project to run. These checks are
// static on purpose: they fail when an edit quietly drops a guard, and they need no network.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { check, eq, section, summary, installBrowser, REPO } from './harness.mjs';

const read = (rel) => readFileSync(resolve(REPO, rel), 'utf8').replace(/\r\n/g, '\n');

section('Staff tab — buttons match what the functions allow');
const admin = read('site/faculty/admin.html');
check('Reset password is enabled only when the row is not a system admin, or the viewer is one',
  /const canReset = !s\.sysadmin \|\| isAdmin\(\);/.test(admin));
check('the enabled Reset button is behind canReset', /\$\{canReset\s*\n\s*\? `<button[^`]*data-reset=/.test(admin));
check('Remove keeps its own rule (not yourself; a system admin only by a system admin)',
  /const canRemove = !isMe && \(!s\.sysadmin \|\| isAdmin\(\)\);/.test(admin));

section('remove-instructor — the target must be on the course, and a director must remain');
const rm = read('supabase/functions/remove-instructor/index.ts');
check('refuses a person who holds no row in the offering', rm.includes('That person is not on the staff of this course.'));
check('refuses a non-admin removing the only director',
  /targetDirects && !directorsLeft && !isGlobalAdmin/.test(rm) && rm.includes('the only director of this course'));
check("a system admin target skips both checks, so an admin can still clear another admin's flag from the Staff tab",
  /if \(courseOfferingId && !target\.is_global_admin\) \{/.test(rm));
check('the course check runs before the admin flag is cleared',
  rm.indexOf('That person is not on the staff of this course.') < rm.indexOf('.update({ is_global_admin: false })'));

section('create-instructor and provision-students — each login is recorded');
const ci = read('supabase/functions/create-instructor/index.ts');
const ps = read('supabase/functions/provision-students/index.ts');
check('create-instructor writes staff_login_created with the caller as actor',
  /event: "staff_login_created", actor: caller\.id/.test(ci));
check('provision-students writes student_login_created with the caller as actor',
  /event: "student_login_created", actor: caller\.id/.test(ps));
check('provision-students records only after the cadet row is linked',
  ps.indexOf('student_login_created') > ps.indexOf('.update({ auth_user_id: newUser.user.id })'));
const m93 = read('supabase/migrations/app/093_staff_guards.sql');
check('093 adds both events to the credential_events check',
  m93.includes("'staff_login_created', 'student_login_created'"));
const fa = read('site/js/faculty-admin.js');
check('adding a person to a section writes instructor for the retired grader role',
  /role: \(!role \|\| role === 'grader'\) \? 'instructor' : role,/.test(fa));
check('setStaffSections stops when its delete fails', /if \(del\.error\) return del;/.test(fa));

section('Add staff page - one page, reached from the user menu and from the course Staff tab');
// Run the real body builder. faculty-admin.js reads window.db only when a request is sent, so a bare stub is enough.
installBrowser({ pathname: '/site/faculty/add-staff.html' });
globalThis.window.db = {};
const A = await import('../../site/js/faculty-admin.js');
const throws = (f) => { try { f(); return false; } catch { return true; } };
const base = { name: 'Jane Doe', email: 'jane.doe@example.test' };
eq('an instructor for a course sends that course',
  A.staffCreateBody({ ...base, role: 'instructor', offeringId: 'off-1' }),
  { ...base, role: 'instructor', course_offering_id: 'off-1' });
eq('an instructor with no course sends no course_offering_id',
  A.staffCreateBody({ ...base, role: 'instructor', offeringId: '' }), { ...base, role: 'instructor' });
eq('a director for a course sends that course',
  A.staffCreateBody({ ...base, role: 'director', offeringId: 'off-1' }),
  { ...base, role: 'director', course_offering_id: 'off-1' });
check('a director with no course is refused in words, not changed', throws(() => A.staffCreateBody({ ...base, role: 'director' })));
eq('a system admin never sends a course, even if one was chosen',
  A.staffCreateBody({ ...base, role: 'system_admin', offeringId: 'off-1' }), { ...base, role: 'system_admin' });
check('no role is refused (the page has no default role)', throws(() => A.staffCreateBody({ ...base, role: '' })));
check('the retired grader role is refused', throws(() => A.staffCreateBody({ ...base, role: 'grader', offeringId: 'off-1' })));

const page = read('site/js/add-staff.js');
check('the page sends a new login through staffCreateBody and createStaffLogin',
  /A\.staffCreateBody\(\{ name, email, role, offeringId \}\)/.test(page) && /A\.createStaffLogin\(body\)/.test(page));
check('the page adds existing people with one write for the chosen course',
  /A\.addExistingStaffMany\(\{ currentOffering: state\.offering \}/.test(page));
check('the new-login part is drawn only for a site administrator', /\$\{isAdmin\(\) \? newLoginHTML\(\)/.test(page));
check('the course list holds only courses this person directs (every course for an admin)',
  /c => isAdmin\(\) \|\| c\.role === 'director'/.test(page));
check('the course Staff tab button opens the page with its course chosen',
  admin.includes('id="add-btn" href="add-staff.html?offering=${encodeURIComponent(ctx.currentOffering'));
check('the old Add staff dialog is gone from the Staff tab',
  !/id="ax-search"|id="ax-new"|id="ax-login-only"|A\.addStaff\(/.test(admin));
check('create-instructor still needs an offering only for a director',
  ci.includes('if (role === "director" && !courseOfferingId)') && ci.includes('if (role !== "system_admin" && courseOfferingId) {'));

process.exit(summary() ? 0 : 1);
