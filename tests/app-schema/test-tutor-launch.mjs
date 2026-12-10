// test-tutor-launch.mjs -- a lesson's launch button opens the right tutor, decided in ONE place (site/js/tutor-launch.js).
//
// Offline: window.db is a fake, fetch returns an invented backup manifest, no network. Every id and title is invented.
//
// What is pinned:
//   1. The helper: a /gemini-course/ page is a course-key tutor; a claude.ai address is Claude, or Gemini when a
//      cadet-key backup exists; no usable address means no tutor. A course-key page opens from the site the cadet is on.
//   2. The lesson list (student-lessons.js) gives a course-key lesson route 'course-key' and NO backup link, even when
//      the backup manifest names its slug. So the page can never show a Claude or cadet-key Gemini button for it.
//   3. No student page or student module keeps its own copy of the course-key rule. The lessons page asks the helper.

import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { check, eq, section, summary, installBrowser } from './harness.mjs';

installBrowser({ pathname: '/site/student/lessons.html' });

const ROOT = resolve(import.meta.dirname, '../..');
const FUTURE = new Date(Date.now() + 2 * 86400e3).toISOString();
const COURSE_KEY = 'https://example.github.io/Some_Repo/site/gemini-course/test-course/test-lesson-0000aaaa.html';
const CLAUDE = 'https://claude.ai/public/artifacts/00000000-0000-0000-0000-000000000000';

const T = await import('../../site/js/tutor-launch.js');

section('the helper');
{
  check('a /gemini-course/ page is a course-key tutor', T.isCourseKeyTutorUrl(COURSE_KEY));
  check('also with a query or a hash', T.isCourseKeyTutorUrl(COURSE_KEY + '?x=1') && T.isCourseKeyTutorUrl(COURSE_KEY + '#t=1'));
  check('a claude.ai address is not', !T.isCourseKeyTutorUrl(CLAUDE));
  check('a cadet-key Gemini build is not', !T.isCourseKeyTutorUrl('https://example.github.io/R/site/gemini/phys-215/x.html'));
  check('a relative or empty address is not', !T.isCourseKeyTutorUrl('/site/gemini-course/a/b.html') && !T.isCourseKeyTutorUrl(''));
  eq('route: course-key wins over a backup link', T.tutorRoute({ artifactUrl: COURSE_KEY, backupHref: 'backup.html?i=x' }), 'course-key');
  eq('route: claude.ai with a backup is gemini', T.tutorRoute({ artifactUrl: CLAUDE, backupHref: 'backup.html?i=x' }), 'gemini');
  eq('route: claude.ai with no backup is claude', T.tutorRoute({ artifactUrl: CLAUDE, backupHref: null }), 'claude');
  eq('route: no usable address is null', [T.tutorRoute({ artifactUrl: null }), T.tutorRoute({ artifactUrl: '#' }), T.tutorRoute()], [null, null, null]);
  eq('a course-key page opens from the local site',
     T.tutorOpenUrl(COURSE_KEY, 'http://localhost:8055/site/student/lessons.html?l=1'),
     'http://localhost:8055/site/gemini-course/test-course/test-lesson-0000aaaa.html');
  eq('and from a published copy under a repo path',
     T.tutorOpenUrl(COURSE_KEY, 'https://example.github.io/Other_Repo/site/student/lessons.html'),
     'https://example.github.io/Other_Repo/site/gemini-course/test-course/test-lesson-0000aaaa.html');
  eq('a folder called site above the site root does not move the cut',
     T.tutorOpenUrl('https://example.github.io/site/Repo/site/gemini-course/c/l-0000aaaa.html', 'http://localhost:8055/site/student/lessons.html'),
     'http://localhost:8055/site/gemini-course/c/l-0000aaaa.html');
  eq('a query or hash on the page that mentions /site/ does not move the cut',
     T.tutorOpenUrl(COURSE_KEY, 'http://localhost:8055/site/student/lessons.html?back=/site/x#/site/y'),
     'http://localhost:8055/site/gemini-course/test-course/test-lesson-0000aaaa.html');
  eq('the stored query and hash are kept',
     T.tutorOpenUrl(COURSE_KEY + '?v=2#k', 'http://localhost:8055/site/faculty/items.html'),
     'http://localhost:8055/site/gemini-course/test-course/test-lesson-0000aaaa.html?v=2#k');
  eq('a page outside any site folder leaves the address alone', T.tutorOpenUrl(COURSE_KEY, 'http://localhost:8055/other.html'), COURSE_KEY);
  eq('a Claude address opens unchanged', T.tutorOpenUrl(CLAUDE, 'http://localhost:8055/site/student/lessons.html'), CLAUDE);
}

// ── the lesson list, through a fake database ──
let tables = {};
function builder(table) {
  const chain = new Proxy({}, { get(_, prop) {
    if (prop === 'then') return (res, rej) => Promise.resolve({ data: tables[table] ?? [], error: null }).then(res, rej);
    return () => chain;
  } });
  return chain;
}
globalThis.window.db = { from: builder, rpc: async () => ({ data: [], error: null }) };
// The manifest names a backup for EVERY slug, so a course-key lesson that got one would show it.
globalThis.fetch = async () => ({ ok: true, json: async () => ({ schema: 1, builds: {
  'ck-0000aaaa': { path: 'gemini/x/ck.html' }, 'cl-0000bbbb': { path: 'gemini/x/cl.html' } } }) });

const L = await import('../../site/js/student-lessons.js');
const inter = (slug, url) => ({ grading_role: 'graded', available_after: null, is_visible: true, position: 0,
  activities: { id: 'act-' + slug, slug, modality: 'interactive', title: slug, content: { artifact_url: url } } });
const off = (id, title, offeringActivities) => ({
  id, points_possible: 2, grading_mode: 'effort', switch_policy: 'free', opens_at: null, due_at: FUTURE,
  due_by_day: {}, is_published: true, position: Number(id.slice(1)), course_offering_id: 'co1',
  assignments: { id: 'a' + id, slug: 's' + id, title, description: '', objectives: [], kind_id: 'k', course_id: 'c1' },
  offering_activities: offeringActivities, assignment_due_dates: [],
});
tables = {
  assignment_offerings: [
    off('o1', 'Invented course-key lesson', [inter('ck-0000aaaa', COURSE_KEY)]),
    off('o2', 'Invented Claude lesson with a backup', [inter('cl-0000bbbb', CLAUDE)]),
    off('o3', 'Invented Claude lesson, no backup', [inter('cl-0000cccc', CLAUDE)]),
  ],
  submissions: [], my_work: [], my_grades: [], extensions: [], submission_activities: [],
};
const ctx = { currentOffering: 'co1', enrollmentIds: ['e1'], sectionIds: ['s1'], sections: [], sectionsByOffering: {} };

section('the lesson list');
{
  const lessons = await L.loadLessonStatuses(ctx);
  const by = (id) => lessons.find(l => l.id === id);
  check('all three lessons are listed and launchable', ['o1', 'o2', 'o3'].every(id => by(id)?.interactiveAvailable === true));
  eq('a course-key lesson routes to the course-key tutor', by('o1').tutorRoute, 'course-key');
  eq('and gets no cadet-key backup link, though the manifest names its slug', by('o1').backupHref, null);
  eq('a Claude lesson with a build routes to Gemini', [by('o2').tutorRoute, !!by('o2').backupHref], ['gemini', true]);
  eq('a Claude lesson with no build routes to Claude', [by('o3').tutorRoute, by('o3').backupHref], ['claude', null]);
}

section('one copy of the rule');
{
  const files = [
    ...readdirSync(resolve(ROOT, 'site/student')).filter(f => f.endsWith('.html')).map(f => 'site/student/' + f),
    ...readdirSync(resolve(ROOT, 'site/js')).filter(f => /^student.*\.js$/.test(f)).map(f => 'site/js/' + f),
  ];
  const copies = files.filter(f => /gemini-course/.test(readFileSync(resolve(ROOT, f), 'utf8')));
  eq('no student page or student module names the course-key folder itself', copies, []);
  const page = readFileSync(resolve(ROOT, 'site/student/lessons.html'), 'utf8');
  check('the lessons page imports the helper', /import \{ tutorOpenUrl \} from '\.\.\/js\/tutor-launch\.js'/.test(page));
  check('the lessons page branches on the route the list computed', /l\.tutorRoute === 'course-key'/.test(page));
  check('and opens the tutor through the helper', /window\.open\(tutorOpenUrl\(url, location\.href\)/.test(page));
}
  const items = readFileSync(resolve(ROOT, 'site/faculty/items.html'), 'utf8');
  check('the faculty Launch tutor link opens through the helper too',
        /tutorOpenUrl\(artifactUrlOf\(tutor\), location\.href\)/.test(items));

section('the lessons page does not restyle the top bar');
{
  // A page rule for the launch buttons' logos (.brand-mark) once also hit the PREP logo in the top bar (nav.js uses the
  // same class): the logo box shrank to 22px under a 38px logo, the logo covered the word PREP, and the bar moved.
  const pages = readdirSync(resolve(ROOT, 'site/student')).filter(f => f.endsWith('.html'));
  const bare = pages.filter(f => /^\s*\.brand-mark/m.test(readFileSync(resolve(ROOT, 'site/student', f), 'utf8')));
  eq('no student page has a bare .brand-mark rule', bare, []);
  const page = readFileSync(resolve(ROOT, 'site/student/lessons.html'), 'utf8');
  check('the launch-button logo rule is scoped to the buttons', /\.launch-btn \.brand-mark \{/.test(page));
}

summary();
