// faculty-items.js — data layer for the item entry page (faculty/items.html), against schema `app`.
//
// WHAT AN "ITEM" IS HERE
//   One assignment offering of the selected course offering, with its one path. Kind is a label and
//   a report group; it carries no behaviour. Nothing in this file branches on kind. It branches on
//   DELIVERY (how the student does the work) and GRADING (how it is marked), because those are what
//   the database checks. Kind only prefills those two boxes, from data in `assignment_kinds`.
//
// PUBLISHING
//   A new row is always inserted with `is_published = false` and `entered_on_new_page = true`. Publishing is the LAST
//   write of a save (publishStep), made only when the form carries the publish control and it differs from the stored
//   state, so a refused publish leaves a complete, saved, unpublished item and says so (`publishError`). A prefill
//   link only sets the control for the director to review; nothing here reads the link. The database rules that once
//   refused publishing for these items are removed by migration 079; the older editor's sentence for the one refusal
//   that remains is used (publishErrorText).
//
// DEADLINES
//   Stored by the same helpers the older lesson editor uses (`dueRowsFor`, `defaultDueFrom`,
//   `dueByDayRow` in faculty-lessons.js), imported, not copied. Those helpers read a local time
//   string in the BROWSER's zone, so the page first turns the Mountain-time wall clock the director
//   typed (23:59 by default) into the local string for that same instant. The stored result is then
//   23:59:59 America/Denver, as UTC, whatever zone the browser is in (CORE.md section 2).
//
// TESTABILITY
//   Every function that touches the database is handed the client, so a test can pass a recording
//   stub (tests/app-schema/test-faculty-items.mjs).

import { NEW_PAGE_COLUMN, publishRefusalMessage } from './new-page-guard.js';
import { dueRowsFor, defaultDueFrom, dueByDayRow, toEditorDue, pointsChanged, retroactivelyUpdateGrades } from './faculty-lessons.js';
import { contentFromEditor, checkEditor, missingGuidance, REMOVAL_LOCKED_NOTE, emptyEditor, questionPoints } from './free-response.js';
import { rolesFor, policyFromRoles, POLICIES } from './lesson-link.js';
import { LOOKAHEAD_DAYS, ACCESS_OPEN, ACCESS_BY_PERMISSION } from './schema.js';

/* ══════════════════════════════════════════════════════════════════════════════
 * Delivery and grading
 * ════════════════════════════════════════════════════════════════════════════ */

/**
 * The (delivery, grading) pairs the database accepts. This is a copy of the CHECK
 * `offering_activities_delivery_grading_ck` in migration app/027, and a test reads that file and
 * fails if the two ever differ. The database stays the authority; this list only keeps the form
 * from offering a combination it would refuse.
 */
export const ALLOWED_PAIRS = [
  ['online_questions', 'auto_checked'],
  ['online_questions', 'human_graded'],
  ['typed_response', 'human_graded'],
  ['typed_response', 'ai_drafted'],
  ['interactive_tutor', 'effort'],
  ['in_person', 'hand_entered'],
  ['in_person', 'imported'],
  ['elsewhere', 'hand_entered'],
  ['elsewhere', 'imported'],
];

/** The activity modality a delivery needs (the trigger `offering_activities_fill_path` checks it). */
export const DELIVERY_MODALITY = {
  online_questions: 'questions',
  typed_response: 'written',
  interactive_tutor: 'interactive',
  in_person: 'external',
  elsewhere: 'external',
};

export const DELIVERY_LABEL = {
  online_questions: 'Questions answered on the site',
  typed_response: 'Typed response',
  interactive_tutor: 'iPREP',
  in_person: 'In person',
  elsewhere: 'Offsite',
};

export const GRADING_LABEL = {
  auto_checked: 'Checked automatically',
  human_graded: 'Graded by a person',
  ai_drafted: 'Free response: AI drafts overnight, a person reviews',
  effort: 'Effort',
  hand_entered: 'Scores typed in by staff',
  imported: 'Imported',
};

export const deliveries = () => [...new Set(ALLOWED_PAIRS.map(p => p[0]))];

/** The gradings the database accepts with this delivery. */
export const gradingsFor = (delivery) => ALLOWED_PAIRS.filter(p => p[0] === delivery).map(p => p[1]);

export const pairAllowed = (delivery, grading) =>
  ALLOWED_PAIRS.some(p => p[0] === delivery && p[1] === grading);

/**
 * Whether a yellow (warn) mark earns full credit on this path. True for a typed response, graded by a person or drafted
 * by the AI: that is what the grader's rule and the older editor have always written. False for everything else.
 * (offering_activities_warn_needs_human_ck allows it only with those two gradings; migration 077.)
 */
export const warnEarnsFull = (delivery, grading) =>
  delivery === 'typed_response' && (grading === 'human_graded' || grading === 'ai_drafted');

/** A typed response: the delivery that carries a set of free-response questions. */
export const isTypedResponse = (delivery) => delivery === 'typed_response';

/* ══════════════════════════════════════════════════════════════════════════════
 * Two paths on one item: a typed response and an interactive tutor
 * ════════════════════════════════════════════════════════════════════════════ */

/**
 * WHAT A TWO-PATH ITEM IS
 *   One item whose cadet can do the work as a typed response or with the interactive tutor. The two paths are
 *   an `offering_activities` row each: the typed one (delivery typed_response, graded by a person or drafted by the AI)
 *   and the tutor (delivery interactive_tutor, graded by effort). Who earns credit is a `grading_role` on each path
 *   (rolesFor in lesson-link.js, which a test holds equal to the older editor's roleFor):
 *     choice  both paths earn credit; the cadet picks one and `switch_policy` says what happens once they commit
 *     typed   the typed response earns credit; the tutor is practice
 *     tutor   the tutor earns credit; the typed response is practice
 *   Nothing here branches on kind. It branches on delivery, grading and role, as everything on this page does.
 */
export const SWITCH_POLICIES = ['lock_on_commit', 'free_until_commit', 'one_way_to_interactive', 'lock_on_start'];
export const SWITCH_LABEL = {
  lock_on_commit: 'Lock the choice (an instructor can unlock)',
  free_until_commit: 'Lock the choice permanently',
  one_way_to_interactive: 'Allow typed response to tutor only',
  lock_on_start: 'Lock on start',
};
export const POLICY_LABEL = {
  choice: 'The cadet chooses: either one earns credit',
  typed: 'The typed response earns credit; the tutor is practice',
  tutor: 'The tutor earns credit; the typed response is practice',
};
export { POLICIES };

/** Which paths an item holds and whether this page can edit them: { kind: 'none'|'single'|'choice'|'locked', ... }. */
export function pathShape(paths) {
  const list = paths || [];
  if (!list.length) return { kind: 'none' };
  if (list.length === 1) return { kind: 'single', main: list[0] };
  if (list.length === 2) {
    const typed = list.find(p => p.modality === 'written' && p.delivery === 'typed_response' && (p.grading === 'human_graded' || p.grading === 'ai_drafted'));
    const tutor = list.find(p => p.modality === 'interactive' && p.delivery === 'interactive_tutor' && p.grading === 'effort');
    const policy = typed && tutor ? policyFromRoles(typed.role, tutor.role) : null;
    // A typed side that is practice only is marked by a person: an AI draft belongs on a path that earns credit.
    if (typed && tutor && policy && !(policy === 'tutor' && typed.grading === 'ai_drafted')) {
      return { kind: 'choice', typed, tutor, policy };
    }
  }
  return { kind: 'locked' };
}

/**
 * Whether a tutor can be put on this assignment from a link. The page adds a tutor BESIDE a typed response, or keeps the tutor
 * an assignment already has; it cannot put one next to questions answered on the site, an in-person or outside-graded
 * assignment, or an assignment whose paths it does not edit. A refused assignment is shown in the chooser with the reason.
 */
export function canCarryTutor(item) {
  const shape = pathShape(item?.paths);
  if (shape.kind === 'choice') return true;
  if (shape.kind !== 'single') return false;
  return shape.main.delivery === 'typed_response' && shape.main.modality === 'written' || shape.main.modality === 'interactive';
}

/** The sentence for an assignment that cannot take a tutor; empty when it can. */
export function tutorRefusal(item) {
  if (canCarryTutor(item)) return '';
  const shape = pathShape(item?.paths);
  if (shape.kind === 'single') {
    return `This assignment is "${DELIVERY_LABEL[shape.main.delivery] || shape.main.delivery}", and a tutor can be added only beside a typed response. Nothing was changed.`;
  }
  if (shape.kind === 'none') return 'This assignment has no path to put a tutor beside. Nothing was changed.';
  return 'This assignment has paths that this page does not edit, so a tutor cannot be added to it here. Nothing was changed.';
}

/** The paths a form asks for, in order. One path, or the typed response plus the tutor when the form wants both. */
export function pathPlan(form) {
  if (isTypedResponse(form.delivery) && form.withTutor) {
    const roles = rolesFor(form.policy || 'choice');
    return [
      { which: 'typed', delivery: 'typed_response', grading: form.grading, role: roles.typed, position: 0 },
      { which: 'tutor', delivery: 'interactive_tutor', grading: 'effort', role: roles.tutor, position: 1 },
    ];
  }
  return [{ which: 'main', delivery: form.delivery, grading: form.grading, role: 'graded', position: 0 }];
}

/** True when the form puts both paths on the item (so the switch rule is stored). */
export const wantsTwoPaths = (form) => isTypedResponse(form.delivery) && !!form.withTutor;

/* ══════════════════════════════════════════════════════════════════════════════
 * "How cadets do this work": the cards on an assignment's setup
 * ════════════════════════════════════════════════════════════════════════════ */

/**
 * The cards are a plain way to set three things the form already had: the delivery, its grading, and whether a tutor sits
 * beside a typed response. Each card is one exact setting of those three, so a save writes the same data for the same card.
 *
 * WHICH SET OF CARDS A KIND GETS comes from the kind's own `default_delivery`, a column of the kinds table, and never from the
 * kind's id: a kind whose default is a typed response or the tutor gets the typed-work cards, every other kind gets the others.
 * (Today that is the preflight alone for the first set; migration 094 moved the case study to the second, like a group project.
 * The database says so; nothing here names either.)
 *
 * A card is OFF (grayed, with a reason) when it needs something the kind does not have: Auto-graded questions needs a kind
 * whose default delivery is questions answered on the site. A card is never off while it is the setting an assignment
 * already has: a saved assignment shows its real setting, selected and usable, and only a click changes it.
 */
export const CARD_SETS = {
  typed: [
    { id: 'ai', delivery: 'typed_response', grading: 'ai_drafted', withTutor: false, icon: '&#9998;',
      title: 'AI-graded questions', meta: 'Typed answers, marked by AI', body: 'Cadets answer in writing. The AI drafts the marks overnight and you review them.' },
    { id: 'human', delivery: 'typed_response', grading: 'human_graded', withTutor: false, icon: '&#9998;',
      title: 'Instructor-graded questions', meta: 'Typed answers, marked by you', body: 'Cadets answer in writing and an instructor marks each answer.' },
    { id: 'tutor', delivery: 'interactive_tutor', grading: 'effort', withTutor: false, icon: '&#9889;',
      title: 'iPREP', meta: 'Interactive AI tutor', body: 'Cadets work through the material with an AI tutor.' },
    { id: 'both', delivery: 'typed_response', grading: 'ai_drafted', withTutor: true, icon: '&#8644;',
      title: 'Both (cadets choose)', meta: 'iPREP or AI-graded questions', body: 'Each cadet picks the one they prefer.' },
  ],
  other: [
    { id: 'class', delivery: 'in_person', grading: 'hand_entered', withTutor: false, icon: '&#127979;',
      title: 'In class', meta: 'Done in person', body: 'Cadets do it in the room. Staff type in the scores.' },
    { id: 'auto', delivery: 'online_questions', grading: 'auto_checked', withTutor: false, icon: '&#9998;',
      onlyForDelivery: 'online_questions', offReason: 'Only homework is answered on the site.',
      title: 'Auto-graded questions', meta: 'Answered on the site', body: 'Cadets answer on the site and it is marked for them.' },
    // A decided option (director's call, 2026-11-09): quizzes, labs and group projects default to work done in another system (case
    // studies too since 2026-12-07, migration 094), and the score-import tools need that setting. It is one object, so it is also one edit to remove.
    { id: 'elsewhere', delivery: 'elsewhere', grading: 'imported', withTutor: false, icon: '&#8599;',
      title: 'Offsite', meta: 'Imported', body: 'Done in another system, such as WebAssign or Gradescope. You import the scores.' },
  ],
};

/** The longer explanation of each set, shown behind the information control beside the heading (never inside a card). */
export const CHOOSER_HELP = {
  typed: 'AI-graded questions: cadets write their answers and the AI drafts the marks overnight; a person reviews every draft before it counts. '
    + 'Instructor-graded questions: the same typed answers, marked by hand. iPREP: cadets talk it through with the AI tutor and are graded on effort. '
    + 'Both: each cadet chooses the tutor or the AI-graded questions.',
  other: 'In class: done in person, and staff type in the scores. Auto-graded questions: answered on the site and marked automatically, which only homework does. '
    + 'Offsite: done in another system, and you import the scores.',
};

/** Which set a kind gets, from the kind's own default delivery. */
export const chooserFor = (kind) => ['typed_response', 'interactive_tutor'].includes(kind?.default_delivery) ? 'typed' : 'other';
export const cardsFor = (kind) => CARD_SETS[chooserFor(kind)];

/** Whether the kind itself offers a card. Whether the card is usable also depends on whether an assignment already has it. */
export const cardOffered = (card, kind) => !card.onlyForDelivery || kind?.default_delivery === card.onlyForDelivery;

/** The id of the card that is exactly this setting, or null when none is (an older or unusual setting). */
export function cardOf(kind, { delivery, grading, withTutor }) {
  const two = !!withTutor && delivery === 'typed_response';
  return cardsFor(kind).find(c => c.delivery === delivery && c.grading === grading && c.withTutor === two)?.id || null;
}

/** Why a saved assignment cannot move to or from auto-graded questions. The rule itself is in updateItem, and stays the backstop. */
export const SWITCH_LOCK_REASON = 'A saved assignment cannot switch to or from auto-graded questions. Make a new assignment instead.';

/**
 * True when choosing this card on a SAVED assignment with these paths would be refused at Save because it begins or ends on
 * auto-graded questions with a different kind of delivery (the same test updateItem applies). A new assignment is never locked.
 * An assignment holding a typed response and a tutor cannot take auto-graded questions either (it must drop the tutor first).
 */
export function switchLocked(paths, card) {
  const shape = pathShape(paths);
  if (shape.kind === 'choice') return card.grading === 'auto_checked';
  if (shape.kind !== 'single') return false;
  const s = shape.main;
  if (s.delivery === card.delivery && s.grading === card.grading) return false;
  if (DELIVERY_MODALITY[card.delivery] === s.modality) return false;
  return s.grading === 'auto_checked' || card.grading === 'auto_checked';
}

/**
 * The setting a prefill link puts on a NEW form when it carries a tutor. A link that asks for the tutor alone (its policy is
 * the interaction-only one) selects the Interactive tutor card; any other link with a tutor selects Both (AI-graded typed side
 * plus the tutor). A link with no tutor changes nothing here. A saved assignment is never given a setting this way.
 */
export function settingForLink(link) {
  if (!link?.withTutor) return null;
  const id = link.policy === 'tutor' ? 'tutor' : 'both';
  return applyCard(CARD_SETS.typed.find(c => c.id === id));
}

/**
 * What is still missing when the typed side is graded by AI drafts: each graded free-response question needs a description of
 * a good answer. Empty when nothing is missing or the setting is not AI-graded. Saving is not refused for it; the director is told.
 */
export function aiGuidanceGap(setting, editor) {
  if (!setting || setting.delivery !== 'typed_response' || setting.grading !== 'ai_drafted' || !editor) return '';
  const n = missingGuidance(editor).length;
  if (!n) return '';
  return `AI-graded questions need a description of a good answer on each question worth points, because the AI draft is checked against it. ${n === 1 ? '1 question has' : `${n} questions have`} none yet. Add them in each question below.`;
}

/** What choosing a card sets: { delivery, grading, withTutor }. */
export const applyCard = (card) => ({ delivery: card.delivery, grading: card.grading, withTutor: card.withTutor });

/** The card a NEW assignment of this kind starts on: the one that is the kind's own prefill when it is offered, else the first offered. */
export function defaultCardFor(kind) {
  const cards = cardsFor(kind).filter(c => cardOffered(c, kind));
  const p = prefillFromKind(kind);
  return cards.find(c => c.delivery === p.delivery && c.grading === p.grading && !c.withTutor) || cards[0];
}

/** A plain description of a setting that is not one of the cards. */
export function settingText({ delivery, grading, withTutor }) {
  const two = !!withTutor && delivery === 'typed_response';
  return `${DELIVERY_LABEL[delivery] || delivery}, ${(GRADING_LABEL[grading] || grading || '').toLowerCase()}${two ? ', with the interactive tutor beside it' : ''}`;
}

/**
 * What the chooser shows for a kind and a setting. `saved` is true for an assignment that already exists.
 *   cards    each card of the kind's set with `selected` and `usable`
 *   current  null, or { text } when the setting is none of the cards (shown as one more selected card)
 *   older    true when a SAVED assignment holds a setting its kind's chooser would not offer
 */
export function chooserState(kind, setting, saved = false, paths = null) {
  const selectedId = cardOf(kind, setting);
  const cards = cardsFor(kind).map(c => {
    const selected = c.id === selectedId;
    // A saved assignment cannot change to or from auto-graded questions (updateItem refuses it at Save), so say so on the card.
    const locked = !!saved && !selected && !!paths && switchLocked(paths, c);
    return { ...c, selected, locked, usable: !locked && (cardOffered(c, kind) || selected), ...(locked ? { offReason: SWITCH_LOCK_REASON } : {}) };
  });
  const sel = cards.find(c => c.selected);
  return {
    cards,
    current: selectedId ? null : { text: settingText(setting) },
    older: !!saved && (!selectedId || !cardOffered(sel, kind)),
  };
}

/** The card an item starts on: two paths is Both, a lone tutor is Tutor, anything else is Questions. (The form's tutor flag.) */
export function modeOfShape(shape) {
  if (shape?.kind === 'choice') return 'both';
  if (shape?.kind === 'single' && shape.main.modality === 'interactive') return 'tutor';
  return 'questions';
}

/** The tutor flag a delivery implies after the delivery box itself is changed. Both survives only on a typed response. */
export function modeFromDelivery(delivery, previous = 'questions') {
  if (delivery === 'interactive_tutor') return 'tutor';
  return delivery === 'typed_response' && previous === 'both' ? 'both' : 'questions';
}

/** The page's tutor flag for a setting: 'both', 'tutor' or 'questions'. */
export const modeOfSetting = ({ delivery, withTutor }) => withTutor && delivery === 'typed_response' ? 'both' : delivery === 'interactive_tutor' ? 'tutor' : 'questions';

/* ══════════════════════════════════════════════════════════════════════════════
 * When cadets can see it (the release window), in Mountain time
 * ════════════════════════════════════════════════════════════════════════════ */

/**
 * `opens_at` NULL is the standard rolling window, LOOKAHEAD_DAYS (schema.js) before each cadet's own deadline, floored
 * to the start of that day. A value overrides it for everybody at once. The presets (3 or 14 days before the due date,
 * now) are shortcuts that FILL the date boxes, because a timestamp cannot hold "N days before" and the table has no
 * column for an offset. The boxes then hold a fixed instant, which does not follow a due date edited afterwards.
 */
export const RELEASE_CHOICES = [
  { id: 'standard', label: `${LOOKAHEAD_DAYS} days before it is due (standard)` },
  { id: 'd3', label: '3 days before it is due' },
  { id: 'd14', label: '14 days before it is due' },
  { id: 'now', label: 'As soon as it is published' },
  { id: 'custom', label: 'On a specific date' },
];

/** The release boxes for a stored `opens_at`. */
export function releaseFromOpensAt(iso) {
  const z = instantToZone(iso);
  return z ? { mode: 'custom', date: z.date, time: z.time } : { mode: 'standard', date: '', time: '00:00' };
}

/**
 * The Mountain calendar day that is `days` x 24 hours before this instant, as 'YYYY-MM-DD'. It subtracts hours, not calendar
 * days, because that is what the student pages do (schema.js releaseAt) and the older editor's presets did: the three must agree
 * on the day a cadet's list opens, including across the weekend the clocks change.
 */
function zoneDayBefore(iso, days) {
  const ms = new Date(iso).getTime();
  if (isNaN(ms)) return null;
  return instantToZone(new Date(ms - days * 86400000).toISOString())?.date || null;
}

/**
 * What a preset puts in the boxes. `dueIso` is the earliest deadline on the form (the default deadline), counted back
 * from, and floored to 00:00 of that Mountain day, so "14 days before" gives fourteen full days, not thirteen.
 * Returns null for the standard window (the boxes are cleared) and when there is no deadline to count back from.
 */
export function resolveReleasePreset(choice, dueIso, nowMs = Date.now()) {
  if (choice === 'standard') return null;
  if (choice === 'now') {
    const z = instantToZone(new Date(Math.floor(nowMs / 60000) * 60000).toISOString());
    return z ? { date: z.date, time: z.time } : null;
  }
  const days = choice === 'd3' ? 3 : choice === 'd14' ? 14 : choice === 'custom' ? LOOKAHEAD_DAYS : null;
  if (days == null) return null;
  if (!dueIso) return choice === 'custom' ? resolveReleasePreset('now', null, nowMs) : null;
  const date = zoneDayBefore(dueIso, days);
  return date ? { date, time: '00:00' } : null;
}

/** The `opens_at` a form stores: null for the standard window. */
export function opensAtFor(form) {
  if (!form.opensDate) return null;
  const time = form.opensTime || '00:00';
  if (!isRealDate(form.opensDate) || !isRealTime(time)) return null;
  return new Date(zoneWallToInstant(form.opensDate, time)).toISOString();
}

/** The stored assignment number (the item's position): a whole number, or null for none. */
export function positionFor(form) {
  const s = String(form.lessonNumber ?? '').trim();
  return s === '' ? null : Number(s);
}

/**
 * An auto-checked path owns the offering's points: a database trigger (migration app/030) sets them
 * to the sum of its questions, so a number typed here would be overwritten. The form therefore shows
 * the points as set by the questions, and never writes them. Until questions exist the sum is 0.
 */
export const pointsOwnedByQuestions = (grading) => grading === 'auto_checked';

/**
 * Whether a kind takes a lesson file from the lesson builder: a kind whose own default is typed work (a typed response or the
 * tutor), the kinds a tutor lesson is built for. Read from the kind's stored default, never its id, like the cards.
 */
export function takesLessonFile(kind) {
  return !!kind && ['typed_response', 'interactive_tutor'].includes(prefillFromKind(kind).delivery);
}

/**
 * The delivery and grading to start a form on, from a kind row's own columns. If the stored pair is
 * missing or not one the database accepts, the first allowed grading for the delivery is used, and
 * with no usable delivery the first allowed pair.
 */
export function prefillFromKind(kind) {
  const d = kind?.default_delivery;
  const g = kind?.default_grading;
  if (d && g && pairAllowed(d, g)) return { delivery: d, grading: g };
  if (d && gradingsFor(d).length) return { delivery: d, grading: gradingsFor(d)[0] };
  return { delivery: ALLOWED_PAIRS[0][0], grading: ALLOWED_PAIRS[0][1] };
}

/* ══════════════════════════════════════════════════════════════════════════════
 * Mountain time
 * ════════════════════════════════════════════════════════════════════════════ */

export const COURSE_ZONE = 'America/Denver';
export const DEFAULT_TIME = '23:59';

const zoneFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: COURSE_ZONE, hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

function zoneParts(ms) {
  const out = {};
  for (const p of zoneFmt.formatToParts(new Date(ms))) out[p.type] = p.value;
  return out;
}

/** Milliseconds the course zone is ahead of UTC at this instant (negative for Denver). */
function zoneOffsetMs(ms) {
  const p = zoneParts(ms);
  const wall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return wall - Math.floor(ms / 1000) * 1000;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;

export function isRealDate(s) {
  if (!DATE_RE.test(String(s || ''))) return false;
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

export function isRealTime(s) {
  if (!TIME_RE.test(String(s || ''))) return false;
  const [h, m] = s.split(':').map(Number);
  return h < 24 && m < 60;
}

/** The instant (ms) at which a Mountain-time wall clock reads this date and time. */
export function zoneWallToInstant(date, time) {
  const [y, m, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi, 0);
  let ms = guess - zoneOffsetMs(guess);
  ms = guess - zoneOffsetMs(ms);          // settle once more across a daylight-saving edge
  return ms;
}

/** A stored instant as the Mountain-time date and time a director would read. */
export function instantToZone(iso) {
  if (!iso) return null;
  const ms = new Date(iso).getTime();
  if (isNaN(ms)) return null;
  const p = zoneParts(ms);
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${String(+p.hour % 24).padStart(2, '0')}:${p.minute}` };
}

/**
 * The local-time string ('YYYY-MM-DDTHH:MM', in the BROWSER's zone) for the instant at which the
 * Mountain-time wall clock reads this date and time. This is the value the shared deadline helpers
 * take, and giving them this makes their local-time reading land on the right instant.
 */
export function editorDue(date, time = DEFAULT_TIME) {
  return toEditorDue(new Date(zoneWallToInstant(date, time)).toISOString());
}

/* ══════════════════════════════════════════════════════════════════════════════
 * The deadline columns
 * ════════════════════════════════════════════════════════════════════════════ */

/** The distinct meeting days of a course offering's sections, in a fixed order. */
export function meetingDays(sections) {
  const set = new Set();
  for (const sec of sections || []) for (const d of sec.meeting_days || []) set.add(d);
  return [...set].sort();
}

/**
 * True when the sections meet on both M-days and T-days. Such a course has two tracks with their own deadlines
 * (the evening before each track's lesson), so one date typed for everyone would be wrong for one of them.
 * A course whose sections declare no M and T days keeps the single date box.
 */
export const isTwoTrack = (sections) => { const d = meetingDays(sections); return d.includes('M') && d.includes('T'); };

/** True when a schedule gives the tracks different dates (or dates some tracks and not others): the form then shows the track dates open. */
export function tracksDiffer(sched, sections) {
  if (!sched || !isTwoTrack(sections)) return false;
  const given = meetingDays(sections).map(d => sched.dayDates?.[d] || '');
  return given.some(Boolean) && new Set(given).size > 1;
}

/**
 * The date for each meeting day of a two-track course, as typed. When some days have a date and others do not,
 * the missing days take the typed date ONLY if the person ticked that both tracks get the same date; otherwise
 * they stay empty (and checkForm refuses the save).
 */
export function effectiveDayDates(form, sections) {
  const days = meetingDays(sections);
  const out = {};
  for (const d of days) if (form.dayDates?.[d]) out[d] = form.dayDates[d];
  const given = Object.keys(out);
  if (given.length && given.length < days.length && form.sameDate) {
    for (const d of days) if (!out[d]) out[d] = out[given[0]];
  }
  return out;
}

/** True when this Mountain-time wall clock exists on that date (it does not on the night clocks skip an hour). */
export function timeExists(date, time) {
  const z = instantToZone(new Date(zoneWallToInstant(date, time)).toISOString());
  return !!z && z.date === date && z.time === time;
}

/**
 * The three stored forms of the dates on a form.
 *
 * `allDate`       one date for every section (optional), for a course that is NOT two-track. It becomes the
 *                 offering default `due_at`, a `due_by_day` entry for each meeting day any section has, and one
 *                 row per section that meets on such a day (the older editor does the same).
 * `dayDates`      { M: date, T: date } for a two-track course: one date per meeting day, written the way the
 *                 older lesson editor writes its per-day map. `sameDate` says both tracks get one date.
 * `sectionDates`  { sectionId: date } for sections that need a different date. A section whose date
 *                 equals the date it would get anyway is not an exception. A section may meet on no day at
 *                 all, so an exception is a row of its own, never a day.
 * `time`          Mountain time for every date, '23:59' by default.
 *
 * No date at all stores no deadline: `due_at` null, `due_by_day` empty and no rows.
 *
 * @returns {{ dueAt: string|null, dueByDay: object, rows: object[] }}
 */
export function buildSchedule(form, sections, offeringId) {
  const time = form.time || DEFAULT_TIME;
  const dueByDay = {};
  const two = isTwoTrack(sections);
  const eff = two ? effectiveDayDates(form, sections) : {};
  if (two) {
    for (const [day, date] of Object.entries(eff)) dueByDay[day] = editorDue(date, time);
  } else if (form.allDate) {
    const v = editorDue(form.allDate, time);
    dueByDay._all = v;
    for (const sec of sections || []) for (const day of sec.meeting_days || []) dueByDay[day] = v;
  }
  const bySection = new Map(dueRowsFor(offeringId, dueByDay, sections).map(r => [r.section_id, r]));
  for (const sec of sections || []) {
    const d = form.sectionDates?.[sec.id];
    const derived = two ? eff[(sec.meeting_days || []).find(day => eff[day])] : form.allDate;
    if (!d || d === derived) continue;
    // One synthetic one-day section, so the shared helper does the conversion and the row shape.
    const [row] = dueRowsFor(offeringId, { _s: editorDue(d, time) }, [{ id: sec.id, meeting_days: ['_s'] }]);
    bySection.set(sec.id, row);
  }
  return { dueAt: defaultDueFrom(dueByDay), dueByDay: dueByDayRow(dueByDay), rows: [...bySection.values()] };
}

/**
 * The reverse, for opening a saved item: the all-sections date and time from `due_at` (or, for a two-track course,
 * the date of each meeting day from `due_by_day`), and the sections whose stored row says something other than that.
 */
export function scheduleToForm(offering, dueRows, sections = []) {
  const base = instantToZone(offering?.due_at);
  const sectionDates = {};
  if (isTwoTrack(sections)) {
    const dayDates = {};
    let time = null;
    for (const d of meetingDays(sections)) {
      const z = instantToZone(offering?.due_by_day?.[d]);
      if (z) { dayDates[d] = z.date; time = time || z.time; }
    }
    if (!Object.keys(dayDates).length && base) {          // an assignment saved before the days were stored: its one date
      for (const d of meetingDays(sections)) dayDates[d] = base.date;
      time = base.time;
    }
    const byId = new Map(sections.map(s => [s.id, s]));
    for (const r of dueRows || []) {
      const z = instantToZone(r.due_at);
      if (!z) continue;
      const sec = byId.get(r.section_id);
      const day = sec && (sec.meeting_days || []).find(d => dayDates[d]);
      if (day && z.date === dayDates[day] && z.time === time) continue;     // derived by the save, not an exception
      sectionDates[r.section_id] = z.date;
      time = time || z.time;
    }
    return { allDate: '', dayDates, sameDate: false, time: time || DEFAULT_TIME, sectionDates };
  }
  for (const r of dueRows || []) {
    const z = instantToZone(r.due_at);
    if (!z) continue;
    // A row equal to the all-sections date is one the save derived, not an exception. Showing it
    // would turn it into one the next time the all-sections date changes.
    if (base && z.date === base.date && z.time === base.time) continue;
    sectionDates[r.section_id] = z.date;
  }
  const first = base || instantToZone((dueRows || [])[0]?.due_at);
  return { allDate: base ? base.date : '', time: first ? first.time : DEFAULT_TIME, sectionDates };
}

/* ══════════════════════════════════════════════════════════════════════════════
 * Slugs and small helpers
 * ════════════════════════════════════════════════════════════════════════════ */

export function slugify(title) {
  const s = String(title || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/g, '');
  return s || 'item';
}

function randomHex(n) {
  const buf = new Uint8Array(Math.ceil(n / 2));
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(buf);
  else for (let i = 0; i < buf.length; i++) buf[i] = Math.floor(Math.random() * 256);
  return [...buf].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, n);
}

/** A slug for a path nobody types: course code, item slug, modality and a random tail. */
export const pathSlug = (courseCode, itemSlug, modality) =>
  `${courseCode || 'course'}-${itemSlug}-${modality}-${randomHex(8)}`;

/** The assignment slug: the clean one if free in this course, otherwise with a short tail. */
async function freeSlug(db, courseId, base) {
  const { data, error } = await db.from('assignments').select('slug').eq('course_id', courseId);
  if (error) return { error };
  const taken = new Set((data || []).map(r => r.slug));
  let slug = base;
  while (taken.has(slug)) slug = `${base}-${randomHex(4)}`;
  return { slug };
}

/** True when no answer reached the page (a dropped connection), so the outcome of a write is unknown. */
export function isLostResponse(error) {
  if (!error || error.code) return false;
  return /failed to fetch|networkerror|network request failed|load failed|aborted|timed? ?out|fetch/i.test(String(error.message || error));
}

/** The error for a save refused because the item changed after the form was opened (the optimistic check). */
export const CHANGED_ERROR = Object.freeze({
  code: '40001',
  message: 'This assignment changed after you opened it, so nothing was saved. Reload the page and make your change again.',
});

/** A database error as a sentence a director can act on. The raw error is logged by the caller. */
export function plainError(error) {
  const raw = String(error?.message || error || 'Unknown error');
  const text = raw.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, 'this assignment');
  if (error?.code === '42501' || /row-level security|permission denied/i.test(raw)) {
    return 'You do not have permission to change this. Only a director of this course can.';
  }
  if (error?.code === '40001' || /changed after you opened/i.test(raw)) {
    return 'This assignment changed after you opened it (someone else saved it, or its questions changed its points). Nothing was saved. Reload the page and make your change again.';
  }
  if (error?.code === '23505') {
    // Say which rule was hit: only a title clash is cured by changing the title.
    if (/assignments_slug_unique/.test(raw)) return 'An assignment with that name already exists in this course. Change the title and try again.';
    if (/activities_slug_key/.test(raw)) return 'That tutor id is already used by another lesson. Use a different id.';
    if (/assignment_due_dates/.test(raw)) return 'The dates of this assignment were changed at the same moment from another window. Reload the page and try again.';
    if (/activities_one_per_modality/.test(raw)) return 'This assignment already has a path of that kind.';
    return 'The database says something with the same identity already exists, so this was not saved. Reload the page and try again.';
  }
  if (error?.code === '57014' || /statement timeout|canceling statement/i.test(raw)) {
    return 'The database took too long to answer. Reload the page to see what was saved, then try again.';
  }
  if (error?.code === '23503') return 'Other records still depend on this, so the database refused it.';
  if (error?.code === '23502') return 'A required value was missing, so the database refused it.';
  if (isLostResponse(error)) {
    return 'The connection dropped before an answer came back, so it is not known whether this was saved. Reload the page and look before you try again.';
  }
  if (/stay_unpublished/.test(raw)) return 'Assignments entered on this page cannot be published yet.';
  if (/grades_within_bounds/.test(raw)) {
    return 'A grade on this assignment is above its points. Raise the points, or fix that grade first.';
  }
  if (error?.code === '42703' || /schema cache|does not exist/i.test(raw)) {
    return 'This database has not been upgraded for this page yet. Nothing was changed.';
  }
  return text.replace(/\s*\([a-z_]+\)\s*$/i, '');
}

/** True when an error only means this database predates the columns the page needs. */
export function databaseNotReady(error) {
  if (!error) return false;
  return error.code === '42703' || error.code === 'PGRST204' || error.code === 'PGRST200' ||
    /does not exist|schema cache|could not find|Could not find/i.test(String(error.message || ''));
}

/* ══════════════════════════════════════════════════════════════════════════════
 * Form checks
 * ════════════════════════════════════════════════════════════════════════════ */

export const emptyForm = (kind, sections) => ({
  kindId: kind?.id || '',
  title: '',
  description: '',
  ...prefillFromKind(kind),
  points: '',
  lateAllowed: true,           // GRADE-RULES.md: new work accepts late submissions, marked as late
  isBonus: false,
  progIncluded: false,
  allDate: '',
  dayDates: Object.fromEntries(meetingDays(sections).map(d => [d, ''])),   // used only by a two-track course
  sameDate: false,
  time: DEFAULT_TIME,
  sectionDates: Object.fromEntries((sections || []).map(s => [s.id, ''])),
  interactiveSlug: '',
  interactiveUrl: '',
  interactiveTitle: '',
  interactiveDesc: '',
  objectives: null,            // [{key,label}] from a tutor setup file; null leaves the assignment's objectives alone
  withTutor: false,            // also offer an interactive tutor beside a typed response
  policy: 'choice',            // who earns credit when there are two paths (POLICIES)
  switchPolicy: 'lock_on_commit',
  swapTutor: false,            // replace the saved tutor with a different id
  lessonNumber: '',
  attemptLimit: '',            // attempts allowed per question on an auto-checked item; empty = no limit
  slug: '',                    // the assignment's own id, from a prefill link; the title makes one when empty
  opensDate: '',               // empty = the standard rolling window
  opensTime: '00:00',
});

/** Problems with a form, as plain sentences. An empty list means it may be saved. */
export function checkForm(form, { kinds = [], sections = [], slugFrozen = false, lockedPath = false, pointsLocked = false, noQuestions = false } = {}) {
  const out = [];
  // Questions answered on the site cannot be added once the assignment is published, so publishing one that has none
  // leaves cadets an empty page that staff cannot fill. Saving it unpublished is fine.
  if (noQuestions && form.publish === true) out.push('Add the questions first, then publish: an assignment with no questions cannot be published, and its questions cannot be changed once it is.');
  const pointsOwned = lockedPath ? !!pointsLocked : pointsOwnedByQuestions(form.grading);
  if (!String(form.title || '').trim()) out.push('Give the assignment a title.');
  if (String(form.title || '').length > 200) out.push('Keep the title under 200 characters.');
  if (String(form.description || '').length > 2000) out.push('Keep the description under 2000 characters.');
  if (!kinds.some(k => k.id === form.kindId)) out.push('Choose a kind.');
  if (!lockedPath) {
    if (!pairAllowed(form.delivery, form.grading)) out.push('That delivery and grading do not go together. Pick one of the cards under "How cadets do this work".');
    if ((form.delivery === 'interactive_tutor' || wantsTwoPaths(form)) && !slugFrozen) {
      if (!/^[a-z0-9-]+$/.test(String(form.interactiveSlug || '').trim())) {
        out.push('The interactive tutor needs its id: lowercase letters, numbers and hyphens, the same id the lesson posts to.');
      }
    }
    // A tutor a cadet can open needs a link before the assignment is published (the older editor demanded it at save; a draft
    // may wait, so a tutor can be made first and linked once it is published on claude.ai). A link that is not http(s) is never stored.
    const tutorReachable = form.delivery === 'interactive_tutor' || (wantsTwoPaths(form) && ['choice', 'tutor'].includes(form.policy || 'choice'));
    if (tutorReachable) {
      const url = String(form.interactiveUrl || '').trim();
      if (url && !/^https?:\/\//i.test(url)) out.push('The tutor link must start with http:// or https://.');
      else if (!url && form.publish === true) out.push('Enter the tutor link before publishing: cadets can open this tutor. Untick Published to save it as a draft and add the link later.');
    }
    if (wantsTwoPaths(form)) {
      const pol = form.policy || 'choice';
      if (!POLICIES.includes(pol)) out.push('Choose which path earns credit.');
      else if (pol === 'tutor' && form.grading === 'ai_drafted') {
        out.push('A typed response that is only practice cannot be drafted by the AI. Grade it by a person, or let it earn credit.');
      }
      if (form.switchPolicy && !SWITCH_POLICIES.includes(form.switchPolicy)) out.push('Choose what happens once a cadet commits.');
    }
  }
  const num = String(form.lessonNumber ?? '').trim();
  if (num !== '' && !(/^\d{1,5}$/.test(num) && Number(num) <= 32767)) out.push('The assignment number is a whole number from 0 to 32767, or empty.');
  if (form.opensDate) {
    if (!isRealDate(form.opensDate)) out.push('The date it opens is not a real date.');
    else if (!isRealTime(form.opensTime || '00:00')) out.push('Write the time to open like 00:00.');
    else if (!timeExists(form.opensDate, form.opensTime || '00:00')) {
      out.push(`${form.opensTime || '00:00'} is a time the clocks skip on ${form.opensDate}, so it cannot be an opening time. Choose another time to open.`);
    }
  }
  if (!lockedPath && isTypedResponse(form.delivery) && form.freeResponse) {
    for (const p of checkEditor(form.freeResponse)) out.push(p);
  }
  // The attempt limit applies to automatic marking only; a box left over from another delivery is ignored.
  if (form.grading === 'auto_checked') {
    const lim = String(form.attemptLimit ?? '').trim();
    if (lim !== '' && !(/^\d{1,3}$/.test(lim) && Number(lim) >= 1)) out.push('The number of attempts must be a whole number from 1 to 999, or empty.');
  }
  const pts = String(form.points ?? '').trim();
  if (pointsOwned) { /* set by the questions; nothing to check */ }
  else if (pts === '' || isNaN(Number(pts))) out.push('Enter the points (0 or more).');
  else if (Number(pts) < 0 || Number(pts) > 9999.99) out.push('Points must be between 0 and 9999.99.');
  else if (!/^\d+(\.\d{1,2})?$/.test(pts)) out.push('Points may have at most two decimals.');
  const time = form.time || DEFAULT_TIME;
  if (form.time && !isRealTime(form.time)) out.push('The time must look like 23:59.');
  const dates = [];                                   // every real date on the form, for the clock check below
  if (isTwoTrack(sections)) {
    // A course with M-day and T-day sections has two deadlines. One box typed once must not become both by accident.
    const days = meetingDays(sections);
    for (const d of days) {
      const v = form.dayDates?.[d];
      if (!v) continue;
      if (!isRealDate(v)) out.push(`The ${d}-day date is not a real date.`);
      else dates.push(v);
    }
    const given = days.filter(d => form.dayDates?.[d]);
    if (given.length && given.length < days.length && !form.sameDate) {
      out.push(`This course has ${days.join(' and ')} sections, which are due on different days. Enter a date for each (${days.join(', ')}), or tick "Both tracks get the same date" if that is what you mean.`);
    }
    if (form.sameDate && new Set(given.map(d => form.dayDates[d])).size > 1) {
      out.push('You ticked "Both tracks get the same date" but the dates you entered differ. Clear one, or untick the box.');
    }
  } else if (form.allDate) {
    if (!isRealDate(form.allDate)) out.push('The date for all sections is not a real date.');
    else dates.push(form.allDate);
  }
  const known = new Set(sections.map(s => s.id));
  for (const [id, d] of Object.entries(form.sectionDates || {})) {
    if (!d) continue;
    if (!known.has(id)) continue;
    if (!isRealDate(d)) out.push(`A section date is not a real date (${d}).`);
    else dates.push(d);
  }
  if (isRealTime(time)) {
    const missing = [...new Set(dates)].filter(d => !timeExists(d, time));
    if (missing.length) {
      out.push(`${time} does not exist in Mountain time on ${missing.join(', ')}, because the clocks skip that hour. Choose another time.`);
    }
  }
  // The release date may not fall after the earliest deadline: cadets would never see the work before it is due.
  if (form.opensDate && !out.length) {
    try {
      const sched = buildSchedule(form, sections, 'x');
      const dues = [sched.dueAt, ...sched.rows.map(r => r.due_at)].filter(Boolean).map(x => new Date(x).getTime()).filter(n => !isNaN(n));
      const opens = new Date(opensAtFor(form)).getTime();
      if (dues.length && opens > Math.min(...dues)) {
        out.push('The date it opens is after the earliest deadline, so cadets would not see it before it is due. Choose an earlier date.');
      }
    } catch { /* a date problem is already listed */ }
  }
  return out;
}

/* ══════════════════════════════════════════════════════════════════════════════
 * "More options": what a first-time form hides, and when it must show it
 * ════════════════════════════════════════════════════════════════════════════ */

/**
 * The form shows the basics, how cadets do the work, the due date (with a date for each track) and the grading options
 * (late work, extra credit, Counts at Prog). The settings most assignments never need sit behind a closed "Advanced
 * settings" control: the description, the assignment number, a limit on attempts, the deadline time, when cadets can see
 * it, and a date for one section. How the work is done and graded is chosen on the cards; the questions, with the reading
 * link and the reference file of a typed response, are written on the Questions page.
 *
 * A saved assignment opens with the control already open when ANY of those holds something other than its default,
 * so a value that is set is never hidden from the person editing it. The defaults are: no description, no number, no
 * limit on attempts, the rolling release, 23:59, and no date of its own for a section. Pure.
 *
 * @param {object|null} item     the saved assignment, or null for a new one (a new form is closed)
 * @param {object} ctx           { sections, sched: scheduleToForm(...) } (prefill and kind are accepted and no longer used)
 */
export function needsMoreOptions(item, { sched = null } = {}) {
  if (!item) return false;
  if (String(item.description || '').trim()) return true;
  if (item.attemptLimit != null) return true;                 // a limit on attempts lives in there
  if (item.position != null || item.opensAt) return true;   // an assignment number or a fixed opening date lives in there
  if (sched) {
    if (sched.time && sched.time !== DEFAULT_TIME) return true;
    if (Object.values(sched.sectionDates || {}).some(Boolean)) return true;
  }
  return false;
}

/**
 * Which hidden field a problem sentence from checkForm() is about: an element id inside "Advanced settings", or '' when
 * the sentence is about a field that is always shown. The page opens the control and points at that field.
 */
export function moreOptionsTarget(problem) {
  const t = String(problem || '');
  if (/tutor needs its id/i.test(t)) return 'i-islug';
  if (/tutor link/i.test(t)) return 'i-iurl';
  if (/time must look like|does not exist in Mountain time/i.test(t)) return 'i-time';
  if (/description/i.test(t)) return 'i-desc';
  if (/section date/i.test(t)) return 'i-sections';
  if (/assignment number/i.test(t)) return 'i-num';
  if (/number of attempts/i.test(t)) return 'i-attempts';
  if (/it opens|time to open|to open\./i.test(t)) return 'i-opens';
  if (/earns credit|only practice|which path/i.test(t)) return 'i-policy';
  if (/once a cadet commits/i.test(t)) return 'i-switch';
  if (/-day date|due on different days|Both tracks get the same date/i.test(t)) return 'i-daybox';
  return '';
}

/* ══════════════════════════════════════════════════════════════════════════════
 * Reading
 * ════════════════════════════════════════════════════════════════════════════ */

const ITEM_SELECT =
  `id,assignment_id,points_possible,grading_mode,due_at,due_by_day,is_published,position,updated_at,attempt_limit,` +
  `late_allowed,is_bonus,prog_included,opens_at,switch_policy,${NEW_PAGE_COLUMN},` +
  `assignments!inner(id,slug,title,description,kind_id),` +
  `offering_activities(grading_role,available_after,is_visible,delivery,grading,position,activities(id,slug,modality,title,content)),` +
  `assignment_due_dates(section_id,due_at)`;

/**
 * Everything the page lists for one course offering.
 * @returns {Promise<{ error?: object, items: object[], sections: object[], kinds: object[] }>}
 */
export async function loadItems(db, courseOfferingId) {
  const [kindsR, secR, itemsR] = await Promise.all([
    db.from('assignment_kinds').select('id,label,sort_order,default_delivery,default_grading').order('sort_order'),
    db.from('sections').select('id,code,meeting_days,period').eq('course_offering_id', courseOfferingId).order('code'),
    db.from('assignment_offerings').select(ITEM_SELECT).eq('course_offering_id', courseOfferingId),
  ]);
  const error = kindsR.error || secR.error || itemsR.error || null;
  if (error) return { error, items: [], sections: [], kinds: [] };
  const kinds = kindsR.data || [];
  const sections = secR.data || [];
  const items = (itemsR.data || []).map(r => shapeItem(r, kinds, sections));
  items.sort((a, b) => (a.firstDue ?? Infinity) - (b.firstDue ?? Infinity) || a.title.localeCompare(b.title));
  return { items, sections, kinds };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** One deadline's local day as { d, mon, y }, in the course time zone, or null. */
const dueDay = (ms) => {
  const z = instantToZone(new Date(ms).toISOString());
  if (!z) return null;
  const [y, m, d] = z.date.split('-').map(Number);
  return { d, mon: MONTHS[m - 1], y, time: z.time };
};

/** The distinct deadlines of one item, earliest first, as milliseconds. */
const dueStamps = (row) => {
  const stamps = new Set();
  if (row.due_at) stamps.add(new Date(row.due_at).getTime());
  for (const r of row.assignment_due_dates || []) stamps.add(new Date(r.due_at).getTime());
  return [...stamps].filter(n => !isNaN(n)).sort((a, b) => a - b);
};

/**
 * The dates of one item, short enough for one line of the list: "10 Dec", "10-11 Dec", "30 Nov-1 Dec", or "No date". No year
 * (a term sits inside one year) and no time (every deadline is the course's usual hour). describeDatesLong has the detail.
 * The local DAY decides the text, so two sections due at different hours of one day read as that one day.
 */
export function describeDates(row) {
  const list = dueStamps(row);
  if (!list.length) return 'No date';
  const a = dueDay(list[0]), b = dueDay(list[list.length - 1]);
  if (!a || !b) return '';
  if (a.d === b.d && a.mon === b.mon && a.y === b.y) return `${a.d} ${a.mon}`;
  if (a.mon === b.mon && a.y === b.y) return `${a.d}\u2013${b.d} ${a.mon}`;
  return `${a.d} ${a.mon}\u2013${b.d} ${b.mon}`;
}

/** The same dates in full, for the hover text: with the year, the time when it is not the usual one, and the count. */
export function describeDatesLong(row, sections = []) {
  const list = dueStamps(row);
  if (!list.length) return 'No date';
  const one = (ms) => { const v = dueDay(ms); return v ? `${v.d} ${v.mon} ${v.y}${v.time === DEFAULT_TIME ? '' : ' ' + v.time}` : ''; };
  if (list.length === 1) return one(list[0]);
  const some = (sections || []).length > 1 ? ' by section' : '';
  return `${list.length} dates${some}, ${one(list[0])} to ${one(list[list.length - 1])}`;
}

/**
 * The (delivery, grading) a path has. A path made before those two columns existed may still hold nothing in them; the
 * database fills them from the kind of activity on the first write (migration 027), and this does the same for reading, so
 * an item made on the older page opens exactly as one made here: a written path is a typed response graded by a person, an
 * interactive path is the tutor graded by effort. A path that holds a pair keeps it.
 */
export function effectivePair(modality, delivery, grading) {
  if (delivery && grading) return { delivery, grading };
  if (modality === 'written') return { delivery: 'typed_response', grading: 'human_graded' };
  if (modality === 'interactive') return { delivery: 'interactive_tutor', grading: 'effort' };
  return { delivery: delivery || null, grading: grading || null };
}

export function shapeItem(r, kinds = [], sections = []) {
  const kind = kinds.find(k => k.id === r.assignments?.kind_id);
  const paths = [...(r.offering_activities || [])].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  const dues = [r.due_at, ...(r.assignment_due_dates || []).map(x => x.due_at)].filter(Boolean)
    .map(x => new Date(x).getTime()).filter(n => !isNaN(n));
  return {
    offeringId: r.id,
    assignmentId: r.assignment_id,
    title: r.assignments?.title || '',
    slug: r.assignments?.slug || '',
    description: r.assignments?.description || '',
    kindId: r.assignments?.kind_id || '',
    kindLabel: kind?.label || r.assignments?.kind_id || '',
    points: Number(r.points_possible),
    pointsText: String(r.points_possible ?? ''),
    isNew: r[NEW_PAGE_COLUMN] === true,
    isPublished: r.is_published === true,
    lateAllowed: r.late_allowed === true,
    isBonus: r.is_bonus === true,
    progIncluded: r.prog_included === true,
    position: r.position ?? null,
    attemptLimit: r.attempt_limit ?? null,
    opensAt: r.opens_at || null,
    switchPolicy: r.switch_policy || 'lock_on_commit',
    paths: paths.map(p => ({
      ...effectivePair(p.activities?.modality, p.delivery, p.grading), role: p.grading_role,
      modality: p.activities?.modality, activityId: p.activities?.id, slug: p.activities?.slug,
      title: p.activities?.title || '', order: p.position ?? 0,
      availableAfter: p.available_after || 'always', isVisible: p.is_visible !== false,
      content: p.activities?.content || {},
    })),
    tutorSlug: (paths.find(p => p.activities?.modality === 'interactive')?.activities?.slug) || null,
    deliveryText: paths.map(p => { const e = effectivePair(p.activities?.modality, p.delivery, p.grading);
      return DELIVERY_LABEL[e.delivery] || e.delivery || p.activities?.modality || ''; }).join(' / '),
    gradingText: paths.map(p => { const e = effectivePair(p.activities?.modality, p.delivery, p.grading);
      return GRADING_LABEL[e.grading] || e.grading || ''; }).join(' / '),
    dueText: describeDates(r),
    dueTitle: describeDatesLong(r, sections),
    firstDue: dues.length ? Math.min(...dues) : null,
    dueRows: r.assignment_due_dates || [],
    dueAt: r.due_at,
    dueByDay: r.due_by_day || {},
    updatedAt: r.updated_at || null,        // sent back as the optimistic check on a save
  };
}

/* ══════════════════════════════════════════════════════════════════════════════
 * Writing
 * ════════════════════════════════════════════════════════════════════════════ */

/** The attempt limit as stored: a whole number, or null for no limit. Blank means none. */
const attemptLimitOf = (form) => {
  const s = String(form.attemptLimit ?? '').trim();
  return s === '' ? null : Number(s);
};

const offeringColumns = (form, sched, pointsOwned, { position = true, dates = true, opens = true } = {}) => ({
  ...(form.grading === 'auto_checked' ? { attempt_limit: attemptLimitOf(form) } : {}),
  ...(pointsOwned ? {} : { points_possible: Number(form.points) }),
  // The deadline columns are written only when the dates on the form differ from the dates the form was opened with.
  // An item made on the older page may hold a deadline the form cannot show exactly (a different time on each track, say),
  // and a save that did not touch the dates must not rewrite them.
  ...(dates ? { due_at: sched.dueAt, due_by_day: sched.dueByDay } : {}),
  late_allowed: !!form.lateAllowed,
  is_bonus: !!form.isBonus,
  prog_included: !!form.progIncluded,
  ...(opens ? { opens_at: opensAtFor(form) } : {}),
  ...(position ? { position: positionFor(form) } : {}),
  // The rule for a cadet who has committed only means something when there are two paths to choose between.
  ...(wantsTwoPaths(form) && (form.policy || 'choice') === 'choice' ? { switch_policy: form.switchPolicy || 'lock_on_commit' } : {}),
});

/** Set the published state of one offering. The form's choice, never a literal. Returns an error or null. */
export async function publishStep(db, offeringId, want) {
  const r = await db.from('assignment_offerings').update({ is_published: !!want }).eq('id', offeringId);
  return r.error || null;
}

/** Write the objectives a lesson file carried, once its lesson is stored, so the two never disagree. */
export async function saveObjectives(db, assignmentId, objectives) {
  const r = await db.from('assignments').update({ objectives }).eq('id', assignmentId);
  return r.error || null;
}

/** The sentence for a publish that was refused: the older editor's plain text where it has one, else the database's own. */
export function publishErrorText(error) {
  return publishRefusalMessage(error) || ('Could not publish: ' + plainError(error));
}

async function replaceDueRows(db, offeringId, rows) {
  const del = await db.from('assignment_due_dates').delete().eq('assignment_offering_id', offeringId);
  if (del.error) return del.error;
  if (rows.length) {
    const ins = await db.from('assignment_due_dates').insert(rows);
    if (ins.error) return ins.error;
  }
  return null;
}

/** Undo a half-made create: the offering first (it restricts the assignment), then the assignment. */
async function undoCreate(db, made) {
  if (made.offeringId) await db.from('assignment_offerings').delete().eq('id', made.offeringId);
  if (made.assignmentId) await db.from('assignments').delete().eq('id', made.assignmentId);
}

/** The `content` for a path that is being created: a tutor's link, a typed response's questions, nothing for the rest. */
function newPathContent(form) {
  if (form.delivery === 'interactive_tutor') {
    return { artifact_url: String(form.interactiveUrl || '').trim() || null, description: String(form.interactiveDesc || '').trim() || null };
  }
  // A typed response made on the Assignments page starts from the usual set (the two reading questions). Its questions are
  // written afterwards on the Questions page; a form that carries an editor (a test, or an older route) is used as it is.
  if (isTypedResponse(form.delivery)) return contentFromEditor(form.freeResponse || starterEditor(form), { keepKeys: true });
  return {};
}

/** The question set a new typed response starts with, holding the form's access setting. */
export function starterEditor(form = {}) {
  const ed = emptyEditor();
  ed.access = form.access === ACCESS_BY_PERMISSION ? ACCESS_BY_PERMISSION : ACCESS_OPEN;
  return ed;
}

/**
 * The context a save is given, built from what bootstrap() hands the page. The page and every test build it this one way, so
 * a field a save needs cannot be present in a test and missing in the page (the release of committed cadets needs the person
 * acting, and a hand-built test context once supplied it while the page's did not).
 * @param {object} pageCtx  the object bootstrap() returns
 * @param {object[]} sections  the sections of the course offering on screen
 */
export function saveContext(pageCtx, sections) {
  return {
    courseId: pageCtx?.currentCourse,
    courseCode: pageCtx?.currentCourseCode,
    courseOfferingId: pageCtx?.currentOffering,
    sections: sections || [],
    user: pageCtx?.user?.id ? { id: pageCtx.user.id } : null,
  };
}

/**
 * Create a new item. Never publishes.
 *
 * ctx = saveContext(...) = { courseId, courseCode, courseOfferingId, sections, user }
 * @returns {Promise<{ error: object|null, offeringId?: string, assignmentId?: string, slug?: string }>}
 */
export async function createItem(db, ctx, form) {
  const made = {};
  const fail = async (error) => { await undoCreate(db, made); return { error, ...made }; };

  const slugged = await freeSlug(db, ctx.courseId, slugify(form.slug || form.title));
  if (slugged.error) return { error: slugged.error };
  const plan = pathPlan(form);

  let r = await db.from('assignments').insert({
    course_id: ctx.courseId, kind_id: form.kindId, slug: slugged.slug,
    title: String(form.title).trim(), description: String(form.description || '').trim() || null,
    objectives: Array.isArray(form.objectives) ? form.objectives : [],
  }).select('id').single();
  if (r.error) return { error: r.error };
  made.assignmentId = r.data.id;
  made.slug = slugged.slug;

  // One activity per path: the single path of an ordinary item, or the typed response and then the tutor.
  const activityIds = [];
  for (const step of plan) {
    const isTutor = step.delivery === 'interactive_tutor';
    const modality = DELIVERY_MODALITY[step.delivery];
    r = await db.from('activities').insert({
      assignment_id: made.assignmentId,
      modality,
      slug: isTutor ? String(form.interactiveSlug).trim() : pathSlug(ctx.courseCode, slugged.slug, modality),
      title: isTutor && step.which === 'tutor' ? tutorTitleFrom(form) : String(form.title).trim(),
      content: step.which === 'tutor' ? tutorContentFrom(form) : newPathContent(form),
      position: step.position,
    }).select('id').single();
    if (r.error) return fail(r.error);
    activityIds.push(r.data.id);
  }

  // The marker goes on at creation, before any path exists, so the rules that hold a new-page item
  // back are in force from its first row. is_published is stated, never left to a default.
  const sched = buildSchedule(form, ctx.sections, null);
  r = await db.from('assignment_offerings').insert({
    course_offering_id: ctx.courseOfferingId,
    assignment_id: made.assignmentId,
    ...offeringColumns(form, sched, pointsOwnedByQuestions(form.grading)),
    ...(pointsOwnedByQuestions(form.grading) ? { points_possible: 0 } : {}),
    is_published: false,
    [NEW_PAGE_COLUMN]: true,
  }).select('id').single();
  if (r.error) return fail(r.error);
  made.offeringId = r.data.id;

  for (let i = 0; i < plan.length; i++) {
    const step = plan[i];
    r = await db.from('offering_activities').insert({
      assignment_offering_id: made.offeringId, activity_id: activityIds[i],
      grading_role: step.role, available_after: 'always', is_visible: true, position: step.position,
      delivery: step.delivery, grading: step.grading, warn_earns_full: warnEarnsFull(step.delivery, step.grading),
    });
    if (r.error) return fail(r.error);
  }

  const rows = buildSchedule(form, ctx.sections, made.offeringId).rows;
  const dueErr = await replaceDueRows(db, made.offeringId, rows);
  if (dueErr) return fail(dueErr);

  // Last, so a refusal leaves a complete item that is simply not published yet.
  if (form.publish === true) {
    const pubErr = await publishStep(db, made.offeringId, true);
    if (pubErr) return { error: null, ...made, publishError: pubErr };
  }

  return { error: null, ...made };
}

/** Counts of work attached to an offering: what a removal or a delivery change would destroy. */
export async function countWork(db, offeringId) {
  const [subs, grades] = await Promise.all([
    db.from('submissions').select('*', { count: 'exact', head: true }).eq('assignment_offering_id', offeringId),
    db.from('grades').select('*', { count: 'exact', head: true }).eq('assignment_offering_id', offeringId),
  ]);
  const error = subs.error || grades.error || null;
  return { error, submissions: subs.count || 0, grades: grades.count || 0 };
}

const chunks = (list, n) => { const out = []; for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n)); return out; };

/**
 * How many questions, and how many answer-key versions, the given activities hold. Deleting an activity deletes
 * all of them (their foreign keys cascade) and there is no snapshot, so a removal or a delivery switch says these
 * numbers first. Every version of a key counts, superseded ones included: they are history.
 * @returns {Promise<{ error: object|null, questions: number, keys: number }>}
 */
export async function countQuestionsAndKeys(db, activityIds) {
  const ids = [];
  // The API serves at most 1000 rows a request whatever limit is asked for, so an activity with more questions than
  // that (retired ones count) would show a smaller number here than the cascade deletes. Read a page at a time.
  for (const part of chunks(activityIds || [], 50)) {
    for (let from = 0; ; from += 1000) {
      const r = await db.from('questions').select('id').in('activity_id', part).order('id').range(from, from + 999);
      if (r.error) return { error: r.error, questions: 0, keys: 0 };
      ids.push(...(r.data || []).map(x => x.id));
      if ((r.data || []).length < 1000) break;
    }
  }
  let keys = 0;
  for (const part of chunks(ids, 100)) {
    const r = await db.from('question_keys').select('*', { count: 'exact', head: true }).in('question_id', part);
    if (r.error) return { error: r.error, questions: 0, keys: 0 };
    keys += r.count || 0;
  }
  return { error: null, questions: ids.length, keys };
}

/** Does the acknowledgement the person gave cover exactly what would be deleted now? */
export const ackCovers = (ack, impact) =>
  !!ack && ack.questions === impact.questions && ack.keys === impact.keys && (impact.keys === 0 || ack.keysConfirmed === true);

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** The warning shown before an item is removed, with the counts. */
export function removalWarning(title, impact) {
  const base = `Remove "${title}"? This deletes the assignment and its dates. It cannot be undone.`;
  if (!impact || (!impact.questions && !impact.keys)) return base;
  return `${base}\n\nIt also deletes its ${plural(impact.questions, 'question', 'questions')} and ` +
    `${plural(impact.keys, 'answer key version', 'answer key versions')}. There is no copy to bring them back from.`;
}

/** The warning shown before a delivery switch that would delete the old path and everything under it. */
export function switchWarning(title, impact) {
  return `Changing how "${title}" is delivered replaces its current path, and deletes the ${plural(impact.questions, 'question', 'questions')} ` +
    `and ${plural(impact.keys, 'answer key version', 'answer key versions')} under it. There is no copy to bring them back from. Change it anyway?`;
}

/**
 * The sections whose effective deadline (their own row, else the offering default) moves EARLIER in this save. A deadline
 * that is new, removed or later is not in the list. Pure.
 * @returns {string[]} section ids
 */
export function earlierSections(item, sched, sections = []) {
  const t = (iso) => { const n = new Date(iso).getTime(); return Number.isNaN(n) ? null : n; };
  const oldRows = new Map((item.dueRows || []).map(r => [r.section_id, t(r.due_at)]));
  const newRows = new Map((sched.rows || []).map(r => [r.section_id, t(r.due_at)]));
  const oldDef = item.dueAt ? t(item.dueAt) : null;
  const newDef = sched.dueAt ? t(sched.dueAt) : null;
  const out = [];
  for (const s of sections || []) {
    const o = oldRows.has(s.id) ? oldRows.get(s.id) : oldDef;
    const n = newRows.has(s.id) ? newRows.get(s.id) : newDef;
    if (o != null && n != null && n < o) out.push(s.id);
  }
  return out;
}

/** One stable text for a schedule, so two can be compared. */
const scheduleKey = (s) => JSON.stringify({
  dueAt: s?.dueAt || null,
  dueByDay: Object.fromEntries(Object.entries(s?.dueByDay || {}).sort()),
  rows: (s?.rows || []).map(r => [r.section_id, r.due_at]).sort(),
});

/**
 * True when the dates on the form are the dates the form shows for this item as saved. Then the save leaves the three stored
 * date places (due_at, due_by_day and the per-section rows) exactly as they are. The form reads a stored deadline back as a date
 * and one time, so an item whose tracks were saved at different times, or whose seconds are not :59, would be rewritten by a
 * save that changed nothing. Pure.
 */
export function datesUnchanged(item, form, sections = []) {
  const shown = scheduleToForm({ due_at: item.dueAt, due_by_day: item.dueByDay }, item.dueRows, sections);
  return scheduleKey(buildSchedule(form, sections, item.offeringId)) === scheduleKey(buildSchedule(shown, sections, item.offeringId));
}

/** True when the opening date on the form is the one the form shows for this item as saved (the standard window is empty). Pure. */
export function opensUnchanged(item, form) {
  const was = releaseFromOpensAt(item.opensAt);
  const wasDate = was.mode === 'custom' ? was.date : '';
  const nowDate = form.opensDate || '';
  if (!wasDate && !nowDate) return true;
  return wasDate === nowDate && (was.time || '00:00') === (form.opensTime || '00:00');
}

/**
 * The text of the content a question set would store, for telling whether the person changed it. The page takes this when the
 * form opens and again at save; if the two match, the stored questions are not rewritten. A save that rewrote them would stamp
 * roles and trim fields on a set the person never touched.
 */
export const contentSnapshot = (editor) => JSON.stringify(contentFromEditor(editor, { keepKeys: false }));

/**
 * The settings of a typed response that the Assignments page still holds, saved by themselves: its access (open, or by
 * the instructor's permission) and its title, which follows the assignment's. The questions are written on the Questions
 * page, so only these fields change. The stored content is read again just before the write, so questions saved meanwhile
 * on the Questions page are kept. Returns an error or null. `access` undefined means the form did not say; it is then kept.
 */
export async function saveAccess(db, path, access, title) {
  const patch = {};
  const t = title == null ? null : String(title).trim();
  if (t && (path.title || '') !== t) patch.title = t;
  if (access !== undefined && access !== null) {
    const want = access === ACCESS_BY_PERMISSION ? ACCESS_BY_PERMISSION : ACCESS_OPEN;
    const had = path.content?.access === ACCESS_BY_PERMISSION ? ACCESS_BY_PERMISSION : ACCESS_OPEN;
    if (want !== had) {
      const r = await db.from('activities').select('content,updated_at').eq('id', path.activityId).maybeSingle();
      if (r.error) return r.error;
      if (!r.data) return { message: 'The typed response of this assignment no longer exists. Reload the page.' };
      patch.content = { ...(r.data.content || {}), access: want };
      // The write is guarded on the row as read, so questions saved on the Questions page in between are never overwritten.
      const u = await db.from('activities').update(patch).eq('id', path.activityId).eq('updated_at', r.data.updated_at).select('id');
      if (u.error) return u.error;
      if (!u.data || u.data.length !== 1) return { message: 'The questions of this assignment were saved by someone else while this saved. The access setting was not changed. Reload the page and save again.' };
      return null;
    }
  }
  if (!Object.keys(patch).length) return null;
  const u = await db.from('activities').update(patch).eq('id', path.activityId);
  return u.error || null;
}

/**
 * Do the question points add up to the assignment's points? `over`: the questions total more, so the grade is capped at the
 * assignment's points (the clamp in faculty-grade.js). `under`: they total less, so no cadet can reach full points.
 * Null when they match, or when the assignment's points are not a positive number (nothing to compare with).
 * @returns {{ kind: 'over'|'under', questions: number, assignment: number }|null}
 */
export function pointsMismatch(editor, assignmentPoints) {
  const a = Number(assignmentPoints);
  if (!editor || !Number.isFinite(a) || a <= 0) return null;
  const q = Math.round(questionPoints(editor) * 1000) / 1000;
  if (q === a) return null;
  return { kind: q > a ? 'over' : 'under', questions: q, assignment: a };
}

/**
 * Save the questions of a typed response from the Questions page. `target` is { offeringId, activityId, updatedAt, points,
 * questions } as the page read it (questions: the stored list); `editor` is the question editor.
 *
 * The same rules as a save from the Assignments page: every check first; a stored question cannot be dropped once the
 * assignment has work; a change to question points on graded work is asked first ({ needsPointsConfirm }), and then the
 * grades already given are rewritten. The write is guarded on the activity's `updated_at`, so a save over a newer one is
 * refused ({ error: CHANGED_ERROR }) and nothing is written.
 *
 * `ack.assignmentPoints` (a number) also sets the assignment's points, after the questions are written: the "change the
 * assignment to N points" answer of the points check. It is asked first on graded work, like a question-points change.
 * @returns {Promise<{ error: object|null, problems?: string[], needsPointsConfirm?: object, rescored?: number, unchanged?: boolean }>}
 */
export async function saveWrittenQuestions(db, target, editor, ack = null) {
  const problems = checkEditor(editor);
  if (problems.length) return { error: null, problems };
  const newPoints = ack?.assignmentPoints != null ? Number(ack.assignmentPoints) : null;
  if (newPoints != null && !(Number.isFinite(newPoints) && newPoints > 0)) return { error: { message: 'The new points of the assignment must be a number above 0.' } };
  const assignMove = newPoints != null && newPoints !== Number(target.points);
  const contentSame = !!(editor.baseline && editor.baseline === contentSnapshot(editor));
  if (contentSame && !assignMove) return { error: null, unchanged: true };
  // Without the time the row was read at, a save could overwrite a newer one unseen. Refuse instead.
  if (!contentSame && !target.updatedAt) return { error: CHANGED_ERROR };
  const content = contentFromEditor(editor, { keepKeys: false });
  const prevQs = target.questions || [];
  const kept = new Set(content.questions.map(q => q.id));
  const dropped = contentSame ? [] : prevQs.filter(q => q?.id && !kept.has(q.id));
  const qPointsMove = !contentSame && pointsChanged(prevQs, content.questions);
  if (dropped.length || ((qPointsMove || assignMove) && !ack?.points)) {
    const w = await countWork(db, target.offeringId);
    if (w.error) return { error: w.error };
    if (dropped.length && (w.submissions || w.grades)) {
      return { error: { message: `${REMOVAL_LOCKED_NOTE} (${dropped.length === 1 ? 'One question' : dropped.length + ' questions'} would have gone; ${w.submissions} submission${w.submissions === 1 ? '' : 's'} and ${w.grades} grade${w.grades === 1 ? '' : 's'} exist.) Nothing was changed.` } };
    }
    if ((qPointsMove || assignMove) && !ack?.points && w.grades) {
      return { error: null, needsPointsConfirm: { grades: w.grades, submissions: w.submissions, from: Number(target.points),
        to: assignMove ? newPoints : Number(target.points), assignmentPoints: assignMove, questionPoints: qPointsMove } };
    }
  }
  let updatedAt = target.updatedAt;
  if (!contentSame) {
    const u = await db.from('activities').update({ content }).eq('id', target.activityId).eq('updated_at', target.updatedAt).select('id,updated_at');
    if (u.error) return { error: u.error };
    if (!u.data || u.data.length !== 1) return { error: CHANGED_ERROR };
    updatedAt = u.data[0].updated_at;
  }
  // Only the question points rescore grades, exactly as on the Assignments page: a change to the assignment's points alone
  // writes points_possible and leaves the marks already given as they are.
  let pointsError = '';
  if (assignMove) {
    // Guarded on the points as read, so a change made on the Assignments page in between is not overwritten unseen.
    const p = await db.from('assignment_offerings').update({ points_possible: newPoints })
      .eq('id', target.offeringId).eq('points_possible', Number(target.points)).select('id');
    if (p.error || !p.data || p.data.length !== 1) {
      pointsError = 'The assignment\'s points were not changed' + (p.error ? ` (${p.error.message || 'unknown error'})` : ': they were changed by someone else while this saved') + '.';
    }
  }
  const possible = assignMove && !pointsError ? newPoints : Number(target.points);
  let rescored = 0, rescoreError = '';
  if (qPointsMove) {
    try {
      rescored = await retroactivelyUpdateGrades(target.offeringId, content.questions, possible);
    } catch (e) {
      rescoreError = 'The grades already given could not be updated to the new question points (' + (e?.message || 'unknown error') + '). Some grades still hold the old values.';
    }
  }
  if (pointsError || rescoreError) {
    const lead = contentSame ? '' : 'The questions were saved. ';
    // `saved` tells the page to read the item again; with the questions unchanged and the points refused, nothing was written.
    return { error: { message: lead + [pointsError, rescoreError].filter(Boolean).join(' ') + (pointsError ? ' Reload the page and check them.' : '') },
      saved: !contentSame || (!pointsError && assignMove), updatedAt, rescored };
  }
  return { error: null, rescored, updatedAt, pointsSetTo: assignMove ? newPoints : undefined };
}

/**
 * Of the active cadets in the given sections, how many have committed this assignment and how many have not.
 * @returns {Promise<{ error?: object, submitted: number, notSubmitted: number }>}
 */
export async function deadlineImpact(db, offeringId, sectionIds) {
  const ids = [];
  for (const part of chunks(sectionIds, 50)) {
    for (let from = 0; ; from += 1000) {
      const r = await db.from('enrollments').select('id').in('section_id', part).eq('status', 'active').order('id').range(from, from + 999);
      if (r.error) return { error: r.error, submitted: 0, notSubmitted: 0 };
      ids.push(...(r.data || []).map(x => x.id));
      if ((r.data || []).length < 1000) break;
    }
  }
  const done = new Set();
  for (const part of chunks(ids, 100)) {
    const r = await db.from('submissions').select('enrollment_id').eq('assignment_offering_id', offeringId).eq('status', 'committed').in('enrollment_id', part);
    if (r.error) return { error: r.error, submitted: 0, notSubmitted: 0 };
    for (const x of r.data || []) done.add(x.enrollment_id);
  }
  return { error: null, submitted: done.size, notSubmitted: ids.length - done.size };
}

/** The warning shown before a deadline moves earlier on an item that already has cadet work. A person decides; nothing blocks. */
export function deadlineEarlierWarning(title, impact) {
  return `“${title}” already has cadet work. You are moving its deadline earlier for ${plural(impact.sections, 'section', 'sections')}. ` +
    `${plural(impact.notSubmitted, 'cadet', 'cadets')} there ${impact.notSubmitted === 1 ? 'has' : 'have'} not submitted yet and would have less time ` +
    `(${plural(impact.submitted, 'cadet has', 'cadets have')} already submitted). Moving a deadline earlier is a decision for a person, ` +
    'so confirm only if that is what you mean. Move it earlier anyway?';
}

/**
 * True when this save lowers (or first sets) the attempt limit of an automatically checked item. Raising it, clearing it, or an
 * item that is not automatically checked is not a lowering. Pure.
 */
export function attemptLimitLowers(item, form) {
  if (form.grading !== 'auto_checked') return false;
  const s = String(form.attemptLimit ?? '').trim();
  if (s === '' || !/^\d{1,3}$/.test(s)) return false;
  const next = Number(s);
  return item.attemptLimit == null || next < Number(item.attemptLimit);
}

/**
 * Of the cadets who have answered this item, how many have already used MORE attempts on some question than the new limit
 * allows, and the most any one of them used. Their stored attempts and grades are not changed by a lower limit; they can only
 * answer no more. Reads the attempts above the new limit, so the answer is small.
 * @returns {Promise<{ error: object|null, cadets: number, highest: number }>}
 */
export async function attemptsOverLimit(db, offeringId, limit) {
  const over = new Set();
  let highest = 0;
  for (let from = 0; ; from += 1000) {
    const r = await db.from('question_attempts').select('enrollment_id,attempt_no').eq('assignment_offering_id', offeringId)
      .gt('attempt_no', limit).order('id').range(from, from + 999);
    if (r.error) return { error: r.error, cadets: 0, highest: 0 };
    for (const x of r.data || []) { over.add(x.enrollment_id); if (x.attempt_no > highest) highest = x.attempt_no; }
    if ((r.data || []).length < 1000) break;
  }
  return { error: null, cadets: over.size, highest };
}

/** The warning shown before the attempt limit is set below what some cadets have used. A person decides; nothing blocks. */
export function attemptLowerWarning(title, impact) {
  return `“${title}” already has answers. You are setting the limit to ${plural(impact.limit, 'attempt', 'attempts')} for each question, ` +
    `and ${plural(impact.cadets, 'cadet has', 'cadets have')} already used more than that (the most is ${impact.highest}). ` +
    'Nothing already answered or graded changes, but those cadets can answer no more on the questions where they are over. ' +
    'Lowering a limit is a decision for a person, so confirm only if that is what you mean. Lower it anyway?';
}

/** The warning shown before an item that has cadet work is unpublished. Nothing is deleted; cadets stop seeing it. */
export function unpublishWarning(title, impact) {
  return `“${title}” already has ${plural(impact.submissions, 'submission', 'submissions')} and ${plural(impact.grades, 'grade', 'grades')}. ` +
    'Unpublishing it hides it from cadets, so they cannot open it or hand anything in until it is published again. ' +
    'Nothing already submitted or graded is deleted. Unpublish it anyway?';
}

export const KEYS_SECOND_CONFIRM =
  'This deletes answer keys, which are versioned history and cannot be recovered. Are you sure you want to delete them?';

/**
 * Save changes to an item, whichever page entered it. Fields the form did not change are left as stored (dates, opening date, questions, tutor).
 * The kind, title, description, points, dates and flags always save. Delivery and grading save when
 * the item has exactly one path; with more, the form leaves them alone.
 *
 * Optimistic check: the offering row is updated only if its `updated_at` is still the one the form was opened on
 * (item.updatedAt). If another window saved first, nothing is written.
 *
 * A delivery switch that replaces the path deletes the old path's questions and keys. If there are any, nothing is
 * written and `{ needsConfirm: { questions, keys } }` comes back; call again with `ack` set to those numbers (and
 * `keysConfirmed: true` when keys are among them) after the person has agreed.
 *
 * Order: every check first, then the offering row (guarded; all its columns in one statement), then the title and
 * path, then the date rows. A failure after the offering row is returned with `partial`, a sentence saying what was
 * already saved.
 */
/**
 * Every question id the activity has a row for, including ones no longer in its content and ones with no key. The
 * editor never hands out any of them again. A failed read returns an empty list and the error; the editor then still
 * avoids every id in the stored content and every id that has a key.
 */
export async function loadQuestionIds(db, activityId) {
  const { data, error } = await db.from('questions').select('qid').eq('activity_id', activityId);
  if (error) return { qids: [], error };
  return { qids: (data || []).map(r => r.qid).filter(Boolean), error: null };
}

export async function updateItem(db, ctx, item, form, ack = null) {
  const fresh = await db.from('assignment_offerings')
    .select(`id,updated_at,${NEW_PAGE_COLUMN}`).eq('id', item.offeringId).maybeSingle();
  if (fresh.error) return { error: fresh.error };
  if (!fresh.data) return { error: { message: 'This assignment no longer exists. Reload the page.' } };
  // Either page may have made the item; the marker says which, and no longer decides whether it can be edited here.
  if (item.updatedAt && fresh.data.updated_at !== item.updatedAt) return { error: CHANGED_ERROR };

  // ---- decide the path step, and refuse or ask, before anything is written ----
  const shape = pathShape(item.paths);
  const single = shape.kind === 'single' ? shape.main : null;
  const duo = shape.kind === 'choice' ? shape : null;           // a typed response and a tutor, both editable here
  const wantModality = DELIVERY_MODALITY[form.delivery];
  const wantTwo = wantsTwoPaths(form);
  // A tutor-only assignment moving to "Both" keeps its tutor (id, link and reports) and gains a typed path beside it; a
  // two-path assignment moving to "Interactive tutor" keeps the tutor and loses the typed path. Neither is a replacement.
  const tutorToBoth = !!single && single.modality === 'interactive' && wantTwo;
  const bothToTutor = !!duo && form.delivery === 'interactive_tutor';
  const changesPair = !!single && !tutorToBoth && (single.delivery !== form.delivery || single.grading !== form.grading);
  const replacesPath = changesPair && wantModality !== single.modality;
  if (duo && !isTypedResponse(form.delivery) && !bothToTutor) {
    return { error: { message: 'This assignment offers a typed response and a tutor. Untick "Also offer an interactive tutor" first, then change how the work is done. Nothing was changed.' } };
  }
  if (replacesPath) {
    // The database admits an auto-checked path only as the one path of its offering, so a replacement that begins
    // or ends on one cannot be done by adding the new path first. Say so before the title is touched.
    if (single.grading === 'auto_checked' || form.grading === 'auto_checked') {
      return { error: { message: 'An assignment cannot be switched to or from "Checked automatically" with a different kind of delivery. ' +
        'Create a new assignment with the delivery you want, and remove this one if it is no longer needed. Nothing was changed.' } };
    }
    const w = await countWork(db, item.offeringId);
    if (w.error) return { error: w.error };
    if (w.submissions || w.grades) {
      return { error: { message: `This assignment already has ${w.submissions} submission${w.submissions === 1 ? '' : 's'} and ` +
        `${w.grades} grade${w.grades === 1 ? '' : 's'}, so its delivery cannot change to a different kind. Nothing about the path was changed.` } };
    }
    const impact = await countQuestionsAndKeys(db, [single.activityId]);
    if (impact.error) return { error: impact.error };
    if ((impact.questions || impact.keys) && !ackCovers(ack, impact)) {
      return { error: null, needsConfirm: { questions: impact.questions, keys: impact.keys } };
    }
  }

  if (bothToTutor || tutorToBoth) {
    const w = await countWork(db, item.offeringId);
    if (w.error) return { error: w.error };
    if (bothToTutor && (w.submissions || w.grades)) {
      return { error: { message: `This assignment already has ${plural(w.submissions, 'submission', 'submissions')} and ` +
        `${plural(w.grades, 'grade', 'grades')}, so the typed response cannot be removed. Nothing was changed.` } };
    }
    if (tutorToBoth && (w.submissions || w.grades) && single.role !== rolesFor(form.policy || 'choice').tutor) {
      return { error: { message: `This assignment already has ${plural(w.submissions, 'submission', 'submissions')} and ` +
        `${plural(w.grades, 'grade', 'grades')}, so which path earns credit cannot change now. Nothing was changed.` } };
    }
    if (bothToTutor) {
      const impact = await countQuestionsAndKeys(db, [duo.typed.activityId]);
      if (impact.error) return { error: impact.error };
      if ((impact.questions || impact.keys) && !ackCovers(ack, impact)) {
        return { error: null, needsConfirm: { questions: impact.questions, keys: impact.keys } };
      }
    }
  }

  // Who earns credit may not move once cadets have started: a path that stops earning credit under a cadet who chose it
  // would change what they were asked to do. (The tutor's own removal or replacement has its own confirmation below.)
  const wantRoles = wantTwo ? rolesFor(form.policy || 'choice') : null;
  const typedNow = duo ? duo.typed : (single && single.modality === 'written' ? single : null);
  const rolesChange = !!wantRoles && !!typedNow &&
    (duo ? (duo.typed.role !== wantRoles.typed || duo.tutor.role !== wantRoles.tutor) : typedNow.role !== wantRoles.typed);
  if (rolesChange) {
    const w = await countWork(db, item.offeringId);
    if (w.error) return { error: w.error };
    if (w.submissions || w.grades) {
      return { error: { message: `This assignment already has ${plural(w.submissions, 'submission', 'submissions')} and ` +
        `${plural(w.grades, 'grade', 'grades')}, so which path earns credit cannot change now. Nothing was changed.` } };
    }
  }

  // Replacing or removing the tutor deletes it, and every report cadets sent through it. Count first, ask, then act.
  const tutorNow = duo ? duo.tutor : (single && single.modality === 'interactive' ? single : null);
  const wantSlug = String(form.interactiveSlug || '').trim();
  const swapping = !!tutorNow && !!form.swapTutor && !!wantSlug && wantSlug !== tutorNow.slug && (duo ? (wantTwo || bothToTutor) : (form.delivery === 'interactive_tutor' || tutorToBoth));
  const dropping = !!duo && !wantTwo && !bothToTutor;
  let tutorCommitted = null;          // how many cadets the person was told would be released; the release checks it again
  if (swapping || dropping) {
    if (swapping) {
      const clash = await db.from('activities').select('id').eq('slug', wantSlug).maybeSingle();
      if (clash.error) return { error: clash.error };
      if (clash.data) return { error: { message: 'That tutor id is already used by another lesson. Use a different id. Nothing was changed.' } };
    }
    const t = await tutorImpact(db, tutorNow, item.offeringId);
    if (t.error) return { error: t.error };
    // Cadets who chose the tutor are released in the name of the person acting, and the database refuses a release in nobody's
    // name. Find that out here, before the offering row or anything else is written, not when the release is reached.
    if (t.committed && !ctx?.user?.id) {
      return { error: { message: `${plural(t.committed, 'cadet has', 'cadets have')} chosen this tutor and would have to be released, but the page could not tell who is acting. Sign in again and retry. Nothing was changed.` } };
    }
    if (t.others.length) {
      return { error: { message: `This tutor is also scheduled in ${t.others.join(', ')}. Replacing or removing it here would delete it, and its reports, from there too. ` +
        'Remove it from that term first, or keep this id and change only the link. Nothing was changed.' } };
    }
    if ((t.committed || t.reports) && !tutorAckCovers(ack, t)) {
      return { error: null, needsTutorConfirm: { kind: swapping ? 'swap' : 'drop', slug: tutorNow.slug, committed: t.committed, reports: t.reports, marked: t.marked } };
    }
    tutorCommitted = t.committed;
  }

  // ---- the offering row: one guarded statement carrying every column it owns ----
  const sched = buildSchedule(form, ctx.sections, item.offeringId);
  const owned = single ? pointsOwnedByQuestions(form.grading) : item.paths.some(p => pointsOwnedByQuestions(p.grading));
  // When the switch moves points between "owned by the questions" and "typed here", the points are written after the
  // path step, because the database rule that owns them follows the path.
  const ownershipMoves = !!single && pointsOwnedByQuestions(single.grading) !== pointsOwnedByQuestions(form.grading);

  // Points that cadets have already been graded on: say so before they move. A change to the points of the assignment, or to
  // a question's points, rewrites the marks already given (the older editor did the same, silently).
  const typedForQs = single && single.modality === 'written' ? single : (duo ? duo.typed : null);
  const newQs = typedForQs && isTypedResponse(form.delivery) && form.freeResponse
    ? contentFromEditor(form.freeResponse, { keepKeys: false }).questions : null;
  // A stored question holds answers and scores. Once the assignment has any work, none may be dropped by a save; the editor
  // greys the controls out, and this is the check that holds when the page was stale or another route reached here.
  if (newQs) {
    const kept = new Set(newQs.map(q => q.id));
    const dropped = (typedForQs.content?.questions || []).filter(q => q?.id && !kept.has(q.id));
    if (dropped.length) {
      const w = await countWork(db, item.offeringId);
      if (w.error) return { error: w.error };
      if (w.submissions || w.grades) {
        return { error: { message: `${REMOVAL_LOCKED_NOTE} (${dropped.length === 1 ? 'One question' : dropped.length + ' questions'} would have gone; ${w.submissions} submission${w.submissions === 1 ? '' : 's'} and ${w.grades} grade${w.grades === 1 ? '' : 's'} exist.) Nothing was changed.` } };
      }
    }
  }
  const pointsMove = !owned && !ownershipMoves && Number(form.points) !== Number(item.points);
  const questionPointsMove = !!newQs && pointsChanged(typedForQs.content?.questions || [], newQs);
  if ((pointsMove || questionPointsMove) && !ack?.points) {
    const w = await countWork(db, item.offeringId);
    if (w.error) return { error: w.error };
    if (w.grades) {
      return { error: null, needsPointsConfirm: {
        grades: w.grades, submissions: w.submissions, from: Number(item.points), to: Number(form.points),
        assignmentPoints: pointsMove, questionPoints: questionPointsMove } };
    }
  }

  // A deadline moved earlier, or an unpublish, on an item that already has cadet work is a person's decision: ask, with the
  // counts. Confirming always lets the save through; nothing here blocks.
  const datesSame = datesUnchanged(item, form, ctx.sections);
  const opensSame = opensUnchanged(item, form);
  const earlier = datesSame ? [] : earlierSections(item, sched, ctx.sections);
  const unpublishing = form.publish === false && item.isPublished === true;
  if (attemptLimitLowers(item, form)) {
    const lim = attemptLimitOf(form);
    const d = await attemptsOverLimit(db, item.offeringId, lim);
    if (d.error) return { error: d.error };
    if (d.cadets && ack?.attempts !== d.cadets) return { error: null, needsAttemptConfirm: { cadets: d.cadets, highest: d.highest, limit: lim } };
  }
  if (earlier.length || unpublishing) {
    const w = await countWork(db, item.offeringId);
    if (w.error) return { error: w.error };
    if (w.submissions || w.grades) {
      if (earlier.length) {
        const d = await deadlineImpact(db, item.offeringId, earlier);
        if (d.error) return { error: d.error };
        if (ack?.deadline !== d.notSubmitted) return { error: null, needsDeadlineConfirm: { sections: earlier.length, submitted: d.submitted, notSubmitted: d.notSubmitted } };
      }
      if (unpublishing && !ack?.unpublish) return { error: null, needsUnpublishConfirm: { submissions: w.submissions, grades: w.grades } };
    }
  }

  const o = await db.from('assignment_offerings')
    // The assignment number is written only when the person changed it: an item's number may also have been set by a term
    // build, and a save that did not touch it must not rewrite it.
    .update(offeringColumns(form, sched, owned || ownershipMoves, { position: String(form.lessonNumber ?? '') !== String(item.position ?? ''), dates: !datesSame, opens: !opensSame }))
    .eq('id', item.offeringId).eq('updated_at', fresh.data.updated_at).select('id');
  if (o.error) return { error: o.error };
  if (!o.data || o.data.length !== 1) {
    // Zero rows means either somebody saved first (the row is still readable, with a newer stamp) or the database
    // would not let this person change it (the guarded statement matched nothing). Look, so each gets its own sentence.
    const again = await db.from('assignment_offerings').select('id,updated_at').eq('id', item.offeringId).maybeSingle();
    if (!again.error && again.data && again.data.updated_at === fresh.data.updated_at) {
      return { error: { code: '42501', message: 'row-level security: this person may not change this assignment' } };
    }
    return { error: CHANGED_ERROR };
  }
  const partial = (error) => ({
    error,
    partial: 'The points, dates and flags were already saved; the rest of this save was not. Reload the page to see the assignment as it is.',
  });

  const aRow = { kind_id: form.kindId, title: String(form.title).trim(), description: String(form.description || '').trim() || null };
  // The objectives a tutor setup file carried. Only a form that was given some writes them; every other save leaves the column alone.
  if (Array.isArray(form.objectives) && form.objectives.length) aRow.objectives = form.objectives;
  if (aRow.kind_id !== item.kindId || aRow.title !== item.title || aRow.description !== (item.description || null) || aRow.objectives) {
    const a = await db.from('assignments').update(aRow).eq('id', item.assignmentId);
    if (a.error) return partial(a.error);
  }
  let rescored = 0;      // grades rewritten because a question's points changed (the page says so)

  /** Save a typed path's questions and rewrite the grades a changed question value touches. Returns an error or null. */
  const saveQuestions = async (path) => {
    // keepKeys is false: a key box the person did not touch is not sent, so a stored key stays as it is (the older editor
    // does the same; faculty-lessons.js, ANSWER KEYS).
    const content = contentFromEditor(form.freeResponse, { keepKeys: false });
    const prevQs = path.content?.questions || [];
    // A set the person did not touch is not rewritten: only the activity's title follows the assignment's, if that changed.
    if (form.freeResponse.baseline && form.freeResponse.baseline === contentSnapshot(form.freeResponse)) {
      const t = String(form.title).trim();
      if ((path.title || '') === t) return null;
      const r = await db.from('activities').update({ title: t }).eq('id', path.activityId);
      return r.error || null;
    }
    const u = await db.from('activities').update({ title: String(form.title).trim(), content }).eq('id', path.activityId);
    if (u.error) return u.error;
    if (pointsChanged(prevQs, content.questions)) {
      try {
        rescored = await retroactivelyUpdateGrades(item.offeringId, content.questions, Number(form.points));
      } catch (e) {
        return { message: 'The questions were saved, but the grades already given could not be updated to the new question points ('
          + (e?.message || 'unknown error') + '). Some grades still hold the old values.' };
      }
    }
    return null;
  };

  if (single) {
    const cur = single;
    if (changesPair) {
      if (!replacesPath) {
        // In place means the same kind of activity. A typed response also states warn_earns_full, because an item made
        // before the AI option existed may hold false and the grader's yellow-earns-full rule needs true; no other pair
        // carries the flag, so those updates send the two columns only.
        const patch = { delivery: form.delivery, grading: form.grading };
        if (isTypedResponse(form.delivery)) patch.warn_earns_full = warnEarnsFull(form.delivery, form.grading);
        const u = await db.from('offering_activities').update(patch)
          .eq('assignment_offering_id', item.offeringId).eq('activity_id', cur.activityId);
        if (u.error) return partial(u.error);
      } else {
        const interactive = form.delivery === 'interactive_tutor';
        const ins = await db.from('activities').insert({
          assignment_id: item.assignmentId, modality: wantModality,
          slug: interactive ? String(form.interactiveSlug).trim() : pathSlug(ctx.courseCode, item.slug, wantModality),
          title: String(form.title).trim(),
          content: newPathContent(form),
          position: 0,
        }).select('id').single();
        if (ins.error) return partial(ins.error);
        const oa = await db.from('offering_activities').insert({
          assignment_offering_id: item.offeringId, activity_id: ins.data.id,
          grading_role: 'graded', available_after: 'always', is_visible: true, position: 0,
          delivery: form.delivery, grading: form.grading, warn_earns_full: warnEarnsFull(form.delivery, form.grading),
        });
        if (oa.error) { await db.from('activities').delete().eq('id', ins.data.id); return partial(oa.error); }
        // The old path goes last, so a failure above leaves the item as it was.
        const del = await db.from('offering_activities').delete()
          .eq('assignment_offering_id', item.offeringId).eq('activity_id', cur.activityId);
        if (del.error) return partial(del.error);
        const delA = await db.from('activities').delete().eq('id', cur.activityId);
        if (delA.error) return partial(delA.error);
      }
    }
    if (cur.modality === 'interactive' && (wantModality === 'interactive' || tutorToBoth)) {
      const e = swapping ? await swapTutorPath(db, ctx, item, form, cur, tutorCommitted) : await updateTutorInPlace(db, item, form, cur);
      if (e) return partial(e);
    }
    if (isTypedResponse(form.delivery) && single.modality === 'written' && form.freeResponse) {
      const e = await saveQuestions(single);
      if (e) return partial(e);
    } else if (isTypedResponse(form.delivery) && single.modality === 'written') {
      const e = await saveAccess(db, single, form.access, form.title);
      if (e) return partial(e);
    }
    if (wantTwo && single.modality === 'written') {
      const e = await addTutorPath(db, item, form, single);
      if (e) return partial(e);
    }
    if (tutorToBoth) {
      const e = await addTypedPath(db, ctx, item, form, cur);
      if (e) return partial(e);
    }
    if (ownershipMoves && !pointsOwnedByQuestions(form.grading)) {
      const p = await db.from('assignment_offerings').update({ points_possible: Number(form.points) }).eq('id', item.offeringId);
      if (p.error) return partial(p.error);
    }
  } else if (duo && bothToTutor) {
    const { typed, tutor } = duo;
    const e = swapping ? await swapTutorPath(db, ctx, item, form, tutor, tutorCommitted) : await updateTutorInPlace(db, item, form, tutor);
    if (e) return partial(e);
    const del = await db.from('activities').delete().eq('id', typed.activityId);
    if (del.error) return partial(del.error);
    if (tutor.role !== 'graded') {
      const u = await db.from('offering_activities').update({ grading_role: 'graded' })
        .eq('assignment_offering_id', item.offeringId).eq('activity_id', tutor.activityId);
      if (u.error) return partial(u.error);
    }
  } else if (duo) {
    const { typed, tutor } = duo;
    if (typed.grading !== form.grading) {
      const u = await db.from('offering_activities')
        .update({ grading: form.grading, warn_earns_full: warnEarnsFull('typed_response', form.grading) })
        .eq('assignment_offering_id', item.offeringId).eq('activity_id', typed.activityId);
      if (u.error) return partial(u.error);
    }
    if (form.freeResponse) {
      const e = await saveQuestions(typed);
      if (e) return partial(e);
    } else {
      const e = await saveAccess(db, typed, form.access, form.title);
      if (e) return partial(e);
    }
    if (wantTwo) {
      const e = swapping ? await swapTutorPath(db, ctx, item, form, tutor, tutorCommitted) : await updateTutorInPlace(db, item, form, tutor);
      if (e) return partial(e);
      if (rolesChange) {
        // A replaced tutor was written with the role it was given; the typed path and an unreplaced tutor are updated here.
        const todo = [[typed, wantRoles.typed]];
        if (!swapping) todo.push([tutor, wantRoles.tutor]);
        for (const [path, role] of todo) {
          if (path.role === role) continue;
          const u = await db.from('offering_activities').update({ grading_role: role })
            .eq('assignment_offering_id', item.offeringId).eq('activity_id', path.activityId);
          if (u.error) return partial(u.error);
        }
      }
    } else if (dropping) {
      const e = await dropTutorPath(db, ctx, item, tutor, typed, tutorCommitted);
      if (e) return partial(e);
    }
  }

  if (!datesSame) {
    const err = await replaceDueRows(db, item.offeringId, sched.rows);
    if (err) return partial(err);
  }
  if (typeof form.publish === 'boolean' && form.publish !== (item.isPublished === true)) {
    const pubErr = await publishStep(db, item.offeringId, form.publish);
    if (pubErr) return { error: null, offeringId: item.offeringId, assignmentId: item.assignmentId, rescored, publishError: pubErr };
  }
  return { error: null, offeringId: item.offeringId, assignmentId: item.assignmentId, rescored };
}

/* ══════════════════════════════════════════════════════════════════════════════
 * The tutor path: in place, added, replaced, removed
 * ════════════════════════════════════════════════════════════════════════════ */

/** What `content` a new tutor path starts with. */
const tutorContentFrom = (form) => ({
  artifact_url: String(form.interactiveUrl || '').trim() || null,
  description: String(form.interactiveDesc || '').trim() || null,
});
const tutorTitleFrom = (form) => String(form.interactiveTitle || '').trim() || String(form.title).trim();

/**
 * Everything that would be lost, and everything that blocks it, if this tutor were replaced or removed. Reads only.
 * `committed` counts cadets who chose it in this term (they are released to choose again), `reports` every report sent
 * through it, and `others` names the other terms that schedule the same tutor (a delete here would reach them too).
 * @returns {Promise<{ error?: object, committed: number, reports: number, others: string[] }>}
 */
export async function tutorImpact(db, tutorPath, offeringId) {
  const id = tutorPath.activityId;
  const [c, r, o] = await Promise.all([
    db.from('submissions').select('*', { count: 'exact', head: true }).eq('assignment_offering_id', offeringId).eq('chosen_activity_id', id),
    db.from('submission_activities').select('*', { count: 'exact', head: true }).eq('activity_id', id),
    db.from('offering_activities')
      .select('assignment_offering_id, assignment_offerings!inner(id, course_offerings(courses(code), terms(label)))').eq('activity_id', id),
  ]);
  const error = c.error || r.error || o.error || null;
  if (error) return { error, committed: 0, reports: 0, marked: 0, others: [] };
  // A cadet who already holds a mark keeps it when released; whether they can send another report is for the person to know.
  let marked = 0;
  if (c.count) {
    const ids = await committedSubmissionIds(db, offeringId, [id]);
    if (ids.error) return { error: ids.error, committed: 0, reports: 0, marked: 0, others: [] };
    for (const part of chunks(ids.ids, 100)) {
      const g = await db.from('grades').select('*', { count: 'exact', head: true }).eq('assignment_offering_id', offeringId).in('submission_id', part);
      if (g.error) return { error: g.error, committed: 0, reports: 0, marked: 0, others: [] };
      marked += g.count || 0;
    }
  }
  const others = [...new Set((o.data || []).filter(x => x.assignment_offering_id !== offeringId).map(x => {
    const co = x.assignment_offerings?.course_offerings;
    return [co?.courses?.code, co?.terms?.label].filter(Boolean).join(' · ') || 'another term';
  }))];
  return { error: null, committed: c.count || 0, reports: r.count || 0, marked, others };
}

/** The ids of the submissions in one offering whose chosen activity is one of these, a page at a time (the API serves at most 1000 a request). */
async function committedSubmissionIds(db, offeringId, activityIds) {
  const ids = [];
  for (let from = 0; ; from += 1000) {
    let q = db.from('submissions').select('id').in('chosen_activity_id', activityIds);
    if (offeringId) q = q.eq('assignment_offering_id', offeringId);
    const r = await q.order('id').range(from, from + 999);
    if (r.error) return { error: r.error, ids: [] };
    ids.push(...(r.data || []).map(x => x.id));
    if ((r.data || []).length < 1000) break;
  }
  return { error: null, ids };
}

/** Does the acknowledgement the person gave cover exactly what a tutor change would cost now? */
export const tutorAckCovers = (ack, impact) =>
  !!ack?.tutor && ack.tutor.committed === impact.committed && ack.tutor.reports === impact.reports;

/**
 * Release the cadets who have committed to these activities, attributed to the person doing it, and put their
 * submissions back to draft. The database refuses an unattributed release (submissions_lock_activity), so a delete
 * that would clear a committed choice must come after this: letting the foreign key null it is refused.
 * @returns {Promise<{ error: object|null, unlocked: number }>}
 */
export async function unlockCommittedTo(db, ctx, offeringId, activityIds, expected = null) {
  if (!activityIds?.length) return { error: null, unlocked: 0 };
  const hits = await committedSubmissionIds(db, offeringId, activityIds);
  if (hits.error) return { error: hits.error, unlocked: 0 };
  const ids = hits.ids;
  if (!ids.length) return { error: null, unlocked: 0 };
  const who = ctx?.user?.id;
  if (!who) {
    return { error: { message: `${plural(ids.length, 'cadet has', 'cadets have')} chosen this tutor and would have to be released, but the page could not tell who is acting. Sign in again and retry. Nothing was released.` }, unlocked: 0 };
  }
  // The person was told a number. A cadet who committed since then was not counted, so nobody is released on a number that moved.
  if (expected != null && ids.length !== expected) {
    return { error: { message: `The cadets who chose this tutor changed while this was saving (${ids.length} now, ${expected} when you confirmed). Nobody was released. Save again to see the new numbers.` }, unlocked: 0 };
  }
  const stamp = new Date().toISOString();
  for (const part of chunks(ids, 200)) {
    const u = await db.from('submissions').update({
      chosen_activity_id: null,
      status: 'draft',
      unlocked_by: who,                       // must be the person acting: the database rejects anyone else
      unlocked_at: stamp,
    }).in('id', part);
    if (u.error) return { error: u.error, unlocked: 0 };
  }
  return { error: null, unlocked: ids.length };
}

/** Keep a saved tutor's link, description and title up to date; change its id only while that is still safe. Returns an error or null. */
async function updateTutorInPlace(db, item, form, cur) {
  const content = { ...(cur.content || {}), artifact_url: String(form.interactiveUrl || '').trim() || null };
  if (form.interactiveDesc !== undefined && form.interactiveDesc !== null) {
    content.description = String(form.interactiveDesc).trim() || null;
  }
  const patch = { title: tutorTitleFrom(form), content };
  const wantSlug = String(form.interactiveSlug || '').trim();
  const stable = (o) => JSON.stringify(Object.fromEntries(Object.entries(o || {}).sort()));
  if (!(wantSlug && wantSlug !== cur.slug) && patch.title === (cur.title || '') && stable(content) === stable(cur.content)) return null;
  if (wantSlug && wantSlug !== cur.slug) {
    // A tutor id is the address the lesson posts to. It can still be corrected while no link has been saved and no
    // student has used it (a copy made by a rollover starts like that, with an id nobody has built a lesson for).
    // The state is read again here, not trusted from when the form was opened. The posting contract is untouched:
    // an id that has a link, or has been used, never changes.
    const fresher = await db.from('activities').select('content').eq('id', cur.activityId).maybeSingle();
    if (fresher.error) return fresher.error;
    const used = await db.from('submission_activities').select('*', { count: 'exact', head: true }).eq('activity_id', cur.activityId);
    if (used.error) return used.error;
    if (String(fresher.data?.content?.artifact_url || '').trim() || (used.count || 0) > 0) {
      return { message: 'The tutor id was not changed: this tutor already has a link or has been used, so its id is fixed. Everything else on this form was saved. To use a different id, choose "Replace this tutor".' };
    }
    patch.slug = wantSlug;
  }
  const u = await db.from('activities').update(patch).eq('id', cur.activityId);
  return u.error || null;
}

/**
 * Replace the tutor with one under a different id. An assignment holds one tutor, so the old one is deleted and its
 * reports go with it; the cadets who had committed to it are released first, by name, so the delete is not refused.
 * The caller has already counted and been acknowledged. The new row takes the old row's role, position and timing.
 * Returns an error or null.
 */
async function swapTutorPath(db, ctx, item, form, cur, expected = null) {
  const unlocked = await unlockCommittedTo(db, ctx, item.offeringId, [cur.activityId], expected);
  if (unlocked.error) return unlocked.error;
  const del = await db.from('activities').delete().eq('id', cur.activityId);
  if (del.error) {
    if (/unlocked_by|unlock a committed submission/i.test(String(del.error.message || ''))) {
      return { message: 'A cadet in another term has committed to this tutor, and that term is not one you staff, so it cannot be released from here. Nothing was replaced.' };
    }
    return del.error;
  }
  const ins = await db.from('activities').insert({
    assignment_id: item.assignmentId, modality: 'interactive', slug: String(form.interactiveSlug).trim(),
    title: tutorTitleFrom(form), content: tutorContentFrom(form), position: cur.order ?? 1,
  }).select('id').single();
  if (ins.error) {
    // The earlier check that the new id is free reads only what this person may see, so an id used in a course they cannot see
    // gets here. The old tutor is already gone; put it back so the assignment is not left without one. Its reports cannot return.
    const back = await restoreTutor(db, item, cur);
    return back
      ? { message: 'The new tutor could not be created (' + plainError(ins.error) + '), so the old tutor was put back. The reports sent through it were deleted and cannot be restored, and the cadets who had chosen it were released. Use a different id to try again.' }
      : { message: 'The old tutor was removed but the new one could not be created (' + plainError(ins.error) + '), and the old one could not be put back. Add the tutor again from this form.' };
  }
  const wantRoles = wantsTwoPaths(form) ? rolesFor(form.policy || 'choice') : null;
  const oa = await db.from('offering_activities').insert({
    assignment_offering_id: item.offeringId, activity_id: ins.data.id,
    grading_role: wantRoles ? wantRoles.tutor : (cur.role || 'graded'),
    available_after: cur.availableAfter || 'always', is_visible: cur.isVisible !== false, position: cur.order ?? 1,
    delivery: 'interactive_tutor', grading: 'effort', warn_earns_full: false,
  });
  if (oa.error) { await db.from('activities').delete().eq('id', ins.data.id); return oa.error; }
  return null;
}

/** Put a tutor that was just deleted back, as it was (id, link, title, role, position, timing). Its reports are not restored. Returns true when it worked. */
async function restoreTutor(db, item, cur) {
  const ins = await db.from('activities').insert({
    assignment_id: item.assignmentId, modality: 'interactive', slug: cur.slug, title: cur.title || item.title,
    content: cur.content || {}, position: cur.order ?? 1,
  }).select('id').single();
  if (ins.error || !ins.data) return false;
  const oa = await db.from('offering_activities').insert({
    assignment_offering_id: item.offeringId, activity_id: ins.data.id,
    grading_role: cur.role || 'graded', available_after: cur.availableAfter || 'always', is_visible: cur.isVisible !== false, position: cur.order ?? 1,
    delivery: 'interactive_tutor', grading: 'effort', warn_earns_full: false,
  });
  if (oa.error) { await db.from('activities').delete().eq('id', ins.data.id); return false; }
  return true;
}

/** Add a tutor beside a saved typed response, with the roles the form asks for. Returns an error or null. */
async function addTutorPath(db, item, form, typed) {
  const roles = rolesFor(form.policy || 'choice');
  const ins = await db.from('activities').insert({
    assignment_id: item.assignmentId, modality: 'interactive', slug: String(form.interactiveSlug).trim(),
    title: tutorTitleFrom(form), content: tutorContentFrom(form), position: 1,
  }).select('id').single();
  if (ins.error) return ins.error;
  const oa = await db.from('offering_activities').insert({
    assignment_offering_id: item.offeringId, activity_id: ins.data.id,
    grading_role: roles.tutor, available_after: 'always', is_visible: true, position: 1,
    delivery: 'interactive_tutor', grading: 'effort', warn_earns_full: false,
  });
  if (oa.error) { await db.from('activities').delete().eq('id', ins.data.id); return oa.error; }
  if (typed.role !== roles.typed) {
    const u = await db.from('offering_activities').update({ grading_role: roles.typed })
      .eq('assignment_offering_id', item.offeringId).eq('activity_id', typed.activityId);
    if (u.error) return u.error;
  }
  return null;
}

/** Add a typed response beside a saved tutor, with the roles the form asks for. Returns an error or null. */
async function addTypedPath(db, ctx, item, form, tutor) {
  const roles = rolesFor(form.policy || 'choice');
  // The tutor moves to the second place first, so the typed response can take the first.
  if (tutor.order !== 1) {
    const m = await db.from('offering_activities').update({ position: 1 })
      .eq('assignment_offering_id', item.offeringId).eq('activity_id', tutor.activityId);
    if (m.error) return m.error;
  }
  const ins = await db.from('activities').insert({
    assignment_id: item.assignmentId, modality: 'written', slug: pathSlug(ctx.courseCode, item.slug, 'written'),
    title: String(form.title).trim(), content: newPathContent(form), position: 0,
  }).select('id').single();
  if (ins.error) return ins.error;
  const oa = await db.from('offering_activities').insert({
    assignment_offering_id: item.offeringId, activity_id: ins.data.id,
    grading_role: roles.typed, available_after: 'always', is_visible: true, position: 0,
    delivery: 'typed_response', grading: form.grading, warn_earns_full: warnEarnsFull('typed_response', form.grading),
  });
  if (oa.error) { await db.from('activities').delete().eq('id', ins.data.id); return oa.error; }
  if (tutor.role !== roles.tutor) {
    const u = await db.from('offering_activities').update({ grading_role: roles.tutor })
      .eq('assignment_offering_id', item.offeringId).eq('activity_id', tutor.activityId);
    if (u.error) return u.error;
  }
  return null;
}

/** Remove the tutor from a two-path item: release the cadets who chose it, delete it, and let the typed path earn credit. */
async function dropTutorPath(db, ctx, item, tutor, typed, expected = null) {
  const unlocked = await unlockCommittedTo(db, ctx, item.offeringId, [tutor.activityId], expected);
  if (unlocked.error) return unlocked.error;
  const del = await db.from('activities').delete().eq('id', tutor.activityId);
  if (del.error) return del.error;
  if (typed.role !== 'graded') {
    const u = await db.from('offering_activities').update({ grading_role: 'graded' })
      .eq('assignment_offering_id', item.offeringId).eq('activity_id', typed.activityId);
    if (u.error) return u.error;
  }
  return null;
}

/** The warning shown before a tutor is replaced or removed, with the counts. */
export function tutorChangeWarning(kind, title, impact) {
  const what = kind === 'swap' ? `Replace the tutor “${impact.slug}” on “${title}”?` : `Remove the tutor “${impact.slug}” from “${title}”?`;
  const lost = `It deletes ${plural(impact.reports, 'report', 'reports')} cadets sent through it.`;
  // Every cadet who had committed to this tutor in this term is released, not one cadet: the count says how many.
  const freed = impact.committed
    ? ` Every cadet who had committed to it (${impact.committed}) is released and sent back to draft.` +
      (impact.marked ? ` ${impact.marked} of them already have a mark; the mark stays, and a marked cadet may not be able to send another report.` : ' They can choose again.')
    : '';
  const swapNote = kind === 'swap'
    ? ' If the new id turns out to be used in a course you cannot see, the old tutor is put back, but its reports are not.' +
      ' If the tutor was only rebuilt, cancel and keep the id: changing just the link keeps every report.' : '';
  return `${what} ${lost}${freed} There is no copy to bring them back from.${swapNote}`;
}

/** The warning shown before points change on an assignment that already has grades. */
export function pointsChangeWarning(title, impact) {
  const parts = [];
  if (impact.assignmentPoints) parts.push(`the assignment's points from ${impact.from} to ${impact.to}`);
  if (impact.questionPoints) parts.push('the points of a question');
  return `“${title}” already has ${plural(impact.grades, 'grade', 'grades')}. You are changing ${parts.join(' and ')}. ` +
    'Marks already given are recalculated to the new values, and a grade above the new points is refused. Changing points in the middle of a term is not recommended. Change them anyway?';
}

/**
 * What a removal would delete, and whether it is allowed at all. Reads only.
 * @returns {Promise<{ error?: object, refused?: boolean, impact?: { questions: number, keys: number }, assignmentId?: string }>}
 *   `impact` counts the questions and key versions that would go: none when another offering shares the item.
 */
export async function previewRemoval(db, offeringId, { withWork = false } = {}) {
  const fresh = await db.from('assignment_offerings')
    .select(`id,assignment_id,${NEW_PAGE_COLUMN}`).eq('id', offeringId).maybeSingle();
  if (fresh.error) return { error: fresh.error, refused: false };
  if (!fresh.data) return { error: { message: 'This assignment no longer exists. Reload the page.' }, refused: true };
  const w = await countWork(db, offeringId);
  if (w.error) {
    return { error: { message: 'Could not check whether students have work on this assignment, so it was not removed.' }, refused: true };
  }
  if ((w.submissions || w.grades) && !withWork) {
    const parts = [];
    if (w.submissions) parts.push(`${w.submissions} submission${w.submissions === 1 ? '' : 's'}`);
    if (w.grades) parts.push(`${w.grades} grade${w.grades === 1 ? '' : 's'}`);
    return { error: { message: `This assignment has ${parts.join(' and ')}, so it cannot be removed here. Nothing was changed.` }, refused: true };
  }
  const others = await db.from('assignment_offerings').select('id')
    .eq('assignment_id', fresh.data.assignment_id).neq('id', offeringId);
  if (others.error) return { error: others.error, refused: false };
  let impact = { questions: 0, keys: 0 };
  if (!(others.data || []).length) {
    // The last offering of the item goes with the item itself, and its activities, questions and keys cascade.
    const acts = await db.from('activities').select('id').eq('assignment_id', fresh.data.assignment_id);
    if (acts.error) return { error: acts.error, refused: false };
    const c = await countQuestionsAndKeys(db, (acts.data || []).map(x => x.id));
    if (c.error) return { error: { message: 'Could not count the questions on this assignment, so it was not removed.' }, refused: true };
    impact = { questions: c.questions, keys: c.keys };
  }
  // Tutor reports hang off the submissions, so they go with them. Counted only when there are submissions, and a count
  // that fails is never read as zero: it blocks the removal.
  const rep = await countReportsOf(db, offeringId, w.submissions);
  if (rep.error) return { error: { message: COUNT_FAILED_MESSAGE }, refused: true };
  return { error: null, impact, assignmentId: fresh.data.assignment_id, shared: (others.data || []).length > 0,
           work: { submissions: w.submissions, grades: w.grades, reports: rep.reports } };
}

export const COUNT_FAILED_MESSAGE = 'Could not count the work on this assignment. Nothing was deleted.';

/** How many tutor reports (submission_activities rows) belong to this offering's submissions. */
async function countReportsOf(db, offeringId, submissions) {
  if (!submissions) return { error: null, reports: 0 };
  const ids = [];
  for (let from = 0; ; from += 1000) {
    const r = await db.from('submissions').select('id').eq('assignment_offering_id', offeringId).order('id').range(from, from + 999);
    if (r.error) return { error: r.error, reports: 0 };
    ids.push(...(r.data || []).map(x => x.id));
    if ((r.data || []).length < 1000) break;
  }
  let reports = 0;
  for (const part of chunks(ids, 100)) {
    const r = await db.from('submission_activities').select('*', { count: 'exact', head: true }).in('submission_id', part);
    if (r.error) return { error: r.error, reports: 0 };
    reports += r.count || 0;
  }
  return { error: null, reports };
}

/**
 * Remove an item that has no submissions and no grades. Anything else is refused with the counts, unless the caller passes
 * `{ withWork: true }`, which the page does only behind a held button after showing those counts (the work goes with it).
 * With `withWork`, `shown` must be the submission, grade and tutor-report counts the person was shown. They are counted again
 * right before the delete, and if any differs (a cadet submitted, a grade was written) nothing is deleted and
 * `{ needsWorkConfirm, impact }` comes back with the new numbers, for the dialog to show again.
 * If the removal would delete questions or answer keys, nothing is
 * deleted unless `ack` states exactly those numbers (and `keysConfirmed` when keys are among them): otherwise
 * `{ needsConfirm }` comes back with the numbers as they are now.
 */
export async function removeItem(db, offeringId, ack = null, { withWork = false, shown = null } = {}) {
  const pre = await previewRemoval(db, offeringId, { withWork });
  if (pre.error) return { error: pre.error, refused: pre.refused };
  if (withWork && (pre.work.submissions || pre.work.grades || pre.work.reports)) {
    const same = !!shown && shown.submissions === pre.work.submissions && shown.grades === pre.work.grades && shown.reports === pre.work.reports;
    if (!same) return { error: null, refused: false, needsWorkConfirm: pre.work, impact: pre.impact };
  }
  if ((pre.impact.questions || pre.impact.keys) && !ackCovers(ack, pre.impact)) {
    return { error: null, refused: false, needsConfirm: pre.impact };
  }
  const d = await db.from('assignment_offerings').delete().eq('id', offeringId).select('id');
  if (d.error) return { error: d.error, refused: false };
  if (!d.data || d.data.length !== 1) {
    return { error: { message: 'The assignment was not removed (it may already be gone). Reload the page.' }, refused: false };
  }
  if (!pre.shared) {
    const da = await db.from('assignments').delete().eq('id', pre.assignmentId).select('id');
    if (da.error) return { error: da.error, refused: false };
    if (!da.data || da.data.length !== 1) {
      return { error: { message: 'The assignment was removed from this course offering, but its definition could not be removed. Reload the page.' }, refused: false };
    }
  }
  return { error: null, refused: false };
}
