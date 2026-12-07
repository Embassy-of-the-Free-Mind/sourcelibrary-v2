#!/usr/bin/env node
/**
 * PRIOR ART: scripts/lib/artwork-sources.mjs + scripts/audit/artwork-image-integrity.mjs fetch a provider's record
 * to check an artwork's IMAGE and keep nothing; scripts/maintenance/fix-artwork-dates.mjs reads Commons/Wikidata
 * for one field (the date) and stores only the value. None stores the provider record. Stage A of #1362.
 *
 * artwork-source-backfill — store each artwork's provider record verbatim in `artwork_source_records` (stage A of
 * the artwork lane, #1362), with the holding institution and accession number read from it.
 *
 * Free APIs only, no model calls: Commons (extmetadata + wikitext + structured data) and the Wikidata item it
 * depicts, Met, AIC, Cleveland, Rijksmuseum Linked Art, NGA open data, Wellcome, Getty, Yale. Smithsonian needs an
 * api.data.gov key we do not hold and is counted as `no_fetcher`.
 *
 * Writes:
 *   - `artwork_source_records`: one row per provider record (upsert; a failed refetch never replaces a good record).
 *   - `books.source_ids.<provider>` ONLY where the row lacked it (the book → record link), with a sweep_log row.
 *     No displayed field is written here; stage B (artwork-derive.mjs) does that, behind a dry run.
 *
 * Usage (Hetzner / gex45; hour-scale Mongo + HTTP job; the NGA CSV parse needs a large heap):
 *   node --max-old-space-size=8192 --env-file=.env.production.local scripts/maintenance/artwork-source-backfill.mjs [--provider commons]
 *        [--limit N] [--refresh] [--visible-only] [--nga-dir /path/with/objects.csv] [--met-csv MetObjects.csv] [--report out.json] [--dry-run]
 *
 * `--refresh` refetches records already stored; without it a row whose record is stored and ok is skipped, so the
 * script is resumable.
 */
import { MongoClient } from 'mongodb';
import fs from 'node:fs';
import path from 'node:path';
import {
  COLLECTION, ARTWORK_QUERY, FETCHABLE, sourceKeyFor, recordId, makeSourceRecord, saveSourceRecord,
  fetchCommonsRecords, fetchMuseumRecord, parseCsv,
} from '../lib/artwork-source-record.mjs';
import { deriveArtwork, RULE_VERSION } from '../lib/artwork-derive.mjs';
import { recordSweepActions } from '../lib/sweep-log.mjs';

const SCRIPT = 'scripts/maintenance/artwork-source-backfill.mjs';
const SWEEP = 'artwork-source-backfill-1362';

const args = process.argv.slice(2);
const opt = (name, dflt = null) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : dflt; };
const flag = (name) => args.includes(`--${name}`);
const ONLY = opt('provider');
const LIMIT = Number(opt('limit', 0)) || 0;
const REFRESH = flag('refresh');
const DRY = flag('dry-run');
const VISIBLE_ONLY = flag('visible-only');
const NGA_DIR = opt('nga-dir');
const MET_CSV = opt('met-csv');
const REPORT = opt('report');
const CONCURRENCY = Number(opt('concurrency', 4));


function holderOf(sourceDoc) {
  const { fields } = deriveArtwork(sourceDoc);
  if (!fields.holder) return null;
  return {
    institution: fields.holder.value,
    institution_from: fields.holder.from,
    accession_number: fields.accession_number?.value ?? null,
    accession_from: fields.accession_number?.from ?? null,
    rule_version: RULE_VERSION,
  };
}

async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } }));
}

async function main() {
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  const db = client.db('bookstore');
  const books = db.collection('books');
  const records = db.collection(COLLECTION);
  if (!DRY) {
    await records.createIndex({ book_ids: 1 });
    await records.createIndex({ provider: 1, status: 1 });
  }

  const q = { ...ARTWORK_QUERY, ...(VISIBLE_ONLY ? { visible: true } : {}) };
  const rows = await books.find(q, {
    projection: { id: 1, visible: 1, image_source: 1, source_ids: 1, commons_url: 1, commons_title: 1, source_url: 1, met_object_id: 1, accession_number: 1 },
  }).toArray();

  const counts = { rows: rows.length, visible: 0, by_provider: {}, no_provider: 0, no_provider_by_value: {}, no_identifier: 0, no_identifier_by_provider: {}, no_fetcher: 0, skipped_stored: 0, status: {}, saved: {}, linked: 0, holder_by_source: {} };
  const bump = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };
  const work = new Map(); // recordId -> { provider, identifier, bookIds: [], visible }
  for (const b of rows) {
    if (b.visible) counts.visible++;
    const k = sourceKeyFor(b);
    if (!k) { counts.no_provider++; bump(counts.no_provider_by_value, b.image_source?.provider || '(none)'); continue; }
    if (ONLY && k.provider !== ONLY) continue;
    bump(counts.by_provider, k.provider);
    if (!k.identifier) { counts.no_identifier++; bump(counts.no_identifier_by_provider, k.provider); continue; }
    if (!FETCHABLE.has(k.provider)) { counts.no_fetcher++; continue; }
    const rid = recordId(k.provider, k.identifier);
    if (!work.has(rid)) work.set(rid, { ...k, rid, books: [] });
    work.get(rid).books.push(b);
  }

  if (!REFRESH) {
    const stored = new Set((await records.find({ _id: { $in: [...work.keys()] }, status: 'ok' }, { projection: { _id: 1 } }).toArray()).map((r) => r._id));
    for (const rid of stored) { counts.skipped_stored += work.get(rid).books.length; work.delete(rid); }
  }
  let items = [...work.values()];
  if (LIMIT) items = items.slice(0, LIMIT);
  console.log(`${rows.length} artwork rows; ${items.length} records to fetch (${counts.skipped_stored} rows already stored)`);

  let nga = {};
  if (items.some((w) => w.provider === 'nga')) {
    if (!NGA_DIR) throw new Error('NGA rows present: pass --nga-dir with objects.csv and published_images.csv from github.com/NationalGalleryOfArt/opendata');
    // Keep only the rows this run needs: the full files are ~175 MB and parse to several GB of objects.
    const want = new Set(items.filter((w) => w.provider === 'nga').map((w) => String(w.identifier)));
    const objects = parseCsv(fs.readFileSync(path.join(NGA_DIR, 'objects.csv'), 'utf8')).filter((o) => want.has(String(o.objectid)));
    const images = parseCsv(fs.readFileSync(path.join(NGA_DIR, 'published_images.csv'), 'utf8')).filter((r) => want.has(String(r.depictstmsobjectid)));
    nga = {
      ngaObjects: new Map(objects.map((o) => [String(o.objectid), o])),
      ngaImages: new Map(images.filter((r) => r.viewtype === 'primary').map((r) => [String(r.depictstmsobjectid), r])),
      ngaSource: 'https://github.com/NationalGalleryOfArt/opendata/tree/main/data (objects.csv, published_images.csv)',
    };
    console.log(`NGA open data: ${nga.ngaObjects.size} objects, ${nga.ngaImages.size} primary images`);
  }

  const sweepRows = [];
  let done = 0;
  const finish = async (w, res) => {
    bump(counts.status, res.status);
    if (res.status !== 'ok' && res.status !== 'missing' && res.status !== 'error') return;
    const doc = makeSourceRecord({
      provider: w.provider, identifier: w.identifier, record: res.record ?? null, api_url: res.api_url ?? null,
      status: res.status, error: res.error ?? null, fetched_by: SCRIPT,
    });
    if (doc.status === 'ok') {
      // A derive rule that throws on one odd record must not end a 25K-row run: record it and carry on.
      try { doc.holder = holderOf(doc); } catch (e) { doc.holder = null; bump(counts.derive_error ||= {}, `${w.provider}: ${e.message.slice(0, 80)}`); }
      if (doc.holder) bump(counts.holder_by_source, `${w.provider}:${doc.holder.institution_from}`, w.books.length);
    }
    if (!DRY) {
      let outcome = null;
      for (const b of w.books) outcome = await saveSourceRecord(db, doc, { bookId: b.id || String(b._id) });
      bump(counts.saved, outcome);
      // The link: books.source_ids.<provider>, only where the row lacked it.
      for (const b of w.books) {
        if (doc.status === 'ok' && b.source_ids?.[w.provider] == null) {
          // `null` matches a missing or null link; count and log only what was written.
          const r = await books.updateOne({ _id: b._id, [`source_ids.${w.provider}`]: null }, { $set: { [`source_ids.${w.provider}`]: w.identifier } });
          if (r.modifiedCount !== 1) { counts.link_skipped = (counts.link_skipped || 0) + 1; continue; }
          counts.linked++;
          sweepRows.push({ sweep: SWEEP, book_id: b.id || String(b._id), action: 'link-source-record', detail: { field: `source_ids.${w.provider}`, value: w.identifier, record_id: doc._id, previous: null } });
        }
      }
    }
    if (++done % 500 === 0) {
      console.log(`  ${done}/${items.length} ${JSON.stringify(counts.status)}`);
      if (sweepRows.length) await recordSweepActions(db, sweepRows.splice(0));
    }
  };

  // Met: the API answers 403 to datacenter IPs; --met-csv reads MetObjects.csv (github.com/metmuseum/openaccess).
  let met = {};
  if (MET_CSV && items.some((w) => w.provider === 'met')) {
    const want = new Set(items.filter((w) => w.provider === 'met').map((w) => String(w.identifier)));
    const rows = parseCsv(fs.readFileSync(MET_CSV, 'utf8'), { keep: (o) => want.has(String(o['Object ID'])) });
    met = { metObjects: new Map(rows.map((o) => [String(o['Object ID']), o])), metSource: 'https://github.com/metmuseum/openaccess (MetObjects.csv)' };
    console.log(`Met open access CSV: ${met.metObjects.size} of ${want.size} objects`);
  }

  const commons = items.filter((w) => w.provider === 'commons');
  for (let i = 0; i < commons.length; i += 50) {
    const batch = commons.slice(i, i + 50);
    let res;
    try {
      res = await fetchCommonsRecords(batch.map((w) => w.identifier));
    } catch (e) {
      res = new Map(batch.map((w) => [w.identifier, { status: 'error', error: e.message }]));
    }
    for (const w of batch) await finish(w, res.get(w.identifier) || { status: 'error', error: 'no result' });
  }

  const museum = items.filter((w) => w.provider !== 'commons');
  const byProv = {};
  for (const w of museum) (byProv[w.provider] ||= []).push(w);
  await Promise.all(Object.values(byProv).map((list) =>
    pool(list, CONCURRENCY, async (w) => finish(w, await fetchMuseumRecord(w.provider, w.identifier, { ...nga, ...met })))));

  if (!DRY && sweepRows.length) await recordSweepActions(db, sweepRows.splice(0));

  // Coverage after the run, over every artwork row (not just this run's).
  const linkedIds = new Set();
  for await (const r of records.find({ status: 'ok' }, { projection: { book_ids: 1, holder: 1 } }).batchSize(1000)) for (const id of r.book_ids || []) linkedIds.add(id);
  counts.rows_with_stored_record = rows.filter((b) => linkedIds.has(b.id || String(b._id))).length;
  counts.visible_rows_with_stored_record = rows.filter((b) => b.visible && linkedIds.has(b.id || String(b._id))).length;

  console.log(JSON.stringify(counts, null, 2));
  if (REPORT) fs.writeFileSync(REPORT, JSON.stringify({ at: new Date(), dry: DRY, counts }, null, 2));
  await client.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
