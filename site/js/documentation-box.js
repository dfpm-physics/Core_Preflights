// documentation-box.js — the documentation statement box, drawn the same way on every student page that has one.
//
// The rule (what it is, where it is kept, why it is not a question) is in schema.js above DOCUMENTATION_KEY. This file
// only draws the box, so the typed question page (student/assignments.html) and auto-checked homework (homework.js)
// cannot drift apart. Pure strings, no DOM and no database, so a test can import it.

import { DOCUMENTATION_KEY, DOCUMENTATION_TEXT, DOCUMENTATION_MAX } from './schema.js';
import { esc } from './util.js';

/** The message shown when Submit is pressed with the box empty. */
export const DOCUMENTATION_MISSING = 'Fill in the documentation statement before you submit. If you received no help, write None.';

/**
 * The box. `readOnly` shows the saved text and no input. The textarea carries data-qid="documentation", so the typed
 * question page saves it with the other answers through the handlers it already has.
 * @param {{ value?: string, readOnly?: boolean, required?: boolean }} o
 */
export function documentationBoxHtml({ value = '', readOnly = false, required = true } = {}) {
  const v = String(value ?? '');
  const filled = v.trim() ? ' answered' : '';
  const tag = required ? ' <span class="muted" style="font-weight:400">· required, 0 pts</span>' : ' <span class="muted" style="font-weight:400">· 0 pts</span>';
  const body = readOnly
    ? (v.trim()
        ? `<div class="review-answer-box">${esc(v)}</div>`
        : `<div class="muted" style="font-style:italic;font-size:0.88em">No documentation statement.</div>`)
    : `<textarea data-qid="${DOCUMENTATION_KEY}" id="documentation-input" maxlength="${DOCUMENTATION_MAX}"
         placeholder="Example: None. Or: I talked about question 3 with a classmate; I used my textbook, section 5.2."
         aria-label="Documentation statement">${esc(v)}</textarea>`;
  return `<div class="question-block${filled}" id="qb-${DOCUMENTATION_KEY}">
    <div class="question-number">Documentation${tag}</div>
    <div class="question-text">${esc(DOCUMENTATION_TEXT)}</div>
    ${body}</div>`;
}
