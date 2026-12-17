// test-documentation.mjs — the documentation statement box (feedback d50b34f5, 2026-12-17).
//
// WHAT THIS DEFENDS
//   * The statement is kept under one key, read trimmed, and is never a question: no editor, grader or rollup module
//     names the key.
//   * The box is drawn the same on the typed question page and on auto-checked homework, escapes what the cadet typed,
//     and is read-only when asked.
//   * The typed page refuses Submit with an empty statement; the grade page keeps the statement out of the lamp counts.
//   * Homework draws no box when the page has no way to read or save one (before migration 099 is applied).
//   * Migration 099 limits the auto-checked path to the one key and keeps the statement out of the study-file test.
//
// WHAT THIS CANNOT PROVE
//   Anything live, or the DOM wiring (a browser check does that). The SQL is proven by
//   scripts/staging/test_documentation_scratch.py on a throwaway database.

import { readFileSync } from 'node:fs';
globalThis.location = { pathname: '/Core_Preflights/site/student/assignments.html', search: '' };
const { DOCUMENTATION_KEY, DOCUMENTATION_TEXT, DOCUMENTATION_MAX, documentationOf, hasAnyAnswer } = await import('../../site/js/schema.js');
const { documentationBoxHtml, DOCUMENTATION_MISSING } = await import('../../site/js/documentation-box.js');
const { renderHomework, buildView } = await import('../../site/js/homework.js');
import { check, eq, section, summary } from './mini-assert.mjs';

const src = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

section('the key and the reader');
eq('the key', DOCUMENTATION_KEY, 'documentation');
check('the text asks for the help received and says what to write when there was none',
  /help you received/.test(DOCUMENTATION_TEXT) && /write None/.test(DOCUMENTATION_TEXT));
eq('read trimmed', documentationOf({ documentation: '  None.  ' }), 'None.');
eq('blank is none', documentationOf({ documentation: '   ' }), '');
eq('no answers is none', documentationOf(null), '');
eq('a number is read as text', documentationOf({ documentation: 0 }), '0');
check('a statement alone is NOT typed work (the gradebook total and zero_non_submitters skip it too)',
  hasAnyAnswer({ documentation: 'None.' }) === false && hasAnyAnswer({ q1: ' ', documentation: 'None.' }) === false);
check('a real answer beside it still is', hasAnyAnswer({ q1: 'made up', documentation: 'None.' }) === true);
check('zero_non_submitters skips the same key',
  src('../../scripts/fall2026/zero_non_submitters.py').includes('for k, v in content.items() if k != "documentation"'));

section('the box');
const edit = documentationBoxHtml({ value: '<b>me</b>' });
check('an input that saves under the key', edit.includes(`data-qid="${DOCUMENTATION_KEY}"`) && edit.includes('id="documentation-input"'));
check('a length limit', edit.includes(`maxlength="${DOCUMENTATION_MAX}"`));
check('what the cadet typed is escaped', edit.includes('&lt;b&gt;me&lt;/b&gt;') && !edit.includes('<b>me</b>'));
check('says it is required and worth 0', /required, 0 pts/.test(edit));
check('a filled box is marked answered', edit.includes('question-block answered'));
const ro = documentationBoxHtml({ value: 'None.', readOnly: true });
check('read-only has no input', !ro.includes('<textarea') && ro.includes('None.'));
check('read-only and empty says so', documentationBoxHtml({ value: '', readOnly: true }).includes('No documentation statement.'));
check('the missing message says what to write', /write None/.test(DOCUMENTATION_MISSING));

section('the typed question page');
const page = src('../../site/student/assignments.html');
check('draws the box after the questions, in every mode',
  (page.match(/documentationBoxHtml\(/g) || []).length === 2);
const submit = page.slice(page.indexOf('async function submitAssignment'));
check('Submit stops on an empty statement before it saves or commits',
  submit.indexOf('documentationOf(answers)') > 0 && submit.indexOf('documentationOf(answers)') < submit.indexOf('saveWrittenAnswers'));

section('auto-checked homework');
const doc = { status: 'ok', attempt_limit: null, attempt_rule: 'best', questions: [] };
const item = { title: 'HW', due: null, isPast: false, pointsPossible: 1 };
const view = buildView({ item, doc, grade: null });
check('no box when the page could not read one', !renderHomework(view).includes('id="qb-documentation"'));
check('a box when it could', renderHomework({ ...view, documentation: { value: 'None.' } }).includes('id="qb-documentation"'));
check('read-only after the deadline',
  !renderHomework({ ...view, readOnly: true, documentation: { value: 'None.' } }).includes('id="documentation-input"'));
const hwPage = src('../../site/student/homework.html');
check('homework reads through my_documentation_statement and saves only the key',
  hwPage.includes("db.rpc('my_documentation_statement'") && hwPage.includes('{ [DOCUMENTATION_KEY]: text }'));
check('homework tells the autosave what is stored, so clearing a statement is sent',
  hwPage.includes('rememberWrittenAnswers(id, path.id, { [DOCUMENTATION_KEY]: docStored })')
  && src('../../site/js/student-data.js').includes('export function rememberWrittenAnswers('));
const hwJs = src('../../site/js/homework.js');
check('homework saves run one after another', hwJs.includes('docChain = docChain.then('));
check('homework locks the box when the page closes while open',
  hwJs.includes("const d = $('#documentation-input'); if (d) d.readOnly = true;") && hwJs.includes('if (view.readOnly) return;'));

section('staff pages');
const grade = src('../../site/faculty/grade.html');
check('the grade card shows it', grade.includes('documentationRow(responseMap[sid])'));
check('the lamps do not count it', grade.includes(".grade-q:not([data-effort]):not([data-doc])"));
check('the student page shows it', src('../../site/faculty/student.html').includes('r.documentation'));

section('nothing that grades or summarizes names the key');
for (const f of ['faculty-grade.js', 'faculty-rollup.js', 'free-response.js', 'faculty-items.js', 'bulk-items.js', 'faculty-lessons.js']) {
  check(`${f} does not mention it`, !/documentation/i.test(src(`../../site/js/${f}`)));
}

section('migration 099');
const m = src('../../supabase/migrations/app/099_documentation_statement.sql');
check('the auto-checked path takes the one key', m.includes("IS DISTINCT FROM ARRAY['documentation']"));
check('at most 4000 characters, the same as the box', m.includes("char_length(p_patch ->> 'documentation') > 4000") && DOCUMENTATION_MAX === 4000);
check('the study file test leaves the statement out', m.includes("THEN w.content - 'documentation'"));
const rb = src('../../supabase/migrations/app/rollback/099_documentation_statement_ROLLBACK.sql');
check('a rollback exists', rb.includes('DROP FUNCTION my_documentation_statement(uuid);'));
check('the gradebook work test leaves the statement out', m.includes("THEN sa.content - 'documentation' ELSE"));
check('the rollback puts back the 066 work test', rb.includes('CREATE OR REPLACE FUNCTION _cells_at(')
  && !rb.includes("sa.content - 'documentation'") && rb.includes("THEN sa.content ELSE '{}'::jsonb END) kv"));
const m066 = src('../../supabase/migrations/app/066_transfer_keeps_blank_state.sql').replace(/\r\n/g, '\n');
const fn = (s) => { const t = s.replace(/\r\n/g, '\n'); const a = t.indexOf('CREATE OR REPLACE FUNCTION _cells_at('); return t.slice(a, t.indexOf('\n$$;\n', a)); };
check('099 is 066\'s _cells_at with one expression changed',
  fn(m).replace("sa.content - 'documentation'", 'sa.content') === fn(m066));
check('the rollback is 066\'s _cells_at, byte for byte', fn(rb) === fn(m066));

summary();
