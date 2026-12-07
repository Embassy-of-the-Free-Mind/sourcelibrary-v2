#!/usr/bin/env node
/**
 * wikidata-pilot-frame.mjs — the frame for the author-anchored Wikidata work pilot (#1704, plan #1689).
 *
 * PRIOR ART: scripts/eval/work-recall/sample.mjs (uniform hash-order frame over live BOOKS for #7761; this
 * frame's unit is the work CLUSTER, one row per work_id, which sample.mjs cannot give);
 * scripts/analysis/resolve-work-ids-wikidata.mjs (reads only books with NO work_id, so it never sees this
 * population). Read-only: one aggregate over `books`, one find over `authors`.
 *
 * Writes three JSONL files to <outDir>:
 *   frame-population.jsonl  every Latin `local:` cluster with a Wikidata-anchored author (the 1,000 are drawn here)
 *   frame-pilot.jsonl       the first N of the population in seeded order (N=1000 by default)
 *   frame-positive.jsonl    clusters whose work_id is already a QID (the positive control's known answers)
 * One cluster row: {work_id, work_title, author_id, author_qid, author_name, titles[], book_ids[], years[],
 *   langs[], n_books, n_latin, rank}. `titles` are the work_title plus every live book's title (deduped).
 *
 * Definitions (stated so the frame can be rebuilt):
 *   live book       visible:true && pages_count>0
 *   Latin cluster   a `local:` work_id with >=1 live book whose `language` is exactly "Latin"
 *   author          the most common author_id among the cluster's live Latin books; anchored when
 *                   authors.wikidata_id is set
 *   order           sha256(seed + work_id), ascending — a uniform draw without replacement, reproducible
 *
 *   anchors         --bad-anchors <json>: the output of scripts/audit/author-anchor-validity.mjs; a cluster
 *                   whose author QID it flags is dropped BEFORE the draw, and the count is reported
 *
 *   node --env-file=.env.production.local scripts/eval/work-recall/wikidata-pilot-frame.mjs <outDir> [--seed 1704] [--n 1000] [--bad-anchors f.json]
 */
import { MongoClient } from 'mongodb';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const outDir = argv.find((a) => !a.startsWith('--') && !/^\d+$/.test(a));
const opt = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
const SEED = String(opt('--seed', '1704'));
const N = +opt('--n', 1000);
const BAD = opt('--bad-anchors', null);
const badQids = new Set(BAD ? JSON.parse(fs.readFileSync(BAD, 'utf8')).bad.map((b) => String(b.wikidata_id).replace(/^wd:/, '')) : []);
if (!outDir) { console.error('usage: wikidata-pilot-frame.mjs <outDir> [--seed S] [--n N]'); process.exit(2); }
fs.mkdirSync(outDir, { recursive: true });

const mc = new MongoClient(process.env.MONGODB_URI); await mc.connect();
const db = mc.db('bookstore');
const LIVE = { visible: true, pages_count: { $gt: 0 } };

async function clusters(workIdMatch) {
  return db.collection('books').aggregate([
    { $match: { ...LIVE, work_id: workIdMatch } },
    { $group: { _id: '$work_id', books: { $push: { id: '$id', title: '$title', author_id: '$author_id', language: '$language', year: '$year', published: '$published', work_title: '$work_title', work_id_source: '$work_id_source' } } } },
  ], { allowDiskUse: true }).toArray();
}

const shape = (c, anchors) => {
  const latin = c.books.filter((b) => b.language === 'Latin');
  const pool = latin.length ? latin : c.books;
  const cnt = new Map();
  for (const b of pool) if (b.author_id) cnt.set(b.author_id, (cnt.get(b.author_id) || 0) + 1);
  const author_id = [...cnt].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] || null;
  const a = author_id ? anchors.get(author_id) : null;
  const work_title = c.books.find((b) => b.work_title)?.work_title || null;
  const titles = [...new Set([work_title, ...c.books.map((b) => b.title)].filter(Boolean).map((t) => String(t).trim()))];
  return {
    work_id: c._id, work_title, author_id, author_qid: a?.qid || null, author_name: a?.name || null,
    titles, book_ids: c.books.map((b) => b.id), years: [...new Set(c.books.map((b) => b.year || b.published).filter(Boolean))].slice(0, 8),
    langs: [...new Set(c.books.map((b) => b.language).filter(Boolean))], sources: [...new Set(c.books.map((b) => b.work_id_source).filter(Boolean))], n_books: c.books.length, n_latin: latin.length,
  };
};

const authorDocs = await db.collection('authors').find({ wikidata_id: { $exists: true, $nin: [null, ''] } },
  { projection: { _id: 1, wikidata_id: 1, canonical_name: 1 } }).toArray();
const anchors = new Map(authorDocs.map((a) => [a._id, { qid: String(a.wikidata_id).replace(/^wd:/, ''), name: a.canonical_name || a._id }]));

const local = (await clusters({ $regex: /^local:/ })).filter((c) => c.books.some((b) => b.language === 'Latin'));
const rank = (id) => crypto.createHash('sha256').update(SEED + '\u0000' + id).digest('hex');
const anchored = local.map((c) => shape(c, anchors)).filter((r) => r.author_qid)
  .map((r) => ({ ...r, rank: rank(r.work_id) })).sort((a, b) => (a.rank < b.rank ? -1 : 1));
const population = anchored.filter((r) => !badQids.has(r.author_qid));
const droppedBad = anchored.filter((r) => badQids.has(r.author_qid));
// how many of the first N in the undropped order fell under a failing anchor (what "drop and report" removed from the draw)
const droppedInDraw = anchored.slice(0, N + droppedBad.length).filter((r) => badQids.has(r.author_qid) && r.rank <= population[Math.min(N, population.length) - 1].rank).length;

// positive control: every live QID cluster whose author is anchored (Latin or not — the known answers are few)
const qidClusters = (await clusters({ $regex: /^Q\d+$/ })).map((c) => shape(c, anchors)).filter((r) => r.author_qid);

const w = (f, rows) => fs.writeFileSync(path.join(outDir, f), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
w('frame-population.jsonl', population);
w('frame-pilot.jsonl', population.slice(0, N));
w('frame-positive.jsonl', qidClusters);
const meta = { built_at: new Date().toISOString(), seed: SEED, n: N, latin_local_clusters: local.length,
  anchored_before_anchor_check: anchored.length, bad_anchor_qids: badQids.size,
  dropped_bad_anchor_clusters: droppedBad.length, dropped_bad_anchor_books: droppedBad.reduce((s, r) => s + r.n_books, 0),
  dropped_bad_anchor_in_draw: droppedInDraw, dropped_examples: [...new Set(droppedBad.map((r) => `${r.author_id} ${r.author_qid}`))].slice(0, 20),
  population_anchored: population.length, population_books: population.reduce((s, r) => s + r.n_books, 0),
  distinct_author_qids: new Set(population.map((r) => r.author_qid)).size, positive_qid_clusters: qidClusters.length };
fs.writeFileSync(path.join(outDir, 'frame-meta.json'), JSON.stringify(meta, null, 1) + '\n');
console.log(JSON.stringify(meta, null, 1));
await mc.close();
