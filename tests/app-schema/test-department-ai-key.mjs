// test-department-ai-key.mjs — the department AI key (migration 100) as the two screens show it: the administrator's page
// (site/js/department-ai-key.js) and the key choice on a course's AI key tab (site/js/faculty-ai-key.js).
//
// WHAT THIS DEFENDS
//   * A class that is not on the department's list is shown nothing about a department key, only its own key box.
//   * A listed class sees the choice; a class whose department key is missing is told its tutor does not work.
//   * Neither screen ever puts a key in a message, and both treat the key box as write-only.
//   * A "no AI key yet" warning counts the department key, and an older database (before 100) still reads as before.
//
// WHAT THIS CANNOT PROVE
//   The database's own rules: scripts/staging/test_department_ai_key_scratch.py proves those. Offline, no DOM: clicks are
//   not exercised here.
import { check, eq, section, summary, installBrowser, readRepoFile } from './harness.mjs';

installBrowser({ pathname: '/site/faculty/department-ai-key.html' });
globalThis.window.db = { rpc: async () => ({ data: null, error: null }) };
const K = await import('../../site/js/faculty-ai-key.js');
const D = await import('../../site/js/department-ai-key.js');

const own = { present: true, provider: 'gemini', last4: 'cccc', updated_at: '2026-12-18T12:00:00Z', person_month_cap_usd: 1,
  offering_month_cap_usd: 30, offering_day_cap_usd: 5, offering_month_usd: 0.25, offering_day_usd: 0, may_manage: true };
const dep = { in_use: false, ready: true, person_month_cap_usd: 0.5, offering_month_cap_usd: 10, offering_day_cap_usd: null,
  offering_month_usd: 2, offering_day_usd: 1 };

section('a course that is not on the list');
{
  const s = { ...own, key_source: 'course', ready: true, department: null };
  eq('it shows its own key', K.keySource(s), 'course');
  eq('no cards, so no choice', K.sourceCardsHtml(s, 'course', true), '');
  eq('no words about a department key', K.departmentLines(s.department), []);
  eq('before migration 100 the answer is the same', K.keySource(own), 'course');
  eq('...and no cards', K.sourceCardsHtml(own, 'course', true), '');
}

section('a course on the list');
{
  const s = { ...own, key_source: 'course', ready: true, department: dep };
  const html = K.sourceCardsHtml(s, 'course', true);
  check('it sees both cards', html.includes('data-key-source="department"') && html.includes('data-key-source="course"'));
  check('its own key is the picked one', /data-key-source="course"\s+aria-pressed="true"/.test(html));
  check('a director can press both', !html.includes('disabled'));
  check('an instructor cannot', (K.sourceCardsHtml(s, 'course', false).match(/disabled/g) || []).length === 2);
  eq('once chosen, the department key is the source', K.keySource({ ...s, key_source: 'department' }), 'department');
  const lines = K.departmentLines({ ...dep, in_use: true });
  check('it says the department pays', lines[0].includes('The department pays') && lines[0].includes('do not need a key'));
  check('it shows the limits as text, with no daily one', lines[1].includes('$0.50 per person') && lines[1].includes('$10.00 for the course.'), lines[1]);
  check('it says who sets them', lines[1].includes('site administrator'));
  check('a daily limit is named when there is one', K.departmentLines({ ...dep, offering_day_cap_usd: 5 })[1].includes('$5.00 per day'));
}

section('the department has no key');
{
  const off = K.sourceCardsHtml({ ...own, department: { ...dep, ready: false } }, 'course', true);
  check('the department card is off, and says why', /data-key-source="department"[^>]*disabled/.test(off) && off.includes('no AI key yet'));
  check('the course card still works', !/data-key-source="course"[^>]*disabled/.test(off));
  const lines = K.departmentLines({ ...dep, in_use: true, ready: false });
  check('a class that chose it is told the tutor does not work', lines[0].includes('does not work'));
  const stuck = K.sourceCardsHtml({ ...own, key_source: 'department', department: { ...dep, in_use: true, ready: false } }, 'department', true);
  check('...and can press the other card', !/data-key-source="course"[^>]*disabled/.test(stuck));
}

section('the administrator\'s page: the key');
{
  const s = { present: true, provider: 'gemini', last4: 'aaaa', set_at: '2026-12-18T12:00:00Z', month_cap_usd: 100, month_usd: 12.5 };
  check('last 4, spend and limit', D.keyLines(s)[0].includes('****aaaa') && D.keyLines(s)[1].includes('$12.50 of $100.00'));
  check('it says so when the limit is reached', D.keyLines({ ...s, month_usd: 100 })[1].includes('has stopped'));
  check('no key: it says what that does', D.keyLines({ present: false })[0].startsWith('No department key is set'));
  check('an old database is named plainly', D.errorText({ message: 'Could not find the function app.department_ai_status' }).includes('migration 100'));
}

section('the administrator\'s page: the classes');
{
  const c = (over) => ({ course_offering_id: 'o1', code: 'phys-903', title: 'Made-up <Physics>', term: 'Spring 2027', is_active: true,
    allowed: false, in_use: false, has_own_key: false, person_month_cap_usd: null, offering_month_cap_usd: null,
    offering_day_cap_usd: null, month_usd: 0, ...over });
  eq('each state has its own words', [c(), c({ has_own_key: true }), c({ allowed: true }), c({ allowed: true, has_own_key: true }),
    c({ allowed: true, in_use: true })].map((x) => D.classState(x, true)),
    ['Not listed. No key.', 'Not listed. Uses its own key.', 'Listed. Its director has not chosen yet.', 'Listed. Uses its own key.',
      'Uses the department key.']);
  eq('a chosen key that is missing is named', D.classState(c({ allowed: true, in_use: true }), false), 'Chose the department key, but there is none.');
  const list = [c(), c({ course_offering_id: 'o2', code: 'phys-904', is_active: false }), c({ course_offering_id: 'o3', code: 'phys-905', is_active: false, allowed: true })];
  eq('a class that is off is hidden, unless it is listed', D.shownClasses(list).map((x) => x.course_offering_id), ['o1', 'o3']);
  eq('the box shows every class', D.shownClasses(list, { all: true }).length, 3);
  eq('every search word must match', D.shownClasses(list, { all: true, find: 'spring 904' }).map((x) => x.course_offering_id), ['o2']);
  const row = D.rowHtml(c(), true), listed = D.rowHtml(c({ allowed: true, person_month_cap_usd: 1, offering_month_cap_usd: 30 }), true);
  check('a class not listed has Allow and no limits', row.includes('data-act="allow"') && !row.includes('data-lim'));
  check('a listed class has three limits and can be taken off', (listed.match(/data-lim=/g) || []).length === 3 && listed.includes('data-act="remove"'));
  check('a title is escaped', row.includes('Made-up &lt;Physics&gt;'));
  eq('the starting limits match migration 095', D.readLimits(D.DEFAULT_LIMITS), { p_person_month: 1, p_offering_month: 30, p_offering_day: 5 });
  eq('an empty day box means no daily limit', D.readLimits({ person: '1', month: '30', day: ' ' }).p_offering_day, null);
  eq('a bad amount is refused', [{ person: '', month: '1', day: '' }, { person: '-1', month: '1', day: '' }, { person: 'x', month: '1', day: '' },
    { person: '1001', month: '1', day: '' }].map(D.readLimits), [null, null, null, null]);
}

section('the pages');
{
  const admin = readRepoFile('site/js/department-ai-key.js'), tab = readRepoFile('site/js/faculty-ai-key.js');
  for (const [name, src, id] of [['the administrator\'s page', admin, 'dk-input'], ['the course tab', tab, 'aikey-input']]) {
    check(`${name}: the key box hides what is pasted`, new RegExp(`id="${id}"[\\s\\S]{0,420}-webkit-text-security:disc`).test(src));
    check(`${name}: the key box is cleared`, src.includes("input.value = '';"));
  }
  check('the administrator\'s page checks who is looking', admin.includes('is_global_admin'));
  check('the Assignments page counts the department key', readRepoFile('site/faculty/items.html').includes('(data?.ready ?? data?.present) === false'));
  check('a cadet is told when the department limit is reached', readRepoFile('site/js/course-tutor.js').includes('department_cap:'));
  check('the old table name list knows the three new tables', ['department_ai_key', 'course_ai_department', 'department_ai_key_events']
    .every((t) => readRepoFile('site/js/system-view.js').includes(`'${t}'`)));
}

process.exit(summary() ? 0 : 1);
