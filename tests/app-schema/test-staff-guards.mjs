// test-staff-guards.mjs — who may remove or reset a staff member, read from the source.
//
// The enforcing copies are the edge functions, which need a live project to run. These checks are
// static on purpose: they fail when an edit quietly drops a guard, and they need no network.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { check, section, summary, REPO } from './harness.mjs';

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

section('Add staff - "Only make the login" adds the person to no course');
const body = fa.slice(fa.indexOf('export function staffCreateBody'), fa.indexOf('export function staffCreateBody') + 900);
check('a normal create still sends the current offering',
  /if \(!loginOnly\) return \{ name, email, role, course_offering_id: ctx\.currentOffering \};/.test(body));
check('a login-only create sends no course_offering_id',
  /\n  return \{ name, email, role: role === 'system_admin' \? 'system_admin' : 'instructor' \};\n\}/.test(body.replace(/\r\n/g, '\n')));
check('a login-only director is refused in the page, not silently changed', /if \(role === 'director'\) \{\s*throw new Error/.test(body));
check('a login-only create sends instructor unless system admin was picked',
  body.includes("role: role === 'system_admin' ? 'system_admin' : 'instructor'"));
check('addStaff builds its body with staffCreateBody', /invoke\('create-instructor', \{ body: staffCreateBody\(ctx, \{ name, email, role, loginOnly \}\) \}\)/.test(fa));
check('the dialog offers the box only inside the admin-only new-account section',
  admin.indexOf('id="ax-login-only"') > admin.indexOf('id="ax-new"') && admin.indexOf('id="ax-login-only"') < admin.indexOf('Only a site administrator can make one.'));
check('the dialog passes the box to addStaff', /A\.addStaff\(ctx, \{ name, email, role, loginOnly \}\)/.test(admin));
check('create-instructor still needs an offering only for a director',
  ci.includes('if (role === "director" && !courseOfferingId)') && ci.includes('if (role !== "system_admin" && courseOfferingId) {'));

process.exit(summary() ? 0 : 1);
