// test-roster-add.mjs — how the roster screens create new cadets (site/js/faculty-roster.js, insertNewPeople).
//
// WHAT THIS DEFENDS
//   * New cadets go in with a plain insert that asks for nothing back: no upsert (ON CONFLICT) and no .select(). A
//     director who is not a site administrator is refused both, because they may not read a cadet not yet enrolled.
//   * A cadet who already exists (the primary key collides) is skipped, one cadet at a time; any other error, such as
//     another cadet's e-mail, is reported and not hidden.
//   * The import's counts come from what was created, not from what the page asked for.
//
// WHAT THIS CANNOT PROVE
//   The database rule itself, which was proved on staging as SQL (CHANGELOG 2026-12-28), or the live REST path.
import { check, eq, section, summary, installBrowser } from './harness.mjs';

installBrowser({ pathname: '/site/faculty/admin.html' });
let calls = [], answers = [];
const table = (name) => {
  const q = {
    insert(rows) { calls.push(['insert', name, rows.map((r) => r.student_id)]); return Promise.resolve(answers.shift()); },
    upsert() { calls.push(['upsert']); return q; },
    select() { calls.push(['select']); return q; },
  };
  return q;
};
globalThis.window.db = { from: table, rpc: async () => { calls.push(['rpc']); return {}; } };
const R = await import('../../site/js/faculty-roster.js');
const A = 3000990101, B = 3000990102, C = 3000990103;
const people = [A, B, C].map((student_id) => ({ student_id, name: 'Made-up Cadet' }));
const taken = { error: { code: '23505', message: 'duplicate key value violates unique constraint "students_pkey"' } };
const mail = { error: { code: '23505', message: 'duplicate key value violates unique constraint "students_email_lower_idx"' } };

section('all new');
{
  calls = []; answers = [{ error: null }];
  const r = await R.insertNewPeople(people);
  eq('one plain insert, nothing read back', calls, [['insert', 'students', [A, B, C]]]);
  check('all three reported as created', r.error === null && [A, B, C].every((id) => r.created.has(id)));
  calls = [];
  check('an empty list writes nothing', (await R.insertNewPeople([])).created.size === 0 && calls.length === 0);
}

section('one already exists');
{
  calls = []; answers = [taken, { error: null }, taken, { error: null }];
  const r = await R.insertNewPeople(people);
  eq('the list, then one cadet at a time', calls.map((c) => c[2]), [[A, B, C], [A], [B], [C]]);
  check('the existing one is skipped, the others created', r.error === null && r.created.has(A) && !r.created.has(B) && r.created.has(C));
}

section('other errors');
{
  calls = []; answers = [mail];
  const r = await R.insertNewPeople(people);
  check('another cadet\'s e-mail is reported, and nothing else is tried', r.error.code === '23505' && calls.length === 1);
  calls = []; answers = [taken, { error: null }, taken, mail];
  const s = await R.insertNewPeople(people);
  check('...also one cadet at a time, naming the cadet and what was already added',
    s.error.code === '23505' && s.error.message.includes(String(C)) && s.error.message.includes('1 cadet(s) before it')
    && s.created.has(A) && calls.length === 4, s.error && s.error.message);
  calls = []; answers = [{ error: { code: '42501', message: 'new row violates row-level security policy for table "students"' } }];
  check('a refusal is reported', (await R.insertNewPeople(people)).error.code === '42501' && calls.length === 1);
}

check('no upsert, no read-back and no database function anywhere in the add code',
  !calls.some((c) => ['upsert', 'select', 'rpc'].includes(c[0])));
process.exit(summary() ? 0 : 1);
