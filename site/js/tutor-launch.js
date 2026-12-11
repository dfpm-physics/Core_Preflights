// tutor-launch.js: which tutor a lesson's launch button opens. ONE copy of the rule, so no two pages can disagree.
//
// A lesson's interactive activity stores one address, `content.artifact_url`. Three kinds of tutor can sit behind it:
//
//   'course-key'  a page on THIS site, made by `to_gemini.py --transport course-key`, under site/gemini-course/. It
//                 talks to the course's own Gemini key through the server, so the cadet needs no key and no Claude
//                 account. It must open from the site the cadet is signed in to, because it uses that sign-in.
//   'gemini'      a published Claude artifact that ALSO has a cadet-key Gemini backup build (backup-builds.json).
//                 The Gemini build leads and Claude is offered beside it, for a cadet with a paid account.
//   'claude'      a published Claude artifact with no Gemini build. Claude is the only way in.
//
// The course-key check comes FIRST. A course-key page is not a Claude artifact, so it must never get a Claude
// button, and it has no cadet-key backup either (student-lessons.js gives it no backupHref).
//
// Pure: no DOM, no network, no import. tests/app-schema/test-tutor-launch.mjs runs it in Node.

// The path to-gemini writes: .../gemini-course/<course folder>/<slug>.html, with an optional query or hash. The one shared
// page for every lesson a director stores from the Assignments page is .../gemini-course/lesson/tutor.html?slug=<tutor id>.
const COURSE_KEY_PAGE = /\/gemini-course\/[^/?#]+\/[^/?#]+\.html(?:[?#].*)?$/i;

/** True when the address is an http(s) link at all. A lesson with no usable address has no tutor to open. */
export function isLaunchableUrl(url) {
  return /^https?:\/\//i.test(String(url || ''));
}

/** True when the address is a course-key tutor page (see the header). */
export function isCourseKeyTutorUrl(url) {
  return isLaunchableUrl(url) && COURSE_KEY_PAGE.test(String(url));
}

/** The shared tutor page for one tutor id, on the site `here` is on (a page under its `site/` folder). '' when there is none. */
export function lessonPageUrl(here, slug) {
  let page;
  try { page = new URL(String(here || '')); } catch (_e) { return ''; }
  const base = page.pathname.lastIndexOf('/site/');
  if (base < 0 || !slug) return '';
  return `${page.origin}${page.pathname.slice(0, base + 6)}gemini-course/lesson/tutor.html?slug=${encodeURIComponent(slug)}`;
}

/** True when the address is that shared page: its id and its link are PREP's own, so nobody types them. */
export function isLessonPageUrl(url) {
  return isLaunchableUrl(url) && /\/gemini-course\/lesson\/tutor\.html\?slug=/.test(String(url));
}

/**
 * Which tutor the lesson's buttons offer: 'course-key', 'gemini', 'claude', or null when there is no usable address.
 * `backupHref` is the cadet-key Gemini backup link that student-lessons.js derives, or null.
 */
export function tutorRoute({ artifactUrl, backupHref } = {}) {
  if (!isLaunchableUrl(artifactUrl)) return null;
  if (isCourseKeyTutorUrl(artifactUrl)) return 'course-key';
  return backupHref ? 'gemini' : 'claude';
}

/**
 * The address the main tutor button opens.
 *
 * A course-key page opens from the site the cadet is on, NOT from the stored address. The stored address names the
 * published copy, but the page needs the sign-in of the site the cadet is using, and this also lets a local or
 * staging copy be tested. Everything after `/site/` in the stored address is kept and put under the `site/` folder
 * of `here` (the page the cadet clicked on). Any other tutor opens at its stored address, unchanged.
 */
export function tutorOpenUrl(artifactUrl, here) {
  const url = String(artifactUrl || '');
  if (!isCourseKeyTutorUrl(url)) return url;
  let stored, page;
  try { stored = new URL(url); page = new URL(String(here || '')); } catch (_e) { return url; }
  // The LAST /site/ of each path, so a folder that is itself called "site" above the site root cannot move the cut, and
  // only the path is searched, so a query or a hash that mentions /site/ cannot either.
  const at = stored.pathname.lastIndexOf('/site/');
  const base = page.pathname.lastIndexOf('/site/');
  if (at < 0 || base < 0) return url;
  return page.origin + page.pathname.slice(0, base + 6) + stored.pathname.slice(at + 6) + stored.search + stored.hash;
}
