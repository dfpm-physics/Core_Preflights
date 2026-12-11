// study-file.js: the study file of a tutor lesson, for a cadet who has submitted the assignment.
//
// A lesson file can hold a study file: Markdown with the worked answers, which a cadet may give to any AI to study with. The
// database keeps it in a table nobody can read through the API (migration 098). get_study_file hands it to the signed-in cadet
// only when that cadet's submission for the assignment is committed, by either path. So this module only asks; it decides nothing.

export const STUDY_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}\.md$/;

/**
 * The cadet's study file for one assignment, or null (not submitted, no study file, or a database without migration 098).
 * @returns {Promise<{ filename: string, markdown: string } | null>}
 */
export async function loadStudyFile(db, offeringId) {
  if (!offeringId) return null;
  const { data, error } = await db.rpc('get_study_file', { p_assignment_offering: offeringId });
  if (error || data?.status !== 'ok') return null;
  if (typeof data.markdown !== 'string' || !data.markdown) return null;
  // The name becomes a file name on the cadet's computer, so only the shape the database allows is used.
  const filename = typeof data.filename === 'string' && STUDY_NAME_RE.test(data.filename) ? data.filename : 'study-file.md';
  return { filename, markdown: data.markdown };
}

/** Save the study file on the cadet's computer. Nothing is opened or run: it is a plain text download. */
export function downloadStudyFile(file, doc = globalThis.document) {
  const blob = new Blob([file.markdown], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = doc.createElement('a');
  a.href = url;
  a.download = file.filename;
  a.rel = 'noopener';
  doc.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
