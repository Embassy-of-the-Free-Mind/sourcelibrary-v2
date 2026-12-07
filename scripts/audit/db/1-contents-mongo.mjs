#!/usr/bin/env node
/**
 * 1-contents-mongo.mjs — what is in MongoDB `bookstore`, and what it weighs (v3 #704 section 1).
 *
 * PRIOR ART: scripts/audit/architecture-stats.mjs — counts books/pages for ARCHITECTURE.md, no sizes or growth.
 *   scripts/audit/field-sprawl.mjs — fields per document (run it beside this one; it is not repeated here).
 *   scripts/audit/append-only-ledgers.mjs — names ledgers by code, not by size. None measures bytes per
 *   collection, index weight, 30-day growth, expiry, or the copies of page text.
 *
 * Reads (all on the hidden member sl-db-1 unless --no-atlas is left off for the size comparison):
 *   - $collStats storageStats per collection: documents, data size (uncompressed BSON), storage on disk, indexes.
 *   - listIndexes: TTL (expireAfterSeconds) and capped: does the collection expire anything?
 *   - growth: documents whose ObjectId _id is from the last 30 days (an _id range, so an index walk).
 *   - largest document: exact ($bsonSize over every document) up to --exact-max documents, else a $sample.
 *   - text copies: bytes of page text in pages (ocr/translation), page_revisions.data, chapter_texts: exact full
 *     scans on the hidden member (--text-only runs just this part; pages takes tens of minutes).
 *   - Atlas ($collStats storageStats only: metadata, no documents) for the on-disk comparison, snappy vs our zstd.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/audit/db/1-contents-mongo.mjs [--out DIR] [--no-atlas] [--exact-max 5000000]
 * Writes DIR/1-contents-mongo.json and prints the tables.
 */
import { ObjectId } from 'mongodb';
import { memberClient, atlasClient, closeAll, writeJson, table, GB, MB, MAX_MS, arg } from './lib/targets.mjs';

const EXACT_MAX = Number(arg('exact-max', 5_000_000));
const SAMPLE = Number(arg('sample', 20_000));
const TEXT_MAX_MS = Number(arg('text-max-ms', 3_600_000)); // the exact text scan of pages takes tens of minutes
const now = new Date();
const since30 = ObjectId.createFromTime(Math.floor(now.getTime() / 1000) - 30 * 86400);

const c = await memberClient('sl-db-1');
const db = c.db('bookstore');
const opt = { maxTimeMS: MAX_MS, allowDiskUse: false };

const TEXT_ONLY = process.argv.includes('--text-only');
const infos = TEXT_ONLY ? [] : await db.listCollections({}).toArray();
const rows = [];
if (TEXT_ONLY) for (const name of ['pages', 'page_revisions', 'chapter_texts']) rows.push({ name, type: 'collection', count: await db.collection(name).estimatedDocumentCount() });
for (const info of infos) {
  const name = info.name;
  if (info.type === 'view') { rows.push({ name, type: 'view' }); continue; }
  const r = { name, type: info.type || 'collection', capped: !!info.options?.capped };
  try {
    const [cs] = await db.collection(name).aggregate([{ $collStats: { storageStats: { scale: 1 } } }], opt).toArray();
    const s = cs.storageStats;
    Object.assign(r, { count: s.count, data_bytes: s.size, storage_bytes: s.storageSize, free_bytes: s.freeStorageSize || 0, index_bytes: s.totalIndexSize, avg_bytes: s.avgObjSize || 0, n_indexes: s.nindexes, index_sizes: s.indexSizes });
  } catch (e) { r.error = e.message.slice(0, 120); rows.push(r); continue; }
  const ix = await db.collection(name).listIndexes().toArray().catch(() => []);
  r.ttl = ix.filter((i) => i.expireAfterSeconds != null).map((i) => ({ key: i.key, days: Math.round((i.expireAfterSeconds / 86400) * 10) / 10 }));
  // growth: an _id range is an index walk; only meaningful where _id is an ObjectId
  try {
    const first = await db.collection(name).find({}, { projection: { _id: 1 }, maxTimeMS: 30_000 }).limit(1).toArray();
    if (first[0]?._id instanceof ObjectId) {
      r.new_30d = await db.collection(name).countDocuments({ _id: { $gte: since30 } }, { maxTimeMS: MAX_MS });
    } else r.new_30d = null;
  } catch (e) { r.new_30d_error = e.codeName || e.message.slice(0, 80); }
  // largest document
  if (r.count > 0) {
    try {
      const exact = r.count <= EXACT_MAX;
      const pipe = [...(exact ? [] : [{ $sample: { size: SAMPLE } }]), { $group: { _id: null, max: { $max: { $bsonSize: '$$ROOT' } } } }];
      const [m] = await db.collection(name).aggregate(pipe, opt).toArray();
      r.max_bytes = m?.max ?? null; r.max_exact = exact;
    } catch (e) { r.max_error = e.codeName || e.message.slice(0, 80); }
  }
  rows.push(r);
  process.stderr.write('.');
}
process.stderr.write('\n');

// ---- copies of page text ------------------------------------------------------------------------
async function sampleBytes(coll, fields, count) {
  const proj = Object.fromEntries(fields.map((f) => [f.replaceAll('.', '_'), { $cond: [{ $eq: [{ $type: `$${f}` }, 'string'] }, { $strLenBytes: `$${f}` }, 0] }]));
  const grp = Object.fromEntries(fields.map((f) => [f.replaceAll('.', '_'), { $sum: `$${f.replaceAll('.', '_')}` }]));
  // Exact: a full scan on the hidden member. $sample over-weights large documents (measured 2026-11-21 on
  // pages: a 20,000-document sample put the collection at 333 GB against its real 108 GB), so it is not used.
  const [g] = await db.collection(coll).aggregate([{ $project: { ...proj, doc: { $bsonSize: '$$ROOT' } } }, { $group: { _id: null, n: { $sum: 1 }, doc: { $sum: '$doc' }, ...grp } }], { maxTimeMS: TEXT_MAX_MS }).toArray();
  const out = { coll, scanned: g.n, count, doc_bytes: g.doc };
  for (const f of fields) out[f] = g[f.replaceAll('.', '_')];
  return out;
}
const cnt = (n) => rows.find((r) => r.name === n)?.count || 0;
const text = [];
for (const [coll, fields] of [['pages', ['ocr.data', 'translation.data', 'translation.text']], ['page_revisions', ['data']], ['chapter_texts', ['text', 'ocr_text']]]) {
  if (cnt(coll)) { try { text.push(await sampleBytes(coll, fields, cnt(coll))); } catch (e) { text.push({ coll, error: e.message.slice(0, 120) }); } }
}
// page_revisions by source and field, exact: which mechanism holds the bytes (data-provenance.md: segment by source)
let revBySource = [];
try {
  revBySource = await db.collection('page_revisions').aggregate([{ $group: { _id: { source: '$source', field: '$field' }, n: { $sum: 1 }, bytes: { $sum: { $cond: [{ $eq: [{ $type: '$data' }, 'string'] }, { $strLenBytes: '$data' }, 0] } } } }, { $sort: { bytes: -1 } }, { $limit: 40 }], { maxTimeMS: TEXT_MAX_MS }).toArray();
  revBySource = revBySource.map((x) => ({ source: x._id.source, field: x._id.field, docs: x.n, share_pct: Math.round((x.n / cnt('page_revisions')) * 1000) / 10, text_gb: GB(x.bytes) }));
} catch (e) { revBySource = [{ error: e.message.slice(0, 120) }]; }

// ---- Atlas on-disk comparison (metadata only) -----------------------------------------------------
let atlas = null;
if (!process.argv.includes('--no-atlas') && !TEXT_ONLY) {
  try {
    const a = await atlasClient();
    const adb = a.db(process.env.MONGODB_DB || 'bookstore');
    atlas = {};
    for (const r of rows.filter((x) => x.type === 'collection')) {
      try {
        const [cs] = await adb.collection(r.name).aggregate([{ $collStats: { storageStats: { scale: 1 } } }], { maxTimeMS: 60_000 }).toArray();
        const s = cs.storageStats;
        atlas[r.name] = { count: s.count, storage_bytes: s.storageSize, index_bytes: s.totalIndexSize, free_bytes: s.freeStorageSize || 0 };
      } catch (e) { atlas[r.name] = { error: e.codeName || e.message.slice(0, 60) }; }
    }
  } catch (e) { atlas = { error: e.message.slice(0, 120) }; }
}

const tot = (k) => rows.reduce((s, r) => s + (r[k] || 0), 0);
const summary = {
  measured_at: now.toISOString(), source: 'sl-db-1 (hidden member, zstd)', collections: rows.filter((r) => r.type === 'collection').length, views: rows.filter((r) => r.type === 'view').length,
  documents: tot('count'), data_gb: GB(tot('data_bytes')), storage_gb: GB(tot('storage_bytes')), free_in_files_gb: GB(tot('free_bytes')), index_gb: GB(tot('index_bytes')),
  atlas_storage_gb: atlas && !atlas.error ? GB(Object.values(atlas).reduce((s, x) => s + (x.storage_bytes || 0), 0)) : null,
  atlas_index_gb: atlas && !atlas.error ? GB(Object.values(atlas).reduce((s, x) => s + (x.index_bytes || 0), 0)) : null,
};
const file = TEXT_ONLY ? writeJson('1-text-copies-mongo.json', { measured_at: now.toISOString(), text_copies: text, page_revisions_by_source: revBySource }) : writeJson('1-contents-mongo.json', { summary, collections: rows, text_copies: text, page_revisions_by_source: revBySource, atlas });

const top = rows.filter((r) => r.count != null).sort((a, b) => (b.storage_bytes + b.index_bytes) - (a.storage_bytes + a.index_bytes));
console.log(JSON.stringify(summary, null, 1));
console.log('\nLargest collections (on disk = storage + indexes, sl-db-1):');
console.log(table(top.slice(0, 30).map((r) => ({ collection: r.name, docs: r.count, data_GB: GB(r.data_bytes), disk_GB: GB(r.storage_bytes), index_GB: GB(r.index_bytes), atlas_disk_GB: atlas?.[r.name] ? GB(atlas[r.name].storage_bytes) : null, avg_KB: Math.round(r.avg_bytes / 100) / 10, max_KB: r.max_bytes ? Math.round(r.max_bytes / 1000) : null, new_30d: r.new_30d, ttl: r.ttl?.length ? r.ttl.map((t) => `${t.days}d`).join(',') : r.capped ? 'capped' : '' }))));
console.log('\nText copies (estimated from samples):');
console.log(table(text.map((t) => ({ coll: t.coll, scanned: t.scanned, ...Object.fromEntries(Object.entries(t).filter(([k]) => !['coll', 'scanned', 'count'].includes(k)).map(([k, v]) => [k, GB(v)])) }))));
console.log('\npage_revisions by source/field (sample):');
console.log(table(revBySource));
console.log(`\nwrote ${file}`);
await closeAll();
