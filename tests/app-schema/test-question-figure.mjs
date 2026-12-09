// test-question-figure.mjs — the image on an auto-graded question (site/js/question-figure.js), and the image column of
// both CSV tools (problem-file.js and planImport in faculty-questions.js). Offline: no network, no database, no Storage.
//
// WHAT THIS DEFENDS
//   * Only an https address on a host the page policy lets an image load from may be stored; anything else is refused.
//   * A CSV image cell is an address or the NAME of a chosen file; a name with no chosen file, two chosen files of one
//     name, a file that is not an image and a file over 5 MB are refused in the dry run, with the row.
//   * A refused image refuses the row, so nothing in the file is written.
//   * On Write, each named file is uploaded once and its address put in every row that names it; a failed upload
//     returns an error and fills no address.
//   * The question editor carries the image through checking, its columns and back.
//
// WHAT THIS CANNOT PROVE
//   The real upload to Storage, or the compare-and-set write of the image on the page. Those run only in a browser.

import { check, eq, section, summary, installBrowser } from './harness.mjs';

installBrowser({ pathname: '/site/faculty/questions.html' });

const here = new URL('.', import.meta.url);
const F = await import(new URL('../../site/js/question-figure.js', here).href);
const P = await import(new URL('../../site/js/problem-file.js', here).href);
const Q = await import(new URL('../../site/js/faculty-questions.js', here).href);

const SUPA = 'https://abcdefgh.supabase.co/storage/v1/object/public/lesson-figures/q/1-a.png';
const SITE = 'https://dfpm-physics.github.io/Core_Preflights/site/img/assignments/preflight-03-q3.png';
const png = (name, size = 1000) => ({ name, size, type: 'image/png' });

section('which addresses may be stored');
{
  eq('blank is fine', [F.figureUrlProblem(''), F.figureUrlProblem(null), F.figureUrlProblem('  ')], [null, null, null]);
  eq('a Supabase address is allowed', F.figureUrlProblem(SUPA), null);
  eq('this site is allowed', F.figureUrlProblem(SITE), null);
  for (const [why, url] of [
    ['http', 'http://abcdefgh.supabase.co/a.png'],
    ['another host', 'https://example.org/a.png'],
    ['a look-alike host', 'https://supabase.co.example.org/a.png'],
    ['a deeper Supabase name', 'https://a.b.supabase.co/a.png'],
    ['javascript', 'javascript:alert(1)'],
    ['data', 'data:image/png;base64,AAAA'],
    ['a user name', 'https://me:pw@abcdefgh.supabase.co/a.png'],
    ['a space', 'https://abcdefgh.supabase.co/a b.png'],
    ['a quote', 'https://abcdefgh.supabase.co/a".png'],
    ['an angle bracket', 'https://abcdefgh.supabase.co/<a>.png'],
    ['not an address', 'ramp.png'],
    ['too long', 'https://abcdefgh.supabase.co/' + 'a'.repeat(2000)],
  ]) check(`refused: ${why}`, typeof F.figureUrlProblem(url) === 'string');
}

section('a CSV image cell');
{
  eq('empty is no image', F.readFigureCell('', []), { url: null, file: null, problem: null });
  eq('an allowed address', F.readFigureCell(SUPA, []), { url: SUPA, file: null, problem: null });
  check('a refused address', F.readFigureCell('https://example.org/a.png', []).problem);
  eq('a chosen file, matched without regard to capitals', F.readFigureCell('Ramp.PNG', [png('ramp.png')]), { url: null, file: 'ramp.png', problem: null });
  check('a name with nothing chosen says to choose it', /choose that file/.test(F.readFigureCell('ramp.png', []).problem));
  check('a name not among the chosen files', /no chosen image file/.test(F.readFigureCell('ramp.png', [png('cart.png')]).problem));
  check('two chosen files of one name', /two chosen files/.test(F.readFigureCell('ramp.png', [png('ramp.png'), png('RAMP.png')]).problem));
  check('a file that is not an image', /not an image/.test(F.readFigureCell('notes.txt', [{ name: 'notes.txt', size: 10, type: 'text/plain' }]).problem));
  check('a file over 5 MB', /larger than 5 MB/.test(F.readFigureCell('big.png', [png('big.png', F.FIGURE_MAX_BYTES + 1)]).problem));
}

section('uploading the files a plan names');
{
  const plan = { toWrite: [{ columns: {}, figureFile: 'ramp.png' }, { columns: {}, figureFile: 'RAMP.png' }, { columns: { figure_url: SUPA }, figureFile: null }] };
  const calls = [];
  const r = await F.uploadPlanFigures(plan, [png('ramp.png')], async (f) => { calls.push(f.name); return { url: 'https://x.supabase.co/u/' + f.name }; });
  eq('no error', r, {});
  eq('one upload for one file named twice', calls, ['ramp.png']);
  eq('both rows get the address; the address row is kept', plan.toWrite.map(w => w.columns.figure_url),
    ['https://x.supabase.co/u/ramp.png', 'https://x.supabase.co/u/ramp.png', SUPA]);
  const bad = { toWrite: [{ columns: {}, figureFile: 'ramp.png' }] };
  const e = await F.uploadPlanFigures(bad, [png('ramp.png')], async () => ({ error: { message: 'denied' } }));
  check('a failed upload is an error that says nothing was written', /Nothing was written/.test(e.error?.message || ''));
  eq('and fills no address', bad.toWrite[0].columns.figure_url, undefined);
  const gone = await F.uploadPlanFigures({ toWrite: [{ columns: {}, figureFile: 'ramp.png' }] }, [], async () => ({ url: 'x' }));
  check('a file no longer chosen is an error', /no longer chosen/.test(gone.error?.message || ''));
}

section('Upload a problem file: the image column');
{
  check('image is a column', P.COLUMNS.includes('image'));
  const head = 'type,question,points,answer,tolerance_percent,written_by,image';
  const row = (img) => `number,A made-up question.,1,9.8,2,human,${img}`;
  const ok = P.readProblemFile([head, row(SUPA), row('ramp.png')].join('\n'), { figureFiles: [png('ramp.png')] });
  check('an address and a chosen file are accepted', ok.ok, JSON.stringify(ok.rows.map(r => r.problems)));
  eq('the address goes in the question columns', ok.toWrite[0].columns.figure_url, SUPA);
  eq('the file is named for upload', [ok.toWrite[1].figureFile, ok.toWrite[1].columns.figure_url], ['ramp.png', null]);
  const bad = P.readProblemFile([head, row('https://example.org/a.png'), row('missing.png')].join('\n'), { figureFiles: [] });
  check('a refused image refuses the file and writes nothing', !bad.ok && bad.toWrite.length === 0);
  check('both bad rows are named', bad.rows.filter(r => !r.ok).length === 2);
  const formula = P.readProblemFile([head, row('=HYPERLINK("x")')].join('\n'));
  check('a formula in the image cell is refused', !formula.ok);
  const none = P.readProblemFile([head, row('')].join('\n'));
  check('an empty image cell is fine', none.ok && none.toWrite[0].columns.figure_url == null);
}

section('Import from CSV: the image column');
{
  for (const name of ['figure_url', 'image', 'figure', 'picture']) {
    const t = `format,prompt,points,value,tol_pct,${name}\nnumeric,A made-up question.,1,9.8,2,${SUPA}\n`;
    const p = Q.planImport(t, { grading: 'auto_checked', existing: [] });
    check(`the column may be called ${name}`, p.ok && p.toWrite[0].columns.figure_url === SUPA, JSON.stringify(p.fileErrors.concat(p.rows.flatMap(r => r.problems))));
  }
  const t = 'format,prompt,points,value,tol_pct,image\nnumeric,A made-up question.,1,9.8,2,ramp.png\nnumeric,Another.,1,1,2,https://example.org/a.png\n';
  const p = Q.planImport(t, { grading: 'auto_checked', existing: [], figureFiles: [png('ramp.png')] });
  check('a bad address refuses the file', !p.ok);
  check('the refusal names the row and the image', p.rows[1].problems.some(x => /^Row 3: the image:/.test(x)), JSON.stringify(p.rows[1].problems));
  const good = Q.planImport(t.split('\n').slice(0, 2).join('\n') + '\n', { grading: 'auto_checked', existing: [], figureFiles: [png('ramp.png')] });
  check('a chosen file is named for upload', good.ok && good.toWrite[0].figureFile === 'ramp.png');
}

section('the image write after a question is saved (compare-and-set)');
{
  // A fake client that records the filters and returns the rows a real update would match.
  const fake = (rows) => {
    const log = [];
    const q = { update: (v) => { log.push(['update', v]); return q; }, eq: (c, v) => { log.push(['eq', c, v]); return q; },
      or: (f) => { log.push(['or', f]); return q; }, is: (c, v) => { log.push(['is', c, v]); return q; },
      select: async () => ({ data: rows, error: null }) };
    return { db: { from: (t) => { log.push(['from', t]); return q; } }, log };
  };
  let f = fake([{ id: 'q1' }]);
  eq('no image before: matches NULL or an empty value', [await Q.saveFigure(f.db, 'q1', '', SUPA), f.log.find(x => x[0] === 'or')],
    [{}, ['or', 'figure_url.is.null,figure_url.eq.']]);
  f = fake([{ id: 'q1' }]);
  await Q.saveFigure(f.db, 'q1', ` ${SITE}`, null);
  eq('an image before: matches it exactly as read', f.log.filter(x => x[0] === 'eq'), [['eq', 'id', 'q1'], ['eq', 'figure_url', ` ${SITE}`]]);
  eq('and removing writes null', f.log.find(x => x[0] === 'update'), ['update', { figure_url: null }]);
  f = fake([]);
  check('no row changed is an error, not a success', /not saved/.test((await Q.saveFigure(f.db, 'q1', '', SUPA)).error?.message || ''));
}

section('the question editor');
{
  const q = { ...Q.emptyQuestion('numeric'), qid: 'a1', prompt: 'A made-up question.', points: '1', figureUrl: 'https://example.org/a.png' };
  check('a refused address is a problem when saving', Q.checkQuestion(q, { grading: 'auto_checked' }).some(x => /image/i.test(x)));
  check('an allowed address is not a problem', !Q.checkQuestion({ ...q, figureUrl: SUPA }, { grading: 'auto_checked' }).some(x => /image/i.test(x)));
  eq('the columns carry the trimmed address', Q.questionColumns({ ...q, figureUrl: ` ${SUPA} ` }).figure_url, SUPA);
  eq('no image is null', Q.questionColumns({ ...q, figureUrl: '' }).figure_url, null);
}

summary();
