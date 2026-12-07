#!/usr/bin/env node
/**
 * resolve-work-clusters-wikidata.mjs — DRY-RUN, cluster-level, author-anchored Wikidata work matching (#1704, plan #1689).
 *
 * PRIOR ART: scripts/analysis/resolve-work-ids-wikidata.mjs — per BOOK, only books with no work_id, English label
 * only, writes with --apply. This one is per work CLUSTER (one row per work_id), reads a frame file, scores four
 * name arms (scripts/lib/wikidata-work-match.mjs, whose tokenizer and skips are that script's, verbatim), and
 * WRITES NOTHING to any database: it has no --apply and opens Mongo read-only in intent (two distinct() reads
 * and one find over work_id_splits). Output is JSONL + a summary JSON in <outDir>.
 *
 * Per cluster and arm: the best untied candidate and its tier, plus
 *   would_merge   the target QID is already a work_id (or a retired alias) on another cluster of ours — a full run
 *                 would have to MERGE, never re-key; also counted when two frame clusters pick the same QID
 *   split_refused the pair (cluster work_id, target QID) is recorded in work_id_splits (splitPairIn)
 * Controls, same matcher, same arms:
 *   negative  every frame cluster scored against a DIFFERENT author's works (seeded draw among frame authors
 *             that have >=1 work), keeping its own author-name strip; HIGH here is a false match by construction
 *   positive  clusters whose work_id is already a QID (frame-positive.jsonl), minus --withheld QIDs, scored on
 *             their BOOK titles only (their work_title is often the Wikidata label the old resolver wrote — a leak)
 * A cluster whose author's Wikidata fetch failed is `fetch_failed`, never "no match", and leaves the denominators.
 *
 *   node --env-file=.env.production.local scripts/analysis/resolve-work-clusters-wikidata.mjs \
 *     --frame <frame-pilot.jsonl> --positive <frame-positive.jsonl> --withheld <work-qid-withheld.json> --out <dir> [--seed 1704]
 */
import { MongoClient } from 'mongodb';
import fs from 'node:fs';
import path from 'node:path';
import { ARMS, tok, matchCluster, authorItems, entities, EDITION_CLASSES } from '../lib/wikidata-work-match.mjs';
import { loadSplitPairs, splitPairIn } from '../lib/work-merge-lib.mjs';
import { makeRng } from '../eval/lib/paired-stats.mjs';

const argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
const FRAME = opt('--frame'), POS = opt('--positive'), WITHHELD = opt('--withheld'), OUT = opt('--out');
const SEED = +opt('--seed', 1704);
if (!FRAME || !OUT) { console.error('usage: --frame f --out dir [--positive f --withheld f --seed n]'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const readJsonl = (f) => fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const log = (m) => process.stderr.write(`\r${m}        `);

const frame = readJsonl(FRAME);
const withheld = new Set(WITHHELD ? JSON.parse(fs.readFileSync(WITHHELD, 'utf8')).ids.map((r) => r.qid) : []);
const positive = POS ? readJsonl(POS).filter((r) => !withheld.has(r.work_id)) : [];
const positiveWithheld = POS ? readJsonl(POS).length - positive.length : 0;

// ---- Wikidata (cached in OUT so a rerun or a scorer never refetches) ----
const itemsF = path.join(OUT, 'wd-author-items.json'), entsF = path.join(OUT, 'wd-entities.jsonl');
const authorQids = [...new Set([...frame, ...positive].map((r) => r.author_qid))].sort();
// the cache is topped up: authors missing from it (new to this frame, or failed last time) are fetched and merged
let items = {}, failedAuthors = [];
if (fs.existsSync(itemsF)) ({ items } = JSON.parse(fs.readFileSync(itemsF, 'utf8')));
const toFetch = authorQids.filter((q) => !(q in items));
if (toFetch.length) {
  const r = await authorItems(toFetch, { log });
  Object.assign(items, Object.fromEntries(r.items)); failedAuthors = r.failed;
  fs.writeFileSync(itemsF, JSON.stringify({ fetched_at: new Date().toISOString(), items, failed: failedAuthors }));
}
console.error(`\nauthors: ${authorQids.length}, fetched ${Object.keys(items).length}, failed batches ${failedAuthors.length}`);
const workQids = [...new Set(Object.values(items).flat().filter((i) => !i.edition).map((i) => i.qid))];
const ents = new Map(fs.existsSync(entsF) ? readJsonl(entsF).map((e) => [e.qid, e]) : []);
const need = workQids.filter((q) => !ents.has(q));
let failedEnts = [];
if (need.length) {
  const r = await entities(need, { log });
  failedEnts = r.failed;
  fs.appendFileSync(entsF, [...r.ents.values()].map((e) => JSON.stringify(e)).join('\n') + (r.ents.size ? '\n' : ''));
  for (const [q, e] of r.ents) ents.set(q, e);
}
console.error(`\nwork entities: ${workQids.length}, have ${ents.size}, entity batches failed this run ${failedEnts.length}`);

// candidate works per author: non-edition by the P279* test, AND no P31 that work-id-qid-class.mjs calls edition
const worksOf = new Map();
for (const [a, list] of Object.entries(items)) {
  worksOf.set(a, list.filter((i) => !i.edition).map((i) => ents.get(i.qid)).filter((e) => e && !e.missing && !e.redirect && !(e.p31 || []).some((c) => EDITION_CLASSES.has(c))));
}
const authorStatus = (q) => (!(q in items) ? 'fetch_failed' : !items[q].length ? 'zero_items' : !worksOf.get(q)?.length ? 'zero_works' : 'has_works');
const unfetchedEnt = (q) => (items[q] || []).some((i) => !i.edition && !ents.has(i.qid));

// ---- our side: QIDs already carried, and recorded splits (read-only) ----
const mc = new MongoClient(process.env.MONGODB_URI); await mc.connect();
const db = mc.db('bookstore');
const carriedLive = new Set(await db.collection('books').distinct('work_id', { work_id: { $regex: /^Q\d+$/ }, visible: true, pages_count: { $gt: 0 } }));
const carriedAll = new Set(await db.collection('books').distinct('work_id', { work_id: { $regex: /^Q\d+$/ } }));
const aliasCarried = new Set((await db.collection('books').distinct('work_id_aliases', { work_id_aliases: { $regex: /^Q\d+$/ } })).filter((x) => /^Q\d+$/.test(x)));
const splitPairs = await loadSplitPairs(db);
await mc.close();

const aTokOf = (r) => tok(r.author_name || '');
const rng = makeRng(SEED);
const withWorks = [...new Set(frame.map((r) => r.author_qid))].filter((q) => authorStatus(q) === 'has_works').sort();
const shuffledAuthor = new Map(frame.map((r) => {
  let q; do { q = withWorks[Math.floor(rng() * withWorks.length)]; } while (q === r.author_qid && withWorks.length > 1);
  return [r.work_id, q];
}));

function annotate(m, workId) {
  if (!m.tier) return m;
  const carrier = carriedAll.has(m.qid) ? (carriedLive.has(m.qid) ? 'work_id_live' : 'work_id_hidden') : aliasCarried.has(m.qid) ? 'alias' : null;
  return { ...m, would_merge: carrier, split_refused: !!splitPairIn([workId, m.qid], splitPairs) };
}

const rows = frame.map((r) => {
  const st = authorStatus(r.author_qid);
  const row = { work_id: r.work_id, author_id: r.author_id, author_qid: r.author_qid, author_status: st, n_works: worksOf.get(r.author_qid)?.length || 0,
    n_items: items[r.author_qid]?.length ?? null, entity_gap: unfetchedEnt(r.author_qid), titles: r.titles, arms: {}, negative: {} };
  for (const arm of ARMS) {
    row.arms[arm] = st === 'has_works' ? annotate(matchCluster(r.titles, worksOf.get(r.author_qid), aTokOf(r), arm), r.work_id) : { tier: null };
    const sq = shuffledAuthor.get(r.work_id);
    row.negative[arm] = sq ? { shuffled_author: sq, ...matchCluster(r.titles, worksOf.get(sq) || [], aTokOf(r), arm) } : { tier: null };
  }
  return row;
});
// frame-internal collisions: two pilot clusters, one target
for (const arm of ARMS) {
  const by = new Map();
  for (const r of rows) { const m = r.arms[arm]; if (m.tier === 'HIGH' || m.tier === 'MEDIUM') by.set(m.qid, [...(by.get(m.qid) || []), r.work_id]); }
  for (const r of rows) { const m = r.arms[arm]; if ((m.tier === 'HIGH' || m.tier === 'MEDIUM') && by.get(m.qid).length > 1) m.frame_collision = by.get(m.qid).filter((x) => x !== r.work_id); }
}

const posRows = positive.map((r) => {
  const st = authorStatus(r.author_qid);
  const bookTitles = r.titles.filter((t) => t !== r.work_title);
  const o = { work_id: r.work_id, author_qid: r.author_qid, author_status: st, sources: r.sources, known_in_candidates: !!worksOf.get(r.author_qid)?.some((w) => w.qid === r.work_id), arms: {} };
  for (const arm of ARMS) o.arms[arm] = st === 'has_works' ? matchCluster(bookTitles.length ? bookTitles : r.titles, worksOf.get(r.author_qid), aTokOf(r), arm) : { tier: null };
  return o;
});

fs.writeFileSync(path.join(OUT, 'proposals.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
fs.writeFileSync(path.join(OUT, 'positive-control.jsonl'), posRows.map((r) => JSON.stringify(r)).join('\n') + '\n');

// ---- summary ----
const cnt = (xs, f) => xs.filter(f).length;
const evalRows = rows.filter((r) => r.author_status !== 'fetch_failed');
const summary = { frame: rows.length, fetch_failed: rows.length - evalRows.length, entity_batches_failed: failedEnts.length,
  clusters_with_entity_gap: cnt(rows, (r) => r.entity_gap),
  author_status: Object.fromEntries(['has_works', 'zero_works', 'zero_items', 'fetch_failed'].map((s) => [s, cnt(rows, (r) => r.author_status === s)])),
  distinct_authors: new Set(rows.map((r) => r.author_qid)).size,
  distinct_authors_zero_works: new Set(rows.filter((r) => r.author_status !== 'has_works' && r.author_status !== 'fetch_failed').map((r) => r.author_qid)).size,
  arms: {}, positive: { clusters: posRows.length, withheld_excluded: positiveWithheld, arms: {} } };
for (const arm of ARMS) {
  const t = (tier) => cnt(evalRows, (r) => r.arms[arm].tier === tier);
  const hm = evalRows.filter((r) => ['HIGH', 'MEDIUM'].includes(r.arms[arm].tier));
  summary.arms[arm] = { HIGH: t('HIGH'), MEDIUM: t('MEDIUM'), LOW: t('LOW'), ambiguous: cnt(evalRows, (r) => r.arms[arm].ambiguous), none: cnt(evalRows, (r) => !r.arms[arm].tier),
    would_merge: cnt(hm, (r) => r.arms[arm].would_merge), would_merge_high: cnt(hm, (r) => r.arms[arm].tier === 'HIGH' && r.arms[arm].would_merge),
    frame_collisions: cnt(hm, (r) => r.arms[arm].frame_collision), split_refused: cnt(hm, (r) => r.arms[arm].split_refused),
    negative: { HIGH: cnt(rows, (r) => r.negative[arm].tier === 'HIGH'), MEDIUM: cnt(rows, (r) => r.negative[arm].tier === 'MEDIUM'), scored: cnt(rows, (r) => r.negative[arm].shuffled_author) } };
  const pe = posRows.filter((r) => r.author_status === 'has_works');
  const hi = pe.filter((r) => r.arms[arm].tier === 'HIGH');
  summary.positive.arms[arm] = { scorable: pe.length, known_in_candidates: cnt(pe, (r) => r.known_in_candidates), HIGH: hi.length, HIGH_correct: cnt(hi, (r) => r.arms[arm].qid === r.work_id),
    HM_correct: cnt(pe, (r) => ['HIGH', 'MEDIUM'].includes(r.arms[arm].tier) && r.arms[arm].qid === r.work_id),
    MEDIUM: cnt(pe, (r) => r.arms[arm].tier === 'MEDIUM') };
}
fs.writeFileSync(path.join(OUT, 'resolver-summary.json'), JSON.stringify(summary, null, 1) + '\n');
console.log(JSON.stringify(summary, null, 1));
