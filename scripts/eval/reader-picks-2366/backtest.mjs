#!/usr/bin/env node
/**
 * Does a per-reader profile predict a reader's next book better than simple methods? (#2366, step 1)
 *
 * PRIOR ART: src/lib/related-books.ts — ranks books related to ONE book by author, subject, era and
 * place; it has no notion of a reader. scripts/maps/build-book-map.py — reads the same book vectors
 * (`book_embeddings`) to draw a map of the library, not to rank it for a person.
 * scripts/lib/reading-depth.mjs — reads `reading_history` to count how deep members read; it ranks
 * nothing. None of them can answer the question, and no earlier run in scripts/eval/experiments/ did.
 *
 * READ-ONLY. It reads `reading_history`, `download_events`, `likes`, `memberships`, `books` (Mongo)
 * and `book_embeddings` (Postgres), writes nothing to any store, and prints AGGREGATES ONLY: no
 * account id, address or per-reader list leaves the process. The one file it writes besides the
 * result is a cache of book vectors and book metadata (nothing about a person) under --cache.
 *
 * THE TEST. For every reader with three or more books, the most recently opened book is hidden. Each
 * method sees the earlier books and ranks the rest of the live library. A method scores when the
 * hidden book's WORK is in its first 10 or 20 (one scan per work, at most two books per author, the
 * same rule for every method).
 *
 * Headline set: readers whose hidden book is a work they had NOT opened before. A second scan of a
 * work already read is trivially "near" and would flatter any method built on likeness.
 *
 * TUNING AND TESTING ARE SEPARATE READERS. Readers are split in two by a hash of the account id.
 * Settings are chosen on the first half (`dev`); every number reported as a result is from the
 * second (`test`). --half picks which is printed.
 *
 * KNOWN BIAS, not corrected: readers find their next book through what the site shows them (the
 * homepage, the related-books rail, search). That favours `popular` and anything that imitates
 * the rail. A profile that beats them does so against that head start.
 *
 *   node --env-file=.env.production.local scripts/eval/reader-picks-2366/backtest.mjs \
 *     --cache /path/outside/the/repo [--half test] [--out scripts/eval/results/reader-picks-2366/<date>.json]
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { MongoClient } from 'mongodb';
import { createClient } from '@supabase/supabase-js';

const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
const CACHE = arg('cache');
const HALF = arg('half', 'dev');
const OUT = arg('out');
const LIMIT = Number(arg('limit', 0)); // readers, for a quick timing run
if (!CACHE) { console.error('--cache DIR is required (outside the repo)'); process.exit(2); }
if (!['dev', 'test', 'all'].includes(HALF)) { console.error('--half dev|test|all'); process.exit(2); }

// ── Settings. Chosen on the dev half; do not change after reading the test half. ──────────────
const S = {
  minBooks: 3,            // books a reader needs (profile of 2 + the hidden one)
  maxBooks: 150,          // more than this in one account is not one person's reading; excluded and counted
  profileCap: 30,         // the most recent books a profile is built from
  topN: [10, 20],
  maxPerAuthor: 2,
  centreTau: 0.80,        // a book joins an interest when its cosine to that centre is at least this
  maxCentres: 3,
  knnPower: 8,            // sharpening for the near-neighbour method
  halfLifeDays: 180,      // a read this old counts half
  nearPool: 150,          // books taken from around each interest before the well-read ones among them are picked
  coreadMinSupport: 2,    // readers a pair of books must share before it counts
  rrfK: 60,               // rank fusion constant
  pairs: 3000,            // random reader pairs for the sameness measure
  bootstrap: 2000,
};
const DIM = 768;
const DAY = 864e5;

// ── Load ─────────────────────────────────────────────────────────────────────────────────────
const mongo = new MongoClient(process.env.MONGODB_URI);
await mongo.connect();
const db = mongo.db(process.env.MONGODB_DB || 'bookstore');

fs.mkdirSync(CACHE, { recursive: true });
const metaFile = path.join(CACHE, 'books.json');
const vecFile = path.join(CACHE, 'vectors.f32');

/** Live books, and their vectors as one unit-length matrix. Cached (about 140 MB); delete the --cache folder to read the library afresh. */
async function loadLibrary() {
  if (fs.existsSync(metaFile) && fs.existsSync(vecFile)) {
    const books = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    const buf = fs.readFileSync(vecFile);
    return { books, M: new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4) };
  }
  console.error('reading live books…');
  const docs = await db.collection('books')
    .find({ visible: true, pages_count: { $gt: 0 } }, { projection: { id: 1, work_id: 1, author: 1, author_id: 1, tradition: 1, language: 1 } })
    .toArray();
  // A book answers to `id` AND to `_id` (book-deletion-and-identity.md): 16,343 have a re-minted _id.
  const byAny = new Map();
  for (const d of docs) {
    const key = String(d.id || d._id);
    const b = { key, alias: [...new Set([key, String(d._id)])], work: d.work_id ? String(d.work_id) : null, author: authorOf(d), traditions: (Array.isArray(d.tradition) ? d.tradition : d.tradition ? [d.tradition] : []).map(String), language: d.language || null };
    for (const a of b.alias) byAny.set(a, b);
  }
  console.error(`live books ${docs.length}; reading book vectors…`);
  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const rows = [];
  // PostgREST caps a response at 1,000 rows without saying so: page by the key, never trust one call.
  // Small pages: a row is ~10 KB of text.
  let last = '';
  for (;;) {
    const { data, error } = await sb.from('book_embeddings').select('book_id, embedding').gt('book_id', last).order('book_id').limit(250);
    if (error) throw new Error(`book_embeddings: ${error.message}`);
    if (!data.length) break;
    for (const r of data) {
      const b = byAny.get(String(r.book_id));
      if (!b || b.row !== undefined || !r.embedding) continue;
      const v = typeof r.embedding === 'string' ? JSON.parse(r.embedding) : r.embedding;
      if (v.length !== DIM) continue;
      b.row = rows.length;
      rows.push(v);
    }
    last = String(data[data.length - 1].book_id);
    if (rows.length % 5000 < 250) console.error(`  ${rows.length} vectors`);
  }
  const books = [...new Set(byAny.values())].filter((b) => b.row !== undefined).sort((a, z) => a.row - z.row);
  const M = new Float32Array(books.length * DIM);
  for (let i = 0; i < books.length; i++) {
    const v = rows[i]; let n = 0;
    for (let k = 0; k < DIM; k++) n += v[k] * v[k];
    n = Math.sqrt(n) || 1;
    for (let k = 0; k < DIM; k++) M[i * DIM + k] = v[k] / n;
  }
  fs.writeFileSync(metaFile, JSON.stringify(books));
  fs.writeFileSync(vecFile, Buffer.from(M.buffer));
  console.error(`cached ${books.length} books with a vector (of ${docs.length} live)`);
  return { books, M };
}

/** One key per person named first on the title: the id when the catalogue has one, else the words of the name in any order. */
function authorOf(d) {
  if (d.author_id) return `id:${d.author_id}`;
  const a = String(d.author || '').split(';')[0].replace(/\([^)]*\)/g, '').toLowerCase().normalize('NFKD').replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean).sort().join(' ');
  return a && !/^(unknown|anonymous|anon|various|unidentified)$/.test(a) ? `n:${a}` : null;
}

const { books, M } = await loadLibrary();
const N = books.length;
const rowOf = new Map();
for (const b of books) for (const a of b.alias) rowOf.set(a, b.row);

console.error('reading reader signals…');
// Staff read for work, not for themselves. A membership row carries the account id only after its
// holder has signed in, so the address is looked up too (6 of 17 rows had no id on 2026-12-13).
const members = await db.collection('memberships').find({ role: { $nin: [null, 'reader'] } }, { projection: { userId: 1, email: 1 } }).toArray();
const staffByMail = await db.collection('users').find({ email: { $in: members.map((m) => m.email).filter(Boolean) } }, { projection: { _id: 1, id: 1 } }).toArray();
const staff = new Set([...members.map((m) => m.userId), ...staffByMail.flatMap((u) => [u._id, u.id])].filter(Boolean).map(String));
const history = await db.collection('reading_history').find({}, { projection: { user_id: 1, book_id: 1, pages_viewed: 1, started_at: 1, updated_at: 1, tenantId: 1 } }).toArray();
const downloads = await db.collection('download_events').find({}, { projection: { user_id: 1, book_id: 1, ts: 1 } }).toArray();
const likes = await db.collection('likes').find({ target_type: 'book' }, { projection: { visitor_id: 1, target_id: 1, created_at: 1 } }).toArray();
await mongo.close();

// ── Readers ──────────────────────────────────────────────────────────────────────────────────
const count = { rows: history.length, roomRows: 0, notLiveRows: 0, staff: 0, tooMany: 0, tooFew: 0 };
/** account → Map(row → { first, last, pages }) */
const reads = new Map();
for (const r of history) {
  if (!r.user_id || !r.book_id) continue;
  if (r.tenantId) { count.roomRows++; continue; } // partner reading rooms are out of scope (tenant-lockdown.md)
  const row = rowOf.get(String(r.book_id));
  if (row === undefined) { count.notLiveRows++; continue; }
  const u = String(r.user_id);
  let m = reads.get(u); if (!m) reads.set(u, (m = new Map()));
  const first = new Date(r.started_at).getTime(), last = new Date(r.updated_at || r.started_at).getTime();
  const e = m.get(row);
  if (!e) m.set(row, { row, first, last, pages: r.pages_viewed || 1 });
  else { e.first = Math.min(e.first, first); e.last = Math.max(e.last, last); e.pages += r.pages_viewed || 1; }
}
/** account → [{ row, at }] for downloads and likes: evidence beyond reading. */
const extra = new Map();
const addExtra = (u, bookId, at, kind) => {
  const row = rowOf.get(String(bookId)); if (row === undefined || !u) return;
  let a = extra.get(String(u)); if (!a) extra.set(String(u), (a = []));
  a.push({ row, at: new Date(at).getTime(), kind });
};
for (const d of downloads) addExtra(d.user_id, d.book_id, d.ts, 'download');
for (const l of likes) addExtra(l.visitor_id, l.target_id, l.created_at, 'like');

const halfOf = (u) => (crypto.createHash('sha1').update(u).digest()[0] & 1 ? 'test' : 'dev');
const readers = [];
/** Every account's books with the hidden one left out: what co-reading is counted from. */
const baskets = [];
for (const [u, m] of reads) {
  if (staff.has(u)) { count.staff++; continue; }
  if (m.size > S.maxBooks) { count.tooMany++; continue; }
  const seq = [...m.values()].sort((a, z) => a.first - z.first);
  if (seq.length < S.minBooks) { count.tooFew++; if (seq.length >= 2) baskets.push(seq.map((e) => e.row)); continue; }
  const hidden = seq[seq.length - 1];
  const profile = seq.slice(0, -1);
  baskets.push(profile.map((e) => e.row));
  const seenWorks = new Set(profile.map((e) => books[e.row].work).filter(Boolean));
  readers.push({
    half: halfOf(u), hidden, profile,
    newWork: !books[hidden.row].work || !seenWorks.has(books[hidden.row].work),
    extra: (extra.get(u) || []).filter((x) => x.at < hidden.first && x.row !== hidden.row),
  });
}

// ── What the simple methods need ─────────────────────────────────────────────────────────────
const pop = new Float32Array(N); // readers per book, from the baskets (no hidden books in it)
for (const b of baskets) for (const r of new Set(b)) pop[r]++;
const tradRows = new Map();
// `books.tradition` is a list: a book can belong to more than one.
for (const b of books) for (const t of b.traditions) { let a = tradRows.get(t); if (!a) tradRows.set(t, (a = [])); a.push(b.row); }

/** Pairs of books read by the same account: co[a] = Map(b → readers). Baskets are capped so one account cannot dominate. */
const co = new Map();
for (const basket of baskets) {
  const b = [...new Set(basket)].slice(-40);
  for (const x of b) for (const y of b) {
    if (x === y) continue;
    let m = co.get(x); if (!m) co.set(x, (m = new Map()));
    m.set(y, (m.get(y) || 0) + 1);
  }
}
const totalBaskets = baskets.length;

// ── Vector arithmetic ────────────────────────────────────────────────────────────────────────
const simCache = new Map(); // row → Float32Array(N) of cosines; small LRU, popular books recur
function sims(row) {
  let s = simCache.get(row);
  if (s) { simCache.delete(row); simCache.set(row, s); return s; }
  s = new Float32Array(N);
  const q = M.subarray(row * DIM, row * DIM + DIM);
  for (let i = 0, o = 0; i < N; i++, o += DIM) {
    let d = 0;
    for (let k = 0; k < DIM; k++) d += q[k] * M[o + k];
    s[i] = d;
  }
  simCache.set(row, s);
  if (simCache.size > 400) simCache.delete(simCache.keys().next().value);
  return s;
}
const cosRows = (a, b) => { let d = 0; for (let k = 0; k < DIM; k++) d += M[a * DIM + k] * M[b * DIM + k]; return d; };

/** Cosine of every book to the weighted mean of `items`. The mean of unit vectors is a sum of their cosine rows, rescaled. */
function centreScores(items) {
  const out = new Float32Array(N);
  for (const it of items) { const s = sims(it.row); for (let i = 0; i < N; i++) out[i] += it.w * s[i]; }
  let n2 = 0;
  for (const a of items) for (const b of items) n2 += a.w * b.w * (a.row === b.row ? 1 : cosRows(a.row, b.row));
  const n = Math.sqrt(n2) || 1;
  for (let i = 0; i < N; i++) out[i] /= n;
  return out;
}

/**
 * Interests: books taken heaviest first; a book joins the nearest interest whose FIRST book it is
 * close to (cosine >= tau), else it starts a new one, up to `max`. Deterministic, and explainable
 * to the reader as "the books you read about X".
 */
function interests(items, tau, max) {
  const groups = [];
  for (const it of [...items].sort((a, z) => z.w - a.w)) {
    let best = -1, bestCos = -1;
    for (let g = 0; g < groups.length; g++) { const c = cosRows(groups[g][0].row, it.row); if (c > bestCos) { bestCos = c; best = g; } }
    if (best >= 0 && (bestCos >= tau || groups.length >= max)) groups[best].push(it);
    else groups.push([it]);
  }
  return groups;
}

// ── Ranking a score into the list a reader would see ─────────────────────────────────────────
/** The first `n` books by score, skipping what the reader has opened, one per work, at most two per author. */
function topList(score, seen, n) {
  const K = 400; // candidates kept before the work and author rules
  const idx = new Int32Array(K).fill(-1); const val = new Float32Array(K).fill(-Infinity);
  let min = -Infinity, filled = 0;
  for (let i = 0; i < N; i++) {
    const v = score[i];
    if (!(v > min) || seen.has(i)) continue;
    let j = filled < K ? filled++ : K - 1;
    while (j > 0 && val[j - 1] < v) { val[j] = val[j - 1]; idx[j] = idx[j - 1]; j--; }
    val[j] = v; idx[j] = i;
    if (filled === K) min = val[K - 1];
  }
  const out = [], works = new Set(), authors = new Map();
  for (let j = 0; j < filled && out.length < n; j++) {
    if (!(val[j] > -Infinity)) break;
    const b = books[idx[j]];
    if (b.work) { if (works.has(b.work)) continue; works.add(b.work); }
    if (b.author) { const c = authors.get(b.author) || 0; if (c >= S.maxPerAuthor) continue; authors.set(b.author, c + 1); }
    out.push(idx[j]);
  }
  return out;
}
/**
 * Lists merged by rank (reciprocal rank fusion): a book high in either list rises.
 * The merged list is NOT put through the one-per-work and two-per-author rule again, so it can hold
 * two scans of one work where its parts each held one. That can only cost a merged method places
 * (a work scores once), so it does not flatter them. Left as run: the test half has been read.
 */
function fuse(lists, n) {
  const score = new Map();
  for (const l of lists) l.forEach((row, r) => score.set(row, (score.get(row) || 0) + 1 / (S.rrfK + r + 1)));
  return [...score.entries()].sort((a, z) => z[1] - a[1]).slice(0, n).map((e) => e[0]);
}

// ── Methods. Each returns the reader's first 20. ─────────────────────────────────────────────
const TOP = Math.max(...S.topN);
const depthW = (pages) => 1 + Math.log2(Math.max(1, pages)); // 1 page → 1, 8 pages → 4, 64 pages → 7
function evidence(r, { weighted, withExtra }) {
  const now = r.hidden.first;
  const m = new Map();
  for (const e of r.profile.slice(-S.profileCap)) m.set(e.row, weighted ? depthW(e.pages) * Math.pow(0.5, (now - e.last) / (S.halfLifeDays * DAY)) : 1);
  if (withExtra) for (const x of r.extra) m.set(x.row, (m.get(x.row) || 0) + (x.kind === 'download' ? 3 : 2) * Math.pow(0.5, (now - x.at) / (S.halfLifeDays * DAY)));
  return [...m.entries()].map(([row, w]) => ({ row, w }));
}
const METHODS = {
  popular: (r, seen) => topList(pop, seen, TOP),
  'popular in top tradition': (r, seen) => {
    const tally = new Map();
    for (const e of r.profile) for (const t of books[e.row].traditions) tally.set(t, (tally.get(t) || 0) + 1);
    const top = [...tally.entries()].sort((a, z) => z[1] - a[1])[0]?.[0];
    if (!top) return topList(pop, seen, TOP);
    const s = new Float32Array(N).fill(-Infinity);
    for (const row of tradRows.get(top) || []) s[row] = pop[row] + 1e-3; // every book of the tradition is a candidate
    const l = topList(s, seen, TOP);
    return l.length >= TOP ? l : [...l, ...topList(pop, new Set([...seen, ...l]), TOP - l.length)];
  },
  'nearest to the last book': (r, seen) => topList(sims(r.profile[r.profile.length - 1].row), seen, TOP),
  'one centre, every book equal': (r, seen) => topList(centreScores(evidence(r, {})), seen, TOP),
  'one centre, weighted': (r, seen) => topList(centreScores(evidence(r, { weighted: true })), seen, TOP),
  'several interests': (r, seen) => mine(r, seen),
  'several interests + downloads and likes': (r, seen) => severalInterests(evidence(r, { weighted: true, withExtra: true }), seen),
  'near any book read': (r, seen) => {
    const s = new Float32Array(N);
    for (const it of evidence(r, { weighted: true })) { const c = sims(it.row); for (let i = 0; i < N; i++) s[i] += it.w * Math.pow(Math.max(0, c[i]), S.knnPower); }
    return topList(s, seen, TOP);
  },
  'read by the same readers': (r, seen) => coread(r, seen),
  'several interests + same readers': (r, seen) => fuse([mine(r, seen), coread(r, seen)], TOP),
  // The two below let the well-read books of the library in, but only through the reader's own interests.
  'well-read books near the interests': (r, seen) => {
    const s = new Float32Array(N).fill(-Infinity);
    for (const g of interests(evidence(r, { weighted: true }), S.centreTau, S.maxCentres)) {
      topList(centreScores(g), seen, S.nearPool).forEach((row, rank) => { s[row] = Math.max(s[row], pop[row] - rank * 1e-4); });
    }
    return topList(s, seen, TOP);
  },
  'several interests + same readers + popular': (r, seen) => fuse([mine(r, seen), coread(r, seen), topList(pop, seen, TOP)], TOP),
};
/** The "several interests" list of one reader, worked out once. */
function mine(r, seen) { return (r.mine ||= severalInterests(evidence(r, { weighted: true }), seen)); }
/** Each interest fills places in proportion to its weight, best first, so a second interest is not crowded out. */
function severalInterests(items, seen) {
  const groups = interests(items, S.centreTau, S.maxCentres);
  const total = items.reduce((a, b) => a + b.w, 0);
  const lists = groups.map((g) => ({ share: g.reduce((a, b) => a + b.w, 0) / total, list: topList(centreScores(g), seen, TOP), at: 0, given: 0 }));
  const out = [], taken = new Set(), works = new Set(), authors = new Map();
  while (out.length < TOP) {
    // the interest furthest below its share goes next
    const next = lists.filter((l) => l.at < l.list.length).sort((a, z) => (a.given / a.share) - (z.given / z.share))[0];
    if (!next) break;
    const row = next.list[next.at++];
    const b = books[row];
    if (taken.has(row) || (b.work && works.has(b.work)) || (b.author && (authors.get(b.author) || 0) >= S.maxPerAuthor)) continue;
    taken.add(row); if (b.work) works.add(b.work); if (b.author) authors.set(b.author, (authors.get(b.author) || 0) + 1);
    out.push(row); next.given++;
  }
  return out;
}
/** Lift, not count: readers shared, over what each book's own readership predicts (ranked-lists-and-counts.md). */
function coread(r, seen) {
  const s = new Float32Array(N).fill(-Infinity);
  for (const e of r.profile.slice(-S.profileCap)) {
    const m = co.get(e.row); if (!m) continue;
    for (const [row, n] of m) {
      if (n < S.coreadMinSupport) continue;
      const lift = (n * totalBaskets) / (pop[e.row] * pop[row]);
      s[row] = (s[row] === -Infinity ? 0 : s[row]) + Math.log(1 + lift) * Math.sqrt(n);
    }
  }
  return topList(s, seen, TOP);
}

// ── Run ──────────────────────────────────────────────────────────────────────────────────────
let run = readers.filter((r) => HALF === 'all' || r.half === HALF);
if (LIMIT) run = run.slice(0, LIMIT);
console.error(`readers with ${S.minBooks}+ books: ${readers.length}; scoring ${run.length} (${HALF})`);
const names = Object.keys(METHODS);
/** results[method] = per reader: { hit10, hit20, author20, book20, list } */
const results = Object.fromEntries(names.map((n) => [n, []]));
const t0 = Date.now();
run.forEach((r, i) => {
  const seen = new Set(r.profile.map((e) => e.row));
  const target = books[r.hidden.row];
  for (const name of names) {
    // `popular` counted this reader's own basket without the hidden book, so nothing to subtract.
    const list = METHODS[name](r, seen);
    const workAt = list.findIndex((row) => row === r.hidden.row || (target.work && books[row].work === target.work));
    const authorAt = target.author ? list.findIndex((row) => books[row].author === target.author) : -1;
    results[name].push({ hit: S.topN.map((n) => workAt >= 0 && workAt < n), author: authorAt >= 0, exact: list.includes(r.hidden.row), list });
  }
  if ((i + 1) % 100 === 0) console.error(`  ${i + 1}/${run.length} readers, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
});

// ── Tables ───────────────────────────────────────────────────────────────────────────────────
const pct = (k, n) => (n ? `${(100 * k / n).toFixed(1)}%` : 'n/a');
function seeded(seed) { let x = seed >>> 0; return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 2 ** 32; }; }
function table(label, keep) {
  const ids = run.map((r, i) => (keep(r) ? i : -1)).filter((i) => i >= 0);
  const rows = names.map((name) => {
    const rs = ids.map((i) => results[name][i]);
    const rand = seeded(7); let jac = 0;
    for (let p = 0; p < S.pairs && ids.length > 1; p++) {
      // two DIFFERENT readers: a reader paired with themselves shares everything
      const i = Math.floor(rand() * rs.length); let j = Math.floor(rand() * (rs.length - 1)); if (j >= i) j++;
      const a = rs[i].list, b = rs[j].list;
      const sa = new Set(a); const inter = b.filter((x) => sa.has(x)).length;
      jac += inter / ((a.length + b.length - inter) || 1);
    }
    return {
      method: name, n: ids.length,
      work10: rs.filter((x) => x.hit[0]).length, work20: rs.filter((x) => x.hit[1]).length,
      author20: rs.filter((x) => x.author).length,
      sameness: ids.length > 1 ? jac / S.pairs : null,
      short: rs.filter((x) => x.list.length < TOP).length,
    };
  });
  console.log(`\n${label} (n = ${ids.length})`);
  console.log('method'.padEnd(42), 'work in 10'.padStart(11), 'work in 20'.padStart(11), 'author in 20'.padStart(13), 'two readers share'.padStart(18), 'short lists'.padStart(12));
  for (const r of rows) console.log(r.method.padEnd(42), pct(r.work10, r.n).padStart(11), pct(r.work20, r.n).padStart(11), pct(r.author20, r.n).padStart(13), (r.sameness == null ? 'n/a' : `${(100 * r.sameness).toFixed(1)}%`).padStart(18), String(r.short).padStart(12));
  return { label, ids, rows };
}
const SIMPLE = ['popular', 'popular in top tradition', 'nearest to the last book'];
/** The paired difference in "work in 20" between two methods, with a bootstrap interval over readers. */
function compare(ids, a, b) {
  const d = ids.map((i) => (results[a][i].hit[1] ? 1 : 0) - (results[b][i].hit[1] ? 1 : 0));
  const rand = seeded(11); const means = [];
  for (let t = 0; t < S.bootstrap; t++) { let s = 0; for (let k = 0; k < d.length; k++) s += d[Math.floor(rand() * d.length)]; means.push(s / d.length); }
  means.sort((x, y) => x - y);
  return { a, b, diff: d.reduce((x, y) => x + y, 0) / (d.length || 1), lo: means[Math.floor(0.025 * S.bootstrap)], hi: means[Math.floor(0.975 * S.bootstrap)] };
}

console.log(`\nHalf: ${HALF}. Readers scored: ${run.length}. Books that can be offered: ${N}.`);
console.log(`Left out: ${count.staff} staff accounts, ${count.tooMany} accounts with more than ${S.maxBooks} books, ${count.tooFew} with fewer than ${S.minBooks}; ${count.roomRows} reading-room rows and ${count.notLiveRows} rows on books that are not live or have no vector (of ${count.rows}).`);
const tables = [
  table('HEADLINE: hidden book is a work the reader had not opened', (r) => r.newWork),
  table('All readers, including a second scan of a work already opened', () => true),
  table('Hidden book was READ, 5 pages or more, not only opened (new work)', (r) => r.newWork && r.hidden.pages >= 5),
  table('Readers with 3 to 5 books (new work)', (r) => r.newWork && r.profile.length + 1 <= 5),
  table('Readers with 6 or more books (new work)', (r) => r.newWork && r.profile.length + 1 >= 6),
];
const head = tables[0];
const best = (set) => head.rows.filter((r) => set(r.method)).sort((a, z) => z.work20 - a.work20)[0].method;
const bestSimple = best((m) => SIMPLE.includes(m)), bestProfile = best((m) => !SIMPLE.includes(m));
const cmp = compare(head.ids, bestProfile, bestSimple);
console.log(`\nBest profile method "${bestProfile}" against best simple method "${bestSimple}", work in 20: ${(100 * cmp.diff).toFixed(1)} points (95% interval ${(100 * cmp.lo).toFixed(1)} to ${(100 * cmp.hi).toFixed(1)}).`);

if (OUT) {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({
    issue: 2366, run_at: new Date().toISOString(), half: HALF, settings: S, books_offered: N, readers_scored: run.length, left_out: count,
    tables: tables.map((t) => ({ label: t.label, rows: t.rows })), comparison: cmp,
  }, null, 2) + '\n');
  console.log(`wrote ${OUT}`);
}
