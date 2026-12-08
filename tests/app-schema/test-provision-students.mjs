// test-provision-students.mjs — static checks on supabase/functions/provision-students.
// The function runs on Deno and talks to Supabase, so it cannot run here. These checks read its source
// and pin the rules that matter: an address that already has a login is linked only when that is safe,
// a password is never changed, and every failure comes back as { student_id, reason } with no name.

import { readFileSync } from 'node:fs';
import { check, section, summary } from './harness.mjs';

const src = readFileSync(new URL('../../supabase/functions/provision-students/index.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const fn = (name) => { const i = src.indexOf(`function ${name}(`); return i < 0 ? '' : src.slice(i, src.indexOf('\n}\n', i)); };

section('an address that already has a login');
const link = fn('linkExistingLogin');
check('the "already registered" answer goes to linkExistingLogin',
      /email_exists[\s\S]{0,120}ALREADY_REGISTERED\.test\(createErr\.message\)[\s\S]{0,250}linkExistingLogin\(/.test(src));
check('a staff login is never linked to a cadet', /from\("instructors"\)[\s\S]{0,200}if \(staff\) return/.test(link));
check('a login linked to another cadet is never moved', /eq\("auth_user_id", loginId\)[\s\S]{0,300}!== studentId[\s\S]{0,40}if \(other\) return/.test(link));
check('only a cadet with no login is linked', /\.update\(\{ auth_user_id: loginId \}\)\.eq\("student_id", studentId\)\.is\("auth_user_id", null\)/.test(link));
check('a link counts as "already had a login", not as a new login', /if \(why === null\) \{ linked\+\+; continue; \}/.test(src));
check('linking never touches a password', !/updateUserById|password/i.test(link) && !/password/i.test(fn('loginsByEmail')));

section('failures come back as a list the page can show');
check('the answer carries failures and linked', /return ok\(\{ success: true, count, linked, errors, failures, skipped_no_email/.test(src));
check('every failure goes through one place', !/errors\.push\(/.test(src.replace(/const fail = [^\n]*\n/, '')));
const failCalls = src.match(/\bfail\(studentIdStr,[^\n]*\n/g) || [];
check('every fail(...) call is found', failCalls.length === 4, String(failCalls.length));
check('no failure text carries a name', failCalls.every(c => !/\.name\b/.test(c)) && !/\.name\b/.test(link));
check("a refusal does not show another cadet's ID", !/\$\{other\.student_id\}/.test(link));
check('a failed read of the login list is not retried for each cadet', /if \(logins === null\) logins = await loginsByEmail/.test(src));

process.exit(summary() ? 0 : 1);
