// summarize.js — the numbers one scope's iPREP reports add up to, for the model to cite.
//
// A focused port of summarize() in supabase/admin/lesson_aggregate.py (itself a port of summarizeReports() in
// site/js/faculty-rollup.js), cut to the interactive path: this function never reads the written (PREP) path. The
// prose must agree with the bars the report page draws from the same rows, so the rules that decide a number are the
// same rules: effort from the grade, then the payload; misconception ids folded by casing and spaces only
// (canonMisconceptionId); objectives weakest first; a mean over the values that exist, never over zeros.
//
// No name, no student id and no reflection text leaves this file: those go to the model only through prompt.js,
// which sends reflection text under an opaque reference and nothing that identifies the cadet.

const int05 = (v) => (Number.isInteger(v) && v >= 0 && v <= 5 ? v : null);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const mean = (xs) => {
  const a = xs.filter((x) => x != null);
  return a.length ? Math.round((a.reduce((s, x) => s + x, 0) / a.length) * 100) / 100 : null;
};

/** Casing and runs of whitespace only, the same fold as canonMisconceptionId() and lesson_aggregate.py. */
export const canonId = (id) => String(id ?? '').trim().toLowerCase().replace(/\s+/g, '-');

/** A row's schema:1 payload, or null when it has none. */
export function payloadOf(row) {
  const d = row && row.content;
  return d && typeof d === 'object' && !Array.isArray(d) && d.schema === 1 ? d : null;
}

/**
 * @param {Array<{effort?: number|null, content: object}>} rows  one scope's rows, each with a schema:1 payload
 * @returns the figures the prose cites
 */
export function summarize(rows) {
  const items = rows.map((r) => ({ effort: int05(r.effort), d: payloadOf(r) || {} }));
  const n = items.length;

  const hist = [0, 0, 0, 0, 0, 0];
  const efforts = [];
  for (const it of items) {
    const e = it.effort ?? int05(it.d.effort);
    if (e != null) { hist[e]++; efforts.push(e); }
  }

  const overall = items.map((it) => int05(it.d.overall_understanding));
  const self = items.map((it) => int05(it.d.self_rated_understanding));
  const mo = mean(overall), ms = mean(self);

  const obj = new Map();
  for (const it of items) {
    for (const o of Array.isArray(it.d.objectives) ? it.d.objectives : []) {
      if (!o || typeof o !== 'object' || !o.key) continue;
      const m = obj.get(o.key) || { key: o.key, label: o.label || o.key, u: [] };
      if ((!m.label || m.label === m.key) && o.label) m.label = o.label;
      const u = int05(o.understanding);
      if (u != null) m.u.push(u);
      obj.set(o.key, m);
    }
  }
  const objectives = [...obj.values()]
    .map((m) => ({ key: m.key, label: m.label, assessed: m.u.length, understanding: mean(m.u) }))
    .sort((a, b) => (a.understanding ?? 99) - (b.understanding ?? 99));

  const mc = new Map();
  for (const it of items) {
    for (const m of Array.isArray(it.d.misconceptions) ? it.d.misconceptions : []) {
      if (!m || typeof m !== 'object' || !m.id) continue;
      const id = canonId(m.id);
      if (!id) continue;
      const e = mc.get(id) || { id, label: m.label || id, count: 0, major: 0, description: '', examples: [] };
      if ((!e.label || e.label === e.id) && m.label) e.label = m.label;
      const desc = String(m.description || '').trim();
      if (desc.length > e.description.length) e.description = desc;
      const ev = String(m.evidence || '').trim().slice(0, 300);
      if (ev && e.examples.length < 2 && !e.examples.includes(ev)) e.examples.push(ev);
      e.count++;
      if (m.severity === 'major') e.major++;
      mc.set(id, e);
    }
  }
  const misconceptions = [...mc.values()]
    .sort((a, b) => b.count - a.count || b.major - a.major)
    .slice(0, 8)
    .map((m) => ({ ...m, prevalence_pct: n ? Math.round((m.count / n) * 100) : 0 }));

  let meaningful = 0, assessed = 0;
  const topics = new Map();
  const flags = { needs_follow_up: 0, notable: 0 };
  let honorDisclosed = 0, completed = 0;
  for (const { d } of items) {
    const r = d.reading_reflection;
    if (r && typeof r === 'object') {
      if (typeof r.meaningful === 'boolean') { assessed++; if (r.meaningful) meaningful++; }
      for (const t of Array.isArray(r.topics) ? r.topics : []) {
        const k = String(t || '').trim().toLowerCase();
        if (k) topics.set(k, (topics.get(k) || 0) + 1);
      }
    }
    if (d.flags && typeof d.flags === 'object') {
      if (d.flags.needs_follow_up === true) flags.needs_follow_up++;
      if (d.flags.notable === true) flags.notable++;
    }
    if (d.honor && d.honor.status === 'disclosed') honorDisclosed++;
    if (d.completed === true) completed++;
  }

  return {
    n,
    effort: { avg: mean(efforts), hist },
    completed_pct: n ? Math.round((completed / n) * 100) : 0,
    understanding: { overall: mo, self: ms, gap: mo != null && ms != null ? Math.round((ms - mo) * 100) / 100 : null },
    objectives,
    misconceptions,
    reflection: {
      meaningful, assessed, capped: assessed - meaningful,
      topics: [...topics.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([topic, count]) => ({ topic, count })),
    },
    flags,
    honor_disclosed: honorDisclosed,
  };
}

/**
 * Reading reflections a section's quotes may be picked from, each under an opaque reference. Meaningful ones only
 * (meaningful !== false), at most `cap`, the most engaged first. The reference is the only thing that maps a text back
 * to a cadet, and that map stays here; the model never sees a name or an id.
 */
export function quoteCandidates(rows, sectionCode, cap = 40) {
  const out = [];
  for (const r of rows) {
    const d = payloadOf(r);
    const rr = d && d.reading_reflection;
    const text = rr && typeof rr === 'object' ? String(rr.text || '').trim() : '';
    if (!text || rr.meaningful === false) continue;
    out.push({ student_id: r.student_id, text: text.slice(0, 700), engagement: num(rr.engagement) ?? -1 });
  }
  out.sort((a, b) => b.engagement - a.engagement || String(a.student_id).localeCompare(String(b.student_id)));
  return out.slice(0, cap).map((c, i) => ({ ref: `${sectionCode}-${i + 1}`, student_id: c.student_id, text: c.text }));
}

/** A stable hash over a scope's input rows, so a changed or added report makes the stored scope stale. Matches the
 *  basis lesson_aggregate.py's _fingerprint uses (student id, updated_at, effort), sorted. */
export async function fingerprint(rows, subtle = globalThis.crypto.subtle) {
  const basis = rows.map((r) => [String(r.student_id), String(r.updated_at), r.effort ?? null])
    .sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1]));
  const buf = await subtle.digest('SHA-1', new TextEncoder().encode(JSON.stringify(basis)));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}
