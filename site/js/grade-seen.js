// grade-seen.js -- which graded assignments a cadet has not looked at since the grade or its feedback last changed.
//
// WHY IN THE BROWSER. PREP has no SMTP (docs/ROADMAP.md), so a cadet cannot be emailed when work is graded. The
// dashboard marks it "New" instead (feedback 7262f935, 2026-12-17). What the cadet has seen is kept in this
// browser's localStorage, not in the database: no DDL, and nothing a cadet can do here reaches anyone else. The cost
// is that a second browser or device starts over (see `seedStore`).
//
// WHAT COUNTS AS A CHANGE. A FINGERPRINT of what the cadet can see: points earned and possible, each question's
// score, status and feedback, and the instructor's note. Not `grades.updated_at`: that clock also moves when staff
// clear a flag on the rollup, which writes `diagnostic`, a column a cadet never sees. A marker for a change the
// cadet cannot find would teach them to ignore it.
//
// WHEN IT IS SEEN. When the cadet opens that assignment (student/lessons.html, which shows the grade and feedback),
// or presses "Mark all as read" on the dashboard.
//
// Pure functions first, then three that touch localStorage. Storage errors (private mode, quota) are swallowed:
// at worst the marker does not show, and nothing else on the page is affected.

/** Days back that count as new on a browser that has never stored anything. */
export const FIRST_VISIT_DAYS = 7;

/** One string for what a cadet can see of a grade. '' for no grade. Key order is fixed, so equal grades match. */
export function gradeSignature(grade) {
  if (!grade || typeof grade !== 'object') return '';
  const qs = (grade.question_scores && typeof grade.question_scores === 'object') ? grade.question_scores : {};
  const questions = Object.keys(qs).sort().map(k => {
    const q = qs[k] && typeof qs[k] === 'object' ? qs[k] : {};
    return [k, q.score ?? null, q.max ?? null, q.status ?? null, String(q.feedback ?? '')];
  });
  return JSON.stringify([
    grade.points_earned ?? null, grade.points_possible ?? null,
    String(grade.instructor_note?.text ?? ''), questions,
  ]);
}

/** When the grade last changed, as a Date, or null. The later of graded_at and updated_at. */
export function gradeChangedAt(grade) {
  const ts = [grade?.graded_at, grade?.updated_at].map(v => (v ? new Date(v).getTime() : NaN)).filter(Number.isFinite);
  return ts.length ? new Date(Math.max(...ts)) : null;
}

/**
 * The ids of the graded rows that are new. `rows` = [{ id, gradeSig, gradeChangedAt }].
 * With a store: new when the fingerprint differs from the one stored (or none is stored).
 * With no store (first visit in this browser): new when the grade changed in the last FIRST_VISIT_DAYS days,
 * so a cadet is not shown a whole term of old grades as new.
 */
export function newGradeIds(rows, store, now = new Date()) {
  const out = new Set();
  const cutoff = now.getTime() - FIRST_VISIT_DAYS * 86400000;
  for (const r of rows || []) {
    if (!r?.id || !r.gradeSig) continue;
    if (store) { if (store[r.id] !== r.gradeSig) out.add(r.id); }
    else if (r.gradeChangedAt && r.gradeChangedAt.getTime() >= cutoff) out.add(r.id);
  }
  return out;
}

/** The store a first visit writes: every graded row that is NOT new, as already seen. */
export function seedStore(rows, newIds) {
  const store = {};
  for (const r of rows || []) if (r?.id && r.gradeSig && !newIds.has(r.id)) store[r.id] = r.gradeSig;
  return store;
}

/** The localStorage key: one per cadet and course-for-a-term, so a shared browser keeps cadets apart. */
export function storeKey(studentId, offeringId) {
  return `prep.gradesSeen.v1.${studentId ?? 'me'}.${offeringId ?? ''}`;
}

/** The stored map { assignmentOfferingId: fingerprint }, or null when this browser has none. */
export function readStore(key) {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null) return null;
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch { return null; }
}

export function writeStore(key, store) {
  try { localStorage.setItem(key, JSON.stringify(store || {})); } catch { /* the marker is a convenience */ }
}

/**
 * The new ids for `rows` (ALL the cadet's graded rows in this course), writing the first-visit store when this
 * browser has none. Both pages call this before anything else, so a first visit that starts on an assignment page
 * does not leave a store holding that one assignment, which would make every other grade look new.
 */
export function syncSeen(key, rows, now = new Date()) {
  const store = readStore(key);
  const ids = newGradeIds(rows, store, now);
  if (!store) writeStore(key, seedStore(rows, ids));
  return ids;
}

/** Record rows as seen. Keeps what is stored for other rows. */
export function markSeen(key, rows) {
  const store = readStore(key) || {};
  for (const r of rows || []) if (r?.id && r.gradeSig) store[r.id] = r.gradeSig;
  writeStore(key, store);
  return store;
}
