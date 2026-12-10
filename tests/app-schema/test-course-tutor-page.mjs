// test-course-tutor-page.mjs — a course-key tutor page looks like the iPREP tutor, and keeps looking like it.
//
// Offline: reads files only. Three checks:
//   1. PART 1 of site/css/course-tutor.css is the STYLE constant of the builder's theme reference, byte for byte. A
//      theme change made there and not copied here would make the course-key page drift from every other tutor.
//   2. The generated page carries the iPREP layout (THEME_REFERENCE.md section 3): header with eyebrow, title and
//      clock; start cards with the Honor Code box and the connection light; messages; error bar with Retry; composer;
//      footer with "Submit report". And it loads course-tutor.css, not the site's own styles.css.
//   3. course-tutor.js keeps the iPREP keys (Enter sends, Shift+Enter is a new line) and the report bubble.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { check, eq, section, summary } from './mini-assert.mjs';

const REPO = resolve(import.meta.dirname, '../..');
const read = (p) => readFileSync(resolve(REPO, p), 'utf8').replace(/\r\n/g, '\n');

section('course-tutor.css — the iPREP theme, verbatim');
const theme = read('_builder/preflight-kit/sources/THEME_REFERENCE.md');
const a = theme.indexOf('const STYLE = `\n');
const b = theme.indexOf('\n`;\n', a);
check('the theme reference still has its STYLE constant', a > 0 && b > a);
const style = theme.slice(a + 'const STYLE = `\n'.length, b);
const css = read('site/css/course-tutor.css');
const p1 = css.indexOf('/* ── PART 1: the iPREP theme (verbatim) ── */\n');
const p2 = css.indexOf('\n/* ── PART 2: this page only ── */');
check('course-tutor.css has its two parts', p1 > 0 && p2 > p1);
const part1 = css.slice(p1 + '/* ── PART 1: the iPREP theme (verbatim) ── */\n'.length, p2).replace(/\n+$/, '');
check('PART 1 equals the theme reference STYLE block', part1 === style,
      'copy section 2 of _builder/preflight-kit/sources/THEME_REFERENCE.md into PART 1 again');
const part2 = css.slice(p2);
for (const reserved of ['#f0fdf4', '#86efac', '#fefce8', '#fde047', '#fef2f2', '#fecaca', '#dc2626', '#16a34a']) {
  check(`PART 2 uses no reserved color ${reserved}`, !part2.toLowerCase().includes(reserved));
}

section('the generated page — the iPREP layout');
const page = read('site/gemini-course/socratic-test/socratic-test-coulomb-fb2da648.html');
check('loads course-tutor.css', page.includes('href="../../css/course-tutor.css"'));
check('does not load the site styles.css', !page.includes('css/styles.css'));
for (const [what, needle] of [
  ['the app shell', 'class="app"'], ['the header', 'class="header"'], ['the eyebrow', 'class="eyebrow"'],
  ['the title', 'class="title"'], ['the clock', 'class="timer"'], ['the start screen', 'class="start"'],
  ['the start cards', 'class="start-card"'], ['the Honor Code box', 'class="honor-box"'],
  ['the connection light', 'class="conn-dot'], ['the messages', 'class="messages"'],
  ['the error bar', 'class="error-bar"'], ['its Retry', 'class="error-retry"'], ['the composer', 'class="composer"'],
  ['the Send button', 'class="send-btn"'], ['the footer', 'class="footer"'], ['the Submit report button', 'Submit report &rarr;'],
]) check(`has ${what}`, page.includes(needle));
eq('one Honor Code box', page.split('class="honor-box"').length - 1, 1);

section('course-tutor.js — iPREP behaviour');
const js = read('site/js/course-tutor.js');
check('Enter sends and Shift+Enter is a new line', /e\.key === 'Enter' && !e\.shiftKey/.test(js));
check('the report is a report bubble', js.includes("' report-bubble'"));
check('the typing dots', js.includes('class="typing"'));
check('math is typeset with the site KaTeX', js.includes("from './math-text.js'"));
check('the readiness flags get their callouts', js.includes("'flag-green'") && js.includes("'flag-yellow'") && js.includes("'flag-red'"));
check('Yes / No buttons under the opening question only', js.includes("['Yes', 'No']") && /list\.length !== 1 \|\| list\[0\]\.role !== 'tutor'/.test(js));
check('the answer box clears as soon as a turn is sent', /if \(!fromButton\) \{ \$\('answer'\)\.value = ''; growAnswer\(\); \}/.test(js));
check('a failed turn puts the typed answer back', /\$\('answer'\)\.value = typed;/.test(js));
check('Retry resends the LAST failed turn, not an older button press', /state\.retryText = fromButton \? text : '';/.test(js));
check('PART 2 styles the Yes / No buttons', css.includes('.quick-btn {'));

process.exit(summary() ? 0 : 1);
