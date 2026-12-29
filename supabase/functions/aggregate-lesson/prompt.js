// prompt.js — what the model is asked, the JSON shape it must answer in, and the checks on that answer.
//
// The writing rules are the ones .ai/skills/lesson-aggregate/SKILL.md gives a person running /lesson-aggregate, cut to
// what the model needs: the caps (readiness 1200, a note 400 and at most 12, a recommendation 1200 as one paragraph,
// three quotes), the voice (a colleague's note, not an AI summary), and "cite the numbers you are given, never compute
// new ones". If those rules change in the skill, change them here too: docs/DOC-SOURCES.json ties the help page to both.

export const CAPS = { readiness: 1200, note: 400, notes: 12, recommendation: 1200, quotes: 3 };

const VOICE = `Write like a colleague leaving a note for another physics instructor, not like an AI writing a summary.
- No openers such as "Overall," "In summary," "It's worth noting," "Notably,".
- No three-item parallel lists. Pick the thing that matters.
- Do not restate the lesson or the question back. Do not narrate what you are about to say.
- No hedging stacks ("appears to suggest that some students may possibly"). Say it or do not.
- Name the physics. "Shaky on superposition" beats "gaps in conceptual understanding."
- Cite only figures given to you in "numbers" (for example "8 of 14", "average effort 3.4 of 5"). Never add, average or
  invent a number. Never name, quote or describe an individual student.
- Plain text. No headings, no bullets, no markdown beyond an occasional *emphasis*.`;

export const INSTRUCTOR_SYSTEM = `You read the results of an interactive AI tutor lesson (iPREP) that cadets completed
before class, and write the notes an instructor reads before teaching it.

You get one instructor's sections. For each section: "numbers" (precomputed from the cadets' reports), and "reflections"
(reading reflections, each with a "ref"). You also get "numbers" for all of this instructor's sections together.

Write:
1. readiness_summary: TWO TO THREE SENTENCES, under ${CAPS.readiness} characters, about all of this instructor's
   sections together. What the class can do, what it cannot, and what to cover first. Lean on the weakest objectives,
   the gap between self-rated and assessed understanding, and the most common misconceptions. Mention a flag count only
   when it is something to act on.
2. section_notes: only for a section that DEPARTS from the summary in a way worth acting on (a misconception
   concentrated in one section, a markedly weaker objective). One sentence each, under ${CAPS.note} characters. Sections
   that look alike get NO notes; an empty list is the common, correct answer. Never a note that restates the summary.
3. sections: for EVERY section given, one entry with
   - misconception_recommendation: ONE imperative sentence, under ${CAPS.recommendation} characters, one paragraph: the
     teaching move for that section, naming the physics. "Re-derive the two-charge superposition on the board before
     the lab", not "Students would benefit from more practice."
   - quote_refs: the refs of the ${CAPS.quotes} most interesting reading reflections from THAT section: genuinely
     engaged with the reading, a real connection or a sharp question an instructor could read aloud, and different
     from each other. Nothing that singles a cadet out negatively or shares a personal detail. Fewer than
     ${CAPS.quotes} only when the section has fewer worth showing; never pad with a weak one.

${VOICE}`;

export const COURSE_SYSTEM = `You read the results of an interactive AI tutor lesson (iPREP) for a whole course and write
the course-wide note a course director reads.

You get "numbers" for the whole course, computed over every cadet, and the summaries already written for each
instructor's sections. Write the course-wide view FROM THOSE SUMMARIES, and cite figures only from "numbers".

Write:
1. readiness_summary: TWO TO THREE SENTENCES, under ${CAPS.readiness} characters. What the course can do, what it
   cannot, and what to cover first. Say whether a gap is course-wide or belongs to some sections.
2. misconception_recommendation: ONE imperative sentence, under ${CAPS.recommendation} characters, one paragraph: the
   one teaching move for the whole course, naming the physics.

${VOICE}`;

const S = (description) => ({ type: 'STRING', description });

export const INSTRUCTOR_SCHEMA = {
  type: 'OBJECT',
  properties: {
    readiness_summary: S('Two to three sentences.'),
    section_notes: {
      type: 'ARRAY',
      items: { type: 'OBJECT', properties: { section_code: S('A section code given.'), note: S('One sentence.') },
        required: ['section_code', 'note'] },
    },
    sections: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          section_code: S('A section code given.'),
          misconception_recommendation: S('One imperative sentence.'),
          quote_refs: { type: 'ARRAY', items: S('A ref given for this section.') },
        },
        required: ['section_code', 'misconception_recommendation', 'quote_refs'],
      },
    },
  },
  required: ['readiness_summary', 'section_notes', 'sections'],
};

export const COURSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    readiness_summary: S('Two to three sentences.'),
    misconception_recommendation: S('One imperative sentence.'),
  },
  required: ['readiness_summary', 'misconception_recommendation'],
};

/** Cut text to a cap at the last sentence end inside it (or the last space), and make it one paragraph. */
export function fit(text, cap, oneParagraph = false) {
  let t = String(text ?? '').trim();
  if (oneParagraph) t = t.replace(/\s*\n\s*/g, ' ');
  if (t.length <= cap) return t;
  const cut = t.slice(0, cap);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  if (end > cap * 0.5) return cut.slice(0, end + 1);
  const sp = cut.lastIndexOf(' ');
  return (sp > 0 ? cut.slice(0, sp) : cut).replace(/[,;:]$/, '') + '…';
}

/**
 * Check and clean one instructor answer. Anything about a section this call was not given is dropped, a quote ref that
 * is not one of that section's is dropped, and every text is cut to its cap. Returns null when the answer has no
 * usable summary and no usable section at all.
 *
 * @param {object} ans       the parsed JSON
 * @param {Map<string, Map<string, string>>} refsByCode  section code -> (ref -> student id)
 */
export function cleanInstructor(ans, refsByCode) {
  if (!ans || typeof ans !== 'object') return null;
  const codes = new Set(refsByCode.keys());
  const readiness = fit(ans.readiness_summary, CAPS.readiness);
  const notes = [];
  for (const n of Array.isArray(ans.section_notes) ? ans.section_notes : []) {
    const code = String(n?.section_code || '').trim();
    const note = fit(n?.note, CAPS.note, true);
    if (codes.has(code) && note && !notes.some((x) => x.section_code === code)) notes.push({ section_code: code, note });
  }
  const sections = new Map();
  for (const s of Array.isArray(ans.sections) ? ans.sections : []) {
    const code = String(s?.section_code || '').trim();
    if (!codes.has(code) || sections.has(code)) continue;
    const refs = refsByCode.get(code);
    const picked = [];
    for (const r of Array.isArray(s.quote_refs) ? s.quote_refs : []) {
      const sid = refs.get(String(r).trim());
      if (sid != null && !picked.includes(sid) && picked.length < CAPS.quotes) picked.push(sid);
    }
    sections.set(code, {
      misconception_recommendation: fit(s.misconception_recommendation, CAPS.recommendation, true) || null,
      student_ids: picked,
    });
  }
  if (!readiness && !sections.size) return null;
  return { readiness_summary: readiness || null, section_notes: notes.slice(0, CAPS.notes), sections };
}

export function cleanCourse(ans) {
  if (!ans || typeof ans !== 'object') return null;
  const readiness = fit(ans.readiness_summary, CAPS.readiness);
  const rec = fit(ans.misconception_recommendation, CAPS.recommendation, true);
  return readiness || rec ? { readiness_summary: readiness || null, misconception_recommendation: rec || null } : null;
}
