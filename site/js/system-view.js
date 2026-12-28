// system-view.js — the pure rules behind faculty/system.html (System > Data).
//
// The page is a Django-style admin over schema `app`: a home page of grouped tables, a change list
// for each table (search, filters, sort, pages, bulk actions), and a change form for each row
// (fieldsets, typed inputs, related rows, a review of the changes before they are saved).
//
// Everything in this file decides WHAT the page shows and HOW a typed value becomes a stored one.
// None of it reads or writes the database, and none of it touches the DOM, so the offline suite
// tests it without a browser (tests/app-schema/test-system-view.mjs). The database calls live in
// system-admin.js. Keep that split: a rule that needs a test belongs here.
//
// Nothing here grants anything. Every read and write still runs as the signed-in administrator, so
// row-level security decides what happens, exactly as on every other page.

import { TABLE_NAMES, tableMeta, referrers } from './db-schema.js';

/* ══════════════════════════════════════════════════════════════════════════════
 * Home page groups — Django's "apps"
 * ══════════════════════════════════════════════════════════════════════════════
 * Fifty-odd tables in one alphabetical list is a wall. Grouped by the question an administrator is
 * asking, each group is short enough to scan. A table not named here still appears, under "Other",
 * so a table added by a future migration is never lost; the test checks that nothing lands there
 * today, which is the reminder to place a new table on purpose.
 */
export const GROUPS = [
  {
    key: 'people', label: 'People',
    blurb: 'Cadets, staff, and who is in which class.',
    tables: ['students', 'instructors', 'staff_assignments', 'enrollments', 'student_groups',
             'student_group_members', 'roster_imports', 'credential_events', 'user_preferences'],
  },
  {
    key: 'courses', label: 'Courses and terms',
    blurb: 'Courses, the terms they run in, and their sections.',
    tables: ['courses', 'terms', 'course_offerings', 'sections', 'course_offering_settings',
             'letter_scales', 'course_grade_history'],
  },
  {
    key: 'content', label: 'Assignments and content',
    blurb: 'What cadets do, and when it is due.',
    tables: ['assignments', 'activities', 'assignment_offerings', 'offering_activities',
             'assignment_due_dates', 'assignment_kinds', 'part_sets', 'questions', 'question_keys',
             'study_files'],
  },
  {
    key: 'work', label: 'Work and grades',
    blurb: 'Submissions, grades, extensions and the records behind them.',
    tables: ['submissions', 'grades', 'extensions', 'grade_excusals', 'column_closures',
             'review_signoffs', 'question_attempts', 'submission_activities', 'submission_receipts',
             'grade_events', 'grade_excusal_events', 'key_remark_runs', 'grade_checkpoint_runs',
             'grade_checkpoint_rows', 'checkpoint_tie_choices', 'student_group_grades',
             'student_group_snapshots', 'closure_carry', 'ei_sessions'],
  },
  {
    key: 'ai', label: 'Tutor and AI',
    blurb: 'Analysis runs, the course and department AI keys, and tutor records.',
    tables: ['analysis_runs', 'analysis_reports', 'tutor_error_log', 'tutor_sessions',
             'course_ai_keys', 'course_ai_key_events', 'course_ai_usage', 'department_ai_key',
             'course_ai_department', 'department_ai_key_events', 'tutor_bundles', 'tutor_caches'],
  },
  {
    key: 'site', label: 'Site',
    blurb: 'Feedback from users and archived records.',
    tables: ['feedback', 'content_key_archive'],
  },
];

/** The groups, each holding only tables that exist, plus "Other" for any table not placed. */
export function groupedTables(names = TABLE_NAMES) {
  const have = new Set(names);
  const placed = new Set();
  const out = GROUPS.map(g => {
    const tables = g.tables.filter(t => have.has(t) && !placed.has(t));
    tables.forEach(t => placed.add(t));
    return { ...g, tables };
  }).filter(g => g.tables.length);
  const rest = names.filter(t => !placed.has(t));
  if (rest.length) {
    out.push({ key: 'other', label: 'Other', blurb: 'Tables not yet placed in a group.', tables: rest });
  }
  return out;
}

/** The group a table sits in, for the breadcrumb. */
export function groupOf(table) {
  return groupedTables().find(g => g.tables.includes(table)) || null;
}

/* ══════════════════════════════════════════════════════════════════════════════
 * Routes — every view has an address
 * ══════════════════════════════════════════════════════════════════════════════
 *   #/                          home
 *   #/t/<table>?p=2&s=col&d=desc&f.col=val     change list
 *   #/t/<table>/new?f.col=val                 add form (filters become the starting values)
 *   #/t/<table>/r?k.col=val[&k.col2=val2]     one row
 *
 * The address carries the page, the sort and the filters, so the Back button and a bookmark both
 * work. It never carries the search text: a search is often a person's name, and a name does not
 * go in an address (CORE.md section 3). Filter values are ids, codes and flags, never free text.
 */
export function parseRoute(hash) {
  const raw = String(hash || '').replace(/^#/, '');
  const [path, query = ''] = raw.split('?');
  // A hand-typed address can hold a broken escape ("%zz"); that reads as home, not as a crash.
  let parts;
  try { parts = path.split('/').filter(Boolean).map(decodeURIComponent); }
  catch { return { view: 'home' }; }
  const params = new URLSearchParams(query);

  if (!parts.length) return { view: 'home' };
  if (parts[0] !== 't' || !parts[1]) return { view: 'home' };

  const table = parts[1];
  if (!tableMeta(table)) return { view: 'missing', table };

  const filters = {};
  const key = {};
  for (const [k, v] of params) {
    if (k.startsWith('f.')) filters[k.slice(2)] = v;
    if (k.startsWith('k.')) key[k.slice(2)] = v;
  }

  if (parts[2] === 'new') return { view: 'add', table, filters };
  if (parts[2] === 'r') return { view: 'row', table, key };

  const page = Math.max(0, (parseInt(params.get('p') || '1', 10) || 1) - 1);
  const sort = params.get('s') || null;
  const dir = params.get('d') === 'desc' ? 'desc' : 'asc';
  return { view: 'list', table, page, sort, dir, filters };
}

export function buildRoute(r) {
  if (!r || r.view === 'home') return '#/';
  const base = `#/t/${encodeURIComponent(r.table)}`;
  const q = new URLSearchParams();
  if (r.view === 'row') {
    for (const [k, v] of Object.entries(r.key || {})) q.set(`k.${k}`, String(v));
    return `${base}/r?${q}`;
  }
  for (const [k, v] of Object.entries(r.filters || {})) {
    if (v !== '' && v != null) q.set(`f.${k}`, String(v));
  }
  if (r.view === 'add') return `${base}/new${q.toString() ? `?${q}` : ''}`;
  if (r.page) q.set('p', String(r.page + 1));
  if (r.sort) q.set('s', r.sort);
  if (r.sort && r.dir === 'desc') q.set('d', 'desc');
  const s = q.toString();
  return s ? `${base}?${s}` : base;
}

/** The key of one row, ready for a route: { pkColumn: value }. Null when a key column is empty. */
export function rowKey(table, row) {
  const meta = tableMeta(table);
  if (!meta?.primaryKey.length || !row) return null;
  const key = {};
  for (const c of meta.primaryKey) {
    if (row[c] == null) return null;
    key[c] = row[c];
  }
  return key;
}

export function rowRoute(table, row) {
  const key = rowKey(table, row);
  return key ? buildRoute({ view: 'row', table, key }) : null;
}

/* ══════════════════════════════════════════════════════════════════════════════
 * Search
 * ══════════════════════════════════════════════════════════════════════════════
 * Text columns match part of a word (ilike). A whole number also matches integer columns exactly,
 * which is how a cadet ID finds its row. A uuid also matches uuid columns exactly, which is how a
 * pasted id from an error message finds its row. Casting a uuid or a number to text inside a
 * filter makes PostgREST refuse the whole request, so those columns are compared exactly or not
 * at all.
 */
const TEXT_TYPES = new Set(['text', 'varchar', 'citext', 'bpchar']);
const INT_TYPES = new Set(['int2', 'int4', 'int8']);
const INT_RANGE = {
  int2: [-32768n, 32767n],
  int4: [-2147483648n, 2147483647n],
  int8: [-9223372036854775808n, 9223372036854775807n],
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Characters that end or change a PostgREST or() clause. They are dropped, never escaped. */
export function cleanTerm(term) {
  return String(term || '').replace(/[,()*"\\]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function searchClauses(table, term) {
  const meta = tableMeta(table);
  const t = cleanTerm(term);
  if (!meta || !t) return [];
  const out = [];
  for (const c of meta.columns) {
    if (TEXT_TYPES.has(c.udt)) out.push(`${c.name}.ilike.*${t}*`);
  }
  if (/^-?\d{1,18}$/.test(t)) {
    // Only columns that can hold the number: one out of range makes the database refuse the
    // WHOLE search ("out of range for type smallint"), so a cadet ID would find nothing.
    const n = BigInt(t);
    for (const c of meta.columns) {
      const range = INT_RANGE[c.udt];
      if (range && n >= range[0] && n <= range[1]) out.push(`${c.name}.eq.${t}`);
    }
  }
  if (UUID_RE.test(t)) {
    for (const c of meta.columns) if (c.udt === 'uuid') out.push(`${c.name}.eq.${t.toLowerCase()}`);
  }
  return out;
}

/** The columns a search looks in, for the hint under the search box. */
export function searchedColumns(table) {
  const meta = tableMeta(table);
  if (!meta) return { text: [], exact: [] };
  return {
    text: meta.columns.filter(c => TEXT_TYPES.has(c.udt)).map(c => c.name),
    exact: meta.columns.filter(c => INT_TYPES.has(c.udt) || c.udt === 'uuid').map(c => c.name),
  };
}

/** Tables the home page search looks in, in the order the results are shown. */
export const FIND_TABLES = ['students', 'instructors', 'courses', 'terms', 'sections',
                            'assignments', 'activities'];

/* ══════════════════════════════════════════════════════════════════════════════
 * Filters — Django's list_filter
 * ══════════════════════════════════════════════════════════════════════════════
 * A filter is offered for a yes/no column, a column with a fixed set of values (a CHECK
 * constraint), and a link to a table small enough to list in full. A link to a large table (a
 * cadet, a grade) is not offered here: that list would be thousands long. Reach it from the row
 * instead, through "Related rows", which arrives with the filter already set.
 */
export const SMALL_TABLES = new Set(['courses', 'terms', 'course_offerings', 'assignment_kinds',
                                     'instructors', 'sections', 'part_sets', 'student_groups']);
const MAX_FILTERS = 6;

export function filterSpecs(table) {
  const meta = tableMeta(table);
  if (!meta) return [];
  const fkByCol = new Map(meta.foreignKeys.filter(fk => fk.columns.length === 1)
    .map(fk => [fk.columns[0], fk]));
  const specs = [];
  for (const c of meta.columns) {
    if (meta.enums?.[c.name]) specs.push({ column: c.name, kind: 'enum', values: meta.enums[c.name] });
    else if (c.udt === 'bool') specs.push({ column: c.name, kind: 'bool', values: ['true', 'false'] });
    else if (fkByCol.has(c.name) && SMALL_TABLES.has(fkByCol.get(c.name).refTable)) {
      specs.push({ column: c.name, kind: 'fk', refTable: fkByCol.get(c.name).refTable });
    }
  }
  // Links first: "which course?" is the filter people reach for most.
  const rank = { fk: 0, enum: 1, bool: 2 };
  return specs.sort((a, b) => rank[a.kind] - rank[b.kind]).slice(0, MAX_FILTERS);
}

/** Keep only filters that name a real column of the table: an address can be typed by hand. */
export function cleanFilters(table, filters) {
  const meta = tableMeta(table);
  const out = {};
  for (const [k, v] of Object.entries(filters || {})) {
    if (v === '' || v == null) continue;
    if (meta?.columns.some(c => c.name === k)) out[k] = String(v);
  }
  return out;
}

/* ══════════════════════════════════════════════════════════════════════════════
 * Readable names for rows that have no name of their own
 * ══════════════════════════════════════════════════════════════════════════════
 * A course offering, a section of it, an offering of an assignment and an enrollment are each
 * identified by a uuid. Shown as a uuid they mean nothing. Each one below is labelled from the
 * rows it links to, with one embedded read. If that read fails (row-level security hides a linked
 * row, or a second link makes the join ambiguous), the page falls back to the plain label.
 */
const code = (x) => (x && (x.code || x.slug || x.name)) || '?';
export const LABEL_READS = {
  course_offerings: {
    select: 'id, courses(code), terms(code)',
    format: r => `${code(r.courses)} · ${code(r.terms)}`,
  },
  sections: {
    select: 'id, code, course_offerings(courses(code), terms(code))',
    format: r => `${r.code} · ${code(r.course_offerings?.courses)} ${code(r.course_offerings?.terms)}`,
  },
  assignment_offerings: {
    select: 'id, assignments(slug), course_offerings(courses(code), terms(code))',
    format: r => `${code(r.assignments)} · ${code(r.course_offerings?.courses)} ${code(r.course_offerings?.terms)}`,
  },
  enrollments: {
    select: 'id, student_id, sections(code)',
    format: r => `${r.student_id} in ${code(r.sections)}`,
  },
  staff_assignments: {
    select: 'id, role, instructors(name)',
    format: r => `${code(r.instructors)} · ${r.role}`,
  },
  grades: {
    select: 'id, enrollments(student_id), assignment_offerings(assignments(slug))',
    format: r => `${r.enrollments?.student_id ?? '?'} · ${code(r.assignment_offerings?.assignments)}`,
  },
  submissions: {
    select: 'id, enrollments(student_id), assignment_offerings(assignments(slug))',
    format: r => `${r.enrollments?.student_id ?? '?'} · ${code(r.assignment_offerings?.assignments)}`,
  },
};

/** A short, human title for one row. Uses a computed label first, then the label column, then the key. */
export function rowTitle(table, row, computed = null) {
  if (!row) return '';
  if (computed) return String(computed);
  const meta = tableMeta(table);
  const lc = meta?.labelColumn;
  const lcCol = meta?.columns.find(c => c.name === lc);
  if (lc && row[lc] != null && lcCol?.udt !== 'uuid') return String(row[lc]);
  const key = rowKey(table, row);
  if (!key) return '(new row)';
  return Object.values(key).map(v => shortValue(v)).join(' · ');
}

/** A uuid cut to its first eight characters; anything else unchanged. */
export function shortValue(v) {
  const s = String(v);
  return UUID_RE.test(s) ? `${s.slice(0, 8)}…` : s;
}

/* ══════════════════════════════════════════════════════════════════════════════
 * The change form — Django's fieldsets
 * ══════════════════════════════════════════════════════════════════════════════
 * Four boxes, in the order a person reads a record: what it is, what it links to, the long
 * content, and the record-keeping. Record-keeping starts closed.
 */
const AUDIT = new Set(['created_at', 'updated_at']);
const LONG_NAMES = new Set(['description', 'report_markdown', 'note', 'notes', 'message', 'summary',
                            'detail', 'objectives', 'reason', 'prompt', 'body', 'feedback']);

export function fieldsets(table) {
  const meta = tableMeta(table);
  if (!meta) return [];
  const fkCols = new Set(meta.foreignKeys.filter(fk => fk.columns.length === 1).map(fk => fk.columns[0]));
  const main = [], links = [], content = [], record = [];
  for (const c of meta.columns) {
    const kind = inputKind(table, c);
    if (AUDIT.has(c.name) || (c.pk && c.udt === 'uuid')) record.push(c.name);
    else if (fkCols.has(c.name)) links.push(c.name);
    else if (kind === 'json' || kind === 'longtext') content.push(c.name);
    else main.push(c.name);
  }
  return [
    { key: 'main', title: 'Details', columns: main, open: true },
    { key: 'links', title: 'Links', columns: links, open: true },
    { key: 'content', title: 'Content', columns: content, open: true },
    { key: 'record', title: 'Record', columns: record, open: false },
  ].filter(f => f.columns.length);
}

/**
 * Which control a column gets.
 * enum · bool · fk · json · datetime · date · int · number · array · longtext · text
 */
export function inputKind(table, col) {
  const meta = tableMeta(table);
  if (meta?.enums?.[col.name]) return 'enum';
  if (col.udt === 'bool') return 'bool';
  if (meta?.foreignKeys.some(fk => fk.columns.length === 1 && fk.columns[0] === col.name)) return 'fk';
  if (col.udt === 'jsonb' || col.udt === 'json') return 'json';
  if (col.udt === 'timestamptz' || col.udt === 'timestamp') return 'datetime';
  if (col.udt === 'date') return 'date';
  if (INT_TYPES.has(col.udt)) return 'int';
  if (['numeric', 'float4', 'float8'].includes(col.udt)) return 'number';
  if (col.udt?.startsWith('_')) return 'array';
  if (TEXT_TYPES.has(col.udt) && (LONG_NAMES.has(col.name) || col.name.endsWith('_markdown'))) return 'longtext';
  return 'text';
}

/* ══════════════════════════════════════════════════════════════════════════════
 * Values: stored ↔ typed
 * ══════════════════════════════════════════════════════════════════════════════
 * A form control holds a string. `inputValue` turns a stored value into that string; `parseInput`
 * turns it back. A field counts as changed only when its string differs from what the form was
 * opened with. That is why an untouched timestamp is never rewritten: comparing instants would
 * flag a stored value with milliseconds as "changed" every time, and saving it would round it.
 */
const pad = (n, w = 2) => String(n).padStart(w, '0');

/** An instant as the browser's local wall time, "YYYY-MM-DDTHH:MM:SS", for <input type=datetime-local>. */
export function toLocalInput(value) {
  if (value == null || value === '') return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T`
       + `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** Local wall time back to an ISO instant. */
export function fromLocalInput(text) {
  if (!text) return null;
  const d = new Date(text);
  if (Number.isNaN(d.getTime())) throw new Error(`"${text}" is not a date and time.`);
  return d.toISOString();
}

export function inputValue(table, col, value) {
  if (value == null) return '';
  switch (inputKind(table, col)) {
    case 'json': return JSON.stringify(value, null, 2);
    case 'array': return Array.isArray(value) ? value.join(', ') : String(value);
    case 'datetime': return toLocalInput(value);
    case 'date': return String(value).slice(0, 10);
    case 'bool': return value ? 'true' : 'false';
    default: return String(value);
  }
}

/**
 * The same typed value, written one way. A browser shows a date and time with zero seconds as
 * "HH:MM" and drops the ":00", so "18:00" and "18:00:00" must compare as equal; otherwise an
 * untouched time reads as a change.
 */
export function normalizeTyped(table, col, text) {
  const s = text == null ? '' : String(text);
  if (inputKind(table, col) === 'datetime' && /T\d\d:\d\d$/.test(s)) return `${s}:00`;
  return s;
}

/** A typed string to the value PostgREST should receive. Throws an Error a person can read. */
export function parseInput(table, col, raw) {
  const label = col.name;
  if (raw === '' || raw == null) {
    if (col.nullable) return null;
    throw new Error(`${label} is required.`);
  }
  switch (inputKind(table, col)) {
    case 'int': {
      if (!/^-?\d+$/.test(String(raw).trim())) throw new Error(`${label}: "${raw}" is not a whole number.`);
      const n = Number(String(raw).trim());
      if (!Number.isSafeInteger(n)) throw new Error(`${label}: "${raw}" is too large.`);
      return n;
    }
    case 'number': {
      const n = Number(String(raw).trim());
      if (String(raw).trim() === '' || Number.isNaN(n)) throw new Error(`${label}: "${raw}" is not a number.`);
      return n;
    }
    case 'bool':
      if (raw === 'true' || raw === true) return true;
      if (raw === 'false' || raw === false) return false;
      throw new Error(`${label}: choose yes or no.`);
    case 'json':
      try { return JSON.parse(raw); }
      catch (e) { throw new Error(`${label}: this is not valid JSON (${e.message}).`); }
    case 'array':
      return String(raw).split(',').map(s => s.trim()).filter(Boolean);
    case 'datetime':
      return fromLocalInput(raw);
    case 'int8':
    default:
      return String(raw);
  }
}

/**
 * What a save would change.
 *
 * `original` is the row as loaded (null for a new row). `typed` maps column name to the string in
 * its control. Returns { payload, changes, errors }: payload holds only the changed columns,
 * already parsed; changes lists each one as before/after strings for the review step. A key column
 * of an existing row is never in the payload, because changing it would detach every row that
 * links to it.
 */
export function planSave(table, original, typed) {
  const meta = tableMeta(table);
  const payload = {}, changes = [], errors = [];
  if (!meta) return { payload, changes, errors: ['Unknown table.'] };
  for (const col of meta.columns) {
    if (!(col.name in typed)) continue;
    if (col.generated) continue;
    if (original && col.pk) continue;
    const before = original ? inputValue(table, col, original[col.name]) : '';
    const now = normalizeTyped(table, col, typed[col.name]);
    if (now === normalizeTyped(table, col, before)) continue;
    // A new row with a blank column: leave it out, so the database default applies.
    if (!original && now === '') continue;
    try {
      payload[col.name] = parseInput(table, col, now);
      changes.push({ column: col.name, before, after: now });
    } catch (e) {
      errors.push(e.message);
    }
  }
  return { payload, changes, errors };
}

/* ══════════════════════════════════════════════════════════════════════════════
 * Related rows — Django's inlines, as links
 * ══════════════════════════════════════════════════════════════════════════════
 * Every table with a one-column link to this table's one-column key. The page counts each and
 * links to that table's list with the filter already set.
 */
export function relatedTables(table) {
  const meta = tableMeta(table);
  if (!meta || meta.primaryKey.length !== 1) return [];
  const pk = meta.primaryKey[0];
  return referrers(table)
    .filter(({ fk }) => fk.columns.length === 1 && fk.refColumns.length === 1 && fk.refColumns[0] === pk)
    .map(({ table: t, fk }) => ({ table: t, column: fk.columns[0], onDelete: fk.onDelete }));
}

/* ══════════════════════════════════════════════════════════════════════════════
 * CSV export
 * ══════════════════════════════════════════════════════════════════════════════
 * A value that starts with = + - @ or a tab is read by a spreadsheet as a formula. Free text in
 * this database is typed by cadets, so such a value gets a leading apostrophe: the spreadsheet then
 * shows it as text. Numbers are left alone, so a negative number stays a number.
 */
export function csvCell(v) {
  if (v == null) return '';
  let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(headers, rows) {
  const lines = [headers.map(csvCell).join(',')];
  for (const r of rows) lines.push(r.map(csvCell).join(','));
  return lines.join('\r\n') + '\r\n';
}

/** A safe file name for an export: table, today's date, .csv. */
export function exportName(table, now = new Date()) {
  return `${table}-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.csv`;
}
