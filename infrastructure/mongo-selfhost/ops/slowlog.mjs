/**
 * Slow operations from ONE member's mongod.log, reduced to query SHAPES (v3 #833 item 2). Runs on the member.
 *
 * mongod writes every operation over 100 ms to its log as a structured JSON line (msg "Slow query"). Those lines
 * carry the literal query: titles, emails, user ids. This file turns each one into a shape (field names and
 * operators, never a value) ON THE MEMBER, so no value ever leaves the box: ops/slow-digest.mjs on main sends
 * this file over ssh together with ops/slowlog.sh, which greps the day's log and pipes the lines in here.
 *
 * The caller. `attr.appName` is on under 1% of slow lines (our code does not set an appName), so a line is joined
 * to its connection instead: the "Successfully authenticated" line names the database user (web, pipeline, laptop,
 * webbox, ci, monitor: one user per kind of caller) and the "client metadata" line names the application when the
 * driver sent one (mongodump, pbm-ctl, db-metrics-collector). Both carry the same `ctx` ("conn123") as the slow
 * line. Measured on the primary, 2026-12-01: 99.5% of slow lines joined; the rest came from connections opened
 * before the log file began, and read "unknown". The driver's `env.name` is NOT used: our boxes carry VERCEL=1
 * in their env files, so a Hetzner job reports itself as Vercel. The client address is not used either: the
 * public listener (haproxy) makes every client 127.0.0.1.
 *
 * Exports pure functions for tests/unit/slow-query-digest.test.ts. When SLOWLOG_RUN=1 it reads stdin and prints
 * one line, `SLOW {json}`.
 *
 * PRIOR ART: scripts/audit/db/8-pass2-querystats.mjs reads $queryStats (shapes already value-free, but totals since
 *   restart and no per-day window, no COLLSCAN flag, no caller beyond the driver's appName);
 *   scripts/audit/db/3-queries-atlas-sample.mjs sampled $currentOp on Atlas. Neither reads the slow-op log.
 */
import { createHash } from 'node:crypto';

// Extended-JSON wrappers mongod writes for typed values: the whole wrapper is a value.
const EJSON = new Set(['$date', '$oid', '$numberLong', '$numberInt', '$numberDouble', '$numberDecimal', '$regularExpression',
  '$binary', '$timestamp', '$uuid', '$minKey', '$maxKey', '$symbol', '$code', '$undefined', '$dbPointer']);
// String values that are names in the schema, not data: kept as they are when they look like a name.
const NAME_KEYS = new Set(['from', 'localField', 'foreignField', 'as', 'index', 'coll', 'connectFromField', 'connectToField', 'startWith']);
// Command fields that say nothing about the query's shape.
const NOISE = new Set(['lsid', '$clusterTime', '$db', 'txnNumber', 'autocommit', 'startTransaction', 'cursor', 'batchSize',
  '$readPreference', 'readConcern', 'writeConcern', 'maxTimeMS', 'comment', '$audit', 'apiVersion', 'apiStrict',
  'singleBatch', 'allowDiskUse', 'ordered', 'bypassDocumentValidation', 'collation', 'let', 'hint', 'needsMerge',
  'fromMongos', 'mayBypassWriteBlocking', 'shardVersion', 'databaseVersion', 'clientOperationKey', 'encryptionInformation']);

/** A key that could itself be data (an email, a long number, an ObjectId, a uuid) is replaced. */
export function safeKey(k) {
  const s = String(k);
  if (s.length > 64 || /@/.test(s) || /\d{5,}/.test(s) || /[0-9a-f]{24}/i.test(s) || /[0-9a-f]{8}-[0-9a-f]{4}-/i.test(s) || /\s/.test(s)) return '<key>';
  return s;
}
const NAME_RE = /^[A-Za-z_][\w.-]{0,63}$/;
const FIELD_PATH_RE = /^\$\$?[A-Za-z_][\w.]{0,63}$/;
const isName = (s) => NAME_RE.test(s) && !/\d{5,}/.test(s) && !/[0-9a-f]{24}/i.test(s);

/**
 * The shape of a value: objects keep their (safe) keys, arrays keep their distinct element shapes, every other
 * value becomes "?". Kept as written: a field path ("$title"), a sort direction (1, -1) under a sort, and a
 * collection or index name under a NAME_KEYS key.
 */
export function shapeOf(v, ctx = {}) {
  const depth = ctx.depth || 0;
  if (depth > 12) return '…';
  if (v === null || v === undefined) return '?';
  if (Array.isArray(v)) {
    const seen = new Map();
    for (const x of v) {
      const s = shapeOf(x, { ...ctx, depth: depth + 1, key: undefined });
      const k = JSON.stringify(s);
      if (!seen.has(k)) seen.set(k, s);
      if (seen.size >= 8) break;
    }
    return [...seen.values()];
  }
  if (typeof v === 'object') {
    const keys = Object.keys(v);
    if (keys.length && keys.every((k) => EJSON.has(k))) return '?';
    const out = {};
    for (const k of keys.slice(0, 40)) {
      const sk = safeKey(k);
      const sort = ctx.sort || k === 'sort' || k === '$sort';
      out[sk] = shapeOf(v[k], { depth: depth + 1, key: k, sort: sort && k !== 'sort' && k !== '$sort' ? true : sort });
    }
    if (keys.length > 40) out['…'] = keys.length - 40;
    return out;
  }
  if (typeof v === 'string') {
    if (FIELD_PATH_RE.test(v) && !/\d{5,}/.test(v)) return v;
    if (ctx.key && NAME_KEYS.has(ctx.key) && isName(v)) return v;
    return '?';
  }
  if (typeof v === 'number' && ctx.sort && (v === 1 || v === -1)) return v;
  return '?';
}

/** Compact text of a shape for the page: {a:?,b:{$in:[?]}} without quotes. */
export function shapeText(s) {
  if (s === '?' || typeof s === 'number') return String(s);
  if (typeof s === 'string') return s;
  if (Array.isArray(s)) return `[${s.map(shapeText).join(',')}]`;
  return `{${Object.entries(s).map(([k, v]) => (v === '?' ? k : `${k}:${shapeText(v)}`)).join(', ')}}`;
}

/** The parts of a command that make its shape, by command name. Values are never returned. */
export function commandShape(cmd) {
  if (!cmd || typeof cmd !== 'object') return { op: 'unknown', shape: {} };
  if ('$truncated' in cmd) return { op: 'truncated', shape: { $truncated: '?' }, truncated: true };
  const op = Object.keys(cmd).find((k) => !NOISE.has(k)) || 'unknown';
  const pick = {};
  const want = {
    find: ['filter', 'sort', 'projection', 'limit', 'skip'],
    aggregate: ['pipeline'],
    count: ['query'],
    distinct: ['key', 'query'],
    findAndModify: ['query', 'sort', 'update', 'remove', 'upsert', 'new'],
    delete: ['deletes'],
    createIndexes: ['indexes'],
  }[op];
  if (want) for (const k of want) if (k in cmd) pick[k] = cmd[k];
  const shape = shapeOf(pick);
  if (op === 'distinct' && typeof cmd.key === 'string') shape.key = isName(cmd.key) ? cmd.key : '<key>';
  if (op === 'find') { for (const k of ['limit', 'skip']) if (k in pick) shape[k] = '?'; }
  return { op, shape, time_limit: 'maxTimeMS' in cmd };
}

/** One slow line (its parsed `attr`) to { op, ns, shape }. getMore takes the shape of the command that opened it. */
export function lineShape(attr) {
  const ns = String(attr.ns || '?');
  if (attr.type === 'update' || attr.type === 'remove' || attr.type === 'delete') {
    const c = attr.command || {};
    const pick = { q: c.q };
    if ('u' in c) pick.u = c.u;
    if (c.multi) pick.multi = true;
    if (c.upsert) pick.upsert = true;
    const shape = shapeOf(pick);
    if (pick.multi) shape.multi = 'true';
    if (pick.upsert) shape.upsert = 'true';
    return { op: attr.type === 'update' ? 'update' : 'delete', ns, shape };
  }
  const cmd = attr.command || {};
  const op0 = Object.keys(cmd).find((k) => !NOISE.has(k)) || 'unknown';
  if (op0 === 'getMore' && attr.originatingCommand) {
    const o = commandShape(attr.originatingCommand);
    return { ...o, op: `getMore(${o.op})`, ns };
  }
  const r = commandShape(cmd);
  // A command's ns is "<db>.$cmd"; the collection it works on is the command's own value (update: "books").
  if (ns.endsWith('.$cmd') && typeof cmd[op0] === 'string' && isName(cmd[op0])) return { ...nameBatch(r, cmd), ns: ns.replace(/\$cmd$/, cmd[op0]) };
  return { ...nameBatch(r, cmd), ns };
}

/** A command-level write line covers a whole batch (its statements are logged apart, as type update/remove). */
function nameBatch(r, cmd) {
  if (r.op === 'update' || r.op === 'insert') r.op = `${r.op} (batch)`;
  else if (r.op === 'delete' && typeof cmd.deletes === 'number') r.op = 'delete (batch)';
  return r;
}

/** planSummary names index KEY PATTERNS, which are field names; anything else that looks like data is cut. */
export function safePlan(p) {
  if (!p) return null;
  const s = String(p).slice(0, 160);
  return /@|\d{5,}|[0-9a-f]{24}/i.test(s) ? s.replace(/[^\s{},:]*(@|\d{5,}|[0-9a-f]{24})[^\s{},:]*/gi, '<cut>') : s;
}

export const shapeId = (ns, op, shape) => createHash('sha1').update(`${ns}|${op}|${JSON.stringify(shape)}`).digest('hex').slice(0, 12);

/** The caller of a connection: "user", "user/app", "app" or "internal". */
export function callerOf(c) {
  if (!c) return 'unknown';
  const u = c.user ? String(c.user) : null;
  const a = c.app ? String(c.app).replace(/[^\w .()/-]/g, '').slice(0, 40) : null;
  if (u && a) return `${safeKey(u)}/${a}`;
  return u ? safeKey(u) : a || 'unknown';
}

const MAX_MS_SAMPLES = 2000;

/**
 * Read log lines (strings), keep the slow ones dated `day` (YYYY-MM-DD; all if null), and group by shape.
 * Connection lines from any date feed the caller join.
 *
 * `points` (v3 #1469, the page's slow-operation scatter): also keep single operations as
 * { t, ms, id, caller, x } (time, duration, shape id, caller, 1 when the plan was a collection scan): the `slowest`
 * slowest, plus a uniform random `sample` of every slow operation counted (reservoir), so the scatter shows the tail
 * and the body. Pass `day` as an hour ("YYYY-MM-DDTHH") to keep one hour. A point carries no value: its text is the
 * shape id and the caller, the same as a shape's.
 */
export function createDigest(day = null, points = null) {
  const tail = [];
  const pool = [];
  let seen = 0;
  const keepPoint = (p) => {
    if (!points) return;
    tail.push(p);
    if (tail.length > 2 * points.slowest) { tail.sort((a, b) => b.ms - a.ms); tail.length = points.slowest; }
    seen++;
    if (pool.length < points.sample) pool.push(p);
    else { const j = Math.floor(Math.random() * seen); if (j < points.sample) pool[j] = p; }
  };
  const conns = new Map();
  const shapes = new Map();
  const out = { lines: 0, slow: 0, unparsed: 0, joined: 0, first_t: null, last_t: null };
  function add(line) {
    if (!line) return;
    out.lines++;
    // Cheap skip before parsing: the hourly run sees the whole day's slow lines and keeps one hour of them.
    if (day && day.length > 10 && line.includes('"Slow query"') && !line.includes(`"${day}`)) return;
    let d;
    try { d = JSON.parse(line); } catch { out.unparsed++; return; }
    const a = d.attr || {};
    const ctx = d.ctx;
    if (d.msg === 'client metadata') {
      const doc = a.doc || {};
      conns.set(ctx, { app: doc.application?.name || null, user: null });
      return;
    }
    if (d.msg === 'Successfully authenticated') {
      const c = conns.get(ctx) || { app: null };
      c.user = a.user || null;
      conns.set(ctx, c);
      return;
    }
    if (d.msg !== 'Slow query') return;
    const t = d.t?.$date || '';
    if (day && !t.startsWith(day)) return;
    out.slow++;
    if (!out.first_t || t < out.first_t) out.first_t = t;
    if (!out.last_t || t > out.last_t) out.last_t = t;
    const { op, ns, shape, truncated, time_limit } = lineShape(a);
    const id = shapeId(ns, op, shape);
    let s = shapes.get(id);
    if (!s) {
      s = { id, ns, op, shape: shapeText(shape).slice(0, 700), count: 0, total_ms: 0, max_ms: 0, ms: [], docs_examined: 0, keys_examined: 0,
        nreturned: 0, collscan: 0, plans: {}, callers: {}, qsh: [], truncated: !!truncated, no_time_limit: 0 };
      shapes.set(id, s);
    }
    const ms = Number(a.durationMillis) || 0;
    s.count++;
    s.total_ms += ms;
    if (ms > s.max_ms) s.max_ms = ms;
    if (s.ms.length < MAX_MS_SAMPLES) s.ms.push(ms);
    else { const j = Math.floor(Math.random() * s.count); if (j < MAX_MS_SAMPLES) s.ms[j] = ms; }
    s.docs_examined += Number(a.docsExamined) || 0;
    s.keys_examined += Number(a.keysExamined) || 0;
    s.nreturned += Number(a.nreturned ?? a.nMatched ?? 0) || 0;
    const plan = safePlan(a.planSummary);
    if (plan) {
      s.plans[plan] = (s.plans[plan] || 0) + 1;
      if (/COLLSCAN/.test(plan)) s.collscan++;
    }
    if (time_limit === false) s.no_time_limit++;
    const caller = a.isFromUserConnection === false ? 'internal' : a.appName ? callerOf({ app: a.appName, user: conns.get(ctx)?.user }) : callerOf(conns.get(ctx));
    if (caller !== 'unknown') out.joined++;
    s.callers[caller] = (s.callers[caller] || 0) + 1;
    const h = a.queryShapeHash;
    if (h && /^[0-9A-F]{64}$/i.test(h) && s.qsh.length < 4 && !s.qsh.includes(h)) s.qsh.push(h);
    const tm = Date.parse(t);
    if (Number.isFinite(tm)) keepPoint({ t: tm, ms, id, caller, x: plan && /COLLSCAN/.test(plan) ? 1 : 0 });
  }
  function result() {
    const r = { ...out, shapes: [...shapes.values()] };
    if (points) {
      tail.sort((a, b) => b.ms - a.ms);
      r.points = { slowest: tail.slice(0, points.slowest), sample: pool, seen };
    }
    return r;
  }
  return { add, result };
}

/** The same over an array of lines (tests, small inputs). */
export function digestLines(lines, day = null, points = null) {
  const d = createDigest(day, points);
  for (const l of lines) d.add(l);
  return d.result();
}

if (process.env.SLOWLOG_RUN === '1') {
  const { createInterface } = await import('node:readline');
  // SLOWLOG_HOUR (ops/slow-points.mjs): one hour's slow lines, with single operations kept for the scatter.
  const hour = process.env.SLOWLOG_HOUR || null;
  const d = createDigest(hour || process.env.SLOWLOG_DAY || null, hour ? { slowest: 200, sample: 100 } : null);
  // Streamed: memory holds the open connections and the shapes, never the log.
  for await (const l of createInterface({ input: process.stdin, crlfDelay: Infinity })) d.add(l);
  process.stdout.write(`SLOW ${JSON.stringify(d.result())}\n`);
}
