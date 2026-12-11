// tutor-lesson.js: store the lesson of a server-held tutor from the Assignments page.
//
// A lesson file (tutor-setup-file.js, version 2) holds the tutor's rules and the lesson text. The save of the assignment makes
// the tutor; this then stores its lesson with put_tutor_bundle (migration 097), which only a director of that course may call
// and which checks the lesson again. It never reads a lesson back: cadets must not be able to see one.
// The lesson's study file, or its absence, is stored next with put_study_file (migration 098).

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
const CHARS = LETTERS + '0123456789';

/** A new tutor id: a letter and 11 letters or digits. PREP makes one for each assignment, so one lesson file can be used twice. */
export function newTutorId() {
  const pick = (from) => {
    // Reject the bytes that would make the first characters more likely than the rest.
    const limit = 256 - (256 % from.length);
    for (;;) { const [n] = crypto.getRandomValues(new Uint8Array(1)); if (n < limit) return from[n % from.length]; }
  };
  return pick(LETTERS) + Array.from({ length: 11 }, () => pick(CHARS)).join('');
}

/** The question asked before a new lesson ends conversations that are still open. */
export function replaceQuestion(n) {
  return `${n === 1 ? '1 person has' : `${n} people have`} a conversation open on the lesson you are replacing. ` +
    'Replacing it ends those conversations, and they start over on the new lesson. Reports already written are kept. Replace it?';
}

/**
 * Store the lesson. `ask(question)` returns true or false.
 * @returns {Promise<{ status: 'stored'|'replaced'|'same'|'kept' } | { error: object }>}  'kept': the person chose the old lesson.
 */
export async function storeLesson(db, slug, bundle, ask) {
  const put = (replaceOpen) => db.rpc('put_tutor_bundle', { p_slug: slug, p_bundle: bundle, p_replace_open: replaceOpen });
  let r = await put(false);
  if (!r.error && r.data?.status === 'needs_confirm') {
    if (!ask(replaceQuestion(r.data.open_conversations))) return { status: 'kept' };
    r = await put(true);
  }
  if (r.error) return { error: r.error };
  if (!['stored', 'replaced', 'same'].includes(r.data?.status)) return { error: { message: 'The database gave an answer this page does not know.' } };
  return { status: r.data.status };
}

/**
 * Store the lesson's study file, or remove the old one when `studyFile` is null. Call it only after the lesson itself is stored.
 * @returns {Promise<{ status: 'stored'|'replaced'|'same'|'removed'|'none' } | { error: object }>}
 */
export async function storeStudyFile(db, slug, studyFile) {
  const r = await db.rpc('put_study_file', { p_slug: slug, p_study: studyFile || null });
  if (r.error) return { error: r.error };
  if (!['stored', 'replaced', 'same', 'removed', 'none'].includes(r.data?.status)) return { error: { message: 'The database gave an answer this page does not know.' } };
  return { status: r.data.status };
}
