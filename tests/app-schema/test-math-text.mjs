// test-math-text.mjs — LaTeX in question and choice text (site/js/math-text.js). Offline: no network, no database.
//
// WHAT THIS DEFENDS
//   * The four delimiters, \( \) and $ $ inline, \[ \] and $$ $$ display, are found; everything else is text.
//   * A dollar sign: \$ is a literal $, and money such as "$5 and $10" is never read as math.
//   * A delimiter that never closes, or encloses nothing, stays exactly as written.
//   * mathHtml escapes every character, of the text and of the math source, so no input becomes markup.
//   * typesetMath renders each placeholder once, with trust off and throwOnError off, and keeps the source when KaTeX
//     cannot load or cannot render.
//   * The vendored KaTeX itself, with these options, refuses \href and \htmlClass and shows a bad formula as its source.
//
// WHAT THIS CANNOT PROVE
//   How the typeset text looks in a browser, or that every page calls typesetMath after drawing. The page wiring is
//   checked by reading the page sources below.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { check, eq, section, summary, REPO } from './harness.mjs';

const M = await import('../../site/js/math-text.js');
const parts = (t) => M.splitMath(t).map(p => p.kind === 'text' ? ['t', p.text] : [p.display ? 'D' : 'm', p.tex]);

section('the delimiters');
{
  eq('plain text is one text part', parts('A block slides.'), [['t', 'A block slides.']]);
  eq('\\( \\) is inline', parts('Speed \\(v = d/t\\) here'), [['t', 'Speed '], ['m', 'v = d/t'], ['t', ' here']]);
  eq('$ $ is inline', parts('Speed $v = d/t$ here'), [['t', 'Speed '], ['m', 'v = d/t'], ['t', ' here']]);
  eq('\\[ \\] is display', parts('Use \\[F = ma\\] now'), [['t', 'Use '], ['D', 'F = ma'], ['t', ' now']]);
  eq('$$ $$ is display', parts('Use $$F = ma$$ now'), [['t', 'Use '], ['D', 'F = ma'], ['t', ' now']]);
  eq('several pieces', parts('$a$ and $b$'), [['m', 'a'], ['t', ' and '], ['m', 'b']]);
  eq('math at the very start and end', parts('$x$'), [['m', 'x']]);
  eq('a display block may span lines', parts('$$\na+b\n$$'), [['D', '\na+b\n']]);
  eq('a backslash command inside \\( \\) does not close it', parts('\\(\\frac{1}{2}mv^2\\)'), [['m', '\\frac{1}{2}mv^2']]);
  eq('raw keeps the delimiters', M.splitMath('x \\[y\\]').find(p => p.kind === 'math').raw, '\\[y\\]');
}

section('dollar signs');
{
  eq('\\$ is a literal dollar sign', parts('It costs \\$5.'), [['t', 'It costs $5.']]);
  eq('money is not math: $5 and $10', parts('Between $5 and $10 each.'), [['t', 'Between $5 and $10 each.']]);
  eq('a $ followed by a space does not open math', parts('a $ b$'), [['t', 'a $ b$']]);
  eq('a $ preceded by a space does not close math', parts('$a $ b'), [['t', '$a $ b']]);
  eq('\\$ inside math stays for KaTeX and does not close it', parts('$\\$5 + x$'), [['m', '\\$5 + x']]);
  eq('\\$ beside real math', parts('\\$3 for $x^2$'), [['t', '$3 for '], ['m', 'x^2']]);
  eq('inline math never spans a blank line', parts('$a\n\nb$'), [['t', '$a\n\nb$']]);
  eq('a double backslash is kept, and the $ after it still opens math', parts('x\\\\$y$'), [['t', 'x\\\\'], ['m', 'y']]);
}

section('what stays as written');
{
  eq('an unclosed \\( stays', parts('see \\(x'), [['t', 'see \\(x']]);
  eq('an unclosed $$ stays', parts('$$x'), [['t', '$$x']]);
  eq('an empty \\( \\) stays', parts('\\(  \\)'), [['t', '\\(  \\)']]);
  eq('an empty $$ $$ stays', parts('$$ $$'), [['t', '$$ $$']]);
  eq('a lone backslash stays', parts('a \\ b'), [['t', 'a \\ b']]);
  eq('null and undefined are empty', [M.splitMath(null), M.splitMath(undefined)], [[], []]);
  check('hasMath', M.hasMath('$x$') && !M.hasMath('costs $5') && !M.hasMath(''));
}

section('mathHtml escapes everything');
{
  const h = M.mathHtml('<b>x</b> & $<script>$ "q"');
  check('text markup is escaped', h.startsWith('&lt;b&gt;x&lt;/b&gt; &amp; '), h);
  check('the math source is escaped in data-tex and in the shown text', h.includes('data-tex="&lt;script&gt;"') && h.includes('>$&lt;script&gt;$</span>'), h);
  check('no raw < survives anywhere outside the span tags', !/<(?!\/?span)/.test(h), h);
  check('quotes are escaped', h.includes('&quot;q&quot;'), h);
  eq('a display placeholder says so', M.mathHtml('$$a$$'), '<span class="math-tex math-display" data-tex="a" data-display="1">$$a$$</span>');
  eq('breaks turn a line break into <br> in text only', M.mathHtml('a\nb $$\nc\n$$', { breaks: true }),
    'a<br>b <span class="math-tex math-display" data-tex="\nc\n" data-display="1">$$\nc\n$$</span>');
  eq('without breaks a line break stays', M.mathHtml('a\nb'), 'a\nb');
}

section('typesetMath');
{
  const span = (tex, display = '0') => ({ dataset: { tex, display }, textContent: `$${tex}$` });
  const root = (spans) => ({ querySelectorAll: (sel) => { check('it asks only for placeholders not yet done', sel === 'span.math-tex:not([data-typeset])'); return spans.filter(s => !s.dataset.typeset); } });
  const calls = [];
  const fake = { render: (tex, el, opts) => { calls.push([tex, opts]); if (tex === 'boom') throw new Error('x'); el.textContent = `[${tex}]`; } };
  const a = span('x^2'), b = span('F=ma', '1'), c = span('boom');
  const n = await M.typesetMath(root([a, b, c]), { load: async () => fake });
  eq('two typeset, the faulty one not counted', n, 2);
  eq('the text is the rendered output', [a.textContent, b.textContent], ['[x^2]', '[F=ma]']);
  eq('a KaTeX fault keeps the source', c.textContent, '$boom$');
  check('trust is off and throwOnError is off on every call', calls.every(([, o]) => o.trust === false && o.throwOnError === false));
  eq('display follows the placeholder', calls.map(([, o]) => o.displayMode), [false, true, false]);
  calls.length = 0;
  eq('a second pass renders nothing again', await M.typesetMath(root([a, b, c]), { load: async () => fake }), 0);
  eq('and makes no KaTeX call', calls.length, 0);
  const d = span('y');
  eq('no KaTeX: nothing typeset', await M.typesetMath(root([d]), { load: async () => null }), 0);
  eq('no KaTeX: the source stays', d.textContent, '$y$');
  eq('a loader that throws is survived', await M.typesetMath(root([span('z')]), { load: async () => { throw new Error('blocked'); } }), 0);
  eq('no root is fine', await M.typesetMath(null), 0);
}

section('the vendored KaTeX with these options');
{
  const katex = createRequire(import.meta.url)(resolve(REPO, 'site/vendor/katex/katex.min.js'));
  const r = (tex, display = false) => katex.renderToString(tex, { ...M.MATH_OPTIONS, displayMode: display });
  check('a fraction renders', /katex/.test(r('\\frac{1}{2}mv^2')) && r('\\frac{1}{2}mv^2').includes('mfrac'));
  check('\\href makes no link', !/href=/.test(r('\\href{javascript:alert(1)}{x}')));
  check('\\url makes no link', !/href=/.test(r('\\url{https://example.org}')));
  check('\\htmlClass adds no class', !/class="[^"]*evil/.test(r('\\htmlClass{evil}{x}')));
  check('\\includegraphics makes no image', !/<img/.test(r('\\includegraphics{https://example.org/a.png}')));
  check('a bad formula does not throw and shows its source', (() => { const o = r('\\frac{1}{'); return /katex-error/.test(o) && o.includes('\\frac{1}{'); })());
  check('a runaway macro is stopped, not hung', (() => { const o = r('\\def\\a{\\a\\a}\\a'); return typeof o === 'string'; })());
}

section('the pages that show question text use it');
{
  const read = (rel) => readFileSync(resolve(REPO, rel), 'utf8');
  for (const [rel, what] of [
    ['site/js/homework.js', 'student homework'],
    ['site/js/faculty-questions.js', 'staff preview on the Questions page'],
  ]) check(`${what} (${rel}) builds question text with mathHtml`, /mathHtml\(/.test(read(rel)));
}

summary();
