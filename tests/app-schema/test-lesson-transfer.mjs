// test-lesson-transfer.mjs — "Send to iPREP": a lesson file sent by the lesson builder inside a link's #fragment, and the link to
// the builder on the Assignments page. Offline: the real module on made-up lessons, packed here the way the builder packs them.
//
// WHAT THIS DEFENDS
//   * The fragment leaves the address at once and is kept for this tab only, so it survives a sign-in.
//   * A packed lesson unpacks to the same text; any other format, broken data, a lesson over the file limit and text that is
//     not UTF-8 are refused in a sentence, and the unpacking stops at the limit.
//   * The page takes the fragment before sign-in is checked, reads the lesson once, into the form the person chose, offers
//     only preflights for it, and saves nothing on its own.
//   * The builder link opens in a new tab and is offered on a preflight's tutor only.
//
// WHAT THIS CANNOT PROVE
//   A real sign-in round trip in a browser, and a link from the real builder. Both need a person signed in.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { check, eq, section, summary, REPO } from './harness.mjs';

const T = await import('../../site/js/lesson-transfer.js');
globalThis.window ??= globalThis;                    // faculty-items.js reads window.db; nothing here reaches it
globalThis.window.db ??= { from: () => { throw new Error('no database in this test'); } };
const text = (p) => readFileSync(resolve(REPO, p), 'utf8').replace(/\r\n/g, '\n');

async function gzip(bytes) {
  const out = await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  return new Uint8Array(out);
}
const b64url = (u8) => Buffer.from(u8).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const pack = async (s) => 'gz1.' + b64url(await gzip(new TextEncoder().encode(s)));

function fakes(hash, { failStore = false } = {}) {
  const store = new Map();
  const calls = [];
  const loc = { hash, pathname: '/site/faculty/items.html', search: '?import=1&policy=interaction&id=k7f2m9x1q4ab' };
  const storage = {
    setItem: (k, v) => { if (failStore) throw new Error('QuotaExceededError'); store.set(k, v); },
    getItem: (k) => store.get(k) ?? null, removeItem: (k) => store.delete(k),
  };
  const hist = { replaceState: (...a) => calls.push(a) };
  return { loc, storage, hist, store, calls };
}

section('the fragment leaves the address and is kept for this tab, with its query and time');
{
  const Q = '?import=1&policy=interaction&id=k7f2m9x1q4ab';
  const T0 = 1_000_000;
  let f = fakes('');
  eq('no fragment: nothing', T.takeFragment(f.loc, f.storage, f.hist, T0), 'none');
  eq('...and the address is left alone', f.calls.length, 0);
  f = fakes('#other=1');
  eq('another fragment: nothing', T.takeFragment(f.loc, f.storage, f.hist, T0), 'none');
  f = fakes('#prep-tutor=gz1.abc');
  eq('kept', T.takeFragment(f.loc, f.storage, f.hist, T0), 'kept');
  eq('the address keeps its query and loses the fragment', f.calls, [[null, '', '/site/faculty/items.html' + Q]]);
  eq('given back to the same query (the sign-in brings the person back to it)', T.pendingTransfer(Q, f.storage, T0 + 60_000), 'gz1.abc');
  eq('not to another query', T.pendingTransfer('?import=1&policy=interaction', f.storage, T0), '');
  eq('not once it is too old', T.pendingTransfer(Q, f.storage, T0 + T.MAX_AGE_MS), '');
  eq('a reload of the same import link keeps it', [T.takeFragment({ ...f.loc, hash: '' }, f.storage, f.hist, T0), T.pendingTransfer(Q, f.storage, T0)], ['none', 'gz1.abc']);
  T.takeFragment({ ...f.loc, hash: '', search: '?a=123' }, f.storage, f.hist, T0);
  eq('any visit that is not an import link puts it down', T.pendingTransfer(Q, f.storage, T0), '');
  f = fakes('#prep-tutor=gz1.abc');
  T.takeFragment(f.loc, f.storage, f.hist, T0);
  T.dropTransfer(f.storage);
  eq('dropped', T.pendingTransfer(Q, f.storage, T0), '');
  f = fakes('#prep-tutor=gz1.abc');
  f.loc.search = '';
  eq('a fragment without import=1 is taken off and not kept', [T.takeFragment(f.loc, f.storage, f.hist, T0), f.calls.length, f.store.size], ['ignored', 1, 0]);
  f = fakes('#prep-tutor=' + 'a'.repeat(T.MAX_LINK_CHARS + 1));
  eq('too long: not kept, and still taken off the address', [T.takeFragment(f.loc, f.storage, f.hist, T0), f.calls.length, f.store.size], ['too-large', 1, 0]);
  f = fakes('#prep-tutor=gz1.new', { failStore: true });
  f.store.set(T.STORE_KEY, JSON.stringify({ search: Q, at: T0, value: 'gz1.old' }));
  eq('a browser that will not keep it is said', T.takeFragment(f.loc, f.storage, f.hist, T0), 'not-kept');
  eq('...the address still loses it', f.calls.length, 1);
  eq('...and an older lesson does not stand in for it', T.pendingTransfer(Q, f.storage, T0), '');
}

section('a packed lesson unpacks to the same text');
{
  const lesson = JSON.stringify({ format: 'prep-tutor', version: 2, slug: 'k7f2m9x1q4ab', note: 'Ünïcode ✓ and "quotes"', pad: 'x'.repeat(5000) });
  const u = await T.unpackTransfer(await pack(lesson));
  check('ok', u.ok);
  eq('the same text', u.text, lesson);
}

section('anything else is refused in a sentence');
{
  const sentence = (r) => !r.ok && /^[A-Z].*\.$/.test(r.problem);
  const good = await pack('{"a":1}');
  for (const [what, value] of [
    ['another format', 'gz2.' + good.slice(4)],
    ['no format', good.slice(4)],
    ['nothing after the format', 'gz1.'],
    ['characters base64url does not use', 'gz1.ab+c/d='],
    ['a length base64 cannot have', 'gz1.a'],
    ['data that is not gzip', 'gz1.' + b64url(new TextEncoder().encode('plain text, not packed'))],
    ['gzip cut short', good.slice(0, good.length - 12)],
  ]) check(`${what}`, sentence(await T.unpackTransfer(value)));
  const bomb = await pack('0'.repeat(2000001));
  check('a lesson over the 2,000,000-byte limit, though its link is short', bomb.length < 10000 && /too large/.test((await T.unpackTransfer(bomb)).problem));
  const notUtf8 = 'gz1.' + b64url(await gzip(new Uint8Array([0x7b, 0xff, 0xfe, 0x7d])));
  check('text that is not UTF-8', sentence(await T.unpackTransfer(notUtf8)));
}

section('the Assignments page');
{
  const page = text('site/faculty/items.html');
  const script = page.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
  check('the fragment is taken before sign-in is checked', script.indexOf('LT.takeFragment()') > 0 && script.indexOf('LT.takeFragment()') < script.indexOf('await bootstrap('));
  const ask = script.slice(script.indexOf('function askForLessonFile('), script.indexOf('function showFileNote('));
  check('the lesson is read once, as a dropped file is, then put down', /const text = transferText;\s+dropSent\(\);/.test(ask) && /readTutorText\(text, dropSeq\)/.test(ask));
  check('putting it down clears memory and storage', /function dropSent\(\) \{ transferText = null; sentValue = ''; LT\.dropTransfer\(\); \}/.test(script));
  check('the kept lesson is read before a prefill link clears the query', script.indexOf('LT.pendingTransfer(location.search)') < script.indexOf('await bootstrap('));
  check('closing the chooser puts it down', /wireModalDismiss\(document\.getElementById\('dest-modal'\), \(\) => \{ \$\('dest-modal'\)\.classList\.remove\('open'\); dropSent\(\); \}\)/.test(script));
  check('reading it writes nothing', !/storeLesson\(|storeStudyFile\(|save\(|\.rpc\(|\.from\(/.test(ask));
  const sent = script.slice(script.indexOf('async function showSentLesson('), script.indexOf('function renderDestOffering('));
  check('a lesson for another course is said and kept, so choosing that course reads it again', /if \(!r\.ok\) \{ \$\('dest-sub'\)\.textContent = r\.problem; return; \}/.test(sent));
  check('a link that cannot be unpacked is said and put down', /if \(!u\.ok\) \{ \$\('dest-sub'\)\.textContent = u\.problem; dropSent\(\); return; \}/.test(sent));
  check('the chooser names the lesson and asks the director to check it', /Check that it is the one you built/.test(sent));
  check('a lesson with no title is named by its topic (source.study_title)', /const name = r\.setup\.title \|\| r\.setup\.studyTitle;/.test(sent) && /lesson\$\{name \?/.test(sent));
  check('its objectives are shown as text, never as HTML', /li\.textContent = o\.label/.test(sent) && !/innerHTML/.test(sent));
  const note = script.slice(script.indexOf('function noteTransfer('), script.indexOf('/* Which paths an item holds'));
  check('somebody who directs no course cannot keep it; a director of another course can', /if \(!authorable\(\)\.length\) dropSent\(\);/.test(note) && /noteTransfer\(\); return handleQuery\(\);/.test(script));
  check('a lesson that replaces the one on a PREP tutor says so', /keepPage \? \['This replaces the lesson \(and any study file\)/.test(script));
  check('only typed work is offered for it', /prefill\.importFile \? vm\.items\.filter\(lessonKind\)/.test(script) && /I\.takesLessonFile\(vm\.kinds\.find\(k => k\.id === it\.kindId\)\)/.test(script));
  check('a new assignment for it starts on a kind that is typed work', /lay\?\.importFile && vm\.kinds\.find\(I\.takesLessonFile\)/.test(script));
  check('a file dropped by hand still goes the same way', /return readTutorText\(text, seq\);/.test(script));
  const link = page.match(/<a id="i-builder"[^>]*>/)?.[0] || '';
  check('the builder link opens in a new tab', /href="https:\/\/claude\.ai\/artifact\/1zMvEGoDiBsg5fFaCvx8UT"/.test(link) && /target="_blank"/.test(link) && /rel="noopener"/.test(link));
  check('the link is a button named for the iPREP lesson builder', /class="btn btn-secondary btn-sm"/.test(link) && /Open the iPREP lesson builder/.test(page));
  check('it is offered on the tutor of typed work only', /\$\('i-builder-wrap'\)\.style\.display = tutorOn && !locked && I\.takesLessonFile\(currentKind\(\)\)/.test(script));
}

section('which kinds take a lesson file: by their stored default, never their id');
{
  const I = await import('../../site/js/faculty-items.js');
  const seeded = [...text('supabase/migrations/app/026_assignment_kinds_seed.sql').matchAll(/\('([a-z_]+)',\s*'[^']*',\s*\d+,\s*'[A-Z]+',\s*'([a-z_]+)',\s*'([a-z_]+)'\)/g)]
    .map(m => ({ id: m[1], default_delivery: m[2], default_grading: m[3] }));
  eq('of the seven kinds as 026 seeded them, two were typed work', seeded.filter(I.takesLessonFile).map(k => k.id), ['preflight', 'case_study']);
  // 094 (on staging since 2026-12-09) makes a case study work done elsewhere, like a group project. Applied here as it applies.
  const m094 = text('supabase/migrations/app/094_case_study_done_elsewhere.sql');
  check('094 moves the case study to done elsewhere', /SET default_delivery = 'elsewhere', default_grading = 'imported'\s+WHERE id = 'case_study'/.test(m094));
  const after094 = seeded.map(k => (k.id === 'case_study' ? { ...k, default_delivery: 'elsewhere', default_grading: 'imported' } : k));
  eq('after 094, the preflight alone takes a lesson file', after094.filter(I.takesLessonFile).map(k => k.id), ['preflight']);
  check('a kind whose default is the tutor', I.takesLessonFile({ default_delivery: 'interactive_tutor', default_grading: 'effort' }));
  check('no kind', !I.takesLessonFile(null));
}

process.exit(summary() ? 0 : 1);
