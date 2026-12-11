// tutor-setup-file.js: read a tutor setup file (format "prep-tutor", version 1 or 2) and check it, in plain sentences.
//
// The format is written down in docs/contracts/TUTOR-SETUP-FILE.md. This module only READS and CHECKS: it never touches the page,
// the database or the network, and it saves nothing. The page puts what it returns into the tutor boxes and the director saves.
//
// The rules are the ones the form already enforces, so a file cannot do what typing could not:
//   * the id is lowercase letters, numbers and hyphens (checkForm in faculty-items.js);
//   * the link, when there is one, starts with http:// or https://;
//   * the title is at most 200 characters, the description at most 500 (the box limits);
//   * the assignment number is a whole number from 0 to 32767.
// A file for another course is refused: a tutor id is that course's address, and putting it in the wrong course is a quiet mistake.
//
// VERSION 2 is a LESSON FILE. It also holds the whole lesson (`tutor_bundle`: the tutor's rules and the lesson text) for a tutor
// that runs on the PREP server with the course's own AI key. Its course, title and lesson number are optional, because the
// director sets them on the Assignments page. The checks here say what is wrong before a save; the database function that stores
// the lesson (put_tutor_bundle, migration 097) checks it again, because a browser can send anything.
//
// A lesson file can also hold a STUDY FILE (Markdown with the worked answers). It is stored with put_study_file (migration 098),
// and a cadet can download it only after submitting the assignment (get_study_file checks that on the server).

export const SETUP_FORMAT = 'prep-tutor';
export const SETUP_VERSIONS = [1, 2];
export const MAX_FILE_BYTES = 2000000;          // a lesson file (version 2)
export const MAX_V1_BYTES = 100 * 1024;         // version 1 holds a few short fields
export const MAX_OBJECTIVES = 20;
export const MAX_STUDY_BYTES = 500000;          // the limit put_study_file (migration 098) enforces
export const STUDY_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}\.md$/;

const SLUG_RE = /^[a-z0-9-]+$/;
const KEY_RE = /^[a-z0-9][a-z0-9_-]*$/i;
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const refuse = (problem) => ({ ok: false, problem });

/**
 * @param {string} text           the file's text
 * @param {{ course?: string }} page   the course code the page is on (compared without regard to case)
 * @returns {{ ok: true, setup: object } | { ok: false, problem: string }}
 */
export function parseTutorSetup(text, page = {}) {
  if (typeof text !== 'string' || !text.trim()) return refuse('The file is empty.');
  if (text.length > MAX_FILE_BYTES) return refuse('The file is too large to be a tutor setup file.');
  let doc;
  try { doc = JSON.parse(text.replace(/^﻿/, '')); } catch { return refuse('That file could not be read as a tutor setup file. It is not valid JSON.'); }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return refuse('That is not a tutor setup file. It should hold one object.');
  if (doc.format !== SETUP_FORMAT) return refuse(`That is not a tutor setup file. Its "format" should be "${SETUP_FORMAT}".`);
  if (!SETUP_VERSIONS.includes(doc.version)) return refuse(`This file is version ${String(doc.version)}. This page reads versions ${SETUP_VERSIONS.join(' and ')} only.`);
  const isLesson = doc.version === 2;
  if (!isLesson && text.length > MAX_V1_BYTES) return refuse('The file is too large to be a tutor setup file.');

  const slug = str(doc.slug);
  if (!slug) return refuse('The file has no tutor id ("slug").');
  if (!SLUG_RE.test(slug) || slug.length > 120) return refuse('The tutor id in the file must be lowercase letters, numbers and hyphens, the same id the lesson posts to.');

  const course = str(doc.course);
  if (!course && !isLesson) return refuse('The file does not say which course it is for ("course").');
  if (course && page.course && course.toLowerCase() !== String(page.course).trim().toLowerCase()) {
    return refuse(`This file is for ${course}, but this page is on ${page.course}. Choose ${course} from the course menu at the top, or use a file made for ${page.course}.`);
  }

  const title = str(doc.title);
  if (!title && !isLesson) return refuse('The file has no title.');
  if (title.length > 200) return refuse('The title in the file is longer than 200 characters.');

  const description = str(doc.description);
  if (description.length > 500) return refuse('The description in the file is longer than 500 characters.');

  const url = str(doc.url);
  if (url && !/^https?:\/\//i.test(url)) return refuse('The tutor link in the file must start with http:// or https://.');

  let lessonNo = null;
  if (doc.lesson_no != null && doc.lesson_no !== '') {
    const n = typeof doc.lesson_no === 'number' ? doc.lesson_no : Number(String(doc.lesson_no).trim());
    if (!Number.isInteger(n) || n < 0 || n > 32767) return refuse('The lesson number in the file must be a whole number from 0 to 32767.');
    lessonNo = n;
  }

  // Objectives: labelled ones win; keys alone are labelled with the key. A key is kept once.
  const objectives = [];
  const seen = new Set();
  const take = (key, label) => {
    const k = str(key);
    if (!k || seen.has(k)) return null;
    if (!KEY_RE.test(k) || k.length > 80) return `An objective key in the file is not usable: "${k.slice(0, 40)}". Keys are letters, numbers, hyphens and underscores.`;
    seen.add(k); objectives.push({ key: k, label: str(label) || k });
    return null;
  };
  if (doc.objectives != null) {
    if (!Array.isArray(doc.objectives)) return refuse('"objectives" in the file must be a list.');
    for (const o of doc.objectives) { const bad = take(o?.key, o?.label); if (bad) return refuse(bad); }
  }
  if (doc.objective_keys != null) {
    if (!Array.isArray(doc.objective_keys)) return refuse('"objective_keys" in the file must be a list.');
    for (const k of doc.objective_keys) { const bad = take(k, ''); if (bad) return refuse(bad); }
  }
  if (objectives.length > MAX_OBJECTIVES) return refuse(`The file lists ${objectives.length} objectives; at most ${MAX_OBJECTIVES} are allowed.`);

  const setup = { slug, course, title, description, url, lessonNo, objectives };
  if (!isLesson) return { ok: true, setup };

  const bad = lessonProblem(doc, objectives);
  if (bad) return refuse(bad);
  // A lesson runs on this site, so a link in the file is never used.
  // The builder's topic name (source.study_title) names a lesson that has no title, for display only: it fills no box.
  const studyTitle = str(doc.source?.study_title).slice(0, 200);
  return { ok: true, setup: { ...setup, url: '', bundle: doc.tutor_bundle, studyFile: studyFileOf(doc), studyTitle } };
}

/** The study file a version 2 file asks PREP to keep, or null. Only when its settings say so: a file without one removes the old one. */
function studyFileOf(doc) {
  if (!isObject(doc.settings) || doc.settings.study_file !== true || !isObject(doc.study_file)) return null;
  const f = doc.study_file;
  return { filename: typeof f.filename === 'string' ? f.filename : '', markdown: typeof f.markdown === 'string' ? f.markdown : '' };
}

/* ── Version 2: the lesson ─────────────────────────────────────────────────── */

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const BUNDLE_TEXT = ['lesson', 'model', 'cache_text', 'bundle_sha256', 'identity_template', 'start_text', 'clock_template', 'clock_prefix',
  'turn_reminder', 'app_note_pattern', 'app_note_space', 'app_note_mark', 'joiner', 'report_marker', 'payload_fence', 'repair_text',
  'wrap_up_text', 'report_now_text'];
const CLOSE_NUMBERS = ['wrap_up_after_tutor_turns', 'wrap_up_after_wall_min', 'report_now_after_tutor_turns', 'hard_cap_tutor_turns', 'hard_cap_wall_min'];
const BROKEN = 'The lesson in this file is not complete';
const REBUILD = 'Make the file again in the lesson builder.';

/** What is wrong with a version 2 file's lesson, as a sentence, or '' when nothing is. The checksum is checked by lessonIntact(). */
function lessonProblem(doc, objectives) {
  const b = doc.tutor_bundle;
  if (!isObject(b)) return `The file holds no lesson ("tutor_bundle"). ${REBUILD}`;
  const kind = isObject(doc.settings) ? doc.settings.assignment_type : null;
  if (kind != null && kind !== 'preflight') return 'This lesson file is not for a preflight, and this page can only use a preflight lesson.';
  if (isObject(doc.settings) && doc.settings.study_file === true && !isObject(doc.study_file)) return `The file says it has a study file, but none is in it. ${REBUILD}`;
  // A study file the settings do not ask for would be dropped, and the old one removed, with nobody told. So it is refused.
  if (doc.study_file != null && !(isObject(doc.settings) && doc.settings.study_file === true)) return `The file holds a study file, but its settings do not say so. ${REBUILD}`;
  const study = studyFileOf(doc);
  if (study && !STUDY_NAME_RE.test(study.filename)) return `The study file in this file has a name PREP cannot use. ${REBUILD}`;
  if (study && (!study.markdown || new TextEncoder().encode(study.markdown).length > MAX_STUDY_BYTES)) return `The study file in this file is empty or larger than 500 KB. ${REBUILD}`;
  for (const k of BUNDLE_TEXT) if (typeof b[k] !== 'string' || !b[k]) return `${BROKEN} ("${k}"). ${REBUILD}`;
  if (b.lesson.length > 100) return `${BROKEN} ("lesson"). ${REBUILD}`;
  if (b.cache_text.length < 1000 || b.cache_text.includes('${')) return `${BROKEN} ("cache_text"). ${REBUILD}`;
  if (!/^[0-9a-f]{64}$/.test(b.bundle_sha256)) return `${BROKEN} ("bundle_sha256"). ${REBUILD}`;
  if (!/^gemini-[a-z0-9.-]{1,60}$/.test(b.model)) return `The lesson names a model PREP cannot use. ${REBUILD}`;
  if (!b.clock_template.includes('{active_min}') || !b.identity_template.includes('{name}')) return `${BROKEN} (the clock or the name line). ${REBUILD}`;
  if (b.app_note_pattern.length > 200 || /\)\s*[*+?{]|[*+{].*[*+{]/.test(b.app_note_pattern)) return `${BROKEN} ("app_note_pattern"). ${REBUILD}`;
  try { new RegExp(b.app_note_pattern, 'g'); } catch { return `${BROKEN} ("app_note_pattern"). ${REBUILD}`; }
  if (!isObject(b.generation_config)) return `${BROKEN} ("generation_config"). ${REBUILD}`;
  const rule = b.close_rule;
  if (!isObject(rule)) return `${BROKEN} ("close_rule"). ${REBUILD}`;
  for (const k of CLOSE_NUMBERS) if (rule[k] != null && !(Number.isInteger(rule[k]) && rule[k] > 0)) return `${BROKEN} ("close_rule.${k}"). ${REBUILD}`;
  const stops = (cap, note) => rule[cap] != null && rule[note] != null && rule[cap] <= rule[note];
  if (stops('hard_cap_tutor_turns', 'wrap_up_after_tutor_turns') || stops('hard_cap_tutor_turns', 'report_now_after_tutor_turns')
    || stops('hard_cap_wall_min', 'wrap_up_after_wall_min')) return `The lesson would stop before the tutor writes the report. ${REBUILD}`;
  if (!objectives.length) return `The file lists no objectives. ${REBUILD}`;
  const keys = Array.isArray(b.objective_keys) ? b.objective_keys.map(o => o?.key) : [];
  if (keys.length !== objectives.length || keys.some((k, i) => k !== objectives[i].key)) return `The objectives in the file do not match the ones in its lesson. ${REBUILD}`;
  return '';
}

/** Whether the lesson text still matches the checksum it was built with. Where the browser cannot say, the database still checks. */
export async function lessonIntact(bundle) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return true;
  const hash = await subtle.digest('SHA-256', new TextEncoder().encode(bundle.cache_text));
  return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, '0')).join('') === bundle.bundle_sha256;
}

/** The lines a director sees after a file is read, so nothing is a surprise at Save. */
export function summaryLines(setup) {
  const n = setup.objectives.length;
  // A lesson file: its id and its link are made by the page, so they are not shown.
  if (setup.bundle) {
    return [
      'PREP tutor lesson read.',
      ...(setup.title ? [`Title: ${setup.title}`] : []),
      `Objectives: ${n}`,
      ...(setup.studyFile ? ['The file also holds a study file. A cadet can download it after submitting this assignment.'] : []),
    ];
  }
  return [
    `Title: ${setup.title}`,
    `Tutor id: ${setup.slug}`,
    `Link: ${setup.url || 'none in the file (add it by hand before publishing)'}`,
    `Course: ${setup.course}`,
    `Objectives: ${n === 0 ? 'none in the file' : n === 1 ? '1' : n}`,
  ];
}
