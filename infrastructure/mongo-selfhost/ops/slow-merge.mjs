/**
 * Pure half of the slow-query digest (v3 #833 item 2): merge the members' shapes into one day, join $queryStats,
 * pick unused indexes, decide which shapes are NEW and over the threshold, and guard that no value is stored.
 * ops/slow-digest.mjs does the ssh, the files and the database; tests/unit/slow-query-digest.test.ts tests this.
 *
 * PRIOR ART: src/lib/db-metrics.ts shapes db_metrics rows for the page (numbers per member, not query shapes);
 *   scripts/audit/db/2-indexes-mongo.mjs reads $indexStats by hand for the #704 audit (no schedule, no history).
 */

/** Thresholds for the alarm: a shape not seen in the days before, with this much time in one day. */
export const NEW_TOTAL_MS = 60_000;
export const NEW_COLLSCAN_MS = 10_000;
/** Days of history a shape must be absent from to count as new, and the least history needed to judge at all. */
export const LOOKBACK_DAYS = 7;
export const MIN_HISTORY_DAYS = 3;
/** Callers whose collection scans are the job itself: the backups read every collection whole, every night. */
export const EXPECTED_SCANNERS = [/^pbm\b/, /\/mongodump$/, /\/pbm-ctl$/, /^internal$/, /\/pbm$/, /^__system\b/,
  /^mongot\b/, /OplogFetcher$/]; // mongot keeps the search indexes in step; the oplog fetcher is replication
/**
 * A new shape must also RECUR (this many runs in the day) or come from the site itself, to file. Measured on the
 * first eight days (2026-11-23 to 30): without this rule 4 to 16 shapes a day were "new and over the threshold",
 * nearly all one-off reads by a session (1 run, laptop or pipeline) that were over before any issue could be read.
 * With it: 6, 1, 0, 0 on the four days that had history, each a shape someone could index or narrow.
 */
export const MIN_RUNS = 10;
export const READER_CALLERS = /^(web|webbox)(\/|$)/;
export const isExpectedCaller = (c) => EXPECTED_SCANNERS.some((re) => re.test(c));

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)];
};

/**
 * members: [{ member, slow: {shapes, ...} | {error}, stats: {qs, idx, restarted_at, state} | {error}, files }]
 * Returns the day's shapes (sorted by total time), the $queryStats join, and the unused indexes.
 */
export function mergeMembers(members, { maxShapes = 600 } = {}) {
  const byId = new Map();
  for (const m of members) {
    for (const s of m.slow?.shapes || []) {
      let t = byId.get(s.id);
      if (!t) {
        t = { id: s.id, ns: s.ns, op: s.op, shape: s.shape, count: 0, total_ms: 0, max_ms: 0, ms: [], docs_examined: 0, keys_examined: 0,
          nreturned: 0, collscan: 0, no_time_limit: 0, plans: {}, callers: {}, qsh: [], by_member: {}, truncated: !!s.truncated };
        byId.set(s.id, t);
      }
      t.count += s.count; t.total_ms += s.total_ms; t.max_ms = Math.max(t.max_ms, s.max_ms);
      t.ms.push(...(s.ms || []));
      for (const k of ['docs_examined', 'keys_examined', 'nreturned', 'collscan', 'no_time_limit']) t[k] += s[k] || 0;
      for (const [k, v] of Object.entries(s.plans || {})) t.plans[k] = (t.plans[k] || 0) + v;
      for (const [k, v] of Object.entries(s.callers || {})) t.callers[k] = (t.callers[k] || 0) + v;
      for (const h of s.qsh || []) if (!t.qsh.includes(h)) t.qsh.push(h);
      t.by_member[m.member] = { count: s.count, total_ms: s.total_ms };
    }
  }
  // $queryStats counts every execution (not only the slow ones) since each member started: joined by hash.
  const qs = new Map();
  for (const m of members) for (const q of m.stats?.qs || []) {
    if (!q.h) continue;
    const t = qs.get(q.h) || { exec: 0, ms: 0 };
    t.exec += q.exec || 0; t.ms += q.ms || 0;
    qs.set(q.h, t);
  }
  const shapes = [...byId.values()].map((t) => {
    const { ms, ...rest } = t;
    const plans = Object.entries(t.plans).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([plan, n]) => ({ plan, n }));
    const callers = Object.entries(t.callers).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([caller, n]) => ({ caller, n }));
    let since_restart = null;
    for (const h of t.qsh) { const q = qs.get(h); if (q) since_restart = { exec: (since_restart?.exec || 0) + q.exec, ms: (since_restart?.ms || 0) + q.ms }; }
    return { ...rest, p50_ms: median(ms), plans, callers, since_restart,
      examined_per_returned: t.nreturned ? Math.round((t.docs_examined / t.nreturned) * 10) / 10 : null,
      expected: callers.length > 0 && callers.every((c) => isExpectedCaller(c.caller)) };
  }).sort((a, b) => b.total_ms - a.total_ms);
  const kept = shapes.slice(0, maxShapes);
  for (const s of shapes.slice(maxShapes)) if (s.collscan) kept.push(s);
  return { shapes: kept, shapes_total: shapes.length, unused_indexes: unusedIndexes(members) };
}

/** Indexes with zero uses on EVERY member that answered, since that member's restart. `_id_` cannot go and is left out. */
export function unusedIndexes(members) {
  const answered = members.filter((m) => Array.isArray(m.stats?.idx) && m.stats.idx.length);
  if (!answered.length) return [];
  const seen = new Map();
  for (const m of answered) for (const i of m.stats.idx) {
    if (i.name === '_id_') continue;
    const k = `${i.coll}.${i.name}`;
    const t = seen.get(k) || { coll: i.coll, name: i.name, ops: 0, on: 0, ttl: !!i.ttl, unique: !!i.unique, hidden: !!i.hidden, mb: 0 };
    t.ops += i.ops || 0; t.on += 1; t.mb = Math.max(t.mb, i.mb || 0);
    seen.set(k, t);
  }
  return [...seen.values()].filter((t) => t.ops === 0 && t.on === answered.length)
    .map(({ ops, on, ...t }) => ({ ...t, note: t.ttl ? 'expires rows (TTL)' : t.unique ? 'enforces uniqueness' : null }))
    .sort((a, b) => b.mb - a.mb);
}

/**
 * Shapes that are NEW (absent from every earlier day in the lookback), over a threshold, from a caller other than the
 * backups, and either recurring (MIN_RUNS) or sent by the site (READER_CALLERS).
 * history: [{ day, shape_ids: [...] }] for earlier days. Returns { judged, flagged, reason }.
 */
export function findNew(shapes, history) {
  if (history.length < MIN_HISTORY_DAYS) return { judged: false, flagged: [], reason: `only ${history.length} earlier day(s) stored; ${MIN_HISTORY_DAYS} needed before a shape can be called new` };
  const before = new Set(history.flatMap((h) => h.shape_ids || []));
  const flagged = shapes.filter((s) => !before.has(s.id) && !s.expected
    && (s.total_ms > NEW_TOTAL_MS || (s.collscan > 0 && s.total_ms > NEW_COLLSCAN_MS))
    && (s.count >= MIN_RUNS || s.callers.some((c) => READER_CALLERS.test(c.caller))));
  return { judged: true, flagged, reason: null };
}

/** The store must hold shapes only. Anything that looks like a value (an email, a long number, an ObjectId) is a fault. */
export const VALUE_RE = /@|\b\d{6,}\b|\b[0-9a-f]{24}\b/i;
export function privacyFaults(shapes) {
  const bad = [];
  for (const s of shapes) {
    const text = [s.shape, ...s.plans.map((p) => p.plan), ...s.callers.map((c) => c.caller)].join(' ');
    if (VALUE_RE.test(text)) bad.push(s.id);
  }
  return bad;
}

/** Points kept per hour for the page's scatter (v3 #1469): the slowest of the set, plus a random share of the rest. */
export const POINTS_SLOWEST = 200;
export const POINTS_SAMPLE = 100;

/**
 * One hour of single slow operations across the members, for `db_slow_ops` (ops/slow-points.mjs, v3 #1469).
 * members: [{ member, slow: { slow, shapes, points: { slowest, sample, seen } } | { error } }]
 * Returns { slow, points, shapes, callers, members, privacy_faults } where a point is the array
 * [t (epoch ms), ms, member index, shape index, caller index, 1 if a collection scan, 1 if from the random sample].
 * The text a row holds is the shapes (field names and operators) and the callers, checked by privacyFaults: a shape
 * that looks like it holds a value is withheld, as in the daily digest.
 */
export function mergePoints(members, { slowest = POINTS_SLOWEST, sample = POINTS_SAMPLE } = {}) {
  const names = members.map((m) => m.member);
  const all = [];
  const seenBy = members.map((m) => m.slow?.points?.seen || 0);
  const total = seenBy.reduce((a, b) => a + b, 0);
  for (const [i, m] of members.entries()) for (const p of m.slow?.points?.slowest || []) all.push({ ...p, m: i });
  all.sort((a, b) => b.ms - a.ms);
  const tail = all.slice(0, slowest);
  const inTail = new Set(tail.map((p) => `${p.m}|${p.t}|${p.ms}|${p.id}`));
  // Each member's reservoir is uniform over its own operations as a SET, but its slots fill in time order: shuffle
  // before taking a prefix. Each member's quota is its share of the hour, by largest remainder so they add to `sample`.
  const exact = members.map((_, i) => (total ? (sample * seenBy[i]) / total : 0));
  const quota = exact.map(Math.floor);
  let left = Math.min(sample, total) - quota.reduce((a, b) => a + b, 0);
  for (const i of exact.map((e, i) => i).sort((a, b) => (exact[b] - quota[b]) - (exact[a] - quota[a]))) { if (left <= 0) break; quota[i]++; left--; }
  const drawn = [];
  for (const [i, m] of members.entries()) {
    const pool = [...(m.slow?.points?.sample || [])];
    for (let k = pool.length - 1; k > 0; k--) { const j = Math.floor(Math.random() * (k + 1)); [pool[k], pool[j]] = [pool[j], pool[k]]; }
    for (const p of pool.slice(0, quota[i])) if (!inTail.has(`${i}|${p.t}|${p.ms}|${p.id}`)) drawn.push({ ...p, m: i, s: 1 });
  }
  const shapeById = new Map();
  for (const m of members) for (const s of m.slow?.shapes || []) if (!shapeById.has(s.id)) shapeById.set(s.id, s);
  const shapeIdx = new Map();
  const callerIdx = new Map();
  const shapes = [];
  const callers = [];
  const points = [...tail, ...drawn].sort((a, b) => a.t - b.t).map((p) => {
    if (!shapeIdx.has(p.id)) {
      const s = shapeById.get(p.id);
      const plan = s ? Object.entries(s.plans || {}).sort((a, b) => b[1] - a[1])[0]?.[0] || null : null;
      shapeIdx.set(p.id, shapes.length);
      shapes.push({ id: p.id, ns: s?.ns || '?', op: s?.op || '?', shape: s?.shape || '?', plan });
    }
    if (!callerIdx.has(p.caller)) { callerIdx.set(p.caller, callers.length); callers.push(p.caller); }
    return [p.t, p.ms, p.m, shapeIdx.get(p.id), callerIdx.get(p.caller), p.x ? 1 : 0, p.s ? 1 : 0];
  });
  const faults = privacyFaults(shapes.map((s) => ({ id: s.id, shape: s.shape, plans: s.plan ? [{ plan: s.plan }] : [], callers: [] })));
  for (const s of shapes) if (faults.includes(s.id)) { s.shape = '<withheld: looked like it held a value>'; s.plan = null; }
  const callerFaults = callers.filter((c) => VALUE_RE.test(c)).length;
  for (let i = 0; i < callers.length; i++) if (VALUE_RE.test(callers[i])) callers[i] = '<withheld>';
  return {
    slow: total, points, shapes, callers,
    members: members.map((m, i) => ({ member: names[i], reachable: !!m.reachable, slow: m.slow?.points ? seenBy[i] : null,
      error: m.slow?.points ? null : m.slow?.error || (m.reachable ? 'no slow-operation reading' : 'did not answer') })),
    /** Members whose hour was read: a member that reached ssh but whose parse failed is not one. */
    read: members.filter((m) => m.slow?.points).length,
    privacy_faults: faults.length + callerFaults,
  };
}
