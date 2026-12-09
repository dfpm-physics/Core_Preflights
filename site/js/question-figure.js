// question-figure.js — the image on an auto-graded question: which addresses are allowed, and how a CSV file names one.
// Plain ES module, no imports, no DOM, no network: the Questions page and the offline tests run the same code.
//
// WHERE AN IMAGE LIVES
//   The file is uploaded to the public Storage bucket `lesson-figures` (uploadFigure in faculty-lessons.js, the same
//   uploader the written questions use), and the question keeps the file's public address in `questions.figure_url`.
//   An address typed by hand must be https and on a host every page's Content-Security-Policy lets an image load from:
//   a Supabase project (*.supabase.co) or this site (dfpm-physics.github.io). Any other host would show a broken image.
//
// IN A CSV FILE
//   The `image` column holds either such an address, or the NAME of an image file chosen in the same dialog. A name is
//   matched to the chosen files without regard to capital letters; the file is uploaded only when the questions are
//   written, and its address is put in the question then.

export const FIGURE_MAX_BYTES = 5 * 1024 * 1024;
export const FIGURE_MAX_URL = 2000;
export const FIGURE_HOSTS_TEXT = 'a Supabase address (https://….supabase.co/…) or this site (https://dfpm-physics.github.io/…)';

const hostAllowed = (h) => h === 'dfpm-physics.github.io' || /^[a-z0-9-]+\.supabase\.co$/.test(h);

/** Null when the address may be stored as a question's image, else one plain sentence saying why not. Blank is fine. */
export function figureUrlProblem(url) {
  const t = String(url ?? '').trim();
  if (!t) return null;
  if (t.length > FIGURE_MAX_URL) return `The image address is longer than ${FIGURE_MAX_URL} characters.`;
  if (/\s|["'<>\\`]/.test(t)) return 'The image address has a space or a character an address cannot hold.';
  let u;
  try { u = new URL(t); } catch { return 'The image address is not a complete address. It must start with https://.'; }
  if (u.protocol !== 'https:') return 'The image address must start with https://.';
  if (u.username || u.password) return 'The image address must not hold a user name or password.';
  if (!hostAllowed(u.hostname.toLowerCase())) return `The image must be on ${FIGURE_HOSTS_TEXT}. Upload the file instead.`;
  return null;
}

/** True when a CSV image cell is an address rather than a file name. */
export const looksLikeAddress = (cell) => /^[a-z][a-z0-9+.-]*:/i.test(String(cell ?? '').trim());

/** Null when a chosen file may be uploaded as an image, else one plain sentence. `f` is { name, size, type }. */
export function figureFileProblem(f) {
  if (!f) return 'No file.';
  if (!String(f.type || '').startsWith('image/')) return `${f.name} is not an image file.`;
  if (Number(f.size) > FIGURE_MAX_BYTES) return `${f.name} is larger than 5 MB.`;
  return null;
}

/**
 * Read one CSV image cell against the files chosen in the dialog (each { name, size, type }).
 * Returns { url, file, problem }: an address in `url`, a chosen file's name in `file` (as chosen), or a `problem`.
 */
export function readFigureCell(cell, files = []) {
  const t = String(cell ?? '').trim();
  if (!t) return { url: null, file: null, problem: null };
  if (looksLikeAddress(t)) {
    const p = figureUrlProblem(t);
    return p ? { url: null, file: null, problem: p } : { url: t, file: null, problem: null };
  }
  const hits = (files || []).filter(f => String(f.name).toLowerCase() === t.toLowerCase());
  if (!hits.length) {
    return { url: null, file: null, problem: (files || []).length
      ? `no chosen image file is called ${t}. Choose it under "Image files", or check the spelling`
      : `${t} is a file name, so choose that file under "Image files" first` };
  }
  if (hits.length > 1) return { url: null, file: null, problem: `two chosen files are called ${t}. Choose only one` };
  const p = figureFileProblem(hits[0]);
  return p ? { url: null, file: null, problem: p.replace(/\.$/, '') } : { url: null, file: hits[0].name, problem: null };
}

/**
 * Upload every file a checked plan names, once each, then put the addresses in the plan's question columns.
 * `plan.toWrite[i].figureFile` names the file; `files` are the chosen File objects; `upload(file)` returns { url } or
 * { error }. Returns { error } when any upload fails (nothing is written then), else {}.
 */
export async function uploadPlanFigures(plan, files, upload) {
  const wanted = [...new Map((plan?.toWrite || []).filter(w => w.figureFile).map(w => [w.figureFile.toLowerCase(), w.figureFile])).values()];
  const byName = new Map();
  for (const name of wanted) {
    const f = (files || []).find(x => String(x.name).toLowerCase() === name.toLowerCase());
    if (!f) return { error: { message: `The file ${name} is no longer chosen. Choose it again and check the file again.` } };
    const r = await upload(f);
    if (r?.error || !r?.url) return { error: { message: `${name} could not be uploaded: ${r?.error?.message || 'no address came back'}. Nothing was written.` } };
    byName.set(name.toLowerCase(), r.url);
  }
  for (const w of plan.toWrite || []) if (w.figureFile) w.columns.figure_url = byName.get(w.figureFile.toLowerCase());
  return {};
}
