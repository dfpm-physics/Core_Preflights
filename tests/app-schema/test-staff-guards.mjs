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

process.exit(summary() ? 0 : 1);
