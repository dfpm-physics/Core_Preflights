// test-system-view.mjs — the rules behind System > Data (faculty/system.html).
//
// WHY THIS EARNS ITS PLACE
//   The System page edits live rows in every table. Three of its rules decide what a save writes,
//   and a mistake in any of them changes data nobody meant to change:
//     - only the fields a person changed are sent (an untouched timestamp must never be rewritten,
//       and a row's key must never move);
//     - a typed string becomes the right stored type, or a readable error;
//     - an address can be typed by hand, so a filter naming a column that does not exist is dropped.
//   The rest (groups, routes, search, filters, CSV) decides what an administrator sees, and the
//   drift checks here fail when a migration adds a table nobody placed.
//
// Pure and offline: system-view.js imports only db-schema.js. No database, no network.

import { check, eq, section, installBrowser } from './harness.mjs';

installBrowser({ pathname: '/site/faculty/system.html' });

const V = await import('../../site/js/system-view.js');
const P = await import('../../site/js/system-prefs.js');
const { TABLE_NAMES, tableMeta } = await import('../../site/js/db-schema.js');

const col = (table, name) => tableMeta(table).columns.find(c => c.name === name);

section('system-view.js — every table is in exactly one group');

const grouped = V.groupedTables();
const seen = grouped.flatMap(g => g.tables);
eq('every table appears once', seen.length, TABLE_NAMES.length);
eq('no table appears twice', new Set(seen).size, seen.length);
const other = grouped.find(g => g.key === 'other');
check('no table is left in "Other"', !other,
      other ? `${other.tables.join(', ')}: place it in a group in system-view.js GROUPS` : '');
const named = V.GROUPS.flatMap(g => g.tables).filter(t => !tableMeta(t));
check('every table a group names exists', !named.length, `${named.join(', ')}: removed by a migration?`);
eq('groupOf finds the group', V.groupOf('students')?.key, 'people');
eq('a table not in the schema lands in Other', V.groupedTables(['students', 'brand_new']).at(-1).tables[0], 'brand_new');

section('system-view.js — routes');

eq('empty hash is home', V.parseRoute('').view, 'home');
eq('#/ is home', V.parseRoute('#/').view, 'home');
eq('a group anchor is still home', V.parseRoute('#/#people').view, 'home');
eq('an unknown table is "missing"', V.parseRoute('#/t/no_such_table').view, 'missing');
eq('a broken escape in the address reads as home', V.parseRoute('#/t/%zz').view, 'home');

const list = { view: 'list', table: 'enrollments', page: 2, sort: 'enrolled_at', dir: 'desc',
               filters: { status: 'active' } };
const back = V.parseRoute(V.buildRoute(list));
eq('a list route survives a round trip', JSON.stringify(back), JSON.stringify(list));
eq('page 1 and default sort give a bare address',
   V.buildRoute({ view: 'list', table: 'courses', page: 0, filters: {} }), '#/t/courses');
eq('an empty filter is not written', V.buildRoute({ view: 'list', table: 'courses', filters: { code: '' } }), '#/t/courses');
eq('a bad page number reads as page 1', V.parseRoute('#/t/courses?p=abc').page, 0);
eq('a dir other than desc reads as asc', V.parseRoute('#/t/courses?s=code&d=sideways').dir, 'asc');

const rowR = V.parseRoute(V.buildRoute({ view: 'row', table: 'students', key: { student_id: 3000000001 } }));
eq('a row route carries its key', JSON.stringify(rowR), JSON.stringify({ view: 'row', table: 'students', key: { student_id: '3000000001' } }));
const comp = V.parseRoute(V.buildRoute({ view: 'row', table: 'offering_activities',
  key: { assignment_offering_id: 'a', activity_id: 'b' } }));
eq('a two-column key survives', JSON.stringify(comp.key), JSON.stringify({ assignment_offering_id: 'a', activity_id: 'b' }));
eq('an add route keeps its starting values',
   JSON.stringify(V.parseRoute('#/t/sections/new?f.course_offering_id=x').filters), JSON.stringify({ course_offering_id: 'x' }));
check('a route never carries a search', !/[?&]q=/.test(V.buildRoute({ ...list, search: 'Doe' })));

eq('rowKey reads the key', JSON.stringify(V.rowKey('students', { student_id: 3000000001, name: 'A' })),
   JSON.stringify({ student_id: 3000000001 }));
eq('rowKey with an empty key part is null', V.rowKey('offering_activities', { assignment_offering_id: 'a' }), null);

section('system-view.js — search');

eq('characters that break an or() clause are dropped', V.cleanTerm('a,(b)*"c\\'), 'a b c');
const text = V.searchClauses('courses', 'phys');
check('text search uses ilike on text columns', text.length > 0 && text.every(c => c.includes('.ilike.*phys*')));
const num = V.searchClauses('students', '3000000001');
check('a whole number matches the cadet ID exactly', num.includes('student_id.eq.3000000001'));
check('a cadet ID is not compared to a small-number column (the database would refuse the search)',
      !num.includes('class_year.eq.3000000001'));
check('a small number still matches a small-number column', V.searchClauses('students', '2029').includes('class_year.eq.2029'));
check('a word does not compare to number columns', !V.searchClauses('students', 'smith').some(c => c.includes('.eq.')));
const uuid = '0a1b2c3d-1111-2222-3333-444455556666';
check('a uuid matches uuid columns exactly', V.searchClauses('enrollments', uuid).includes(`id.eq.${uuid}`));
eq('an empty term has no clauses', V.searchClauses('students', '  ').length, 0);
check('every home-page search table exists', V.FIND_TABLES.every(t => tableMeta(t)));

section('system-view.js — filters');

const fs = V.filterSpecs('assignment_offerings');
check('a link to a small table is a filter', fs.some(s => s.kind === 'fk' && s.column === 'course_offering_id'));
check('a yes/no column is a filter', fs.some(s => s.kind === 'bool' && s.column === 'is_published'));
check('a link to a large table is not a filter', !V.filterSpecs('grades').some(s => s.column === 'enrollment_id'));
check('a fixed set of values is a filter', V.filterSpecs('enrollments').some(s => s.kind === 'enum' && s.column === 'status'));
check('never more than six filters', TABLE_NAMES.every(t => V.filterSpecs(t).length <= 6));
check('every small table exists', [...V.SMALL_TABLES].every(t => tableMeta(t)));
eq('cleanFilters drops an unknown column and empty values',
   JSON.stringify(V.cleanFilters('enrollments', { status: 'active', nope: 'x', section_id: '' })),
   JSON.stringify({ status: 'active' }));

section('system-view.js — readable labels');

for (const [t, spec] of Object.entries(V.LABEL_READS)) check(`LABEL_READS names a real table (${t})`, !!tableMeta(t));
eq('course offering label', V.LABEL_READS.course_offerings.format({ courses: { code: 'phys-215' }, terms: { code: 'F26' } }), 'phys-215 · F26');
eq('a missing link reads ?', V.LABEL_READS.enrollments.format({ student_id: 1, sections: null }), '1 in ?');
eq('rowTitle uses a text label column', V.rowTitle('courses', { id: 'u', code: 'phys-110' }), 'phys-110');
eq('rowTitle skips a uuid label and shortens the key',
   V.rowTitle('enrollments', { id: '0a1b2c3d-1111-2222-3333-444455556666' }), '0a1b2c3d…');
eq('rowTitle prefers a computed label', V.rowTitle('enrollments', { id: 'x' }, '3000 in M1A'), '3000 in M1A');
eq('shortValue leaves a non-uuid alone', V.shortValue('M1A'), 'M1A');

section('system-view.js — form controls and fieldsets');

eq('a CHECK column is a choice', V.inputKind('enrollments', col('enrollments', 'status')), 'enum');
eq('a boolean is yes/no', V.inputKind('instructors', col('instructors', 'is_global_admin')), 'bool');
eq('a link is a link', V.inputKind('sections', col('sections', 'course_offering_id')), 'fk');
eq('jsonb is JSON', V.inputKind('assignment_offerings', col('assignment_offerings', 'due_by_day')), 'json');
eq('timestamptz is date and time', V.inputKind('assignment_offerings', col('assignment_offerings', 'due_at')), 'datetime');
eq('date is a date', V.inputKind('terms', col('terms', 'starts_on')), 'date');
eq('int8 is a whole number', V.inputKind('students', col('students', 'student_id')), 'int');
eq('text[] is a list', V.inputKind('sections', col('sections', 'meeting_days')), 'array');
eq('feedback.message is long text', V.inputKind('feedback', col('feedback', 'message')), 'longtext');

for (const t of TABLE_NAMES) {
  const sets = V.fieldsets(t);
  const cols = sets.flatMap(s => s.columns);
  if (cols.length !== tableMeta(t).columns.length || new Set(cols).size !== cols.length) {
    check(`fieldsets(${t}) shows every column once`, false);
  }
}
check('fieldsets show every column of every table once', true);
eq('the record box starts closed', V.fieldsets('sections').find(s => s.key === 'record')?.open, false);
check('a link goes in the Links box', V.fieldsets('sections').find(s => s.key === 'links').columns.includes('course_offering_id'));

section('system-view.js — typed values');

const due = col('assignment_offerings', 'due_at');
const iso = '2026-12-09T06:59:59.000Z';
eq('a timestamp survives local input and back', V.fromLocalInput(V.toLocalInput(iso)), iso);
check('local input has seconds', /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(V.toLocalInput(iso)));
eq('empty timestamp is empty input', V.toLocalInput(null), '');
let threw = false; try { V.fromLocalInput('not a date'); } catch { threw = true; }
check('a bad date and time is refused', threw);

eq('JSON shows pretty', V.inputValue('assignment_offerings', col('assignment_offerings', 'due_by_day'), { M: 'x' }), '{\n  "M": "x"\n}');
eq('a list shows comma separated', V.inputValue('sections', col('sections', 'meeting_days'), ['M', 'T']), 'M, T');
eq('a boolean shows true/false', V.inputValue('instructors', col('instructors', 'is_global_admin'), false), 'false');

eq('a whole number parses', V.parseInput('students', col('students', 'student_id'), ' 3000000001 '), 3000000001);
threw = false; try { V.parseInput('students', col('students', 'student_id'), '12.5'); } catch { threw = true; }
check('a fraction is refused for a whole-number column', threw);
eq('a list parses', JSON.stringify(V.parseInput('sections', col('sections', 'meeting_days'), 'M, T,')), '["M","T"]');
threw = false; try { V.parseInput('assignment_offerings', col('assignment_offerings', 'due_by_day'), '{bad'); } catch { threw = true; }
check('bad JSON is refused', threw);
eq('empty nullable is null', V.parseInput('terms', col('terms', 'starts_on'), ''), null);
threw = false; try { V.parseInput('sections', col('sections', 'code'), ''); } catch { threw = true; }
check('empty required is refused', threw);

section('system-view.js — planSave sends only what changed');

const ao = {
  id: '0a1b2c3d-1111-2222-3333-444455556666', course_offering_id: 'c', assignment_id: 'a',
  points_possible: 2, grading_mode: 'points', due_at: '2026-12-09T06:59:59.123Z', is_published: true,
  due_by_day: { M: '2026-12-09T06:59:59Z' }, position: 3,
};
const opened = {};
for (const c of tableMeta('assignment_offerings').columns) opened[c.name] = V.inputValue('assignment_offerings', c, ao[c.name]);
let plan = V.planSave('assignment_offerings', ao, opened);
eq('an untouched form changes nothing', plan.changes.length, 0);
eq('an untouched timestamp with milliseconds is not rewritten', 'due_at' in plan.payload, false);

const created = { ...ao, created_at: '2026-07-01T00:00:00Z' };
const createdTyped = V.inputValue('assignment_offerings', col('assignment_offerings', 'created_at'), created.created_at);
plan = V.planSave('assignment_offerings', created, { ...opened, created_at: createdTyped.replace(/:00$/, '') });
eq('a time the browser shows without ":00" seconds is not a change', plan.changes.length, 0);
eq('normalizeTyped adds the seconds back',
   V.normalizeTyped('assignment_offerings', col('assignment_offerings', 'due_at'), '2026-08-11T23:59'), '2026-08-11T23:59:00');
eq('normalizeTyped leaves other text alone', V.normalizeTyped('sections', col('sections', 'code'), 'M1A'), 'M1A');

plan = V.planSave('assignment_offerings', ao, { ...opened, points_possible: '3', is_published: 'false' });
eq('two edits make two changes', plan.changes.length, 2);
eq('the payload holds only them', JSON.stringify(plan.payload), JSON.stringify({ points_possible: 3, is_published: false }));
eq('the change shows before and after', JSON.stringify(plan.changes[0]), JSON.stringify({ column: 'points_possible', before: '2', after: '3' }));

plan = V.planSave('assignment_offerings', ao, { ...opened, id: 'other' });
eq('the key of an existing row is never sent', 'id' in plan.payload, false);

plan = V.planSave('assignment_offerings', ao, { ...opened, due_by_day: '{oops' });
eq('a bad value is an error, not a payload', plan.errors.length, 1);
eq('...and nothing is sent', Object.keys(plan.payload).length, 0);

plan = V.planSave('sections', null, { code: 'M1A', course_offering_id: 'c', meeting_days: '', period: '' });
eq('a new row leaves blank fields out (the database default applies)',
   JSON.stringify(plan.payload), JSON.stringify({ course_offering_id: 'c', code: 'M1A' }));

section('system-view.js — related rows');

const rel = V.relatedTables('sections');
check('enrollments link to a section', rel.some(r => r.table === 'enrollments' && r.column === 'section_id'));
check('each related entry carries its delete rule', rel.every(r => typeof r.onDelete === 'string'));
eq('a two-column key has no related list', V.relatedTables('offering_activities').length, 0);

section('system-view.js — CSV');

eq('plain cells', V.csvCell('abc'), 'abc');
eq('a comma is quoted', V.csvCell('a,b'), '"a,b"');
eq('a quote is doubled', V.csvCell('say "hi"'), '"say ""hi"""');
eq('a formula is made text', V.csvCell('=SUM(A1)'), "'=SUM(A1)");
eq('a leading minus in text is made text', V.csvCell('-cmd'), "'-cmd");
eq('a negative number stays a number', V.csvCell(-5), '-5');
eq('null is empty', V.csvCell(null), '');
eq('an object is JSON', V.csvCell({ a: 1 }), '"{""a"":1}"');
eq('a file ends each line with CRLF', V.toCsv(['a', 'b'], [[1, 'x']]), 'a,b\r\n1,x\r\n');
eq('export file name', V.exportName('students', new Date(2026, 11, 9)), 'students-2026-12-09.csv');

section('system-prefs.js — recent changes keep no names');

P.clearRecent();
P.recordRecent('students', { student_id: 3000000001 }, 'changed');
P.recordRecent('courses', { id: 'u1' }, 'added');
P.recordRecent('students', { student_id: 3000000001 }, 'deleted');
const recent = P.recentChanges();
eq('the same row is listed once, newest first', recent.map(e => `${e.table}:${e.action}`).join(','), 'students:deleted,courses:added');
check('an entry holds no label', recent.every(e => Object.keys(e).sort().join(',') === 'action,at,key,table'));
for (let i = 0; i < 20; i++) P.recordRecent('courses', { id: `u${i}` }, 'changed');
eq('the list is capped at 12', P.recentChanges().length, 12);
P.clearRecent();
eq('clear empties it', P.recentChanges().length, 0);
