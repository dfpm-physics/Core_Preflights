// math-text.js — LaTeX inside question text and choice text, typeset with the vendored KaTeX.
// Plain ES module. Its only import is loadKatex from symbolic-view.js, which loads site/vendor/katex once.
//
// THE RULE (the help page "Setting up an assignment" says the same in plain words)
//   Inline math:   \( ... \)   or   $ ... $
//   Display math:  \[ ... \]   or   $$ ... $$
//   A dollar sign: write \$ to show a $ in ordinary text. Inside math, \$ is KaTeX's own dollar sign.
//   A single $ opens math only when the next character is not a space, and closes only at a $ that follows a character
//   that is not a space and is not followed by a digit. So "costs $5 and $10" stays text: the second $ is followed by a
//   digit, and the text stays as written. A delimiter that never closes, or encloses nothing, stays as written.
//   Everything else is ordinary text and is always escaped. Nothing here turns text into HTML.
//
// SAFETY
//   splitMath and mathHtml are pure. mathHtml escapes every character of the text and the math source; math becomes a
//   <span class="math-tex"> that holds its own source as text (data-tex) and shows that source until KaTeX replaces it.
//   typesetMath renders each span with katex.render, trust OFF (no \href, \url, \includegraphics, \htmlClass ...),
//   throwOnError OFF, and limits on macro expansion and size. If KaTeX cannot load or a formula cannot be read, the
//   span keeps showing the source as plain text. The answer key is never involved.

import { loadKatex } from './symbolic-view.js';

export const MATH_OPTIONS = Object.freeze({ throwOnError: false, trust: false, strict: 'ignore', maxExpand: 200, maxSize: 20, output: 'htmlAndMathml' });

const escHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const isSpace = (c) => c === undefined || /\s/.test(c);
const isDigit = (c) => c !== undefined && c >= '0' && c <= '9';

/** Index of `close` at or after `from`, skipping a \$ (an escaped dollar) when the close is a dollar. -1 if none. */
function findClose(s, close, from) {
  for (let j = from; j <= s.length - close.length; j++) {
    if (s.startsWith(close, j)) return j;
    if (s[j] === '\\') j++;                               // \x is one unit inside math: \$ and \\ never close anything
  }
  return -1;
}

/** Closing $ of inline math opened at `open` (the index of the $), by the rule above. -1 if none. */
function findInlineDollar(s, open) {
  for (let j = open + 1; j < s.length; j++) {
    const c = s[j];
    if (c === '\\') { j++; continue; }
    if (c === '\n' && s[j + 1] === '\n') return -1;       // math never spans a blank line
    if (c !== '$') continue;
    if (s[j + 1] === '$') return -1;                      // $x$$ is not inline math
    if (isSpace(s[j - 1]) || isDigit(s[j + 1])) return -1;
    return j;
  }
  return -1;
}

/**
 * Split text into ordinary text and math. Returns [{ kind: 'text', text } | { kind: 'math', tex, display, raw }].
 * `raw` is the math exactly as written, delimiters included, so a failed typeset can show it.
 */
export function splitMath(text) {
  const s = String(text ?? '');
  const out = [];
  let buf = '';
  const pushText = () => { if (buf) { out.push({ kind: 'text', text: buf }); buf = ''; } };
  const pushMath = (tex, display, raw) => { pushText(); out.push({ kind: 'math', tex, display, raw }); };
  let i = 0;
  while (i < s.length) {
    const c = s[i], n = s[i + 1];
    if (c === '\\' && n === '\\') { buf += '\\\\'; i += 2; continue; }   // \\ is one unit, so a $ after it is not escaped
    if (c === '\\' && n === '$') { buf += '$'; i += 2; continue; }
    if (c === '\\' && (n === '(' || n === '[')) {
      const close = n === '(' ? '\\)' : '\\]';
      const j = findClose(s, close, i + 2);
      if (j !== -1 && s.slice(i + 2, j).trim()) { pushMath(s.slice(i + 2, j), n === '[', s.slice(i, j + 2)); i = j + 2; continue; }
      buf += c + n; i += 2; continue;
    }
    if (c === '$' && n === '$') {
      const j = findClose(s, '$$', i + 2);
      if (j !== -1 && s.slice(i + 2, j).trim()) { pushMath(s.slice(i + 2, j), true, s.slice(i, j + 2)); i = j + 2; continue; }
      buf += '$$'; i += 2; continue;
    }
    if (c === '$' && !isSpace(n)) {
      const j = findInlineDollar(s, i);
      if (j !== -1) { pushMath(s.slice(i + 1, j), false, s.slice(i, j + 1)); i = j + 1; continue; }
    }
    buf += c; i++;
  }
  pushText();
  return out;
}

/** True when the text holds at least one piece of math by the rule above. */
export const hasMath = (text) => splitMath(text).some(p => p.kind === 'math');

/**
 * Escaped HTML for text that may hold math. Ordinary text is escaped (and, with `breaks`, a line break becomes <br>).
 * Each piece of math becomes a placeholder span that shows its own source until typesetMath replaces it.
 */
export function mathHtml(text, { breaks = false } = {}) {
  return splitMath(text).map(p => {
    if (p.kind === 'text') { const e = escHtml(p.text); return breaks ? e.replace(/\r?\n/g, '<br>') : e; }
    return `<span class="math-tex${p.display ? ' math-display' : ''}" data-tex="${escHtml(p.tex)}" data-display="${p.display ? '1' : '0'}">${escHtml(p.raw)}</span>`;
  }).join('');
}

/**
 * Typeset every placeholder inside `root` that is not done yet. Loads KaTeX on first use. Returns the number typeset.
 * A placeholder KaTeX cannot render keeps its source as plain text. Never throws.
 */
export async function typesetMath(root, { load = loadKatex } = {}) {
  try {
    const spans = root && typeof root.querySelectorAll === 'function' ? [...root.querySelectorAll('span.math-tex:not([data-typeset])')] : [];
    if (!spans.length) return 0;
    const katex = await load();
    if (!katex || typeof katex.render !== 'function') return 0;
    let done = 0;
    for (const el of spans) {
      if (el.dataset.typeset) continue;
      const tex = el.dataset.tex || '';
      const raw = el.textContent;
      el.dataset.typeset = '1';
      try {
        el.textContent = '';
        katex.render(tex, el, { ...MATH_OPTIONS, displayMode: el.dataset.display === '1' });
        done++;
      } catch {
        el.textContent = raw;                             // throwOnError is off, so this is a KaTeX fault, not a typo
      }
    }
    return done;
  } catch { return 0; }
}

const PENDING = 'span.math-tex:not([data-typeset])';
const holdsPending = (n) => n && n.nodeType === 1 && (n.matches?.(PENDING) || !!n.querySelector?.(PENDING));

/**
 * For a page that redraws parts of itself in many places (grading, reports): typeset now, and again whenever new
 * placeholders are added anywhere under `root`. Returns the observer, or null where there is none. Never throws.
 */
export function watchMath(root = globalThis.document?.body, { load = loadKatex } = {}) {
  try {
    if (!root) return null;
    typesetMath(root, { load });
    if (typeof globalThis.MutationObserver !== 'function') return null;
    let queued = false;
    const mo = new globalThis.MutationObserver((records) => {
      if (queued || !records.some(r => [...r.addedNodes].some(holdsPending))) return;
      queued = true;
      Promise.resolve().then(() => { queued = false; typesetMath(root, { load }); });
    });
    mo.observe(root, { childList: true, subtree: true });
    return mo;
  } catch { return null; }
}
