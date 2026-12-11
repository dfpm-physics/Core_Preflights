// test-tutor-lesson.mjs — a lesson file (tutor setup file, version 2) on the Assignments page, from the drop to the stored lesson.
// Offline: the real modules on small stand-in files and a recording stand-in for the database. It makes no network call.
//
// WHAT THIS DEFENDS
//   * A good lesson file is read, with no course or title needed, and its random id never reaches the screen.
//   * A lesson PREP could not run is refused in a sentence before anything is saved, and a changed lesson text is caught.
//   * Storing asks before it ends open conversations, and a "no" keeps the old lesson.
//   * The page's tutor link, the launch rule and migration 097's link check all agree on the one shared page.
//   * An `import=1` link opens the Interactive tutor with no id in it, and changes nothing about any other link.
//
// WHAT THIS CANNOT PROVE
//   That the database refuses the wrong person. scripts/staging/test_put_tutor_bundle_scratch.py does, on a throwaway database.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { check, eq, section, summary, REPO } from './harness.mjs';

const F = await import('../../site/js/tutor-setup-file.js');
const L = await import('../../site/js/tutor-lesson.js');
const T = await import('../../site/js/tutor-launch.js');
const LK = await import('../../site/js/lesson-link.js');
const text = (p) => readFileSync(resolve(REPO, p), 'utf8').replace(/\r\n/g, '\n');
const page = text('site/faculty/items.html');
const sql = text('supabase/migrations/app/097_put_tutor_bundle.sql');

const cache = 'Tutor rules and lesson text. '.repeat(60);
const bundle = (over = {}) => ({
  bundle_version: 1, lesson: 'phys-215-L02', bundle_sha256: createHash('sha256').update(cache, 'utf8').digest('hex'),
  model: 'gemini-3.8-flash', generation_config: { thinkingConfig: { thinkingLevel: 'low' } }, cache_text: cache,
  identity_template: 'Name: {name}. Time: {local_time}.', start_text: '[App: session start]',
  clock_template: '[App clock: {active_min} active min]', clock_prefix: '[App clock:', turn_reminder: 'One question.',
  app_note_pattern: '\\[([ \\t]*[Aa][Pp][Pp](?![A-Za-z0-9_]))', app_note_space: ' \t', app_note_mark: '[cadet wrote: ', joiner: '\n\n',
  report_marker: '# JiTT Conversation Report', payload_fence: 'jitt-data', repair_text: 'r', wrap_up_text: 'w', report_now_text: 'n',
  close_rule: { wrap_up_after_tutor_turns: 18, report_now_after_tutor_turns: 22, hard_cap_tutor_turns: 25, hard_cap_wall_min: 40, wrap_up_after_wall_min: 30 },
  objective_keys: [{ key: 'charge', label: 'Charge' }, { key: 'coulomb', label: 'Coulomb' }], ...over });
const lesson = (over = {}, b = {}) => ({ format: 'prep-tutor', version: 2, slug: 'k7f2m9x1q4ab',
  objectives: [{ key: 'charge', label: 'Charge' }, { key: 'coulomb', label: 'Coulomb' }],
  settings: { assignment_type: 'preflight', claude_artifact: false, study_file: false }, tutor_bundle: bundle(b), study_file: null, ...over });
const read = (o) => F.parseTutorSetup(JSON.stringify(o), { course: 'phys-215' });
const problem = (o) => { const r = read(o); return r.ok ? '' : r.problem; };

section('a good lesson file');
{
  const r = read(lesson());
  check('it is read with no course, title or lesson number', r.ok);
  eq('the lesson comes with it', r.setup.bundle.lesson, 'phys-215-L02');
  eq('the objectives come with it', r.setup.objectives.map(o => o.key), ['charge', 'coulomb']);
  check('the text of the lesson is checked against its checksum', await F.lessonIntact(r.setup.bundle));
  check('a changed lesson text is caught', !(await F.lessonIntact({ ...r.setup.bundle, cache_text: cache + 'x' })));
  const lines = F.summaryLines(r.setup).join('|');
  check('the id is not shown', !lines.includes('k7f2m9x1q4ab'));
  check('a study file in it is named', /study file/.test(F.summaryLines(read(lesson({ settings: { assignment_type: 'preflight', study_file: true }, study_file: { filename: 'a.md', markdown: 'x' } })).setup).join('|')));
  check('a course that is there must match the page', /for phys-110/.test(problem(lesson({ course: 'phys-110' }))));
  eq('a link in a lesson file is never used', read(lesson({ url: 'https://example.com/x' })).setup.url, '');
  const named = read(lesson({ source: { study_title: '  Electric charge and Coulomb\'s law ' } })).setup;
  eq('the builder\'s topic name is kept for display, trimmed', named.studyTitle, "Electric charge and Coulomb's law");
  eq('...and fills no box: the title stays the file\'s own', named.title, read(lesson()).setup.title);
  eq('no topic name, or one that is not text, gives an empty one', [read(lesson()).setup.studyTitle, read(lesson({ source: { study_title: 7 } })).setup.studyTitle], ['', '']);
  eq('a long topic name is cut to 200 characters', read(lesson({ source: { study_title: 'x'.repeat(300) } })).setup.studyTitle.length, 200);
  check('a version 1 file still gives back no lesson', !('bundle' in F.parseTutorSetup(JSON.stringify({ format: 'prep-tutor', version: 1, slug: 'a-1', course: 'phys-215', title: 'T' }), {}).setup));
  check('a version 1 file keeps its own small limit', !F.parseTutorSetup(JSON.stringify({ format: 'prep-tutor', version: 1, slug: 'a-1', course: 'phys-215', title: 'T', pad: 'x'.repeat(200000) }), {}).ok);
}

section('a lesson PREP could not run is refused in a sentence');
for (const [what, o] of [
  ['no lesson', lesson({ tutor_bundle: null })],
  ['a lesson that is a list', lesson({ tutor_bundle: [] })],
  ['not a preflight', lesson({ settings: { assignment_type: 'homework' } })],
  ['a promised study file that is missing', lesson({ settings: { assignment_type: 'preflight', study_file: true } })],
  ...['lesson', 'model', 'cache_text', 'bundle_sha256', 'start_text', 'report_now_text', 'app_note_space'].map(k => [`no ${k}`, lesson({}, { [k]: undefined })]),
  ['a short lesson text', lesson({}, { cache_text: 'short' })],
  ['an unfilled slot in the lesson text', lesson({}, { cache_text: cache + '${x}' })],
  ['a model that is an address', lesson({}, { model: 'gemini-x/../../v1/other' })],
  ['a model of another kind', lesson({}, { model: 'gpt-9' })],
  ['a checksum that is not one', lesson({}, { bundle_sha256: 'abc' })],
  ['a pattern that does not read', lesson({}, { app_note_pattern: '(' })],
  ['a pattern that could run away', lesson({}, { app_note_pattern: '(a+)+b' })],
  ['a pattern with many repeats', lesson({}, { app_note_pattern: '.*.*.*x' })],
  ['a lesson name that is too long', lesson({}, { lesson: 'x'.repeat(101) })],
  ['a clock line with no place for the minutes', lesson({}, { clock_template: 'x' })],
  ['generation settings that are not an object', lesson({}, { generation_config: 'x' })],
  ['a close rule that is not whole', lesson({}, { close_rule: { hard_cap_tutor_turns: 2.5 } })],
  ['a close rule of zero', lesson({}, { close_rule: { hard_cap_wall_min: 0 } })],
  ['a hard stop before the report', lesson({}, { close_rule: { hard_cap_tutor_turns: 22, report_now_after_tutor_turns: 22 } })],
  ['no objectives', lesson({ objectives: [] }, { objective_keys: [] })],
  ['objectives in another order', lesson({}, { objective_keys: [{ key: 'coulomb' }, { key: 'charge' }] })],
]) check(`${what}: ${problem(o).slice(0, 70)}`, /^[A-Z].*\.$/.test(problem(o)));

section('storing the lesson');
{
  const run = async (answers, yes = true) => {
    const calls = [], asked = [];
    const db = { rpc: async (name, args) => { calls.push([name, args.p_slug, args.p_replace_open]); return answers.shift(); } };
    const r = await L.storeLesson(db, 'abc', { a: 1 }, (q) => { asked.push(q); return yes; });
    return { r, calls, asked };
  };
  let o = await run([{ data: { status: 'stored', open_conversations: 0 } }]);
  eq('stored', o.r, { status: 'stored' });
  eq('one call, and not a forced one', o.calls, [['put_tutor_bundle', 'abc', false]]);
  o = await run([{ data: { status: 'needs_confirm', open_conversations: 3 } }, { data: { status: 'replaced', open_conversations: 3 } }]);
  eq('asked, then replaced', [o.r.status, o.calls.map(c => c[2])], ['replaced', [false, true]]);
  check('the question gives the number', /^3 people have/.test(o.asked[0]));
  o = await run([{ data: { status: 'needs_confirm', open_conversations: 1 } }], false);
  eq('a no keeps the old lesson, with no second call', [o.r.status, o.calls.length], ['kept', 1]);
  check('a refusal comes back as an error', !!(await run([{ error: { message: 'x' } }])).r.error);
  check('an unknown answer is an error', !!(await run([{ data: { status: 'huh' } }])).r.error);
  const ids = Array.from({ length: 300 }, () => L.newTutorId());
  check('a new tutor id is a letter and 11 letters or digits', ids.every(i => /^[a-z][a-z0-9]{11}$/.test(i)));
  eq('and is new every time', new Set(ids).size, 300);
}

section('the one shared page');
{
  const url = T.lessonPageUrl('https://x.example/Core_Preflights/site/faculty/items.html?a=1', 'k7f2m9x1q4ab');
  eq('its address', url, 'https://x.example/Core_Preflights/site/gemini-course/lesson/tutor.html?slug=k7f2m9x1q4ab');
  check('it is a course-key tutor and the shared page', T.isCourseKeyTutorUrl(url) && T.isLessonPageUrl(url));
  check('a page made for one lesson is not the shared page', !T.isLessonPageUrl('https://x/site/gemini-course/a/b.html'));
  eq('it opens on the site the cadet is on', T.tutorOpenUrl(url, 'http://localhost:8000/site/student/lessons.html'),
    'http://localhost:8000/site/gemini-course/lesson/tutor.html?slug=k7f2m9x1q4ab');
  eq('no address off the site', [T.lessonPageUrl('https://x.example/y', 'a'), T.lessonPageUrl('bad', 'a')], ['', '']);
  const rule = sql.match(/!~ '(\/gemini-course[^']*)'/)[1];
  check('migration 097 takes that address and refuses a claude.ai one', new RegExp(rule).test(url) && !new RegExp(rule).test('https://claude.ai/public/artifacts/abc'));
  const shared = text('site/gemini-course/lesson/tutor.html');
  check('the shared page holds no lesson', /"slug": ""/.test(shared));
  const one = text('site/gemini-course/socratic-test/socratic-test-coulomb-fb2da648.html');
  const bare = (h) => h.slice(h.indexOf('<body>'));
  check('it is the same page as a one-lesson page', bare(shared) === bare(one));
  const js = text('site/js/course-tutor.js');
  check('it takes its tutor id from the address, in the shape the server takes', /get\('slug'\)/.test(js) && js.includes('/^[a-z0-9-]{3,120}$/'));
}

section('the import link');
{
  const ctx = { courses: [], currentOffering: 'o1' };
  const p = LK.parsePrefill('?new=1&id=k7f2m9x1q4ab&policy=interaction&import=1', ctx);
  check('the id is not carried', p.importFile === true && p.id === null && p.iid === null);
  eq('the form gets the Interactive tutor and no id', LK.formFromPrefill(p), { policy: 'tutor', importFile: true, withTutor: true });
  eq('an existing assignment gets only the request for a file', LK.overlayForExisting(p), { importFile: true });
  const card = LK.destinationCard({ tutorSlug: 'old-id', isNew: true }, undefined, { importFile: true });
  check('a card shows no id and no replacement it cannot know', !card.swap && !card.meta.includes('old-id') && card.selectable);
  const plain = LK.parsePrefill('?new=1&id=lesson-02&url=https://x', ctx);
  check('any other link is as it was', plain.id === 'lesson-02' && !plain.importFile && LK.formFromPrefill(plain).slug === 'lesson-02');
}

section('the Assignments page');
{
  const script = page.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
  const part = (a, b) => script.slice(script.indexOf(a), script.indexOf(b, script.indexOf(a)));
  const readLesson = part('async function readLessonFile(', 'async function courseHasNoKey(');
  check('reading a lesson file writes nothing', !/storeLesson\(|save\(\)|createItem|updateItem|\.from\(/.test(readLesson));
  check('a saved PREP tutor keeps its id', /const slug = cur && !swapOn \? cur\.slug : newTutorId\(\)/.test(readLesson));
  const save = part('async function save(', 'let rmHold');
  check('the lesson is stored after the save and only when it worked', save.indexOf('if (res.error)') < save.indexOf('storeLesson('));
  check('publishing waits for the lesson', save.indexOf('form.publish = false') > 0 && save.indexOf('storeLesson(') < save.indexOf('I.publishStep('));
  check('the objectives go with the lesson: after it is stored, and not when the old one is kept',
    save.indexOf('form.objectives = null') > 0 && save.indexOf('storeLesson(') < save.indexOf('I.saveObjectives(') && /status !== 'kept'\) \{\s+const objErr/.test(save));
  check('a slow file cannot land in another form', /if \(seq !== dropSeq/.test(readLesson));
  check('a tutor id changed by hand after the file is refused', /form\.interactiveSlug\.trim\(\) !== lesson\.slug/.test(save));
  check('a lesson that was not stored is said', /but the tutor lesson was not/.test(save));
  check('another form forgets the lesson', /function clearTutorFile\(\) \{\s+forgetLesson\(\);/.test(script));
  check('the database function is named once, in its module', !script.includes('put_tutor_bundle') && text('site/js/tutor-lesson.js').includes("rpc('put_tutor_bundle'"));
}

section('migration 097 says the same as the upload script and the page');
{
  const up = text('scripts/staging/upload_tutor_bundle.py');
  const listed = up.match(/REQUIRED = \(([\s\S]*?)\)/)[1].match(/"([a-z0-9_]+)"/g).map(s => s.slice(1, -1));
  for (const k of listed) check(`097 checks ${k}`, sql.includes(`'${k}'`));
  for (const k of ['wrap_up_after_tutor_turns', 'wrap_up_after_wall_min', 'report_now_after_tutor_turns', 'hard_cap_tutor_turns', 'hard_cap_wall_min'])
    check(`097 checks close_rule.${k}`, sql.includes(`'${k}'`));
  check('only a signed-in person may call it', /REVOKE ALL ON FUNCTION put_tutor_bundle\(text, jsonb, boolean\) FROM PUBLIC, anon, service_role, prep_app_dml, prep_app_read;\nGRANT EXECUTE ON FUNCTION put_tutor_bundle\(text, jsonb, boolean\) TO authenticated;/.test(sql));
  check('the rollback drops it', text('supabase/migrations/app/rollback/097_put_tutor_bundle_ROLLBACK.sql').includes('DROP FUNCTION put_tutor_bundle(text, jsonb, boolean);'));
}

process.exit(summary() ? 0 : 1);
