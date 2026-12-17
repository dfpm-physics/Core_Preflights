// test-grade-seen.mjs -- the cadet dashboard's "New" marker for graded work (site/js/grade-seen.js, feedback
// 7262f935). Offline and pure, with a Map standing in for localStorage. Every value below is invented.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { check, eq, section, summary } from './harness.mjs';

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};

const G = await import('../../site/js/grade-seen.js');
const ROOT = resolve(import.meta.dirname, '../..');
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');

const grade = (over = {}) => ({
  points_earned: 1, points_possible: 2, is_finalized: true,
  question_scores: { q2: { score: 1, max: 1, status: 'full', feedback: '' }, q3: { score: 0, max: 1, status: 'zero', feedback: 'No answer.' } },
  instructor_note: null, graded_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z', ...over,
});
const NOW = new Date('2026-12-17T12:00:00Z');

section('the fingerprint is what a cadet can see');
{
  eq('no grade has no fingerprint', G.gradeSignature(null), '');
  eq('equal grades match whatever the key order', G.gradeSignature(grade()),
    G.gradeSignature(grade({ question_scores: { q3: { feedback: 'No answer.', status: 'zero', max: 1, score: 0 }, q2: { status: 'full', score: 1, max: 1, feedback: '' } } })));
  check('a new score changes it', G.gradeSignature(grade()) !== G.gradeSignature(grade({ points_earned: 2 })));
  check('new feedback changes it', G.gradeSignature(grade()) !== G.gradeSignature(grade({
    question_scores: { ...grade().question_scores, q3: { score: 0, max: 1, status: 'zero', feedback: 'See the reading, p. 4.' } } })));
  check('an instructor note changes it', G.gradeSignature(grade()) !== G.gradeSignature(grade({ instructor_note: { text: 'Good work.' } })));
  eq('a staff-only change (updated_at moves, diagnostic not selected) does not', G.gradeSignature(grade()),
    G.gradeSignature(grade({ updated_at: '2026-12-16T09:00:00Z', diagnostic: { flags: ['x'] } })));
  eq('changed-at is the later of graded_at and updated_at',
    G.gradeChangedAt(grade({ updated_at: '2026-12-05T00:00:00Z' })).toISOString(), '2026-12-05T00:00:00.000Z');
  eq('no dates gives null', G.gradeChangedAt({}), null);
}

section('which rows are new');
{
  const row = (id, g, changed) => ({ id, gradeSig: G.gradeSignature(g), gradeChangedAt: new Date(changed) });
  const rows = [row('a', grade(), '2026-12-01T00:00:00Z'), row('b', grade({ points_earned: 2 }), '2026-12-15T00:00:00Z')];
  eq('first visit in a browser: only the last 7 days are new', [...G.newGradeIds(rows, null, NOW)], ['b']);
  eq('with a store: a row stored with the same fingerprint is not new', [...G.newGradeIds(rows, { a: rows[0].gradeSig, b: rows[1].gradeSig }, NOW)], []);
  eq('with a store: a changed fingerprint is new, however old the grade', [...G.newGradeIds(rows, { a: 'old', b: rows[1].gradeSig }, NOW)], ['a']);
  eq('with a store: a row never stored is new', [...G.newGradeIds(rows, { b: rows[1].gradeSig }, NOW)], ['a']);
  eq('a row with no fingerprint (not graded) is never new', [...G.newGradeIds([{ id: 'c', gradeSig: '' }], {}, NOW)], []);
  eq('the first-visit store holds every row that is not new', G.seedStore(rows, new Set(['b'])), { a: rows[0].gradeSig });
}

section('the store in localStorage');
{
  mem.clear();
  const key = G.storeKey(3000990009, 'off-1');
  check('one key per cadet and course', key !== G.storeKey(3000990010, 'off-1') && key !== G.storeKey(3000990009, 'off-2'));
  const row = (id, g, changed) => ({ id, gradeSig: G.gradeSignature(g), gradeChangedAt: new Date(changed) });
  const rows = [row('a', grade(), '2026-12-01T00:00:00Z'), row('b', grade({ points_earned: 2 }), '2026-12-15T00:00:00Z')];
  eq('first sync: b is new, and the store is written', [...G.syncSeen(key, rows, NOW)], ['b']);
  eq('the written store holds a only', Object.keys(G.readStore(key)), ['a']);
  eq('a second sync gives the same answer', [...G.syncSeen(key, rows, NOW)], ['b']);
  G.markSeen(key, [rows[1]]);
  eq('opening b marks it read', [...G.syncSeen(key, rows, NOW)], []);
  const changed = [rows[0], row('b', grade({ points_earned: 2, instructor_note: { text: 'Regraded.' } }), '2026-12-16T00:00:00Z')];
  eq('new feedback on b makes it new again', [...G.syncSeen(key, changed, NOW)], ['b']);
  mem.set(key, '{not json');
  eq('a damaged store reads as none, and nothing throws', G.readStore(key), null);
  const throwing = globalThis.localStorage;
  globalThis.localStorage = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  let ok = true;
  try { G.syncSeen(key, rows, NOW); G.markSeen(key, rows); } catch { ok = false; }
  check('storage that refuses never breaks the page', ok);
  globalThis.localStorage = throwing;
}

section('the pages use it');
{
  const dash = read('site/student/dashboard.html');
  check('the dashboard reads the new set before drawing', /syncSeen\(seenKey, vm\.graded/.test(dash));
  check('the dashboard marks new rows and can mark all as read', /new-badge/.test(dash) && /id="graded-read-all"/.test(dash) && /markSeen\(seenKey, vm\.graded\)/.test(dash));
  const lessons = read('site/student/lessons.html');
  check('opening a graded assignment marks it read', /if \(l\.gradeSig && !l\.homeworkHref\) markSeen\(seenKey\(\), \[l\]\)/.test(lessons));
  check('an auto-checked set is marked read when its homework link is followed, where the feedback is',
    /getElementById\('homework-link'\)\?\.addEventListener\('click', \(\) => markSeen\(seenKey\(\), \[l\]\)\)/.test(lessons));
  check('the assignment page syncs the whole list first', /syncSeen\(seenKey\(\), list\.filter\(l => l\.gradeSig\)\)/.test(lessons));
  const loader = read('site/js/student-lessons.js');
  check('only a GRADED row gets a fingerprint', /gradeSig: state === STATE\.GRADED \? gradeSignature\(item\.grade\) : ''/.test(loader));
}

process.exit(summary() ? 0 : 1);
