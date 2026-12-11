// system-admin.js — data layer for faculty/system.html (System > Data), against schema `app`.
//
// BOUNDARY: faculty-admin.js owns ONE offering and the people who run it, gated on director.
// This module is the global tier, gated on is_global_admin — the slot reserved at
// faculty-admin.js:5-6 and nav.js:51. It is deliberately generic: no per-table code, no
// per-table queries. Everything it knows about the database comes from db-schema.js, which
// scripts/app/gen_db_schema.py generates from information_schema. The rules for what the page
// shows, and how a typed value becomes a stored one, are in system-view.js, which is pure and
// tested offline; this file holds only the database calls.
//
// ── THE SECURITY MODEL IS RLS, UNCHANGED ─────────────────────────────────────────────────────
// Every call here goes through the ordinary anon-key client as the signed-in administrator, so
// the database applies exactly the same policies it applies to every other page. This module
// grants no new authority and holds no service key. A "system admin" here can do precisely what
// app/002_rls.sql already lets is_admin() do — no more. That is why the page can be generic
// without being dangerous: the enforcement boundary is the DB, not this file.
//
// Consequently a write may be refused at runtime even when db-schema.js reports the table
// writable, because `writable` is structural ("a policy exists for INSERT") and cannot know
// whether the policy's predicate admits this caller. Callers must surface rlsHint() on failure.

import { db } from './supabase.js';
import { DB_SCHEMA, TABLE_NAMES, tableMeta, referrers } from './db-schema.js';
import {
  cleanFilters, cleanTerm, searchClauses, shortValue, relatedTables, LABEL_READS, FIND_TABLES,
} from './system-view.js';

// Re-exported so the page imports one module rather than reaching past this layer into the
// generated catalogue — same reason faculty-grade.js re-exports allSectionIds.
export { DB_SCHEMA, TABLE_NAMES, tableMeta, referrers };

export const PAGE_SIZE = 50;

/* ══════════════════════════════════════════════════════════════════════════════
 * Known write limits
 * ══════════════════════════════════════════════════════════════════════════════
 * Four tables are readable but not fully writable by anyone through PostgREST, and the reasons
 * are design decisions in app/002_rls.sql rather than oversights. Stating them up front is the
 * difference between a browser that looks broken and one that looks deliberate — otherwise an
 * administrator hits an opaque RLS refusal and files a bug against the page.
 *
 * Verified against supabase/migrations/app/002_rls.sql and 006_submission_lock_hardening.sql.
 */
export const WRITE_NOTES = {
  submission_activities: {
    allow: ['select'],
    note: 'Students own their own work. Only the submitting student can write these rows '
        + '(sa_student_write); staff and admins hold read-only access by design.',
  },
  submissions: {
    allow: ['select', 'update'],
    note: 'Staff may update a submission to unlock it — nothing else. The lock trigger added in '
        + 'migration 006 rejects a self-unlock and a status revert, so edits here are narrow.',
  },
  grade_events: {
    allow: ['select'],
    note: 'Append-only audit log, written by a database trigger from the signed-in session. No API '
        + 'role can write it, and a trigger refuses UPDATE, DELETE and TRUNCATE for every role.',
  },
  analysis_reports: {
    allow: ['select'],
    note: 'Written by the service tier (/preflight-analyze, /interaction-aggregate), not by hand. '
        + 'The table carries a read policy only.',
  },
};

/** What this caller may actually attempt on a table, folding in the known limits above. */
export function permissions(table) {
  const meta = tableMeta(table);
  if (!meta) return { select: false, insert: false, update: false, delete: false, note: null };
  const known = WRITE_NOTES[table];
  const cmds = new Set(meta.policyCommands);
  const has = (c) => cmds.has('ALL') || cmds.has(c);
  const allow = known ? new Set(known.allow) : null;
  const gate = (c, structural) => (allow ? allow.has(c) : structural);
  return {
    select: gate('select', has('SELECT')),
    insert: gate('insert', has('INSERT')),
    update: gate('update', has('UPDATE')),
    delete: gate('delete', has('DELETE')),
    note: known?.note || null,
  };
}

/** Human-readable cause for a PostgREST error, so the UI never shows a bare code. */
export function rlsHint(error) {
  if (!error) return null;
  const code = error.code || '';
  if (code === '42501' || /row-level security|permission denied/i.test(error.message || '')) {
    return 'Row-level security refused this. Your account can read the row but not change it — '
         + 'see the note above the table for why.';
  }
  if (code === '23503') return 'A foreign key does not resolve — the referenced row does not exist.';
  if (code === '23505') return 'A uniqueness constraint already holds this combination of values.';
  if (code === '23514') return 'A CHECK constraint rejected a value. ' + (error.message || '');
  if (code === '23502') return 'A required (NOT NULL) column was left empty.';
  if (code === 'PGRST116') return 'No row matched — it may have been deleted by someone else.';
  return error.message || String(error);
}

/* ══════════════════════════════════════════════════════════════════════════════
 * Reading
 * ════════════════════════════════════════════════════════════════════════════ */

const CHUNK = 300;          // ids per in() filter; schema.js uses the same size

/** Row count of a table, or null when row-level security refuses the read. */
export async function countRows(table, filters = {}) {
  let q = db.from(table).select('*', { count: 'exact', head: true });
  for (const [col, val] of Object.entries(cleanFilters(table, filters))) q = q.eq(col, val);
  const { count, error } = await q;
  return error ? null : (count ?? 0);
}

/**
 * One page of a table.
 *
 * `search` is an OR across the clauses V.searchClauses builds: part-word match on text columns,
 * exact match on whole-number and uuid columns when the term is one.
 */
export async function listRows(table, {
  page = 0, pageSize = PAGE_SIZE, sort = null, dir = 'asc', search = '', filters = {},
} = {}) {
  const meta = tableMeta(table);
  if (!meta) throw new Error(`Unknown table: ${table}`);

  let q = db.from(table).select('*', { count: 'exact' });
  for (const [col, val] of Object.entries(cleanFilters(table, filters))) q = q.eq(col, val);

  const clauses = searchClauses(table, search);
  if (clauses.length) q = q.or(clauses.join(','));

  const known = (c) => meta.columns.some(x => x.name === c);
  const orderCol = (sort && known(sort) ? sort : null) || meta.primaryKey[0] || meta.columns[0]?.name;
  if (orderCol) q = q.order(orderCol, { ascending: dir !== 'desc', nullsFirst: false });
  // Then by every key column, so rows that tie keep one order from page to page. Without this a
  // CSV export, read 250 rows at a time, can repeat some rows and miss others with no error.
  for (const k of meta.primaryKey) if (k !== orderCol) q = q.order(k, { ascending: true });

  const from = page * pageSize;
  q = q.range(from, from + pageSize - 1);

  const { data, error, count } = await q;
  if (error) throw error;
  return { rows: data || [], count: count ?? 0, page, pageSize };
}

/** One row by its key, or null. */
export async function getRow(table, key) {
  const meta = tableMeta(table);
  if (!meta) throw new Error(`Unknown table: ${table}`);
  let q = db.from(table).select('*');
  for (const c of meta.primaryKey) {
    if (key[c] == null || key[c] === '') return null;
    q = q.eq(c, key[c]);
  }
  const { data, error } = await q.limit(1);
  if (error) throw error;
  return data?.[0] || null;
}

/**
 * Human labels for some rows of one table: { [key]: label }.
 *
 * A table in V.LABEL_READS gets its label from the rows it links to (one embedded read); every
 * other table uses its label column. Either read can be refused by row-level security, and the
 * embedded one can also fail as ambiguous; then the plain label is tried, then nothing, and the
 * page shows the short key instead. A failure here never breaks the page.
 */
export async function labelsFor(table, ids) {
  const target = tableMeta(table);
  const pk = target?.primaryKey?.length === 1 ? target.primaryKey[0] : null;
  const list = [...new Set([...ids].filter(v => v != null))];
  if (!pk || !list.length) return {};

  const special = LABEL_READS[table];
  const lc = target.labelColumn;
  const plainUseful = lc && lc !== pk
    && target.columns.find(c => c.name === lc)?.udt !== 'uuid';
  const out = {};

  for (let i = 0; i < list.length; i += CHUNK) {
    const part = list.slice(i, i + CHUNK);
    let done = false;
    if (special) {
      const { data, error } = await db.from(table).select(special.select).in(pk, part);
      if (!error) {
        for (const r of data || []) { try { out[r[pk]] = special.format(r); } catch { /* keep key */ } }
        done = true;
      }
    }
    if (!done && plainUseful) {
      const { data, error } = await db.from(table).select(`${pk}, ${lc}`).in(pk, part);
      if (!error) for (const r of data || []) if (r[lc] != null) out[r[pk]] = String(r[lc]);
    }
  }
  return out;
}

/**
 * Labels for every link on a set of rows, one read per linked table.
 *
 * Read separately per table, not as one big join, for the reason faculty-admin.js:29-34 gives: a
 * join that row-level security blocks returns null, which reads as "no such row".
 *
 * Returns { [refTable]: { [id]: label } }.
 */
export async function fkLabels(table, rows) {
  const meta = tableMeta(table);
  if (!meta || !rows.length) return {};
  const wanted = new Map();
  for (const fk of meta.foreignKeys) {
    if (fk.columns.length !== 1) continue;
    const ids = wanted.get(fk.refTable) || new Set();
    for (const row of rows) if (row[fk.columns[0]] != null) ids.add(row[fk.columns[0]]);
    if (ids.size) wanted.set(fk.refTable, ids);
  }
  const out = {};
  await Promise.all([...wanted].map(async ([refTable, ids]) => {
    out[refTable] = await labelsFor(refTable, ids);
  }));
  return out;
}

/** Choices for a link control or a link filter: [{ value, label }], sorted by label. */
export async function fkOptions(refTable, limit = 500) {
  const target = tableMeta(refTable);
  const pk = target?.primaryKey?.length === 1 ? target.primaryKey[0] : null;
  if (!pk) return [];
  const { data, error } = await db.from(refTable).select(pk).limit(limit);
  if (error) return [];
  const ids = (data || []).map(r => r[pk]);
  const labels = await labelsFor(refTable, ids);
  return ids.map(v => ({ value: v, label: labels[v] ?? shortValue(v) }))
    .sort((a, b) => String(a.label).localeCompare(String(b.label)));
}

/** How many rows of each related table link to one row. Count is null when the read is refused. */
export async function relatedCounts(table, row) {
  const meta = tableMeta(table);
  if (!meta || meta.primaryKey.length !== 1) return [];
  const id = row[meta.primaryKey[0]];
  return Promise.all(relatedTables(table).map(async (r) => ({
    ...r, count: await countRows(r.table, { [r.column]: id }),
  })));
}

/** The home page search: up to `per` rows from each of V.FIND_TABLES. */
export async function findEverywhere(term, per = 5) {
  if (!cleanTerm(term)) return [];
  const hits = await Promise.all(FIND_TABLES.filter(t => tableMeta(t)).map(async (table) => {
    const clauses = searchClauses(table, term);
    if (!clauses.length) return { table, rows: [], labels: {} };
    const { data, error } = await db.from(table).select('*').or(clauses.join(',')).limit(per);
    if (error) return { table, rows: [], labels: {} };
    const rows = data || [];
    const meta = tableMeta(table);
    const pk = meta.primaryKey.length === 1 ? meta.primaryKey[0] : null;
    const labels = pk && LABEL_READS[table] ? await labelsFor(table, rows.map(r => r[pk])) : {};
    return { table, rows, labels };
  }));
  return hits.filter(h => h.rows.length);
}

/**
 * Every row that matches the list's search and filters, for a CSV file.
 *
 * Read in pages of 250 and capped at `max` rows. Each link column also gets a "(label)" column
 * beside it, so the file reads without a second lookup. Returns { headers, rows, truncated }.
 */
export async function exportRows(table, { sort = null, dir = 'asc', search = '', filters = {},
                                          only = null, max = 5000 } = {}, onProgress = () => {}) {
  const meta = tableMeta(table);
  const fks = meta.foreignKeys.filter(fk => fk.columns.length === 1);
  const fkCol = new Map(fks.map(fk => [fk.columns[0], fk.refTable]));
  const headers = [];
  for (const c of meta.columns) {
    headers.push(c.name);
    if (fkCol.has(c.name)) headers.push(`${c.name} (label)`);
  }

  const out = [];
  let truncated = false;
  const pushRows = async (rows) => {
    const labels = await fkLabels(table, rows);
    for (const r of rows) {
      const line = [];
      for (const c of meta.columns) {
        line.push(r[c.name]);
        if (fkCol.has(c.name)) line.push(labels[fkCol.get(c.name)]?.[r[c.name]] ?? '');
      }
      out.push(line);
    }
  };

  if (only) {
    await pushRows(only);
    return { headers, rows: out, truncated: false };
  }

  const size = 250;
  for (let page = 0; ; page++) {
    const res = await listRows(table, { page, pageSize: size, sort, dir, search, filters });
    await pushRows(res.rows);
    onProgress(out.length, res.count);
    if (out.length >= res.count || res.rows.length < size) break;
    if (out.length >= max) { truncated = true; break; }
  }
  return { headers, rows: out, truncated };
}

/* ══════════════════════════════════════════════════════════════════════════════
 * Writing
 * ══════════════════════════════════════════════════════════════════════════════
 * The payload comes from V.planSave, which keeps only the columns that changed and never a key
 * column of an existing row. So an untouched field is never rewritten, and a row's identity is
 * never moved: moving it would detach every row that links to it.
 */

const keyFilter = (q, meta, key) => {
  meta.primaryKey.forEach(col => { q = q.eq(col, key[col]); });
  return q;
};

export async function insertRow(table, payload) {
  const { data, error } = await db.from(table).insert(payload).select();
  if (error) throw error;
  return data?.[0] || null;
}

export async function updateRow(table, key, payload) {
  const meta = tableMeta(table);
  const body = { ...payload };
  meta.primaryKey.forEach(col => delete body[col]);
  if (!Object.keys(body).length) return null;
  const { data, error } = await keyFilter(db.from(table).update(body), meta, key).select();
  if (error) throw error;
  if (!data?.length) {
    const e = new Error('No row was updated, or your account cannot read it back. Reload before trying again.');
    e.code = '42501';                                      // reads as a security refusal
    throw e;
  }
  return data[0];
}

export async function deleteRow(table, key) {
  const meta = tableMeta(table);
  const { data, error } = await keyFilter(db.from(table).delete(), meta, key).select();
  if (error) throw error;
  if (!data?.length) {
    const e = new Error('No row was deleted.');
    e.code = '42501';
    throw e;
  }
  return data[0];
}

/* ══════════════════════════════════════════════════════════════════════════════
 * Cascade preview
 * ══════════════════════════════════════════════════════════════════════════════
 * The reason deletion is gated behind a typed confirmation. The FK graph in app/001_core_model.sql
 * is deep and mostly ON DELETE CASCADE:
 *
 *     courses -> course_offerings -> sections -> enrollments -> submissions -> submission_activities
 *                                                           \-> grades -> grade_events
 *
 * so removing one `courses` row silently takes a term of student work with it. This walks the graph
 * before anything is deleted and counts what would go, per table, so the confirmation states the
 * real blast radius instead of asking "are you sure?".
 */
const MAX_DEPTH = 6;
const ID_CAP = 500;      // ids carried to the next level; deeper counts read ">= n" past this

export async function cascadePreview(table, pkValues) {
  const meta = tableMeta(table);
  const rootPk = meta.primaryKey[0];
  if (!rootPk || meta.primaryKey.length !== 1) {
    return { deletes: [], nulls: [], blocks: [], unchecked: [], truncated: false, unsupported: true };
  }

  const deletes = new Map();          // table -> count
  const nulls = new Map();
  const blocks = [];
  // Linked tables this walk could NOT count: a read refused by row-level security, a two-column
  // link, or a cascaded table with a two-column key whose own children cannot be followed. The
  // database still acts on them, so the page must say "could not check", never "nothing links".
  const unchecked = new Set();
  let truncated = false;

  async function walk(tbl, ids, depth) {
    if (depth > MAX_DEPTH || !ids.length) { if (depth > MAX_DEPTH) truncated = true; return; }

    for (const { table: child, fk } of referrers(tbl)) {
      if (fk.columns.length !== 1 || fk.refColumns.length !== 1) { unchecked.add(child); continue; }
      const col = fk.columns[0];

      if (fk.onDelete === 'restrict' || fk.onDelete === 'no action') {
        const { count, error } = await db.from(child)
          .select(fk.columns[0], { count: 'exact', head: true })
          .in(col, ids.slice(0, ID_CAP));
        if (error) { unchecked.add(child); continue; }
        if (count) blocks.push({ table: child, column: col, count });
        continue;
      }

      if (fk.onDelete === 'set null' || fk.onDelete === 'set default') {
        const { count, error } = await db.from(child)
          .select(col, { count: 'exact', head: true })
          .in(col, ids.slice(0, ID_CAP));
        if (error) { unchecked.add(child); continue; }
        if (count) nulls.set(child, (nulls.get(child) || 0) + count);
        continue;
      }

      // cascade — count it, then follow its own children.
      const childMeta = tableMeta(child);
      const childPk = childMeta?.primaryKey?.[0];
      const sel = childPk && childMeta.primaryKey.length === 1 ? childPk : col;
      const { data, count, error } = await db.from(child)
        .select(sel, { count: 'exact' })
        .in(col, ids.slice(0, ID_CAP))
        .limit(ID_CAP);
      if (error) { unchecked.add(child); continue; }
      if (!count) continue;
      deletes.set(child, (deletes.get(child) || 0) + count);
      if (count > ID_CAP) truncated = true;
      if (childPk && childMeta.primaryKey.length === 1) {
        await walk(child, (data || []).map(r => r[childPk]).filter(v => v != null), depth + 1);
      } else if (referrers(child).length) {
        unchecked.add(child);
      }
    }
  }

  await walk(table, [pkValues[rootPk]], 1);

  const sort = (m) => [...m].map(([t, count]) => ({ table: t, count }))
    .sort((a, b) => b.count - a.count);
  return { deletes: sort(deletes), nulls: sort(nulls), blocks, unchecked: [...unchecked], truncated,
           unsupported: false };
}
