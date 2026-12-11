// test-study-file.mjs — the study file of a tutor lesson: read from the lesson file, stored with the lesson, and offered to a
// cadet only after a submission. Offline: the real modules and a recording stand-in for the database. No network call.
//
// WHAT THIS DEFENDS
//   * A lesson file's study file is read only when its settings say so, and a bad name or size is refused in a sentence.
//   * The Assignments page stores it after the lesson, never when the old lesson is kept, and a file without one removes it.
//   * The cadet page asks for it only after a submission, shows nothing on any answer but "ok", and never trusts the file name.
//   * Migration 098 gives the table no grant and no policy, and the page and the database agree on the name and size rules.
//
// WHAT THIS CANNOT PROVE
//   That the database refuses a cadet who has not submitted, or another cadet. scripts/staging/test_study_files_scratch.py
//   does, on a throwaway database.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { check, eq, section, summary, REPO } from './harness.mjs';

const F = await import('../../site/js/tutor-setup-file.js');
const L = await import('../../site/js/tutor-lesson.js');
const S = await import('../../site/js/study-file.js');
const text = (p) => readFileSync(resolve(REPO, p), 'utf8').replace(/\r\n/g, '\n');
const sql = text('supabase/migrations/app/098_study_files.sql');

const cache = 'Tutor rules and lesson text. '.repeat(60);
const bundle = {
  bundle_version: 1, lesson: 'phys-215-L02', bundle_sha256: 'a'.repeat(64),
  model: 'gemini-3.8-flash', generation_config: {}, cache_text: cache,
  identity_template: 'Name: {name}.', start_text: 's', clock_template: '[{active_min}]', clock_prefix: '[', turn_reminder: 't',
  app_note_pattern: '\\[App', app_note_space: ' ', app_note_mark: '[m', joiner: '\n', report_marker: '# R', payload_fence: 'd',
  repair_text: 'r', wrap_up_text: 'w', report_now_text: 'n', close_rule: {},
  objective_keys: [{ key: 'charge', label: 'Charge' }],
};
const study = { filename: 'lesson-2-electric-charge-study.md', markdown: '# Study\n\nWorked answers.' };
const lesson = (settings = {}, over = {}) => ({ format: 'prep-tutor', version: 2, slug: 'k7f2m9x1q4ab',
  objectives: [{ key: 'charge', label: 'Charge' }],
  settings: { assignment_type: 'preflight', study_file: true, ...settings }, tutor_bundle: bundle, study_file: study, ...over });
const read = (o) => F.parseTutorSetup(JSON.stringify(o), {});

section('reading the study file from a lesson file');
{
  const r = read(lesson());
  check('a good file is read', r.ok);
  eq('its study file comes with it', r.setup.studyFile, study);
  check('the director is told cadets get it after submitting', /after submitting/.test(F.summaryLines(r.setup).join('|')));
  const none = read(lesson({ study_file: false }, { study_file: null }));
  eq('settings that say no and no study file: none, which removes the old one', none.setup.studyFile, null);
  check('no study file: the summary says nothing of one', !/study file/.test(F.summaryLines(none.setup).join('|')));
  eq('a version 1 file has no study file to store', F.parseTutorSetup(JSON.stringify({ format: 'prep-tutor', version: 1, slug: 'a-1', course: 'phys-215', title: 'T' }), {}).setup.studyFile, undefined);
  for (const [what, o] of [
    ['a name with a path in it', lesson({}, { study_file: { ...study, filename: '../x.md' } })],
    ['a name that is not Markdown', lesson({}, { study_file: { ...study, filename: 'x.html' } })],
    ['no name', lesson({}, { study_file: { markdown: 'x' } })],
    ['no text', lesson({}, { study_file: { filename: 'a.md', markdown: '' } })],
    ['text over 500 KB', lesson({}, { study_file: { filename: 'a.md', markdown: 'é'.repeat(250001) } })],
    ['promised and missing', lesson({}, { study_file: null })],
    ['present, with settings that do not say so', lesson({ study_file: false })],
    ['present, with the setting as the text "true"', lesson({ study_file: 'true' })],
    ['present, with no settings', lesson({}, { settings: undefined })],
  ]) { const p = read(o); check(`${what} is refused in a sentence`, !p.ok && /^[A-Z].*\.$/.test(p.problem)); }
}

section('storing it');
{
  const run = async (answer, file) => {
    const calls = [];
    const db = { rpc: async (name, args) => { calls.push([name, args]); return answer; } };
    return { r: await L.storeStudyFile(db, 'abc', file), calls };
  };
  let o = await run({ data: { status: 'stored' } }, study);
  eq('stored, by name and slug', [o.r, o.calls], [{ status: 'stored' }, [['put_study_file', { p_slug: 'abc', p_study: study }]]]);
  o = await run({ data: { status: 'removed' } }, null);
  eq('no study file is sent as null, which removes the old one', [o.r.status, o.calls[0][1].p_study], ['removed', null]);
  check('a refusal comes back as an error', !!(await run({ error: { message: 'x' } }, study)).r.error);
  check('an unknown answer is an error', !!(await run({ data: { status: 'huh' } }, study)).r.error);
}

section('the Assignments page stores it with the lesson');
{
  const page = text('site/faculty/items.html');
  const script = page.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
  const save = script.slice(script.indexOf('async function save('), script.indexOf('let rmHold'));
  check('after the lesson is stored', save.indexOf('storeLesson(') < save.indexOf('storeStudyFile('));
  check('only when the new lesson was taken, not kept', /status !== 'kept'\) \{[\s\S]*?storeStudyFile\(db, lesson\.slug, lesson\.studyFile\)[\s\S]*?\n {10}\}/.test(save));
  check('a study file that was not stored is said', /but its study file was not/.test(save) && /but not its study file/.test(save));
  check('only a lesson file reaches it: a v1 file or a typed tutor sets no lesson',
    (script.match(/pendingLesson = lesson;/g) || []).length === 1 && /async function readLessonFile\([\s\S]*?pendingLesson = lesson;/.test(script));
  check('the lesson read from the file carries it', /studyFile: t\.studyFile \|\| null/.test(script));
  check('the database function is named once, in its module', !script.includes('put_study_file') && text('site/js/tutor-lesson.js').includes("rpc('put_study_file'"));
}

section('the cadet gets it from the database, never from the page');
{
  const ask = async (answer, id = 'o1') => {
    const calls = [];
    const db = { rpc: async (name, args) => { calls.push([name, args]); return answer; } };
    return { r: await S.loadStudyFile(db, id), calls };
  };
  let o = await ask({ data: { status: 'ok', filename: 'a-study.md', markdown: '# x' } });
  eq('ok: the file', o.r, { filename: 'a-study.md', markdown: '# x' });
  eq('one call, by assignment', o.calls, [['get_study_file', { p_assignment_offering: 'o1' }]]);
  eq('not found: nothing', (await ask({ data: { status: 'not_found' } })).r, null);
  eq('an error (no migration 098): nothing', (await ask({ error: { message: 'x' } })).r, null);
  eq('an empty file: nothing', (await ask({ data: { status: 'ok', filename: 'a.md', markdown: '' } })).r, null);
  eq('a name of another shape is not used', (await ask({ data: { status: 'ok', filename: '../../x.exe', markdown: 'm' } })).r.filename, 'study-file.md');
  eq('no assignment: no call', (await ask({ data: { status: 'ok' } }, null)).calls.length, 0);

  const lessons = text('site/student/lessons.html');
  check('the page asks only after a submission', /const askStudy = l\.submitted;/.test(lessons) && /if \(askStudy\) showStudyFile\(l\)/.test(lessons));
  check('the page shows the file name escaped', /Download \$\{esc\(file\.filename\)\}/.test(lessons));
  check('a reply for a lesson no longer open is dropped', /current !== l/.test(lessons));
  check('the lesson list says what "submitted" is', /submitted: committed,/.test(text('site/js/student-lessons.js')));
}

section('migration 098');
{
  check('nobody reads or writes the table through the API',
    /REVOKE ALL ON study_files FROM PUBLIC, anon, authenticated, service_role, prep_app_dml, prep_app_read;\nALTER TABLE study_files ENABLE ROW LEVEL SECURITY;/.test(sql));
  check('the table has no policy and no grant', !/CREATE POLICY|GRANT [A-Z, ]+ ON study_files/.test(sql));
  check('only a committed submission opens it', /su\.status = 'committed'/.test(sql) && /su\.enrollment_id IN \(SELECT my_enrollments\(\)\)/.test(sql));
  check('and only with some work on the committed path', /w\.activity_id = su\.chosen_activity_id/.test(sql) && /report_markdown, ''\) ~ '\\S'/.test(sql));
  check('only an active enrollment in that course offering', /e\.status = 'active'/.test(sql) && /sc\.course_offering_id = ao\.course_offering_id/.test(sql));
  check('only a director stores it, and only for a PREP lesson', sql.includes('directed_activity_ids()') && sql.includes('FROM tutor_bundles b WHERE b.activity_slug = p_slug'));
  for (const f of ['put_study_file(text, jsonb)', 'get_study_file(uuid)']) {
    check(`only a signed-in person may call ${f}`, sql.includes(`REVOKE ALL ON FUNCTION ${f} FROM PUBLIC, anon, service_role, prep_app_dml, prep_app_read;\nGRANT EXECUTE ON FUNCTION ${f} TO authenticated;`));
  }
  const nameRule = sql.match(/filename ~ '([^']+)'/)[1];
  eq('the page and the database take the same names', [nameRule, F.STUDY_NAME_RE.source, S.STUDY_NAME_RE.source].map(s => s.replace(/\\\\/g, '\\')),
    [nameRule, nameRule, nameRule]);
  check('and the same size', sql.includes('BETWEEN 1 AND 500000') && F.MAX_STUDY_BYTES === 500000);
  const rb = text('supabase/migrations/app/rollback/098_study_files_ROLLBACK.sql');
  check('the rollback drops all three and says the files go with them', /DROP FUNCTION get_study_file\(uuid\);\nDROP FUNCTION put_study_file\(text, jsonb\);\nDROP TABLE study_files;/.test(rb) && /LOST/.test(rb));
}

process.exit(summary() ? 0 : 1);
